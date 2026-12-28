import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
} from "@handrail/action-contracts";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { evaluateProposalPolicy, type PolicyRuleSetV2 } from "@handrail/policy";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";
import {
  assertSyntheticDemoResetAllowed,
  EXPECTED_SYNTHETIC_DATASET_DIGEST,
  resetSyntheticSqliteTarget,
  SYNTHETIC_DEMO_CUSTOMERS,
} from "../support/synthetic-demo-fixture.js";

const ROOT = resolve(import.meta.dirname, "../..");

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

describe("Day 2 — Deterministic Synthetic Target, Policy Vectors & Honest Demo MFA (HR-D12-004..006)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("HR-D12-004: synthetic reset is idempotent across repeated runs and contains the exact 5 synthetic customers", async () => {
    h = await createFullPilotHarness("day2-reset-idempotent");

    const first = resetSyntheticSqliteTarget(h.targetHandle.db, {
      nodeEnv: "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
      sqlitePath: "tmp/synthetic-target.sqlite",
    });
    expect(first.rows).toHaveLength(5);
    expect(first.rows.map((r) => r.customer_id)).toEqual(["cus_101", "cus_102", "cus_103", "cus_104", "cus_105"]);
    expect(first.datasetDigest).toBe(EXPECTED_SYNTHETIC_DATASET_DIGEST);

    // Every record is explicitly synthetic — never real customer PII
    for (const row of first.rows) {
      expect(row.account_name).toContain("[SYNTHETIC]");
      expect(row.email.endsWith(".synthetic.invalid")).toBe(true);
      expect(row.payment_reference.startsWith("syn_pay_ref_")).toBe(true);
    }

    // Mutate target state and insert a synthetic receipt
    h.execTarget(`UPDATE customers SET support_tier = 'priority', version = version + 1 WHERE customer_id = 'cus_101'`);
    h.execTarget(
      `INSERT INTO handrail_execution_receipt (
         receipt_id, proposal_id, kind, request_digest, target_set_digest, affected_count,
         effect_digest, lease_id, epoch, action_version, policy_version, applied_values_json, executed_at
       ) VALUES ('r1','p1','apply','rd1','tsd1',1,'ed1','l1',1,1,1,'{"support_tier":"priority"}','2026-12-27T00:00:00Z')`
    );

    // Reset again and reset a third time -> byte-for-byte identical dataset and digest, receipts cleared
    const second = resetSyntheticSqliteTarget(h.targetHandle.db, {
      nodeEnv: "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
      sqlitePath: "tmp/synthetic-target.sqlite",
    });
    expect(second.receiptsCleared).toBe(1);
    expect(second.datasetDigest).toBe(first.datasetDigest);
    expect(second.rows).toEqual(first.rows);

    const third = resetSyntheticSqliteTarget(h.targetHandle.db, {
      nodeEnv: "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
      sqlitePath: "tmp/synthetic-target.sqlite",
    });
    expect(third.receiptsCleared).toBe(0);
    expect(third.datasetDigest).toBe(first.datasetDigest);
    expect(third.rows).toEqual(SYNTHETIC_DEMO_CUSTOMERS);
  });

  it("HR-D12-004: production & partner guards block synthetic demo reset against non-demo targets", () => {
    // 1. Refuses NODE_ENV=production
    expect(() =>
      assertSyntheticDemoResetAllowed({
        nodeEnv: "production",
        deploymentMode: "local-dev",
        allowSyntheticReset: true,
        databaseUrl: "postgres://handrail_target:pw@127.0.0.1:5432/crm_target",
      })
    ).toThrow(/NODE_ENV=production/);

    // 2. Refuses pilot / production deployment modes
    expect(() =>
      assertSyntheticDemoResetAllowed({
        nodeEnv: "development",
        deploymentMode: "pilot",
        allowSyntheticReset: true,
        databaseUrl: "postgres://handrail_target:pw@127.0.0.1:5432/crm_target",
      })
    ).toThrow(/deployment mode 'pilot'/);

    // 3. Refuses without explicit opt-in
    expect(() =>
      assertSyntheticDemoResetAllowed({
        nodeEnv: "development",
        deploymentMode: "local-dev",
        allowSyntheticReset: false,
        databaseUrl: "postgres://handrail_target:pw@127.0.0.1:5432/crm_target",
      })
    ).toThrow(/allowSyntheticReset=true/);

    // 4. Refuses non-local / remote customer database host
    expect(() =>
      assertSyntheticDemoResetAllowed({
        nodeEnv: "development",
        deploymentMode: "local-dev",
        allowSyntheticReset: true,
        databaseUrl: "postgres://u:p@prod-crm.customer.example:5432/crm_target",
      })
    ).toThrow(/non-local\/non-demo host/);

    // 5. Refuses non-demo database name even on loopback
    expect(() =>
      assertSyntheticDemoResetAllowed({
        nodeEnv: "development",
        deploymentMode: "local-dev",
        allowSyntheticReset: true,
        databaseUrl: "postgres://u:p@127.0.0.1:5432/customer_production",
      })
    ).toThrow(/non-demo database 'customer_production'/);

    // 6. Refuses production/partner SQLite paths
    expect(() =>
      assertSyntheticDemoResetAllowed({
        nodeEnv: "development",
        deploymentMode: "local-dev",
        allowSyntheticReset: true,
        sqlitePath: "/var/lib/handrail/partner-pilot.sqlite",
      })
    ).toThrow(/production\/partner/);

    // 7. PostgreSQL seed SQL file itself contains an unbypassable database-name guard
    const pgSeedSql = readFileSync(resolve(ROOT, "db/target/004_synthetic_demo_seed_pg.sql"), "utf8");
    expect(pgSeedSql).toContain("current_database() NOT IN ('crm_target', 'handrail_target_test')");
    expect(pgSeedSql).toContain("RAISE EXCEPTION");
  });

  it("HR-D12-005: canonical customer.set_support_tier@1 table_update contract is unchanged and covers ALLOW, REQUIRE_APPROVAL, NO_OP, DENY, STALE, and idempotency", async () => {
    const reg = new ActionRegistry();
    const def = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

    // Canonical contract & execution mode unchanged (table_update, not stored_function)
    expect(def.action).toBe("customer.set_support_tier");
    expect(def.version).toBe(1);
    expect(def.target.table).toBe("customers");
    expect(def.target.execution_mode).toBeUndefined();
    expect(def.limits.max_rows).toBe(1);
    expect(def.sensitivity.redact_columns).toEqual(["email", "phone", "payment_reference"]);
    expect(def.undo.mode).toBe("conditional_restore_changed_columns");

    // Deterministic policy vectors
    const now = new Date("2026-12-27T12:00:00.000Z");
    const validUntil = "2027-03-01T00:00:00.000Z";
    const basePolicy: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: "day2-vectors",
      version: 1,
      environment: "staging",
      valid_until: validUntil,
      default_decision: "deny",
      rules: [
        {
          action: "customer.set_support_tier",
          allowed_environments: ["staging"],
          max_rows_override: 1,
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
        },
      ],
    };

    // REQUIRE_APPROVAL on cus_101 (standard -> priority)
    const reqApproval = evaluateProposalPolicy({
      actionDef: def,
      policy: basePolicy,
      policyDigest: "dig1",
      environment: "staging",
      trustedActor: { id: "agent-1", role: "agent", active: true },
      killSwitchActive: false,
      rowCount: 1,
      beforeRows: [{ customer_id: "cus_101", support_tier: "standard", version: 1 }],
      proposedUpdates: { support_tier: "priority" },
      now,
    });
    expect(reqApproval.decision).toBe("REQUIRE_APPROVAL");

    // NO_OP on cus_103 (already priority)
    const noOp = evaluateProposalPolicy({
      actionDef: def,
      policy: basePolicy,
      policyDigest: "dig1",
      environment: "staging",
      trustedActor: { id: "agent-1", role: "agent", active: true },
      killSwitchActive: false,
      rowCount: 1,
      beforeRows: [{ customer_id: "cus_103", support_tier: "priority", version: 3 }],
      proposedUpdates: { support_tier: "priority" },
      now,
    });
    expect(noOp.decision).toBe("NO_OP");

    // DENY on kill switch active
    const denyKillSwitch = evaluateProposalPolicy({
      actionDef: def,
      policy: basePolicy,
      policyDigest: "dig1",
      environment: "staging",
      trustedActor: { id: "agent-1", role: "agent", active: true },
      killSwitchActive: true,
      rowCount: 1,
      beforeRows: [{ customer_id: "cus_101", support_tier: "standard", version: 1 }],
      proposedUpdates: { support_tier: "priority" },
      now,
    });
    expect(denyKillSwitch.decision).toBe("DENY");
    expect(denyKillSwitch.errorCode).toBe("KILL_SWITCH_ACTIVE");

    // ALLOW rule vector
    const allowPolicy: PolicyRuleSetV2 = {
      ...basePolicy,
      rules: [{ ...basePolicy.rules[0], decision: "allow" }],
    };
    const allowDecision = evaluateProposalPolicy({
      actionDef: def,
      policy: allowPolicy,
      policyDigest: "dig-allow",
      environment: "staging",
      trustedActor: { id: "agent-1", role: "agent", active: true },
      killSwitchActive: false,
      rowCount: 1,
      beforeRows: [{ customer_id: "cus_101", support_tier: "standard", version: 1 }],
      proposedUpdates: { support_tier: "priority" },
      now,
    });
    expect(allowDecision.decision).toBe("ALLOW");

    // End-to-end STALE + idempotency conflict + NO_OP zero-write on seeded 5-row fixture
    h = await createFullPilotHarness("day2-policy-e2e");
    resetSyntheticSqliteTarget(h.targetHandle.db, {
      nodeEnv: "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
      sqlitePath: "tmp/day2.sqlite",
    });

    // Idempotent replay vs changed payload conflict
    const p1 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "day2-idemp-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_104", support_tier: "priority" },
        reason: "Day 2 stale version test",
        mode: "live",
      },
    });
    expect(p1.statusCode).toBe(202);
    const p1Id = p1.json().proposal_id as string;

    const p1Replay = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "day2-idemp-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_104", support_tier: "priority" },
        reason: "Day 2 stale version test",
        mode: "live",
      },
    });
    expect(p1Replay.json().proposal_id).toBe(p1Id);

    const p1Conflict = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "day2-idemp-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Changed target on same key",
        mode: "live",
      },
    });
    expect(p1Conflict.statusCode).toBe(409);

    // Preview cus_104, approve it, then drift cus_104 version concurrently -> APPLY must become STALE without mutating
    await h.edge.pollOnce();
    const reviewer = await h.loginAndCsrf("reviewer");
    const detailRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p1Id}`,
      headers: { cookie: reviewer.cookieHeader },
    });
    const detail = detailRes.json() as { proposal: { preview_digest: string; policy_version: number } };
    const approveRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: {
        preview_digest: detail.proposal.preview_digest,
        policy_version: detail.proposal.policy_version,
        reason: "Day 2 synthetic approval",
      },
    });
    expect(approveRes.statusCode).toBe(200);

    // Concurrent out-of-band edit bumps cus_104 version before Edge applies
    h.execTarget(`UPDATE customers SET version = version + 1 WHERE customer_id = 'cus_104'`);

    const applyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(applyRes.statusCode).toBe(202);
    await h.edge.pollOnce();

    const afterDetail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p1Id}`,
      headers: { cookie: reviewer.cookieHeader },
    });
    expect(afterDetail.json().proposal.status).toBe("STALE");

    const cus104Rows = h.queryTarget(`SELECT support_tier, version FROM customers WHERE customer_id = 'cus_104'`);
    expect(cus104Rows[0]?.support_tier).toBe("standard");
    expect(Number(cus104Rows[0]?.version)).toBe(3);
  });

  it("HR-D12-006: Synthetic demo MFA tokens are stripped of MFA assurance in production and cannot authorize admin or target-write routes", async () => {
    const prevEnv = process.env.NODE_ENV;
    h = await createFullPilotHarness("day2-synthetic-mfa-boundary");

    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "day2-demo-mfa-k1",
      use: "sig",
      alg: "RS256",
    };
    const issuer = "https://idp.day2-boundary.example";
    const clientId = "handrail-day2-console";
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
        const nowSec = Math.floor(h!.clock.nowMs() / 1000);
        // Token explicitly simulates Demo IdP issuing Synthetic demo MFA
        const token = signJwt(
          { alg: "RS256", typ: "JWT", kid: "day2-demo-mfa-k1" },
          {
            iss: issuer,
            sub: "org_owner",
            aud: clientId,
            nonce: capturedNonce,
            iat: nowSec,
            exp: nowSec + 300,
            auth_time: nowSec,
            amr: ["pwd", "mfa", "synthetic_demo_mfa"],
            acr: "urn:handrail:synthetic-demo-mfa",
            handrail_demo_synthetic_mfa: true,
            email: "owner@acme.test",
            email_verified: true,
          },
          idpKeys.privateKey
        );
        return new Response(JSON.stringify({ id_token: token }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const oidc: OidcConfig = {
      issuer,
      clientId,
      redirectUri: "https://console.handrail.example/auth/oidc/callback",
      tenantId: h.tenantAId,
      allowOrganizationAdministration: true,
      allowProductionApprovals: false,
      maxMfaAgeSeconds: 900,
      fetchFn: mockFetch,
      now: () => h!.clock.nowMs(),
    };

    const app = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: randomBytes(24).toString("hex"),
      csrfSecret: randomBytes(24).toString("hex"),
      oidc,
    });

    try {
      // 1. In production mode, Synthetic demo MFA MUST be stripped -> mfa_verified=false, admin writes denied (403)
      process.env.NODE_ENV = "production";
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
      expect(cb.statusCode).toBe(200);
      expect(cb.json().mfa_verified).toBe(false);
      expect(cb.json().synthetic_demo_mfa).toBe(true);

      const sessCookie = extractCookies(cb.headers["set-cookie"]);
      const csrfRes = await app.inject({ method: "GET", url: "/auth/csrf", headers: { cookie: sessCookie } });
      const cookie = [sessCookie, extractCookies(csrfRes.headers["set-cookie"])].filter(Boolean).join("; ");
      const csrf = (csrfRes.json() as { csrfToken: string }).csrfToken;

      const meRes = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie } });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().mfa_verified).toBe(false);
      expect(meRes.json().synthetic_demo_mfa).toBe(true);

      // Admin write MUST fail closed because synthetic demo MFA does not satisfy production MFA
      const adminDenied = await app.inject({
        method: "PATCH",
        url: `/v1/organizations/${h.tenantAId}`,
        headers: { cookie, "x-csrf-token": csrf },
        payload: { name: "Blocked Synthetic MFA Admin Write" },
      });
      expect(adminDenied.statusCode).toBe(403);

      // 2. In non-production local demo mode, session explicitly reports synthetic_demo_mfa=true
      process.env.NODE_ENV = "development";
      const devStart = await app.inject({ method: "GET", url: "/auth/oidc/start" });
      const devAuthUrl = new URL(devStart.headers.location as string);
      const devTxCookie = extractCookies(devStart.headers["set-cookie"]);
      capturedNonce = devAuthUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = devAuthUrl.searchParams.get("code_challenge") ?? "";

      const devCb = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=code-2&state=${encodeURIComponent(devAuthUrl.searchParams.get("state") ?? "")}`,
        headers: { cookie: devTxCookie, accept: "application/json" },
      });
      expect(devCb.statusCode).toBe(200);
      expect(devCb.json().mfa_verified).toBe(true);
      expect(devCb.json().synthetic_demo_mfa).toBe(true);
    } finally {
      process.env.NODE_ENV = prevEnv;
      await app.close();
    }
  });
});
