import { z } from "zod";

/**
 * Handrail Enterprise SaaS Console Read-Model Contracts (v1).
 *
 * Every metric is computed server-side from authoritative tenant-scoped Control Plane
 * records. Dispatched, executed, and independently verified counts are always separate;
 * evidence assurance is never collapsed into an optimistic green summary.
 */

export const ConsoleTimeRangeSchema = z.enum(["24h", "7d", "30d", "all"]);
export type ConsoleTimeRange = z.infer<typeof ConsoleTimeRangeSchema>;

export const ConsoleAttentionSeveritySchema = z.enum(["critical", "warning"]);
export type ConsoleAttentionSeverity = z.infer<typeof ConsoleAttentionSeveritySchema>;

export const ConsoleAttentionKindSchema = z.enum([
  "operator_intervention_required",
  "reconciliation_required",
  "evidence_integrity_broken",
  "witness_fork_or_rollback",
  "kill_switch_active",
  "edge_stale_heartbeat",
  "edge_policy_drift",
  "edge_credential_revoked_or_expired",
  "approval_expiring_soon",
  "dead_letter_task",
  "execution_failed",
  "undo_blocked",
]);
export type ConsoleAttentionKind = z.infer<typeof ConsoleAttentionKindSchema>;

export const ConsoleAttentionItemSchema = z.object({
  id: z.string().min(1),
  kind: ConsoleAttentionKindSchema,
  severity: ConsoleAttentionSeveritySchema,
  title: z.string().min(1),
  detail: z.string().min(1),
  resource_type: z.enum(["proposal", "edge", "environment", "outbox", "evidence"]),
  resource_id: z.string().min(1),
  environment_id: z.string().nullable(),
  environment_name: z.string().nullable(),
  occurred_at: z.string().datetime(),
  link_to: z.string().min(1),
});
export type ConsoleAttentionItem = z.infer<typeof ConsoleAttentionItemSchema>;

export const ConsoleActivityBucketSchema = z.object({
  bucket_start: z.string().datetime(),
  bucket_end: z.string().datetime(),
  label: z.string().min(1),
  proposed: z.number().int().nonnegative(),
  verified: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type ConsoleActivityBucket = z.infer<typeof ConsoleActivityBucketSchema>;

export const ConsoleRecurringSignalSchema = z.object({
  id: z.string().min(1),
  category: z.enum(["policy_denials", "reconciliation", "edge_connectivity", "evidence_freshness", "dead_letter"]),
  label: z.string().min(1),
  count: z.number().int().nonnegative(),
  severity: z.enum(["info", "warning", "critical"]),
  detail: z.string().min(1),
  link_to: z.string().min(1),
});
export type ConsoleRecurringSignal = z.infer<typeof ConsoleRecurringSignalSchema>;

export const ConsoleActivityEventSchema = z.object({
  id: z.string().min(1),
  sequence: z.number().int().nonnegative(),
  event_type: z.string().min(1),
  label: z.string().min(1),
  actor_id: z.string().min(1),
  actor_role: z.string().min(1),
  aggregate_id: z.string().min(1),
  resource_type: z.enum(["proposal", "environment", "organization", "edge", "agent", "policy", "other"]),
  environment_id: z.string().nullable(),
  environment_name: z.string().nullable(),
  outcome: z.enum(["info", "verified", "warning", "blocked", "error"]),
  occurred_at: z.string().datetime(),
  link_to: z.string().nullable(),
});
export type ConsoleActivityEvent = z.infer<typeof ConsoleActivityEventSchema>;

export const ConsoleOverviewResponseSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string().datetime(),
  window: z.object({
    range: ConsoleTimeRangeSchema,
    from: z.string().datetime().nullable(),
    to: z.string().datetime(),
  }),
  environment_id: z.string().nullable(),
  shadow_only_boundary: z.object({
    g7_customer_writes_enabled: z.boolean(),
    shadow_environments: z.number().int().nonnegative(),
    write_enabled_environments: z.number().int().nonnegative(),
  }),
  kpis: z.object({
    proposals_observed: z.number().int().nonnegative(),
    shadow_evaluated: z.number().int().nonnegative(),
    awaiting_approval: z.number().int().nonnegative(),
    dispatched_executing: z.number().int().nonnegative(),
    reconciliation_required: z.number().int().nonnegative(),
    operator_intervention_required: z.number().int().nonnegative(),
    independently_verified: z.number().int().nonnegative(),
    executed_unverified: z.number().int().nonnegative(),
  }),
  failures: z.object({
    total: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    stale: z.number().int().nonnegative(),
    policy_denied: z.number().int().nonnegative(),
    human_rejected: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    undo_blocked: z.number().int().nonnegative(),
  }),
  activity_series: z.array(ConsoleActivityBucketSchema),
  attention_items: z.array(ConsoleAttentionItemSchema),
  agent_health: z.object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    expiring_soon: z.number().int().nonnegative(),
    revoked: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
  }),
  edge_health: z.object({
    total_gateways: z.number().int().nonnegative(),
    total_credentials: z.number().int().nonnegative(),
    connected: z.number().int().nonnegative(),
    waiting_heartbeat: z.number().int().nonnegative(),
    stale_heartbeat: z.number().int().nonnegative(),
    stale_policy: z.number().int().nonnegative(),
    revoked: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    unknown: z.number().int().nonnegative(),
  }),
  evidence_assurance: z.object({
    evaluated_proposals: z.number().int().nonnegative(),
    total_proposals_in_window: z.number().int().nonnegative(),
    event_chain: z.object({
      v2_valid: z.number().int().nonnegative(),
      v1_legacy_valid: z.number().int().nonnegative(),
      invalid: z.number().int().nonnegative(),
      unavailable: z.number().int().nonnegative(),
    }),
    external_checkpoint: z.object({
      anchored: z.number().int().nonnegative(),
      archived_unwitnessed: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      not_submitted: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    }),
    witness_freshness: z.object({
      consistent_independent: z.number().int().nonnegative(),
      consistent_non_independent: z.number().int().nonnegative(),
      older: z.number().int().nonnegative(),
      pending_or_unavailable: z.number().int().nonnegative(),
      fork_or_rollback: z.number().int().nonnegative(),
    }),
  }),
  recurring_signals: z.array(ConsoleRecurringSignalSchema),
  recent_activity: z.array(ConsoleActivityEventSchema),
});
export type ConsoleOverviewResponse = z.infer<typeof ConsoleOverviewResponseSchema>;

export const ConsoleAttentionResponseSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string().datetime(),
  environment_id: z.string().nullable(),
  pending_approvals_count: z.number().int().nonnegative(),
  total_count: z.number().int().nonnegative(),
  critical_count: z.number().int().nonnegative(),
  warning_count: z.number().int().nonnegative(),
  items: z.array(ConsoleAttentionItemSchema),
});
export type ConsoleAttentionResponse = z.infer<typeof ConsoleAttentionResponseSchema>;

export const ConsoleActivityResponseSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string().datetime(),
  environment_id: z.string().nullable(),
  total_matching: z.number().int().nonnegative(),
  events: z.array(ConsoleActivityEventSchema),
  next_cursor: z.number().int().nonnegative().nullable(),
});
export type ConsoleActivityResponse = z.infer<typeof ConsoleActivityResponseSchema>;

// ---------------------------------------------------------------------------
// Operator Recovery Summary & Per-Proposal Recovery Timeline (WP-R6)
// Strictly redacted: NEVER exposes lease tokens, Edge credentials, notification
// ciphertext, or raw customer target payloads.
// ---------------------------------------------------------------------------

export const RecoveryProposalItemSchema = z.object({
  proposal_id: z.string().min(1),
  action_name: z.string().min(1),
  environment_id: z.string().min(1),
  environment_name: z.string().nullable(),
  status: z.string().min(1),
  mode: z.enum(["shadow", "live"]),
  reconciliation_required: z.boolean(),
  operator_intervention_required: z.boolean(),
  reconciliation_attempts: z.number().int().nonnegative(),
  target_write_possible: z.boolean(),
  receipt_status: z.enum(["none", "recorded", "uncertain"]),
  readback_status: z.string().min(1),
  updated_at: z.string().datetime(),
  link_to: z.string().min(1),
});
export type RecoveryProposalItem = z.infer<typeof RecoveryProposalItemSchema>;

export const RecoveryAgentRunItemSchema = z.object({
  run_id: z.string().min(1),
  agent_id: z.string().min(1),
  environment_id: z.string().min(1),
  environment_name: z.string().nullable(),
  status: z.string().min(1),
  recovery_state: z.string().min(1),
  current_step: z.number().int().nonnegative(),
  lease_epoch: z.number().int().nonnegative(),
  recovery_count: z.number().int().nonnegative(),
  ambiguous_attempts: z.number().int().nonnegative(),
  last_error: z.string().nullable(),
  updated_at: z.string().datetime(),
});
export type RecoveryAgentRunItem = z.infer<typeof RecoveryAgentRunItemSchema>;

export const RecoveryCheckpointItemSchema = z.object({
  aggregate_id: z.string().min(1),
  checkpoint_id: z.string().min(1),
  state: z.string().min(1),
  anchored: z.boolean(),
  failure_reason: z.string().nullable(),
  updated_at: z.string().datetime(),
  link_to: z.string().min(1),
});
export type RecoveryCheckpointItem = z.infer<typeof RecoveryCheckpointItemSchema>;

export const RecoveryDeadLetterItemSchema = z.object({
  id: z.string().min(1),
  proposal_id: z.string().min(1),
  task_type: z.string().min(1),
  environment_id: z.string().min(1),
  environment_name: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  dead_letter_reason: z.string().nullable(),
  replay_safe: z.boolean(),
  created_at: z.string().datetime(),
});
export type RecoveryDeadLetterItem = z.infer<typeof RecoveryDeadLetterItemSchema>;

export const RecoveryNotificationItemSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  status: z.enum(["pending", "sending", "delivery_unknown", "delivered", "expired", "failed"]),
  attempts: z.number().int().nonnegative(),
  max_attempts: z.number().int().positive(),
  provider_message_id: z.string().nullable(),
  last_error: z.string().nullable(),
  expires_at: z.string().datetime(),
  created_at: z.string().datetime(),
});
export type RecoveryNotificationItem = z.infer<typeof RecoveryNotificationItemSchema>;

export const RecoveryBillingStatusSchema = z.object({
  state: z.string().min(1),
  plan_code: z.string().min(1),
  reconciliation_status: z.enum(["ok", "drift_detected", "provider_error"]),
  last_reconciled_at: z.string().datetime().nullable(),
  reconcile_failures: z.number().int().nonnegative(),
  read_only_enforced: z.boolean(),
  target_writes_authorized: z.literal(false),
});
export type RecoveryBillingStatus = z.infer<typeof RecoveryBillingStatusSchema>;

export const ConsoleRecoverySummaryResponseSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string().datetime(),
  environment_id: z.string().nullable(),
  g7_customer_writes_enabled: z.boolean(),
  counts: z.object({
    proposals_needing_reconciliation: z.number().int().nonnegative(),
    proposals_operator_intervention: z.number().int().nonnegative(),
    agent_runs_quarantined: z.number().int().nonnegative(),
    agent_runs_recovering: z.number().int().nonnegative(),
    checkpoints_unanchored_or_degraded: z.number().int().nonnegative(),
    checkpoints_fork_detected: z.number().int().nonnegative(),
    dead_letter_tasks: z.number().int().nonnegative(),
    notifications_delivery_unknown: z.number().int().nonnegative(),
    billing_reconciliation_issues: z.number().int().nonnegative(),
  }),
  proposals: z.array(RecoveryProposalItemSchema),
  agent_runs: z.array(RecoveryAgentRunItemSchema),
  evidence_checkpoints: z.array(RecoveryCheckpointItemSchema),
  dead_letters: z.array(RecoveryDeadLetterItemSchema),
  notifications: z.array(RecoveryNotificationItemSchema),
  billing: RecoveryBillingStatusSchema.nullable(),
});
export type ConsoleRecoverySummaryResponse = z.infer<typeof ConsoleRecoverySummaryResponseSchema>;

export const ProposalRecoveryDetailResponseSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string().datetime(),
  proposal_id: z.string().min(1),
  action_name: z.string().min(1),
  environment_id: z.string().min(1),
  environment_name: z.string().nullable(),
  status: z.string().min(1),
  mode: z.enum(["shadow", "live"]),
  reconciliation_required: z.boolean(),
  operator_intervention_required: z.boolean(),
  reconciliation_attempts: z.number().int().nonnegative(),
  target_write_possible: z.boolean(),
  allowed_operator_actions: z.array(z.enum(["reconcile"])),
  attempts: z.array(
    z.object({
      id: z.string().min(1),
      attempt_number: z.number().int().nonnegative(),
      execution_kind: z.string().min(1),
      verification_status: z.string().min(1),
      error_code: z.string().nullable(),
      started_at: z.string().datetime(),
      finished_at: z.string().datetime().nullable(),
    })
  ),
  executions: z.array(
    z.object({
      id: z.string().min(1),
      status: z.string().min(1),
      receipt_id: z.string().nullable(),
      affected_row_count: z.number().int().nonnegative(),
      created_at: z.string().datetime(),
    })
  ),
  dead_letter_tasks: z.array(RecoveryDeadLetterItemSchema),
  checkpoint_status: z.object({
    anchor_state: z.string().min(1),
    anchored_through_sequence: z.number().int().nonnegative(),
    unanchored_tail_events: z.number().int().nonnegative(),
    witness_state: z.string().min(1),
  }),
});
export type ProposalRecoveryDetailResponse = z.infer<typeof ProposalRecoveryDetailResponseSchema>;
