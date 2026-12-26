import type { VerifiedBillingWebhookEvent } from "@handrail/billing-contracts";

/**
 * Provider-neutral billing/payment adapter contract (Master Plan §§8, 14).
 * No provider merchant account or credentials are assumed; Razorpay or other
 * live gateways are added only after explicit provider selection.
 */
export interface WebhookVerificationInput {
  rawBody: string;
  headers: Record<string, string | undefined>;
}

export interface BillingProviderAdapter {
  readonly name: string;
  verifyWebhook(input: WebhookVerificationInput): VerifiedBillingWebhookEvent;
}
