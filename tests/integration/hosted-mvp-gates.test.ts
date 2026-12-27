import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from "node:crypto";
import { MockBillingProvider, SubscriptionManager, UsageLedger } from "@handrail/billing";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { EncryptedNotificationQueue, InMemoryNotificationProvider } from "@handrail/notifications";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = cryptoSign("sha256", Buffer.from(`${h}.${p}`, "utf8"), privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

function extractCookies(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("Hosted Commercial Control Plane MVP — Gates G1, G2, G3, G4, G5 (Master Plan §12)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  async function buildHostedEnv(name: string) {
    const harness = await createFullPilotHarness(name);
    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "hosted-idp-k1",
      use: "sig",
      alg: "RS256",
    };
    const issuer = "https://idp.hosted.example";
    const clientId = "handrail-hosted-console";
    const redirectUri = "https://console.handrail.example/auth/oidc/callback";

    let nextUser = { sub: "org_owner", email: "owner@acme.test", emailVerified: true, withMfa: true };
    let capturedNonce = "";
    let capturedChallenge = "";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
          }),
          { status: 200 }
        );
      }
      if (url === `${issuer}/jwks`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
      }
      if (url === `${issuer}/token`) {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const challenge = createHash("sha256")
          .update(params.get("code_verifier") ?? "", "ascii")
          .digest("base64url");
        if (challenge !== capturedChallenge) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        const nowSec = Math.floor(harness.clock.nowMs() / 1000);
        const token = signJwt(
          { alg: "RS256", typ: "JWT", kid: "hosted-idp-k1" },
          {
            iss: issuer,
            sub: nextUser.sub,
            aud: clientId,
            nonce: capturedNonce,
            iat: nowSec,
            exp: nowSec + 300,
            auth_time: nowSec,
            amr: nextUser.withMfa ? ["pwd", "mfa"] : ["pwd"],
            email: nextUser.email,
            email_verified: nextUser.emailVerified,
          },
          idpKeys.privateKey
        );
        return new Response(JSON.stringify({ id_token: token }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const billingSecret = randomBytes(24).toString("hex");
    const billingProvider = new MockBillingProvider(billingSecret, 300_000, () => harness.clock.nowDate());
    const subscriptionManager = new SubscriptionManager(() => harness.clock.nowDate());
    subscriptionManager.registerProvider(billingProvider);
    const usageLedger = new UsageLedger(() => harness.clock.nowDate());
    const notificationQueue = new EncryptedNotificationQueue({
      keyId: "notif-k1",
      encryptionKey: randomBytes(32),
      now: () => harness.clock.nowDate(),
    });

    const oidc: OidcConfig = {
      issuer,
      clientId,
      redirectUri,
      tenantId: harness.tenantAId,
      allowOrganizationAdministration: true,
      allowProductionApprovals: false,
      maxMfaAgeSeconds: 900,
      fetchFn: mockFetch,
      now: () => harness.clock.nowMs(),
    };

    const app = await buildControlPlaneApp({
      store: harness.store,
      service: harness.service,
      cookieSecret: randomBytes(24).toString("hex"),
      csrfSecret: randomBytes(24).toString("hex"),
      oidc,
      usageLedger,
      subscriptionManager,
      billingPricing: {
        currency: "USD",
        monthlySeatPricesMinor: {
          shadow_pilot_v1: 1500,
          hosted_team_v1: 2500,
          hosted_enterprise_v1: 5000,
        },
      },
      notificationQueue,
      invitationAcceptBaseUrl: "https://console.handrail.example",
    });

    const oidcLogin = async (u: typeof nextUser) => {
      nextUser = u;
      const start = await app.inject({ method: "GET", url: "/auth/oidc/start" });
      const authUrl = new URL(start.headers.location as string);
      const txCookie = extractCookies(start.headers["set-cookie"]);
      capturedNonce = authUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = authUrl.searchParams.get("code_challenge") ?? "";
      const cb = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=code-1&state=${encodeURIComponent(authUrl.searchParams.get("state") ?? "")}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      const sessCookie = extractCookies(cb.headers["set-cookie"]);
      const csrfRes = await app.inject({ method: "GET", url: "/auth/csrf", headers: { cookie: sessCookie } });
      const csrfCookie = extractCookies(csrfRes.headers["set-cookie"]);
      return {
        callbackStatus: cb.statusCode,
        callbackBody: cb.json(),
        cookie: [sessCookie, csrfCookie].filter(Boolean).join("; "),
        csrf: (csrfRes.json() as { csrfToken: string }).csrfToken,
      };
    };

    return { harness, app, oidcLogin, billingProvider, notificationQueue, usageLedger, subscriptionManager };
  }

  it("G1 & G2: multi-tenant identity discovery, org switching, encrypted one-time invite lifecycle, replay/wrong-email denial, role expiry & global disable", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const env = await buildHostedEnv("hosted-g1-g2");
    h = env.harness;

    try {
      // 1. org_owner signs in via OIDC with fresh MFA -> gets tenantA org_owner session
      const owner = await env.oidcLogin({
        sub: "org_owner",
        email: "owner@acme.test",
        emailVerified: true,
        withMfa: true,
      });
      expect(owner.callbackStatus).toBe(200);
      expect(owner.callbackBody.roles).toContain("org_owner");

      // Cross-tenant probing returns 404 NOT_FOUND (zero existence leak)
      const crossTenant = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantBId}`,
        headers: { cookie: owner.cookie },
      });
      expect(crossTenant.statusCode).toBe(404);
      expect(crossTenant.json().error.code).toBe("NOT_FOUND");

      // 2. Owner invites alice@partner.test with ['reviewer', 'auditor']
      const inviteRes = await env.app.inject({
        method: "POST",
        url: `/v1/organizations/${h.tenantAId}/invitations`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { email: "Alice@Partner.Test", roles: ["reviewer", "auditor"], ttl_hours: 24 },
      });
      expect(inviteRes.statusCode).toBe(201);
      const inviteBody = inviteRes.json() as {
        invitation: { id: string; status: string };
        delivery_token?: string;
        delivery_queued?: boolean;
      };
      const { invitation } = inviteBody;
      // Production hardening: when encrypted notification queue is configured, raw token is NOT echoed in HTTP response
      expect(inviteBody.delivery_queued).toBe(true);
      expect(inviteBody.delivery_token).toBeUndefined();

      // Verify raw token is encrypted at rest in notification queue and delivered out-of-band via provider
      const queuedEnv = env.notificationQueue.listEnvelopes(h.tenantAId)[0];
      const mailProvider = new InMemoryNotificationProvider(() => h!.clock.nowDate());
      const drained = await env.notificationQueue.drainOnce(mailProvider);
      expect(drained.delivered).toHaveLength(1);
      const tokenMatch = /#token=(hr_inv_[0-9a-f]+)/.exec(mailProvider.sent[0].textBody);
      expect(tokenMatch).not.toBeNull();
      const delivery_token = tokenMatch![1];
      expect(JSON.stringify(queuedEnv)).not.toContain(delivery_token);

      // Verify raw token is NOT stored in DB
      const dbInvRow = h.cpDb
        .prepare(`SELECT token_hash FROM organization_invitations WHERE id = ?`)
        .get(invitation.id) as { token_hash: string };
      expect(dbInvRow.token_hash).not.toContain(delivery_token);
      expect(dbInvRow.token_hash).toHaveLength(64);

      // Redacted notification delivery log never leaks raw tokens
      const notifRes = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/notifications`,
        headers: { cookie: owner.cookie },
      });
      expect(notifRes.statusCode).toBe(200);
      expect(notifRes.json().notifications).toHaveLength(1);
      expect(notifRes.body).not.toContain(delivery_token);

      // Duplicate pending invite for same email returns 409 STATE_CONFLICT
      const dupInv = await env.app.inject({
        method: "POST",
        url: `/v1/organizations/${h.tenantAId}/invitations`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { email: "alice@partner.test", roles: ["auditor"] },
      });
      expect(dupInv.statusCode).toBe(409);

      // Machine role is rejected from human role allowlist
      const badRoleInv = await env.app.inject({
        method: "POST",
        url: `/v1/organizations/${h.tenantAId}/invitations`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { email: "bot@partner.test", roles: ["agent"] },
      });
      expect(badRoleInv.statusCode).toBe(400);

      // 3. Wrong verified email cannot accept Alice's invitation
      const wrongUser = await env.oidcLogin({
        sub: "mallory-sub",
        email: "mallory@evil.test",
        emailVerified: true,
        withMfa: true,
      });
      const wrongAccept = await env.app.inject({
        method: "POST",
        url: "/v1/invitations/accept",
        headers: { cookie: wrongUser.cookie, "x-csrf-token": wrongUser.csrf },
        payload: { token: delivery_token },
      });
      expect(wrongAccept.statusCode).toBe(403);

      // 4. Alice signs in via OIDC (unbound identity session initially), accepts invitation once
      const alice = await env.oidcLogin({
        sub: "alice-sub",
        email: "alice@partner.test",
        emailVerified: true,
        withMfa: true,
      });
      expect(alice.callbackStatus).toBe(200);
      expect(alice.callbackBody.tenant_id).toBeNull();

      // Before acceptance, tenant-scoped endpoints fail closed
      const preAcceptMe = await env.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: alice.cookie } });
      expect(preAcceptMe.statusCode).toBe(401);

      const acceptRes = await env.app.inject({
        method: "POST",
        url: "/v1/invitations/accept",
        headers: { cookie: alice.cookie, "x-csrf-token": alice.csrf },
        payload: { token: delivery_token },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json().membership.tenant_id).toBe(h.tenantAId);
      expect(acceptRes.json().membership.roles.sort()).toEqual(["auditor", "reviewer"]);
      const aliceTenantACookie = [
        extractCookies(acceptRes.headers["set-cookie"]),
        alice.cookie.split("; ").find((c) => c.startsWith("_csrf=")) ?? "",
      ]
        .filter(Boolean)
        .join("; ");

      // Replay of consumed token returns 409 STATE_CONFLICT without duplicating grants
      const replayAccept = await env.app.inject({
        method: "POST",
        url: "/v1/invitations/accept",
        headers: { cookie: aliceTenantACookie, "x-csrf-token": alice.csrf },
        payload: { token: delivery_token },
      });
      expect(replayAccept.statusCode).toBe(409);

      // 5. Link Alice into tenantB as well -> verify multi-tenant discovery & explicit org switching
      const aliceId = await h.store.findActiveFederatedIdentityId!("https://idp.hosted.example", "alice-sub");
      const tenantBReviewer = await h.store.getUserBySubject(h.tenantBId, "tenant_b_reviewer");
      await h.store.linkFederatedIdentityToUser!(h.tenantBId, aliceId!, tenantBReviewer!.id);

      const orgsList = await env.app.inject({
        method: "GET",
        url: "/v1/identity/organizations",
        headers: { cookie: aliceTenantACookie },
      });
      expect(orgsList.statusCode).toBe(200);
      expect(orgsList.json().organizations).toHaveLength(2);

      const switchRes = await env.app.inject({
        method: "POST",
        url: "/v1/identity/active-organization",
        headers: { cookie: aliceTenantACookie, "x-csrf-token": alice.csrf },
        payload: { tenant_id: h.tenantBId },
      });
      expect(switchRes.statusCode).toBe(200);
      expect(switchRes.json().active_tenant_id).toBe(h.tenantBId);
      const aliceTenantBCookie = [
        extractCookies(switchRes.headers["set-cookie"]),
        alice.cookie.split("; ").find((c) => c.startsWith("_csrf=")) ?? "",
      ]
        .filter(Boolean)
        .join("; ");

      const meInB = await env.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: aliceTenantBCookie } });
      expect(meInB.statusCode).toBe(200);
      expect(meInB.json().tenant_id).toBe(h.tenantBId);

      // 6. Owner sets expiring role on Alice in tenantA -> expires immediately when clock advances
      const aliceMemberA = (await h.store.getActiveFederatedIdentityMembership!(h.tenantAId, aliceId!))!.user.id;
      const soonExpiry = new Date(h.clock.nowMs() + 60_000).toISOString();
      const setRolesRes = await env.app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/members/${aliceMemberA}/roles`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { roles: ["policy_admin"], reason: "Temporary policy window", expires_at: soonExpiry },
      });
      expect(setRolesRes.statusCode).toBe(200);

      // Advance clock past role expiry (still inside 15-min MFA & 30-min session window)
      h.clock.advanceByMs(120_000);
      const expiredMeA = await env.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: aliceTenantACookie } });
      expect(expiredMeA.statusCode).toBe(403);

      // 7. Global identity disable revokes access across ALL tenants on next request
      await h.store.disableFederatedIdentity!(aliceId!);
      const disabledInB = await env.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: aliceTenantBCookie } });
      expect(disabledInB.statusCode).toBe(401);
    } finally {
      process.env.NODE_ENV = prevEnv;
      await env.app.close();
    }
  });

  it("G3, G4 & G5: stale MFA denied on admin writes, org closing drains work & revokes agents, verified billing webhooks never unlock G7", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const env = await buildHostedEnv("hosted-g3-g4-g5");
    h = env.harness;

    try {
      const owner = await env.oidcLogin({
        sub: "org_owner",
        email: "owner@acme.test",
        emailVerified: true,
        withMfa: true,
      });

      // G5: Submit proposal via agent -> metered in usage ledger; upgrade via verified webhook -> G7 remains disabled!
      const propRes = await env.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "hosted-prop-1" },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "Test metering and close drain",
          mode: "shadow",
        },
      });
      expect(propRes.statusCode).toBe(202);
      const queuedProposalId = propRes.json().proposal_id as string;

      // Signed webhook activates Enterprise plan
      const whPayload = JSON.stringify({
        provider: "mock",
        provider_event_id: "wh-ent-1",
        event_type: "subscription.activated",
        tenant_id: h.tenantAId,
        plan_code: "hosted_enterprise_v1",
        occurred_at: h.clock.nowIso(),
      });
      const ts = Math.floor(h.clock.nowMs() / 1000);
      const badWh = await env.app.inject({
        method: "POST",
        url: "/v1/billing/webhooks/mock",
        headers: {
          "content-type": "application/json",
          "x-handrail-billing-signature": "bad-sig",
          "x-handrail-billing-timestamp": String(ts),
        },
        payload: whPayload,
      });
      expect(badWh.statusCode).toBe(401);

      const goodWh = await env.app.inject({
        method: "POST",
        url: "/v1/billing/webhooks/mock",
        headers: {
          "content-type": "application/json",
          "x-handrail-billing-signature": env.billingProvider.signPayload(whPayload, ts),
          "x-handrail-billing-timestamp": String(ts),
        },
        payload: whPayload,
      });
      expect(goodWh.statusCode).toBe(200);
      expect(goodWh.json().plan_code).toBe("hosted_enterprise_v1");
      expect(goodWh.json().target_writes_authorized).toBe(false);

      // Replay deduplicated cleanly
      const replayWh = await env.app.inject({
        method: "POST",
        url: "/v1/billing/webhooks/mock",
        headers: {
          "content-type": "application/json",
          "x-handrail-billing-signature": env.billingProvider.signPayload(whPayload, ts),
          "x-handrail-billing-timestamp": String(ts),
        },
        payload: whPayload,
      });
      expect(replayWh.statusCode).toBe(200);
      expect(replayWh.json().duplicate).toBe(true);

      // Usage endpoint shows metered proposal; subscription shows G7 strictly disabled
      const usageRes = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/usage`,
        headers: { cookie: owner.cookie },
      });
      expect(usageRes.statusCode).toBe(200);
      expect(usageRes.json().totals_by_metric["proposal.submitted"]).toBe(1);
      expect(usageRes.json().target_writes_authorized).toBe(false);

      const subRes = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/subscription`,
        headers: { cookie: owner.cookie },
      });
      expect(subRes.statusCode).toBe(200);
      expect(subRes.json().g7_customer_writes_enabled).toBe(false);

      // Even on Enterprise plan with org_owner + fresh MFA, target approval remains blocked by Gate G7
      const g7Blocked = await env.app.inject({
        method: "POST",
        url: `/v1/change-proposals/${queuedProposalId}/approve`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { preview_digest: "d1", policy_version: 1, reason: "Attempt G7 bypass via paid plan" },
      });
      expect(g7Blocked.statusCode).toBe(503);
      expect(g7Blocked.json().error.code).toBe("POLICY_UNAVAILABLE");

      // G3: Organization lifecycle transition active -> closing cancels queued proposals, revokes agents, preserves audit
      const closeRes = await env.app.inject({
        method: "POST",
        url: `/v1/organizations/${h.tenantAId}/lifecycle`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { next_status: "closing", reason: "Customer offboarding requested" },
      });
      expect(closeRes.statusCode).toBe(200);
      expect(closeRes.json().profile.lifecycle_status).toBe("closing");
      expect(closeRes.json().cancelledProposalIds).toContain(queuedProposalId);
      expect(closeRes.json().revokedAgentIds.length).toBeGreaterThanOrEqual(1);

      // Audit evidence is preserved after closing
      const auditRes = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/audit`,
        headers: { cookie: owner.cookie },
      });
      expect(auditRes.statusCode).toBe(200);
      expect(
        (auditRes.json().events as Array<{ event_type: string }>).some(
          (e) => e.event_type === "organization.lifecycle_changed"
        )
      ).toBe(true);

      // G4: Advance clock past 15-min MFA window (still within 30-min session) -> reads allowed, admin writes denied!
      h.clock.advanceByMs(16 * 60 * 1000);
      const staleMfaRead = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}`,
        headers: { cookie: owner.cookie },
      });
      expect(staleMfaRead.statusCode).toBe(200);

      const staleMfaWrite = await env.app.inject({
        method: "PATCH",
        url: `/v1/organizations/${h.tenantAId}`,
        headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf },
        payload: { name: "Should Fail Stale MFA" },
      });
      expect(staleMfaWrite.statusCode).toBe(403);
    } finally {
      process.env.NODE_ENV = prevEnv;
      await env.app.close();
    }
  });

  it("Vertical Slice #1: self-service org provisioning -> env/agent setup -> policy simulation -> shadow proposal -> suspended-org fail-closed", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const env = await buildHostedEnv("hosted-vertical-slice");
    h = env.harness;

    try {
      // 1. Fresh OIDC identity with verified email + fresh MFA inspects /auth/identity before creating org
      const founder = await env.oidcLogin({
        sub: "founder-sub-1",
        email: "founder@neworg.test",
        emailVerified: true,
        withMfa: true,
      });
      expect(founder.callbackStatus).toBe(200);
      expect(founder.callbackBody.tenant_id).toBeNull();

      const unboundIdentity = await env.app.inject({
        method: "GET",
        url: "/auth/identity",
        headers: { cookie: founder.cookie },
      });
      expect(unboundIdentity.statusCode).toBe(200);
      expect(unboundIdentity.json().active_tenant_id).toBeNull();
      expect(unboundIdentity.json().verified_email).toBe("founder@neworg.test");
      expect(unboundIdentity.json().organizations).toEqual([]);

      const createOrgRes = await env.app.inject({
        method: "POST",
        url: "/v1/organizations",
        headers: { cookie: founder.cookie, "x-csrf-token": founder.csrf },
        payload: { name: "Aurora FinOps", region: "us-east-1", retention_days: 90 },
      });
      expect(createOrgRes.statusCode).toBe(201);
      const createdOrg = createOrgRes.json() as {
        organization: { tenant_id: string; name: string; lifecycle_status: string };
        default_environment: { id: string; name: string; write_enabled: boolean };
      };
      expect(createdOrg.organization.name).toBe("Aurora FinOps");
      expect(createdOrg.default_environment.name).toBe("pilot-shadow");
      expect(createdOrg.default_environment.write_enabled).toBe(false);

      const founderOrgCookie = [
        extractCookies(createOrgRes.headers["set-cookie"]),
        founder.cookie.split("; ").find((c) => c.startsWith("_csrf=")) ?? "",
      ]
        .filter(Boolean)
        .join("; ");

      // 2. Creating a write-enabled environment is strictly blocked in production while Gate G7 is disabled
      const blockedWriteEnv = await env.app.inject({
        method: "POST",
        url: "/v1/environments",
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: { name: "prod-live", write_enabled: true },
      });
      expect(blockedWriteEnv.statusCode).toBe(403);

      // Creating an additional shadow-only environment succeeds and appears in GET /v1/environments
      const extraEnvRes = await env.app.inject({
        method: "POST",
        url: "/v1/environments",
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: { name: "qa-shadow", write_enabled: false },
      });
      expect(extraEnvRes.statusCode).toBe(201);

      const listEnvs = await env.app.inject({
        method: "GET",
        url: "/v1/environments",
        headers: { cookie: founderOrgCookie },
      });
      expect(listEnvs.statusCode).toBe(200);
      const envNames = (listEnvs.json().environments as Array<{ name: string }>).map((e) => e.name);
      expect(envNames).toContain("pilot-shadow");
      expect(envNames).toContain("qa-shadow");

      // 3. Deterministic policy simulation (shadow vs live lock vs no-op)
      const simShadow = await env.app.inject({
        method: "POST",
        url: `/v1/policies/${createdOrg.default_environment.id}/simulate`,
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: {
          action_name: "customer.set_support_tier",
          mode: "shadow",
          row_count: 1,
          before_row: { customer_id: "cus_101", support_tier: "standard", email: "secret@corp.test" },
          proposed_updates: { support_tier: "priority" },
        },
      });
      expect(simShadow.statusCode).toBe(200);
      expect(simShadow.json().decision).toBe("REQUIRE_APPROVAL");
      expect(simShadow.json().redacted_diff[0].redacted_columns).toContain("email");

      const simLiveBlocked = await env.app.inject({
        method: "POST",
        url: `/v1/policies/${createdOrg.default_environment.id}/simulate`,
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: {
          action_name: "customer.set_support_tier",
          mode: "live",
          row_count: 1,
        },
      });
      expect(simLiveBlocked.statusCode).toBe(200);
      expect(simLiveBlocked.json().decision).toBe("DENY");
      expect(simLiveBlocked.json().rule_id).toBe("shadow_only_lock");

      // 4. Register scoped agent -> strips 'apply' scope for shadow-only environment -> submits real shadow proposal
      const regAgentRes = await env.app.inject({
        method: "POST",
        url: "/v1/agents",
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: {
          client_id: "aurora-triage-agent",
          environment_id: createdOrg.default_environment.id,
          scopes: ["propose", "read", "apply"],
        },
      });
      expect(regAgentRes.statusCode).toBe(201);
      const regAgentBody = regAgentRes.json() as { agent: { scopes: string[] }; token: string };
      expect(regAgentBody.agent.scopes).not.toContain("apply");
      expect(regAgentBody.token.startsWith("hr_ag_")).toBe(true);

      const propRes = await env.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${regAgentBody.token}`, "idempotency-key": "aurora-first-shadow" },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "pilot-shadow",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "First traceable shadow proposal for newly onboarded org",
          mode: "shadow",
        },
      });
      expect(propRes.statusCode).toBe(202);
      const propId = propRes.json().proposal_id as string;

      // Enriched proposal details include execution/attempt/compensation arrays & environment metadata
      const detailRes = await env.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${propId}`,
        headers: { cookie: founderOrgCookie },
      });
      expect(detailRes.statusCode).toBe(200);
      expect(Array.isArray(detailRes.json().executions)).toBe(true);
      expect(Array.isArray(detailRes.json().attempts)).toBe(true);
      expect(detailRes.json().environment.name).toBe("pilot-shadow");

      // 4b. Dynamic DB-backed Edge enrollment -> real Edge heartbeat -> immediate revocation
      const enrollRes = await env.app.inject({
        method: "POST",
        url: `/v1/environments/${createdOrg.default_environment.id}/edges/enroll`,
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: { edge_name: "edge-aurora-01", shadow_only: true, ttl_days: 30 },
      });
      expect(enrollRes.statusCode).toBe(201);
      const enrolledBody = enrollRes.json() as {
        edge: { id: string; edge_id: string; edge_name: string; shadow_only: boolean };
        token: string;
      };
      expect(enrolledBody.token.startsWith("hr_edg_")).toBe(true);
      expect(enrolledBody.edge.edge_name).toBe("edge-aurora-01");
      expect(enrolledBody.edge.shadow_only).toBe(true);

      const hbOk = await env.app.inject({
        method: "POST",
        url: "/edge/v1/heartbeat",
        headers: { authorization: `Bearer ${enrolledBody.token}` },
        payload: {
          edge_id: enrolledBody.edge.edge_id,
          tenant_id: createdOrg.organization.tenant_id,
          environment_id: createdOrg.default_environment.id,
          bundle_version: 1,
          local_kill_switch: false,
          pending_outbox_count: 0,
          sent_at: h.clock.nowIso(),
        },
      });
      expect(hbOk.statusCode).toBe(200);

      const listEdgesRes = await env.app.inject({
        method: "GET",
        url: "/v1/edges",
        headers: { cookie: founderOrgCookie },
      });
      expect(listEdgesRes.statusCode).toBe(200);
      expect(
        (listEdgesRes.json().credentials as Array<{ edge_id: string }>).some(
          (e) => e.edge_id === enrolledBody.edge.edge_id
        )
      ).toBe(true);

      const revokeEdgeRes = await env.app.inject({
        method: "POST",
        url: `/v1/edges/${enrolledBody.edge.id}/revoke`,
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: { reason: "Rotate edge token" },
      });
      expect(revokeEdgeRes.statusCode).toBe(200);

      const hbAfterRevoke = await env.app.inject({
        method: "POST",
        url: "/edge/v1/heartbeat",
        headers: { authorization: `Bearer ${enrolledBody.token}` },
        payload: {
          edge_id: enrolledBody.edge.edge_id,
          tenant_id: createdOrg.organization.tenant_id,
          environment_id: createdOrg.default_environment.id,
          bundle_version: 1,
          local_kill_switch: false,
          pending_outbox_count: 0,
          sent_at: h.clock.nowIso(),
        },
      });
      expect(hbAfterRevoke.statusCode).toBe(401);

      // 4c. Durable usage survives Control Plane restart (fresh empty UsageLedger reads persisted SQLite usage_ledger_events)
      const persistedSummary = await h.store.summarizeDurableUsage!(createdOrg.organization.tenant_id);
      expect(persistedSummary["proposal.submitted"]).toBeGreaterThanOrEqual(1);

      // 5. Security hardening: suspending the organization blocks new agent proposals fail-closed while preserving reads
      const suspendRes = await env.app.inject({
        method: "POST",
        url: `/v1/organizations/${createdOrg.organization.tenant_id}/lifecycle`,
        headers: { cookie: founderOrgCookie, "x-csrf-token": founder.csrf },
        payload: { next_status: "suspended", reason: "Compliance pause" },
      });
      expect(suspendRes.statusCode).toBe(200);

      const blockedProp = await env.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${regAgentBody.token}`, "idempotency-key": "aurora-while-suspended" },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "pilot-shadow",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "Should fail while org is suspended",
          mode: "shadow",
        },
      });
      expect(blockedProp.statusCode).toBe(409);

      // Read-only audit remains accessible while suspended
      const auditWhileSuspended = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${createdOrg.organization.tenant_id}/audit`,
        headers: { cookie: founderOrgCookie },
      });
      expect(auditWhileSuspended.statusCode).toBe(200);
    } finally {
      process.env.NODE_ENV = prevEnv;
      await env.app.close();
    }
  });

  it("G6: persists tenant subscription state and calculates monthly active-human-seat billing", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const env = await buildHostedEnv("hosted-seat-billing");
    h = env.harness;
    try {
      const owner = await env.oidcLogin({
        sub: "billing-owner",
        email: "billing-owner@acme.test",
        emailVerified: true,
        withMfa: true,
      });
      expect(owner.callbackStatus).toBe(200);

      const firstPreview = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/billing/preview`,
        headers: { cookie: owner.cookie },
      });
      expect(firstPreview.statusCode).toBe(200);
      const initial = firstPreview.json();
      expect(initial.quote.billing_model).toBe("per_active_human_seat");
      expect(initial.quote.billing_interval).toBe("month");
      expect(initial.quote.currency).toBe("USD");
      expect(initial.quote.pricing_configured).toBe(true);
      expect(initial.quote.seat_price_minor).toBe(1500);
      expect(initial.quote.monthly_subtotal_minor).toBe(initial.quote.billable_seats * 1500);
      expect(initial.billing_collection_enabled).toBe(false);

      const stored = await h.store.getOrCreateTenantSubscription!({
        id: randomUUID(),
        tenant_id: h.tenantAId,
        plan_code: "shadow_pilot_v1",
        plan_version: 1,
        state: "trialing",
        provider: "none",
        provider_subscription_id: null,
        grace_until: null,
        current_period_start: h.clock.nowIso(),
        current_period_end: new Date(h.clock.nowMs() + 30 * 86400_000).toISOString(),
        billing_currency: "USD",
        seat_price_minor: 1500,
        billing_interval: "month",
        last_billing_event_at: null,
        read_only_enforced: false,
        target_writes_authorized: false,
        updated_at: h.clock.nowIso(),
      });
      expect(stored.tenant_id).toBe(h.tenantAId);
      expect(stored.seat_price_minor).toBe(1500);

      const sendWebhook = async (eventId: string, occurredAt: string) => {
        const rawBody = JSON.stringify({
          provider: "mock",
          provider_event_id: eventId,
          event_type: "subscription.activated",
          tenant_id: h!.tenantAId,
          plan_code: "hosted_team_v1",
          occurred_at: occurredAt,
        });
        const timestamp = Math.floor(h!.clock.nowMs() / 1000);
        return env.app.inject({
          method: "POST",
          url: "/v1/billing/webhooks/mock",
          headers: {
            "content-type": "application/json",
            "x-handrail-billing-signature": env.billingProvider.signPayload(rawBody, timestamp),
            "x-handrail-billing-timestamp": String(timestamp),
          },
          payload: rawBody,
        });
      };

      const eventTime = h.clock.nowIso();
      const activated = await sendWebhook("evt-hosted-billing-1", eventTime);
      expect(activated.statusCode).toBe(200);
      expect(activated.json().duplicate).toBe(false);
      expect(activated.json().subscription_state).toBe("active");
      expect(activated.json().target_writes_authorized).toBe(false);

      const duplicate = await sendWebhook("evt-hosted-billing-1", eventTime);
      expect(duplicate.statusCode).toBe(200);
      expect(duplicate.json().duplicate).toBe(true);

      const stale = await sendWebhook(
        "evt-hosted-billing-stale",
        new Date(h.clock.nowMs() - 60_000).toISOString()
      );
      expect(stale.statusCode).toBe(200);
      expect(stale.json().stale_event).toBe(true);

      const teamPreview = await env.app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/billing/preview`,
        headers: { cookie: owner.cookie },
      });
      expect(teamPreview.statusCode).toBe(200);
      const team = teamPreview.json();
      expect(team.plan_code).toBe("hosted_team_v1");
      expect(team.quote.seat_price_minor).toBe(2500);
      expect(team.quote.monthly_subtotal_minor).toBe(team.quote.billable_seats * 2500);
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
      await env.app.close();
    }
  });
});
