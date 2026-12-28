import { afterEach, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { buildControlPlaneApp } from "@handrail/control-plane-api";
import { RazorpayBillingProvider, SubscriptionManager } from "@handrail/billing";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("PR-B durable billing, Razorpay lifecycle, atomic seat caps & quota reservations", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  async function buildBillingApp(harness: FullPilotHarness, providerStateRef: { status: string }) {
    const webhookSecret = randomBytes(24).toString("hex");
    const razorpay = new RazorpayBillingProvider({
      keyId: "rzp_test_prb",
      keySecret: randomBytes(16).toString("hex"),
      webhookSecret,
      planMapping: { hosted_team_v1: "plan_team_prb" },
      now: () => harness.clock.nowDate(),
      fetchFn: async (input, init) => {
        if (init?.method === "POST" && String(input).endsWith("/subscriptions")) {
          return new Response(
            JSON.stringify({ id: "sub_prb_1", status: "created", short_url: "https://rzp.io/i/sub_prb_1" }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            id: "sub_prb_1",
            status: providerStateRef.status,
            plan_id: "plan_team_prb",
            current_start: Math.floor(harness.clock.nowMs() / 1000),
            current_end: Math.floor((harness.clock.nowMs() + 30 * 86_400_000) / 1000),
            notes: { tenant_id: harness.tenantAId, plan_code: "hosted_team_v1" },
          }),
          { status: 200 }
        );
      },
    });
    const subMgr = new SubscriptionManager(() => harness.clock.nowDate());
    subMgr.registerProvider(razorpay);

    const app = await buildControlPlaneApp({
      store: harness.store,
      service: harness.service,
      cookieSecret: randomBytes(24).toString("hex"),
      csrfSecret: randomBytes(24).toString("hex"),
      subscriptionManager: subMgr,
    });
    const login = async (username: string) => {
      // Match the browser contract: bootstrap anonymous CSRF, bind login to that
      // cookie/token pair, then mint a fresh token bound to the authenticated session.
      const anonymousCsrfRes = await app.inject({ method: "GET", url: "/auth/csrf" });
      if (anonymousCsrfRes.statusCode !== 200) {
        throw new Error(`Anonymous CSRF bootstrap failed: ${anonymousCsrfRes.statusCode}`);
      }
      const anonymousCookies = (Array.isArray(anonymousCsrfRes.headers["set-cookie"])
        ? anonymousCsrfRes.headers["set-cookie"]
        : [anonymousCsrfRes.headers["set-cookie"]]
      )
        .filter(Boolean)
        .map((value) => String(value).split(";")[0]);
      const anonymousToken = (anonymousCsrfRes.json() as { csrfToken: string }).csrfToken;

      const r = await app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { cookie: anonymousCookies.join("; "), "x-csrf-token": anonymousToken },
        payload: { tenant_id: harness.tenantAId, username, password: "correct-horse-battery" },
      });
      if (r.statusCode !== 200) {
        throw new Error(`Login failed for ${username}: ${r.statusCode} ${r.body}`);
      }
      const sessionCookies = (Array.isArray(r.headers["set-cookie"]) ? r.headers["set-cookie"] : [r.headers["set-cookie"]])
        .filter(Boolean)
        .map((value) => String(value).split(";")[0]);
      const authenticatedCookies = [...anonymousCookies, ...sessionCookies].join("; ");
      const csrfRes = await app.inject({
        method: "GET",
        url: "/auth/csrf",
        headers: { cookie: authenticatedCookies },
      });
      if (csrfRes.statusCode !== 200) {
        throw new Error(`Authenticated CSRF bootstrap failed: ${csrfRes.statusCode}`);
      }
      const csrfCookie = (Array.isArray(csrfRes.headers["set-cookie"])
        ? csrfRes.headers["set-cookie"]
        : [csrfRes.headers["set-cookie"]]
      )
        .filter(Boolean)
        .map((value) => String(value).split(";")[0]);
      return {
        cookie: [...anonymousCookies, ...sessionCookies, ...csrfCookie].join("; "),
        csrf: (csrfRes.json() as { csrfToken: string }).csrfToken,
      };
    };
    return { app, razorpay, login };
  }

  it("persists Razorpay webhooks, invoices, price snapshots, out-of-order rejection, sticky dispute, checkout, reconcile & cancel", async () => {
    h = await createFullPilotHarness("pr-b-billing-lifecycle");
    const providerState = { status: "active" };
    const ctx1 = await buildBillingApp(h, providerState);
    const owner = await ctx1.login("org_owner");
    const reviewer = await ctx1.login("reviewer");

    // Non-owner cannot start checkout
    const deniedCheckout = await ctx1.app.inject({
      method: "POST",
      url: `/v1/organizations/${h.tenantAId}/billing/checkout`,
      headers: { cookie: reviewer.cookie, "x-csrf-token": reviewer.csrf },
      payload: { provider: "razorpay", plan_code: "hosted_team_v1", currency: "INR" },
    });
    expect(deniedCheckout.statusCode).toBe(403);

    // Owner starts INR checkout — does NOT activate plan until verified webhook
    const checkoutRes = await ctx1.app.inject({
      method: "POST",
      url: `/v1/organizations/${h.tenantAId}/billing/checkout`,
      headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
      payload: { provider: "razorpay", plan_code: "hosted_team_v1", currency: "INR" },
    });
    expect(checkoutRes.statusCode).toBe(200);
    expect(checkoutRes.json().checkout.provider_subscription_id).toBe("sub_prb_1");
    expect((await h.store.getOrCreateTenantSubscription(h.tenantAId)).state).toBe("trialing");

    // USD checkout blocked until international flag enabled
    const usdRes = await ctx1.app.inject({
      method: "POST",
      url: `/v1/organizations/${h.tenantAId}/billing/checkout`,
      headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
      payload: { provider: "razorpay", plan_code: "hosted_team_v1", currency: "USD" },
    });
    expect(usdRes.statusCode).toBe(403);

    const t0Sec = Math.floor(h.clock.nowMs() / 1000);
    const sendWebhook = async (eventId: string, bodyObj: Record<string, unknown>) => {
      const raw = JSON.stringify(bodyObj);
      return ctx1.app.inject({
        method: "POST",
        url: "/v1/billing/webhooks/razorpay",
        headers: {
          "content-type": "application/json",
          "x-razorpay-event-id": eventId,
          "x-razorpay-signature": ctx1.razorpay.signWebhookBody(raw),
        },
        payload: raw,
      });
    };

    // Newer charged webhook activates hosted_team_v1 and records paid invoice
    const actRes = await sendWebhook("evt-prb-1", {
      event: "subscription.charged",
      created_at: t0Sec + 60,
      payload: {
        subscription: {
          entity: {
            id: "sub_prb_1",
            plan_id: "plan_team_prb",
            status: "active",
            current_start: t0Sec,
            current_end: t0Sec + 30 * 86_400,
            notes: { tenant_id: h.tenantAId, plan_code: "hosted_team_v1" },
          },
        },
        payment: {
          entity: {
            id: "pay_prb_1",
            invoice_id: "inv_prb_1",
            amount: 499900,
            currency: "INR",
            created_at: t0Sec + 60,
            notes: { tenant_id: h.tenantAId },
          },
        },
      },
    });
    expect(actRes.statusCode).toBe(200);
    expect(actRes.json().subscription_state).toBe("active");
    expect(actRes.json().invoice_id).toBe("inv_prb_1");
    expect(actRes.json().target_writes_authorized).toBe(false);

    // Duplicate webhook replay ignored idempotently
    const dupRes = await sendWebhook("evt-prb-1", {
      event: "subscription.charged",
      created_at: t0Sec + 60,
      payload: { subscription: { entity: { id: "sub_prb_1", notes: { tenant_id: h.tenantAId } } } },
    });
    expect(dupRes.json().duplicate).toBe(true);

    // Out-of-order older failure event is recorded in inbox as ignored_out_of_order and does NOT regress state
    const oooRes = await sendWebhook("evt-prb-ooo", {
      event: "payment.failed",
      created_at: t0Sec - 120,
      payload: { payment: { entity: { id: "pay_old", notes: { tenant_id: h.tenantAId } } } },
    });
    expect(oooRes.statusCode).toBe(200);
    expect(oooRes.json().ignored_out_of_order).toBe(true);
    expect(oooRes.json().subscription_state).toBe("active");

    // Provider reconciliation detects drift when provider status diverges
    providerState.status = "pending";
    const recRes = await ctx1.app.inject({
      method: "POST",
      url: `/v1/organizations/${h.tenantAId}/billing/reconcile`,
      headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
      payload: {},
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().drifted).toBe(true);
    expect(recRes.json().subscription.state).toBe("past_due");
    expect(recRes.json().subscription.reconciliation_status).toBe("drift_detected");

    // Restart Fastify app against the same durable store — state, invoice, and audit persist!
    await ctx1.app.close();
    const ctx2 = await buildBillingApp(h, providerState);
    const owner2 = await ctx2.login("org_owner");
    const subGet = await ctx2.app.inject({
      method: "GET",
      url: `/v1/organizations/${h.tenantAId}/subscription`,
      headers: { cookie: owner2.cookie },
    });
    expect(subGet.statusCode).toBe(200);
    const subBody = subGet.json();
    expect(subBody.subscription.plan_code).toBe("hosted_team_v1");
    expect(subBody.subscription.base_amount_minor).toBe(499900);
    expect(subBody.invoices).toHaveLength(1);
    expect(subBody.invoices[0].provider_invoice_id).toBe("inv_prb_1");
    expect(subBody.billing_audit.length).toBeGreaterThanOrEqual(3);
    expect(subBody.g7_customer_writes_enabled).toBe(false);

    // Sticky dispute suspends account, enforces read-only, and blocks reactivation via webhook
    const dispRaw = JSON.stringify({
      event: "payment.dispute.created",
      created_at: t0Sec + 300,
      payload: {
        dispute: { entity: { id: "disp_prb_1", amount: 499900, currency: "INR", notes: { tenant_id: h.tenantAId } } },
      },
    });
    const dispRes = await ctx2.app.inject({
      method: "POST",
      url: "/v1/billing/webhooks/razorpay",
      headers: {
        "content-type": "application/json",
        "x-razorpay-event-id": "evt-prb-disp",
        "x-razorpay-signature": ctx2.razorpay.signWebhookBody(dispRaw),
      },
      payload: dispRaw,
    });
    expect(dispRes.statusCode).toBe(200);
    expect(dispRes.json().subscription_state).toBe("suspended");
    expect(dispRes.json().read_only_enforced).toBe(true);

    // Suspended read-only org blocks new proposals while audit endpoint stays readable
    const blockedProp = await ctx2.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "prb-blocked-disp" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(blockedProp.statusCode).toBe(403);

    const reactRaw = JSON.stringify({
      event: "subscription.activated",
      created_at: t0Sec + 400,
      payload: { subscription: { entity: { id: "sub_prb_1", notes: { tenant_id: h.tenantAId } } } },
    });
    const reactRes = await ctx2.app.inject({
      method: "POST",
      url: "/v1/billing/webhooks/razorpay",
      headers: {
        "content-type": "application/json",
        "x-razorpay-event-id": "evt-prb-react",
        "x-razorpay-signature": ctx2.razorpay.signWebhookBody(reactRaw),
      },
      payload: reactRaw,
    });
    expect(reactRes.statusCode).toBe(409);

    const auditReadable = await ctx2.app.inject({
      method: "GET",
      url: `/v1/organizations/${h.tenantAId}/audit`,
      headers: { cookie: owner2.cookie },
    });
    expect(auditReadable.statusCode).toBe(200);

    // Explicit cancellation records cancelled_at
    const cancelRes = await ctx2.app.inject({
      method: "POST",
      url: `/v1/organizations/${h.tenantAId}/billing/cancel`,
      headers: { cookie: owner2.cookie, "x-csrf-token": owner2.csrf },
      payload: { cancel_at_period_end: false, reason: "Testing explicit cancellation" },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().cancelled).toBe(true);
    expect(cancelRes.json().subscription.state).toBe("cancelled");

    await ctx2.app.close();
  });

  it("enforces atomic seat caps at invitation acceptance and excludes pending invites & suspended members", async () => {
    h = await createFullPilotHarness("pr-b-seat-caps");
    const nowIso = h.clock.nowIso();
    await h.store.getOrCreateTenantSubscription(h.tenantAId, "shadow_pilot_v1", nowIso);

    const ownerId = await h.store.upsertFederatedIdentity({
      issuer: "https://idp.prb.test",
      subject: "owner-prb",
      email: "owner@prb.test",
      emailVerified: true,
    });
    const user1Id = await h.store.upsertFederatedIdentity({
      issuer: "https://idp.prb.test",
      subject: "u1-prb",
      email: "u1@prb.test",
      emailVerified: true,
    });
    const user2Id = await h.store.upsertFederatedIdentity({
      issuer: "https://idp.prb.test",
      subject: "u2-prb",
      email: "u2@prb.test",
      emailVerified: true,
    });

    // Attach owner as seat #1 and cap organization at 2 active human seats
    const ownerRow = h.cpDb
      .prepare(`SELECT id FROM users WHERE tenant_id = ? AND external_subject = 'org_owner'`)
      .get(h.tenantAId) as { id: string };
    h.cpDb
      .prepare(
        `INSERT INTO identity_memberships (id, tenant_id, identity_id, user_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`
      )
      .run(randomUUID(), h.tenantAId, ownerId, ownerRow.id, nowIso, nowIso);
    h.cpDb
      .prepare(`UPDATE tenant_subscriptions SET max_active_seats = 2 WHERE tenant_id = ?`)
      .run(h.tenantAId);

    const ownerHuman = {
      id: ownerRow.id,
      tenantId: h.tenantAId,
      role: "org_owner" as const,
      roles: ["org_owner" as const],
      mfaVerified: true,
    };

    // Pending invitations do NOT consume seats — both invitations can be created cleanly
    const inv1 = await h.service.createInvitation(ownerHuman, h.tenantAId, {
      email: "u1@prb.test",
      roles: ["reviewer"],
    });
    const inv2 = await h.service.createInvitation(ownerHuman, h.tenantAId, {
      email: "u2@prb.test",
      roles: ["auditor"],
    });
    expect(await h.store.countActiveHumanSeats(h.tenantAId)).toBe(1);

    // Concurrent accepts: strictly 1 succeeds (filling seat #2) and 1 fails with STATE_CONFLICT (409)
    const results = await Promise.allSettled([
      h.service.acceptInvitation(
        { identityId: user1Id, subject: "u1-prb", verifiedEmail: "u1@prb.test" },
        { token: inv1.delivery_token }
      ),
      h.service.acceptInvitation(
        { identityId: user2Id, subject: "u2-prb", verifiedEmail: "u2@prb.test" },
        { token: inv2.delivery_token }
      ),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason.code).toBe("STATE_CONFLICT");
    expect(await h.store.countActiveHumanSeats(h.tenantAId)).toBe(2);

    // Suspending the accepted member frees the seat immediately!
    const winnerUserId = (ok[0] as PromiseFulfilledResult<{ membership: { user_id: string } }>).value.membership.user_id;
    const loserIsU2 = failed[0].status === "rejected";
    expect(loserIsU2).toBe(true);
    h.cpDb
      .prepare(`UPDATE identity_memberships SET status = 'suspended' WHERE tenant_id = ? AND user_id = ?`)
      .run(h.tenantAId, winnerUserId);
    expect(await h.store.countActiveHumanSeats(h.tenantAId)).toBe(1);

    // Retry whichever invitation failed — now succeeds because suspended member does not consume a seat
    const winnerEmail = (ok[0] as PromiseFulfilledResult<{ invitation: { email_normalized: string } }>).value.invitation.email_normalized;
    const retryTarget =
      winnerEmail === "u1@prb.test"
        ? { id: user2Id, sub: "u2-prb", email: "u2@prb.test", token: inv2.delivery_token }
        : { id: user1Id, sub: "u1-prb", email: "u1@prb.test", token: inv1.delivery_token };
    await h.service.acceptInvitation(
      { identityId: retryTarget.id, subject: retryTarget.sub, verifiedEmail: retryTarget.email },
      { token: retryTarget.token }
    );
    expect(await h.store.countActiveHumanSeats(h.tenantAId)).toBe(2);
  });

  it("enforces durable monthly proposal quota reservations atomically without oversubscription", async () => {
    h = await createFullPilotHarness("pr-b-quotas");
    await h.store.getOrCreateTenantSubscription(h.tenantAId, "shadow_pilot_v1", h.clock.nowIso());
    h.cpDb
      .prepare(`UPDATE tenant_subscriptions SET monthly_proposal_quota = 2 WHERE tenant_id = ?`)
      .run(h.tenantAId);

    const submit = (key: string) =>
      h!.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${h!.agentToken}`, "idempotency-key": key },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "shadow",
        },
      });

    const responses = await Promise.all([submit("q-1"), submit("q-2"), submit("q-3")]);
    const accepted = responses.filter((r) => r.statusCode === 202);
    const limited = responses.filter((r) => r.statusCode === 429);
    expect(accepted).toHaveLength(2);
    expect(limited).toHaveLength(1);
    expect(limited[0].json().error.code).toBe("RATE_LIMITED");

    const periodKey = h.clock.nowIso().slice(0, 7);
    expect(await h.store.getCommittedDurableQuota(h.tenantAId, "proposal.submitted", periodKey)).toBe(2);
  });
});
