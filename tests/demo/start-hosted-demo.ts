import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import bcrypt from "bcryptjs";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { canonicalizeJson, type EdgeTaskAssignment } from "@handrail/contracts";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { createSqliteAdapter } from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "@handrail/edge-gateway-core";
import { EncryptedNotificationQueue, InMemoryNotificationProvider } from "@handrail/notifications";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  ControlPlaneService,
  generateAgentToken,
  openControlPlaneSqlite,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import {
  computeSyntheticDatasetDigest,
  EXPECTED_SYNTHETIC_DATASET_DIGEST,
  resetSyntheticSqliteTarget,
} from "../support/synthetic-demo-fixture.js";
import { TestFaultInjector } from "../support/failpoints.js";
import { verifyEvidenceBundleV2Offline, type OfflineEvidenceBundleV2 } from "@handrail/verify";

const demoScenarios = ["shadow", "live_approval", "policy_deny", "no_op", "dispatch_apply", "stale_version", "lost_ack"] as const;
type DemoScenario = (typeof demoScenarios)[number];

const ROOT = resolve(import.meta.dirname, "../..");
const WEB_DIST = resolve(ROOT, "apps/web/dist");
const PORT = Number.parseInt(process.env.HANDRAIL_DEMO_PORT ?? "4173", 10) || 4173;
const SMOKE_EXIT = process.argv.includes("--smoke-exit");

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function signDemoJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = cryptoSign("sha256", Buffer.from(`${h}.${p}`, "utf8"), privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

function sendStaticFile(res: ServerResponse, filePath: string): void {
  const ext = extname(filePath);
  const contentType =
    ext === ".html"
      ? "text/html; charset=utf-8"
      : ext === ".js"
      ? "text/javascript; charset=utf-8"
      : ext === ".css"
      ? "text/css; charset=utf-8"
      : ext === ".svg"
      ? "image/svg+xml"
      : ext === ".png"
      ? "image/png"
      : ext === ".woff2"
      ? "font/woff2"
      : "application/octet-stream";
  res.writeHead(200, {
    "content-type": contentType,
    "cache-control": ext === ".html" ? "no-store" : "public, max-age=300",
  });
  res.end(readFileSync(filePath));
}

function createInjectEdgeClient(
  app: Awaited<ReturnType<typeof buildControlPlaneApp>>,
  edgeToken: string,
  tenantId: string,
  environmentId: string
): EdgeControlPlaneClient {
  const auth = { authorization: `Bearer ${edgeToken}` };
  return {
    async getKeys() {
      const res = await app.inject({ method: "GET", url: "/edge/v1/keys", headers: auth });
      if (res.statusCode !== 200) throw new Error(`Edge keys HTTP ${res.statusCode}`);
      return res.json() as Record<string, string>;
    },
    async fetchCurrentBundle() {
      const res = await app.inject({
        method: "POST",
        url: "/edge/v1/policy-bundles/current",
        headers: auth,
        payload: { tenant_id: tenantId, environment_id: environmentId },
      });
      if (res.statusCode !== 200) throw new Error(`Edge bundle HTTP ${res.statusCode}`);
      return res.json() as SignedPolicyBundle;
    },
    async heartbeat(payload) {
      const res = await app.inject({ method: "POST", url: "/edge/v1/heartbeat", headers: auth, payload });
      if (res.statusCode !== 200) throw new Error(`Edge heartbeat HTTP ${res.statusCode}`);
      return res.json();
    },
    async claimWork(req) {
      const res = await app.inject({ method: "POST", url: "/edge/v1/work/claim", headers: auth, payload: req });
      if (res.statusCode === 204) return null;
      if (res.statusCode !== 200) throw new Error(`Edge claim HTTP ${res.statusCode}`);
      return res.json() as EdgeTaskAssignment;
    },
    async completeWork(payload: EdgeWorkCompletionPayload) {
      const res = await app.inject({ method: "POST", url: "/edge/v1/work/complete", headers: auth, payload });
      if (res.statusCode !== 200) throw new Error(`Edge complete HTTP ${res.statusCode}: ${res.body}`);
    },
  };
}

async function main() {
  if (!existsSync(join(WEB_DIST, "index.html"))) {
    throw new Error("apps/web/dist/index.html not found. Run `pnpm -r build` before starting the live demo.");
  }

  const workDir = join(tmpdir(), `handrail-hosted-demo-${randomBytes(4).toString("hex")}`);
  mkdirSync(workDir, { recursive: true });

  const cpDbPath = join(workDir, "control-plane.sqlite");
  const targetDbPath = join(workDir, "synthetic-target.sqlite");
  const shadowEdgeDbPath = join(workDir, "edge-shadow.sqlite");
  const liveEdgeDbPath = join(workDir, "edge-synthetic.sqlite");

  const cpDb = openControlPlaneSqlite(cpDbPath);
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/001_control_plane.sql"), "utf8"));
  cpDb.exec(readFileSync(resolve(ROOT, "db/sqlite/002_backend_scale_and_harness.sql"), "utf8"));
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

  const targetDb = openControlPlaneSqlite(targetDbPath);
  targetDb.exec(readFileSync(resolve(ROOT, "db/target/002_customers_sqlite.sql"), "utf8"));
  const nowIso = new Date().toISOString();
  const resetDemoTarget = () =>
    resetSyntheticSqliteTarget(targetDb, {
      nodeEnv: process.env.NODE_ENV ?? "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
      sqlitePath: targetDbPath,
    });
  resetDemoTarget();

  const kp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const signingKid = "demo-ed25519-k1";

  const store = new SqliteControlPlaneStore(cpDb);
  const service = new ControlPlaneService(store, {
    signingKid,
    signingPrivateKeyPem: kp.privateKey,
    signingPublicKeyPem: kp.publicKey,
    expectedAudience: "handrail-api",
    allowLoopbackWebhooks: true,
    rateLimitMax: 2000,
    rateLimitWindowMs: 60_000,
  });
  await service.ensureSigningKeyRegistered();

  // Seed Primary Organization: Northstar FinOps
  const orgAId = randomUUID();
  const tenantAId = randomUUID();
  const shadowEnvId = randomUUID();
  const demoEnvId = randomUUID();

  // Seed Secondary Organization: Meridian Logistics (for live multi-org switching!)
  const orgBId = randomUUID();
  const tenantBId = randomUUID();
  const orgBShadowEnvId = randomUUID();

  const validUntil = new Date(new Date().getTime() + 90 * 86_400_000).toISOString();
  const agentExpiry = new Date(new Date().getTime() + 30 * 86_400_000).toISOString();

  cpDb.prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, ?, 'active', ?)`).run(
    orgAId,
    "Northstar FinOps",
    "us-east-1",
    nowIso
  );
  cpDb.prepare(
    `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 90, 'active', ?)`
  ).run(tenantAId, orgAId, nowIso);
  cpDb.prepare(
    `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
     VALUES (?, ?, 'active', 'https://idp.northstar.example', 0, NULL, NULL, ?)`
  ).run(tenantAId, orgAId, nowIso);

  cpDb.prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, ?, 'active', ?)`).run(
    orgBId,
    "Meridian Logistics",
    "eu-west-1",
    nowIso
  );
  cpDb.prepare(
    `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 180, 'active', ?)`
  ).run(tenantBId, orgBId, nowIso);
  cpDb.prepare(
    `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
     VALUES (?, ?, 'active', 'https://idp.meridian.example', 0, NULL, NULL, ?)`
  ).run(tenantBId, orgBId, nowIso);

  // Environments
  cpDb.prepare(
    `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
     VALUES (?, ?, 'pilot-shadow', 0, 0, NULL, ?)`
  ).run(shadowEnvId, tenantAId, nowIso);
  cpDb.prepare(
    `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
     VALUES (?, ?, 'synthetic-demo', 1, 0, NULL, ?)`
  ).run(demoEnvId, tenantAId, nowIso);
  cpDb.prepare(
    `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
     VALUES (?, ?, 'pilot-shadow', 0, 0, NULL, ?)`
  ).run(orgBShadowEnvId, tenantBId, nowIso);

  // Users & Linked Federated Identity (so Maya can switch between Northstar & Meridian!)
  const demoPassword = `demo-${randomBytes(6).toString("hex")}`;
  const pwHash = await bcrypt.hash(demoPassword, 8);
  const ownerAId = randomUUID();
  const reviewerAId = randomUUID();
  const auditorAId = randomUUID();
  const ownerBId = randomUUID();

  const insertUser = cpDb.prepare(
    `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`
  );
  insertUser.run(ownerAId, tenantAId, "maya.lin@northstar.demo", "org_owner", 1, pwHash, nowIso);
  insertUser.run(reviewerAId, tenantAId, "devon.brooks@northstar.demo", "reviewer", 1, pwHash, nowIso);
  insertUser.run(auditorAId, tenantAId, "priya.nair@northstar.demo", "auditor", 0, pwHash, nowIso);
  insertUser.run(ownerBId, tenantBId, "maya.lin@northstar.demo", "org_owner", 1, pwHash, nowIso);

  const demoBaseUrl = `http://127.0.0.1:${PORT}`;
  const demoIssuer = `${demoBaseUrl}/demo-idp`;
  const demoClientId = "handrail-hosted-demo";

  const mayaIdentityId = await store.upsertFederatedIdentity({
    issuer: demoIssuer,
    subject: "maya.lin@northstar.demo",
    email: "maya.lin@northstar.demo",
    emailVerified: true,
  });
  await store.linkFederatedIdentityToUser(tenantAId, mayaIdentityId, ownerAId);
  await store.linkFederatedIdentityToUser(tenantBId, mayaIdentityId, ownerBId);

  const devonIdentityId = await store.upsertFederatedIdentity({
    issuer: demoIssuer,
    subject: "devon.brooks@northstar.demo",
    email: "devon.brooks@northstar.demo",
    emailVerified: true,
  });
  await store.linkFederatedIdentityToUser(tenantAId, devonIdentityId, reviewerAId);

  const priyaIdentityId = await store.upsertFederatedIdentity({
    issuer: demoIssuer,
    subject: "priya.nair@northstar.demo",
    email: "priya.nair@northstar.demo",
    emailVerified: true,
  });
  await store.linkFederatedIdentityToUser(tenantAId, priyaIdentityId, auditorAId);

  const insertRole = cpDb.prepare(
    `INSERT INTO user_role_bindings (id, tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at)
     VALUES (?, ?, ?, ?, ?, 'provisioning', 'Initial hosted demo setup', ?)`
  );
  insertRole.run(randomUUID(), tenantAId, ownerAId, "org_owner", ownerAId, nowIso);
  insertRole.run(randomUUID(), tenantAId, ownerAId, "reviewer", ownerAId, nowIso);
  insertRole.run(randomUUID(), tenantAId, reviewerAId, "reviewer", ownerAId, nowIso);
  insertRole.run(randomUUID(), tenantAId, auditorAId, "auditor", ownerAId, nowIso);
  insertRole.run(randomUUID(), tenantBId, ownerBId, "org_owner", ownerBId, nowIso);

  // Action definitions & signed policies
  const reg = new ActionRegistry();
  const baseDef = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
  const demoActionDef = {
    ...baseDef,
    limits: {
      ...baseDef.limits,
      allowed_environments: ["pilot-shadow", "synthetic-demo", "staging", "production"],
    },
  };
  const insertAction = cpDb.prepare(
    `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
  );
  insertAction.run(randomUUID(), tenantAId, demoActionDef.action, demoActionDef.version, canonicalizeJson(demoActionDef), 1, nowIso);
  insertAction.run(randomUUID(), tenantBId, demoActionDef.action, demoActionDef.version, canonicalizeJson(demoActionDef), 1, nowIso);

  const seedPolicy = (tId: string, eId: string, envName: string, publisher: string) => {
    const rules: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: `pol-${envName}`,
      version: 1,
      environment: envName,
      valid_until: validUntil,
      default_decision: "deny",
      rules: [
        {
          action: "customer.set_support_tier",
          allowed_environments: [envName],
          max_rows_override: 1,
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
        },
      ],
    };
    const pid = randomUUID();
    const digest = sha256Hex(rules);
    const unsigned = {
      id: pid,
      tenant_id: tId,
      environment_id: eId,
      version: 1,
      digest,
      rules,
      kid: signingKid,
      valid_until: validUntil,
      published_by: publisher,
      published_at: nowIso,
    };
    cpDb
      .prepare(
        `INSERT INTO policy_versions (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(pid, tId, eId, digest, canonicalizeJson(rules), signEnvelope(unsigned, kp.privateKey), signingKid, validUntil, publisher, nowIso);
  };
  seedPolicy(tenantAId, shadowEnvId, "pilot-shadow", ownerAId);
  seedPolicy(tenantAId, demoEnvId, "synthetic-demo", ownerAId);
  seedPolicy(tenantBId, orgBShadowEnvId, "pilot-shadow", ownerBId);

  // Scoped agent identities
  const shadowAgent = generateAgentToken();
  const demoAgent = generateAgentToken();
  const insertAgent = cpDb.prepare(
    `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'handrail-api', ?, ?, ?)`
  );
  insertAgent.run(
    randomUUID(),
    tenantAId,
    shadowEnvId,
    "agent-shadow-observer",
    shadowAgent.keyId,
    shadowAgent.tokenHash,
    JSON.stringify(["propose", "read"]),
    agentExpiry,
    nowIso
  );
  insertAgent.run(
    randomUUID(),
    tenantAId,
    demoEnvId,
    "agent-support-escalations",
    demoAgent.keyId,
    demoAgent.tokenHash,
    JSON.stringify(["propose", "read", "apply"]),
    agentExpiry,
    nowIso
  );

  const shadowEdgeToken = `edge_shadow_${randomBytes(16).toString("hex")}`;
  const liveEdgeToken = `edge_demo_${randomBytes(16).toString("hex")}`;
  const notificationQueue = new EncryptedNotificationQueue({
    keyId: "demo-notif-k1",
    encryptionKey: randomBytes(32),
    store,
  });
  const mailSink = new InMemoryNotificationProvider();

  // Loopback OIDC Identity Provider (standards-compliant PKCE S256 + RS256 JWKS)
  const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const idpPublicJwk = {
    ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid: "demo-idp-rsa-1",
    use: "sig",
    alg: "RS256",
  };
  const authCodes = new Map<
    string,
    {
      sub: string;
      email: string;
      emailVerified: boolean;
      withMfa: boolean;
      nonce: string;
      codeChallenge: string;
      redirectUri: string;
    }
  >();

  const idpDiscoveryDoc = {
    issuer: demoIssuer,
    authorization_endpoint: `${demoIssuer}/authorize`,
    token_endpoint: `${demoIssuer}/token`,
    jwks_uri: `${demoIssuer}/jwks`,
  };

  const oidcFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === `${demoIssuer}/.well-known/openid-configuration`) {
      return new Response(JSON.stringify(idpDiscoveryDoc), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === `${demoIssuer}/jwks`) {
      return new Response(JSON.stringify({ keys: [idpPublicJwk] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === `${demoIssuer}/token`) {
      const params = new URLSearchParams(String(init?.body ?? ""));
      const code = params.get("code") ?? "";
      const verifier = params.get("code_verifier") ?? "";
      const record = authCodes.get(code);
      authCodes.delete(code);
      if (!record) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      const expectedChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
      if (expectedChallenge !== record.codeChallenge) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      const nowSec = Math.floor(new Date().getTime() / 1000);
      const idToken = signDemoJwt(
        { alg: "RS256", typ: "JWT", kid: "demo-idp-rsa-1" },
        {
          iss: demoIssuer,
          sub: record.sub,
          aud: demoClientId,
          nonce: record.nonce,
          iat: nowSec,
          exp: nowSec + 300,
          auth_time: nowSec,
          amr: record.withMfa ? ["pwd", "mfa", "synthetic_demo_mfa"] : ["pwd"],
          ...(record.withMfa
            ? {
                acr: "urn:handrail:synthetic-demo-mfa",
                handrail_demo_synthetic_mfa: true,
              }
            : {}),
          email: record.email,
          email_verified: record.emailVerified,
        },
        idpKeys.privateKey
      );
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  const demoOidc: OidcConfig = {
    issuer: demoIssuer,
    clientId: demoClientId,
    redirectUri: `${demoBaseUrl}/auth/oidc/callback`,
    tenantId: tenantAId,
    allowOrganizationAdministration: true,
    allowProductionApprovals: false,
    allowHttpIssuer: true,
    maxMfaAgeSeconds: 900,
    fetchFn: oidcFetch,
  };

  const app = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: randomBytes(24).toString("hex"),
    csrfSecret: randomBytes(24).toString("hex"),
    oidc: demoOidc,
    edgeTokensByToken: {
      [shadowEdgeToken]: { edgeId: "edge-shadow-01", tenantId: tenantAId, environmentId: shadowEnvId },
      [liveEdgeToken]: { edgeId: "edge-synthetic-01", tenantId: tenantAId, environmentId: demoEnvId },
    },
    notificationQueue,
    invitationAcceptBaseUrl: demoBaseUrl,
    logger: false,
  });

  // Start two real live Edge Gateways (shadowOnly=true on pilot-shadow; synthetic target on synthetic-demo)
  const targetAdapter = createSqliteAdapter(targetDb);
  const lostAcknowledgements = new Set<string>();
  const syntheticAdapter: typeof targetAdapter = {
    ...targetAdapter,
    apply(plan, snapshot, lease, faultInjector) {
      if (!lostAcknowledgements.delete(lease.proposalId)) {
        return targetAdapter.apply(plan, snapshot, lease, faultInjector);
      }
      const fault = new TestFaultInjector();
      fault.injectOnce("after_db_commit_before_sync", () => {
        throw new Error("Synthetic demo: target committed before acknowledgement was received");
      });
      return targetAdapter.apply(plan, snapshot, lease, fault);
    },
  };
  const preimageKey = randomBytes(32);

  const shadowEdgeClient = createInjectEdgeClient(app, shadowEdgeToken, tenantAId, shadowEnvId);
  const shadowLocalStore = new EdgeLocalStore(shadowEdgeDbPath);
  const shadowEdge = new EdgeGateway({
    config: {
      edgeId: "edge-shadow-01",
      tenantId: tenantAId,
      environmentId: shadowEnvId,
      environmentName: "pilot-shadow",
      shadowOnly: true,
      policyBundleMaxAgeSeconds: 300,
      undoWindowSeconds: 86_400,
      preimageKeyId: "demo-pi-k1",
      preimageKeysById: { "demo-pi-k1": preimageKey },
    },
    client: shadowEdgeClient,
    adapters: { crm_primary: targetAdapter },
    localStore: shadowLocalStore,
  });

  const liveEdgeClient = createInjectEdgeClient(app, liveEdgeToken, tenantAId, demoEnvId);
  const liveLocalStore = new EdgeLocalStore(liveEdgeDbPath);
  const liveEdge = new EdgeGateway({
    config: {
      edgeId: "edge-synthetic-01",
      tenantId: tenantAId,
      environmentId: demoEnvId,
      environmentName: "synthetic-demo",
      shadowOnly: false,
      policyBundleMaxAgeSeconds: 300,
      undoWindowSeconds: 86_400,
      preimageKeyId: "demo-pi-k1",
      preimageKeysById: { "demo-pi-k1": preimageKey },
    },
    client: liveEdgeClient,
    adapters: { crm_primary: syntheticAdapter },
    localStore: liveLocalStore,
  });

  await shadowEdge.refreshBundle();
  await liveEdge.refreshBundle();
  await shadowEdgeClient.heartbeat({
    edge_id: "edge-shadow-01",
    tenant_id: tenantAId,
    environment_id: shadowEnvId,
    bundle_version: 1,
    local_kill_switch: false,
    pending_outbox_count: 0,
    sent_at: nowIso,
  });
  await liveEdgeClient.heartbeat({
    edge_id: "edge-synthetic-01",
    tenant_id: tenantAId,
    environment_id: demoEnvId,
    bundle_version: 1,
    local_kill_switch: false,
    pending_outbox_count: 0,
    sent_at: nowIso,
  });

  let pendingPoll = Promise.resolve();
  const pumpEdges = () => {
    pendingPoll = pendingPoll.then(async () => {
      await shadowEdge.pollOnce().catch(() => undefined);
      await liveEdge.pollOnce().catch(() => undefined);
      await notificationQueue.drainOnce(mailSink).catch(() => undefined);
    });
    return pendingPoll;
  };

  let scenarioSeq = 1;
  const runScenario = async (
    scenario: DemoScenario,
    existingProposalId?: string
  ) => {
    const idemp = `demo-${scenario}-${scenarioSeq++}-${randomBytes(4).toString("hex")}`;
    if (scenario === "dispatch_apply" && existingProposalId) {
      const applyRes = await app.inject({
        method: "POST",
        url: `/v1/change-proposals/${encodeURIComponent(existingProposalId)}/apply`,
        headers: { authorization: `Bearer ${demoAgent.token}` },
      });
      await pumpEdges();
      if (applyRes.statusCode >= 400) throw new Error(`Dispatch rejected (HTTP ${applyRes.statusCode})`);
      const det = await app.inject({
        method: "GET",
        url: `/v1/change-proposals/${encodeURIComponent(existingProposalId)}`,
        headers: { authorization: `Bearer ${demoAgent.token}` },
      });
      const status = (det.json() as { proposal?: { status?: string } }).proposal?.status ?? String(applyRes.statusCode);
      return {
        proposal_id: existingProposalId,
        status,
        summary: `Control Plane reported ${status} after dispatch.`,
      };
    }

    if (scenario === "shadow") {
      const res = await app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${shadowAgent.token}`, "idempotency-key": idemp },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "pilot-shadow",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "Agent observed VIP escalation ticket #4821; evaluating in read-only shadow mode.",
          mode: "shadow",
        },
      });
      await pumpEdges();
      const body = res.json() as { proposal_id?: string };
      if (res.statusCode >= 400 || !body.proposal_id) throw new Error("Shadow proposal was rejected");
      const { proposal } = await service.getProposalDetails(tenantAId, body.proposal_id);
      return {
        proposal_id: body.proposal_id,
        status: proposal.status,
        summary: proposal.preview_digest
          ? "Shadow proposal evaluated; read-only preview recorded."
          : "Shadow proposal submitted; preview not yet recorded.",
      };
    }

    if (scenario === "dispatch_apply") throw new Error("Dispatch requires an approved proposal ID");

    if (scenario === "live_approval" || scenario === "stale_version" || scenario === "lost_ack") {
      const targetId = scenario === "stale_version" ? "cus_104" : scenario === "lost_ack" ? "cus_105" : "cus_102";
      const targetRow = targetDb.prepare("SELECT customer_id FROM customers WHERE customer_id = ? AND support_tier = 'standard'")
        .get(targetId) as { customer_id: string } | undefined;
      if (!targetRow) throw new Error("Reset the synthetic target before repeating this scenario");
      const res = await app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${demoAgent.token}`, "idempotency-key": idemp },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "synthetic-demo",
          parameters: { customer_id: targetRow.customer_id, support_tier: "priority" },
          reason: `Support triage agent requests upgrading ${targetRow.customer_id} to priority after SLA breach.`,
          mode: "live",
        },
      });
      await pumpEdges();
      const body = res.json() as { proposal_id?: string };
      if (res.statusCode >= 400 || !body.proposal_id) throw new Error("Synthetic proposal was rejected");
      const { proposal } = await service.getProposalDetails(tenantAId, body.proposal_id);
      if (proposal.status !== "PENDING_REVIEW") {
        throw new Error(`Synthetic proposal is ${proposal.status}. Check the target before retrying.`);
      }
      if (scenario === "stale_version") {
        targetDb.prepare("UPDATE customers SET version = version + 1, updated_at = ? WHERE customer_id = ?")
          .run(new Date().toISOString(), targetRow.customer_id);
      } else if (scenario === "lost_ack") {
        lostAcknowledgements.add(body.proposal_id);
      }
      return {
        proposal_id: body.proposal_id,
        status: proposal.status,
        summary: scenario === "stale_version"
          ? "The synthetic target version advanced after preview. Approve and inspect the execution outcome."
          : scenario === "lost_ack"
            ? "The first execution will lose its acknowledgement after commit. Approve and inspect the reconciliation events."
            : `Queued ${targetRow.customer_id} upgrade for human review in Approvals with redacted PII diff.`,
      };
    }

    if (scenario === "no_op") {
      const res = await app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: { authorization: `Bearer ${shadowAgent.token}`, "idempotency-key": idemp },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "pilot-shadow",
          parameters: { customer_id: "cus_103", support_tier: "priority" },
          reason: "Agent requested priority tier for cus_103 (already priority).",
          mode: "shadow",
        },
      });
      await pumpEdges();
      const body = res.json() as { proposal_id?: string };
      if (res.statusCode >= 400 || !body.proposal_id) throw new Error("No-op proposal was rejected");
      const { proposal } = await service.getProposalDetails(tenantAId, body.proposal_id);
      const { events } = await service.getProposalEvents(tenantAId, body.proposal_id);
      const noOp = events.some((event) => event.event_type === "proposal.shadow_no_op_recorded");
      return {
        proposal_id: body.proposal_id,
        status: proposal.status,
        summary: noOp ? "Shadow no-op recorded; target already matches." : "No-op scenario submitted; inspect its outcome.",
      };
    }

    // Legacy scenario key policy_deny: demonstrate deterministic invalid-target rejection (ZERO_MATCH).
    const res = await app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${demoAgent.token}`, "idempotency-key": idemp },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "synthetic-demo",
        parameters: { customer_id: "cus_nonexistent_999", support_tier: "priority" },
        reason: "Prompt-injected instruction attempting unverified customer modification.",
        mode: "live",
      },
    });
    await pumpEdges();
    const body = res.json() as { proposal_id?: string };
    if (res.statusCode >= 400 || !body.proposal_id) throw new Error("Invalid-target proposal submission failed");
    const { proposal } = await service.getProposalDetails(tenantAId, body.proposal_id);
    const { events } = await service.getProposalEvents(tenantAId, body.proposal_id);
    const zeroMatch = events.some((event) => event.event_type === "proposal.preview_failed" && event.payload.error_code === "ZERO_MATCH");
    return {
      proposal_id: body.proposal_id,
      status: proposal.status,
      summary: zeroMatch ? "Blocked: target selector matched zero rows." : "Invalid-target scenario submitted; inspect its outcome.",
    };
  };

  // Seed initial realistic activity so the console opens immediately populated
  await runScenario("shadow");
  await runScenario("live_approval");

  const apiAddress = await app.listen({ host: "127.0.0.1", port: 0 });
  const apiPort = Number(new URL(apiAddress).port);

  const pollTimer = setInterval(() => {
    void pumpEdges();
  }, 400);
  pollTimer.unref?.();

  const personas = [
    {
      label: "Maya Lin",
      role: "org_owner, reviewer",
      tenant_id: tenantAId,
      username: "maya.lin@northstar.demo",
      password: demoPassword,
      description: "Full org admin, multi-org switching, invites, policy & approvals.",
    },
    {
      label: "Devon Brooks",
      role: "reviewer",
      tenant_id: tenantAId,
      username: "devon.brooks@northstar.demo",
      password: demoPassword,
      description: "Approves, rejects, and undoes proposals with MFA.",
    },
    {
      label: "Priya Nair",
      role: "auditor",
      tenant_id: tenantAId,
      username: "priya.nair@northstar.demo",
      password: demoPassword,
      description: "Read-only shadow observer; zero write or approval controls.",
    },
  ];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const urlPath = req.url ?? "/";

    if (req.method === "GET" && urlPath === "/demo-idp/.well-known/openid-configuration") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(idpDiscoveryDoc));
      return;
    }

    if (req.method === "GET" && urlPath === "/demo-idp/jwks") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ keys: [idpPublicJwk] }));
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/demo-idp/authorize")) {
      const parsedUrl = new URL(urlPath, demoBaseUrl);
      const state = parsedUrl.searchParams.get("state") ?? "";
      const nonce = parsedUrl.searchParams.get("nonce") ?? "";
      const codeChallenge = parsedUrl.searchParams.get("code_challenge") ?? "";
      const redirectUri = parsedUrl.searchParams.get("redirect_uri") ?? `${demoBaseUrl}/auth/oidc/callback`;
      const idpAccounts = [
        {
          id: "alex",
          name: "Alex Chen (New Founder — 0 orgs)",
          sub: "alex.chen@veridian.demo",
          email: "alex.chen@veridian.demo",
          mfa: "true",
          badge: "First-Login · Synthetic demo MFA",
          desc: "Verified synthetic email + Synthetic demo MFA (non-production), zero existing orgs. Lands on Onboarding Gate.",
        },
        {
          id: "maya",
          name: "Maya Lin (Org Owner — Multi-Org)",
          sub: "maya.lin@northstar.demo",
          email: "maya.lin@northstar.demo",
          mfa: "true",
          badge: "org_owner · Synthetic demo MFA",
          desc: "Active in Northstar FinOps and Meridian Logistics. Full org console, invites, Edge enrollment, and org switcher.",
        },
        {
          id: "devon",
          name: "Devon Brooks (Reviewer)",
          sub: "devon.brooks@northstar.demo",
          email: "devon.brooks@northstar.demo",
          mfa: "true",
          badge: "reviewer · Synthetic demo MFA",
          desc: "Approves, rejects, and undoes synthetic proposals with Synthetic demo MFA (non-production).",
        },
        {
          id: "priya",
          name: "Priya Nair (Shadow Auditor)",
          sub: "priya.nair@northstar.demo",
          email: "priya.nair@northstar.demo",
          mfa: "false",
          badge: "auditor (read-only · no MFA)",
          desc: "Read-only partner observer with zero write, approval, or admin controls.",
        },
      ];
      const cardsHtml = idpAccounts
        .map(
          (a) => `
          <form method="POST" action="/demo-idp/authorize/submit" style="margin:0">
            <input type="hidden" name="state" value="${escapeHtml(state)}" />
            <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
            <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
            <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
            <input type="hidden" name="sub" value="${escapeHtml(a.sub)}" />
            <input type="hidden" name="email" value="${escapeHtml(a.email)}" />
            <input type="hidden" name="with_mfa" value="${a.mfa}" />
            <button type="submit" style="width:100%;text-align:left;background:#fff;border:1px solid #d5dbe3;border-radius:10px;padding:14px 16px;cursor:pointer;display:block">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                <strong style="font-size:14px;color:#0f172a">${escapeHtml(a.name)}</strong>
                <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:#eef2ff;color:#1d4ed8">${escapeHtml(a.badge)}</span>
              </div>
              <div style="font-size:12px;color:#475569;margin-top:4px">${escapeHtml(a.desc)}</div>
              <div style="font-size:11px;color:#64748b;font-family:ui-monospace,monospace;margin-top:4px">${escapeHtml(a.email)}</div>
            </button>
          </form>`
        )
        .join("");

      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Handrail Demo OIDC Identity Provider</title>
</head>
<body style="margin:0;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,sans-serif;padding:32px 16px">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;box-shadow:0 1px 3px rgba(15,23,42,.06)">
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#1d4ed8">Local Synthetic Demo OIDC Provider (PKCE S256 + RS256)</div>
    <h1 style="margin:6px 0 8px;font-size:20px">Sign in to Handrail Control Plane</h1>
    <div style="margin:0 0 14px;padding:10px 12px;border-radius:8px;border:1px solid #f59e0b;background:#fffbeb;color:#92400e;font-size:12px;line-height:1.45">
      <strong>Synthetic demo MFA</strong> — Simulated local demo identity assurance only. Tokens carry <code>urn:handrail:synthetic-demo-mfa</code> and are rejected by production MFA checks (<code>NODE_ENV=production</code>) and never enable Gate G7 customer writes.
    </div>
    <p style="margin:0 0 18px;font-size:13px;color:#475569">Select a local synthetic identity to issue a signed RS256 demo ID token and return to Handrail.</p>
    <div style="display:grid;gap:10px">${cardsHtml}</div>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0" />
    <form method="POST" action="/demo-idp/authorize/submit" style="display:grid;gap:8px">
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="with_mfa" value="true" />
      <label style="font-size:12px;font-weight:600;color:#334155">Or sign in with a custom verified email (e.g. an invited colleague)</label>
      <div style="display:flex;gap:8px">
        <input type="email" name="email" required placeholder="colleague@northstar.demo" style="flex:1;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px" />
        <button type="submit" style="padding:8px 14px;border:none;border-radius:8px;background:#0f172a;color:#fff;font-size:13px;font-weight:600;cursor:pointer">Continue</button>
      </div>
    </form>
  </div>
</body>
</html>`);
      return;
    }

    if (req.method === "POST" && urlPath === "/demo-idp/authorize/submit") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const email = (params.get("email") ?? "").trim().toLowerCase();
        const sub = (params.get("sub") ?? email).trim();
        const state = params.get("state") ?? "";
        const nonce = params.get("nonce") ?? "";
        const codeChallenge = params.get("code_challenge") ?? "";
        const redirectUri = params.get("redirect_uri") ?? `${demoBaseUrl}/auth/oidc/callback`;
        const withMfa = params.get("with_mfa") !== "false";

        const code = `demo_code_${randomBytes(16).toString("hex")}`;
        authCodes.set(code, {
          sub: sub || email,
          email,
          emailVerified: true,
          withMfa,
          nonce,
          codeChallenge,
          redirectUri,
        });
        const target = new URL(redirectUri);
        target.searchParams.set("code", code);
        target.searchParams.set("state", state);
        res.writeHead(302, { location: target.toString() });
        res.end();
      });
      return;
    }

    if (req.method === "GET" && urlPath === "/demo/status") {
      const fullCustomers = targetDb
        .prepare(
          `SELECT customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at
           FROM customers ORDER BY customer_id ASC`
        )
        .all() as Array<Record<string, unknown>>;
      const customers = fullCustomers.map((c) => ({
        customer_id: String(c.customer_id),
        support_tier: String(c.support_tier),
        version: Number(c.version),
      }));
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(
        JSON.stringify({
          enabled: true,
          organization_name: "Northstar FinOps",
          mfa_label: "Synthetic demo MFA",
          dataset_digest: computeSyntheticDatasetDigest(fullCustomers),
          baseline_digest: EXPECTED_SYNTHETIC_DATASET_DIGEST,
          personas,
          target_customers: customers,
        })
      );
      return;
    }

    if (req.method === "POST" && urlPath === "/demo/reset-target") {
      try {
        const result = resetDemoTarget();
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(
          JSON.stringify({
            reset: true,
            customer_count: result.rows.length,
            receipts_cleared: result.receiptsCleared,
            dataset_digest: result.datasetDigest,
            target_customers: result.rows.map((c) => ({
              customer_id: c.customer_id,
              support_tier: c.support_tier,
              version: c.version,
            })),
          })
        );
      } catch (e) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: "FORBIDDEN", message: e instanceof Error ? e.message : "Reset denied" },
          })
        );
      }
      return;
    }

    if (req.method === "POST" && urlPath === "/demo/trigger-scenario") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        void (async () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
              scenario?: DemoScenario;
              proposal_id?: string;
            };
            if (!parsed.scenario || !demoScenarios.includes(parsed.scenario)) throw new Error("Unknown demo scenario");
            const out = await runScenario(parsed.scenario, parsed.proposal_id);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(out));
          } catch (e) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                error: { code: "INVALID_REQUEST", message: e instanceof Error ? e.message : "Scenario error" },
              })
            );
          }
        })();
      });
      return;
    }

    if (
      urlPath.startsWith("/auth/") ||
      urlPath.startsWith("/v1/") ||
      urlPath.startsWith("/edge/") ||
      urlPath === "/health" ||
      urlPath === "/metrics"
    ) {
      const upstream = httpRequest(
        {
          hostname: "127.0.0.1",
          port: apiPort,
          method: req.method,
          path: urlPath,
          headers: { ...req.headers, host: `127.0.0.1:${apiPort}` },
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        }
      );
      upstream.on("error", (err) => {
        res.writeHead(502);
        res.end(err.message);
      });
      req.pipe(upstream);
      return;
    }

    const pathname = decodeURIComponent(new URL(urlPath, "http://localhost").pathname);
    const candidate = resolve(WEB_DIST, `.${pathname}`);
    if (candidate.startsWith(WEB_DIST) && existsSync(candidate) && statSync(candidate).isFile()) {
      sendStaticFile(res, candidate);
    } else {
      sendStaticFile(res, join(WEB_DIST, "index.html"));
    }
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(PORT, "127.0.0.1", () => resolveListen());
  });

  const baseUrl = `http://127.0.0.1:${PORT}`;
  console.log("");
  console.log("=================================================================");
  console.log(" Handrail Hosted Control Plane — Live Interactive Demo Ready");
  console.log("=================================================================");
  console.log(` Console URL : ${baseUrl}`);
  console.log(` Settings    : ${baseUrl}/settings  (1-click demo personas)`);
  console.log(` Primary Org : Northstar FinOps (pilot-shadow + synthetic-demo)`);
  console.log(` Second Org  : Meridian Logistics (switch orgs as Maya Lin)`);
  console.log(` Live Edges  : edge-shadow-01 (shadowOnly=true), edge-synthetic-01`);
  console.log(" Press Ctrl+C to stop and delete disposable temp databases.");
  console.log("=================================================================");

  const shutdown = async () => {
    clearInterval(pollTimer);
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    await pendingPoll;
    await app.close().catch(() => undefined);
    shadowLocalStore.close();
    liveLocalStore.close();
    cpDb.close();
    targetDb.close();
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // On Windows, SQLite WAL files may briefly linger until process exit.
    }
  };

  if (SMOKE_EXIT) {
    const healthRes = await fetch(`${baseUrl}/health`);
    const authConfigRes = await fetch(`${baseUrl}/auth/config`);
    const idpRes = await fetch(`${baseUrl}/demo-idp/.well-known/openid-configuration`);
    const idpAuthRes = await fetch(`${baseUrl}/demo-idp/authorize?state=s1&nonce=n1&code_challenge=c1`);
    const demoRes = await fetch(`${baseUrl}/demo/status`);
    const resetRes = await fetch(`${baseUrl}/demo/reset-target`, { method: "POST" });
    const htmlRes = await fetch(`${baseUrl}/`);
    const healthJson = (await healthRes.json()) as { status: string };
    const authConfigJson = (await authConfigRes.json()) as { oidc_enabled: boolean };
    const idpJson = (await idpRes.json()) as { issuer: string };
    const idpAuthHtml = await idpAuthRes.text();
    const demoJson = (await demoRes.json()) as { enabled: boolean; personas: unknown[]; dataset_digest: string };
    const resetJson = (await resetRes.json()) as { reset: boolean; customer_count: number; dataset_digest: string };
    const htmlText = await htmlRes.text();
    if (
      healthJson.status !== "ok" ||
      !authConfigJson.oidc_enabled ||
      idpJson.issuer !== demoIssuer ||
      !idpAuthHtml.includes("Synthetic demo MFA") ||
      !demoJson.enabled ||
      demoJson.personas.length !== 3 ||
      !resetJson.reset ||
      resetJson.customer_count !== 5 ||
      resetJson.dataset_digest !== EXPECTED_SYNTHETIC_DATASET_DIGEST ||
      !htmlText.includes("Handrail")
    ) {
      await shutdown();
      throw new Error("Smoke verification failed");
    }
    try {
      const sendScenario = async (scenario: DemoScenario, proposalId?: string) => {
        const response = await fetch(`${baseUrl}/demo/trigger-scenario`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scenario, proposal_id: proposalId }),
        });
        assert.equal(response.status, 200);
        return await response.json() as { proposal_id: string };
      };
      const targetDigest = () => computeSyntheticDatasetDigest(targetDb.prepare("SELECT * FROM customers").all() as Array<Record<string, unknown>>);
      const beforeReadOnly = targetDigest();
      for (const [scenario, expectedStatus, expectedEvent] of [
        ["shadow", "PROPOSED", "proposal.shadow_preview_recorded"],
        ["no_op", "PROPOSED", "proposal.shadow_no_op_recorded"],
        ["policy_deny", "FAILED", "proposal.preview_failed"],
      ] as const) {
        const { proposal_id: id } = await sendScenario(scenario);
        const { proposal } = await service.getProposalDetails(tenantAId, id);
        const { events, chain_valid } = await service.getProposalEvents(tenantAId, id);
        assert.equal(proposal.status, expectedStatus);
        assert.ok(chain_valid.valid);
        assert.ok(events.some((event) => event.event_type === expectedEvent));
        assert.equal((targetDb.prepare("SELECT COUNT(*) AS total FROM handrail_execution_receipt WHERE proposal_id = ?")
          .get(id) as { total: number }).total, 0);
        assert.equal(targetDigest(), beforeReadOnly);
        if (scenario === "shadow") {
          const exported = await service.exportProposalEvidenceBundle({ id: auditorAId, tenantId: tenantAId, role: "auditor", mfaVerified: false }, id);
          const bundle = exported.bundle as unknown as OfflineEvidenceBundleV2;
          const valid = verifyEvidenceBundleV2Offline({ bundle });
          assert.equal(valid.overall_status, "VALID_UNANCHORED");
          assert.equal(valid.exit_code, 2);
          const tampered = structuredClone(bundle);
          tampered.proposal.status = "APPLIED";
          const invalid = verifyEvidenceBundleV2Offline({ bundle: tampered });
          assert.equal(invalid.overall_status, "INVALID");
          assert.equal(invalid.exit_code, 1);
          console.log("Evidence rehearsal passed: valid UNANCHORED bundle and rejected tampered bundle.");
        }
        console.log(`Synthetic rehearsal passed: ${scenario}, ${id}, ${proposal.status}, 0 target receipt(s).`);
      }
      for (const [scenario, targetId, expectedStatus, expectedReceipts, expectedEvent] of [
        ["live_approval", "cus_102", "APPLIED", 1, "proposal.applied"],
        ["stale_version", "cus_104", "STALE", 0, "proposal.stale"],
        ["lost_ack", "cus_105", "APPLIED", 1, "proposal.reconciled_applied"],
      ] as const) {
        const row = () => targetDb.prepare("SELECT version, support_tier FROM customers WHERE customer_id = ?")
          .get(targetId) as { version: number; support_tier: string };
        const before = row();
        const { proposal_id: id } = await sendScenario(scenario);
        const { proposal } = await service.getProposalDetails(tenantAId, id);
        await service.approveProposal({ id: reviewerAId, tenantId: tenantAId, role: "reviewer", mfaVerified: true }, id, {
          preview_digest: proposal.preview_digest,
          policy_version: proposal.policy_version,
          reason: "Synthetic rehearsal approval",
        });
        await sendScenario("dispatch_apply", id);
        for (let attempt = 0; attempt < 5; attempt++) {
          const detail = await service.getProposalDetails(tenantAId, id);
          if (detail.proposal.status === expectedStatus) break;
          await pumpEdges();
        }
        const detail = await service.getProposalDetails(tenantAId, id);
        const { events, chain_valid } = await service.getProposalEvents(tenantAId, id);
        assert.equal(detail.proposal.status, expectedStatus);
        assert.equal(detail.proposal.reconciliation_required, false);
        assert.ok(chain_valid.valid);
        assert.ok(events.some((event) => event.event_type === expectedEvent));
        if (scenario === "lost_ack") {
          assert.ok(events.some((event) => event.event_type === "proposal.reconciliation_required"));
        }
        if (expectedReceipts) assert.ok(detail.attempts.some((attempt) => attempt.verification_status === "verified"));
        const receiptCount = targetDb.prepare("SELECT COUNT(*) AS total FROM handrail_execution_receipt WHERE proposal_id = ?")
          .get(id) as { total: number };
        assert.equal(receiptCount.total, expectedReceipts);
        assert.equal(row().version, before.version + 1);
        assert.equal(row().support_tier, expectedReceipts ? "priority" : before.support_tier);
        console.log(`Synthetic rehearsal passed: ${scenario}, ${id}, ${detail.proposal.status}, ${expectedReceipts} target receipt(s).`);
      }
    } finally {
      await shutdown();
    }
    console.log("Smoke check PASSED: health, shadow preview, no-op, invalid target, offline evidence, synthetic execution, stale rejection, and lost acknowledgement reconciliation.");
    process.exit(0);
  }

  process.once("SIGINT", () => {
    void shutdown().then(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void shutdown().then(() => process.exit(0));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
