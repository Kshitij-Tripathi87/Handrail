import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import bcrypt from "bcryptjs";
import { buildControlPlaneApp } from "@handrail/control-plane-api";

type FastifyInstance = Awaited<ReturnType<typeof buildControlPlaneApp>>;
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  type ActionDefinition,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { canonicalizeJson, type EdgeTaskAssignment } from "@handrail/contracts";
import { createSqliteAdapter } from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "@handrail/edge-gateway-core";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  ControlPlaneService,
  generateAgentToken,
  openControlPlaneSqlite,
  SqliteControlPlaneStore,
  type SqliteDb,
} from "@handrail/proposal-domain";
import { MutableTestClock } from "./clock.js";
import { TestFaultInjector } from "./failpoints.js";
import { createTempSqliteDb, type TempSqliteHandle } from "./temp-db.js";

const ROOT = resolve(import.meta.dirname, "../..");

export interface HumanSessionCreds {
  cookieHeader: string;
  csrfToken: string;
}

export interface FullPilotHarness {
  clock: MutableTestClock;
  faultInjector: TestFaultInjector;
  app: FastifyInstance;
  service: ControlPlaneService;
  store: SqliteControlPlaneStore;
  cpDb: SqliteDb;
  cpDbPath: string;
  targetHandle: TempSqliteHandle;
  edge: EdgeGateway;
  edgeId: string;
  edgeLocalDbPath: string;
  tenantAId: string;
  tenantBId: string;
  stagingEnvId: string;
  prodEnvId: string;
  tenantBEnvId: string;
  agentToken: string;
  agentId: string;
  readOnlyToken: string;
  expiredToken: string;
  wrongAudToken: string;
  tenantBToken: string;
  preimageKeyId: string;
  preimageKeysById: Record<string, Buffer>;
  keys: { kid: string; publicKey: string; privateKey: string };
  loginAndCsrf(username: string, password?: string, tenantId?: string): Promise<HumanSessionCreds>;
  execTarget(sql: string, params?: unknown[]): void;
  queryTarget(sql: string, params?: unknown[]): Array<Record<string, unknown>>;
  restartProcesses(): Promise<void>;
  cleanup(): Promise<void>;
}

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
}

function extractCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!setCookieHeader) return out;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const firstPart = item.split(";")[0];
    const eq = firstPart.indexOf("=");
    if (eq > 0) {
      out[firstPart.slice(0, eq).trim()] = firstPart.slice(eq + 1).trim();
    }
  }
  return out;
}

export function createInjectEdgeClient(
  getApp: () => FastifyInstance,
  edgeToken: string,
  tenantId: string,
  environmentId: string
): EdgeControlPlaneClient {
  const auth = { authorization: `Bearer ${edgeToken}` };

  return {
    async getKeys() {
      const res = await getApp().inject({ method: "GET", url: "/edge/v1/keys", headers: auth });
      if (res.statusCode !== 200) throw new Error(`Edge HTTP ${res.statusCode} on keys`);
      return res.json() as Record<string, string>;
    },
    async fetchCurrentBundle() {
      const res = await getApp().inject({
        method: "POST",
        url: "/edge/v1/policy-bundles/current",
        headers: auth,
        payload: { tenant_id: tenantId, environment_id: environmentId },
      });
      if (res.statusCode !== 200) throw new Error(`Edge HTTP ${res.statusCode} on bundle`);
      return res.json() as SignedPolicyBundle;
    },
    async heartbeat(payload) {
      const res = await getApp().inject({
        method: "POST",
        url: "/edge/v1/heartbeat",
        headers: auth,
        payload,
      });
      if (res.statusCode !== 200) throw new Error(`Edge HTTP ${res.statusCode} on heartbeat`);
      return res.json();
    },
    async claimWork(req) {
      const res = await getApp().inject({
        method: "POST",
        url: "/edge/v1/work/claim",
        headers: auth,
        payload: req,
      });
      if (res.statusCode === 204) return null;
      if (res.statusCode !== 200) throw new Error(`Edge HTTP ${res.statusCode} on claim`);
      return res.json() as EdgeTaskAssignment;
    },
    async completeWork(payload: EdgeWorkCompletionPayload) {
      const res = await getApp().inject({
        method: "POST",
        url: "/edge/v1/work/complete",
        headers: auth,
        payload,
      });
      if (res.statusCode !== 200) throw new Error(`Edge HTTP ${res.statusCode} on complete: ${res.body}`);
    },
  };
}

export async function createFullPilotHarness(
  suiteName: string,
  options: { rateLimitMax?: number; rateLimitWindowMs?: number } = {}
): Promise<FullPilotHarness> {
  const clock = new MutableTestClock("2026-12-25T10:00:00.000Z");
  const faultInjector = new TestFaultInjector();

  const keyPair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const kid = "cp-test-ed25519-v1";

  const cpHandle = createTempSqliteDb(`${suiteName}-cp`, "WAL");
  const cpDbPath = cpHandle.path;
  cpHandle.cleanup();

  let cpDb = openControlPlaneSqlite(cpDbPath);
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/001_control_plane.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/002_backend_scale_and_harness.sql"), "utf8"));

  const targetHandle = createTempSqliteDb(`${suiteName}-target`, "WAL");
  targetHandle.db.exec(readFileSync(resolve(ROOT, "db/target/002_customers_sqlite.sql"), "utf8"));

  const edgeLocalHandle = createTempSqliteDb(`${suiteName}-edge-local`, "WAL");
  const edgeLocalDbPath = edgeLocalHandle.path;
  edgeLocalHandle.cleanup();

  const seedCustomers = () => {
    const stmt = targetHandle.db.prepare(
      `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    stmt.run(
      "cus_101",
      "Acme Corp",
      "standard",
      "alice@acme.test",
      "+1-555-0101",
      "pm_secret_101",
      1,
      clock.nowIso()
    );
    stmt.run(
      "cus_102",
      "Beta LLC",
      "standard",
      "bob@beta.test",
      "+1-555-0102",
      "pm_secret_102",
      2,
      clock.nowIso()
    );
  };
  seedCustomers();

  const orgId = randomUUID();
  const tenantAId = randomUUID();
  const tenantBId = randomUUID();
  const stagingEnvId = randomUUID();
  const prodEnvId = randomUUID();
  const tenantBEnvId = randomUUID();
  const edgeId = randomUUID();
  const edgeToken = "edge-tok-test-secret";
  const nowIso = clock.nowIso();

  const insertSeed = () => {
    cpDb
      .prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, ?, 'active', ?)`)
      .run(orgId, "Handrail Pilot Org", "us-east-1", nowIso);

    cpDb
      .prepare(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 365, 'active', ?)`
      )
      .run(tenantAId, orgId, nowIso);
    cpDb
      .prepare(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 365, 'active', ?)`
      )
      .run(tenantBId, orgId, nowIso);

    cpDb
      .prepare(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at) VALUES (?, ?, ?, 1, 0, NULL, ?)`
      )
      .run(stagingEnvId, tenantAId, "staging", nowIso);
    cpDb
      .prepare(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at) VALUES (?, ?, ?, 1, 0, NULL, ?)`
      )
      .run(prodEnvId, tenantAId, "production", nowIso);
    cpDb
      .prepare(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at) VALUES (?, ?, ?, 1, 0, NULL, ?)`
      )
      .run(tenantBEnvId, tenantBId, "staging", nowIso);

    const passwordHash = bcrypt.hashSync("correct-horse-battery", 4);
    const insertUser = cpDb.prepare(
      `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`
    );
    insertUser.run(randomUUID(), tenantAId, "reviewer", "reviewer", 1, passwordHash, nowIso);
    insertUser.run(randomUUID(), tenantAId, "reviewer_no_mfa", "reviewer", 0, passwordHash, nowIso);
    insertUser.run(randomUUID(), tenantAId, "policy_admin", "policy_admin", 1, passwordHash, nowIso);
    insertUser.run(randomUUID(), tenantAId, "sec_admin", "security_admin", 1, passwordHash, nowIso);
    insertUser.run(randomUUID(), tenantAId, "auditor", "auditor", 1, passwordHash, nowIso);
    insertUser.run(randomUUID(), tenantAId, "org_owner", "org_owner", 1, passwordHash, nowIso);
    insertUser.run(randomUUID(), tenantBId, "tenant_b_reviewer", "reviewer", 1, passwordHash, nowIso);
  };
  insertSeed();
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/003_production_identity_and_lifecycle.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/004_billing_metering_and_subscriptions.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/005_edge_credentials.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/006_durable_notification_envelopes.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/007_durable_billing_and_seat_caps.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/008_evidence_v2_and_key_lifecycle.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/009_checkpoint_outbox_and_anchors.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/010_durable_restart_recovery.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/011_integrations_registry.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/012_alerts_and_incidents.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/013_developer_role_and_session_revocation.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/014_alert_signals_worker_health_and_tenant_fks.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/015_auth_rate_limits.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/016_org_oidc_providers_and_agent_sod.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/017_agent_run_checkpoint_recovery.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/018_notification_and_recovery_reconcilers.sql"), "utf8"));

  const mainTok = generateAgentToken("ag1");
  const readOnlyTok = generateAgentToken("ag2");
  const expiredTok = generateAgentToken("ag3");
  const wrongAudTok = generateAgentToken("ag4");
  const tenantBTok = generateAgentToken("ag5");

  const agentId = randomUUID();
  const futureExp = "2026-12-26T10:00:00.000Z";
  const pastExp = "2026-12-24T10:00:00.000Z";

  const insertAgent = cpDb.prepare(
    `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  );
  insertAgent.run(
    agentId,
    tenantAId,
    stagingEnvId,
    "support-agent-staging",
    mainTok.keyId,
    mainTok.tokenHash,
    "handrail-api",
    JSON.stringify(["read", "propose", "apply", "action:customer.set_support_tier", "action:customer.bulk_tier_test"]),
    futureExp,
    nowIso
  );
  insertAgent.run(
    randomUUID(),
    tenantAId,
    stagingEnvId,
    "read-only-agent",
    readOnlyTok.keyId,
    readOnlyTok.tokenHash,
    "handrail-api",
    JSON.stringify(["read"]),
    futureExp,
    nowIso
  );
  insertAgent.run(
    randomUUID(),
    tenantAId,
    stagingEnvId,
    "expired-agent",
    expiredTok.keyId,
    expiredTok.tokenHash,
    "handrail-api",
    JSON.stringify(["read", "propose", "apply"]),
    pastExp,
    nowIso
  );
  insertAgent.run(
    randomUUID(),
    tenantAId,
    stagingEnvId,
    "wrong-aud-agent",
    wrongAudTok.keyId,
    wrongAudTok.tokenHash,
    "wrong-service-aud",
    JSON.stringify(["read", "propose", "apply"]),
    futureExp,
    nowIso
  );
  insertAgent.run(
    randomUUID(),
    tenantBId,
    tenantBEnvId,
    "tenant-b-agent",
    tenantBTok.keyId,
    tenantBTok.tokenHash,
    "handrail-api",
    JSON.stringify(["read", "propose", "apply"]),
    futureExp,
    nowIso
  );

  // Register default customer.set_support_tier + bulk test + non-unique selector test actions
  const reg = new ActionRegistry();
  const defaultDef = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
  const bulkDef: ActionDefinition = {
    action: "customer.bulk_tier_test",
    version: 1,
    connection: "crm_primary",
    enabled: true,
    target: { table: "customers", primary_key: ["customer_id"] },
    selectors: [{ name: "support_tier", type: "string", required: true, unique: false }],
    writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
    limits: {
      max_rows: 1,
      allowed_environments: ["staging", "production"],
      production_requires_human_approval: true,
    },
    sensitivity: {
      display_columns: ["customer_id", "support_tier"],
      redact_columns: ["email", "phone", "payment_reference"],
    },
    undo: {
      mode: "conditional_restore_changed_columns",
      require_current_value_equals_applied_value: true,
      default_atomicity: "all_or_nothing",
    },
  };

  const insertDef = cpDb.prepare(
    `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
  );
  insertDef.run(randomUUID(), tenantAId, defaultDef.action, defaultDef.version, canonicalizeJson(defaultDef), defaultDef.limits.max_rows, nowIso);
  insertDef.run(randomUUID(), tenantAId, bulkDef.action, bulkDef.version, canonicalizeJson(bulkDef), bulkDef.limits.max_rows, nowIso);
  insertDef.run(randomUUID(), tenantBId, defaultDef.action, defaultDef.version, canonicalizeJson(defaultDef), defaultDef.limits.max_rows, nowIso);

  const insertPolicy = (tenantId: string, envId: string, envName: string) => {
    const rules: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: `pol-${envName}`,
      version: 1,
      environment: envName,
      valid_until: "2026-12-27T10:00:00.000Z",
      default_decision: "deny",
      rules: [
        {
          action: "customer.set_support_tier",
          allowed_environments: ["staging", "production"],
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
        },
        {
          action: "customer.bulk_tier_test",
          allowed_environments: ["staging", "production"],
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
        },
      ],
    };
    const unsignedRow = {
      id: randomUUID(),
      tenant_id: tenantId,
      environment_id: envId,
      version: 1,
      digest: sha256Hex(rules),
      rules,
      kid,
      valid_until: rules.valid_until,
      published_by: "system-seed",
      published_at: nowIso,
    };
    const sig = signEnvelope(unsignedRow, keyPair.privateKey);
    cpDb
      .prepare(
        `INSERT INTO policy_versions (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        unsignedRow.id,
        tenantId,
        envId,
        1,
        unsignedRow.digest,
        canonicalizeJson(rules),
        sig,
        kid,
        unsignedRow.valid_until,
        "system-seed",
        nowIso
      );
  };
  insertPolicy(tenantAId, stagingEnvId, "staging");
  insertPolicy(tenantAId, prodEnvId, "production");
  insertPolicy(tenantBId, tenantBEnvId, "staging");

  const preimageKeyId = "preimage-k1";
  const preimageKeysById: Record<string, Buffer> = {
    [preimageKeyId]: randomBytes(32),
  };

  let store!: SqliteControlPlaneStore;
  let service!: ControlPlaneService;
  let app!: FastifyInstance;
  let edgeLocalStore!: EdgeLocalStore;
  let edge!: EdgeGateway;

  const bootStack = async (reopenCp = false) => {
    if (reopenCp) {
      cpDb = openControlPlaneSqlite(cpDbPath);
    }
    store = new SqliteControlPlaneStore(cpDb);
    service = new ControlPlaneService(
      store,
      {
        signingKid: kid,
        signingPrivateKeyPem: keyPair.privateKey,
        signingPublicKeyPem: keyPair.publicKey,
        expectedAudience: "handrail-api",
        allowLoopbackWebhooks: false,
        rateLimitMax: options.rateLimitMax ?? 500,
        rateLimitWindowMs: options.rateLimitWindowMs ?? 60_000,
      },
      () => clock.nowDate()
    );
    await service.ensureSigningKeyRegistered();

    app = await buildControlPlaneApp({
      store,
      service,
      cookieSecret: "test-cookie-secret-do-not-use-in-prod",
      csrfSecret: "test-csrf-secret-do-not-use-in-prod",
      now: () => clock.nowMs(),
      edgeTokensByToken: {
        [edgeToken]: { edgeId, tenantId: tenantAId, environmentId: stagingEnvId },
      },
      logger: false,
    });

    edgeLocalStore = new EdgeLocalStore(edgeLocalDbPath);
    edge = new EdgeGateway({
      config: {
        edgeId,
        tenantId: tenantAId,
        environmentId: stagingEnvId,
        environmentName: "staging",
        policyBundleMaxAgeSeconds: 300,
        undoWindowSeconds: 86_400,
        preimageKeyId,
        preimageKeysById,
      },
      client: createInjectEdgeClient(() => app, edgeToken, tenantAId, stagingEnvId),
      adapters: { crm_primary: createSqliteAdapter(targetHandle.db) },
      localStore: edgeLocalStore,
      now: () => clock.nowDate(),
      faultInjector,
    });
    await edge.refreshBundle();
  };

  await bootStack(false);

  return {
    clock,
    faultInjector,
    get app() {
      return app;
    },
    get service() {
      return service;
    },
    get store() {
      return store;
    },
    get cpDb() {
      return cpDb;
    },
    cpDbPath,
    targetHandle,
    get edge() {
      return edge;
    },
    edgeId,
    edgeLocalDbPath,
    tenantAId,
    tenantBId,
    stagingEnvId,
    prodEnvId,
    tenantBEnvId,
    agentToken: mainTok.token,
    agentId,
    readOnlyToken: readOnlyTok.token,
    expiredToken: expiredTok.token,
    wrongAudToken: wrongAudTok.token,
    tenantBToken: tenantBTok.token,
    preimageKeyId,
    preimageKeysById,
    keys: { kid, publicKey: keyPair.publicKey, privateKey: keyPair.privateKey },
    async loginAndCsrf(username: string, password = "correct-horse-battery", tenantId = tenantAId) {
      // The login endpoint itself is CSRF-protected. Obtain a token for the anonymous
      // browser context, submit it with the login request, then mint a fresh token for
      // the authenticated identity before the harness performs any protected writes.
      const anonymousCsrfRes = await app.inject({ method: "GET", url: "/auth/csrf" });
      if (anonymousCsrfRes.statusCode !== 200) {
        throw new Error(`Could not mint anonymous CSRF token: ${anonymousCsrfRes.statusCode}`);
      }
      const anonymousJar = extractCookies(anonymousCsrfRes.headers["set-cookie"]);
      const anonymousCsrf = anonymousCsrfRes.json() as { csrfToken: string };
      const anonymousCookieHeader = Object.entries(anonymousJar)
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");

      const loginRes = await app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { cookie: anonymousCookieHeader, "x-csrf-token": anonymousCsrf.csrfToken },
        payload: { tenant_id: tenantId, username, password },
      });
      if (loginRes.statusCode !== 200) {
        throw new Error(`Login failed for ${username}: ${loginRes.statusCode} ${loginRes.body}`);
      }
      const jar = { ...anonymousJar, ...extractCookies(loginRes.headers["set-cookie"]) };
      const authenticatedCookieHeader = Object.entries(jar)
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
      const csrfRes = await app.inject({
        method: "GET",
        url: "/auth/csrf",
        headers: { cookie: authenticatedCookieHeader },
      });
      if (csrfRes.statusCode !== 200) {
        throw new Error(`Could not mint authenticated CSRF token: ${csrfRes.statusCode}`);
      }
      Object.assign(jar, extractCookies(csrfRes.headers["set-cookie"]));
      const { csrfToken } = csrfRes.json() as { csrfToken: string };
      return {
        cookieHeader: Object.entries(jar)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
        csrfToken,
      };
    },
    execTarget(sql: string, params: unknown[] = []) {
      targetHandle.db.prepare(sql).run(...(params as Array<string | number | bigint | null>));
    },
    queryTarget(sql: string, params: unknown[] = []) {
      return targetHandle.db.prepare(sql).all(...(params as Array<string | number | bigint | null>)) as Array<
        Record<string, unknown>
      >;
    },
    async restartProcesses() {
      await app.close();
      edgeLocalStore.close();
      cpDb.close();
      await bootStack(true);
    },
    async cleanup() {
      await app.close();
      edgeLocalStore.close();
      cpDb.close();
      targetHandle.cleanup();
      for (const base of [cpDbPath, edgeLocalDbPath]) {
        for (const suffix of ["", "-wal", "-shm"]) {
          try {
            const { rmSync } = await import("node:fs");
            rmSync(`${base}${suffix}`, { force: true });
          } catch {
            // ignore
          }
        }
      }
    },
  };
}
