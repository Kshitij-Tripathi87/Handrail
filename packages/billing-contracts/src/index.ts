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

export const SubscriptionState = z.enum([
  "trialing",
  "active",
  "past_due",
  "grace_period",
  "suspended",
  "cancelled",
]);
export type SubscriptionState = z.infer<typeof SubscriptionState>;

export const SeatPriceEntrySchema = z.object({
  /** Price in the currency's minor unit (e.g. paise for INR, cents for USD). */
  unit_amount_minor: z.number().int().safe().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  billing_interval: z.literal("month").default("month"),
  minimum_seats: z.number().int().positive().default(1),
}).strict();
export const SeatPriceCatalogSchema = z.record(SeatPriceEntrySchema);
export type SeatPriceEntry = z.infer<typeof SeatPriceEntrySchema>;
export type SeatPriceCatalog = z.infer<typeof SeatPriceCatalogSchema>;

export interface PlanDefinition {
  plan_code: string;
  plan_version: number;
  display_name: string;
  monthly_proposal_quota: number;
  max_active_edges: number;
  max_active_seats: number;
  evidence_retention_days: number;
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
    monthly_proposal_quota: 10_000,
    max_active_edges: 1,
    max_active_seats: 10,
    evidence_retention_days: 14,
    target_writes_authorized: false,
  },
  hosted_team_v1: {
    plan_code: "hosted_team_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Team",
    monthly_proposal_quota: 100_000,
    max_active_edges: 5,
    max_active_seats: 50,
    evidence_retention_days: 90,
    target_writes_authorized: false,
  },
  hosted_enterprise_v1: {
    plan_code: "hosted_enterprise_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Enterprise",
    monthly_proposal_quota: 1_000_000,
    max_active_edges: 25,
    max_active_seats: 500,
    evidence_retention_days: 365,
    target_writes_authorized: false,
  },
};

export interface TenantSubscription {
  id: string;
  tenant_id: string;
  plan_code: string;
  plan_version: number;
  state: SubscriptionState;
  provider: string;
  provider_subscription_id: string | null;
  grace_until: string | null;
  current_period_start: string;
  current_period_end: string;
  /** Enforced server-side: quota/billing issues degrade to safe read-only mode, never weakening safety. */
  read_only_enforced: boolean;
  /** Always false regardless of paid plan; Gate G7 is a separate signed launch decision. */
  readonly target_writes_authorized: false;
  updated_at: string;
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

export const VerifiedBillingWebhookEventSchema = z
  .object({
    provider: z.string().min(1).max(64),
    provider_event_id: z.string().min(1).max(256),
    event_type: BillingWebhookEventType,
    tenant_id: z.string().uuid(),
    plan_code: z.string().min(1).max(64).optional(),
    amount_minor: z.number().int().nonnegative().optional(),
    currency: z.string().length(3).optional(),
    grace_until: z.string().datetime().optional(),
    occurred_at: z.string().datetime(),
  })
  .strict();
export type VerifiedBillingWebhookEvent = z.infer<typeof VerifiedBillingWebhookEventSchema>;
