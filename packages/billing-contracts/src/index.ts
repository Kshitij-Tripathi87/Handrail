import { z } from "zod";

/**
 * Handrail Metering, Quotas, Plans & Subscriptions Contracts (Master Plan §§8, 12, 14).
 *
 * Non-negotiable invariant:
 * Commercial plan, quota, and subscription state NEVER grants execution authority,
 * NEVER creates RBAC roles, NEVER deletes evidence, and NEVER unlocks customer target writes (Gate G7).
 */

export const UsageEventType = z.enum([
  "proposal.submitted",
  "policy.evaluated",
  "approval.task_created",
  "edge.execution_attempt",
  "execution.verified",
  "reconciliation.run",
  "ai.model_usage_estimate",
  "ai.model_usage_final",
  "evidence.retention_day",
  "seat.active_user",
  "edge.active_gateway",
  "audit.export",
]);
export type UsageEventType = z.infer<typeof UsageEventType>;

export const UsageUnit = z.enum(["count", "micros_usd", "bytes", "seat_day", "gateway_day"]);
export type UsageUnit = z.infer<typeof UsageUnit>;

export const UsageEventKind = z.enum(["usage", "adjustment"]);
export type UsageEventKind = z.infer<typeof UsageEventKind>;

export const UsageEventInputSchema = z
  .object({
    tenant_id: z.string().uuid(),
    idempotency_key: z.string().trim().min(1).max(256),
    event_type: UsageEventType,
    kind: UsageEventKind.default("usage"),
    quantity: z.number().finite(),
    unit: UsageUnit,
    event_time: z.string().datetime(),
    source: z.string().trim().min(1).max(128),
    dimensions: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
    schema_version: z.literal(1).default(1),
    adjustment_reason: z.string().max(500).optional(),
  })
  .strict();
export type UsageEventInput = z.infer<typeof UsageEventInputSchema>;

export interface UsageLedgerEvent extends UsageEventInput {
  id: string;
  recorded_at: string;
}

export const BillingInterval = z.enum(["month", "year"]);
export type BillingInterval = z.infer<typeof BillingInterval>;

export const CurrencyCode = z.enum(["INR", "USD"]);
export type CurrencyCode = z.infer<typeof CurrencyCode>;

export const SubscriptionState = z.enum([
  "trialing",
  "active",
  "past_due",
  "grace_period",
  "suspended",
  "cancelled",
]);
export type SubscriptionState = z.infer<typeof SubscriptionState>;

export const BillingInvoiceStatus = z.enum(["draft", "open", "paid", "void", "refunded", "disputed"]);
export type BillingInvoiceStatus = z.infer<typeof BillingInvoiceStatus>;

export const ReconciliationStatus = z.enum(["ok", "drift_detected", "provider_error"]);
export type ReconciliationStatus = z.infer<typeof ReconciliationStatus>;

export interface PlanDefinition {
  plan_code: string;
  plan_version: number;
  display_name: string;
  billing_interval: BillingInterval;
  currency: CurrencyCode;
  base_amount_minor: number;
  per_seat_amount_minor: number;
  monthly_proposal_quota: number;
  max_active_edges: number;
  max_active_seats: number;
  evidence_retention_days: number;
  provider_plan_id?: string | null;
  /**
   * Hard architectural invariant: no commercial plan can enable Gate G7 customer target writes.
   */
  readonly target_writes_authorized: false;
}

export const DEFAULT_PLANS: Record<string, PlanDefinition> = {
  shadow_pilot_v1: {
    plan_code: "shadow_pilot_v1",
    plan_version: 1,
    display_name: "Shadow Pilot (30-Day Controlled)",
    billing_interval: "month",
    currency: "INR",
    base_amount_minor: 0,
    per_seat_amount_minor: 0,
    monthly_proposal_quota: 10_000,
    max_active_edges: 1,
    max_active_seats: 10,
    evidence_retention_days: 90,
    provider_plan_id: null,
    target_writes_authorized: false,
  },
  hosted_team_v1: {
    plan_code: "hosted_team_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Team (Monthly)",
    billing_interval: "month",
    currency: "INR",
    base_amount_minor: 499_900,
    per_seat_amount_minor: 99_900,
    monthly_proposal_quota: 100_000,
    max_active_edges: 5,
    max_active_seats: 50,
    evidence_retention_days: 90,
    provider_plan_id: null,
    target_writes_authorized: false,
  },
  hosted_team_annual_v1: {
    plan_code: "hosted_team_annual_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Team (Annual)",
    billing_interval: "year",
    currency: "INR",
    base_amount_minor: 4_999_000,
    per_seat_amount_minor: 999_000,
    monthly_proposal_quota: 100_000,
    max_active_edges: 5,
    max_active_seats: 50,
    evidence_retention_days: 90,
    provider_plan_id: null,
    target_writes_authorized: false,
  },
  hosted_enterprise_v1: {
    plan_code: "hosted_enterprise_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Enterprise",
    billing_interval: "month",
    currency: "INR",
    base_amount_minor: 2_499_900,
    per_seat_amount_minor: 199_900,
    monthly_proposal_quota: 1_000_000,
    max_active_edges: 25,
    max_active_seats: 500,
    evidence_retention_days: 365,
    provider_plan_id: null,
    target_writes_authorized: false,
  },
};

export interface TenantSubscription {
  id: string;
  tenant_id: string;
  plan_code: string;
  plan_version: number;
  billing_interval: BillingInterval;
  currency: CurrencyCode;
  base_amount_minor: number;
  per_seat_amount_minor: number;
  max_active_seats: number;
  monthly_proposal_quota: number;
  state: SubscriptionState;
  provider: string;
  provider_subscription_id: string | null;
  grace_until: string | null;
  current_period_start: string;
  current_period_end: string;
  disputed: boolean;
  cancel_at_period_end: boolean;
  cancelled_at: string | null;
  last_provider_event_at: string | null;
  last_reconciled_at: string | null;
  reconciliation_status: ReconciliationStatus;
  /** Enforced server-side: quota/billing issues degrade to safe read-only mode, never weakening safety. */
  read_only_enforced: boolean;
  /** Always false regardless of paid plan; Gate G7 is a separate signed launch decision. */
  readonly target_writes_authorized: false;
  updated_at: string;
}

export interface BillingInvoiceRecord {
  id: string;
  tenant_id: string;
  provider: string;
  provider_invoice_id: string;
  amount_minor: number;
  currency: string;
  status: BillingInvoiceStatus;
  period_start: string;
  period_end: string;
  created_at: string;
}

export interface BillingAuditEntry {
  id: string;
  tenant_id: string;
  event_type: string;
  provider: string;
  provider_event_id: string | null;
  from_state: string | null;
  to_state: string | null;
  plan_code: string;
  plan_version: number;
  details: Record<string, unknown>;
  occurred_at: string;
  recorded_at: string;
}

export interface QuotaReservation {
  id: string;
  tenant_id: string;
  metric: UsageEventType;
  period_key: string;
  reserved_quantity: number;
  settled_quantity: number;
  status: "reserved" | "settled" | "released" | "expired";
  created_at: string;
  settled_at: string | null;
}

export const BillingWebhookEventType = z.enum([
  "subscription.activated",
  "payment.succeeded",
  "payment.failed",
  "subscription.grace_started",
  "subscription.suspended",
  "subscription.cancelled",
  "charge.refunded",
  "charge.disputed",
]);
export type BillingWebhookEventType = z.infer<typeof BillingWebhookEventType>;

export const BillingWebhookInvoiceSchema = z
  .object({
    provider_invoice_id: z.string().min(1).max(256),
    amount_minor: z.number().int().nonnegative(),
    currency: z.string().length(3),
    status: BillingInvoiceStatus,
    period_start: z.string().datetime(),
    period_end: z.string().datetime(),
  })
  .strict();
export type BillingWebhookInvoice = z.infer<typeof BillingWebhookInvoiceSchema>;

export const VerifiedBillingWebhookEventSchema = z
  .object({
    provider: z.string().min(1).max(64),
    provider_event_id: z.string().min(1).max(256),
    event_type: BillingWebhookEventType,
    tenant_id: z.string().uuid(),
    provider_subscription_id: z.string().min(1).max(256).optional(),
    plan_code: z.string().min(1).max(64).optional(),
    amount_minor: z.number().int().nonnegative().optional(),
    currency: z.string().length(3).optional(),
    grace_until: z.string().datetime().optional(),
    current_period_start: z.string().datetime().optional(),
    current_period_end: z.string().datetime().optional(),
    cancel_at_period_end: z.boolean().optional(),
    invoice: BillingWebhookInvoiceSchema.optional(),
    occurred_at: z.string().datetime(),
  })
  .strict();
export type VerifiedBillingWebhookEvent = z.infer<typeof VerifiedBillingWebhookEventSchema>;

export const BillingCheckoutRequestSchema = z
  .object({
    provider: z.string().trim().min(1).max(64).default("razorpay"),
    plan_code: z.string().trim().min(1).max(64),
    currency: CurrencyCode.default("INR"),
    seat_count: z.number().int().min(1).max(10_000).optional(),
    customer_email: z.string().email().optional(),
  })
  .strict();
export type BillingCheckoutRequest = z.infer<typeof BillingCheckoutRequestSchema>;

export interface BillingCheckoutResult {
  provider: string;
  provider_subscription_id: string;
  checkout_url: string | null;
  status: string;
  currency: CurrencyCode;
  plan_code: string;
  plan_version: number;
}

export interface ProviderSubscriptionSnapshot {
  provider: string;
  provider_subscription_id: string;
  state: SubscriptionState;
  plan_code?: string;
  current_period_start?: string;
  current_period_end?: string;
  cancel_at_period_end?: boolean;
  raw_status: string;
}

export const BillingCancelRequestSchema = z
  .object({
    cancel_at_period_end: z.boolean().default(true),
    reason: z.string().trim().min(3).max(500).default("Customer requested cancellation"),
  })
  .strict();
export type BillingCancelRequest = z.infer<typeof BillingCancelRequestSchema>;
