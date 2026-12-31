import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { IntegrationRecord } from "@handrail/contracts";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Integration Manifest & Connector Health Registry API (Slice 4 security & truthfulness)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("enforces secret-ref rejection, unverified initial status, deterministic health transitions, and audited disconnect", async () => {
    h = await createFullPilotHarness("integrations-lifecycle");
    const owner = await h.loginAndCsrf("org_owner");
    const auditor = await h.loginAndCsrf("auditor");

    // 1. Auditor (non-admin) is forbidden from registering integrations
    const forbiddenCreate = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
      payload: {
        connector_id: "postgresql",
        environment_id: h.stagingEnvId,
        display_name: "Auditor Attempt",
      },
    });
    expect(forbiddenCreate.statusCode).toBe(403);

    // 2. Control Plane rejects raw secrets in secret_ref (connection string password, bearer token, inline secret)
    for (const leakedRef of [
      "postgres://readonly:supersecretpass@db.internal:5432/crm",
      "password=my_secret_value",
      "hr_edg_key123.secret456",
      "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    ]) {
      const rejected = await h.app.inject({
        method: "POST",
        url: "/v1/integrations",
        headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
        payload: {
          connector_id: "postgresql",
          environment_id: h.stagingEnvId,
          display_name: "Primary CRM DB",
          secret_ref: leakedRef,
        },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe("INVALID_REQUEST");
    }

    // 3. Register PostgreSQL integration with non-secret Edge pointer -> starts strictly UNVERIFIED with mutate: false
    const createPg = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        connector_id: "postgresql",
        environment_id: h.stagingEnvId,
        display_name: "Primary CRM PostgreSQL",
        secret_ref: "edge_secret://staging/crm-pg-readonly",
        data_classification: "restricted_pii_redacted",
      },
    });
    expect(createPg.statusCode).toBe(201);
    const pgRec = (createPg.json() as { integration: IntegrationRecord }).integration;
    expect(pgRec.health_status).toBe("unverified");
    expect(pgRec.capabilities.mutate).toBe(false);
    expect(pgRec.capabilities.read).toBe(true);
    expect(pgRec.capabilities.preview).toBe(true);
    expect(pgRec.capabilities.verify).toBe(true);
    expect(pgRec.secret_ref).toBe("edge_secret://staging/crm-pg-readonly");

    // 4. Read-only auditor is FORBIDDEN from mutating connector health checks (OWASP API5)
    const auditorTest = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${pgRec.id}/test`,
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
    });
    expect(auditorTest.statusCode).toBe(403);

    // 4b. Authorized health check BEFORE any Edge heartbeat -> truthfully DEGRADED (never falsely healthy!)
    const preHbTest = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${pgRec.id}/test`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
    });
    expect(preHbTest.statusCode).toBe(200);
    expect(preHbTest.json().health_status).toBe("degraded");
    expect(preHbTest.json().integration.health_status).toBe("degraded");

    // 5. Real Edge Gateway heartbeat + policy bundle refresh -> health check transitions to HEALTHY
    await h.edge.refreshBundle();
    await h.edge.sendHeartbeat();
    const postHbTest = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${pgRec.id}/test`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
    });
    expect(postHbTest.statusCode).toBe(200);
    expect(postHbTest.json().health_status).toBe("healthy");
    expect(postHbTest.json().integration.health_status).toBe("healthy");
    expect(postHbTest.json().integration.last_health_check_at).toBeTruthy();

    // 6. MCP Server connector checks active environment-scoped agent credentials -> HEALTHY
    const createMcp = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        connector_id: "mcp_server",
        environment_id: h.stagingEnvId,
        display_name: "Support Agent MCP Bridge",
      },
    });
    expect(createMcp.statusCode).toBe(201);
    const mcpRec = (createMcp.json() as { integration: IntegrationRecord }).integration;
    expect(mcpRec.health_status).toBe("unverified");

    const mcpTest = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${mcpRec.id}/test`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
    });
    expect(mcpTest.statusCode).toBe(200);
    expect(mcpTest.json().health_status).toBe("healthy");

    // 7. Partner-scoped SaaS observer truthfully reports DEGRADED (never fakes healthy)
    const createSaas = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        connector_id: "saas_webhook_observer",
        environment_id: h.stagingEnvId,
        display_name: "Partner Ticketing Observer",
      },
    });
    expect(createSaas.statusCode).toBe(201);
    const saasRec = (createSaas.json() as { integration: IntegrationRecord }).integration;
    const saasTest = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${saasRec.id}/test`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
    });
    expect(saasTest.statusCode).toBe(200);
    expect(saasTest.json().health_status).toBe("degraded");

    // 8. Auditor cannot disconnect; owner disconnects with audit trail
    const forbiddenDisconnect = await h.app.inject({
      method: "DELETE",
      url: `/v1/integrations/${pgRec.id}`,
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
      payload: { reason: "Unauthorized disconnect" },
    });
    expect(forbiddenDisconnect.statusCode).toBe(403);

    const disconnectRes = await h.app.inject({
      method: "DELETE",
      url: `/v1/integrations/${pgRec.id}`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { reason: "Rotating target database connector" },
    });
    expect(disconnectRes.statusCode).toBe(200);
    expect(disconnectRes.json().disconnected).toBe(true);
    expect(disconnectRes.json().integration.health_status).toBe("disconnected");
    expect(disconnectRes.json().integration.disconnected_at).toBeTruthy();

    // Verify immutable tenant audit chain recorded register + health_checked + disconnected
    const auditEvents = await h.store.getAuditEvents(h.tenantAId, h.tenantAId);
    const types = auditEvents.map((e) => e.event_type);
    expect(types).toContain("integration.registered");
    expect(types).toContain("integration.health_checked");
    expect(types).toContain("integration.disconnected");
  });

  it("enforces strict cross-tenant isolation across list, get, create, test, and disconnect", async () => {
    h = await createFullPilotHarness("integrations-tenant-isolation");
    const ownerA = await h.loginAndCsrf("org_owner");

    // Seed a privileged org_owner with fresh MFA inside Tenant B to prove isolation holds even for full tenant admins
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

    // Register an integration in Tenant A
    const created = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: ownerA.cookieHeader, "x-csrf-token": ownerA.csrfToken },
      payload: {
        connector_id: "postgresql",
        environment_id: h.stagingEnvId,
        display_name: "Tenant A Confidential Warehouse",
        secret_ref: "edge_secret://tenant-a/warehouse",
      },
    });
    expect(created.statusCode).toBe(201);
    const integrationAId = (created.json() as { integration: IntegrationRecord }).integration.id;

    // Tenant B list must NOT contain Tenant A's integration
    const listB = await h.app.inject({
      method: "GET",
      url: "/v1/integrations",
      headers: { cookie: ownerB.cookieHeader },
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json().integrations).toHaveLength(0);
    expect(JSON.stringify(listB.json())).not.toContain("Tenant A Confidential Warehouse");

    // Tenant B probing Tenant A's integration by UUID -> 404 NOT_FOUND on GET, POST /test, DELETE
    const getB = await h.app.inject({
      method: "GET",
      url: `/v1/integrations/${integrationAId}`,
      headers: { cookie: ownerB.cookieHeader },
    });
    expect(getB.statusCode).toBe(404);

    const testB = await h.app.inject({
      method: "POST",
      url: `/v1/integrations/${integrationAId}/test`,
      headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
    });
    expect(testB.statusCode).toBe(404);

    const delB = await h.app.inject({
      method: "DELETE",
      url: `/v1/integrations/${integrationAId}`,
      headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
      payload: { reason: "Cross-tenant tamper attempt" },
    });
    expect(delB.statusCode).toBe(404);

    // Tenant B attempting to register an integration bound to Tenant A's environment_id -> 404 NOT_FOUND
    const crossEnvCreate = await h.app.inject({
      method: "POST",
      url: "/v1/integrations",
      headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
      payload: {
        connector_id: "postgresql",
        environment_id: h.stagingEnvId,
        display_name: "Cross Tenant Env Probe",
      },
    });
    expect(crossEnvCreate.statusCode).toBe(404);

    // Tenant B filtering by Tenant A's environment_id -> 404 NOT_FOUND
    const crossEnvList = await h.app.inject({
      method: "GET",
      url: `/v1/integrations?environment_id=${h.stagingEnvId}`,
      headers: { cookie: ownerB.cookieHeader },
    });
    expect(crossEnvList.statusCode).toBe(404);

    // Non-existent UUID in Tenant A -> 404 NOT_FOUND
    const missingGet = await h.app.inject({
      method: "GET",
      url: `/v1/integrations/${randomUUID()}`,
      headers: { cookie: ownerA.cookieHeader },
    });
    expect(missingGet.statusCode).toBe(404);
  });
});
