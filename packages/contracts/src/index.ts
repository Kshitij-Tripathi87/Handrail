import { z } from "zod";

/**
 * Handrail canonical contract — v1.
 * Single source of truth for state machine, action schema, errors and events.
 * Keep in sync with OpenAPI schema, SDK, DB migrations and UI.
 */

export type ULID = string;
export type UUID = string;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export const PrincipalKind = z.enum(["human", "agent", "service"]);
export type PrincipalKind = z.infer<typeof PrincipalKind>;

export const PrincipalSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  kind: PrincipalKind,
  name: z.string().min(1).max(200),
  role: z.string().min(1).max(100),
  active: z.boolean(),
  createdAt: z.string().datetime(), // RFC 3339 UTC
});
export type Principal = z.infer<typeof PrincipalSchema>;

export const TargetSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  name: z.string().min(1).max(200),
  environment: z.string().min(1).max(100),
  status: z.enum(["disabled", "enabled", "shadow", "stopped"]),
  owner: z.string().min(1).max(200),
  connectorType: z.string(), // for P0: "postgres"
  operationAllowlist: z.array(z.string()),
  credentialRef: z.string(), // reference only, never the secret itself
});
export type Target = z.infer<typeof TargetSchema>;

// ---------------------------------------------------------------------------
// Typed operation contract (P0 wedge)
// ---------------------------------------------------------------------------

export const SUPPORT_TIER_VALUES = ["standard", "priority", "critical"] as const;
export type SupportTier = (typeof SUPPORT_TIER_VALUES)[number];

export const SetSupportTierArguments = z.object({
  supportTier: z.enum(SUPPORT_TIER_VALUES),
});
export type SetSupportTierArguments = z.infer<typeof SetSupportTierArguments>;

export const OperationName = z.enum(["account.set_support_tier"]);
export type OperationName = z.infer<typeof OperationName>;

// Any future typed operation is added here, each with its own schema.
export const OperationArguments = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("account.set_support_tier"),
    resourceId: z.string().min(1).max(200),
    arguments: SetSupportTierArguments,
  }),
]);
export type OperationArguments = z.infer<typeof OperationArguments>;

// ---------------------------------------------------------------------------
// Proposal / action
// ---------------------------------------------------------------------------

export const ExecutionMode = z.enum(["shadow", "live"]);
export type ExecutionMode = z.infer<typeof ExecutionMode>;

export const ActionState = z.enum([
  "RECEIVED",
  "VALIDATED",
  "DENIED",
  "SHADOW_RECORDED",
  "AWAITING_APPROVAL",
  "READY",
  "DISPATCHING",
  "VERIFIED",
  "FAILED",
  "RECONCILIATION_REQUIRED",
  "CANCELLED",
  "EXPIRED",
  "REJECTED",
]);
export type ActionState = z.infer<typeof ActionState>;

export const ActionDecision = z.enum([
  "ALLOW",
  "DENY",
  "REQUIRE_APPROVAL",
  "NO_OP",
  "UNKNOWN",
]);
export type ActionDecision = z.infer<typeof ActionDecision>;

export const ApprovalState = z.enum([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
  "REVOKED",
]);
export type ApprovalState = z.infer<typeof ApprovalState>;

export const ProposalSchema = z.object({
  operation: OperationName,
  target: z.string().min(1).max(200), // target name
  resourceId: z.string().min(1).max(200),
  arguments: SetSupportTierArguments,
  reason: z.string().max(2000).optional().default(""),
  mode: ExecutionMode.default("shadow"),
});
export type Proposal = z.infer<typeof ProposalSchema>;

// Canonical normalized request used for digest and idempotency.
export const CanonicalRequestSchema = z.object({
  schemaVersion: z.literal("1"),
  operation: OperationName,
  target: z.string().min(1).max(200),
  resourceId: z.string().min(1).max(200),
  arguments: SetSupportTierArguments,
  environment: z.string().min(1).max(100),
});
export type CanonicalRequest = z.infer<typeof CanonicalRequestSchema>;

export const ActionSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  targetId: z.string().uuid(),
  agentId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200),
  requestDigest: z.string(),
  operation: OperationName,
  resourceId: z.string().min(1).max(200),
  expectedResourceVersion: z.number().int().nonnegative(),
  requestBody: ProposalSchema,
  state: ActionState,
  revision: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Action = z.infer<typeof ActionSchema>;

// ---------------------------------------------------------------------------
// Policy decision
// ---------------------------------------------------------------------------

export const PolicyDecisionParamsSchema = z.object({
  operation: OperationName,
  resourceId: z.string().max(200),
  currentSupportTier: z.enum(SUPPORT_TIER_VALUES),
  proposedSupportTier: z.enum(SUPPORT_TIER_VALUES),
  resourceVersion: z.number().int().nonnegative().optional(),
  matcher: z.object({
    allowedResourceIds: z.array(z.string()),
    allowedFields: z.array(z.string()),
    allowedTransitions: z.array(z.any()),
  }),
});
export type PolicyDecisionParams = z.infer<typeof PolicyDecisionParamsSchema>;

export const PolicyResultSchema = z.object({
  decision: ActionDecision,
  reason: z.string(),
  ruleId: z.string().optional(),
  policyVersion: z.number().int().positive().optional(),
  policyDigest: z.string().optional(),
});
export type PolicyResult = z.infer<typeof PolicyResultSchema>;

// ---------------------------------------------------------------------------
// Event / evidence
// ---------------------------------------------------------------------------

export const ActionEventSchema = z.object({
  organizationId: z.string().uuid(),
  actionId: z.string().uuid(),
  seq: z.number().int().positive(),
  eventType: z.string(),
  payload: z.record(z.any()),
  prevDigest: z.string().nullable().optional(),
  eventDigest: z.string().optional(),
  createdAt: z.string().datetime(),
});
export type ActionEvent = z.infer<typeof ActionEventSchema>;

export const ActionReadbackSchema = z.object({
  target: z.string(),
  resourceId: z.string(),
  observedVersion: z.number().int().nonnegative(),
  observedSupportTier: z.enum(SUPPORT_TIER_VALUES),
  walletStatus: z.string(), // "success" | "no-effect" | "conflict" | "unavailable"
  observedAt: z.string().datetime(),
  ledgerUuid: z.string().optional(),
});
export type ActionReadback = z.infer<typeof ActionReadbackSchema>;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const ErrorCode = z.enum([
  "INVALID_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "POLICY_DENY",
  "POLICY_ERROR",
  "TARGET_UNAVAILABLE",
  "STALE_VERSION",
  "INTERNAL_ERROR",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export function isCanonicalErrorJson(v: unknown): v is { error: { code: ErrorCode } } {
  if (typeof v !== "object" || v === null) return false;
  const e = (v as Record<string, unknown>).error;
  if (typeof e !== "object" || e === null) return false;
  const code = (e as Record<string, unknown>).code;
  return typeof code === "string" && (ErrorCode.options as readonly string[]).includes(code);
}

/**
 * Deterministic recursive canonical JSON serialization.
 * Sorts object keys at every depth and omits undefined object properties.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonicalizeJson((value as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`).join(",")}}`;
}

export * from "./errors.js";
export * from "./change-proposal.js";
export * from "./agent-run.js";
export * from "./organizations.js";
