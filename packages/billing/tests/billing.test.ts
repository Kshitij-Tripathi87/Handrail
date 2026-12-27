import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "@handrail/billing-contracts";
import {
  MockBillingProvider,
  addOneCalendarMonthUtc,
  loadBillingPricingConfig,
  quoteMonthlySeats,
  QuotaReservationManager,
  SubscriptionManager,
  UsageLedger,
} from "../src/index.js";

describe("@handrail/billing Gate G5 (usage idempotency, quota races, verified webhooks, G7 separation)", () => {
  const tenantId = randomUUID();

  it("calculates monthly active-human-seat pricing using integer minor units", () => {
    const config = loadBillingPricingConfig({
      HANDRAIL_BILLING_CURRENCY: "INR",
      HANDRAIL_PRICE_HOSTED_TEAM_V1_SEAT_MONTHLY_MINOR: "125000",
    });
    const quote = quoteMonthlySeats(DEFAULT_PLANS.hosted_team_v1, 3, {
      currency: config.currency,
      seatPriceMinor: config.monthlySeatPricesMinor.hosted_team_v1,
    });
    expect(quote.billing_model).toBe("per_active_human_seat");
    expect(quote.billing_interval).toBe("month");
    expect(quote.currency).toBe("INR");
    expect(quote.billable_seats).toBe(3);
    expect(quote.max_active_seats).toBe(50);
    expect(quote.monthly_subtotal_minor).toBe(375000);
    expect(quote.target_writes_authorized).toBe(false);
  });

  it("advances subscription periods by a calendar month and clamps month ends", () => {
    expect(addOneCalendarMonthUtc(new Date("2027-01-31T15:30:00.000Z")).toISOString()).toBe("2027-02-28T15:30:00.000Z");
    expect(addOneCalendarMonthUtc(new Date("2028-01-31T15:30:00.000Z")).toISOString()).toBe("2028-02-29T15:30:00.000Z");
    expect(addOneCalendarMonthUtc(new Date("2027-12-31T15:30:00.000Z")).toISOString()).toBe("2028-01-31T15:30:00.000Z");
  });

  it("requires an explicit currency whenever a price is configured", () => {
    expect(() => loadBillingPricingConfig({ HANDRAIL_PRICE_HOSTED_TEAM_V1_SEAT_MONTHLY_MINOR: "125000" })).toThrow(/currency is required/i);
  });

  it("never interprets a missing monthly seat rate as a free plan", () => {
    const config = loadBillingPricingConfig({ HANDRAIL_BILLING_CURRENCY: "USD" });
    const quote = quoteMonthlySeats(DEFAULT_PLANS.shadow_pilot_v1, 2, {
      currency: config.currency,
      seatPriceMinor: config.monthlySeatPricesMinor.shadow_pilot_v1,
    });
    expect(quote.pricing_configured).toBe(false);
    expect(quote.seat_price_minor).toBeNull();
    expect(quote.monthly_subtotal_minor).toBeNull();
  });

  it("rejects malformed currency, negative prices and unsafe subtotal arithmetic", () => {
    expect(() => loadBillingPricingConfig({ HANDRAIL_BILLING_CURRENCY: "US" })).toThrow(/currency/i);
    expect(() => loadBillingPricingConfig({
      HANDRAIL_BILLING_CURRENCY: "USD",
      HANDRAIL_PRICE_HOSTED_TEAM_V1_SEAT_MONTHLY_MINOR: "-1",
    })).toThrow(/non-negative/i);
    expect(() => quoteMonthlySeats(DEFAULT_PLANS.hosted_team_v1, -1, { currency: "USD", seatPriceMinor: 100 })).toThrow(/seats/i);
    expect(() => quoteMonthlySeats(DEFAULT_PLANS.hosted_team_v1, Number.MAX_SAFE_INTEGER, { currency: "USD", seatPriceMinor: 2 })).toThrow(/subtotal/i);
  });

  it("enforces idempotent usage ledger and append-only adjustment corrections", () => {
    const ledger = new UsageLedger(() => new Date("2026-12-26T12:00:00.000Z"));
    const first = ledger.record({
      tenant_id: tenantId,
      idempotency_key: "prop-1",
      event_type: "proposal.submitted",
      kind: "usage",
      quantity: 1,
      unit: "count",
      event_time: "2026-12-26T12:00:00.000Z",
      source: "control-plane-api",
      dimensions: { env: "pilot-shadow" },
      schema_version: 1,
    });
    expect(first.duplicate).toBe(false);

    // Exact replay returns the same ledger event without double-counting
    const replay = ledger.record({
      tenant_id: tenantId,
      idempotency_key: "prop-1",
      event_type: "proposal.submitted",
      kind: "usage",
      quantity: 1,
      unit: "count",
      event_time: "2026-12-26T12:00:00.000Z",
      source: "control-plane-api",
      dimensions: { env: "pilot-shadow" },
      schema_version: 1,
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.event.id).toBe(first.event.id);
    expect(ledger.summarizeByTenant(tenantId)["proposal.submitted"]).toBe(1);

    // Same key with divergent payload fails closed with IDEMPOTENCY_CONFLICT
    expect(() =>
      ledger.record({
        tenant_id: tenantId,
        idempotency_key: "prop-1",
        event_type: "proposal.submitted",
        kind: "usage",
        quantity: 99,
        unit: "count",
        event_time: "2026-12-26T12:00:00.000Z",
        source: "control-plane-api",
        dimensions: { env: "pilot-shadow" },
        schema_version: 1,
      })
    ).toThrow(/different payload/i);

    // Corrections use explicit append-only adjustment events
    ledger.record({
      tenant_id: tenantId,
      idempotency_key: "adj-1",
      event_type: "proposal.submitted",
      kind: "adjustment",
      quantity: -1,
      unit: "count",
      event_time: "2026-12-26T12:05:00.000Z",
      source: "billing-reconcile",
      dimensions: {},
      schema_version: 1,
      adjustment_reason: "No-op proposal credit",
    });
    expect(ledger.summarizeByTenant(tenantId)["proposal.submitted"]).toBe(0);
    expect(ledger.listByTenant(tenantId)).toHaveLength(2);
  });

  it("handles concurrent quota reservations without oversubscription and settles/releases accurately", async () => {
    const quotas = new QuotaReservationManager(() => new Date("2026-12-26T12:00:00.000Z"));
    const attempts = await Promise.all(
      Array.from({ length: 10 }, () =>
        Promise.resolve(
          quotas.reserve({
            tenantId,
            metric: "proposal.submitted",
            periodKey: "2026-12",
            quantity: 1,
            limit: 4,
          })
        )
      )
    );
    const winners = attempts.filter((a) => a.allowed);
    const denied = attempts.filter((a) => !a.allowed);
    expect(winners).toHaveLength(4);
    expect(denied).toHaveLength(6);
    expect(denied.every((d) => d.readOnlyFallback)).toBe(true);
    expect(quotas.getCommitted(tenantId, "proposal.submitted", "2026-12")).toBe(4);

    // Releasing one reservation frees capacity cleanly
    quotas.release(tenantId, winners[0].reservation!.id);
    expect(quotas.getCommitted(tenantId, "proposal.submitted", "2026-12")).toBe(3);

    const next = quotas.reserve({
      tenantId,
      metric: "proposal.submitted",
      periodKey: "2026-12",
      quantity: 1,
      limit: 4,
    });
    expect(next.allowed).toBe(true);
    quotas.settle(tenantId, next.reservation!.id, 1);
    expect(quotas.getCommitted(tenantId, "proposal.submitted", "2026-12")).toBe(4);
  });

  it("verifies webhook signatures, deduplicates replays, handles grace/refund/dispute, and never unlocks G7", () => {
    let nowMs = Date.parse("2026-12-26T12:00:00.000Z");
    const nowFn = () => new Date(nowMs);
    const secret = randomBytes(24).toString("hex");
    const provider = new MockBillingProvider(secret, 300_000, nowFn);
    const subs = new SubscriptionManager(nowFn);
    subs.registerProvider(provider);

    const send = (payload: Record<string, unknown>, sigOverride?: string) => {
      const rawBody = JSON.stringify(payload);
      const ts = Math.floor(nowMs / 1000);
      const sig = sigOverride ?? provider.signPayload(rawBody, ts);
      return subs.processWebhook("mock", {
        rawBody,
        headers: {
          "x-handrail-billing-signature": sig,
          "x-handrail-billing-timestamp": String(ts),
        },
      });
    };

    // Invalid signature fails closed
    expect(() =>
      send(
        {
          provider: "mock",
          provider_event_id: "evt-bad",
          event_type: "subscription.activated",
          tenant_id: tenantId,
          plan_code: "hosted_enterprise_v1",
          occurred_at: new Date(nowMs).toISOString(),
        },
        "0000000000000000000000000000000000000000000000000000000000000000"
      )
    ).toThrow(/signature/i);

    // Upgrading to Enterprise activates plan, yet target_writes_authorized remains strictly false (G7 separation)
    const activated = send({
      provider: "mock",
      provider_event_id: "evt-1",
      event_type: "subscription.activated",
      tenant_id: tenantId,
      plan_code: "hosted_enterprise_v1",
      occurred_at: new Date(nowMs).toISOString(),
    });
    expect(activated.duplicate).toBe(false);
    expect(activated.subscription.state).toBe("active");
    expect(activated.subscription.plan_code).toBe("hosted_enterprise_v1");
    expect(activated.subscription.target_writes_authorized).toBe(false);
    expect(DEFAULT_PLANS.hosted_enterprise_v1.target_writes_authorized).toBe(false);

    // Replayed webhook is deduplicated idempotently
    const replayed = send({
      provider: "mock",
      provider_event_id: "evt-1",
      event_type: "subscription.activated",
      tenant_id: tenantId,
      plan_code: "hosted_enterprise_v1",
      occurred_at: new Date(nowMs).toISOString(),
    });
    expect(replayed.duplicate).toBe(true);

    // Grace period -> expiry -> suspended + read-only
    const grace = send({
      provider: "mock",
      provider_event_id: "evt-2",
      event_type: "subscription.grace_started",
      tenant_id: tenantId,
      grace_until: new Date(nowMs + 60_000).toISOString(),
      occurred_at: new Date(nowMs).toISOString(),
    });
    expect(grace.subscription.state).toBe("grace_period");
    nowMs += 120_000;
    const swept = subs.sweepExpiredGracePeriods(tenantId);
    expect(swept.state).toBe("suspended");
    expect(swept.read_only_enforced).toBe(true);

    // Reactivate then dispute -> suspended + read-only
    send({
      provider: "mock",
      provider_event_id: "evt-3",
      event_type: "payment.succeeded",
      tenant_id: tenantId,
      occurred_at: new Date(nowMs).toISOString(),
    });
    const disputed = send({
      provider: "mock",
      provider_event_id: "evt-4",
      event_type: "charge.disputed",
      tenant_id: tenantId,
      occurred_at: new Date(nowMs).toISOString(),
    });
    expect(disputed.subscription.state).toBe("suspended");
    expect(disputed.subscription.read_only_enforced).toBe(true);

    // Refund also keeps entitlements safely suspended without removing audit trail
    const refunded = send({
      provider: "mock",
      provider_event_id: "evt-5",
      event_type: "charge.refunded",
      tenant_id: tenantId,
      occurred_at: new Date(nowMs).toISOString(),
    });
    expect(refunded.subscription.state).toBe("suspended");
    expect(subs.listAudit(tenantId)).toHaveLength(5);
  });
});
