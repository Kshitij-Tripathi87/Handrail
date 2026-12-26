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
