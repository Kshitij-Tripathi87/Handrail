import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import {
  assertCanonicalAuditValue,
  assertValidOrganizationTransition,
  canonicalizeJson,
  CHECKPOINT_LEAF_PROTOCOL_V1,
  HandrailError,
  HUMAN_ROLE_PRIORITY,
  HumanRbacRole,
  MIN_CONTRACTUAL_RETENTION_DAYS,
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
  type EdgeTaskType,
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
  type WitnessReceiptV1,
} from "@handrail/contracts";
import { createCheckpointLeafCommitment } from "@handrail/evidence";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  computeNextSubscriptionFromWebhook,
  FALLBACK_BILLING_PLANS,
  hashAgentCheckpointSnapshot,
  hashAuditEvent,
  hashAuditEventV2,
  type ActionDefinitionRow,
  type AgentCheckpointRow,
  type AgentClientRow,
  type AgentRunRecoverySweepResult,
  type AgentRunRow,
  type AgentStepAttemptRow,
  type AgentStepRow,
  type AlertInstanceRow,
  type AlertRuleRow,
  type ApprovalDecisionRow,
  type AuditEventAppendInput,
  type AuditEventRow,
  type BillingAuditEventRow,
  type BillingInvoiceRow,
  type BillingPlanRow,
  type BillingWebhookApplyInput,
  type ChangeProposalRow,
  type CheckpointAnchorRow,
  type CheckpointOutboxRow,
  type CoalescedCheckpointBatchItem,
  type CompensationRecordRow,
  type ControlPlaneStore,
  type CreateProposalAtomicInput,
  type CreateProposalAtomicResult,
  type DelegationChainRow,
  type DurableQuotaReservationRow,
  type DurableTenantSubscriptionRow,
  type DurableUsageEventInput,
  type DurableUsageEventRow,
  type EdgeCompletionIdempotencyRow,
  type EdgeCredentialRow,
  type EdgeGatewayRow,
  type EnvironmentRow,
  type ExecutionAttemptRow,
  type ExecutionRecordRow,
  type FederatedIdentityMembershipRow,
  type FederatedIdentityUpsertInput,
  type IdentityOrganizationSummary,
  type IncidentRow,
  type IncidentTimelineNoteRow,
  type NotificationEnvelopeRow,
  type OrganizationInvitationRow,
  type OrganizationMemberRow,
  type OrganizationProfileRow,
  type OutboxEventRow,
  type PolicyVersionRow,
  type ProposalSnapshotRow,
  type RateLimitDecision,
  type RoleBindingRow,
  type SigningKeyRow,
  type TenantIntegrationRow,
  type TenantQuotaRow,
  type OrgOidcProviderRow,
  type TrajectoryRecordRow,
  type TransitionAtomicInput,
  type UserRow,
} from "./store.js";

type SQLInputValue = string | number | bigint | Uint8Array | null;

export interface SqliteStatement {
  all(...params: SQLInputValue[]): unknown[];
  get(...params: SQLInputValue[]): unknown;
  run(...params: SQLInputValue[]): { changes: number | bigint };
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);

export function openControlPlaneSqlite(path: string): SqliteDb {
  const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDb };
  const db = new mod.DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

function mapProposalRow(r: Record<string, unknown>): ChangeProposalRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    ...(r.initiator_user_id !== undefined
      ? { initiator_user_id: r.initiator_user_id ? String(r.initiator_user_id) : null }
      : {}),
    action_name: String(r.action_name),
    action_version: Number(r.action_version),
    policy_version_id: String(r.policy_version_id),
    policy_version: Number(r.policy_version),
    policy_digest: String(r.policy_digest),
    mode: r.mode as "shadow" | "live",
    status: r.status as ProposalState,
    terminal_reason: (r.terminal_reason as ChangeProposalRow["terminal_reason"]) ?? null,
    decision_source: (r.decision_source as ChangeProposalRow["decision_source"]) ?? null,
    reconciliation_required: Number(r.reconciliation_required) === 1,
    reconciliation_attempts: Number(r.reconciliation_attempts),
    ...(r.operator_intervention_required !== undefined
      ? { operator_intervention_required: Number(r.operator_intervention_required) === 1 }
      : {}),
    parameters: JSON.parse(String(r.parameters_json)) as Record<string, unknown>,
    request_digest: String(r.request_digest),
    preview_digest: r.preview_digest ? String(r.preview_digest) : null,
    target_set_digest: r.target_set_digest ? String(r.target_set_digest) : null,
    idempotency_key_hash: String(r.idempotency_key_hash),
    reason: String(r.reason),
    revision: Number(r.revision),
    expires_at: String(r.expires_at),
    undo_expires_at: r.undo_expires_at ? String(r.undo_expires_at) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function mapOutboxRow(r: Record<string, unknown>): OutboxEventRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    proposal_id: String(r.proposal_id),
    task_type: r.task_type as EdgeTaskType,
    delivery_state: r.delivery_state as OutboxEventRow["delivery_state"],
    lease_id: r.lease_id ? String(r.lease_id) : null,
    lease_token: r.lease_token ? String(r.lease_token) : null,
    epoch: Number(r.epoch),
    lease_expires_at: r.lease_expires_at ? String(r.lease_expires_at) : null,
    attempts: Number(r.attempts),
    next_attempt_at: String(r.next_attempt_at),
    priority: r.priority !== undefined ? Number(r.priority) : 0,
    dead_letter_reason: r.dead_letter_reason ? String(r.dead_letter_reason) : null,
    last_error_code: r.last_error_code ? String(r.last_error_code) : null,
    replayed_from_id: r.replayed_from_id ? String(r.replayed_from_id) : null,
    ...(r.recovery_disposition !== undefined
      ? { recovery_disposition: r.recovery_disposition ? (String(r.recovery_disposition) as OutboxEventRow["recovery_disposition"]) : null }
      : {}),
    ...(r.reconciliation_generation !== undefined
      ? { reconciliation_generation: Number(r.reconciliation_generation) }
      : {}),
    ...(r.last_recovery_at !== undefined
      ? { last_recovery_at: r.last_recovery_at ? String(r.last_recovery_at) : null }
      : {}),
    created_at: String(r.created_at),
  };
}

function mapAgentRunRow(r: Record<string, unknown>): AgentRunRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    delegation_id: r.delegation_id ? String(r.delegation_id) : null,
    status: r.status as AgentRunState,
    objective: String(r.objective),
    allowed_actions: JSON.parse(String(r.allowed_actions_json)) as string[],
    limits: JSON.parse(String(r.limits_json)) as AgentRunLimits,
    usage: JSON.parse(String(r.usage_json)) as AgentRunUsage,
    current_step: Number(r.current_step),
    cancel_requested: Number(r.cancel_requested) === 1,
    last_error: r.last_error ? String(r.last_error) : null,
    lease_owner_id: r.lease_owner_id ? String(r.lease_owner_id) : null,
    lease_token_hash: r.lease_token_hash ? String(r.lease_token_hash) : null,
    lease_epoch: r.lease_epoch !== undefined && r.lease_epoch !== null ? Number(r.lease_epoch) : 0,
    lease_expires_at: r.lease_expires_at ? String(r.lease_expires_at) : null,
    last_heartbeat_at: r.last_heartbeat_at ? String(r.last_heartbeat_at) : null,
    recovery_state: (r.recovery_state ? String(r.recovery_state) : "none") as AgentRunRecoveryState,
    runtime_version: r.runtime_version ? String(r.runtime_version) : "1.0.0",
    checkpoint_schema_version:
      r.checkpoint_schema_version !== undefined && r.checkpoint_schema_version !== null
        ? Number(r.checkpoint_schema_version)
        : 1,
    last_checkpoint_id: r.last_checkpoint_id ? String(r.last_checkpoint_id) : null,
    last_checkpoint_digest: r.last_checkpoint_digest ? String(r.last_checkpoint_digest) : null,
    recovery_attempts:
      r.recovery_attempts !== undefined && r.recovery_attempts !== null ? Number(r.recovery_attempts) : 0,
    next_recovery_at: r.next_recovery_at ? String(r.next_recovery_at) : null,
    last_recovery_error: r.last_recovery_error ? String(r.last_recovery_error) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    expires_at: String(r.expires_at),
  };
}

function mapSqliteAgentCheckpoint(r: Record<string, unknown>): AgentCheckpointRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    run_id: String(r.run_id),
    step_index: Number(r.step_index),
    state_digest: String(r.state_digest),
    snapshot_redacted: JSON.parse(String(r.snapshot_redacted_json)) as Record<string, unknown>,
    checkpoint_schema_version:
      r.checkpoint_schema_version !== undefined && r.checkpoint_schema_version !== null
        ? Number(r.checkpoint_schema_version)
        : 1,
    runtime_version: r.runtime_version ? String(r.runtime_version) : "1.0.0",
    prev_checkpoint_digest: r.prev_checkpoint_digest ? String(r.prev_checkpoint_digest) : null,
    envelope_digest: r.envelope_digest ? String(r.envelope_digest) : null,
    current_node_id: r.current_node_id ? String(r.current_node_id) : null,
    next_node_id: r.next_node_id ? String(r.next_node_id) : null,
    created_at: String(r.created_at),
  };
}

function mapSqliteAgentStepAttempt(r: Record<string, unknown>): AgentStepAttemptRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    run_id: String(r.run_id),
    step_index: Number(r.step_index),
    attempt_number: Number(r.attempt_number),
    idempotency_key: String(r.idempotency_key),
    lease_epoch: Number(r.lease_epoch),
    kind: String(r.kind) as AgentStepAttemptKind,
    side_effect_capable: Number(r.side_effect_capable) === 1,
    input_digest: String(r.input_digest),
    input_redacted: JSON.parse(String(r.input_redacted_json)) as Record<string, unknown>,
    status: String(r.status) as AgentStepAttemptStatus,
    provider: r.provider ? String(r.provider) : null,
    model: r.model ? String(r.model) : null,
    provider_request_key: r.provider_request_key ? String(r.provider_request_key) : null,
    budget_reservation_id: r.budget_reservation_id ? String(r.budget_reservation_id) : null,
    input_tokens: Number(r.input_tokens ?? 0),
    output_tokens: Number(r.output_tokens ?? 0),
    cost_micros: Number(r.cost_micros ?? 0),
    external_proposal_id: r.external_proposal_id ? String(r.external_proposal_id) : null,
    external_operation_ref: r.external_operation_ref ? String(r.external_operation_ref) : null,
    recovery_disposition: r.recovery_disposition
      ? (String(r.recovery_disposition) as AgentStepRecoveryDisposition)
      : null,
    error_code: r.error_code ? String(r.error_code) : null,
    error_message: r.error_message ? String(r.error_message) : null,
    started_at: String(r.started_at),
    finished_at: r.finished_at ? String(r.finished_at) : null,
  };
}

function sqliteLeaseHashMatches(stored: string | null | undefined, supplied: string): boolean {
  if (!stored || stored.length !== supplied.length) return false;
  return timingSafeEqual(Buffer.from(stored, "utf8"), Buffer.from(supplied, "utf8"));
}

function mapDelegationRow(r: Record<string, unknown>): DelegationChainRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    root_agent_id: String(r.root_agent_id),
    parent_delegation_id: r.parent_delegation_id ? String(r.parent_delegation_id) : null,
    delegate_name: String(r.delegate_name),
    key_id: String(r.key_id),
    token_hash: String(r.token_hash),
    depth: Number(r.depth),
    max_depth: Number(r.max_depth),
    scopes: JSON.parse(String(r.scopes_json)) as string[],
    allowed_actions: JSON.parse(String(r.allowed_actions_json)) as string[],
    max_calls: Number(r.max_calls),
    used_calls: Number(r.used_calls),
    expires_at: String(r.expires_at),
    revoked_at: r.revoked_at ? String(r.revoked_at) : null,
    created_at: String(r.created_at),
  };
}

export class SqliteControlPlaneStore implements ControlPlaneStore {
  private readonly hasV2Schema: boolean;
  private readonly hasIdentitySchema: boolean;
  private readonly hasBillingSchema: boolean;
  private readonly hasDurableBillingSchema: boolean;
  private readonly hasEdgeCredentialsSchema: boolean;
  private readonly hasNotificationsSchema: boolean;
  private readonly hasEvidenceV2Schema: boolean;
  private readonly hasCheckpointOutboxSchema: boolean;
  private readonly hasRecoverySchema: boolean;
  private readonly hasIntegrationsSchema: boolean;
  private readonly hasAlertsSchema: boolean;
  private readonly hasRevokedSessionsSchema: boolean;
  private readonly hasAuthRateLimitsSchema: boolean;
  private readonly hasOrgOidcSchema: boolean;
  private readonly hasAgentSodSchema: boolean;
  private readonly hasLocalDevCredentialsSchema: boolean;
  private readonly hasWorkerHeartbeatsSchema: boolean;
  private readonly hasAgentRunRecoverySchema: boolean;
  private readonly hasNotificationRecoveryV2Schema: boolean;
  private readonly hasBillingReconcileBackoffSchema: boolean;

  constructor(private readonly db: SqliteDb) {
    const hasTable = (name: string) =>
      Boolean(
        (
          db
            .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
            .get(name) as { name?: string } | undefined
        )?.name
      );
    const hasColumn = (table: string, col: string) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
      return cols.some((c) => c.name === col);
    };
    this.hasV2Schema = hasTable("evidence_heads");
    this.hasIdentitySchema = hasTable("identity_accounts");
    this.hasBillingSchema = hasTable("usage_ledger_events");
    this.hasDurableBillingSchema = hasTable("billing_webhook_inbox");
    this.hasEdgeCredentialsSchema = hasTable("edge_credentials");
    this.hasNotificationsSchema = hasTable("notification_envelopes");
    this.hasEvidenceV2Schema =
      hasColumn("audit_events", "hash_version") && hasColumn("signing_keys", "purpose");
    this.hasCheckpointOutboxSchema = hasTable("checkpoint_outbox") && hasTable("checkpoint_anchors");
    this.hasRecoverySchema =
      hasTable("edge_completion_idempotency") && hasColumn("change_proposals", "operator_intervention_required");
    this.hasIntegrationsSchema = hasTable("tenant_integrations");
    this.hasAlertsSchema =
      hasTable("alert_rules") &&
      hasTable("alert_instances") &&
      hasTable("incidents") &&
      hasTable("incident_timeline_notes");
    this.hasRevokedSessionsSchema = hasTable("revoked_sessions");
    this.hasAuthRateLimitsSchema = hasTable("auth_rate_limits");
    this.hasOrgOidcSchema = hasTable("org_oidc_providers");
    this.hasAgentSodSchema =
      hasColumn("agent_clients", "created_by_user_id") && hasColumn("change_proposals", "initiator_user_id");
    this.hasLocalDevCredentialsSchema = hasTable("local_dev_credentials");
    this.hasWorkerHeartbeatsSchema = hasTable("worker_heartbeats");
    this.hasAgentRunRecoverySchema = hasTable("agent_step_attempts");
    this.hasNotificationRecoveryV2Schema = hasColumn("notification_envelopes", "provider_message_id");
    this.hasBillingReconcileBackoffSchema = hasColumn("tenant_subscriptions", "reconcile_next_attempt_at");
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = fn();
      this.db.exec("COMMIT");
      return res;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  private appendAuditSync(ev: AuditEventAppendInput): void {
    const occurredAt = normalizeAuditTimestamp(ev.occurred_at);
    assertCanonicalAuditValue(ev.payload, "$.payload");
    let seq: number;
    let prevHash: string | null;

    if (this.hasV2Schema) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
           VALUES (?, ?, 0, NULL, ?)`
        )
        .run(ev.tenant_id, ev.aggregate_id, occurredAt);
      const head = this.db
        .prepare(`SELECT last_sequence, last_digest FROM evidence_heads WHERE tenant_id = ? AND aggregate_id = ?`)
        .get(ev.tenant_id, ev.aggregate_id) as { last_sequence: number; last_digest: string | null } | undefined;
      seq = head ? Number(head.last_sequence) + 1 : 1;
      prevHash = head?.last_digest ?? null;
    } else {
      const prev = this.db
        .prepare(
          `SELECT sequence, digest FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? ORDER BY sequence DESC LIMIT 1`
        )
        .get(ev.tenant_id, ev.aggregate_id) as { sequence: number; digest: string } | undefined;
      seq = prev ? Number(prev.sequence) + 1 : 1;
      prevHash = prev ? prev.digest : null;
    }

    if (this.hasEvidenceV2Schema) {
      const digest = hashAuditEventV2({
        tenantId: ev.tenant_id,
        aggregateId: ev.aggregate_id,
        eventId: ev.id,
        sequence: seq,
        eventType: ev.event_type,
        actorId: ev.actor_id,
        actorRole: ev.actor_role,
        payload: ev.payload,
        previousDigest: prevHash,
        occurredAt,
      });

      this.db
        .prepare(
          `INSERT INTO audit_events (
            id, tenant_id, aggregate_id, sequence, hash_version, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
          ) VALUES (?, ?, ?, ?, 'v2', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ev.id,
          ev.tenant_id,
          ev.aggregate_id,
          seq,
          ev.event_type,
          ev.actor_id,
          ev.actor_role,
          canonicalizeJson(ev.payload),
          prevHash,
          digest,
          occurredAt
        );

      if (this.hasV2Schema) {
        this.db
          .prepare(
            `UPDATE evidence_heads SET last_sequence = ?, last_digest = ?, last_hash_version = 'v2', updated_at = ? WHERE tenant_id = ? AND aggregate_id = ?`
          )
          .run(seq, digest, occurredAt, ev.tenant_id, ev.aggregate_id);
      }

      if (this.hasCheckpointOutboxSchema) {
        const checkpointId = randomUUID();
        const { opening, leafHash } = createCheckpointLeafCommitment({
          tenantId: ev.tenant_id,
          aggregateId: ev.aggregate_id,
          sequence: seq,
          eventDigest: digest,
          hashVersion: "v2",
          checkpointId,
        });
        this.db
          .prepare(
            `INSERT INTO checkpoint_outbox (
              id, tenant_id, aggregate_id, sequence, event_id, event_digest, hash_version,
              commitment_nonce, leaf_hash, status, coalesced_into_id, attempts,
              next_attempt_at, last_error, created_at, updated_at, dispatched_at, acknowledged_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'v2', ?, ?, 'PENDING', NULL, 0, ?, NULL, ?, ?, NULL, NULL)`
          )
          .run(
            checkpointId,
            ev.tenant_id,
            ev.aggregate_id,
            seq,
            ev.id,
            digest,
            opening.nonce,
            leafHash,
            occurredAt,
            occurredAt,
            occurredAt
          );
      }
      return;
    }

    const digest = hashAuditEvent(seq, ev.event_type, ev.payload, prevHash, occurredAt);

    this.db
      .prepare(
        `INSERT INTO audit_events (
          id, tenant_id, aggregate_id, sequence, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.id,
        ev.tenant_id,
        ev.aggregate_id,
        seq,
        ev.event_type,
        ev.actor_id,
        ev.actor_role,
        canonicalizeJson(ev.payload),
        prevHash,
        digest,
        occurredAt
      );

    if (this.hasV2Schema) {
      this.db
        .prepare(
          `UPDATE evidence_heads SET last_sequence = ?, last_digest = ?, updated_at = ? WHERE tenant_id = ? AND aggregate_id = ?`
        )
        .run(seq, digest, occurredAt, ev.tenant_id, ev.aggregate_id);
    }
  }

  async getSigningKeys(includeRetired = false, purpose?: SigningKeyPurpose): Promise<SigningKeyRow[]> {
    if (this.hasEvidenceV2Schema) {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (!includeRetired) {
        clauses.push(`status IN ('active', 'grace')`);
      }
      if (purpose) {
        clauses.push(`purpose = ?`);
        params.push(purpose);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
      const rows = this.db
        .prepare(
          `SELECT kid, public_key_pem, purpose, status, not_before, not_after, revoked_at, compromised_at, revocation_reason, created_at
           FROM signing_keys${where}`
        )
        .all(...params) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        kid: String(r.kid),
        public_key_pem: String(r.public_key_pem),
        purpose: (r.purpose ? String(r.purpose) : "approval") as SigningKeyPurpose,
        status: r.status as SigningKeyRow["status"],
        not_before: r.not_before ? String(r.not_before) : null,
        not_after: r.not_after ? String(r.not_after) : null,
        revoked_at: r.revoked_at ? String(r.revoked_at) : null,
        compromised_at: r.compromised_at ? String(r.compromised_at) : null,
        revocation_reason: r.revocation_reason ? String(r.revocation_reason) : null,
        created_at: String(r.created_at),
      }));
    }

    const sql = includeRetired
      ? `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys`
      : `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status IN ('active', 'grace')`;
    const rows = this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    const mapped: SigningKeyRow[] = rows.map((r) => ({
      kid: String(r.kid),
      public_key_pem: String(r.public_key_pem),
      purpose: "approval",
      status: r.status as SigningKeyRow["status"],
      not_before: null,
      not_after: r.not_after ? String(r.not_after) : null,
      revoked_at: null,
      compromised_at: null,
      revocation_reason: null,
      created_at: String(r.created_at),
    }));
    return purpose ? mapped.filter((k) => k.purpose === purpose) : mapped;
  }

  async upsertSigningKey(key: SigningKeyRow): Promise<void> {
    if (key.not_before && key.not_after && Date.parse(key.not_before) > Date.parse(key.not_after)) {
      throw new HandrailError("INVALID_REQUEST", "Signing key not_before cannot be after not_after");
    }
    if (key.compromised_at && key.status !== "revoked") {
      throw new HandrailError("INVALID_REQUEST", "Signing key compromised_at requires status 'revoked'");
    }
    if (this.hasEvidenceV2Schema) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO signing_keys (
            kid, public_key_pem, purpose, status, not_before, not_after, revoked_at, compromised_at, revocation_reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          key.kid,
          key.public_key_pem,
          key.purpose ?? "approval",
          key.status,
          key.not_before ?? null,
          key.not_after,
          key.revoked_at ?? null,
          key.compromised_at ?? null,
          key.revocation_reason ?? null,
          key.created_at
        );
      return;
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO signing_keys (kid, public_key_pem, status, not_after, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(key.kid, key.public_key_pem, key.status, key.not_after, key.created_at);
  }

  async revokeSigningKey(params: {
    kid: string;
    revokedAt: string;
    compromisedAt?: string | null;
    reason: string;
  }): Promise<boolean> {
    if (!this.hasEvidenceV2Schema) {
      throw new HandrailError(
        "INTERNAL_ERROR",
        "Signing key revocation requires migration 008_evidence_v2_and_key_lifecycle.sql"
      );
    }
    const revokedAt = normalizeAuditTimestamp(params.revokedAt);
    const compromisedAt = params.compromisedAt ? normalizeAuditTimestamp(params.compromisedAt) : null;
    const res = this.db
      .prepare(
        `UPDATE signing_keys
         SET status = 'revoked',
             revoked_at = COALESCE(revoked_at, ?),
             compromised_at = COALESCE(?, compromised_at),
             revocation_reason = ?
         WHERE kid = ?`
      )
      .run(revokedAt, compromisedAt, params.reason, params.kid);
    return Number(res.changes) > 0;
  }

  async getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM environments WHERE tenant_id = ? AND name = ?`)
      .get(tenantId, name) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      name: String(r.name),
      write_enabled: Number(r.write_enabled) === 1,
      kill_switch_state: Number(r.kill_switch_state) === 1,
      kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
      updated_at: String(r.updated_at),
    };
  }

  async getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM environments WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, environmentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      name: String(r.name),
      write_enabled: Number(r.write_enabled) === 1,
      kill_switch_state: Number(r.kill_switch_state) === 1,
      kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
      updated_at: String(r.updated_at),
    };
  }

  async setKillSwitchAtomic(params: {
    tenantId: string;
    environmentId: string;
    active: boolean;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<string[]> {
    return this.runInTx(() => {
      this.db
        .prepare(
          `UPDATE environments SET kill_switch_state = ?, kill_switch_reason = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`
        )
        .run(params.active ? 1 : 0, params.reason, params.nowIso, params.tenantId, params.environmentId);

      const cancelled: string[] = [];
      if (params.active) {
        const queued = this.db
          .prepare(
            `SELECT id, revision FROM change_proposals WHERE tenant_id = ? AND environment_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED') ORDER BY id ASC`
          )
          .all(params.tenantId, params.environmentId) as Array<{ id: string; revision: number }>;

        for (const p of queued) {
          this.db
            .prepare(
              `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'kill_switch_blocked', decision_source = 'policy', revision = revision + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND revision = ?`
            )
            .run(params.nowIso, p.id, params.tenantId, p.revision);

          if (this.hasV2Schema) {
            this.db
              .prepare(
                `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'kill_switch_activated'
                 WHERE tenant_id = ? AND proposal_id = ? AND delivery_state = 'pending'`
              )
              .run(params.tenantId, p.id);
          } else {
            this.db
              .prepare(
                `UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE tenant_id = ? AND proposal_id = ? AND delivery_state = 'pending'`
              )
              .run(params.tenantId, p.id);
          }

          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: p.id,
            event_type: "proposal.killed_before_apply",
            actor_id: params.actorId,
            actor_role: params.actorRole,
            payload: { reason: params.reason },
            occurred_at: params.nowIso,
          });
          cancelled.push(p.id);
        }
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.environmentId,
        event_type: params.active ? "environment.kill_switch_activated" : "environment.kill_switch_cleared",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { reason: params.reason, active: params.active },
        occurred_at: params.nowIso,
      });

      return cancelled;
    });
  }

  async getUserBySubject(tenantId: string, externalSubject: string): Promise<UserRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM users WHERE tenant_id = ? AND external_subject = ?`)
      .get(tenantId, externalSubject) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      external_subject: String(r.external_subject),
      role: String(r.role),
      status: r.status as "active" | "disabled",
      mfa_verified: Number(r.mfa_verified) === 1,
      password_hash: r.password_hash ? String(r.password_hash) : null,
      created_at: String(r.created_at),
    };
  }

  async getUserById(tenantId: string, userId: string): Promise<UserRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM users WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, userId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      external_subject: String(r.external_subject),
      role: String(r.role),
      status: r.status as "active" | "disabled",
      mfa_verified: Number(r.mfa_verified) === 1,
      password_hash: r.password_hash ? String(r.password_hash) : null,
      created_at: String(r.created_at),
    };
  }

  async findAgentByKeyId(keyId: string): Promise<AgentClientRow | null> {
    const r = this.db.prepare(`SELECT * FROM agent_clients WHERE key_id = ?`).get(keyId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: JSON.parse(String(r.scopes_json)) as string[],
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_at: String(r.created_at),
    };
  }

  async getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM agent_clients WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, agentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: JSON.parse(String(r.scopes_json)) as string[],
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: String(r.created_at),
    };
  }

  async listAgents(tenantId: string): Promise<AgentClientRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM agent_clients WHERE tenant_id = ? ORDER BY created_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: JSON.parse(String(r.scopes_json)) as string[],
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: String(r.created_at),
    }));
  }

  async revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean> {
    return this.runInTx(() => {
      const res = this.db
        .prepare(`UPDATE agent_clients SET revoked_at = ? WHERE tenant_id = ? AND id = ?`)
        .run(revokedAtIso, tenantId, agentId);
      if (this.hasV2Schema) {
        this.db
          .prepare(
            `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND root_agent_id = ?`
          )
          .run(revokedAtIso, tenantId, agentId);
      }
      return Number(res.changes) > 0;
    });
  }

  async listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM action_definitions WHERE tenant_id = ? AND enabled = 1`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      action_name: String(r.action_name),
      version: Number(r.version),
      definition: JSON.parse(String(r.definition_json)) as ActionDefinition,
      max_rows: Number(r.max_rows),
      enabled: Number(r.enabled) === 1,
      created_at: String(r.created_at),
    }));
  }

  async getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null> {
    const r = (
      version !== undefined
        ? this.db
            .prepare(`SELECT * FROM action_definitions WHERE tenant_id = ? AND action_name = ? AND version = ?`)
            .get(tenantId, actionName, version)
        : this.db
            .prepare(
              `SELECT * FROM action_definitions WHERE tenant_id = ? AND action_name = ? AND enabled = 1 ORDER BY version DESC LIMIT 1`
            )
            .get(tenantId, actionName)
    ) as Record<string, unknown> | undefined;

    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      action_name: String(r.action_name),
      version: Number(r.version),
      definition: JSON.parse(String(r.definition_json)) as ActionDefinition,
      max_rows: Number(r.max_rows),
      enabled: Number(r.enabled) === 1,
      created_at: String(r.created_at),
    };
  }

  async upsertActionDefinition(row: ActionDefinitionRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO action_definitions (
          id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.action_name,
        row.version,
        canonicalizeJson(row.definition),
        row.max_rows,
        row.enabled ? 1 : 0,
        row.created_at
      );
  }

  async getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null> {
    const r = this.db
      .prepare(
        `SELECT * FROM policy_versions WHERE tenant_id = ? AND environment_id = ? ORDER BY version DESC LIMIT 1`
      )
      .get(tenantId, environmentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      version: Number(r.version),
      digest: String(r.digest),
      rules: JSON.parse(String(r.rules_json)) as PolicyRuleSetV2,
      signature: String(r.signature),
      kid: String(r.kid),
      valid_until: String(r.valid_until),
      published_by: String(r.published_by),
      published_at: String(r.published_at),
    };
  }

  async listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM policy_versions WHERE tenant_id = ? AND environment_id = ? ORDER BY version DESC`)
      .all(tenantId, environmentId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      version: Number(r.version),
      digest: String(r.digest),
      rules: JSON.parse(String(r.rules_json)) as PolicyRuleSetV2,
      signature: String(r.signature),
      kid: String(r.kid),
      valid_until: String(r.valid_until),
      published_by: String(r.published_by),
      published_at: String(r.published_at),
    }));
  }

  async publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }> {
    return this.runInTx(() => {
      const p = params.policy;
      this.db
        .prepare(
          `INSERT INTO policy_versions (
            id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          p.id,
          p.tenant_id,
          p.environment_id,
          p.version,
          p.digest,
          canonicalizeJson(p.rules),
          p.signature,
          p.kid,
          p.valid_until,
          p.published_by,
          p.published_at
        );

      const open = this.db
        .prepare(
          `SELECT id, revision, policy_version FROM change_proposals
           WHERE tenant_id = ? AND environment_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED') AND policy_version < ?`
        )
        .all(p.tenant_id, p.environment_id, p.version) as Array<{ id: string; revision: number; policy_version: number }>;

      const invalidatedProposalIds: string[] = [];
      for (const prop of open) {
        this.db
          .prepare(
            `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'policy_drift', decision_source = 'policy', revision = revision + 1, updated_at = ?
             WHERE id = ? AND tenant_id = ? AND revision = ?`
          )
          .run(params.nowIso, prop.id, p.tenant_id, prop.revision);

        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: p.tenant_id,
          aggregate_id: prop.id,
          event_type: "proposal.invalidated_policy_drift",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: { old_policy_version: prop.policy_version, new_policy_version: p.version },
          occurred_at: params.nowIso,
        });
        invalidatedProposalIds.push(prop.id);
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: p.tenant_id,
        aggregate_id: p.environment_id,
        event_type: "policy.published",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { policy_id: p.id, version: p.version, digest: p.digest },
        occurred_at: params.nowIso,
      });

      return { invalidatedProposalIds };
    });
  }

  async findIdempotency(
    tenantId: string,
    agentId: string,
    actionScope: string,
    keyHash: string
  ): Promise<{ request_fingerprint: string; proposal_id: string } | null> {
    const r = this.db
      .prepare(
        `SELECT request_fingerprint, proposal_id FROM idempotency_records
         WHERE tenant_id = ? AND agent_id = ? AND action_scope = ? AND key_hash = ?`
      )
      .get(tenantId, agentId, actionScope, keyHash) as
      | { request_fingerprint: string; proposal_id: string }
      | undefined;
    return r ?? null;
  }

  async createProposalAtomic(input: CreateProposalAtomicInput): Promise<CreateProposalAtomicResult> {
    return this.runInTx(() => {
      const pr = input.proposal;
      const existing = this.db
        .prepare(
          `SELECT request_fingerprint, proposal_id FROM idempotency_records
           WHERE tenant_id = ? AND agent_id = ? AND action_scope = ? AND key_hash = ?`
        )
        .get(pr.tenant_id, pr.agent_id, input.actionScope, pr.idempotency_key_hash) as
        | { request_fingerprint: string; proposal_id: string }
        | undefined;
      if (existing) {
        return {
          created: false,
          existingProposalId: existing.proposal_id,
          existingFingerprint: existing.request_fingerprint,
        };
      }

      if (this.hasAgentSodSchema) {
        this.db
          .prepare(
            `INSERT INTO change_proposals (
              id, tenant_id, environment_id, agent_id, initiator_user_id, action_name, action_version,
              policy_version_id, policy_version, policy_digest, mode, status,
              terminal_reason, decision_source, reconciliation_required, reconciliation_attempts,
              parameters_json, request_digest, preview_digest, target_set_digest,
              idempotency_key_hash, reason, revision, expires_at, undo_expires_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            pr.id,
            pr.tenant_id,
            pr.environment_id,
            pr.agent_id,
            pr.initiator_user_id ?? null,
            pr.action_name,
            pr.action_version,
            pr.policy_version_id,
            pr.policy_version,
            pr.policy_digest,
            pr.mode,
            pr.status,
            pr.terminal_reason,
            pr.decision_source,
            pr.reconciliation_required ? 1 : 0,
            pr.reconciliation_attempts,
            canonicalizeJson(pr.parameters),
            pr.request_digest,
            pr.preview_digest,
            pr.target_set_digest,
            pr.idempotency_key_hash,
            pr.reason,
            pr.revision,
            pr.expires_at,
            pr.undo_expires_at,
            pr.created_at,
            pr.updated_at
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO change_proposals (
              id, tenant_id, environment_id, agent_id, action_name, action_version,
              policy_version_id, policy_version, policy_digest, mode, status,
              terminal_reason, decision_source, reconciliation_required, reconciliation_attempts,
              parameters_json, request_digest, preview_digest, target_set_digest,
              idempotency_key_hash, reason, revision, expires_at, undo_expires_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            pr.id,
            pr.tenant_id,
            pr.environment_id,
            pr.agent_id,
            pr.action_name,
            pr.action_version,
            pr.policy_version_id,
            pr.policy_version,
            pr.policy_digest,
            pr.mode,
            pr.status,
            pr.terminal_reason,
            pr.decision_source,
            pr.reconciliation_required ? 1 : 0,
            pr.reconciliation_attempts,
            canonicalizeJson(pr.parameters),
            pr.request_digest,
            pr.preview_digest,
            pr.target_set_digest,
            pr.idempotency_key_hash,
            pr.reason,
            pr.revision,
            pr.expires_at,
            pr.undo_expires_at,
            pr.created_at,
            pr.updated_at
          );
      }

      this.db
        .prepare(
          `INSERT INTO idempotency_records (id, tenant_id, agent_id, action_scope, key_hash, request_fingerprint, proposal_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.idempotencyId,
          pr.tenant_id,
          pr.agent_id,
          input.actionScope,
          pr.idempotency_key_hash,
          pr.request_digest,
          pr.id,
          pr.created_at
        );

      if (input.outboxTask) {
        const ob = input.outboxTask;
        if (this.hasV2Schema) {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, 0, NULL, 0, ?, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at);
        } else {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at);
        }
      }

      this.appendAuditSync(input.initialEvent);
      return { created: true };
    });
  }

  async getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM change_proposals WHERE id = ? AND tenant_id = ?`)
      .get(proposalId, tenantId) as Record<string, unknown> | undefined;
    return r ? mapProposalRow(r) : null;
  }

  async listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]> {
    const rows = (
      statusFilter
        ? this.db
            .prepare(`SELECT * FROM change_proposals WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC`)
            .all(tenantId, statusFilter)
        : this.db
            .prepare(`SELECT * FROM change_proposals WHERE tenant_id = ? ORDER BY created_at DESC`)
            .all(tenantId)
    ) as Array<Record<string, unknown>>;
    return rows.map(mapProposalRow);
  }

  async getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM proposal_row_snapshots WHERE tenant_id = ? AND proposal_id = ?`)
      .get(tenantId, proposalId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      row_count: Number(r.row_count),
      pk_set_digest: String(r.pk_set_digest),
      redacted_diff: JSON.parse(String(r.redacted_diff_json)),
      created_at: String(r.created_at),
    };
  }

  async getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null> {
    const all = await this.listApprovals(tenantId, proposalId);
    return all[0] ?? null;
  }

  async listApprovals(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM approval_decisions WHERE tenant_id = ? AND proposal_id = ? ORDER BY created_at DESC`
      )
      .all(tenantId, proposalId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      decision: r.decision as "approved" | "rejected",
      reviewer_id: String(r.reviewer_id),
      exact_preview_digest: String(r.exact_preview_digest),
      policy_version: Number(r.policy_version),
      artifact_json: r.artifact_json ? (JSON.parse(String(r.artifact_json)) as Record<string, unknown>) : null,
      reason: String(r.reason),
      consumed_at: r.consumed_at ? String(r.consumed_at) : null,
      expires_at: String(r.expires_at),
      created_at: String(r.created_at),
    }));
  }

  async transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean> {
    try {
      return this.runInTx(() => {
        const sets: string[] = ["status = ?", "revision = revision + 1", "updated_at = ?"];
        const params: SQLInputValue[] = [input.nextStatus, input.updatedAt];

      if (input.terminalReason !== undefined) {
        sets.push("terminal_reason = ?");
        params.push(input.terminalReason);
      }
      if (input.decisionSource !== undefined) {
        sets.push("decision_source = ?");
        params.push(input.decisionSource);
      }
      if (input.reconciliationRequired !== undefined) {
        sets.push("reconciliation_required = ?");
        params.push(input.reconciliationRequired ? 1 : 0);
      }
      if (input.reconciliationAttempts !== undefined) {
        sets.push("reconciliation_attempts = ?");
        params.push(input.reconciliationAttempts);
      }
      if (input.operatorInterventionRequired !== undefined && this.hasRecoverySchema) {
        sets.push("operator_intervention_required = ?");
        params.push(input.operatorInterventionRequired ? 1 : 0);
      }
      if (input.previewDigest !== undefined) {
        sets.push("preview_digest = ?");
        params.push(input.previewDigest);
      }
      if (input.targetSetDigest !== undefined) {
        sets.push("target_set_digest = ?");
        params.push(input.targetSetDigest);
      }
      if (input.undoExpiresAt !== undefined) {
        sets.push("undo_expires_at = ?");
        params.push(input.undoExpiresAt);
      }

      const sql = `UPDATE change_proposals SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ? AND revision = ?`;
      const res = this.db.prepare(sql).run(...params, input.proposalId, input.tenantId, input.expectedRevision);
      if (Number(res.changes) !== 1) return false;

      if (input.snapshot) {
        const s = input.snapshot;
        this.db
          .prepare(
            `INSERT OR REPLACE INTO proposal_row_snapshots (
              id, tenant_id, proposal_id, row_count, pk_set_digest, redacted_diff_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            s.id,
            s.tenant_id,
            s.proposal_id,
            s.row_count,
            s.pk_set_digest,
            canonicalizeJson(s.redacted_diff),
            s.created_at
          );
      }

      if (input.approval) {
        const a = input.approval;
        this.db
          .prepare(
            `INSERT INTO approval_decisions (
              id, tenant_id, proposal_id, decision, reviewer_id, exact_preview_digest, policy_version, artifact_json, reason, consumed_at, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            a.id,
            a.tenant_id,
            a.proposal_id,
            a.decision,
            a.reviewer_id,
            a.exact_preview_digest,
            a.policy_version,
            a.artifact_json ? canonicalizeJson(a.artifact_json) : null,
            a.reason,
            a.consumed_at,
            a.expires_at,
            a.created_at
          );
      }

      if (input.consumeApprovalProposalId) {
        const idsToConsume =
          input.consumeApprovalIds && input.consumeApprovalIds.length > 0
            ? input.consumeApprovalIds
            : input.consumeApprovalId
              ? [input.consumeApprovalId]
              : null;
        const consumed = idsToConsume
          ? this.db
              .prepare(
                `UPDATE approval_decisions
                 SET consumed_at = ?
                 WHERE tenant_id = ?
                   AND proposal_id = ?
                   AND id IN (${idsToConsume.map(() => "?").join(", ")})
                   AND decision = 'approved'
                   AND consumed_at IS NULL
                   AND expires_at > ?`
              )
              .run(input.updatedAt, input.tenantId, input.consumeApprovalProposalId, ...idsToConsume, input.updatedAt)
          : this.db
              .prepare(
                `UPDATE approval_decisions
                 SET consumed_at = ?
                 WHERE tenant_id = ?
                   AND proposal_id = ?
                   AND decision = 'approved'
                   AND consumed_at IS NULL
                   AND expires_at > ?`
              )
              .run(input.updatedAt, input.tenantId, input.consumeApprovalProposalId, input.updatedAt);
        const expectedCount = idsToConsume ? idsToConsume.length : 1;
        if (Number(consumed.changes) !== expectedCount) {
          throw SqliteControlPlaneStore.ROLLBACK_SENTINEL;
        }
      }

      if (input.execution) {
        const ex = input.execution;
        this.db
          .prepare(
            `INSERT INTO execution_records (
              id, tenant_id, proposal_id, lease_id, epoch, status, receipt_id, affected_row_count, effect_digest, error_code, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            ex.id,
            ex.tenant_id,
            ex.proposal_id,
            ex.lease_id,
            ex.epoch,
            ex.status,
            ex.receipt_id,
            ex.affected_row_count,
            ex.effect_digest,
            ex.error_code,
            ex.created_at
          );
      }

      if (input.compensation) {
        const cm = input.compensation;
        this.db
          .prepare(
            `INSERT INTO compensation_records (
              id, tenant_id, proposal_id, status, changed_columns_json, undo_digest, blocked_reason, actor_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            cm.id,
            cm.tenant_id,
            cm.proposal_id,
            cm.status,
            canonicalizeJson(cm.changed_columns),
            cm.undo_digest,
            cm.blocked_reason,
            cm.actor_id,
            cm.created_at
          );
      }

      if (input.attemptUpdate && this.hasV2Schema) {
        const au = input.attemptUpdate;
        if (this.hasRecoverySchema) {
          this.db
            .prepare(
              `UPDATE execution_attempts
               SET status = ?, verification_status = ?, target_receipt_digest = COALESCE(?, target_receipt_digest),
                   error_code = ?, stage = COALESCE(?, stage), finished_at = ?
               WHERE tenant_id = ? AND lease_id = ?`
            )
            .run(
              au.status,
              au.verificationStatus,
              au.targetReceiptDigest ?? null,
              au.errorCode ?? null,
              au.stage ?? "terminal",
              au.finishedAt ?? input.updatedAt,
              input.tenantId,
              au.leaseId
            );
        } else {
          this.db
            .prepare(
              `UPDATE execution_attempts
               SET status = ?, verification_status = ?, target_receipt_digest = COALESCE(?, target_receipt_digest),
                   error_code = ?, finished_at = ?
               WHERE tenant_id = ? AND lease_id = ?`
            )
            .run(
              au.status,
              au.verificationStatus,
              au.targetReceiptDigest ?? null,
              au.errorCode ?? null,
              au.finishedAt ?? input.updatedAt,
              input.tenantId,
              au.leaseId
            );
        }
      }

      if (input.completeLeaseId) {
        if (this.hasRecoverySchema) {
          this.db
            .prepare(
              `UPDATE outbox_events
               SET delivery_state = 'completed', recovery_disposition = 'terminal', last_recovery_at = ?
               WHERE tenant_id = ? AND lease_id = ?`
            )
            .run(input.updatedAt, input.tenantId, input.completeLeaseId);
        } else {
          this.db
            .prepare(`UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = ? AND lease_id = ?`)
            .run(input.tenantId, input.completeLeaseId);
        }
      }

      if (input.supersedePendingReconcile) {
        if (this.hasRecoverySchema) {
          this.db
            .prepare(
              `UPDATE outbox_events
               SET delivery_state = 'completed',
                   dead_letter_reason = 'superseded_by_receipt',
                   recovery_disposition = 'terminal',
                   last_recovery_at = ?
               WHERE tenant_id = ?
                 AND proposal_id = ?
                 AND task_type = 'RECONCILE'
                 AND delivery_state = 'pending'`
            )
            .run(input.updatedAt, input.tenantId, input.proposalId);
        } else {
          this.db
            .prepare(
              `UPDATE outbox_events
               SET delivery_state = 'completed'
               WHERE tenant_id = ?
                 AND proposal_id = ?
                 AND task_type = 'RECONCILE'
                 AND delivery_state = 'pending'`
            )
            .run(input.tenantId, input.proposalId);
        }
      }

      if (input.completionIdempotency && this.hasRecoverySchema) {
        const ci = input.completionIdempotency;
        this.db
          .prepare(
            `INSERT INTO edge_completion_idempotency (
              tenant_id, outbox_id, lease_id, lease_epoch, proposal_id, task_type,
              completion_digest, response_json, accepted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            ci.tenant_id,
            ci.outbox_id,
            ci.lease_id,
            ci.lease_epoch,
            ci.proposal_id,
            ci.task_type,
            ci.completion_digest,
            canonicalizeJson(ci.response),
            ci.accepted_at
          );
      }

      if (input.outboxTask) {
        const ob = input.outboxTask;
        if (this.hasV2Schema) {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, 0, NULL, 0, ?, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at);
        } else {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at);
        }
      }

      this.appendAuditSync(input.event);
      return true;
      });
    } catch (err) {
      if (err === SqliteControlPlaneStore.ROLLBACK_SENTINEL) return false;
      throw err;
    }
  }

  async getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]> {
    const rows = (
      aggregateId
        ? this.db
            .prepare(`SELECT * FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? ORDER BY sequence ASC`)
            .all(tenantId, aggregateId)
        : this.db
            .prepare(`SELECT * FROM audit_events WHERE tenant_id = ? ORDER BY occurred_at ASC, sequence ASC`)
            .all(tenantId)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      hash_version: (r.hash_version === "v2" ? "v2" : "v1") as AuditEventHashVersion,
      event_type: String(r.event_type),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      prev_hash: r.prev_hash ? String(r.prev_hash) : null,
      digest: String(r.digest),
      occurred_at: String(r.occurred_at),
    }));
  }

  async getAuditEventsPage(
    tenantId: string,
    aggregateId: string,
    cursor = 0,
    limit = 100
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?`
      )
      .all(tenantId, aggregateId, cursor, safeLimit + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    const events = slice.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      hash_version: (r.hash_version === "v2" ? "v2" : "v1") as AuditEventHashVersion,
      event_type: String(r.event_type),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      prev_hash: r.prev_hash ? String(r.prev_hash) : null,
      digest: String(r.digest),
      occurred_at: String(r.occurred_at),
    }));
    const nextCursor = hasMore && events.length > 0 ? events[events.length - 1].sequence : null;
    return { events, nextCursor };
  }

  async getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]> {
    return this.getAuditEvents(tenantId);
  }

  async consumeRateLimit(params: {
    tenantId: string;
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision> {
    if (!this.hasV2Schema) {
      return { allowed: true, remaining: params.capacity, retryAfterMs: 0 };
    }
    const cost = params.cost ?? 1;
    const nowIso = new Date(params.nowMs).toISOString();
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO rate_limit_buckets (bucket_key, tenant_id, tokens, last_refill_ms, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(params.bucketKey, params.tenantId, params.capacity, params.nowMs, nowIso);
      const row = this.db
        .prepare(`SELECT tokens, last_refill_ms FROM rate_limit_buckets WHERE bucket_key = ?`)
        .get(params.bucketKey) as { tokens: number; last_refill_ms: number };
      const elapsedSec = Math.max(0, (params.nowMs - Number(row.last_refill_ms)) / 1000);
      const refilled = Math.min(params.capacity, Number(row.tokens) + elapsedSec * params.refillPerSecond);
      if (refilled >= cost) {
        const remaining = refilled - cost;
        this.db
          .prepare(`UPDATE rate_limit_buckets SET tokens = ?, last_refill_ms = ?, updated_at = ? WHERE bucket_key = ?`)
          .run(remaining, params.nowMs, nowIso, params.bucketKey);
        return { allowed: true, remaining, retryAfterMs: 0 };
      }
      const deficit = cost - refilled;
      const retryAfterMs =
        params.refillPerSecond > 0 ? Math.max(100, Math.ceil((deficit / params.refillPerSecond) * 1000)) : 1000;
      this.db
        .prepare(`UPDATE rate_limit_buckets SET tokens = ?, last_refill_ms = ?, updated_at = ? WHERE bucket_key = ?`)
        .run(refilled, params.nowMs, nowIso, params.bucketKey);
      return { allowed: false, remaining: refilled, retryAfterMs };
    });
  }

  async getTenantQuota(tenantId: string): Promise<TenantQuotaRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db
      .prepare(`SELECT * FROM tenant_quotas WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      tenant_id: String(r.tenant_id),
      max_inflight_proposals: Number(r.max_inflight_proposals),
      max_pending_outbox: Number(r.max_pending_outbox),
      max_concurrent_runs: Number(r.max_concurrent_runs),
      max_rpm: Number(r.max_rpm),
      max_burst: Number(r.max_burst),
      max_daily_ai_cost_micros: Number(r.max_daily_ai_cost_micros),
      updated_at: String(r.updated_at),
    };
  }

  async upsertTenantQuota(row: TenantQuotaRow): Promise<void> {
    if (!this.hasV2Schema) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tenant_quotas (
          tenant_id, max_inflight_proposals, max_pending_outbox, max_concurrent_runs,
          max_rpm, max_burst, max_daily_ai_cost_micros, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.tenant_id,
        row.max_inflight_proposals,
        row.max_pending_outbox,
        row.max_concurrent_runs,
        row.max_rpm,
        row.max_burst,
        row.max_daily_ai_cost_micros,
        row.updated_at
      );
  }

  async countTenantActiveWork(tenantId: string): Promise<{
    inflightProposals: number;
    pendingOutbox: number;
    activeRuns: number;
  }> {
    const p = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM change_proposals WHERE tenant_id = ? AND status IN ('PROPOSED', 'PENDING_REVIEW', 'APPROVED', 'APPLYING', 'UNDO_PENDING')`
      )
      .get(tenantId) as { cnt: number };
    const o = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? AND delivery_state IN ('pending', 'leased')`)
      .get(tenantId) as { cnt: number };
    const r = this.hasV2Schema
      ? (this.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM agent_runs WHERE tenant_id = ? AND status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling')`
          )
          .get(tenantId) as { cnt: number })
      : { cnt: 0 };
    return {
      inflightProposals: Number(p?.cnt ?? 0),
      pendingOutbox: Number(o?.cnt ?? 0),
      activeRuns: Number(r?.cnt ?? 0),
    };
  }

  async claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    edgeId?: string;
    shadowOnly?: boolean;
    leaseId: string;
    leaseToken?: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null> {
    const leaseToken = params.leaseToken ?? randomBytes(16).toString("base64url");
    const allowWriteTasks = params.shadowOnly ? 0 : 1;
    return this.runInTx(() => {
      const orderClause = this.hasV2Schema ? "o.priority DESC, o.created_at ASC" : "o.created_at ASC";
      const candidate = this.db
        .prepare(
          `SELECT o.* FROM outbox_events o
           JOIN environments e ON e.id = o.environment_id AND e.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.environment_id = ? AND o.delivery_state = 'pending' AND o.next_attempt_at <= ?
             AND e.kill_switch_state = 0
             AND ((e.write_enabled = 1 AND ? = 1) OR o.task_type = 'PREVIEW')
           ORDER BY ${orderClause} LIMIT 1`
        )
        .get(params.tenantId, params.environmentId, params.nowIso, allowWriteTasks) as Record<string, unknown> | undefined;
      if (!candidate) return null;

      const outboxId = String(candidate.id);
      const nextEpoch = Number(candidate.epoch) + 1;
      if (this.hasV2Schema) {
        this.db
          .prepare(
            `UPDATE outbox_events SET delivery_state = 'leased', lease_id = ?, lease_token = ?, epoch = ?, lease_expires_at = ?, attempts = attempts + 1
             WHERE id = ? AND tenant_id = ? AND delivery_state = 'pending'`
          )
          .run(params.leaseId, leaseToken, nextEpoch, params.leaseExpiresAtIso, outboxId, params.tenantId);
      } else {
        this.db
          .prepare(
            `UPDATE outbox_events SET delivery_state = 'leased', lease_id = ?, epoch = ?, lease_expires_at = ?, attempts = attempts + 1
             WHERE id = ? AND tenant_id = ? AND delivery_state = 'pending'`
          )
          .run(params.leaseId, nextEpoch, params.leaseExpiresAtIso, outboxId, params.tenantId);
      }

      const propRow = this.db
        .prepare(`SELECT * FROM change_proposals WHERE id = ? AND tenant_id = ?`)
        .get(String(candidate.proposal_id), params.tenantId) as Record<string, unknown> | undefined;
      if (!propRow) return null;

      const proposal = mapProposalRow(propRow);
      const approvalRow = this.db
        .prepare(
          `SELECT * FROM approval_decisions WHERE tenant_id = ? AND proposal_id = ? AND decision = 'approved' ORDER BY created_at DESC LIMIT 1`
        )
        .get(params.tenantId, proposal.id) as Record<string, unknown> | undefined;

      const approval: ApprovalDecisionRow | null = approvalRow
        ? {
            id: String(approvalRow.id),
            tenant_id: String(approvalRow.tenant_id),
            proposal_id: String(approvalRow.proposal_id),
            decision: "approved",
            reviewer_id: String(approvalRow.reviewer_id),
            exact_preview_digest: String(approvalRow.exact_preview_digest),
            policy_version: Number(approvalRow.policy_version),
            artifact_json: approvalRow.artifact_json
              ? (JSON.parse(String(approvalRow.artifact_json)) as Record<string, unknown>)
              : null,
            reason: String(approvalRow.reason),
            consumed_at: approvalRow.consumed_at ? String(approvalRow.consumed_at) : null,
            expires_at: String(approvalRow.expires_at),
            created_at: String(approvalRow.created_at),
          }
        : null;

      if (this.hasV2Schema) {
        this.db
          .prepare(
            `INSERT INTO execution_attempts (
              id, tenant_id, proposal_id, outbox_id, edge_id, lease_id, lease_token, lease_epoch,
              status, verification_status, target_receipt_digest, error_code, started_at, finished_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'leased', 'attempted', NULL, NULL, ?, NULL)`
          )
          .run(
            randomUUID(),
            params.tenantId,
            proposal.id,
            outboxId,
            params.edgeId ?? "edge-unknown",
            params.leaseId,
            leaseToken,
            nextEpoch,
            params.nowIso
          );
      }

      const outbox: OutboxEventRow = {
        id: outboxId,
        tenant_id: String(candidate.tenant_id),
        environment_id: String(candidate.environment_id),
        proposal_id: String(candidate.proposal_id),
        task_type: candidate.task_type as EdgeTaskType,
        delivery_state: "leased",
        lease_id: params.leaseId,
        lease_token: leaseToken,
        epoch: nextEpoch,
        lease_expires_at: params.leaseExpiresAtIso,
        attempts: Number(candidate.attempts) + 1,
        next_attempt_at: String(candidate.next_attempt_at),
        priority: candidate.priority !== undefined ? Number(candidate.priority) : 0,
        created_at: String(candidate.created_at),
      };

      return { outbox, proposal, approval };
    });
  }

  async getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND lease_id = ?`)
      .get(tenantId, leaseId) as Record<string, unknown> | undefined;
    return r ? mapOutboxRow(r) : null;
  }

  async getExecutionAttemptByLease(tenantId: string, leaseId: string): Promise<ExecutionAttemptRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db
      .prepare(`SELECT * FROM execution_attempts WHERE tenant_id = ? AND lease_id = ? LIMIT 1`)
      .get(tenantId, leaseId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      outbox_id: String(r.outbox_id),
      edge_id: String(r.edge_id),
      lease_id: String(r.lease_id),
      lease_token: String(r.lease_token),
      lease_epoch: Number(r.lease_epoch),
      status: r.status as ExecutionAttemptRow["status"],
      verification_status: r.verification_status as ExecutionAttemptRow["verification_status"],
      target_receipt_digest: r.target_receipt_digest ? String(r.target_receipt_digest) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      ...(r.stage !== undefined ? { stage: r.stage ? String(r.stage) : null } : {}),
      ...(r.last_heartbeat_at !== undefined ? { last_heartbeat_at: r.last_heartbeat_at ? String(r.last_heartbeat_at) : null } : {}),
      started_at: String(r.started_at),
      finished_at: r.finished_at ? String(r.finished_at) : null,
    };
  }

  async getEdgeCompletionIdempotency(
    tenantId: string,
    outboxId: string,
    leaseEpoch: number
  ): Promise<EdgeCompletionIdempotencyRow | null> {
    if (!this.hasRecoverySchema) return null;
    const r = this.db
      .prepare(
        `SELECT * FROM edge_completion_idempotency
         WHERE tenant_id = ? AND outbox_id = ? AND lease_epoch = ?`
      )
      .get(tenantId, outboxId, leaseEpoch) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      tenant_id: String(r.tenant_id),
      outbox_id: String(r.outbox_id),
      lease_id: String(r.lease_id),
      lease_epoch: Number(r.lease_epoch),
      proposal_id: String(r.proposal_id),
      task_type: r.task_type as EdgeTaskType,
      completion_digest: String(r.completion_digest),
      response: JSON.parse(String(r.response_json)) as Record<string, unknown>,
      accepted_at: String(r.accepted_at),
    };
  }

  async saveEdgeCompletionIdempotency(
    row: EdgeCompletionIdempotencyRow
  ): Promise<{ inserted: boolean; existing?: EdgeCompletionIdempotencyRow }> {
    if (!this.hasRecoverySchema) return { inserted: true };
    return this.runInTx(() => {
      const existing = this.db
        .prepare(
          `SELECT * FROM edge_completion_idempotency
           WHERE tenant_id = ? AND outbox_id = ? AND lease_epoch = ?`
        )
        .get(row.tenant_id, row.outbox_id, row.lease_epoch) as Record<string, unknown> | undefined;
      if (existing) {
        return {
          inserted: false,
          existing: {
            tenant_id: String(existing.tenant_id),
            outbox_id: String(existing.outbox_id),
            lease_id: String(existing.lease_id),
            lease_epoch: Number(existing.lease_epoch),
            proposal_id: String(existing.proposal_id),
            task_type: existing.task_type as EdgeTaskType,
            completion_digest: String(existing.completion_digest),
            response: JSON.parse(String(existing.response_json)) as Record<string, unknown>,
            accepted_at: String(existing.accepted_at),
          },
        };
      }
      this.db
        .prepare(
          `INSERT INTO edge_completion_idempotency (
            tenant_id, outbox_id, lease_id, lease_epoch, proposal_id, task_type,
            completion_digest, response_json, accepted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.tenant_id,
          row.outbox_id,
          row.lease_id,
          row.lease_epoch,
          row.proposal_id,
          row.task_type,
          row.completion_digest,
          canonicalizeJson(row.response),
          row.accepted_at
        );
      return { inserted: true };
    });
  }

  async heartbeatOutboxLease(params: {
    tenantId: string;
    leaseId: string;
    leaseToken: string;
    epoch: number;
    stage: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ ok: boolean; reason?: string; leaseExpiresAt?: string }> {
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND lease_id = ?`)
        .get(params.tenantId, params.leaseId) as Record<string, unknown> | undefined;
      if (!row) return { ok: false, reason: "unknown_lease" };
      if (row.delivery_state !== "leased") return { ok: false, reason: "lease_not_active" };
      if (row.lease_token && String(row.lease_token) !== params.leaseToken) {
        return { ok: false, reason: "lease_token_mismatch" };
      }
      if (Number(row.epoch) !== params.epoch) return { ok: false, reason: "stale_epoch" };
      if (row.lease_expires_at && String(row.lease_expires_at) <= params.nowIso) {
        return { ok: false, reason: "lease_expired" };
      }

      this.db
        .prepare(`UPDATE outbox_events SET lease_expires_at = ? WHERE tenant_id = ? AND id = ?`)
        .run(params.leaseExpiresAtIso, params.tenantId, String(row.id));

      if (this.hasV2Schema) {
        if (this.hasRecoverySchema) {
          this.db
            .prepare(
              `UPDATE execution_attempts
               SET status = CASE WHEN status = 'leased' THEN 'acked' ELSE status END,
                   stage = ?,
                   last_heartbeat_at = ?
               WHERE tenant_id = ? AND lease_id = ?`
            )
            .run(params.stage, params.nowIso, params.tenantId, params.leaseId);
        } else {
          this.db
            .prepare(
              `UPDATE execution_attempts SET status = 'acked' WHERE tenant_id = ? AND lease_id = ? AND status = 'leased'`
            )
            .run(params.tenantId, params.leaseId);
        }
      }
      return { ok: true, leaseExpiresAt: params.leaseExpiresAtIso };
    });
  }

  async listDeadLetterOutbox(tenantId: string, limit = 100): Promise<OutboxEventRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM outbox_events WHERE tenant_id = ? AND delivery_state = 'dead_letter' ORDER BY created_at DESC LIMIT ?`
      )
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(mapOutboxRow);
  }

  async replayDeadLetterOutbox(params: {
    tenantId: string;
    outboxId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OutboxEventRow | null> {
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.outboxId) as Record<string, unknown> | undefined;
      if (!row || row.delivery_state !== "dead_letter") return null;

      if (this.hasV2Schema) {
        const already = this.db
          .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND replayed_from_id = ? LIMIT 1`)
          .get(params.tenantId, params.outboxId) as Record<string, unknown> | undefined;
        if (already) return mapOutboxRow(already);
      }

      const replayId = randomUUID();
      if (this.hasV2Schema) {
        this.db
          .prepare(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
              epoch, lease_expires_at, attempts, next_attempt_at, priority, replayed_from_id, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, NULL, 0, ?, ?, ?, ?)`
          )
          .run(
            replayId,
            params.tenantId,
            String(row.environment_id),
            String(row.proposal_id),
            String(row.task_type),
            Number(row.epoch),
            params.nowIso,
            Number(row.priority ?? 0) + 1,
            params.outboxId,
            params.nowIso
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL, 0, ?, ?)`
          )
          .run(
            replayId,
            params.tenantId,
            String(row.environment_id),
            String(row.proposal_id),
            String(row.task_type),
            Number(row.epoch),
            params.nowIso,
            params.nowIso
          );
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: String(row.proposal_id),
        event_type: "outbox.dead_letter_replayed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { source_outbox_id: params.outboxId, replay_outbox_id: replayId, reason: params.reason },
        occurred_at: params.nowIso,
      });

      const created = this.db
        .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, replayId) as Record<string, unknown>;
      return mapOutboxRow(created);
    });
  }

  async updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'connected')`
      )
      .run(params.edgeId, params.tenantId, params.environmentId, params.edgeId, params.bundleVersion, params.nowIso);
  }

  async insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO webhook_subscriptions (id, tenant_id, url, secret_hash, enabled, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`
      )
      .run(params.id, params.tenantId, params.url, params.secretHash, params.nowIso);
  }

  async sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
    maxReconciliationAttempts?: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[]; operatorRequiredIds?: string[] }> {
    const maxReconcileAttempts = Math.max(1, params.maxReconciliationAttempts ?? 5);
    return this.runInTx(() => {
      const expiredIds: string[] = [];
      const reconciliationIds: string[] = [];
      const operatorRequiredIds: string[] = [];

      const expRows = this.db
        .prepare(
          `SELECT id, revision FROM change_proposals WHERE tenant_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED') AND expires_at <= ?`
        )
        .all(params.tenantId, params.nowIso) as Array<{ id: string; revision: number }>;

      for (const row of expRows) {
        this.db
          .prepare(
            `UPDATE change_proposals SET status = 'EXPIRED', revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND revision = ?`
          )
          .run(params.nowIso, row.id, params.tenantId, row.revision);

        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: row.id,
          event_type: "proposal.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: params.nowIso },
          occurred_at: params.nowIso,
        });
        expiredIds.push(row.id);
      }

      const staleLeases = this.db
        .prepare(
          `SELECT o.id AS outbox_id, o.proposal_id, o.task_type, o.lease_id, o.epoch, o.attempts,
                  p.environment_id, p.revision, p.status, p.reconciliation_attempts, p.expires_at
           FROM outbox_events o
           JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.delivery_state = 'leased' AND o.lease_expires_at <= ?`
        )
        .all(params.tenantId, params.nowIso) as Array<{
        outbox_id: string;
        proposal_id: string;
        task_type: string;
        lease_id: string | null;
        epoch: number;
        attempts: number;
        environment_id: string;
        revision: number;
        status: string;
        reconciliation_attempts: number;
        expires_at: string;
      }>;

      for (const sl of staleLeases) {
        const isTerminalProposal =
          sl.status === "APPLIED" ||
          sl.status === "UNDONE" ||
          sl.status === "UNDO_BLOCKED" ||
          sl.status === "FAILED" ||
          sl.status === "STALE" ||
          sl.status === "REJECTED" ||
          sl.status === "EXPIRED";

        const deadReason = isTerminalProposal ? "proposal_terminal" : "lease_expired";
        const disposition = isTerminalProposal
          ? "terminal"
          : sl.task_type === "PREVIEW"
          ? "resume_safe"
          : "receipt_lookup_required";

        if (this.hasV2Schema) {
          if (this.hasRecoverySchema) {
            this.db
              .prepare(
                `UPDATE outbox_events
                 SET delivery_state = 'dead_letter',
                     dead_letter_reason = ?,
                     recovery_disposition = ?,
                     last_recovery_at = ?
                 WHERE id = ? AND tenant_id = ?`
              )
              .run(deadReason, disposition, params.nowIso, sl.outbox_id, params.tenantId);
          } else {
            this.db
              .prepare(
                `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = ? WHERE id = ? AND tenant_id = ?`
              )
              .run(deadReason, sl.outbox_id, params.tenantId);
          }
          if (sl.lease_id) {
            this.db
              .prepare(
                `UPDATE execution_attempts SET status = 'reconciliation_required', verification_status = 'reconciliation_required', finished_at = ?
                 WHERE tenant_id = ? AND lease_id = ? AND finished_at IS NULL`
              )
              .run(params.nowIso, params.tenantId, sl.lease_id);
          }
        } else {
          this.db
            .prepare(`UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE id = ? AND tenant_id = ?`)
            .run(sl.outbox_id, params.tenantId);
        }

        if (isTerminalProposal) {
          continue;
        }

        // Safe read-only PREVIEW requeue (bounded to 3 attempts, deduplicated)
        if (sl.task_type === "PREVIEW" && sl.status === "PROPOSED" && sl.expires_at > params.nowIso && Number(sl.attempts) < 3) {
          const existingPreview = this.db
            .prepare(
              `SELECT id FROM outbox_events
               WHERE tenant_id = ? AND proposal_id = ? AND task_type = 'PREVIEW' AND delivery_state IN ('pending', 'leased')
               LIMIT 1`
            )
            .get(params.tenantId, sl.proposal_id) as { id?: string } | undefined;
          if (!existingPreview?.id) {
            const retryAt = new Date(new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs).toISOString();
            if (this.hasRecoverySchema) {
              this.db
                .prepare(
                  `INSERT INTO outbox_events (
                    id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
                    epoch, lease_expires_at, attempts, next_attempt_at, priority, recovery_disposition, last_recovery_at, created_at
                  ) VALUES (?, ?, ?, ?, 'PREVIEW', 'pending', NULL, NULL, ?, NULL, ?, ?, 0, 'resume_safe', ?, ?)`
                )
                .run(
                  randomUUID(),
                  params.tenantId,
                  sl.environment_id,
                  sl.proposal_id,
                  sl.epoch,
                  Number(sl.attempts),
                  retryAt,
                  params.nowIso,
                  params.nowIso
                );
            } else {
              this.db
                .prepare(
                  `INSERT INTO outbox_events (
                    id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
                  ) VALUES (?, ?, ?, ?, 'PREVIEW', 'pending', NULL, ?, NULL, ?, ?, ?)`
                )
                .run(
                  randomUUID(),
                  params.tenantId,
                  sl.environment_id,
                  sl.proposal_id,
                  sl.epoch,
                  Number(sl.attempts),
                  retryAt,
                  params.nowIso
                );
            }
          }
          continue;
        }

        // Mutating APPLY / UNDO / RECONCILE: NEVER blindly requeue APPLY or UNDO.
        // Deduplicate pending RECONCILE tasks and bound reconciliation attempts.
        if (sl.status === "APPLYING" || sl.status === "UNDO_PENDING") {
          const existingReconcile = this.db
            .prepare(
              `SELECT id FROM outbox_events
               WHERE tenant_id = ? AND proposal_id = ? AND task_type = 'RECONCILE' AND delivery_state IN ('pending', 'leased')
               LIMIT 1`
            )
            .get(params.tenantId, sl.proposal_id) as { id?: string } | undefined;
          if (existingReconcile?.id) {
            continue;
          }

          const nextAttempts = Number(sl.reconciliation_attempts) + 1;
          if (nextAttempts > maxReconcileAttempts) {
            if (this.hasRecoverySchema) {
              this.db
                .prepare(
                  `UPDATE change_proposals
                   SET reconciliation_required = 1, operator_intervention_required = 1, revision = revision + 1, updated_at = ?
                   WHERE id = ? AND tenant_id = ? AND revision = ?`
                )
                .run(params.nowIso, sl.proposal_id, params.tenantId, sl.revision);
              this.db
                .prepare(
                  `UPDATE outbox_events SET recovery_disposition = 'operator_required', last_recovery_at = ? WHERE id = ? AND tenant_id = ?`
                )
                .run(params.nowIso, sl.outbox_id, params.tenantId);
            } else {
              this.db
                .prepare(
                  `UPDATE change_proposals
                   SET reconciliation_required = 1, revision = revision + 1, updated_at = ?
                   WHERE id = ? AND tenant_id = ? AND revision = ?`
                )
                .run(params.nowIso, sl.proposal_id, params.tenantId, sl.revision);
            }
            this.appendAuditSync({
              id: randomUUID(),
              tenant_id: params.tenantId,
              aggregate_id: sl.proposal_id,
              event_type: "proposal.operator_intervention_required",
              actor_id: "reaper",
              actor_role: "reaper",
              payload: {
                stale_outbox_id: sl.outbox_id,
                reconciliation_attempts: Number(sl.reconciliation_attempts),
                max_reconciliation_attempts: maxReconcileAttempts,
                reason: "max_reconciliation_attempts_exceeded",
              },
              occurred_at: params.nowIso,
            });
            operatorRequiredIds.push(sl.proposal_id);
            continue;
          }

          this.db
            .prepare(
              `UPDATE change_proposals SET reconciliation_required = 1, reconciliation_attempts = ?, revision = revision + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND revision = ?`
            )
            .run(nextAttempts, params.nowIso, sl.proposal_id, params.tenantId, sl.revision);

          const backoffMultiplier = Math.min(16, 2 ** Math.max(0, nextAttempts - 1));
          const nextAt = new Date(
            new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs * backoffMultiplier
          ).toISOString();

          if (this.hasRecoverySchema) {
            this.db
              .prepare(
                `INSERT INTO outbox_events (
                  id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
                  epoch, lease_expires_at, attempts, next_attempt_at, priority, recovery_disposition, reconciliation_generation, last_recovery_at, created_at
                ) VALUES (?, ?, ?, ?, 'RECONCILE', 'pending', NULL, NULL, ?, NULL, 0, ?, 1, 'receipt_lookup_required', ?, ?, ?)`
              )
              .run(
                randomUUID(),
                params.tenantId,
                sl.environment_id,
                sl.proposal_id,
                sl.epoch,
                nextAt,
                nextAttempts,
                params.nowIso,
                params.nowIso
              );
          } else {
            this.db
              .prepare(
                `INSERT INTO outbox_events (
                  id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
                ) VALUES (?, ?, ?, ?, 'RECONCILE', 'pending', NULL, ?, NULL, 0, ?, ?)`
              )
              .run(randomUUID(), params.tenantId, sl.environment_id, sl.proposal_id, sl.epoch, nextAt, params.nowIso);
          }

          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: sl.proposal_id,
            event_type: "proposal.reconciliation_flagged",
            actor_id: "reaper",
            actor_role: "reaper",
            payload: { stale_outbox_id: sl.outbox_id, attempt: nextAttempts, generation: nextAttempts },
            occurred_at: params.nowIso,
          });
          reconciliationIds.push(sl.proposal_id);
        }
      }

      return { expiredIds, reconciliationIds, operatorRequiredIds };
    });
  }

  async listActiveTenantIds(): Promise<string[]> {
    const rows = this.db.prepare(`SELECT id FROM tenants WHERE status = 'active'`).all() as Array<{ id: string }>;
    return rows.map((r) => String(r.id));
  }

  async tryRunWithLeaderLock<T>(_lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    const result = await fn();
    return { acquired: true, result };
  }

  async purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number; skippedLegalHold?: boolean }> {
    if (!this.hasV2Schema) return { rateLimitBucketsDeleted: 0 };
    if (this.hasIdentitySchema) {
      const holdRow = this.db
        .prepare(`SELECT legal_hold FROM organization_lifecycle WHERE tenant_id = ?`)
        .get(params.tenantId) as { legal_hold?: number } | undefined;
      if (Number(holdRow?.legal_hold ?? 0) === 1) {
        return { rateLimitBucketsDeleted: 0, skippedLegalHold: true };
      }
    }
    const res = this.db
      .prepare(`DELETE FROM rate_limit_buckets WHERE tenant_id = ? AND updated_at < ?`)
      .run(params.tenantId, params.olderThanIso);
    return { rateLimitBucketsDeleted: Number(res.changes), skippedLegalHold: false };
  }

  // ---------------------------------------------------------------------------
  // Durable Agent Runs (Machine #2)
  // ---------------------------------------------------------------------------

  async createAgentRun(row: AgentRunRow): Promise<void> {
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO agent_runs (
            id, tenant_id, environment_id, agent_id, delegation_id, status, objective,
            allowed_actions_json, limits_json, usage_json, current_step, cancel_requested,
            last_error, created_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.tenant_id,
          row.environment_id,
          row.agent_id,
          row.delegation_id,
          row.status,
          row.objective,
          canonicalizeJson(row.allowed_actions),
          canonicalizeJson(row.limits),
          canonicalizeJson(row.usage),
          row.current_step,
          row.cancel_requested ? 1 : 0,
          row.last_error,
          row.created_at,
          row.updated_at,
          row.expires_at
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: row.tenant_id,
        aggregate_id: row.id,
        event_type: "agent_run.created",
        actor_id: row.agent_id,
        actor_role: "agent",
        payload: { environment_id: row.environment_id, delegation_id: row.delegation_id, limits: row.limits },
        occurred_at: row.created_at,
      });
    });
  }

  async getAgentRun(tenantId: string, runId: string): Promise<AgentRunRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, runId) as Record<string, unknown> | undefined;
    return r ? mapAgentRunRow(r) : null;
  }

  async listAgentRuns(tenantId: string, limit = 100): Promise<AgentRunRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(mapAgentRunRow);
  }

  async updateAgentRun(params: {
    tenantId: string;
    runId: string;
    status: AgentRunState;
    currentStep?: number;
    usage?: AgentRunUsage;
    cancelRequested?: boolean;
    lastError?: string | null;
    updatedAt: string;
  }): Promise<boolean> {
    return this.runInTx(() => {
      const sets: string[] = ["status = ?", "updated_at = ?"];
      const vals: SQLInputValue[] = [params.status, params.updatedAt];
      if (params.currentStep !== undefined) {
        sets.push("current_step = ?");
        vals.push(params.currentStep);
      }
      if (params.usage !== undefined) {
        sets.push("usage_json = ?");
        vals.push(canonicalizeJson(params.usage));
      }
      if (params.cancelRequested !== undefined) {
        sets.push("cancel_requested = ?");
        vals.push(params.cancelRequested ? 1 : 0);
      }
      if (params.lastError !== undefined) {
        sets.push("last_error = ?");
        vals.push(params.lastError);
      }
      const res = this.db
        .prepare(`UPDATE agent_runs SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`)
        .run(...vals, params.runId, params.tenantId);
      return Number(res.changes) === 1;
    });
  }

  async insertAgentStep(row: AgentStepRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_steps (
          id, tenant_id, run_id, step_index, kind, status, input_redacted_json, output_redacted_json,
          proposal_id, error_code, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.run_id,
        row.step_index,
        row.kind,
        row.status,
        canonicalizeJson(row.input_redacted),
        canonicalizeJson(row.output_redacted),
        row.proposal_id,
        row.error_code,
        row.duration_ms,
        row.created_at
      );
  }

  async listAgentSteps(tenantId: string, runId: string): Promise<AgentStepRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM agent_steps WHERE tenant_id = ? AND run_id = ? ORDER BY step_index ASC`)
      .all(tenantId, runId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      run_id: String(r.run_id),
      step_index: Number(r.step_index),
      kind: String(r.kind),
      status: String(r.status),
      input_redacted: JSON.parse(String(r.input_redacted_json)) as Record<string, unknown>,
      output_redacted: JSON.parse(String(r.output_redacted_json)) as Record<string, unknown>,
      proposal_id: r.proposal_id ? String(r.proposal_id) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      duration_ms: Number(r.duration_ms),
      created_at: String(r.created_at),
    }));
  }

  async insertAgentCheckpoint(row: AgentCheckpointRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_checkpoints (id, tenant_id, run_id, step_index, state_digest, snapshot_redacted_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.run_id,
        row.step_index,
        row.state_digest,
        canonicalizeJson(row.snapshot_redacted),
        row.created_at
      );
  }

  async getLatestAgentCheckpoint(tenantId: string, runId: string): Promise<AgentCheckpointRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM agent_checkpoints WHERE tenant_id = ? AND run_id = ? ORDER BY step_index DESC LIMIT 1`)
      .get(tenantId, runId) as Record<string, unknown> | undefined;
    return r ? mapSqliteAgentCheckpoint(r) : null;
  }

  async insertTrajectoryRecord(row: TrajectoryRecordRow): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO trajectory_records (id, tenant_id, run_id, step_index, record_type, payload_redacted_json, digest, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.run_id,
        row.step_index,
        row.record_type,
        canonicalizeJson(row.payload_redacted),
        row.digest,
        row.created_at
      );
  }

  async listTrajectoryRecords(tenantId: string, runId: string): Promise<TrajectoryRecordRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM trajectory_records WHERE tenant_id = ? AND run_id = ? ORDER BY step_index ASC, created_at ASC`)
      .all(tenantId, runId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      run_id: String(r.run_id),
      step_index: Number(r.step_index),
      record_type: String(r.record_type),
      payload_redacted: JSON.parse(String(r.payload_redacted_json)) as Record<string, unknown>,
      digest: String(r.digest),
      created_at: String(r.created_at),
    }));
  }

  async expireStaleAgentRuns(tenantId: string, nowIso: string): Promise<string[]> {
    if (!this.hasV2Schema) return [];
    return this.runInTx(() => {
      const stale = this.db
        .prepare(
          `SELECT id FROM agent_runs WHERE tenant_id = ? AND status IN ('queued', 'running', 'waiting_approval', 'paused') AND expires_at <= ?`
        )
        .all(tenantId, nowIso) as Array<{ id: string }>;
      for (const r of stale) {
        this.db
          .prepare(`UPDATE agent_runs SET status = 'expired', updated_at = ? WHERE tenant_id = ? AND id = ?`)
          .run(nowIso, tenantId, r.id);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: r.id,
          event_type: "agent_run.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: nowIso },
          occurred_at: nowIso,
        });
      }
      return stale.map((r) => r.id);
    });
  }

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations (Phase 3)
  // ---------------------------------------------------------------------------

  async createDelegation(row: DelegationChainRow): Promise<void> {
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO delegation_chains (
            id, tenant_id, environment_id, root_agent_id, parent_delegation_id, delegate_name,
            key_id, token_hash, depth, max_depth, scopes_json, allowed_actions_json,
            max_calls, used_calls, expires_at, revoked_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.tenant_id,
          row.environment_id,
          row.root_agent_id,
          row.parent_delegation_id,
          row.delegate_name,
          row.key_id,
          row.token_hash,
          row.depth,
          row.max_depth,
          canonicalizeJson(row.scopes),
          canonicalizeJson(row.allowed_actions),
          row.max_calls,
          row.used_calls,
          row.expires_at,
          row.revoked_at,
          row.created_at
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: row.tenant_id,
        aggregate_id: row.id,
        event_type: "delegation.created",
        actor_id: row.parent_delegation_id ?? row.root_agent_id,
        actor_role: "agent",
        payload: {
          root_agent_id: row.root_agent_id,
          parent_delegation_id: row.parent_delegation_id,
          depth: row.depth,
          scopes: row.scopes,
          allowed_actions: row.allowed_actions,
          max_calls: row.max_calls,
          expires_at: row.expires_at,
        },
        occurred_at: row.created_at,
      });
    });
  }

  async findDelegationByKeyId(keyId: string): Promise<DelegationChainRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db.prepare(`SELECT * FROM delegation_chains WHERE key_id = ?`).get(keyId) as
      | Record<string, unknown>
      | undefined;
    return r ? mapDelegationRow(r) : null;
  }

  async getDelegationById(tenantId: string, delegationId: string): Promise<DelegationChainRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db
      .prepare(`SELECT * FROM delegation_chains WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, delegationId) as Record<string, unknown> | undefined;
    return r ? mapDelegationRow(r) : null;
  }

  async listDelegations(tenantId: string): Promise<DelegationChainRow[]> {
    if (!this.hasV2Schema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM delegation_chains WHERE tenant_id = ? ORDER BY created_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map(mapDelegationRow);
  }

  async incrementDelegationCall(
    tenantId: string,
    delegationId: string
  ): Promise<{ ok: boolean; usedCalls: number; maxCalls: number }> {
    return this.runInTx(() => {
      const res = this.db
        .prepare(
          `UPDATE delegation_chains SET used_calls = used_calls + 1
           WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL AND used_calls < max_calls`
        )
        .run(tenantId, delegationId);
      const cur = this.db
        .prepare(`SELECT used_calls, max_calls FROM delegation_chains WHERE tenant_id = ? AND id = ?`)
        .get(tenantId, delegationId) as { used_calls: number; max_calls: number } | undefined;
      return {
        ok: Number(res.changes) === 1,
        usedCalls: Number(cur?.used_calls ?? 0),
        maxCalls: Number(cur?.max_calls ?? 0),
      };
    });
  }

  async revokeDelegationCascade(tenantId: string, delegationId: string, revokedAtIso: string): Promise<string[]> {
    return this.runInTx(() => {
      const rows = this.db
        .prepare(
          `WITH RECURSIVE tree(id) AS (
             SELECT id FROM delegation_chains WHERE tenant_id = ? AND id = ?
             UNION ALL
             SELECT d.id FROM delegation_chains d JOIN tree t ON d.parent_delegation_id = t.id WHERE d.tenant_id = ?
           )
           SELECT id FROM tree`
        )
        .all(tenantId, delegationId, tenantId) as Array<{ id: string }>;
      const ids = rows.map((r) => String(r.id));
      for (const id of ids) {
        this.db
          .prepare(
            `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND id = ?`
          )
          .run(revokedAtIso, tenantId, id);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: id,
          event_type: "delegation.revoked",
          actor_id: "system",
          actor_role: "system",
          payload: { root_revoked_id: delegationId },
          occurred_at: revokedAtIso,
        });
      }
      return ids;
    });
  }

  async revokeDelegationsByRootAgent(tenantId: string, rootAgentId: string, revokedAtIso: string): Promise<string[]> {
    if (!this.hasV2Schema) return [];
    return this.runInTx(() => {
      const rows = this.db
        .prepare(
          `SELECT id FROM delegation_chains WHERE tenant_id = ? AND root_agent_id = ? AND revoked_at IS NULL`
        )
        .all(tenantId, rootAgentId) as Array<{ id: string }>;
      this.db
        .prepare(
          `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND root_agent_id = ?`
        )
        .run(revokedAtIso, tenantId, rootAgentId);
      return rows.map((r) => String(r.id));
    });
  }

  // ---------------------------------------------------------------------------
  // Reserve-Then-Settle AI Budget Accounting (ADR-013)
  // ---------------------------------------------------------------------------

  async reserveAiBudget(params: {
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
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }> {
    return this.runInTx(() => {
      const quota = this.db
        .prepare(`SELECT max_daily_ai_cost_micros FROM tenant_quotas WHERE tenant_id = ?`)
        .get(params.tenantId) as { max_daily_ai_cost_micros: number } | undefined;
      const cap = Math.min(
        params.maxDailyCostMicros,
        quota ? Number(quota.max_daily_ai_cost_micros) : params.maxDailyCostMicros
      );
      const dayStartIso = new Date(new Date(params.nowIso).getTime() - 24 * 60 * 60 * 1000).toISOString();
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_cost_micros WHEN status = 'settled' THEN settled_cost_micros ELSE 0 END), 0) AS total
           FROM ai_budget_usage
           WHERE tenant_id = ? AND created_at >= ?`
        )
        .get(params.tenantId, dayStartIso) as { total: number };
      const committed = Number(row?.total ?? 0);
      if (committed + params.reserveCostMicros > cap) {
        return { allowed: false, dailyCommittedMicros: committed };
      }
      this.db
        .prepare(
          `INSERT INTO ai_budget_usage (
            id, tenant_id, run_id, provider, model, task_class, data_classification,
            status, reserved_cost_micros, settled_cost_micros, input_tokens, output_tokens, latency_ms, created_at, settled_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved', ?, 0, 0, 0, 0, ?, NULL)`
        )
        .run(
          params.id,
          params.tenantId,
          params.runId ?? null,
          params.provider,
          params.model,
          params.taskClass,
          params.dataClassification,
          params.reserveCostMicros,
          params.nowIso
        );
      return { allowed: true, dailyCommittedMicros: committed + params.reserveCostMicros };
    });
  }

  async settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void> {
    this.db
      .prepare(
        `UPDATE ai_budget_usage
         SET status = ?, settled_cost_micros = ?, input_tokens = ?, output_tokens = ?, latency_ms = ?, settled_at = ?
         WHERE tenant_id = ? AND id = ?`
      )
      .run(
        params.status,
        params.settledCostMicros,
        params.inputTokens,
        params.outputTokens,
        params.latencyMs,
        params.settledAtIso,
        params.tenantId,
        params.id
      );
  }

  async expireStaleAiBudgetReservations(tenantId: string, olderThanIso: string, nowIso: string): Promise<number> {
    if (!this.hasV2Schema) return 0;
    if (this.hasAgentRunRecoverySchema) {
      // WP-R5 E3: never expire a budget reservation still linked to an active or ambiguous
      // agent_step_attempts provider call!
      const res = this.db
        .prepare(
          `UPDATE ai_budget_usage
           SET status = 'expired', settled_at = ?
           WHERE tenant_id = ?
             AND status = 'reserved'
             AND created_at <= ?
             AND NOT EXISTS (
               SELECT 1 FROM agent_step_attempts a
               WHERE a.tenant_id = ai_budget_usage.tenant_id
                 AND a.budget_reservation_id = ai_budget_usage.id
                 AND a.status IN ('started', 'provider_call_started', 'provider_call_unknown')
             )`
        )
        .run(nowIso, tenantId, olderThanIso);
      return Number(res.changes);
    }
    const res = this.db
      .prepare(
        `UPDATE ai_budget_usage SET status = 'expired', settled_at = ? WHERE tenant_id = ? AND status = 'reserved' AND created_at <= ?`
      )
      .run(nowIso, tenantId, olderThanIso);
    return Number(res.changes);
  }

  // ---------------------------------------------------------------------------
  // Global Identity, Memberships, Invitations, Roles & Organization Lifecycle
  // ---------------------------------------------------------------------------
  private assertIdentitySchema(): void {
    if (!this.hasIdentitySchema) {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Production identity schema is not applied (apply db/sqlite/003_production_identity_and_lifecycle.sql)"
      );
    }
  }

  private getActiveRolesForUserSync(tenantId: string, userId: string, nowIso: string): HumanRbacRole[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT role_key
         FROM user_role_bindings
         WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`
      )
      .all(tenantId, userId, nowIso) as Array<{ role_key: string }>;
    const out: HumanRbacRole[] = [];
    for (const r of rows) {
      const parsed = HumanRbacRole.safeParse(r.role_key);
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  private countActiveOrgOwnersSync(tenantId: string, nowIso: string, excludeUserId?: string): number {
    const row = excludeUserId
      ? (this.db
          .prepare(
            `SELECT COUNT(DISTINCT r.user_id) AS c
             FROM user_role_bindings r
             JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
             LEFT JOIN identity_memberships m ON m.tenant_id = r.tenant_id AND m.user_id = r.user_id
             WHERE r.tenant_id = ? AND r.role_key = 'org_owner'
               AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > ?)
               AND u.status = 'active' AND (m.status IS NULL OR m.status = 'active')
               AND r.user_id != ?`
          )
          .get(tenantId, nowIso, excludeUserId) as { c: number } | undefined)
      : (this.db
          .prepare(
            `SELECT COUNT(DISTINCT r.user_id) AS c
             FROM user_role_bindings r
             JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
             LEFT JOIN identity_memberships m ON m.tenant_id = r.tenant_id AND m.user_id = r.user_id
             WHERE r.tenant_id = ? AND r.role_key = 'org_owner'
               AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > ?)
               AND u.status = 'active' AND (m.status IS NULL OR m.status = 'active')`
          )
          .get(tenantId, nowIso) as { c: number } | undefined);
    return Number(row?.c ?? 0);
  }

  async upsertFederatedIdentity(input: FederatedIdentityUpsertInput): Promise<string> {
    this.assertIdentitySchema();
    const nowIso = new Date().toISOString();
    const emailNorm =
      input.emailVerified && input.email ? input.email.trim().toLowerCase() : null;
    return this.runInTx(() => {
      const existing = this.db
        .prepare(`SELECT id, email_normalized, email_verified_at FROM identity_accounts WHERE issuer = ? AND subject = ?`)
        .get(input.issuer, input.subject) as
        | { id: string; email_normalized: string | null; email_verified_at: string | null }
        | undefined;
      if (existing) {
        if (emailNorm) {
          this.db
            .prepare(
              `UPDATE identity_accounts SET email_normalized = ?, email_verified_at = ?, updated_at = ? WHERE id = ?`
            )
            .run(emailNorm, nowIso, nowIso, existing.id);
        } else {
          this.db.prepare(`UPDATE identity_accounts SET updated_at = ? WHERE id = ?`).run(nowIso, existing.id);
        }
        return existing.id;
      }
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO identity_accounts (id, issuer, subject, email_normalized, email_verified_at, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
        )
        .run(id, input.issuer, input.subject, emailNorm, emailNorm ? nowIso : null, nowIso, nowIso);
      return id;
    });
  }

  async findActiveFederatedIdentityId(issuer: string, subject: string): Promise<string | null> {
    this.assertIdentitySchema();
    const row = this.db
      .prepare(`SELECT id FROM identity_accounts WHERE issuer = ? AND subject = ? AND status = 'active'`)
      .get(issuer, subject) as { id?: string } | undefined;
    return row?.id ? String(row.id) : null;
  }

  async getIdentityVerifiedEmail(identityId: string): Promise<string | null> {
    this.assertIdentitySchema();
    const row = this.db
      .prepare(
        `SELECT email_normalized FROM identity_accounts WHERE id = ? AND status = 'active' AND email_verified_at IS NOT NULL`
      )
      .get(identityId) as { email_normalized?: string | null } | undefined;
    return row?.email_normalized ? String(row.email_normalized) : null;
  }

  async disableFederatedIdentity(identityId: string): Promise<boolean> {
    this.assertIdentitySchema();
    const res = this.db
      .prepare(`UPDATE identity_accounts SET status = 'disabled', updated_at = ? WHERE id = ? AND status = 'active'`)
      .run(new Date().toISOString(), identityId);
    return Number(res.changes) > 0;
  }

  async linkFederatedIdentityToUser(tenantId: string, identityId: string, userId: string): Promise<void> {
    this.assertIdentitySchema();
    const nowIso = new Date().toISOString();
    this.runInTx(() => {
      const byUser = this.db
        .prepare(`SELECT identity_id, status FROM identity_memberships WHERE tenant_id = ? AND user_id = ?`)
        .get(tenantId, userId) as { identity_id: string; status: string } | undefined;
      if (byUser && byUser.identity_id !== identityId) {
        throw new HandrailError("STATE_CONFLICT", "User is already linked to a different federated identity in this tenant");
      }
      const byIdentity = this.db
        .prepare(`SELECT user_id, status FROM identity_memberships WHERE tenant_id = ? AND identity_id = ?`)
        .get(tenantId, identityId) as { user_id: string; status: string } | undefined;
      if (byIdentity) {
        if (byIdentity.user_id !== userId || byIdentity.status !== "active") {
          throw new HandrailError(
            "STATE_CONFLICT",
            "Federated identity is already linked to another or inactive tenant membership"
          );
        }
        return;
      }
      this.db
        .prepare(
          `INSERT INTO identity_memberships (id, tenant_id, identity_id, user_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', ?, ?)`
        )
        .run(randomUUID(), tenantId, identityId, userId, nowIso, nowIso);
    });
  }

  async rebindTenantMembershipIdentity(params: {
    tenantId: string;
    userId: string;
    expectedFromIdentityId: string;
    toIdentityId: string;
    nowIso: string;
  }): Promise<boolean> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const targetTaken = this.db
        .prepare(`SELECT user_id FROM identity_memberships WHERE tenant_id = ? AND identity_id = ?`)
        .get(params.tenantId, params.toIdentityId) as { user_id: string } | undefined;
      if (targetTaken && targetTaken.user_id !== params.userId) {
        throw new HandrailError(
          "STATE_CONFLICT",
          "Federated identity is already linked to another tenant membership"
        );
      }
      const res = this.db
        .prepare(
          `UPDATE identity_memberships
           SET identity_id = ?, updated_at = ?
           WHERE tenant_id = ? AND user_id = ? AND identity_id = ? AND status = 'active'`
        )
        .run(
          params.toIdentityId,
          params.nowIso,
          params.tenantId,
          params.userId,
          params.expectedFromIdentityId
        );
      return Number(res.changes) === 1;
    });
  }

  async getActiveFederatedIdentityMembership(
    tenantId: string,
    identityId: string,
    nowIso = new Date().toISOString()
  ): Promise<FederatedIdentityMembershipRow | null> {
    this.assertIdentitySchema();
    const row = this.db
      .prepare(
        `SELECT u.*
         FROM identity_accounts i
         JOIN identity_memberships m ON m.identity_id = i.id
         JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
         WHERE i.id = ? AND i.status = 'active'
           AND m.tenant_id = ? AND m.status = 'active'
           AND u.status = 'active'`
      )
      .get(identityId, tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const roles = this.getActiveRolesForUserSync(tenantId, String(row.id), nowIso);
    return {
      user: {
        id: String(row.id),
        tenant_id: String(row.tenant_id),
        external_subject: String(row.external_subject),
        role: String(row.role),
        status: row.status as "active" | "disabled",
        mfa_verified: Number(row.mfa_verified) === 1,
        password_hash: row.password_hash ? String(row.password_hash) : null,
        created_at: String(row.created_at),
      },
      roles,
    };
  }

  async listIdentityOrganizations(
    identityId: string,
    nowIso = new Date().toISOString()
  ): Promise<IdentityOrganizationSummary[]> {
    this.assertIdentitySchema();
    const rows = this.db
      .prepare(
        `SELECT
           m.tenant_id,
           t.organization_id,
           o.name AS organization_name,
           o.region,
           COALESCE(ol.lifecycle_status, CASE WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended' ELSE 'active' END) AS lifecycle_status,
           m.user_id,
           m.status AS membership_status
         FROM identity_accounts i
         JOIN identity_memberships m ON m.identity_id = i.id
         JOIN tenants t ON t.id = m.tenant_id
         JOIN organizations o ON o.id = t.organization_id
         LEFT JOIN organization_lifecycle ol ON ol.tenant_id = t.id
         JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
         WHERE i.id = ? AND i.status = 'active' AND m.status = 'active' AND u.status = 'active'
         ORDER BY o.name ASC, m.tenant_id ASC`
      )
      .all(identityId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      tenant_id: String(r.tenant_id),
      organization_id: String(r.organization_id),
      organization_name: String(r.organization_name),
      region: String(r.region),
      lifecycle_status: r.lifecycle_status as OrganizationLifecycleState,
      user_id: String(r.user_id),
      membership_status: r.membership_status as MembershipStatus,
      roles: this.getActiveRolesForUserSync(String(r.tenant_id), String(r.user_id), nowIso),
    }));
  }

  private getOrganizationProfileSync(tenantId: string): OrganizationProfileRow | null {
    const row = this.hasIdentitySchema
      ? (this.db
          .prepare(
            `SELECT
               t.id AS tenant_id,
               t.organization_id,
               o.name,
               o.region,
               t.isolation_mode,
               t.retention_days,
               COALESCE(ol.lifecycle_status, CASE WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended' ELSE 'active' END) AS lifecycle_status,
               ol.idp_issuer,
               COALESCE(ol.legal_hold, 0) AS legal_hold,
               ol.closed_at,
               t.created_at,
               COALESCE(ol.updated_at, t.created_at) AS updated_at
             FROM tenants t
             JOIN organizations o ON o.id = t.organization_id
             LEFT JOIN organization_lifecycle ol ON ol.tenant_id = t.id
             WHERE t.id = ?`
          )
          .get(tenantId) as Record<string, unknown> | undefined)
      : (this.db
          .prepare(
            `SELECT
               t.id AS tenant_id,
               t.organization_id,
               o.name,
               o.region,
               t.isolation_mode,
               t.retention_days,
               CASE WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended' ELSE 'active' END AS lifecycle_status,
               NULL AS idp_issuer,
               0 AS legal_hold,
               NULL AS closed_at,
               t.created_at,
               t.created_at AS updated_at
             FROM tenants t
             JOIN organizations o ON o.id = t.organization_id
             WHERE t.id = ?`
          )
          .get(tenantId) as Record<string, unknown> | undefined);
    if (!row) return null;
    return {
      tenant_id: String(row.tenant_id),
      organization_id: String(row.organization_id),
      name: String(row.name),
      region: String(row.region),
      isolation_mode: String(row.isolation_mode),
      retention_days: Number(row.retention_days),
      lifecycle_status: row.lifecycle_status as OrganizationLifecycleState,
      idp_issuer: row.idp_issuer ? String(row.idp_issuer) : null,
      legal_hold: Number(row.legal_hold) === 1,
      closed_at: row.closed_at ? String(row.closed_at) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  async getOrganizationProfile(tenantId: string): Promise<OrganizationProfileRow | null> {
    return this.getOrganizationProfileSync(tenantId);
  }

  async updateOrganizationProfile(params: {
    tenantId: string;
    name?: string;
    region?: string;
    retentionDays?: number;
    idpIssuer?: string | null;
    legalHold?: boolean;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrganizationProfileRow | null> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const current = this.getOrganizationProfileSync(params.tenantId);
      if (!current) return null;
      if (current.lifecycle_status === "closed") {
        throw new HandrailError("STATE_CONFLICT", "Cannot modify a closed organization");
      }
      if (params.name !== undefined || params.region !== undefined) {
        this.db
          .prepare(`UPDATE organizations SET name = ?, region = ? WHERE id = ?`)
          .run(params.name ?? current.name, params.region ?? current.region, current.organization_id);
      }
      if (params.retentionDays !== undefined) {
        this.db
          .prepare(`UPDATE tenants SET retention_days = ? WHERE id = ?`)
          .run(params.retentionDays, params.tenantId);
      }
      this.db
        .prepare(
          `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id) DO UPDATE SET
             idp_issuer = excluded.idp_issuer,
             legal_hold = excluded.legal_hold,
             updated_by_user_id = excluded.updated_by_user_id,
             updated_at = excluded.updated_at`
        )
        .run(
          params.tenantId,
          current.organization_id,
          current.lifecycle_status,
          params.idpIssuer !== undefined ? params.idpIssuer : current.idp_issuer,
          (params.legalHold !== undefined ? params.legalHold : current.legal_hold) ? 1 : 0,
          current.closed_at,
          params.actorId,
          params.nowIso
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "organization.updated",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          name: params.name,
          region: params.region,
          retention_days: params.retentionDays,
          idp_issuer_configured: (params.idpIssuer !== undefined ? params.idpIssuer : current.idp_issuer) !== null,
          legal_hold: params.legalHold !== undefined ? params.legalHold : current.legal_hold,
        },
        occurred_at: params.nowIso,
      });
      return this.getOrganizationProfileSync(params.tenantId);
    });
  }

  async transitionOrganizationLifecycleAtomic(params: {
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
  }> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const current = this.getOrganizationProfileSync(params.tenantId);
      if (!current) {
        throw new HandrailError("NOT_FOUND", "Organization not found");
      }
      assertValidOrganizationTransition(current.lifecycle_status, params.nextStatus);
      if (current.lifecycle_status === "provisioning" && params.nextStatus === "active") {
        if (!current.name || !current.region || current.retention_days < 1 || !current.idp_issuer) {
          throw new HandrailError(
            "POLICY_UNAVAILABLE",
            "Organization activation requires configured name, region, retention_days, and HTTPS idp_issuer"
          );
        }
      }

      const orgLegacyStatus = params.nextStatus === "active" ? "active" : "suspended";
      const tenantLegacyStatus =
        params.nextStatus === "active" || params.nextStatus === "provisioning" ? "active" : "disabled";
      this.db.prepare(`UPDATE organizations SET status = ? WHERE id = ?`).run(orgLegacyStatus, current.organization_id);
      this.db.prepare(`UPDATE tenants SET status = ? WHERE id = ?`).run(tenantLegacyStatus, params.tenantId);

      const closedAt = params.nextStatus === "closed" ? params.nowIso : current.closed_at;
      this.db
        .prepare(
          `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id) DO UPDATE SET
             lifecycle_status = excluded.lifecycle_status,
             closed_at = excluded.closed_at,
             updated_by_user_id = excluded.updated_by_user_id,
             updated_at = excluded.updated_at`
        )
        .run(
          params.tenantId,
          current.organization_id,
          params.nextStatus,
          current.idp_issuer,
          current.legal_hold ? 1 : 0,
          closedAt,
          params.actorId,
          params.nowIso
        );

      const cancelledProposalIds: string[] = [];
      const revokedAgentIds: string[] = [];
      const revokedInvitationIds: string[] = [];

      if (params.nextStatus === "closing" || params.nextStatus === "closed") {
        // Freeze & cancel queued proposals, stop Edge outbox, revoke machine credentials and pending invites
        const openProps = this.db
          .prepare(
            `SELECT id FROM change_proposals WHERE tenant_id = ? AND status IN ('PROPOSED', 'PENDING_REVIEW', 'APPROVED')`
          )
          .all(params.tenantId) as Array<{ id: string }>;
        for (const p of openProps) {
          this.db
            .prepare(
              `UPDATE change_proposals SET status = 'FAILED', terminal_reason = 'admin_cancelled', revision = revision + 1, updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run(params.nowIso, params.tenantId, p.id);
          cancelledProposalIds.push(p.id);
        }

        if (this.hasV2Schema) {
          this.db
            .prepare(
              `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'organization_closing'
               WHERE tenant_id = ? AND delivery_state IN ('pending', 'leased')`
            )
            .run(params.tenantId);
        } else {
          this.db
            .prepare(
              `UPDATE outbox_events SET delivery_state = 'completed'
               WHERE tenant_id = ? AND delivery_state IN ('pending', 'leased')`
            )
            .run(params.tenantId);
        }

        this.db
          .prepare(
            `UPDATE environments SET kill_switch_state = 1, kill_switch_reason = ?, updated_at = ? WHERE tenant_id = ?`
          )
          .run(`Organization ${params.nextStatus}: ${params.reason}`, params.nowIso, params.tenantId);

        const activeAgents = this.db
          .prepare(`SELECT id FROM agent_clients WHERE tenant_id = ? AND revoked_at IS NULL`)
          .all(params.tenantId) as Array<{ id: string }>;
        for (const a of activeAgents) {
          this.db
            .prepare(`UPDATE agent_clients SET revoked_at = ? WHERE tenant_id = ? AND id = ?`)
            .run(params.nowIso, params.tenantId, a.id);
          revokedAgentIds.push(a.id);
        }

        if (this.hasV2Schema) {
          this.db
            .prepare(`UPDATE delegation_chains SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`)
            .run(params.nowIso, params.tenantId);
        }

        const pendingInvites = this.db
          .prepare(`SELECT id FROM organization_invitations WHERE tenant_id = ? AND status = 'pending'`)
          .all(params.tenantId) as Array<{ id: string }>;
        for (const inv of pendingInvites) {
          this.db
            .prepare(
              `UPDATE organization_invitations SET status = 'revoked', revoked_by_user_id = ?, revoked_at = ?, updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run(params.actorId, params.nowIso, params.nowIso, params.tenantId, inv.id);
          revokedInvitationIds.push(inv.id);
        }
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "organization.lifecycle_changed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          from: current.lifecycle_status,
          to: params.nextStatus,
          reason: params.reason,
          cancelled_proposal_count: cancelledProposalIds.length,
          revoked_agent_count: revokedAgentIds.length,
          revoked_invitation_count: revokedInvitationIds.length,
        },
        occurred_at: params.nowIso,
      });

      const updated = this.getOrganizationProfileSync(params.tenantId)!;
      return { profile: updated, cancelledProposalIds, revokedAgentIds, revokedInvitationIds };
    });
  }

  private mapInvitationRow(r: Record<string, unknown>, nowIso: string): OrganizationInvitationRow {
    let status = r.status as InvitationStatus;
    if (status === "pending" && String(r.expires_at) <= nowIso) {
      status = "expired";
    }
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      email_normalized: String(r.email_normalized),
      roles: JSON.parse(String(r.role_keys_json)) as HumanRbacRole[],
      status,
      policy_version: r.policy_version !== null && r.policy_version !== undefined ? Number(r.policy_version) : null,
      invited_by_user_id: String(r.invited_by_user_id),
      accepted_by_user_id: r.accepted_by_user_id ? String(r.accepted_by_user_id) : null,
      expires_at: String(r.expires_at),
      accepted_at: r.accepted_at ? String(r.accepted_at) : null,
      revoked_by_user_id: r.revoked_by_user_id ? String(r.revoked_by_user_id) : null,
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  async createInvitationAtomic(params: {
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
  }): Promise<OrganizationInvitationRow> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      // Expire any stale pending invitation for this email first so re-inviting works cleanly
      this.db
        .prepare(
          `UPDATE organization_invitations SET status = 'expired', updated_at = ?
           WHERE tenant_id = ? AND email_normalized = ? AND status = 'pending' AND expires_at <= ?`
        )
        .run(params.nowIso, params.tenantId, params.emailNormalized, params.nowIso);

      const existing = this.db
        .prepare(
          `SELECT id FROM organization_invitations WHERE tenant_id = ? AND email_normalized = ? AND status = 'pending'`
        )
        .get(params.tenantId, params.emailNormalized) as { id?: string } | undefined;
      if (existing?.id) {
        throw new HandrailError("STATE_CONFLICT", "An active invitation already exists for this address");
      }

      this.db
        .prepare(
          `INSERT INTO organization_invitations (
             id, tenant_id, email_normalized, role_keys_json, token_hash, status, policy_version,
             invited_by_user_id, accepted_by_user_id, expires_at, accepted_at, revoked_by_user_id, revoked_at,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          params.id,
          params.tenantId,
          params.emailNormalized,
          JSON.stringify(params.roles),
          params.tokenHash,
          params.policyVersion,
          params.invitedByUserId,
          params.expiresAtIso,
          params.nowIso,
          params.nowIso
        );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "invitation.created",
        actor_id: params.invitedByUserId,
        actor_role: params.actorRole,
        payload: {
          invitation_id: params.id,
          roles: params.roles,
          policy_version: params.policyVersion,
          expires_at: params.expiresAtIso,
        },
        occurred_at: params.nowIso,
      });

      const row = this.db
        .prepare(`SELECT * FROM organization_invitations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.id) as Record<string, unknown>;
      return this.mapInvitationRow(row, params.nowIso);
    });
  }

  async listInvitations(
    tenantId: string,
    cursor?: string,
    limit = 50,
    nowIso = new Date().toISOString()
  ): Promise<{ invitations: OrganizationInvitationRow[]; nextCursor: string | null }> {
    this.assertIdentitySchema();
    const safeLimit = Math.min(100, Math.max(1, limit));
      const rows = cursor
      ? (this.db
          .prepare(
            `SELECT * FROM organization_invitations
             WHERE tenant_id = ? AND id > ?
             ORDER BY id ASC
             LIMIT ?`
          )
          .all(tenantId, cursor, safeLimit + 1) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM organization_invitations
             WHERE tenant_id = ?
             ORDER BY id ASC
             LIMIT ?`
          )
          .all(tenantId, safeLimit + 1) as Array<Record<string, unknown>>);
    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    return {
      invitations: slice.map((r) => this.mapInvitationRow(r, nowIso)),
      nextCursor: hasMore ? String(slice[slice.length - 1].id) : null,
    };
  }

  async acceptInvitationAtomic(params: {
    tokenHash: string;
    identityId: string;
    identitySubject: string;
    verifiedEmailNormalized: string;
    nowIso: string;
  }): Promise<{
    invitation: OrganizationInvitationRow;
    membership: IdentityOrganizationSummary;
  }> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const inv = this.db
        .prepare(`SELECT * FROM organization_invitations WHERE token_hash = ?`)
        .get(params.tokenHash) as Record<string, unknown> | undefined;
      if (!inv) {
        throw new HandrailError("NOT_FOUND", "Invitation token is invalid or unavailable");
      }
      const storedHashBuf = Buffer.from(String(inv.token_hash), "hex");
      const providedHashBuf = Buffer.from(params.tokenHash, "hex");
      if (storedHashBuf.length !== providedHashBuf.length || !timingSafeEqual(storedHashBuf, providedHashBuf)) {
        throw new HandrailError("NOT_FOUND", "Invitation token is invalid or unavailable");
      }

      const tenantId = String(inv.tenant_id);
      const status = String(inv.status);
      if (status !== "pending") {
        throw new HandrailError("STATE_CONFLICT", `Invitation is no longer pending (status: ${status})`);
      }
      if (String(inv.expires_at) <= params.nowIso) {
        this.db
          .prepare(`UPDATE organization_invitations SET status = 'expired', updated_at = ? WHERE id = ?`)
          .run(params.nowIso, String(inv.id));
        throw new HandrailError("STATE_CONFLICT", "Invitation has expired");
      }
      if (String(inv.email_normalized) !== params.verifiedEmailNormalized.trim().toLowerCase()) {
        throw new HandrailError("FORBIDDEN", "Verified identity email does not match invitation recipient");
      }

      const profile = this.getOrganizationProfileSync(tenantId);
      if (!profile || profile.lifecycle_status === "closing" || profile.lifecycle_status === "closed") {
        throw new HandrailError("STATE_CONFLICT", "Organization is not accepting new memberships");
      }

      // Atomic seat-cap enforcement inside BEGIN IMMEDIATE transaction.
      // Pending invitations and suspended/revoked memberships NEVER consume billable seats.
      let maxActiveSeats = FALLBACK_BILLING_PLANS.shadow_pilot_v1.max_active_seats;
      if (this.hasDurableBillingSchema) {
        const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
        const sub = this.ensureTenantSubscriptionSync(tenantId, defaultPlan, params.nowIso);
        maxActiveSeats = sub.max_active_seats;
      }
      const alreadyActive = this.db
        .prepare(
          `SELECT 1
           FROM identity_memberships m
           JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
           WHERE m.tenant_id = ? AND m.identity_id = ? AND m.status = 'active' AND u.status = 'active'
           LIMIT 1`
        )
        .get(tenantId, params.identityId);
      if (!alreadyActive) {
        const seatRow = this.db
          .prepare(
            `SELECT COUNT(DISTINCT m.user_id) AS total
             FROM identity_memberships m
             JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
             WHERE m.tenant_id = ? AND m.status = 'active' AND u.status = 'active'`
          )
          .get(tenantId) as { total: number } | undefined;
        const currentSeats = Number(seatRow?.total ?? 0);
        if (currentSeats >= maxActiveSeats) {
          throw new HandrailError(
            "STATE_CONFLICT",
            `Active human seat limit (${maxActiveSeats}) reached for this organization`
          );
        }
      }

      const invitedRoles = JSON.parse(String(inv.role_keys_json)) as HumanRbacRole[];
      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => invitedRoles.includes(r)) ?? "auditor";

      // Reuse existing membership/user for this identity in this tenant, or create a new local user principal
      const existingMembership = this.db
        .prepare(`SELECT id, user_id, status FROM identity_memberships WHERE tenant_id = ? AND identity_id = ?`)
        .get(tenantId, params.identityId) as { id: string; user_id: string; status: string } | undefined;

      let userId: string;
      if (existingMembership) {
        userId = existingMembership.user_id;
        this.db
          .prepare(`UPDATE identity_memberships SET status = 'active', updated_at = ? WHERE id = ?`)
          .run(params.nowIso, existingMembership.id);
        this.db.prepare(`UPDATE users SET status = 'active' WHERE tenant_id = ? AND id = ?`).run(tenantId, userId);
      } else {
        const existingUser = this.db
          .prepare(`SELECT id FROM users WHERE tenant_id = ? AND external_subject = ?`)
          .get(tenantId, params.identitySubject) as { id?: string } | undefined;
        if (existingUser?.id) {
          userId = existingUser.id;
          this.db.prepare(`UPDATE users SET status = 'active' WHERE tenant_id = ? AND id = ?`).run(tenantId, userId);
        } else {
          userId = randomUUID();
          this.db
            .prepare(
              `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
               VALUES (?, ?, ?, ?, 'active', 0, NULL, ?)`
            )
            .run(userId, tenantId, params.identitySubject, primaryRole, params.nowIso);
        }
        this.db
          .prepare(
            `INSERT INTO identity_memberships (id, tenant_id, identity_id, user_id, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'active', ?, ?)`
          )
          .run(randomUUID(), tenantId, params.identityId, userId, params.nowIso, params.nowIso);
      }

      for (const roleKey of invitedRoles) {
        const parsedRole = HumanRbacRole.parse(roleKey);
        this.db
          .prepare(
            `INSERT OR IGNORE INTO user_role_bindings (
               id, tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at, expires_at
             ) VALUES (?, ?, ?, ?, ?, 'invitation', ?, ?, NULL)`
          )
          .run(
            randomUUID(),
            tenantId,
            userId,
            parsedRole,
            String(inv.invited_by_user_id),
            `Accepted invitation ${String(inv.id)}`,
            params.nowIso
          );
      }

      this.db
        .prepare(
          `UPDATE organization_invitations
           SET status = 'accepted', accepted_by_user_id = ?, accepted_at = ?, updated_at = ?
           WHERE id = ? AND status = 'pending'`
        )
        .run(userId, params.nowIso, params.nowIso, String(inv.id));

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: tenantId,
        aggregate_id: tenantId,
        event_type: "invitation.accepted",
        actor_id: userId,
        actor_role: primaryRole,
        payload: {
          invitation_id: String(inv.id),
          granted_roles: invitedRoles,
          grant_source: "invitation",
        },
        occurred_at: params.nowIso,
      });

      const updatedInv = this.db
        .prepare(`SELECT * FROM organization_invitations WHERE id = ?`)
        .get(String(inv.id)) as Record<string, unknown>;
      const activeRoles = this.getActiveRolesForUserSync(tenantId, userId, params.nowIso);
      return {
        invitation: this.mapInvitationRow(updatedInv, params.nowIso),
        membership: {
          tenant_id: tenantId,
          organization_id: profile.organization_id,
          organization_name: profile.name,
          region: profile.region,
          lifecycle_status: profile.lifecycle_status,
          user_id: userId,
          membership_status: "active",
          roles: activeRoles,
        },
      };
    });
  }

  async revokeInvitationAtomic(params: {
    tenantId: string;
    invitationId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OrganizationInvitationRow | null> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const inv = this.db
        .prepare(`SELECT * FROM organization_invitations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.invitationId) as Record<string, unknown> | undefined;
      if (!inv) return null;
      if (String(inv.status) !== "pending") {
        throw new HandrailError("STATE_CONFLICT", `Invitation cannot be revoked from status '${String(inv.status)}'`);
      }
      this.db
        .prepare(
          `UPDATE organization_invitations
           SET status = 'revoked', revoked_by_user_id = ?, revoked_at = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(params.actorId, params.nowIso, params.nowIso, params.tenantId, params.invitationId);
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "invitation.revoked",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { invitation_id: params.invitationId, reason: params.reason },
        occurred_at: params.nowIso,
      });
      const updated = this.db
        .prepare(`SELECT * FROM organization_invitations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.invitationId) as Record<string, unknown>;
      return this.mapInvitationRow(updated, params.nowIso);
    });
  }

  private getMemberSync(tenantId: string, memberId: string, nowIso: string): OrganizationMemberRow | null {
    const row = this.db
      .prepare(
        `SELECT
           m.id AS membership_id,
           m.identity_id,
           u.tenant_id,
           u.id AS user_id,
           u.external_subject,
           COALESCE(m.status, CASE WHEN u.status = 'active' THEN 'active' ELSE 'revoked' END) AS membership_status,
           u.status AS user_status,
           COALESCE(m.created_at, u.created_at) AS created_at,
           COALESCE(m.updated_at, u.created_at) AS updated_at
         FROM users u
         LEFT JOIN identity_memberships m ON m.tenant_id = u.tenant_id AND m.user_id = u.id
         WHERE u.tenant_id = ? AND (m.id = ? OR u.id = ?)
         LIMIT 1`
      )
      .get(tenantId, memberId, memberId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      membership_id: row.membership_id ? String(row.membership_id) : null,
      identity_id: row.identity_id ? String(row.identity_id) : null,
      tenant_id: String(row.tenant_id),
      user_id: String(row.user_id),
      external_subject: String(row.external_subject),
      membership_status: row.membership_status as MembershipStatus,
      user_status: row.user_status as "active" | "disabled",
      roles: this.getActiveRolesForUserSync(tenantId, String(row.user_id), nowIso),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  async listMembers(
    tenantId: string,
    cursor?: string,
    limit = 50,
    nowIso = new Date().toISOString()
  ): Promise<{ members: OrganizationMemberRow[]; nextCursor: string | null }> {
    this.assertIdentitySchema();
    const safeLimit = Math.min(100, Math.max(1, limit));
    const rows = cursor
      ? (this.db
          .prepare(
            `SELECT
               m.id AS membership_id,
               m.identity_id,
               u.tenant_id,
               u.id AS user_id,
               u.external_subject,
               COALESCE(m.status, CASE WHEN u.status = 'active' THEN 'active' ELSE 'revoked' END) AS membership_status,
               u.status AS user_status,
               COALESCE(m.created_at, u.created_at) AS created_at,
               COALESCE(m.updated_at, u.created_at) AS updated_at
             FROM users u
             LEFT JOIN identity_memberships m ON m.tenant_id = u.tenant_id AND m.user_id = u.id
             WHERE u.tenant_id = ? AND u.id > ?
             ORDER BY u.id ASC
             LIMIT ?`
          )
          .all(tenantId, cursor, safeLimit + 1) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT
               m.id AS membership_id,
               m.identity_id,
               u.tenant_id,
               u.id AS user_id,
               u.external_subject,
               COALESCE(m.status, CASE WHEN u.status = 'active' THEN 'active' ELSE 'revoked' END) AS membership_status,
               u.status AS user_status,
               COALESCE(m.created_at, u.created_at) AS created_at,
               COALESCE(m.updated_at, u.created_at) AS updated_at
             FROM users u
             LEFT JOIN identity_memberships m ON m.tenant_id = u.tenant_id AND m.user_id = u.id
             WHERE u.tenant_id = ?
             ORDER BY u.id ASC
             LIMIT ?`
          )
          .all(tenantId, safeLimit + 1) as Array<Record<string, unknown>>);
    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    return {
      members: slice.map((r) => ({
        membership_id: r.membership_id ? String(r.membership_id) : null,
        identity_id: r.identity_id ? String(r.identity_id) : null,
        tenant_id: String(r.tenant_id),
        user_id: String(r.user_id),
        external_subject: String(r.external_subject),
        membership_status: r.membership_status as MembershipStatus,
        user_status: r.user_status as "active" | "disabled",
        roles: this.getActiveRolesForUserSync(tenantId, String(r.user_id), nowIso),
        created_at: String(r.created_at),
        updated_at: String(r.updated_at),
      })),
      nextCursor: hasMore ? String(slice[slice.length - 1].user_id) : null,
    };
  }

  async getMemberById(
    tenantId: string,
    memberId: string,
    nowIso = new Date().toISOString()
  ): Promise<OrganizationMemberRow | null> {
    if (!this.hasIdentitySchema) return null;
    return this.getMemberSync(tenantId, memberId, nowIso);
  }

  async updateMemberStatusAtomic(params: {
    tenantId: string;
    memberId: string;
    status: MembershipStatus;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrganizationMemberRow> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const member = this.getMemberSync(params.tenantId, params.memberId, params.nowIso);
      if (!member) {
        throw new HandrailError("NOT_FOUND", "Organization member not found");
      }
      if (params.status !== "active" && member.roles.includes("org_owner")) {
        const remainingOwners = this.countActiveOrgOwnersSync(params.tenantId, params.nowIso, member.user_id);
        if (remainingOwners === 0) {
          throw new HandrailError("STATE_CONFLICT", "Cannot suspend or revoke the last active org_owner");
        }
      }
      if (member.membership_id) {
        this.db
          .prepare(`UPDATE identity_memberships SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`)
          .run(params.status, params.nowIso, params.tenantId, member.membership_id);
      }
      const nextUserStatus = params.status === "active" ? "active" : "disabled";
      this.db
        .prepare(`UPDATE users SET status = ? WHERE tenant_id = ? AND id = ?`)
        .run(nextUserStatus, params.tenantId, member.user_id);

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "member.status_changed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          member_user_id: member.user_id,
          from_status: member.membership_status,
          to_status: params.status,
          reason: params.reason,
        },
        occurred_at: params.nowIso,
      });
      return this.getMemberSync(params.tenantId, member.user_id, params.nowIso)!;
    });
  }

  async listMemberRoles(tenantId: string, userId: string): Promise<RoleBindingRow[]> {
    this.assertIdentitySchema();
    const rows = this.db
      .prepare(`SELECT * FROM user_role_bindings WHERE tenant_id = ? AND user_id = ? ORDER BY granted_at DESC`)
      .all(tenantId, userId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      user_id: String(r.user_id),
      role_key: r.role_key as HumanRbacRole,
      granted_by_user_id: r.granted_by_user_id ? String(r.granted_by_user_id) : null,
      grant_source: r.grant_source as RoleGrantSource,
      grant_reason: r.grant_reason ? String(r.grant_reason) : null,
      granted_at: String(r.granted_at),
      expires_at: r.expires_at ? String(r.expires_at) : null,
      revoked_by_user_id: r.revoked_by_user_id ? String(r.revoked_by_user_id) : null,
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
    }));
  }

  async replaceMemberRolesAtomic(params: {
    tenantId: string;
    userId: string;
    roles: HumanRbacRole[];
    reason: string;
    expiresAt: string | null;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ member: OrganizationMemberRow; bindings: RoleBindingRow[] }> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const member = this.getMemberSync(params.tenantId, params.userId, params.nowIso);
      if (!member) {
        throw new HandrailError("NOT_FOUND", "Organization member not found");
      }
      const nextSet = new Set(params.roles);
      if (member.roles.includes("org_owner") && !nextSet.has("org_owner")) {
        const remainingOwners = this.countActiveOrgOwnersSync(params.tenantId, params.nowIso, member.user_id);
        if (remainingOwners === 0) {
          throw new HandrailError("STATE_CONFLICT", "Cannot remove org_owner from the last active organization owner");
        }
      }

      // Revoke active bindings not in the replacement set or needing updated expiry
      this.db
        .prepare(
          `UPDATE user_role_bindings
           SET revoked_by_user_id = ?, revoked_at = ?
           WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL`
        )
        .run(params.actorId, params.nowIso, params.tenantId, member.user_id);

      for (const roleKey of params.roles) {
        this.db
          .prepare(
            `INSERT INTO user_role_bindings (
               id, tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at, expires_at
             ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?)`
          )
          .run(
            randomUUID(),
            params.tenantId,
            member.user_id,
            roleKey,
            params.actorId,
            params.reason,
            params.nowIso,
            params.expiresAt
          );
      }

      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => nextSet.has(r)) ?? "auditor";
      this.db
        .prepare(`UPDATE users SET role = ? WHERE tenant_id = ? AND id = ?`)
        .run(primaryRole, params.tenantId, member.user_id);

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "member.roles_updated",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          member_user_id: member.user_id,
          previous_roles: member.roles,
          new_roles: params.roles,
          expires_at: params.expiresAt,
          reason: params.reason,
        },
        occurred_at: params.nowIso,
      });

      const updatedMember = this.getMemberSync(params.tenantId, member.user_id, params.nowIso)!;
      const rows = this.db
        .prepare(`SELECT * FROM user_role_bindings WHERE tenant_id = ? AND user_id = ? ORDER BY granted_at DESC`)
        .all(params.tenantId, member.user_id) as Array<Record<string, unknown>>;
      const bindings: RoleBindingRow[] = rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        user_id: String(r.user_id),
        role_key: r.role_key as HumanRbacRole,
        granted_by_user_id: r.granted_by_user_id ? String(r.granted_by_user_id) : null,
        grant_source: r.grant_source as RoleGrantSource,
        grant_reason: r.grant_reason ? String(r.grant_reason) : null,
        granted_at: String(r.granted_at),
        expires_at: r.expires_at ? String(r.expires_at) : null,
        revoked_by_user_id: r.revoked_by_user_id ? String(r.revoked_by_user_id) : null,
        revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      }));
      return { member: updatedMember, bindings };
    });
  }

  async revokeMemberRoleAtomic(params: {
    tenantId: string;
    userId: string;
    roleKey: HumanRbacRole;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ revoked: boolean; roles: HumanRbacRole[] }> {
    this.assertIdentitySchema();
    return this.runInTx(() => {
      const member = this.getMemberSync(params.tenantId, params.userId, params.nowIso);
      if (!member) {
        throw new HandrailError("NOT_FOUND", "Organization member not found");
      }
      if (params.roleKey === "org_owner" && member.roles.includes("org_owner")) {
        const remainingOwners = this.countActiveOrgOwnersSync(params.tenantId, params.nowIso, member.user_id);
        if (remainingOwners === 0) {
          throw new HandrailError("STATE_CONFLICT", "Cannot revoke org_owner from the last active organization owner");
        }
      }
      const res = this.db
        .prepare(
          `UPDATE user_role_bindings
           SET revoked_by_user_id = ?, revoked_at = ?
           WHERE tenant_id = ? AND user_id = ? AND role_key = ? AND revoked_at IS NULL`
        )
        .run(params.actorId, params.nowIso, params.tenantId, member.user_id, params.roleKey);
      const revoked = Number(res.changes) > 0;
      const remainingRoles = this.getActiveRolesForUserSync(params.tenantId, member.user_id, params.nowIso);
      if (revoked) {
        const nextPrimary = HUMAN_ROLE_PRIORITY.find((r) => remainingRoles.includes(r)) ?? "auditor";
        this.db
          .prepare(`UPDATE users SET role = ? WHERE tenant_id = ? AND id = ?`)
          .run(nextPrimary, params.tenantId, member.user_id);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.tenantId,
          event_type: "member.role_revoked",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: {
            member_user_id: member.user_id,
            revoked_role: params.roleKey,
            remaining_roles: remainingRoles,
            reason: params.reason,
          },
          occurred_at: params.nowIso,
        });
      }
      return { revoked, roles: remainingRoles };
    });
  }

  async appendTenantAuditEvent(ev: AuditEventAppendInput): Promise<void> {
    this.runInTx(() => {
      this.appendAuditSync(ev);
    });
  }

  async listOrganizationAuditPage(
    tenantId: string,
    cursor?: number,
    limit = 50
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows =
      cursor !== undefined
        ? (this.db
            .prepare(
              `SELECT * FROM audit_events
               WHERE tenant_id = ? AND aggregate_id = ? AND sequence > ?
               ORDER BY sequence ASC LIMIT ?`
            )
            .all(tenantId, tenantId, cursor, safeLimit + 1) as Array<Record<string, unknown>>)
        : (this.db
            .prepare(
              `SELECT * FROM audit_events
               WHERE tenant_id = ? AND aggregate_id = ?
               ORDER BY sequence ASC LIMIT ?`
            )
            .all(tenantId, tenantId, safeLimit + 1) as Array<Record<string, unknown>>);
    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    const events: AuditEventRow[] = slice.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      hash_version: (r.hash_version === "v2" ? "v2" : "v1") as AuditEventHashVersion,
      event_type: String(r.event_type),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      prev_hash: r.prev_hash ? String(r.prev_hash) : null,
      digest: String(r.digest),
      occurred_at: String(r.occurred_at),
    }));
    return {
      events,
      nextCursor: hasMore ? events[events.length - 1].sequence : null,
    };
  }

  async listEnvironments(tenantId: string): Promise<EnvironmentRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM environments WHERE tenant_id = ? ORDER BY name ASC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      name: String(r.name),
      write_enabled: Number(r.write_enabled) === 1,
      kill_switch_state: Number(r.kill_switch_state) === 1,
      kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
      updated_at: String(r.updated_at),
    }));
  }

  async createEnvironmentAtomic(params: {
    environment: EnvironmentRow;
    initialPolicy?: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<EnvironmentRow> {
    return this.runInTx(() => {
      try {
        this.db
          .prepare(
            `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            params.environment.id,
            params.environment.tenant_id,
            params.environment.name,
            params.environment.write_enabled ? 1 : 0,
            params.environment.kill_switch_state ? 1 : 0,
            params.environment.kill_switch_reason,
            params.environment.updated_at
          );
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
          throw new HandrailError("STATE_CONFLICT", `Environment '${params.environment.name}' already exists`);
        }
        throw err;
      }

      if (params.initialPolicy) {
        const p = params.initialPolicy;
        this.db
          .prepare(
            `INSERT INTO policy_versions
             (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            p.id,
            p.tenant_id,
            p.environment_id,
            p.version,
            p.digest,
            canonicalizeJson(p.rules),
            p.signature,
            p.kid,
            p.valid_until,
            p.published_by,
            p.published_at
          );
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.environment.tenant_id,
        aggregate_id: params.environment.tenant_id,
        event_type: "environment.created",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          environment_id: params.environment.id,
          name: params.environment.name,
          write_enabled: params.environment.write_enabled,
        },
        occurred_at: params.nowIso,
      });

      return params.environment;
    });
  }

  async listEdgeGateways(tenantId: string): Promise<EdgeGatewayRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM edge_gateways WHERE tenant_id = ? ORDER BY last_heartbeat_at DESC, edge_name ASC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      edge_name: String(r.edge_name),
      bundle_version: Number(r.bundle_version),
      last_heartbeat_at: r.last_heartbeat_at ? String(r.last_heartbeat_at) : null,
      status: String(r.status),
    }));
  }

  async registerAgentClientAtomic(params: {
    agent: AgentClientRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AgentClientRow> {
    return this.runInTx(() => {
      const a = params.agent;
      try {
      if (this.hasAgentSodSchema) {
        this.db
          .prepare(
            `INSERT INTO agent_clients
             (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_by_user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            a.id,
            a.tenant_id,
            a.environment_id,
            a.client_id,
            a.key_id,
            a.token_hash,
            a.audience,
            canonicalizeJson(a.scopes),
            a.expires_at,
            a.revoked_at,
            a.created_by_user_id ?? params.actorId,
            a.created_at
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO agent_clients
             (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            a.id,
            a.tenant_id,
            a.environment_id,
            a.client_id,
            a.key_id,
            a.token_hash,
            a.audience,
            canonicalizeJson(a.scopes),
            a.expires_at,
            a.revoked_at,
            a.created_at
          );
      }
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
          throw new HandrailError("STATE_CONFLICT", `Agent client '${a.client_id}' already exists`);
        }
        throw err;
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: a.tenant_id,
        aggregate_id: a.tenant_id,
        event_type: "agent.registered",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          agent_id: a.id,
          client_id: a.client_id,
          key_id: a.key_id,
          environment_id: a.environment_id,
          scopes: a.scopes,
          expires_at: a.expires_at,
        },
        occurred_at: params.nowIso,
      });

      return a;
    });
  }

  async listExecutionRecords(tenantId: string, proposalId: string): Promise<ExecutionRecordRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM execution_records WHERE tenant_id = ? AND proposal_id = ? ORDER BY created_at ASC`)
      .all(tenantId, proposalId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      lease_id: String(r.lease_id),
      epoch: Number(r.epoch),
      status: String(r.status),
      receipt_id: r.receipt_id ? String(r.receipt_id) : null,
      affected_row_count: Number(r.affected_row_count),
      effect_digest: r.effect_digest ? String(r.effect_digest) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      created_at: String(r.created_at),
    }));
  }

  async listExecutionAttempts(tenantId: string, proposalId: string): Promise<ExecutionAttemptRow[]> {
    if (!this.hasV2Schema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM execution_attempts WHERE tenant_id = ? AND proposal_id = ? ORDER BY started_at ASC`)
      .all(tenantId, proposalId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      outbox_id: String(r.outbox_id),
      edge_id: String(r.edge_id),
      lease_id: String(r.lease_id),
      lease_token: String(r.lease_token),
      lease_epoch: Number(r.lease_epoch),
      status: String(r.status) as ExecutionAttemptRow["status"],
      verification_status: String(r.verification_status) as ExecutionAttemptRow["verification_status"],
      target_receipt_digest: r.target_receipt_digest ? String(r.target_receipt_digest) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      started_at: String(r.started_at),
      finished_at: r.finished_at ? String(r.finished_at) : null,
    }));
  }

  async listCompensationRecords(tenantId: string, proposalId: string): Promise<CompensationRecordRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM compensation_records WHERE tenant_id = ? AND proposal_id = ? ORDER BY created_at ASC`)
      .all(tenantId, proposalId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      status: String(r.status) as CompensationRecordRow["status"],
      changed_columns: JSON.parse(String(r.changed_columns_json)) as string[],
      undo_digest: r.undo_digest ? String(r.undo_digest) : null,
      blocked_reason: r.blocked_reason ? String(r.blocked_reason) : null,
      actor_id: String(r.actor_id),
      created_at: String(r.created_at),
    }));
  }

  async provisionOrganizationAtomic(params: {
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
  }> {
    return this.runInTx(() => {
      this.db
        .prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, ?, 'active', ?)`)
        .run(params.organizationId, params.name, params.region, params.nowIso);
      this.db
        .prepare(
          `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
           VALUES (?, ?, 'shared_rls', ?, 'active', ?)`
        )
        .run(params.tenantId, params.organizationId, params.retentionDays, params.nowIso);

      this.db
        .prepare(
          `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
           VALUES (?, ?, ?, 'org_owner', 'active', ?, NULL, ?)`
        )
        .run(
          params.creatorUserId,
          params.tenantId,
          params.creatorSubject,
          params.creatorMfaVerified ? 1 : 0,
          params.nowIso
        );

      if (this.hasIdentitySchema) {
        this.db
          .prepare(
            `INSERT INTO organization_lifecycle
             (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
             VALUES (?, ?, 'active', ?, 0, NULL, ?, ?)`
          )
          .run(params.tenantId, params.organizationId, params.idpIssuer, params.creatorUserId, params.nowIso);
        if (params.creatorIdentityId) {
          this.db
            .prepare(
              `INSERT INTO identity_memberships (id, tenant_id, identity_id, user_id, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'active', ?, ?)`
            )
            .run(randomUUID(), params.tenantId, params.creatorIdentityId, params.creatorUserId, params.nowIso, params.nowIso);
        }
        this.db
          .prepare(
            `INSERT INTO user_role_bindings
             (id, tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at)
             VALUES (?, ?, ?, 'org_owner', ?, 'provisioning', 'Organization creator', ?)`
          )
          .run(randomUUID(), params.tenantId, params.creatorUserId, params.creatorUserId, params.nowIso);
      }

      this.db
        .prepare(
          `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.defaultEnv.id,
          params.tenantId,
          params.defaultEnv.name,
          params.defaultEnv.write_enabled ? 1 : 0,
          0,
          null,
          params.nowIso
        );

      const act = params.defaultAction;
      this.db
        .prepare(
          `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          act.id,
          params.tenantId,
          act.action_name,
          act.version,
          canonicalizeJson(act.definition),
          act.max_rows,
          act.enabled ? 1 : 0,
          act.created_at
        );

      const pol = params.defaultPolicy;
      this.db
        .prepare(
          `INSERT INTO policy_versions
           (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          pol.id,
          params.tenantId,
          pol.environment_id,
          pol.version,
          pol.digest,
          canonicalizeJson(pol.rules),
          pol.signature,
          pol.kid,
          pol.valid_until,
          pol.published_by,
          pol.published_at
        );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "organization.provisioned",
        actor_id: params.creatorUserId,
        actor_role: "org_owner",
        payload: {
          organization_id: params.organizationId,
          name: params.name,
          region: params.region,
          default_environment: params.defaultEnv.name,
          write_enabled: params.defaultEnv.write_enabled,
        },
        occurred_at: params.nowIso,
      });

      const profile: OrganizationProfileRow = {
        tenant_id: params.tenantId,
        organization_id: params.organizationId,
        name: params.name,
        region: params.region,
        isolation_mode: "shared_rls",
        retention_days: params.retentionDays,
        lifecycle_status: "active",
        idp_issuer: params.idpIssuer,
        legal_hold: false,
        closed_at: null,
        created_at: params.nowIso,
        updated_at: params.nowIso,
      };
      const membership: IdentityOrganizationSummary = {
        tenant_id: params.tenantId,
        organization_id: params.organizationId,
        organization_name: params.name,
        region: params.region,
        lifecycle_status: "active",
        user_id: params.creatorUserId,
        membership_status: "active",
        roles: ["org_owner"],
      };
      return { profile, membership, environment: params.defaultEnv };
    });
  }

  private mapEdgeCredential(r: Record<string, unknown>): EdgeCredentialRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      edge_id: String(r.edge_id),
      edge_name: String(r.edge_name),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      shadow_only: Number(r.shadow_only) === 1,
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: String(r.created_at),
    };
  }

  async enrollEdgeCredentialAtomic(params: {
    credential: EdgeCredentialRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<EdgeCredentialRow> {
    if (!this.hasEdgeCredentialsSchema) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Edge credentials schema is not applied");
    }
    const c = params.credential;
    return this.runInTx(() => {
      try {
        this.db
          .prepare(
            `INSERT INTO edge_credentials
             (id, tenant_id, environment_id, edge_id, edge_name, key_id, token_hash, shadow_only, expires_at, revoked_at, created_by_user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            c.id,
            c.tenant_id,
            c.environment_id,
            c.edge_id,
            c.edge_name,
            c.key_id,
            c.token_hash,
            c.shadow_only ? 1 : 0,
            c.expires_at,
            c.revoked_at,
            c.created_by_user_id,
            c.created_at
          );
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
          throw new HandrailError("STATE_CONFLICT", `Edge '${c.edge_name}' is already enrolled`);
        }
        throw err;
      }

      this.db
        .prepare(
          `INSERT INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
           VALUES (?, ?, ?, ?, 0, NULL, 'enrolled')
           ON CONFLICT (id) DO UPDATE SET edge_name = excluded.edge_name, status = 'enrolled'`
        )
        .run(c.edge_id, c.tenant_id, c.environment_id, c.edge_name);

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: c.tenant_id,
        aggregate_id: c.tenant_id,
        event_type: "edge.enrolled",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          credential_id: c.id,
          edge_id: c.edge_id,
          edge_name: c.edge_name,
          environment_id: c.environment_id,
          shadow_only: c.shadow_only,
          expires_at: c.expires_at,
        },
        occurred_at: params.nowIso,
      });

      return c;
    });
  }

  async findEdgeCredentialByKeyId(keyId: string): Promise<EdgeCredentialRow | null> {
    if (!this.hasEdgeCredentialsSchema) return null;
    const row = this.db
      .prepare(`SELECT * FROM edge_credentials WHERE key_id = ? LIMIT 1`)
      .get(keyId) as Record<string, unknown> | undefined;
    return row ? this.mapEdgeCredential(row) : null;
  }

  async listEdgeCredentials(tenantId: string): Promise<EdgeCredentialRow[]> {
    if (!this.hasEdgeCredentialsSchema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM edge_credentials WHERE tenant_id = ? ORDER BY created_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEdgeCredential(r));
  }

  async revokeEdgeCredentialAtomic(params: {
    tenantId: string;
    credentialId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<EdgeCredentialRow | null> {
    if (!this.hasEdgeCredentialsSchema) return null;
    return this.runInTx(() => {
      const existing = this.db
        .prepare(`SELECT * FROM edge_credentials WHERE tenant_id = ? AND (id = ? OR edge_id = ?) LIMIT 1`)
        .get(params.tenantId, params.credentialId, params.credentialId) as Record<string, unknown> | undefined;
      if (!existing) return null;
      const mapped = this.mapEdgeCredential(existing);
      if (mapped.revoked_at) return mapped;

      this.db
        .prepare(`UPDATE edge_credentials SET revoked_at = ? WHERE tenant_id = ? AND id = ?`)
        .run(params.nowIso, params.tenantId, mapped.id);
      this.db
        .prepare(`UPDATE edge_gateways SET status = 'revoked' WHERE tenant_id = ? AND id = ?`)
        .run(params.tenantId, mapped.edge_id);

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "edge.revoked",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          credential_id: mapped.id,
          edge_id: mapped.edge_id,
          edge_name: mapped.edge_name,
          reason: params.reason,
        },
        occurred_at: params.nowIso,
      });

      return { ...mapped, revoked_at: params.nowIso };
    });
  }

  async recordDurableUsageEvent(event: DurableUsageEventInput): Promise<{ duplicate: boolean }> {
    if (!this.hasBillingSchema) return { duplicate: false };
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO usage_ledger_events
         (id, tenant_id, idempotency_key, event_type, kind, quantity, unit, event_time, recorded_at, source, dimensions_json, schema_version, adjustment_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        event.id,
        event.tenant_id,
        event.idempotency_key,
        event.event_type,
        event.kind ?? "usage",
        event.quantity,
        event.unit,
        event.event_time,
        event.recorded_at,
        event.source,
        canonicalizeJson(event.dimensions),
        event.adjustment_reason ?? null
      );
    return { duplicate: Number(res.changes) === 0 };
  }

  async countActiveHumanSeats(tenantId: string): Promise<number | null> {
    if (!this.hasIdentitySchema) return null;
    const row = this.db.prepare(
      `SELECT COUNT(DISTINCT m.user_id) AS total
       FROM identity_memberships m
       JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
       WHERE m.tenant_id = ? AND m.status = 'active' AND u.status = 'active'`
    ).get(tenantId) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  async summarizeDurableUsage(tenantId: string, sinceIso?: string): Promise<Record<string, number>> {
    if (!this.hasBillingSchema) return {};
    const rows = sinceIso
      ? (this.db
          .prepare(
            `SELECT event_type, COALESCE(SUM(quantity), 0) AS total
             FROM usage_ledger_events
             WHERE tenant_id = ? AND event_time >= ?
             GROUP BY event_type`
          )
          .all(tenantId, sinceIso) as Array<{ event_type: string; total: number }>)
      : (this.db
          .prepare(
            `SELECT event_type, COALESCE(SUM(quantity), 0) AS total
             FROM usage_ledger_events
             WHERE tenant_id = ?
             GROUP BY event_type`
          )
          .all(tenantId) as Array<{ event_type: string; total: number }>);
    const out: Record<string, number> = {};
    for (const r of rows) {
      out[String(r.event_type)] = Number(r.total);
    }
    return out;
  }

  private static readonly ROLLBACK_SENTINEL = Symbol("rollback_transition");

  async appendAuditEvent(ev: AuditEventAppendInput): Promise<void> {
    this.runInTx(() => {
      this.appendAuditSync(ev);
    });
  }

  private assertNotificationsSchema(): void {
    if (!this.hasNotificationsSchema) {
      throw new Error("notification_envelopes schema missing; apply db/sqlite/006_durable_notification_envelopes.sql");
    }
  }

  private mapNotificationEnvelopeRow(r: Record<string, unknown>): NotificationEnvelopeRow {
    return {
      id: String(r.id),
      tenantId: String(r.tenant_id),
      kind: r.kind as NotificationEnvelopeRow["kind"],
      idempotencyKey: String(r.idempotency_key),
      kid: String(r.kid),
      ivHex: String(r.iv_hex),
      authTagHex: String(r.auth_tag_hex),
      ciphertextBase64: String(r.ciphertext_base64),
      status: r.status as NotificationEnvelopeRow["status"],
      attempts: Number(r.attempts),
      maxAttempts: Number(r.max_attempts),
      leaseId: r.lease_id ? String(r.lease_id) : null,
      leaseExpiresAt: r.lease_expires_at ? String(r.lease_expires_at) : null,
      nextAttemptAt: String(r.next_attempt_at),
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
      providerMessageId: r.provider_message_id ? String(r.provider_message_id) : null,
      lastError: r.last_error ? String(r.last_error) : null,
    };
  }

  async enqueueNotificationEnvelope(
    envelope: NotificationEnvelopeRow
  ): Promise<{ envelope: NotificationEnvelopeRow; duplicate: boolean }> {
    this.assertNotificationsSchema();
    return this.runInTx(() => {
      const res = this.db
        .prepare(
          `INSERT OR IGNORE INTO notification_envelopes (
            id, tenant_id, kind, idempotency_key, kid, iv_hex, auth_tag_hex, ciphertext_base64,
            status, attempts, max_attempts, lease_id, lease_expires_at, next_attempt_at,
            created_at, expires_at, delivered_at, last_error
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          envelope.id,
          envelope.tenantId,
          envelope.kind,
          envelope.idempotencyKey,
          envelope.kid,
          envelope.ivHex,
          envelope.authTagHex,
          envelope.ciphertextBase64,
          envelope.status,
          envelope.attempts,
          envelope.maxAttempts,
          envelope.leaseId,
          envelope.leaseExpiresAt,
          envelope.nextAttemptAt,
          envelope.createdAt,
          envelope.expiresAt,
          envelope.deliveredAt,
          envelope.lastError
        );
      const row = this.db
        .prepare(`SELECT * FROM notification_envelopes WHERE tenant_id = ? AND idempotency_key = ?`)
        .get(envelope.tenantId, envelope.idempotencyKey) as Record<string, unknown> | undefined;
      if (!row) {
        throw new Error("Notification envelope persistence failed without stored row");
      }
      return { envelope: this.mapNotificationEnvelopeRow(row), duplicate: Number(res.changes) === 0 };
    });
  }

  async claimNotificationEnvelopes(params: {
    tenantId: string;
    nowIso: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    limit: number;
  }): Promise<{ claimed: NotificationEnvelopeRow[]; expiredCount: number; failedCount: number }> {
    if (!this.hasNotificationsSchema) {
      return { claimed: [], expiredCount: 0, failedCount: 0 };
    }
    return this.runInTx(() => {
      const expiredRes = this.db
        .prepare(
          `UPDATE notification_envelopes
           SET status = 'expired', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
           WHERE tenant_id = ?
             AND (status IN ('pending', 'delivery_unknown') OR (status = 'sending' AND lease_expires_at <= ?))
             AND expires_at <= ?`
        )
        .run(params.tenantId, params.nowIso, params.nowIso);

      const failedRes = this.db
        .prepare(
          `UPDATE notification_envelopes
           SET status = 'failed', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL,
               last_error = COALESCE(last_error, 'Delivery lease expired after maximum attempts')
           WHERE tenant_id = ?
             AND status = 'sending'
             AND lease_expires_at <= ?
             AND attempts >= max_attempts`
        )
        .run(params.tenantId, params.nowIso);

      const dueRows = this.db
        .prepare(
          `SELECT id FROM notification_envelopes
           WHERE tenant_id = ?
             AND expires_at > ?
             AND attempts < max_attempts
             AND (
               (status IN ('pending', 'delivery_unknown') AND next_attempt_at <= ?)
               OR (status = 'sending' AND lease_expires_at <= ?)
             )
           ORDER BY created_at ASC, id ASC
           LIMIT ?`
        )
        .all(params.tenantId, params.nowIso, params.nowIso, params.nowIso, params.limit) as Array<{ id: string }>;

      const claimed: NotificationEnvelopeRow[] = [];
      for (const due of dueRows) {
        this.db
          .prepare(
            `UPDATE notification_envelopes
             SET status = 'sending', lease_id = ?, lease_expires_at = ?, attempts = attempts + 1
             WHERE tenant_id = ? AND id = ?`
          )
          .run(params.leaseId, params.leaseExpiresAtIso, params.tenantId, due.id);
        const updated = this.db
          .prepare(`SELECT * FROM notification_envelopes WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, due.id) as Record<string, unknown>;
        claimed.push(this.mapNotificationEnvelopeRow(updated));
      }
      return {
        claimed,
        expiredCount: Number(expiredRes.changes),
        failedCount: Number(failedRes.changes),
      };
    });
  }

  async markNotificationDelivered(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    deliveredAtIso: string;
    providerMessageId?: string | null;
  }): Promise<boolean> {
    this.assertNotificationsSchema();
    const res = this.hasNotificationRecoveryV2Schema
      ? this.db
          .prepare(
            `UPDATE notification_envelopes
             SET status = 'delivered', delivered_at = ?, provider_message_id = COALESCE(?, provider_message_id),
                 ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
             WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
          )
          .run(params.deliveredAtIso, params.providerMessageId ?? null, params.tenantId, params.id, params.leaseId)
      : this.db
          .prepare(
            `UPDATE notification_envelopes
             SET status = 'delivered', delivered_at = ?, ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
             WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
          )
          .run(params.deliveredAtIso, params.tenantId, params.id, params.leaseId);
    return Number(res.changes) === 1;
  }

  async markNotificationDeliveryUnknown(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<boolean> {
    this.assertNotificationsSchema();
    if (!this.hasNotificationRecoveryV2Schema) return false;
    const res = this.db
      .prepare(
        `UPDATE notification_envelopes
         SET status = 'delivery_unknown', lease_id = NULL, lease_expires_at = NULL,
             next_attempt_at = ?, last_error = ?
         WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
      )
      .run(params.nextAttemptAtIso, params.errorMessage, params.tenantId, params.id, params.leaseId);
    return Number(res.changes) === 1;
  }

  async markNotificationExpired(params: {
    tenantId: string;
    id: string;
    leaseId: string;
  }): Promise<boolean> {
    this.assertNotificationsSchema();
    const res = this.db
      .prepare(
        `UPDATE notification_envelopes
         SET status = 'expired', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
         WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
      )
      .run(params.tenantId, params.id, params.leaseId);
    return Number(res.changes) === 1;
  }

  async markNotificationRetryOrFailed(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<"pending" | "failed" | null> {
    this.assertNotificationsSchema();
    return this.runInTx(() => {
      const row = this.db
        .prepare(
          `SELECT attempts, max_attempts FROM notification_envelopes
           WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
        )
        .get(params.tenantId, params.id, params.leaseId) as
        | { attempts: number; max_attempts: number }
        | undefined;
      if (!row) return null;
      if (Number(row.attempts) >= Number(row.max_attempts)) {
        this.db
          .prepare(
            `UPDATE notification_envelopes
             SET status = 'failed', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL, last_error = ?
             WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
          )
          .run(params.errorMessage, params.tenantId, params.id, params.leaseId);
        return "failed";
      }
      this.db
        .prepare(
          `UPDATE notification_envelopes
           SET status = 'pending', lease_id = NULL, lease_expires_at = NULL, next_attempt_at = ?, last_error = ?
           WHERE tenant_id = ? AND id = ? AND lease_id = ? AND status = 'sending'`
        )
        .run(params.nextAttemptAtIso, params.errorMessage, params.tenantId, params.id, params.leaseId);
      return "pending";
    });
  }

  async listNotificationEnvelopes(tenantId: string, limit = 100): Promise<NotificationEnvelopeRow[]> {
    if (!this.hasNotificationsSchema) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM notification_envelopes
         WHERE tenant_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(tenantId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapNotificationEnvelopeRow(r));
  }

  private assertDurableBillingSchema(): void {
    if (!this.hasDurableBillingSchema) {
      throw new Error("Durable billing schema missing; apply db/sqlite/007_durable_billing_and_seat_caps.sql");
    }
  }

  private mapBillingPlan(r: Record<string, unknown>): BillingPlanRow {
    return {
      plan_code: String(r.plan_code),
      plan_version: Number(r.plan_version),
      display_name: String(r.display_name),
      billing_interval: (r.billing_interval === "year" ? "year" : "month"),
      currency: (String(r.currency).toUpperCase() === "USD" ? "USD" : "INR"),
      base_amount_minor: Number(r.base_amount_minor),
      per_seat_amount_minor: Number(r.per_seat_amount_minor),
      monthly_proposal_quota: Number(r.monthly_proposal_quota),
      max_active_edges: Number(r.max_active_edges),
      max_active_seats: Number(r.max_active_seats),
      evidence_retention_days: Number(r.evidence_retention_days),
      provider_plan_id: r.provider_plan_id ? String(r.provider_plan_id) : null,
      active: Number(r.active) === 1,
      target_writes_authorized: false,
    };
  }

  private mapSubscriptionRow(r: Record<string, unknown>): DurableTenantSubscriptionRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      plan_code: String(r.plan_code),
      plan_version: Number(r.plan_version),
      billing_interval: (r.billing_interval === "year" ? "year" : "month"),
      currency: (String(r.currency ?? "INR").toUpperCase() === "USD" ? "USD" : "INR"),
      base_amount_minor: Number(r.base_amount_minor ?? 0),
      per_seat_amount_minor: Number(r.per_seat_amount_minor ?? 0),
      max_active_seats: Number(r.max_active_seats ?? 10),
      monthly_proposal_quota: Number(r.monthly_proposal_quota ?? 10_000),
      state: r.state as DurableTenantSubscriptionRow["state"],
      provider: String(r.provider),
      provider_subscription_id: r.provider_subscription_id ? String(r.provider_subscription_id) : null,
      grace_until: r.grace_until ? String(r.grace_until) : null,
      current_period_start: String(r.current_period_start),
      current_period_end: String(r.current_period_end),
      disputed: Number(r.disputed ?? 0) === 1,
      cancel_at_period_end: Number(r.cancel_at_period_end ?? 0) === 1,
      cancelled_at: r.cancelled_at ? String(r.cancelled_at) : null,
      last_provider_event_at: r.last_provider_event_at ? String(r.last_provider_event_at) : null,
      last_reconciled_at: r.last_reconciled_at ? String(r.last_reconciled_at) : null,
      reconciliation_status: (String(r.reconciliation_status ?? "ok") as DurableTenantSubscriptionRow["reconciliation_status"]),
      reconcile_next_attempt_at: r.reconcile_next_attempt_at ? String(r.reconcile_next_attempt_at) : null,
      reconcile_failures: Number(r.reconcile_failures ?? 0),
      read_only_enforced: Number(r.read_only_enforced) === 1,
      target_writes_authorized: false,
      updated_at: String(r.updated_at),
    };
  }

  private getBillingPlanSync(planCode: string): BillingPlanRow {
    if (!this.hasDurableBillingSchema) {
      return FALLBACK_BILLING_PLANS[planCode] ?? FALLBACK_BILLING_PLANS.shadow_pilot_v1;
    }
    const row = this.db
      .prepare(`SELECT * FROM billing_plans WHERE plan_code = ? ORDER BY plan_version DESC LIMIT 1`)
      .get(planCode) as Record<string, unknown> | undefined;
    if (row) return this.mapBillingPlan(row);
    return FALLBACK_BILLING_PLANS[planCode] ?? FALLBACK_BILLING_PLANS.shadow_pilot_v1;
  }

  private ensureTenantSubscriptionSync(
    tenantId: string,
    plan: BillingPlanRow,
    nowIso: string
  ): DurableTenantSubscriptionRow {
    const periodEnd = new Date(Date.parse(nowIso) + 30 * 24 * 3600 * 1000).toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO tenant_subscriptions (
           id, tenant_id, plan_code, plan_version, billing_interval, currency,
           base_amount_minor, per_seat_amount_minor, max_active_seats, monthly_proposal_quota,
           state, provider, provider_subscription_id, grace_until,
           current_period_start, current_period_end, disputed, cancel_at_period_end,
           read_only_enforced, reconciliation_status, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'trialing', 'none', NULL, NULL, ?, ?, 0, 0, 0, 'ok', ?)`
      )
      .run(
        randomUUID(),
        tenantId,
        plan.plan_code,
        plan.plan_version,
        plan.billing_interval,
        plan.currency,
        plan.base_amount_minor,
        plan.per_seat_amount_minor,
        plan.max_active_seats,
        plan.monthly_proposal_quota,
        nowIso,
        periodEnd,
        nowIso
      );
    const row = this.db
      .prepare(`SELECT * FROM tenant_subscriptions WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown>;
    return this.mapSubscriptionRow(row);
  }

  hasDurableBillingStorage(): boolean {
    return this.hasDurableBillingSchema;
  }

  async listBillingPlans(): Promise<BillingPlanRow[]> {
    if (!this.hasDurableBillingSchema) return Object.values(FALLBACK_BILLING_PLANS);
    const rows = this.db
      .prepare(`SELECT * FROM billing_plans WHERE active = 1 ORDER BY base_amount_minor ASC, plan_code ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.length > 0 ? rows.map((r) => this.mapBillingPlan(r)) : Object.values(FALLBACK_BILLING_PLANS);
  }

  async getOrCreateTenantSubscription(
    tenantId: string,
    defaultPlanCode = "shadow_pilot_v1",
    nowIso = new Date().toISOString()
  ): Promise<DurableTenantSubscriptionRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const plan = this.getBillingPlanSync(defaultPlanCode);
      return this.ensureTenantSubscriptionSync(tenantId, plan, nowIso);
    });
  }

  async lookupTenantByProviderSubscription(
    provider: string,
    providerSubscriptionId: string
  ): Promise<string | null> {
    if (!this.hasBillingSchema) return null;
    const row = this.db
      .prepare(
        `SELECT tenant_id FROM tenant_subscriptions WHERE provider = ? AND provider_subscription_id = ? LIMIT 1`
      )
      .get(provider, providerSubscriptionId) as { tenant_id?: string } | undefined;
    return row?.tenant_id ? String(row.tenant_id) : null;
  }

  async listRecentDurableUsageEvents(tenantId: string, limit = 50): Promise<DurableUsageEventRow[]> {
    if (!this.hasBillingSchema) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM usage_ledger_events WHERE tenant_id = ? ORDER BY event_time DESC, recorded_at DESC LIMIT ?`
      )
      .all(tenantId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      idempotency_key: String(r.idempotency_key),
      event_type: String(r.event_type),
      kind: (r.kind === "adjustment" ? "adjustment" : "usage"),
      quantity: Number(r.quantity),
      unit: String(r.unit),
      event_time: String(r.event_time),
      recorded_at: String(r.recorded_at),
      source: String(r.source),
      dimensions: JSON.parse(String(r.dimensions_json ?? "{}")) as Record<string, string | number | boolean>,
      schema_version: Number(r.schema_version ?? 1),
      adjustment_reason: r.adjustment_reason ? String(r.adjustment_reason) : null,
    }));
  }

  async applyBillingWebhookAtomic(input: BillingWebhookApplyInput): Promise<{
    duplicate: boolean;
    ignoredOutOfOrder: boolean;
    subscription: DurableTenantSubscriptionRow;
    invoice: BillingInvoiceRow | null;
  }> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
      const current = this.ensureTenantSubscriptionSync(input.tenant_id, defaultPlan, input.nowIso);

      const dedupeRes = this.db
        .prepare(
          `INSERT OR IGNORE INTO billing_webhook_dedupe (provider, provider_event_id, tenant_id, event_type, processed_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(input.provider, input.provider_event_id, input.tenant_id, input.event_type, input.nowIso);
      if (Number(dedupeRes.changes) === 0) {
        return { duplicate: true, ignoredOutOfOrder: false, subscription: current, invoice: null };
      }

      const targetPlan = input.plan_code
        ? this.getBillingPlanSync(input.plan_code)
        : this.getBillingPlanSync(current.plan_code);

      const computed = computeNextSubscriptionFromWebhook({ current, input, targetPlan });
      if (computed.ignoredOutOfOrder) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO billing_webhook_inbox (
               provider, provider_event_id, tenant_id, event_type, occurred_at, status, payload_json, error_message, received_at, processed_at
             ) VALUES (?, ?, ?, ?, ?, 'ignored_out_of_order', ?, 'Event predates last_provider_event_at', ?, ?)`
          )
          .run(
            input.provider,
            input.provider_event_id,
            input.tenant_id,
            input.event_type,
            input.occurred_at,
            canonicalizeJson(input.payload_json ?? {}),
            input.nowIso,
            input.nowIso
          );
        return { duplicate: false, ignoredOutOfOrder: true, subscription: current, invoice: null };
      }
      if (computed.conflictError) {
        throw new HandrailError("STATE_CONFLICT", computed.conflictError);
      }

      const next = computed.next;
      this.db
        .prepare(
          `UPDATE tenant_subscriptions
           SET plan_code = ?, plan_version = ?, billing_interval = ?, currency = ?,
               base_amount_minor = ?, per_seat_amount_minor = ?, max_active_seats = ?,
               monthly_proposal_quota = ?, state = ?, provider = ?,
               provider_subscription_id = ?, grace_until = ?,
               current_period_start = ?, current_period_end = ?,
               disputed = ?, cancel_at_period_end = ?, cancelled_at = ?,
               last_provider_event_at = ?, read_only_enforced = ?, updated_at = ?
           WHERE tenant_id = ?`
        )
        .run(
          next.plan_code,
          next.plan_version,
          next.billing_interval,
          next.currency,
          next.base_amount_minor,
          next.per_seat_amount_minor,
          next.max_active_seats,
          next.monthly_proposal_quota,
          next.state,
          next.provider,
          next.provider_subscription_id,
          next.grace_until,
          next.current_period_start,
          next.current_period_end,
          next.disputed ? 1 : 0,
          next.cancel_at_period_end ? 1 : 0,
          next.cancelled_at,
          next.last_provider_event_at,
          next.read_only_enforced ? 1 : 0,
          next.updated_at,
          input.tenant_id
        );

      let invoice: BillingInvoiceRow | null = null;
      if (input.invoice) {
        const inv = input.invoice;
        this.db
          .prepare(
            `INSERT INTO billing_invoices (
               id, tenant_id, provider, provider_invoice_id, amount_minor, currency, status, period_start, period_end, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (provider, provider_invoice_id) DO UPDATE SET status = excluded.status`
          )
          .run(
            randomUUID(),
            input.tenant_id,
            input.provider,
            inv.provider_invoice_id,
            inv.amount_minor,
            inv.currency.toUpperCase(),
            inv.status,
            inv.period_start,
            inv.period_end,
            input.nowIso
          );
        const invRow = this.db
          .prepare(`SELECT * FROM billing_invoices WHERE provider = ? AND provider_invoice_id = ?`)
          .get(input.provider, inv.provider_invoice_id) as Record<string, unknown> | undefined;
        if (invRow) {
          invoice = {
            id: String(invRow.id),
            tenant_id: String(invRow.tenant_id),
            provider: String(invRow.provider),
            provider_invoice_id: String(invRow.provider_invoice_id),
            amount_minor: Number(invRow.amount_minor),
            currency: String(invRow.currency).toUpperCase(),
            status: invRow.status as BillingInvoiceRow["status"],
            period_start: String(invRow.period_start),
            period_end: String(invRow.period_end),
            created_at: String(invRow.created_at),
          };
        }
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO billing_webhook_inbox (
             provider, provider_event_id, tenant_id, event_type, occurred_at, status, payload_json, received_at, processed_at
           ) VALUES (?, ?, ?, ?, ?, 'processed', ?, ?, ?)`
        )
        .run(
          input.provider,
          input.provider_event_id,
          input.tenant_id,
          input.event_type,
          input.occurred_at,
          canonicalizeJson(input.payload_json ?? {}),
          input.nowIso,
          input.nowIso
        );

      this.db
        .prepare(
          `INSERT INTO billing_audit_events (
             id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
             plan_code, plan_version, details_json, occurred_at, recorded_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          input.tenant_id,
          input.event_type,
          input.provider,
          input.provider_event_id,
          current.state,
          next.state,
          next.plan_code,
          next.plan_version,
          canonicalizeJson({
            invoice_id: invoice?.provider_invoice_id ?? null,
            read_only_enforced: next.read_only_enforced,
            target_writes_authorized: false,
          }),
          input.occurred_at,
          input.nowIso
        );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: input.tenant_id,
        aggregate_id: input.tenant_id,
        event_type: `billing.${input.event_type}`,
        actor_id: `billing:${input.provider}`,
        actor_role: "system",
        payload: {
          provider: input.provider,
          provider_event_id: input.provider_event_id,
          from_state: current.state,
          to_state: next.state,
          plan_code: next.plan_code,
          target_writes_authorized: false,
        },
        occurred_at: input.nowIso,
      });

      return { duplicate: false, ignoredOutOfOrder: false, subscription: next, invoice };
    });
  }

  async sweepExpiredSubscriptionGrace(
    tenantId: string,
    nowIso: string
  ): Promise<DurableTenantSubscriptionRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
      const current = this.ensureTenantSubscriptionSync(tenantId, defaultPlan, nowIso);
      if (current.state === "grace_period" && current.grace_until && current.grace_until <= nowIso) {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions SET state = 'suspended', read_only_enforced = 1, updated_at = ? WHERE tenant_id = ?`
          )
          .run(nowIso, tenantId);
        this.db
          .prepare(
            `INSERT INTO billing_audit_events (
               id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
               plan_code, plan_version, details_json, occurred_at, recorded_at
             ) VALUES (?, ?, 'subscription.grace_expired', ?, NULL, 'grace_period', 'suspended', ?, ?, ?, ?, ?)`
          )
          .run(
            randomUUID(),
            tenantId,
            current.provider,
            current.plan_code,
            current.plan_version,
            canonicalizeJson({ reason: "Grace period expired", target_writes_authorized: false }),
            nowIso,
            nowIso
          );
        const updated = this.db
          .prepare(`SELECT * FROM tenant_subscriptions WHERE tenant_id = ?`)
          .get(tenantId) as Record<string, unknown>;
        return this.mapSubscriptionRow(updated);
      }
      return current;
    });
  }

  async reserveDurableQuota(params: {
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
  }> {
    this.assertDurableBillingSchema();
    if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
      throw new HandrailError("INVALID_REQUEST", "Quota reservation quantity must be positive");
    }
    return this.runInTx(() => {
      const sumRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(
             CASE
               WHEN status = 'reserved' THEN reserved_quantity
               WHEN status = 'settled' THEN settled_quantity
               ELSE 0
             END
           ), 0) AS committed
           FROM quota_reservations
           WHERE tenant_id = ? AND metric = ? AND period_key = ?`
        )
        .get(params.tenantId, params.metric, params.periodKey) as { committed: number } | undefined;
      const committed = Number(sumRow?.committed ?? 0);
      if (committed + params.quantity > params.limit) {
        return { allowed: false, committed, readOnlyFallback: true };
      }
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO quota_reservations (
             id, tenant_id, metric, period_key, reserved_quantity, settled_quantity, status, created_at, settled_at
           ) VALUES (?, ?, ?, ?, ?, 0, 'reserved', ?, NULL)`
        )
        .run(id, params.tenantId, params.metric, params.periodKey, params.quantity, params.nowIso);
      return {
        allowed: true,
        committed: committed + params.quantity,
        readOnlyFallback: false,
        reservation: {
          id,
          tenant_id: params.tenantId,
          metric: params.metric,
          period_key: params.periodKey,
          reserved_quantity: params.quantity,
          settled_quantity: 0,
          status: "reserved",
          created_at: params.nowIso,
          settled_at: null,
        },
      };
    });
  }

  async settleDurableQuota(params: {
    tenantId: string;
    reservationId: string;
    actualQuantity: number;
    nowIso: string;
  }): Promise<DurableQuotaReservationRow> {
    this.assertDurableBillingSchema();
    if (!Number.isFinite(params.actualQuantity) || params.actualQuantity < 0) {
      throw new HandrailError("INVALID_REQUEST", "Settled quantity must be non-negative");
    }
    return this.runInTx(() => {
      const r = this.db
        .prepare(`SELECT * FROM quota_reservations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.reservationId) as Record<string, unknown> | undefined;
      if (!r) throw new HandrailError("NOT_FOUND", "Quota reservation not found");
      if (String(r.status) !== "reserved") {
        throw new HandrailError("STATE_CONFLICT", `Reservation is already '${String(r.status)}'`);
      }
      if (params.actualQuantity > Number(r.reserved_quantity)) {
        throw new HandrailError("INVALID_REQUEST", "Settled quantity cannot exceed reserved quantity");
      }
      this.db
        .prepare(
          `UPDATE quota_reservations SET status = 'settled', settled_quantity = ?, settled_at = ? WHERE tenant_id = ? AND id = ?`
        )
        .run(params.actualQuantity, params.nowIso, params.tenantId, params.reservationId);
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        metric: String(r.metric),
        period_key: String(r.period_key),
        reserved_quantity: Number(r.reserved_quantity),
        settled_quantity: params.actualQuantity,
        status: "settled",
        created_at: String(r.created_at),
        settled_at: params.nowIso,
      };
    });
  }

  async releaseDurableQuota(params: {
    tenantId: string;
    reservationId: string;
    nowIso: string;
  }): Promise<DurableQuotaReservationRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const res = this.db
        .prepare(
          `UPDATE quota_reservations SET status = 'released', settled_quantity = 0, settled_at = ?
           WHERE tenant_id = ? AND id = ? AND status = 'reserved'`
        )
        .run(params.nowIso, params.tenantId, params.reservationId);
      if (Number(res.changes) !== 1) {
        throw new HandrailError("STATE_CONFLICT", "Reservation not found or already finalized");
      }
      const r = this.db
        .prepare(`SELECT * FROM quota_reservations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.reservationId) as Record<string, unknown>;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        metric: String(r.metric),
        period_key: String(r.period_key),
        reserved_quantity: Number(r.reserved_quantity),
        settled_quantity: 0,
        status: "released",
        created_at: String(r.created_at),
        settled_at: params.nowIso,
      };
    });
  }

  async getCommittedDurableQuota(tenantId: string, metric: string, periodKey: string): Promise<number> {
    if (!this.hasDurableBillingSchema) return 0;
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(
           CASE
             WHEN status = 'reserved' THEN reserved_quantity
             WHEN status = 'settled' THEN settled_quantity
             ELSE 0
           END
         ), 0) AS committed
         FROM quota_reservations
         WHERE tenant_id = ? AND metric = ? AND period_key = ?`
      )
      .get(tenantId, metric, periodKey) as { committed: number } | undefined;
    return Number(row?.committed ?? 0);
  }

  async listBillingInvoices(tenantId: string, limit = 50): Promise<BillingInvoiceRow[]> {
    if (!this.hasDurableBillingSchema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM billing_invoices WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      provider: String(r.provider),
      provider_invoice_id: String(r.provider_invoice_id),
      amount_minor: Number(r.amount_minor),
      currency: String(r.currency).toUpperCase(),
      status: r.status as BillingInvoiceRow["status"],
      period_start: String(r.period_start),
      period_end: String(r.period_end),
      created_at: String(r.created_at),
    }));
  }

  async listBillingAuditEvents(tenantId: string, limit = 100): Promise<BillingAuditEventRow[]> {
    if (!this.hasDurableBillingSchema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM billing_audit_events WHERE tenant_id = ? ORDER BY recorded_at DESC LIMIT ?`)
      .all(tenantId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      event_type: String(r.event_type),
      provider: String(r.provider),
      provider_event_id: r.provider_event_id ? String(r.provider_event_id) : null,
      from_state: r.from_state ? String(r.from_state) : null,
      to_state: r.to_state ? String(r.to_state) : null,
      plan_code: String(r.plan_code),
      plan_version: Number(r.plan_version),
      details: JSON.parse(String(r.details_json ?? "{}")) as Record<string, unknown>,
      occurred_at: String(r.occurred_at),
      recorded_at: String(r.recorded_at),
    }));
  }

  async recordSubscriptionCheckoutPending(params: {
    tenantId: string;
    provider: string;
    providerSubscriptionId: string;
    planCode: string;
    planVersion: number;
    currency: "INR" | "USD";
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
      const current = this.ensureTenantSubscriptionSync(params.tenantId, defaultPlan, params.nowIso);
      this.db
        .prepare(
          `UPDATE tenant_subscriptions SET provider = ?, provider_subscription_id = ?, updated_at = ? WHERE tenant_id = ?`
        )
        .run(params.provider, params.providerSubscriptionId, params.nowIso, params.tenantId);
      this.db
        .prepare(
          `INSERT INTO billing_audit_events (
             id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
             plan_code, plan_version, details_json, occurred_at, recorded_at
           ) VALUES (?, ?, 'checkout.initiated', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          params.tenantId,
          params.provider,
          params.providerSubscriptionId,
          current.state,
          current.state,
          params.planCode,
          params.planVersion,
          canonicalizeJson({ currency: params.currency, actor_id: params.actorId, target_writes_authorized: false }),
          params.nowIso,
          params.nowIso
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "billing.checkout_initiated",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          provider: params.provider,
          provider_subscription_id: params.providerSubscriptionId,
          requested_plan: params.planCode,
          target_writes_authorized: false,
        },
        occurred_at: params.nowIso,
      });
      const updated = this.db
        .prepare(`SELECT * FROM tenant_subscriptions WHERE tenant_id = ?`)
        .get(params.tenantId) as Record<string, unknown>;
      return this.mapSubscriptionRow(updated);
    });
  }

  async recordSubscriptionReconciliation(params: {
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
  }): Promise<DurableTenantSubscriptionRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
      const current = this.ensureTenantSubscriptionSync(params.tenantId, defaultPlan, params.nowIso);
      const targetPlan = params.planCode
        ? this.getBillingPlanSync(params.planCode)
        : this.getBillingPlanSync(current.plan_code);
      const effectiveState = current.disputed || current.state === "cancelled" ? current.state : params.providerState;
      const readOnly = effectiveState === "suspended" || effectiveState === "cancelled";
      if (this.hasBillingReconcileBackoffSchema) {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions
             SET state = ?, plan_code = ?, plan_version = ?, max_active_seats = ?,
                 monthly_proposal_quota = ?, read_only_enforced = ?,
                 current_period_start = COALESCE(?, current_period_start),
                 current_period_end = COALESCE(?, current_period_end),
                 cancel_at_period_end = COALESCE(?, cancel_at_period_end),
                 last_reconciled_at = ?, reconciliation_status = ?,
                 reconcile_next_attempt_at = NULL, reconcile_failures = 0, updated_at = ?
             WHERE tenant_id = ?`
          )
          .run(
            effectiveState,
            targetPlan.plan_code,
            targetPlan.plan_version,
            targetPlan.max_active_seats,
            targetPlan.monthly_proposal_quota,
            readOnly ? 1 : 0,
            params.currentPeriodStart ?? null,
            params.currentPeriodEnd ?? null,
            params.cancelAtPeriodEnd !== undefined ? (params.cancelAtPeriodEnd ? 1 : 0) : null,
            params.nowIso,
            params.status,
            params.nowIso,
            params.tenantId
          );
      } else {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions
             SET state = ?, plan_code = ?, plan_version = ?, max_active_seats = ?,
                 monthly_proposal_quota = ?, read_only_enforced = ?,
                 current_period_start = COALESCE(?, current_period_start),
                 current_period_end = COALESCE(?, current_period_end),
                 cancel_at_period_end = COALESCE(?, cancel_at_period_end),
                 last_reconciled_at = ?, reconciliation_status = ?, updated_at = ?
             WHERE tenant_id = ?`
          )
          .run(
            effectiveState,
            targetPlan.plan_code,
            targetPlan.plan_version,
            targetPlan.max_active_seats,
            targetPlan.monthly_proposal_quota,
            readOnly ? 1 : 0,
            params.currentPeriodStart ?? null,
            params.currentPeriodEnd ?? null,
            params.cancelAtPeriodEnd !== undefined ? (params.cancelAtPeriodEnd ? 1 : 0) : null,
            params.nowIso,
            params.status,
            params.nowIso,
            params.tenantId
          );
      }
      this.db
        .prepare(
          `INSERT INTO billing_audit_events (
             id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
             plan_code, plan_version, details_json, occurred_at, recorded_at
           ) VALUES (?, ?, 'subscription.reconciled', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          params.tenantId,
          params.provider,
          params.providerSubscriptionId,
          current.state,
          effectiveState,
          targetPlan.plan_code,
          targetPlan.plan_version,
          canonicalizeJson({
            drifted: params.drifted,
            status: params.status,
            ...params.details,
            target_writes_authorized: false,
          }),
          params.nowIso,
          params.nowIso
        );
      const updated = this.db
        .prepare(`SELECT * FROM tenant_subscriptions WHERE tenant_id = ?`)
        .get(params.tenantId) as Record<string, unknown>;
      return this.mapSubscriptionRow(updated);
    });
  }

  async recordSubscriptionReconciliationFailure(params: {
    tenantId: string;
    provider: string;
    providerSubscriptionId: string;
    errorMessage: string;
    nextAttemptAtIso: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
      const current = this.ensureTenantSubscriptionSync(params.tenantId, defaultPlan, params.nowIso);
      if (this.hasBillingReconcileBackoffSchema) {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions
             SET reconciliation_status = 'provider_error',
                 reconcile_next_attempt_at = ?,
                 reconcile_failures = reconcile_failures + 1,
                 updated_at = ?
             WHERE tenant_id = ?`
          )
          .run(params.nextAttemptAtIso, params.nowIso, params.tenantId);
      } else {
        this.db
          .prepare(
            `UPDATE tenant_subscriptions
             SET reconciliation_status = 'provider_error', updated_at = ?
             WHERE tenant_id = ?`
          )
          .run(params.nowIso, params.tenantId);
      }
      this.db
        .prepare(
          `INSERT INTO billing_audit_events (
             id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
             plan_code, plan_version, details_json, occurred_at, recorded_at
           ) VALUES (?, ?, 'subscription.reconciliation_failed', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          params.tenantId,
          params.provider,
          params.providerSubscriptionId,
          current.state,
          current.state,
          current.plan_code,
          current.plan_version,
          canonicalizeJson({
            error: params.errorMessage.slice(0, 240),
            next_attempt_at: params.nextAttemptAtIso,
            target_writes_authorized: false,
          }),
          params.nowIso,
          params.nowIso
        );
      const updated = this.db
        .prepare(`SELECT * FROM tenant_subscriptions WHERE tenant_id = ?`)
        .get(params.tenantId) as Record<string, unknown>;
      return this.mapSubscriptionRow(updated);
    });
  }

  async requestSubscriptionCancellation(params: {
    tenantId: string;
    actorId: string;
    actorRole: string;
    cancelAtPeriodEnd: boolean;
    reason: string;
    nowIso: string;
  }): Promise<DurableTenantSubscriptionRow> {
    this.assertDurableBillingSchema();
    return this.runInTx(() => {
      const defaultPlan = this.getBillingPlanSync("shadow_pilot_v1");
      const current = this.ensureTenantSubscriptionSync(params.tenantId, defaultPlan, params.nowIso);
      const nextState = params.cancelAtPeriodEnd ? current.state : "cancelled";
      const readOnly = nextState === "cancelled" || current.read_only_enforced;
      const cancelledAt = params.cancelAtPeriodEnd ? current.cancelled_at : params.nowIso;
      this.db
        .prepare(
          `UPDATE tenant_subscriptions
           SET state = ?, read_only_enforced = ?, cancel_at_period_end = ?, cancelled_at = ?, updated_at = ?
           WHERE tenant_id = ?`
        )
        .run(nextState, readOnly ? 1 : 0, params.cancelAtPeriodEnd ? 1 : 0, cancelledAt, params.nowIso, params.tenantId);
      this.db
        .prepare(
          `INSERT INTO billing_audit_events (
             id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
             plan_code, plan_version, details_json, occurred_at, recorded_at
           ) VALUES (?, ?, 'subscription.cancellation_requested', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          params.tenantId,
          current.provider,
          current.provider_subscription_id,
          current.state,
          nextState,
          current.plan_code,
          current.plan_version,
          canonicalizeJson({
            cancel_at_period_end: params.cancelAtPeriodEnd,
            reason: params.reason,
            actor_id: params.actorId,
            target_writes_authorized: false,
          }),
          params.nowIso,
          params.nowIso
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "billing.cancellation_requested",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          cancel_at_period_end: params.cancelAtPeriodEnd,
          reason: params.reason,
          from_state: current.state,
          to_state: nextState,
          target_writes_authorized: false,
        },
        occurred_at: params.nowIso,
      });
      const updated = this.db
        .prepare(`SELECT * FROM tenant_subscriptions WHERE tenant_id = ?`)
        .get(params.tenantId) as Record<string, unknown>;
      return this.mapSubscriptionRow(updated);
    });
  }

  private mapCheckpointOutboxRow(r: Record<string, unknown>): CheckpointOutboxRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      event_id: String(r.event_id),
      event_digest: String(r.event_digest),
      hash_version: String(r.hash_version) as AuditEventHashVersion,
      commitment_nonce: String(r.commitment_nonce),
      leaf_hash: String(r.leaf_hash),
      status: String(r.status) as CheckpointOutboxStatus,
      coalesced_into_id: r.coalesced_into_id ? String(r.coalesced_into_id) : null,
      attempts: Number(r.attempts),
      next_attempt_at: String(r.next_attempt_at),
      last_error: r.last_error ? String(r.last_error) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      dispatched_at: r.dispatched_at ? String(r.dispatched_at) : null,
      acknowledged_at: r.acknowledged_at ? String(r.acknowledged_at) : null,
    };
  }

  private mapCheckpointAnchorRow(r: Record<string, unknown>): CheckpointAnchorRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      covered_from_sequence: Number(r.covered_from_sequence),
      covered_to_sequence: Number(r.covered_to_sequence),
      checkpoint_id: String(r.checkpoint_id),
      batch_id: String(r.batch_id),
      log_id: String(r.log_id),
      leaf_index: Number(r.leaf_index),
      leaf_hash: String(r.leaf_hash),
      tree_size: Number(r.tree_size),
      root_hash: String(r.root_hash),
      state: String(r.state) as CheckpointLifecycleState,
      anchored: Number(r.anchored) === 1,
      leaf_opening: JSON.parse(String(r.leaf_opening_json)) as CheckpointLeafOpeningV1,
      signed_tree_head: r.sth_json ? (JSON.parse(String(r.sth_json)) as SignedTreeHeadV1) : null,
      inclusion_proof: r.inclusion_proof_json
        ? (JSON.parse(String(r.inclusion_proof_json)) as MerkleInclusionProofV1)
        : null,
      consistency_proof: r.consistency_proof_json
        ? (JSON.parse(String(r.consistency_proof_json)) as MerkleConsistencyProofV1)
        : null,
      archive_record: r.archive_record_json
        ? (JSON.parse(String(r.archive_record_json)) as CheckpointArchiveRecordV1)
        : null,
      witness_receipt: r.witness_receipt_json
        ? (JSON.parse(String(r.witness_receipt_json)) as WitnessReceiptV1)
        : null,
      failure_reason: r.failure_reason ? String(r.failure_reason) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      anchored_at: r.anchored_at ? String(r.anchored_at) : null,
    };
  }

  async listPendingCheckpointOutbox(
    tenantId: string,
    nowIso: string,
    limit = 200
  ): Promise<CheckpointOutboxRow[]> {
    if (!this.hasCheckpointOutboxSchema) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM checkpoint_outbox
         WHERE tenant_id = ?
           AND status IN ('PENDING', 'DISPATCHED', 'DEGRADED_UNWITNESSED')
           AND next_attempt_at <= ?
         ORDER BY aggregate_id ASC, sequence ASC
         LIMIT ?`
      )
      .all(tenantId, nowIso, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCheckpointOutboxRow(r));
  }

  async getCheckpointOutboxById(
    tenantId: string,
    checkpointId: string
  ): Promise<CheckpointOutboxRow | null> {
    if (!this.hasCheckpointOutboxSchema) return null;
    const row = this.db
      .prepare(`SELECT * FROM checkpoint_outbox WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, checkpointId) as Record<string, unknown> | undefined;
    return row ? this.mapCheckpointOutboxRow(row) : null;
  }

  async claimCoalescedCheckpointBatch(params: {
    tenantId: string;
    nowIso: string;
    leaseDurationMs: number;
    limit?: number;
  }): Promise<CoalescedCheckpointBatchItem[]> {
    if (!this.hasCheckpointOutboxSchema) return [];
    return this.runInTx(() => {
      const limit = params.limit ?? 200;
      const rows = (
        this.db
          .prepare(
            `SELECT * FROM checkpoint_outbox
             WHERE tenant_id = ?
               AND status IN ('PENDING', 'DISPATCHED', 'DEGRADED_UNWITNESSED')
               AND next_attempt_at <= ?
             ORDER BY aggregate_id ASC, sequence ASC
             LIMIT ?`
          )
          .all(params.tenantId, params.nowIso, limit) as Array<Record<string, unknown>>
      ).map((r) => this.mapCheckpointOutboxRow(r));

      if (rows.length === 0) return [];

      let retentionDays: number = MIN_CONTRACTUAL_RETENTION_DAYS;
      if (this.hasDurableBillingSchema) {
        const planRow = this.db
          .prepare(
            `SELECT bp.evidence_retention_days
             FROM tenant_subscriptions ts
             JOIN billing_plans bp ON bp.plan_code = ts.plan_code AND bp.plan_version = ts.plan_version
             WHERE ts.tenant_id = ?`
          )
          .get(params.tenantId) as { evidence_retention_days?: number } | undefined;
        if (planRow?.evidence_retention_days) {
          retentionDays = Math.max(Number(planRow.evidence_retention_days), MIN_CONTRACTUAL_RETENTION_DAYS);
        }
      }

      const byAggregate = new Map<string, CheckpointOutboxRow[]>();
      for (const row of rows) {
        const list = byAggregate.get(row.aggregate_id) ?? [];
        list.push(row);
        byAggregate.set(row.aggregate_id, list);
      }

      const leaseUntil = new Date(Date.parse(params.nowIso) + params.leaseDurationMs).toISOString();
      const items: CoalescedCheckpointBatchItem[] = [];

      for (const [aggregateId, group] of byAggregate.entries()) {
        group.sort((a, b) => a.sequence - b.sequence);
        const head = group[group.length - 1];
        const coveredOutboxIds = group.map((g) => g.id);
        for (const row of group) {
          this.db
            .prepare(
              `UPDATE checkpoint_outbox
               SET status = 'DISPATCHED',
                   coalesced_into_id = ?,
                   attempts = attempts + 1,
                   next_attempt_at = ?,
                   dispatched_at = ?,
                   updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run(head.id, leaseUntil, params.nowIso, params.nowIso, params.tenantId, row.id);
        }
        items.push({
          tenantId: params.tenantId,
          aggregateId,
          headOutboxId: head.id,
          coveredOutboxIds,
          coveredFromSequence: group[0].sequence,
          coveredToSequence: head.sequence,
          leafHash: head.leaf_hash,
          retentionDays,
          opening: {
            protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
            tenantId: head.tenant_id,
            aggregateId: head.aggregate_id,
            sequence: head.sequence,
            eventDigest: head.event_digest,
            hashVersion: head.hash_version,
            checkpointId: head.id,
            nonce: head.commitment_nonce,
          },
          previousStatus: head.status,
          attempts: head.attempts + 1,
        });
      }

      return items;
    });
  }

  async recordCheckpointDispatchFailure(params: {
    tenantId: string;
    outboxIds: string[];
    error: string;
    nextAttemptAt: string;
    nowIso: string;
    freeze?: boolean;
  }): Promise<void> {
    if (!this.hasCheckpointOutboxSchema || params.outboxIds.length === 0) return;
    this.runInTx(() => {
      const targetStatus = params.freeze ? "FAILED" : "PENDING";
      for (const id of params.outboxIds) {
        this.db
          .prepare(
            `UPDATE checkpoint_outbox
             SET status = CASE WHEN status IN ('ACKNOWLEDGED', 'FAILED') THEN status ELSE ? END,
                 last_error = ?,
                 next_attempt_at = ?,
                 updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(targetStatus, params.error, params.nextAttemptAt, params.nowIso, params.tenantId, id);
      }
    });
  }

  async recordCheckpointAnchorResult(params: {
    tenantId: string;
    headOutboxId: string;
    coveredOutboxIds: string[];
    coveredFromSequence: number;
    coveredToSequence: number;
    opening: CheckpointLeafOpeningV1;
    result: CheckpointAnchorResultV1;
    nowIso: string;
    retryAtIso?: string;
  }): Promise<CheckpointAnchorRow> {
    if (!this.hasCheckpointOutboxSchema) {
      throw new HandrailError(
        "INTERNAL_ERROR",
        "Checkpoint outbox tables require migration 009_checkpoint_outbox_and_anchors.sql",
        500
      );
    }
    return this.runInTx(() => {
      const r = params.result;
      const fullyAnchored =
        r.state === "ANCHORED" &&
        r.anchored === true &&
        r.signedTreeHead !== null &&
        r.inclusionProof !== null &&
        r.archiveRecord !== null &&
        r.witnessReceipt !== null;

      const existing = this.db
        .prepare(`SELECT id, created_at FROM checkpoint_anchors WHERE tenant_id = ? AND checkpoint_id = ?`)
        .get(params.tenantId, params.headOutboxId) as { id: string; created_at: string } | undefined;
      const anchorId = existing?.id ?? randomUUID();
      const createdAt = existing?.created_at ?? params.nowIso;
      const anchoredAt = fullyAnchored ? params.nowIso : null;

      if (existing) {
        this.db
          .prepare(
            `UPDATE checkpoint_anchors
             SET batch_id = ?, log_id = ?, leaf_index = ?, leaf_hash = ?, tree_size = ?, root_hash = ?,
                 state = ?, anchored = ?, leaf_opening_json = ?, sth_json = ?, inclusion_proof_json = ?,
                 consistency_proof_json = ?, archive_record_json = ?, witness_receipt_json = ?,
                 failure_reason = ?, updated_at = ?, anchored_at = COALESCE(anchored_at, ?)
             WHERE tenant_id = ? AND id = ?`
          )
          .run(
            r.batchId,
            r.logId,
            r.leafIndex,
            r.leafHash,
            r.treeSize,
            r.rootHash,
            r.state,
            fullyAnchored ? 1 : 0,
            canonicalizeJson(params.opening),
            r.signedTreeHead ? canonicalizeJson(r.signedTreeHead) : null,
            r.inclusionProof ? canonicalizeJson(r.inclusionProof) : null,
            r.consistencyProof ? canonicalizeJson(r.consistencyProof) : null,
            r.archiveRecord ? canonicalizeJson(r.archiveRecord) : null,
            r.witnessReceipt ? canonicalizeJson(r.witnessReceipt) : null,
            r.failureReason,
            params.nowIso,
            anchoredAt,
            params.tenantId,
            anchorId
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO checkpoint_anchors (
              id, tenant_id, aggregate_id, covered_from_sequence, covered_to_sequence,
              checkpoint_id, batch_id, log_id, leaf_index, leaf_hash, tree_size, root_hash,
              state, anchored, leaf_opening_json, sth_json, inclusion_proof_json,
              consistency_proof_json, archive_record_json, witness_receipt_json,
              failure_reason, created_at, updated_at, anchored_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            anchorId,
            params.tenantId,
            params.opening.aggregateId,
            params.coveredFromSequence,
            params.coveredToSequence,
            params.headOutboxId,
            r.batchId,
            r.logId,
            r.leafIndex,
            r.leafHash,
            r.treeSize,
            r.rootHash,
            r.state,
            fullyAnchored ? 1 : 0,
            canonicalizeJson(params.opening),
            r.signedTreeHead ? canonicalizeJson(r.signedTreeHead) : null,
            r.inclusionProof ? canonicalizeJson(r.inclusionProof) : null,
            r.consistencyProof ? canonicalizeJson(r.consistencyProof) : null,
            r.archiveRecord ? canonicalizeJson(r.archiveRecord) : null,
            r.witnessReceipt ? canonicalizeJson(r.witnessReceipt) : null,
            r.failureReason,
            createdAt,
            params.nowIso,
            anchoredAt
          );
      }

      const nextStatus: CheckpointOutboxStatus = fullyAnchored
        ? "ACKNOWLEDGED"
        : r.state === "WITNESS_PENDING"
          ? "DEGRADED_UNWITNESSED"
          : r.state === "FORK_DETECTED"
            ? "FAILED"
            : "PENDING";
      const nextAttemptAt = params.retryAtIso ?? params.nowIso;

      for (const outboxId of params.coveredOutboxIds) {
        this.db
          .prepare(
            `UPDATE checkpoint_outbox
             SET status = ?,
                 coalesced_into_id = ?,
                 last_error = ?,
                 next_attempt_at = ?,
                 updated_at = ?,
                 acknowledged_at = CASE WHEN ? = 'ACKNOWLEDGED' THEN COALESCE(acknowledged_at, ?) ELSE acknowledged_at END
             WHERE tenant_id = ? AND id = ?`
          )
          .run(
            nextStatus,
            params.headOutboxId,
            fullyAnchored ? null : r.failureReason,
            nextAttemptAt,
            params.nowIso,
            nextStatus,
            params.nowIso,
            params.tenantId,
            outboxId
          );
      }

      const saved = this.db
        .prepare(`SELECT * FROM checkpoint_anchors WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, anchorId) as Record<string, unknown>;
      return this.mapCheckpointAnchorRow(saved);
    });
  }

  async listCheckpointAnchors(tenantId: string, aggregateId?: string): Promise<CheckpointAnchorRow[]> {
    if (!this.hasCheckpointOutboxSchema) return [];
    const rows = aggregateId
      ? (this.db
          .prepare(
            `SELECT * FROM checkpoint_anchors
             WHERE tenant_id = ? AND aggregate_id = ?
             ORDER BY covered_to_sequence DESC`
          )
          .all(tenantId, aggregateId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM checkpoint_anchors
             WHERE tenant_id = ?
             ORDER BY updated_at DESC`
          )
          .all(tenantId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapCheckpointAnchorRow(r));
  }

  async listCheckpointAnchorsForAggregates(tenantId: string, aggregateIds: string[]): Promise<CheckpointAnchorRow[]> {
    if (!this.hasCheckpointOutboxSchema || aggregateIds.length === 0) return [];
    const placeholders = aggregateIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM checkpoint_anchors
         WHERE tenant_id = ? AND aggregate_id IN (${placeholders})
         ORDER BY aggregate_id ASC, covered_to_sequence DESC`
      )
      .all(tenantId, ...aggregateIds) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCheckpointAnchorRow(r));
  }

  async listCheckpointOutboxForAggregates(tenantId: string, aggregateIds: string[]): Promise<CheckpointOutboxRow[]> {
    if (!this.hasCheckpointOutboxSchema || aggregateIds.length === 0) return [];
    const placeholders = aggregateIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM checkpoint_outbox
         WHERE tenant_id = ? AND aggregate_id IN (${placeholders})
         ORDER BY aggregate_id ASC, sequence ASC`
      )
      .all(tenantId, ...aggregateIds) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCheckpointOutboxRow(r));
  }

  async getMaxAnchoredTreeSize(tenantId: string): Promise<number | null> {
    if (!this.hasCheckpointOutboxSchema) return null;
    const row = this.db
      .prepare(
        `SELECT MAX(tree_size) AS max_tree_size
         FROM checkpoint_anchors
         WHERE tenant_id = ? AND anchored = 1`
      )
      .get(tenantId) as { max_tree_size?: number | null } | undefined;
    return row?.max_tree_size !== null && row?.max_tree_size !== undefined ? Number(row.max_tree_size) : null;
  }

  private mapIntegrationRow(r: Record<string, unknown>): TenantIntegrationRow {
    const rawCaps = JSON.parse(String(r.capabilities_json ?? "{}")) as Partial<IntegrationCapabilities>;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      connector_id: String(r.connector_id) as IntegrationConnectorId,
      category: String(r.category) as IntegrationCategory,
      display_name: String(r.display_name),
      version: String(r.version),
      auth_type: String(r.auth_type) as IntegrationAuthType,
      scopes: JSON.parse(String(r.scopes_json ?? "[]")) as string[],
      supported_operations: JSON.parse(String(r.supported_operations_json ?? "[]")) as string[],
      capabilities: {
        read: Boolean(rawCaps.read),
        preview: Boolean(rawCaps.preview),
        verify: Boolean(rawCaps.verify),
        mutate: false,
      },
      secret_ref: r.secret_ref ? String(r.secret_ref) : null,
      data_classification: String(r.data_classification) as IntegrationDataClassification,
      region_handling: String(r.region_handling),
      health_status: String(r.health_status) as IntegrationHealthStatus,
      last_health_check_at: r.last_health_check_at ? String(r.last_health_check_at) : null,
      last_health_detail: r.last_health_detail ? String(r.last_health_detail) : null,
      disconnected_at: r.disconnected_at ? String(r.disconnected_at) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  async listIntegrations(tenantId: string, environmentId?: string): Promise<TenantIntegrationRow[]> {
    if (!this.hasIntegrationsSchema) return [];
    const rows = environmentId
      ? (this.db
          .prepare(
            `SELECT * FROM tenant_integrations
             WHERE tenant_id = ? AND environment_id = ?
             ORDER BY created_at DESC`
          )
          .all(tenantId, environmentId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM tenant_integrations
             WHERE tenant_id = ?
             ORDER BY created_at DESC`
          )
          .all(tenantId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapIntegrationRow(r));
  }

  async getIntegrationById(tenantId: string, integrationId: string): Promise<TenantIntegrationRow | null> {
    if (!this.hasIntegrationsSchema) return null;
    const row = this.db
      .prepare(`SELECT * FROM tenant_integrations WHERE tenant_id = ? AND id = ? LIMIT 1`)
      .get(tenantId, integrationId) as Record<string, unknown> | undefined;
    return row ? this.mapIntegrationRow(row) : null;
  }

  async createIntegrationAtomic(params: {
    integration: TenantIntegrationRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<TenantIntegrationRow> {
    if (!this.hasIntegrationsSchema) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Integration registry schema is unavailable");
    }
    const i = params.integration;
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO tenant_integrations (
             id, tenant_id, environment_id, connector_id, category, display_name, version, auth_type,
             scopes_json, supported_operations_json, capabilities_json, secret_ref,
             data_classification, region_handling, health_status,
             last_health_check_at, last_health_detail, disconnected_at,
             created_by_user_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unverified', NULL, NULL, NULL, ?, ?, ?)`
        )
        .run(
          i.id,
          i.tenant_id,
          i.environment_id,
          i.connector_id,
          i.category,
          i.display_name,
          i.version,
          i.auth_type,
          canonicalizeJson(i.scopes),
          canonicalizeJson(i.supported_operations),
          canonicalizeJson({ ...i.capabilities, mutate: false }),
          i.secret_ref,
          i.data_classification,
          i.region_handling,
          i.created_by_user_id,
          i.created_at,
          i.updated_at
        );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: i.tenant_id,
        aggregate_id: i.tenant_id,
        event_type: "integration.registered",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          integration_id: i.id,
          environment_id: i.environment_id,
          connector_id: i.connector_id,
          category: i.category,
          display_name: i.display_name,
          capabilities: { ...i.capabilities, mutate: false },
          has_secret_ref: Boolean(i.secret_ref),
          health_status: "unverified",
        },
        occurred_at: params.nowIso,
      });

      const saved = this.db
        .prepare(`SELECT * FROM tenant_integrations WHERE tenant_id = ? AND id = ?`)
        .get(i.tenant_id, i.id) as Record<string, unknown>;
      return this.mapIntegrationRow(saved);
    });
  }

  async recordIntegrationHealthCheckAtomic(params: {
    tenantId: string;
    integrationId: string;
    healthStatus: IntegrationHealthStatus;
    detail: string;
    checkedAtIso: string;
    actorId: string;
    actorRole: string;
  }): Promise<TenantIntegrationRow | null> {
    if (!this.hasIntegrationsSchema) return null;
    return this.runInTx(() => {
      const existing = this.db
        .prepare(`SELECT * FROM tenant_integrations WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(params.tenantId, params.integrationId) as Record<string, unknown> | undefined;
      if (!existing) return null;
      const prev = this.mapIntegrationRow(existing);

      this.db
        .prepare(
          `UPDATE tenant_integrations
           SET health_status = ?, last_health_check_at = ?, last_health_detail = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          params.healthStatus,
          params.checkedAtIso,
          params.detail,
          params.checkedAtIso,
          params.tenantId,
          params.integrationId
        );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "integration.health_checked",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          integration_id: prev.id,
          connector_id: prev.connector_id,
          environment_id: prev.environment_id,
          previous_status: prev.health_status,
          health_status: params.healthStatus,
          detail: params.detail,
        },
        occurred_at: params.checkedAtIso,
      });

      const updated = this.db
        .prepare(`SELECT * FROM tenant_integrations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.integrationId) as Record<string, unknown>;
      return this.mapIntegrationRow(updated);
    });
  }

  async disconnectIntegrationAtomic(params: {
    tenantId: string;
    integrationId: string;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<TenantIntegrationRow | null> {
    if (!this.hasIntegrationsSchema) return null;
    return this.runInTx(() => {
      const existing = this.db
        .prepare(`SELECT * FROM tenant_integrations WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(params.tenantId, params.integrationId) as Record<string, unknown> | undefined;
      if (!existing) return null;
      const prev = this.mapIntegrationRow(existing);
      if (prev.disconnected_at) return prev;

      this.db
        .prepare(
          `UPDATE tenant_integrations
           SET health_status = 'disconnected',
               disconnected_at = ?,
               last_health_detail = ?,
               updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          params.nowIso,
          `Disconnected: ${params.reason}`,
          params.nowIso,
          params.tenantId,
          params.integrationId
        );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "integration.disconnected",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          integration_id: prev.id,
          connector_id: prev.connector_id,
          environment_id: prev.environment_id,
          display_name: prev.display_name,
          reason: params.reason,
        },
        occurred_at: params.nowIso,
      });

      const updated = this.db
        .prepare(`SELECT * FROM tenant_integrations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.integrationId) as Record<string, unknown>;
      return this.mapIntegrationRow(updated);
    });
  }

  // ---------------------------------------------------------------------------
  // Deterministic Alerts & Auditable Incidents (Slice 6)
  // ---------------------------------------------------------------------------
  private mapAlertRuleRow(r: Record<string, unknown>): AlertRuleRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: r.environment_id ? String(r.environment_id) : null,
      name: String(r.name),
      rule_type: String(r.rule_type) as AlertRuleType,
      severity: String(r.severity) as AlertSeverity,
      threshold: Number(r.threshold),
      window_minutes: Number(r.window_minutes),
      routing_channel: String(r.routing_channel),
      enabled: Number(r.enabled) === 1,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  private mapAlertInstanceRow(r: Record<string, unknown>): AlertInstanceRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: r.environment_id ? String(r.environment_id) : null,
      rule_id: r.rule_id ? String(r.rule_id) : null,
      dedupe_key: String(r.dedupe_key),
      title: String(r.title),
      summary: String(r.summary),
      severity: String(r.severity) as AlertSeverity,
      status: String(r.status) as AlertInstanceStatus,
      firing_count: Number(r.firing_count),
      first_triggered_at: String(r.first_triggered_at),
      last_triggered_at: String(r.last_triggered_at),
      acknowledged_by: r.acknowledged_by ? String(r.acknowledged_by) : null,
      acknowledged_at: r.acknowledged_at ? String(r.acknowledged_at) : null,
      silenced_until: r.silenced_until ? String(r.silenced_until) : null,
      resolved_at: r.resolved_at ? String(r.resolved_at) : null,
      linked_proposal_id: r.linked_proposal_id ? String(r.linked_proposal_id) : null,
      linked_incident_id: r.linked_incident_id ? String(r.linked_incident_id) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  private mapIncidentRow(r: Record<string, unknown>): IncidentRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: r.environment_id ? String(r.environment_id) : null,
      title: String(r.title),
      summary: String(r.summary),
      severity: String(r.severity) as IncidentSeverity,
      status: String(r.status) as IncidentStatus,
      owner_user_id: r.owner_user_id ? String(r.owner_user_id) : null,
      linked_alert_id: r.linked_alert_id ? String(r.linked_alert_id) : null,
      linked_proposal_id: r.linked_proposal_id ? String(r.linked_proposal_id) : null,
      resolution_summary: r.resolution_summary ? String(r.resolution_summary) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      resolved_at: r.resolved_at ? String(r.resolved_at) : null,
    };
  }

  private mapIncidentNoteRow(r: Record<string, unknown>): IncidentTimelineNoteRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      incident_id: String(r.incident_id),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      kind: String(r.kind) as IncidentNoteKind,
      body: String(r.body),
      created_at: String(r.created_at),
    };
  }

  async listAlertRules(tenantId: string, environmentId?: string): Promise<AlertRuleRow[]> {
    if (!this.hasAlertsSchema) return [];
    const rows = environmentId
      ? (this.db
          .prepare(
            `SELECT * FROM alert_rules
             WHERE tenant_id = ? AND (environment_id = ? OR environment_id IS NULL)
             ORDER BY created_at DESC`
          )
          .all(tenantId, environmentId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM alert_rules WHERE tenant_id = ? ORDER BY created_at DESC`)
          .all(tenantId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapAlertRuleRow(r));
  }

  async getAlertRuleById(tenantId: string, ruleId: string): Promise<AlertRuleRow | null> {
    if (!this.hasAlertsSchema) return null;
    const row = this.db
      .prepare(`SELECT * FROM alert_rules WHERE tenant_id = ? AND id = ? LIMIT 1`)
      .get(tenantId, ruleId) as Record<string, unknown> | undefined;
    return row ? this.mapAlertRuleRow(row) : null;
  }

  async createAlertRuleAtomic(params: {
    rule: AlertRuleRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AlertRuleRow> {
    if (!this.hasAlertsSchema) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert rules schema is unavailable");
    }
    const r = params.rule;
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO alert_rules (
             id, tenant_id, environment_id, name, rule_type, severity, threshold, window_minutes,
             routing_channel, enabled, created_by_user_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          r.id,
          r.tenant_id,
          r.environment_id,
          r.name,
          r.rule_type,
          r.severity,
          r.threshold,
          r.window_minutes,
          r.routing_channel,
          r.enabled ? 1 : 0,
          r.created_by_user_id,
          r.created_at,
          r.updated_at
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: r.tenant_id,
        aggregate_id: r.tenant_id,
        event_type: "alert_rule.created",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          rule_id: r.id,
          name: r.name,
          rule_type: r.rule_type,
          severity: r.severity,
          threshold: r.threshold,
          environment_id: r.environment_id,
        },
        occurred_at: params.nowIso,
      });
      const saved = this.db
        .prepare(`SELECT * FROM alert_rules WHERE tenant_id = ? AND id = ?`)
        .get(r.tenant_id, r.id) as Record<string, unknown>;
      return this.mapAlertRuleRow(saved);
    });
  }

  async updateAlertRuleAtomic(params: {
    tenantId: string;
    ruleId: string;
    patch: Partial<
      Pick<AlertRuleRow, "name" | "severity" | "threshold" | "window_minutes" | "routing_channel" | "enabled">
    >;
    expectedUpdatedAt?: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AlertRuleRow | null> {
    if (!this.hasAlertsSchema) return null;
    return this.runInTx(() => {
      const existing = this.db
        .prepare(`SELECT * FROM alert_rules WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(params.tenantId, params.ruleId) as Record<string, unknown> | undefined;
      if (!existing) return null;
      const prev = this.mapAlertRuleRow(existing);
      if (params.expectedUpdatedAt && prev.updated_at !== params.expectedUpdatedAt) {
        throw new HandrailError(
          "STATE_CONFLICT",
          `Alert rule '${prev.id}' was modified concurrently (expected ${params.expectedUpdatedAt}, found ${prev.updated_at})`
        );
      }
      const next = {
        name: params.patch.name ?? prev.name,
        severity: params.patch.severity ?? prev.severity,
        threshold: params.patch.threshold ?? prev.threshold,
        window_minutes: params.patch.window_minutes ?? prev.window_minutes,
        routing_channel: params.patch.routing_channel ?? prev.routing_channel,
        enabled: params.patch.enabled ?? prev.enabled,
      };
      this.db
        .prepare(
          `UPDATE alert_rules
           SET name = ?, severity = ?, threshold = ?, window_minutes = ?, routing_channel = ?, enabled = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          next.name,
          next.severity,
          next.threshold,
          next.window_minutes,
          next.routing_channel,
          next.enabled ? 1 : 0,
          params.nowIso,
          params.tenantId,
          params.ruleId
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "alert_rule.updated",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { rule_id: prev.id, name: next.name, enabled: next.enabled, severity: next.severity },
        occurred_at: params.nowIso,
      });
      const updated = this.db
        .prepare(`SELECT * FROM alert_rules WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.ruleId) as Record<string, unknown>;
      return this.mapAlertRuleRow(updated);
    });
  }

  async listAlertInstances(tenantId: string, environmentId?: string): Promise<AlertInstanceRow[]> {
    if (!this.hasAlertsSchema) return [];
    const rows = environmentId
      ? (this.db
          .prepare(
            `SELECT * FROM alert_instances
             WHERE tenant_id = ? AND (environment_id = ? OR environment_id IS NULL)
             ORDER BY last_triggered_at DESC`
          )
          .all(tenantId, environmentId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? ORDER BY last_triggered_at DESC`)
          .all(tenantId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapAlertInstanceRow(r));
  }

  async getAlertInstanceById(tenantId: string, alertId: string): Promise<AlertInstanceRow | null> {
    if (!this.hasAlertsSchema) return null;
    const row = this.db
      .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? AND id = ? LIMIT 1`)
      .get(tenantId, alertId) as Record<string, unknown> | undefined;
    return row ? this.mapAlertInstanceRow(row) : null;
  }

  async upsertFiringAlertAtomic(params: {
    tenantId: string;
    environmentId: string | null;
    ruleId: string | null;
    dedupeKey: string;
    title: string;
    summary: string;
    severity: AlertSeverity;
    linkedProposalId: string | null;
    nowIso: string;
  }): Promise<{ alert: AlertInstanceRow; created: boolean }> {
    if (!this.hasAlertsSchema) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert instances schema is unavailable");
    }
    return this.runInTx(() => {
      const existingRaw = this.db
        .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? AND dedupe_key = ? LIMIT 1`)
        .get(params.tenantId, params.dedupeKey) as Record<string, unknown> | undefined;

      if (!existingRaw) {
        const id = randomUUID();
        this.db
          .prepare(
            `INSERT INTO alert_instances (
               id, tenant_id, environment_id, rule_id, dedupe_key, title, summary, severity, status,
               firing_count, first_triggered_at, last_triggered_at, acknowledged_by, acknowledged_at,
               silenced_until, resolved_at, linked_proposal_id, linked_incident_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'firing', 1, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, ?, ?)`
          )
          .run(
            id,
            params.tenantId,
            params.environmentId,
            params.ruleId,
            params.dedupeKey,
            params.title,
            params.summary,
            params.severity,
            params.nowIso,
            params.nowIso,
            params.linkedProposalId,
            params.nowIso,
            params.nowIso
          );
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.tenantId,
          event_type: "alert.fired",
          actor_id: "control_plane_alert_engine",
          actor_role: "system",
          payload: {
            alert_id: id,
            rule_id: params.ruleId,
            dedupe_key: params.dedupeKey,
            severity: params.severity,
            title: params.title,
          },
          occurred_at: params.nowIso,
        });
        const saved = this.db
          .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, id) as Record<string, unknown>;
        return { alert: this.mapAlertInstanceRow(saved), created: true };
      }

      const prev = this.mapAlertInstanceRow(existingRaw);
      const silenceActive =
        prev.status === "silenced" && prev.silenced_until !== null && prev.silenced_until > params.nowIso;
      const nextStatus: AlertInstanceStatus = silenceActive
        ? "silenced"
        : prev.status === "acknowledged"
          ? "acknowledged"
          : "firing";
      const nextResolvedAt = nextStatus === "firing" ? null : prev.resolved_at;
      const nextFirstTriggered = prev.status === "resolved" ? params.nowIso : prev.first_triggered_at;

      this.db
        .prepare(
          `UPDATE alert_instances
           SET title = ?, summary = ?, severity = ?, status = ?, firing_count = firing_count + 1,
               first_triggered_at = ?, last_triggered_at = ?, resolved_at = ?,
               linked_proposal_id = COALESCE(?, linked_proposal_id), updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          params.title,
          params.summary,
          params.severity,
          nextStatus,
          nextFirstTriggered,
          params.nowIso,
          nextResolvedAt,
          params.linkedProposalId,
          params.nowIso,
          params.tenantId,
          prev.id
        );

      const updated = this.db
        .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, prev.id) as Record<string, unknown>;
      return { alert: this.mapAlertInstanceRow(updated), created: false };
    });
  }

  async transitionAlertInstanceAtomic(params: {
    tenantId: string;
    alertId: string;
    action: "ack" | "silence" | "resolve" | "auto_resolve";
    reason: string;
    actorId: string;
    actorRole: string;
    silencedUntilIso?: string | null;
    nowIso: string;
  }): Promise<AlertInstanceRow | null> {
    if (!this.hasAlertsSchema) return null;
    return this.runInTx(() => {
      const existingRaw = this.db
        .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(params.tenantId, params.alertId) as Record<string, unknown> | undefined;
      if (!existingRaw) return null;
      const prev = this.mapAlertInstanceRow(existingRaw);

      if (params.action === "ack") {
        this.db
          .prepare(
            `UPDATE alert_instances
             SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(params.actorId, params.nowIso, params.nowIso, params.tenantId, prev.id);
      } else if (params.action === "silence") {
        this.db
          .prepare(
            `UPDATE alert_instances
             SET status = 'silenced', silenced_until = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(params.silencedUntilIso ?? params.nowIso, params.nowIso, params.tenantId, prev.id);
      } else {
        this.db
          .prepare(
            `UPDATE alert_instances
             SET status = 'resolved', resolved_at = ?, silenced_until = NULL, updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(params.nowIso, params.nowIso, params.tenantId, prev.id);
      }

      const eventType =
        params.action === "ack"
          ? "alert.acknowledged"
          : params.action === "silence"
            ? "alert.silenced"
            : "alert.resolved";
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: eventType,
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          alert_id: prev.id,
          dedupe_key: prev.dedupe_key,
          previous_status: prev.status,
          action: params.action,
          reason: params.reason,
          ...(params.silencedUntilIso ? { silenced_until: params.silencedUntilIso } : {}),
        },
        occurred_at: params.nowIso,
      });

      const updated = this.db
        .prepare(`SELECT * FROM alert_instances WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, prev.id) as Record<string, unknown>;
      return this.mapAlertInstanceRow(updated);
    });
  }

  async listIncidents(tenantId: string, environmentId?: string): Promise<IncidentRow[]> {
    if (!this.hasAlertsSchema) return [];
    const rows = environmentId
      ? (this.db
          .prepare(
            `SELECT * FROM incidents
             WHERE tenant_id = ? AND (environment_id = ? OR environment_id IS NULL)
             ORDER BY created_at DESC`
          )
          .all(tenantId, environmentId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM incidents WHERE tenant_id = ? ORDER BY created_at DESC`)
          .all(tenantId) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapIncidentRow(r));
  }

  async getIncidentById(tenantId: string, incidentId: string): Promise<IncidentRow | null> {
    if (!this.hasAlertsSchema) return null;
    const row = this.db
      .prepare(`SELECT * FROM incidents WHERE tenant_id = ? AND id = ? LIMIT 1`)
      .get(tenantId, incidentId) as Record<string, unknown> | undefined;
    return row ? this.mapIncidentRow(row) : null;
  }

  async listIncidentNotes(tenantId: string, incidentId: string): Promise<IncidentTimelineNoteRow[]> {
    if (!this.hasAlertsSchema) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM incident_timeline_notes
         WHERE tenant_id = ? AND incident_id = ?
         ORDER BY created_at ASC`
      )
      .all(tenantId, incidentId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapIncidentNoteRow(r));
  }

  async createIncidentAtomic(params: {
    incident: IncidentRow;
    initialNote: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<IncidentRow> {
    if (!this.hasAlertsSchema) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Incidents schema is unavailable");
    }
    const inc = params.incident;
    const note = params.initialNote;
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO incidents (
             id, tenant_id, environment_id, title, summary, severity, status, owner_user_id,
             linked_alert_id, linked_proposal_id, resolution_summary, created_by_user_id,
             created_at, updated_at, resolved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          inc.id,
          inc.tenant_id,
          inc.environment_id,
          inc.title,
          inc.summary,
          inc.severity,
          inc.status,
          inc.owner_user_id,
          inc.linked_alert_id,
          inc.linked_proposal_id,
          inc.resolution_summary,
          inc.created_by_user_id,
          inc.created_at,
          inc.updated_at,
          inc.resolved_at
        );

      this.db
        .prepare(
          `INSERT INTO incident_timeline_notes (id, tenant_id, incident_id, actor_id, actor_role, kind, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(note.id, note.tenant_id, note.incident_id, note.actor_id, note.actor_role, note.kind, note.body, note.created_at);

      if (inc.linked_alert_id) {
        this.db
          .prepare(
            `UPDATE alert_instances SET linked_incident_id = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`
          )
          .run(inc.id, params.nowIso, inc.tenant_id, inc.linked_alert_id);
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: inc.tenant_id,
        aggregate_id: inc.tenant_id,
        event_type: "incident.created",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          incident_id: inc.id,
          title: inc.title,
          severity: inc.severity,
          linked_alert_id: inc.linked_alert_id,
          linked_proposal_id: inc.linked_proposal_id,
        },
        occurred_at: params.nowIso,
      });

      const saved = this.db
        .prepare(`SELECT * FROM incidents WHERE tenant_id = ? AND id = ?`)
        .get(inc.tenant_id, inc.id) as Record<string, unknown>;
      return this.mapIncidentRow(saved);
    });
  }

  async updateIncidentAtomic(params: {
    tenantId: string;
    incidentId: string;
    patch: Partial<Pick<IncidentRow, "status" | "severity" | "owner_user_id" | "resolution_summary">>;
    expectedUpdatedAt?: string;
    note: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<IncidentRow | null> {
    if (!this.hasAlertsSchema) return null;
    return this.runInTx(() => {
      const existingRaw = this.db
        .prepare(`SELECT * FROM incidents WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(params.tenantId, params.incidentId) as Record<string, unknown> | undefined;
      if (!existingRaw) return null;
      const prev = this.mapIncidentRow(existingRaw);
      if (params.expectedUpdatedAt && prev.updated_at !== params.expectedUpdatedAt) {
        throw new HandrailError(
          "STATE_CONFLICT",
          `Incident '${prev.id}' was modified concurrently (expected ${params.expectedUpdatedAt}, found ${prev.updated_at})`
        );
      }
      const nextStatus = params.patch.status ?? prev.status;
      const nextSeverity = params.patch.severity ?? prev.severity;
      const nextOwner = params.patch.owner_user_id !== undefined ? params.patch.owner_user_id : prev.owner_user_id;
      const nextResSummary =
        params.patch.resolution_summary !== undefined ? params.patch.resolution_summary : prev.resolution_summary;
      const nextResolvedAt =
        nextStatus === "resolved" ? prev.resolved_at ?? params.nowIso : null;

      this.db
        .prepare(
          `UPDATE incidents
           SET status = ?, severity = ?, owner_user_id = ?, resolution_summary = ?, updated_at = ?, resolved_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          nextStatus,
          nextSeverity,
          nextOwner,
          nextResSummary,
          params.nowIso,
          nextResolvedAt,
          params.tenantId,
          prev.id
        );

      const n = params.note;
      this.db
        .prepare(
          `INSERT INTO incident_timeline_notes (id, tenant_id, incident_id, actor_id, actor_role, kind, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(n.id, n.tenant_id, n.incident_id, n.actor_id, n.actor_role, n.kind, n.body, n.created_at);

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: nextStatus === "resolved" ? "incident.resolved" : "incident.updated",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          incident_id: prev.id,
          previous_status: prev.status,
          status: nextStatus,
          severity: nextSeverity,
          resolution_summary: nextResSummary,
        },
        occurred_at: params.nowIso,
      });

      const updated = this.db
        .prepare(`SELECT * FROM incidents WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, prev.id) as Record<string, unknown>;
      return this.mapIncidentRow(updated);
    });
  }

  async addIncidentNoteAtomic(params: {
    note: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
  }): Promise<IncidentTimelineNoteRow | null> {
    if (!this.hasAlertsSchema) return null;
    const n = params.note;
    return this.runInTx(() => {
      const inc = this.db
        .prepare(`SELECT id FROM incidents WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(n.tenant_id, n.incident_id) as { id?: string } | undefined;
      if (!inc?.id) return null;

      this.db
        .prepare(
          `INSERT INTO incident_timeline_notes (id, tenant_id, incident_id, actor_id, actor_role, kind, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(n.id, n.tenant_id, n.incident_id, n.actor_id, n.actor_role, n.kind, n.body, n.created_at);

      this.db
        .prepare(`UPDATE incidents SET updated_at = ? WHERE tenant_id = ? AND id = ?`)
        .run(n.created_at, n.tenant_id, n.incident_id);

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: n.tenant_id,
        aggregate_id: n.tenant_id,
        event_type: "incident.note_added",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { incident_id: n.incident_id, note_id: n.id, kind: n.kind },
        occurred_at: n.created_at,
      });

      return n;
    });
  }

  // ---------------------------------------------------------------------------
  // Durable Server-Side Session Revocation & Local-Dev Self-Serve Credentials
  // ---------------------------------------------------------------------------
  async revokeSession(params: {
    sessionId: string;
    tenantId?: string | null;
    userId?: string | null;
    reason: string;
    revokedAtIso: string;
    expiresAtIso: string;
  }): Promise<void> {
    if (!this.hasRevokedSessionsSchema) return;
    this.db
      .prepare(
        `INSERT INTO revoked_sessions (session_id, tenant_id, user_id, reason, revoked_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id) DO NOTHING`
      )
      .run(
        params.sessionId,
        params.tenantId ?? null,
        params.userId ?? null,
        params.reason,
        params.revokedAtIso,
        params.expiresAtIso
      );
  }

  async isSessionRevoked(sessionId: string, nowIso: string): Promise<boolean> {
    if (!this.hasRevokedSessionsSchema) return false;
    const row = this.db
      .prepare(`SELECT session_id FROM revoked_sessions WHERE session_id = ? AND expires_at > ? LIMIT 1`)
      .get(sessionId, nowIso) as { session_id?: string } | undefined;
    return Boolean(row?.session_id);
  }

  async revokeUserSessions(params: {
    tenantId: string;
    userId: string;
    reason: string;
    revokedAtIso: string;
    expiresAtIso: string;
  }): Promise<void> {
    if (!this.hasRevokedSessionsSchema) return;
    const watermarkId = `user_watermark:${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO revoked_sessions (session_id, tenant_id, user_id, reason, revoked_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(watermarkId, params.tenantId, params.userId, params.reason, params.revokedAtIso, params.expiresAtIso);
  }

  async getUserSessionsRevokedBefore(tenantId: string, userId: string, nowIso: string): Promise<number | null> {
    if (!this.hasRevokedSessionsSchema) return null;
    const row = this.db
      .prepare(
        `SELECT MAX(revoked_at) AS revoked_before
         FROM revoked_sessions
         WHERE tenant_id = ?
           AND user_id = ?
           AND session_id LIKE 'user_watermark:%'
           AND expires_at > ?`
      )
      .get(tenantId, userId, nowIso) as { revoked_before?: string | null } | undefined;
    if (!row?.revoked_before) return null;
    const ms = Date.parse(String(row.revoked_before));
    return Number.isFinite(ms) ? ms : null;
  }

  async consumeAuthRateLimit(params: {
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision | null> {
    if (!this.hasAuthRateLimitsSchema) return null;
    const cost = params.cost ?? 1;
    const nowIso = new Date(params.nowMs).toISOString();
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO auth_rate_limits (bucket_key, tokens, last_refill_ms, updated_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(params.bucketKey, params.capacity, params.nowMs, nowIso);
      const row = this.db
        .prepare(`SELECT tokens, last_refill_ms FROM auth_rate_limits WHERE bucket_key = ?`)
        .get(params.bucketKey) as { tokens: number; last_refill_ms: number };
      const elapsedSec = Math.max(0, (params.nowMs - Number(row.last_refill_ms)) / 1000);
      const refilled = Math.min(params.capacity, Number(row.tokens) + elapsedSec * params.refillPerSecond);
      if (refilled >= cost) {
        const remaining = refilled - cost;
        this.db
          .prepare(`UPDATE auth_rate_limits SET tokens = ?, last_refill_ms = ?, updated_at = ? WHERE bucket_key = ?`)
          .run(remaining, params.nowMs, nowIso, params.bucketKey);
        return { allowed: true, remaining, retryAfterMs: 0 };
      }
      const deficit = cost - refilled;
      const retryAfterMs =
        params.refillPerSecond > 0 ? Math.max(1000, Math.ceil((deficit / params.refillPerSecond) * 1000)) : 1000;
      this.db
        .prepare(`UPDATE auth_rate_limits SET tokens = ?, last_refill_ms = ?, updated_at = ? WHERE bucket_key = ?`)
        .run(refilled, params.nowMs, nowIso, params.bucketKey);
      return { allowed: false, remaining: refilled, retryAfterMs };
    });
  }

  async purgeExpiredRevokedSessions(nowIso: string): Promise<number> {
    if (!this.hasRevokedSessionsSchema) return 0;
    const res = this.db.prepare(`DELETE FROM revoked_sessions WHERE expires_at <= ?`).run(nowIso);
    return Number(res.changes);
  }

  private mapSqliteOrgOidcProvider(r: Record<string, unknown>): OrgOidcProviderRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      org_slug: String(r.org_slug),
      issuer: String(r.issuer),
      client_id: String(r.client_id),
      client_secret_enc: r.client_secret_enc ? String(r.client_secret_enc) : null,
      authorization_endpoint: r.authorization_endpoint ? String(r.authorization_endpoint) : null,
      token_endpoint: r.token_endpoint ? String(r.token_endpoint) : null,
      jwks_uri: r.jwks_uri ? String(r.jwks_uri) : null,
      scopes: String(r.scopes),
      role_claim: String(r.role_claim),
      allowed_mfa_acr_values: JSON.parse(String(r.allowed_mfa_acr_values_json)) as string[],
      verified_email_domains: JSON.parse(String(r.verified_email_domains_json)) as string[],
      enabled: Number(r.enabled) === 1,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      updated_by_user_id: r.updated_by_user_id ? String(r.updated_by_user_id) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  }

  async upsertOrgOidcProviderAtomic(params: {
    provider: Omit<OrgOidcProviderRow, "id" | "created_at" | "updated_at"> & { id?: string };
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrgOidcProviderRow> {
    if (!this.hasOrgOidcSchema) {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Per-organization OIDC provider storage is unavailable; apply SQLite migration 016"
      );
    }
    const p = params.provider;
    return this.runInTx(() => {
      try {
        const existing = this.db
          .prepare(`SELECT id, client_secret_enc, created_at, created_by_user_id FROM org_oidc_providers WHERE tenant_id = ?`)
          .get(p.tenant_id) as
          | { id: string; client_secret_enc: string | null; created_at: string; created_by_user_id: string | null }
          | undefined;
        const secretToPersist = p.client_secret_enc ?? existing?.client_secret_enc ?? null;
        if (existing) {
          this.db
            .prepare(
              `UPDATE org_oidc_providers
               SET org_slug = ?, issuer = ?, client_id = ?, client_secret_enc = ?,
                   authorization_endpoint = ?, token_endpoint = ?, jwks_uri = ?,
                   scopes = ?, role_claim = ?, allowed_mfa_acr_values_json = ?,
                   verified_email_domains_json = ?, enabled = ?, updated_by_user_id = ?, updated_at = ?
               WHERE tenant_id = ?`
            )
            .run(
              p.org_slug,
              p.issuer,
              p.client_id,
              secretToPersist,
              p.authorization_endpoint,
              p.token_endpoint,
              p.jwks_uri,
              p.scopes,
              p.role_claim,
              canonicalizeJson(p.allowed_mfa_acr_values),
              canonicalizeJson(p.verified_email_domains),
              p.enabled ? 1 : 0,
              p.updated_by_user_id ?? null,
              params.nowIso,
              p.tenant_id
            );
        } else {
          this.db
            .prepare(
              `INSERT INTO org_oidc_providers (
                 id, tenant_id, org_slug, issuer, client_id, client_secret_enc,
                 authorization_endpoint, token_endpoint, jwks_uri, scopes, role_claim,
                 allowed_mfa_acr_values_json, verified_email_domains_json, enabled,
                 created_by_user_id, updated_by_user_id, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              p.id ?? randomUUID(),
              p.tenant_id,
              p.org_slug,
              p.issuer,
              p.client_id,
              secretToPersist,
              p.authorization_endpoint,
              p.token_endpoint,
              p.jwks_uri,
              p.scopes,
              p.role_claim,
              canonicalizeJson(p.allowed_mfa_acr_values),
              canonicalizeJson(p.verified_email_domains),
              p.enabled ? 1 : 0,
              p.created_by_user_id ?? null,
              p.updated_by_user_id ?? null,
              params.nowIso,
              params.nowIso
            );
        }
        const row = this.db
          .prepare(`SELECT * FROM org_oidc_providers WHERE tenant_id = ? LIMIT 1`)
          .get(p.tenant_id) as Record<string, unknown>;
        const saved = this.mapSqliteOrgOidcProvider(row);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: p.tenant_id,
          aggregate_id: p.tenant_id,
          event_type: "organization.oidc_provider_configured",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: {
            org_slug: saved.org_slug,
            issuer: saved.issuer,
            client_id: saved.client_id,
            enabled: saved.enabled,
            verified_email_domains: saved.verified_email_domains,
          },
          occurred_at: params.nowIso,
        });
        return saved;
      } catch (err) {
        if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
          throw new HandrailError(
            "STATE_CONFLICT",
            "OIDC issuer URL or organization slug is already claimed by another organization"
          );
        }
        throw err;
      }
    });
  }

  async getOrgOidcProvider(tenantId: string): Promise<OrgOidcProviderRow | null> {
    if (!this.hasOrgOidcSchema) return null;
    const r = this.db
      .prepare(`SELECT * FROM org_oidc_providers WHERE tenant_id = ? LIMIT 1`)
      .get(tenantId) as Record<string, unknown> | undefined;
    return r ? this.mapSqliteOrgOidcProvider(r) : null;
  }

  async deleteOrgOidcProviderAtomic(params: {
    tenantId: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<boolean> {
    if (!this.hasOrgOidcSchema) return false;
    return this.runInTx(() => {
      const existing = this.db
        .prepare(`SELECT org_slug, issuer FROM org_oidc_providers WHERE tenant_id = ? LIMIT 1`)
        .get(params.tenantId) as { org_slug: string; issuer: string } | undefined;
      if (!existing) return false;
      this.db.prepare(`DELETE FROM org_oidc_providers WHERE tenant_id = ?`).run(params.tenantId);
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "organization.oidc_provider_removed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { org_slug: existing.org_slug, issuer: existing.issuer },
        occurred_at: params.nowIso,
      });
      return true;
    });
  }

  async lookupOrgOidcProviderBySlug(orgSlug: string): Promise<OrgOidcProviderRow | null> {
    if (!this.hasOrgOidcSchema) return null;
    const r = this.db
      .prepare(`SELECT * FROM org_oidc_providers WHERE org_slug = ? AND enabled = 1 LIMIT 1`)
      .get(orgSlug.trim().toLowerCase()) as Record<string, unknown> | undefined;
    return r ? this.mapSqliteOrgOidcProvider(r) : null;
  }

  async lookupOrgOidcProviderByTenant(tenantId: string): Promise<OrgOidcProviderRow | null> {
    if (!this.hasOrgOidcSchema) return null;
    const r = this.db
      .prepare(`SELECT * FROM org_oidc_providers WHERE tenant_id = ? AND enabled = 1 LIMIT 1`)
      .get(tenantId) as Record<string, unknown> | undefined;
    return r ? this.mapSqliteOrgOidcProvider(r) : null;
  }

  async discoverOrgOidcProviderByEmailDomain(
    domain: string
  ): Promise<{ tenant_id: string; org_slug: string; issuer: string } | null> {
    if (!this.hasOrgOidcSchema) return null;
    const normalized = domain.trim().toLowerCase();
    const rows = this.db
      .prepare(`SELECT tenant_id, org_slug, issuer, verified_email_domains_json FROM org_oidc_providers WHERE enabled = 1`)
      .all() as Array<{ tenant_id: string; org_slug: string; issuer: string; verified_email_domains_json: string }>;
    for (const r of rows) {
      const domains = JSON.parse(r.verified_email_domains_json) as string[];
      if (domains.includes(normalized)) {
        return { tenant_id: r.tenant_id, org_slug: r.org_slug, issuer: r.issuer };
      }
    }
    return null;
  }

  async createLocalDevCredential(params: {
    identityId: string;
    emailNormalized: string;
    passwordHash: string;
    nowIso: string;
  }): Promise<void> {
    if (!this.hasLocalDevCredentialsSchema) {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Local credential storage is unavailable; apply db/sqlite/013_developer_role_and_session_revocation.sql"
      );
    }
    try {
      this.db
        .prepare(
          `INSERT INTO local_dev_credentials (identity_id, email_normalized, password_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          params.identityId,
          params.emailNormalized.trim().toLowerCase(),
          params.passwordHash,
          params.nowIso,
          params.nowIso
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("UNIQUE") || msg.includes("PRIMARY KEY")) {
        throw new HandrailError("STATE_CONFLICT", "An account with this email already exists");
      }
      throw err;
    }
  }

  async getLocalDevCredentialByEmail(emailNormalized: string): Promise<{
    identity_id: string;
    email_normalized: string;
    password_hash: string;
    created_at: string;
    updated_at: string;
  } | null> {
    if (!this.hasLocalDevCredentialsSchema) return null;
    const row = this.db
      .prepare(
        `SELECT identity_id, email_normalized, password_hash, created_at, updated_at
         FROM local_dev_credentials
         WHERE email_normalized = ?
         LIMIT 1`
      )
      .get(emailNormalized.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      identity_id: String(row.identity_id),
      email_normalized: String(row.email_normalized),
      password_hash: String(row.password_hash),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  async recordWorkerHeartbeat(params: {
    workerName: string;
    startedAtIso?: string;
    successAtIso?: string;
    errorAtIso?: string;
    errorSummary?: string | null;
    nowIso: string;
  }): Promise<void> {
    if (!this.hasWorkerHeartbeatsSchema) return;
    const existing = this.db
      .prepare(`SELECT * FROM worker_heartbeats WHERE worker_name = ? LIMIT 1`)
      .get(params.workerName) as Record<string, unknown> | undefined;
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO worker_heartbeats
           (worker_name, last_started_at, last_success_at, last_error_at, last_error_summary, consecutive_failures, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.workerName,
          params.startedAtIso ?? null,
          params.successAtIso ?? null,
          params.errorAtIso ?? null,
          params.errorSummary ?? null,
          params.errorAtIso ? 1 : 0,
          params.nowIso
        );
      return;
    }
    const prevFailures = Number(existing.consecutive_failures ?? 0);
    const nextFailures = params.successAtIso ? 0 : params.errorAtIso ? prevFailures + 1 : prevFailures;
    this.db
      .prepare(
        `UPDATE worker_heartbeats
         SET last_started_at = COALESCE(?, last_started_at),
             last_success_at = COALESCE(?, last_success_at),
             last_error_at = COALESCE(?, last_error_at),
             last_error_summary = CASE WHEN ? IS NOT NULL THEN NULL WHEN ? IS NOT NULL THEN ? ELSE last_error_summary END,
             consecutive_failures = ?,
             updated_at = ?
         WHERE worker_name = ?`
      )
      .run(
        params.startedAtIso ?? null,
        params.successAtIso ?? null,
        params.errorAtIso ?? null,
        params.successAtIso ?? null,
        params.errorAtIso ?? null,
        params.errorSummary ?? null,
        nextFailures,
        params.nowIso,
        params.workerName
      );
  }

  async listWorkerHeartbeats(): Promise<import("./store.js").WorkerHeartbeatRow[]> {
    if (!this.hasWorkerHeartbeatsSchema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM worker_heartbeats ORDER BY worker_name ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      worker_name: String(r.worker_name),
      last_started_at: r.last_started_at ? String(r.last_started_at) : null,
      last_success_at: r.last_success_at ? String(r.last_success_at) : null,
      last_error_at: r.last_error_at ? String(r.last_error_at) : null,
      last_error_summary: r.last_error_summary ? String(r.last_error_summary) : null,
      consecutive_failures: Number(r.consecutive_failures ?? 0),
      updated_at: String(r.updated_at),
    }));
  }

  // ---------------------------------------------------------------------------
  // WP-R3: Durable Agent-Run Leasing, Step Attempts & Checkpoint Recovery
  // ---------------------------------------------------------------------------

  async claimAgentRunLeaseAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return {
        ok: false,
        errorCode: "POLICY_UNAVAILABLE",
        errorMessage: "Agent-run checkpoint recovery storage is unavailable; apply SQLite migration 017",
      };
    }
    return this.runInTx(() => {
      const raw = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!raw) {
        return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      }
      const run = mapAgentRunRow(raw);
      const nowMs = Date.parse(params.nowIso);

      if (run.status === "completed" || run.status === "failed" || run.status === "expired") {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: `Terminal agent run '${run.status}' cannot be claimed or resumed`,
          run,
        };
      }
      if (Date.parse(run.expires_at) <= nowMs) {
        this.db
          .prepare(
            `UPDATE agent_runs
             SET status = 'expired', lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 last_error = COALESCE(last_error, 'Wall-clock deadline expired'), updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(params.nowIso, params.tenantId, params.runId);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.runId,
          event_type: "agent_run.expired",
          actor_id: params.workerId,
          actor_role: "worker",
          payload: { expired_at: params.nowIso, reason: "wall_clock_deadline_exceeded" },
          occurred_at: params.nowIso,
        });
        const expRow = this.db
          .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, params.runId) as Record<string, unknown>;
        return {
          ok: false,
          errorCode: "PROPOSAL_EXPIRED",
          errorMessage: "Agent run wall-clock deadline has expired",
          run: mapAgentRunRow(expRow),
        };
      }
      if (run.status === "waiting_approval") {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Agent run is waiting on human approval and cannot auto-resume past the gate",
          run,
        };
      }
      if (run.status === "paused") {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Agent run is paused; explicit authorized resume is required",
          run,
        };
      }
      if (run.status === "cancelling") {
        this.db
          .prepare(
            `UPDATE agent_runs
             SET status = 'failed', cancel_requested = 1, recovery_state = 'none',
                 lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 last_error = COALESCE(last_error, 'Recovered cancellation'), updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(params.nowIso, params.tenantId, params.runId);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.runId,
          event_type: "agent_run.cancel_recovered",
          actor_id: params.workerId,
          actor_role: "worker",
          payload: { recovered_at: params.nowIso },
          occurred_at: params.nowIso,
        });
        const cancelRow = this.db
          .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, params.runId) as Record<string, unknown>;
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Agent run was cancelling and has been safely finalized without executing further steps",
          run: mapAgentRunRow(cancelRow),
        };
      }
      if (run.recovery_state === "operator_required" || run.recovery_state === "incompatible_checkpoint") {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: `Agent run requires operator recovery resolution (${run.recovery_state})`,
          run,
        };
      }
      if (
        run.status === "running" &&
        run.lease_owner_id &&
        run.lease_expires_at &&
        Date.parse(run.lease_expires_at) > nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Agent run is currently leased by another active worker",
          run,
        };
      }

      const rawCp = this.db
        .prepare(`SELECT * FROM agent_checkpoints WHERE tenant_id = ? AND run_id = ? ORDER BY step_index DESC LIMIT 1`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      const latestCp = rawCp ? mapSqliteAgentCheckpoint(rawCp) : null;
      const isRecovery = run.status === "running" || (run.lease_epoch ?? 0) > 0 || latestCp !== null;

      if (latestCp) {
        const cpSchemaVersion = latestCp.checkpoint_schema_version ?? 1;
        if (!params.supportedSchemaVersions.includes(cpSchemaVersion)) {
          this.db
            .prepare(
              `UPDATE agent_runs
               SET recovery_state = 'incompatible_checkpoint',
                   lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                   last_recovery_error = ?, updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run(
              `Worker does not support checkpoint_schema_version=${cpSchemaVersion}`,
              params.nowIso,
              params.tenantId,
              params.runId
            );
          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: params.runId,
            event_type: "agent_run.incompatible_checkpoint",
            actor_id: params.workerId,
            actor_role: "worker",
            payload: {
              checkpoint_id: latestCp.id,
              checkpoint_schema_version: cpSchemaVersion,
              worker_supported: [...params.supportedSchemaVersions],
            },
            occurred_at: params.nowIso,
          });
          const incRow = this.db
            .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
            .get(params.tenantId, params.runId) as Record<string, unknown>;
          return {
            ok: false,
            errorCode: "STATE_CONFLICT",
            errorMessage: `Incompatible checkpoint schema version (${cpSchemaVersion}); moved to incompatible_checkpoint`,
            run: mapAgentRunRow(incRow),
          };
        }

        const recomputedDigest = hashAgentCheckpointSnapshot(latestCp.snapshot_redacted);
        const pointerMismatch = Boolean(run.last_checkpoint_digest && run.last_checkpoint_digest !== latestCp.state_digest);
        if (recomputedDigest !== latestCp.state_digest || pointerMismatch) {
          this.db
            .prepare(
              `UPDATE agent_runs
               SET recovery_state = 'operator_required',
                   lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                   last_recovery_error = ?, updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run("Checkpoint digest integrity verification failed", params.nowIso, params.tenantId, params.runId);
          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: params.runId,
            event_type: "agent_run.checkpoint_integrity_failed",
            actor_id: params.workerId,
            actor_role: "worker",
            payload: {
              checkpoint_id: latestCp.id,
              stored_digest: latestCp.state_digest,
              recomputed_digest: recomputedDigest,
              run_pointer_digest: run.last_checkpoint_digest ?? null,
            },
            occurred_at: params.nowIso,
          });
          const qRow = this.db
            .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
            .get(params.tenantId, params.runId) as Record<string, unknown>;
          return {
            ok: false,
            errorCode: "DIGEST_MISMATCH",
            errorMessage: "Checkpoint digest integrity verification failed; run quarantined for operator review",
            run: mapAgentRunRow(qRow),
          };
        }
      }

      const ambiguous = this.db
        .prepare(
          `SELECT id FROM agent_step_attempts
           WHERE tenant_id = ? AND run_id = ? AND step_index >= ?
             AND (
               (side_effect_capable = 1 AND status IN ('started', 'provider_call_started', 'unknown'))
               OR status = 'provider_call_unknown'
             )
           LIMIT 5`
        )
        .all(params.tenantId, params.runId, run.current_step) as Array<{ id: string }>;
      if (ambiguous.length > 0) {
        this.db
          .prepare(
            `UPDATE agent_runs
             SET recovery_state = 'operator_required',
                 lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 last_recovery_error = ?, updated_at = ?
             WHERE tenant_id = ? AND id = ?`
          )
          .run(
            `Incomplete side-effect or ambiguous provider step attempt (${ambiguous[0]!.id}) requires reconciliation`,
            params.nowIso,
            params.tenantId,
            params.runId
          );
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.runId,
          event_type: "agent_run.recovery_operator_required",
          actor_id: params.workerId,
          actor_role: "worker",
          payload: {
            blocking_attempt_ids: ambiguous.map((r) => String(r.id)),
            current_step: run.current_step,
          },
          occurred_at: params.nowIso,
        });
        const qRow = this.db
          .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, params.runId) as Record<string, unknown>;
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Incomplete side-effect or ambiguous provider step attempt requires operator reconciliation",
          run: mapAgentRunRow(qRow),
        };
      }

      const nextEpoch = (run.lease_epoch ?? 0) + 1;
      const nextRecoveryAttempts = isRecovery ? (run.recovery_attempts ?? 0) + 1 : run.recovery_attempts ?? 0;
      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = 'running',
               lease_owner_id = ?,
               lease_token_hash = ?,
               lease_epoch = ?,
               lease_expires_at = ?,
               last_heartbeat_at = ?,
               recovery_state = 'none',
               runtime_version = ?,
               recovery_attempts = ?,
               next_recovery_at = NULL,
               last_recovery_error = NULL,
               updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          params.workerId,
          params.leaseTokenHash,
          nextEpoch,
          params.leaseExpiresAtIso,
          params.nowIso,
          params.runtimeVersion,
          nextRecoveryAttempts,
          params.nowIso,
          params.tenantId,
          params.runId
        );
      const claimedRow = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown>;
      const claimedRun = mapAgentRunRow(claimedRow);
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.runId,
        event_type: isRecovery ? "agent_run.lease_recovered" : "agent_run.lease_claimed",
        actor_id: params.workerId,
        actor_role: "worker",
        payload: {
          lease_epoch: nextEpoch,
          lease_expires_at: params.leaseExpiresAtIso,
          checkpoint_id: latestCp?.id ?? null,
          current_step: claimedRun.current_step,
          recovery_attempts: nextRecoveryAttempts,
        },
        occurred_at: params.nowIso,
      });
      return {
        ok: true,
        run: claimedRun,
        leaseEpoch: nextEpoch,
        recovered: isRecovery,
        checkpoint: latestCp,
      };
    });
  }

  async heartbeatAgentRunLeaseAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply SQLite migration 017" };
    }
    return this.runInTx(() => {
      const raw = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!raw) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapAgentRunRow(raw);
      const nowMs = Date.parse(params.nowIso);

      if (Date.parse(run.expires_at) <= nowMs) {
        return { ok: false, errorCode: "PROPOSAL_EXPIRED", errorMessage: "Agent run wall-clock deadline expired" };
      }
      if (
        run.status !== "running" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !sqliteLeaseHashMatches(run.lease_token_hash, params.leaseTokenHash) ||
        !run.lease_expires_at ||
        Date.parse(run.lease_expires_at) <= nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale or unauthorized agent-run lease epoch/token",
        };
      }
      this.db
        .prepare(
          `UPDATE agent_runs SET lease_expires_at = ?, last_heartbeat_at = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(params.leaseExpiresAtIso, params.nowIso, params.nowIso, params.tenantId, params.runId);
      const upd = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown>;
      return { ok: true, run: mapAgentRunRow(upd) };
    });
  }

  async releaseAgentRunLeaseAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply SQLite migration 017" };
    }
    return this.runInTx(() => {
      const raw = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!raw) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapAgentRunRow(raw);

      if (
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !sqliteLeaseHashMatches(run.lease_token_hash, params.leaseTokenHash)
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale or unauthorized agent-run lease epoch/token",
        };
      }
      const nextStatus: AgentRunState = params.nextStatus ?? run.status;
      const nextRecoveryState: AgentRunRecoveryState = nextStatus === "running" ? "recovering" : "none";
      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = ?,
               lease_owner_id = NULL,
               lease_token_hash = NULL,
               lease_expires_at = NULL,
               recovery_state = ?,
               last_error = COALESCE(?, last_error),
               updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          nextStatus,
          nextRecoveryState,
          nextStatus === "failed" ? (params.reason ?? "Worker marked run failed") : null,
          params.nowIso,
          params.tenantId,
          params.runId
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.runId,
        event_type: "agent_run.lease_released",
        actor_id: params.workerId,
        actor_role: "worker",
        payload: {
          lease_epoch: params.leaseEpoch,
          next_status: nextStatus,
          reason: params.reason ?? null,
        },
        occurred_at: params.nowIso,
      });
      const upd = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown>;
      return { ok: true, run: mapAgentRunRow(upd) };
    });
  }

  async startAgentStepAttemptAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply SQLite migration 017" };
    }
    return this.runInTx(() => {
      const rawRun = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!rawRun) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapAgentRunRow(rawRun);
      const nowMs = Date.parse(params.nowIso);

      if (Date.parse(run.expires_at) <= nowMs) {
        return { ok: false, errorCode: "PROPOSAL_EXPIRED", errorMessage: "Agent run wall-clock deadline expired" };
      }
      if (
        run.status !== "running" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !sqliteLeaseHashMatches(run.lease_token_hash, params.leaseTokenHash) ||
        !run.lease_expires_at ||
        Date.parse(run.lease_expires_at) <= nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale or expired agent-run lease; cannot start step attempt",
        };
      }

      const existingRow = this.db
        .prepare(`SELECT * FROM agent_step_attempts WHERE tenant_id = ? AND run_id = ? AND idempotency_key = ? LIMIT 1`)
        .get(params.tenantId, params.runId, params.attempt.idempotency_key) as Record<string, unknown> | undefined;
      if (existingRow) {
        const existing = mapSqliteAgentStepAttempt(existingRow);
        if (existing.input_digest !== params.attempt.input_digest || existing.step_index !== params.attempt.step_index) {
          return {
            ok: false,
            errorCode: "IDEMPOTENCY_CONFLICT",
            errorMessage: "Idempotency key already used with different step_index or input payload",
          };
        }
        return { ok: true, attempt: existing, idempotent: true };
      }

      const countRow = this.db
        .prepare(
          `SELECT COALESCE(MAX(attempt_number), 0) AS max_num
           FROM agent_step_attempts WHERE tenant_id = ? AND run_id = ? AND step_index = ?`
        )
        .get(params.tenantId, params.runId, params.attempt.step_index) as { max_num: number };
      const nextNum = Number(countRow?.max_num ?? 0) + 1;
      if (nextNum > run.limits.max_retries_per_step + 1) {
        return {
          ok: false,
          errorCode: "RATE_LIMITED",
          errorMessage: `Step ${params.attempt.step_index} exceeded max_retries_per_step (${run.limits.max_retries_per_step})`,
        };
      }

      const a = params.attempt;
      this.db
        .prepare(
          `INSERT INTO agent_step_attempts (
             id, tenant_id, run_id, step_index, attempt_number, idempotency_key, lease_epoch,
             kind, side_effect_capable, input_digest, input_redacted_json, status,
             provider, model, provider_request_key, budget_reservation_id,
             input_tokens, output_tokens, cost_micros, external_proposal_id, external_operation_ref,
             recovery_disposition, error_code, error_message, started_at, finished_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          a.id,
          a.tenant_id,
          a.run_id,
          a.step_index,
          nextNum,
          a.idempotency_key,
          params.leaseEpoch,
          a.kind,
          a.side_effect_capable ? 1 : 0,
          a.input_digest,
          canonicalizeJson(a.input_redacted),
          a.status,
          a.provider,
          a.model,
          a.provider_request_key,
          a.budget_reservation_id,
          a.input_tokens,
          a.output_tokens,
          a.cost_micros,
          a.external_proposal_id,
          a.external_operation_ref,
          a.recovery_disposition,
          a.error_code,
          a.error_message,
          a.started_at,
          a.finished_at
        );
      const created = this.db
        .prepare(`SELECT * FROM agent_step_attempts WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, a.id) as Record<string, unknown>;
      return { ok: true, attempt: mapSqliteAgentStepAttempt(created), idempotent: false };
    });
  }

  async updateAgentStepAttemptAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply SQLite migration 017" };
    }
    return this.runInTx(() => {
      const rawRun = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!rawRun) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapAgentRunRow(rawRun);
      if (
        run.status !== "running" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !sqliteLeaseHashMatches(run.lease_token_hash, params.leaseTokenHash)
      ) {
        return { ok: false, errorCode: "STATE_CONFLICT", errorMessage: "Stale or unauthorized lease epoch/token" };
      }

      const res = this.db
        .prepare(
          `UPDATE agent_step_attempts
           SET status = ?,
               input_tokens = COALESCE(?, input_tokens),
               output_tokens = COALESCE(?, output_tokens),
               cost_micros = COALESCE(?, cost_micros),
               external_proposal_id = COALESCE(?, external_proposal_id),
               external_operation_ref = COALESCE(?, external_operation_ref),
               recovery_disposition = COALESCE(?, recovery_disposition),
               error_code = COALESCE(?, error_code),
               error_message = COALESCE(?, error_message),
               finished_at = ?
           WHERE tenant_id = ? AND run_id = ? AND id = ? AND status <> 'committed'`
        )
        .run(
          params.status,
          params.inputTokens ?? null,
          params.outputTokens ?? null,
          params.costMicros ?? null,
          params.externalProposalId ?? null,
          params.externalOperationRef ?? null,
          params.recoveryDisposition ?? null,
          params.errorCode ?? null,
          params.errorMessage ?? null,
          params.nowIso,
          params.tenantId,
          params.runId,
          params.attemptId
        );
      if (Number(res.changes) !== 1) {
        return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Uncommitted step attempt not found" };
      }
      const updated = this.db
        .prepare(`SELECT * FROM agent_step_attempts WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.attemptId) as Record<string, unknown>;
      return { ok: true, attempt: mapSqliteAgentStepAttempt(updated) };
    });
  }

  async listAgentStepAttempts(tenantId: string, runId: string): Promise<AgentStepAttemptRow[]> {
    if (!this.hasAgentRunRecoverySchema) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_step_attempts WHERE tenant_id = ? AND run_id = ?
         ORDER BY step_index ASC, attempt_number ASC`
      )
      .all(tenantId, runId) as Array<Record<string, unknown>>;
    return rows.map(mapSqliteAgentStepAttempt);
  }

  async commitAgentStepCheckpointAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply SQLite migration 017" };
    }
    return this.runInTx(() => {
      const rawRun = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!rawRun) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapAgentRunRow(rawRun);
      const nowMs = Date.parse(params.nowIso);

      if (Date.parse(run.expires_at) <= nowMs) {
        return { ok: false, errorCode: "PROPOSAL_EXPIRED", errorMessage: "Agent run wall-clock deadline expired" };
      }
      if (
        run.status !== "running" ||
        run.recovery_state !== "none" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !sqliteLeaseHashMatches(run.lease_token_hash, params.leaseTokenHash) ||
        !run.lease_expires_at ||
        Date.parse(run.lease_expires_at) <= nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale, expired, or unauthorized agent-run lease; checkpoint commit rejected",
        };
      }

      const existingCpRaw = this.db
        .prepare(`SELECT * FROM agent_checkpoints WHERE tenant_id = ? AND run_id = ? AND step_index = ? LIMIT 1`)
        .get(params.tenantId, params.runId, params.step.step_index) as Record<string, unknown> | undefined;
      if (existingCpRaw) {
        const existingCp = mapSqliteAgentCheckpoint(existingCpRaw);
        if (existingCp.state_digest === params.checkpoint.state_digest) {
          const sr = this.db
            .prepare(`SELECT * FROM agent_steps WHERE tenant_id = ? AND run_id = ? AND step_index = ? LIMIT 1`)
            .get(params.tenantId, params.runId, params.step.step_index) as Record<string, unknown> | undefined;
          const existingStep: AgentStepRow = sr
            ? {
                id: String(sr.id),
                tenant_id: String(sr.tenant_id),
                run_id: String(sr.run_id),
                step_index: Number(sr.step_index),
                kind: String(sr.kind),
                status: String(sr.status),
                input_redacted: JSON.parse(String(sr.input_redacted_json)) as Record<string, unknown>,
                output_redacted: JSON.parse(String(sr.output_redacted_json)) as Record<string, unknown>,
                proposal_id: sr.proposal_id ? String(sr.proposal_id) : null,
                error_code: sr.error_code ? String(sr.error_code) : null,
                duration_ms: Number(sr.duration_ms),
                created_at: String(sr.created_at),
              }
            : params.step;
          return { ok: true, idempotent: true, run, step: existingStep, checkpoint: existingCp };
        }
        return {
          ok: false,
          errorCode: "DIGEST_MISMATCH",
          errorMessage: `Checkpoint already exists at step ${params.step.step_index} with a different digest; overwriting is forbidden`,
        };
      }

      if (params.step.step_index !== run.current_step) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: `Expected step_index ${run.current_step}, got ${params.step.step_index}`,
        };
      }
      if ((params.expectedPrevCheckpointDigest ?? null) !== (run.last_checkpoint_digest ?? null)) {
        return {
          ok: false,
          errorCode: "DIGEST_MISMATCH",
          errorMessage: "Previous checkpoint digest mismatch; reload latest checkpoint before committing",
        };
      }

      const nextUsage: AgentRunUsage = {
        steps: run.usage.steps + 1,
        input_tokens: run.usage.input_tokens + params.usageDelta.input_tokens,
        output_tokens: run.usage.output_tokens + params.usageDelta.output_tokens,
        cost_micros: run.usage.cost_micros + params.usageDelta.cost_micros,
        tool_calls: run.usage.tool_calls + params.usageDelta.tool_calls,
        proposals_created: run.usage.proposals_created + params.usageDelta.proposals_created,
        wall_clock_ms: Math.max(0, nowMs - Date.parse(run.created_at)),
      };
      if (
        nextUsage.steps > run.limits.max_steps ||
        nextUsage.input_tokens > run.limits.max_input_tokens ||
        nextUsage.output_tokens > run.limits.max_output_tokens ||
        nextUsage.cost_micros > run.limits.max_cost_micros ||
        nextUsage.tool_calls > run.limits.max_tool_calls ||
        nextUsage.proposals_created > run.limits.max_proposals_per_run
      ) {
        return {
          ok: false,
          errorCode: "RATE_LIMITED",
          errorMessage: "Agent run hard usage/budget limit exceeded; step checkpoint rejected",
        };
      }

      this.db
        .prepare(
          `INSERT INTO agent_steps (
             id, tenant_id, run_id, step_index, kind, status, input_redacted_json, output_redacted_json,
             proposal_id, error_code, duration_ms, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.step.id,
          params.step.tenant_id,
          params.step.run_id,
          params.step.step_index,
          params.step.kind,
          params.step.status,
          canonicalizeJson(params.step.input_redacted),
          canonicalizeJson(params.step.output_redacted),
          params.step.proposal_id,
          params.step.error_code,
          params.step.duration_ms,
          params.step.created_at
        );

      if (params.attemptId) {
        this.db
          .prepare(
            `UPDATE agent_step_attempts
             SET status = 'committed',
                 input_tokens = CASE WHEN ? > 0 THEN ? ELSE input_tokens END,
                 output_tokens = CASE WHEN ? > 0 THEN ? ELSE output_tokens END,
                 cost_micros = CASE WHEN ? > 0 THEN ? ELSE cost_micros END,
                 external_proposal_id = COALESCE(?, external_proposal_id),
                 finished_at = ?
             WHERE tenant_id = ? AND run_id = ? AND id = ?`
          )
          .run(
            params.usageDelta.input_tokens,
            params.usageDelta.input_tokens,
            params.usageDelta.output_tokens,
            params.usageDelta.output_tokens,
            params.usageDelta.cost_micros,
            params.usageDelta.cost_micros,
            params.step.proposal_id,
            params.nowIso,
            params.tenantId,
            params.runId,
            params.attemptId
          );
      }

      this.db
        .prepare(
          `INSERT INTO trajectory_records (
             id, tenant_id, run_id, step_index, record_type, payload_redacted_json, digest, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.trajectory.id,
          params.trajectory.tenant_id,
          params.trajectory.run_id,
          params.trajectory.step_index,
          params.trajectory.record_type,
          canonicalizeJson(params.trajectory.payload_redacted),
          params.trajectory.digest,
          params.trajectory.created_at
        );

      this.db
        .prepare(
          `INSERT INTO agent_checkpoints (
             id, tenant_id, run_id, step_index, state_digest, snapshot_redacted_json,
             checkpoint_schema_version, runtime_version, prev_checkpoint_digest, envelope_digest,
             current_node_id, next_node_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.checkpoint.id,
          params.checkpoint.tenant_id,
          params.checkpoint.run_id,
          params.checkpoint.step_index,
          params.checkpoint.state_digest,
          canonicalizeJson(params.checkpoint.snapshot_redacted),
          params.checkpoint.checkpoint_schema_version ?? 1,
          params.checkpoint.runtime_version ?? "1.0.0",
          params.checkpoint.prev_checkpoint_digest ?? null,
          params.checkpoint.envelope_digest ?? null,
          params.checkpoint.current_node_id ?? null,
          params.checkpoint.next_node_id ?? null,
          params.checkpoint.created_at
        );
      const savedCp = mapSqliteAgentCheckpoint(
        this.db
          .prepare(`SELECT * FROM agent_checkpoints WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, params.checkpoint.id) as Record<string, unknown>
      );

      const keepLease = params.nextStatus === "running";
      this.db
        .prepare(
          `UPDATE agent_runs
           SET current_step = ?,
               usage_json = ?,
               status = ?,
               last_checkpoint_id = ?,
               last_checkpoint_digest = ?,
               checkpoint_schema_version = ?,
               runtime_version = ?,
               last_heartbeat_at = ?,
               lease_owner_id = CASE WHEN ? = 1 THEN lease_owner_id ELSE NULL END,
               lease_token_hash = CASE WHEN ? = 1 THEN lease_token_hash ELSE NULL END,
               lease_expires_at = CASE WHEN ? = 1 THEN ? ELSE NULL END,
               updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(
          params.step.step_index + 1,
          canonicalizeJson(nextUsage),
          params.nextStatus,
          savedCp.id,
          savedCp.state_digest,
          savedCp.checkpoint_schema_version ?? 1,
          savedCp.runtime_version ?? "1.0.0",
          params.nowIso,
          keepLease ? 1 : 0,
          keepLease ? 1 : 0,
          keepLease ? 1 : 0,
          params.leaseExpiresAtIso,
          params.nowIso,
          params.tenantId,
          params.runId
        );
      const updatedRun = mapAgentRunRow(
        this.db
          .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, params.runId) as Record<string, unknown>
      );

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.runId,
        event_type: "agent_run.step_checkpoint_committed",
        actor_id: params.workerId,
        actor_role: "worker",
        payload: {
          step_index: params.step.step_index,
          step_id: params.step.id,
          checkpoint_id: savedCp.id,
          state_digest: savedCp.state_digest,
          lease_epoch: params.leaseEpoch,
          next_status: params.nextStatus,
          proposal_id: params.step.proposal_id,
        },
        occurred_at: params.nowIso,
      });

      return { ok: true, idempotent: false, run: updatedRun, step: params.step, checkpoint: savedCp };
    });
  }

  async sweepRecoverableAgentRuns(tenantId: string, nowIso: string): Promise<AgentRunRecoverySweepResult> {
    if (!this.hasAgentRunRecoverySchema) {
      const expiredIds = await this.expireStaleAgentRuns(tenantId, nowIso);
      return { expiredIds, recoverableIds: [], cancelledRecoveredIds: [], operatorRequiredIds: [] };
    }
    return this.runInTx(() => {
      const nowMs = Date.parse(nowIso);
      const allActive = this.db
        .prepare(
          `SELECT * FROM agent_runs
           WHERE tenant_id = ? AND status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling')`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const expiredIds: string[] = [];
      const cancelledRecoveredIds: string[] = [];
      const recoverableIds: string[] = [];
      const operatorRequiredIds: string[] = [];

      for (const raw of allActive) {
        const run = mapAgentRunRow(raw);

        if (run.status !== "cancelling" && Date.parse(run.expires_at) <= nowMs) {
          this.db
            .prepare(
              `UPDATE agent_runs
               SET status = 'expired', lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                   updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run(nowIso, tenantId, run.id);
          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: run.id,
            event_type: "agent_run.expired",
            actor_id: "run_coordinator",
            actor_role: "reaper",
            payload: { expired_at: nowIso },
            occurred_at: nowIso,
          });
          expiredIds.push(run.id);
          continue;
        }

        if (
          run.status === "cancelling" &&
          (!run.lease_expires_at || Date.parse(run.lease_expires_at) <= nowMs)
        ) {
          this.db
            .prepare(
              `UPDATE agent_runs
               SET status = 'failed', cancel_requested = 1, recovery_state = 'none',
                   lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                   last_error = COALESCE(last_error, 'Recovered cancellation after worker stop'),
                   updated_at = ?
               WHERE tenant_id = ? AND id = ?`
            )
            .run(nowIso, tenantId, run.id);
          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: run.id,
            event_type: "agent_run.cancel_recovered",
            actor_id: "run_coordinator",
            actor_role: "reaper",
            payload: { recovered_at: nowIso },
            occurred_at: nowIso,
          });
          cancelledRecoveredIds.push(run.id);
          continue;
        }

        if (
          run.status === "running" &&
          run.recovery_state === "none" &&
          run.lease_owner_id &&
          run.lease_expires_at &&
          Date.parse(run.lease_expires_at) <= nowMs
        ) {
          const rawCp = this.db
            .prepare(`SELECT * FROM agent_checkpoints WHERE tenant_id = ? AND run_id = ? ORDER BY step_index DESC LIMIT 1`)
            .get(tenantId, run.id) as Record<string, unknown> | undefined;
          const latestCp = rawCp ? mapSqliteAgentCheckpoint(rawCp) : null;
          let quarantineReason: string | null = null;

          if (latestCp) {
            const recomputed = hashAgentCheckpointSnapshot(latestCp.snapshot_redacted);
            if (
              recomputed !== latestCp.state_digest ||
              (run.last_checkpoint_digest && run.last_checkpoint_digest !== latestCp.state_digest)
            ) {
              quarantineReason = "Checkpoint digest integrity verification failed during lease recovery";
            }
          }
          if (!quarantineReason) {
            const amb = this.db
              .prepare(
                `SELECT id FROM agent_step_attempts
                 WHERE tenant_id = ? AND run_id = ? AND step_index >= ?
                   AND (
                     (side_effect_capable = 1 AND status IN ('started', 'provider_call_started', 'unknown'))
                     OR status = 'provider_call_unknown'
                   )
                 LIMIT 1`
              )
              .get(tenantId, run.id, run.current_step) as { id: string } | undefined;
            if (amb) {
              quarantineReason = `Ambiguous or side-effect-capable step attempt ${amb.id} requires operator reconciliation`;
            }
          }

          if (quarantineReason) {
            this.db
              .prepare(
                `UPDATE agent_runs
                 SET lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                     recovery_state = 'operator_required', last_recovery_error = ?, updated_at = ?
                 WHERE tenant_id = ? AND id = ?`
              )
              .run(quarantineReason, nowIso, tenantId, run.id);
            this.appendAuditSync({
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: run.id,
              event_type: "agent_run.recovery_operator_required",
              actor_id: "run_coordinator",
              actor_role: "reaper",
              payload: { reason: quarantineReason, expired_lease_owner: run.lease_owner_id },
              occurred_at: nowIso,
            });
            operatorRequiredIds.push(run.id);
          } else {
            this.db
              .prepare(
                `UPDATE agent_runs
                 SET lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                     recovery_state = 'recovering', next_recovery_at = ?, updated_at = ?
                 WHERE tenant_id = ? AND id = ?`
              )
              .run(nowIso, nowIso, tenantId, run.id);
            this.appendAuditSync({
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: run.id,
              event_type: "agent_run.lease_expired_recoverable",
              actor_id: "run_coordinator",
              actor_role: "reaper",
              payload: {
                expired_lease_owner: run.lease_owner_id,
                lease_epoch: run.lease_epoch ?? 0,
                checkpoint_id: latestCp?.id ?? null,
              },
              occurred_at: nowIso,
            });
            recoverableIds.push(run.id);
          }
        }
      }

      return { expiredIds, recoverableIds, cancelledRecoveredIds, operatorRequiredIds };
    });
  }

  async resolveAgentRunRecoveryAtomic(params: {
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
  > {
    if (!this.hasAgentRunRecoverySchema) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply SQLite migration 017" };
    }
    return this.runInTx(() => {
      const raw = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown> | undefined;
      if (!raw) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapAgentRunRow(raw);
      if (run.status === "completed" || run.status === "failed" || run.status === "expired") {
        return { ok: false, errorCode: "STATE_CONFLICT", errorMessage: "Terminal agent run cannot be resolved" };
      }

      if (params.clearAttemptIds.length > 0) {
        this.db
          .prepare(
            `UPDATE agent_step_attempts
             SET status = 'failed', recovery_disposition = 'aborted', error_message = ?, finished_at = ?
             WHERE tenant_id = ? AND run_id = ?
               AND id IN (${params.clearAttemptIds.map(() => "?").join(", ")})
               AND status <> 'committed'`
          )
          .run(params.reason, params.nowIso, params.tenantId, params.runId, ...params.clearAttemptIds);
      }

      const nextStatus: AgentRunState = params.resolution === "abort_run" ? "failed" : "queued";
      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = ?,
               recovery_state = 'none',
               lease_owner_id = NULL,
               lease_token_hash = NULL,
               lease_expires_at = NULL,
               next_recovery_at = NULL,
               last_recovery_error = NULL,
               last_error = CASE WHEN ? = 'failed' THEN ? ELSE last_error END,
               updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(nextStatus, nextStatus, params.reason, params.nowIso, params.tenantId, params.runId);
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.runId,
        event_type: "agent_run.recovery_resolved",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: {
          resolution: params.resolution,
          reason: params.reason,
          cleared_attempt_ids: params.clearAttemptIds,
          next_status: nextStatus,
        },
        occurred_at: params.nowIso,
      });
      const upd = this.db
        .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.runId) as Record<string, unknown>;
      return { ok: true, run: mapAgentRunRow(upd) };
    });
  }
}
