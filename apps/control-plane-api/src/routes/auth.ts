import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { HandrailError, HUMAN_ROLE_PRIORITY, type RbacRole } from "@handrail/contracts";
import { timingSafeStringEqual } from "@handrail/proposal-domain";
import { createPkceTransaction, isValidOidcPkceTransaction } from "../oidc.js";
import { humanSessionCookieOptions, type ControlPlaneRouteContext, type HumanSession } from "./context.js";

const LocalLoginRequestSchema = z.object({
  tenant_id: z.string().uuid(),
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
}).strict();

export function registerAuthRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, telemetry, oidcClient, clockNow, requireFederatedIdentity, requireHuman, csrfUserInfo } = ctx;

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
    const q = req.query as { code?: unknown; state?: unknown; error?: unknown };
    const rawTx = req.cookies?.["handrail_oidc_tx"];
    reply.clearCookie("handrail_oidc_tx", { path: "/auth/oidc" });

    if (q.error) {
      // Do not reflect provider-controlled error strings into the console response.
      throw new HandrailError("UNAUTHENTICATED", "Sign-in was cancelled or rejected by the identity provider");
    }
    if (
      typeof q.code !== "string" ||
      q.code.length < 1 ||
      q.code.length > 4096 ||
      typeof q.state !== "string"
    ) {
      throw new HandrailError("INVALID_REQUEST", "OIDC callback requires a valid authorization code and state");
    }
    if (!rawTx) {
      throw new HandrailError("UNAUTHENTICATED", "Missing OIDC PKCE transaction cookie");
    }
    const unsignedTx = req.unsignCookie(rawTx);
    if (!unsignedTx.valid || !unsignedTx.value) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid OIDC PKCE transaction signature");
    }

    let parsedTx: unknown;
    try {
      parsedTx = JSON.parse(unsignedTx.value) as unknown;
    } catch {
      throw new HandrailError("UNAUTHENTICATED", "Malformed OIDC PKCE transaction cookie");
    }
    if (!isValidOidcPkceTransaction(parsedTx, clockNow())) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC PKCE transaction is malformed or expired");
    }
    const tx = parsedTx;
    if (!timingSafeStringEqual(tx.state, q.state)) {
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
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), humanSessionCookieOptions("lax"));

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

  app.post("/auth/login", { preHandler: app.csrfProtection }, async (req, reply) => {
    if (process.env.NODE_ENV === "production") {
      throw new HandrailError("POLICY_UNAVAILABLE", "Local password login is disabled in production; configure a verified identity provider");
    }
    const parsed = LocalLoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid local login request");
    }
    const body = parsed.data;
    const user = await opts.store.getUserBySubject(body.tenant_id, body.username);
    if (!user || user.status !== "active" || !user.password_hash) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
    }
    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid credentials");
    }

    const issuedAtMs = clockNow();
    let linkedIdentityId: string | undefined;
    let linkedIssuer: string | undefined;
    let linkedVerifiedEmail: string | undefined;
    let resolvedRoles: RbacRole[] = [user.role as RbacRole];
    if (opts.store.getMemberById) {
      const member = await opts.store.getMemberById(user.tenant_id, user.id, new Date(issuedAtMs).toISOString());
      if (member?.roles.length) {
        resolvedRoles = member.roles as RbacRole[];
      }
      if (member?.identity_id) {
        linkedIdentityId = member.identity_id;
        linkedIssuer = opts.oidc?.issuer ?? "https://demo-idp.handrail.local";
        if (opts.store.getIdentityVerifiedEmail) {
          linkedVerifiedEmail = (await opts.store.getIdentityVerifiedEmail(member.identity_id)) ?? undefined;
        }
      }
    }
    const primaryRole = HUMAN_ROLE_PRIORITY.find((role) => resolvedRoles.includes(role)) ?? (user.role as RbacRole);
    const sessionPayload: HumanSession = {
      userId: user.id,
      tenantId: user.tenant_id,
      identityId: linkedIdentityId,
      issuer: linkedIssuer,
      verifiedEmail: linkedVerifiedEmail,
      role: primaryRole,
      roles: resolvedRoles,
      mfaVerified: user.mfa_verified,
      // A local development password record is not proof of an IdP MFA ceremony.
      // Keep that assurance channel explicitly false; production write/admin checks
      // accept only a fresh, cryptographically verified OIDC MFA claim.
      mfaVerifiedViaIdp: false,
      mfaVerifiedAtMs: undefined,
      authMethod: "local_dev",
      subject: user.external_subject,
      issuedAtMs,
      expiresAtMs: issuedAtMs + 30 * 60 * 1000,
    };
    reply.setCookie("handrail_cp_session", JSON.stringify(sessionPayload), humanSessionCookieOptions("strict"));
    return {
      authenticated: true,
      id: user.id,
      tenant_id: user.tenant_id,
      role: primaryRole,
      roles: resolvedRoles,
      mfa_verified: user.mfa_verified,
      synthetic_demo_mfa: false,
      auth_method: "local_dev",
      subject: user.external_subject,
    };
  });

  app.post("/auth/logout", { preHandler: app.csrfProtection }, async (_req, reply) => {
    reply.clearCookie("handrail_cp_session", { path: "/" });
    return { loggedOut: true };
  });

}
