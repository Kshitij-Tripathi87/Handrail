import { z } from "zod";

/**
 * Handrail Deterministic Alerts & Auditable Incidents Contracts (Slice 6).
 *
 * Truthfulness & safety invariants:
 *  - Alert instances are created ONLY from real persisted Control Plane telemetry
 *    (Edge heartbeats, DLQ tasks, reconciliation states, approval SLA, policy denials,
 *    checkpoint backlog, kill switch state). Zero fabricated alerts or synthetic spikes.
 *  - Deduplication is enforced strictly per `(tenant_id, dedupe_key)`.
 *  - All alert rule mutations, acknowledgements, silences, resolutions, and incident
 *    transitions append to the tenant's immutable v2 audit event chain.
 */

export const ALERT_RULE_TYPES = [
  "edge_offline",
  "dlq_non_empty",
  "reconciliation_required",
  "approval_sla_breach",
  "approval_expiring",
  "edge_credential_expiring",
  "policy_denial_spike",
  "evidence_chain_invalid",
  "checkpoint_unanchored_backlog",
  "witness_stale_or_fork",
  "kill_switch_engaged",
] as const;
export type AlertRuleType = (typeof ALERT_RULE_TYPES)[number];

export const ALERT_SEVERITIES = ["critical", "warning", "info"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_INSTANCE_STATUSES = ["firing", "acknowledged", "silenced", "resolved"] as const;
export type AlertInstanceStatus = (typeof ALERT_INSTANCE_STATUSES)[number];

export const INCIDENT_SEVERITIES = ["sev1_critical", "sev2_high", "sev3_medium", "sev4_low"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

export const INCIDENT_STATUSES = ["open", "investigating", "mitigated", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_NOTE_KINDS = ["comment", "status_change", "mitigation", "resolution"] as const;
export type IncidentNoteKind = (typeof INCIDENT_NOTE_KINDS)[number];

export const CreateAlertRuleRequestSchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    environment_id: z.string().uuid().nullable().optional(),
    rule_type: z.enum(ALERT_RULE_TYPES),
    severity: z.enum(ALERT_SEVERITIES).default("warning"),
    threshold: z.number().int().min(1).max(100_000).default(1),
    window_minutes: z.number().int().min(1).max(10_080).default(15),
    routing_channel: z.string().trim().min(1).max(120).default("console_inbox"),
    enabled: z.boolean().default(true),
  })
  .strict();
export type CreateAlertRuleRequest = z.infer<typeof CreateAlertRuleRequestSchema>;

export const UpdateAlertRuleRequestSchema = z
  .object({
    name: z.string().trim().min(3).max(120).optional(),
    severity: z.enum(ALERT_SEVERITIES).optional(),
    threshold: z.number().int().min(1).max(100_000).optional(),
    window_minutes: z.number().int().min(1).max(10_080).optional(),
    routing_channel: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    expected_updated_at: z.string().datetime().optional(),
  })
  .strict();
export type UpdateAlertRuleRequest = z.infer<typeof UpdateAlertRuleRequestSchema>;

export const AcknowledgeAlertRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(500).default("Acknowledged by operator"),
  })
  .strict();

export const SilenceAlertRequestSchema = z
  .object({
    duration_minutes: z.number().int().min(5).max(10_080).default(60),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export const ResolveAlertRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(500).default("Resolved by operator"),
  })
  .strict();

export const CreateIncidentRequestSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    summary: z.string().trim().min(3).max(2000),
    severity: z.enum(INCIDENT_SEVERITIES).default("sev2_high"),
    environment_id: z.string().uuid().nullable().optional(),
    linked_alert_id: z.string().uuid().nullable().optional(),
    linked_proposal_id: z.string().uuid().nullable().optional(),
  })
  .strict();
export type CreateIncidentRequest = z.infer<typeof CreateIncidentRequestSchema>;

export const UpdateIncidentRequestSchema = z
  .object({
    status: z.enum(INCIDENT_STATUSES).optional(),
    severity: z.enum(INCIDENT_SEVERITIES).optional(),
    owner_user_id: z.string().uuid().nullable().optional(),
    resolution_summary: z.string().trim().max(2000).nullable().optional(),
    reason: z.string().trim().min(3).max(500).default("Updated incident status"),
    expected_updated_at: z.string().datetime().optional(),
  })
  .strict();
export type UpdateIncidentRequest = z.infer<typeof UpdateIncidentRequestSchema>;

export const AddIncidentNoteRequestSchema = z
  .object({
    kind: z.enum(INCIDENT_NOTE_KINDS).default("comment"),
    body: z.string().trim().min(2).max(2000),
  })
  .strict();
export type AddIncidentNoteRequest = z.infer<typeof AddIncidentNoteRequestSchema>;

export interface AlertRuleRecord {
  id: string;
  tenant_id: string;
  environment_id: string | null;
  environment_name?: string;
  name: string;
  rule_type: AlertRuleType;
  severity: AlertSeverity;
  threshold: number;
  window_minutes: number;
  routing_channel: string;
  enabled: boolean;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AlertInstanceRecord {
  id: string;
  tenant_id: string;
  environment_id: string | null;
  environment_name?: string;
  rule_id: string | null;
  rule_name?: string;
  dedupe_key: string;
  title: string;
  summary: string;
  severity: AlertSeverity;
  status: AlertInstanceStatus;
  firing_count: number;
  first_triggered_at: string;
  last_triggered_at: string;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  silenced_until: string | null;
  resolved_at: string | null;
  linked_proposal_id: string | null;
  linked_incident_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AlertVolumeBucket {
  bucket_start: string;
  label: string;
  critical: number;
  warning: number;
  info: number;
}

export interface NoisyRuleSummary {
  rule_id: string | null;
  rule_name: string;
  environment_name: string;
  trigger_count: number;
}

export interface AlertsOverviewResponse {
  rules: AlertRuleRecord[];
  alerts: AlertInstanceRecord[];
  summary: {
    active_count: number;
    firing_count: number;
    acknowledged_count: number;
    critical_active: number;
    warning_active: number;
    silenced_count: number;
    resolved_24h: number;
    median_resolve_minutes_24h: number | null;
    enabled_rules_count: number;
  };
  hourly_volume: AlertVolumeBucket[];
  noisiest_rules: NoisyRuleSummary[];
}

export interface IncidentRecord {
  id: string;
  tenant_id: string;
  environment_id: string | null;
  environment_name?: string;
  title: string;
  summary: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  owner_user_id: string | null;
  linked_alert_id: string | null;
  linked_proposal_id: string | null;
  resolution_summary: string | null;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface IncidentTimelineNoteRecord {
  id: string;
  tenant_id: string;
  incident_id: string;
  actor_id: string;
  actor_role: string;
  kind: IncidentNoteKind;
  body: string;
  created_at: string;
}
