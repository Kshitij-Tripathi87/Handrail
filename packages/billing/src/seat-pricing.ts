import {
  DEFAULT_PLANS,
  SeatPriceCatalogSchema,
  type PlanDefinition,
  type SeatPriceCatalog,
} from "@handrail/billing-contracts";
import { HandrailError } from "@handrail/contracts";

export interface MonthlySeatPriceQuote {
  pricing_model: "per_active_human_seat";
  billing_interval: "month";
  active_seats: number;
  billable_seats: number;
  minimum_seats: number;
  maximum_seats: number;
  price_configured: boolean;
  currency: string | null;
  unit_amount_minor: number | null;
  monthly_total_minor: number | null;
  over_plan_seat_limit: boolean;
}

/** Parses an operator-managed monthly price catalog. Unconfigured prices stay unknown, never zero. */
export function parseSeatPriceCatalog(raw: string | undefined | null): SeatPriceCatalog {
  if (!raw || raw.trim().length === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("HANDRAIL_BILLING_PRICE_CATALOG_JSON must contain valid JSON");
  }
  const parsed = SeatPriceCatalogSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `HANDRAIL_BILLING_PRICE_CATALOG_JSON is invalid: ${parsed.error.issues[0]?.message ?? "invalid catalog"}`
    );
  }
  for (const [planCode, price] of Object.entries(parsed.data)) {
    if (!Object.hasOwn(DEFAULT_PLANS, planCode)) {
      throw new Error(`HANDRAIL_BILLING_PRICE_CATALOG_JSON references unknown plan '${planCode}'`);
    }
    if (price.minimum_seats > DEFAULT_PLANS[planCode].max_active_seats) {
      throw new Error(`HANDRAIL_BILLING_PRICE_CATALOG_JSON minimum_seats exceeds the cap for '${planCode}'`);
    }
  }
  return parsed.data;
}

/**
 * Uses active tenant-local human memberships. Pending invitations and machine identities are excluded.
 * The returned amount is a monthly run-rate estimate, not an invoice, payment, or entitlement.
 */
export function quoteMonthlySeatPrice(
  plan: Pick<PlanDefinition, "plan_code" | "max_active_seats">,
  activeSeats: number,
  catalog: SeatPriceCatalog
): MonthlySeatPriceQuote {
  if (!Number.isSafeInteger(activeSeats) || activeSeats < 0) {
    throw new HandrailError("INVALID_REQUEST", "Active seat count must be a non-negative safe integer");
  }
  const price = catalog[plan.plan_code];
  const minimumSeats = price?.minimum_seats ?? 1;
  const billableSeats = Math.max(activeSeats, minimumSeats);
  const total = price ? price.unit_amount_minor * billableSeats : null;
  if (total !== null && !Number.isSafeInteger(total)) {
    throw new HandrailError("INVALID_REQUEST", "Monthly seat total exceeds the supported integer range");
  }
  return {
    pricing_model: "per_active_human_seat",
    billing_interval: "month",
    active_seats: activeSeats,
    billable_seats: billableSeats,
    minimum_seats: minimumSeats,
    maximum_seats: plan.max_active_seats,
    price_configured: price !== undefined,
    currency: price?.currency ?? null,
    unit_amount_minor: price?.unit_amount_minor ?? null,
    monthly_total_minor: total,
    over_plan_seat_limit: activeSeats > plan.max_active_seats || billableSeats > plan.max_active_seats,
  };
}
