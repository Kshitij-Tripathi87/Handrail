import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "@handrail/billing-contracts";
import { parseSeatPriceCatalog, quoteMonthlySeatPrice } from "../src/seat-pricing.js";

describe("monthly active-seat pricing", () => {
  it("calculates a monthly total using currency minor units", () => {
    const catalog = parseSeatPriceCatalog(JSON.stringify({
      hosted_team_v1: { unit_amount_minor: 125000, currency: "INR", billing_interval: "month" },
    }));
    const quote = quoteMonthlySeatPrice(DEFAULT_PLANS.hosted_team_v1, 4, catalog);
    expect(quote).toMatchObject({
      pricing_model: "per_active_human_seat",
      billing_interval: "month",
      active_seats: 4,
      billable_seats: 4,
      currency: "INR",
      unit_amount_minor: 125000,
      monthly_total_minor: 500000,
      over_plan_seat_limit: false,
    });
  });

  it("applies the minimum seat commitment", () => {
    const catalog = parseSeatPriceCatalog(JSON.stringify({
      hosted_team_v1: { unit_amount_minor: 2500, currency: "USD", minimum_seats: 3 },
    }));
    const quote = quoteMonthlySeatPrice(DEFAULT_PLANS.hosted_team_v1, 1, catalog);
    expect(quote.billable_seats).toBe(3);
    expect(quote.monthly_total_minor).toBe(7500);
  });

  it("never invents a zero price for an unconfigured plan", () => {
    const quote = quoteMonthlySeatPrice(DEFAULT_PLANS.hosted_team_v1, 2, {});
    expect(quote.price_configured).toBe(false);
    expect(quote.monthly_total_minor).toBeNull();
  });

  it("warns when active seats exceed the plan cap", () => {
    const catalog = parseSeatPriceCatalog(JSON.stringify({
      hosted_team_v1: { unit_amount_minor: 100, currency: "USD" },
    }));
    const quote = quoteMonthlySeatPrice(DEFAULT_PLANS.hosted_team_v1, 51, catalog);
    expect(quote.over_plan_seat_limit).toBe(true);
    expect(quote.monthly_total_minor).toBe(5100);
  });

  it("rejects malformed, unknown-plan and out-of-range price configuration", () => {
    expect(() => parseSeatPriceCatalog("{invalid")).toThrow(/valid JSON/i);
    expect(() => parseSeatPriceCatalog(JSON.stringify({
      unknown_plan: { unit_amount_minor: 100, currency: "USD" },
    }))).toThrow(/unknown plan/i);
    expect(() => parseSeatPriceCatalog(JSON.stringify({
      hosted_team_v1: { unit_amount_minor: -1, currency: "USD" },
    }))).toThrow();
    expect(() => parseSeatPriceCatalog(JSON.stringify({
      hosted_team_v1: { unit_amount_minor: 100, currency: "USD", minimum_seats: 100 },
    }))).toThrow(/exceeds the cap/i);
  });
});
