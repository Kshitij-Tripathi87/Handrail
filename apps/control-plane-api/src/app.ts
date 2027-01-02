import { EventEmitter } from "node:events";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import csrf from "@fastify/csrf-protection";
import helmet from "@fastify/helmet";
import { randomUUID } from "node:crypto";
import { HandrailError, HUMAN_ROLE_PRIORITY, type RbacRole } from "@handrail/contracts";
import { QuotaReservationManager, SubscriptionManager, UsageLedger } from "@handrail/billing";
import type { EncryptedNotificationQueue } from "@handrail/notifications";
import {
  createTraceContext,
  formatTraceparent,
  HandrailTelemetry,
  parseTraceparent,
  type TraceContext,
} from "@handrail/observability";
import {
  ControlPlaneService,
  decryptSecretEnvelope,
  resolveSecretValue,
  timingSafeStringEqual,
  type AuthenticatedAgent,
  type AuthenticatedHuman,
  type ControlPlaneStore,
} from "@handrail/proposal-domain";
import { OidcClient, type OidcConfig } from "./oidc.js";
import type { ControlPlaneRouteContext, HumanSession } from "./routes/context.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerProposalRoutes } from "./routes/proposals.js";
import { registerAgentRunRoutes } from "./routes/agent-runs.js";
import { registerDelegationRoutes } from "./routes/delegations.js";
import { registerOperationsRoutes } from "./routes/operations.js";
import { registerOrganizationRoutes } from "./routes/organizations.js";
import { registerBillingRoutes } from "./routes/billing.js";
import { registerConsoleRoutes } from "./routes/console.js";
import { registerIntegrationRoutes } from "./routes/integrations.js";
import { registerAlertRoutes } from "./routes/alerts.js";
import { registerEdgeRoutes } from "./routes/edge.js";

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
  /** Optional deterministic epoch-ms clock shared across session, rate-limit, quota, and OIDC checks. */
  now?: () => number;
  edgeTokensByToken?: Record<string, { edgeId: string; tenantId: string; environmentId: string; shadowOnly?: boolean }>;
  oidc?: OidcConfig;
  /** Optional AES-256-GCM key material for per-org encrypted OIDC client secrets (defaults to HANDRAIL_OIDC_SECRET_ENCRYPTION_KEY). */
  oidcSecretEncryptionKey?: string;
  /** Default OIDC callback URL used by per-org OIDC providers when global opts.oidc is omitted. */
  oidcDefaultRedirectUri?: string;
  /** Test-only override allowing http:// loopback issuers for per-org OIDC providers (ignored in production). */
  allowHttpOrgOidcForTests?: boolean;
  /** Test-only fetch implementation override for per-org OIDC discovery/token/JWKS calls. */
  oidcFetchFn?: typeof fetch;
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
  const oidcSecretEncryptionKey =
    opts.oidcSecretEncryptionKey ?? resolveSecretValue(process.env, "HANDRAIL_OIDC_SECRET_ENCRYPTION_KEY");
  // OIDC, session, quota, and rate-limit timing share the configured clock; production defaults to wall time.
  const clockNow = () => opts.now?.() ?? opts.oidc?.now?.() ?? Date.now();
  const nowDate = () => new Date(clockNow());

  async function resolveOidcClientForRequest(params?: {
    orgSlug?: string;
    tenantId?: string;
    requestOrigin?: string;
  }): Promise<{
    client: OidcClient;
    issuer: string;
    tenantId: string;
    perOrg: boolean;
    allowOrganizationAdministration: boolean;
  }> {
    const orgSlug = params?.orgSlug?.trim().toLowerCase();
    const tenantId = params?.tenantId?.trim();
    if (orgSlug || tenantId) {
      const provider = orgSlug
        ? await opts.store.lookupOrgOidcProviderBySlug?.(orgSlug)
        : tenantId
          ? await opts.store.lookupOrgOidcProviderByTenant?.(tenantId)
          : null;
      if (!provider || !provider.enabled) {
        throw new HandrailError("NOT_FOUND", "Organization SSO identity provider is not configured or disabled");
      }
      const configuredRedirect =
        process.env.HANDRAIL_OIDC_REDIRECT_URI ??
        opts.oidcDefaultRedirectUri ??
        opts.oidc?.redirectUri;
      const isConfiguredLoopback = Boolean(
        configuredRedirect && /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\//i.test(configuredRedirect)
      );
      const devLoopbackCallback =
        process.env.NODE_ENV !== "production" &&
        params?.requestOrigin &&
        (!configuredRedirect || isConfiguredLoopback)
          ? `${params.requestOrigin}/auth/oidc/callback`
          : undefined;
      const redirectUri =
        devLoopbackCallback ??
        configuredRedirect ??
        (process.env.NODE_ENV === "production" ? "" : "http://127.0.0.1:4000/auth/oidc/callback");
      if (!redirectUri) {
        throw new HandrailError("POLICY_UNAVAILABLE", "OIDC redirect URI is not configured on this Control Plane");
      }
      const decryptedSecret = provider.client_secret_enc
        ? decryptSecretEnvelope(provider.client_secret_enc, oidcSecretEncryptionKey)
        : undefined;
      const perOrgClient = new OidcClient({
        issuer: provider.issuer,
        clientId: provider.client_id,
        clientSecret: decryptedSecret,
        redirectUri,
        tenantId: provider.tenant_id,
        authorizationEndpoint: provider.authorization_endpoint ?? undefined,
        tokenEndpoint: provider.token_endpoint ?? undefined,
        jwksUri: provider.jwks_uri ?? undefined,
        scopes: provider.scopes,
        roleClaim: provider.role_claim,
        allowedMfaAcrValues: provider.allowed_mfa_acr_values,
        allowOrganizationAdministration: true,
        allowProductionApprovals: Boolean(opts.oidc?.allowProductionApprovals),
        maxMfaAgeSeconds: opts.oidc?.maxMfaAgeSeconds,
        maxIdTokenAgeSeconds: opts.oidc?.maxIdTokenAgeSeconds,
        allowHttpIssuer: process.env.NODE_ENV !== "production" && Boolean(opts.allowHttpOrgOidcForTests ?? opts.oidc?.allowHttpIssuer),
        fetchFn: opts.oidcFetchFn ?? opts.oidc?.fetchFn,
        now: clockNow,
      });
      return {
        client: perOrgClient,
        issuer: provider.issuer,
        tenantId: provider.tenant_id,
        perOrg: true,
        allowOrganizationAdministration: true,
      };
    }

    if (!oidcClient || !opts.oidc) {
      throw new HandrailError("POLICY_UNAVAILABLE", "OIDC identity provider is not configured");
    }
    return {
      client: oidcClient,
      issuer: opts.oidc.issuer,
      tenantId: opts.oidc.tenantId,
      perOrg: false,
      allowOrganizationAdministration: Boolean(opts.oidc.allowOrganizationAdministration),
    };
  }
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

  const isProdBoot = process.env.NODE_ENV === "production";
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
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        upgradeInsecureRequests: isProdBoot ? [] : null,
      },
    },
    frameguard: { action: "deny" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin" },
    crossOriginResourcePolicy: { policy: "same-origin" },
    permittedCrossDomainPolicies: { permittedPolicies: "none" },
    hsts: isProdBoot ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  });

  // In-memory bounded revocation cache layered with durable store `revoked_sessions`
  // so logout and session rotation invalidate replayed cookies immediately.
  const revokedSessionCache = new Map<string, number>();
  const authRateBuckets = new Map<string, number[]>();

  async function revokeHumanSession(session: HumanSession | undefined, reason: string): Promise<void> {
    const sid = session?.sessionId;
    if (!sid || typeof sid !== "string" || sid.trim().length === 0) return;
    const nowMs = clockNow();
    const expiresAtMs =
      typeof session.expiresAtMs === "number" && Number.isSafeInteger(session.expiresAtMs) && session.expiresAtMs > nowMs
        ? session.expiresAtMs
        : nowMs + 30 * 60 * 1000;
    revokedSessionCache.set(sid, expiresAtMs);
    if (revokedSessionCache.size > 4096) {
      for (const [key, exp] of revokedSessionCache.entries()) {
        if (exp <= nowMs) revokedSessionCache.delete(key);
      }
    }
    if (opts.store.revokeSession) {
      await opts.store.revokeSession({
        sessionId: sid,
        tenantId: session.tenantId ?? null,
        userId: session.userId ?? session.subject ?? null,
        reason,
        revokedAtIso: new Date(nowMs).toISOString(),
        expiresAtIso: new Date(expiresAtMs).toISOString(),
      });
    }
  }

  async function revokeAllUserSessions(tenantId: string, userId: string, reason: string): Promise<void> {
    if (!opts.store.revokeUserSessions) return;
    const nowMs = clockNow();
    const existingWatermarkMs = opts.store.getUserSessionsRevokedBefore
      ? await opts.store.getUserSessionsRevokedBefore(tenantId, userId, new Date(nowMs).toISOString())
      : null;
    // Monotonic watermark: if a same-millisecond re-login bumped issuedAtMs past an earlier
    // watermark, advance the new watermark so every prior session is strictly invalidated.
    const effectiveRevokedAtMs =
      existingWatermarkMs !== null ? Math.max(nowMs, existingWatermarkMs + 1) : nowMs;
    await opts.store.revokeUserSessions({
      tenantId,
      userId,
      reason,
      revokedAtIso: new Date(effectiveRevokedAtMs).toISOString(),
      expiresAtIso: new Date(effectiveRevokedAtMs + 30 * 60 * 1000).toISOString(),
    });
  }

  async function isHumanSessionRevoked(sessionId: string | undefined): Promise<boolean> {
    if (!sessionId || typeof sessionId !== "string") return false;
    const nowMs = clockNow();
    const cachedExp = revokedSessionCache.get(sessionId);
    if (cachedExp !== undefined) {
      if (cachedExp > nowMs) return true;
      revokedSessionCache.delete(sessionId);
    }
    if (opts.store.isSessionRevoked) {
      const revoked = await opts.store.isSessionRevoked(sessionId, new Date(nowMs).toISOString());
      if (revoked) {
        revokedSessionCache.set(sessionId, nowMs + 30 * 60 * 1000);
        return true;
      }
    }
    return false;
  }

  async function assertAuthRateLimit(bucketKey: string, maxRequests: number, windowMs: number): Promise<void> {
    const nowMs = clockNow();
    // Prefer durable multi-replica token bucket when auth_rate_limits table is available.
    if (opts.store.consumeAuthRateLimit) {
      const durable = await opts.store.consumeAuthRateLimit({
        bucketKey,
        capacity: maxRequests,
        refillPerSecond: maxRequests / Math.max(1, windowMs / 1000),
        cost: 1,
        nowMs,
      });
      if (durable !== null) {
        if (!durable.allowed) {
          throw new HandrailError(
            "RATE_LIMITED",
            "Too many authentication attempts; please wait before retrying",
            { retry_after_ms: Math.max(1_000, durable.retryAfterMs) }
          );
        }
        return;
      }
    }

    const cutoff = nowMs - windowMs;
    const existing = authRateBuckets.get(bucketKey) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterMs = Math.max(1_000, oldest + windowMs - nowMs);
      authRateBuckets.set(bucketKey, recent);
      throw new HandrailError(
        "RATE_LIMITED",
        "Too many authentication attempts; please wait before retrying",
        { retry_after_ms: retryAfterMs }
      );
    }
    recent.push(nowMs);
    authRateBuckets.set(bucketKey, recent);
    if (authRateBuckets.size > 10_000) {
      for (const [key, timestamps] of authRateBuckets.entries()) {
        if (timestamps.length === 0 || (timestamps[timestamps.length - 1] ?? 0) <= cutoff) {
          authRateBuckets.delete(key);
        }
      }
    }
  }

  async function assertTenantMutationRateLimit(
    tenantId: string,
    bucketKey: string,
    capacity: number,
    refillPerSecond: number
  ): Promise<void> {
    const nowMs = clockNow();
    const decision = await opts.store.consumeRateLimit({
      tenantId,
      bucketKey,
      capacity,
      refillPerSecond,
      cost: 1,
      nowMs,
    });
    if (!decision.allowed) {
      throw new HandrailError(
        "RATE_LIMITED",
        "Too many sensitive control-plane requests; please retry shortly",
        { retry_after_ms: Math.max(1_000, decision.retryAfterMs) }
      );
    }
  }

  async function resolveFreshSessionIssuedAtMs(
    tenantId: string | undefined,
    userId: string | undefined,
    nowMs: number
  ): Promise<number> {
    if (!tenantId || !userId || !opts.store.getUserSessionsRevokedBefore) {
      return nowMs;
    }
    const revokedBeforeMs = await opts.store.getUserSessionsRevokedBefore(
      tenantId,
      userId,
      new Date(nowMs).toISOString()
    );
    if (revokedBeforeMs !== null && nowMs <= revokedBeforeMs) {
      return revokedBeforeMs + 1;
    }
    return nowMs;
  }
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

    // Fetch Metadata CSRF defense-in-depth for cookie-authenticated browser mutations.
    // External webhook deliveries and Bearer-authenticated machine calls are unaffected.
    const method = req.method.toUpperCase();
    const urlPath = req.url.split("?")[0] ?? "";
    const isMutating = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
    const isProtectedApi = urlPath.startsWith("/auth/") || urlPath.startsWith("/v1/");
    const isWebhook = urlPath.startsWith("/v1/billing/webhooks/");
    const isBearer = typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ");
    if (isMutating && isProtectedApi && !isWebhook && !isBearer) {
      const secFetchSite = req.headers["sec-fetch-site"];
      if (typeof secFetchSite === "string" && secFetchSite.toLowerCase() === "cross-site") {
        throw new HandrailError("FORBIDDEN", "Cross-site browser mutations are blocked by Fetch Metadata policy");
      }
    }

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
    if (!reply.getHeader("permissions-policy")) {
      reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    }
    const urlPath = req.url.split("?")[0] ?? "";
    if (urlPath.startsWith("/auth/") || urlPath.startsWith("/v1/")) {
      if (!reply.getHeader("cache-control")) {
        reply.header("Cache-Control", "private, no-store, max-age=0");
      }
      if (!reply.getHeader("pragma")) {
        reply.header("Pragma", "no-cache");
      }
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
    if (await isHumanSessionRevoked(sess.sessionId)) {
      throw new HandrailError("UNAUTHENTICATED", "Human session has been revoked; please sign in again");
    }
    if (opts.store.getUserSessionsRevokedBefore) {
      const revokedBeforeMs = await opts.store.getUserSessionsRevokedBefore(
        sess.tenantId,
        sess.userId,
        new Date(nowMs).toISOString()
      );
      if (revokedBeforeMs !== null && (sess.issuedAtMs ?? 0) <= revokedBeforeMs) {
        throw new HandrailError("UNAUTHENTICATED", "Human session has been revoked; please sign in again");
      }
    }

    if (isProd) {
      if (sess.authMethod !== "oidc") {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Production human access requires federated OIDC authentication"
        );
      }

      const globalIssuer = opts.oidc?.issuer;
      const isGlobalOidc = Boolean(oidcClient && opts.oidc && (!sess.issuer || sess.issuer === globalIssuer));
      let effectiveIssuer: string;
      let orgAdminAllowed: boolean;
      if (isGlobalOidc && opts.oidc) {
        effectiveIssuer = opts.oidc.issuer;
        orgAdminAllowed = Boolean(opts.oidc.allowOrganizationAdministration);
      } else {
        const orgProvider = await opts.store.lookupOrgOidcProviderByTenant?.(sess.tenantId);
        if (!orgProvider || !orgProvider.enabled || !sess.issuer || orgProvider.issuer !== sess.issuer) {
          throw new HandrailError(
            "UNAUTHENTICATED",
            "Organization OIDC provider has been disabled or changed; please sign in again"
          );
        }
        effectiveIssuer = orgProvider.issuer;
        orgAdminAllowed = true;
      }

      const maxMfaAgeMs = (opts.oidc?.maxMfaAgeSeconds ?? 900) * 1000;
      const mfaVerifiedAtMs = sess.mfaVerifiedAtMs;
      const freshIdpMfa = Boolean(
        !sess.syntheticDemoMfa &&
        sess.mfaVerifiedViaIdp &&
        Number.isSafeInteger(mfaVerifiedAtMs) &&
        (mfaVerifiedAtMs ?? Number.MAX_SAFE_INTEGER) <= nowMs + 60_000 &&
        nowMs - (mfaVerifiedAtMs ?? 0) <= maxMfaAgeMs
      );

      if (options.requireWriteAuthority && (!opts.oidc?.allowProductionApprovals || !freshIdpMfa)) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Customer target writes remain disabled until Gate G7 is approved and a fresh IdP MFA step-up is present"
        );
      }
      if (options.requireControlPlaneAdmin && (!orgAdminAllowed || !freshIdpMfa)) {
        throw new HandrailError(
          "FORBIDDEN",
          "Control Plane administration requires enabled organization membership roles and a fresh IdP MFA step-up"
        );
      }

      if (!orgAdminAllowed) {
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
      const identityId = await findIdentityId.call(opts.store, effectiveIssuer, subject);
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
      const globalIssuer = opts.oidc?.issuer;
      const isGlobalOidc = Boolean(opts.oidc && (!sess.issuer || sess.issuer === globalIssuer));
      let devOidcIssuer = globalIssuer;
      let devOrgAdmin = Boolean(opts.oidc?.allowOrganizationAdministration);
      if (!isGlobalOidc && sess.issuer) {
        const orgProvider = await opts.store.lookupOrgOidcProviderByTenant?.(sess.tenantId);
        if (!orgProvider || !orgProvider.enabled || orgProvider.issuer !== sess.issuer) {
          throw new HandrailError(
            "UNAUTHENTICATED",
            "Organization OIDC provider has been disabled or changed; please sign in again"
          );
        }
        devOidcIssuer = orgProvider.issuer;
        devOrgAdmin = true;
      }

      if (
        devOrgAdmin &&
        devOidcIssuer &&
        typeof opts.store.findActiveFederatedIdentityId === "function" &&
        typeof opts.store.getActiveFederatedIdentityMembership === "function"
      ) {
        const subject = sess.subject ?? sess.userId;
        const identityId = await opts.store.findActiveFederatedIdentityId(devOidcIssuer, subject);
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
      if (m) {
        if (m.membership_status !== "active") {
          throw new HandrailError("UNAUTHENTICATED", "Tenant membership is inactive or revoked");
        }
        if (m.roles.length > 0) {
          roles = m.roles;
        } else if (m.membership_id !== null) {
          throw new HandrailError("FORBIDDEN", "No active role is assigned to this tenant membership");
        } else if (opts.store.listMemberRoles) {
          const historicalBindings = await opts.store.listMemberRoles(sess.tenantId, user.id);
          if (historicalBindings.length > 0) {
            throw new HandrailError("FORBIDDEN", "No active role is assigned to this tenant membership");
          }
        }
      }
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
    if (await isHumanSessionRevoked(sess.sessionId)) {
      throw new HandrailError("UNAUTHENTICATED", "Identity session has been revoked; please sign in again");
    }
    let issuer: string | null;
    if (process.env.NODE_ENV === "production") {
      if (sess.authMethod !== "oidc") {
        throw new HandrailError("POLICY_UNAVAILABLE", "Production identity access requires federated OIDC authentication");
      }
      if (opts.oidc && (!sess.issuer || sess.issuer === opts.oidc.issuer)) {
        issuer = opts.oidc.issuer;
      } else if (sess.tenantId && sess.issuer) {
        const orgProvider = await opts.store.lookupOrgOidcProviderByTenant?.(sess.tenantId);
        if (!orgProvider || !orgProvider.enabled || orgProvider.issuer !== sess.issuer) {
          throw new HandrailError("UNAUTHENTICATED", "Session identity issuer does not match an active OIDC provider");
        }
        issuer = orgProvider.issuer;
      } else {
        throw new HandrailError("UNAUTHENTICATED", "Session identity issuer does not match configured OIDC provider");
      }
    } else if (
      sess.authMethod === "oidc" &&
      sess.tenantId &&
      sess.issuer &&
      sess.issuer !== opts.oidc?.issuer
    ) {
      const orgProvider = await opts.store.lookupOrgOidcProviderByTenant?.(sess.tenantId);
      if (!orgProvider || !orgProvider.enabled || orgProvider.issuer !== sess.issuer) {
        throw new HandrailError(
          "UNAUTHENTICATED",
          "Organization OIDC provider has been disabled or changed; please sign in again"
        );
      }
      issuer = orgProvider.issuer;
    } else {
      issuer = sess.issuer ?? opts.oidc?.issuer ?? null;
    }
    if (issuer && opts.store.findActiveFederatedIdentityId) {
      const identityId = await opts.store.findActiveFederatedIdentityId(issuer, sess.subject);
      if (!identityId) {
        throw new HandrailError("UNAUTHENTICATED", "Federated identity is inactive or disabled");
      }
      const verifiedEmail = opts.store.getIdentityVerifiedEmail
        ? await opts.store.getIdentityVerifiedEmail(identityId)
        : (sess.verifiedEmail ?? null);
      const localDevMfa =
        process.env.NODE_ENV !== "production" && sess.authMethod === "local_dev" && Boolean(sess.mfaVerified);
      return {
        identityId,
        subject: sess.subject,
        issuer,
        verifiedEmail,
        mfaVerifiedViaIdp: Boolean(sess.mfaVerifiedViaIdp) || localDevMfa,
        mfaVerifiedAtMs: sess.mfaVerifiedAtMs ?? (localDevMfa ? sess.issuedAtMs : undefined),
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


  const routeCtx: ControlPlaneRouteContext = {
    opts,
    telemetry,
    wakeupHub,
    oidcClient,
    resolveOidcClientForRequest,
    oidcSecretEncryptionKey,
    clockNow,
    nowDate,
    usageLedger,
    quotaManager,
    subscriptionManager,
    requireAgent,
    requireHuman,
    requireFederatedIdentity,
    requireCsrf,
    csrfUserInfo,
    revokeHumanSession,
    revokeAllUserSessions,
    isHumanSessionRevoked,
    resolveFreshSessionIssuedAtMs,
    assertAuthRateLimit,
    assertTenantMutationRateLimit,
    requireEdge,
    recordUsageEventSafe,
  };

  registerAuthRoutes(app, routeCtx);
  registerProposalRoutes(app, routeCtx);
  registerAgentRunRoutes(app, routeCtx);
  registerDelegationRoutes(app, routeCtx);
  registerOperationsRoutes(app, routeCtx);
  registerOrganizationRoutes(app, routeCtx);
  await registerBillingRoutes(app, routeCtx);
  registerConsoleRoutes(app, routeCtx);
  registerIntegrationRoutes(app, routeCtx);
  registerAlertRoutes(app, routeCtx);
  registerEdgeRoutes(app, routeCtx);

  return app;
}
