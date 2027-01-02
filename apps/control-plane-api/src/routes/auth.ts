import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getHumanPermissions, HandrailError, HUMAN_ROLE_PRIORITY, type RbacRole } from "@handrail/contracts";
import { timingSafeStringEqual } from "@handrail/proposal-domain";
import { createPkceTransaction, isValidOidcPkceTransaction, sanitizeReturnToPath } from "../oidc.js";
import {
  clearHumanSessionCookies,
  humanSessionCookieOptions,
  type ControlPlaneRouteContext,
  type HumanSession,
} from "./context.js";

const LOCAL_DEV_ISSUER = "https://local-dev.handrail.local";
// Precomputed once so invalid-username and invalid-password attempts always perform
// a real bcrypt comparison (closing the username-enumeration timing oracle).
const DUMMY_BCRYPT_HASH = bcrypt.hashSync("handrail-constant-time-dummy-password-v1", 10);

const LocalLoginRequestSchema = z
  .object({
    tenant_id: z.string().uuid().optional(),
    username: z.string().trim().min(1).max(320),
    password: z.string().min(1).max(1024),
  })
  .strict();

const LocalRegisterRequestSchema = z
  .object({
    email: z.string().trim().email().max(320),
    password: z.string().min(12).max(128),
  })
  .strict();

const AuthIdentifyRequestSchema = z
  .object({
    identifier: z.string().trim().min(2).max(320),
  })
  .strict();

function assertStrongPassword(email: string, password: string): void {
  if (password.length < 12 || password.length > 128) {
    throw new HandrailError("INVALID_REQUEST", "Password must be between 12 and 128 characters");
  }
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  if (!hasUpper || !hasLower || !hasDigit || !hasSymbol) {
    throw new HandrailError(
      "INVALID_REQUEST",
      "Password must include uppercase, lowercase, a number, and a symbol"
    );
  }
  const localPart = email.split("@")[0]?.trim().toLowerCase() ?? "";
  if (localPart.length >= 3 && password.toLowerCase().includes(localPart)) {
    throw new HandrailError("INVALID_REQUEST", "Password must not contain your email username");
  }
}

const LOOPBACK_HOST_PATTERN = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i;

function wantsHtmlRedirect(acceptHeader: string | undefined): boolean {
  if (!acceptHeader) return false;
  const lower = acceptHeader.toLowerCase();
  return lower.includes("text/html") && !lower.includes("application/json");
}

function resolveDevLoopbackOrigin(hostHeader: string | undefined): string | undefined {
  if (process.env.NODE_ENV === "production" || !hostHeader) return undefined;
  const trimmed = hostHeader.trim();
  if (!LOOPBACK_HOST_PATTERN.test(trimmed)) return undefined;
  return `http://${trimmed}`;
}

export function registerAuthRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const {
    opts,
    telemetry,
    oidcClient,
    resolveOidcClientForRequest,
    clockNow,
    requireFederatedIdentity,
    requireHuman,
    csrfUserInfo,
    revokeHumanSession,
    revokeAllUserSessions,
    resolveFreshSessionIssuedAtMs,
    assertAuthRateLimit,
  } = ctx;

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
      local_registration_enabled: !isProd,
      production_mode: isProd,
      production_approvals_enabled: Boolean(opts.oidc?.allowProductionApprovals),
      organization_membership_roles_enabled: Boolean(opts.oidc?.allowOrganizationAdministration),
    };
  });

  app.get("/auth/oidc/discover", async (req) => {
    await assertAuthRateLimit(`oidc_discover:${req.ip}`, 30, 60_000);
    const q = req.query as { email?: unknown; org?: unknown };
    const rawOrg = typeof q.org === "string" ? q.org.trim().toLowerCase() : "";
    if (rawOrg.length > 0) {
      if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(rawOrg)) {
        throw new HandrailError("INVALID_REQUEST", "Organization SSO slug must be 3-63 lowercase letters, digits, or hyphens");
      }
      const match = opts.store.lookupOrgOidcProviderBySlug
        ? await opts.store.lookupOrgOidcProviderBySlug(rawOrg)
        : null;
      if (!match || !match.enabled) {
        return { sso_enabled: false, org_slug: null };
      }
      return {
        sso_enabled: true,
        org_slug: match.org_slug,
      };
    }

    if (typeof q.email !== "string") {
      throw new HandrailError("INVALID_REQUEST", "Valid email or org query parameter is required");
    }
    const trimmed = q.email.trim().toLowerCase();
    const at = trimmed.lastIndexOf("@");
    if (at <= 0 || at >= trimmed.length - 3) {
      throw new HandrailError("INVALID_REQUEST", "Valid email query parameter is required");
    }
    const domain = trimmed.slice(at + 1);
    const match = opts.store.discoverOrgOidcProviderByEmailDomain
      ? await opts.store.discoverOrgOidcProviderByEmailDomain(domain)
      : null;
    if (!match) {
      return { sso_enabled: false, org_slug: null };
    }
    return {
      sso_enabled: true,
      org_slug: match.org_slug,
    };
  });

  app.post("/auth/identify", async (req) => {
    await assertAuthRateLimit(`auth_identify:${req.ip}`, 30, 60_000);
    const parsed = AuthIdentifyRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Enter a valid work email or organization slug");
    }
    const raw = parsed.data.identifier.trim().toLowerCase();
    const isProd = process.env.NODE_ENV === "production";

    if (!raw.includes("@")) {
      if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(raw)) {
        throw new HandrailError("INVALID_REQUEST", "Enter a valid work email or organization slug");
      }
      const match = opts.store.lookupOrgOidcProviderBySlug
        ? await opts.store.lookupOrgOidcProviderBySlug(raw)
        : null;
      if (match && match.enabled) {
        return {
          identifier_kind: "org_slug" as const,
          sso_enabled: true,
          org_slug: match.org_slug,
          next_step: "sso" as const,
        };
      }
      return {
        identifier_kind: "org_slug" as const,
        sso_enabled: false,
        org_slug: null,
        next_step: "sso_unavailable" as const,
      };
    }

    const emailCheck = z.string().email().safeParse(raw);
    if (!emailCheck.success) {
      throw new HandrailError("INVALID_REQUEST", "Enter a valid work email address");
    }
    const domain = raw.slice(raw.lastIndexOf("@") + 1);
    const ssoMatch = opts.store.discoverOrgOidcProviderByEmailDomain
      ? await opts.store.discoverOrgOidcProviderByEmailDomain(domain)
      : null;

    if (ssoMatch) {
      return {
        identifier_kind: "email" as const,
        sso_enabled: true,
        org_slug: ssoMatch.org_slug,
        next_step: "sso" as const,
      };
    }

    if (isProd) {
      return {
        identifier_kind: "email" as const,
        sso_enabled: false,
        org_slug: null,
        next_step: "sso_unavailable" as const,
      };
    }

    const existingCred = opts.store.getLocalDevCredentialByEmail
      ? await opts.store.getLocalDevCredentialByEmail(raw)
      : null;
    return {
      identifier_kind: "email" as const,
      sso_enabled: false,
      org_slug: null,
      next_step: existingCred ? ("signin" as const) : ("register" as const),
    };
  });

  app.get("/auth/oidc/start", async (req, reply) => {
    await assertAuthRateLimit(`oidc_start:${req.ip}`, 30, 60_000);
    const q = req.query as { return_to?: unknown; org?: unknown; tenant_id?: unknown };
    const orgSlug = typeof q.org === "string" && q.org.trim().length > 0 ? q.org.trim() : undefined;
    const tenantId = typeof q.tenant_id === "string" && q.tenant_id.trim().length > 0 ? q.tenant_id.trim() : undefined;
    const requestOrigin = resolveDevLoopbackOrigin(req.headers.host);
    let resolved: Awaited<ReturnType<typeof resolveOidcClientForRequest>>;
    try {
      resolved = await resolveOidcClientForRequest({ orgSlug, tenantId, requestOrigin });
    } catch (err) {
      if (wantsHtmlRedirect(req.headers.accept)) {
        return reply.redirect("/?auth_error=sso_not_configured");
      }
      throw err;
    }
    const tx = createPkceTransaction(
      clockNow(),
      undefined,
      sanitizeReturnToPath(q.return_to),
      resolved.perOrg ? { tenantId: resolved.tenantId, providerIssuer: resolved.issuer } : undefined
    );
    let authUrl: string;
    try {
      authUrl = await resolved.client.buildAuthorizationUrl(tx);
    } catch (err) {
      if (wantsHtmlRedirect(req.headers.accept)) {
        return reply.redirect("/?auth_error=sso_failed");
      }
      throw err;
    }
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

  app.get("/auth/oidc/step-up", async (req, reply) => {
    await assertAuthRateLimit(`oidc_start:${req.ip}`, 30, 60_000);
    const q = req.query as { return_to?: unknown; org?: unknown; tenant_id?: unknown };
    const orgSlug = typeof q.org === "string" && q.org.trim().length > 0 ? q.org.trim() : undefined;
    const tenantId =
      typeof q.tenant_id === "string" && q.tenant_id.trim().length > 0
        ? q.tenant_id.trim()
        : req.cpSession?.issuer && req.cpSession.issuer !== opts.oidc?.issuer
          ? req.cpSession.tenantId
          : undefined;
    const requestOrigin = resolveDevLoopbackOrigin(req.headers.host);
    const resolved = await resolveOidcClientForRequest({ orgSlug, tenantId, requestOrigin });
    const tx = createPkceTransaction(
      clockNow(),
      undefined,
      sanitizeReturnToPath(q.return_to),
      resolved.perOrg ? { tenantId: resolved.tenantId, providerIssuer: resolved.issuer } : undefined
    );
    const authUrl = await resolved.client.buildAuthorizationUrl(tx, { prompt: "login", maxAge: 0 });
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
    await assertAuthRateLimit(`oidc_cb:${req.ip}`, 30, 60_000);
    const q = req.query as { code?: unknown; state?: unknown; error?: unknown };
    const rawTx = req.cookies?.["handrail_oidc_tx"];
    reply.clearCookie("handrail_oidc_tx", { path: "/auth/oidc" });
    const browserHtml = wantsHtmlRedirect(req.headers.accept);
    const failCallback = (err: HandrailError, browserCode: string) => {
      if (browserHtml) {
        return reply.redirect(`/?auth_error=${browserCode}`);
      }
      throw err;
    };

    if (q.error) {
      // Do not reflect provider-controlled error strings into the console response.
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "Sign-in was cancelled or rejected by the identity provider"),
        "sso_cancelled"
      );
    }
    if (
      typeof q.code !== "string" ||
      q.code.length < 1 ||
      q.code.length > 4096 ||
      typeof q.state !== "string"
    ) {
      return failCallback(
        new HandrailError("INVALID_REQUEST", "OIDC callback requires a valid authorization code and state"),
        "sso_failed"
      );
    }
    if (!rawTx) {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "Missing OIDC PKCE transaction cookie"),
        "sso_expired"
      );
    }
    const unsignedTx = req.unsignCookie(rawTx);
    if (!unsignedTx.valid || !unsignedTx.value) {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "Invalid OIDC PKCE transaction signature"),
        "sso_expired"
      );
    }

    let parsedTx: unknown;
    try {
      parsedTx = JSON.parse(unsignedTx.value) as unknown;
    } catch {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "Malformed OIDC PKCE transaction cookie"),
        "sso_expired"
      );
    }
    if (!isValidOidcPkceTransaction(parsedTx, clockNow())) {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "OIDC PKCE transaction is malformed or expired"),
        "sso_expired"
      );
    }
    const tx = parsedTx;
    if (!timingSafeStringEqual(tx.state, q.state)) {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "OIDC state mismatch or expired login transaction"),
        "sso_expired"
      );
    }

    const requestOrigin = resolveDevLoopbackOrigin(req.headers.host);
    let resolved: Awaited<ReturnType<typeof resolveOidcClientForRequest>>;
    try {
      resolved = tx.tenantId
        ? await resolveOidcClientForRequest({ tenantId: tx.tenantId, requestOrigin })
        : await resolveOidcClientForRequest({ requestOrigin });
    } catch (err) {
      if (browserHtml) return reply.redirect("/?auth_error=sso_not_configured");
      throw err;
    }
    if (tx.providerIssuer && resolved.issuer !== tx.providerIssuer) {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "Organization OIDC provider changed during authentication; retry sign-in"),
        "sso_failed"
      );
    }

    let principal: Awaited<ReturnType<typeof resolved.client.verifyIdToken>>;
    try {
      const { idToken } = await resolved.client.exchangeAuthorizationCode(q.code, tx.codeVerifier);
      principal = await resolved.client.verifyIdToken(idToken, tx.nonce);
    } catch (err) {
      if (err instanceof HandrailError) {
        return failCallback(err, err.code === "FORBIDDEN" ? "sso_no_access" : "sso_failed");
      }
      if (browserHtml) return reply.redirect("/?auth_error=sso_failed");
      throw err;
    }

    const normalizedEmail = principal.email?.trim().toLowerCase();
    let existingUser = await opts.store.getUserBySubject(principal.tenantId, principal.sub);
    if (!existingUser && resolved.perOrg && principal.emailVerified && normalizedEmail) {
      // Strictly tenant-scoped verified-email linking for per-org SSO so existing
      // org owners/members created via email can authenticate through their org IdP.
      existingUser = await opts.store.getUserBySubject(principal.tenantId, normalizedEmail);
    }
    if (existingUser && existingUser.status !== "active") {
      return failCallback(
        new HandrailError("UNAUTHENTICATED", "User account inactive or revoked"),
        "sso_no_access"
      );
    }

    let sessionUserId: string | undefined = existingUser?.id ?? principal.sub;
    let sessionTenantId: string | undefined = principal.tenantId;
    let sessionIdentityId: string | undefined;
    let sessionRoles: RbacRole[] = [principal.role];
    if (resolved.allowOrganizationAdministration) {
      const upsertIdentity = opts.store.upsertFederatedIdentity;
      const findIdentityId = opts.store.findActiveFederatedIdentityId;
      const linkMembership = opts.store.linkFederatedIdentityToUser;
      const getMembership = opts.store.getActiveFederatedIdentityMembership;
      if (
        typeof upsertIdentity !== "function" ||
        typeof findIdentityId !== "function" ||
        typeof linkMembership !== "function" ||
        typeof getMembership !== "function"
      ) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          "Production identity membership storage is unavailable; apply the production identity migration"
        );
      }

      await upsertIdentity.call(opts.store, {
        issuer: resolved.issuer,
        subject: principal.sub,
        email: principal.email,
        emailVerified: principal.emailVerified,
      });
      const identityId = await findIdentityId.call(opts.store, resolved.issuer, principal.sub);
      if (!identityId) {
        return failCallback(
          new HandrailError("UNAUTHENTICATED", "Federated identity is disabled or not active"),
          "sso_no_access"
        );
      }
      sessionIdentityId = identityId;

      const nowIso = new Date(clockNow()).toISOString();
      // Preserve pre-provisioned users during migration: link exact existing subject,
      // or cleanly upgrade a local-dev email membership into the org's verified OIDC IdP
      // via compare-and-swap (never overwriting another real federated IdP).
      if (existingUser) {
        try {
          await linkMembership.call(opts.store, principal.tenantId, identityId, existingUser.id);
        } catch (err) {
          let rebound = false;
          if (
            err instanceof HandrailError &&
            err.code === "STATE_CONFLICT" &&
            resolved.perOrg &&
            principal.emailVerified &&
            normalizedEmail &&
            typeof opts.store.rebindTenantMembershipIdentity === "function"
          ) {
            const localDevIdentityId = await findIdentityId.call(opts.store, LOCAL_DEV_ISSUER, normalizedEmail);
            const localVerifiedEmail = localDevIdentityId
              ? (await opts.store.getIdentityVerifiedEmail?.(localDevIdentityId))?.trim().toLowerCase()
              : null;
            if (localDevIdentityId && localVerifiedEmail === normalizedEmail) {
              rebound = await opts.store.rebindTenantMembershipIdentity({
                tenantId: principal.tenantId,
                userId: existingUser.id,
                expectedFromIdentityId: localDevIdentityId,
                toIdentityId: identityId,
                nowIso,
              });
            }
          }
          if (!rebound) {
            if (err instanceof HandrailError) {
              return failCallback(err, "sso_no_access");
            }
            throw err;
          }
        }
      }
      const membership = await getMembership.call(opts.store, principal.tenantId, identityId, nowIso);
      if (membership && membership.user.status === "active" && membership.roles.length > 0) {
        sessionUserId = membership.user.id;
        sessionTenantId = principal.tenantId;
        sessionRoles = membership.roles;
      } else {
        // Per-org IdP logins NEVER leak or auto-switch into a different tenant.
        if (resolved.perOrg) {
          if (!principal.emailVerified) {
            return failCallback(
              new HandrailError(
                "FORBIDDEN",
                "This federated identity has no active membership in the selected Handrail organization"
              ),
              "sso_no_access"
            );
          }
        } else {
          const orgs = opts.store.listIdentityOrganizations
            ? await opts.store.listIdentityOrganizations(identityId, nowIso)
            : [];
          if (orgs.length === 0 && !principal.emailVerified) {
            return failCallback(
              new HandrailError(
                "FORBIDDEN",
                "This federated identity has no active membership in the selected Handrail organization"
              ),
              "sso_no_access"
            );
          }
        }
        sessionUserId = undefined;
        sessionTenantId = undefined;
        sessionRoles = [];
      }
    }

    const sessionRole = HUMAN_ROLE_PRIORITY.find((role) => sessionRoles.includes(role)) ?? "auditor";
    const issuedAtMs = await resolveFreshSessionIssuedAtMs(sessionTenantId, sessionUserId, clockNow());
    await revokeHumanSession(req.cpSession, "session_rotated_oidc");
    const sessionPayload: HumanSession = {
      sessionId: randomUUID(),
      userId: sessionUserId,
      tenantId: sessionTenantId,
      identityId: sessionIdentityId,
      issuer: resolved.issuer,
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
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), humanSessionCookieOptions("lax"));

    if (req.headers.accept?.includes("application/json")) {
      return {
        authenticated: true,
        id: sessionPayload.userId ?? null,
        identity_id: sessionPayload.identityId ?? null,
        tenant_id: sessionPayload.tenantId ?? null,
        role: sessionPayload.role ?? null,
        roles: sessionPayload.roles ?? [],
        permissions: sessionPayload.tenantId ? getHumanPermissions(sessionPayload.roles ?? []) : [],
        mfa_verified: sessionPayload.mfaVerifiedViaIdp,
        synthetic_demo_mfa: Boolean(sessionPayload.syntheticDemoMfa),
        auth_method: "oidc",
        subject: sessionPayload.subject,
      };
    }
    return reply.redirect(sanitizeReturnToPath(tx.returnTo));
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
    const roles = human.roles ?? [human.role];
    return {
      authenticated: true,
      id: human.id,
      tenant_id: human.tenantId,
      role: human.role,
      roles,
      permissions: getHumanPermissions(roles),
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

  app.post("/auth/register", { preHandler: app.csrfProtection }, async (req, reply) => {
    if (process.env.NODE_ENV === "production") {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Local account registration is disabled in production; sign in with your configured OIDC identity provider"
      );
    }
    await assertAuthRateLimit(`register:${req.ip}`, 10, 60_000);
    const parsed = LocalRegisterRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid registration request");
    }
    const emailNormalized = parsed.data.email.trim().toLowerCase();
    assertStrongPassword(emailNormalized, parsed.data.password);

    if (
      !opts.store.upsertFederatedIdentity ||
      !opts.store.createLocalDevCredential ||
      !opts.store.getLocalDevCredentialByEmail
    ) {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Local account registration storage is unavailable; apply the latest migrations"
      );
    }
    const existing = await opts.store.getLocalDevCredentialByEmail(emailNormalized);
    if (existing) {
      throw new HandrailError("STATE_CONFLICT", "An account with this email already exists");
    }

    const issuedAtMs = clockNow();
    const nowIso = new Date(issuedAtMs).toISOString();
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const identityId = await opts.store.upsertFederatedIdentity({
      issuer: LOCAL_DEV_ISSUER,
      subject: emailNormalized,
      email: emailNormalized,
      emailVerified: true,
    });
    await opts.store.createLocalDevCredential({
      identityId,
      emailNormalized,
      passwordHash,
      nowIso,
    });

    await revokeHumanSession(req.cpSession, "session_rotated_register");
    const sessionPayload: HumanSession = {
      sessionId: randomUUID(),
      identityId,
      issuer: LOCAL_DEV_ISSUER,
      verifiedEmail: emailNormalized,
      mfaVerified: true,
      mfaVerifiedViaIdp: false,
      mfaVerifiedAtMs: undefined,
      authMethod: "local_dev",
      subject: emailNormalized,
      issuedAtMs,
      expiresAtMs: issuedAtMs + 30 * 60 * 1000,
    };
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), humanSessionCookieOptions("strict"));
    return reply.code(201).send({
      authenticated: true,
      id: null,
      identity_id: identityId,
      tenant_id: null,
      role: null,
      roles: [],
      permissions: [],
      verified_email: emailNormalized,
      mfa_verified: true,
      synthetic_demo_mfa: false,
      auth_method: "local_dev",
      subject: emailNormalized,
    });
  });

  app.post("/auth/login", { preHandler: app.csrfProtection }, async (req, reply) => {
    if (process.env.NODE_ENV === "production") {
      throw new HandrailError("POLICY_UNAVAILABLE", "Local password login is disabled in production; configure a verified identity provider");
    }
    await assertAuthRateLimit(`login_ip:${req.ip}`, 20, 60_000);
    const parsed = LocalLoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid local login request");
    }
    const body = parsed.data;
    const usernameLower = body.username.trim().toLowerCase();
    await assertAuthRateLimit(`login_acct:${body.tenant_id ?? "global"}:${usernameLower}`, 10, 60_000);

    const tenantUser = body.tenant_id
      ? await opts.store.getUserBySubject(body.tenant_id, body.username)
      : null;

    if (tenantUser && tenantUser.password_hash) {
      const passwordOk = await bcrypt.compare(body.password, tenantUser.password_hash);
      if (tenantUser.status !== "active" || !passwordOk) {
        throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
      }

      const issuedAtMs = await resolveFreshSessionIssuedAtMs(tenantUser.tenant_id, tenantUser.id, clockNow());
      let linkedIdentityId: string | undefined;
      let linkedIssuer: string | undefined;
      let linkedVerifiedEmail: string | undefined;
      let resolvedRoles: RbacRole[] = [tenantUser.role as RbacRole];
      if (opts.store.getMemberById) {
        const member = await opts.store.getMemberById(tenantUser.tenant_id, tenantUser.id, new Date(issuedAtMs).toISOString());
        if (member) {
          if (member.membership_status !== "active") {
            throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
          }
          if (member.roles.length > 0) {
            resolvedRoles = member.roles as RbacRole[];
          } else if (member.membership_id !== null) {
            throw new HandrailError("FORBIDDEN", "No active role is assigned to this tenant membership");
          }
        }
        if (member?.identity_id) {
          linkedIdentityId = member.identity_id;
          linkedIssuer = opts.oidc?.issuer ?? "https://demo-idp.handrail.local";
          if (opts.store.getIdentityVerifiedEmail) {
            linkedVerifiedEmail = (await opts.store.getIdentityVerifiedEmail(member.identity_id)) ?? undefined;
          }
        }
      }
      const primaryRole = HUMAN_ROLE_PRIORITY.find((role) => resolvedRoles.includes(role)) ?? (tenantUser.role as RbacRole);
      await revokeHumanSession(req.cpSession, "session_rotated_login");
      const sessionPayload: HumanSession = {
        sessionId: randomUUID(),
        userId: tenantUser.id,
        tenantId: tenantUser.tenant_id,
        identityId: linkedIdentityId,
        issuer: linkedIssuer,
        verifiedEmail: linkedVerifiedEmail,
        role: primaryRole,
        roles: resolvedRoles,
        mfaVerified: tenantUser.mfa_verified,
        // A local development password record is not proof of an IdP MFA ceremony.
        // Keep that assurance channel explicitly false; production write/admin checks
        // accept only a fresh, cryptographically verified OIDC MFA claim.
        mfaVerifiedViaIdp: false,
        mfaVerifiedAtMs: undefined,
        authMethod: "local_dev",
        subject: tenantUser.external_subject,
        issuedAtMs,
        expiresAtMs: issuedAtMs + 30 * 60 * 1000,
      };
      reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), humanSessionCookieOptions("strict"));
      return {
        authenticated: true,
        id: tenantUser.id,
        tenant_id: tenantUser.tenant_id,
        role: primaryRole,
        roles: resolvedRoles,
        permissions: getHumanPermissions(resolvedRoles),
        mfa_verified: tenantUser.mfa_verified,
        synthetic_demo_mfa: false,
        auth_method: "local_dev",
        subject: tenantUser.external_subject,
      };
    }

    // Check self-serve local development credentials (created via POST /auth/register)
    // and ALWAYS run bcrypt.compare (against DUMMY_BCRYPT_HASH when absent) to eliminate timing oracles.
    const localCred = opts.store.getLocalDevCredentialByEmail
      ? await opts.store.getLocalDevCredentialByEmail(usernameLower)
      : null;
    const candidateHash = localCred?.password_hash ?? DUMMY_BCRYPT_HASH;
    const credPasswordOk = await bcrypt.compare(body.password, candidateHash);
    if (!localCred || !credPasswordOk) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
    }

    const nowMs = clockNow();
    const nowIso = new Date(nowMs).toISOString();
    const orgs = opts.store.listIdentityOrganizations
      ? await opts.store.listIdentityOrganizations(localCred.identity_id, nowIso)
      : [];
    const selectedOrg = body.tenant_id
      ? orgs.find((o) => o.tenant_id === body.tenant_id && o.roles.length > 0)
      : orgs.length === 1 && orgs[0]?.roles.length
        ? orgs[0]
        : undefined;
    if (body.tenant_id && !selectedOrg) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
    }

    const issuedAtMs = await resolveFreshSessionIssuedAtMs(selectedOrg?.tenant_id, selectedOrg?.user_id, nowMs);

    const resolvedRoles: RbacRole[] = selectedOrg ? (selectedOrg.roles as RbacRole[]) : [];
    const primaryRole = selectedOrg
      ? (HUMAN_ROLE_PRIORITY.find((r) => resolvedRoles.includes(r)) ?? "auditor")
      : undefined;

    await revokeHumanSession(req.cpSession, "session_rotated_login");
    const sessionPayload: HumanSession = {
      sessionId: randomUUID(),
      userId: selectedOrg?.user_id,
      tenantId: selectedOrg?.tenant_id,
      identityId: localCred.identity_id,
      issuer: LOCAL_DEV_ISSUER,
      verifiedEmail: localCred.email_normalized,
      role: primaryRole,
      roles: selectedOrg ? resolvedRoles : undefined,
      mfaVerified: true,
      mfaVerifiedViaIdp: false,
      mfaVerifiedAtMs: undefined,
      authMethod: "local_dev",
      subject: localCred.email_normalized,
      issuedAtMs,
      expiresAtMs: issuedAtMs + 30 * 60 * 1000,
    };
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), humanSessionCookieOptions("strict"));
    return {
      authenticated: true,
      id: selectedOrg?.user_id ?? null,
      identity_id: localCred.identity_id,
      tenant_id: selectedOrg?.tenant_id ?? null,
      role: primaryRole ?? null,
      roles: resolvedRoles,
      permissions: getHumanPermissions(resolvedRoles),
      mfa_verified: true,
      synthetic_demo_mfa: false,
      auth_method: "local_dev",
      subject: localCred.email_normalized,
    };
  });

  app.post("/auth/logout", { preHandler: app.csrfProtection }, async (req, reply) => {
    await revokeHumanSession(req.cpSession, "logout");
    clearHumanSessionCookies(reply);
    return { loggedOut: true };
  });

  app.post("/auth/sessions/revoke-all", { preHandler: app.csrfProtection }, async (req, reply) => {
    if (!req.cpSession.sessionId && !req.cpSession.userId && !req.cpSession.identityId) {
      throw new HandrailError("UNAUTHENTICATED", "No active session to revoke");
    }
    if (req.cpSession.tenantId && req.cpSession.userId) {
      await revokeAllUserSessions(req.cpSession.tenantId, req.cpSession.userId, "user_revoked_all_sessions");
    }
    await revokeHumanSession(req.cpSession, "user_revoked_all_sessions");
    clearHumanSessionCookies(reply);
    return { revoked: true };
  });

}
