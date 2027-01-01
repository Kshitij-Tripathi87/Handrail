import { z } from "zod";
import type { CanonicalErrorCode, TerminalReason } from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";

/**
 * Deterministic Proposal Policy Evaluator v2 (Handbook §5-6, PR-001..PR-005).
 * Pure function: zero network calls, zero model inference, zero side effects.
 */

export const PolicyRuleDecision = z.enum(["allow", "deny", "require_approval"]);
export type PolicyRuleDecision = z.infer<typeof PolicyRuleDecision>;

export const PolicyActionRuleSchema = z
  .object({
    action: z.string().min(1),
    allowed_environments: z.array(z.string().min(1)).optional(),
    max_rows_override: z.number().int().positive().optional(),
    decision: PolicyRuleDecision,
    approver_role: z.string().min(1).default("reviewer"),
    approval_ttl_seconds: z.number().int().positive().default(900),
    enforce_creator_sod: z.boolean().optional(),
    min_approvals: z.number().int().min(1).max(3).optional(),
  })
  .strict();
export type PolicyActionRule = z.infer<typeof PolicyActionRuleSchema>;

export const PolicyRuleSetV2Schema = z
  .object({
    schema_version: z.literal(1),
    policy_id: z.string().min(1),
    version: z.number().int().positive(),
    environment: z.string().min(1),
    valid_until: z.string().datetime(),
    default_decision: z.literal("deny"),
    rules: z.array(PolicyActionRuleSchema),
  })
  .strict();
export type PolicyRuleSetV2 = z.infer<typeof PolicyRuleSetV2Schema>;

export interface ProposalPolicyInput {
  actionDef: ActionDefinition;
  policy: PolicyRuleSetV2 | null;
  policyDigest: string | null;
  environment: string;
  trustedActor: { id: string; role: string; active: boolean } | null;
  killSwitchActive: boolean;
  rowCount: number;
  beforeRows: Array<Record<string, unknown>>;
  proposedUpdates: Record<string, unknown>;
  now: Date;
}

export interface ProposalPolicyOutcome {
  decision: "ALLOW" | "REQUIRE_APPROVAL" | "DENY" | "NO_OP";
  reason: string;
  ruleId: string;
  terminalReason?: TerminalReason;
  errorCode?: CanonicalErrorCode;
  policyVersion?: number;
  policyDigest?: string;
  approverRole?: string;
  approvalTtlSeconds?: number;
  enforceCreatorSod?: boolean;
  minApprovals?: number;
}

export function evaluateProposalPolicy(input: ProposalPolicyInput): ProposalPolicyOutcome {
  if (input.killSwitchActive) {
    return {
      decision: "DENY",
      reason: "Environment kill switch is active",
      ruleId: "kill_switch_active",
      terminalReason: "kill_switch_blocked",
      errorCode: "KILL_SWITCH_ACTIVE",
    };
  }

  if (!input.trustedActor || !input.trustedActor.active) {
    return {
      decision: "DENY",
      reason: "No active authenticated principal",
      ruleId: "missing_trusted_actor",
      terminalReason: "policy_denied",
      errorCode: "UNAUTHENTICATED",
    };
  }

  if (!input.policy || !input.policyDigest) {
    return {
      decision: "DENY",
      reason: "No active policy bundle for environment",
      ruleId: "policy_unavailable",
      terminalReason: "policy_denied",
      errorCode: "POLICY_UNAVAILABLE",
    };
  }

  if (new Date(input.policy.valid_until) <= input.now) {
    return {
      decision: "DENY",
      reason: "Active policy version has expired",
      ruleId: "policy_expired",
      terminalReason: "policy_denied",
      errorCode: "POLICY_UNAVAILABLE",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (input.policy.environment !== input.environment) {
    return {
      decision: "DENY",
      reason: `Policy environment '${input.policy.environment}' does not match target environment '${input.environment}'`,
      ruleId: "policy_environment_mismatch",
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (!input.actionDef.enabled || !input.actionDef.limits.allowed_environments.includes(input.environment)) {
    return {
      decision: "DENY",
      reason: `Action ${input.actionDef.action} is not permitted in environment '${input.environment}'`,
      ruleId: "environment_not_allowed",
      terminalReason: "policy_denied",
      errorCode: "ACTION_NOT_ALLOWED",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (input.rowCount === 0) {
    return {
      decision: "DENY",
      reason: "Target selector matched zero rows",
      ruleId: "zero_match",
      terminalReason: "policy_denied",
      errorCode: "ZERO_MATCH",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  const rule = input.policy.rules.find((r) => r.action === input.actionDef.action);
  if (!rule) {
    return {
      decision: "DENY",
      reason: `No policy rule permits '${input.actionDef.action}'`,
      ruleId: "default_deny",
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (rule.allowed_environments && !rule.allowed_environments.includes(input.environment)) {
    return {
      decision: "DENY",
      reason: `Policy rule for '${input.actionDef.action}' does not permit environment '${input.environment}'`,
      ruleId: "rule_environment_not_allowed",
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  const effectiveMaxRows = Math.min(
    input.actionDef.limits.max_rows,
    rule.max_rows_override ?? input.actionDef.limits.max_rows
  );
  if (input.rowCount > effectiveMaxRows) {
    return {
      decision: "DENY",
      reason: `Matched row count (${input.rowCount}) exceeds max_rows (${effectiveMaxRows})`,
      ruleId: "row_limit_exceeded",
      terminalReason: "policy_denied",
      errorCode: "ROW_LIMIT_EXCEEDED",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (rule.decision === "deny") {
    return {
      decision: "DENY",
      reason: `Policy explicitly denies '${input.actionDef.action}'`,
      ruleId: `deny.${input.actionDef.action}`,
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (input.beforeRows.length === 0) {
    return {
      decision: "DENY",
      reason: "Preview matched rows but supplied no before-state snapshot",
      ruleId: "missing_before_state",
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  const hasMutation = input.beforeRows.some((row) =>
    Object.entries(input.proposedUpdates).some(([col, val]) => row[col] !== val)
  );
  if (!hasMutation) {
    return {
      decision: "NO_OP",
      reason: "All target rows already match proposed values; zero mutation required",
      ruleId: `no_op.${input.actionDef.action}`,
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  // ADR-006: production writes always require authenticated human approval during pilot.
  if (input.environment === "production" || rule.decision === "require_approval") {
    return {
      decision: "REQUIRE_APPROVAL",
      reason: `Human reviewer approval required (role: ${rule.approver_role})`,
      ruleId: `require_approval.${input.actionDef.action}`,
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
      approverRole: rule.approver_role,
      approvalTtlSeconds: rule.approval_ttl_seconds,
      enforceCreatorSod: rule.enforce_creator_sod ?? false,
      minApprovals: rule.min_approvals ?? 1,
    };
  }

  return {
    decision: "ALLOW",
    reason: `Non-production policy allows '${input.actionDef.action}'`,
    ruleId: `allow.${input.actionDef.action}`,
    policyVersion: input.policy.version,
    policyDigest: input.policyDigest,
  };
}

// ---------------------------------------------------------------------------
// Field-level sensitivity redaction (T22, Handbook §8.5)
// ---------------------------------------------------------------------------

export function redactRow(
  row: Record<string, unknown>,
  sensitivity: { display_columns: string[]; redact_columns: string[] }
): Record<string, unknown> {
  const redactedSet = new Set(sensitivity.redact_columns);
  const out: Record<string, unknown> = {};

  for (const col of sensitivity.display_columns) {
    if (redactedSet.has(col)) {
      out[col] = "[REDACTED]";
    } else if (col in row) {
      out[col] = row[col];
    }
  }
  return out;
}

export function redactDiffRows(
  beforeRows: Array<Record<string, unknown>>,
  proposedUpdates: Record<string, unknown>,
  sensitivity: { display_columns: string[]; redact_columns: string[] }
): Array<{ before: Record<string, unknown>; after: Record<string, unknown>; redacted_columns: string[] }> {
  const redactedCols = [...sensitivity.redact_columns];
  return beforeRows.map((row) => {
    const afterFull = { ...row, ...proposedUpdates };
    return {
      before: redactRow(row, sensitivity),
      after: redactRow(afterFull, sensitivity),
      redacted_columns: redactedCols,
    };
  });
}
