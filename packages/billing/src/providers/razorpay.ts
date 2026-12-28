import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  type BillingCheckoutResult,
  type BillingWebhookEventType,
  type BillingWebhookInvoice,
  type ProviderSubscriptionSnapshot,
  type SubscriptionState,
  VerifiedBillingWebhookEventSchema,
  type VerifiedBillingWebhookEvent,
} from "@handrail/billing-contracts";
import { HandrailError } from "@handrail/contracts";
import type {
  BillingProviderAdapter,
  CreateCheckoutInput,
  WebhookVerificationInput,
} from "./provider.js";

export interface RazorpayProviderConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  /** Maps internal Handrail `plan_code` -> Razorpay `plan_*` id. */
  planMapping?: Record<string, string>;
  /**
   * International recurring-card checkout requires explicit Razorpay merchant eligibility
   * activation and tax compliance review. Defaults to false (fail-closed).
   */
  internationalCheckoutEnabled?: boolean;
  apiBaseUrl?: string;
  allowHttpLoopback?: boolean;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

interface RazorpayWebhookPayload {
  event?: string;
  created_at?: number;
  payload?: {
    subscription?: {
      entity?: {
        id?: string;
        plan_id?: string;
        status?: string;
        current_start?: number;
        current_end?: number;
        ended_at?: number;
        notes?: Record<string, string>;
      };
    };
    payment?: {
      entity?: {
        id?: string;
        invoice_id?: string;
        amount?: number;
        currency?: string;
        created_at?: number;
        notes?: Record<string, string>;
      };
    };
    invoice?: {
      entity?: {
        id?: string;
        amount?: number;
        amount_paid?: number;
        currency?: string;
        status?: string;
        billing_start?: number;
        billing_end?: number;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        amount?: number;
        currency?: string;
        notes?: Record<string, string>;
      };
    };
    dispute?: {
      entity?: {
        id?: string;
        amount?: number;
        currency?: string;
        notes?: Record<string, string>;
      };
    };
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unixToIso(sec: number | undefined, fallbackIso: string): string {
  if (typeof sec === "number" && Number.isFinite(sec) && sec > 0) {
    return new Date(sec * 1000).toISOString();
  }
  return fallbackIso;
}

function mapRazorpayStatusToState(raw: string): SubscriptionState {
  switch (raw.toLowerCase()) {
    case "created":
    case "authenticated":
      return "trialing";
    case "active":
      return "active";
    case "pending":
      return "past_due";
    case "halted":
    case "paused":
      return "suspended";
    case "cancelled":
    case "completed":
    case "expired":
      return "cancelled";
    default:
      return "past_due";
  }
}

function mapRazorpayEvent(rawEvent: string): BillingWebhookEventType | null {
  switch (rawEvent) {
    case "subscription.authenticated":
    case "subscription.activated":
      return "subscription.activated";
    case "subscription.charged":
      return "payment.succeeded";
    case "subscription.pending":
    case "payment.failed":
      return "payment.failed";
    case "subscription.halted":
    case "subscription.paused":
      return "subscription.suspended";
    case "subscription.cancelled":
    case "subscription.completed":
      return "subscription.cancelled";
    case "refund.processed":
      return "charge.refunded";
    case "payment.dispute.created":
      return "charge.disputed";
    default:
      return null;
  }
}

function validateApiBaseUrl(raw: string, allowHttpLoopback: boolean): string {
  const parsed = new URL(raw);
  if (parsed.username || parsed.password) {
    throw new Error("Razorpay apiBaseUrl must not embed credentials");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (parsed.protocol !== "https:" && !(allowHttpLoopback && isLoopback && parsed.protocol === "http:")) {
    throw new Error("Razorpay apiBaseUrl must use HTTPS");
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Razorpay Subscriptions adapter implementing the provider-neutral BillingProviderAdapter.
 *
 * Security & correctness invariants:
 * - Verifies `x-razorpay-signature` HMAC-SHA256 over the exact raw request body.
 * - Normalizes provider payloads into internal VerifiedBillingWebhookEvent objects so
 *   Handrail's domain never depends directly on Razorpay shapes.
 * - International recurring-card checkout defaults to disabled (`false`) until merchant
 *   eligibility and tax obligations are explicitly confirmed and enabled.
 */
export class RazorpayBillingProvider implements BillingProviderAdapter {
  readonly name = "razorpay";
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;
  private readonly planMapping: Record<string, string>;
  private readonly reversePlanMapping = new Map<string, string>();
  private readonly internationalCheckoutEnabled: boolean;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(config: RazorpayProviderConfig) {
    if (!config.keyId?.trim() || !config.keySecret?.trim()) {
      throw new Error("RazorpayBillingProvider requires non-empty keyId and keySecret");
    }
    if (!config.webhookSecret || config.webhookSecret.length < 16) {
      throw new Error("RazorpayBillingProvider requires a webhookSecret of at least 16 characters");
    }
    this.keyId = config.keyId.trim();
    this.keySecret = config.keySecret.trim();
    this.webhookSecret = config.webhookSecret;
    this.planMapping = { ...(config.planMapping ?? {}) };
    for (const [planCode, rzpPlanId] of Object.entries(this.planMapping)) {
      this.reversePlanMapping.set(rzpPlanId, planCode);
    }
    this.internationalCheckoutEnabled = Boolean(config.internationalCheckoutEnabled);
    this.apiBaseUrl = validateApiBaseUrl(
      config.apiBaseUrl ?? "https://api.razorpay.com/v1",
      Boolean(config.allowHttpLoopback)
    );
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.fetchFn = config.fetchFn ?? fetch;
    this.now = config.now ?? (() => new Date());
  }

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`, "utf8").toString("base64")}`;
  }

  signWebhookBody(rawBody: string): string {
    return createHmac("sha256", this.webhookSecret).update(rawBody, "utf8").digest("hex");
  }

  extractProviderSubscriptionId(rawBody: string): string | null {
    try {
      const parsed = JSON.parse(rawBody) as RazorpayWebhookPayload;
      const subId = parsed.payload?.subscription?.entity?.id;
      return typeof subId === "string" && subId.trim().length > 0 ? subId.trim() : null;
    } catch {
      return null;
    }
  }

  verifyWebhook(input: WebhookVerificationInput): VerifiedBillingWebhookEvent {
    let sig: string | undefined;
    let eventIdHeader: string | undefined;
    for (const [k, v] of Object.entries(input.headers)) {
      const lower = k.toLowerCase();
      if (lower === "x-razorpay-signature") sig = v?.trim();
      else if (lower === "x-razorpay-event-id") eventIdHeader = v?.trim();
    }
    if (!sig || !/^[0-9a-f]{64}$/i.test(sig)) {
      throw new HandrailError("UNAUTHENTICATED", "Missing or malformed Razorpay webhook signature");
    }
    const expected = this.signWebhookBody(input.rawBody);
    const sigBuf = Buffer.from(sig.toLowerCase(), "utf8");
    const expBuf = Buffer.from(expected.toLowerCase(), "utf8");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid Razorpay webhook signature");
    }

    let parsed: RazorpayWebhookPayload;
    try {
      parsed = JSON.parse(input.rawBody) as RazorpayWebhookPayload;
    } catch {
      throw new HandrailError("INVALID_REQUEST", "Razorpay webhook body is not valid JSON");
    }
    if (!parsed.event) {
      throw new HandrailError("INVALID_REQUEST", "Razorpay webhook payload missing 'event'");
    }
    const internalType = mapRazorpayEvent(parsed.event);
    if (!internalType) {
      throw new HandrailError("INVALID_REQUEST", `Unsupported Razorpay webhook event '${parsed.event}'`);
    }

    const subEntity = parsed.payload?.subscription?.entity;
    const payEntity = parsed.payload?.payment?.entity;
    const invEntity = parsed.payload?.invoice?.entity;
    const refundEntity = parsed.payload?.refund?.entity;
    const disputeEntity = parsed.payload?.dispute?.entity;

    const tenantIdCandidate =
      subEntity?.notes?.tenant_id ??
      payEntity?.notes?.tenant_id ??
      refundEntity?.notes?.tenant_id ??
      disputeEntity?.notes?.tenant_id;

    if (!tenantIdCandidate || !UUID_REGEX.test(tenantIdCandidate)) {
      throw new HandrailError(
        "INVALID_REQUEST",
        "Razorpay webhook payload missing valid notes.tenant_id"
      );
    }

    const nowIso = this.now().toISOString();
    const occurredAt = unixToIso(parsed.created_at ?? payEntity?.created_at, nowIso);
    const providerEventId =
      eventIdHeader && eventIdHeader.length > 0
        ? eventIdHeader
        : `sha256:${createHash("sha256").update(input.rawBody, "utf8").digest("hex")}`;

    const planCodeFromNotes = subEntity?.notes?.plan_code;
    const planCodeFromMap = subEntity?.plan_id ? this.reversePlanMapping.get(subEntity.plan_id) : undefined;
    const planCode = planCodeFromNotes ?? planCodeFromMap;

    const rawAmount = payEntity?.amount ?? invEntity?.amount_paid ?? invEntity?.amount ?? refundEntity?.amount ?? disputeEntity?.amount;
    const rawCurrency = (payEntity?.currency ?? invEntity?.currency ?? refundEntity?.currency ?? disputeEntity?.currency)?.toUpperCase();

    let invoice: BillingWebhookInvoice | undefined;
    const invoiceId = invEntity?.id ?? payEntity?.invoice_id ?? payEntity?.id;
    if (
      invoiceId &&
      typeof rawAmount === "number" &&
      rawAmount >= 0 &&
      rawCurrency &&
      rawCurrency.length === 3
    ) {
      const invStatus =
        internalType === "charge.refunded"
          ? "refunded"
          : internalType === "charge.disputed"
          ? "disputed"
          : internalType === "payment.succeeded"
          ? "paid"
          : "open";
      const periodStart = unixToIso(invEntity?.billing_start ?? subEntity?.current_start, occurredAt);
      const periodEnd = unixToIso(
        invEntity?.billing_end ?? subEntity?.current_end,
        new Date(Date.parse(periodStart) + 30 * 24 * 3600 * 1000).toISOString()
      );
      invoice = {
        provider_invoice_id: invoiceId,
        amount_minor: Math.trunc(rawAmount),
        currency: rawCurrency,
        status: invStatus,
        period_start: periodStart,
        period_end: periodEnd,
      };
    }

    const normalized = {
      provider: this.name,
      provider_event_id: providerEventId,
      event_type: internalType,
      tenant_id: tenantIdCandidate,
      ...(subEntity?.id ? { provider_subscription_id: subEntity.id } : {}),
      ...(planCode ? { plan_code: planCode } : {}),
      ...(typeof rawAmount === "number" && rawAmount >= 0 ? { amount_minor: Math.trunc(rawAmount) } : {}),
      ...(rawCurrency && rawCurrency.length === 3 ? { currency: rawCurrency } : {}),
      ...(subEntity?.current_start ? { current_period_start: unixToIso(subEntity.current_start, occurredAt) } : {}),
      ...(subEntity?.current_end ? { current_period_end: unixToIso(subEntity.current_end, occurredAt) } : {}),
      ...(invoice ? { invoice } : {}),
      occurred_at: occurredAt,
    };

    const validated = VerifiedBillingWebhookEventSchema.safeParse(normalized);
    if (!validated.success) {
      throw new HandrailError("INVALID_REQUEST", validated.error.issues[0]?.message ?? "Invalid normalized Razorpay event");
    }
    return validated.data;
  }

  private async callRazorpay<T>(path: string, init: RequestInit): Promise<T> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}${path}`, {
        ...init,
        redirect: "error",
        signal: ac.signal,
        headers: {
          authorization: this.authHeader(),
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      });
      if (!res.ok) {
        throw new HandrailError("POLICY_UNAVAILABLE", `Razorpay API request failed with HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async createCheckoutSession(input: CreateCheckoutInput): Promise<BillingCheckoutResult> {
    if (input.currency !== "INR" && !this.internationalCheckoutEnabled) {
      throw new HandrailError(
        "FORBIDDEN",
        "International recurring checkout is disabled until Razorpay merchant eligibility and tax compliance are enabled"
      );
    }
    const rzpPlanId = input.plan.provider_plan_id ?? this.planMapping[input.plan.plan_code];
    if (!rzpPlanId) {
      throw new HandrailError(
        "INVALID_REQUEST",
        `No Razorpay plan mapping configured for plan_code '${input.plan.plan_code}'`
      );
    }
    const totalCount = input.plan.billing_interval === "year" ? 10 : 120;
    const data = await this.callRazorpay<{
      id: string;
      status: string;
      short_url?: string;
    }>("/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        plan_id: rzpPlanId,
        total_count: totalCount,
        quantity: Math.max(1, Math.trunc(input.seatCount)),
        customer_notify: 1,
        notes: {
          tenant_id: input.tenantId,
          organization_name: input.organizationName.slice(0, 120),
          plan_code: input.plan.plan_code,
          plan_version: String(input.plan.plan_version),
        },
        ...(input.customerEmail ? { notify_info: { notify_email: input.customerEmail } } : {}),
      }),
    });

    return {
      provider: this.name,
      provider_subscription_id: data.id,
      checkout_url: data.short_url ?? null,
      status: data.status,
      currency: input.currency,
      plan_code: input.plan.plan_code,
      plan_version: input.plan.plan_version,
    };
  }

  async fetchSubscriptionState(providerSubscriptionId: string): Promise<ProviderSubscriptionSnapshot> {
    const data = await this.callRazorpay<{
      id: string;
      status: string;
      plan_id?: string;
      current_start?: number;
      current_end?: number;
      notes?: Record<string, string>;
    }>(`/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, {
      method: "GET",
    });
    const nowIso = this.now().toISOString();
    return {
      provider: this.name,
      provider_subscription_id: data.id,
      state: mapRazorpayStatusToState(data.status),
      plan_code: data.notes?.plan_code ?? (data.plan_id ? this.reversePlanMapping.get(data.plan_id) : undefined),
      current_period_start: data.current_start ? unixToIso(data.current_start, nowIso) : undefined,
      current_period_end: data.current_end ? unixToIso(data.current_end, nowIso) : undefined,
      raw_status: data.status,
    };
  }

  async cancelSubscription(
    providerSubscriptionId: string,
    options: { cancelAtPeriodEnd: boolean }
  ): Promise<ProviderSubscriptionSnapshot> {
    const data = await this.callRazorpay<{
      id: string;
      status: string;
      plan_id?: string;
      current_start?: number;
      current_end?: number;
      notes?: Record<string, string>;
    }>(`/subscriptions/${encodeURIComponent(providerSubscriptionId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({
        cancel_at_cycle_end: options.cancelAtPeriodEnd ? 1 : 0,
      }),
    });
    const nowIso = this.now().toISOString();
    return {
      provider: this.name,
      provider_subscription_id: data.id,
      state: options.cancelAtPeriodEnd ? mapRazorpayStatusToState(data.status) : "cancelled",
      plan_code: data.notes?.plan_code ?? (data.plan_id ? this.reversePlanMapping.get(data.plan_id) : undefined),
      current_period_start: data.current_start ? unixToIso(data.current_start, nowIso) : undefined,
      current_period_end: data.current_end ? unixToIso(data.current_end, nowIso) : undefined,
      cancel_at_period_end: options.cancelAtPeriodEnd,
      raw_status: data.status,
    };
  }
}
