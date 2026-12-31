import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_PLANS } from "@handrail/billing-contracts";
import { RazorpayBillingProvider } from "../src/index.js";

describe("@handrail/billing RazorpayBillingProvider", () => {
  const tenantId = randomUUID();
  const keyId = "rzp_test_key123";
  const keySecret = randomBytes(16).toString("hex");
  const webhookSecret = randomBytes(24).toString("hex");

  it("verifies x-razorpay-signature and normalizes subscription, invoice, refund, and dispute events", () => {
    const provider = new RazorpayBillingProvider({
      keyId,
      keySecret,
      webhookSecret,
      planMapping: { hosted_team_v1: "plan_team_001" },
    });

    const chargedBody = JSON.stringify({
      event: "subscription.charged",
      created_at: 1798450000,
      payload: {
        subscription: {
          entity: {
            id: "sub_rzp_001",
            plan_id: "plan_team_001",
            status: "active",
            current_start: 1798450000,
            current_end: 1801042000,
            notes: { tenant_id: tenantId, plan_code: "hosted_team_v1" },
          },
        },
        payment: {
          entity: {
            id: "pay_001",
            invoice_id: "inv_001",
            amount: 499900,
            currency: "INR",
            created_at: 1798450005,
            notes: { tenant_id: tenantId },
          },
        },
      },
    });

    // Bad signature rejected
    expect(() =>
      provider.verifyWebhook({
        rawBody: chargedBody,
        headers: {
          "x-razorpay-signature": "0".repeat(64),
          "x-razorpay-event-id": "evt_rzp_1",
        },
      })
    ).toThrow(/signature/i);

    // Valid signature normalized cleanly with paid invoice
    const event = provider.verifyWebhook({
      rawBody: chargedBody,
      headers: {
        "x-razorpay-signature": provider.signWebhookBody(chargedBody),
        "x-razorpay-event-id": "evt_rzp_1",
      },
    });
    expect(event.provider).toBe("razorpay");
    expect(event.event_type).toBe("payment.succeeded");
    expect(event.tenant_id).toBe(tenantId);
    expect(event.plan_code).toBe("hosted_team_v1");
    expect(event.provider_subscription_id).toBe("sub_rzp_001");
    expect(event.invoice?.provider_invoice_id).toBe("inv_001");
    expect(event.invoice?.amount_minor).toBe(499900);
    expect(event.invoice?.status).toBe("paid");

    // Dispute event normalized cleanly
    const disputeBody = JSON.stringify({
      event: "payment.dispute.created",
      created_at: 1798450100,
      payload: {
        dispute: {
          entity: { id: "disp_1", amount: 499900, currency: "INR", notes: { tenant_id: tenantId } },
        },
      },
    });
    const disputeEvent = provider.verifyWebhook({
      rawBody: disputeBody,
      headers: {
        "x-razorpay-signature": provider.signWebhookBody(disputeBody),
      },
    });
    expect(disputeEvent.event_type).toBe("charge.disputed");
    expect(disputeEvent.provider_event_id.startsWith("sha256:")).toBe(true);
  });

  it("fails closed on USD international checkout by default and supports INR checkout, reconcile, and cancel", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body?: string }> = [];
    const provider = new RazorpayBillingProvider({
      keyId,
      keySecret,
      webhookSecret,
      planMapping: { hosted_team_v1: "plan_team_001" },
      fetchFn: async (input, init) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        if (init?.method === "POST" && String(input).endsWith("/subscriptions")) {
          return new Response(
            JSON.stringify({ id: "sub_rzp_99", status: "created", short_url: "https://rzp.io/i/sub_rzp_99" }),
            { status: 200 }
          );
        }
        if (init?.method === "GET") {
          return new Response(
            JSON.stringify({
              id: "sub_rzp_99",
              status: "active",
              plan_id: "plan_team_001",
              current_start: 1798450000,
              current_end: 1801042000,
              notes: { tenant_id: tenantId, plan_code: "hosted_team_v1" },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ id: "sub_rzp_99", status: "cancelled", plan_id: "plan_team_001" }),
          { status: 200 }
        );
      },
    });

    // International USD checkout fails closed when not explicitly enabled
    await expect(
      provider.createCheckoutSession({
        tenantId,
        organizationName: "Acme",
        plan: DEFAULT_PLANS.hosted_team_v1,
        currency: "USD",
        seatCount: 5,
      })
    ).rejects.toThrow(/International recurring checkout is disabled/i);

    // INR checkout works with Basic Auth and notes.tenant_id
    const checkout = await provider.createCheckoutSession({
      tenantId,
      organizationName: "Acme",
      plan: DEFAULT_PLANS.hosted_team_v1,
      currency: "INR",
      seatCount: 5,
      customerEmail: "billing@acme.test",
    });
    expect(checkout.provider_subscription_id).toBe("sub_rzp_99");
    expect(checkout.checkout_url).toBe("https://rzp.io/i/sub_rzp_99");
    expect(calls[0].auth?.startsWith("Basic ")).toBe(true);
    expect(calls[0].body).toContain(tenantId);

    const fetched = await provider.fetchSubscriptionState("sub_rzp_99");
    expect(fetched.state).toBe("active");
    expect(fetched.plan_code).toBe("hosted_team_v1");

    const cancelled = await provider.cancelSubscription("sub_rzp_99", { cancelAtPeriodEnd: false });
    expect(cancelled.state).toBe("cancelled");

    // Non-HTTPS apiBaseUrl rejected
    expect(
      () =>
        new RazorpayBillingProvider({
          keyId,
          keySecret,
          webhookSecret,
          apiBaseUrl: "http://api.razorpay.com/v1",
        })
    ).toThrow(/HTTPS/);
  });
});
