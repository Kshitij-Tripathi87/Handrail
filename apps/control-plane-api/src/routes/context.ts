import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { CanonicalErrorCode, EdgeTaskType, type RbacRole } from "@handrail/contracts";
import type { QuotaReservationManager, SubscriptionManager, UsageLedger } from "@handrail/billing";
import type { HandrailTelemetry } from "@handrail/observability";
import type { AuthenticatedAgent, AuthenticatedHuman } from "@handrail/proposal-domain";
import type { OidcClient } from "../oidc.js";
import type { ControlPlaneAppOptions, OutboxWakeupHub } from "../app.js";

/**
 * One canonical cookie policy for the signed Control Plane session.
 * OIDC uses SameSite=Lax so the identity-provider top-level redirect can return;
 * the local-only password flow may use Strict.
 */
export function humanSessionCookieOptions(sameSite: "lax" | "strict" = "lax") {
  return {
    path: "/",
    httpOnly: true,
    signed: true,
    sameSite,
    maxAge: 30 * 60,
    secure: process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true",
  } as const;
}

export function clearHumanSessionCookies(reply: FastifyReply): void {
  const secure = process.env.NODE_ENV === "production" || process.env.HANDRAIL_COOKIE_SECURE === "true";
  reply.clearCookie("handrail_cp_session", { path: "/", httpOnly: true, sameSite: "lax", secure });
  reply.clearCookie("handrail_oidc_tx", { path: "/auth/oidc", httpOnly: true, sameSite: "lax", secure });
  reply.clearCookie("_csrf", { path: "/", httpOnly: true, sameSite: "strict", secure });
}

export interface HumanSession {
  sessionId?: string;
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

export const EdgeWorkCompletionSchema = z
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

export interface FederatedIdentityContext {
  identityId: string | null;
  subject: string;
  issuer: string | null;
  verifiedEmail: string | null;
  mfaVerifiedViaIdp: boolean;
  mfaVerifiedAtMs?: number;
}

export interface EdgeIdentityContext {
  edgeId: string;
  tenantId: string;
  environmentId: string;
  shadowOnly: boolean;
}

export interface UsageEventRecordInput {
  tenantId: string;
  idempotencyKey: string;
  eventType: "proposal.submitted" | "approval.task_created" | "execution.verified";
  eventTime: string;
  source: string;
  dimensions: Record<string, string | number | boolean>;
}

export interface ControlPlaneRouteContext {
  opts: ControlPlaneAppOptions;
  telemetry: HandrailTelemetry;
  wakeupHub: OutboxWakeupHub;
  oidcClient: OidcClient | null;
  resolveOidcClientForRequest: (params?: { orgSlug?: string; tenantId?: string; requestOrigin?: string }) => Promise<{
    client: OidcClient;
    issuer: string;
    tenantId: string;
    perOrg: boolean;
    allowOrganizationAdministration: boolean;
  }>;
  oidcSecretEncryptionKey: string | undefined;
  clockNow: () => number;
  nowDate: () => Date;
  usageLedger: UsageLedger;
  quotaManager: QuotaReservationManager;
  subscriptionManager: SubscriptionManager;
  requireAgent: (req: FastifyRequest, scope: string) => Promise<AuthenticatedAgent>;
  requireHuman: (
    req: FastifyRequest,
    options?: { requireWriteAuthority?: boolean; requireControlPlaneAdmin?: boolean }
  ) => Promise<AuthenticatedHuman>;
  requireFederatedIdentity: (req: FastifyRequest) => Promise<FederatedIdentityContext>;
  requireCsrf: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  csrfUserInfo: (req: FastifyRequest) => string;
  revokeHumanSession: (session: HumanSession | undefined, reason: string) => Promise<void>;
  revokeAllUserSessions: (tenantId: string, userId: string, reason: string) => Promise<void>;
  isHumanSessionRevoked: (sessionId: string | undefined) => Promise<boolean>;
  resolveFreshSessionIssuedAtMs: (
    tenantId: string | undefined,
    userId: string | undefined,
    nowMs: number
  ) => Promise<number>;
  assertAuthRateLimit: (bucketKey: string, maxRequests: number, windowMs: number) => Promise<void>;
  assertTenantMutationRateLimit: (
    tenantId: string,
    bucketKey: string,
    capacity: number,
    refillPerSecond: number
  ) => Promise<void>;
  requireEdge: (req: FastifyRequest) => Promise<EdgeIdentityContext>;
  recordUsageEventSafe: (params: UsageEventRecordInput) => Promise<void>;
}
