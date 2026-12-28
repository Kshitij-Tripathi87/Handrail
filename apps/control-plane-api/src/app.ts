import { EventEmitter } from "node:events";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import csrf from "@fastify/csrf-protection";
import helmet from "@fastify/helmet";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  CanonicalErrorCode,
  EdgeTaskType,
  HandrailError,
  HUMAN_ROLE_PRIORITY,
  ProposalState,
  SwitchActiveOrganizationRequestSchema,
  type RbacRole,
} from "@handrail/contracts";
import { QuotaReservationManager, SubscriptionManager, UsageLedger } from "@handrail/billing";
import { EncryptedNotificationQueue, renderInvitationEmail } from "@handrail/notifications";
import type { EdgeWorkCompletionPayload } from "@handrail/edge-gateway-core";
import {
  createTraceContext,
  formatTraceparent,
  HandrailTelemetry,
  parseTraceparent,
  type TraceContext,
} from "@handrail/observability";
import {
  ControlPlaneService,
  hasAuthenticatedHumanRole,
  timingSafeStringEqual,
  type AuthenticatedAgent,
  type AuthenticatedHuman,
  type ControlPlaneStore,
} from "@handrail/proposal-domain";
import { createPkceTransaction, OidcClient, type OidcConfig, type OidcPkceTransaction } from "./oidc.js";

/**
 * In-process wakeup hub fed by local outbox inserts AND PostgreSQL LISTEN/NOTIFY
 * (`handrail_outbox`). Purely a latency hint; authoritative task state always lives in DB.
 */
export class OutboxWakeupHub {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(1000);
  }

  private channel(tenantId: string, environmentId: string): string {
    return `${tenantId}:${environmentId}`;
  }

  notify(tenantId: string, environmentId: string): void {
    this.emitter.emit(this.channel(tenantId, environmentId), {
      tenant_id: tenantId,
      environment_id: environmentId,
      notified_at: new Date().toISOString(),
    });
  }

  subscribe(
    tenantId: string,
    environmentId: string,
    listener: (payload: { tenant_id: string; environment_id: string; notified_at: string }) => void
  ): () => void {
    const ch = this.channel(tenantId, environmentId);
    this.emitter.on(ch, listener);
    return () => {
      this.emitter.off(ch, listener);
    };
  }

  waitForWakeup(
    tenantId: string,
    environmentId: string,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<boolean> {
    if (timeoutMs <= 0 || abortSignal?.aborted) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const ch = this.channel(tenantId, environmentId);
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.emitter.off(ch, onNotify);
        abortSignal?.removeEventListener("abort", onAbort);
      };
      const onNotify = () => {
        cleanup();
        resolve(true);
      };
      const onAbort = () => {
        cleanup();
        resolve(false);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      this.emitter.once(ch, onNotify);
      abortSignal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

interface HumanSession {
  userId?: string;
  tenantId?: string;
  identityId?: string;
  issuer?: string;
  verifiedEmail?: string;
  role?: RbacRole;
  roles?: RbacRole[];
  mfaVerified?: boolean;
  mfaVerifiedViaIdp?: boolean;
  syntheticDemoMfa?: boolean;
  mfaVerifiedAtMs?: number;
  authMethod?: "local_dev" | "oidc";
  subject?: string;
  issuedAtMs?: number;
  expiresAtMs?: number;
}

const EdgeWorkCompletionSchema = z
  .object({
    lease_id: z.string().min(1).max(128),
    lease_token: z.string().min(1).max(256).optional(),
    epoch: z.number().int().min(0),
    proposal_id: z.string().min(1).max(128),
    task_type: EdgeTaskType,
    outcome: z.enum([
      "PREVIEW_OK",
      "PREVIEW_DENIED",
      "APPLIED",
      "STALE",
      "UNDONE",
      "UNDO_BLOCKED",
      "RECONCILIATION_REQUIRED",
      "FAILED",
    ]),
    row_count: z.number().int().min(0).optional(),
    target_set_digest: z.string().max(128).optional(),
    preview_digest: z.string().max(128).optional(),
    policy_decision: z.enum(["ALLOW", "REQUIRE_APPROVAL", "DENY", "NO_OP"]).optional(),
    redacted_diff: z
      .array(
        z.object({
          before: z.record(z.unknown()),
          after: z.record(z.unknown()),
          redacted_columns: z.array(z.string()),
        })
      )
      .optional(),
    receipt: z
      .object({
        receiptId: z.string().min(1),
        proposalId: z.string().min(1),
        kind: z.enum(["apply", "undo"]),
        requestDigest: z.string().min(1),
        targetSetDigest: z.string().min(1),
        affectedCount: z.number().int().min(0),
        effectDigest: z.string().min(1),
        leaseId: z.string().min(1),
        epoch: z.number().int().min(0),
        actionVersion: z.number().int().min(1),
        policyVersion: z.number().int().min(1),
        appliedValues: z.record(z.unknown()),
        executedAt: z.string().min(1),
      })
      .strict()
      .optional(),
    error_code: CanonicalErrorCode.optional(),
    message: z.string().max(2000).optional(),
  })
  .strict();

declare module "fastify" {
  interface FastifyRequest {
    cpAgent?: AuthenticatedAgent;
    cpHuman?: AuthenticatedHuman;
    cpEdge?: { edgeId: string; tenantId: string; environmentId: string; shadowOnly: boolean };
    cpSession: HumanSession;
    cpTrace: TraceContext;
    cpStartedAtMs: number;
  }
}

export interface ControlPlaneAppOptions {
  store: ControlPlaneStore;
  service: ControlPlaneService;
  cookieSecret: string;
  csrfSecret: string;
  edgeTokensByToken?: Record<string, { edgeId: string; tenantId: string; environmentId: string; shadowOnly?: boolean }>;
  oidc?: OidcConfig;
  telemetry?: HandrailTelemetry;
  wakeupHub?: OutboxWakeupHub;
  usageLedger?: UsageLedger;
  quotaManager?: QuotaReservationManager;
  subscriptionManager?: SubscriptionManager;
  notificationQueue?: EncryptedNotificationQueue;
  invitationAcceptBaseUrl?: string;
  bodyLimitBytes?: number;
  logger?: boolean;
}

export async function buildControlPlaneApp(opts: ControlPlaneAppOptions): Promise<FastifyInstance> {
  const telemetry = opts.telemetry ?? new HandrailTelemetry();
  const wakeupHub = opts.wakeupHub ?? new OutboxWakeupHub();
  const oidcClient = opts.oidc ? new OidcClient(opts.oidc) : null;
  // OIDC and session timing share the configured clock; production defaults to wall time.
  const clockNow = () => opts.oidc?.now?.() ?? Date.now();
  const nowDate = () => new Date(clockNow());
  const usageLedger = opts.usageLedger ?? new UsageLedger(nowDate);
  const quotaManager = opts.quotaManager ?? new QuotaReservationManager(nowDate);
  const subscriptionManager = opts.subscriptionManager ?? new SubscriptionManager(nowDate);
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
  const csrfUserInfo = (req: FastifyRequest): string =>
    req.cpSession?.identityId ?? req.cpSession?.subject ?? req.cpSession?.userId ?? "anonymous";

  await app.register(cookie, { secret: opts.cookieSecret });
  await app.register(csrf, {
    sessionPlugin: "@fastify/cookie",
    cookieOpts: {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      signed: true,
      secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
    },
    csrfOpts: {
      hmacKey: opts.csrfSecret,
      userInfo: true,
    },
    getUserInfo: csrfUserInfo,
    getToken: (req) =>
      (req.headers["x-csrf-token"] as string | undefined) ??
      ((req.body as Record<string, unknown> | undefined)?.["_csrf"] as string | undefined),
  });

  app.setErrorHandler((err, req, reply) => {
    const requestId = req.id ?? randomUUID();
    if (err instanceof HandrailError) {
      if (err.code === "RATE_LIMITED" && err.details && typeof err.details === "object") {
        const retryMs = (err.details as { retry_after_ms?: unknown }).retry_after_ms;
        if (typeof retryMs === "number" && Number.isFinite(retryMs) && retryMs > 0) {
          reply.header("Retry-After", String(Math.max(1, Math.ceil(retryMs / 1000))));
        }
      }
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
    req.cpStartedAtMs = performance.now();
    const incomingTp = typeof req.headers.traceparent === "string" ? req.headers.traceparent : undefined;
    req.cpTrace = createTraceContext(parseTraceparent(incomingTp));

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

  app.addHook("onSend", async (req, reply, payload) => {
    if (req.cpTrace) {
      reply.header("traceparent", formatTraceparent(req.cpTrace));
    }
    return payload;
  });

  app.addHook("onResponse", async (req, reply) => {
    const durationMs = Math.max(0, performance.now() - (req.cpStartedAtMs ?? performance.now()));
    telemetry.observeHistogram("handrail_api_request_duration_ms", durationMs);
    telemetry.incLabeled("handrail_http_requests_total", {
      method: req.method,
      status_class: `${Math.floor(reply.statusCode / 100)}xx`,
    });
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
    options: { requireWriteAuthority?: boolean; requireControlPlaneAdmin?: boolean } = {}
  ): Promise<AuthenticatedHuman> {
    const isProd = process.env.NODE_ENV === "production";
    const sess = req.cpSession;
    if (!sess?.userId || !sess.tenantId) {
      throw new HandrailError("UNAUTHENTICATED", "No authenticated human session");
    }
    const nowMs = clockNow();
    if (
      !Number.isSafeInteger(sess.issuedAtMs) ||
      !Number.isSafeInteger(sess.expiresAtMs) ||
      nowMs >= (sess.expiresAtMs ?? 0) ||
      (sess.issuedAtMs ?? Number.MAX_SAFE_INTEGER) > nowMs + 60_000
    ) {
      throw new HandrailError("UNAUTHENTICATED", "Human session is expired or invalid");
    }

    if (isProd) {
      if (sess.authMethod !== "oidc" || !oidcClient || !opts.oidc) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Production human access requires federated OIDC authentication"
        );
      }

      const maxMfaAgeMs = (opts.oidc.maxMfaAgeSeconds ?? 900) * 1000;
      const mfaVerifiedAtMs = sess.mfaVerifiedAtMs;
      const freshIdpMfa = Boolean(
        !sess.syntheticDemoMfa &&
        sess.mfaVerifiedViaIdp &&
        Number.isSafeInteger(mfaVerifiedAtMs) &&
        (mfaVerifiedAtMs ?? Number.MAX_SAFE_INTEGER) <= nowMs + 60_000 &&
        nowMs - (mfaVerifiedAtMs ?? 0) <= maxMfaAgeMs
      );

      if (options.requireWriteAuthority && (!opts.oidc.allowProductionApprovals || !freshIdpMfa)) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Customer target writes remain disabled until Gate G7 is approved and a fresh IdP MFA step-up is present"
        );
      }
      if (options.requireControlPlaneAdmin && (!opts.oidc.allowOrganizationAdministration || !freshIdpMfa)) {
        throw new HandrailError(
          "FORBIDDEN",
          "Control Plane administration requires enabled organization membership roles and a fresh IdP MFA step-up"
        );
      }

      if (!opts.oidc.allowOrganizationAdministration) {
        // Backward-compatible single-tenant shadow observer mode: OIDC is
        // admitted only as auditor and cannot invoke configuration or target writes.
        const existingUser = await opts.store.getUserBySubject(sess.tenantId, sess.subject ?? sess.userId);
        if (existingUser && existingUser.status !== "active") {
          throw new HandrailError("UNAUTHENTICATED", "Federated user account has been revoked");
        }
        const human: AuthenticatedHuman = {
          id: existingUser?.id ?? sess.userId,
          tenantId: sess.tenantId,
          role: "auditor",
          roles: ["auditor"],
          mfaVerified: freshIdpMfa,
        };
        req.cpHuman = human;
        return human;
      }

      const findIdentityId = opts.store.findActiveFederatedIdentityId;
      const getMembership = opts.store.getActiveFederatedIdentityMembership;
      if (typeof findIdentityId !== "function" || typeof getMembership !== "function") {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Production federated membership storage is unavailable; apply the production identity migration"
        );
      }

      const subject = sess.subject ?? sess.userId;
      const identityId = await findIdentityId.call(opts.store, opts.oidc.issuer, subject);
      if (!identityId) {
        throw new HandrailError("UNAUTHENTICATED", "Federated identity is inactive or no longer recognized");
      }

      const membership = await getMembership.call(
        opts.store,
        sess.tenantId,
        identityId,
        new Date(nowMs).toISOString()
      );
      if (!membership || membership.user.id !== sess.userId) {
        throw new HandrailError("UNAUTHENTICATED", "Tenant membership is inactive, revoked or changed");
      }
      if (membership.roles.length === 0) {
        throw new HandrailError("FORBIDDEN", "No active role is assigned to this tenant membership");
      }

      const roles = membership.roles;
      const primaryRole = HUMAN_ROLE_PRIORITY.find((role) => roles.includes(role)) ?? "auditor";
      const human: AuthenticatedHuman = {
        id: membership.user.id,
        tenantId: sess.tenantId,
        role: primaryRole,
        roles,
        mfaVerified: freshIdpMfa,
      };
      req.cpHuman = human;
      return human;
    }

    if (sess.authMethod === "oidc") {
      if (
        opts.oidc?.allowOrganizationAdministration &&
        typeof opts.store.findActiveFederatedIdentityId === "function" &&
        typeof opts.store.getActiveFederatedIdentityMembership === "function"
      ) {
        const subject = sess.subject ?? sess.userId;
        const identityId = await opts.store.findActiveFederatedIdentityId(opts.oidc.issuer, subject);
        if (!identityId) {
          throw new HandrailError("UNAUTHENTICATED", "Federated identity is inactive or no longer recognized");
        }
        const membership = await opts.store.getActiveFederatedIdentityMembership(
          sess.tenantId,
          identityId,
          new Date(nowMs).toISOString()
        );
        if (!membership || membership.user.id !== sess.userId) {
          throw new HandrailError("UNAUTHENTICATED", "Tenant membership is inactive, revoked or changed");
        }
        if (membership.roles.length === 0) {
          throw new HandrailError("FORBIDDEN", "No active role is assigned to this tenant membership");
        }
        const roles = membership.roles;
        const primaryRole = HUMAN_ROLE_PRIORITY.find((role) => roles.includes(role)) ?? "auditor";
        const human: AuthenticatedHuman = {
          id: membership.user.id,
          tenantId: sess.tenantId,
          role: primaryRole,
          roles,
          mfaVerified: Boolean(sess.mfaVerifiedViaIdp),
        };
        req.cpHuman = human;
        return human;
      }

      const existingUser = await opts.store.getUserBySubject(sess.tenantId, sess.subject ?? sess.userId);
      if (existingUser && existingUser.status !== "active") {
        throw new HandrailError("UNAUTHENTICATED", "Federated user account has been revoked");
      }
      const human: AuthenticatedHuman = {
        id: existingUser?.id ?? sess.userId,
        tenantId: sess.tenantId,
        role: (sess.role ?? "auditor") as RbacRole,
        roles: sess.roles,
        mfaVerified: Boolean(sess.mfaVerifiedViaIdp),
      };
      req.cpHuman = human;
      return human;
    }

    const user = await opts.store.getUserById(sess.tenantId, sess.userId);
    if (!user || user.status !== "active") {
      throw new HandrailError("UNAUTHENTICATED", "User account inactive or revoked");
    }
    let roles: RbacRole[] = [user.role as RbacRole];
    if (opts.store.getMemberById) {
      const m = await opts.store.getMemberById(sess.tenantId, user.id, new Date(nowMs).toISOString());
      if (m && m.roles.length > 0) roles = m.roles;
    }
    const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => roles.includes(r)) ?? (user.role as RbacRole);
    const human: AuthenticatedHuman = {
      id: user.id,
      tenantId: user.tenant_id,
      role: primaryRole,
      roles,
      mfaVerified: user.mfa_verified,
    };
    req.cpHuman = human;
    return human;
  }

  /**
   * Resolves an authenticated federated identity session without requiring a selected tenant yet.
   * Used exclusively by identity discovery, organization switching, organization provisioning,
   * and invitation acceptance.
   */
  async function requireFederatedIdentity(req: FastifyRequest): Promise<{
    identityId: string | null;
    subject: string;
    issuer: string | null;
    verifiedEmail: string | null;
    mfaVerifiedViaIdp: boolean;
    mfaVerifiedAtMs?: number;
  }> {
    const sess = req.cpSession;
    const nowMs = clockNow();
    if (
      !sess?.subject ||
      !Number.isSafeInteger(sess.issuedAtMs) ||
      !Number.isSafeInteger(sess.expiresAtMs) ||
      nowMs >= (sess.expiresAtMs ?? 0) ||
      (sess.issuedAtMs ?? Number.MAX_SAFE_INTEGER) > nowMs + 60_000
    ) {
      throw new HandrailError("UNAUTHENTICATED", "No active authenticated identity session");
    }
    if (process.env.NODE_ENV === "production" && (sess.authMethod !== "oidc" || !opts.oidc)) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Production identity access requires federated OIDC authentication");
    }
    const issuer = opts.oidc?.issuer ?? sess.issuer ?? null;
    if (issuer && opts.store.findActiveFederatedIdentityId) {
      const identityId = await opts.store.findActiveFederatedIdentityId(issuer, sess.subject);
      if (!identityId) {
        throw new HandrailError("UNAUTHENTICATED", "Federated identity is inactive or disabled");
      }
      const verifiedEmail = opts.store.getIdentityVerifiedEmail
        ? await opts.store.getIdentityVerifiedEmail(identityId)
        : (sess.verifiedEmail ?? null);
      return {
        identityId,
        subject: sess.subject,
        issuer,
        verifiedEmail,
        mfaVerifiedViaIdp: Boolean(sess.mfaVerifiedViaIdp),
        mfaVerifiedAtMs: sess.mfaVerifiedAtMs,
      };
    }
    if (process.env.NODE_ENV !== "production" && sess.authMethod === "local_dev" && sess.userId && sess.tenantId) {
      const user = await opts.store.getUserById(sess.tenantId, sess.userId);
      if (!user || user.status !== "active") {
        throw new HandrailError("UNAUTHENTICATED", "User account inactive or revoked");
      }
      return {
        identityId: sess.identityId ?? null,
        subject: user.external_subject,
        issuer: sess.issuer ?? null,
        verifiedEmail: sess.verifiedEmail ?? null,
        mfaVerifiedViaIdp: Boolean(user.mfa_verified),
        mfaVerifiedAtMs: sess.issuedAtMs,
      };
    }
    throw new HandrailError("POLICY_UNAVAILABLE", "Federated identity storage is not configured");
  }

  async function requireCsrf(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      (app.csrfProtection as (r: FastifyRequest, rep: FastifyReply, done: (e?: unknown) => void) => void)(
        req,
        reply,
        (err?: unknown) => (err ? reject(err) : resolve())
      );
    });
  }

  async function requireEdge(req: FastifyRequest) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new HandrailError("UNAUTHENTICATED", "Missing edge Bearer token");
    }
    const token = header.slice(7);
    const dbEdge = await opts.service.authenticateEdgeToken(token);
    if (dbEdge) {
      req.cpEdge = {
        edgeId: dbEdge.edgeId,
        tenantId: dbEdge.tenantId,
        environmentId: dbEdge.environmentId,
        shadowOnly: dbEdge.shadowOnly,
      };
      return req.cpEdge;
    }
    let matchedEdge: { edgeId: string; tenantId: string; environmentId: string; shadowOnly?: boolean } | null = null;
    if (opts.edgeTokensByToken) {
      for (const [configuredToken, info] of Object.entries(opts.edgeTokensByToken)) {
        if (Object.hasOwn(opts.edgeTokensByToken, configuredToken) && timingSafeStringEqual(token, configuredToken)) {
          matchedEdge = info;
        }
      }
    }
    if (!matchedEdge) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid edge token");
    }
    req.cpEdge = {
      edgeId: matchedEdge.edgeId,
      tenantId: matchedEdge.tenantId,
      environmentId: matchedEdge.environmentId,
      shadowOnly: Boolean(matchedEdge.shadowOnly),
    };
    return req.cpEdge;
  }

  async function recordUsageEventSafe(params: {
    tenantId: string;
    idempotencyKey: string;
    eventType: "proposal.submitted" | "approval.task_created" | "execution.verified";
    eventTime: string;
    source: string;
    dimensions: Record<string, string | number | boolean>;
  }): Promise<void> {
    try {
      usageLedger.record({
        tenant_id: params.tenantId,
        idempotency_key: params.idempotencyKey,
        event_type: params.eventType,
        kind: "usage",
        quantity: 1,
        unit: "count",
        event_time: params.eventTime,
        source: params.source,
        dimensions: params.dimensions,
        schema_version: 1,
      });
    } catch {
      // Metering never disrupts core execution.
    }
    if (opts.store.recordDurableUsageEvent) {
      try {
        await opts.store.recordDurableUsageEvent({
          id: randomUUID(),
          tenant_id: params.tenantId,
          idempotency_key: params.idempotencyKey,
          event_type: params.eventType,
          kind: "usage",
          quantity: 1,
          unit: "count",
          event_time: params.eventTime,
          recorded_at: new Date(clockNow()).toISOString(),
          source: params.source,
          dimensions: params.dimensions,
        });
      } catch {
        // Durable usage persistence must never disrupt core safety controls.
      }
    }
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
      organization_membership_roles_enabled: Boolean(opts.oidc?.allowOrganizationAdministration),
    };
  });

  app.get("/auth/oidc/start", async (_req, reply) => {
    if (!oidcClient) {
      throw new HandrailError("POLICY_UNAVAILABLE", "OIDC identity provider is not configured");
    }
    const tx = createPkceTransaction(clockNow());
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

    if (clockNow() >= tx.expiresAtMs || !timingSafeStringEqual(tx.state, q.state)) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC state mismatch or expired login transaction");
    }

    const { idToken } = await oidcClient.exchangeAuthorizationCode(q.code, tx.codeVerifier);
    const principal = await oidcClient.verifyIdToken(idToken, tx.nonce);

    const existingUser = await opts.store.getUserBySubject(principal.tenantId, principal.sub);
    if (existingUser && existingUser.status !== "active") {
      throw new HandrailError("UNAUTHENTICATED", "User account inactive or revoked");
    }

    let sessionUserId: string | undefined = existingUser?.id ?? principal.sub;
    let sessionTenantId: string | undefined = principal.tenantId;
    let sessionIdentityId: string | undefined;
    let sessionRoles: RbacRole[] = [principal.role];
    if (opts.oidc?.allowOrganizationAdministration === true) {
      const upsertIdentity = opts.store.upsertFederatedIdentity;
      const findIdentityId = opts.store.findActiveFederatedIdentityId;
      const linkMembership = opts.store.linkFederatedIdentityToUser;
      const getMembership = opts.store.getActiveFederatedIdentityMembership;
      if (
        typeof upsertIdentity !== "function" ||
        typeof findIdentityId !== "function" ||
        typeof linkMembership !== "function" ||
        typeof getMembership !== "function" ||
        !opts.oidc
      ) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Production identity membership storage is unavailable; apply the production identity migration"
        );
      }

      await upsertIdentity.call(opts.store, {
        issuer: opts.oidc.issuer,
        subject: principal.sub,
        email: principal.email,
        emailVerified: principal.emailVerified,
      });
      const identityId = await findIdentityId.call(opts.store, opts.oidc.issuer, principal.sub);
      if (!identityId) {
        throw new HandrailError("UNAUTHENTICATED", "Federated identity is disabled or not active");
      }
      sessionIdentityId = identityId;

      // Preserve pre-provisioned users during migration: only an exact existing
      // issuer subject under this configured tenant is linked automatically.
      if (existingUser) {
        await linkMembership.call(opts.store, principal.tenantId, identityId, existingUser.id);
      }
      const nowIso = new Date(clockNow()).toISOString();
      const membership = await getMembership.call(opts.store, principal.tenantId, identityId, nowIso);
      if (membership && membership.user.status === "active" && membership.roles.length > 0) {
        sessionUserId = membership.user.id;
        sessionTenantId = principal.tenantId;
        sessionRoles = membership.roles;
      } else {
        // Multi-tenant hosted flow: identity may belong to another organization or be accepting an invitation.
        // Do NOT auto-select a tenant by email domain; leave tenant unbound until explicit selection/acceptance.
        const orgs = opts.store.listIdentityOrganizations
          ? await opts.store.listIdentityOrganizations(identityId, nowIso)
          : [];
        if (orgs.length === 0 && !principal.emailVerified) {
          throw new HandrailError(
            "FORBIDDEN",
            "This federated identity has no active membership in the selected Handrail organization"
          );
        }
        sessionUserId = undefined;
        sessionTenantId = undefined;
        sessionRoles = [];
      }
    }

    const sessionRole = HUMAN_ROLE_PRIORITY.find((role) => sessionRoles.includes(role)) ?? "auditor";
    const issuedAtMs = clockNow();
    const sessionPayload: HumanSession = {
      userId: sessionUserId,
      tenantId: sessionTenantId,
      identityId: sessionIdentityId,
      issuer: opts.oidc?.issuer,
      verifiedEmail: principal.emailVerified ? principal.email : undefined,
      role: sessionTenantId ? sessionRole : undefined,
      roles: sessionTenantId ? sessionRoles : undefined,
      mfaVerified: principal.mfaVerifiedViaIdp,
      mfaVerifiedViaIdp: principal.mfaVerifiedViaIdp,
      syntheticDemoMfa: principal.syntheticDemoMfa,
      mfaVerifiedAtMs: principal.mfaVerifiedAtMs,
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
        id: sessionPayload.userId ?? null,
        identity_id: sessionPayload.identityId ?? null,
        tenant_id: sessionPayload.tenantId ?? null,
        role: sessionPayload.role ?? null,
        roles: sessionPayload.roles ?? [],
        mfa_verified: sessionPayload.mfaVerifiedViaIdp,
        synthetic_demo_mfa: Boolean(sessionPayload.syntheticDemoMfa),
        auth_method: "oidc",
        subject: sessionPayload.subject,
      };
    }
    return reply.redirect("/");
  });

  app.get("/auth/identity", async (req) => {
    const identity = await requireFederatedIdentity(req);
    const organizations = identity.identityId
      ? await opts.service.listIdentityOrganizations(identity.identityId)
      : [];
    return {
      authenticated: true,
      identity_id: identity.identityId,
      subject: identity.subject,
      verified_email: identity.verifiedEmail,
      active_tenant_id: req.cpSession.tenantId ?? null,
      mfa_verified: identity.mfaVerifiedViaIdp,
      synthetic_demo_mfa: Boolean(req.cpSession.syntheticDemoMfa),
      auth_method: req.cpSession.authMethod ?? "local_dev",
      organizations,
    };
  });

  app.get("/auth/me", async (req) => {
    const human = await requireHuman(req);
    return {
      authenticated: true,
      id: human.id,
      tenant_id: human.tenantId,
      role: human.role,
      roles: human.roles,
      mfa_verified: human.mfaVerified,
      synthetic_demo_mfa: Boolean(req.cpSession.syntheticDemoMfa),
      auth_method: req.cpSession.authMethod ?? "local_dev",
      subject: req.cpSession.subject ?? human.id,
    };
  });

  app.get("/auth/csrf", async (req, reply) => {
    const token = reply.generateCsrf({ userInfo: csrfUserInfo(req) });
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
    let linkedIdentityId: string | undefined;
    let linkedIssuer: string | undefined;
    let linkedVerifiedEmail: string | undefined;
    if (opts.store.getMemberById) {
      const member = await opts.store.getMemberById(user.tenant_id, user.id, new Date(issuedAtMs).toISOString());
      if (member?.identity_id) {
        linkedIdentityId = member.identity_id;
        linkedIssuer = opts.oidc?.issuer ?? "https://demo-idp.handrail.local";
        if (opts.store.getIdentityVerifiedEmail) {
          linkedVerifiedEmail = (await opts.store.getIdentityVerifiedEmail(member.identity_id)) ?? undefined;
        }
      }
    }
    const sessionPayload: HumanSession = {
      userId: user.id,
      tenantId: user.tenant_id,
      identityId: linkedIdentityId,
      issuer: linkedIssuer,
      verifiedEmail: linkedVerifiedEmail,
      role: user.role as RbacRole,
      mfaVerified: user.mfa_verified,
      mfaVerifiedViaIdp: user.mfa_verified,
      mfaVerifiedAtMs: user.mfa_verified ? issuedAtMs : undefined,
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

  app.post("/auth/logout", { preHandler: app.csrfProtection }, async (_req, reply) => {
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
    if (!res.duplicate) {
      telemetry.inc("handrail_proposals_submitted_total");
      wakeupHub.notify(res.proposal.tenant_id, res.proposal.environment_id);
      await recordUsageEventSafe({
        tenantId: res.proposal.tenant_id,
        idempotencyKey: `proposal:${res.proposal.id}`,
        eventType: "proposal.submitted",
        eventTime: res.proposal.created_at,
        source: "control-plane-api",
        dimensions: { mode: res.proposal.mode, action_name: res.proposal.action_name },
      });
    }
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
    let status: ProposalState | undefined;
    if (q.status) {
      const parsedStatus = ProposalState.safeParse(q.status);
      if (!parsedStatus.success) {
        throw new HandrailError("INVALID_REQUEST", `Invalid proposal status filter '${q.status}'`);
      }
      status = parsedStatus.data;
    }
    const proposals = await opts.service.listProposals(human.tenantId, status);
    return { proposals };
  });

  app.get("/v1/change-proposals/:id", async (req) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      return opts.service.getProposalDetails(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
    }
    const human = await requireHuman(req);
    return opts.service.getProposalDetails(human.tenantId, id);
  });

  app.get("/v1/change-proposals/:id/events", async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { cursor?: string; limit?: string };
    let tenantId: string;
    let agentScope: { agentId: string; environmentId: string } | undefined;
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      tenantId = agent.tenantId;
      agentScope = { agentId: agent.id, environmentId: agent.environmentId };
    } else {
      const human = await requireHuman(req);
      tenantId = human.tenantId;
    }
    if (q.cursor !== undefined || q.limit !== undefined) {
      const cursor = q.cursor !== undefined ? Number.parseInt(q.cursor, 10) : undefined;
      const limit = q.limit !== undefined ? Number.parseInt(q.limit, 10) : undefined;
      if ((cursor !== undefined && !Number.isFinite(cursor)) || (limit !== undefined && !Number.isFinite(limit))) {
        throw new HandrailError("INVALID_REQUEST", "cursor and limit must be integers");
      }
      return opts.service.getProposalEventsPage(tenantId, id, cursor, limit, agentScope);
    }
    return opts.service.getProposalEvents(tenantId, id, agentScope);
  });

  app.post("/v1/change-proposals/:id/apply", async (req, reply) => {
    const agent = await requireAgent(req, "apply");
    const { id } = req.params as { id: string };
    const res = await opts.service.requestApply(agent, id);
    wakeupHub.notify(agent.tenantId, agent.environmentId);
    return reply.code(202).send(res);
  });

  app.post("/v1/change-proposals/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      return opts.service.cancelProposal(
        { tenantId: agent.tenantId, id: agent.id, role: "agent", environmentId: agent.environmentId },
        id
      );
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Only security_admin or org_owner can cancel proposals as an administrator");
    }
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
      await recordUsageEventSafe({
        tenantId: human.tenantId,
        idempotencyKey: `approval:${res.artifact_id}`,
        eventType: "approval.task_created",
        eventTime: new Date(clockNow()).toISOString(),
        source: "control-plane-api",
        dimensions: { proposal_id: id },
      });
      return res;
    }
  );

  app.post(
    "/v1/change-proposals/:id/reject",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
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
      const detail = await opts.service.getProposalDetails(human.tenantId, id);
      wakeupHub.notify(human.tenantId, detail.proposal.environment_id);
      return reply.code(202).send(res);
    }
  );

  app.post(
    "/v1/change-proposals/:id/reconcile",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      return opts.service.reconcileProposal(human, id, req.body);
    }
  );

  // ---------------------------------------------------------------------------
  // Durable Agent Runs API (Machine #2 — ADR-011)
  // ---------------------------------------------------------------------------
  app.post("/v1/agent-runs", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const run = await opts.service.createAgentRun(agent, req.body);
    return reply.code(201).send({ run });
  });

  app.get("/v1/agent-runs", async (req) => {
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.min(200, Math.max(1, Number.parseInt(q.limit, 10) || 50)) : 50;
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      const runs = await opts.service.listAgentRuns(agent.tenantId, limit, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { runs };
    }
    const human = await requireHuman(req);
    const runs = await opts.service.listAgentRuns(human.tenantId, limit);
    return { runs };
  });

  app.get("/v1/agent-runs/:id", async (req) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      return opts.service.getAgentRunDetails(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
    }
    const human = await requireHuman(req);
    return opts.service.getAgentRunDetails(human.tenantId, id);
  });

  app.post("/v1/agent-runs/:id/pause", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      const run = await opts.service.pauseAgentRun(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { run };
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin", "reviewer")) {
      throw new HandrailError("FORBIDDEN", "Active reviewer or administrator role required to manage agent runs");
    }
    const run = await opts.service.pauseAgentRun(human.tenantId, id);
    return { run };
  });

  app.post("/v1/agent-runs/:id/resume", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      const run = await opts.service.resumeAgentRun(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { run };
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin", "reviewer")) {
      throw new HandrailError("FORBIDDEN", "Active reviewer or administrator role required to manage agent runs");
    }
    const run = await opts.service.resumeAgentRun(human.tenantId, id);
    return { run };
  });

  app.post("/v1/agent-runs/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { reason?: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      const run = await opts.service.cancelAgentRun(agent.tenantId, id, body.reason, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { run };
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin", "reviewer")) {
      throw new HandrailError("FORBIDDEN", "Active reviewer or administrator role required to manage agent runs");
    }
    const run = await opts.service.cancelAgentRun(human.tenantId, id, body.reason);
    return { run };
  });

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations API (Phase 3)
  // ---------------------------------------------------------------------------
  app.post("/v1/agents/delegations", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const res = await opts.service.createDelegation(agent, req.body);
    return reply.code(201).send(res);
  });

  app.get("/v1/agents/delegations", async (req) => {
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      const delegations = await opts.service.listDelegations(agent.tenantId, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { delegations };
    }
    const human = await requireHuman(req);
    const delegations = await opts.service.listDelegations(human.tenantId);
    return { delegations };
  });

  app.post("/v1/agents/delegations/:id/revoke", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      return opts.service.revokeDelegation(agent.tenantId, id, agent);
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Only security_admin or org_owner can revoke delegations");
    }
    return opts.service.revokeDelegation(human.tenantId, id);
  });

  // ---------------------------------------------------------------------------
  // Dead-Letter Outbox Inspection & Replay
  // ---------------------------------------------------------------------------
  app.get("/v1/outbox/dead-letter", async (req) => {
    const human = await requireHuman(req);
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.min(200, Math.max(1, Number.parseInt(q.limit, 10) || 100)) : 100;
    const tasks = await opts.service.listDeadLetterOutbox(human, limit);
    return { tasks };
  });

  app.post(
    "/v1/outbox/dead-letter/:id/replay",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { reason?: string };
      const res = await opts.service.replayDeadLetterOutbox(human, id, body.reason ?? "");
      wakeupHub.notify(res.replayed_task.tenant_id, res.replayed_task.environment_id);
      return reply.code(202).send(res);
    }
  );

  app.post(
    "/v1/policies/:id/publish",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      return opts.service.publishPolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/policies/:id/simulate",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      return opts.service.simulatePolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/environments/:id/kill-switch",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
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
    return opts.service.listEnvironmentsWithEdges(human.tenantId);
  });

  app.post(
    "/v1/environments",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const allowWriteEnabled =
        process.env.NODE_ENV !== "production" || Boolean(opts.oidc?.allowProductionApprovals);
      const res = await opts.service.createEnvironment(human, req.body, { allowWriteEnabled });
      return reply.code(201).send(res);
    }
  );

  app.post(
    "/v1/environments/:id/edges/enroll",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      const res = await opts.service.enrollEdge(human, id, req.body);
      return reply.code(201).send(res);
    }
  );

  app.get("/v1/edges", async (req) => {
    const human = await requireHuman(req);
    return opts.service.listEdges(human);
  });

  app.post(
    "/v1/edges/:id/revoke",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      return opts.service.revokeEdge(human, id, req.body);
    }
  );

  app.post(
    "/v1/webhooks/subscriptions",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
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

  app.post("/v1/agents", { preHandler: app.csrfProtection }, async (req, reply) => {
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    const res = await opts.service.registerAgent(human, req.body);
    return reply.code(201).send(res);
  });

  app.post("/v1/agents/:id/revoke", { preHandler: app.csrfProtection }, async (req) => {
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    const { id } = req.params as { id: string };
    return opts.service.revokeAgent(human, id);
  });

  // ---------------------------------------------------------------------------
  // Hosted Identity Discovery, Organization Provisioning, Lifecycle, Invitations & Roles
  // (Master Implementation Plan §§4, 5, 6, 16)
  // ---------------------------------------------------------------------------
  app.get("/v1/identity/organizations", async (req) => {
    const identity = await requireFederatedIdentity(req);
    const organizations = identity.identityId
      ? await opts.service.listIdentityOrganizations(identity.identityId)
      : [];
    return {
      identity_id: identity.identityId,
      active_tenant_id: req.cpSession.tenantId ?? null,
      organizations,
    };
  });

  app.post(
    "/v1/organizations",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const identity = await requireFederatedIdentity(req);
      if (process.env.NODE_ENV === "production") {
        const maxMfaAgeMs = (opts.oidc?.maxMfaAgeSeconds ?? 900) * 1000;
        const nowMs = clockNow();
        const freshMfa = Boolean(
          !req.cpSession.syntheticDemoMfa &&
          identity.mfaVerifiedViaIdp &&
          Number.isSafeInteger(identity.mfaVerifiedAtMs) &&
          (identity.mfaVerifiedAtMs ?? Number.MAX_SAFE_INTEGER) <= nowMs + 60_000 &&
          nowMs - (identity.mfaVerifiedAtMs ?? 0) <= maxMfaAgeMs
        );
        if (!opts.oidc?.allowOrganizationAdministration || !freshMfa) {
          throw new HandrailError(
            "FORBIDDEN",
            "Creating an organization requires enabled organization administration and fresh IdP MFA"
          );
        }
      }
      const created = await opts.service.provisionOrganization(
        {
          identityId: identity.identityId,
          subject: identity.subject,
          mfaVerified: identity.mfaVerifiedViaIdp,
        },
        req.body
      );

      const updatedSession: HumanSession = {
        ...req.cpSession,
        userId: created.membership.user_id,
        tenantId: created.profile.tenant_id,
        identityId: identity.identityId ?? req.cpSession.identityId,
        issuer: identity.issuer ?? req.cpSession.issuer,
        role: "org_owner",
        roles: ["org_owner"],
      };
      reply.setCookie("handrail_cp_session", JSON.stringify(updatedSession), {
        path: "/",
        httpOnly: true,
        signed: true,
        sameSite: "lax",
        maxAge: 30 * 60,
        secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
      });

      return reply.code(201).send({
        organization: created.profile,
        membership: created.membership,
        default_environment: created.environment,
      });
    }
  );

  app.post(
    "/v1/identity/active-organization",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const identity = await requireFederatedIdentity(req);
      const parsed = SwitchActiveOrganizationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Valid tenant_id UUID is required");
      }
      if (!identity.identityId || !opts.store.getActiveFederatedIdentityMembership) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Membership storage is unavailable");
      }
      const nowMs = clockNow();
      const membership = await opts.store.getActiveFederatedIdentityMembership(
        parsed.data.tenant_id,
        identity.identityId,
        new Date(nowMs).toISOString()
      );
      if (!membership || membership.roles.length === 0) {
        throw new HandrailError("NOT_FOUND", "Organization membership not found or inactive");
      }

      const previousTenantId = req.cpSession.tenantId;
      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => membership.roles.includes(r)) ?? "auditor";
      const updatedSession: HumanSession = {
        ...req.cpSession,
        userId: membership.user.id,
        tenantId: parsed.data.tenant_id,
        identityId: identity.identityId,
        issuer: identity.issuer ?? req.cpSession.issuer,
        role: primaryRole,
        roles: membership.roles,
      };
      reply.setCookie("handrail_cp_session", JSON.stringify(updatedSession), {
        path: "/",
        httpOnly: true,
        signed: true,
        sameSite: "lax",
        maxAge: 30 * 60,
        secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
      });

      const switchedHuman: AuthenticatedHuman = {
        id: membership.user.id,
        tenantId: parsed.data.tenant_id,
        role: primaryRole,
        roles: membership.roles,
        mfaVerified: identity.mfaVerifiedViaIdp,
      };
      await opts.service.recordOrganizationSwitch(switchedHuman, previousTenantId);

      return {
        active_tenant_id: parsed.data.tenant_id,
        user_id: membership.user.id,
        role: primaryRole,
        roles: membership.roles,
      };
    }
  );

  app.post(
    "/v1/invitations/accept",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const identity = await requireFederatedIdentity(req);
      if (!identity.identityId) {
        throw new HandrailError("FORBIDDEN", "An authenticated federated identity is required to accept invitations");
      }
      const res = await opts.service.acceptInvitation(
        {
          identityId: identity.identityId,
          subject: identity.subject,
          verifiedEmail: identity.verifiedEmail,
        },
        req.body
      );

      // Bind the newly accepted organization into the signed session immediately.
      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => res.membership.roles.includes(r)) ?? "auditor";
      const updatedSession: HumanSession = {
        ...req.cpSession,
        userId: res.membership.user_id,
        tenantId: res.membership.tenant_id,
        identityId: identity.identityId,
        issuer: identity.issuer ?? req.cpSession.issuer,
        role: primaryRole,
        roles: res.membership.roles,
      };
      reply.setCookie("handrail_cp_session", JSON.stringify(updatedSession), {
        path: "/",
        httpOnly: true,
        signed: true,
        sameSite: "lax",
        maxAge: 30 * 60,
        secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
      });
      return res;
    }
  );

  app.get("/v1/organizations/:id", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    const organization = await opts.service.getOrganization(human, id);
    return { organization };
  });

  app.patch(
    "/v1/organizations/:id",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      const organization = await opts.service.updateOrganization(human, id, req.body);
      return { organization };
    }
  );

  app.post(
    "/v1/organizations/:id/lifecycle",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      return opts.service.transitionOrganizationLifecycle(human, id, req.body);
    }
  );

  app.get("/v1/organizations/:id/members", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    const q = req.query as { cursor?: string; limit?: string };
    const limit = q.limit ? Number.parseInt(q.limit, 10) : undefined;
    return opts.service.listMembers(human, id, q.cursor, Number.isFinite(limit) ? limit : undefined);
  });

  app.patch(
    "/v1/organizations/:id/members/:memberId",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id, memberId } = req.params as { id: string; memberId: string };
      return opts.service.updateMemberStatus(human, id, memberId, req.body);
    }
  );

  app.delete(
    "/v1/organizations/:id/members/:memberId",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id, memberId } = req.params as { id: string; memberId: string };
      const body = (req.body ?? {}) as { reason?: string };
      return opts.service.updateMemberStatus(human, id, memberId, {
        status: "revoked",
        reason: body.reason || "Membership revoked by administrator",
      });
    }
  );

  app.get("/v1/organizations/:id/members/:memberId/roles", async (req) => {
    const human = await requireHuman(req);
    const { id, memberId } = req.params as { id: string; memberId: string };
    return opts.service.listMemberRoles(human, id, memberId);
  });

  app.put(
    "/v1/organizations/:id/members/:memberId/roles",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id, memberId } = req.params as { id: string; memberId: string };
      return opts.service.setMemberRoles(human, id, memberId, req.body);
    }
  );

  app.delete(
    "/v1/organizations/:id/members/:memberId/roles/:role",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id, memberId, role } = req.params as { id: string; memberId: string; role: string };
      return opts.service.revokeMemberRole(human, id, memberId, role, req.body);
    }
  );

  app.post(
    "/v1/organizations/:id/invitations",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      const res = await opts.service.createInvitation(human, id, req.body);
      let queued = false;
      if (opts.notificationQueue && opts.invitationAcceptBaseUrl) {
        const org = await opts.service.getOrganization(human, id);
        const msg = renderInvitationEmail(
          {
            invitationId: res.invitation.id,
            organizationName: org.name,
            recipientEmail: res.invitation.email_normalized,
            roles: res.invitation.roles,
            acceptBaseUrl: opts.invitationAcceptBaseUrl,
            rawToken: res.delivery_token,
            expiresAtIso: res.invitation.expires_at,
          },
          { allowHttpLoopback: process.env.NODE_ENV !== "production" }
        );
        opts.notificationQueue.enqueueInvitation({ tenantId: human.tenantId, message: msg });
        queued = true;
      }
      // Security hardening: in production with an encrypted notification queue configured,
      // never echo the raw one-time invitation token in the HTTP response body.
      if (process.env.NODE_ENV === "production" && queued) {
        return reply.code(201).send({
          invitation: res.invitation,
          delivery_queued: true,
          notice: "Invitation queued for encrypted delivery. Raw token is not returned in production API responses.",
        });
      }
      return reply.code(201).send({ ...res, delivery_queued: queued });
    }
  );

  app.get("/v1/organizations/:id/notifications", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin", "auditor")) {
      throw new HandrailError("FORBIDDEN", "Insufficient role to view notification delivery records");
    }
    const envelopes = opts.notificationQueue ? opts.notificationQueue.listEnvelopes(human.tenantId) : [];
    return {
      notifications: envelopes.map((e) => ({
        id: e.id,
        kind: e.kind,
        status: e.status,
        key_id: e.kid,
        created_at: e.createdAt,
        expires_at: e.expiresAt,
        delivered_at: e.deliveredAt,
        attempts: e.attempts,
      })),
    };
  });

  app.get("/v1/organizations/:id/invitations", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    const q = req.query as { cursor?: string; limit?: string };
    const limit = q.limit ? Number.parseInt(q.limit, 10) : undefined;
    return opts.service.listInvitations(human, id, q.cursor, Number.isFinite(limit) ? limit : undefined);
  });

  app.post(
    "/v1/organizations/:id/invitations/:inviteId/revoke",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id, inviteId } = req.params as { id: string; inviteId: string };
      return opts.service.revokeInvitation(human, id, inviteId, req.body);
    }
  );

  app.get("/v1/organizations/:id/audit", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    const q = req.query as { cursor?: string; limit?: string };
    const cursor = q.cursor !== undefined ? Number.parseInt(q.cursor, 10) : undefined;
    const limit = q.limit !== undefined ? Number.parseInt(q.limit, 10) : undefined;
    if ((cursor !== undefined && !Number.isFinite(cursor)) || (limit !== undefined && !Number.isFinite(limit))) {
      throw new HandrailError("INVALID_REQUEST", "cursor and limit must be integers");
    }
    return opts.service.listOrganizationAudit(human, id, cursor, limit);
  });

  // ---------------------------------------------------------------------------
  // Metering, Quotas, Subscriptions & Verified Billing Webhooks (Master Plan §8)
  // Commercial state NEVER grants RBAC roles or enables Gate G7 customer writes.
  // ---------------------------------------------------------------------------
  app.get("/v1/organizations/:id/usage", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    const sub = subscriptionManager.sweepExpiredGracePeriods(human.tenantId);
    const plan = subscriptionManager.getPlan(sub.plan_code);
    const periodKey = new Date(clockNow()).toISOString().slice(0, 7);
    const periodStartIso = `${periodKey}-01T00:00:00.000Z`;
    const durableTotals: Record<string, number> = opts.store.summarizeDurableUsage
      ? await opts.store.summarizeDurableUsage(human.tenantId, periodStartIso).catch(() => ({}) as Record<string, number>)
      : {};
    const memTotals = usageLedger.summarizeByTenant(human.tenantId);
    const mergedTotals: Record<string, number> = { ...memTotals };
    for (const [metric, total] of Object.entries(durableTotals)) {
      mergedTotals[metric] = Math.max(mergedTotals[metric] ?? 0, total);
    }
    return {
      tenant_id: human.tenantId,
      period_key: periodKey,
      plan_code: plan.plan_code,
      plan_version: plan.plan_version,
      monthly_proposal_quota: plan.monthly_proposal_quota,
      committed_proposals: Math.max(
        quotaManager.getCommitted(human.tenantId, "proposal.submitted", periodKey),
        mergedTotals["proposal.submitted"] ?? 0
      ),
      totals_by_metric: mergedTotals,
      recent_events: usageLedger.listByTenant(human.tenantId).slice(-50),
      target_writes_authorized: false,
    };
  });

  app.get("/v1/organizations/:id/subscription", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    const subscription = subscriptionManager.sweepExpiredGracePeriods(human.tenantId);
    const plan = subscriptionManager.getPlan(subscription.plan_code);
    const activeHumanSeats = await opts.store.countActiveHumanSeats?.(human.tenantId) ?? null;
    return {
      subscription,
      plan,
      active_human_seats: activeHumanSeats,
      billing_audit: subscriptionManager.listAudit(human.tenantId),
      g7_customer_writes_enabled: Boolean(opts.oidc?.allowProductionApprovals),
    };
  });

  await app.register(async (webhookScope) => {
    webhookScope.removeContentTypeParser("application/json");
    webhookScope.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
      done(null, body);
    });
    webhookScope.post("/v1/billing/webhooks/:provider", async (req) => {
      const { provider } = req.params as { provider: string };
      const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }
      const res = subscriptionManager.processWebhook(provider, { rawBody, headers });
      if (!res.duplicate && opts.store.appendTenantAuditEvent) {
        try {
          await opts.store.appendTenantAuditEvent({
            id: randomUUID(),
            tenant_id: res.event.tenant_id,
            aggregate_id: res.event.tenant_id,
            event_type: `billing.${res.event.event_type}`,
            actor_id: `billing:${provider}`,
            actor_role: "system",
            payload: {
              provider,
              provider_event_id: res.event.provider_event_id,
              subscription_state: res.subscription.state,
              plan_code: res.subscription.plan_code,
              target_writes_authorized: false,
            },
            occurred_at: new Date(clockNow()).toISOString(),
          });
        } catch {
          // Do not fail webhook acknowledgement if tenant audit append is unavailable in isolated tests.
        }
      }
      return {
        received: true,
        duplicate: res.duplicate,
        subscription_state: res.subscription.state,
        plan_code: res.subscription.plan_code,
        read_only_enforced: res.subscription.read_only_enforced,
        target_writes_authorized: false,
      };
    });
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
    const body = (req.body ?? {}) as { bundle_version?: unknown };
    const bundleVersion =
      typeof body.bundle_version === "number" &&
      Number.isInteger(body.bundle_version) &&
      body.bundle_version >= 1
        ? body.bundle_version
        : 1;
    return opts.service.edgeHeartbeat({
      edge_id: edge.edgeId,
      tenant_id: edge.tenantId,
      environment_id: edge.environmentId,
      bundle_version: bundleVersion,
    });
  });

  app.post("/edge/v1/work/claim", async (req, reply) => {
    const edge = await requireEdge(req);
    const body = (req.body ?? {}) as { lease_ttl_ms?: number; wait_ms?: number };
    const waitMs = Math.min(25_000, Math.max(0, Number(body.wait_ms ?? 0) || 0));
    const leaseTtlMs =
      body.lease_ttl_ms !== undefined
        ? Math.min(300_000, Math.max(5_000, Number(body.lease_ttl_ms) || 30_000))
        : 30_000;
    const deadline = performance.now() + waitMs;

    const ac = new AbortController();
    const onClose = () => ac.abort();
    req.raw.once("close", onClose);
    try {
      while (true) {
        const assignment = await opts.service.edgeClaimWork(
          edge.tenantId,
          edge.environmentId,
          edge.edgeId,
          leaseTtlMs,
          edge.shadowOnly
        );
        if (assignment) return assignment;
        const remaining = deadline - performance.now();
        if (remaining <= 0 || ac.signal.aborted) {
          return reply.code(204).send();
        }
        await wakeupHub.waitForWakeup(edge.tenantId, edge.environmentId, remaining, ac.signal);
      }
    } finally {
      req.raw.off("close", onClose);
    }
  });

  app.get("/edge/v1/work/stream", async (req, reply) => {
    const edge = await requireEdge(req);
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    let closed = false;
    const safeWrite = (chunk: string) => {
      if (closed || reply.raw.writableEnded || reply.raw.destroyed) return;
      try {
        reply.raw.write(chunk);
      } catch {
        cleanup();
      }
    };

    const unsubscribe = wakeupHub.subscribe(edge.tenantId, edge.environmentId, (payload) => {
      safeWrite(`event: work_available\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    const keepalive = setInterval(() => {
      safeWrite(": ping\n\n");
    }, 15_000);
    keepalive.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      unsubscribe();
    };
    safeWrite(`: connected edge=${edge.edgeId}\n\n`);
    req.raw.once("close", cleanup);
    req.raw.once("error", cleanup);
    reply.raw.once("close", cleanup);
    reply.raw.once("error", cleanup);
  });

  app.post("/edge/v1/tasks/:id/ack", async (req) => {
    const edge = await requireEdge(req);
    const { id } = req.params as { id: string };
    return opts.service.edgeAckTask(edge.tenantId, id, req.body, {
      edgeId: edge.edgeId,
      environmentId: edge.environmentId,
    });
  });

  app.post("/edge/v1/work/complete", async (req) => {
    const edge = await requireEdge(req);
    const parsed = EdgeWorkCompletionSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid Edge completion payload", parsed.error.issues);
    }
    const payload = parsed.data as EdgeWorkCompletionPayload;
    const result = await opts.service.edgeCompleteWork(edge.tenantId, payload, {
      edgeId: edge.edgeId,
      environmentId: edge.environmentId,
      shadowOnly: edge.shadowOnly,
    });
    if (payload.outcome === "APPLIED") {
      telemetry.inc("handrail_executions_applied_total");
      await recordUsageEventSafe({
        tenantId: edge.tenantId,
        idempotencyKey: `execution:${payload.proposal_id}:${payload.lease_id}`,
        eventType: "execution.verified",
        eventTime: new Date(clockNow()).toISOString(),
        source: "edge-gateway",
        dimensions: { edge_id: edge.edgeId, task_type: payload.task_type },
      });
    } else if (payload.outcome === "STALE") telemetry.inc("handrail_executions_stale_total");
    else if (payload.outcome === "FAILED") telemetry.inc("handrail_executions_failed_total");
    else if (payload.outcome === "UNDONE") telemetry.inc("handrail_undo_completed_total");
    else if (payload.outcome === "UNDO_BLOCKED") telemetry.inc("handrail_undo_blocked_total");
    else if (payload.outcome === "RECONCILIATION_REQUIRED") {
      telemetry.inc("handrail_reconciliation_required_total");
      wakeupHub.notify(edge.tenantId, edge.environmentId);
    }
    return result;
  });

  return app;
}
