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
  private readonly disputedTenants = new Set<string>();
  private readonly processedWebhooks = new Set<string>();
  private readonly auditTrail: BillingAuditRecord[] = [];
  private readonly providers = new Map<string, BillingProviderAdapter>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  registerProvider(adapter: BillingProviderAdapter): void {
    this.providers.set(adapter.name, adapter);
  }

  getProvider(providerName: string): BillingProviderAdapter | undefined {
    return this.providers.get(providerName);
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
      billing_interval: plan.billing_interval,
      currency: plan.currency,
      base_amount_minor: plan.base_amount_minor,
      per_seat_amount_minor: plan.per_seat_amount_minor,
      max_active_seats: plan.max_active_seats,
      monthly_proposal_quota: plan.monthly_proposal_quota,
      state: "trialing",
      provider: "none",
      provider_subscription_id: null,
      grace_until: null,
      current_period_start: nowDate.toISOString(),
      current_period_end: periodEnd,
      disputed: false,
      cancel_at_period_end: false,
      cancelled_at: null,
      last_provider_event_at: null,
      last_reconciled_at: null,
      reconciliation_status: "ok",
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

  processWebhook(
    providerName: string,
    input: WebhookVerificationInput
  ): { subscription: TenantSubscription; duplicate: boolean; event: VerifiedBillingWebhookEvent } {
    const adapter = this.providers.get(providerName);
    if (!adapter) {
      throw new HandrailError("NOT_FOUND", `Billing provider '${providerName}' is not registered`);
    }
    const event = adapter.verifyWebhook(input);
    const dedupeKey = `${event.provider}:${event.provider_event_id}`;
    if (this.processedWebhooks.has(dedupeKey)) {
      return {
        subscription: this.getOrCreateSubscription(event.tenant_id),
        duplicate: true,
        event,
      };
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
        if (current.state === "cancelled" || this.disputedTenants.has(current.tenant_id)) {
          throw new HandrailError(
            "STATE_CONFLICT",
            `Subscription in '${current.state}' state (or under active dispute) cannot be reactivated via webhook`
          );
        }
        nextState = "active";
        graceUntil = null;
        readOnly = false;
        break;
      case "payment.succeeded":
        if (current.state === "cancelled" || this.disputedTenants.has(current.tenant_id)) {
          throw new HandrailError(
            "STATE_CONFLICT",
            `Subscription in '${current.state}' state (or under active dispute) cannot be reactivated by payment.succeeded`
          );
        }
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
        this.disputedTenants.add(current.tenant_id);
        nextState = "suspended";
        readOnly = true;
        break;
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
      billing_interval: plan.billing_interval,
      currency: plan.currency,
      base_amount_minor: plan.base_amount_minor,
      per_seat_amount_minor: plan.per_seat_amount_minor,
      max_active_seats: plan.max_active_seats,
      monthly_proposal_quota: plan.monthly_proposal_quota,
      state: nextState,
      provider: event.provider,
      provider_subscription_id: event.provider_subscription_id ?? current.provider_subscription_id,
      grace_until: graceUntil,
      disputed: current.disputed || event.event_type === "charge.disputed",
      cancel_at_period_end: event.cancel_at_period_end ?? current.cancel_at_period_end,
      cancelled_at: event.event_type === "subscription.cancelled" ? event.occurred_at : current.cancelled_at,
      last_provider_event_at: event.occurred_at,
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
