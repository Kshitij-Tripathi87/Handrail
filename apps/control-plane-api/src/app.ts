import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import csrf from "@fastify/csrf-protection";
import helmet from "@fastify/helmet";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import {
  HandrailError,
  ProposalState,
  type RbacRole,
} from "@handrail/contracts";
import type { EdgeWorkCompletionPayload } from "@handrail/edge-gateway-core";
import { HandrailTelemetry } from "@handrail/observability";
import {
  ControlPlaneService,
  type AuthenticatedAgent,
  type AuthenticatedHuman,
  type ControlPlaneStore,
} from "@handrail/proposal-domain";
import { createPkceTransaction, OidcClient, type OidcConfig, type OidcPkceTransaction } from "./oidc.js";

interface HumanSession {
  userId?: string;
  tenantId?: string;
  role?: RbacRole;
  mfaVerified?: boolean;
  mfaVerifiedViaIdp?: boolean;
  authMethod?: "local_dev" | "oidc";
  subject?: string;
  issuedAtMs?: number;
  expiresAtMs?: number;
}

declare module "fastify" {
  interface FastifyRequest {
    cpAgent?: AuthenticatedAgent;
    cpHuman?: AuthenticatedHuman;
    cpEdge?: { edgeId: string; tenantId: string; environmentId: string };
    cpSession: HumanSession;
  }
}

export interface ControlPlaneAppOptions {
  store: ControlPlaneStore;
  service: ControlPlaneService;
  cookieSecret: string;
  csrfSecret: string;
  edgeTokensByToken?: Record<string, { edgeId: string; tenantId: string; environmentId: string }>;
  oidc?: OidcConfig;
  telemetry?: HandrailTelemetry;
  bodyLimitBytes?: number;
  logger?: boolean;
}

export async function buildControlPlaneApp(opts: ControlPlaneAppOptions): Promise<FastifyInstance> {
  const telemetry = opts.telemetry ?? new HandrailTelemetry();
  const oidcClient = opts.oidc ? new OidcClient(opts.oidc) : null;
  const app = Fastify({
    bodyLimit: opts.bodyLimitBytes ?? 65_536,
    logger: opts.logger
      ? {
          redact: ["req.headers.authorization", "req.headers.cookie"],
        }
      : false,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null,
      },
    },
  });
  await app.register(cookie, { secret: opts.cookieSecret });
  await app.register(csrf, {
    sessionPlugin: "@fastify/cookie",
    getToken: (req) =>
      (req.headers["x-csrf-token"] as string | undefined) ??
      ((req.body as Record<string, unknown> | undefined)?.["_csrf"] as string | undefined),
  });

  app.setErrorHandler((err, req, reply) => {
    const requestId = req.id ?? randomUUID();
    if (err instanceof HandrailError) {
      return reply.code(err.httpStatus).send(err.toResponseBody(requestId));
    }
    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    if (fastifyErr.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      const he = new HandrailError("INVALID_REQUEST", "Request body exceeds maximum allowed size");
      return reply.code(400).send(he.toResponseBody(requestId));
    }
    if (fastifyErr.statusCode === 403) {
      const he = new HandrailError("FORBIDDEN", fastifyErr.message ?? "Forbidden");
      return reply.code(403).send(he.toResponseBody(requestId));
    }
    const he = new HandrailError("INTERNAL_ERROR", "Internal error");
    return reply.code(500).send(he.toResponseBody(requestId));
  });

  app.addHook("onRequest", async (req) => {
    const raw = req.cookies?.["handrail_cp_session"];
    let parsed: HumanSession = {};
    if (raw) {
      const unsigned = req.unsignCookie(raw);
      if (unsigned.valid && unsigned.value) {
        try {
          parsed = JSON.parse(unsigned.value) as HumanSession;
        } catch {
          parsed = {};
        }
      }
    }
    req.cpSession = parsed;
  });

  async function requireAgent(req: FastifyRequest, scope: string): Promise<AuthenticatedAgent> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new HandrailError("UNAUTHENTICATED", "Missing Bearer token");
    }
    const token = header.slice(7);
    const agent = await opts.service.authenticateAgentToken(token, scope);
    req.cpAgent = agent;
    return agent;
  }

  async function requireHuman(
    req: FastifyRequest,
    options: { requireWriteAuthority?: boolean } = {}
  ): Promise<AuthenticatedHuman> {
    const isProd = process.env.NODE_ENV === "production";
    const sess = req.cpSession;
    if (!sess?.userId || !sess.tenantId) {
      throw new HandrailError("UNAUTHENTICATED", "No authenticated human session");
    }
    if (
      !Number.isSafeInteger(sess.issuedAtMs) ||
      !Number.isSafeInteger(sess.expiresAtMs) ||
      Date.now() >= (sess.expiresAtMs ?? 0) ||
      (sess.issuedAtMs ?? Number.MAX_SAFE_INTEGER) > Date.now() + 60_000
    ) {
      throw new HandrailError("UNAUTHENTICATED", "Human session is expired or invalid");
    }

    if (isProd) {
      // Production requires federated OIDC identity; local password cookies are never accepted.
      if (sess.authMethod !== "oidc" || !oidcClient) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Production human access requires federated OIDC authentication"
        );
      }
      if (options.requireWriteAuthority) {
        if (!opts.oidc?.allowProductionApprovals || !sess.mfaVerifiedViaIdp) {
          throw new HandrailError(
            "POLICY_UNAVAILABLE",
            "Production write/approval actions are disabled in shadow-only pilot mode until verified IdP MFA and Gate G7 launch approval"
          );
        }
      }
      const existingUser = await opts.store.getUserBySubject(sess.tenantId, sess.subject ?? sess.userId);
      if (existingUser && existingUser.status !== "active") {
        throw new HandrailError("UNAUTHENTICATED", "Federated user account has been revoked");
      }
      const resolvedRole: RbacRole = opts.oidc?.allowProductionApprovals && existingUser
        ? (existingUser.role as RbacRole)
        : "auditor";
      const human: AuthenticatedHuman = {
        id: existingUser?.id ?? sess.userId,
        tenantId: sess.tenantId,
        role: resolvedRole,
        mfaVerified: Boolean(sess.mfaVerifiedViaIdp),
      };
      req.cpHuman = human;
      return human;
    }

    if (sess.authMethod === "oidc") {
      const existingUser = await opts.store.getUserBySubject(sess.tenantId, sess.subject ?? sess.userId);
      if (existingUser && existingUser.status !== "active") {
        throw new HandrailError("UNAUTHENTICATED", "Federated user account has been revoked");
      }
      const human: AuthenticatedHuman = {
        id: existingUser?.id ?? sess.userId,
        tenantId: sess.tenantId,
        role: (sess.role ?? "auditor") as RbacRole,
        mfaVerified: Boolean(sess.mfaVerifiedViaIdp),
      };
      req.cpHuman = human;
      return human;
    }

    const user = await opts.store.getUserById(sess.tenantId, sess.userId);
    if (!user || user.status !== "active") {
      throw new HandrailError("UNAUTHENTICATED", "User account inactive or revoked");
    }
    const human: AuthenticatedHuman = {
      id: user.id,
      tenantId: user.tenant_id,
      role: user.role as RbacRole,
      mfaVerified: user.mfa_verified,
    };
    req.cpHuman = human;
    return human;
  }

  async function requireEdge(req: FastifyRequest) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new HandrailError("UNAUTHENTICATED", "Missing edge Bearer token");
    }
    const token = header.slice(7);
    const edge = opts.edgeTokensByToken?.[token];
    if (!edge) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid edge token");
    }
    req.cpEdge = edge;
    return edge;
  }

  // ---------------------------------------------------------------------------
  // Health & Auth
  // ---------------------------------------------------------------------------
  app.get("/health", async () => {
    return { status: "ok", plane: "control-plane" };
  });

  app.get("/metrics", async (_req, reply) => {
    return reply.type("text/plain; version=0.0.4").send(telemetry.toPrometheusText());
  });

  app.get("/auth/config", async () => {
    const isProd = process.env.NODE_ENV === "production";
    return {
      oidc_enabled: Boolean(oidcClient),
      local_login_enabled: !isProd,
      production_mode: isProd,
      production_approvals_enabled: Boolean(opts.oidc?.allowProductionApprovals),
    };
  });

  app.get("/auth/oidc/start", async (_req, reply) => {
    if (!oidcClient) {
      throw new HandrailError("POLICY_UNAVAILABLE", "OIDC identity provider is not configured");
    }
    const tx = createPkceTransaction(Date.now());
    const authUrl = await oidcClient.buildAuthorizationUrl(tx);
    reply.setCookie("handrail_oidc_tx", JSON.stringify(tx), {
      path: "/auth/oidc",
      httpOnly: true,
      signed: true,
      sameSite: "lax",
      maxAge: 10 * 60,
      secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
    });
    return reply.redirect(authUrl);
  });

  app.get("/auth/oidc/callback", async (req, reply) => {
    if (!oidcClient) {
      throw new HandrailError("POLICY_UNAVAILABLE", "OIDC identity provider is not configured");
    }
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    reply.clearCookie("handrail_oidc_tx", { path: "/auth/oidc" });

    if (q.error) {
      throw new HandrailError("UNAUTHENTICATED", `OIDC provider error: ${q.error}`);
    }
    if (!q.code || !q.state) {
      throw new HandrailError("INVALID_REQUEST", "OIDC callback requires code and state parameters");
    }

    const rawTx = req.cookies?.["handrail_oidc_tx"];
    if (!rawTx) {
      throw new HandrailError("UNAUTHENTICATED", "Missing OIDC PKCE transaction cookie");
    }
    const unsignedTx = req.unsignCookie(rawTx);
    if (!unsignedTx.valid || !unsignedTx.value) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid OIDC PKCE transaction signature");
    }

    let tx: OidcPkceTransaction;
    try {
      tx = JSON.parse(unsignedTx.value) as OidcPkceTransaction;
    } catch {
      throw new HandrailError("UNAUTHENTICATED", "Malformed OIDC PKCE transaction cookie");
    }

    if (Date.now() >= tx.expiresAtMs || tx.state !== q.state) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC state mismatch or expired login transaction");
    }

    const { idToken } = await oidcClient.exchangeAuthorizationCode(q.code, tx.codeVerifier);
    const principal = await oidcClient.verifyIdToken(idToken, tx.nonce);

    const existingUser = await opts.store.getUserBySubject(principal.tenantId, principal.sub);
    if (existingUser && existingUser.status !== "active") {
      throw new HandrailError("UNAUTHENTICATED", "User account inactive or revoked");
    }

    const issuedAtMs = Date.now();
    const sessionPayload: HumanSession = {
      userId: existingUser?.id ?? principal.sub,
      tenantId: principal.tenantId,
      role: principal.role,
      mfaVerified: principal.mfaVerifiedViaIdp,
      mfaVerifiedViaIdp: principal.mfaVerifiedViaIdp,
      authMethod: "oidc",
      subject: principal.sub,
      issuedAtMs,
      expiresAtMs: issuedAtMs + 30 * 60 * 1000,
    };
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), {
      path: "/",
      httpOnly: true,
      signed: true,
      sameSite: "lax",
      maxAge: 30 * 60,
      secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
    });

    if (req.headers.accept?.includes("application/json")) {
      return {
        authenticated: true,
        id: sessionPayload.userId,
        tenant_id: sessionPayload.tenantId,
        role: sessionPayload.role,
        mfa_verified: sessionPayload.mfaVerifiedViaIdp,
        auth_method: "oidc",
        subject: sessionPayload.subject,
      };
    }
    return reply.redirect("/");
  });

  app.get("/auth/me", async (req) => {
    const human = await requireHuman(req);
    return {
      authenticated: true,
      id: human.id,
      tenant_id: human.tenantId,
      role: human.role,
      mfa_verified: human.mfaVerified,
      auth_method: req.cpSession.authMethod ?? "local_dev",
      subject: req.cpSession.subject ?? human.id,
    };
  });

  app.get("/auth/csrf", async (_req, reply) => {
    const token = reply.generateCsrf();
    return { csrfToken: token };
  });

  app.post("/auth/login", async (req, reply) => {
    if (process.env.NODE_ENV === "production") {
      throw new HandrailError("POLICY_UNAVAILABLE", "Local password login is disabled in production; configure a verified identity provider");
    }
    const body = req.body as { tenant_id?: string; username?: string; password?: string };
    if (!body?.tenant_id || !body?.username || !body?.password) {
      throw new HandrailError("INVALID_REQUEST", "tenant_id, username, and password are required");
    }
    const user = await opts.store.getUserBySubject(body.tenant_id, body.username);
    if (!user || user.status !== "active" || !user.password_hash) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
    }
    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
    }

    const issuedAtMs = Date.now();
    const sessionPayload: HumanSession = {
      userId: user.id,
      tenantId: user.tenant_id,
      role: user.role as RbacRole,
      mfaVerified: user.mfa_verified,
      authMethod: "local_dev",
      subject: user.external_subject,
      issuedAtMs,
      expiresAtMs: issuedAtMs + 30 * 60 * 1000,
    };
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), {
      path: "/",
      httpOnly: true,
      signed: true,
      sameSite: "strict",
      maxAge: 30 * 60,
      secure: process.env.HANDRAIL_COOKIE_SECURE === "true",
    });
    return {
      id: user.id,
      tenant_id: user.tenant_id,
      role: user.role,
      mfa_verified: user.mfa_verified,
      subject: user.external_subject,
    };
  });

  app.post("/auth/logout", async (_req, reply) => {
    reply.clearCookie("handrail_cp_session", { path: "/" });
    return { loggedOut: true };
  });

  // ---------------------------------------------------------------------------
  // Northbound Change Proposals API (Handbook §7.3)
  // ---------------------------------------------------------------------------
  app.get("/v1/allowed-actions", async (req) => {
    const agent = await requireAgent(req, "read");
    const q = req.query as { environment?: string };
    if (!q.environment) {
      throw new HandrailError("INVALID_REQUEST", "environment query parameter is required");
    }
    const actions = await opts.service.listAllowedActions(agent, q.environment);
    return { actions };
  });

  app.post("/v1/change-proposals", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const idempotencyKey = req.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      throw new HandrailError("INVALID_REQUEST", "Idempotency-Key header is required");
    }
    const res = await opts.service.createChangeProposal(agent, idempotencyKey, req.body);
    if (!res.duplicate) telemetry.inc("handrail_proposals_submitted_total");
    return reply.code(res.duplicate ? 200 : 202).send({
      proposal_id: res.proposal.id,
      status: res.proposal.status,
      request_digest: res.proposal.request_digest,
      duplicate: res.duplicate,
    });
  });

  app.get("/v1/change-proposals", async (req) => {
    const human = await requireHuman(req);
    const q = req.query as { status?: string };
    const status = q.status ? ProposalState.parse(q.status) : undefined;
    const proposals = await opts.service.listProposals(human.tenantId, status);
    return { proposals };
  });

  app.get("/v1/change-proposals/:id", async (req) => {
    const { id } = req.params as { id: string };
    let tenantId: string;
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      tenantId = agent.tenantId;
    } else {
      const human = await requireHuman(req);
      tenantId = human.tenantId;
    }
    return opts.service.getProposalDetails(tenantId, id);
  });

  app.get("/v1/change-proposals/:id/events", async (req) => {
    const { id } = req.params as { id: string };
    let tenantId: string;
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      tenantId = agent.tenantId;
    } else {
      const human = await requireHuman(req);
      tenantId = human.tenantId;
    }
    return opts.service.getProposalEvents(tenantId, id);
  });

  app.post("/v1/change-proposals/:id/apply", async (req, reply) => {
    const agent = await requireAgent(req, "apply");
    const { id } = req.params as { id: string };
    const res = await opts.service.requestApply(agent, id);
    return reply.code(202).send(res);
  });

  app.post("/v1/change-proposals/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      return opts.service.cancelProposal({ tenantId: agent.tenantId, id: agent.id, role: "agent" }, id);
    }
    await new Promise<void>((resolve, reject) => {
      (app.csrfProtection as (r: FastifyRequest, rep: FastifyReply, done: (e?: unknown) => void) => void)(
        req,
        reply,
        (err?: unknown) => (err ? reject(err) : resolve())
      );
    });
    const human = await requireHuman(req, { requireWriteAuthority: true });
    return opts.service.cancelProposal({ tenantId: human.tenantId, id: human.id, role: "security_admin" }, id);
  });

  app.post(
    "/v1/change-proposals/:id/approve",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      const res = await opts.service.approveProposal(human, id, req.body);
      telemetry.inc("handrail_proposals_approved_total");
      return res;
    }
  );

  app.post(
    "/v1/change-proposals/:id/reject",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      const res = await opts.service.rejectProposal(human, id, req.body);
      telemetry.inc("handrail_proposals_rejected_total");
      return res;
    }
  );

  app.post(
    "/v1/change-proposals/:id/undo",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      const res = await opts.service.requestUndo(human, id, req.body);
      telemetry.inc("handrail_undo_requested_total");
      return reply.code(202).send(res);
    }
  );

  app.post(
    "/v1/change-proposals/:id/reconcile",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      return opts.service.reconcileProposal(human, id, req.body);
    }
  );

  app.post(
    "/v1/policies/:id/publish",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      return opts.service.publishPolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/environments/:id/kill-switch",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { active?: boolean; reason?: string };
      if (typeof body.active !== "boolean") {
        throw new HandrailError("INVALID_REQUEST", "Boolean 'active' field is required");
      }
      const res = await opts.service.setKillSwitch(human, id, body.active, body.reason ?? "");
      if (body.active) telemetry.inc("handrail_kill_switch_activations_total");
      return res;
    }
  );

  app.get("/v1/environments", async (req) => {
    const human = await requireHuman(req);
    const envs = [];
    for (const name of ["pilot-shadow", "staging", "production", "demo"]) {
      const env = await opts.store.getEnvironmentByName(human.tenantId, name);
      if (env) {
        const policy = await opts.store.getActivePolicyVersion(human.tenantId, env.id);
        envs.push({
          id: env.id,
          name: env.name,
          mode: env.write_enabled ? "write_enabled" : "shadow_only",
          write_enabled: env.write_enabled,
          kill_switch_state: env.kill_switch_state,
          kill_switch_reason: env.kill_switch_reason,
          active_policy_version: policy?.version ?? null,
          active_policy_digest: policy?.digest ?? null,
          active_policy_rules: policy?.rules ?? null,
          updated_at: env.updated_at,
        });
      }
    }
    return { environments: envs };
  });

  app.post(
    "/v1/webhooks/subscriptions",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const body = (req.body ?? {}) as { url?: string; secret?: string };
      if (!body.url || !body.secret) {
        throw new HandrailError("INVALID_REQUEST", "url and secret are required");
      }
      return opts.service.registerWebhook(human, body.url, body.secret);
    }
  );

  app.get("/v1/audit/exports", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { format?: string };
    const fmt = q.format === "csv" ? "csv" : "jsonl";
    const exported = await opts.service.exportAudit(human, fmt);
    return reply.type(exported.contentType).send(exported.body);
  });

  app.get("/v1/agents", async (req) => {
    const human = await requireHuman(req);
    const agents = await opts.store.listAgents(human.tenantId);
    return {
      agents: agents.map((a) => ({
        id: a.id,
        client_id: a.client_id,
        key_id: a.key_id,
        environment_id: a.environment_id,
        scopes: a.scopes,
        expires_at: a.expires_at,
        revoked_at: a.revoked_at,
      })),
    };
  });

  app.post("/v1/agents/:id/revoke", { preHandler: app.csrfProtection }, async (req) => {
    const human = await requireHuman(req, { requireWriteAuthority: true });
    if (human.role !== "security_admin" && human.role !== "org_owner") {
      throw new HandrailError("FORBIDDEN", "Only security_admin or org_owner can revoke agent tokens");
    }
    const { id } = req.params as { id: string };
    const ok = await opts.store.revokeAgent(human.tenantId, id, new Date().toISOString());
    if (!ok) throw new HandrailError("NOT_FOUND", "Agent not found");
    return { revoked: true, agent_id: id };
  });

  // ---------------------------------------------------------------------------
  // Edge Gateway Internal Protocol (/edge/v1/*)
  // ---------------------------------------------------------------------------
  app.get("/edge/v1/keys", async (req) => {
    await requireEdge(req);
    return opts.service.edgeGetKeys();
  });

  app.post("/edge/v1/policy-bundles/current", async (req) => {
    const edge = await requireEdge(req);
    return opts.service.edgeFetchBundle(edge.tenantId, edge.environmentId);
  });

  app.post("/edge/v1/heartbeat", async (req) => {
    const edge = await requireEdge(req);
    const body = (req.body ?? {}) as { bundle_version?: number };
    return opts.service.edgeHeartbeat({
      edge_id: edge.edgeId,
      tenant_id: edge.tenantId,
      environment_id: edge.environmentId,
      bundle_version: body.bundle_version ?? 1,
    });
  });

  app.post("/edge/v1/work/claim", async (req, reply) => {
    const edge = await requireEdge(req);
    const body = (req.body ?? {}) as { lease_ttl_ms?: number };
    const assignment = await opts.service.edgeClaimWork(edge.tenantId, edge.environmentId, edge.edgeId, body.lease_ttl_ms);
    if (!assignment) return reply.code(204).send();
    return assignment;
  });

  app.post("/edge/v1/work/complete", async (req) => {
    const edge = await requireEdge(req);
    const payload = req.body as EdgeWorkCompletionPayload;
    if (payload.outcome === "APPLIED") telemetry.inc("handrail_executions_applied_total");
    else if (payload.outcome === "STALE") telemetry.inc("handrail_executions_stale_total");
    else if (payload.outcome === "FAILED") telemetry.inc("handrail_executions_failed_total");
    else if (payload.outcome === "UNDONE") telemetry.inc("handrail_undo_completed_total");
    else if (payload.outcome === "UNDO_BLOCKED") telemetry.inc("handrail_undo_blocked_total");
    else if (payload.outcome === "RECONCILIATION_REQUIRED") telemetry.inc("handrail_reconciliation_required_total");
    return opts.service.edgeCompleteWork(edge.tenantId, payload);
  });

  return app;
}
