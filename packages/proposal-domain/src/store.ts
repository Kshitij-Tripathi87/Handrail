import { createHash } from "node:crypto";
import {
  canonicalizeJson,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type DecisionSource,
  type EdgeTaskType,
  type ExecutionAttemptStatus,
  type HumanRbacRole,
  type InvitationStatus,
  type MembershipStatus,
  type OrganizationLifecycleState,
  type ProposalState,
  type RoleGrantSource,
  type TerminalReason,
  type VerificationStatus,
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
  lease_token?: string | null;
  epoch: number;
  lease_expires_at: string | null;
  attempts: number;
  next_attempt_at: string;
  priority?: number;
  dead_letter_reason?: string | null;
  last_error_code?: string | null;
  replayed_from_id?: string | null;
  created_at: string;
}

export interface SigningKeyRow {
  kid: string;
  public_key_pem: string;
  status: "active" | "grace" | "retired";
  not_after: string | null;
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

export interface AgentCheckpointRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  state_digest: string;
  snapshot_redacted: Record<string, unknown>;
  created_at: string;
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
  initialEvent: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">;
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
  status: "pending" | "sending" | "delivered" | "expired" | "failed";
  attempts: number;
  maxAttempts: number;
  leaseId: string | null;
  leaseExpiresAt: string | null;
  nextAttemptAt: string;
  createdAt: string;
  expiresAt: string;
  deliveredAt: string | null;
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
  previewDigest?: string | null;
  targetSetDigest?: string | null;
  undoExpiresAt?: string | null;
  updatedAt: string;
  snapshot?: ProposalSnapshotRow;
  approval?: ApprovalDecisionRow;
  consumeApprovalProposalId?: string;
  consumeApprovalId?: string;
  execution?: ExecutionRecordRow;
  compensation?: CompensationRecordRow;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "lease_token" | "epoch" | "lease_expires_at" | "attempts">;
  completeLeaseId?: string;
  attemptUpdate?: {
    leaseId: string;
    status: ExecutionAttemptStatus;
    verificationStatus: VerificationStatus;
    targetReceiptDigest?: string | null;
    errorCode?: string | null;
    finishedAt?: string | null;
  };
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
  getSigningKeys(includeRetired?: boolean): Promise<SigningKeyRow[]>;
  upsertSigningKey(key: SigningKeyRow): Promise<void>;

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
  countActiveHumanSeats?(tenantId: string): Promise<number | null>;
  appendAuditEvent?(ev: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">): Promise<void>;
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
  appendTenantAuditEvent?(ev: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">): Promise<void>;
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
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }>;

  listActiveTenantIds(): Promise<string[]>;
  tryRunWithLeaderLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }>;
  purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number }>;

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
}
