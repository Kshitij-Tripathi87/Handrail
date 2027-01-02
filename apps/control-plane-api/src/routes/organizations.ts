import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  assertHumanPermission,
  HandrailError,
  HUMAN_ROLE_PRIORITY,
  SwitchActiveOrganizationRequestSchema,
} from "@handrail/contracts";
import { renderInvitationEmail } from "@handrail/notifications";
import type { AuthenticatedHuman } from "@handrail/proposal-domain";
import { OidcClient } from "../oidc.js";
import { humanSessionCookieOptions, type ControlPlaneRouteContext, type HumanSession } from "./context.js";

const TestOrgOidcSchema = z
  .object({
    issuer: z.string().trim().url().max(2048),
    authorization_endpoint: z.string().trim().url().max(2048).nullable().optional(),
    token_endpoint: z.string().trim().url().max(2048).nullable().optional(),
    jwks_uri: z.string().trim().url().max(2048).nullable().optional(),
  })
  .strict();

export function registerOrganizationRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const {
    opts,
    clockNow,
    oidcSecretEncryptionKey,
    requireHuman,
    requireFederatedIdentity,
    revokeHumanSession,
    revokeAllUserSessions,
    resolveFreshSessionIssuedAtMs,
    assertAuthRateLimit,
    assertTenantMutationRateLimit,
  } = ctx;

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
      await assertAuthRateLimit(`org_create:${identity.subject}`, 10, 60_000);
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
        if (!identity.verifiedEmail) {
          throw new HandrailError(
            "FORBIDDEN",
            "A verified email address from your identity provider is required to create an organization"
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

      const issuedAtMs = clockNow();
      await revokeHumanSession(req.cpSession, "org_created");
      const updatedSession: HumanSession = {
        ...req.cpSession,
        sessionId: randomUUID(),
        userId: created.membership.user_id,
        tenantId: created.profile.tenant_id,
        identityId: identity.identityId ?? req.cpSession.identityId,
        issuer: identity.issuer ?? req.cpSession.issuer,
        role: "org_owner",
        roles: ["org_owner"],
        issuedAtMs,
        expiresAtMs: issuedAtMs + 30 * 60 * 1000,
      };
      reply.setCookie(
        "handrail_cp_session",
        JSON.stringify(updatedSession),
        humanSessionCookieOptions(req.cpSession.authMethod === "local_dev" ? "strict" : "lax")
      );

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
      const issuedAtMs = await resolveFreshSessionIssuedAtMs(parsed.data.tenant_id, membership.user.id, nowMs);
      await revokeHumanSession(req.cpSession, "org_switched");
      const updatedSession: HumanSession = {
        ...req.cpSession,
        sessionId: randomUUID(),
        userId: membership.user.id,
        tenantId: parsed.data.tenant_id,
        identityId: identity.identityId,
        issuer: identity.issuer ?? req.cpSession.issuer,
        role: primaryRole,
        roles: membership.roles,
        issuedAtMs,
        expiresAtMs: issuedAtMs + 30 * 60 * 1000,
      };
      reply.setCookie(
        "handrail_cp_session",
        JSON.stringify(updatedSession),
        humanSessionCookieOptions(req.cpSession.authMethod === "local_dev" ? "strict" : "lax")
      );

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
      await assertAuthRateLimit(`invite_accept:${identity.subject}`, 15, 60_000);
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

      // Bind the newly accepted organization into a freshly rotated signed session immediately.
      const nowMs = clockNow();
      const issuedAtMs = await resolveFreshSessionIssuedAtMs(
        res.membership.tenant_id,
        res.membership.user_id,
        nowMs
      );
      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => res.membership.roles.includes(r)) ?? "auditor";
      await revokeHumanSession(req.cpSession, "invitation_accepted");
      const updatedSession: HumanSession = {
        ...req.cpSession,
        sessionId: randomUUID(),
        userId: res.membership.user_id,
        tenantId: res.membership.tenant_id,
        identityId: identity.identityId,
        issuer: identity.issuer ?? req.cpSession.issuer,
        role: primaryRole,
        roles: res.membership.roles,
        issuedAtMs,
        expiresAtMs: issuedAtMs + 30 * 60 * 1000,
      };
      reply.setCookie(
        "handrail_cp_session",
        JSON.stringify(updatedSession),
        humanSessionCookieOptions(req.cpSession.authMethod === "local_dev" ? "strict" : "lax")
      );
      return res;
    }
  );

  app.get("/v1/organizations/:id", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "org.read", "view organization profile");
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
    assertHumanPermission(human.roles ?? [human.role], "org.read", "list organization members");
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
      await assertTenantMutationRateLimit(human.tenantId, `rbac_admin:${human.id}`, 30, 0.5);
      const { id, memberId } = req.params as { id: string; memberId: string };
      const res = await opts.service.updateMemberStatus(human, id, memberId, req.body);
      if (res.member.membership_status !== "active") {
        await revokeAllUserSessions(human.tenantId, res.member.user_id, `member_${res.member.membership_status}`);
      }
      return res;
    }
  );

  app.delete(
    "/v1/organizations/:id/members/:memberId",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `rbac_admin:${human.id}`, 30, 0.5);
      const { id, memberId } = req.params as { id: string; memberId: string };
      const body = (req.body ?? {}) as { reason?: string };
      const res = await opts.service.updateMemberStatus(human, id, memberId, {
        status: "revoked",
        reason: body.reason || "Membership revoked by administrator",
      });
      await revokeAllUserSessions(human.tenantId, res.member.user_id, "member_revoked");
      return res;
    }
  );

  app.get("/v1/organizations/:id/members/:memberId/roles", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "org.read", "inspect member role bindings");
    const { id, memberId } = req.params as { id: string; memberId: string };
    return opts.service.listMemberRoles(human, id, memberId);
  });

  app.put(
    "/v1/organizations/:id/members/:memberId/roles",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `rbac_admin:${human.id}`, 30, 0.5);
      const { id, memberId } = req.params as { id: string; memberId: string };
      const before = opts.store.getMemberById
        ? await opts.store.getMemberById(human.tenantId, memberId, new Date(clockNow()).toISOString())
        : null;
      const res = await opts.service.setMemberRoles(human, id, memberId, req.body);
      const removedAnyRole = before ? before.roles.some((r) => !res.member.roles.includes(r)) : false;
      if (removedAnyRole) {
        await revokeAllUserSessions(human.tenantId, res.member.user_id, "member_roles_reduced");
      }
      return res;
    }
  );

  app.delete(
    "/v1/organizations/:id/members/:memberId/roles/:role",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `rbac_admin:${human.id}`, 30, 0.5);
      const { id, memberId, role } = req.params as { id: string; memberId: string; role: string };
      const target = opts.store.getMemberById
        ? await opts.store.getMemberById(human.tenantId, memberId, new Date(clockNow()).toISOString())
        : null;
      const res = await opts.service.revokeMemberRole(human, id, memberId, role, req.body);
      if (res.revoked && target) {
        await revokeAllUserSessions(human.tenantId, target.user_id, `role_revoked:${role}`);
      }
      return res;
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
        await opts.notificationQueue.enqueueInvitation({ tenantId: human.tenantId, message: msg });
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
    assertHumanPermission(human.roles ?? [human.role], "notifications.read", "view notification delivery records");
    const envelopes = opts.notificationQueue ? await opts.notificationQueue.listEnvelopes(human.tenantId) : [];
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
        max_attempts: e.maxAttempts,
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
  // Per-Organization OIDC Identity Provider Configuration (Wave 2 — S7)
  // ---------------------------------------------------------------------------
  app.get("/v1/organizations/:id/oidc-provider", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    return opts.service.getOrgOidcProvider(human, id);
  });

  app.put(
    "/v1/organizations/:id/oidc-provider",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `oidc_admin:${human.id}`, 15, 0.25);
      const { id } = req.params as { id: string };
      return opts.service.upsertOrgOidcProvider(human, id, req.body, {
        encryptionKey: oidcSecretEncryptionKey,
        allowHttpForTests: Boolean(opts.allowHttpOrgOidcForTests ?? opts.oidc?.allowHttpIssuer),
      });
    }
  );

  app.delete(
    "/v1/organizations/:id/oidc-provider",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `oidc_admin:${human.id}`, 15, 0.25);
      const { id } = req.params as { id: string };
      return opts.service.deleteOrgOidcProvider(human, id);
    }
  );

  app.post(
    "/v1/organizations/:id/oidc-provider/test",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `oidc_test:${human.id}`, 10, 0.2);
      const { id } = req.params as { id: string };
      if (id !== human.tenantId) {
        throw new HandrailError("FORBIDDEN", "Cross-tenant OIDC discovery test is forbidden");
      }
      const parsed = TestOrgOidcSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid OIDC discovery parameters");
      }
      const allowHttp =
        process.env.NODE_ENV !== "production" && Boolean(opts.allowHttpOrgOidcForTests ?? opts.oidc?.allowHttpIssuer);
      const redirectUri =
        opts.oidcDefaultRedirectUri ??
        opts.oidc?.redirectUri ??
        process.env.HANDRAIL_OIDC_REDIRECT_URI ??
        "https://handrail.local/auth/oidc/callback";
      let client: OidcClient;
      try {
        client = new OidcClient({
          issuer: parsed.data.issuer,
          clientId: "discovery-check",
          redirectUri,
          tenantId: human.tenantId,
          authorizationEndpoint: parsed.data.authorization_endpoint ?? undefined,
          tokenEndpoint: parsed.data.token_endpoint ?? undefined,
          jwksUri: parsed.data.jwks_uri ?? undefined,
          allowHttpIssuer: allowHttp,
          fetchFn: opts.oidcFetchFn ?? opts.oidc?.fetchFn,
          now: clockNow,
        });
      } catch (err) {
        throw new HandrailError("INVALID_REQUEST", err instanceof Error ? err.message : "Invalid OIDC issuer URL");
      }

      const endpoints = await client.resolveEndpoints();
      const fetchImpl = opts.oidcFetchFn ?? opts.oidc?.fetchFn ?? fetch;
      let jwksKeyCount = 0;
      let jwksReachable = false;
      try {
        const jwksRes = await fetchImpl(endpoints.jwks_uri, {
          headers: { Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(8_000),
        });
        if (jwksRes.ok) {
          const jwksDoc = (await jwksRes.json()) as { keys?: unknown[] };
          jwksKeyCount = Array.isArray(jwksDoc.keys) ? jwksDoc.keys.length : 0;
          jwksReachable = jwksKeyCount > 0;
        }
      } catch {
        jwksReachable = false;
      }

      return {
        ok: true,
        issuer: endpoints.issuer,
        authorization_endpoint: endpoints.authorization_endpoint,
        token_endpoint: endpoints.token_endpoint,
        jwks_uri: endpoints.jwks_uri,
        jwks_reachable: jwksReachable,
        jwks_key_count: jwksKeyCount,
      };
    }
  );

}
