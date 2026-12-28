import type {
  BillingCheckoutResult,
  PlanDefinition,
  ProviderSubscriptionSnapshot,
  VerifiedBillingWebhookEvent,
} from "@handrail/billing-contracts";

/**
 * Provider-neutral billing/payment adapter contract (Master Plan §§8, 14).
 * Handrail's database remains the single source of truth for entitlements,
 * seat caps, quotas, invoices, and billing audit records.
 */
export interface WebhookVerificationInput {
  rawBody: string;
  headers: Record<string, string | undefined>;
}

export interface CreateCheckoutInput {
  tenantId: string;
  organizationName: string;
  plan: PlanDefinition;
  currency: "INR" | "USD";
  seatCount: number;
  customerEmail?: string;
}

export interface BillingProviderAdapter {
  readonly name: string;
  verifyWebhook(input: WebhookVerificationInput): VerifiedBillingWebhookEvent;
  createCheckoutSession?(input: CreateCheckoutInput): Promise<BillingCheckoutResult>;
  fetchSubscriptionState?(providerSubscriptionId: string): Promise<ProviderSubscriptionSnapshot>;
  cancelSubscription?(
    providerSubscriptionId: string,
    options: { cancelAtPeriodEnd: boolean }
  ): Promise<ProviderSubscriptionSnapshot>;
  extractProviderSubscriptionId?(rawBody: string): string | null;
}
