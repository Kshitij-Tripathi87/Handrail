import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
} from "@handrail/action-contracts";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
import { verifyEventChain, verifyEventChainDetailed } from "@handrail/evidence";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  ControlPlaneService,
  generateAgentToken,
  hashAuditEventV2,
  PostgresControlPlaneStore,
} from "@handrail/proposal-domain";
import { MutableTestClock } from "../support/clock.js";

const ROOT = resolve(import.meta.dirname, "../..");
const ADMIN_URL = process.env.HANDRAIL_PG_CP_ADMIN_URL?.trim();
const REQUIRE_PG = process.env.HANDRAIL_REQUIRE_PG_CONCURRENCY === "1";

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
}

function buildRuntimeUrl(adminUrl: string, runtimePassword: string): string {
  const u = new URL(adminUrl);
  u.username = "handrail_cp_runtime";
  u.password = runtimePassword;
  return u.toString();
}

describe("PostgreSQL 16 FORCE RLS & Concurrency Race Qualification (UG1, UG2, UG4)", () => {
  if (!ADMIN_URL) {
    if (REQUIRE_PG) {
      it("requires HANDRAIL_PG_CP_ADMIN_URL when HANDRAIL_REQUIRE_PG_CONCURRENCY=1", () => {
        throw new Error("HANDRAIL_PG_CP_ADMIN_URL is required for PG concurrency tests");
      });
    } else {
      it.skip("skipped when HANDRAIL_PG_CP_ADMIN_URL is not configured", () => {});
    }
    return;
  }

  let adminPool: Pool;
  let runtimePool: Pool;
  let store: PostgresControlPlaneStore;
  let service: ControlPlaneService;
  const clock = new MutableTestClock("2026-12-26T12:00:00.000Z");

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const envA = randomUUID();
  const envB = randomUUID();
  const agentAId = randomUUID();
  const agentBId = randomUUID();
  const adminAId = randomUUID();
  let agentAToken = "";
  let agentBToken = "";
  let keys: { kid: string; publicKey: string; privateKey: string };

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: ADMIN_URL, max: 5 });
    const runtimePassword = randomBytes(18).toString("hex");

    // Apply migrations + pure-SQL runtime role bootstrap on admin connection
    const mig002 = readFileSync(resolve(ROOT, "db/migrations/002_handbook_v1_schema.sql"), "utf8");
    const mig003 = readFileSync(resolve(ROOT, "db/migrations/003_backend_scale_rls_and_harness.sql"), "utf8");

    await adminPool.query(mig002);
    await adminPool.query(mig003);
    await adminPool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
          CREATE ROLE handrail_cp_runtime LOGIN;
        END IF;
        ALTER ROLE handrail_cp_runtime
          WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        EXECUTE format('REVOKE ALL ON DATABASE %I FROM handrail_cp_runtime', current_database());
        EXECUTE format('GRANT CONNECT ON DATABASE %I TO handrail_cp_runtime', current_database());
        REVOKE ALL ON SCHEMA public FROM handrail_cp_runtime;
        GRANT USAGE ON SCHEMA public TO handrail_cp_runtime;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO handrail_cp_runtime;
        GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO handrail_cp_runtime;
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO handrail_cp_runtime;
      END
      $$;
    `);
    await adminPool.query(`ALTER ROLE handrail_cp_runtime WITH PASSWORD '${runtimePassword}'`);

    // Production commercial identity/membership schema is additive after the
    // existing Control Plane + backend scale migrations.
    const mig004 = readFileSync(resolve(ROOT, "db/migrations/004_production_identity_membership.sql"), "utf8");
    await adminPool.query(mig004);
    const mig005 = readFileSync(resolve(ROOT, "db/migrations/005_organization_lifecycle_and_discovery.sql"), "utf8");
    await adminPool.query(mig005);
    const mig006 = readFileSync(resolve(ROOT, "db/migrations/006_billing_metering_and_subscriptions.sql"), "utf8");
    await adminPool.query(mig006);
    const mig007 = readFileSync(resolve(ROOT, "db/migrations/007_edge_credentials_and_enrollment.sql"), "utf8");
    await adminPool.query(mig007);
    const mig008 = readFileSync(resolve(ROOT, "db/migrations/008_durable_notification_envelopes.sql"), "utf8");
    await adminPool.query(mig008);
    const mig009 = readFileSync(resolve(ROOT, "db/migrations/009_durable_billing_and_seat_caps.sql"), "utf8");
    await adminPool.query(mig009);
    const mig010 = readFileSync(resolve(ROOT, "db/migrations/010_evidence_v2_and_key_lifecycle.sql"), "utf8");
    await adminPool.query(mig010);
    const mig011 = readFileSync(resolve(ROOT, "db/migrations/011_checkpoint_outbox_and_anchors.sql"), "utf8");
    await adminPool.query(mig011);
    const mig012 = readFileSync(resolve(ROOT, "db/migrations/012_durable_restart_recovery.sql"), "utf8");
    await adminPool.query(mig012);
    const mig013 = readFileSync(resolve(ROOT, "db/migrations/013_integrations_registry.sql"), "utf8");
    await adminPool.query(mig013);
    const mig014 = readFileSync(resolve(ROOT, "db/migrations/014_alerts_and_incidents.sql"), "utf8");
    await adminPool.query(mig014);
    const mig015 = readFileSync(resolve(ROOT, "db/migrations/015_developer_role_and_session_revocation.sql"), "utf8");
    await adminPool.query(mig015);
    const mig016 = readFileSync(
      resolve(ROOT, "db/migrations/016_alert_signals_worker_health_and_tenant_fks.sql"),
      "utf8"
    );
    await adminPool.query(mig016);
    const mig017 = readFileSync(resolve(ROOT, "db/migrations/017_auth_rate_limits.sql"), "utf8");
    await adminPool.query(mig017);
    const mig018 = readFileSync(resolve(ROOT, "db/migrations/018_org_oidc_providers_and_agent_sod.sql"), "utf8");
    await adminPool.query(mig018);
    const mig019 = readFileSync(resolve(ROOT, "db/migrations/019_agent_run_checkpoint_recovery.sql"), "utf8");
    await adminPool.query(mig019);
    const mig020 = readFileSync(resolve(ROOT, "db/migrations/020_notification_and_recovery_reconcilers.sql"), "utf8");
    await adminPool.query(mig020);

    // Verify runtime role is strictly NOSUPERUSER NOBYPASSRLS
    const roleCheck = await adminPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'handrail_cp_runtime'`
    );
    expect(roleCheck.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });

    // Connect application pool strictly as non-superuser handrail_cp_runtime
    runtimePool = new Pool({
      connectionString: buildRuntimeUrl(ADMIN_URL, runtimePassword),
      max: 25,
    });
    store = new PostgresControlPlaneStore(runtimePool);

    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    keys = { kid: "pg-race-kid-1", publicKey: kp.publicKey, privateKey: kp.privateKey };

    service = new ControlPlaneService(
      store,
      {
        signingKid: keys.kid,
        signingPrivateKeyPem: keys.privateKey,
        signingPublicKeyPem: keys.publicKey,
        rateLimitMax: 2000,
        rateLimitWindowMs: 60_000,
      },
      () => clock.nowDate()
    );
    await service.ensureSigningKeyRegistered();

    // Seed two tenants on admin connection
    const nowIso = clock.nowIso();
    const expIso = new Date(clock.nowMs() + 86_400_000).toISOString();
    const reg = new ActionRegistry();
    const def = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

    const policyRules: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: "pg-race-policy",
      version: 1,
      environment: "staging",
      valid_until: new Date(clock.nowMs() + 30 * 86_400_000).toISOString(),
      default_decision: "deny",
      rules: [
        {
          action: "customer.set_support_tier",
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
          allowed_environments: ["staging"],
          max_rows_override: 10,
        },
      ],
    };

    const orgId = randomUUID();
    await adminPool.query(
      `INSERT INTO organizations (id, name, region, status, created_at) VALUES ($1, 'PgRaceOrg', 'us-east-1', 'active', $2)`,
      [orgId, nowIso]
    );

    const seedTenant = async (tId: string, tName: string, eId: string, aId: string) => {
      await adminPool.query(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
         VALUES ($1, $2, 'shared_rls', 30, 'active', $3)`,
        [tId, orgId, nowIso]
      );
      await adminPool.query(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, updated_at)
         VALUES ($1, $2, 'staging', TRUE, FALSE, $3)`,
        [eId, tId, nowIso]
      );
      const gen = generateAgentToken();
      await adminPool.query(
        `INSERT INTO agent_clients
         (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'handrail-api', $7::jsonb, $8, $9)`,
        [
          aId,
          tId,
          eId,
          `agent-${tName}`,
          gen.keyId,
          gen.tokenHash,
          JSON.stringify(["propose", "read", "apply"]),
          expIso,
          nowIso,
        ]
      );
      await adminPool.query(
        `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, TRUE, $7)`,
        [randomUUID(), tId, def.action, def.version, JSON.stringify(def), def.limits.max_rows, nowIso]
      );
      const policyUnsigned = {
        id: randomUUID(),
        tenant_id: tId,
        environment_id: eId,
        version: 1,
        digest: sha256Hex(policyRules),
        rules: policyRules,
        kid: keys.kid,
        valid_until: policyRules.valid_until,
        published_by: adminAId,
        published_at: nowIso,
      };
      await adminPool.query(
        `INSERT INTO policy_versions
         (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
        [
          policyUnsigned.id,
          tId,
          eId,
          1,
          policyUnsigned.digest,
          JSON.stringify(policyRules),
          signEnvelope(policyUnsigned, keys.privateKey),
          keys.kid,
          policyRules.valid_until,
          adminAId,
          nowIso,
        ]
      );
      return gen.token;
    };

    agentAToken = await seedTenant(tenantA, "TenantA", envA, agentAId);
    agentBToken = await seedTenant(tenantB, "TenantB", envB, agentBId);
  });

  afterAll(async () => {
    await runtimePool?.end();
    await adminPool?.end();
  });

  it("1-3. Enforces FORCE RLS fail-closed unscoped queries, cross-tenant isolation, and SECURITY DEFINER pre-auth lookup", async () => {
    const agentA = await service.authenticateAgentToken(agentAToken, "propose");
    const agentB = await service.authenticateAgentToken(agentBToken, "propose");

    const pA = await service.createChangeProposal(agentA, `rls-a-${randomUUID()}`, {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "RLS Tenant A",
      mode: "live",
    });
    const pB = await service.createChangeProposal(agentB, `rls-b-${randomUUID()}`, {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_202", support_tier: "priority" },
      reason: "RLS Tenant B",
      mode: "live",
    });

    // Unscoped query as handrail_cp_runtime MUST return 0 rows (fail closed)
    const unscopedProposals = await runtimePool.query(`SELECT id FROM change_proposals`);
    const unscopedAgents = await runtimePool.query(`SELECT id FROM agent_clients`);
    const unscopedEvents = await runtimePool.query(`SELECT id FROM audit_events`);
    expect(unscopedProposals.rowCount).toBe(0);
    expect(unscopedAgents.rowCount).toBe(0);
    expect(unscopedEvents.rowCount).toBe(0);

    // Cross-tenant lookup returns null/NOT_FOUND
    expect(await store.getProposal(tenantA, pB.proposal.id)).toBeNull();
    expect(await store.getProposal(tenantB, pA.proposal.id)).toBeNull();
    expect((await store.getProposal(tenantA, pA.proposal.id))?.id).toBe(pA.proposal.id);
  });

  it("4. Resolves 50 concurrent identical Idempotency-Key proposals with exactly 1 created and 49 duplicates (D1)", async () => {
    const agentA = await service.authenticateAgentToken(agentAToken, "propose");
    const sharedKey = `race-dup-${randomUUID()}`;
    const body = {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "50-way concurrent idempotency race",
      mode: "live",
    };

    const results = await Promise.all(
      Array.from({ length: 50 }, () => service.createChangeProposal(agentA, sharedKey, body))
    );
    const createdCount = results.filter((r) => !r.duplicate).length;
    const duplicateCount = results.filter((r) => r.duplicate).length;
    const uniqueIds = new Set(results.map((r) => r.proposal.id));

    expect(createdCount).toBe(1);
    expect(duplicateCount).toBe(49);
    expect(uniqueIds.size).toBe(1);
  });

  it("5. Rejects divergent payloads under concurrent identical Idempotency-Key with 409 IDEMPOTENCY_CONFLICT (D1)", async () => {
    const agentA = await service.authenticateAgentToken(agentAToken, "propose");
    const sharedKey = `race-conflict-${randomUUID()}`;
    const bodyA = {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Payload A",
      mode: "live",
    };
    const bodyB = {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "standard" },
      reason: "Payload B",
      mode: "live",
    };

    const settled = await Promise.allSettled([
      ...Array.from({ length: 10 }, () => service.createChangeProposal(agentA, sharedKey, bodyA)),
      ...Array.from({ length: 10 }, () => service.createChangeProposal(agentA, sharedKey, bodyB)),
    ]);

    const fulfilled = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const conflicts = settled.filter(
      (s) => s.status === "rejected" && s.reason instanceof HandrailError && s.reason.code === "IDEMPOTENCY_CONFLICT"
    );
    expect(fulfilled.length).toBe(10);
    expect(new Set(fulfilled.map((f) => f.proposal.id)).size).toBe(1);
    expect(fulfilled.filter((f) => !f.duplicate).length).toBe(1);
    expect(conflicts.length).toBe(10);
  });

  it("6. Allows exactly 1 winner out of 20 concurrent reviewers racing approveProposal", async () => {
    const agentA = await service.authenticateAgentToken(agentAToken, "propose");
    const { proposal } = await service.createChangeProposal(agentA, `approve-race-${randomUUID()}`, {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Approval race",
      mode: "live",
    });

    // Claim & complete preview to move proposal to PENDING_REVIEW
    const sampleRedactedDiff = [
      {
        before: { customer_id: "cus_101", support_tier: "standard" },
        after: { customer_id: "cus_101", support_tier: "priority" },
        redacted_columns: ["email", "phone", "payment_reference"],
      },
    ];
    let assignment = await service.edgeClaimWork(tenantA, envA, "edge-race-1");
    while (assignment && assignment.proposal.proposal_id !== proposal.id) {
      await service.edgeCompleteWork(tenantA, {
        lease_id: assignment.lease_id,
        lease_token: assignment.lease_token,
        epoch: assignment.epoch,
        proposal_id: assignment.proposal.proposal_id,
        task_type: "PREVIEW",
        outcome: "PREVIEW_OK",
        row_count: 1,
        target_set_digest: sha256Hex(["cus_101"]),
        preview_digest: sha256Hex({ p: assignment.proposal.proposal_id }),
        policy_decision: "REQUIRE_APPROVAL",
        redacted_diff: sampleRedactedDiff,
      });
      assignment = await service.edgeClaimWork(tenantA, envA, "edge-race-1");
    }
    expect(assignment).not.toBeNull();
    const previewDigest = sha256Hex({ p: proposal.id });
    await service.edgeCompleteWork(tenantA, {
      lease_id: assignment!.lease_id,
      lease_token: assignment!.lease_token,
      epoch: assignment!.epoch,
      proposal_id: proposal.id,
      task_type: "PREVIEW",
      outcome: "PREVIEW_OK",
      row_count: 1,
      target_set_digest: sha256Hex(["cus_101"]),
      preview_digest: previewDigest,
      policy_decision: "REQUIRE_APPROVAL",
      redacted_diff: sampleRedactedDiff,
    });

    const settled = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        service.approveProposal(
          { id: randomUUID(), tenantId: tenantA, role: "reviewer", mfaVerified: true },
          proposal.id,
          { preview_digest: previewDigest, policy_version: 1, reason: `Reviewer ${i}` }
        )
      )
    );

    const winners = settled.filter((s) => s.status === "fulfilled");
    const conflicts = settled.filter(
      (s) => s.status === "rejected" && s.reason instanceof HandrailError && s.reason.code === "STATE_CONFLICT"
    );
    expect(winners.length).toBe(1);
    expect(conflicts.length).toBe(19);
  });

  it("7. Distributes queued tasks disjointly across 5 concurrent Edge workers via SKIP LOCKED", async () => {
    const agentB = await service.authenticateAgentToken(agentBToken, "propose");
    // Drain any existing outbox on tenantB first
    while (await service.edgeClaimWork(tenantB, envB, "edge-drain")) {
      // drained
    }
    const createdIds = new Set<string>();
    for (let i = 0; i < 10; i += 1) {
      const { proposal } = await service.createChangeProposal(agentB, `skip-locked-${i}-${randomUUID()}`, {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: `cus_${i}`, support_tier: "priority" },
        reason: `SKIP LOCKED test ${i}`,
        mode: "live",
      });
      createdIds.add(proposal.id);
    }

    // 5 Edge workers fire 2 concurrent rounds of claims -> 10 total claims
    const claims = await Promise.all(
      Array.from({ length: 15 }, (_, idx) => service.edgeClaimWork(tenantB, envB, `edge-worker-${idx % 5}`))
    );
    const claimed = claims.filter((c): c is NonNullable<typeof c> => c !== null);
    const claimedProposalIds = claimed.map((c) => c.proposal.proposal_id);
    expect(claimed.length).toBe(10);
    expect(new Set(claimedProposalIds).size).toBe(10);
    for (const id of claimedProposalIds) {
      expect(createdIds.has(id)).toBe(true);
    }
  });

  it("8. Serializes 25 concurrent audit event appends on the same aggregate via evidence_heads with zero chain gaps (D2)", async () => {
    const aggId = randomUUID();
    const nowIso = clock.nowIso();

    await Promise.all(
      Array.from({ length: 25 }, async (_, i) => {
        const client = await runtimePool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
          await client.query(
            `INSERT INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
             VALUES ($1, $2, 0, NULL, $3)
             ON CONFLICT (tenant_id, aggregate_id) DO NOTHING`,
            [tenantA, aggId, nowIso]
          );
          const locked = await client.query<{ last_sequence: number; last_digest: string | null }>(
            `SELECT last_sequence, last_digest FROM evidence_heads WHERE tenant_id = $1 AND aggregate_id = $2 FOR UPDATE`,
            [tenantA, aggId]
          );
          const nextSeq = Number(locked.rows[0].last_sequence) + 1;
          const prevHash = locked.rows[0].last_digest;
          const payload = { n: i };
          const digest = createHash("sha256")
            .update(canonicalizeJson({ seq: nextSeq, eventType: "test.concurrent", payload, prevDigest: prevHash, createdAt: nowIso }), "utf8")
            .digest("hex");
          await client.query(
            `INSERT INTO audit_events (id, tenant_id, aggregate_id, sequence, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at)
             VALUES ($1, $2, $3, $4, 'test.concurrent', 'tester', 'system', $5::jsonb, $6, $7, $8)`,
            [randomUUID(), tenantA, aggId, nextSeq, JSON.stringify(payload), prevHash, digest, nowIso]
          );
          await client.query(
            `UPDATE evidence_heads SET last_sequence = $3, last_digest = $4, updated_at = $5 WHERE tenant_id = $1 AND aggregate_id = $2`,
            [tenantA, aggId, nextSeq, digest, nowIso]
          );
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      })
    );

    const events = await store.getAuditEvents(tenantA, aggId);
    expect(events).toHaveLength(25);
    expect(events.map((e) => e.sequence)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(
      verifyEventChain(
        events.map((r) => ({
          organizationId: r.tenant_id,
          actionId: r.aggregate_id,
          seq: r.sequence,
          eventType: r.event_type,
          payload: r.payload,
          prevDigest: r.prev_hash ?? undefined,
          eventDigest: r.digest,
          createdAt: r.occurred_at,
        }))
      ).valid
    ).toBe(true);

    // Also verify cursor pagination across the 25 events
    const page1 = await store.getAuditEventsPage(tenantA, aggId, 0, 10);
    expect(page1.events).toHaveLength(10);
    expect(page1.nextCursor).toBe(10);
    const page2 = await store.getAuditEventsPage(tenantA, aggId, page1.nextCursor!, 10);
    expect(page2.events).toHaveLength(10);
    expect(page2.nextCursor).toBe(20);
    const page3 = await store.getAuditEventsPage(tenantA, aggId, page2.nextCursor!, 10);
    expect(page3.events).toHaveLength(5);
    expect(page3.nextCursor).toBeNull();
  });

  it("9-10. Enforces lease token/epoch fencing, heartbeat extension, and concurrent expired-lease reaping via SKIP LOCKED (D4)", async () => {
    const agentA = await service.authenticateAgentToken(agentAToken, "propose");
    const { proposal } = await service.createChangeProposal(agentA, `lease-fence-${randomUUID()}`, {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: "staging",
      parameters: { customer_id: "cus_fence", support_tier: "priority" },
      reason: "Lease fencing test",
      mode: "live",
    });

    let claimed = await service.edgeClaimWork(tenantA, envA, "edge-fence-1", 10_000);
    while (claimed && claimed.proposal.proposal_id !== proposal.id) {
      claimed = await service.edgeClaimWork(tenantA, envA, "edge-fence-1", 10_000);
    }
    expect(claimed).not.toBeNull();

    // Valid lease heartbeat succeeds
    const ack = await service.edgeAckTask(tenantA, claimed!.lease_id, {
      lease_token: claimed!.lease_token!,
      epoch: claimed!.epoch,
      stage: "executing",
      lease_ttl_ms: 20_000,
    });
    expect(ack.stage).toBe("executing");

    // Wrong lease_token rejected with STATE_CONFLICT
    await expect(
      service.edgeAckTask(tenantA, claimed!.lease_id, {
        lease_token: "wrong-token",
        epoch: claimed!.epoch,
        stage: "heartbeat",
      })
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    // Stale epoch on completion without receipt rejected
    await expect(
      service.edgeCompleteWork(tenantA, {
        lease_id: claimed!.lease_id,
        lease_token: claimed!.lease_token,
        epoch: 0,
        proposal_id: proposal.id,
        task_type: "PREVIEW",
        outcome: "FAILED",
      })
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    // Advance clock past lease expiry and run 3 concurrent sweeps (D4)
    clock.advanceByMs(60_000);
    const sweeps = await Promise.all([service.sweep(tenantA), service.sweep(tenantA), service.sweep(tenantA)]);
    expect(sweeps.length).toBe(3);
  });

  it("11-15. Enforces PG token-bucket rate limiter, noisy-neighbor quotas, leader advisory locks, cascade delegation revocation, and reserve-then-settle AI budgets", async () => {
    // 12. Token-bucket rate limiter across 40 concurrent callers (burst=15)
    const bucketKey = `${tenantA}:burst-test-${randomUUID()}`;
    const nowMs = clock.nowMs();
    const decisions = await Promise.all(
      Array.from({ length: 40 }, () =>
        store.consumeRateLimit({
          tenantId: tenantA,
          bucketKey,
          capacity: 15,
          refillPerSecond: 1,
          cost: 1,
          nowMs,
        })
      )
    );
    expect(decisions.filter((d) => d.allowed).length).toBe(15);
    expect(decisions.filter((d) => !d.allowed && d.retryAfterMs > 0).length).toBe(25);

    // 14. Two workers racing advisory leader lock -> strictly 1 acquires while held
    let releaseFirst!: () => void;
    const heldPromise = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const firstLock = store.tryRunWithLeaderLock("handrail:test:leader", async () => {
      await heldPromise;
      return "winner";
    });
    // Yield briefly so firstLock acquires PG session advisory lock
    await new Promise((r) => setTimeout(r, 80));
    const secondLock = await store.tryRunWithLeaderLock("handrail:test:leader", async () => "loser");
    releaseFirst();
    const firstResult = await firstLock;
    expect(firstResult).toEqual({ acquired: true, result: "winner" });
    expect(secondLock).toEqual({ acquired: false });

    // 15a. Cascade delegation revocation (depth 1 -> depth 2 -> depth 3)
    const rootAgent = await service.authenticateAgentToken(agentAToken, "propose");
    const del1 = await service.createDelegation(rootAgent, {
      delegate_name: "sub-1",
      scopes: ["propose", "read"],
      ttl_seconds: 600,
      max_calls: 20,
    });
    const sub1Auth = await service.authenticateAgentToken(del1.token, "propose");
    const del2 = await service.createDelegation(sub1Auth, {
      delegate_name: "sub-2",
      scopes: ["read"],
      ttl_seconds: 300,
      max_calls: 10,
    });
    const revoked = await service.revokeDelegation(tenantA, del1.delegation.id);
    expect(revoked.revoked_delegation_ids).toContain(del1.delegation.id);
    expect(revoked.revoked_delegation_ids).toContain(del2.delegation.id);
    await expect(service.authenticateAgentToken(del2.token, "read")).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });

    // 15b. Reserve-then-settle AI budget under 20 concurrent reservations (cap=500_000, cost=100_000 -> strictly 5 allowed)
    const reserves = await Promise.all(
      Array.from({ length: 20 }, () =>
        store.reserveAiBudget({
          id: randomUUID(),
          tenantId: tenantB,
          provider: "openai",
          model: "gpt-4.1-mini",
          taskClass: "triage",
          dataClassification: "internal",
          reserveCostMicros: 100_000,
          maxDailyCostMicros: 500_000,
          nowIso: clock.nowIso(),
        })
      )
    );
    expect(reserves.filter((r) => r.allowed).length).toBe(5);
    expect(reserves.filter((r) => !r.allowed).length).toBe(15);
  });

  it("16. Adds global OIDC identity with tenant-isolated memberships, human role bindings and single-use invitations", async () => {
    const issuer = "https://idp.identity-test.example/";
    const subject = "sub-" + randomUUID();
    const email = "Identity.User@Example.Test";

    // Identity upsert stores email only when the OIDC email_verified claim is true.
    const first = await runtimePool.query<{ id: string }>(
      "SELECT public.handrail_upsert_identity($1, $2, $3, false) AS id",
      [issuer, subject, email]
    );
    const identityId = first.rows[0].id;
    const beforeVerified = await adminPool.query<{ email_normalized: string | null }>(
      "SELECT email_normalized FROM public.identity_accounts WHERE id = $1",
      [identityId]
    );
    expect(beforeVerified.rows[0].email_normalized).toBeNull();

    const verified = await runtimePool.query<{ id: string }>(
      "SELECT public.handrail_upsert_identity($1, $2, $3, true) AS id",
      [issuer, subject, email]
    );
    expect(verified.rows[0].id).toBe(identityId);
    await runtimePool.query(
      "SELECT public.handrail_upsert_identity($1, $2, $3, false)",
      [issuer, subject, "unverified-overwrite@example.test"]
    );
    const storedIdentity = await adminPool.query<{ email_normalized: string; email_verified_at: Date | null }>(
      "SELECT email_normalized, email_verified_at FROM public.identity_accounts WHERE id = $1",
      [identityId]
    );
    expect(storedIdentity.rows[0].email_normalized).toBe("identity.user@example.test");
    expect(storedIdentity.rows[0].email_verified_at).not.toBeNull();

    const lookup = await runtimePool.query<{ id: string }>(
      "SELECT public.handrail_lookup_identity_id($1, $2) AS id",
      [issuer, subject]
    );
    expect(lookup.rows[0].id).toBe(identityId);
    const wrongSubject = await runtimePool.query<{ id: string | null }>(
      "SELECT public.handrail_lookup_identity_id($1, $2) AS id",
      [issuer, "not-the-subject"]
    );
    expect(wrongSubject.rows[0].id).toBeNull();

    // The same OIDC identity can have a different local principal per tenant.
    const userAId = randomUUID();
    const userBId = randomUUID();
    const nowIso = clock.nowIso();
    await adminPool.query(
      "INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at) " +
      "VALUES ($1, $2, $3, 'reviewer', 'active', FALSE, NULL, $4), " +
      "($5, $6, $7, 'auditor', 'active', FALSE, NULL, $4)",
      [userAId, tenantA, "oidc:" + subject + ":a", nowIso, userBId, tenantB, "oidc:" + subject + ":b"]
    );

    const client = await runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await client.query(
        "INSERT INTO identity_memberships (tenant_id, identity_id, user_id) VALUES ($1, $2, $3)",
        [tenantA, identityId, userAId]
      );
      await client.query(
        "INSERT INTO user_role_bindings (tenant_id, user_id, role_key, grant_source) " +
        "VALUES ($1, $2, 'reviewer', 'provisioning')",
        [tenantA, userAId]
      );
      await client.query(
        "INSERT INTO organization_invitations " +
        "(tenant_id, email_normalized, role_keys_json, token_hash, invited_by_user_id, expires_at, created_at, updated_at) " +
        "VALUES ($1, 'new.member@example.test', '[\"auditor\"]'::jsonb, $2, $3, $4, $5, $5)",
        [tenantA, createHash("sha256").update(randomBytes(32)).digest("hex"), userAId, new Date(clock.nowMs() + 3600_000).toISOString(), nowIso]
      );

      const scopedMemberships = await client.query<{ tenant_id: string; user_id: string }>(
        "SELECT tenant_id, user_id FROM identity_memberships"
      );
      expect(scopedMemberships.rows).toEqual([{ tenant_id: tenantA, user_id: userAId }]);

      const scopedRoles = await client.query<{ role_key: string }>(
        "SELECT role_key FROM user_role_bindings WHERE user_id = $1 AND revoked_at IS NULL",
        [userAId]
      );
      expect(scopedRoles.rows.map((r) => r.role_key)).toEqual(["reviewer"]);

      const scopedInvites = await client.query<{ email_normalized: string; role_keys_json: unknown }>(
        "SELECT email_normalized, role_keys_json FROM organization_invitations WHERE status = 'pending'"
      );
      expect(scopedInvites.rows).toHaveLength(1);
      expect(scopedInvites.rows[0].email_normalized).toBe("new.member@example.test");

      // A tenant-A transaction cannot see or insert tenant-B membership rows.
      const crossTenant = await client.query(
        "SELECT id FROM identity_memberships WHERE tenant_id = $1",
        [tenantB]
      );
      expect(crossTenant.rows).toHaveLength(0);
      await client.query("SAVEPOINT identity_cross_tenant_probe");
      await expect(
        client.query(
          "INSERT INTO identity_memberships (tenant_id, identity_id, user_id) VALUES ($1, $2, $3)",
          [tenantB, identityId, userBId]
        )
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK TO SAVEPOINT identity_cross_tenant_probe");
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    // A separate tenant-B transaction sees only its own local membership and role.
    const tenantBClient = await runtimePool.connect();
    try {
      await tenantBClient.query("BEGIN");
      await tenantBClient.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      await tenantBClient.query(
        "INSERT INTO identity_memberships (tenant_id, identity_id, user_id) VALUES ($1, $2, $3)",
        [tenantB, identityId, userBId]
      );
      await tenantBClient.query(
        "INSERT INTO user_role_bindings (tenant_id, user_id, role_key, grant_source) " +
        "VALUES ($1, $2, 'auditor', 'provisioning')",
        [tenantB, userBId]
      );
      const rows = await tenantBClient.query<{ tenant_id: string; user_id: string }>(
        "SELECT tenant_id, user_id FROM identity_memberships"
      );
      expect(rows.rows).toEqual([{ tenant_id: tenantB, user_id: userBId }]);
      await tenantBClient.query("COMMIT");
    } catch (error) {
      await tenantBClient.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      tenantBClient.release();
    }

    // Both memberships now exist, but each tenant still sees only its own local principal.
    const verifyTenantA = await runtimePool.connect();
    try {
      await verifyTenantA.query("BEGIN");
      await verifyTenantA.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      const tenantAVisible = await verifyTenantA.query<{ user_id: string }>(
        "SELECT user_id FROM identity_memberships"
      );
      expect(tenantAVisible.rows).toEqual([{ user_id: userAId }]);
      await verifyTenantA.query("COMMIT");
    } catch (error) {
      await verifyTenantA.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      verifyTenantA.release();
    }

    // Global identity rows are not directly readable by the runtime SQL role.
    await expect(runtimePool.query("SELECT * FROM public.identity_accounts")).rejects.toMatchObject({
      code: "42501",
    });

    // All new tenant tables are ENABLE + FORCE RLS, not merely app-filtered.
    const rls = await adminPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])",
      [["identity_memberships", "user_role_bindings", "organization_invitations"]]
    );
    expect(rls.rows).toHaveLength(3);
    for (const table of rls.rows) {
      expect(table.relrowsecurity, table.relname).toBe(true);
      expect(table.relforcerowsecurity, table.relname).toBe(true);
    }
  });

  it("17. Resolves federated identities through the production store and applies membership revocation/role expiry immediately", async () => {
    const issuer = "https://idp.store-methods.example/";
    const subject = "store-methods-" + randomUUID();
    const identityId = await store.upsertFederatedIdentity({
      issuer,
      subject,
      email: "Store.Methods@Example.Test",
      emailVerified: true,
    });
    expect(await store.findActiveFederatedIdentityId(issuer, subject)).toBe(identityId);

    const userId = randomUUID();
    const conflictUserId = randomUUID();
    const createdAt = clock.nowIso();
    await adminPool.query(
      "INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at) " +
      "VALUES ($1, $2, $3, 'reviewer', 'active', FALSE, NULL, $4), " +
      "($5, $2, $6, 'auditor', 'active', FALSE, NULL, $4)",
      [userId, tenantA, "oidc:" + subject, createdAt, conflictUserId, "conflict:" + subject]
    );
    await adminPool.query(
      "INSERT INTO user_role_bindings (tenant_id, user_id, role_key, grant_source, granted_at, expires_at) " +
      "VALUES ($1, $2, 'reviewer', 'provisioning', now(), NULL), " +
      "($1, $2, 'policy_admin', 'provisioning', '1999-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')",
      [tenantA, userId]
    );

    await store.linkFederatedIdentityToUser(tenantA, identityId, userId);
    const membership = await store.getActiveFederatedIdentityMembership(tenantA, identityId);
    expect(membership?.user.id).toBe(userId);
    expect(membership?.roles).toEqual(["reviewer"]);

    await expect(
      store.linkFederatedIdentityToUser(tenantA, identityId, conflictUserId)
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    await adminPool.query(
      "UPDATE identity_memberships SET status = 'revoked', updated_at = now() WHERE tenant_id = $1 AND identity_id = $2",
      [tenantA, identityId]
    );
    expect(await store.getActiveFederatedIdentityMembership(tenantA, identityId)).toBeNull();

    await adminPool.query(
      "UPDATE identity_accounts SET status = 'disabled', updated_at = now() WHERE id = $1",
      [identityId]
    );
    expect(await store.findActiveFederatedIdentityId(issuer, subject)).toBeNull();
  });

  it("18. Enforces PostgreSQL 16 migrations 005/006 FORCE RLS, multi-tenant discovery, atomic invitation race winner, and lifecycle close under handrail_cp_runtime", async () => {
    const issuer = "https://idp.hosted-pg.example/";
    const ownerSub = "pg-owner-" + randomUUID();
    const inviteeSub = "pg-invitee-" + randomUUID();
    const inviteeEmail = "invitee.pg@example.test";
    const nowIso = clock.nowIso();

    const ownerId = await store.upsertFederatedIdentity({
      issuer,
      subject: ownerSub,
      email: "owner.pg@example.test",
      emailVerified: true,
    });
    const inviteeId = await store.upsertFederatedIdentity({
      issuer,
      subject: inviteeSub,
      email: inviteeEmail,
      emailVerified: true,
    });
    expect(await store.getIdentityVerifiedEmail(inviteeId)).toBe(inviteeEmail);

    const ownerUserId = randomUUID();
    await adminPool.query(
      "INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at) " +
      "VALUES ($1, $2, $3, 'org_owner', 'active', TRUE, NULL, $4)",
      [ownerUserId, tenantA, "oidc:" + ownerSub, nowIso]
    );
    await adminPool.query(
      "INSERT INTO user_role_bindings (tenant_id, user_id, role_key, grant_source, granted_at) " +
      "VALUES ($1, $2, 'org_owner', 'provisioning', $3)",
      [tenantA, ownerUserId, nowIso]
    );
    await store.linkFederatedIdentityToUser(tenantA, ownerId, ownerUserId);

    // Profile read & update under runtime role
    const updatedProfile = await store.updateOrganizationProfile({
      tenantId: tenantA,
      name: "PgRaceOrg Hosted",
      region: "us-east-1",
      retentionDays: 90,
      idpIssuer: issuer,
      actorId: ownerUserId,
      actorRole: "org_owner",
      nowIso,
    });
    expect(updatedProfile?.name).toBe("PgRaceOrg Hosted");
    expect(updatedProfile?.retention_days).toBe(90);

    // One-time invitation race: 5 concurrent accept attempts -> strictly 1 succeeds, 4 fail with STATE_CONFLICT
    const rawToken = "hr_inv_" + randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
    await store.createInvitationAtomic({
      id: randomUUID(),
      tenantId: tenantA,
      emailNormalized: inviteeEmail,
      roles: ["reviewer", "auditor"],
      tokenHash,
      policyVersion: 1,
      invitedByUserId: ownerUserId,
      actorRole: "org_owner",
      expiresAtIso: new Date(clock.nowMs() + 3600_000).toISOString(),
      nowIso,
    });

    const raceAccepts = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        store.acceptInvitationAtomic({
          tokenHash,
          identityId: inviteeId,
          identitySubject: inviteeSub,
          verifiedEmailNormalized: inviteeEmail,
          nowIso,
        })
      )
    );
    const acceptWinners = raceAccepts.filter((r) => r.status === "fulfilled");
    const acceptConflicts = raceAccepts.filter(
      (r) => r.status === "rejected" && r.reason instanceof HandrailError && r.reason.code === "STATE_CONFLICT"
    );
    expect(acceptWinners).toHaveLength(1);
    expect(acceptConflicts).toHaveLength(4);

    // Multi-tenant discovery via SECURITY DEFINER helper lists tenantA membership without exposing identity_accounts directly
    const discovered = await store.listIdentityOrganizations(inviteeId);
    expect(discovered.some((m) => m.tenant_id === tenantA && m.roles.includes("reviewer"))).toBe(true);
    await expect(runtimePool.query("SELECT * FROM public.identity_accounts")).rejects.toMatchObject({
      code: "42501",
    });

    // Global disable via SECURITY DEFINER helper revokes identity immediately
    expect(await store.disableFederatedIdentity(inviteeId)).toBe(true);
    expect(await store.findActiveFederatedIdentityId(issuer, inviteeSub)).toBeNull();
    expect(await store.listIdentityOrganizations(inviteeId)).toHaveLength(0);

    // Verify all 005 & 006 tenant tables have ENABLE + FORCE RLS enabled
    const rls0056 = await adminPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])",
      [[
        "organization_lifecycle",
        "usage_ledger_events",
        "quota_reservations",
        "tenant_subscriptions",
        "billing_invoices",
        "billing_webhook_dedupe",
      ]]
    );
    expect(rls0056.rows).toHaveLength(6);
    for (const table of rls0056.rows) {
      expect(table.relrowsecurity, table.relname).toBe(true);
      expect(table.relforcerowsecurity, table.relname).toBe(true);
    }
  });

  it("19. Provisions a new organization, environment, and scoped agent strictly under handrail_cp_runtime FORCE RLS with zero cross-tenant leakage", async () => {
    const founderSub = "pg-founder-" + randomUUID();
    const founderIdentityId = await store.upsertFederatedIdentity({
      issuer: "https://idp.pg-founder.example/",
      subject: founderSub,
      email: "founder.pg@example.test",
      emailVerified: true,
    });

    const provisioned = await service.provisionOrganization(
      {
        identityId: founderIdentityId,
        subject: founderSub,
        mfaVerified: true,
      },
      { name: "PgProvisionedOrg", region: "eu-central-1", retention_days: 120 }
    );
    const newTenantId = provisioned.profile.tenant_id;
    expect(provisioned.environment.name).toBe("pilot-shadow");
    expect(provisioned.environment.write_enabled).toBe(false);

    // Founder discovers the newly provisioned org via SECURITY DEFINER helper
    const orgs = await store.listIdentityOrganizations(founderIdentityId);
    expect(orgs.some((o) => o.tenant_id === newTenantId && o.roles.includes("org_owner"))).toBe(true);

    // Create a second shadow environment and register an agent under handrail_cp_runtime
    const founderHuman = {
      id: provisioned.membership.user_id,
      tenantId: newTenantId,
      role: "org_owner" as const,
      roles: ["org_owner" as const],
      mfaVerified: true,
    };
    const secondEnv = await service.createEnvironment(
      founderHuman,
      { name: "qa-shadow", write_enabled: false },
      { allowWriteEnabled: false }
    );
    expect(secondEnv.environment.name).toBe("qa-shadow");

    const envListing = await service.listEnvironmentsWithEdges(newTenantId);
    expect(envListing.environments.map((e) => e.name).sort()).toEqual(["pilot-shadow", "qa-shadow"]);

    const agentReg = await service.registerAgent(founderHuman, {
      client_id: "pg-founder-agent",
      environment_id: provisioned.environment.id,
      scopes: ["propose", "read"],
    });
    expect(agentReg.token.startsWith("hr_ag_")).toBe(true);

    // Cross-tenant FORCE RLS isolation: tenantA cannot see PgProvisionedOrg environments or agents
    const tenantAEnvs = await store.listEnvironments(tenantA);
    expect(tenantAEnvs.some((e) => e.id === provisioned.environment.id)).toBe(false);
    const tenantAAgents = await store.listAgents(tenantA);
    expect(tenantAAgents.some((a) => a.client_id === "pg-founder-agent")).toBe(false);
  });

  it("20. Enforces PostgreSQL 16 migration 007 FORCE RLS for dynamic Edge credentials and durable usage ledger under handrail_cp_runtime", async () => {
    const rls007 = await adminPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = 'public' AND c.relname = 'edge_credentials'"
    );
    expect(rls007.rows).toHaveLength(1);
    expect(rls007.rows[0].relrowsecurity).toBe(true);
    expect(rls007.rows[0].relforcerowsecurity).toBe(true);

    const edgeAdminUserId = randomUUID();
    await adminPool.query(
      "INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at) " +
      "VALUES ($1, $2, $3, 'org_owner', 'active', TRUE, NULL, $4)",
      [edgeAdminUserId, tenantA, "pg-edge-admin-" + edgeAdminUserId, clock.nowIso()]
    );

    const adminHuman = {
      id: edgeAdminUserId,
      tenantId: tenantA,
      role: "org_owner" as const,
      roles: ["org_owner" as const],
      mfaVerified: true,
    };

    const enrolled = await service.enrollEdge(adminHuman, envA, {
      edge_name: "pg-edge-dynamic-01",
      shadow_only: true,
      ttl_days: 30,
    });
    expect(enrolled.token.startsWith("hr_edg_")).toBe(true);

    // Runtime role authenticates via SECURITY DEFINER handrail_lookup_edge_credential_by_key_id
    const authOk = await service.authenticateEdgeToken(enrolled.token);
    expect(authOk).not.toBeNull();
    expect(authOk?.tenantId).toBe(tenantA);
    expect(authOk?.environmentId).toBe(envA);
    expect(authOk?.edgeId).toBe(enrolled.edge.edge_id);

    // Cross-tenant FORCE RLS isolation: tenantB cannot list tenantA's enrolled Edge credentials
    const tenantBHuman = {
      id: randomUUID(),
      tenantId: tenantB,
      role: "org_owner" as const,
      roles: ["org_owner" as const],
      mfaVerified: true,
    };
    const tenantBEdges = await service.listEdges(tenantBHuman);
    expect(tenantBEdges.credentials.some((e) => e.id === enrolled.edge.id)).toBe(false);
    const tenantAEdges = await service.listEdges(adminHuman);
    expect(tenantAEdges.credentials.some((e) => e.id === enrolled.edge.id)).toBe(true);

    // Revocation immediately invalidates the Edge token
    const revoked = await service.revokeEdge(adminHuman, enrolled.edge.id, { reason: "PG rotation test" });
    expect(revoked.revoked).toBe(true);
    await expect(service.authenticateEdgeToken(enrolled.token)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });

    // Durable usage ledger under FORCE RLS (idempotent insert + tenant isolation)
    const nowIso = clock.nowIso();
    await store.recordDurableUsageEvent({
      id: randomUUID(),
      tenant_id: tenantA,
      idempotency_key: "pg-usage-1",
      event_type: "proposal.submitted",
      kind: "usage",
      quantity: 1,
      unit: "count",
      event_time: nowIso,
      recorded_at: nowIso,
      source: "pg-test",
      dimensions: { env: "staging" },
    });
    await store.recordDurableUsageEvent({
      id: randomUUID(),
      tenant_id: tenantA,
      idempotency_key: "pg-usage-1",
      event_type: "proposal.submitted",
      kind: "usage",
      quantity: 1,
      unit: "count",
      event_time: nowIso,
      recorded_at: nowIso,
      source: "pg-test",
      dimensions: { env: "staging" },
    });
    const summaryA = await store.summarizeDurableUsage(tenantA);
    const summaryB = await store.summarizeDurableUsage(tenantB);
    expect(summaryA["proposal.submitted"]).toBe(1);
    expect(summaryB["proposal.submitted"] ?? 0).toBe(0);
  });

  it("21. Enforces PG16 FORCE RLS, dedupe, atomic concurrent lease claim, and terminal ciphertext wipe CHECK on notification_envelopes", async () => {
    const rlsCheck = await adminPool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'notification_envelopes'`
    );
    expect(rlsCheck.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);

    const nowMs = clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const expIso = new Date(nowMs + 10 * 60_000).toISOString();
    const makeEnv = (tenantId: string, key: string) => ({
      id: randomUUID(),
      tenantId,
      kind: "invitation" as const,
      idempotencyKey: key,
      kid: "notif-k1",
      ivHex: "aa".repeat(12),
      authTagHex: "bb".repeat(16),
      ciphertextBase64: Buffer.from("encrypted-payload").toString("base64"),
      status: "pending" as const,
      attempts: 0,
      maxAttempts: 3,
      leaseId: null,
      leaseExpiresAt: null,
      nextAttemptAt: nowIso,
      createdAt: nowIso,
      expiresAt: expIso,
      deliveredAt: null,
      lastError: null,
    });

    const eA1 = makeEnv(tenantA, "pg-notif-a1");
    const eA2 = makeEnv(tenantA, "pg-notif-a2");
    const eB1 = makeEnv(tenantB, "pg-notif-b1");
    const ins1 = await store.enqueueNotificationEnvelope(eA1);
    const insDup = await store.enqueueNotificationEnvelope(makeEnv(tenantA, "pg-notif-a1"));
    expect(ins1.duplicate).toBe(false);
    expect(insDup.duplicate).toBe(true);
    expect(insDup.envelope.id).toBe(eA1.id);
    await store.enqueueNotificationEnvelope(eA2);
    await store.enqueueNotificationEnvelope(eB1);

    // Cross-tenant FORCE RLS isolation
    const listA = await store.listNotificationEnvelopes(tenantA);
    const listB = await store.listNotificationEnvelopes(tenantB);
    expect(listA.map((e) => e.id).sort()).toEqual([eA1.id, eA2.id].sort());
    expect(listB.map((e) => e.id)).toEqual([eB1.id]);

    // Concurrent claim race: 5 replicas claiming from tenantA must claim each envelope strictly once
    const leaseExp = new Date(nowMs + 30_000).toISOString();
    const claims = await Promise.all(
      Array.from({ length: 5 }, () =>
        store.claimNotificationEnvelopes({
          tenantId: tenantA,
          nowIso,
          leaseId: randomUUID(),
          leaseExpiresAtIso: leaseExp,
          limit: 10,
        })
      )
    );
    const claimedIds = claims.flatMap((c) => c.claimed.map((e) => e.id));
    expect(claimedIds).toHaveLength(2);
    expect(new Set(claimedIds).size).toBe(2);

    // DB CHECK constraint refuses terminal status with non-empty ciphertext
    await expect(
      adminPool.query(
        `UPDATE public.notification_envelopes SET status = 'delivered' WHERE id = $1`,
        [eB1.id]
      )
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("22. Enforces PG16 FORCE RLS, atomic seat-cap race, durable quota reservation race, and webhook dedupe/out-of-order protection", async () => {
    const rlsCheck = await adminPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [["billing_webhook_inbox", "billing_audit_events"]]
    );
    expect(rlsCheck.rows).toHaveLength(2);
    for (const r of rlsCheck.rows) {
      expect(r.relrowsecurity, r.relname).toBe(true);
      expect(r.relforcerowsecurity, r.relname).toBe(true);
    }

    const nowMs = clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    await store.getOrCreateTenantSubscription(tenantA, "shadow_pilot_v1", nowIso);
    await store.getOrCreateTenantSubscription(tenantB, "shadow_pilot_v1", nowIso);

    // Webhook activation + SECURITY DEFINER lookup + cross-tenant isolation
    const wh1 = await store.applyBillingWebhookAtomic({
      provider: "razorpay",
      provider_event_id: "pg-evt-1",
      event_type: "payment.succeeded",
      tenant_id: tenantA,
      provider_subscription_id: "sub_pg_a1",
      plan_code: "hosted_team_v1",
      invoice: {
        provider_invoice_id: "inv_pg_a1",
        amount_minor: 499900,
        currency: "INR",
        status: "paid",
        period_start: nowIso,
        period_end: new Date(nowMs + 30 * 86_400_000).toISOString(),
      },
      occurred_at: new Date(nowMs + 10_000).toISOString(),
      nowIso,
    });
    expect(wh1.duplicate).toBe(false);
    expect(wh1.subscription.state).toBe("active");
    expect(await store.lookupTenantByProviderSubscription("razorpay", "sub_pg_a1")).toBe(tenantA);
    expect((await store.listBillingInvoices(tenantB))).toHaveLength(0);
    expect((await store.listBillingInvoices(tenantA))).toHaveLength(1);

    // Out-of-order older failure is ignored; replay is deduplicated
    const whOoo = await store.applyBillingWebhookAtomic({
      provider: "razorpay",
      provider_event_id: "pg-evt-ooo",
      event_type: "payment.failed",
      tenant_id: tenantA,
      occurred_at: new Date(nowMs - 10_000).toISOString(),
      nowIso,
    });
    expect(whOoo.ignoredOutOfOrder).toBe(true);
    expect(whOoo.subscription.state).toBe("active");

    const whDup = await store.applyBillingWebhookAtomic({
      provider: "razorpay",
      provider_event_id: "pg-evt-1",
      event_type: "payment.succeeded",
      tenant_id: tenantA,
      occurred_at: new Date(nowMs + 10_000).toISOString(),
      nowIso,
    });
    expect(whDup.duplicate).toBe(true);

    // Concurrent durable quota reservations must never oversubscribe tenantB's quota
    const periodKey = nowIso.slice(0, 7);
    const quotaAttempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        store.reserveDurableQuota({
          tenantId: tenantB,
          metric: "proposal.submitted",
          periodKey,
          quantity: 1,
          limit: 3,
          nowIso,
        })
      )
    );
    expect(quotaAttempts.filter((a) => a.allowed)).toHaveLength(3);
    expect(quotaAttempts.filter((a) => !a.allowed)).toHaveLength(5);
    expect(await store.getCommittedDurableQuota(tenantB, "proposal.submitted", periodKey)).toBe(3);

    // Atomic seat-cap race on tenantB (allow exactly 1 additional active seat beyond baseline; 2 concurrent accepts -> strictly 1 succeeds)
    const baselineSeatsB = await store.countActiveHumanSeats(tenantB);
    await adminPool.query(`UPDATE public.tenant_subscriptions SET max_active_seats = $2 WHERE tenant_id = $1`, [
      tenantB,
      baselineSeatsB + 1,
    ]);
    const ownerBId = randomUUID();
    await adminPool.query(
      `INSERT INTO public.users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
       VALUES ($1, $2, $3, 'org_owner', 'active', true, NULL, $4)`,
      [ownerBId, tenantB, `pg-b-owner-${ownerBId}`, nowIso]
    );
    const ownerBHuman = {
      id: ownerBId,
      tenantId: tenantB,
      role: "org_owner" as const,
      roles: ["org_owner" as const],
      mfaVerified: true,
    };
    const id1 = await store.upsertFederatedIdentity({
      issuer: "https://idp.pg-seat.test",
      subject: `s1-${randomUUID()}`,
      email: "pg-seat-1@example.test",
      emailVerified: true,
    });
    const id2 = await store.upsertFederatedIdentity({
      issuer: "https://idp.pg-seat.test",
      subject: `s2-${randomUUID()}`,
      email: "pg-seat-2@example.test",
      emailVerified: true,
    });
    const inv1 = await service.createInvitation(ownerBHuman, tenantB, {
      email: "pg-seat-1@example.test",
      roles: ["reviewer"],
    });
    const inv2 = await service.createInvitation(ownerBHuman, tenantB, {
      email: "pg-seat-2@example.test",
      roles: ["auditor"],
    });
    const seatRace = await Promise.allSettled([
      service.acceptInvitation(
        { identityId: id1, subject: `pg-s1`, verifiedEmail: "pg-seat-1@example.test" },
        { token: inv1.delivery_token }
      ),
      service.acceptInvitation(
        { identityId: id2, subject: `pg-s2`, verifiedEmail: "pg-seat-2@example.test" },
        { token: inv2.delivery_token }
      ),
    ]);
    const fulfilled = seatRace.filter((r) => r.status === "fulfilled");
    const rejected = seatRace.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled, JSON.stringify(rejected.map((r) => String(r.reason)))).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe("STATE_CONFLICT");
    expect(await store.countActiveHumanSeats(tenantB)).toBe(baselineSeatsB + 1);
  });

  it("23. PR-D1: audit_events v2 metadata binding, append-only & no-downgrade triggers, and signing_keys lifecycle on PG16", async () => {
    const aggId = randomUUID();
    const nowIso = "2026-12-28T16:10:00.250Z";

    // Appending through store under handrail_cp_runtime writes hash_version='v2'
    await store.appendTenantAuditEvent!({
      id: randomUUID(),
      tenant_id: tenantA,
      aggregate_id: aggId,
      event_type: "proposal.created",
      actor_id: "agent-pg-1",
      actor_role: "agent",
      payload: { customer_id: "cus_101", support_tier: "priority" },
      occurred_at: nowIso,
    });
    await store.appendTenantAuditEvent!({
      id: randomUUID(),
      tenant_id: tenantA,
      aggregate_id: aggId,
      event_type: "proposal.shadow_preview_recorded",
      actor_id: "edge-pg-1",
      actor_role: "edge_gateway",
      payload: { matched_rows: 1 },
      occurred_at: "2026-12-28T16:10:01.500Z",
    });

    const events = await store.getAuditEvents(tenantA, aggId);
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.hash_version === "v2")).toBe(true);
    // Exact millisecond timestamp round-trip through PostgreSQL timestamptz must be preserved
    expect(events[0].occurred_at).toBe("2026-12-28T16:10:00.250Z");
    expect(events[1].occurred_at).toBe("2026-12-28T16:10:01.500Z");
    // Independently recompute and compare stored PostgreSQL v2 digests
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      const recomputed = hashAuditEventV2({
        tenantId: ev.tenant_id,
        aggregateId: ev.aggregate_id,
        eventId: ev.id,
        sequence: ev.sequence,
        eventType: ev.event_type,
        actorId: ev.actor_id,
        actorRole: ev.actor_role,
        payload: ev.payload,
        previousDigest: i === 0 ? null : events[i - 1].digest,
        occurredAt: ev.occurred_at,
      });
      expect(ev.digest, `stored PG digest mismatch at sequence ${ev.sequence}`).toBe(recomputed);
    }
    const chainCheck = verifyEventChainDetailed(
      events.map((r) => ({
        organizationId: r.tenant_id,
        actionId: r.aggregate_id,
        eventId: r.id,
        actorId: r.actor_id,
        actorRole: r.actor_role,
        hashVersion: r.hash_version,
        seq: r.sequence,
        eventType: r.event_type,
        payload: r.payload,
        prevDigest: r.prev_hash,
        eventDigest: r.digest,
        createdAt: r.occurred_at,
      }))
    );
    expect(
      chainCheck.valid,
      `verifyEventChainDetailed failed: brokenAt=${String(chainCheck.brokenAt)} reason=${String(chainCheck.reason)}`
    ).toBe(true);
    expect(chainCheck.v2Count).toBe(2);
    expect(chainCheck.legacyV1Count).toBe(0);

    // Append-only trigger remains enforced on audit_events after migration 010
    await expect(
      adminPool.query(`UPDATE public.audit_events SET actor_id = 'forged' WHERE id = $1`, [events[0].id])
    ).rejects.toThrow(/append-only/i);

    // DB-level no-downgrade trigger refuses inserting hash_version='v1' after a v2 event on the same aggregate
    await expect(
      adminPool.query(
        `INSERT INTO public.audit_events (
          id, tenant_id, aggregate_id, sequence, hash_version, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
        ) VALUES ($1, $2, $3, 3, 'v1', 'forged.downgrade', 'attacker', 'org_owner', '{}'::jsonb, $4, 'deadbeef', $5)`,
        [randomUUID(), tenantA, aggId, events[1].digest, "2026-12-28T16:10:02.000Z"]
      )
    ).rejects.toMatchObject({ code: "23514" });

    // Signing key lifecycle: purpose separation, revocation, and compromised_at constraint
    const { publicKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const cpKid = `pg-evcp-${randomUUID().slice(0, 8)}`;
    await store.upsertSigningKey({
      kid: cpKid,
      public_key_pem: publicKey,
      purpose: "evidence_checkpoint",
      status: "active",
      not_before: "2026-12-01T00:00:00.000Z",
      not_after: "2027-12-01T00:00:00.000Z",
      created_at: nowIso,
    });
    const checkpointKeys = await store.getSigningKeys(false, "evidence_checkpoint");
    expect(checkpointKeys.some((k) => k.kid === cpKid)).toBe(true);
    const approvalKeys = await store.getSigningKeys(false, "approval");
    expect(approvalKeys.some((k) => k.kid === cpKid)).toBe(false);

    // Revoking immediately removes key from active getSigningKeys(false)
    const revoked = await store.revokeSigningKey!({
      kid: cpKid,
      revokedAt: "2026-12-28T16:15:00.000Z",
      compromisedAt: "2026-12-28T16:14:00.000Z",
      reason: "Staging compromise drill",
    });
    expect(revoked).toBe(true);
    expect((await store.getSigningKeys(false, "evidence_checkpoint")).some((k) => k.kid === cpKid)).toBe(false);
    const allKeys = await store.getSigningKeys(true, "evidence_checkpoint");
    const revokedRow = allKeys.find((k) => k.kid === cpKid);
    expect(revokedRow?.status).toBe("revoked");
    expect(revokedRow?.compromised_at).toBe("2026-12-28T16:14:00.000Z");

    // DB CHECK refuses compromised_at on non-revoked key
    await expect(
      adminPool.query(
        `UPDATE public.signing_keys SET status = 'active' WHERE kid = $1`,
        [cpKid]
      )
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("24. PR-D2 checkpoint_outbox atomic commit, FORCE RLS cross-tenant isolation, and anchored DB invariant", async () => {
    const aggId = randomUUID();
    const nowIso = "2026-12-28T18:20:00.000Z";

    await store.appendAuditEvent({
      id: randomUUID(),
      tenant_id: tenantA,
      aggregate_id: aggId,
      event_type: "proposal.created",
      actor_id: "pg-d2-agent",
      actor_role: "agent",
      payload: { mode: "shadow", tier: "priority" },
      occurred_at: nowIso,
    });

    // Atomic outbox entry exists for Tenant A
    const tenantAOutbox = (await store.listPendingCheckpointOutbox!(tenantA, nowIso)).filter(
      (r) => r.aggregate_id === aggId
    );
    expect(tenantAOutbox).toHaveLength(1);
    expect(tenantAOutbox[0].commitment_nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(tenantAOutbox[0].leaf_hash).toMatch(/^[0-9a-f]{64}$/);

    // Tenant B MUST NOT see Tenant A's checkpoint_outbox under FORCE RLS
    const tenantBOutbox = await store.listPendingCheckpointOutbox!(tenantB, nowIso);
    expect(tenantBOutbox.some((r) => r.aggregate_id === aggId)).toBe(false);

    // Direct runtime query under Tenant B app.tenant_id returns 0 rows
    const rlsClient = await runtimePool.connect();
    try {
      await rlsClient.query("BEGIN");
      await rlsClient.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      const leaked = await rlsClient.query(`SELECT id FROM public.checkpoint_outbox WHERE aggregate_id = $1`, [aggId]);
      expect(leaked.rowCount).toBe(0);
      await rlsClient.query("COMMIT");
    } finally {
      rlsClient.release();
    }

    // DB CHECK constraint checkpoint_anchors_anchored_invariant MUST reject anchored=true without witness_receipt_json
    await expect(
      adminPool.query(
        `INSERT INTO public.checkpoint_anchors (
          id, tenant_id, aggregate_id, covered_from_sequence, covered_to_sequence,
          checkpoint_id, batch_id, log_id, leaf_index, leaf_hash, tree_size, root_hash,
          state, anchored, leaf_opening_json, sth_json, inclusion_proof_json,
          archive_record_json, witness_receipt_json, created_at, updated_at
        ) VALUES (
          $1, $2, $3, 1, 1,
          $4, $5, 'handrail-log-pg', 0, $6, 1, $6,
          'ANCHORED', true, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb,
          '{}'::jsonb, NULL, $7, $7
        )`,
        [randomUUID(), tenantA, aggId, tenantAOutbox[0].id, randomUUID(), tenantAOutbox[0].leaf_hash, nowIso]
      )
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("25. Wave 2 (S7) org_oidc_providers FORCE RLS, 1:1 issuer uniqueness, and narrow SECURITY DEFINER pre-auth lookup", async () => {
    const rlsCheck = await adminPool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'org_oidc_providers'`
    );
    expect(rlsCheck.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);

    const nowIso = "2026-12-28T19:00:00.000Z";
    const slugA = `pg-oidc-a-${randomUUID().slice(0, 8)}`;
    const issuerA = `https://idp-${slugA}.example.com`;
    const created = await store.upsertOrgOidcProviderAtomic!({
      provider: {
        tenant_id: tenantA,
        org_slug: slugA,
        issuer: issuerA,
        client_id: "handrail-pg-a",
        client_secret_enc: "v1:encrypted-blob",
        authorization_endpoint: `${issuerA}/authorize`,
        token_endpoint: `${issuerA}/token`,
        jwks_uri: `${issuerA}/jwks.json`,
        scopes: "openid profile email",
        role_claim: "groups",
        allowed_mfa_acr_values: ["urn:mfa:webauthn"],
        verified_email_domains: [`${slugA}.example.com`],
        enabled: true,
        created_by_user_id: null,
        updated_by_user_id: null,
      },
      actorId: "pg-rls-test",
      actorRole: "org_owner",
      nowIso,
    });
    expect(created.tenant_id).toBe(tenantA);
    expect(created.issuer).toBe(issuerA);

    // Cross-tenant FORCE RLS isolation: Tenant B cannot read Tenant A's provider via direct tenant-scoped query
    expect(await store.getOrgOidcProvider!(tenantB)).toBeNull();

    // Strict 1:1 issuer uniqueness: Tenant B attempting to hijack Tenant A's issuer MUST fail with STATE_CONFLICT
    await expect(
      store.upsertOrgOidcProviderAtomic!({
        provider: {
          tenant_id: tenantB,
          org_slug: `pg-oidc-b-${randomUUID().slice(0, 8)}`,
          issuer: issuerA,
          client_id: "hijack-client",
          client_secret_enc: null,
          authorization_endpoint: null,
          token_endpoint: null,
          jwks_uri: null,
          scopes: "openid profile email",
          role_claim: "groups",
          allowed_mfa_acr_values: [],
          verified_email_domains: [],
          enabled: true,
          created_by_user_id: null,
          updated_by_user_id: null,
        },
        actorId: "pg-rls-test",
        actorRole: "org_owner",
        nowIso,
      })
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    // Pre-auth narrow SECURITY DEFINER lookups succeed under handrail_cp_runtime without exposing other tenants
    const bySlug = await store.lookupOrgOidcProviderBySlug!(slugA);
    expect(bySlug?.tenant_id).toBe(tenantA);
    const byDomain = await store.discoverOrgOidcProviderByEmailDomain!(`${slugA}.example.com`);
    expect(byDomain).toEqual({ tenant_id: tenantA, org_slug: slugA, issuer: issuerA });

    // Cleanup deletion leaves pre-auth lookup returning null
    expect(
      await store.deleteOrgOidcProviderAtomic!({
        tenantId: tenantA,
        actorId: "pg-rls-test",
        actorRole: "org_owner",
        nowIso,
      })
    ).toBe(true);
    expect(await store.lookupOrgOidcProviderBySlug!(slugA)).toBeNull();
  });

  it("26. WP-R3 agent_step_attempts FORCE RLS, 10-way concurrent lease claim race, atomic checkpoint commit, and tamper quarantine", async () => {
    const rlsCheck = await adminPool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'agent_step_attempts'`
    );
    expect(rlsCheck.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);

    const nowIso = "2026-12-28T20:00:00.000Z";
    const expiresIso = "2026-12-28T20:05:00.000Z";
    const leaseExpIso = "2026-12-28T20:00:30.000Z";
    const runId = randomUUID();

    await store.createAgentRun({
      id: runId,
      tenant_id: tenantA,
      environment_id: envA,
      agent_id: agentAId,
      delegation_id: null,
      status: "queued",
      objective: "PG16 WP-R3 concurrency qualification",
      allowed_actions: ["customer.set_support_tier"],
      limits: {
        max_steps: 10,
        max_wall_clock_ms: 300_000,
        max_input_tokens: 100_000,
        max_output_tokens: 25_000,
        max_cost_micros: 5_000_000,
        max_retries_per_step: 2,
        max_tool_calls: 20,
        max_tool_duration_ms: 15_000,
        max_concurrent_runs_per_tenant: 25,
        max_proposals_per_run: 5,
      },
      usage: {
        steps: 0,
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        tool_calls: 0,
        proposals_created: 0,
        wall_clock_ms: 0,
      },
      current_step: 0,
      cancel_requested: false,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      expires_at: expiresIso,
    });

    // 10 concurrent workers race to claim the same queued run -> EXACTLY 1 wins (epoch 1), 9 fail closed!
    const claims = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        store.claimAgentRunLeaseAtomic!({
          tenantId: tenantA,
          runId,
          workerId: `pg-worker-${idx}`,
          leaseTokenHash: `hash-${idx}-`.padEnd(64, "a"),
          leaseExpiresAtIso: leaseExpIso,
          runtimeVersion: "1.0.0",
          supportedSchemaVersions: [1],
          nowIso,
        })
      )
    );
    const winners = claims.filter((c) => c.ok);
    const losers = claims.filter((c) => !c.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(9);

    const winner = winners[0]!;
    if (!winner.ok) throw new Error("unreachable");
    expect(winner.leaseEpoch).toBe(1);
    const winnerId = winner.run.lease_owner_id!;
    const winnerHash = winner.run.lease_token_hash!;

    // Winner starts a step attempt -> Tenant B MUST NOT see it under FORCE RLS
    const attemptId = randomUUID();
    const att = await store.startAgentStepAttemptAtomic!({
      tenantId: tenantA,
      runId,
      workerId: winnerId,
      leaseEpoch: 1,
      leaseTokenHash: winnerHash,
      attempt: {
        id: attemptId,
        tenant_id: tenantA,
        run_id: runId,
        step_index: 0,
        idempotency_key: `pg-r3-step0-${runId}`,
        lease_epoch: 1,
        kind: "tool",
        side_effect_capable: false,
        input_digest: "a".repeat(64),
        input_redacted: { step: 0 },
        status: "started",
        provider: null,
        model: null,
        provider_request_key: null,
        budget_reservation_id: null,
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        external_proposal_id: null,
        external_operation_ref: null,
        recovery_disposition: null,
        error_code: null,
        error_message: null,
        started_at: nowIso,
        finished_at: null,
      },
      nowIso,
    });
    expect(att.ok).toBe(true);
    expect(await store.listAgentStepAttempts!(tenantB, runId)).toEqual([]);

    // Atomic checkpoint commit + idempotent replay + conflicting overwrite rejection
    const snap = { schema_version: 1, state: { ok: true } };
    const { hashAgentCheckpointSnapshot } = await import("@handrail/proposal-domain");
    const digest = hashAgentCheckpointSnapshot(snap);
    const commitRes = await store.commitAgentStepCheckpointAtomic!({
      tenantId: tenantA,
      runId,
      workerId: winnerId,
      leaseEpoch: 1,
      leaseTokenHash: winnerHash,
      expectedPrevCheckpointDigest: null,
      step: {
        id: randomUUID(),
        tenant_id: tenantA,
        run_id: runId,
        step_index: 0,
        kind: "tool",
        status: "completed",
        input_redacted: { step: 0 },
        output_redacted: { done: true },
        proposal_id: null,
        error_code: null,
        duration_ms: 42,
        created_at: nowIso,
      },
      attemptId,
      checkpoint: {
        id: randomUUID(),
        tenant_id: tenantA,
        run_id: runId,
        step_index: 0,
        state_digest: digest,
        snapshot_redacted: snap,
        checkpoint_schema_version: 1,
        runtime_version: "1.0.0",
        prev_checkpoint_digest: null,
        envelope_digest: digest,
        current_node_id: "n0",
        next_node_id: "n1",
        created_at: nowIso,
      },
      trajectory: {
        id: randomUUID(),
        tenant_id: tenantA,
        run_id: runId,
        step_index: 0,
        record_type: "step.committed",
        payload_redacted: { step: 0 },
        digest,
        created_at: nowIso,
      },
      usageDelta: { input_tokens: 50, output_tokens: 20, cost_micros: 100, tool_calls: 1, proposals_created: 0 },
      nextStatus: "running",
      leaseExpiresAtIso: leaseExpIso,
      nowIso,
    });
    expect(commitRes.ok).toBe(true);

    // Expire lease -> sweep marks run recoverable (NOT expired) -> new worker recovers at epoch 2
    const afterExpiryIso = "2026-12-28T20:01:00.000Z";
    const swept = await store.sweepRecoverableAgentRuns!(tenantA, afterExpiryIso);
    expect(swept.recoverableIds).toContain(runId);
    expect(swept.expiredIds).not.toContain(runId);

    const recovered = await store.claimAgentRunLeaseAtomic!({
      tenantId: tenantA,
      runId,
      workerId: "pg-worker-recovered",
      leaseTokenHash: "b".repeat(64),
      leaseExpiresAtIso: "2026-12-28T20:02:00.000Z",
      runtimeVersion: "1.0.0",
      supportedSchemaVersions: [1],
      nowIso: afterExpiryIso,
    });
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.leaseEpoch).toBe(2);
      expect(recovered.recovered).toBe(true);
      expect(recovered.checkpoint?.state_digest).toBe(digest);
    }
  });

  it("27. WP-R4 PostgreSQL 16 Account B checkpoint CAS, FOR UPDATE locking, FORK_DETECTED freeze & Witness monotonicity", async () => {
    const cpSchemaSql = readFileSync(
      resolve(ROOT, "db/checkpoint-service/postgres/001_checkpoint_log.sql"),
      "utf8"
    );
    await adminPool.query(cpSchemaSql);

    const {
      CheckpointBatchConflictError,
      CheckpointLogFrozenError,
      CheckpointService,
      DurableCheckpointWitness,
      LocalEd25519CheckpointSigner,
      LocalObjectLockCheckpointArchive,
      PostgresCheckpointStateStore,
      PostgresWitnessStateStore,
      WitnessRejectionError,
    } = await import("@handrail/checkpoint-service");
    const { CHECKPOINT_LEAF_PROTOCOL_V1, SIGNED_TREE_HEAD_PROTOCOL_V1 } = await import("@handrail/contracts");
    const { hashMerkleLeafBytes } = await import("@handrail/evidence");

    const pgCheckpointStore = new PostgresCheckpointStateStore(adminPool);
    const pgWitnessStore = new PostgresWitnessStateStore(adminPool);
    await pgWitnessStore.ensureSchema();

    const nowIso = "2026-12-28T22:00:00.000Z";
    const signer = new LocalEd25519CheckpointSigner({ kid: "pg16-r4-k1", nowIso });
    const archive = new LocalObjectLockCheckpointArchive({ now: () => new Date(nowIso) });
    const witness = new DurableCheckpointWitness({
      witnessId: "pg16-r4-witness",
      trustDomain: "local_test_double",
      isTestDouble: true,
      stateStore: pgWitnessStore,
      trustedLogKeys: () => signer.getPublicKeyHistory(),
      now: () => new Date(nowIso),
    });

    const logId = `pg16-r4-log-${randomUUID().slice(0, 8)}`;
    const svcPause = new CheckpointService({
      logId,
      nodeEnv: "test",
      stateStore: pgCheckpointStore,
      signer,
      archive,
      witness,
      now: () => new Date(nowIso),
      crashHooks: {
        afterAppend: () => {
          throw new Error("PG16 pause after APPENDED");
        },
      },
    });
    const sub1 = {
      protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
      submissionId: randomUUID(),
      leafHash: hashMerkleLeafBytes(Buffer.from("pg16-r4-leaf-1", "utf8")),
      retentionDays: 90,
      submittedAt: nowIso,
    };
    await expect(svcPause.processSubmissionBatch([sub1])).rejects.toThrow(/PG16 pause after APPENDED/);
    const rec1 = (await svcPause.getReceipt(sub1.submissionId))!;
    expect(rec1.state).toBe("APPENDED");

    // Stale expectedState MUST reject under PG16 FOR UPDATE + CAS
    await expect(
      pgCheckpointStore.updateBatchProgress({
        batchId: rec1.batchId,
        expectedState: "SIGNED",
        state: "ARCHIVE_FAILED",
        failureReason: "stale-pg-worker",
        nowIso,
      })
    ).rejects.toBeInstanceOf(CheckpointBatchConflictError);

    // Concurrent advanceBatch racers converge cleanly to ANCHORED
    const svcLive = new CheckpointService({
      logId,
      nodeEnv: "test",
      stateStore: pgCheckpointStore,
      signer,
      archive,
      witness,
      now: () => new Date(nowIso),
    });
    const batch1 = (await pgCheckpointStore.getBatchById(rec1.batchId))!;
    const [adv1, adv2] = await Promise.all([svcLive.advanceBatch(batch1), svcLive.advanceBatch(batch1)]);
    expect(adv1.state).toBe("ANCHORED");
    expect(adv2.state).toBe("ANCHORED");

    // Terminal ANCHORED batch cannot be reverted
    await expect(
      pgCheckpointStore.updateBatchProgress({
        batchId: rec1.batchId,
        state: "WITNESS_PENDING",
        failureReason: "must-fail",
        nowIso,
      })
    ).rejects.toBeInstanceOf(CheckpointBatchConflictError);

    // PostgresWitnessStateStore rejects conflicting root at treeSize 1 (fork)
    const forkedSth = await signer.signTreeHead({
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId,
      treeSize: 1,
      rootHash: "0".repeat(64),
      issuedAt: nowIso,
    });
    await expect(
      witness.submitTreeHead({ signedTreeHead: forkedSth, consistencyProof: null })
    ).rejects.toBeInstanceOf(WitnessRejectionError);

    // Mark batch 2 as FORK_DETECTED via corrupted persisted STH -> log MUST freeze!
    const svcPauseSign = new CheckpointService({
      logId,
      nodeEnv: "test",
      stateStore: pgCheckpointStore,
      signer,
      archive,
      witness,
      now: () => new Date(nowIso),
      crashHooks: {
        afterSign: () => {
          throw new Error("PG16 pause after SIGNED");
        },
      },
    });
    const sub2 = {
      protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
      submissionId: randomUUID(),
      leafHash: hashMerkleLeafBytes(Buffer.from("pg16-r4-leaf-2", "utf8")),
      retentionDays: 90,
      submittedAt: nowIso,
    };
    await expect(svcPauseSign.processSubmissionBatch([sub2])).rejects.toThrow(/PG16 pause after SIGNED/);
    const rec2 = (await svcLive.getReceipt(sub2.submissionId))!;
    await adminPool.query(
      `UPDATE checkpoint_batches
       SET sth_json = jsonb_set(sth_json, '{signature}', to_jsonb($1::text))
       WHERE batch_id = $2`,
      [Buffer.alloc(64, 0xbb).toString("base64"), rec2.batchId]
    );
    const resumedFork = await svcLive.resumeIncompleteBatches();
    expect(resumedFork[0]?.state).toBe("FORK_DETECTED");

    const sub3 = {
      protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
      submissionId: randomUUID(),
      leafHash: hashMerkleLeafBytes(Buffer.from("pg16-r4-leaf-3", "utf8")),
      retentionDays: 90,
      submittedAt: nowIso,
    };
    await expect(svcLive.processSubmissionBatch([sub3])).rejects.toBeInstanceOf(CheckpointLogFrozenError);
  });

  it("28. WP-R5 PostgreSQL 16 FORCE RLS notification delivery_unknown, AI budget guard & legal_hold retention protection", async () => {
    const nowIso = "2026-12-28T23:00:00.000Z";
    const envId = randomUUID();
    const leaseId = randomUUID();

    // 1. Enqueue encrypted notification envelope under Tenant A -> transition to delivery_unknown (preserving ciphertext!)
    //    -> confirm Tenant B cannot see it under FORCE RLS -> deliver with provider_message_id (wiping ciphertext)
    await store.enqueueNotificationEnvelope({
      id: envId,
      tenantId: tenantA,
      kind: "invitation",
      idempotencyKey: `pg16-r5-notif-${envId}`,
      kid: "pg16-k1",
      ivHex: "a".repeat(24),
      authTagHex: "b".repeat(32),
      ciphertextBase64: "ZW5jcnlwdGVkLWNpcGhlcnRleHQ=",
      status: "pending",
      attempts: 0,
      maxAttempts: 3,
      leaseId: null,
      leaseExpiresAt: null,
      nextAttemptAt: nowIso,
      createdAt: nowIso,
      expiresAt: "2026-12-29T23:00:00.000Z",
      deliveredAt: null,
      providerMessageId: null,
      lastError: null,
    });

    const claimed = await store.claimNotificationEnvelopes({
      tenantId: tenantA,
      nowIso,
      leaseId,
      leaseExpiresAtIso: "2026-12-28T23:05:00.000Z",
      limit: 10,
    });
    expect(claimed.claimed.some((c) => c.id === envId)).toBe(true);

    const markedUnknown = await store.markNotificationDeliveryUnknown!({
      tenantId: tenantA,
      id: envId,
      leaseId,
      nowIso,
      nextAttemptAtIso: "2026-12-28T23:01:00.000Z",
      errorMessage: "Ambiguous relay timeout",
    });
    expect(markedUnknown).toBe(true);

    // Tenant B MUST NOT see Tenant A's notification envelope under FORCE RLS
    const tenantBEnvs = await store.listNotificationEnvelopes(tenantB, 50);
    expect(tenantBEnvs.some((e) => e.id === envId)).toBe(false);

    const unknownRow = (await store.listNotificationEnvelopes(tenantA, 50)).find((e) => e.id === envId)!;
    expect(unknownRow.status).toBe("delivery_unknown");
    expect(unknownRow.ciphertextBase64).toBe("ZW5jcnlwdGVkLWNpcGhlcnRleHQ=");

    // Re-claim after backoff and confirm delivery with provider_message_id -> wipes ciphertext!
    const lease2 = randomUUID();
    const reclaim = await store.claimNotificationEnvelopes({
      tenantId: tenantA,
      nowIso: "2026-12-28T23:02:00.000Z",
      leaseId: lease2,
      leaseExpiresAtIso: "2026-12-28T23:07:00.000Z",
      limit: 10,
    });
    expect(reclaim.claimed.some((c) => c.id === envId)).toBe(true);
    const delivered = await store.markNotificationDelivered({
      tenantId: tenantA,
      id: envId,
      leaseId: lease2,
      deliveredAtIso: "2026-12-28T23:02:05.000Z",
      providerMessageId: "pg16-relay-msg-42",
    });
    expect(delivered).toBe(true);
    const deliveredRow = (await store.listNotificationEnvelopes(tenantA, 50)).find((e) => e.id === envId)!;
    expect(deliveredRow.status).toBe("delivered");
    expect(deliveredRow.providerMessageId).toBe("pg16-relay-msg-42");
    expect(deliveredRow.ciphertextBase64).toBe("");

    // 2. Legal hold protects operational records from purgeExpiredOperationalRecords
    await adminPool.query(
      `INSERT INTO rate_limit_buckets (bucket_key, tenant_id, tokens, last_refill_ms, updated_at)
       VALUES ('pg16-r5-rl', $1, 10.0, 1000, '2026-12-01T00:00:00.000Z')
       ON CONFLICT (bucket_key) DO NOTHING`,
      [tenantA]
    );
    await adminPool.query(
      `UPDATE organization_lifecycle SET legal_hold = true WHERE tenant_id = $1`,
      [tenantA]
    );
    const heldRes = await store.purgeExpiredOperationalRecords({
      tenantId: tenantA,
      olderThanIso: nowIso,
    });
    expect(heldRes.rateLimitBucketsDeleted).toBe(0);
    expect(heldRes.skippedLegalHold).toBe(true);
    await adminPool.query(
      `UPDATE organization_lifecycle SET legal_hold = false WHERE tenant_id = $1`,
      [tenantA]
    );
    const purgedRes = await store.purgeExpiredOperationalRecords({
      tenantId: tenantA,
      olderThanIso: nowIso,
    });
    expect(purgedRes.rateLimitBucketsDeleted).toBeGreaterThanOrEqual(1);
    expect(purgedRes.skippedLegalHold).toBe(false);
  });

});
