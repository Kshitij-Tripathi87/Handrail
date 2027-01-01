import { z } from "zod";
import { HandrailError } from "./errors.js";

/**
 * Canonical Organization Lifecycle, Membership, Role Administration & Invitation Contracts.
 * Master Implementation Plan §§4, 5, 6, 16.
 *
 * Security invariants:
 * - Human RBAC roles are strictly separated from machine/system identities.
 * - Organization lifecycle transitions are explicit, audited, and fail-closed.
 * - Cross-tenant probing returns NOT_FOUND; never leaks account or tenant existence.
 */

export const HumanRbacRole = z.enum([
  "org_owner",
  "security_admin",
  "policy_admin",
  "reviewer",
  "developer",
  "auditor",
]);
export type HumanRbacRole = z.infer<typeof HumanRbacRole>;

export const HUMAN_RBAC_ROLES = new Set<string>(HumanRbacRole.options);

export const HUMAN_ROLE_PRIORITY: readonly HumanRbacRole[] = [
  "security_admin",
  "org_owner",
  "policy_admin",
  "reviewer",
  "developer",
  "auditor",
];

export const OrganizationLifecycleState = z.enum([
  "provisioning",
  "active",
  "suspended",
  "closing",
  "closed",
]);
export type OrganizationLifecycleState = z.infer<typeof OrganizationLifecycleState>;

const ALLOWED_ORG_TRANSITIONS: Record<OrganizationLifecycleState, ReadonlySet<OrganizationLifecycleState>> = {
  provisioning: new Set<OrganizationLifecycleState>(["active", "closing"]),
  active: new Set<OrganizationLifecycleState>(["suspended", "closing"]),
  suspended: new Set<OrganizationLifecycleState>(["active", "closing"]),
  closing: new Set<OrganizationLifecycleState>(["closed"]),
  closed: new Set<OrganizationLifecycleState>(),
};

export function isValidOrganizationTransition(
  from: OrganizationLifecycleState,
  to: OrganizationLifecycleState
): boolean {
  return ALLOWED_ORG_TRANSITIONS[from].has(to);
}

export function assertValidOrganizationTransition(
  from: OrganizationLifecycleState,
  to: OrganizationLifecycleState
): void {
  if (!isValidOrganizationTransition(from, to)) {
    throw new HandrailError(
      "STATE_CONFLICT",
      `Illegal organization lifecycle transition from '${from}' to '${to}'`
    );
  }
}

export const MembershipStatus = z.enum(["active", "suspended", "revoked"]);
export type MembershipStatus = z.infer<typeof MembershipStatus>;

export const InvitationStatus = z.enum(["pending", "accepted", "revoked", "expired"]);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

export const RoleGrantSource = z.enum(["manual", "invitation", "migration", "provisioning"]);
export type RoleGrantSource = z.infer<typeof RoleGrantSource>;

// ---------------------------------------------------------------------------
// Strict Request Schemas
// ---------------------------------------------------------------------------

export const SwitchActiveOrganizationRequestSchema = z
  .object({
    tenant_id: z.string().uuid(),
  })
  .strict();
export type SwitchActiveOrganizationRequest = z.infer<typeof SwitchActiveOrganizationRequestSchema>;

const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ORG_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export const UpsertOrgOidcProviderRequestSchema = z
  .object({
    org_slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(ORG_SLUG_PATTERN, "org_slug must be 3-63 lowercase alphanumeric characters or hyphens"),
    issuer: z.string().trim().url().max(2048),
    client_id: z.string().trim().min(1).max(512),
    client_secret: z.string().min(1).max(2048).nullable().optional(),
    authorization_endpoint: z.string().trim().url().max(2048).nullable().optional(),
    token_endpoint: z.string().trim().url().max(2048).nullable().optional(),
    jwks_uri: z.string().trim().url().max(2048).nullable().optional(),
    scopes: z.string().trim().min(1).max(512).optional().default("openid profile email"),
    role_claim: z.string().trim().min(1).max(128).optional().default("groups"),
    allowed_mfa_acr_values: z.array(z.string().trim().min(1).max(256)).max(32).optional().default([]),
    verified_email_domains: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(DOMAIN_PATTERN, "Invalid email domain format")
      )
      .max(20)
      .optional()
      .default([]),
    enabled: z.boolean().optional().default(true),
  })
  .strict();
export type UpsertOrgOidcProviderRequest = z.infer<typeof UpsertOrgOidcProviderRequestSchema>;

export const UpdateOrganizationRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    region: z.string().trim().min(2).max(64).optional(),
    retention_days: z.number().int().min(1).max(3650).optional(),
    idp_issuer: z
      .string()
      .trim()
      .url()
      .max(2048)
      .refine((v) => v.startsWith("https://"), "IdP issuer must use HTTPS")
      .nullable()
      .optional(),
    legal_hold: z.boolean().optional(),
  })
  .strict();
export type UpdateOrganizationRequest = z.infer<typeof UpdateOrganizationRequestSchema>;

export const TransitionOrganizationLifecycleRequestSchema = z
  .object({
    next_status: OrganizationLifecycleState,
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
export type TransitionOrganizationLifecycleRequest = z.infer<
  typeof TransitionOrganizationLifecycleRequestSchema
>;

export const CreateInvitationRequestSchema = z
  .object({
    email: z.string().trim().email().max(320),
    roles: z
      .array(HumanRbacRole)
      .min(1)
      .max(6)
      .refine((arr) => new Set(arr).size === arr.length, "Duplicate roles are not allowed"),
    ttl_hours: z.number().int().min(1).max(168).optional().default(72),
    policy_version: z.number().int().positive().optional(),
  })
  .strict();
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequestSchema>;

export const AcceptInvitationRequestSchema = z
  .object({
    token: z.string().trim().min(32).max(256),
  })
  .strict();
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

export const RevokeInvitationRequestSchema = z
  .object({
    reason: z.string().trim().max(1000).optional().default(""),
  })
  .strict();
export type RevokeInvitationRequest = z.infer<typeof RevokeInvitationRequestSchema>;

export const UpdateMemberStatusRequestSchema = z
  .object({
    status: MembershipStatus,
    reason: z.string().trim().min(1).max(1000),
    revoke_owned_credentials: z.boolean().optional().default(false),
  })
  .strict();
export type UpdateMemberStatusRequest = z.infer<typeof UpdateMemberStatusRequestSchema>;

export const SetMemberRolesRequestSchema = z
  .object({
    roles: z
      .array(HumanRbacRole)
      .min(1)
      .max(6)
      .refine((arr) => new Set(arr).size === arr.length, "Duplicate roles are not allowed"),
    reason: z.string().trim().min(1).max(1000),
    expires_at: z.string().datetime().nullable().optional(),
  })
  .strict();
export type SetMemberRolesRequest = z.infer<typeof SetMemberRolesRequestSchema>;

export const RevokeMemberRoleRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000).optional().default("Role revoked by administrator"),
  })
  .strict();
export type RevokeMemberRoleRequest = z.infer<typeof RevokeMemberRoleRequestSchema>;

export const CreateOrganizationRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(200),
    region: z.string().trim().min(2).max(64).optional().default("us-east-1"),
    retention_days: z.number().int().min(7).max(3650).optional().default(90),
    idp_issuer: z
      .string()
      .trim()
      .url()
      .max(2048)
      .refine((v) => v.startsWith("https://"), "IdP issuer must use HTTPS")
      .nullable()
      .optional()
      .default(null),
  })
  .strict();
export type CreateOrganizationRequest = z.infer<typeof CreateOrganizationRequestSchema>;

export const CreateEnvironmentRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z][a-z0-9-]*$/, "Environment name must be lowercase letters, digits, and hyphens"),
    write_enabled: z.boolean().optional().default(false),
  })
  .strict();
export type CreateEnvironmentRequest = z.infer<typeof CreateEnvironmentRequestSchema>;

export const RegisterAgentRequestSchema = z
  .object({
    client_id: z
      .string()
      .trim()
      .min(2)
      .max(128)
      .regex(/^[a-zA-Z0-9._-]+$/, "Agent client_id may contain only letters, digits, '.', '_', '-'"),
    environment_id: z.string().uuid(),
    scopes: z
      .array(z.enum(["propose", "read", "apply"]))
      .min(1)
      .max(3)
      .optional()
      .default(["propose", "read"]),
    ttl_days: z.number().int().min(1).max(365).optional().default(30),
  })
  .strict();
export type RegisterAgentRequest = z.infer<typeof RegisterAgentRequestSchema>;

export const SimulatePolicyRequestSchema = z
  .object({
    action_name: z.string().trim().min(1).max(128),
    action_version: z.number().int().positive().optional().default(1),
    mode: z.enum(["shadow", "live"]).optional().default("shadow"),
    row_count: z.number().int().min(0).max(1000).optional().default(1),
    before_row: z.record(z.unknown()).optional().default({ customer_id: "cus_101", support_tier: "standard" }),
    proposed_updates: z.record(z.unknown()).optional().default({ support_tier: "priority" }),
    draft_rules: z.record(z.unknown()).optional(),
  })
  .strict();
export type SimulatePolicyRequest = z.infer<typeof SimulatePolicyRequestSchema>;

export const EnrollEdgeRequestSchema = z
  .object({
    edge_name: z
      .string()
      .trim()
      .min(2)
      .max(128)
      .regex(/^[a-zA-Z0-9._-]+$/, "Edge name may contain only letters, digits, '.', '_', '-'"),
    ttl_days: z.number().int().min(1).max(365).optional().default(90),
    shadow_only: z.boolean().optional().default(true),
  })
  .strict();
export type EnrollEdgeRequest = z.infer<typeof EnrollEdgeRequestSchema>;

export const RevokeEdgeRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000).optional().default("Edge credential revoked by administrator"),
  })
  .strict();
export type RevokeEdgeRequest = z.infer<typeof RevokeEdgeRequestSchema>;
