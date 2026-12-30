import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Policy Version History API (Slice 5 governance & tenant isolation)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("returns immutable signed policy versions newest-first after publication and enforces cross-tenant 404 isolation", async () => {
    h = await createFullPilotHarness("policy-versions-history");
    const ownerA = await h.loginAndCsrf("org_owner");

    // 1. Unauthenticated access rejected
    const unauth = await h.app.inject({
      method: "GET",
      url: `/v1/policies/${h.stagingEnvId}/versions`,
    });
    expect(unauth.statusCode).toBe(401);

    // 2. Initial version history returns v1
    const v1Res = await h.app.inject({
      method: "GET",
      url: `/v1/policies/${h.stagingEnvId}/versions`,
      headers: { cookie: ownerA.cookieHeader },
    });
    expect(v1Res.statusCode).toBe(200);
    const v1Body = v1Res.json() as {
      environment_id: string;
      environment_name: string;
      active_version: number;
      versions: Array<{ version: number; digest: string; kid: string; rules: Record<string, unknown> }>;
    };
    expect(v1Body.environment_id).toBe(h.stagingEnvId);
    expect(v1Body.environment_name).toBe("staging");
    expect(v1Body.active_version).toBe(1);
    expect(v1Body.versions).toHaveLength(1);
    expect(v1Body.versions[0].version).toBe(1);
    expect(v1Body.versions[0].digest).toMatch(/^[0-9a-f]{64}$/);

    // 3. Publish v2 with tighter approval TTL -> history returns [v2, v1] newest-first
    const v1Rules = v1Body.versions[0].rules as {
      schema_version: number;
      policy_id: string;
      version: number;
      environment: string;
      valid_until: string;
      default_decision: "deny";
      rules: Array<Record<string, unknown>>;
    };
    const nextRules = {
      ...v1Rules,
      version: 2,
      rules: v1Rules.rules.map((r) => ({ ...r, approval_ttl_seconds: 600 })),
    };

    const pubRes = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: ownerA.cookieHeader, "x-csrf-token": ownerA.csrfToken },
      payload: nextRules,
    });
    expect(pubRes.statusCode).toBe(200);

    const v2Res = await h.app.inject({
      method: "GET",
      url: `/v1/policies/${h.stagingEnvId}/versions`,
      headers: { cookie: ownerA.cookieHeader },
    });
    expect(v2Res.statusCode).toBe(200);
    const v2Body = v2Res.json() as typeof v1Body;
    expect(v2Body.active_version).toBe(2);
    expect(v2Body.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(v2Body.versions[0].digest).not.toBe(v2Body.versions[1].digest);

    // 4. Cross-tenant isolation: privileged Tenant B org_owner gets 404 on Tenant A environment
    const pwRow = h.cpDb
      .prepare(`SELECT password_hash FROM users WHERE tenant_id = ? AND external_subject = 'tenant_b_reviewer' LIMIT 1`)
      .get(h.tenantBId) as { password_hash: string };
    h.cpDb
      .prepare(
        `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
         VALUES (?, ?, 'tenant_b_owner', 'org_owner', 'active', 1, ?, ?)`
      )
      .run(randomUUID(), h.tenantBId, pwRow.password_hash, h.clock.nowIso());
    const ownerB = await h.loginAndCsrf("tenant_b_owner", undefined, h.tenantBId);

    const crossRes = await h.app.inject({
      method: "GET",
      url: `/v1/policies/${h.stagingEnvId}/versions`,
      headers: { cookie: ownerB.cookieHeader },
    });
    expect(crossRes.statusCode).toBe(404);
    expect(crossRes.body).not.toContain(v2Body.versions[0].digest);
  });
});
