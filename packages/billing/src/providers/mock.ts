import { createHmac, timingSafeEqual } from "node:crypto";
import {
  VerifiedBillingWebhookEventSchema,
  type VerifiedBillingWebhookEvent,
} from "@handrail/billing-contracts";
import { HandrailError } from "@handrail/contracts";
import type { BillingProviderAdapter, WebhookVerificationInput } from "./provider.js";

/**
 * Deterministic HMAC-SHA256 mock payment provider adapter for local/CI qualification.
 * Verifies exact signature + replay window freshness before trusting any billing event.
 */
export class MockBillingProvider implements BillingProviderAdapter {
  readonly name = "mock";

  constructor(
    private readonly webhookSecret: string,
    private readonly maxSkewMs = 5 * 60 * 1000,
    private readonly now: () => Date = () => new Date()
  ) {
    if (!webhookSecret || webhookSecret.length < 16) {
      throw new Error("MockBillingProvider requires a webhookSecret of at least 16 characters");
    }
  }

  signPayload(rawBody: string, timestampSec: number): string {
    return createHmac("sha256", this.webhookSecret)
      .update(`${timestampSec}.${rawBody}`, "utf8")
      .digest("hex");
  }

  verifyWebhook(input: WebhookVerificationInput): VerifiedBillingWebhookEvent {
    let sig: string | undefined;
    let tsRaw: string | undefined;
    for (const [k, v] of Object.entries(input.headers)) {
      const lower = k.toLowerCase();
      if (lower === "x-handrail-billing-signature") sig = v;
      else if (lower === "x-handrail-billing-timestamp") tsRaw = v;
    }
    if (!sig || !tsRaw) {
      throw new HandrailError("UNAUTHENTICATED", "Missing billing webhook signature or timestamp header");
    }
    const trimmedTs = tsRaw.trim();
    if (!/^\d{1,12}$/.test(trimmedTs)) {
      throw new HandrailError("UNAUTHENTICATED", "Billing webhook timestamp is stale or invalid");
    }
    const tsSec = Number.parseInt(trimmedTs, 10);
    if (!Number.isSafeInteger(tsSec) || Math.abs(this.now().getTime() - tsSec * 1000) > this.maxSkewMs) {
      throw new HandrailError("UNAUTHENTICATED", "Billing webhook timestamp is stale or invalid");
    }
    const expected = this.signPayload(input.rawBody, tsSec);
    const sigBuf = Buffer.from(sig, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid billing webhook signature");
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(input.rawBody);
    } catch {
      throw new HandrailError("INVALID_REQUEST", "Billing webhook payload is not valid JSON");
    }
    const parsed = VerifiedBillingWebhookEventSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid billing webhook event");
    }
    if (parsed.data.provider !== this.name) {
      throw new HandrailError("INVALID_REQUEST", `Webhook provider mismatch: expected '${this.name}'`);
    }
    return parsed.data;
  }
}
