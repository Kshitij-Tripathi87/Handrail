import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../../..");

const { buildControlPlaneApp } = await import(
  new URL("../../../apps/control-plane-api/dist/app.js", import.meta.url).href
);
const {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
} = await import(new URL("../../../packages/action-contracts/dist/index.js", import.meta.url).href);
const { canonicalizeJson } = await import(new URL("../../../packages/contracts/dist/index.js", import.meta.url).href);
const {
  ControlPlaneService,
  generateAgentToken,
  openControlPlaneSqlite,
  SqliteControlPlaneStore,
} = await import(new URL("../../../packages/proposal-domain/dist/index.js", import.meta.url).href);

const db = openControlPlaneSqlite(":memory:");
db.exec(readFileSync(resolve(ROOT, "db/sqlite/001_control_plane.sql"), "utf8"));
db.exec(readFileSync(resolve(ROOT, "db/sqlite/002_backend_scale_and_harness.sql"), "utf8"));
db.exec(readFileSync(resolve(ROOT, "db/sqlite/003_production_identity_and_lifecycle.sql"), "utf8"));
db.exec(readFileSync(resolve(ROOT, "db/sqlite/004_billing_metering_and_subscriptions.sql"), "utf8"));
db.exec(readFileSync(resolve(ROOT, "db/sqlite/005_edge_credentials.sql"), "utf8"));
db.exec(readFileSync(resolve(ROOT, "db/sqlite/006_billing_subscription_price_snapshot.sql"), "utf8"));

const store = new SqliteControlPlaneStore(db);
const kp = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const kid = "py-live-kid-1";
const nowIso = new Date().toISOString();
const expIso = new Date(Date.now() + 86_400_000).toISOString();

const orgId = randomUUID();
const tenantA = randomUUID();
const tenantB = randomUUID();
const envA = randomUUID();
const envB = randomUUID();
const agentA = randomUUID();
const agentB = randomUUID();
const tokA = generateAgentToken("pyA");
const tokB = generateAgentToken("pyB");

db.prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, 'PyOrg', 'us-east-1', 'active', ?)`).run(orgId, nowIso);
for (const [tId, eId, aId, tok, cName] of [
  [tenantA, envA, agentA, tokA, "py-agent-a"],
  [tenantB, envB, agentB, tokB, "py-agent-b"],
]) {
  db.prepare(`INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 30, 'active', ?)`).run(tId, orgId, nowIso);
  db.prepare(`INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at) VALUES (?, ?, 'staging', 1, 0, NULL, ?)`).run(eId, tId, nowIso);
  db.prepare(`INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'handrail-api', ?, ?, NULL, ?)`).run(
    aId,
    tId,
    eId,
    cName,
    tok.keyId,
    tok.tokenHash,
    JSON.stringify(["read", "propose", "apply"]),
    expIso,
    nowIso
  );
  const reg = new ActionRegistry();
  const def = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
  await store.upsertActionDefinition({
    id: randomUUID(),
    tenant_id: tId,
    action_name: def.action,
    version: def.version,
    definition: def,
    max_rows: def.limits.max_rows,
    enabled: true,
    created_at: nowIso,
  });
  const rules = {
    schema_version: 1,
    policy_id: "py-policy",
    version: 1,
    environment: "staging",
    valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(),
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
  const digest = createHash("sha256").update(canonicalizeJson(rules), "utf8").digest("hex");
  const policyId = randomUUID();
  const unsigned = {
    id: policyId,
    tenant_id: tId,
    environment_id: eId,
    version: 1,
    digest,
    rules,
    kid,
    valid_until: rules.valid_until,
    published_by: randomUUID(),
    published_at: nowIso,
  };
  db.prepare(
    `INSERT INTO policy_versions (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    policyId,
    tId,
    eId,
    digest,
    JSON.stringify(rules),
    signEnvelope(unsigned, kp.privateKey),
    kid,
    rules.valid_until,
    unsigned.published_by,
    nowIso
  );
}

const service = new ControlPlaneService(store, {
  signingKid: kid,
  signingPrivateKeyPem: kp.privateKey,
  signingPublicKeyPem: kp.publicKey,
  expectedAudience: "handrail-api",
});
await service.ensureSigningKeyRegistered();

const app = await buildControlPlaneApp({
  store,
  service,
  cookieSecret: randomBytes(32).toString("hex"),
  csrfSecret: randomBytes(32).toString("hex"),
});

const address = await app.listen({ port: 0, host: "127.0.0.1" });
process.stdout.write(
  `${JSON.stringify({ url: address, tenantAToken: tokA.token, tenantBToken: tokB.token })}\n`
);

process.on("SIGTERM", async () => {
  await app.close();
  process.exit(0);
});
