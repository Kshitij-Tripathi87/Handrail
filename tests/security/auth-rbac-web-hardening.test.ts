import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { buildControlPlaneApp, sanitizeReturnToPath } from "@handrail/control-plane-api";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  return list.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(baseHeader: string, setCookie: string | string[] | undefined): string {
  const jar = new Map<string, string>();
  for (const part of baseHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  const list = !setCookie ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const line of list) {
    const pair = line.split(";")[0]?.trim() ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function getCsrf(app: FullPilotHarness["app"], cookie = ""): Promise<{ cookie: string; token: string }> {
  const res = await app.inject({
    method: "GET",
    url: "/auth/csrf",
    headers: cookie ? { cookie } : undefined,
  });
  expect(res.statusCode).toBe(200);
  const token = (res.json() as { csrfToken: string }).csrfToken;
  return { cookie: mergeCookies(cookie, res.headers["set-cookie"]), token };
}

describe("Web App, Authentication, Session Revocation & RBAC Security Hardening", () => {
  let h: FullPilotHarness | null = null;
  const origNodeEnv = process.env.NODE_ENV;

  afterEach(async () => {
    process.env.NODE_ENV = origNodeEnv;
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("emits hardened HTTP security headers and Cache-Control: no-store across auth and API endpoints", async () => {
    h = await createFullPilotHarness("web-sec-headers");
    const owner = await h.loginAndCsrf("org_owner");

    for (const req of [
      { method: "GET" as const, url: "/auth/config" },
      { method: "GET" as const, url: "/auth/csrf" },
      { method: "GET" as const, url: "/v1/environments", headers: { cookie: owner.cookieHeader } },
    ]) {
      const res = await h.app.inject(req);
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(res.headers["cross-origin-opener-policy"]).toBe("same-origin");
      expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(res.headers["x-permitted-cross-domain-policies"]).toBe("none");
      expect(String(res.headers["permissions-policy"] ?? "")).toContain("camera=()");
      expect(String(res.headers["content-security-policy"] ?? "")).toContain("font-src 'self'");
      expect(String(res.headers["content-security-policy"] ?? "")).toContain("frame-ancestors 'none'");
      expect(String(res.headers["cache-control"] ?? "")).toContain("no-store");
      expect(res.headers["pragma"]).toBe("no-cache");
    }
  });

  it("blocks cross-site cookie mutations via Sec-Fetch-Site defense-in-depth without blocking Bearer machine APIs", async () => {
    h = await createFullPilotHarness("fetch-metadata");
    const owner = await h.loginAndCsrf("org_owner");

    const blocked = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: owner.cookieHeader,
        "x-csrf-token": owner.csrfToken,
        "sec-fetch-site": "cross-site",
      },
      payload: {},
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("FORBIDDEN");

    // Same-origin browser mutation succeeds
    const allowed = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: owner.cookieHeader,
        "x-csrf-token": owner.csrfToken,
        "sec-fetch-site": "same-origin",
      },
      payload: {},
    });
    expect(allowed.statusCode).toBe(200);

    // Bearer-authenticated machine API call is not blocked by browser Fetch Metadata headers
    const agentCall = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: {
        authorization: `Bearer ${h.agentToken}`,
        "idempotency-key": `idem-${randomUUID()}`,
        "sec-fetch-site": "cross-site",
      },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "shadow",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Machine API test",
      },
    });
    expect([200, 202]).toContain(agentCall.statusCode);
  });

  it("durably revokes session cookies on logout so replaying a captured pre-logout cookie fails with 401", async () => {
    h = await createFullPilotHarness("session-logout-replay");
    const owner = await h.loginAndCsrf("org_owner");
    const capturedCookie = owner.cookieHeader;

    const beforeLogout = await h.app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: capturedCookie },
    });
    expect(beforeLogout.statusCode).toBe(200);

    const logoutRes = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: capturedCookie, "x-csrf-token": owner.csrfToken },
      payload: {},
    });
    expect(logoutRes.statusCode).toBe(200);

    // Replaying the exact signed cookie captured before logout MUST fail closed with 401
    const replayMe = await h.app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: capturedCookie },
    });
    expect(replayMe.statusCode).toBe(401);
    expect(replayMe.json().error.code).toBe("UNAUTHENTICATED");

    const replayIdentity = await h.app.inject({
      method: "GET",
      url: "/auth/identity",
      headers: { cookie: capturedCookie },
    });
    expect(replayIdentity.statusCode).toBe(401);
  });

  it("enforces dedicated authentication rate limiting (429 + Retry-After) on brute-force login attempts", async () => {
    h = await createFullPilotHarness("auth-rate-limit");
    const anon = await getCsrf(h.app);

    let lastStatus = 0;
    let retryAfterHeader: string | undefined;
    for (let i = 0; i < 12; i += 1) {
      const res = await h.app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { cookie: anon.cookie, "x-csrf-token": anon.token },
        payload: {
          tenant_id: h.tenantAId,
          username: "nonexistent-user@handrail.test",
          password: `WrongPass!${i}`,
        },
      });
      lastStatus = res.statusCode;
      if (res.statusCode === 429) {
        retryAfterHeader = String(res.headers["retry-after"] ?? "");
        break;
      }
      expect(res.statusCode).toBe(401);
    }

    expect(lastStatus).toBe(429);
    expect(Number(retryAfterHeader)).toBeGreaterThanOrEqual(1);
  });

  it("enforces strong passwords on dev POST /auth/register, rotates sessions on org creation, and fails closed in production", async () => {
    h = await createFullPilotHarness("local-register-lifecycle");
    const anon = await getCsrf(h.app);

    // Weak passwords fail closed with 400
    for (const weak of [
      "Short1!",
      "alllowercase123!",
      "ALLUPPERCASE123!",
      "NoDigitsHere!@#",
      "NoSymbols123456",
      "alice12345!@#A", // contains email local-part "alice"
    ]) {
      const bad = await h.app.inject({
        method: "POST",
        url: "/auth/register",
        headers: { cookie: anon.cookie, "x-csrf-token": anon.token },
        payload: { email: "alice@startup.dev", password: weak },
      });
      expect(bad.statusCode).toBe(400);
    }

    // Valid strong password succeeds -> unbound identity session
    const strongPassword = "Kestrel!Vault#9281";
    const reg = await h.app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { cookie: anon.cookie, "x-csrf-token": anon.token },
      payload: { email: "alice@startup.dev", password: strongPassword },
    });
    expect(reg.statusCode).toBe(201);
    expect(reg.json()).toMatchObject({
      authenticated: true,
      tenant_id: null,
      verified_email: "alice@startup.dev",
      auth_method: "local_dev",
    });

    // Duplicate registration fails with 409 STATE_CONFLICT
    const dup = await h.app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { cookie: anon.cookie, "x-csrf-token": anon.token },
      payload: { email: "ALICE@startup.dev", password: strongPassword },
    });
    expect(dup.statusCode).toBe(409);

    const preOrgCookie = extractCookieHeader(reg.headers["set-cookie"]);
    const regCsrf = await getCsrf(h.app, preOrgCookie);

    // Provision a brand-new organization -> rotates sessionId and revokes the pre-org cookie!
    const createOrg = await h.app.inject({
      method: "POST",
      url: "/v1/organizations",
      headers: { cookie: regCsrf.cookie, "x-csrf-token": regCsrf.token },
      payload: { name: "Alice Security Labs", region: "us-east-1", retention_days: 90 },
    });
    expect(createOrg.statusCode).toBe(201);
    const createdTenantId = createOrg.json().organization.tenant_id as string;

    // Pre-org session cookie MUST be revoked after rotation
    const replayPreOrg = await h.app.inject({
      method: "GET",
      url: "/auth/identity",
      headers: { cookie: preOrgCookie },
    });
    expect(replayPreOrg.statusCode).toBe(401);

    // New rotated cookie works cleanly as org_owner
    const postOrgCookie = extractCookieHeader(createOrg.headers["set-cookie"]);
    const me = await h.app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: postOrgCookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      authenticated: true,
      tenant_id: createdTenantId,
      role: "org_owner",
      roles: ["org_owner"],
    });

    // Logout, then sign back in using ONLY email + password (without tenant_id)
    const postOrgCsrf = await getCsrf(h.app, postOrgCookie);
    const out = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: postOrgCsrf.cookie, "x-csrf-token": postOrgCsrf.token },
      payload: {},
    });
    expect(out.statusCode).toBe(200);

    const freshAnon = await getCsrf(h.app);
    const relogin = await h.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { cookie: freshAnon.cookie, "x-csrf-token": freshAnon.token },
      payload: { username: "alice@startup.dev", password: strongPassword },
    });
    expect(relogin.statusCode).toBe(200);
    expect(relogin.json()).toMatchObject({
      authenticated: true,
      tenant_id: createdTenantId,
      role: "org_owner",
      subject: "alice@startup.dev",
    });

    // In NODE_ENV=production, POST /auth/register and /auth/login MUST fail closed with 503
    process.env.NODE_ENV = "production";
    const prodConfig = await h.app.inject({ method: "GET", url: "/auth/config" });
    expect(prodConfig.statusCode).toBe(200);
    expect(prodConfig.json()).toMatchObject({
      production_mode: true,
      local_login_enabled: false,
      local_registration_enabled: false,
    });
    const prodReg = await h.app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { cookie: freshAnon.cookie, "x-csrf-token": freshAnon.token },
      payload: { email: "bob@prod.test", password: strongPassword },
    });
    expect(prodReg.statusCode).toBe(503);
    expect(prodReg.json().error.code).toBe("POLICY_UNAVAILABLE");
  });

  it("sanitizes OIDC return_to against open redirects and supports /auth/oidc/step-up fresh MFA prompt", async () => {
    // Unit-level open-redirect fuzz vectors
    expect(sanitizeReturnToPath("/approvals?env=staging")).toBe("/approvals?env=staging");
    expect(sanitizeReturnToPath("https://evil.example/steal")).toBe("/");
    expect(sanitizeReturnToPath("//evil.example/steal")).toBe("/");
    expect(sanitizeReturnToPath("/\\evil.example")).toBe("/");
    expect(sanitizeReturnToPath("/auth/logout")).toBe("/");
    expect(sanitizeReturnToPath("/ok\r\nSet-Cookie: a=b")).toBe("/");
    expect(sanitizeReturnToPath("javascript:alert(1)")).toBe("/");

    h = await createFullPilotHarness("oidc-step-up");
    const oidcApp = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: "test-cookie-secret-32-chars-minimum-1234",
      csrfSecret: "test-csrf-secret-32-chars-minimum-123456",
      oidc: {
        issuer: "https://idp.example.test",
        clientId: "handrail-console",
        redirectUri: "https://app.handrail.test/auth/oidc/callback",
        tenantId: h.tenantAId,
        authorizationEndpoint: "https://idp.example.test/authorize",
        tokenEndpoint: "https://idp.example.test/token",
        jwksUri: "https://idp.example.test/jwks.json",
        allowOrganizationAdministration: true,
        now: () => h!.clock.nowMs(),
      },
    });
    try {
      const startOpenRedirect = await oidcApp.inject({
        method: "GET",
        url: "/auth/oidc/start?return_to=//evil.example/phish",
      });
      expect(startOpenRedirect.statusCode).toBe(302);
      const txCookie = extractCookieHeader(startOpenRedirect.headers["set-cookie"]);
      expect(txCookie).toContain("handrail_oidc_tx=");

      const stepUp = await oidcApp.inject({
        method: "GET",
        url: "/auth/oidc/step-up?return_to=%2Fpolicies",
      });
      expect(stepUp.statusCode).toBe(302);
      const location = new URL(String(stepUp.headers.location));
      expect(location.searchParams.get("prompt")).toBe("login");
      expect(location.searchParams.get("max_age")).toBe("0");
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    } finally {
      await oidcApp.close();
    }
  });

  it("enforces least-privilege developer role, blocks auditor mutations, and fails closed on revoked local_dev roles", async () => {
    h = await createFullPilotHarness("developer-rbac-matrix");
    const owner = await h.loginAndCsrf("org_owner");
    const auditor = await h.loginAndCsrf("auditor");

    // Seed a least-privilege 'developer' user with explicit identity_membership & user_role_bindings
    const devUserId = randomUUID();
    const devIdentityId = await h.store.upsertFederatedIdentity({
      issuer: "https://local-dev.handrail.local",
      subject: "dev@handrail.test",
      email: "dev@handrail.test",
      emailVerified: true,
    });
    const devHash = bcrypt.hashSync("DevPass!2026#Secure", 8);
    h.cpDb
      .prepare(
        `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
         VALUES (?, ?, 'dev@handrail.test', 'developer', 'active', 1, ?, ?)`
      )
      .run(devUserId, h.tenantAId, devHash, h.clock.nowIso());
    await h.store.linkFederatedIdentityToUser(h.tenantAId, devIdentityId, devUserId);
    h.cpDb
      .prepare(
        `INSERT INTO user_role_bindings (id, tenant_id, user_id, role_key, grant_source, granted_at)
         VALUES (?, ?, ?, 'developer', 'manual', ?)`
      )
      .run(randomUUID(), h.tenantAId, devUserId, h.clock.nowIso());

    const dev = await h.loginAndCsrf("dev@handrail.test", "DevPass!2026#Secure", h.tenantAId);

    // 1. /auth/me exposes exact canonical permissions for developer
    const devMe = await h.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: dev.cookieHeader } });
    expect(devMe.statusCode).toBe(200);
    const perms = devMe.json().permissions as string[];
    expect(perms).toContain("agents.manage");
    expect(perms).toContain("integrations.manage");
    expect(perms).not.toContain("proposals.review");
    expect(perms).not.toContain("policies.publish");
    expect(perms).not.toContain("audit.export");
    expect(perms).not.toContain("billing.read");
    expect(perms).not.toContain("org.manage_members");

    // 2. Developer CAN register & revoke an agent and register/test/disconnect an integration
    const regAgent = await h.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
      payload: {
        client_id: "dev-copilot-agent",
        environment_id: h.stagingEnvId,
        scopes: ["propose", "read"],
        ttl_days: 30,
      },
    });
    expect(regAgent.statusCode).toBe(201);
    const newAgentId = regAgent.json().agent.id as string;

    const revAgent = await h.app.inject({
      method: "POST",
      url: `/v1/agents/${newAgentId}/revoke`,
      headers: { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
      payload: {},
    });
    expect(revAgent.statusCode).toBe(200);

    const regInt = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
      payload: {
        connector_id: "mcp_server",
        environment_id: h.stagingEnvId,
        display_name: "Developer MCP Bridge",
      },
    });
    expect(regInt.statusCode).toBe(201);
    const intId = regInt.json().integration.id as string;

    const testInt = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${intId}/test`,
      headers: { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
    });
    expect(testInt.statusCode).toBe(200);

    const delInt = await h.app.inject({
      method: "DELETE",
      url: `/v1/integrations/${intId}`,
      headers: { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
      payload: { reason: "Cleaning up test bridge" },
    });
    expect(delInt.statusCode).toBe(200);

    // 3. Developer MUST BE BLOCKED (403) from governance, policies, billing, audit exports, alerts, and team admin
    const devBlockedChecks = [
      {
        method: "POST" as const,
        url: `/v1/environments/${h.stagingEnvId}/kill-switch`,
        payload: { active: true, reason: "Unauthorized dev attempt" },
      },
      {
        method: "POST" as const,
        url: "/v1/environments",
        payload: { name: "dev-unauth-env", write_enabled: false },
      },
      {
        method: "POST" as const,
        url: "/v1/alerts/evaluate",
        payload: {},
      },
      {
        method: "POST" as const,
        url: `/v1/organizations/${h.tenantAId}/invitations`,
        payload: { email: "sneaky@test.dev", roles: ["org_owner"] },
      },
      {
        method: "GET" as const,
        url: "/v1/audit/exports",
      },
      {
        method: "GET" as const,
        url: `/v1/organizations/${h.tenantAId}/usage`,
      },
      {
        method: "GET" as const,
        url: `/v1/organizations/${h.tenantAId}/subscription`,
      },
    ];
    for (const check of devBlockedChecks) {
      const res = await h.app.inject({
        method: check.method,
        url: check.url,
        headers:
          check.method === "GET"
            ? { cookie: dev.cookieHeader }
            : { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
        payload: check.payload,
      });
      expect(res.statusCode, `Expected 403 for developer on ${check.method} ${check.url}`).toBe(403);
    }

    // 4. Read-only Auditor MUST BE BLOCKED (403) from mutating /v1/alerts/evaluate
    const auditorEval = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
      payload: {},
    });
    expect(auditorEval.statusCode).toBe(403);

    // 5. Revoking all role bindings of a local_dev user MUST fail closed with 403 (no silent fallback to users.role)
    h.cpDb
      .prepare(
        `UPDATE user_role_bindings SET revoked_by_user_id = ?, revoked_at = ? WHERE tenant_id = ? AND user_id = ?`
      )
      .run(
        (await h.store.getUserBySubject(h.tenantAId, "org_owner"))!.id,
        h.clock.nowIso(),
        h.tenantAId,
        devUserId
      );
    const devNoRoles = await h.app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: dev.cookieHeader },
    });
    expect(devNoRoles.statusCode).toBe(403);

    // 6. Suspending membership MUST fail closed with 401 even if users.status was not toggled
    h.cpDb
      .prepare(`UPDATE identity_memberships SET status = 'suspended', updated_at = ? WHERE tenant_id = ? AND user_id = ?`)
      .run(h.clock.nowIso(), h.tenantAId, devUserId);
    const devSuspended = await h.app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: dev.cookieHeader },
    });
    expect(devSuspended.statusCode).toBe(401);

    // Owner session remains healthy throughout
    const ownerCheck = await h.app.inject({ method: "GET", url: "/auth/me", headers: { cookie: owner.cookieHeader } });
    expect(ownerCheck.statusCode).toBe(200);
  });
});
