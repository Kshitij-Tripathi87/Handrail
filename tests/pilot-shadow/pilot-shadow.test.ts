import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML, parseYamlDocument } from "@handrail/action-contracts";
import { CanonicalErrorCode } from "@handrail/contracts";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { compileActionPlan, createSqliteAdapter } from "@handrail/db-adapters";
import { EdgeGateway, EdgeLocalStore } from "@handrail/edge-gateway-core";
import { generateAgentToken } from "@handrail/proposal-domain";
import { createFullPilotHarness, createInjectEdgeClient, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  alg: "RS256" | "EdDSA"
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const input = Buffer.from(`${h}.${p}`, "utf8");
  const sig = alg === "EdDSA" ? cryptoSign(null, input, privateKey) : cryptoSign("sha256", input, privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("Handrail 7-Day Pilot Shadow Suite (PILOT-SHADOW-001..008)", () => {
  let h: FullPilotHarness | null = null;
  let extraEdgeStore: EdgeLocalStore | null = null;

  afterEach(async () => {
    extraEdgeStore?.close();
    extraEdgeStore = null;
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("PILOT-SHADOW-001 & 003: shadow-only environment blocks mode=live, prevents APPLY outbox, and fetches zero PII columns", async () => {
    h = await createFullPilotHarness("pilot-shadow-001");
    const shadowEnvId = randomUUID();
    const shadowEdgeId = randomUUID();
    const shadowAgentId = randomUUID();
    const shadowTok = generateAgentToken("sh1");
    const nowIso = h.clock.nowIso();

    // Provision a write_enabled = 0 partner shadow environment
    h.cpDb
      .prepare(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
         VALUES (?, ?, 'pilot-shadow', 0, 0, NULL, ?)`
      )
      .run(shadowEnvId, h.tenantAId, nowIso);

    h.cpDb
      .prepare(
        `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, 'partner-shadow-agent', ?, ?, 'handrail-api', ?, '2026-12-31T00:00:00.000Z', NULL, ?)`
      )
      .run(
        shadowAgentId,
        h.tenantAId,
        shadowEnvId,
        shadowTok.keyId,
        shadowTok.tokenHash,
        JSON.stringify(["read", "propose", "apply", "action:customer.set_support_tier"]),
        nowIso
      );

    // Seed active policy for pilot-shadow
    const policyAdmin = await h.loginAndCsrf("policy_admin");
    const pubRes = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${shadowEnvId}/publish`,
      headers: { cookie: policyAdmin.cookieHeader, "x-csrf-token": policyAdmin.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-shadow",
        version: 1,
        environment: "pilot-shadow",
        valid_until: "2027-01-31T00:00:00.000Z",
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            decision: "require_approval",
            approver_role: "reviewer",
            approval_ttl_seconds: 900,
          },
        ],
      },
    });
    expect(pubRes.statusCode).toBe(200);

    // 1. Agent attempting mode=live in a shadow-only environment is rejected (403 FORBIDDEN)
    const liveEscalation = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${shadowTok.token}`, "idempotency-key": "k-shadow-escalate" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "pilot-shadow",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Attempt escalation to live",
        mode: "live",
      },
    });
    expect(liveEscalation.statusCode).toBe(403);
    expect(liveEscalation.json().error.code).toBe("FORBIDDEN");

    // 2. Agent submits valid mode=shadow proposal
    const shadowPropose = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${shadowTok.token}`, "idempotency-key": "k-shadow-ok" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "pilot-shadow",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Partner shadow observation",
        mode: "shadow",
      },
    });
    expect(shadowPropose.statusCode).toBe(202);
    const { proposal_id } = shadowPropose.json() as { proposal_id: string };

    // 3. Spin up shadowOnly=true Edge wired to pilot-shadow
    const shadowEdgeToken = "edge-shadow-test-token";
    const cpShadowApp = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: "test-cookie-secret-do-not-use-in-prod",
      csrfSecret: "test-csrf-secret-do-not-use-in-prod",
      edgeTokensByToken: {
        [shadowEdgeToken]: { edgeId: shadowEdgeId, tenantId: h.tenantAId, environmentId: shadowEnvId },
      },
    });
    extraEdgeStore = new EdgeLocalStore(":memory:");
    const harness = h;
    const shadowEdge = new EdgeGateway({
      config: {
        edgeId: shadowEdgeId,
        tenantId: harness.tenantAId,
        environmentId: shadowEnvId,
        environmentName: "pilot-shadow",
        shadowOnly: true,
        policyBundleMaxAgeSeconds: 300,
        preimageKeyId: harness.preimageKeyId,
        preimageKeysById: harness.preimageKeysById,
      },
      client: createInjectEdgeClient(() => cpShadowApp, shadowEdgeToken, harness.tenantAId, shadowEnvId),
      adapters: { crm_primary: createSqliteAdapter(harness.targetHandle.db) },
      localStore: extraEdgeStore,
      now: () => harness.clock.nowDate(),
    });
    await shadowEdge.refreshBundle();
    expect(await shadowEdge.pollOnce()).toBe(true);
    await cpShadowApp.close();

    // Atomic outbox regression: an earlier forbidden APPLY row must not be leased
    // ahead of an allowed PREVIEW row in a shadow-only environment.
    const secondPropose = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${shadowTok.token}`, "idempotency-key": "k-shadow-apply-block-test" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "pilot-shadow",
        parameters: { customer_id: "cus_102", support_tier: "priority" },
        reason: "Seed isolated forbidden task regression",
        mode: "shadow",
      },
    });
    expect(secondPropose.statusCode).toBe(202);
    const secondProposalId = (secondPropose.json() as { proposal_id: string }).proposal_id;
    h.cpDb.prepare(`DELETE FROM outbox_events WHERE proposal_id = ?`).run(secondProposalId);

    const applyOutboxId = randomUUID();
    const previewOutboxId = randomUUID();
    const baseQueueTime = h.clock.nowDate().toISOString();
    const laterQueueTime = new Date(h.clock.nowMs() + 1_000).toISOString();
    for (const task of [
      { id: applyOutboxId, proposalId: secondProposalId, task: "APPLY", created: baseQueueTime },
      { id: previewOutboxId, proposalId: proposal_id, task: "PREVIEW", created: laterQueueTime },
    ]) {
      h.cpDb.prepare(
        `INSERT INTO outbox_events
          (id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch,
           lease_expires_at, attempts, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
      ).run(task.id, h.tenantAId, shadowEnvId, task.proposalId, task.task, baseQueueTime, task.created);
    }

    const allowedAssignment = await h.service.edgeClaimWork(h.tenantAId, shadowEnvId, shadowEdgeId);
    expect(allowedAssignment?.task_type).toBe("PREVIEW");
    const secondClaim = await h.service.edgeClaimWork(h.tenantAId, shadowEnvId, shadowEdgeId);
    expect(secondClaim).toBeNull();

    const forbiddenRow = h.cpDb.prepare(
      `SELECT delivery_state, lease_id FROM outbox_events WHERE id = ?`
    ).get(applyOutboxId) as { delivery_state: string; lease_id: string | null };
    expect(forbiddenRow).toEqual({ delivery_state: "pending", lease_id: null });

    // 4. Verify proposal stayed PROPOSED, ZERO APPLY tasks exist, target row unchanged, and zero PII read
    const detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { authorization: `Bearer ${shadowTok.token}` },
      })
    ).json();
    expect(detail.proposal.status).toBe("PROPOSED");
    expect(detail.proposal.mode).toBe("shadow");
    expect(detail.snapshot.row_count).toBe(1);

    const applyTasks = h.cpDb
      .prepare(`SELECT * FROM outbox_events WHERE proposal_id = ? AND task_type != 'PREVIEW'`)
      .all(proposal_id);
    expect(applyTasks).toHaveLength(0);

    const row = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = 'cus_101'")[0];
    expect(row).toEqual({ support_tier: "standard", version: 1 });

    // Apply endpoint blocked on shadow-only environment
    const applyAttempt = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: { authorization: `Bearer ${shadowTok.token}` },
    });
    expect(applyAttempt.statusCode).toBe(403);

    // PILOT-SHADOW-003: verify ActionRegistry compiled SQL read set excludes PII
    const reg = new ActionRegistry();
    const def = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    const plan = compileActionPlan(def, { customer_id: "cus_101", support_tier: "priority" }, reg);
    expect(plan.readColumns).toEqual(["customer_id", "support_tier", "updated_at", "version"]);
    for (const piiCol of ["email", "phone", "payment_reference"]) {
      expect(plan.readColumns).not.toContain(piiCol);
    }
  });

  it("PILOT-SHADOW-004: NO_OP disposition never enters PENDING_REVIEW or queues APPLY", async () => {
    h = await createFullPilotHarness("pilot-shadow-004");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    // cus_101 is seeded with support_tier='standard' -> proposing 'standard' is NO_OP!
    const proposeRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-noop-live" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "standard" },
        reason: "Already standard tier",
        mode: "live",
      },
    });
    expect(proposeRes.statusCode).toBe(202);
    const { proposal_id } = proposeRes.json() as { proposal_id: string };
    await h.edge.pollOnce();

    const detail = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}`, headers: agentHeader })
    ).json();
    expect(detail.proposal.status).toBe("REJECTED");
    expect(detail.proposal.terminal_reason).toBe("no_op");

    const events = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}/events`, headers: agentHeader })
    ).json();
    expect(events.events.some((e: { event_type: string }) => e.event_type === "proposal.no_op_recorded")).toBe(true);

    const applyTasks = h.cpDb
      .prepare(`SELECT * FROM outbox_events WHERE proposal_id = ? AND task_type != 'PREVIEW'`)
      .all(proposal_id);
    expect(applyTasks).toHaveLength(0);
  });

  it("PILOT-SHADOW-005: OIDC PKCE + JWKS authenticates read-only auditor in production and blocks local login and approvals", async () => {
    h = await createFullPilotHarness("pilot-shadow-005");
    const harness = h;
    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "idp-rsa-1",
      use: "sig",
      alg: "RS256",
    };

    const issuer = "https://idp.partner.test";
    const clientId = "handrail-pilot-console";
    const redirectUri = "https://handrail.partner.test/auth/oidc/callback";
    let capturedNonce = "";
    let capturedCodeChallenge = "";
    let tokenOverrides: Record<string, unknown> = {};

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
        const verifier = params.get("code_verifier") ?? "";
        const computedChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
        if (computedChallenge !== capturedCodeChallenge) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        const nowSec = Math.floor(harness.clock.nowMs() / 1000);
        const idToken = signJwt(
          { alg: "RS256", typ: "JWT", kid: "idp-rsa-1" },
          {
            iss: issuer,
            sub: "partner.observer@acme.test",
            aud: clientId,
            nonce: capturedNonce,
            iat: nowSec,
            exp: nowSec + 300,
            groups: ["handrail-pilot-observers"],
            ...tokenOverrides,
          },
          idpKeys.privateKey,
          "RS256"
        );
        return new Response(JSON.stringify({ id_token: idToken }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const oidcConfig: OidcConfig = {
      issuer,
      clientId,
      redirectUri,
      tenantId: h.tenantAId,
      allowedAuditorGroups: ["handrail-pilot-observers"],
      allowProductionApprovals: false,
      fetchFn: mockFetch,
      now: () => harness.clock.nowMs(),
    };

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const prodApp = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: randomBytes(24).toString("hex"),
      csrfSecret: randomBytes(24).toString("hex"),
      oidc: oidcConfig,
    });

    try {
      // Auth config advertises OIDC enabled and local login/registration disabled
      const cfgRes = await prodApp.inject({ method: "GET", url: "/auth/config" });
      expect(cfgRes.statusCode).toBe(200);
      expect(cfgRes.json()).toEqual({
        oidc_enabled: true,
        local_login_enabled: false,
        local_registration_enabled: false,
        production_mode: true,
        production_approvals_enabled: false,
        organization_membership_roles_enabled: false,
      });

      // Local password login and self-serve registration remain blocked in production.
      const anonymousCsrf = await prodApp.inject({ method: "GET", url: "/auth/csrf" });
      const anonHeaders = {
        cookie: extractCookieHeader(anonymousCsrf.headers["set-cookie"]),
        "x-csrf-token": (anonymousCsrf.json() as { csrfToken: string }).csrfToken,
      };
      const localLogin = await prodApp.inject({
        method: "POST",
        url: "/auth/login",
        headers: anonHeaders,
        payload: { tenant_id: h.tenantAId, username: "reviewer", password: "correct-horse-battery" },
      });
      expect(localLogin.statusCode).toBe(503);
      const localRegister = await prodApp.inject({
        method: "POST",
        url: "/auth/register",
        headers: anonHeaders,
        payload: { email: "newuser@partner.test", password: "StrongPassword!2026#" },
      });
      expect(localRegister.statusCode).toBe(503);

      // Step 1: OIDC start sets PKCE cookie and redirects to IdP
      const startRes = await prodApp.inject({ method: "GET", url: "/auth/oidc/start" });
      expect(startRes.statusCode).toBe(302);
      const authUrl = new URL(startRes.headers.location as string);
      const txCookie = extractCookieHeader(startRes.headers["set-cookie"]);
      const state = authUrl.searchParams.get("state")!;
      capturedNonce = authUrl.searchParams.get("nonce")!;
      capturedCodeChallenge = authUrl.searchParams.get("code_challenge")!;
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

      // Negative test: wrong issuer fails with 401
      tokenOverrides = { iss: "https://evil-idp.test" };
      const badIss = await prodApp.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=c1&state=${encodeURIComponent(state)}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(badIss.statusCode).toBe(401);

      // Negative test: wrong audience fails with 401
      tokenOverrides = { aud: "other-client" };
      const badAud = await prodApp.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=c1&state=${encodeURIComponent(state)}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(badAud.statusCode).toBe(401);

      // An extra untrusted audience is rejected even when azp points at this client.
      tokenOverrides = { aud: [clientId, "untrusted-client"], azp: clientId };
      const extraAud = await prodApp.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=c1&state=${encodeURIComponent(state)}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(extraAud.statusCode).toBe(401);

      // Negative test: wrong nonce fails with 401
      tokenOverrides = { nonce: "wrong-nonce" };
      const badNonce = await prodApp.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=c1&state=${encodeURIComponent(state)}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(badNonce.statusCode).toBe(401);

      // Negative test: expired ID token fails with 401
      tokenOverrides = { exp: Math.floor(harness.clock.nowMs() / 1000) - 60 };
      const expiredTok = await prodApp.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=c1&state=${encodeURIComponent(state)}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(expiredTok.statusCode).toBe(401);

      // Positive test: valid OIDC token establishes read-only auditor session in production
      tokenOverrides = {};
      const okCallback = await prodApp.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=valid-code&state=${encodeURIComponent(state)}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(okCallback.statusCode).toBe(200);
      expect(okCallback.json().role).toBe("auditor");
      const sessionCookie = extractCookieHeader(okCallback.headers["set-cookie"]);

      // Auditor CAN read /auth/me, /v1/change-proposals, /v1/environments, /v1/audit/exports
      const meRes = await prodApp.inject({ method: "GET", url: "/auth/me", headers: { cookie: sessionCookie } });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().role).toBe("auditor");
      expect(meRes.json().auth_method).toBe("oidc");

      const listRes = await prodApp.inject({
        method: "GET",
        url: "/v1/change-proposals",
        headers: { cookie: sessionCookie },
      });
      expect(listRes.statusCode).toBe(200);

      const exportRes = await prodApp.inject({
        method: "GET",
        url: "/v1/audit/exports?format=jsonl",
        headers: { cookie: sessionCookie },
      });
      expect(exportRes.statusCode).toBe(200);

      // Auditor CANNOT approve or mutate anything in production (blocked by POLICY_UNAVAILABLE 503)
      const csrfRes = await prodApp.inject({ method: "GET", url: "/auth/csrf", headers: { cookie: sessionCookie } });
      const csrfCookie = extractCookieHeader(csrfRes.headers["set-cookie"]);
      const combinedCookie = [sessionCookie, csrfCookie].filter(Boolean).join("; ");
      const csrfToken = (csrfRes.json() as { csrfToken: string }).csrfToken;

      const blockedApprove = await prodApp.inject({
        method: "POST",
        url: `/v1/change-proposals/${randomUUID()}/approve`,
        headers: { cookie: combinedCookie, "x-csrf-token": csrfToken },
        payload: { preview_digest: "d1", policy_version: 1 },
      });
      expect(blockedApprove.statusCode).toBe(503);
      expect(blockedApprove.json().error.code).toBe("POLICY_UNAVAILABLE");
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      await prodApp.close();
    }
  });


  it("PILOT-SHADOW-009: hosted OIDC resolves live tenant roles, rechecks revocation and never unlocks target writes", async () => {
    h = await createFullPilotHarness("pilot-shadow-009");
    const harness = h;
    const user = await harness.store.getUserBySubject(harness.tenantAId, "reviewer");
    expect(user).not.toBeNull();

    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "idp-hosted-1",
      use: "sig",
      alg: "RS256",
    };
    const issuer = "https://idp.hosted.example";
    const clientId = "handrail-hosted-console";
    const redirectUri = "https://app.handrail.example/auth/oidc/callback";
    const identityId = randomUUID();
    let capturedNonce = "";
    let capturedChallenge = "";
    let membershipActive = true;
    let linkedUserId: string | null = null;
    let membershipRoles: Array<"security_admin" | "auditor"> = ["security_admin"];
    let verifiedEmailReceived = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        }), { status: 200 });
      }
      if (url === `${issuer}/jwks`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
      }
      if (url === `${issuer}/token`) {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const verifier = params.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
        if (challenge !== capturedChallenge) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        const nowSec = Math.floor(harness.clock.nowMs() / 1000);
        const token = signJwt(
          { alg: "RS256", typ: "JWT", kid: "idp-hosted-1" },
          {
            iss: issuer,
            sub: "reviewer",
            aud: clientId,
            nonce: capturedNonce,
            iat: nowSec,
            exp: nowSec + 300,
            auth_time: nowSec,
            amr: ["pwd", "mfa"],
            email: "reviewer@acme.test",
            email_verified: true,
          },
          idpKeys.privateKey,
          "RS256"
        );
        return new Response(JSON.stringify({ id_token: token }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const identityStore = Object.assign(harness.store, {
      async upsertFederatedIdentity(input: {
        issuer: string; subject: string; email?: string; emailVerified: boolean;
      }): Promise<string> {
        expect(input.issuer).toBe(issuer);
        expect(input.subject).toBe("reviewer");
        verifiedEmailReceived = input.emailVerified && input.email === "reviewer@acme.test";
        return identityId;
      },
      async findActiveFederatedIdentityId(inputIssuer: string, inputSubject: string): Promise<string | null> {
        return membershipActive && inputIssuer === issuer && inputSubject === "reviewer" ? identityId : null;
      },
      async linkFederatedIdentityToUser(tenantId: string, inputIdentityId: string, userId: string): Promise<void> {
        if (tenantId !== harness.tenantAId || inputIdentityId !== identityId || userId !== user?.id) {
          throw new Error("unexpected identity membership link");
        }
        linkedUserId = userId;
      },
      async getActiveFederatedIdentityMembership(tenantId: string, inputIdentityId: string) {
        if (!membershipActive || tenantId !== harness.tenantAId || inputIdentityId !== identityId || linkedUserId !== user?.id) {
          return null;
        }
        const currentUser = await harness.store.getUserById(tenantId, linkedUserId);
        return currentUser ? { user: currentUser, roles: [...membershipRoles] } : null;
      },
    });

    const oidc: OidcConfig = {
      issuer,
      clientId,
      redirectUri,
      tenantId: harness.tenantAId,
      // Hosted organization admission is based on active membership, not a pilot-wide IdP group.
      allowOrganizationAdministration: true,
      allowProductionApprovals: false,
      fetchFn: mockFetch,
      now: () => harness.clock.nowMs(),
    };

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const app = await buildControlPlaneApp({
      store: identityStore,
      service: harness.service,
      cookieSecret: randomBytes(24).toString("hex"),
      csrfSecret: randomBytes(24).toString("hex"),
      oidc,
    });

    try {
      const config = await app.inject({ method: "GET", url: "/auth/config" });
      expect(config.statusCode).toBe(200);
      expect(config.json().organization_membership_roles_enabled).toBe(true);
      expect(config.json().production_approvals_enabled).toBe(false);

      const start = await app.inject({ method: "GET", url: "/auth/oidc/start" });
      expect(start.statusCode).toBe(302);
      const authUrl = new URL(start.headers.location as string);
      const txCookie = extractCookieHeader(start.headers["set-cookie"]);
      capturedNonce = authUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = authUrl.searchParams.get("code_challenge") ?? "";
      expect(capturedNonce).not.toBe("");
      expect(capturedChallenge).not.toBe("");

      const callback = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=hosted-code&state=${encodeURIComponent(authUrl.searchParams.get("state") ?? "")}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(callback.statusCode).toBe(200);
      expect(callback.json().role).toBe("security_admin");
      expect(callback.json().roles).toEqual(["security_admin"]);
      expect(verifiedEmailReceived).toBe(true);

      const sessionCookie = extractCookieHeader(callback.headers["set-cookie"]);
      const me = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: sessionCookie } });
      expect(me.statusCode).toBe(200);
      expect(me.json().role).toBe("security_admin");

      const csrf = await app.inject({ method: "GET", url: "/auth/csrf", headers: { cookie: sessionCookie } });
      const csrfCookie = extractCookieHeader(csrf.headers["set-cookie"]);
      const combinedCookie = [sessionCookie, csrfCookie].filter(Boolean).join("; ");
      const csrfToken = (csrf.json() as { csrfToken: string }).csrfToken;
      const agentId = randomUUID();

      // A current security-admin membership passes the Control Plane admin gate.
      // The chosen agent ID is intentionally absent, so the service returns 404.
      const adminProbe = await app.inject({
        method: "POST",
        url: `/v1/agents/${agentId}/revoke`,
        headers: { cookie: combinedCookie, "x-csrf-token": csrfToken },
      });
      expect(adminProbe.statusCode).toBe(404);

      // Role changes are loaded from the database on the next request, not trusted from the cookie.
      membershipRoles = ["auditor"];
      const updatedMe = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: sessionCookie } });
      expect(updatedMe.statusCode).toBe(200);
      expect(updatedMe.json().role).toBe("auditor");
      const deniedAdmin = await app.inject({
        method: "POST",
        url: `/v1/agents/${agentId}/revoke`,
        headers: { cookie: combinedCookie, "x-csrf-token": csrfToken },
      });
      expect(deniedAdmin.statusCode).toBe(403);

      // Even with fresh MFA and a security-admin membership, target writes stay behind Gate G7.
      membershipRoles = ["security_admin"];
      const blockedWrite = await app.inject({
        method: "POST",
        url: `/v1/change-proposals/${randomUUID()}/approve`,
        headers: { cookie: combinedCookie, "x-csrf-token": csrfToken },
        payload: { preview_digest: "digest", policy_version: 1, reason: "test" },
      });
      expect(blockedWrite.statusCode).toBe(503);
      expect(blockedWrite.json().error.code).toBe("POLICY_UNAVAILABLE");

      // Membership revocation invalidates the session's access on the very next request.
      membershipActive = false;
      const revoked = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: sessionCookie } });
      expect(revoked.statusCode).toBe(401);
      expect(revoked.json().error.code).toBe("UNAUTHENTICATED");
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
      await app.close();
    }
  });

  it("OpenAPI 3.1 contract aligns with all canonical error codes and core pilot endpoints", () => {
    const raw = readFileSync(resolve(ROOT, "packages/contracts/openapi/control-plane.v1.yaml"), "utf8");
    const spec = parseYamlDocument(raw) as {
      openapi: string;
      paths: Record<string, unknown>;
      components: {
        securitySchemes: Record<string, unknown>;
        schemas: { ErrorResponse: { properties: { error: { properties: { code: { enum: string[] } } } } } };
      };
    };
    expect(spec.openapi).toBe("3.1.0");
    for (const requiredPath of [
      "/health",
      "/metrics",
      "/auth/config",
      "/auth/oidc/start",
      "/auth/oidc/step-up",
      "/auth/oidc/callback",
      "/auth/me",
      "/auth/register",
      "/v1/allowed-actions",
      "/v1/change-proposals",
      "/v1/change-proposals/{id}",
      "/v1/change-proposals/{id}/events",
      "/v1/environments",
      "/auth/login",
      "/v1/agents/{id}/revoke",
      "/v1/environments/{id}/kill-switch",
      "/v1/organizations/{id}/billing/checkout",
      "/v1/organizations/{id}/billing/reconcile",
      "/v1/organizations/{id}/billing/cancel",
      "/v1/policies/{id}/versions",
      "/v1/policies/{id}/publish",
      "/v1/webhooks/subscriptions",
      "/v1/audit/exports",
      "/v1/evidence/keys",
      "/v1/evidence/status",
      "/v1/change-proposals/{id}/evidence-bundle",
      "/v1/console/overview",
      "/v1/console/attention",
      "/v1/activity",
      "/v1/integrations",
      "/v1/integrations/{id}",
      "/v1/integrations/{id}/test",
      "/v1/alerts",
      "/v1/alerts/rules",
      "/v1/alerts/rules/{id}",
      "/v1/alerts/evaluate",
      "/v1/alerts/{id}/ack",
      "/v1/alerts/{id}/silence",
      "/v1/alerts/{id}/resolve",
      "/v1/incidents",
      "/v1/incidents/{id}",
      "/v1/incidents/{id}/notes",
      "/edge/v1/work/claim",
      "/edge/v1/work/complete",
    ]) {
      expect(spec.paths).toHaveProperty(requiredPath);
    }

    const requiredOperations: Array<[string, "get" | "post" | "put" | "patch" | "delete"]> = [
      ["/auth/oidc/step-up", "get"],
      ["/auth/register", "post"],
      ["/auth/login", "post"],
      ["/v1/agents/{id}/revoke", "post"],
      ["/v1/environments/{id}/kill-switch", "post"],
      ["/v1/organizations/{id}/billing/checkout", "post"],
      ["/v1/organizations/{id}/billing/reconcile", "post"],
      ["/v1/organizations/{id}/billing/cancel", "post"],
      ["/v1/policies/{id}/versions", "get"],
      ["/v1/policies/{id}/publish", "post"],
      ["/v1/webhooks/subscriptions", "post"],
      ["/v1/evidence/keys", "get"],
      ["/v1/evidence/status", "get"],
      ["/v1/change-proposals/{id}/evidence-bundle", "get"],
      ["/v1/console/overview", "get"],
      ["/v1/console/attention", "get"],
      ["/v1/activity", "get"],
      ["/v1/integrations", "get"],
      ["/v1/integrations", "post"],
      ["/v1/integrations/{id}", "get"],
      ["/v1/integrations/{id}", "delete"],
      ["/v1/integrations/{id}/test", "post"],
      ["/v1/alerts", "get"],
      ["/v1/alerts/rules", "post"],
      ["/v1/alerts/rules/{id}", "patch"],
      ["/v1/alerts/evaluate", "post"],
      ["/v1/alerts/{id}/ack", "post"],
      ["/v1/alerts/{id}/silence", "post"],
      ["/v1/alerts/{id}/resolve", "post"],
      ["/v1/incidents", "get"],
      ["/v1/incidents", "post"],
      ["/v1/incidents/{id}", "get"],
      ["/v1/incidents/{id}", "patch"],
      ["/v1/incidents/{id}/notes", "post"],
    ];
    for (const [path, method] of requiredOperations) {
      const pathItem = spec.paths[path] as Record<string, unknown>;
      expect(pathItem?.[method], `${method.toUpperCase()} ${path} must be documented`).toBeDefined();
    }
    expect(spec.components.securitySchemes).toHaveProperty("CsrfToken");

    const documentedCodes = new Set(spec.components.schemas.ErrorResponse.properties.error.properties.code.enum);
    for (const code of CanonicalErrorCode.options) {
      expect(documentedCodes.has(code)).toBe(true);
    }
  });
});
