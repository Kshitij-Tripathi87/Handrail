import { randomUUID } from "node:crypto";
import {
  DEFAULT_PLANS,
  type PlanDefinition,
  type SubscriptionState,
  type TenantSubscription,
  type VerifiedBillingWebhookEvent,
} from "@handrail/billing-contracts";
import { HandrailError } from "@handrail/contracts";
import type { BillingProviderAdapter, WebhookVerificationInput } from "./providers/provider.js";

export interface BillingAuditRecord {
  id: string;
  tenant_id: string;
  event_type: string;
  provider: string;
  provider_event_id: string;
  from_state: SubscriptionState;
  to_state: SubscriptionState;
  occurred_at: string;
  recorded_at: string;
}

/**
 * Subscription state machine and verified webhook processor (Master Plan §§8, 12).
 *
 * Security invariants:
 * - State transitions occur ONLY from cryptographically verified provider webhooks or authenticated operator calls.
 * - Browser redirects NEVER confirm payment or alter entitlements.
 * - Webhooks are deduplicated idempotently by (provider, provider_event_id).
 * - Paid/active plans NEVER create RBAC roles, bypass policy, or enable Gate G7 customer writes.
 */
export class SubscriptionManager {
  private readonly subscriptions = new Map<string, TenantSubscription>();
  private readonly processedWebhooks = new Set<string>();
  private readonly auditTrail: BillingAuditRecord[] = [];
  private readonly providers = new Map<string, BillingProviderAdapter>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  registerProvider(adapter: BillingProviderAdapter): void {
    this.providers.set(adapter.name, adapter);
  }

  getOrCreateSubscription(tenantId: string, defaultPlanCode = "shadow_pilot_v1"): TenantSubscription {
    const existing = this.subscriptions.get(tenantId);
    if (existing) return { ...existing };
    const plan = DEFAULT_PLANS[defaultPlanCode] ?? DEFAULT_PLANS.shadow_pilot_v1;
    const nowDate = this.now();
    const periodEnd = new Date(nowDate.getTime() + 30 * 24 * 3600 * 1000).toISOString();
    const created: TenantSubscription = {
      id: randomUUID(),
      tenant_id: tenantId,
      plan_code: plan.plan_code,
      plan_version: plan.plan_version,
      state: "trialing",
      provider: "none",
      provider_subscription_id: null,
      grace_until: null,
      current_period_start: nowDate.toISOString(),
      current_period_end: periodEnd,
      read_only_enforced: false,
      target_writes_authorized: false,
      updated_at: nowDate.toISOString(),
    };
    this.subscriptions.set(tenantId, created);
    return { ...created };
  }

  getPlan(planCode: string): PlanDefinition {
    return DEFAULT_PLANS[planCode] ?? DEFAULT_PLANS.shadow_pilot_v1;
  }

  verifyWebhook(providerName: string, input: WebhookVerificationInput): VerifiedBillingWebhookEvent {
    const adapter = this.providers.get(providerName);
    if (!adapter) {
      throw new HandrailError("NOT_FOUND", `Billing provider '${providerName}' is not registered`);
    }
    return adapter.verifyWebhook(input);
  }

  /** Replaces the local cache with the database-canonical subscription for this tenant. */
  replaceSubscription(subscription: TenantSubscription): void {
    this.subscriptions.set(subscription.tenant_id, { ...subscription });
  }

  /** Pure state transition used after a provider adapter has cryptographically verified the event. */
  transitionVerifiedWebhook(current: TenantSubscription, event: VerifiedBillingWebhookEvent): TenantSubscription {
    return this.applyTransition(current, event);
  }

  processWebhook(
    providerName: string,
    input: WebhookVerificationInput
  ): { subscription: TenantSubscription; duplicate: boolean; event: VerifiedBillingWebhookEvent } {
    return this.processVerifiedWebhook(this.verifyWebhook(providerName, input));
  }

  /** In-memory compatibility path used by isolated tests; hosted deployments persist via ControlPlaneStore. */
  processVerifiedWebhook(
    event: VerifiedBillingWebhookEvent
  ): { subscription: TenantSubscription; duplicate: boolean; event: VerifiedBillingWebhookEvent } {
    const dedupeKey = `${event.provider}:${event.provider_event_id}`;
    if (this.processedWebhooks.has(dedupeKey)) {
      return { subscription: this.getOrCreateSubscription(event.tenant_id), duplicate: true, event };
    }

    const current = this.getOrCreateSubscription(event.tenant_id);
    const fromState = current.state;
    const next = this.applyTransition(current, event);
    this.subscriptions.set(event.tenant_id, next);
    this.processedWebhooks.add(dedupeKey);
    this.auditTrail.push({
      id: randomUUID(),
      tenant_id: event.tenant_id,
      event_type: event.event_type,
      provider: event.provider,
      provider_event_id: event.provider_event_id,
      from_state: fromState,
      to_state: next.state,
      occurred_at: event.occurred_at,
      recorded_at: this.now().toISOString(),
    });
    return { subscription: { ...next }, duplicate: false, event };
  }

  private applyTransition(current: TenantSubscription, event: VerifiedBillingWebhookEvent): TenantSubscription {
    const plan = event.plan_code && DEFAULT_PLANS[event.plan_code] ? DEFAULT_PLANS[event.plan_code] : this.getPlan(current.plan_code);
    let nextState: SubscriptionState = current.state;
    let graceUntil = current.grace_until;
    let readOnly = current.read_only_enforced;

    switch (event.event_type) {
      case "subscription.activated":
      case "payment.succeeded":
        nextState = "active";
        graceUntil = null;
        readOnly = false;
        break;
      case "payment.failed":
        nextState = "past_due";
        readOnly = false;
        break;
      case "subscription.grace_started":
        nextState = "grace_period";
        graceUntil = event.grace_until ?? new Date(this.now().getTime() + 7 * 24 * 3600 * 1000).toISOString();
        readOnly = false;
        break;
      case "charge.disputed":
      case "subscription.suspended":
        nextState = "suspended";
        readOnly = true;
        break;
      case "charge.refunded":
        // Full refund suspends commercial entitlements cleanly while preserving all audit evidence.
        nextState = "suspended";
        readOnly = true;
        break;
      case "subscription.cancelled":
        nextState = "cancelled";
        readOnly = true;
        break;
    }

    return {
      ...current,
      plan_code: plan.plan_code,
      plan_version: plan.plan_version,
      state: nextState,
      provider: event.provider,
      grace_until: graceUntil,
      read_only_enforced: readOnly,
      target_writes_authorized: false,
      updated_at: this.now().toISOString(),
    };
  }

  /** Evaluates grace period expiry; expired grace degrades cleanly to suspended + read-only mode. */
  sweepExpiredGracePeriods(tenantId: string): TenantSubscription {
    const current = this.getOrCreateSubscription(tenantId);
    if (
      current.state === "grace_period" &&
      current.grace_until &&
      current.grace_until <= this.now().toISOString()
    ) {
      const updated: TenantSubscription = {
        ...current,
        state: "suspended",
        read_only_enforced: true,
        target_writes_authorized: false,
        updated_at: this.now().toISOString(),
      };
      this.subscriptions.set(tenantId, updated);
      return { ...updated };
    }
    return current;
  }

  listAudit(tenantId: string): BillingAuditRecord[] {
    return this.auditTrail.filter((a) => a.tenant_id === tenantId).map((a) => ({ ...a }));
  }
}
