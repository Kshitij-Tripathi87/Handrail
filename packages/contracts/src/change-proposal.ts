import { z } from "zod";
import { HandrailError } from "./errors.js";

/**
 * Canonical Handrail v1 Change Proposal Lifecycle & Wire Envelopes.
 * Implements Plan §3 (12 states, 21 guarded transitions) and §5 (CP <-> Edge Protocol).
 */

export const ProposalState = z.enum([
  "PROPOSED",
  "PENDING_REVIEW",
  "APPROVED",
  "APPLYING",
  "APPLIED",
  "STALE",
  "FAILED",
  "REJECTED",
  "EXPIRED",
  "UNDO_PENDING",
  "UNDONE",
  "UNDO_BLOCKED",
]);
export type ProposalState = z.infer<typeof ProposalState>;

export const TERMINAL_PROPOSAL_STATES = new Set<ProposalState>([
  "STALE",
  "FAILED",
  "REJECTED",
  "EXPIRED",
  "UNDONE",
  "UNDO_BLOCKED",
]);

export const TerminalReason = z.enum([
  "policy_denied",
  "policy_drift",
  "human_rejected",
  "requester_cancelled",
  "admin_cancelled",
  "kill_switch_blocked",
  "no_op",
]);
export type TerminalReason = z.infer<typeof TerminalReason>;

export const DecisionSource = z.enum(["policy", "human", "auto_non_production"]);
export type DecisionSource = z.infer<typeof DecisionSource>;

export const RbacRole = z.enum([
  "org_owner",
  "security_admin",
  "policy_admin",
  "reviewer",
  "developer",
  "auditor",
  "agent",
  "edge_gateway",
  "system",
  "reaper",
]);
export type RbacRole = z.infer<typeof RbacRole>;

export const TransitionTrigger = z.enum([
  "PROPOSE",
  "POLICY_DENY",
  "REQUIRE_REVIEW",
  "POLICY_ALLOW",
  "PREVIEW_FAIL",
  "APPROVE",
  "REJECT",
  "CANCEL",
  "EXPIRE",
  "POLICY_DRIFT",
  "DISPATCH_APPLY",
  "KILL_SWITCH",
  "APPLY_COMMIT",
  "APPLY_STALE",
  "APPLY_ERROR",
  "RECONCILE_FLAG",
  "RECONCILE_RESOLVE",
  "REQUEST_UNDO",
  "UNDO_COMMIT",
  "UNDO_CONFLICT",
  "UNDO_ERROR",
]);
export type TransitionTrigger = z.infer<typeof TransitionTrigger>;

// ---------------------------------------------------------------------------
// Inbound REST API strict schemas (reject unknown properties -> 422 UNKNOWN_FIELD)
// ---------------------------------------------------------------------------

export const CreateChangeProposalRequestSchema = z
  .object({
    action_name: z.string().min(1).max(128),
    action_version: z.number().int().positive().optional(),
    environment: z.string().min(1).max(64),
    parameters: z.record(z.unknown()),
    reason: z.string().max(2000).optional().default(""),
    mode: z.enum(["shadow", "live"]).default("shadow"),
    initiator_user_id: z.string().uuid().optional(),
  })
  .strict();
export type CreateChangeProposalRequest = z.infer<typeof CreateChangeProposalRequestSchema>;

export const ApproveProposalRequestSchema = z
  .object({
    preview_digest: z.string().min(1),
    policy_version: z.number().int().positive(),
    reason: z.string().max(1000).optional().default(""),
  })
  .strict();
export type ApproveProposalRequest = z.infer<typeof ApproveProposalRequestSchema>;

export const RejectProposalRequestSchema = z
  .object({
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type RejectProposalRequest = z.infer<typeof RejectProposalRequestSchema>;

export const UndoProposalRequestSchema = z
  .object({
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type UndoProposalRequest = z.infer<typeof UndoProposalRequestSchema>;

export const ReconcileProposalRequestSchema = z
  .object({
    resolution: z.enum(["APPLIED", "FAILED"]),
    attestation: z.string().min(1).max(2000),
    receipt_id: z.string().min(1).optional(),
  })
  .strict();
export type ReconcileProposalRequest = z.infer<typeof ReconcileProposalRequestSchema>;

// ---------------------------------------------------------------------------
// Signed Control-Plane <-> Edge Envelopes (Ed25519 over canonicalizeJson)
// ---------------------------------------------------------------------------

export const ApprovalArtifactSchema = z
  .object({
    schema_version: z.literal(1),
    artifact_id: z.string().uuid(),
    proposal_id: z.string().uuid(),
    tenant_id: z.string().uuid(),
    environment_id: z.string().uuid(),
    action_name: z.string().min(1),
    action_version: z.number().int().positive(),
    policy_version: z.number().int().positive(),
    proposal_digest: z.string().min(1),
    preview_digest: z.string().min(1),
    target_set_digest: z.string().min(1),
    reviewer_subject_id: z.string().min(1),
    approved_at: z.string().datetime(),
    expires_at: z.string().datetime(),
    nonce: z.string().min(1),
    kid: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();
export type SignedApprovalArtifact = z.infer<typeof ApprovalArtifactSchema>;

export const EdgeTaskType = z.enum(["PREVIEW", "APPLY", "UNDO", "RECONCILE"]);
export type EdgeTaskType = z.infer<typeof EdgeTaskType>;

export const EdgeTaskAssignmentPayloadSchema = z
  .object({
    schema_version: z.literal(1),
    edge_id: z.string().uuid(),
    message_id: z.string().uuid(),
    nonce: z.string().min(1),
    lease_id: z.string().uuid(),
    lease_token: z.string().min(1).optional(),
    epoch: z.number().int().positive(),
    task_type: EdgeTaskType,
    expires_at: z.string().datetime(),
    proposal: z
      .object({
        proposal_id: z.string().uuid(),
        agent_id: z.string().uuid(),
        revision: z.number().int().nonnegative(),
        tenant_id: z.string().uuid(),
        environment_id: z.string().uuid(),
        action: z.string().min(1),
        action_version: z.number().int().positive(),
        parameters: z.record(z.unknown()),
        request_digest: z.string().min(1),
        policy_version: z.number().int().positive(),
        policy_digest: z.string().min(1),
        target_set_digest: z.string().min(1).optional(),
        preview_digest: z.string().min(1).optional(),
        approval_artifact: ApprovalArtifactSchema.optional(),
      })
      .strict(),
    kid: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();
export type EdgeTaskAssignment = z.infer<typeof EdgeTaskAssignmentPayloadSchema>;

// ---------------------------------------------------------------------------
// Formal Transition Table & Guard Validator (Plan §3.2 — 21 transitions)
// ---------------------------------------------------------------------------

export interface TransitionRule {
  from: ProposalState | null;
  trigger: TransitionTrigger;
  to: ProposalState;
  allowedActors: ReadonlyArray<RbacRole>;
}

export const TRANSITION_TABLE: ReadonlyArray<TransitionRule> = [
  { from: null, trigger: "PROPOSE", to: "PROPOSED", allowedActors: ["agent"] },
  { from: null, trigger: "POLICY_DENY", to: "REJECTED", allowedActors: ["system"] },
  { from: "PROPOSED", trigger: "REQUIRE_REVIEW", to: "PENDING_REVIEW", allowedActors: ["system"] },
  { from: "PROPOSED", trigger: "POLICY_ALLOW", to: "APPROVED", allowedActors: ["system"] },
  { from: "PROPOSED", trigger: "PREVIEW_FAIL", to: "FAILED", allowedActors: ["system", "edge_gateway"] },
  { from: "PENDING_REVIEW", trigger: "APPROVE", to: "PENDING_REVIEW", allowedActors: ["reviewer"] },
  { from: "PENDING_REVIEW", trigger: "APPROVE", to: "APPROVED", allowedActors: ["reviewer"] },
  { from: "PENDING_REVIEW", trigger: "REJECT", to: "REJECTED", allowedActors: ["reviewer"] },
  { from: "PENDING_REVIEW", trigger: "CANCEL", to: "REJECTED", allowedActors: ["agent", "security_admin"] },
  { from: "APPROVED", trigger: "CANCEL", to: "REJECTED", allowedActors: ["agent", "security_admin"] },
  { from: "PENDING_REVIEW", trigger: "EXPIRE", to: "EXPIRED", allowedActors: ["reaper", "system"] },
  { from: "APPROVED", trigger: "EXPIRE", to: "EXPIRED", allowedActors: ["reaper", "system"] },
  { from: "PENDING_REVIEW", trigger: "POLICY_DRIFT", to: "REJECTED", allowedActors: ["system"] },
  { from: "APPROVED", trigger: "POLICY_DRIFT", to: "REJECTED", allowedActors: ["system"] },
  { from: "APPROVED", trigger: "DISPATCH_APPLY", to: "APPLYING", allowedActors: ["edge_gateway", "system"] },
  { from: "APPROVED", trigger: "KILL_SWITCH", to: "REJECTED", allowedActors: ["security_admin", "edge_gateway", "system"] },
  { from: "APPLYING", trigger: "APPLY_COMMIT", to: "APPLIED", allowedActors: ["edge_gateway", "system"] },
  { from: "APPLYING", trigger: "APPLY_STALE", to: "STALE", allowedActors: ["edge_gateway", "system"] },
  { from: "APPLYING", trigger: "APPLY_ERROR", to: "FAILED", allowedActors: ["edge_gateway", "system"] },
  { from: "APPLYING", trigger: "RECONCILE_FLAG", to: "APPLYING", allowedActors: ["reaper", "edge_gateway", "system"] },
  { from: "APPLYING", trigger: "RECONCILE_RESOLVE", to: "APPLIED", allowedActors: ["edge_gateway", "security_admin"] },
  { from: "APPLYING", trigger: "RECONCILE_RESOLVE", to: "FAILED", allowedActors: ["edge_gateway", "security_admin"] },
  { from: "APPLIED", trigger: "REQUEST_UNDO", to: "UNDO_PENDING", allowedActors: ["reviewer"] },
  { from: "UNDO_PENDING", trigger: "UNDO_COMMIT", to: "UNDONE", allowedActors: ["edge_gateway", "system"] },
  { from: "UNDO_PENDING", trigger: "UNDO_CONFLICT", to: "UNDO_BLOCKED", allowedActors: ["edge_gateway", "system"] },
  { from: "UNDO_PENDING", trigger: "UNDO_ERROR", to: "FAILED", allowedActors: ["edge_gateway", "system"] },
  { from: "UNDO_PENDING", trigger: "RECONCILE_FLAG", to: "UNDO_PENDING", allowedActors: ["reaper", "edge_gateway", "system"] },
];

export interface TransitionGuardInput {
  from: ProposalState | null;
  trigger: TransitionTrigger;
  to: ProposalState;
  actorRole: RbacRole;
  actorId: string;
  requesterId?: string;
  mode?: "shadow" | "live";
  environment?: string;
  terminalReason?: TerminalReason;
  reconciliationRequired?: boolean;
  expiresAt?: Date;
  now?: Date;
  killSwitchActive?: boolean;
  digestMatch?: boolean;
  policyVersionMatch?: boolean;
}

/**
 * Pure deterministic guard for every proposal state transition (INV-1 + Plan §3.2).
 * Throws typed HandrailError on any illegal transition, role violation, expiry, or drift.
 */
export function assertValidTransition(input: TransitionGuardInput): void {
  if (input.from !== null && TERMINAL_PROPOSAL_STATES.has(input.from)) {
    throw new HandrailError("STATE_CONFLICT", `Terminal state ${input.from} cannot transition via ${input.trigger}`);
  }

  const rule = TRANSITION_TABLE.find(
    (r) => r.from === input.from && r.trigger === input.trigger && r.to === input.to
  );
  if (!rule) {
    throw new HandrailError(
      "STATE_CONFLICT",
      `Illegal transition from ${String(input.from)} to ${input.to} on ${input.trigger}`
    );
  }

  if (!rule.allowedActors.includes(input.actorRole)) {
    throw new HandrailError(
      "FORBIDDEN",
      `Role ${input.actorRole} is not allowed to perform ${input.trigger}`
    );
  }

  if (input.to === "REJECTED" && !input.terminalReason) {
    throw new HandrailError("INVALID_REQUEST", "Transition to REJECTED requires terminalReason");
  }

  if (input.trigger === "APPROVE") {
    if (input.requesterId && input.actorId === input.requesterId) {
      throw new HandrailError("SEPARATION_OF_DUTIES", "Reviewer cannot approve own proposal");
    }
    if (input.digestMatch === false || input.policyVersionMatch === false) {
      throw new HandrailError("DIGEST_MISMATCH", "Preview digest or policy version no longer matches");
    }
    if (input.killSwitchActive) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active");
    }
  }

  if (input.trigger === "POLICY_ALLOW" && input.environment === "production") {
    throw new HandrailError("POLICY_DENY", "Production writes require human approval");
  }

  if (input.mode === "shadow" && (input.to === "APPROVED" || input.to === "APPLYING" || input.to === "APPLIED")) {
    throw new HandrailError("STATE_CONFLICT", "Shadow proposals cannot enter approval or execution states");
  }

  if (
    (input.trigger === "APPROVE" || input.trigger === "DISPATCH_APPLY" || input.trigger === "REQUEST_UNDO") &&
    input.expiresAt &&
    (input.now ?? new Date()) >= input.expiresAt
  ) {
    throw new HandrailError("PROPOSAL_EXPIRED", "Proposal or undo window has expired");
  }

  if (input.trigger === "RECONCILE_RESOLVE" && !input.reconciliationRequired) {
    throw new HandrailError("STATE_CONFLICT", "Proposal does not have reconciliation_required set");
  }
}
