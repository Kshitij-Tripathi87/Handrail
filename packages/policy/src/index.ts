import { z } from "zod";
import { createHash } from "node:crypto";
import { canonicalizeJson, type PolicyResult, type OperationName, type SupportTier } from "@handrail/contracts";

/**
 * Policy YAML schema (mirrors starter/policy.yaml, extends as needed).
 * The evaluator consumes this structure and is the ONLY place that
 * implements policy logic — not SQL, not prompts, not config files.
 */

export const AllowedTransitionSchema = z.object({
  from: z.string(),
  to: z.string(),
  decision: z.enum(["allow", "deny", "require_approval", "no_op"]),
  approverRole: z.string().optional(),
  approvalTtlSeconds: z.number().int().positive().optional(),
});
export type AllowedTransition = z.infer<typeof AllowedTransitionSchema>;

export const DenyIfSchema = z.enum([
  "missing_trusted_actor",
  "missing_resource_version",
  "missing_policy_version",
  "caller_has_direct_target_write_access",
  "operation_or_field_unknown",
  "target_or_resource_not_allowlisted",
  "approval_expired_or_already_used",
  "resource_version_changed",
  "policy_or_approver_revoked",
  "kill_switch_enabled",
]);
export type DenyIf = z.infer<typeof DenyIfSchema>;

export const PolicyOperationSchema = z.object({
  target: z.string().min(1),
  allowedResourceIds: z.array(z.string()).min(1),
  allowedFields: z.array(z.string()).min(1),
  allowedTransitions: z.array(AllowedTransitionSchema).min(1),
  denyIf: z.array(DenyIfSchema).optional().default([]),
});
export type PolicyOperation = z.infer<typeof PolicyOperationSchema>;

export const PolicyDocumentSchema = z.object({
  schemaVersion: z.number().int().min(1).max(99),
  policyId: z.string().min(1),
  environment: z.string().min(1),
  defaultDecision: z.enum(["allow", "deny"]),
  validUntil: z.string().datetime(),
  operations: z.record(PolicyOperationSchema),
});
export type PolicyDocument = z.infer<typeof PolicyDocumentSchema>;

export const PolicyVersionSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  version: z.number().int().positive(),
  digest: z.string(), // SHA-256 of normalized JSON
  policyDocument: PolicyDocumentSchema,
  validUntil: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type PolicyVersion = z.infer<typeof PolicyVersionSchema>;

// ---------------------------------------------------------------------------
// Evaluator context
// ---------------------------------------------------------------------------

export interface EvaluatorContext {
  operation: OperationName;
  target: string;
  resourceId: string;
  currentSupportTier: SupportTier;
  proposedSupportTier: SupportTier;
  resourceVersion: number | null;
  policyVersion: PolicyVersion | null;
  environment: string;
  // Trusted facts gathered server-side, never from the caller:
  trustedActor: { id: string; kind: string; role: string } | null;
  killSwitchEnabled: boolean;
  // deny_if pre-conditions already checked:
  missingTrustedActor: boolean;
  missingResourceVersion: boolean;
  missingPolicyVersion: boolean;
  callerHasDirectTargetWriteAccess: boolean;
  operationOrFieldUnknown: boolean;
  targetOrResourceNotAllowlisted: boolean;
}

// ---------------------------------------------------------------------------
// Deterministic evaluator
// ---------------------------------------------------------------------------

/**
 * Pure function: same inputs → same output, zero network, zero secrets.
 * Ordering matters: deny-if first, then transition lookup, then default.
 */
export function evaluatePolicy(ctx: EvaluatorContext): PolicyResult {
  if (!ctx.policyVersion) {
    return {
      decision: "UNKNOWN",
      reason: "policy: no active policy version for this environment",
      policyVersion: undefined,
      policyDigest: undefined,
    };
  }

  const policy = ctx.policyVersion.policyDocument;

  if (!policy) {
    return {
      decision: "UNKNOWN",
      reason: "policy: no active policy version for this environment",
      policyVersion: undefined,
      policyDigest: undefined,
    };
  }

  if (new Date(policy.validUntil) < new Date()) {
    return {
      decision: "UNKNOWN",
      reason: "policy: active policy version has expired",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  const ops = policy.operations[ctx.operation];
  if (!ops) {
    return {
      decision: "DENY",
      reason: `policy: operation '${ctx.operation}' not found in active policy`,
      ruleId: "operation.unknown",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 1. Hard deny-if pre-conditions
  const hardDenialReasons: Array<{ reason: string; ruleId: string }> = [];

  if (ctx.missingTrustedActor) {
    hardDenialReasons.push({ reason: "policy: no authenticated trusted actor", ruleId: "missing_trusted_actor" });
  }
  if (ctx.callerHasDirectTargetWriteAccess) {
    hardDenialReasons.push({ reason: "policy: caller has direct target write access", ruleId: "caller_has_direct_target_write_access" });
  }
  if (ctx.operationOrFieldUnknown) {
    hardDenialReasons.push({ reason: "policy: operation or field is unknown", ruleId: "operation_or_field_unknown" });
  }
  if (ctx.targetOrResourceNotAllowlisted) {
    hardDenialReasons.push({ reason: "policy: target or resource ID is not in the allowlist", ruleId: "target_or_resource_not_allowlisted" });
  }
  if (ctx.missingResourceVersion) {
    hardDenialReasons.push({ reason: "policy: resource version could not be determined", ruleId: "missing_resource_version" });
  }
  if (ctx.missingPolicyVersion) {
    hardDenialReasons.push({ reason: "policy: policy version could not be determined", ruleId: "missing_policy_version" });
  }
  if (ctx.killSwitchEnabled) {
    hardDenialReasons.push({ reason: "policy: environment stop/kill switch is active", ruleId: "kill_switch_enabled" });
  }

  if (hardDenialReasons.length > 0) {
    return {
      decision: "DENY",
      reason: hardDenialReasons[0].reason,
      ruleId: hardDenialReasons[0].ruleId,
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 2. Check resource not allowlisted
  if (!ops.allowedResourceIds.includes(ctx.resourceId)) {
    return {
      decision: "DENY",
      reason: `policy: resource '${ctx.resourceId}' is not in the allowlist`,
      ruleId: "resource.not_allowlisted",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 3. Check field
  const allowedFields = ops.allowedFields as string[];
  // P0 only has support_tier; future ops add fields here.
  const requestedFields = Object.keys(ctx.proposedSupportTier ? { supportTier: ctx.proposedSupportTier } : {});
  for (const f of requestedFields) {
    if (!allowedFields.includes(f)) {
      return {
        decision: "DENY",
        reason: `policy: field '${f}' is not in the allowed fields`,
        ruleId: "field.not_allowed",
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    }
  }

  // 4. Match transition
  const transition = ops.allowedTransitions.find(
    (t: AllowedTransition) => t.from === ctx.currentSupportTier && t.to === ctx.proposedSupportTier
  );

  if (!transition) {
    return {
      decision: "DENY",
      reason: `policy: no rule for transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}'`,
      ruleId: "transition.not_found",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 5. Apply decision
  switch (transition.decision) {
    case "allow":
      return {
        decision: "ALLOW",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' is allowed`,
        ruleId: transition.approverRole ?? `transition.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    case "no_op":
      return {
        decision: "NO_OP",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' is a no-op (no target mutation will occur)`,
        ruleId: transition.approverRole ?? `no_op.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    case "require_approval":
      return {
        decision: "REQUIRE_APPROVAL",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' requires human approval (role: ${transition.approverRole ?? "operations_approver"})`,
        ruleId: transition.approverRole ?? `require_approval.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    case "deny":
      return {
        decision: "DENY",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' is denied by rule`,
        ruleId: `deny.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    default:
      return {
        decision: "UNKNOWN",
        reason: `policy: evaluator encountered an unknown decision for this transition`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
  }
}

// ---------------------------------------------------------------------------
// Canonical digest (for policy version binding)
// ---------------------------------------------------------------------------

export function computePolicyDigest(policyDocument: unknown): string {
  const normalized = canonicalizeJson(policyDocument);
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function computeRequestDigest(
  operation: OperationName,
  target: string,
  resourceId: string,
  arguments_: { supportTier: SupportTier },
  environment: string
): string {
  const payload = { operation, target, resourceId, arguments: arguments_, environment };
  return createHash("sha256").update(canonicalizeJson(payload), "utf8").digest("hex");
}

export * from "./v2.js";
