import { createHash } from "node:crypto";
import {
  assertCanonicalAuditValue,
  AUDIT_EVENT_PROTOCOL_V2,
  canonicalizeJson,
  normalizeAuditTimestamp,
  type AgentRunLimits,
  type AgentRunRecoveryState,
  type AgentRunState,
  type AgentRunUsage,
  type AgentStepAttemptKind,
  type AgentStepAttemptStatus,
  type AgentStepRecoveryDisposition,
  type AlertInstanceStatus,
  type AlertRuleType,
  type AlertSeverity,
  type AuditEventHashVersion,
  type CanonicalErrorCode,
  type CheckpointAnchorResultV1,
  type CheckpointArchiveRecordV1,
  type CheckpointLeafOpeningV1,
  type CheckpointLifecycleState,
  type CheckpointOutboxStatus,
  type DecisionSource,
  type EdgeTaskType,
  type ExecutionAttemptStatus,
  type HumanRbacRole,
  type IncidentNoteKind,
  type IncidentSeverity,
  type IncidentStatus,
  type IntegrationAuthType,
  type IntegrationCapabilities,
  type IntegrationCategory,
  type IntegrationConnectorId,
  type IntegrationDataClassification,
  type IntegrationHealthStatus,
  type InvitationStatus,
  type MembershipStatus,
  type MerkleConsistencyProofV1,
  type MerkleInclusionProofV1,
  type OrganizationLifecycleState,
  type ProposalState,
  type RoleGrantSource,
  type SignedTreeHeadV1,
  type SigningKeyPurpose,
  type SigningKeyStatus,
  type TerminalReason,
  type VerificationStatus,
  type WitnessReceiptV1,
  type RbacRole,
} from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";

export interface EnvironmentRow {
  id: string;
  tenant_id: string;
  name: string;
  write_enabled: boolean;
  kill_switch_state: boolean;
  kill_switch_reason: string | null;
  updated_at: string;
}

export interface EdgeGatewayRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  edge_name: string;
  bundle_version: number;
  last_heartbeat_at: string | null;
  status: string;
}

export interface EdgeCredentialRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  edge_id: string;
  edge_name: string;
  key_id: string;
  token_hash: string;
  shadow_only: boolean;
  expires_at: string;
  revoked_at: string | null;
  created_by_user_id: string | null;
  created_at: string;
}

export interface BillingPlanRow {
  plan_code: string;
  plan_version: number;
  display_name: string;
  billing_interval: "month" | "year";
  currency: "INR" | "USD";
  base_amount_minor: number;
  per_seat_amount_minor: number;
  monthly_proposal_quota: number;
  max_active_edges: number;
  max_active_seats: number;
  evidence_retention_days: number;
  provider_plan_id: string | null;
  active: boolean;
  target_writes_authorized: false;
}

export interface DurableTenantSubscriptionRow {
  id: string;
  tenant_id: string;
  plan_code: string;
  plan_version: number;
  billing_interval: "month" | "year";
  currency: "INR" | "USD";
  base_amount_minor: number;
  per_seat_amount_minor: number;
  max_active_seats: number;
  monthly_proposal_quota: number;
  state: "trialing" | "active" | "past_due" | "grace_period" | "suspended" | "cancelled";
  provider: string;
  provider_subscription_id: string | null;
  grace_until: string | null;
  current_period_start: string;
  current_period_end: string;
  disputed: boolean;
  cancel_at_period_end: boolean;
  cancelled_at: string | null;
  last_provider_event_at: string | null;
  last_reconciled_at: string | null;
  reconciliation_status: "ok" | "drift_detected" | "provider_error";
  reconcile_next_attempt_at?: string | null;
  reconcile_failures?: number;
  read_only_enforced: boolean;
  target_writes_authorized: false;
  updated_at: string;
}

export interface BillingInvoiceRow {
  id: string;
  tenant_id: string;
  provider: string;
  provider_invoice_id: string;
  amount_minor: number;
  currency: string;
  status: "draft" | "open" | "paid" | "void" | "refunded" | "disputed";
  period_start: string;
  period_end: string;
  created_at: string;
}

export interface BillingAuditEventRow {
  id: string;
  tenant_id: string;
  event_type: string;
  provider: string;
  provider_event_id: string | null;
  from_state: string | null;
  to_state: string | null;
  plan_code: string;
  plan_version: number;
  details: Record<string, unknown>;
  occurred_at: string;
  recorded_at: string;
}

export interface BillingWebhookApplyInput {
  provider: string;
  provider_event_id: string;
  event_type:
    | "subscription.activated"
    | "payment.succeeded"
    | "payment.failed"
    | "subscription.grace_started"
    | "subscription.suspended"
    | "subscription.cancelled"
    | "charge.refunded"
    | "charge.disputed";
  tenant_id: string;
  provider_subscription_id?: string;
  plan_code?: string;
  grace_until?: string;
  current_period_start?: string;
  current_period_end?: string;
  cancel_at_period_end?: boolean;
  invoice?: {
    provider_invoice_id: string;
    amount_minor: number;
    currency: string;
    status: "draft" | "open" | "paid" | "void" | "refunded" | "disputed";
    period_start: string;
    period_end: string;
  };
  occurred_at: string;
  payload_json?: Record<string, unknown>;
  nowIso: string;
}

export interface DurableQuotaReservationRow {
  id: string;
  tenant_id: string;
  metric: string;
  period_key: string;
  reserved_quantity: number;
  settled_quantity: number;
  status: "reserved" | "settled" | "released" | "expired";
  created_at: string;
  settled_at: string | null;
}

export interface DurableUsageEventRow {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  event_type: string;
  kind: "usage" | "adjustment";
  quantity: number;
  unit: string;
  event_time: string;
  recorded_at: string;
  source: string;
  dimensions: Record<string, string | number | boolean>;
  schema_version: number;
  adjustment_reason: string | null;
}

export const FALLBACK_BILLING_PLANS: Record<string, BillingPlanRow> = {
  shadow_pilot_v1: {
    plan_code: "shadow_pilot_v1",
    plan_version: 1,
    display_name: "Shadow Pilot (30-Day Controlled)",
    billing_interval: "month",
    currency: "INR",
    base_amount_minor: 0,
    per_seat_amount_minor: 0,
    monthly_proposal_quota: 10_000,
    max_active_edges: 1,
    max_active_seats: 10,
    evidence_retention_days: 90,
    provider_plan_id: null,
    active: true,
    target_writes_authorized: false,
  },
  hosted_team_v1: {
    plan_code: "hosted_team_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Team (Monthly)",
    billing_interval: "month",
    currency: "INR",
    base_amount_minor: 499_900,
    per_seat_amount_minor: 99_900,
    monthly_proposal_quota: 100_000,
    max_active_edges: 5,
    max_active_seats: 50,
    evidence_retention_days: 90,
    provider_plan_id: null,
    active: true,
    target_writes_authorized: false,
  },
  hosted_team_annual_v1: {
    plan_code: "hosted_team_annual_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Team (Annual)",
    billing_interval: "year",
    currency: "INR",
    base_amount_minor: 4_999_000,
    per_seat_amount_minor: 999_000,
    monthly_proposal_quota: 100_000,
    max_active_edges: 5,
    max_active_seats: 50,
    evidence_retention_days: 90,
    provider_plan_id: null,
    active: true,
    target_writes_authorized: false,
  },
  hosted_enterprise_v1: {
    plan_code: "hosted_enterprise_v1",
    plan_version: 1,
    display_name: "Hosted Control Plane — Enterprise",
    billing_interval: "month",
    currency: "INR",
    base_amount_minor: 2_499_900,
    per_seat_amount_minor: 199_900,
    monthly_proposal_quota: 1_000_000,
    max_active_edges: 25,
    max_active_seats: 500,
    evidence_retention_days: 365,
    provider_plan_id: null,
    active: true,
    target_writes_authorized: false,
  },
};

export function computeNextSubscriptionFromWebhook(params: {
  current: DurableTenantSubscriptionRow;
  input: BillingWebhookApplyInput;
  targetPlan: BillingPlanRow;
}):
  | { ignoredOutOfOrder: true; next: DurableTenantSubscriptionRow }
  | { ignoredOutOfOrder: false; conflictError?: string; next: DurableTenantSubscriptionRow } {
  const { current, input, targetPlan } = params;
  const incomingMs = Date.parse(input.occurred_at);
  const lastMs = current.last_provider_event_at ? Date.parse(current.last_provider_event_at) : Number.NaN;
  if (Number.isFinite(incomingMs) && Number.isFinite(lastMs) && incomingMs < lastMs) {
    return { ignoredOutOfOrder: true, next: current };
  }

  let nextState = current.state;
  let graceUntil = current.grace_until;
  let readOnly = current.read_only_enforced;
  let disputed = current.disputed;
  let cancelAtPeriodEnd = current.cancel_at_period_end;
  let cancelledAt = current.cancelled_at;

  switch (input.event_type) {
    case "subscription.activated":
    case "payment.succeeded":
      if (current.state === "cancelled" || current.disputed) {
        return {
          ignoredOutOfOrder: false,
          conflictError: `Subscription in '${current.state}' state (or under active dispute) cannot be reactivated via webhook`,
          next: current,
        };
      }
      nextState = "active";
      graceUntil = null;
      readOnly = false;
      cancelAtPeriodEnd = false;
      break;
    case "payment.failed":
      nextState = "past_due";
      readOnly = false;
      break;
    case "subscription.grace_started":
      nextState = "grace_period";
      graceUntil =
        input.grace_until ??
        new Date(Date.parse(input.nowIso) + 7 * 24 * 3600 * 1000).toISOString();
      readOnly = false;
      break;
    case "charge.disputed":
      disputed = true;
      nextState = "suspended";
      readOnly = true;
      break;
    case "subscription.suspended":
    case "charge.refunded":
      nextState = "suspended";
      readOnly = true;
      break;
    case "subscription.cancelled":
      nextState = "cancelled";
      readOnly = true;
      cancelledAt = input.occurred_at;
      cancelAtPeriodEnd = Boolean(input.cancel_at_period_end);
      break;
  }

  return {
    ignoredOutOfOrder: false,
    next: {
      ...current,
      plan_code: targetPlan.plan_code,
      plan_version: targetPlan.plan_version,
      billing_interval: targetPlan.billing_interval,
      currency: targetPlan.currency,
      base_amount_minor: targetPlan.base_amount_minor,
      per_seat_amount_minor: targetPlan.per_seat_amount_minor,
      max_active_seats: targetPlan.max_active_seats,
      monthly_proposal_quota: targetPlan.monthly_proposal_quota,
      state: nextState,
      provider: input.provider,
      provider_subscription_id: input.provider_subscription_id ?? current.provider_subscription_id,
      grace_until: graceUntil,
      current_period_start: input.current_period_start ?? current.current_period_start,
      current_period_end: input.current_period_end ?? current.current_period_end,
      disputed,
      cancel_at_period_end: cancelAtPeriodEnd,
      cancelled_at: cancelledAt,
      last_provider_event_at: input.occurred_at,
      read_only_enforced: readOnly,
      target_writes_authorized: false,
      updated_at: input.nowIso,
    },
  };
}

export interface DurableUsageEventInput {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  event_type: string;
  kind?: "usage" | "adjustment";
  quantity: number;
  unit: string;
  event_time: string;
  recorded_at: string;
  source: string;
  dimensions: Record<string, string | number | boolean>;
  adjustment_reason?: string | null;
}

export interface UserRow {
  id: string;
  tenant_id: string;
  external_subject: string;
  role: string;
  status: "active" | "disabled";
  mfa_verified: boolean;
  password_hash: string | null;
  created_at: string;
}

/** Current active tenant membership resolved from a verified federated identity. */
export interface FederatedIdentityMembershipRow {
  user: UserRow;
  roles: RbacRole[];
}

export interface FederatedIdentityUpsertInput {
  issuer: string;
  subject: string;
  email?: string;
  emailVerified: boolean;
}

export interface IdentityOrganizationSummary {
  tenant_id: string;
  organization_id: string;
  organization_name: string;
  region: string;
  lifecycle_status: OrganizationLifecycleState;
  user_id: string;
  membership_status: MembershipStatus;
  roles: HumanRbacRole[];
}

export interface OrganizationProfileRow {
  tenant_id: string;
  organization_id: string;
  name: string;
  region: string;
  isolation_mode: string;
  retention_days: number;
  lifecycle_status: OrganizationLifecycleState;
  idp_issuer: string | null;
  legal_hold: boolean;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RoleBindingRow {
  id: string;
  tenant_id: string;
  user_id: string;
  role_key: HumanRbacRole;
  granted_by_user_id: string | null;
  grant_source: RoleGrantSource;
  grant_reason: string | null;
  granted_at: string;
  expires_at: string | null;
  revoked_by_user_id: string | null;
  revoked_at: string | null;
}

export interface OrganizationMemberRow {
  membership_id: string | null;
  identity_id: string | null;
  tenant_id: string;
  user_id: string;
  external_subject: string;
  membership_status: MembershipStatus;
  user_status: "active" | "disabled";
  roles: HumanRbacRole[];
  created_at: string;
  updated_at: string;
}

export interface OrganizationInvitationRow {
  id: string;
  tenant_id: string;
  email_normalized: string;
  roles: HumanRbacRole[];
  status: InvitationStatus;
  policy_version: number | null;
  invited_by_user_id: string;
  accepted_by_user_id: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_by_user_id: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentClientRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  client_id: string;
  key_id: string;
  token_hash: string;
  audience: string;
  scopes: string[];
  expires_at: string;
  revoked_at: string | null;
  created_by_user_id?: string | null;
  created_at: string;
}

export interface OrgOidcProviderRow {
  id: string;
  tenant_id: string;
  org_slug: string;
  issuer: string;
  client_id: string;
  client_secret_enc: string | null;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  jwks_uri: string | null;
  scopes: string;
  role_claim: string;
  allowed_mfa_acr_values: string[];
  verified_email_domains: string[];
  enabled: boolean;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActionDefinitionRow {
  id: string;
  tenant_id: string;
  action_name: string;
  version: number;
  definition: ActionDefinition;
  max_rows: number;
  enabled: boolean;
  created_at: string;
}

export interface PolicyVersionRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  version: number;
  digest: string;
  rules: PolicyRuleSetV2;
  signature: string;
  kid: string;
  valid_until: string;
  published_by: string;
  published_at: string;
}

export interface ChangeProposalRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  agent_id: string;
  initiator_user_id?: string | null;
  action_name: string;
  action_version: number;
  policy_version_id: string;
  policy_version: number;
  policy_digest: string;
  mode: "shadow" | "live";
  status: ProposalState;
  terminal_reason: TerminalReason | null;
  decision_source: DecisionSource | null;
  reconciliation_required: boolean;
  reconciliation_attempts: number;
  operator_intervention_required?: boolean;
  parameters: Record<string, unknown>;
  request_digest: string;
  preview_digest: string | null;
  target_set_digest: string | null;
  idempotency_key_hash: string;
  reason: string;
  revision: number;
  expires_at: string;
  undo_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProposalSnapshotRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  row_count: number;
  pk_set_digest: string;
  redacted_diff: Array<{
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    redacted_columns: string[];
  }>;
  created_at: string;
}

export interface ApprovalDecisionRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  decision: "approved" | "rejected";
  reviewer_id: string;
  exact_preview_digest: string;
  policy_version: number;
  artifact_json: Record<string, unknown> | null;
  reason: string;
  consumed_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface ExecutionRecordRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  lease_id: string;
  epoch: number;
  status: string;
  receipt_id: string | null;
  affected_row_count: number;
  effect_digest: string | null;
  error_code: string | null;
  created_at: string;
}

export interface ExecutionAttemptRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  outbox_id: string;
  edge_id: string;
  lease_id: string;
  lease_token: string;
  lease_epoch: number;
  status: ExecutionAttemptStatus;
  verification_status: VerificationStatus;
  target_receipt_digest: string | null;
  error_code: string | null;
  stage?: string | null;
  last_heartbeat_at?: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface CompensationRecordRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  status: "UNDO_PENDING" | "UNDONE" | "UNDO_BLOCKED" | "FAILED";
  changed_columns: string[];
  undo_digest: string | null;
  blocked_reason: string | null;
  actor_id: string;
  created_at: string;
}

export interface AuditEventRow {
  id: string;
  tenant_id: string;
  aggregate_id: string;
  sequence: number;
  hash_version: AuditEventHashVersion;
  event_type: string;
  actor_id: string;
  actor_role: string;
  payload: Record<string, unknown>;
  prev_hash: string | null;
  digest: string;
  occurred_at: string;
}

export type AuditEventAppendInput = Omit<AuditEventRow, "sequence" | "prev_hash" | "digest" | "hash_version">;

export interface OutboxEventRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  proposal_id: string;
  task_type: EdgeTaskType;
  delivery_state: "pending" | "leased" | "completed" | "dead_letter";
  lease_id: string | null;
  lease_token?: string | null;
  epoch: number;
  lease_expires_at: string | null;
  attempts: number;
  next_attempt_at: string;
  priority?: number;
  dead_letter_reason?: string | null;
  last_error_code?: string | null;
  replayed_from_id?: string | null;
  recovery_disposition?: "resume_safe" | "receipt_lookup_required" | "readback_required" | "operator_required" | "terminal" | null;
  reconciliation_generation?: number;
  last_recovery_at?: string | null;
  created_at: string;
}

export interface EdgeCompletionIdempotencyRow {
  tenant_id: string;
  outbox_id: string;
  lease_id: string;
  lease_epoch: number;
  proposal_id: string;
  task_type: EdgeTaskType;
  completion_digest: string;
  response: Record<string, unknown>;
  accepted_at: string;
}

/**
 * Deterministic SHA-256 digest over all decision-relevant Edge completion fields.
 * Used for atomic `(tenant_id, outbox_id, lease_epoch)` completion idempotency so
 * identical retries after lost HTTP responses replay cleanly while conflicting payloads
 * fail closed with 409 IDEMPOTENCY_CONFLICT.
 */
export function computeEdgeCompletionDigest(params: {
  tenantId: string;
  environmentId: string;
  outboxId: string;
  leaseId: string;
  epoch: number;
  proposalId: string;
  taskType: EdgeTaskType;
  outcome: string;
  errorCode?: string | null;
  policyDecision?: string | null;
  rowCount?: number | null;
  previewDigest?: string | null;
  targetSetDigest?: string | null;
  receipt?: {
    receiptId: string;
    proposalId: string;
    kind: string;
    requestDigest: string;
    effectDigest: string;
    affectedCount: number;
  } | null;
}): string {
  return createHash("sha256")
    .update(
      canonicalizeJson({
        protocol: "handrail.edge-completion.v1",
        tenant_id: params.tenantId,
        environment_id: params.environmentId,
        outbox_id: params.outboxId,
        lease_id: params.leaseId,
        epoch: params.epoch,
        proposal_id: params.proposalId,
        task_type: params.taskType,
        outcome: params.outcome,
        error_code: params.errorCode ?? null,
        policy_decision: params.policyDecision ?? null,
        row_count: params.rowCount ?? null,
        preview_digest: params.previewDigest ?? null,
        target_set_digest: params.targetSetDigest ?? null,
        receipt: params.receipt
          ? {
              receiptId: params.receipt.receiptId,
              proposalId: params.receipt.proposalId,
              kind: params.receipt.kind,
              requestDigest: params.receipt.requestDigest,
              effectDigest: params.receipt.effectDigest,
              affectedCount: params.receipt.affectedCount,
            }
          : null,
      }),
      "utf8"
    )
    .digest("hex");
}

export interface SigningKeyRow {
  kid: string;
  public_key_pem: string;
  purpose?: SigningKeyPurpose;
  status: SigningKeyStatus;
  not_before?: string | null;
  not_after: string | null;
  revoked_at?: string | null;
  compromised_at?: string | null;
  revocation_reason?: string | null;
  created_at: string;
}

export interface TenantQuotaRow {
  tenant_id: string;
  max_inflight_proposals: number;
  max_pending_outbox: number;
  max_concurrent_runs: number;
  max_rpm: number;
  max_burst: number;
  max_daily_ai_cost_micros: number;
  updated_at: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export interface AgentRunRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  agent_id: string;
  delegation_id: string | null;
  status: AgentRunState;
  objective: string;
  allowed_actions: string[];
  limits: AgentRunLimits;
  usage: AgentRunUsage;
  current_step: number;
  cancel_requested: boolean;
  last_error: string | null;
  lease_owner_id?: string | null;
  lease_token_hash?: string | null;
  lease_epoch?: number;
  lease_expires_at?: string | null;
  last_heartbeat_at?: string | null;
  recovery_state?: AgentRunRecoveryState;
  runtime_version?: string;
  checkpoint_schema_version?: number;
  last_checkpoint_id?: string | null;
  last_checkpoint_digest?: string | null;
  recovery_attempts?: number;
  next_recovery_at?: string | null;
  last_recovery_error?: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export interface AgentStepRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  kind: string;
  status: string;
  input_redacted: Record<string, unknown>;
  output_redacted: Record<string, unknown>;
  proposal_id: string | null;
  error_code: string | null;
  duration_ms: number;
  created_at: string;
}

export interface AgentStepAttemptRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  attempt_number: number;
  idempotency_key: string;
  lease_epoch: number;
  kind: AgentStepAttemptKind;
  side_effect_capable: boolean;
  input_digest: string;
  input_redacted: Record<string, unknown>;
  status: AgentStepAttemptStatus;
  provider: string | null;
  model: string | null;
  provider_request_key: string | null;
  budget_reservation_id: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
  external_proposal_id: string | null;
  external_operation_ref: string | null;
  recovery_disposition: AgentStepRecoveryDisposition | null;
  error_code: string | null;
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface AgentCheckpointRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  state_digest: string;
  snapshot_redacted: Record<string, unknown>;
  checkpoint_schema_version?: number;
  runtime_version?: string;
  prev_checkpoint_digest?: string | null;
  envelope_digest?: string | null;
  current_node_id?: string | null;
  next_node_id?: string | null;
  created_at: string;
}

export interface AgentRunRecoverySweepResult {
  expiredIds: string[];
  recoverableIds: string[];
  cancelledRecoveredIds: string[];
  operatorRequiredIds: string[];
}

export interface TrajectoryRecordRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  record_type: string;
  payload_redacted: Record<string, unknown>;
  digest: string;
  created_at: string;
}

export interface DelegationChainRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  root_agent_id: string;
  parent_delegation_id: string | null;
  delegate_name: string;
  key_id: string;
  token_hash: string;
  depth: number;
  max_depth: number;
  scopes: string[];
  allowed_actions: string[];
  max_calls: number;
  used_calls: number;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface AiBudgetUsageRow {
  id: string;
  tenant_id: string;
  run_id: string | null;
  provider: string;
  model: string;
  task_class: string;
  data_classification: string;
  status: "reserved" | "settled" | "released" | "expired";
  reserved_cost_micros: number;
  settled_cost_micros: number;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  created_at: string;
  settled_at: string | null;
}

export interface CreateProposalAtomicInput {
  proposal: ChangeProposalRow;
  idempotencyId: string;
  actionScope: string;
  initialEvent: AuditEventAppendInput;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "lease_token" | "epoch" | "lease_expires_at" | "attempts">;
}

export interface CreateProposalAtomicResult {
  created: boolean;
  existingProposalId?: string;
  existingFingerprint?: string;
}

export interface NotificationEnvelopeRow {
  id: string;
  tenantId: string;
  kind: "invitation";
  idempotencyKey: string;
  kid: string;
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  status: "pending" | "sending" | "delivery_unknown" | "delivered" | "expired" | "failed";
  attempts: number;
  maxAttempts: number;
  leaseId: string | null;
  leaseExpiresAt: string | null;
  nextAttemptAt: string;
  createdAt: string;
  expiresAt: string;
  deliveredAt: string | null;
  providerMessageId?: string | null;
  lastError: string | null;
}

export interface TransitionAtomicInput {
  tenantId: string;
  proposalId: string;
  expectedRevision: number;
  nextStatus: ProposalState;
  terminalReason?: TerminalReason | null;
  decisionSource?: DecisionSource | null;
  reconciliationRequired?: boolean;
  reconciliationAttempts?: number;
  operatorInterventionRequired?: boolean;
  previewDigest?: string | null;
  targetSetDigest?: string | null;
  undoExpiresAt?: string | null;
  updatedAt: string;
  snapshot?: ProposalSnapshotRow;
  approval?: ApprovalDecisionRow;
  consumeApprovalProposalId?: string;
  consumeApprovalId?: string;
  consumeApprovalIds?: string[];
  execution?: ExecutionRecordRow;
  compensation?: CompensationRecordRow;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "lease_token" | "epoch" | "lease_expires_at" | "attempts">;
  completeLeaseId?: string;
  completionIdempotency?: EdgeCompletionIdempotencyRow;
  supersedePendingReconcile?: boolean;
  attemptUpdate?: {
    leaseId: string;
    status: ExecutionAttemptStatus;
    verificationStatus: VerificationStatus;
    targetReceiptDigest?: string | null;
    errorCode?: string | null;
    stage?: string | null;
    finishedAt?: string | null;
  };
  event: AuditEventAppendInput;
}

export interface AuditEventV2HashInput {
  tenantId: string;
  aggregateId: string;
  eventId: string;
  sequence: number;
  eventType: string;
  actorId: string;
  actorRole: string;
  payload: Record<string, unknown>;
  previousDigest: string | null;
  occurredAt: string;
}

/** Legacy v1 audit-event hash preserved solely for pre-ADR-015 rows and exports. */
export function hashAuditEvent(
  seq: number,
  eventType: string,
  payload: Record<string, unknown>,
  prevDigest: string | null,
  createdAt: string
): string {
  return createHash("sha256")
    .update(canonicalizeJson({ seq, eventType, payload, prevDigest, createdAt }), "utf8")
    .digest("hex");
}

/** Deterministic SHA-256 hash for an agent-run worker lease token (never stored plaintext). */
export function hashAgentLeaseToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/** Deterministic canonical SHA-256 digest over an agent checkpoint snapshot or input payload. */
export function hashAgentCheckpointSnapshot(snapshot: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalizeJson(snapshot), "utf8").digest("hex");
}

/**
 * WP-R3 §C6: Stable idempotency key for external step actions derived from
 * (tenant_id, run_id, step_index, logical_action_name, input_digest).
 */
export function deriveAgentStepIdempotencyKey(params: {
  tenantId: string;
  runId: string;
  stepIndex: number;
  logicalActionName: string;
  inputDigest: string;
}): string {
  const digest = createHash("sha256")
    .update(
      canonicalizeJson({
        protocol: "handrail.agent-step-idempotency.v1",
        tenantId: params.tenantId,
        runId: params.runId,
        stepIndex: params.stepIndex,
        logicalActionName: params.logicalActionName,
        inputDigest: params.inputDigest,
      }),
      "utf8"
    )
    .digest("hex");
  return `agstep_v1_${digest}`;
}

/**
 * Canonical v2 audit-event hash (ADR-015, `handrail.audit-event.v2`).
 * Binds protocol version, tenant, aggregate, event ID, actor identity/role,
 * sequence, previous digest, payload, and UTC millisecond timestamp.
 */
export function hashAuditEventV2(input: AuditEventV2HashInput): string {
  if (!input.tenantId || !input.aggregateId || !input.eventId || !input.actorId || !input.actorRole || !input.eventType) {
    throw new Error("handrail.audit-event.v2 requires non-empty tenantId, aggregateId, eventId, eventType, actorId, and actorRole");
  }
  if (!Number.isInteger(input.sequence) || input.sequence < 1) {
    throw new Error(`Invalid audit event sequence: ${input.sequence}`);
  }
  if (input.sequence === 1 && input.previousDigest !== null) {
    throw new Error("Genesis audit event (sequence 1) must have null previousDigest");
  }
  if (input.sequence > 1 && (!input.previousDigest || typeof input.previousDigest !== "string")) {
    throw new Error(`Chained audit event (sequence ${input.sequence}) requires non-empty previousDigest`);
  }
  const occurredAt = normalizeAuditTimestamp(input.occurredAt);
  assertCanonicalAuditValue(input.payload, "$.payload");
  return createHash("sha256")
    .update(
      canonicalizeJson({
        protocol: AUDIT_EVENT_PROTOCOL_V2,
        tenantId: input.tenantId,
        aggregateId: input.aggregateId,
        eventId: input.eventId,
        sequence: input.sequence,
        eventType: input.eventType,
        actorId: input.actorId,
        actorRole: input.actorRole,
        payload: input.payload,
        previousDigest: input.previousDigest,
        occurredAt,
      }),
      "utf8"
    )
    .digest("hex");
}

export interface ControlPlaneStore {
  getSigningKeys(includeRetired?: boolean, purpose?: SigningKeyPurpose): Promise<SigningKeyRow[]>;
  upsertSigningKey(key: SigningKeyRow): Promise<void>;
  revokeSigningKey?(params: {
    kid: string;
    revokedAt: string;
    compromisedAt?: string | null;
    reason: string;
  }): Promise<boolean>;

  getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null>;
  getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null>;
  listEnvironments?(tenantId: string): Promise<EnvironmentRow[]>;
  createEnvironmentAtomic?(params: {
    environment: EnvironmentRow;
    initialPolicy?: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<EnvironmentRow>;
  listEdgeGateways?(tenantId: string): Promise<EdgeGatewayRow[]>;
  enrollEdgeCredentialAtomic?(params: {
    credential: EdgeCredentialRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<EdgeCredentialRow>;
  findEdgeCredentialByKeyId?(keyId: string): Promise<EdgeCredentialRow | null>;
  listEdgeCredentials?(tenantId: string): Promise<EdgeCredentialRow[]>;
  revokeEdgeCredentialAtomic?(params: {
    tenantId: string;
    credentialId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<EdgeCredentialRow | null>;
  recordDurableUsageEvent?(event: DurableUsageEventInput): Promise<{ duplicate: boolean }>;
  summarizeDurableUsage?(tenantId: string, sinceIso?: string): Promise<Record<string, number>>;
  listRecentDurableUsageEvents?(tenantId: string, limit?: number): Promise<DurableUsageEventRow[]>;
  countActiveHumanSeats?(tenantId: string): Promise<number | null>;
  hasDurableBillingStorage?(): boolean;
  listBillingPlans?(): Promise<BillingPlanRow[]>;
  getOrCreateTenantSubscription?(tenantId: string, defaultPlanCode?: string, nowIso?: string): Promise<DurableTenantSubscriptionRow>;
  lookupTenantByProviderSubscription?(provider: string, providerSubscriptionId: string): Promise<string | null>;
  applyBillingWebhookAtomic?(input: BillingWebhookApplyInput): Promise<{
    duplicate: boolean;
    ignoredOutOfOrder: boolean;
    subscription: DurableTenantSubscriptionRow;
    invoice: BillingInvoiceRow | null;
  }>;
  sweepExpiredSubscriptionGrace?(tenantId: string, nowIso: string): Promise<DurableTenantSubscriptionRow>;
  reserveDurableQuota?(params: {
    tenantId: string;
    metric: string;
    periodKey: string;
    quantity: number;
    limit: number;
    nowIso: string;
  }): Promise<{
    allowed: boolean;
    reservation?: DurableQuotaReservationRow;
    committed: number;
    readOnlyFallback: boolean;
  }>;
  settleDurableQuota?(params: {
    tenantId: string;
    reservationId: string;
    actualQuantity: number;
    nowIso: string;
  }): Promise<DurableQuotaReservationRow>;
  releaseDurableQuota?(params: {
    tenantId: string;
    reservationId: string;
    nowIso: string;
  }): Promise<DurableQuotaReservationRow>;
  getCommittedDurableQuota?(tenantId: string, metric: string, periodKey: string): Promise<number>;
  listBillingInvoices?(tenantId: string, limit?: number): Promise<BillingInvoiceRow[]>;
  listBillingAuditEvents?(tenantId: string, limit?: number): Promise<BillingAuditEventRow[]>;
  recordSubscriptionCheckoutPending?(params: {
    tenantId: string;
    provider: string;
    providerSubscriptionId: string;
    planCode: string;
    planVersion: number;
    currency: "INR" | "USD";
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow>;
  recordSubscriptionReconciliation?(params: {
    tenantId: string;
    provider: string;
    providerSubscriptionId: string;
    providerState: DurableTenantSubscriptionRow["state"];
    planCode?: string;
    currentPeriodStart?: string;
    currentPeriodEnd?: string;
    cancelAtPeriodEnd?: boolean;
    drifted: boolean;
    status: "ok" | "drift_detected" | "provider_error";
    details: Record<string, unknown>;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow>;
  recordSubscriptionReconciliationFailure?(params: {
    tenantId: string;
    provider: string;
    providerSubscriptionId: string;
    errorMessage: string;
    nextAttemptAtIso: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow>;
  requestSubscriptionCancellation?(params: {
    tenantId: string;
    actorId: string;
    actorRole: string;
    cancelAtPeriodEnd: boolean;
    reason: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow>;
  appendAuditEvent?(ev: AuditEventAppendInput): Promise<void>;
  enqueueNotificationEnvelope(
    envelope: NotificationEnvelopeRow
  ): Promise<{ envelope: NotificationEnvelopeRow; duplicate: boolean }>;
  claimNotificationEnvelopes(params: {
    tenantId: string;
    nowIso: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    limit: number;
  }): Promise<{ claimed: NotificationEnvelopeRow[]; expiredCount: number; failedCount: number }>;
  markNotificationDelivered(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    deliveredAtIso: string;
    providerMessageId?: string | null;
  }): Promise<boolean>;
  markNotificationDeliveryUnknown?(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<boolean>;
  markNotificationExpired(params: {
    tenantId: string;
    id: string;
    leaseId: string;
  }): Promise<boolean>;
  markNotificationRetryOrFailed(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<"pending" | "failed" | null>;
  listNotificationEnvelopes(tenantId: string, limit?: number): Promise<NotificationEnvelopeRow[]>;
  setKillSwitchAtomic(params: {
    tenantId: string;
    environmentId: string;
    active: boolean;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<string[]>;

  getUserBySubject(tenantId: string, externalSubject: string): Promise<UserRow | null>;
  getUserById(tenantId: string, userId: string): Promise<UserRow | null>;
  /** Global identity functions are deliberately narrow; direct identity_accounts SELECT is forbidden. */
  upsertFederatedIdentity?(input: FederatedIdentityUpsertInput): Promise<string>;
  findActiveFederatedIdentityId?(issuer: string, subject: string): Promise<string | null>;
  getIdentityVerifiedEmail?(identityId: string): Promise<string | null>;
  disableFederatedIdentity?(identityId: string): Promise<boolean>;
  linkFederatedIdentityToUser?(tenantId: string, identityId: string, userId: string): Promise<void>;
  rebindTenantMembershipIdentity?(params: {
    tenantId: string;
    userId: string;
    expectedFromIdentityId: string;
    toIdentityId: string;
    nowIso: string;
  }): Promise<boolean>;
  getActiveFederatedIdentityMembership?(
    tenantId: string,
    identityId: string,
    nowIso?: string
  ): Promise<FederatedIdentityMembershipRow | null>;
  listIdentityOrganizations?(identityId: string, nowIso?: string): Promise<IdentityOrganizationSummary[]>;

  // Organization lifecycle, invitations, members & role administration (Master Plan §§4-6)
  provisionOrganizationAtomic?(params: {
    organizationId: string;
    tenantId: string;
    name: string;
    region: string;
    retentionDays: number;
    idpIssuer: string | null;
    creatorIdentityId?: string | null;
    creatorSubject: string;
    creatorUserId: string;
    creatorMfaVerified: boolean;
    defaultEnv: EnvironmentRow;
    defaultAction: ActionDefinitionRow;
    defaultPolicy: PolicyVersionRow;
    nowIso: string;
  }): Promise<{
    profile: OrganizationProfileRow;
    membership: IdentityOrganizationSummary;
    environment: EnvironmentRow;
  }>;
  getOrganizationProfile?(tenantId: string): Promise<OrganizationProfileRow | null>;
  updateOrganizationProfile?(params: {
    tenantId: string;
    name?: string;
    region?: string;
    retentionDays?: number;
    idpIssuer?: string | null;
    legalHold?: boolean;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrganizationProfileRow | null>;
  transitionOrganizationLifecycleAtomic?(params: {
    tenantId: string;
    nextStatus: OrganizationLifecycleState;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{
    profile: OrganizationProfileRow;
    cancelledProposalIds: string[];
    revokedAgentIds: string[];
    revokedInvitationIds: string[];
  }>;

  createInvitationAtomic?(params: {
    id: string;
    tenantId: string;
    emailNormalized: string;
    roles: HumanRbacRole[];
    tokenHash: string;
    policyVersion: number | null;
    invitedByUserId: string;
    actorRole: string;
    expiresAtIso: string;
    nowIso: string;
  }): Promise<OrganizationInvitationRow>;
  listInvitations?(
    tenantId: string,
    cursor?: string,
    limit?: number,
    nowIso?: string
  ): Promise<{ invitations: OrganizationInvitationRow[]; nextCursor: string | null }>;
  acceptInvitationAtomic?(params: {
    tokenHash: string;
    identityId: string;
    identitySubject: string;
    verifiedEmailNormalized: string;
    nowIso: string;
  }): Promise<{
    invitation: OrganizationInvitationRow;
    membership: IdentityOrganizationSummary;
  }>;
  revokeInvitationAtomic?(params: {
    tenantId: string;
    invitationId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OrganizationInvitationRow | null>;

  listMembers?(
    tenantId: string,
    cursor?: string,
    limit?: number,
    nowIso?: string
  ): Promise<{ members: OrganizationMemberRow[]; nextCursor: string | null }>;
  getMemberById?(tenantId: string, memberId: string, nowIso?: string): Promise<OrganizationMemberRow | null>;
  updateMemberStatusAtomic?(params: {
    tenantId: string;
    memberId: string;
    status: MembershipStatus;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrganizationMemberRow>;
  listMemberRoles?(tenantId: string, userId: string): Promise<RoleBindingRow[]>;
  replaceMemberRolesAtomic?(params: {
    tenantId: string;
    userId: string;
    roles: HumanRbacRole[];
    reason: string;
    expiresAt: string | null;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ member: OrganizationMemberRow; bindings: RoleBindingRow[] }>;
  revokeMemberRoleAtomic?(params: {
    tenantId: string;
    userId: string;
    roleKey: HumanRbacRole;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ revoked: boolean; roles: HumanRbacRole[] }>;
  appendTenantAuditEvent?(ev: AuditEventAppendInput): Promise<void>;
  listOrganizationAuditPage?(
    tenantId: string,
    cursor?: number,
    limit?: number
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }>;

  findAgentByKeyId(keyId: string): Promise<AgentClientRow | null>;
  getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null>;
  listAgents(tenantId: string): Promise<AgentClientRow[]>;
  registerAgentClientAtomic?(params: {
    agent: AgentClientRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AgentClientRow>;
  revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean>;

  listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]>;
  getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null>;
  upsertActionDefinition(row: ActionDefinitionRow): Promise<void>;

  getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null>;
  listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]>;
  publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }>;

  findIdempotency(
    tenantId: string,
    agentId: string,
    actionScope: string,
    keyHash: string
  ): Promise<{ request_fingerprint: string; proposal_id: string } | null>;

  createProposalAtomic(input: CreateProposalAtomicInput): Promise<CreateProposalAtomicResult>;
  getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null>;
  listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]>;
  getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null>;
  getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null>;
  listApprovals?(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow[]>;
  listExecutionRecords?(tenantId: string, proposalId: string): Promise<ExecutionRecordRow[]>;
  listExecutionAttempts?(tenantId: string, proposalId: string): Promise<ExecutionAttemptRow[]>;
  listCompensationRecords?(tenantId: string, proposalId: string): Promise<CompensationRecordRow[]>;

  transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean>;

  getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]>;
  getAuditEventsPage(
    tenantId: string,
    aggregateId: string,
    cursor?: number,
    limit?: number
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }>;
  getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]>;

  consumeRateLimit(params: {
    tenantId: string;
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision>;

  getTenantQuota(tenantId: string): Promise<TenantQuotaRow | null>;
  upsertTenantQuota(row: TenantQuotaRow): Promise<void>;
  countTenantActiveWork(tenantId: string): Promise<{
    inflightProposals: number;
    pendingOutbox: number;
    activeRuns: number;
  }>;

  claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    edgeId?: string;
    shadowOnly?: boolean;
    leaseId: string;
    leaseToken?: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null>;
  getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null>;
  getExecutionAttemptByLease?(tenantId: string, leaseId: string): Promise<ExecutionAttemptRow | null>;
  getEdgeCompletionIdempotency?(
    tenantId: string,
    outboxId: string,
    leaseEpoch: number
  ): Promise<EdgeCompletionIdempotencyRow | null>;
  saveEdgeCompletionIdempotency?(
    row: EdgeCompletionIdempotencyRow
  ): Promise<{ inserted: boolean; existing?: EdgeCompletionIdempotencyRow }>;
  appendAuditEvent?(event: AuditEventAppendInput): Promise<void>;
  heartbeatOutboxLease(params: {
    tenantId: string;
    leaseId: string;
    leaseToken: string;
    epoch: number;
    stage: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ ok: boolean; reason?: string; leaseExpiresAt?: string }>;
  listDeadLetterOutbox(tenantId: string, limit?: number): Promise<OutboxEventRow[]>;
  replayDeadLetterOutbox(params: {
    tenantId: string;
    outboxId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OutboxEventRow | null>;

  updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void>;

  insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void>;

  sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
    maxReconciliationAttempts?: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[]; operatorRequiredIds?: string[] }>;

  listActiveTenantIds(): Promise<string[]>;
  tryRunWithLeaderLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }>;
  purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number; skippedLegalHold?: boolean }>;

  // Durable multi-step agent runs (Machine #2)
  createAgentRun(row: AgentRunRow): Promise<void>;
  getAgentRun(tenantId: string, runId: string): Promise<AgentRunRow | null>;
  listAgentRuns(tenantId: string, limit?: number): Promise<AgentRunRow[]>;
  updateAgentRun(params: {
    tenantId: string;
    runId: string;
    status: AgentRunState;
    currentStep?: number;
    usage?: AgentRunUsage;
    cancelRequested?: boolean;
    lastError?: string | null;
    updatedAt: string;
  }): Promise<boolean>;
  insertAgentStep(row: AgentStepRow): Promise<void>;
  listAgentSteps(tenantId: string, runId: string): Promise<AgentStepRow[]>;
  insertAgentCheckpoint(row: AgentCheckpointRow): Promise<void>;
  getLatestAgentCheckpoint(tenantId: string, runId: string): Promise<AgentCheckpointRow | null>;
  insertTrajectoryRecord(row: TrajectoryRecordRow): Promise<void>;
  listTrajectoryRecords(tenantId: string, runId: string): Promise<TrajectoryRecordRow[]>;
  expireStaleAgentRuns(tenantId: string, nowIso: string): Promise<string[]>;

  // WP-R3: Durable agent-run leasing, step attempts, atomic checkpoint commits & coordinator recovery
  claimAgentRunLeaseAtomic?(params: {
    tenantId: string;
    runId: string;
    workerId: string;
    leaseTokenHash: string;
    leaseExpiresAtIso: string;
    runtimeVersion: string;
    supportedSchemaVersions: readonly number[];
    nowIso: string;
  }): Promise<
    | {
        ok: true;
        run: AgentRunRow;
        leaseEpoch: number;
        recovered: boolean;
        checkpoint: AgentCheckpointRow | null;
      }
    | {
        ok: false;
        errorCode: CanonicalErrorCode;
        errorMessage: string;
        run?: AgentRunRow;
      }
  >;
  heartbeatAgentRunLeaseAtomic?(params: {
    tenantId: string;
    runId: string;
    workerId: string;
    leaseEpoch: number;
    leaseTokenHash: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<
    | { ok: true; run: AgentRunRow }
    | { ok: false; errorCode: CanonicalErrorCode; errorMessage: string }
  >;
  releaseAgentRunLeaseAtomic?(params: {
    tenantId: string;
    runId: string;
    workerId: string;
    leaseEpoch: number;
    leaseTokenHash: string;
    nextStatus?: AgentRunState;
    reason?: string;
    nowIso: string;
  }): Promise<
    | { ok: true; run: AgentRunRow }
    | { ok: false; errorCode: CanonicalErrorCode; errorMessage: string }
  >;
  startAgentStepAttemptAtomic?(params: {
    tenantId: string;
    runId: string;
    workerId: string;
    leaseEpoch: number;
    leaseTokenHash: string;
    attempt: Omit<AgentStepAttemptRow, "attempt_number">;
    nowIso: string;
  }): Promise<
    | { ok: true; attempt: AgentStepAttemptRow; idempotent: boolean }
    | { ok: false; errorCode: CanonicalErrorCode; errorMessage: string }
  >;
  updateAgentStepAttemptAtomic?(params: {
    tenantId: string;
    runId: string;
    attemptId: string;
    workerId: string;
    leaseEpoch: number;
    leaseTokenHash: string;
    status: Exclude<AgentStepAttemptStatus, "started" | "provider_call_started" | "committed">;
    inputTokens?: number;
    outputTokens?: number;
    costMicros?: number;
    externalProposalId?: string | null;
    externalOperationRef?: string | null;
    recoveryDisposition?: AgentStepRecoveryDisposition | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    nowIso: string;
  }): Promise<
    | { ok: true; attempt: AgentStepAttemptRow }
    | { ok: false; errorCode: CanonicalErrorCode; errorMessage: string }
  >;
  listAgentStepAttempts?(tenantId: string, runId: string): Promise<AgentStepAttemptRow[]>;
  commitAgentStepCheckpointAtomic?(params: {
    tenantId: string;
    runId: string;
    workerId: string;
    leaseEpoch: number;
    leaseTokenHash: string;
    expectedPrevCheckpointDigest: string | null;
    step: AgentStepRow;
    attemptId?: string | null;
    checkpoint: AgentCheckpointRow;
    trajectory: TrajectoryRecordRow;
    usageDelta: {
      input_tokens: number;
      output_tokens: number;
      cost_micros: number;
      tool_calls: number;
      proposals_created: number;
    };
    nextStatus: "running" | "waiting_approval" | "completed" | "failed";
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<
    | {
        ok: true;
        idempotent: boolean;
        run: AgentRunRow;
        step: AgentStepRow;
        checkpoint: AgentCheckpointRow;
      }
    | { ok: false; errorCode: CanonicalErrorCode; errorMessage: string }
  >;
  sweepRecoverableAgentRuns?(tenantId: string, nowIso: string): Promise<AgentRunRecoverySweepResult>;
  resolveAgentRunRecoveryAtomic?(params: {
    tenantId: string;
    runId: string;
    actorId: string;
    actorRole: string;
    resolution: "requeue_from_checkpoint" | "abort_run";
    reason: string;
    clearAttemptIds: string[];
    nowIso: string;
  }): Promise<
    | { ok: true; run: AgentRunRow }
    | { ok: false; errorCode: CanonicalErrorCode; errorMessage: string }
  >;

  // Attenuated sub-agent delegations (Phase 3)
  createDelegation(row: DelegationChainRow): Promise<void>;
  findDelegationByKeyId(keyId: string): Promise<DelegationChainRow | null>;
  getDelegationById(tenantId: string, delegationId: string): Promise<DelegationChainRow | null>;
  listDelegations(tenantId: string): Promise<DelegationChainRow[]>;
  incrementDelegationCall(
    tenantId: string,
    delegationId: string
  ): Promise<{ ok: boolean; usedCalls: number; maxCalls: number }>;
  revokeDelegationCascade(tenantId: string, delegationId: string, revokedAtIso: string): Promise<string[]>;
  revokeDelegationsByRootAgent(tenantId: string, rootAgentId: string, revokedAtIso: string): Promise<string[]>;

  // Reserve-then-settle AI budget accounting (Phase 4)
  reserveAiBudget(params: {
    id: string;
    tenantId: string;
    runId?: string | null;
    provider: string;
    model: string;
    taskClass: string;
    dataClassification: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }>;
  settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void>;
  expireStaleAiBudgetReservations(tenantId: string, olderThanIso: string, nowIso: string): Promise<number>;

  // Transactional checkpoint outbox & anchor index (ADR-015, PR-D2)
  listPendingCheckpointOutbox?(tenantId: string, nowIso: string, limit?: number): Promise<CheckpointOutboxRow[]>;
  getCheckpointOutboxById?(tenantId: string, checkpointId: string): Promise<CheckpointOutboxRow | null>;
  claimCoalescedCheckpointBatch?(params: {
    tenantId: string;
    nowIso: string;
    leaseDurationMs: number;
    limit?: number;
  }): Promise<CoalescedCheckpointBatchItem[]>;
  recordCheckpointDispatchFailure?(params: {
    tenantId: string;
    outboxIds: string[];
    error: string;
    nextAttemptAt: string;
    nowIso: string;
    /** When true, freezes the outbox items terminally in FAILED state (conflicting Account B response, WP-R4). */
    freeze?: boolean;
  }): Promise<void>;
  recordCheckpointAnchorResult?(params: {
    tenantId: string;
    headOutboxId: string;
    coveredOutboxIds: string[];
    coveredFromSequence: number;
    coveredToSequence: number;
    opening: CheckpointLeafOpeningV1;
    result: CheckpointAnchorResultV1;
    nowIso: string;
    retryAtIso?: string;
  }): Promise<CheckpointAnchorRow>;
  listCheckpointAnchors?(tenantId: string, aggregateId?: string): Promise<CheckpointAnchorRow[]>;
  listCheckpointAnchorsForAggregates?(tenantId: string, aggregateIds: string[]): Promise<CheckpointAnchorRow[]>;
  listCheckpointOutboxForAggregates?(tenantId: string, aggregateIds: string[]): Promise<CheckpointOutboxRow[]>;
  getMaxAnchoredTreeSize?(tenantId: string): Promise<number | null>;

  // Integration manifest & connector health registry (Slice 4)
  listIntegrations?(tenantId: string, environmentId?: string): Promise<TenantIntegrationRow[]>;
  getIntegrationById?(tenantId: string, integrationId: string): Promise<TenantIntegrationRow | null>;
  createIntegrationAtomic?(params: {
    integration: TenantIntegrationRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<TenantIntegrationRow>;
  recordIntegrationHealthCheckAtomic?(params: {
    tenantId: string;
    integrationId: string;
    healthStatus: IntegrationHealthStatus;
    detail: string;
    checkedAtIso: string;
    actorId: string;
    actorRole: string;
  }): Promise<TenantIntegrationRow | null>;
  disconnectIntegrationAtomic?(params: {
    tenantId: string;
    integrationId: string;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<TenantIntegrationRow | null>;

  // Deterministic Alerts & Auditable Incidents (Slice 6)
  listAlertRules?(tenantId: string, environmentId?: string): Promise<AlertRuleRow[]>;
  getAlertRuleById?(tenantId: string, ruleId: string): Promise<AlertRuleRow | null>;
  createAlertRuleAtomic?(params: {
    rule: AlertRuleRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AlertRuleRow>;
  updateAlertRuleAtomic?(params: {
    tenantId: string;
    ruleId: string;
    patch: Partial<
      Pick<AlertRuleRow, "name" | "severity" | "threshold" | "window_minutes" | "routing_channel" | "enabled">
    >;
    expectedUpdatedAt?: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AlertRuleRow | null>;
  listAlertInstances?(tenantId: string, environmentId?: string): Promise<AlertInstanceRow[]>;
  getAlertInstanceById?(tenantId: string, alertId: string): Promise<AlertInstanceRow | null>;
  upsertFiringAlertAtomic?(params: {
    tenantId: string;
    environmentId: string | null;
    ruleId: string | null;
    dedupeKey: string;
    title: string;
    summary: string;
    severity: AlertSeverity;
    linkedProposalId: string | null;
    nowIso: string;
  }): Promise<{ alert: AlertInstanceRow; created: boolean }>;
  transitionAlertInstanceAtomic?(params: {
    tenantId: string;
    alertId: string;
    action: "ack" | "silence" | "resolve" | "auto_resolve";
    reason: string;
    actorId: string;
    actorRole: string;
    silencedUntilIso?: string | null;
    nowIso: string;
  }): Promise<AlertInstanceRow | null>;
  listIncidents?(tenantId: string, environmentId?: string): Promise<IncidentRow[]>;
  getIncidentById?(tenantId: string, incidentId: string): Promise<IncidentRow | null>;
  listIncidentNotes?(tenantId: string, incidentId: string): Promise<IncidentTimelineNoteRow[]>;
  createIncidentAtomic?(params: {
    incident: IncidentRow;
    initialNote: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<IncidentRow>;
  updateIncidentAtomic?(params: {
    tenantId: string;
    incidentId: string;
    patch: Partial<Pick<IncidentRow, "status" | "severity" | "owner_user_id" | "resolution_summary">>;
    expectedUpdatedAt?: string;
    note: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<IncidentRow | null>;
  addIncidentNoteAtomic?(params: {
    note: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
  }): Promise<IncidentTimelineNoteRow | null>;

  // Durable server-side session revocation, user-wide revocation watermarks,
  // multi-replica auth rate limits & local-dev self-serve credentials
  revokeSession?(params: {
    sessionId: string;
    tenantId?: string | null;
    userId?: string | null;
    reason: string;
    revokedAtIso: string;
    expiresAtIso: string;
  }): Promise<void>;
  isSessionRevoked?(sessionId: string, nowIso: string): Promise<boolean>;
  revokeUserSessions?(params: {
    tenantId: string;
    userId: string;
    reason: string;
    revokedAtIso: string;
    expiresAtIso: string;
  }): Promise<void>;
  getUserSessionsRevokedBefore?(tenantId: string, userId: string, nowIso: string): Promise<number | null>;
  consumeAuthRateLimit?(params: {
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision | null>;
  // Per-organization OIDC IdP bindings (Wave 2 — S7)
  upsertOrgOidcProviderAtomic?(params: {
    provider: Omit<OrgOidcProviderRow, "id" | "created_at" | "updated_at"> & { id?: string };
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrgOidcProviderRow>;
  getOrgOidcProvider?(tenantId: string): Promise<OrgOidcProviderRow | null>;
  deleteOrgOidcProviderAtomic?(params: {
    tenantId: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<boolean>;
  lookupOrgOidcProviderBySlug?(orgSlug: string): Promise<OrgOidcProviderRow | null>;
  lookupOrgOidcProviderByTenant?(tenantId: string): Promise<OrgOidcProviderRow | null>;
  discoverOrgOidcProviderByEmailDomain?(
    domain: string
  ): Promise<{ tenant_id: string; org_slug: string; issuer: string } | null>;
  purgeExpiredRevokedSessions?(nowIso: string): Promise<number>;
  createLocalDevCredential?(params: {
    identityId: string;
    emailNormalized: string;
    passwordHash: string;
    nowIso: string;
  }): Promise<void>;
  getLocalDevCredentialByEmail?(emailNormalized: string): Promise<{
    identity_id: string;
    email_normalized: string;
    password_hash: string;
    created_at: string;
    updated_at: string;
  } | null>;

  // Internal worker heartbeat & readiness ledger (PR-G)
  recordWorkerHeartbeat?(params: {
    workerName: string;
    startedAtIso?: string;
    successAtIso?: string;
    errorAtIso?: string;
    errorSummary?: string | null;
    nowIso: string;
  }): Promise<void>;
  listWorkerHeartbeats?(): Promise<WorkerHeartbeatRow[]>;
}

export interface WorkerHeartbeatRow {
  worker_name: string;
  last_started_at: string | null;
  last_success_at: string | null;
  last_error_at: string | null;
  last_error_summary: string | null;
  consecutive_failures: number;
  updated_at: string;
}

export interface AlertRuleRow {
  id: string;
  tenant_id: string;
  environment_id: string | null;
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

export interface AlertInstanceRow {
  id: string;
  tenant_id: string;
  environment_id: string | null;
  rule_id: string | null;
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

export interface IncidentRow {
  id: string;
  tenant_id: string;
  environment_id: string | null;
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

export interface IncidentTimelineNoteRow {
  id: string;
  tenant_id: string;
  incident_id: string;
  actor_id: string;
  actor_role: string;
  kind: IncidentNoteKind;
  body: string;
  created_at: string;
}

export interface TenantIntegrationRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  connector_id: IntegrationConnectorId;
  category: IntegrationCategory;
  display_name: string;
  version: string;
  auth_type: IntegrationAuthType;
  scopes: string[];
  supported_operations: string[];
  capabilities: IntegrationCapabilities;
  secret_ref: string | null;
  data_classification: IntegrationDataClassification;
  region_handling: string;
  health_status: IntegrationHealthStatus;
  last_health_check_at: string | null;
  last_health_detail: string | null;
  disconnected_at: string | null;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CheckpointOutboxRow {
  id: string;
  tenant_id: string;
  aggregate_id: string;
  sequence: number;
  event_id: string;
  event_digest: string;
  hash_version: AuditEventHashVersion;
  commitment_nonce: string;
  leaf_hash: string;
  status: CheckpointOutboxStatus;
  coalesced_into_id: string | null;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  dispatched_at: string | null;
  acknowledged_at: string | null;
}

export interface CoalescedCheckpointBatchItem {
  tenantId: string;
  aggregateId: string;
  headOutboxId: string;
  coveredOutboxIds: string[];
  coveredFromSequence: number;
  coveredToSequence: number;
  leafHash: string;
  retentionDays: number;
  opening: CheckpointLeafOpeningV1;
  previousStatus?: CheckpointOutboxStatus;
  attempts?: number;
}

export interface CheckpointAnchorRow {
  id: string;
  tenant_id: string;
  aggregate_id: string;
  covered_from_sequence: number;
  covered_to_sequence: number;
  checkpoint_id: string;
  batch_id: string;
  log_id: string;
  leaf_index: number;
  leaf_hash: string;
  tree_size: number;
  root_hash: string;
  state: CheckpointLifecycleState;
  anchored: boolean;
  leaf_opening: CheckpointLeafOpeningV1;
  signed_tree_head: SignedTreeHeadV1 | null;
  inclusion_proof: MerkleInclusionProofV1 | null;
  consistency_proof: MerkleConsistencyProofV1 | null;
  archive_record: CheckpointArchiveRecordV1 | null;
  witness_receipt: WitnessReceiptV1 | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
  anchored_at: string | null;
}
