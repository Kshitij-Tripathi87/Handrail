import { createHash } from "node:crypto";
import {
  canonicalizeJson,
  type DecisionSource,
  type EdgeTaskType,
  type ProposalState,
  type TerminalReason,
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
  created_at: string;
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
  event_type: string;
  actor_id: string;
  actor_role: string;
  payload: Record<string, unknown>;
  prev_hash: string | null;
  digest: string;
  occurred_at: string;
}

export interface OutboxEventRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  proposal_id: string;
  task_type: EdgeTaskType;
  delivery_state: "pending" | "leased" | "completed" | "dead_letter";
  lease_id: string | null;
  epoch: number;
  lease_expires_at: string | null;
  attempts: number;
  next_attempt_at: string;
  created_at: string;
}

export interface SigningKeyRow {
  kid: string;
  public_key_pem: string;
  status: "active" | "grace" | "retired";
  not_after: string | null;
  created_at: string;
}

export interface CreateProposalAtomicInput {
  proposal: ChangeProposalRow;
  idempotencyId: string;
  actionScope: string;
  initialEvent: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "epoch" | "lease_expires_at" | "attempts">;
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
  previewDigest?: string | null;
  targetSetDigest?: string | null;
  undoExpiresAt?: string | null;
  updatedAt: string;
  snapshot?: ProposalSnapshotRow;
  approval?: ApprovalDecisionRow;
  consumeApprovalProposalId?: string;
  execution?: ExecutionRecordRow;
  compensation?: CompensationRecordRow;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "epoch" | "lease_expires_at" | "attempts">;
  completeLeaseId?: string;
  event: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">;
}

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

export interface ControlPlaneStore {
  getSigningKeys(): Promise<SigningKeyRow[]>;
  upsertSigningKey(key: SigningKeyRow): Promise<void>;

  getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null>;
  getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null>;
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

  findAgentByKeyId(keyId: string): Promise<AgentClientRow | null>;
  getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null>;
  listAgents(tenantId: string): Promise<AgentClientRow[]>;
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

  createProposalAtomic(input: CreateProposalAtomicInput): Promise<void>;
  getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null>;
  listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]>;
  getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null>;
  getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null>;

  transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean>;

  getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]>;
  getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]>;

  claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null>;
  getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null>;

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
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }>;
}
