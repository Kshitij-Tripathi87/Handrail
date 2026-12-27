import { DEFAULT_PLANS, type PlanDefinition } from "@handrail/billing-contracts";

export interface BillingPricingConfig {
  currency: string;
  monthlySeatPricesMinor: Record<string, number | null>;
}
export interface MonthlySeatQuote {
  billing_model: "per_active_human_seat";
  billing_interval: "month";
  currency: string;
  billable_seats: number;
  max_active_seats: number;
  seats_remaining: number;
  seat_price_minor: number | null;
  monthly_subtotal_minor: number | null;
  pricing_configured: boolean;
  taxes_included: false;
  target_writes_authorized: false;
}

/** Price values are integer minor units. Missing prices are explicit, never treated as zero. */
export function loadBillingPricingConfig(env: Record<string, string | undefined>): BillingPricingConfig {
  const configuredCurrency = env.HANDRAIL_BILLING_CURRENCY?.trim();
  const anySeatPriceConfigured = Object.keys(DEFAULT_PLANS).some((planCode) => {
    const key = `HANDRAIL_PRICE_${planCode.toUpperCase()}_SEAT_MONTHLY_MINOR`;
    return Boolean(env[key]?.trim());
  });
  if (anySeatPriceConfigured && !configuredCurrency) {
    throw new Error("HANDRAIL_BILLING_CURRENCY is required when monthly seat prices are configured");
  }
  const currency = (configuredCurrency || "USD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("HANDRAIL_BILLING_CURRENCY must be a three-letter ISO currency code");
  const monthlySeatPricesMinor: Record<string, number | null> = {};
  for (const planCode of Object.keys(DEFAULT_PLANS)) {
    const key = `HANDRAIL_PRICE_${planCode.toUpperCase()}_SEAT_MONTHLY_MINOR`;
    const raw = env[key]?.trim();
    if (!raw) { monthlySeatPricesMinor[planCode] = null; continue; }
    if (!/^(0|[1-9][0-9]*)$/.test(raw)) throw new Error(`${key} must be a non-negative integer in minor currency units`);
    const amount = Number(raw);
    if (!Number.isSafeInteger(amount)) throw new Error(`${key} exceeds the safe integer range`);
    monthlySeatPricesMinor[planCode] = amount;
  }
  return { currency, monthlySeatPricesMinor };
}

export function addOneCalendarMonthUtc(value: Date): Date {
  if (!Number.isFinite(value.getTime())) throw new Error("Billing period start must be a valid date");
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth() + 1;
  const lastDayOfTargetMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(value.getUTCDate(), lastDayOfTargetMonth), value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds(), value.getUTCMilliseconds()));
}

export function quoteMonthlySeats(
  plan: PlanDefinition,
  billableSeats: number,
  price: { currency: string; seatPriceMinor: number | null }
): MonthlySeatQuote {
  if (!Number.isSafeInteger(billableSeats) || billableSeats < 0) throw new Error("Billable seats must be a non-negative safe integer");
  if (!/^[A-Z]{3}$/.test(price.currency)) throw new Error("Billing currency must be a three-letter ISO currency code");
  if (price.seatPriceMinor !== null && (!Number.isSafeInteger(price.seatPriceMinor) || price.seatPriceMinor < 0)) {
    throw new Error("Monthly seat price must be a non-negative safe integer or null");
  }
  const subtotal = price.seatPriceMinor === null ? null : billableSeats * price.seatPriceMinor;
  if (subtotal !== null && !Number.isSafeInteger(subtotal)) throw new Error("Monthly seat subtotal exceeds the safe integer range");
  return {
    billing_model: "per_active_human_seat",
    billing_interval: "month",
    currency: price.currency,
    billable_seats: billableSeats,
    max_active_seats: plan.max_active_seats,
    seats_remaining: Math.max(0, plan.max_active_seats - billableSeats),
    seat_price_minor: price.seatPriceMinor,
    monthly_subtotal_minor: subtotal,
    pricing_configured: price.seatPriceMinor !== null,
    taxes_included: false,
    target_writes_authorized: false,
  };
}
