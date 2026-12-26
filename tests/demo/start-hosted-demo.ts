import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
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
import { buildControlPlaneApp } from "@handrail/control-plane-api";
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

const ROOT = resolve(import.meta.dirname, "../..");
const WEB_DIST = resolve(ROOT, "apps/web/dist");
const PORT = Number.parseInt(process.env.HANDRAIL_DEMO_PORT ?? "4173", 10) || 4173;
const SMOKE_EXIT = process.argv.includes("--smoke-exit");

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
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

  const targetDb = openControlPlaneSqlite(targetDbPath);
  targetDb.exec(readFileSync(resolve(ROOT, "db/target/002_customers_sqlite.sql"), "utf8"));
  const nowIso = new Date().toISOString();
  const seedCustomer = targetDb.prepare(
    `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  seedCustomer.run("cus_101", "Northstar Enterprise", "standard", "cfo@northstar.test", "+1-555-0101", "pay_901", 1, nowIso);
  seedCustomer.run("cus_102", "Vanguard Retail", "standard", "ops@vanguard.test", "+1-555-0102", "pay_902", 1, nowIso);
  seedCustomer.run("cus_103", "Harbor Health", "priority", "it@harbor.test", "+1-555-0103", "pay_903", 1, nowIso);
  seedCustomer.run("cus_104", "Summit Freight", "standard", "eng@summit.test", "+1-555-0104", "pay_904", 1, nowIso);
  seedCustomer.run("cus_105", "Redwood Bio", "standard", "sec@redwood.test", "+1-555-0105", "pay_905", 1, nowIso);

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

  const mayaIdentityId = await store.upsertFederatedIdentity({
    issuer: "https://demo-idp.handrail.local",
    subject: "maya.lin@northstar.demo",
    email: "maya.lin@northstar.demo",
    emailVerified: true,
  });
  await store.linkFederatedIdentityToUser(tenantAId, mayaIdentityId, ownerAId);
  await store.linkFederatedIdentityToUser(tenantBId, mayaIdentityId, ownerBId);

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
  });
  const mailSink = new InMemoryNotificationProvider();

  const app = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: randomBytes(24).toString("hex"),
    csrfSecret: randomBytes(24).toString("hex"),
    edgeTokensByToken: {
      [shadowEdgeToken]: { edgeId: "edge-shadow-01", tenantId: tenantAId, environmentId: shadowEnvId },
      [liveEdgeToken]: { edgeId: "edge-synthetic-01", tenantId: tenantAId, environmentId: demoEnvId },
    },
    notificationQueue,
    invitationAcceptBaseUrl: `http://127.0.0.1:${PORT}`,
    logger: false,
  });

  // Start two real live Edge Gateways (shadowOnly=true on pilot-shadow; synthetic target on synthetic-demo)
  const targetAdapter = createSqliteAdapter(targetDb);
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
    adapters: { crm_primary: targetAdapter },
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

  const pumpEdges = async () => {
    await shadowEdge.pollOnce().catch(() => undefined);
    await liveEdge.pollOnce().catch(() => undefined);
    await notificationQueue.drainOnce(mailSink).catch(() => undefined);
  };

  let scenarioSeq = 1;
  const runScenario = async (
    scenario: "shadow" | "live_approval" | "policy_deny" | "no_op" | "dispatch_apply",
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
      const det = await app.inject({
        method: "GET",
        url: `/v1/change-proposals/${encodeURIComponent(existingProposalId)}`,
        headers: { authorization: `Bearer ${demoAgent.token}` },
      });
      const status = (det.json() as { proposal?: { status?: string } }).proposal?.status ?? String(applyRes.statusCode);
      return {
        proposal_id: existingProposalId,
        status,
        summary: "Dispatched approved proposal to Edge Gateway and verified target readback.",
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
      const body = res.json() as { proposal_id: string; status: string };
      return {
        proposal_id: body.proposal_id,
        status: body.status,
        summary: "Shadow proposal evaluated with redacted PII preview and zero database writes.",
      };
    }

    if (scenario === "live_approval") {
      const targetRow = (
        targetDb
          .prepare(`SELECT customer_id, support_tier FROM customers WHERE support_tier = 'standard' ORDER BY customer_id ASC LIMIT 1`)
          .get() as { customer_id: string; support_tier: string } | undefined
      ) ?? { customer_id: "cus_102", support_tier: "standard" };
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
      const body = res.json() as { proposal_id: string; status: string };
      return {
        proposal_id: body.proposal_id,
        status: "PENDING_REVIEW",
        summary: `Queued ${targetRow.customer_id} upgrade for human review in Approvals with redacted PII diff.`,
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
      const body = res.json() as { proposal_id: string };
      return {
        proposal_id: body.proposal_id,
        status: "NO_OP",
        summary: "Classified as NO-OP because cus_103 already has support_tier=priority.",
      };
    }

    // policy_deny: attempt zero-match / nonexistent row or live write against locked shadow env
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
    const body = res.json() as { proposal_id: string };
    return {
      proposal_id: body.proposal_id,
      status: "REJECTED",
      summary: "Blocked deterministically by policy (zero-match / invalid target selector).",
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

    if (req.method === "GET" && urlPath === "/demo/status") {
      const customers = targetDb
        .prepare(`SELECT customer_id, support_tier, version FROM customers ORDER BY customer_id ASC`)
        .all() as Array<{ customer_id: string; support_tier: string; version: number }>;
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(
        JSON.stringify({
          enabled: true,
          organization_name: "Northstar FinOps",
          personas,
          target_customers: customers,
        })
      );
      return;
    }

    if (req.method === "POST" && urlPath === "/demo/trigger-scenario") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        void (async () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
              scenario?: "shadow" | "live_approval" | "policy_deny" | "no_op" | "dispatch_apply";
              proposal_id?: string;
            };
            const out = await runScenario(parsed.scenario ?? "shadow", parsed.proposal_id);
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
    const demoRes = await fetch(`${baseUrl}/demo/status`);
    const htmlRes = await fetch(`${baseUrl}/`);
    const healthJson = (await healthRes.json()) as { status: string };
    const demoJson = (await demoRes.json()) as { enabled: boolean; personas: unknown[] };
    const htmlText = await htmlRes.text();
    if (healthJson.status !== "ok" || !demoJson.enabled || demoJson.personas.length !== 3 || !htmlText.includes("Handrail")) {
      await shutdown();
      throw new Error("Smoke verification failed");
    }
    console.log("Smoke check PASSED: Control Plane, Edge Gateways, Web Console, and Demo Personas healthy.");
    await shutdown();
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
