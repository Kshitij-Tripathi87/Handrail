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
