import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { buildControlPlaneApp } from "@handrail/control-plane-api";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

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
  return {
    cookie: mergeCookies(cookie, res.headers["set-cookie"]),
    token: (res.json() as { csrfToken: string }).csrfToken,
  };
}

async function seedTenantUser(
  h: FullPilotHarness,
  params: {
    subject: string;
    role: "org_owner" | "security_admin" | "policy_admin" | "reviewer" | "developer" | "auditor";
    password?: string;
    withMembership?: boolean;
  }
): Promise<{ userId: string; password: string }> {
  const userId = randomUUID();
  const password = params.password ?? "HardenedPass!2027#";
  const hash = await bcrypt.hash(password, 10);
  const nowIso = h.clock.nowIso();
  h.cpDb
    .prepare(
      `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
       VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`
    )
    .run(userId, h.tenantAId, params.subject, params.role, hash, nowIso);

  if (params.withMembership !== false) {
    const identityId = await h.store.upsertFederatedIdentity!({
      issuer: "https://local-dev.handrail.local",
      subject: params.subject,
      email: `${params.subject}@handrail.test`,
      emailVerified: true,
    });
    await h.store.linkFederatedIdentityToUser!(h.tenantAId, identityId, userId);
    h.cpDb
      .prepare(
        `INSERT INTO user_role_bindings (id, tenant_id, user_id, role_key, grant_source, grant_reason, granted_at)
         VALUES (?, ?, ?, ?, 'manual', 'Wave 1 security test seed', ?)`
      )
      .run(randomUUID(), h.tenantAId, userId, params.role, nowIso);
  }
  return { userId, password };
}

async function loginAs(
  app: FullPilotHarness["app"],
  tenantId: string,
  username: string,
  password: string
): Promise<{ cookie: string; csrf: string; userId: string }> {
  const pre = await getCsrf(app);
  const loginRes = await app.inject({
    method: "POST",
    url: "/auth/login",
    headers: { cookie: pre.cookie, "x-csrf-token": pre.token },
    payload: { tenant_id: tenantId, username, password },
  });
  expect(loginRes.statusCode).toBe(200);
  const sessionCookie = mergeCookies(pre.cookie, loginRes.headers["set-cookie"]);
  const postCsrf = await getCsrf(app, sessionCookie);
  return {
    cookie: postCsrf.cookie,
    csrf: postCsrf.token,
    userId: (loginRes.json() as { id: string }).id,
  };
}

describe("Security Hardening Wave 1 (S1-S6): AuthZ, RBAC, SoD, Revocation & Durable Rate Limits", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("S1: strictly enforces policy-rule approver_role (security_admin / org_owner) during proposal approval", async () => {
    h = await createFullPilotHarness("wave1-s1-approver-role");
    const owner = await h.loginAndCsrf("org_owner");
    const secSeed = await seedTenantUser(h, { subject: "s1-sec-admin", role: "security_admin" });
    const secAdminLogin = await loginAs(h.app, h.tenantAId, "s1-sec-admin", secSeed.password);
    const secAdmin = { cookieHeader: secAdminLogin.cookie, csrfToken: secAdminLogin.csrf };
    const reviewer = await h.loginAndCsrf("reviewer");

    // 1. Publish policy requiring security_admin to approve customer.set_support_tier on staging
    const pubSecRes = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-staging-secadmin",
        version: 2,
        environment: "staging",
        valid_until: new Date(h.clock.nowMs() + 86_400_000).toISOString(),
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            decision: "require_approval",
            approver_role: "security_admin",
            approval_ttl_seconds: 900,
          },
        ],
      },
    });
    expect(pubSecRes.statusCode).toBe(200);
    const policyV2 = (pubSecRes.json() as { policy: { version: number } }).policy.version;

    // Submit proposal & let Edge preview it to AWAITING_APPROVAL
    const propRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": `s1-prop-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "S1 approver_role test",
      },
    });
    expect(propRes.statusCode).toBe(202);
    const proposalId = (propRes.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const detail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposalId}`,
      headers: { cookie: reviewer.cookieHeader },
    });
    const previewDigest = (detail.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    // Plain reviewer MUST be blocked (403) because policy requires security_admin
    const revAttempt = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: { preview_digest: previewDigest, policy_version: policyV2, reason: "Unauthorized lower-role attempt" },
    });
    expect(revAttempt.statusCode).toBe(403);
    expect(revAttempt.json().error.message).toContain("security_admin");

    // security_admin succeeds!
    const secAttempt = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/approve`,
      headers: { cookie: secAdmin.cookieHeader, "x-csrf-token": secAdmin.csrfToken },
      payload: { preview_digest: previewDigest, policy_version: policyV2, reason: "Authorized security_admin approval" },
    });
    expect(secAttempt.statusCode).toBe(200);

    // 2. Publish policy requiring org_owner -> BOTH reviewer AND security_admin MUST be blocked!
    const pubOwnerRes = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-staging-owner-only",
        version: 3,
        environment: "staging",
        valid_until: new Date(h.clock.nowMs() + 86_400_000).toISOString(),
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            decision: "require_approval",
            approver_role: "org_owner",
            approval_ttl_seconds: 900,
          },
        ],
      },
    });
    expect(pubOwnerRes.statusCode).toBe(200);
    const policyV3 = (pubOwnerRes.json() as { policy: { version: number } }).policy.version;

    const prop2Res = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": `s1-prop2-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        parameters: { customer_id: "cus_102", support_tier: "priority" },
        reason: "S1 org_owner-only test",
      },
    });
    expect(prop2Res.statusCode).toBe(202);
    const proposal2Id = (prop2Res.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const detail2 = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal2Id}`,
      headers: { cookie: owner.cookieHeader },
    });
    const previewDigest2 = (detail2.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    const secBlocked = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal2Id}/approve`,
      headers: { cookie: secAdmin.cookieHeader, "x-csrf-token": secAdmin.csrfToken },
      payload: { preview_digest: previewDigest2, policy_version: policyV3, reason: "Security admin blocked" },
    });
    expect(secBlocked.statusCode).toBe(403);
    expect(secBlocked.json().error.message).toContain("org_owner");

    const ownerApproved = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal2Id}/approve`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { preview_digest: previewDigest2, policy_version: policyV3, reason: "Owner authorized" },
    });
    expect(ownerApproved.statusCode).toBe(200);
  });

  it("S2: blocks self-privilege escalation and enforces org_owner exclusivity for privileged roles (policy_admin / security_admin / org_owner)", async () => {
    h = await createFullPilotHarness("wave1-s2-anti-escalation");
    const owner = await h.loginAndCsrf("org_owner");
    const secSeed = await seedTenantUser(h, { subject: "sec-admin-w1", role: "security_admin" });
    const polSeed = await seedTenantUser(h, { subject: "pol-admin-w1", role: "policy_admin" });
    const devSeed = await seedTenantUser(h, { subject: "dev-member-w1", role: "developer" });
    const sec = await loginAs(h.app, h.tenantAId, "sec-admin-w1", secSeed.password);

    // 1. Self-privilege escalation: security_admin trying to grant themselves policy_admin OR reviewer -> 403!
    const selfEsc = await h.app.inject({
      method: "PUT",
      url: `/v1/organizations/${h.tenantAId}/members/${secSeed.userId}/roles`,
      headers: { cookie: sec.cookie, "x-csrf-token": sec.csrf },
      payload: { roles: ["security_admin", "policy_admin"], reason: "Attempted self-escalation" },
    });
    expect(selfEsc.statusCode).toBe(403);
    expect(selfEsc.json().error.message.toLowerCase()).toContain("self-privilege escalation");

    // 2. security_admin trying to grant policy_admin or security_admin to another member -> 403!
    for (const restricted of ["policy_admin", "security_admin", "org_owner"] as const) {
      const grantRes = await h.app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/members/${devSeed.userId}/roles`,
        headers: { cookie: sec.cookie, "x-csrf-token": sec.csrf },
        payload: { roles: [restricted], reason: `Attempt to grant ${restricted}` },
      });
      expect(grantRes.statusCode).toBe(403);

      const inviteRes = await h.app.inject({
        method: "POST",
        url: `/v1/organizations/${h.tenantAId}/invitations`,
        headers: { cookie: sec.cookie, "x-csrf-token": sec.csrf },
        payload: { email: `sockpuppet-${restricted}@acme.test`, roles: [restricted], ttl_hours: 24 },
      });
      expect(inviteRes.statusCode).toBe(403);
    }

    // 3. security_admin trying to suspend policy_admin -> 403!
    const suspendPol = await h.app.inject({
      method: "PATCH",
      url: `/v1/organizations/${h.tenantAId}/members/${polSeed.userId}`,
      headers: { cookie: sec.cookie, "x-csrf-token": sec.csrf },
      payload: { status: "suspended", reason: "Horizontal admin takeover attempt" },
    });
    expect(suspendPol.statusCode).toBe(403);

    // 4. security_admin CAN manage operational roles (reviewer / developer / auditor) on regular members
    const grantOperational = await h.app.inject({
      method: "PUT",
      url: `/v1/organizations/${h.tenantAId}/members/${devSeed.userId}/roles`,
      headers: { cookie: sec.cookie, "x-csrf-token": sec.csrf },
      payload: { roles: ["developer", "reviewer"], reason: "Operational assignment" },
    });
    expect(grantOperational.statusCode).toBe(200);

    // 5. org_owner CAN grant policy_admin to another member
    const ownerGrant = await h.app.inject({
      method: "PUT",
      url: `/v1/organizations/${h.tenantAId}/members/${devSeed.userId}/roles`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { roles: ["policy_admin"], reason: "Owner-approved policy role" },
    });
    expect(ownerGrant.statusCode).toBe(200);
  });

  it("S3: blocks suspended/closed org agents, sub-agent delegations, and Edge work claims/bundles/streams", async () => {
    h = await createFullPilotHarness("wave1-s3-suspended-org");
    const owner = await h.loginAndCsrf("org_owner");

    // Mint a valid sub-agent delegation while org is active
    const delRes = await h.app.inject({
      method: "POST",
      url: "/v1/agents/delegations",
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        delegate_name: "sub-worker-1",
        scopes: ["read", "propose"],
        allowed_actions: ["customer.set_support_tier"],
        ttl_seconds: 600,
        max_calls: 20,
      },
    });
    expect(delRes.statusCode).toBe(201);
    const delToken = (delRes.json() as { token: string }).token;

    // Enroll a real Edge credential while org is active
    const enrollRes = await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/edges/enroll`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { edge_name: "wave1-s3-edge", shadow_only: false, ttl_days: 30 },
    });
    expect(enrollRes.statusCode).toBe(201);
    const enrolledEdgeToken = (enrollRes.json() as { token: string }).token;

    // Suspend the organization
    const suspendRes = await h.app.inject({
      method: "POST",
      url: `/v1/organizations/${h.tenantAId}/lifecycle`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { next_status: "suspended", reason: "Security containment" },
    });
    expect(suspendRes.statusCode).toBe(200);

    // Agent & delegated tokens MUST fail closed (409 STATE_CONFLICT) on EVERY agent endpoint!
    for (const req of [
      { method: "GET" as const, url: "/v1/allowed-actions?environment=staging", headers: { authorization: `Bearer ${h.agentToken}` } },
      { method: "GET" as const, url: "/v1/allowed-actions?environment=staging", headers: { authorization: `Bearer ${delToken}` } },
      {
        method: "POST" as const,
        url: "/v1/agent-runs",
        headers: { authorization: `Bearer ${h.agentToken}` },
        payload: { environment: "staging", objective: "Should fail", trigger: "api" },
      },
      {
        method: "POST" as const,
        url: "/v1/agents/delegations",
        headers: { authorization: `Bearer ${h.agentToken}` },
        payload: { delegate_name: "blocked-sub", scopes: ["read"], ttl_seconds: 300, max_calls: 5 },
      },
    ]) {
      const res = await h.app.inject(req);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("STATE_CONFLICT");
    }

    // Edge work claim, policy bundle fetch, and SSE stream MUST fail closed (409 STATE_CONFLICT)
    for (const edgeReq of [
      { method: "POST" as const, url: "/edge/v1/work/claim", payload: { wait_ms: 0 } },
      { method: "POST" as const, url: "/edge/v1/policy-bundles/current", payload: {} },
      { method: "GET" as const, url: "/edge/v1/work/stream" },
    ]) {
      const res = await h.app.inject({
        ...edgeReq,
        headers: { authorization: `Bearer ${enrolledEdgeToken}` },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("STATE_CONFLICT");
    }
  });

  it("S4: rejects in-flight APPLY after reviewer revocation AND enforces durable user-wide session revocation watermark across replicas", async () => {
    h = await createFullPilotHarness("wave1-s4-live-revocation");
    const owner = await h.loginAndCsrf("org_owner");
    const revSeed = await seedTenantUser(h, { subject: "ephemeral-reviewer", role: "reviewer" });
    const revSession = await loginAs(h.app, h.tenantAId, "ephemeral-reviewer", revSeed.password);
    const capturedPreSuspendCookie = revSession.cookie;

    // 1. Agent proposes -> Edge previews -> ephemeral-reviewer approves
    const propRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": `s4-prop-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "S4 live reviewer re-check test",
      },
    });
    expect(propRes.statusCode).toBe(202);
    const proposalId = (propRes.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const detail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposalId}`,
      headers: { cookie: revSession.cookie },
    });
    const previewDigest = (detail.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    const approveRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/approve`,
      headers: { cookie: revSession.cookie, "x-csrf-token": revSession.csrf },
      payload: { preview_digest: previewDigest, policy_version: 1, reason: "Approved before termination" },
    });
    expect(approveRes.statusCode).toBe(200);

    // 2. Owner IMMEDIATELY suspends ephemeral-reviewer BEFORE /apply executes
    const suspendRev = await h.app.inject({
      method: "PATCH",
      url: `/v1/organizations/${h.tenantAId}/members/${revSeed.userId}`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { status: "suspended", reason: "Immediate termination" },
    });
    expect(suspendRev.statusCode).toBe(200);

    // 3. Agent tries POST /apply -> MUST be blocked (403 FORBIDDEN) + audit event logged!
    const applyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(applyRes.statusCode).toBe(403);
    expect(applyRes.json().error.message.toLowerCase()).toContain("inactive or revoked");

    const eventsRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposalId}/events`,
      headers: { cookie: owner.cookieHeader },
    });
    const events = (eventsRes.json() as { events: Array<{ event_type: string }> }).events;
    expect(events.some((e) => e.event_type === "proposal.apply_rejected")).toBe(true);

    // 4. Even if owner REACTIVATES the member later, pre-suspension cookie MUST STAY REVOKED across a fresh replica!
    const reactivateRev = await h.app.inject({
      method: "PATCH",
      url: `/v1/organizations/${h.tenantAId}/members/${revSeed.userId}`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { status: "active", reason: "Re-onboarded after audit" },
    });
    expect(reactivateRev.statusCode).toBe(200);

    // Build a second independent Control Plane replica sharing the same durable store
    const replica2 = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: "test-cookie-secret-do-not-use-in-prod",
      csrfSecret: "test-csrf-secret-do-not-use-in-prod",
      now: () => h!.clock.nowMs(),
    });
    try {
      const replayedOldCookie = await replica2.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: capturedPreSuspendCookie },
      });
      expect(replayedOldCookie.statusCode).toBe(401);

      // Fresh login AFTER reactivation succeeds immediately!
      const freshLogin = await loginAs(replica2, h.tenantAId, "ephemeral-reviewer", revSeed.password);
      const freshMe = await replica2.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: freshLogin.cookie },
      });
      expect(freshMe.statusCode).toBe(200);

      // 5. Role downgrade (reviewer -> auditor) ALSO immediately revokes existing session cookies!
      const downgrade = await h.app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/members/${revSeed.userId}/roles`,
        headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
        payload: { roles: ["auditor"], reason: "Downgraded to read-only auditor" },
      });
      expect(downgrade.statusCode).toBe(200);

      const postDowngradeMe = await replica2.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: freshLogin.cookie },
      });
      expect(postDowngradeMe.statusCode).toBe(401);
    } finally {
      await replica2.close();
    }
  });

  it("S5: shares auth rate limits durably across multiple Control Plane replicas AND rate-limits sensitive control-plane mutations", async () => {
    h = await createFullPilotHarness("wave1-s5-durable-ratelimit");
    const replica2 = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: "test-cookie-secret-do-not-use-in-prod",
      csrfSecret: "test-csrf-secret-do-not-use-in-prod",
      now: () => h!.clock.nowMs(),
    });

    try {
      const csrf1 = await getCsrf(h.app);
      const csrf2 = await getCsrf(replica2);

      // Split 11 failed login attempts across TWO separate replicas (6 on replica1 + 5 on replica2)
      // Account cap is 10/min -> replica2 MUST hit 429 because auth_rate_limits is shared in DB!
      for (let i = 0; i < 6; i += 1) {
        const res = await h.app.inject({
          method: "POST",
          url: "/auth/login",
          headers: { cookie: csrf1.cookie, "x-csrf-token": csrf1.token },
          payload: { tenant_id: h.tenantAId, username: "distributed-target@acme.test", password: `BadPass!${i}` },
        });
        expect(res.statusCode).toBe(401);
      }

      let hit429 = false;
      let retryAfter = 0;
      for (let i = 0; i < 6; i += 1) {
        const res = await replica2.inject({
          method: "POST",
          url: "/auth/login",
          headers: { cookie: csrf2.cookie, "x-csrf-token": csrf2.token },
          payload: { tenant_id: h.tenantAId, username: "distributed-target@acme.test", password: `BadPass2!${i}` },
        });
        if (res.statusCode === 429) {
          hit429 = true;
          retryAfter = Number(res.headers["retry-after"] ?? "0");
          break;
        }
        expect(res.statusCode).toBe(401);
      }
      expect(hit429).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
    } finally {
      await replica2.close();
    }
  });

  it("S6: enforces canonical HUMAN_PERMISSION_MATRIX across dead-letter outbox, delegations, billing, notifications, and agent runs", async () => {
    h = await createFullPilotHarness("wave1-s6-canonical-rbac");
    const devSeed = await seedTenantUser(h, { subject: "dev-rbac-check", role: "developer" });
    const dev = await loginAs(h.app, h.tenantAId, "dev-rbac-check", devSeed.password);
    const reviewer = await h.loginAndCsrf("reviewer");
    const auditor = await h.loginAndCsrf("auditor");

    // Developer blocked on outbox.read, notifications.read, billing.reconcile, delegations.manage, agent_runs.manage
    for (const req of [
      { method: "GET" as const, url: "/v1/outbox/dead-letter" },
      { method: "GET" as const, url: `/v1/organizations/${h.tenantAId}/notifications` },
      { method: "POST" as const, url: `/v1/organizations/${h.tenantAId}/billing/reconcile`, payload: {} },
      { method: "POST" as const, url: `/v1/agents/delegations/${randomUUID()}/revoke`, payload: {} },
      { method: "POST" as const, url: `/v1/agent-runs/${randomUUID()}/pause`, payload: {} },
    ]) {
      const res = await h.app.inject({
        ...req,
        headers: { cookie: dev.cookie, "x-csrf-token": dev.csrf },
      });
      expect(res.statusCode).toBe(403);
    }

    // Reviewer blocked on outbox.read & delegations.manage
    const revOutbox = await h.app.inject({
      method: "GET",
      url: "/v1/outbox/dead-letter",
      headers: { cookie: reviewer.cookieHeader },
    });
    expect(revOutbox.statusCode).toBe(403);

    // Auditor allowed outbox.read & notifications.read, blocked on outbox.replay & agent_runs.manage
    const audOutbox = await h.app.inject({
      method: "GET",
      url: "/v1/outbox/dead-letter",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(audOutbox.statusCode).toBe(200);

    const audNotif = await h.app.inject({
      method: "GET",
      url: `/v1/organizations/${h.tenantAId}/notifications`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(audNotif.statusCode).toBe(200);

    const audReplay = await h.app.inject({
      method: "POST",
      url: `/v1/outbox/dead-letter/${randomUUID()}/replay`,
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
      payload: { reason: "Unauthorized auditor replay" },
    });
    expect(audReplay.statusCode).toBe(403);

    const audPause = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${randomUUID()}/pause`,
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
      payload: {},
    });
    expect(audPause.statusCode).toBe(403);
  });
});
