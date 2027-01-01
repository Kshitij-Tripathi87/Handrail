import { z } from "zod";
import { HandrailError } from "./errors.js";

/**
 * Independent state machines for Agent Runs, Execution Attempts, and Evidence Verification (ADR-011).
 * Never collapsed into the 12-state Change Proposal lifecycle.
 */

export const AgentRunState = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "paused",
  "cancelling",
  "completed",
  "failed",
  "expired",
]);
export type AgentRunState = z.infer<typeof AgentRunState>;

export const TERMINAL_AGENT_RUN_STATES = new Set<AgentRunState>([
  "completed",
  "failed",
  "expired",
]);

export const AgentRunTrigger = z.enum([
  "START",
  "WAIT_APPROVAL",
  "PAUSE",
  "RESUME",
  "REQUEST_CANCEL",
  "FINISH_CANCEL",
  "COMPLETE",
  "FAIL",
  "EXPIRE",
]);
export type AgentRunTrigger = z.infer<typeof AgentRunTrigger>;

export interface AgentRunTransitionRule {
  from: AgentRunState;
  trigger: AgentRunTrigger;
  to: AgentRunState;
}

export const AGENT_RUN_TRANSITION_TABLE: ReadonlyArray<AgentRunTransitionRule> = [
  { from: "queued", trigger: "START", to: "running" },
  { from: "queued", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "queued", trigger: "EXPIRE", to: "expired" },
  { from: "running", trigger: "WAIT_APPROVAL", to: "waiting_approval" },
  { from: "running", trigger: "PAUSE", to: "paused" },
  { from: "running", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "running", trigger: "COMPLETE", to: "completed" },
  { from: "running", trigger: "FAIL", to: "failed" },
  { from: "running", trigger: "EXPIRE", to: "expired" },
  { from: "waiting_approval", trigger: "RESUME", to: "running" },
  { from: "waiting_approval", trigger: "PAUSE", to: "paused" },
  { from: "waiting_approval", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "waiting_approval", trigger: "EXPIRE", to: "expired" },
  { from: "waiting_approval", trigger: "FAIL", to: "failed" },
  { from: "paused", trigger: "RESUME", to: "running" },
  { from: "paused", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "paused", trigger: "EXPIRE", to: "expired" },
  { from: "cancelling", trigger: "FINISH_CANCEL", to: "failed" },
  { from: "cancelling", trigger: "FAIL", to: "failed" },
];

export function assertValidAgentRunTransition(
  from: AgentRunState,
  trigger: AgentRunTrigger,
  to: AgentRunState
): void {
  if (TERMINAL_AGENT_RUN_STATES.has(from)) {
    throw new HandrailError("STATE_CONFLICT", `Terminal agent_run state '${from}' cannot transition via '${trigger}'`);
  }
  const ok = AGENT_RUN_TRANSITION_TABLE.some((r) => r.from === from && r.trigger === trigger && r.to === to);
  if (!ok) {
    throw new HandrailError("STATE_CONFLICT", `Illegal agent_run transition '${from}' -> '${to}' on '${trigger}'`);
  }
}

/**
 * Ten external hard limits enforced outside the LLM (Plan Phase 3).
 */
export const AgentRunLimitsSchema = z
  .object({
    max_steps: z.number().int().min(1).max(100).default(12),
    max_wall_clock_ms: z.number().int().min(1_000).max(3_600_000).default(300_000),
    max_input_tokens: z.number().int().min(100).max(10_000_000).default(100_000),
    max_output_tokens: z.number().int().min(100).max(2_000_000).default(25_000),
    max_cost_micros: z.number().int().min(1).max(1_000_000_000).default(5_000_000),
    max_retries_per_step: z.number().int().min(0).max(5).default(2),
    max_tool_calls: z.number().int().min(1).max(200).default(24),
    max_tool_duration_ms: z.number().int().min(500).max(120_000).default(15_000),
    max_concurrent_runs_per_tenant: z.number().int().min(1).max(500).default(25),
    max_proposals_per_run: z.number().int().min(1).max(50).default(5),
  })
  .strict();
export type AgentRunLimits = z.infer<typeof AgentRunLimitsSchema>;

export const AgentRunUsageSchema = z
  .object({
    steps: z.number().int().nonnegative().default(0),
    input_tokens: z.number().int().nonnegative().default(0),
    output_tokens: z.number().int().nonnegative().default(0),
    cost_micros: z.number().int().nonnegative().default(0),
    tool_calls: z.number().int().nonnegative().default(0),
    proposals_created: z.number().int().nonnegative().default(0),
    wall_clock_ms: z.number().int().nonnegative().default(0),
  })
  .strict();
export type AgentRunUsage = z.infer<typeof AgentRunUsageSchema>;

export const CreateAgentRunRequestSchema = z
  .object({
    environment: z.string().min(1).max(64),
    objective: z.string().min(1).max(4000),
    allowed_actions: z.array(z.string().min(1).max(128)).max(50).optional(),
    limits: AgentRunLimitsSchema.partial().optional(),
  })
  .strict();
export type CreateAgentRunRequest = z.infer<typeof CreateAgentRunRequestSchema>;

export const CreateDelegationRequestSchema = z
  .object({
    delegate_name: z.string().min(1).max(128),
    scopes: z.array(z.string().min(1).max(128)).min(1).max(50),
    allowed_actions: z.array(z.string().min(1).max(128)).max(50).optional(),
    environment: z.string().min(1).max(64).optional(),
    ttl_seconds: z.number().int().min(30).max(86_400),
    max_calls: z.number().int().min(1).max(10_000).default(100),
  })
  .strict();
export type CreateDelegationRequest = z.infer<typeof CreateDelegationRequestSchema>;

// Machine #3 & #4: Execution Attempt & Evidence Verification states (ADR-011)
export const ExecutionAttemptStatus = z.enum([
  "pending",
  "leased",
  "acked",
  "completed",
  "failed",
  "reconciliation_required",
  "dead_letter",
]);
export type ExecutionAttemptStatus = z.infer<typeof ExecutionAttemptStatus>;

export const VerificationStatus = z.enum([
  "attempted",
  "executed",
  "verified",
  "failed",
  "reconciliation_required",
]);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

export const EdgeTaskAckRequestSchema = z
  .object({
    lease_token: z.string().min(1),
    epoch: z.number().int().positive(),
    stage: z.enum(["heartbeat", "executing", "verifying"]).default("heartbeat"),
    lease_ttl_ms: z.number().int().min(5_000).max(300_000).optional(),
  })
  .strict();
export type EdgeTaskAckRequest = z.infer<typeof EdgeTaskAckRequestSchema>;

// ---------------------------------------------------------------------------
// WP-R3: Durable Agent-Run Leasing, Step Attempts & Checkpoint Resume
// ---------------------------------------------------------------------------

export const AgentRunRecoveryState = z.enum([
  "none",
  "recovering",
  "operator_required",
  "incompatible_checkpoint",
  "cancelling_recovery",
]);
export type AgentRunRecoveryState = z.infer<typeof AgentRunRecoveryState>;

export const AgentStepAttemptKind = z.enum(["model", "tool", "proposal", "checkpoint", "system"]);
export type AgentStepAttemptKind = z.infer<typeof AgentStepAttemptKind>;

export const AgentStepAttemptStatus = z.enum([
  "started",
  "provider_call_started",
  "response_received",
  "committed",
  "failed",
  "provider_call_unknown",
  "unknown",
]);
export type AgentStepAttemptStatus = z.infer<typeof AgentStepAttemptStatus>;

export const AgentStepRecoveryDisposition = z.enum([
  "retry_safe",
  "reconcile_external",
  "operator_required",
  "aborted",
]);
export type AgentStepRecoveryDisposition = z.infer<typeof AgentStepRecoveryDisposition>;

export const SUPPORTED_AGENT_CHECKPOINT_SCHEMA_VERSIONS: readonly number[] = [1];

export const ClaimAgentRunLeaseRequestSchema = z
  .object({
    worker_id: z.string().trim().min(1).max(128),
    lease_ttl_ms: z.number().int().min(5_000).max(300_000).default(30_000),
    runtime_version: z.string().trim().min(1).max(64).default("1.0.0"),
    supported_checkpoint_schema_versions: z.array(z.number().int().positive()).min(1).max(10).default([1]),
  })
  .strict();
export type ClaimAgentRunLeaseRequest = z.infer<typeof ClaimAgentRunLeaseRequestSchema>;

export const HeartbeatAgentRunLeaseRequestSchema = z
  .object({
    worker_id: z.string().trim().min(1).max(128),
    lease_epoch: z.number().int().positive(),
    lease_token: z.string().min(8).max(256),
    lease_ttl_ms: z.number().int().min(5_000).max(300_000).default(30_000),
  })
  .strict();
export type HeartbeatAgentRunLeaseRequest = z.infer<typeof HeartbeatAgentRunLeaseRequestSchema>;

export const ReleaseAgentRunLeaseRequestSchema = z
  .object({
    worker_id: z.string().trim().min(1).max(128),
    lease_epoch: z.number().int().positive(),
    lease_token: z.string().min(8).max(256),
    next_status: z.enum(["queued", "waiting_approval", "completed", "failed"]).optional(),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();
export type ReleaseAgentRunLeaseRequest = z.infer<typeof ReleaseAgentRunLeaseRequestSchema>;

export const StartAgentStepAttemptRequestSchema = z
  .object({
    worker_id: z.string().trim().min(1).max(128),
    lease_epoch: z.number().int().positive(),
    lease_token: z.string().min(8).max(256),
    step_index: z.number().int().nonnegative(),
    logical_action_name: z.string().trim().min(1).max(128),
    kind: AgentStepAttemptKind,
    side_effect_capable: z.boolean().default(false),
    idempotency_key: z.string().trim().min(8).max(256).optional(),
    input_redacted: z.record(z.unknown()).default({}),
    provider: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(128).optional(),
    provider_request_key: z.string().trim().min(1).max(256).optional(),
    budget_reservation_id: z.string().uuid().optional(),
  })
  .strict();
export type StartAgentStepAttemptRequest = z.infer<typeof StartAgentStepAttemptRequestSchema>;

export const RecordAgentStepAttemptOutcomeRequestSchema = z
  .object({
    worker_id: z.string().trim().min(1).max(128),
    lease_epoch: z.number().int().positive(),
    lease_token: z.string().min(8).max(256),
    status: z.enum(["response_received", "failed", "provider_call_unknown", "unknown"]),
    input_tokens: z.number().int().nonnegative().optional(),
    output_tokens: z.number().int().nonnegative().optional(),
    cost_micros: z.number().int().nonnegative().optional(),
    external_proposal_id: z.string().uuid().nullable().optional(),
    external_operation_ref: z.string().trim().max(256).nullable().optional(),
    recovery_disposition: AgentStepRecoveryDisposition.optional(),
    error_code: z.string().trim().max(64).nullable().optional(),
    error_message: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type RecordAgentStepAttemptOutcomeRequest = z.infer<typeof RecordAgentStepAttemptOutcomeRequestSchema>;

export const CommitAgentStepCheckpointRequestSchema = z
  .object({
    worker_id: z.string().trim().min(1).max(128),
    lease_epoch: z.number().int().positive(),
    lease_token: z.string().min(8).max(256),
    step_index: z.number().int().nonnegative(),
    expected_prev_checkpoint_digest: z.string().min(8).max(128).nullable().default(null),
    step_id: z.string().uuid().optional(),
    attempt_id: z.string().uuid().optional(),
    kind: AgentStepAttemptKind,
    step_status: z.enum(["completed", "waiting_approval", "failed"]).default("completed"),
    input_redacted: z.record(z.unknown()).default({}),
    output_redacted: z.record(z.unknown()).default({}),
    proposal_id: z.string().uuid().nullable().optional(),
    error_code: z.string().trim().max(64).nullable().optional(),
    duration_ms: z.number().int().nonnegative().default(0),
    current_node_id: z.string().trim().min(1).max(128),
    next_node_id: z.string().trim().min(1).max(128).nullable().default(null),
    runtime_version: z.string().trim().min(1).max(64).default("1.0.0"),
    checkpoint_schema_version: z.number().int().positive().default(1),
    waiting_proposal_ids: z.array(z.string().uuid()).max(50).default([]),
    policy_versions: z.record(z.number().int().positive()).default({}),
    state_redacted: z.record(z.unknown()).default({}),
    usage_delta: z
      .object({
        input_tokens: z.number().int().nonnegative().default(0),
        output_tokens: z.number().int().nonnegative().default(0),
        cost_micros: z.number().int().nonnegative().default(0),
        tool_calls: z.number().int().nonnegative().default(0),
        proposals_created: z.number().int().nonnegative().default(0),
      })
      .strict()
      .default({}),
    next_status: z.enum(["running", "waiting_approval", "completed", "failed"]).default("running"),
    lease_ttl_ms: z.number().int().min(5_000).max(300_000).default(30_000),
    trajectory_record_type: z.string().trim().min(1).max(64).default("step.committed"),
  })
  .strict();
export type CommitAgentStepCheckpointRequest = z.infer<typeof CommitAgentStepCheckpointRequestSchema>;

export const ResolveAgentRunRecoveryRequestSchema = z
  .object({
    resolution: z.enum(["requeue_from_checkpoint", "abort_run"]),
    reason: z.string().trim().min(5).max(1000),
    clear_attempt_ids: z.array(z.string().uuid()).max(50).default([]),
  })
  .strict();
export type ResolveAgentRunRecoveryRequest = z.infer<typeof ResolveAgentRunRecoveryRequestSchema>;

const FORBIDDEN_CHECKPOINT_KEY_RE =
  /(^|_|-)(password|passwd|secret|client_secret|private_key|signing_key|cookie_secret|csrf_secret|database_url|db_url|access_token|refresh_token|bearer_token|api_key|edge_token|auth_header)($|_|-)/i;

const FORBIDDEN_CHECKPOINT_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /\bhr_(ag|edg|del|inv|rl)_[A-Za-z0-9._-]{8,}/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(postgres|postgresql|mysql|mongodb|redis):\/\/[^\s]+/i,
  /^Bearer\s+[A-Za-z0-9._-]{16,}/i,
];

/**
 * Browser-safe recursive guard enforcing WP-R3 §C4:
 * Checkpoints and step records MUST NEVER serialize live credentials, Edge tokens,
 * signing private keys, or database URLs.
 */
export function assertNoSecretsInCheckpointPayload(value: unknown, path = "$", depth = 0): void {
  if (depth > 20 || value === null || value === undefined) return;
  if (typeof value === "string") {
    for (const pat of FORBIDDEN_CHECKPOINT_VALUE_PATTERNS) {
      if (pat.test(value)) {
        throw new HandrailError(
          "INVALID_REQUEST",
          `Checkpoint payload at '${path}' contains a raw credential, private key, or connection string and was rejected`
        );
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSecretsInCheckpointPayload(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_CHECKPOINT_KEY_RE.test(k) && v !== null && v !== undefined && v !== "[REDACTED]") {
        throw new HandrailError(
          "INVALID_REQUEST",
          `Checkpoint payload field '${path}.${k}' is forbidden (secrets must not be serialized in checkpoints)`
        );
      }
      assertNoSecretsInCheckpointPayload(v, `${path}.${k}`, depth + 1);
    }
  }
}
