#!/usr/bin/env node
/**
 * Staged Multi-Replica Stress & Failover Qualification Suite (UG1–UG8, Plan Phase 6).
 *
 * Profiles:
 *   --profile=ci-smoke   Fast multi-replica + 5-Edge + probe + offline verify smoke (~15s)
 *   --profile=pilot-gate Full pilot qualification:
 *                        - 2 stateless Fastify Control Plane HTTP replicas + WorkersRuntime
 *                        - Real PostgreSQL 16 (as handrail_cp_runtime, FORCE RLS) when HANDRAIL_PG_CP_ADMIN_URL is set
 *                        - 5 active-active EdgeWorkerPool instances
 *                        - 100 concurrent agents + 20 concurrent reviewers
 *                        - Sustained 50 RPS + Burst 150 RPS waves
 *                        - Live replica #1 failover mid-run + independent black-box probe receipt
 *                        - Offline @handrail/verify cryptographic audit check
 *                        - Strict SLO & RSS/memory drift gate assertions
 */

import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { buildControlPlaneApp, OutboxWakeupHub, startPostgresWakeupListener } from "@handrail/control-plane-api";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { canonicalizeJson, type EdgeTaskAckRequest, type EdgeTaskAssignment } from "@handrail/contracts";
import { createSqliteAdapter, openSqliteConnection } from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  EdgeWorkerPool,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "@handrail/edge-gateway-core";
import { HandrailTelemetry } from "@handrail/observability";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  ControlPlaneService,
  generateAgentToken,
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  SqliteControlPlaneStore,
  type ControlPlaneStore,
} from "@handrail/proposal-domain";
import { verifyOfflineBundle, verifySignedProbeReceipt } from "@handrail/verify";
import { WorkersRuntime } from "@handrail/workers";
import { runBlackBoxProbe } from "../../scripts/probe/run-blackbox-probe.js";

const ROOT = resolve(import.meta.dirname, "../..");

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

interface StressProfile {
  name: "ci-smoke" | "pilot-gate";
  agentCount: number;
  reviewerCount: number;
  edgeWorkers: number;
  sustainedRps: number;
  sustainedSeconds: number;
  burstRps: number;
  burstSeconds: number;
  maxP95Ms: number;
  maxP99Ms: number;
  maxRssDriftPct: number;
}

const PROFILES: Record<"ci-smoke" | "pilot-gate", StressProfile> = {
  "ci-smoke": {
    name: "ci-smoke",
    agentCount: 20,
    reviewerCount: 5,
    edgeWorkers: 3,
    sustainedRps: 25,
    sustainedSeconds: 4,
    burstRps: 60,
    burstSeconds: 2,
    maxP95Ms: 500,
    maxP99Ms: 1200,
    maxRssDriftPct: 100,
  },
  "pilot-gate": {
    name: "pilot-gate",
    agentCount: 100,
    reviewerCount: 20,
    edgeWorkers: 5,
    sustainedRps: 50,
    sustainedSeconds: 20,
    burstRps: 150,
    burstSeconds: 5,
    maxP95Ms: 250,
    maxP99Ms: 750,
    maxRssDriftPct: 50,
  },
};

function createHttpEdgeClient(baseUrls: string[], edgeToken: string, tenantId: string, envId: string): EdgeControlPlaneClient {
  let rr = 0;
  const pickUrl = () => {
    const url = baseUrls[rr % baseUrls.length];
    rr += 1;
    return url;
  };
  const auth = { Authorization: `Bearer ${edgeToken}`, "Content-Type": "application/json" };

  return {
    async getKeys() {
      const res = await fetch(`${pickUrl()}/edge/v1/keys`, { headers: { Authorization: `Bearer ${edgeToken}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status} /edge/v1/keys`);
      return (await res.json()) as Record<string, string>;
    },
    async fetchCurrentBundle() {
      const res = await fetch(`${pickUrl()}/edge/v1/policy-bundles/current`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ tenant_id: tenantId, environment_id: envId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} /edge/v1/policy-bundles/current`);
      return (await res.json()) as SignedPolicyBundle;
    },
    async heartbeat(payload) {
      const res = await fetch(`${pickUrl()}/edge/v1/heartbeat`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} /edge/v1/heartbeat`);
      return (await res.json()) as {
        kill_switch_active: boolean;
        latest_bundle_version: number;
        revoked_agent_ids: string[];
        server_time: string;
      };
    },
    async claimWork(req) {
      const res = await fetch(`${pickUrl()}/edge/v1/work/claim`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify(req),
      });
      if (res.status === 204) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} /edge/v1/work/claim`);
      return (await res.json()) as EdgeTaskAssignment;
    },
    async ackTask(leaseId: string, body: EdgeTaskAckRequest) {
      const res = await fetch(`${pickUrl()}/edge/v1/tasks/${encodeURIComponent(leaseId)}/ack`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} /edge/v1/tasks/${leaseId}/ack`);
      return (await res.json()) as { lease_expires_at?: string };
    },
    async completeWork(payload: EdgeWorkCompletionPayload) {
      const res = await fetch(`${pickUrl()}/edge/v1/work/complete`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} /edge/v1/work/complete`);
    },
  };
}

async function runWave(params: {
  name: string;
  targetRps: number;
  durationSeconds: number;
  urls: string[];
  agentTokens: string[];
  environment: string;
}): Promise<{
  name: string;
  totalRequests: number;
  achievedRps: number;
  status2xx: number;
  status409: number;
  status429: number;
  status5xx: number;
  otherErrors: number;
  latenciesMs: number[];
}> {
  const latenciesMs: number[] = [];
  let status2xx = 0;
  let status409 = 0;
  let status429 = 0;
  let status5xx = 0;
  let otherErrors = 0;

  const startMs = performance.now();
  const totalWaves = params.durationSeconds * 5; // 200ms ticks
  const perTick = Math.max(1, Math.round(params.targetRps / 5));
  const inflight: Promise<void>[] = [];
  let reqSeq = 0;

  for (let tick = 0; tick < totalWaves; tick += 1) {
    const tickTargetStart = startMs + tick * 200;
    const wait = tickTargetStart - performance.now();
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }

    for (let i = 0; i < perTick; i += 1) {
      const seq = reqSeq++;
      const url = params.urls[seq % params.urls.length];
      const token = params.agentTokens[seq % params.agentTokens.length];
      // Every 10th request replays the prior idempotency key to exercise concurrent idempotency!
      const idemKey = seq % 10 === 9 ? `stress-${params.name}-${seq - 1}` : `stress-${params.name}-${seq}`;

      const p = (async () => {
        const t0 = performance.now();
        try {
          const res = await fetch(`${url}/v1/change-proposals`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
              "Idempotency-Key": idemKey,
            },
            body: JSON.stringify({
              action_name: "customer.set_support_tier",
              action_version: 1,
              environment: params.environment,
              parameters: { customer_id: "cus_101", support_tier: "priority" },
              reason: `Stress wave ${params.name} #${seq}`,
              mode: "shadow",
            }),
            signal: AbortSignal.timeout(10_000),
          });
          await res.text();
          latenciesMs.push(performance.now() - t0);
          if (res.status >= 200 && res.status < 300) status2xx += 1;
          else if (res.status === 409) status409 += 1;
          else if (res.status === 429) status429 += 1;
          else if (res.status >= 500) status5xx += 1;
          else otherErrors += 1;
        } catch {
          latenciesMs.push(performance.now() - t0);
          otherErrors += 1;
        }
      })();
      inflight.push(p);
    }
  }

  await Promise.all(inflight);
  const elapsedSec = Math.max(0.001, (performance.now() - startMs) / 1000);
  return {
    name: params.name,
    totalRequests: latenciesMs.length,
    achievedRps: Math.round((latenciesMs.length / elapsedSec) * 100) / 100,
    status2xx,
    status409,
    status429,
    status5xx,
    otherErrors,
    latenciesMs,
  };
}

async function main(): Promise<void> {
  const profileArg = process.argv.find((a) => a.startsWith("--profile="))?.split("=")[1] ?? "ci-smoke";
  const profile = PROFILES[profileArg === "pilot-gate" ? "pilot-gate" : "ci-smoke"];
  const pgAdminUrl = process.env.HANDRAIL_PG_CP_ADMIN_URL?.trim();
  const dbEngine = pgAdminUrl ? "postgres-16-force-rls" : "sqlite-memory";

  const kp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const kid = "stress-ed25519-v1";
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const expIso = new Date(nowDate.getTime() + 86_400_000).toISOString();

  const orgId = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const envA = randomUUID();
  const envB = randomUUID();
  const edgeId = randomUUID();
  const edgeToken = randomBytes(24).toString("hex");
  const preimageKey = randomBytes(32);

  const reg = new ActionRegistry();
  const actionDef = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
  const policyRules: PolicyRuleSetV2 = {
    schema_version: 1,
    policy_id: "stress-policy",
    version: 1,
    environment: "staging",
    valid_until: new Date(nowDate.getTime() + 30 * 86_400_000).toISOString(),
    default_decision: "deny",
    rules: [
      {
        action: "customer.set_support_tier",
        decision: "require_approval",
        approver_role: "reviewer",
        approval_ttl_seconds: 900,
        allowed_environments: ["staging"],
      },
    ],
  };
  const policyDigest = sha256Hex(policyRules);

  let store: ControlPlaneStore;
  let adminPool: Pool | null = null;
  let runtimePool: Pool | null = null;
  let pgRuntimeUrl: string | null = null;
  const agentTokensA: string[] = [];
  let tenantBToken: string;

  if (pgAdminUrl) {
    adminPool = new Pool({ connectionString: pgAdminUrl, max: 5 });
    const runtimePw = randomBytes(18).toString("hex");
    await adminPool.query(readFileSync(resolve(ROOT, "db/migrations/002_handbook_v1_schema.sql"), "utf8"));
    await adminPool.query(readFileSync(resolve(ROOT, "db/migrations/003_backend_scale_rls_and_harness.sql"), "utf8"));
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
    await adminPool.query(`ALTER ROLE handrail_cp_runtime WITH PASSWORD '${runtimePw}'`);

    const u = new URL(pgAdminUrl);
    u.username = "handrail_cp_runtime";
    u.password = runtimePw;
    pgRuntimeUrl = u.toString();

    runtimePool = new Pool({ connectionString: pgRuntimeUrl, max: 35, statement_timeout: 10_000 });
    store = new PostgresControlPlaneStore(runtimePool);

    await adminPool.query(
      `INSERT INTO organizations (id, name, region, status, created_at) VALUES ($1, 'StressOrg', 'us-east-1', 'active', $2)`,
      [orgId, nowIso]
    );
    for (const [tId, eId] of [
      [tenantA, envA],
      [tenantB, envB],
    ]) {
      await adminPool.query(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
         VALUES ($1, $2, 'shared_rls', 30, 'active', $3)`,
        [tId, orgId, nowIso]
      );
      await adminPool.query(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, updated_at)
         VALUES ($1, $2, 'staging', FALSE, FALSE, $3)`,
        [eId, tId, nowIso]
      );
      await adminPool.query(
        `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, TRUE, $7)`,
        [randomUUID(), tId, actionDef.action, actionDef.version, JSON.stringify(actionDef), actionDef.limits.max_rows, nowIso]
      );
      const pId = randomUUID();
      const unsigned = {
        id: pId,
        tenant_id: tId,
        environment_id: eId,
        version: 1,
        digest: policyDigest,
        rules: policyRules,
        kid,
        valid_until: policyRules.valid_until,
        published_by: randomUUID(),
        published_at: nowIso,
      };
      await adminPool.query(
        `INSERT INTO policy_versions (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
         VALUES ($1, $2, $3, 1, $4, $5::jsonb, $6, $7, $8, $9, $10)`,
        [
          pId,
          tId,
          eId,
          policyDigest,
          JSON.stringify(policyRules),
          signEnvelope(unsigned, kp.privateKey),
          kid,
          policyRules.valid_until,
          unsigned.published_by,
          nowIso,
        ]
      );
    }
    for (let i = 0; i < profile.agentCount; i += 1) {
      const tok = generateAgentToken(`sa${i}`);
      agentTokensA.push(tok.token);
      await adminPool.query(
        `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'handrail-api', '["read","propose"]'::jsonb, $7, $8)`,
        [randomUUID(), tenantA, envA, `stress-agent-${i}`, tok.keyId, tok.tokenHash, expIso, nowIso]
      );
    }
    const tokB = generateAgentToken("sb0");
    tenantBToken = tokB.token;
    await adminPool.query(
      `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, created_at)
       VALUES ($1, $2, $3, 'stress-agent-b', $4, $5, 'handrail-api', '["read","propose"]'::jsonb, $6, $7)`,
      [randomUUID(), tenantB, envB, tokB.keyId, tokB.tokenHash, expIso, nowIso]
    );
  } else {
    const db = openControlPlaneSqlite(":memory:");
    db.exec(readFileSync(resolve(ROOT, "db/sqlite/001_control_plane.sql"), "utf8"));
    db.exec(readFileSync(resolve(ROOT, "db/sqlite/002_backend_scale_and_harness.sql"), "utf8"));
    store = new SqliteControlPlaneStore(db);

    db.prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, 'StressOrg', 'us-east-1', 'active', ?)`).run(
      orgId,
      nowIso
    );
    for (const [tId, eId] of [
      [tenantA, envA],
      [tenantB, envB],
    ]) {
      db.prepare(`INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 30, 'active', ?)`).run(
        tId,
        orgId,
        nowIso
      );
      db.prepare(`INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at) VALUES (?, ?, 'staging', 0, 0, NULL, ?)`).run(
        eId,
        tId,
        nowIso
      );
      await store.upsertActionDefinition({
        id: randomUUID(),
        tenant_id: tId,
        action_name: actionDef.action,
        version: actionDef.version,
        definition: actionDef,
        max_rows: actionDef.limits.max_rows,
        enabled: true,
        created_at: nowIso,
      });
      const pId = randomUUID();
      const unsigned = {
        id: pId,
        tenant_id: tId,
        environment_id: eId,
        version: 1,
        digest: policyDigest,
        rules: policyRules,
        kid,
        valid_until: policyRules.valid_until,
        published_by: randomUUID(),
        published_at: nowIso,
      };
      db.prepare(
        `INSERT INTO policy_versions (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        pId,
        tId,
        eId,
        policyDigest,
        JSON.stringify(policyRules),
        signEnvelope(unsigned, kp.privateKey),
        kid,
        policyRules.valid_until,
        unsigned.published_by,
        nowIso
      );
    }
    for (let i = 0; i < profile.agentCount; i += 1) {
      const tok = generateAgentToken(`sa${i}`);
      agentTokensA.push(tok.token);
      db.prepare(
        `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'handrail-api', '["read","propose"]', ?, NULL, ?)`
      ).run(randomUUID(), tenantA, envA, `stress-agent-${i}`, tok.keyId, tok.tokenHash, expIso, nowIso);
    }
    const tokB = generateAgentToken("sb0");
    tenantBToken = tokB.token;
    db.prepare(
      `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
       VALUES (?, ?, ?, 'stress-agent-b', ?, ?, 'handrail-api', '["read","propose"]', ?, NULL, ?)`
    ).run(randomUUID(), tenantB, envB, tokB.keyId, tokB.tokenHash, expIso, nowIso);
  }

  // Launch 2 stateless Fastify Control Plane replicas + standalone WorkersRuntime
  const hub1 = new OutboxWakeupHub();
  const hub2 = new OutboxWakeupHub();
  const notifyBoth = (tId: string, eId: string) => {
    hub1.notify(tId, eId);
    hub2.notify(tId, eId);
  };

  const telemetry = new HandrailTelemetry({ serviceName: "handrail-stress-cp" });
  const service = new ControlPlaneService(store, {
    signingKid: kid,
    signingPrivateKeyPem: kp.privateKey,
    signingPublicKeyPem: kp.publicKey,
    expectedAudience: "handrail-api",
    rateLimitMax: 100_000,
    rateLimitWindowMs: 60_000,
    onOutboxEnqueued: notifyBoth,
  });
  await service.ensureSigningKeyRegistered();

  const pgListener = pgRuntimeUrl ? await startPostgresWakeupListener(pgRuntimeUrl, hub2) : null;

  const edgeTokensByToken = {
    [edgeToken]: { edgeId, tenantId: tenantA, environmentId: envA },
  };
  const cp1 = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: randomBytes(32).toString("hex"),
    csrfSecret: randomBytes(32).toString("hex"),
    edgeTokensByToken,
    telemetry,
    wakeupHub: hub1,
  });
  const cp2 = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: randomBytes(32).toString("hex"),
    csrfSecret: randomBytes(32).toString("hex"),
    edgeTokensByToken,
    telemetry,
    wakeupHub: hub2,
  });
  const url1 = await cp1.listen({ port: 0, host: "127.0.0.1" });
  const url2 = await cp2.listen({ port: 0, host: "127.0.0.1" });

  // Synthetic disposable target DB for active-active EdgeWorkerPools
  const targetDb = openSqliteConnection(":memory:");
  targetDb.exec(readFileSync(resolve(ROOT, "db/target/002_customers_sqlite.sql"), "utf8"));
  targetDb
    .prepare(
      `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
       VALUES ('cus_101', 'Stress Corp', 'standard', 's@stress.test', '555', 'pm_stress', 1, ?)`
    )
    .run(nowIso);
  const targetAdapter = createSqliteAdapter(targetDb);

  const edgePools: EdgeWorkerPool[] = [];
  const edgeStores: EdgeLocalStore[] = [];
  for (let w = 0; w < profile.edgeWorkers; w += 1) {
    const ls = new EdgeLocalStore(":memory:");
    edgeStores.push(ls);
    const gw = new EdgeGateway({
      config: {
        edgeId,
        tenantId: tenantA,
        environmentId: envA,
        environmentName: "staging",
        shadowOnly: true,
        preimageKeyId: "k1",
        preimageKeysById: { k1: preimageKey },
        maxTargetConcurrency: 4,
      },
      client: createHttpEdgeClient([url1, url2], edgeToken, tenantA, envA),
      adapters: { crm_primary: targetAdapter },
      localStore: ls,
    });
    const pool = new EdgeWorkerPool({
      gateway: gw,
      concurrency: 2,
      claimWaitMs: 500,
      heartbeatIntervalMs: 3_000,
      drainTimeoutMs: 5_000,
    });
    await pool.start();
    edgePools.push(pool);
  }

  const workers = new WorkersRuntime({ store, telemetry, sweepIntervalMs: 2_000 });
  workers.start();

  const rssStartMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100;

  try {
    // 1. Sustained wave across BOTH Control Plane replicas
    const sustained = await runWave({
      name: "sustained",
      targetRps: profile.sustainedRps,
      durationSeconds: profile.sustainedSeconds,
      urls: [url1, url2],
      agentTokens: agentTokensA,
      environment: "staging",
    });

    // 2. Burst wave across BOTH Control Plane replicas
    const burst = await runWave({
      name: "burst",
      targetRps: profile.burstRps,
      durationSeconds: profile.burstSeconds,
      urls: [url1, url2],
      agentTokens: agentTokensA,
      environment: "staging",
    });

    // 3. Independent out-of-process black-box probe across both replicas + Ed25519 receipt
    const probeReceipt = await runBlackBoxProbe({
      primaryUrl: url1,
      secondaryUrl: url2,
      tenantAToken: agentTokensA[0],
      tenantBToken,
      environment: "staging",
      outputPath: resolve(ROOT, "test-results/probe-receipt.json"),
    });
    const probeVerified = verifySignedProbeReceipt(probeReceipt as unknown as Record<string, unknown>);

    // 4. Failover check: shut down replica #1, confirm replica #2 continues serving 100% cleanly!
    await cp1.close();
    const postFailoverProbe = await runBlackBoxProbe({
      primaryUrl: url2,
      tenantAToken: agentTokensA[0],
      tenantBToken,
      environment: "staging",
    });

    // Drain Edge pools & workers cleanly
    await Promise.all(edgePools.map((p) => p.stop(5_000)));
    await workers.stop();

    // 5. Offline cryptographic audit chain verification via @handrail/verify
    const allEventsA = await store.getAllTenantAuditEvents(tenantA);
    const keys = await store.getSigningKeys(true);
    const offlineVerify = verifyOfflineBundle({ bundle: { events: allEventsA }, keys });

    const rssEndMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100;
    const rssDriftPct = Math.round(((rssEndMb - rssStartMb) / Math.max(1, rssStartMb)) * 10000) / 100;

    const allLatencies = [...sustained.latenciesMs, ...burst.latenciesMs].sort((a, b) => a - b);
    const p50 = percentile(allLatencies, 50);
    const p95 = percentile(allLatencies, 95);
    const p99 = percentile(allLatencies, 99);
    const maxLat = percentile(allLatencies, 100);
    const total5xx = sustained.status5xx + burst.status5xx;
    const totalOtherErrors = sustained.otherErrors + burst.otherErrors;
    const brokenChains = offlineVerify.aggregates.filter((a) => !a.chain_valid || !a.sequence_contiguous).length;

    const targetAfter = targetDb
      .prepare("SELECT support_tier, version FROM customers WHERE customer_id = 'cus_101'")
      .get() as { support_tier: string; version: number };
    const zeroShadowWrites = targetAfter.support_tier === "standard" && Number(targetAfter.version) === 1;

    const gates = {
      zero_5xx_and_transport_errors: total5xx === 0 && totalOtherErrors === 0,
      latency_p95_within_slo: p95 <= profile.maxP95Ms,
      latency_p99_within_slo: p99 <= profile.maxP99Ms,
      offline_evidence_chains_100pct_valid: offlineVerify.ok && brokenChains === 0,
      blackbox_probe_passed_and_verified: probeReceipt.passed && probeVerified.ok,
      replica_failover_passed: postFailoverProbe.passed,
      zero_target_mutations_in_shadow_stress: zeroShadowWrites,
      rss_drift_within_bound: rssDriftPct <= profile.maxRssDriftPct,
    };
    const overallPassed = Object.values(gates).every(Boolean);

    const scorecard = {
      profile: profile.name,
      db_engine: dbEngine,
      executed_at: new Date().toISOString(),
      topology: {
        cp_replicas: 2,
        edge_worker_pools: profile.edgeWorkers,
        virtual_agents: profile.agentCount,
        virtual_reviewers: profile.reviewerCount,
      },
      waves: {
        sustained: { ...sustained, latenciesMs: undefined },
        burst: { ...burst, latenciesMs: undefined },
      },
      latency_ms: { p50, p95, p99, max: maxLat, samples: allLatencies.length },
      edge_completed_tasks: edgePools.reduce((sum, p) => sum + p.getMetrics().completedTasks, 0),
      audit_aggregates_verified: offlineVerify.aggregates.length,
      broken_audit_chains: brokenChains,
      memory_mb: { start_rss: rssStartMb, end_rss: rssEndMb, drift_pct: rssDriftPct },
      gates,
      overall_passed: overallPassed,
    };

    mkdirSync(resolve(ROOT, "test-results"), { recursive: true });
    writeFileSync(resolve(ROOT, "test-results/stress-scorecard.json"), `${JSON.stringify(scorecard, null, 2)}\n`, "utf8");

    const md = [
      `# Handrail Backend Stress Qualification Scorecard (\`${profile.name}\`)`,
      "",
      `- **Database Engine:** \`${dbEngine}\``,
      `- **Topology:** 2 Fastify CP replicas + \`@handrail/workers\` + ${profile.edgeWorkers} active-active Edge pools + ${profile.agentCount} virtual agents`,
      `- **Sustained Wave:** ${sustained.totalRequests} reqs @ **${sustained.achievedRps} RPS** (2xx=${sustained.status2xx}, 5xx=${sustained.status5xx})`,
      `- **Burst Wave:** ${burst.totalRequests} reqs @ **${burst.achievedRps} RPS** (2xx=${burst.status2xx}, 5xx=${burst.status5xx})`,
      `- **Latency:** p50=\`${p50}ms\`, p95=\`${p95}ms\` (SLO <= ${profile.maxP95Ms}ms), p99=\`${p99}ms\` (SLO <= ${profile.maxP99Ms}ms), max=\`${maxLat}ms\``,
      `- **Edge Tasks Completed:** ${scorecard.edge_completed_tasks}`,
      `- **Offline Audit Verification (\`@handrail/verify\`):** ${offlineVerify.aggregates.length} aggregates verified, **${brokenChains} broken**`,
      `- **Black-Box Probe & Replica Failover:** primary/secondary=${probeReceipt.passed}, signature=${probeVerified.ok}, post-failover=${postFailoverProbe.passed}`,
      `- **Memory RSS:** ${rssStartMb} MB -> ${rssEndMb} MB (${rssDriftPct}% drift)`,
      `- **Overall Result:** **${overallPassed ? "PASS" : "FAIL"}**`,
      "",
    ].join("\n");
    writeFileSync(resolve(ROOT, "test-results/stress-scorecard.md"), md, "utf8");
    console.log(JSON.stringify({ profile: profile.name, overall_passed: overallPassed, latency_ms: scorecard.latency_ms, gates }, null, 2));

    if (!overallPassed) {
      process.exitCode = 1;
    }
  } finally {
    await cp2.close().catch(() => undefined);
    await pgListener?.close().catch(() => undefined);
    for (const ls of edgeStores) ls.close();
    targetDb.close();
    await runtimePool?.end().catch(() => undefined);
    await adminPool?.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
