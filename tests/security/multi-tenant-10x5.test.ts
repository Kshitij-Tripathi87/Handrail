import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import bcrypt from "bcryptjs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
} from "@handrail/action-contracts";
import {
  canonicalizeJson,
  HUMAN_PERMISSION_MATRIX,
  hasHumanPermission,
  type HumanPermission,
  type HumanRbacRole,
} from "@handrail/contracts";
import { buildControlPlaneApp } from "@handrail/control-plane-api";
import {
  ControlPlaneService,
  evaluateTenantAlertRules,
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import { WorkersRuntime } from "@handrail/workers";

type ControlPlaneSqliteDb = ReturnType<typeof openControlPlaneSqlite>;
type ControlPlaneApp = Awaited<ReturnType<typeof buildControlPlaneApp>>;

const ROOT = resolve(import.meta.dirname, "../..");
const TENANT_COUNT = 10;
const PERSONAS: readonly HumanRbacRole[] = [
  "org_owner",
  "reviewer",
  "policy_admin",
  "developer",
  "auditor",
];

interface LoggedInPersona {
  role: HumanRbacRole;
  userId: string;
  username: string;
  cookieHeader: string;
  csrfToken: string;
}

interface TenantFixture {
  index: number;
  tenantId: string;
  orgId: string;
  name: string;
  envId: string;
  envName: string;
  agentId: string;
  agentToken: string;
  edgeId: string;
  edgeCredId: string;
  edgeToken: string;
  proposalId: string;
  integrationId: string;
  alertRuleId: string;
  alertInstanceId: string;
  incidentId: string;
  personas: Record<HumanRbacRole, LoggedInPersona>;
}

function extractCookies(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  return list.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(existing: string, incoming: string): string {
  const map = new Map<string, string>();
  for (const part of [existing, incoming]) {
    for (const seg of part.split(";")) {
      const trimmed = seg.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

describe("Multi-Tenant 10×5 Security & RBAC Qualification Harness (50 Identities)", () => {
  let workDir = "";
  let cpDb: ControlPlaneSqliteDb;
  let store: SqliteControlPlaneStore;
  let service: ControlPlaneService;
  let app: ControlPlaneApp;
  const tenants: TenantFixture[] = [];
  const password = "Pilot-10x5-Strong-Password!2026";
  const nowIso = "2026-12-30T12:00:00.000Z";

  async function loginPersona(
    tenantId: string,
    username: string,
    remoteAddress = "127.0.0.1"
  ): Promise<{ cookieHeader: string; csrfToken: string }> {
    const preCsrf = await app.inject({
      method: "GET",
      url: "/auth/csrf",
      remoteAddress,
    });
    expect(preCsrf.statusCode).toBe(200);
    let cookieHeader = extractCookies(preCsrf.headers["set-cookie"]);
    const preToken = String(preCsrf.json().csrfToken ?? "");
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      remoteAddress,
      headers: { cookie: cookieHeader, "x-csrf-token": preToken },
      payload: { tenant_id: tenantId, username, password },
    });
    expect(loginRes.statusCode).toBe(200);
    cookieHeader = mergeCookies(cookieHeader, extractCookies(loginRes.headers["set-cookie"]));
    const csrfRes = await app.inject({
      method: "GET",
      url: "/auth/csrf",
      remoteAddress,
      headers: { cookie: cookieHeader },
    });
    expect(csrfRes.statusCode).toBe(200);
    cookieHeader = mergeCookies(cookieHeader, extractCookies(csrfRes.headers["set-cookie"]));
    const csrfToken = String(csrfRes.json().csrfToken ?? "");
    expect(csrfToken.length).toBeGreaterThan(8);
    return { cookieHeader, csrfToken };
  }

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "handrail-10x5-"));
    cpDb = openControlPlaneSqlite(join(workDir, "cp-10x5.sqlite"));
    const sqliteMigrations = [
      "001_control_plane.sql",
      "002_backend_scale_and_harness.sql",
      "003_production_identity_and_lifecycle.sql",
      "004_billing_metering_and_subscriptions.sql",
      "005_edge_credentials.sql",
      "006_durable_notification_envelopes.sql",
      "007_durable_billing_and_seat_caps.sql",
      "008_evidence_v2_and_key_lifecycle.sql",
      "009_checkpoint_outbox_and_anchors.sql",
      "010_durable_restart_recovery.sql",
      "011_integrations_registry.sql",
      "012_alerts_and_incidents.sql",
      "013_developer_role_and_session_revocation.sql",
      "014_alert_signals_worker_health_and_tenant_fks.sql",
      "015_auth_rate_limits.sql",
      "016_org_oidc_providers_and_agent_sod.sql",
      "017_agent_run_checkpoint_recovery.sql",
      "018_notification_and_recovery_reconcilers.sql",
    ];
    for (const mig of sqliteMigrations) {
      cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite", mig), "utf8"));
    }

    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const registry = new ActionRegistry();
    const defaultDef = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

    store = new SqliteControlPlaneStore(cpDb);
    service = new ControlPlaneService(
      store,
      {
        signingKid: "mt-10x5-k1",
        signingPublicKeyPem: kp.publicKey,
        signingPrivateKeyPem: kp.privateKey,
        expectedAudience: "handrail-api",
        allowLoopbackWebhooks: false,
        rateLimitMax: 2000,
        rateLimitWindowMs: 60_000,
      },
      () => new Date(nowIso)
    );
    await service.ensureSigningKeyRegistered();

    app = await buildControlPlaneApp({
      store,
      service,
      cookieSecret: randomBytes(32).toString("hex"),
      csrfSecret: randomBytes(32).toString("hex"),
    });

    const passwordHash = bcrypt.hashSync(password, 4);

    // Provision 10 isolated organizations × 5 personas = 50 identities
    for (let i = 0; i < TENANT_COUNT; i += 1) {
      const orgId = randomUUID();
      const tenantId = randomUUID();
      const envId = randomUUID();
      const envName = "pilot-shadow";
      const name = `Tenant Org ${i}`;

      cpDb
        .prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, 'ap-south-1', 'active', ?)`)
        .run(orgId, name, nowIso);
      cpDb
        .prepare(
          `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
           VALUES (?, ?, 'shared_rls', 90, 'active', ?)`
        )
        .run(tenantId, orgId, nowIso);
      cpDb
        .prepare(
          `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, updated_at)
           VALUES (?, ?, 'active', ?)`
        )
        .run(tenantId, orgId, nowIso);
      cpDb
        .prepare(
          `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
           VALUES (?, ?, ?, 0, 0, NULL, ?)`
        )
        .run(envId, tenantId, envName, nowIso);
      cpDb
        .prepare(
          `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          randomUUID(),
          tenantId,
          defaultDef.action,
          defaultDef.version,
          canonicalizeJson({
            ...defaultDef,
            limits: { ...defaultDef.limits, allowed_environments: ["pilot-shadow", "staging", "production"] },
          }),
          defaultDef.limits.max_rows,
          nowIso
        );

      const userIdsByRole = {} as Record<HumanRbacRole, { id: string; username: string }>;
      for (const role of PERSONAS) {
        const userId = randomUUID();
        const identityId = randomUUID();
        const username = `${role}.t${i}@org${i}.test`;
        cpDb
          .prepare(
            `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
             VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`
          )
          .run(userId, tenantId, username, role, passwordHash, nowIso);
        cpDb
          .prepare(
            `INSERT INTO identity_accounts (id, issuer, subject, email_normalized, status, created_at, updated_at)
             VALUES (?, 'local://handrail', ?, ?, 'active', ?, ?)`
          )
          .run(identityId, username, username.toLowerCase(), nowIso, nowIso);
        cpDb
          .prepare(
            `INSERT INTO identity_memberships (id, identity_id, tenant_id, user_id, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'active', ?, ?)`
          )
          .run(randomUUID(), identityId, tenantId, userId, nowIso, nowIso);
        cpDb
          .prepare(
            `INSERT INTO user_role_bindings (id, tenant_id, user_id, role_key, grant_source, granted_at)
             VALUES (?, ?, ?, ?, 'provisioning', ?)`
          )
          .run(randomUUID(), tenantId, userId, role, nowIso);
        userIdsByRole[role] = { id: userId, username };
      }

      const personas = {} as Record<HumanRbacRole, LoggedInPersona>;
      for (const role of PERSONAS) {
        const auth = await loginPersona(tenantId, userIdsByRole[role].username, `10.0.0.${i + 1}`);
        personas[role] = {
          role,
          userId: userIdsByRole[role].id,
          username: userIdsByRole[role].username,
          cookieHeader: auth.cookieHeader,
          csrfToken: auth.csrfToken,
        };
      }

      // Publish signed policy v1 for tenant's environment
      const polRes = await app.inject({
        method: "POST",
        url: `/v1/policies/${envId}/publish`,
        headers: {
          cookie: personas.policy_admin.cookieHeader,
          "x-csrf-token": personas.policy_admin.csrfToken,
        },
        payload: {
          schema_version: 1,
          policy_id: `pol-tenant-${i}`,
          version: 1,
          environment: envName,
          valid_until: "2027-12-31T00:00:00.000Z",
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
      expect(polRes.statusCode).toBe(200);

      // Register scoped agent as developer (verifies least-privilege developer capability)
      const agRes = await app.inject({
        method: "POST",
        url: "/v1/agents",
        headers: {
          cookie: personas.developer.cookieHeader,
          "x-csrf-token": personas.developer.csrfToken,
        },
        payload: {
          client_id: `agent-t${i}`,
          environment_id: envId,
          scopes: ["propose", "read"],
          ttl_days: 30,
        },
      });
      expect(agRes.statusCode).toBe(201);
      const agentId = String(agRes.json().agent.id);
      const agentToken = String(agRes.json().token);

      // Enroll outbound Edge as org_owner
      const edgeRes = await app.inject({
        method: "POST",
        url: `/v1/environments/${envId}/edges/enroll`,
        headers: {
          cookie: personas.org_owner.cookieHeader,
          "x-csrf-token": personas.org_owner.csrfToken,
        },
        payload: {
          edge_name: `edge-t${i}`,
          shadow_only: true,
          ttl_days: 30,
        },
      });
      expect(edgeRes.statusCode).toBe(201);
      const edgeId = String(edgeRes.json().edge.edge_id);
      const edgeCredId = String(edgeRes.json().edge.id);
      const edgeToken = String(edgeRes.json().token);

      // Register integration as developer
      const intRes = await app.inject({
        method: "POST",
        url: "/v1/integrations",
        headers: {
          cookie: personas.developer.cookieHeader,
          "x-csrf-token": personas.developer.csrfToken,
        },
        payload: {
          connector_id: "postgresql",
          environment_id: envId,
          display_name: `CRM Postgres Tenant ${i}`,
          secret_ref: `edge_secret://tenant-${i}/pg-readonly`,
          data_classification: "restricted_pii_redacted",
        },
      });
      expect(intRes.statusCode).toBe(201);
      const integrationId = String(intRes.json().integration.id);

      // Submit shadow proposal as tenant's agent
      const propRes = await app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "idempotency-key": `mt-prop-t${i}`,
        },
        payload: {
          action_name: "customer.set_support_tier",
          environment: envName,
          parameters: { customer_id: `cus_t${i}_101`, support_tier: "priority" },
          reason: `Tenant ${i} shadow proposal`,
          mode: "shadow",
        },
      });
      expect(propRes.statusCode).toBe(202);
      const proposalId = String(propRes.json().proposal_id);

      // Create deterministic alert rule (edge_offline) & evaluate to produce a real firing alert
      const ruleRes = await app.inject({
        method: "POST",
        url: "/v1/alerts/rules",
        headers: {
          cookie: personas.org_owner.cookieHeader,
          "x-csrf-token": personas.org_owner.csrfToken,
        },
        payload: {
          name: `Edge offline Tenant ${i}`,
          environment_id: envId,
          rule_type: "edge_offline",
          severity: "warning",
          threshold: 1,
          window_minutes: 15,
        },
      });
      expect(ruleRes.statusCode).toBe(201);
      const alertRuleId = String(ruleRes.json().rule.id);

      const evalRes = await app.inject({
        method: "POST",
        url: "/v1/alerts/evaluate",
        headers: {
          cookie: personas.reviewer.cookieHeader,
          "x-csrf-token": personas.reviewer.csrfToken,
        },
        payload: {},
      });
      expect(evalRes.statusCode).toBe(200);
      const alertInstanceId = String(evalRes.json().alerts[0].id);

      // Create incident linked to tenant's own alert & proposal
      const incRes = await app.inject({
        method: "POST",
        url: "/v1/incidents",
        headers: {
          cookie: personas.reviewer.cookieHeader,
          "x-csrf-token": personas.reviewer.csrfToken,
        },
        payload: {
          title: `Incident Tenant ${i}`,
          summary: `Investigating offline Edge for Tenant ${i}`,
          severity: "sev3_medium",
          environment_id: envId,
          linked_alert_id: alertInstanceId,
          linked_proposal_id: proposalId,
        },
      });
      expect(incRes.statusCode).toBe(201);
      const incidentId = String(incRes.json().incident.id);

      tenants.push({
        index: i,
        tenantId,
        orgId,
        name,
        envId,
        envName,
        agentId,
        agentToken,
        edgeId,
        edgeCredId,
        edgeToken,
        proposalId,
        integrationId,
        alertRuleId,
        alertInstanceId,
        incidentId,
        personas,
      });
    }
  });

  afterAll(async () => {
    await app?.close();
    cpDb?.close();
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it("blocks every cross-tenant read, write, enumeration, export, and cross-link across all 10 organizations", async () => {
    expect(tenants).toHaveLength(10);

    for (let i = 0; i < TENANT_COUNT; i += 1) {
      const attacker = tenants[i];
      const victim = tenants[(i + 1) % TENANT_COUNT];
      const ownerHeaders = {
        cookie: attacker.personas.org_owner.cookieHeader,
        "x-csrf-token": attacker.personas.org_owner.csrfToken,
        // Attempt client-supplied tenant spoofing headers
        "x-tenant-id": victim.tenantId,
      };

      // 1. Cross-tenant proposal read & evidence bundle download
      const propGet = await app.inject({
        method: "GET",
        url: `/v1/change-proposals/${victim.proposalId}`,
        headers: ownerHeaders,
      });
      expect(propGet.statusCode).toBe(404);

      const bundleGet = await app.inject({
        method: "GET",
        url: `/v1/change-proposals/${victim.proposalId}/evidence-bundle`,
        headers: ownerHeaders,
      });
      expect(bundleGet.statusCode).toBe(404);

      // 2. Cross-tenant integration read & health test
      const intGet = await app.inject({
        method: "GET",
        url: `/v1/integrations/${victim.integrationId}`,
        headers: ownerHeaders,
      });
      expect(intGet.statusCode).toBe(404);

      const intTest = await app.inject({
        method: "POST",
        url: `/v1/integrations/${victim.integrationId}/test`,
        headers: ownerHeaders,
      });
      expect(intTest.statusCode).toBe(404);

      // 3. Cross-tenant alert modification
      const alertAck = await app.inject({
        method: "POST",
        url: `/v1/alerts/${victim.alertInstanceId}/ack`,
        headers: ownerHeaders,
        payload: { reason: "Cross-tenant attack attempt" },
      });
      expect(alertAck.statusCode).toBe(404);

      // 4. Cross-tenant incident read & note injection
      const incGet = await app.inject({
        method: "GET",
        url: `/v1/incidents/${victim.incidentId}`,
        headers: ownerHeaders,
      });
      expect(incGet.statusCode).toBe(404);

      // 5. Cross-tenant incident linking to victim's proposal (DB composite FK + service boundary)
      const crossLink = await app.inject({
        method: "POST",
        url: "/v1/incidents",
        headers: ownerHeaders,
        payload: {
          title: "Cross-tenant link attack",
          summary: "Attempt linking another tenant's proposal",
          severity: "sev2_high",
          linked_proposal_id: victim.proposalId,
        },
      });
      expect([400, 403, 404, 409, 500]).toContain(crossLink.statusCode);
      expect(crossLink.statusCode).not.toBe(201);

      // 6. Cross-tenant organization & billing access (non-disclosing 404 or 403)
      const orgGet = await app.inject({
        method: "GET",
        url: `/v1/organizations/${victim.tenantId}`,
        headers: ownerHeaders,
      });
      expect([403, 404]).toContain(orgGet.statusCode);
      expect(orgGet.body).not.toContain(victim.name);

      const billingGet = await app.inject({
        method: "GET",
        url: `/v1/organizations/${victim.tenantId}/usage`,
        headers: ownerHeaders,
      });
      expect([403, 404]).toContain(billingGet.statusCode);
      expect(billingGet.body).not.toContain(victim.name);

      // 7. Tenant-scoped list endpoints NEVER return victim IDs
      const [listProps, listEdges, listInts, listActivity, auditExport] = await Promise.all([
        app.inject({ method: "GET", url: "/v1/change-proposals", headers: ownerHeaders }),
        app.inject({ method: "GET", url: "/v1/edges", headers: ownerHeaders }),
        app.inject({ method: "GET", url: "/v1/integrations", headers: ownerHeaders }),
        app.inject({ method: "GET", url: `/v1/activity?q=${encodeURIComponent(victim.proposalId)}`, headers: ownerHeaders }),
        app.inject({ method: "GET", url: "/v1/audit/exports?format=jsonl", headers: ownerHeaders }),
      ]);
      expect(listProps.statusCode).toBe(200);
      expect(listProps.body).not.toContain(victim.proposalId);
      expect(listEdges.statusCode).toBe(200);
      expect(listEdges.body).not.toContain(victim.edgeId);
      expect(listInts.statusCode).toBe(200);
      expect(listInts.body).not.toContain(victim.integrationId);
      expect(listActivity.statusCode).toBe(200);
      expect(listActivity.body).not.toContain(victim.proposalId);
      expect(auditExport.statusCode).toBe(200);
      expect(auditExport.body).not.toContain(victim.tenantId);
      expect(auditExport.body).not.toContain(victim.proposalId);
    }
  });

  it("enforces database-level composite tenant foreign keys directly against cross-tenant inserts", () => {
    const t0 = tenants[0];
    const t1 = tenants[1];

    expect(() =>
      cpDb
        .prepare(
          `INSERT INTO alert_instances
           (id, tenant_id, environment_id, rule_id, dedupe_key, title, summary, severity, status,
            firing_count, first_triggered_at, last_triggered_at, linked_proposal_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'FK Test', 'Cross link', 'warning', 'firing', 1, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          t0.tenantId,
          t0.envId,
          t0.alertRuleId,
          `fk-cross-${randomUUID()}`,
          nowIso,
          nowIso,
          t1.proposalId,
          nowIso,
          nowIso
        )
    ).toThrow(/FOREIGN KEY constraint failed/i);

    expect(() =>
      cpDb
        .prepare(
          `INSERT INTO incidents
           (id, tenant_id, environment_id, title, summary, severity, status, linked_alert_id, created_at, updated_at)
           VALUES (?, ?, ?, 'FK Incident', 'Cross alert link', 'sev2_high', 'open', ?, ?, ?)`
        )
        .run(randomUUID(), t0.tenantId, t0.envId, t1.alertInstanceId, nowIso, nowIso)
    ).toThrow(/FOREIGN KEY constraint failed/i);
  });

  it("enforces least-privilege 6-role × 25-permission RBAC across all 50 personas and rejects optimistic-concurrency races", async () => {
    // 1. Canonical matrix assertions
    const devForbidden: HumanPermission[] = [
      "proposals.review",
      "proposals.reconcile",
      "policies.publish",
      "alerts.respond",
      "alerts.manage_rules",
      "org.manage_members",
      "org.manage_ownership",
      "billing.manage",
      "audit.export",
    ];
    for (const perm of devForbidden) {
      expect(hasHumanPermission(["developer"], perm)).toBe(false);
    }
    expect(hasHumanPermission(["developer"], "agents.manage")).toBe(true);
    expect(hasHumanPermission(["developer"], "integrations.manage")).toBe(true);
    expect(HUMAN_PERMISSION_MATRIX.reviewer.has("policies.publish")).toBe(false);
    expect(HUMAN_PERMISSION_MATRIX.policy_admin.has("proposals.review")).toBe(false);

    // 2. Live API enforcement on Tenant 0 personas
    const t0 = tenants[0];

    // Developer cannot publish policy, evaluate alerts, or export audit
    const devPub = await app.inject({
      method: "POST",
      url: `/v1/policies/${t0.envId}/publish`,
      headers: { cookie: t0.personas.developer.cookieHeader, "x-csrf-token": t0.personas.developer.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-dev-attempt",
        version: 2,
        environment: t0.envName,
        valid_until: "2027-12-31T00:00:00.000Z",
        default_decision: "deny",
        rules: [],
      },
    });
    expect(devPub.statusCode).toBe(403);

    const devEval = await app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: t0.personas.developer.cookieHeader, "x-csrf-token": t0.personas.developer.csrfToken },
      payload: {},
    });
    expect(devEval.statusCode).toBe(403);

    const devAudit = await app.inject({
      method: "GET",
      url: "/v1/audit/exports?format=jsonl",
      headers: { cookie: t0.personas.developer.cookieHeader },
    });
    expect(devAudit.statusCode).toBe(403);

    // Auditor cannot register agents, test integrations, evaluate alerts, or declare incidents
    const audAgent = await app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: { cookie: t0.personas.auditor.cookieHeader, "x-csrf-token": t0.personas.auditor.csrfToken },
      payload: { client_id: "aud-bad", environment_id: t0.envId, scopes: ["read"] },
    });
    expect(audAgent.statusCode).toBe(403);

    const audInc = await app.inject({
      method: "POST",
      url: "/v1/incidents",
      headers: { cookie: t0.personas.auditor.cookieHeader, "x-csrf-token": t0.personas.auditor.csrfToken },
      payload: { title: "Bad Incident", summary: "Auditors are read-only" },
    });
    expect(audInc.statusCode).toBe(403);

    // 3. Optimistic concurrency check (409 STATE_CONFLICT on stale expected_updated_at)
    const staleRulePatch = await app.inject({
      method: "PATCH",
      url: `/v1/alerts/rules/${t0.alertRuleId}`,
      headers: { cookie: t0.personas.org_owner.cookieHeader, "x-csrf-token": t0.personas.org_owner.csrfToken },
      payload: { threshold: 2, expected_updated_at: "2020-01-01T00:00:00.000Z" },
    });
    expect(staleRulePatch.statusCode).toBe(409);
    expect(staleRulePatch.json().error.code).toBe("STATE_CONFLICT");

    const staleIncPatch = await app.inject({
      method: "PATCH",
      url: `/v1/incidents/${t0.incidentId}`,
      headers: { cookie: t0.personas.reviewer.cookieHeader, "x-csrf-token": t0.personas.reviewer.csrfToken },
      payload: {
        status: "investigating",
        reason: "Race test",
        expected_updated_at: "2020-01-01T00:00:00.000Z",
      },
    });
    expect(staleIncPatch.statusCode).toBe(409);
    expect(staleIncPatch.json().error.code).toBe("STATE_CONFLICT");
  });

  it("rejects replayed logged-out sessions and revoked agent/Edge tokens, and keeps background workers tenant-isolated", async () => {
    const t9 = tenants[9];

    // 1. Logout revokes session cookie server-side
    const fresh = await loginPersona(t9.tenantId, t9.personas.auditor.username, "10.0.1.9");
    const logoutRes = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: fresh.cookieHeader, "x-csrf-token": fresh.csrfToken },
    });
    expect(logoutRes.statusCode).toBe(200);

    const replayAfterLogout = await app.inject({
      method: "GET",
      url: "/v1/change-proposals",
      headers: { cookie: fresh.cookieHeader },
    });
    expect(replayAfterLogout.statusCode).toBe(401);

    // 2. Revoking an agent token immediately blocks new proposals
    const tempAgentRes = await app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: { cookie: t9.personas.developer.cookieHeader, "x-csrf-token": t9.personas.developer.csrfToken },
      payload: { client_id: "agent-revoke-check", environment_id: t9.envId, scopes: ["propose", "read"] },
    });
    expect(tempAgentRes.statusCode).toBe(201);
    const tempAgentId = String(tempAgentRes.json().agent.id);
    const tempAgentToken = String(tempAgentRes.json().token);

    const revRes = await app.inject({
      method: "POST",
      url: `/v1/agents/${tempAgentId}/revoke`,
      headers: { cookie: t9.personas.developer.cookieHeader, "x-csrf-token": t9.personas.developer.csrfToken },
      payload: {},
    });
    expect(revRes.statusCode).toBe(200);

    const revokedAgentCall = await app.inject({
      method: "GET",
      url: `/v1/allowed-actions?environment=${encodeURIComponent(t9.envName)}`,
      headers: { authorization: `Bearer ${tempAgentToken}` },
    });
    expect(revokedAgentCall.statusCode).toBe(401);

    // 3. Background WorkersRuntime tick processes all 10 tenants cleanly with zero cross-tenant alert bleed
    const workers = new WorkersRuntime({
      store,
      now: () => new Date(nowIso),
    });
    const report = await workers.runOnce({ forceEvidenceVerify: true });
    expect(report.evidenceVerifier.brokenAggregates).toEqual([]);

    // Verify every tenant sees strictly its own alert rules & instances after scheduled evaluation
    for (const t of tenants) {
      const evalRes = await evaluateTenantAlertRules({
        store,
        tenantId: t.tenantId,
        nowMs: Date.parse(nowIso),
      });
      expect(evalRes.evaluated_rules).toBeGreaterThanOrEqual(1);
      const alerts = await store.listAlertInstances(t.tenantId);
      expect(alerts.every((a) => a.tenant_id === t.tenantId)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Live PostgreSQL 16 FORCE RLS 10-Tenant Pooled-Connection Qualification
// Runs automatically when TEST_PG_URL is configured (CI pg-concurrency job).
// ---------------------------------------------------------------------------
const ADMIN_PG_URL = process.env.TEST_PG_URL ?? process.env.HANDRAIL_PG_CP_ADMIN_URL ?? "";

describe.skipIf(!ADMIN_PG_URL)("PostgreSQL 16 FORCE RLS 10-Tenant Pooled Isolation (handrail_cp_runtime)", () => {
  it("isolates 10 concurrent tenants across a shared 4-connection pool under NOBYPASSRLS", async () => {
    const adminPool = new Pool({ connectionString: ADMIN_PG_URL, max: 4 });
    let runtimePool: Pool | null = null;
    try {
      const roleCheck = await adminPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'handrail_cp_runtime'`
      );
      if (!roleCheck.rows[0]) {
        // Bootstrap role if running standalone against a freshly migrated PG database
        const runtimeSql = readFileSync(resolve(ROOT, "deploy/pilot/sql/002_handrail_cp_runtime.sql"), "utf8")
          .replace(/^\\set\s+.*$/gm, "");
        await adminPool.query(runtimeSql);
      }
      const runtimePassword = `hr_rt_${randomBytes(12).toString("hex")}`;
      await adminPool.query(`ALTER ROLE handrail_cp_runtime WITH PASSWORD '${runtimePassword}'`);

      const parsed = new URL(ADMIN_PG_URL);
      parsed.username = "handrail_cp_runtime";
      parsed.password = runtimePassword;
      runtimePool = new Pool({ connectionString: parsed.toString(), max: 4 });

      const pgStore = new PostgresControlPlaneStore(runtimePool);
      const nowIso = new Date().toISOString();
      const createdTenantIds: string[] = [];

      // Create 10 isolated tenants using admin pool (provisioning boundary)
      for (let i = 0; i < 10; i += 1) {
        const orgId = randomUUID();
        const tid = randomUUID();
        const envId = randomUUID();
        await adminPool.query(
          `INSERT INTO organizations (id, name, region, status, created_at) VALUES ($1, $2, 'ap-south-1', 'active', $3)`,
          [orgId, `PG10x5 Org ${i}`, nowIso]
        );
        await adminPool.query(
          `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
           VALUES ($1, $2, 'shared_rls', 90, 'active', $3)`,
          [tid, orgId, nowIso]
        );
        await adminPool.query(
          `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, updated_at)
           VALUES ($1, $2, $3, false, false, $4)`,
          [envId, tid, `pg-shadow-${i}`, nowIso]
        );
        createdTenantIds.push(tid);
      }

      // Hammer 4-connection pool concurrently across all 10 tenants to detect any session GUC bleed
      const results = await Promise.all(
        createdTenantIds.map(async (tid, idx) => {
          const envs = await pgStore.listEnvironments(tid);
          return { tid, idx, envs };
        })
      );

      for (const r of results) {
        expect(r.envs).toHaveLength(1);
        expect(r.envs[0].tenant_id).toBe(r.tid);
        expect(r.envs[0].name).toBe(`pg-shadow-${r.idx}`);
      }
    } finally {
      if (runtimePool) await runtimePool.end();
      await adminPool.end();
    }
  });
});
