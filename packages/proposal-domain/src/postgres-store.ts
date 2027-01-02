import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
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
  RbacRole,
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

function parseJsonField<T>(val: unknown): T {
  return typeof val === "string" ? (JSON.parse(val) as T) : (val as T);
}

/**
 * Converts a PostgreSQL `timestamptz` value returned by `pg` (usually a JS Date)
 * or an ISO string into a Date without going through `Date.prototype.toString()`,
 * which truncates sub-second milliseconds.
 */
export function toPgDate(val: unknown): Date {
  return val instanceof Date ? val : new Date(String(val));
}

/**
 * Converts a PostgreSQL `timestamptz` value into exact UTC RFC 3339 millisecond
 * precision (`YYYY-MM-DDTHH:mm:ss.sssZ`), preserving milliseconds for v2 audit hashing.
 */
export function toPgIso(val: unknown): string {
  return toPgDate(val).toISOString();
}

function mapPgProposal(r: Record<string, unknown>): ChangeProposalRow {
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
    reconciliation_required: Boolean(r.reconciliation_required),
    reconciliation_attempts: Number(r.reconciliation_attempts),
    ...(r.operator_intervention_required !== undefined
      ? { operator_intervention_required: Boolean(r.operator_intervention_required) }
      : {}),
    parameters: parseJsonField<Record<string, unknown>>(r.parameters_json),
    request_digest: String(r.request_digest),
    preview_digest: r.preview_digest ? String(r.preview_digest) : null,
    target_set_digest: r.target_set_digest ? String(r.target_set_digest) : null,
    idempotency_key_hash: String(r.idempotency_key_hash),
    reason: String(r.reason),
    revision: Number(r.revision),
    expires_at: toPgIso(r.expires_at),
    undo_expires_at: r.undo_expires_at ? toPgIso(r.undo_expires_at) : null,
    created_at: toPgIso(r.created_at),
    updated_at: toPgIso(r.updated_at),
  };
}

function mapPgOutbox(r: Record<string, unknown>): OutboxEventRow {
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
    lease_expires_at: r.lease_expires_at ? toPgIso(r.lease_expires_at) : null,
    attempts: Number(r.attempts),
    next_attempt_at: toPgIso(r.next_attempt_at),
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
      ? { last_recovery_at: r.last_recovery_at ? toPgIso(r.last_recovery_at) : null }
      : {}),
    created_at: toPgIso(r.created_at),
  };
}

function mapPgAgentRun(r: Record<string, unknown>): AgentRunRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    delegation_id: r.delegation_id ? String(r.delegation_id) : null,
    status: r.status as AgentRunState,
    objective: String(r.objective),
    allowed_actions: parseJsonField<string[]>(r.allowed_actions_json),
    limits: parseJsonField<AgentRunLimits>(r.limits_json),
    usage: parseJsonField<AgentRunUsage>(r.usage_json),
    current_step: Number(r.current_step),
    cancel_requested: Boolean(r.cancel_requested),
    last_error: r.last_error ? String(r.last_error) : null,
    lease_owner_id: r.lease_owner_id ? String(r.lease_owner_id) : null,
    lease_token_hash: r.lease_token_hash ? String(r.lease_token_hash) : null,
    lease_epoch: r.lease_epoch !== undefined && r.lease_epoch !== null ? Number(r.lease_epoch) : 0,
    lease_expires_at: r.lease_expires_at ? toPgIso(r.lease_expires_at) : null,
    last_heartbeat_at: r.last_heartbeat_at ? toPgIso(r.last_heartbeat_at) : null,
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
    next_recovery_at: r.next_recovery_at ? toPgIso(r.next_recovery_at) : null,
    last_recovery_error: r.last_recovery_error ? String(r.last_recovery_error) : null,
    created_at: toPgIso(r.created_at),
    updated_at: toPgIso(r.updated_at),
    expires_at: toPgIso(r.expires_at),
  };
}

function mapPgAgentCheckpoint(r: Record<string, unknown>): AgentCheckpointRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    run_id: String(r.run_id),
    step_index: Number(r.step_index),
    state_digest: String(r.state_digest),
    snapshot_redacted: parseJsonField<Record<string, unknown>>(r.snapshot_redacted_json),
    checkpoint_schema_version:
      r.checkpoint_schema_version !== undefined && r.checkpoint_schema_version !== null
        ? Number(r.checkpoint_schema_version)
        : 1,
    runtime_version: r.runtime_version ? String(r.runtime_version) : "1.0.0",
    prev_checkpoint_digest: r.prev_checkpoint_digest ? String(r.prev_checkpoint_digest) : null,
    envelope_digest: r.envelope_digest ? String(r.envelope_digest) : null,
    current_node_id: r.current_node_id ? String(r.current_node_id) : null,
    next_node_id: r.next_node_id ? String(r.next_node_id) : null,
    created_at: toPgIso(r.created_at),
  };
}

function mapPgAgentStepAttempt(r: Record<string, unknown>): AgentStepAttemptRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    run_id: String(r.run_id),
    step_index: Number(r.step_index),
    attempt_number: Number(r.attempt_number),
    idempotency_key: String(r.idempotency_key),
    lease_epoch: Number(r.lease_epoch),
    kind: String(r.kind) as AgentStepAttemptKind,
    side_effect_capable: Boolean(r.side_effect_capable),
    input_digest: String(r.input_digest),
    input_redacted: parseJsonField<Record<string, unknown>>(r.input_redacted_json),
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
    recovery_disposition: r.recovery_disposition ? (String(r.recovery_disposition) as AgentStepRecoveryDisposition) : null,
    error_code: r.error_code ? String(r.error_code) : null,
    error_message: r.error_message ? String(r.error_message) : null,
    started_at: toPgIso(r.started_at),
    finished_at: r.finished_at ? toPgIso(r.finished_at) : null,
  };
}

function leaseHashMatches(stored: string | null | undefined, supplied: string): boolean {
  if (!stored || stored.length !== supplied.length) return false;
  return timingSafeEqual(Buffer.from(stored, "utf8"), Buffer.from(supplied, "utf8"));
}

function mapPgDelegation(r: Record<string, unknown>): DelegationChainRow {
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
    scopes: parseJsonField<string[]>(r.scopes_json),
    allowed_actions: parseJsonField<string[]>(r.allowed_actions_json),
    max_calls: Number(r.max_calls),
    used_calls: Number(r.used_calls),
    expires_at: toPgIso(r.expires_at),
    revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
    created_at: toPgIso(r.created_at),
  };
}

export class PostgresControlPlaneStore implements ControlPlaneStore {
  private evidenceV2SchemaPromise: Promise<boolean> | null = null;
  private checkpointOutboxSchemaPromise: Promise<boolean> | null = null;
  private recoverySchemaPromise: Promise<boolean> | null = null;
  private integrationsSchemaPromise: Promise<boolean> | null = null;
  private alertsSchemaPromise: Promise<boolean> | null = null;
  private revokedSessionsSchemaPromise: Promise<boolean> | null = null;
  private authRateLimitsSchemaPromise: Promise<boolean> | null = null;
  private orgOidcSchemaPromise: Promise<boolean> | null = null;
  private agentSodSchemaPromise: Promise<boolean> | null = null;
  private localDevCredentialsSchemaPromise: Promise<boolean> | null = null;
  private workerHeartbeatsSchemaPromise: Promise<boolean> | null = null;
  private agentRunRecoverySchemaPromise: Promise<boolean> | null = null;

  constructor(private readonly pool: Pool) {}

  private hasEvidenceV2Schema(client?: PoolClient): Promise<boolean> {
    if (!this.evidenceV2SchemaPromise) {
      const executor = client ?? this.pool;
      this.evidenceV2SchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.columns
           WHERE table_schema = 'public'
             AND (
               (table_name = 'audit_events' AND column_name = 'hash_version')
               OR (table_name = 'signing_keys' AND column_name = 'purpose')
             )`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 2)
        .catch(() => false);
    }
    return this.evidenceV2SchemaPromise;
  }

  private hasCheckpointOutboxSchema(client?: PoolClient): Promise<boolean> {
    if (!this.checkpointOutboxSchemaPromise) {
      const executor = client ?? this.pool;
      this.checkpointOutboxSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name IN ('checkpoint_outbox', 'checkpoint_anchors')`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 2)
        .catch(() => false);
    }
    return this.checkpointOutboxSchemaPromise;
  }

  private hasRecoverySchema(client?: PoolClient): Promise<boolean> {
    if (!this.recoverySchemaPromise) {
      const executor = client ?? this.pool;
      this.recoverySchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'edge_completion_idempotency'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.recoverySchemaPromise;
  }

  private hasWorkerHeartbeatsSchema(client?: PoolClient): Promise<boolean> {
    if (!this.workerHeartbeatsSchemaPromise) {
      const executor = client ?? this.pool;
      this.workerHeartbeatsSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'worker_heartbeats'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.workerHeartbeatsSchemaPromise;
  }

  private hasIntegrationsSchema(client?: PoolClient): Promise<boolean> {
    if (!this.integrationsSchemaPromise) {
      const executor = client ?? this.pool;
      this.integrationsSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'tenant_integrations'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.integrationsSchemaPromise;
  }

  private hasAlertsSchema(client?: PoolClient): Promise<boolean> {
    if (!this.alertsSchemaPromise) {
      const executor = client ?? this.pool;
      this.alertsSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name IN ('alert_rules', 'alert_instances', 'incidents', 'incident_timeline_notes')`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 4)
        .catch(() => false);
    }
    return this.alertsSchemaPromise;
  }

  private hasRevokedSessionsSchema(client?: PoolClient): Promise<boolean> {
    if (!this.revokedSessionsSchemaPromise) {
      const executor = client ?? this.pool;
      this.revokedSessionsSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'revoked_sessions'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.revokedSessionsSchemaPromise;
  }

  private hasAuthRateLimitsSchema(client?: PoolClient): Promise<boolean> {
    if (!this.authRateLimitsSchemaPromise) {
      const executor = client ?? this.pool;
      this.authRateLimitsSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'auth_rate_limits'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.authRateLimitsSchemaPromise;
  }

  private hasOrgOidcSchema(client?: PoolClient): Promise<boolean> {
    if (!this.orgOidcSchemaPromise) {
      const executor = client ?? this.pool;
      this.orgOidcSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'org_oidc_providers'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.orgOidcSchemaPromise;
  }

  private hasAgentSodSchema(client?: PoolClient): Promise<boolean> {
    if (!this.agentSodSchemaPromise) {
      const executor = client ?? this.pool;
      this.agentSodSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.columns
           WHERE table_schema = 'public'
             AND (
               (table_name = 'agent_clients' AND column_name = 'created_by_user_id')
               OR (table_name = 'change_proposals' AND column_name = 'initiator_user_id')
             )`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 2)
        .catch(() => false);
    }
    return this.agentSodSchemaPromise;
  }

  private hasAgentRunRecoverySchema(client?: PoolClient): Promise<boolean> {
    if (!this.agentRunRecoverySchemaPromise) {
      const executor = client ?? this.pool;
      this.agentRunRecoverySchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'agent_step_attempts'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.agentRunRecoverySchemaPromise;
  }

  private hasLocalDevCredentialsSchema(client?: PoolClient): Promise<boolean> {
    if (!this.localDevCredentialsSchemaPromise) {
      const executor = client ?? this.pool;
      this.localDevCredentialsSchemaPromise = executor
        .query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = 'local_dev_credentials'`
        )
        .then((res) => Number(res.rows[0]?.cnt ?? 0) === 1)
        .catch(() => false);
    }
    return this.localDevCredentialsSchemaPromise;
  }

  /**
   * Executes a transaction scoped strictly to `tenantId` via transaction-local
   * `set_config('app.tenant_id', $1, true)` (PgBouncer transaction-pooling safe, ADR-010).
   */
  private async runInTenantTx<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const res = await fn(client);
      await client.query("COMMIT");
      return res;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Serialized per-aggregate audit append using row-level lock on `evidence_heads` (Fixes D2).
   * Lock Order Tier 5 (always acquired last inside any transaction).
   */
  private async appendAudit(
    client: PoolClient,
    ev: AuditEventAppendInput
  ): Promise<void> {
    const occurredAt = normalizeAuditTimestamp(ev.occurred_at);
    assertCanonicalAuditValue(ev.payload, "$.payload");
    const hasEvidenceV2 = await this.hasEvidenceV2Schema(client);

    await client.query(
      `INSERT INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
       VALUES ($1, $2, 0, NULL, $3)
       ON CONFLICT (tenant_id, aggregate_id) DO NOTHING`,
      [ev.tenant_id, ev.aggregate_id, occurredAt]
    );

    const headRes = await client.query<{ last_sequence: string; last_digest: string | null }>(
      `SELECT last_sequence, last_digest
       FROM evidence_heads
       WHERE tenant_id = $1 AND aggregate_id = $2
       FOR UPDATE`,
      [ev.tenant_id, ev.aggregate_id]
    );
    const head = headRes.rows[0];
    const seq = head ? Number(head.last_sequence) + 1 : 1;
    const prevHash = head?.last_digest ?? null;

    if (hasEvidenceV2) {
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

      await client.query(
        `INSERT INTO audit_events (
          id, tenant_id, aggregate_id, sequence, hash_version, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
        ) VALUES ($1, $2, $3, $4, 'v2', $5, $6, $7, $8::jsonb, $9, $10, $11)`,
        [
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
          occurredAt,
        ]
      );

      await client.query(
        `UPDATE evidence_heads
         SET last_sequence = $1, last_digest = $2, last_hash_version = 'v2', updated_at = $3
         WHERE tenant_id = $4 AND aggregate_id = $5`,
        [seq, digest, occurredAt, ev.tenant_id, ev.aggregate_id]
      );

      if (await this.hasCheckpointOutboxSchema(client)) {
        const checkpointId = randomUUID();
        const { opening, leafHash } = createCheckpointLeafCommitment({
          tenantId: ev.tenant_id,
          aggregateId: ev.aggregate_id,
          sequence: seq,
          eventDigest: digest,
          hashVersion: "v2",
          checkpointId,
        });
        await client.query(
          `INSERT INTO checkpoint_outbox (
            id, tenant_id, aggregate_id, sequence, event_id, event_digest, hash_version,
            commitment_nonce, leaf_hash, status, coalesced_into_id, attempts,
            next_attempt_at, last_error, created_at, updated_at, dispatched_at, acknowledged_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'v2',$7,$8,'PENDING',NULL,0,$9,NULL,$9,$9,NULL,NULL)`,
          [
            checkpointId,
            ev.tenant_id,
            ev.aggregate_id,
            seq,
            ev.id,
            digest,
            opening.nonce,
            leafHash,
            occurredAt,
          ]
        );
      }
      return;
    }

    const digest = hashAuditEvent(seq, ev.event_type, ev.payload, prevHash, occurredAt);

    await client.query(
      `INSERT INTO audit_events (
        id, tenant_id, aggregate_id, sequence, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
      [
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
        occurredAt,
      ]
    );

    await client.query(
      `UPDATE evidence_heads
       SET last_sequence = $1, last_digest = $2, updated_at = $3
       WHERE tenant_id = $4 AND aggregate_id = $5`,
      [seq, digest, occurredAt, ev.tenant_id, ev.aggregate_id]
    );
  }

  private async notifyOutbox(client: PoolClient, tenantId: string, environmentId: string): Promise<void> {
    await client.query(`SELECT pg_notify('handrail_outbox', $1)`, [
      JSON.stringify({ tenant_id: tenantId, environment_id: environmentId }),
    ]);
  }

  async getSigningKeys(includeRetired = false, purpose?: SigningKeyPurpose): Promise<SigningKeyRow[]> {
    const hasEvidenceV2 = await this.hasEvidenceV2Schema();
    if (hasEvidenceV2) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (!includeRetired) {
        clauses.push(`status IN ('active', 'grace')`);
      }
      if (purpose) {
        params.push(purpose);
        clauses.push(`purpose = $${params.length}`);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
      const res = await this.pool.query(
        `SELECT kid, public_key_pem, purpose, status, not_before, not_after, revoked_at, compromised_at, revocation_reason, created_at
         FROM signing_keys${where}`,
        params
      );
      return res.rows.map((r) => ({
        kid: String(r.kid),
        public_key_pem: String(r.public_key_pem),
        purpose: (r.purpose ? String(r.purpose) : "approval") as SigningKeyPurpose,
        status: r.status as SigningKeyRow["status"],
        not_before: r.not_before ? toPgIso(r.not_before) : null,
        not_after: r.not_after ? toPgIso(r.not_after) : null,
        revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
        compromised_at: r.compromised_at ? toPgIso(r.compromised_at) : null,
        revocation_reason: r.revocation_reason ? String(r.revocation_reason) : null,
        created_at: toPgIso(r.created_at),
      }));
    }

    const res = includeRetired
      ? await this.pool.query(`SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys`)
      : await this.pool.query(
          `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status IN ('active', 'grace')`
        );
    const mapped: SigningKeyRow[] = res.rows.map((r) => ({
      kid: String(r.kid),
      public_key_pem: String(r.public_key_pem),
      purpose: "approval",
      status: r.status as SigningKeyRow["status"],
      not_before: null,
      not_after: r.not_after ? toPgIso(r.not_after) : null,
      revoked_at: null,
      compromised_at: null,
      revocation_reason: null,
      created_at: toPgIso(r.created_at),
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
    const hasEvidenceV2 = await this.hasEvidenceV2Schema();
    if (hasEvidenceV2) {
      await this.pool.query(
        `INSERT INTO signing_keys (
          kid, public_key_pem, purpose, status, not_before, not_after, revoked_at, compromised_at, revocation_reason, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (kid) DO UPDATE SET
          public_key_pem = EXCLUDED.public_key_pem,
          purpose = EXCLUDED.purpose,
          status = EXCLUDED.status,
          not_before = EXCLUDED.not_before,
          not_after = EXCLUDED.not_after,
          revoked_at = EXCLUDED.revoked_at,
          compromised_at = EXCLUDED.compromised_at,
          revocation_reason = EXCLUDED.revocation_reason`,
        [
          key.kid,
          key.public_key_pem,
          key.purpose ?? "approval",
          key.status,
          key.not_before ?? null,
          key.not_after,
          key.revoked_at ?? null,
          key.compromised_at ?? null,
          key.revocation_reason ?? null,
          key.created_at,
        ]
      );
      return;
    }
    await this.pool.query(
      `INSERT INTO signing_keys (kid, public_key_pem, status, not_after, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (kid) DO UPDATE SET public_key_pem = EXCLUDED.public_key_pem, status = EXCLUDED.status, not_after = EXCLUDED.not_after`,
      [key.kid, key.public_key_pem, key.status, key.not_after, key.created_at]
    );
  }

  async revokeSigningKey(params: {
    kid: string;
    revokedAt: string;
    compromisedAt?: string | null;
    reason: string;
  }): Promise<boolean> {
    const hasEvidenceV2 = await this.hasEvidenceV2Schema();
    if (!hasEvidenceV2) {
      throw new HandrailError(
        "INTERNAL_ERROR",
        "Signing key revocation requires migration 010_evidence_v2_and_key_lifecycle.sql"
      );
    }
    const revokedAt = normalizeAuditTimestamp(params.revokedAt);
    const compromisedAt = params.compromisedAt ? normalizeAuditTimestamp(params.compromisedAt) : null;
    const res = await this.pool.query(
      `UPDATE signing_keys
       SET status = 'revoked',
           revoked_at = COALESCE(revoked_at, $2),
           compromised_at = COALESCE($3, compromised_at),
           revocation_reason = $4
       WHERE kid = $1`,
      [params.kid, revokedAt, compromisedAt, params.reason]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM environments WHERE tenant_id = $1 AND name = $2`, [tenantId, name]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        name: String(r.name),
        write_enabled: Boolean(r.write_enabled),
        kill_switch_state: Boolean(r.kill_switch_state),
        kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
        updated_at: toPgIso(r.updated_at),
      };
    });
  }

  async getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM environments WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        environmentId,
      ]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        name: String(r.name),
        write_enabled: Boolean(r.write_enabled),
        kill_switch_state: Boolean(r.kill_switch_state),
        kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
        updated_at: toPgIso(r.updated_at),
      };
    });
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 2: environments
      await client.query(
        `UPDATE environments SET kill_switch_state = $1, kill_switch_reason = $2, updated_at = $3 WHERE tenant_id = $4 AND id = $5`,
        [params.active, params.reason, params.nowIso, params.tenantId, params.environmentId]
      );

      const cancelled: string[] = [];
      if (params.active) {
        // Lock Order Tier 3: change_proposals (ordered deterministically by id)
        const queued = await client.query<{ id: string; revision: string }>(
          `SELECT id, revision FROM change_proposals
           WHERE tenant_id = $1 AND environment_id = $2 AND status IN ('PENDING_REVIEW', 'APPROVED')
           ORDER BY id ASC FOR UPDATE`,
          [params.tenantId, params.environmentId]
        );
        for (const p of queued.rows) {
          await client.query(
            `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'kill_switch_blocked', decision_source = 'policy', revision = revision + 1, updated_at = $1
             WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
            [params.nowIso, p.id, params.tenantId, Number(p.revision)]
          );
          // Lock Order Tier 4: outbox_events
          await client.query(
            `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'kill_switch_activated'
             WHERE tenant_id = $1 AND proposal_id = $2 AND delivery_state = 'pending'`,
            [params.tenantId, p.id]
          );
          // Lock Order Tier 5: evidence_heads -> audit_events
          await this.appendAudit(client, {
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

      await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM users WHERE tenant_id = $1 AND external_subject = $2`, [
        tenantId,
        externalSubject,
      ]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        external_subject: String(r.external_subject),
        role: String(r.role),
        status: r.status as "active" | "disabled",
        mfa_verified: Boolean(r.mfa_verified),
        password_hash: r.password_hash ? String(r.password_hash) : null,
        created_at: toPgIso(r.created_at),
      };
    });
  }

  async getUserById(tenantId: string, userId: string): Promise<UserRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM users WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        external_subject: String(r.external_subject),
        role: String(r.role),
        status: r.status as "active" | "disabled",
        mfa_verified: Boolean(r.mfa_verified),
        password_hash: r.password_hash ? String(r.password_hash) : null,
        created_at: toPgIso(r.created_at),
      };
    });
  }

  async upsertFederatedIdentity(input: FederatedIdentityUpsertInput): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      "SELECT public.handrail_upsert_identity($1, $2, $3, $4) AS id",
      [input.issuer, input.subject, input.email ?? null, input.emailVerified]
    );
    const id = result.rows[0]?.id;
    if (!id) {
      throw new HandrailError("INTERNAL_ERROR", "Federated identity upsert returned no identity ID");
    }
    return String(id);
  }

  async findActiveFederatedIdentityId(issuer: string, subject: string): Promise<string | null> {
    const result = await this.pool.query<{ id: string | null }>(
      "SELECT public.handrail_lookup_identity_id($1, $2) AS id",
      [issuer, subject]
    );
    return result.rows[0]?.id ? String(result.rows[0].id) : null;
  }

  async linkFederatedIdentityToUser(tenantId: string, identityId: string, userId: string): Promise<void> {
    await this.runInTenantTx(tenantId, async (client) => {
      try {
        await client.query(
          "INSERT INTO identity_memberships (tenant_id, identity_id, user_id) " +
            "VALUES ($1, $2, $3) ON CONFLICT (tenant_id, identity_id) DO NOTHING",
          [tenantId, identityId, userId]
        );
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
          throw new HandrailError("STATE_CONFLICT", "User is already linked to a different federated identity in this tenant");
        }
        throw error;
      }
      const existing = await client.query<{ user_id: string; status: string }>(
        "SELECT user_id, status FROM identity_memberships WHERE tenant_id = $1 AND identity_id = $2",
        [tenantId, identityId]
      );
      const row = existing.rows[0];
      if (!row || String(row.user_id) !== userId || row.status !== "active") {
        throw new HandrailError("STATE_CONFLICT", "Federated identity is already linked to another or inactive tenant membership");
      }
    });
  }

  async rebindTenantMembershipIdentity(params: {
    tenantId: string;
    userId: string;
    expectedFromIdentityId: string;
    toIdentityId: string;
    nowIso: string;
  }): Promise<boolean> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      try {
        const res = await client.query(
          `UPDATE identity_memberships
           SET identity_id = $4, updated_at = $5
           WHERE tenant_id = $1 AND user_id = $2 AND identity_id = $3 AND status = 'active'`,
          [params.tenantId, params.userId, params.expectedFromIdentityId, params.toIdentityId, params.nowIso]
        );
        return (res.rowCount ?? 0) === 1;
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
          throw new HandrailError(
            "STATE_CONFLICT",
            "Federated identity is already linked to another tenant membership"
          );
        }
        throw error;
      }
    });
  }

  async getActiveFederatedIdentityMembership(
    tenantId: string,
    identityId: string
  ): Promise<FederatedIdentityMembershipRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const result = await client.query(
        `SELECT
           u.id,
           u.tenant_id,
           u.external_subject,
           u.role,
           u.status,
           u.mfa_verified,
           u.password_hash,
           u.created_at,
           COALESCE(
             array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL),
             ARRAY[]::text[]
           ) AS active_roles
         FROM identity_memberships m
         JOIN users u
           ON u.tenant_id = m.tenant_id
          AND u.id = m.user_id
         LEFT JOIN user_role_bindings r
           ON r.tenant_id = m.tenant_id
          AND r.user_id = m.user_id
          AND r.revoked_at IS NULL
          AND (r.expires_at IS NULL OR r.expires_at > now())
         WHERE m.tenant_id = $1
           AND m.identity_id = $2
           AND m.status = 'active'
           AND u.status = 'active'
         GROUP BY u.id, m.status`,
        [tenantId, identityId]
      );
      const row = result.rows[0];
      if (!row) return null;
      const activeRoles: FederatedIdentityMembershipRow["roles"] = [];
      const rawRoles: unknown[] = Array.isArray(row.active_roles) ? row.active_roles as unknown[] : [];
      for (const role of rawRoles) {
        const parsedRole = RbacRole.safeParse(String(role));
        if (parsedRole.success) activeRoles.push(parsedRole.data);
      }
      return {
        user: {
          id: String(row.id),
          tenant_id: String(row.tenant_id),
          external_subject: String(row.external_subject),
          role: String(row.role),
          status: row.status as "active" | "disabled",
          mfa_verified: Boolean(row.mfa_verified),
          password_hash: row.password_hash ? String(row.password_hash) : null,
          created_at: toPgIso(row.created_at),
        },
        roles: activeRoles,
      };
    });
  }

  async findAgentByKeyId(keyId: string): Promise<AgentClientRow | null> {
    const res = await this.pool.query(`SELECT * FROM handrail_lookup_agent_by_key_id($1)`, [keyId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: parseJsonField<string[]>(r.scopes_json),
      expires_at: toPgIso(r.expires_at),
      revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
      created_at: toPgIso(r.created_at),
    };
  }

  async getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM agent_clients WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        agentId,
      ]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        client_id: String(r.client_id),
        key_id: String(r.key_id),
        token_hash: String(r.token_hash),
        audience: String(r.audience),
        scopes: parseJsonField<string[]>(r.scopes_json),
        expires_at: toPgIso(r.expires_at),
        revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
        created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
        created_at: toPgIso(r.created_at),
      };
    });
  }

  async listAgents(tenantId: string): Promise<AgentClientRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM agent_clients WHERE tenant_id = $1 ORDER BY created_at DESC`, [
        tenantId,
      ]);
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        client_id: String(r.client_id),
        key_id: String(r.key_id),
        token_hash: String(r.token_hash),
        audience: String(r.audience),
        scopes: parseJsonField<string[]>(r.scopes_json),
        expires_at: toPgIso(r.expires_at),
        revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
        created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
        created_at: toPgIso(r.created_at),
      }));
    });
  }

  async revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`UPDATE agent_clients SET revoked_at = $1 WHERE tenant_id = $2 AND id = $3`, [
        revokedAtIso,
        tenantId,
        agentId,
      ]);
      // Cascade revocation to any sub-agent delegations rooted at this agent
      await client.query(
        `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, $1) WHERE tenant_id = $2 AND root_agent_id = $3`,
        [revokedAtIso, tenantId, agentId]
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM action_definitions WHERE tenant_id = $1 AND enabled = true`, [
        tenantId,
      ]);
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        action_name: String(r.action_name),
        version: Number(r.version),
        definition: parseJsonField<ActionDefinition>(r.definition_json),
        max_rows: Number(r.max_rows),
        enabled: Boolean(r.enabled),
        created_at: toPgIso(r.created_at),
      }));
    });
  }

  async getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res =
        version !== undefined
          ? await client.query(
              `SELECT * FROM action_definitions WHERE tenant_id = $1 AND action_name = $2 AND version = $3`,
              [tenantId, actionName, version]
            )
          : await client.query(
              `SELECT * FROM action_definitions WHERE tenant_id = $1 AND action_name = $2 AND enabled = true ORDER BY version DESC LIMIT 1`,
              [tenantId, actionName]
            );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        action_name: String(r.action_name),
        version: Number(r.version),
        definition: parseJsonField<ActionDefinition>(r.definition_json),
        max_rows: Number(r.max_rows),
        enabled: Boolean(r.enabled),
        created_at: toPgIso(r.created_at),
      };
    });
  }

  async upsertActionDefinition(row: ActionDefinitionRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
         ON CONFLICT (tenant_id, action_name, version) DO UPDATE SET definition_json = EXCLUDED.definition_json, max_rows = EXCLUDED.max_rows, enabled = EXCLUDED.enabled`,
        [
          row.id,
          row.tenant_id,
          row.action_name,
          row.version,
          canonicalizeJson(row.definition),
          row.max_rows,
          row.enabled,
          row.created_at,
        ]
      );
    });
  }

  async getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM policy_versions WHERE tenant_id = $1 AND environment_id = $2 ORDER BY version DESC LIMIT 1`,
        [tenantId, environmentId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        version: Number(r.version),
        digest: String(r.digest),
        rules: parseJsonField<PolicyRuleSetV2>(r.rules_json),
        signature: String(r.signature),
        kid: String(r.kid),
        valid_until: toPgIso(r.valid_until),
        published_by: String(r.published_by),
        published_at: toPgIso(r.published_at),
      };
    });
  }

  async listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM policy_versions WHERE tenant_id = $1 AND environment_id = $2 ORDER BY version DESC`,
        [tenantId, environmentId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        version: Number(r.version),
        digest: String(r.digest),
        rules: parseJsonField<PolicyRuleSetV2>(r.rules_json),
        signature: String(r.signature),
        kid: String(r.kid),
        valid_until: toPgIso(r.valid_until),
        published_by: String(r.published_by),
        published_at: toPgIso(r.published_at),
      }));
    });
  }

  async publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }> {
    return this.runInTenantTx(params.policy.tenant_id, async (client) => {
      const p = params.policy;
      // Lock Order Tier 2: environments
      await client.query(`SELECT id FROM environments WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        p.tenant_id,
        p.environment_id,
      ]);

      await client.query(
        `INSERT INTO policy_versions (
          id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
        [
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
          p.published_at,
        ]
      );

      // Lock Order Tier 3: change_proposals
      const open = await client.query<{ id: string; revision: string; policy_version: string }>(
        `SELECT id, revision, policy_version FROM change_proposals
         WHERE tenant_id = $1 AND environment_id = $2 AND status IN ('PENDING_REVIEW', 'APPROVED') AND policy_version < $3
         ORDER BY id ASC FOR UPDATE`,
        [p.tenant_id, p.environment_id, p.version]
      );

      const invalidatedProposalIds: string[] = [];
      for (const prop of open.rows) {
        await client.query(
          `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'policy_drift', decision_source = 'policy', revision = revision + 1, updated_at = $1
           WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
          [params.nowIso, prop.id, p.tenant_id, Number(prop.revision)]
        );
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: p.tenant_id,
          aggregate_id: prop.id,
          event_type: "proposal.invalidated_policy_drift",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: { old_policy_version: Number(prop.policy_version), new_policy_version: p.version },
          occurred_at: params.nowIso,
        });
        invalidatedProposalIds.push(prop.id);
      }

      await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ request_fingerprint: string; proposal_id: string }>(
        `SELECT request_fingerprint, proposal_id FROM idempotency_records
         WHERE tenant_id = $1 AND agent_id = $2 AND action_scope = $3 AND key_hash = $4`,
        [tenantId, agentId, actionScope, keyHash]
      );
      return res.rows[0] ?? null;
    });
  }

  /**
   * Fixes D1: Atomic savepoint-backed idempotency insert inside the transaction.
   * Zero 23505 exceptions or 500s under 100-way concurrent identical/conflicting submissions.
   */
  async createProposalAtomic(input: CreateProposalAtomicInput): Promise<CreateProposalAtomicResult> {
    const pr = input.proposal;
    return this.runInTenantTx(pr.tenant_id, async (client) => {
      // Lock Order Tier 2: environments shared check
      await client.query(`SELECT id FROM environments WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [
        pr.tenant_id,
        pr.environment_id,
      ]);

      const hasSod = await this.hasAgentSodSchema(client);
      await client.query("SAVEPOINT sp_create_proposal");
      if (hasSod) {
        await client.query(
          `INSERT INTO change_proposals (
            id, tenant_id, environment_id, agent_id, initiator_user_id, action_name, action_version,
            policy_version_id, policy_version, policy_digest, mode, status,
            terminal_reason, decision_source, reconciliation_required, reconciliation_attempts,
            parameters_json, request_digest, preview_digest, target_set_digest,
            idempotency_key_hash, reason, revision, expires_at, undo_expires_at, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)`,
          [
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
            pr.reconciliation_required,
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
            pr.updated_at,
          ]
        );
      } else {
        await client.query(
          `INSERT INTO change_proposals (
            id, tenant_id, environment_id, agent_id, action_name, action_version,
            policy_version_id, policy_version, policy_digest, mode, status,
            terminal_reason, decision_source, reconciliation_required, reconciliation_attempts,
            parameters_json, request_digest, preview_digest, target_set_digest,
            idempotency_key_hash, reason, revision, expires_at, undo_expires_at, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
          [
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
            pr.reconciliation_required,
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
            pr.updated_at,
          ]
        );
      }

      const idemRes = await client.query(
        `INSERT INTO idempotency_records (id, tenant_id, agent_id, action_scope, key_hash, request_fingerprint, proposal_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, agent_id, action_scope, key_hash) DO NOTHING
         RETURNING id`,
        [
          input.idempotencyId,
          pr.tenant_id,
          pr.agent_id,
          input.actionScope,
          pr.idempotency_key_hash,
          pr.request_digest,
          pr.id,
          pr.created_at,
        ]
      );

      if ((idemRes.rowCount ?? 0) === 0) {
        // Concurrent request won the unique idempotency constraint: rollback proposal insert cleanly
        await client.query("ROLLBACK TO SAVEPOINT sp_create_proposal");
        await client.query("RELEASE SAVEPOINT sp_create_proposal");
        const existingRes = await client.query<{ request_fingerprint: string; proposal_id: string }>(
          `SELECT request_fingerprint, proposal_id FROM idempotency_records
           WHERE tenant_id = $1 AND agent_id = $2 AND action_scope = $3 AND key_hash = $4`,
          [pr.tenant_id, pr.agent_id, input.actionScope, pr.idempotency_key_hash]
        );
        const row = existingRes.rows[0];
        return {
          created: false,
          existingProposalId: row?.proposal_id,
          existingFingerprint: row?.request_fingerprint,
        };
      }

      await client.query("RELEASE SAVEPOINT sp_create_proposal");

      if (input.outboxTask) {
        const ob = input.outboxTask;
        await client.query(
          `INSERT INTO outbox_events (
            id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, 0, NULL, 0, $6, $7, $8)`,
          [ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at]
        );
        await this.notifyOutbox(client, ob.tenant_id, ob.environment_id);
      }

      await this.appendAudit(client, input.initialEvent);
      return { created: true };
    });
  }

  async getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM change_proposals WHERE id = $1 AND tenant_id = $2`, [
        proposalId,
        tenantId,
      ]);
      return res.rows[0] ? mapPgProposal(res.rows[0]) : null;
    });
  }

  async listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = statusFilter
        ? await client.query(
            `SELECT * FROM change_proposals WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC`,
            [tenantId, statusFilter]
          )
        : await client.query(`SELECT * FROM change_proposals WHERE tenant_id = $1 ORDER BY created_at DESC`, [
            tenantId,
          ]);
      return res.rows.map(mapPgProposal);
    });
  }

  async getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM proposal_row_snapshots WHERE tenant_id = $1 AND proposal_id = $2`,
        [tenantId, proposalId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        proposal_id: String(r.proposal_id),
        row_count: Number(r.row_count),
        pk_set_digest: String(r.pk_set_digest),
        redacted_diff: parseJsonField<ProposalSnapshotRow["redacted_diff"]>(r.redacted_diff_json),
        created_at: toPgIso(r.created_at),
      };
    });
  }

  async getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null> {
    const all = await this.listApprovals(tenantId, proposalId);
    return all[0] ?? null;
  }

  async listApprovals(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM approval_decisions WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY created_at DESC`,
        [tenantId, proposalId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        proposal_id: String(r.proposal_id),
        decision: r.decision as "approved" | "rejected",
        reviewer_id: String(r.reviewer_id),
        exact_preview_digest: String(r.exact_preview_digest),
        policy_version: Number(r.policy_version),
        artifact_json: r.artifact_json ? parseJsonField<Record<string, unknown>>(r.artifact_json) : null,
        reason: String(r.reason),
        consumed_at: r.consumed_at ? toPgIso(r.consumed_at) : null,
        expires_at: toPgIso(r.expires_at),
        created_at: toPgIso(r.created_at),
      }));
    });
  }

  async transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean> {
    const rollbackSentinel = Symbol("rollback_transition");
    try {
      return await this.runInTenantTx(input.tenantId, async (client) => {
        const sets: string[] = ["status = $1", "revision = revision + 1", "updated_at = $2"];
        const params: unknown[] = [input.nextStatus, input.updatedAt];

        const push = (col: string, val: unknown) => {
          params.push(val);
          sets.push(`${col} = $${params.length}`);
        };

        const hasRecovery = await this.hasRecoverySchema(client);
        if (input.terminalReason !== undefined) push("terminal_reason", input.terminalReason);
        if (input.decisionSource !== undefined) push("decision_source", input.decisionSource);
        if (input.reconciliationRequired !== undefined) push("reconciliation_required", input.reconciliationRequired);
        if (input.reconciliationAttempts !== undefined) push("reconciliation_attempts", input.reconciliationAttempts);
        if (input.operatorInterventionRequired !== undefined && hasRecovery) {
          push("operator_intervention_required", input.operatorInterventionRequired);
        }
        if (input.previewDigest !== undefined) push("preview_digest", input.previewDigest);
        if (input.targetSetDigest !== undefined) push("target_set_digest", input.targetSetDigest);
        if (input.undoExpiresAt !== undefined) push("undo_expires_at", input.undoExpiresAt);

        const idIdx = params.length + 1;
        const tenIdx = params.length + 2;
        const revIdx = params.length + 3;
        const res = await client.query(
          `UPDATE change_proposals SET ${sets.join(", ")} WHERE id = $${idIdx} AND tenant_id = $${tenIdx} AND revision = $${revIdx}`,
          [...params, input.proposalId, input.tenantId, input.expectedRevision]
        );
        if ((res.rowCount ?? 0) !== 1) return false;

        if (input.snapshot) {
          const s = input.snapshot;
          await client.query(
            `INSERT INTO proposal_row_snapshots (id, tenant_id, proposal_id, row_count, pk_set_digest, redacted_diff_json, created_at)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
             ON CONFLICT (proposal_id) DO UPDATE SET row_count = EXCLUDED.row_count, pk_set_digest = EXCLUDED.pk_set_digest, redacted_diff_json = EXCLUDED.redacted_diff_json`,
            [s.id, s.tenant_id, s.proposal_id, s.row_count, s.pk_set_digest, canonicalizeJson(s.redacted_diff), s.created_at]
          );
        }

        if (input.approval) {
          const a = input.approval;
          await client.query(
            `INSERT INTO approval_decisions (
              id, tenant_id, proposal_id, decision, reviewer_id, exact_preview_digest, policy_version, artifact_json, reason, consumed_at, expires_at, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)`,
            [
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
              a.created_at,
            ]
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
            ? await client.query(
                `UPDATE approval_decisions
                 SET consumed_at = $1
                 WHERE tenant_id = $2
                   AND proposal_id = $3
                   AND id = ANY($4::uuid[])
                   AND decision = 'approved'
                   AND consumed_at IS NULL
                   AND expires_at > $1`,
                [input.updatedAt, input.tenantId, input.consumeApprovalProposalId, idsToConsume]
              )
            : await client.query(
                `UPDATE approval_decisions
                 SET consumed_at = $1
                 WHERE tenant_id = $2
                   AND proposal_id = $3
                   AND decision = 'approved'
                   AND consumed_at IS NULL
                   AND expires_at > $1`,
                [input.updatedAt, input.tenantId, input.consumeApprovalProposalId]
              );
          const expectedCount = idsToConsume ? idsToConsume.length : 1;
          if ((consumed.rowCount ?? 0) !== expectedCount) {
            throw rollbackSentinel;
          }
        }

      if (input.execution) {
        const ex = input.execution;
        await client.query(
          `INSERT INTO execution_records (
            id, tenant_id, proposal_id, lease_id, epoch, status, receipt_id, affected_row_count, effect_digest, error_code, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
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
            ex.created_at,
          ]
        );
      }

      if (input.compensation) {
        const cm = input.compensation;
        await client.query(
          `INSERT INTO compensation_records (
            id, tenant_id, proposal_id, status, changed_columns_json, undo_digest, blocked_reason, actor_id, created_at
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
          [
            cm.id,
            cm.tenant_id,
            cm.proposal_id,
            cm.status,
            canonicalizeJson(cm.changed_columns),
            cm.undo_digest,
            cm.blocked_reason,
            cm.actor_id,
            cm.created_at,
          ]
        );
      }

      if (input.attemptUpdate) {
        const au = input.attemptUpdate;
        if (hasRecovery) {
          await client.query(
            `UPDATE execution_attempts
             SET status = $1, verification_status = $2, target_receipt_digest = COALESCE($3, target_receipt_digest),
                 error_code = $4, stage = COALESCE($5, stage), finished_at = $6
             WHERE tenant_id = $7 AND lease_id = $8`,
            [
              au.status,
              au.verificationStatus,
              au.targetReceiptDigest ?? null,
              au.errorCode ?? null,
              au.stage ?? "terminal",
              au.finishedAt ?? input.updatedAt,
              input.tenantId,
              au.leaseId,
            ]
          );
        } else {
          await client.query(
            `UPDATE execution_attempts
             SET status = $1, verification_status = $2, target_receipt_digest = COALESCE($3, target_receipt_digest),
                 error_code = $4, finished_at = $5
             WHERE tenant_id = $6 AND lease_id = $7`,
            [
              au.status,
              au.verificationStatus,
              au.targetReceiptDigest ?? null,
              au.errorCode ?? null,
              au.finishedAt ?? input.updatedAt,
              input.tenantId,
              au.leaseId,
            ]
          );
        }
      }

      if (input.completeLeaseId) {
        if (hasRecovery) {
          await client.query(
            `UPDATE outbox_events
             SET delivery_state = 'completed', recovery_disposition = 'terminal', last_recovery_at = $1
             WHERE tenant_id = $2 AND lease_id = $3`,
            [input.updatedAt, input.tenantId, input.completeLeaseId]
          );
        } else {
          await client.query(
            `UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = $1 AND lease_id = $2`,
            [input.tenantId, input.completeLeaseId]
          );
        }
      }

      if (input.supersedePendingReconcile) {
        if (hasRecovery) {
          await client.query(
            `UPDATE outbox_events
             SET delivery_state = 'completed',
                 dead_letter_reason = 'superseded_by_receipt',
                 recovery_disposition = 'terminal',
                 last_recovery_at = $1
             WHERE tenant_id = $2
               AND proposal_id = $3
               AND task_type = 'RECONCILE'
               AND delivery_state = 'pending'`,
            [input.updatedAt, input.tenantId, input.proposalId]
          );
        } else {
          await client.query(
            `UPDATE outbox_events
             SET delivery_state = 'completed'
             WHERE tenant_id = $1
               AND proposal_id = $2
               AND task_type = 'RECONCILE'
               AND delivery_state = 'pending'`,
            [input.tenantId, input.proposalId]
          );
        }
      }

      if (input.completionIdempotency && hasRecovery) {
        const ci = input.completionIdempotency;
        await client.query(
          `INSERT INTO edge_completion_idempotency (
            tenant_id, outbox_id, lease_id, lease_epoch, proposal_id, task_type,
            completion_digest, response_json, accepted_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
          [
            ci.tenant_id,
            ci.outbox_id,
            ci.lease_id,
            ci.lease_epoch,
            ci.proposal_id,
            ci.task_type,
            ci.completion_digest,
            canonicalizeJson(ci.response),
            ci.accepted_at,
          ]
        );
      }

      if (input.outboxTask) {
        const ob = input.outboxTask;
        await client.query(
          `INSERT INTO outbox_events (
            id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, 0, NULL, 0, $6, $7, $8)`,
          [ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at]
        );
        await this.notifyOutbox(client, ob.tenant_id, ob.environment_id);
      }

      await this.appendAudit(client, input.event);
      return true;
      });
    } catch (err) {
      if (err === rollbackSentinel) return false;
      throw err;
    }
  }

  async getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = aggregateId
        ? await client.query(
            `SELECT * FROM audit_events WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY sequence ASC`,
            [tenantId, aggregateId]
          )
        : await client.query(
            `SELECT * FROM audit_events WHERE tenant_id = $1 ORDER BY occurred_at ASC, sequence ASC`,
            [tenantId]
          );

      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        aggregate_id: String(r.aggregate_id),
        sequence: Number(r.sequence),
        hash_version: (r.hash_version === "v2" ? "v2" : "v1") as AuditEventHashVersion,
        event_type: String(r.event_type),
        actor_id: String(r.actor_id),
        actor_role: String(r.actor_role),
        payload: parseJsonField<Record<string, unknown>>(r.payload_json),
        prev_hash: r.prev_hash ? String(r.prev_hash) : null,
        digest: String(r.digest),
        occurred_at: toPgIso(r.occurred_at),
      }));
    });
  }

  async getAuditEventsPage(
    tenantId: string,
    aggregateId: string,
    cursor = 0,
    limit = 100
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM audit_events
         WHERE tenant_id = $1 AND aggregate_id = $2 AND sequence > $3
         ORDER BY sequence ASC
         LIMIT $4`,
        [tenantId, aggregateId, cursor, safeLimit + 1]
      );
      const hasMore = res.rows.length > safeLimit;
      const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
      const events = slice.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        aggregate_id: String(r.aggregate_id),
        sequence: Number(r.sequence),
        hash_version: (r.hash_version === "v2" ? "v2" : "v1") as AuditEventHashVersion,
        event_type: String(r.event_type),
        actor_id: String(r.actor_id),
        actor_role: String(r.actor_role),
        payload: parseJsonField<Record<string, unknown>>(r.payload_json),
        prev_hash: r.prev_hash ? String(r.prev_hash) : null,
        digest: String(r.digest),
        occurred_at: toPgIso(r.occurred_at),
      }));
      const nextCursor = hasMore && events.length > 0 ? events[events.length - 1].sequence : null;
      return { events, nextCursor };
    });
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
    const cost = params.cost ?? 1;
    const nowIso = new Date(params.nowMs).toISOString();
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 1: rate_limit_buckets
      await client.query(
        `INSERT INTO rate_limit_buckets (bucket_key, tenant_id, tokens, last_refill_ms, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (bucket_key) DO NOTHING`,
        [params.bucketKey, params.tenantId, params.capacity, params.nowMs, nowIso]
      );
      const res = await client.query<{ tokens: number; last_refill_ms: string }>(
        `SELECT tokens, last_refill_ms FROM rate_limit_buckets WHERE bucket_key = $1 FOR UPDATE`,
        [params.bucketKey]
      );
      const row = res.rows[0];
      const elapsedSec = Math.max(0, (params.nowMs - Number(row.last_refill_ms)) / 1000);
      const refilled = Math.min(params.capacity, Number(row.tokens) + elapsedSec * params.refillPerSecond);
      if (refilled >= cost) {
        const remaining = refilled - cost;
        await client.query(
          `UPDATE rate_limit_buckets SET tokens = $1, last_refill_ms = $2, updated_at = $3 WHERE bucket_key = $4`,
          [remaining, params.nowMs, nowIso, params.bucketKey]
        );
        return { allowed: true, remaining, retryAfterMs: 0 };
      }
      const deficit = cost - refilled;
      const retryAfterMs =
        params.refillPerSecond > 0 ? Math.max(100, Math.ceil((deficit / params.refillPerSecond) * 1000)) : 1000;
      await client.query(
        `UPDATE rate_limit_buckets SET tokens = $1, last_refill_ms = $2, updated_at = $3 WHERE bucket_key = $4`,
        [refilled, params.nowMs, nowIso, params.bucketKey]
      );
      return { allowed: false, remaining: refilled, retryAfterMs };
    });
  }

  async getTenantQuota(tenantId: string): Promise<TenantQuotaRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM tenant_quotas WHERE tenant_id = $1`, [tenantId]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        tenant_id: String(r.tenant_id),
        max_inflight_proposals: Number(r.max_inflight_proposals),
        max_pending_outbox: Number(r.max_pending_outbox),
        max_concurrent_runs: Number(r.max_concurrent_runs),
        max_rpm: Number(r.max_rpm),
        max_burst: Number(r.max_burst),
        max_daily_ai_cost_micros: Number(r.max_daily_ai_cost_micros),
        updated_at: toPgIso(r.updated_at),
      };
    });
  }

  async upsertTenantQuota(row: TenantQuotaRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO tenant_quotas (
          tenant_id, max_inflight_proposals, max_pending_outbox, max_concurrent_runs, max_rpm, max_burst, max_daily_ai_cost_micros, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (tenant_id) DO UPDATE SET
          max_inflight_proposals = EXCLUDED.max_inflight_proposals,
          max_pending_outbox = EXCLUDED.max_pending_outbox,
          max_concurrent_runs = EXCLUDED.max_concurrent_runs,
          max_rpm = EXCLUDED.max_rpm,
          max_burst = EXCLUDED.max_burst,
          max_daily_ai_cost_micros = EXCLUDED.max_daily_ai_cost_micros,
          updated_at = EXCLUDED.updated_at`,
        [
          row.tenant_id,
          row.max_inflight_proposals,
          row.max_pending_outbox,
          row.max_concurrent_runs,
          row.max_rpm,
          row.max_burst,
          row.max_daily_ai_cost_micros,
          row.updated_at,
        ]
      );
    });
  }

  async countTenantActiveWork(tenantId: string): Promise<{
    inflightProposals: number;
    pendingOutbox: number;
    activeRuns: number;
  }> {
    return this.runInTenantTx(tenantId, async (client) => {
      const pRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM change_proposals WHERE tenant_id = $1 AND status IN ('PROPOSED', 'PENDING_REVIEW', 'APPROVED', 'APPLYING', 'UNDO_PENDING')`,
        [tenantId]
      );
      const oRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = $1 AND delivery_state IN ('pending', 'leased')`,
        [tenantId]
      );
      const rRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM agent_runs WHERE tenant_id = $1 AND status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling')`,
        [tenantId]
      );
      return {
        inflightProposals: Number(pRes.rows[0]?.cnt ?? 0),
        pendingOutbox: Number(oRes.rows[0]?.cnt ?? 0),
        activeRuns: Number(rRes.rows[0]?.cnt ?? 0),
      };
    });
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 2: environments shared lock (prevents concurrent kill-switch/shadow race)
      const envRes = await client.query<{ write_enabled: boolean; kill_switch_state: boolean }>(
        `SELECT write_enabled, kill_switch_state FROM environments WHERE tenant_id = $1 AND id = $2 FOR SHARE`,
        [params.tenantId, params.environmentId]
      );
      const env = envRes.rows[0];
      if (!env || env.kill_switch_state) return null;
      const allowWriteTasks = Boolean(env.write_enabled) && !params.shadowOnly;

      // Lock Order Tier 4: outbox_events SKIP LOCKED (queue claiming only, ADR-009)
      const claimRes = await client.query(
        `UPDATE outbox_events
         SET delivery_state = 'leased', lease_id = $1, lease_token = $2, epoch = epoch + 1, lease_expires_at = $3, attempts = attempts + 1
         WHERE id = (
           SELECT o.id FROM outbox_events o
           WHERE o.tenant_id = $4 AND o.environment_id = $5 AND o.delivery_state = 'pending' AND o.next_attempt_at <= $6
             AND ($7::boolean = TRUE OR o.task_type = 'PREVIEW')
           ORDER BY o.priority DESC, o.created_at ASC LIMIT 1
           FOR UPDATE OF o SKIP LOCKED
         )
         RETURNING *`,
        [
          params.leaseId,
          leaseToken,
          params.leaseExpiresAtIso,
          params.tenantId,
          params.environmentId,
          params.nowIso,
          allowWriteTasks,
        ]
      );
      const obRow = claimRes.rows[0];
      if (!obRow) return null;

      const propRes = await client.query(`SELECT * FROM change_proposals WHERE id = $1 AND tenant_id = $2`, [
        obRow.proposal_id,
        params.tenantId,
      ]);
      if (!propRes.rows[0]) return null;
      const proposal = mapPgProposal(propRes.rows[0]);

      const appRes = await client.query(
        `SELECT * FROM approval_decisions WHERE tenant_id = $1 AND proposal_id = $2 AND decision = 'approved' ORDER BY created_at DESC LIMIT 1`,
        [params.tenantId, proposal.id]
      );
      const appRow = appRes.rows[0];
      const approval: ApprovalDecisionRow | null = appRow
        ? {
            id: String(appRow.id),
            tenant_id: String(appRow.tenant_id),
            proposal_id: String(appRow.proposal_id),
            decision: "approved",
            reviewer_id: String(appRow.reviewer_id),
            exact_preview_digest: String(appRow.exact_preview_digest),
            policy_version: Number(appRow.policy_version),
            artifact_json: appRow.artifact_json ? parseJsonField<Record<string, unknown>>(appRow.artifact_json) : null,
            reason: String(appRow.reason),
            consumed_at: appRow.consumed_at ? toPgIso(appRow.consumed_at) : null,
            expires_at: toPgIso(appRow.expires_at),
            created_at: toPgIso(appRow.created_at),
          }
        : null;

      // Record execution attempt (Machine #3 + #4 separation, ADR-011)
      await client.query(
        `INSERT INTO execution_attempts (
          id, tenant_id, proposal_id, outbox_id, edge_id, lease_id, lease_token, lease_epoch,
          status, verification_status, target_receipt_digest, error_code, started_at, finished_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'leased','attempted',NULL,NULL,$9,NULL)`,
        [
          randomUUID(),
          params.tenantId,
          proposal.id,
          String(obRow.id),
          params.edgeId ?? "edge-unknown",
          params.leaseId,
          leaseToken,
          Number(obRow.epoch),
          params.nowIso,
        ]
      );

      return { outbox: mapPgOutbox(obRow), proposal, approval };
    });
  }

  async getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM outbox_events WHERE tenant_id = $1 AND lease_id = $2`, [
        tenantId,
        leaseId,
      ]);
      return res.rows[0] ? mapPgOutbox(res.rows[0]) : null;
    });
  }

  async getExecutionAttemptByLease(tenantId: string, leaseId: string): Promise<ExecutionAttemptRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM execution_attempts WHERE tenant_id = $1 AND lease_id = $2 LIMIT 1`,
        [tenantId, leaseId]
      );
      const r = res.rows[0];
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
        ...(r.last_heartbeat_at !== undefined
          ? { last_heartbeat_at: r.last_heartbeat_at ? toPgIso(r.last_heartbeat_at) : null }
          : {}),
        started_at: toPgIso(r.started_at),
        finished_at: r.finished_at ? toPgIso(r.finished_at) : null,
      };
    });
  }

  async getEdgeCompletionIdempotency(
    tenantId: string,
    outboxId: string,
    leaseEpoch: number
  ): Promise<EdgeCompletionIdempotencyRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      if (!(await this.hasRecoverySchema(client))) return null;
      const res = await client.query(
        `SELECT * FROM edge_completion_idempotency
         WHERE tenant_id = $1 AND outbox_id = $2 AND lease_epoch = $3`,
        [tenantId, outboxId, leaseEpoch]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        tenant_id: String(r.tenant_id),
        outbox_id: String(r.outbox_id),
        lease_id: String(r.lease_id),
        lease_epoch: Number(r.lease_epoch),
        proposal_id: String(r.proposal_id),
        task_type: r.task_type as EdgeTaskType,
        completion_digest: String(r.completion_digest),
        response: parseJsonField<Record<string, unknown>>(r.response_json),
        accepted_at: toPgIso(r.accepted_at),
      };
    });
  }

  async saveEdgeCompletionIdempotency(
    row: EdgeCompletionIdempotencyRow
  ): Promise<{ inserted: boolean; existing?: EdgeCompletionIdempotencyRow }> {
    return this.runInTenantTx(row.tenant_id, async (client) => {
      if (!(await this.hasRecoverySchema(client))) return { inserted: true };
      const ins = await client.query(
        `INSERT INTO edge_completion_idempotency (
          tenant_id, outbox_id, lease_id, lease_epoch, proposal_id, task_type,
          completion_digest, response_json, accepted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
        ON CONFLICT (tenant_id, outbox_id, lease_epoch) DO NOTHING
        RETURNING outbox_id`,
        [
          row.tenant_id,
          row.outbox_id,
          row.lease_id,
          row.lease_epoch,
          row.proposal_id,
          row.task_type,
          row.completion_digest,
          canonicalizeJson(row.response),
          row.accepted_at,
        ]
      );
      if ((ins.rowCount ?? 0) === 1) return { inserted: true };
      const ex = await client.query(
        `SELECT * FROM edge_completion_idempotency
         WHERE tenant_id = $1 AND outbox_id = $2 AND lease_epoch = $3`,
        [row.tenant_id, row.outbox_id, row.lease_epoch]
      );
      const r = ex.rows[0];
      return {
        inserted: false,
        ...(r
          ? {
              existing: {
                tenant_id: String(r.tenant_id),
                outbox_id: String(r.outbox_id),
                lease_id: String(r.lease_id),
                lease_epoch: Number(r.lease_epoch),
                proposal_id: String(r.proposal_id),
                task_type: r.task_type as EdgeTaskType,
                completion_digest: String(r.completion_digest),
                response: parseJsonField<Record<string, unknown>>(r.response_json),
                accepted_at: toPgIso(r.accepted_at),
              },
            }
          : {}),
      };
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, delivery_state, lease_token, epoch, lease_expires_at
         FROM outbox_events
         WHERE tenant_id = $1 AND lease_id = $2
         FOR UPDATE`,
        [params.tenantId, params.leaseId]
      );
      const row = res.rows[0];
      if (!row) return { ok: false, reason: "unknown_lease" };
      if (row.delivery_state !== "leased") return { ok: false, reason: "lease_not_active" };
      if (row.lease_token && String(row.lease_token) !== params.leaseToken) {
        return { ok: false, reason: "lease_token_mismatch" };
      }
      if (Number(row.epoch) !== params.epoch) {
        return { ok: false, reason: "stale_epoch" };
      }
      if (row.lease_expires_at && toPgDate(row.lease_expires_at) <= new Date(params.nowIso)) {
        return { ok: false, reason: "lease_expired" };
      }

      await client.query(
        `UPDATE outbox_events SET lease_expires_at = $1 WHERE tenant_id = $2 AND id = $3`,
        [params.leaseExpiresAtIso, params.tenantId, row.id]
      );
      if (await this.hasRecoverySchema(client)) {
        await client.query(
          `UPDATE execution_attempts
           SET status = CASE WHEN status = 'leased' THEN 'acked' ELSE status END,
               stage = $1,
               last_heartbeat_at = $2
           WHERE tenant_id = $3 AND lease_id = $4`,
          [params.stage, params.nowIso, params.tenantId, params.leaseId]
        );
      } else {
        await client.query(
          `UPDATE execution_attempts SET status = 'acked' WHERE tenant_id = $1 AND lease_id = $2 AND status = 'leased'`,
          [params.tenantId, params.leaseId]
        );
      }
      return { ok: true, leaseExpiresAt: params.leaseExpiresAtIso };
    });
  }

  async listDeadLetterOutbox(tenantId: string, limit = 100): Promise<OutboxEventRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM outbox_events WHERE tenant_id = $1 AND delivery_state = 'dead_letter' ORDER BY created_at DESC LIMIT $2`,
        [tenantId, safeLimit]
      );
      return res.rows.map(mapPgOutbox);
    });
  }

  async replayDeadLetterOutbox(params: {
    tenantId: string;
    outboxId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OutboxEventRow | null> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM outbox_events WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.outboxId]
      );
      const row = existing.rows[0];
      if (!row || row.delivery_state !== "dead_letter") return null;

      // Idempotency: if already replayed, return the existing replay task
      const already = await client.query(
        `SELECT * FROM outbox_events WHERE tenant_id = $1 AND replayed_from_id = $2 LIMIT 1`,
        [params.tenantId, params.outboxId]
      );
      if (already.rows[0]) {
        return mapPgOutbox(already.rows[0]);
      }

      const replayId = randomUUID();
      const inserted = await client.query(
        `INSERT INTO outbox_events (
          id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
          epoch, lease_expires_at, attempts, next_attempt_at, priority, replayed_from_id, created_at
        ) VALUES ($1,$2,$3,$4,$5,'pending',NULL,NULL,$6,NULL,0,$7,$8,$9,$10)
        RETURNING *`,
        [
          replayId,
          params.tenantId,
          row.environment_id,
          row.proposal_id,
          row.task_type,
          Number(row.epoch),
          params.nowIso,
          Number(row.priority ?? 0) + 1,
          params.outboxId,
          params.nowIso,
        ]
      );
      await this.notifyOutbox(client, params.tenantId, String(row.environment_id));
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: String(row.proposal_id),
        event_type: "outbox.dead_letter_replayed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { source_outbox_id: params.outboxId, replay_outbox_id: replayId, reason: params.reason },
        occurred_at: params.nowIso,
      });
      return mapPgOutbox(inserted.rows[0]);
    });
  }

  async updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void> {
    await this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
         VALUES ($1, $2, $3, $1, $4, $5, 'connected')
         ON CONFLICT (id) DO UPDATE SET bundle_version = EXCLUDED.bundle_version, last_heartbeat_at = EXCLUDED.last_heartbeat_at, status = 'connected'`,
        [params.edgeId, params.tenantId, params.environmentId, params.bundleVersion, params.nowIso]
      );
    });
  }

  async insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void> {
    await this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO webhook_subscriptions (id, tenant_id, url, secret_hash, enabled, created_at) VALUES ($1, $2, $3, $4, true, $5)`,
        [params.id, params.tenantId, params.url, params.secretHash, params.nowIso]
      );
    });
  }

  async sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
    maxReconciliationAttempts?: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[]; operatorRequiredIds?: string[] }> {
    const maxReconcileAttempts = Math.max(1, params.maxReconciliationAttempts ?? 5);
    return this.runInTenantTx(params.tenantId, async (client) => {
      const hasRecovery = await this.hasRecoverySchema(client);
      const expiredIds: string[] = [];
      const reconciliationIds: string[] = [];
      const operatorRequiredIds: string[] = [];

      // Lock Order Tier 3: SKIP LOCKED avoids contention with active reviewer approvals (Fixes D4)
      const expRows = await client.query<{ id: string; revision: string }>(
        `SELECT id, revision FROM change_proposals
         WHERE tenant_id = $1 AND status IN ('PENDING_REVIEW', 'APPROVED') AND expires_at <= $2
         ORDER BY id ASC
         FOR UPDATE SKIP LOCKED`,
        [params.tenantId, params.nowIso]
      );
      for (const row of expRows.rows) {
        await client.query(
          `UPDATE change_proposals SET status = 'EXPIRED', revision = revision + 1, updated_at = $1 WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
          [params.nowIso, row.id, params.tenantId, Number(row.revision)]
        );
        await this.appendAudit(client, {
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

      // Lock Order Tier 4: outbox_events SKIP LOCKED (Fixes D4)
      const staleLeases = await client.query<{
        outbox_id: string;
        proposal_id: string;
        task_type: string;
        lease_id: string | null;
        epoch: string;
        attempts: string;
        environment_id: string;
        revision: string;
        status: string;
        reconciliation_attempts: string;
        expires_at: string;
      }>(
        `SELECT o.id AS outbox_id, o.proposal_id, o.task_type, o.lease_id, o.epoch, o.attempts,
                p.environment_id, p.revision, p.status, p.reconciliation_attempts, p.expires_at
         FROM outbox_events o
         JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
         WHERE o.tenant_id = $1 AND o.delivery_state = 'leased' AND o.lease_expires_at <= $2
         ORDER BY o.id ASC
         FOR UPDATE OF o SKIP LOCKED`,
        [params.tenantId, params.nowIso]
      );

      for (const sl of staleLeases.rows) {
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

        if (hasRecovery) {
          await client.query(
            `UPDATE outbox_events
             SET delivery_state = 'dead_letter',
                 dead_letter_reason = $1,
                 recovery_disposition = $2,
                 last_recovery_at = $3
             WHERE id = $4 AND tenant_id = $5`,
            [deadReason, disposition, params.nowIso, sl.outbox_id, params.tenantId]
          );
        } else {
          await client.query(
            `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = $1 WHERE id = $2 AND tenant_id = $3`,
            [deadReason, sl.outbox_id, params.tenantId]
          );
        }

        if (sl.lease_id) {
          await client.query(
            `UPDATE execution_attempts SET status = 'reconciliation_required', verification_status = 'reconciliation_required', finished_at = $1
             WHERE tenant_id = $2 AND lease_id = $3 AND finished_at IS NULL`,
            [params.nowIso, params.tenantId, sl.lease_id]
          );
        }

        if (isTerminalProposal) {
          continue;
        }

        // Safe read-only PREVIEW requeue (bounded to 3 attempts, deduplicated)
        if (
          sl.task_type === "PREVIEW" &&
          sl.status === "PROPOSED" &&
          toPgDate(sl.expires_at) > new Date(params.nowIso) &&
          Number(sl.attempts) < 3
        ) {
          const existingPreview = await client.query<{ id: string }>(
            `SELECT id FROM outbox_events
             WHERE tenant_id = $1 AND proposal_id = $2 AND task_type = 'PREVIEW' AND delivery_state IN ('pending', 'leased')
             LIMIT 1`,
            [params.tenantId, sl.proposal_id]
          );
          if (existingPreview.rows.length === 0) {
            const retryAt = new Date(new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs).toISOString();
            if (hasRecovery) {
              await client.query(
                `INSERT INTO outbox_events (
                  id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
                  epoch, lease_expires_at, attempts, next_attempt_at, priority, recovery_disposition, last_recovery_at, created_at
                ) VALUES ($1,$2,$3,$4,'PREVIEW','pending',NULL,NULL,$5,NULL,$6,$7,0,'resume_safe',$8,$8)`,
                [
                  randomUUID(),
                  params.tenantId,
                  sl.environment_id,
                  sl.proposal_id,
                  Number(sl.epoch),
                  Number(sl.attempts),
                  retryAt,
                  params.nowIso,
                ]
              );
            } else {
              await client.query(
                `INSERT INTO outbox_events (
                  id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
                  epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
                ) VALUES ($1,$2,$3,$4,'PREVIEW','pending',NULL,NULL,$5,NULL,$6,$7,0,$8)`,
                [
                  randomUUID(),
                  params.tenantId,
                  sl.environment_id,
                  sl.proposal_id,
                  Number(sl.epoch),
                  Number(sl.attempts),
                  retryAt,
                  params.nowIso,
                ]
              );
            }
            await this.notifyOutbox(client, params.tenantId, sl.environment_id);
          }
          continue;
        }

        // Mutating APPLY / UNDO / RECONCILE: NEVER blindly requeue APPLY or UNDO.
        if (sl.status === "APPLYING" || sl.status === "UNDO_PENDING") {
          const existingReconcile = await client.query<{ id: string }>(
            `SELECT id FROM outbox_events
             WHERE tenant_id = $1 AND proposal_id = $2 AND task_type = 'RECONCILE' AND delivery_state IN ('pending', 'leased')
             LIMIT 1`,
            [params.tenantId, sl.proposal_id]
          );
          if (existingReconcile.rows.length > 0) {
            continue;
          }

          const nextAttempts = Number(sl.reconciliation_attempts) + 1;
          if (nextAttempts > maxReconcileAttempts) {
            if (hasRecovery) {
              await client.query(
                `UPDATE change_proposals
                 SET reconciliation_required = true, operator_intervention_required = true, revision = revision + 1, updated_at = $1
                 WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
                [params.nowIso, sl.proposal_id, params.tenantId, Number(sl.revision)]
              );
              await client.query(
                `UPDATE outbox_events SET recovery_disposition = 'operator_required', last_recovery_at = $1 WHERE id = $2 AND tenant_id = $3`,
                [params.nowIso, sl.outbox_id, params.tenantId]
              );
            } else {
              await client.query(
                `UPDATE change_proposals
                 SET reconciliation_required = true, revision = revision + 1, updated_at = $1
                 WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
                [params.nowIso, sl.proposal_id, params.tenantId, Number(sl.revision)]
              );
            }
            await this.appendAudit(client, {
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

          await client.query(
            `UPDATE change_proposals SET reconciliation_required = true, reconciliation_attempts = $1, revision = revision + 1, updated_at = $2
             WHERE id = $3 AND tenant_id = $4 AND revision = $5`,
            [nextAttempts, params.nowIso, sl.proposal_id, params.tenantId, Number(sl.revision)]
          );
          const backoffMultiplier = Math.min(16, 2 ** Math.max(0, nextAttempts - 1));
          const nextAt = new Date(
            new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs * backoffMultiplier
          ).toISOString();

          if (hasRecovery) {
            await client.query(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
                epoch, lease_expires_at, attempts, next_attempt_at, priority, recovery_disposition, reconciliation_generation, last_recovery_at, created_at
              ) VALUES ($1,$2,$3,$4,'RECONCILE','pending',NULL,NULL,$5,NULL,0,$6,1,'receipt_lookup_required',$7,$8,$8)`,
              [
                randomUUID(),
                params.tenantId,
                sl.environment_id,
                sl.proposal_id,
                Number(sl.epoch),
                nextAt,
                nextAttempts,
                params.nowIso,
              ]
            );
          } else {
            await client.query(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
              ) VALUES ($1, $2, $3, $4, 'RECONCILE', 'pending', NULL, NULL, $5, NULL, 0, $6, 1, $7)`,
              [randomUUID(), params.tenantId, sl.environment_id, sl.proposal_id, Number(sl.epoch), nextAt, params.nowIso]
            );
          }
          await this.notifyOutbox(client, params.tenantId, sl.environment_id);
          await this.appendAudit(client, {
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
    const res = await this.pool.query<{ id: string }>(`SELECT id FROM handrail_list_active_tenant_ids()`);
    return res.rows.map((r) => String(r.id));
  }

  async tryRunWithLeaderLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    const client = await this.pool.connect();
    let locked = false;
    try {
      const lockRes = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
        [lockName]
      );
      locked = Boolean(lockRes.rows[0]?.acquired);
      if (!locked) return { acquired: false };
      const result = await fn();
      return { acquired: true, result };
    } finally {
      if (locked) {
        await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockName]).catch(() => undefined);
      }
      client.release();
    }
  }

  async purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number; skippedLegalHold?: boolean }> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const holdRes = await client
        .query<{ legal_hold: boolean }>(
          `SELECT legal_hold FROM organization_lifecycle WHERE tenant_id = $1`,
          [params.tenantId]
        )
        .catch(() => ({ rows: [] as Array<{ legal_hold: boolean }> }));
      if (holdRes.rows[0]?.legal_hold) {
        return { rateLimitBucketsDeleted: 0, skippedLegalHold: true };
      }
      const res = await client.query(
        `DELETE FROM rate_limit_buckets WHERE tenant_id = $1 AND updated_at < $2`,
        [params.tenantId, params.olderThanIso]
      );
      return { rateLimitBucketsDeleted: res.rowCount ?? 0, skippedLegalHold: false };
    });
  }

  // ---------------------------------------------------------------------------
  // Durable Agent Runs (Machine #2)
  // ---------------------------------------------------------------------------

  async createAgentRun(row: AgentRunRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO agent_runs (
          id, tenant_id, environment_id, agent_id, delegation_id, status, objective,
          allowed_actions_json, limits_json, usage_json, current_step, cancel_requested,
          last_error, created_at, updated_at, expires_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15,$16)`,
        [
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
          row.cancel_requested,
          row.last_error,
          row.created_at,
          row.updated_at,
          row.expires_at,
        ]
      );
      await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM agent_runs WHERE tenant_id = $1 AND id = $2`, [tenantId, runId]);
      return res.rows[0] ? mapPgAgentRun(res.rows[0]) : null;
    });
  }

  async listAgentRuns(tenantId: string, limit = 100): Promise<AgentRunRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM agent_runs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantId, safeLimit]
      );
      return res.rows.map(mapPgAgentRun);
    });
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const sets: string[] = ["status = $1", "updated_at = $2"];
      const vals: unknown[] = [params.status, params.updatedAt];
      const push = (col: string, v: unknown, cast = "") => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}${cast}`);
      };
      if (params.currentStep !== undefined) push("current_step", params.currentStep);
      if (params.usage !== undefined) push("usage_json", canonicalizeJson(params.usage), "::jsonb");
      if (params.cancelRequested !== undefined) push("cancel_requested", params.cancelRequested);
      if (params.lastError !== undefined) push("last_error", params.lastError);

      const idIdx = vals.length + 1;
      const tenIdx = vals.length + 2;
      const res = await client.query(
        `UPDATE agent_runs SET ${sets.join(", ")} WHERE id = $${idIdx} AND tenant_id = $${tenIdx}`,
        [...vals, params.runId, params.tenantId]
      );
      return (res.rowCount ?? 0) === 1;
    });
  }

  async insertAgentStep(row: AgentStepRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO agent_steps (
          id, tenant_id, run_id, step_index, kind, status, input_redacted_json, output_redacted_json,
          proposal_id, error_code, duration_ms, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12)
        ON CONFLICT (tenant_id, run_id, step_index) DO UPDATE SET
          status = EXCLUDED.status, output_redacted_json = EXCLUDED.output_redacted_json,
          proposal_id = EXCLUDED.proposal_id, error_code = EXCLUDED.error_code, duration_ms = EXCLUDED.duration_ms`,
        [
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
          row.created_at,
        ]
      );
    });
  }

  async listAgentSteps(tenantId: string, runId: string): Promise<AgentStepRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM agent_steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index ASC`,
        [tenantId, runId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        run_id: String(r.run_id),
        step_index: Number(r.step_index),
        kind: String(r.kind),
        status: String(r.status),
        input_redacted: parseJsonField<Record<string, unknown>>(r.input_redacted_json),
        output_redacted: parseJsonField<Record<string, unknown>>(r.output_redacted_json),
        proposal_id: r.proposal_id ? String(r.proposal_id) : null,
        error_code: r.error_code ? String(r.error_code) : null,
        duration_ms: Number(r.duration_ms),
        created_at: toPgIso(r.created_at),
      }));
    });
  }

  async insertAgentCheckpoint(row: AgentCheckpointRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO agent_checkpoints (id, tenant_id, run_id, step_index, state_digest, snapshot_redacted_json, created_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
         ON CONFLICT (tenant_id, run_id, step_index) DO UPDATE SET
           state_digest = EXCLUDED.state_digest, snapshot_redacted_json = EXCLUDED.snapshot_redacted_json`,
        [
          row.id,
          row.tenant_id,
          row.run_id,
          row.step_index,
          row.state_digest,
          canonicalizeJson(row.snapshot_redacted),
          row.created_at,
        ]
      );
    });
  }

  async getLatestAgentCheckpoint(tenantId: string, runId: string): Promise<AgentCheckpointRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM agent_checkpoints WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index DESC LIMIT 1`,
        [tenantId, runId]
      );
      const r = res.rows[0];
      return r ? mapPgAgentCheckpoint(r as Record<string, unknown>) : null;
    });
  }

  async insertTrajectoryRecord(row: TrajectoryRecordRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO trajectory_records (id, tenant_id, run_id, step_index, record_type, payload_redacted_json, digest, created_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
        [
          row.id,
          row.tenant_id,
          row.run_id,
          row.step_index,
          row.record_type,
          canonicalizeJson(row.payload_redacted),
          row.digest,
          row.created_at,
        ]
      );
    });
  }

  async listTrajectoryRecords(tenantId: string, runId: string): Promise<TrajectoryRecordRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM trajectory_records WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index ASC, created_at ASC`,
        [tenantId, runId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        run_id: String(r.run_id),
        step_index: Number(r.step_index),
        record_type: String(r.record_type),
        payload_redacted: parseJsonField<Record<string, unknown>>(r.payload_redacted_json),
        digest: String(r.digest),
        created_at: toPgIso(r.created_at),
      }));
    });
  }

  async expireStaleAgentRuns(tenantId: string, nowIso: string): Promise<string[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE agent_runs SET status = 'expired', updated_at = $1
         WHERE id IN (
           SELECT id FROM agent_runs
           WHERE tenant_id = $2 AND status IN ('queued', 'running', 'waiting_approval', 'paused') AND expires_at <= $1
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id`,
        [nowIso, tenantId]
      );
      for (const r of res.rows) {
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: String(r.id),
          event_type: "agent_run.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: nowIso },
          occurred_at: nowIso,
        });
      }
      return res.rows.map((r) => String(r.id));
    });
  }

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations (Phase 3)
  // ---------------------------------------------------------------------------

  async createDelegation(row: DelegationChainRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO delegation_chains (
          id, tenant_id, environment_id, root_agent_id, parent_delegation_id, delegate_name,
          key_id, token_hash, depth, max_depth, scopes_json, allowed_actions_json,
          max_calls, used_calls, expires_at, revoked_at, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17)`,
        [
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
          row.created_at,
        ]
      );
      await this.appendAudit(client, {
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
    const res = await this.pool.query(`SELECT * FROM handrail_lookup_delegation_by_key_id($1)`, [keyId]);
    return res.rows[0] ? mapPgDelegation(res.rows[0]) : null;
  }

  async getDelegationById(tenantId: string, delegationId: string): Promise<DelegationChainRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM delegation_chains WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        delegationId,
      ]);
      return res.rows[0] ? mapPgDelegation(res.rows[0]) : null;
    });
  }

  async listDelegations(tenantId: string): Promise<DelegationChainRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM delegation_chains WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [tenantId]
      );
      return res.rows.map(mapPgDelegation);
    });
  }

  async incrementDelegationCall(
    tenantId: string,
    delegationId: string
  ): Promise<{ ok: boolean; usedCalls: number; maxCalls: number }> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ used_calls: string; max_calls: string }>(
        `UPDATE delegation_chains
         SET used_calls = used_calls + 1
         WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL AND used_calls < max_calls
         RETURNING used_calls, max_calls`,
        [tenantId, delegationId]
      );
      if (res.rows[0]) {
        return { ok: true, usedCalls: Number(res.rows[0].used_calls), maxCalls: Number(res.rows[0].max_calls) };
      }
      const cur = await client.query<{ used_calls: string; max_calls: string }>(
        `SELECT used_calls, max_calls FROM delegation_chains WHERE tenant_id = $1 AND id = $2`,
        [tenantId, delegationId]
      );
      return {
        ok: false,
        usedCalls: Number(cur.rows[0]?.used_calls ?? 0),
        maxCalls: Number(cur.rows[0]?.max_calls ?? 0),
      };
    });
  }

  async revokeDelegationCascade(tenantId: string, delegationId: string, revokedAtIso: string): Promise<string[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `WITH RECURSIVE tree AS (
           SELECT id FROM delegation_chains WHERE tenant_id = $1 AND id = $2
           UNION ALL
           SELECT d.id FROM delegation_chains d JOIN tree t ON d.parent_delegation_id = t.id WHERE d.tenant_id = $1
         )
         UPDATE delegation_chains
         SET revoked_at = COALESCE(revoked_at, $3)
         WHERE tenant_id = $1 AND id IN (SELECT id FROM tree)
         RETURNING id`,
        [tenantId, delegationId, revokedAtIso]
      );
      const ids = res.rows.map((r) => String(r.id));
      for (const id of ids) {
        await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE delegation_chains
         SET revoked_at = COALESCE(revoked_at, $1)
         WHERE tenant_id = $2 AND root_agent_id = $3 AND revoked_at IS NULL
         RETURNING id`,
        [revokedAtIso, tenantId, rootAgentId]
      );
      return res.rows.map((r) => String(r.id));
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 1: serialize tenant AI budget reservations via tenant_quotas row
      await client.query(
        `INSERT INTO tenant_quotas (
          tenant_id, max_inflight_proposals, max_pending_outbox, max_concurrent_runs,
          max_rpm, max_burst, max_daily_ai_cost_micros, updated_at
        ) VALUES ($1, 500, 1000, 25, 600, 100, $2, $3)
        ON CONFLICT (tenant_id) DO NOTHING`,
        [params.tenantId, params.maxDailyCostMicros, params.nowIso]
      );
      const qRes = await client.query<{ max_daily_ai_cost_micros: string }>(
        `SELECT max_daily_ai_cost_micros FROM tenant_quotas WHERE tenant_id = $1 FOR UPDATE`,
        [params.tenantId]
      );
      const cap = Math.min(params.maxDailyCostMicros, Number(qRes.rows[0]?.max_daily_ai_cost_micros ?? params.maxDailyCostMicros));
      const dayStartIso = new Date(new Date(params.nowIso).getTime() - 24 * 60 * 60 * 1000).toISOString();
      const sumRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_cost_micros WHEN status = 'settled' THEN settled_cost_micros ELSE 0 END), 0) AS total
         FROM ai_budget_usage
         WHERE tenant_id = $1 AND created_at >= $2`,
        [params.tenantId, dayStartIso]
      );
      const committed = Number(sumRes.rows[0]?.total ?? 0);
      if (committed + params.reserveCostMicros > cap) {
        return { allowed: false, dailyCommittedMicros: committed };
      }
      await client.query(
        `INSERT INTO ai_budget_usage (
          id, tenant_id, run_id, provider, model, task_class, data_classification,
          status, reserved_cost_micros, settled_cost_micros, input_tokens, output_tokens, latency_ms, created_at, settled_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved',$8,0,0,0,0,$9,NULL)`,
        [
          params.id,
          params.tenantId,
          params.runId ?? null,
          params.provider,
          params.model,
          params.taskClass,
          params.dataClassification,
          params.reserveCostMicros,
          params.nowIso,
        ]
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
    await this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `UPDATE ai_budget_usage
         SET status = $1, settled_cost_micros = $2, input_tokens = $3, output_tokens = $4, latency_ms = $5, settled_at = $6
         WHERE tenant_id = $7 AND id = $8`,
        [
          params.status,
          params.settledCostMicros,
          params.inputTokens,
          params.outputTokens,
          params.latencyMs,
          params.settledAtIso,
          params.tenantId,
          params.id,
        ]
      );
    });
  }

  async expireStaleAiBudgetReservations(tenantId: string, olderThanIso: string, nowIso: string): Promise<number> {
    return this.runInTenantTx(tenantId, async (client) => {
      const hasAttempts = await this.hasAgentRunRecoverySchema(client);
      if (hasAttempts) {
        // WP-R5 E3: never expire a budget reservation still linked to an active or ambiguous
        // agent_step_attempts provider call!
        const res = await client.query(
          `UPDATE ai_budget_usage u
           SET status = 'expired', settled_at = $1
           WHERE u.tenant_id = $2
             AND u.status = 'reserved'
             AND u.created_at <= $3
             AND NOT EXISTS (
               SELECT 1 FROM agent_step_attempts a
               WHERE a.tenant_id = u.tenant_id
                 AND a.budget_reservation_id = u.id
                 AND a.status IN ('started', 'provider_call_started', 'provider_call_unknown')
             )`,
          [nowIso, tenantId, olderThanIso]
        );
        return res.rowCount ?? 0;
      }
      const res = await client.query(
        `UPDATE ai_budget_usage SET status = 'expired', settled_at = $1
         WHERE tenant_id = $2 AND status = 'reserved' AND created_at <= $3`,
        [nowIso, tenantId, olderThanIso]
      );
      return res.rowCount ?? 0;
    });
  }

  // ---------------------------------------------------------------------------
  // Identity Discovery, Organization Lifecycle, Invitations & Member/Role Admin
  // ---------------------------------------------------------------------------
  async getIdentityVerifiedEmail(identityId: string): Promise<string | null> {
    const res = await this.pool.query<{ email: string | null }>(
      `SELECT public.handrail_get_identity_verified_email($1) AS email`,
      [identityId]
    );
    return res.rows[0]?.email ? String(res.rows[0].email) : null;
  }

  async disableFederatedIdentity(identityId: string): Promise<boolean> {
    const res = await this.pool.query<{ disabled: boolean }>(
      `SELECT public.handrail_disable_identity($1) AS disabled`,
      [identityId]
    );
    return Boolean(res.rows[0]?.disabled);
  }

  async listIdentityOrganizations(identityId: string): Promise<IdentityOrganizationSummary[]> {
    const res = await this.pool.query(`SELECT * FROM public.handrail_list_identity_memberships($1)`, [identityId]);
    return res.rows.map((r) => {
      const roles: HumanRbacRole[] = [];
      const rawRoles = Array.isArray(r.active_roles) ? (r.active_roles as unknown[]) : [];
      for (const role of rawRoles) {
        const parsed = HumanRbacRole.safeParse(String(role));
        if (parsed.success) roles.push(parsed.data);
      }
      return {
        tenant_id: String(r.tenant_id),
        organization_id: String(r.organization_id),
        organization_name: String(r.organization_name),
        region: String(r.region),
        lifecycle_status: String(r.lifecycle_status) as OrganizationLifecycleState,
        user_id: String(r.user_id),
        membership_status: String(r.membership_status) as MembershipStatus,
        roles,
      };
    });
  }

  private async getOrganizationProfileTx(client: PoolClient, tenantId: string): Promise<OrganizationProfileRow | null> {
    const res = await client.query(
      `SELECT
         t.id AS tenant_id,
         t.organization_id,
         o.name,
         o.region,
         t.isolation_mode,
         t.retention_days,
         COALESCE(ol.lifecycle_status, CASE WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended' ELSE 'active' END) AS lifecycle_status,
         ol.idp_issuer,
         COALESCE(ol.legal_hold, false) AS legal_hold,
         ol.closed_at,
         t.created_at,
         COALESCE(ol.updated_at, t.created_at) AS updated_at
       FROM tenants t
       JOIN organizations o ON o.id = t.organization_id
       LEFT JOIN organization_lifecycle ol ON ol.tenant_id = t.id
       WHERE t.id = $1`,
      [tenantId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      tenant_id: String(r.tenant_id),
      organization_id: String(r.organization_id),
      name: String(r.name),
      region: String(r.region),
      isolation_mode: String(r.isolation_mode),
      retention_days: Number(r.retention_days),
      lifecycle_status: String(r.lifecycle_status) as OrganizationLifecycleState,
      idp_issuer: r.idp_issuer ? String(r.idp_issuer) : null,
      legal_hold: Boolean(r.legal_hold),
      closed_at: r.closed_at ? toPgIso(r.closed_at) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
    };
  }

  async getOrganizationProfile(tenantId: string): Promise<OrganizationProfileRow | null> {
    return this.runInTenantTx(tenantId, (client) => this.getOrganizationProfileTx(client, tenantId));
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const current = await this.getOrganizationProfileTx(client, params.tenantId);
      if (!current) return null;
      if (current.lifecycle_status === "closed") {
        throw new HandrailError("STATE_CONFLICT", "Cannot modify a closed organization");
      }
      if (params.name !== undefined || params.region !== undefined) {
        await client.query(`UPDATE organizations SET name = $1, region = $2 WHERE id = $3`, [
          params.name ?? current.name,
          params.region ?? current.region,
          current.organization_id,
        ]);
      }
      if (params.retentionDays !== undefined) {
        await client.query(`UPDATE tenants SET retention_days = $1 WHERE id = $2`, [
          params.retentionDays,
          params.tenantId,
        ]);
      }
      await client.query(
        `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id) DO UPDATE SET
           idp_issuer = EXCLUDED.idp_issuer,
           legal_hold = EXCLUDED.legal_hold,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_at = EXCLUDED.updated_at`,
        [
          params.tenantId,
          current.organization_id,
          current.lifecycle_status,
          params.idpIssuer !== undefined ? params.idpIssuer : current.idp_issuer,
          params.legalHold !== undefined ? params.legalHold : current.legal_hold,
          current.closed_at,
          params.actorId,
          params.nowIso,
        ]
      );
      await this.appendAudit(client, {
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
      return this.getOrganizationProfileTx(client, params.tenantId);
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const current = await this.getOrganizationProfileTx(client, params.tenantId);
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
      await client.query(`UPDATE organizations SET status = $1 WHERE id = $2`, [
        orgLegacyStatus,
        current.organization_id,
      ]);
      await client.query(`UPDATE tenants SET status = $1 WHERE id = $2`, [tenantLegacyStatus, params.tenantId]);

      const closedAt = params.nextStatus === "closed" ? params.nowIso : current.closed_at;
      await client.query(
        `INSERT INTO organization_lifecycle (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id) DO UPDATE SET
           lifecycle_status = EXCLUDED.lifecycle_status,
           closed_at = EXCLUDED.closed_at,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_at = EXCLUDED.updated_at`,
        [
          params.tenantId,
          current.organization_id,
          params.nextStatus,
          current.idp_issuer,
          current.legal_hold,
          closedAt,
          params.actorId,
          params.nowIso,
        ]
      );

      const cancelledProposalIds: string[] = [];
      const revokedAgentIds: string[] = [];
      const revokedInvitationIds: string[] = [];

      if (params.nextStatus === "closing" || params.nextStatus === "closed") {
        const cancelled = await client.query<{ id: string }>(
          `UPDATE change_proposals
           SET status = 'FAILED', terminal_reason = 'admin_cancelled', revision = revision + 1, updated_at = $1
           WHERE tenant_id = $2 AND status IN ('PROPOSED', 'PENDING_REVIEW', 'APPROVED')
           RETURNING id`,
          [params.nowIso, params.tenantId]
        );
        for (const r of cancelled.rows) cancelledProposalIds.push(String(r.id));

        await client.query(
          `UPDATE outbox_events
           SET delivery_state = 'dead_letter', dead_letter_reason = 'organization_closing'
           WHERE tenant_id = $1 AND delivery_state IN ('pending', 'leased')`,
          [params.tenantId]
        );
        await client.query(
          `UPDATE environments SET kill_switch_state = true, kill_switch_reason = $1, updated_at = $2 WHERE tenant_id = $3`,
          [`Organization ${params.nextStatus}: ${params.reason}`, params.nowIso, params.tenantId]
        );
        const revAgents = await client.query<{ id: string }>(
          `UPDATE agent_clients SET revoked_at = $1 WHERE tenant_id = $2 AND revoked_at IS NULL RETURNING id`,
          [params.nowIso, params.tenantId]
        );
        for (const r of revAgents.rows) revokedAgentIds.push(String(r.id));
        await client.query(
          `UPDATE delegation_chains SET revoked_at = $1 WHERE tenant_id = $2 AND revoked_at IS NULL`,
          [params.nowIso, params.tenantId]
        );
        const revInvites = await client.query<{ id: string }>(
          `UPDATE organization_invitations
           SET status = 'revoked', revoked_by_user_id = $1, revoked_at = $2, updated_at = $2
           WHERE tenant_id = $3 AND status = 'pending'
           RETURNING id`,
          [params.actorId, params.nowIso, params.tenantId]
        );
        for (const r of revInvites.rows) revokedInvitationIds.push(String(r.id));
      }

      await this.appendAudit(client, {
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

      const profile = (await this.getOrganizationProfileTx(client, params.tenantId))!;
      return { profile, cancelledProposalIds, revokedAgentIds, revokedInvitationIds };
    });
  }

  private mapPgInvitation(r: Record<string, unknown>, nowIso: string): OrganizationInvitationRow {
    const expiresIso = toPgIso(r.expires_at);
    let status = String(r.status) as InvitationStatus;
    if (status === "pending" && expiresIso <= nowIso) status = "expired";
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      email_normalized: String(r.email_normalized),
      roles: parseJsonField<HumanRbacRole[]>(r.role_keys_json),
      status,
      policy_version: r.policy_version !== null && r.policy_version !== undefined ? Number(r.policy_version) : null,
      invited_by_user_id: String(r.invited_by_user_id),
      accepted_by_user_id: r.accepted_by_user_id ? String(r.accepted_by_user_id) : null,
      expires_at: expiresIso,
      accepted_at: r.accepted_at ? toPgIso(r.accepted_at) : null,
      revoked_by_user_id: r.revoked_by_user_id ? String(r.revoked_by_user_id) : null,
      revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `UPDATE organization_invitations SET status = 'expired', updated_at = $1
         WHERE tenant_id = $2 AND email_normalized = $3 AND status = 'pending' AND expires_at <= $1`,
        [params.nowIso, params.tenantId, params.emailNormalized]
      );
      try {
        const res = await client.query(
          `INSERT INTO organization_invitations (
             id, tenant_id, email_normalized, role_keys_json, token_hash, status, policy_version,
             invited_by_user_id, expires_at, created_at, updated_at
           ) VALUES ($1,$2,$3,$4::jsonb,$5,'pending',$6,$7,$8,$9,$9)
           RETURNING *`,
          [
            params.id,
            params.tenantId,
            params.emailNormalized,
            JSON.stringify(params.roles),
            params.tokenHash,
            params.policyVersion,
            params.invitedByUserId,
            params.expiresAtIso,
            params.nowIso,
          ]
        );
        await this.appendAudit(client, {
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
        return this.mapPgInvitation(res.rows[0], params.nowIso);
      } catch (err) {
        if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
          throw new HandrailError("STATE_CONFLICT", "An active invitation already exists for this address");
        }
        throw err;
      }
    });
  }

  async listInvitations(
    tenantId: string,
    cursor?: string,
    limit = 50,
    nowIso = new Date().toISOString()
  ): Promise<{ invitations: OrganizationInvitationRow[]; nextCursor: string | null }> {
    const safeLimit = Math.min(100, Math.max(1, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = cursor
        ? await client.query(
            `SELECT * FROM organization_invitations WHERE tenant_id = $1 AND id > $2 ORDER BY id ASC LIMIT $3`,
            [tenantId, cursor, safeLimit + 1]
          )
        : await client.query(
            `SELECT * FROM organization_invitations WHERE tenant_id = $1 ORDER BY id ASC LIMIT $2`,
            [tenantId, safeLimit + 1]
          );
      const hasMore = res.rows.length > safeLimit;
      const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
      return {
        invitations: slice.map((r) => this.mapPgInvitation(r, nowIso)),
        nextCursor: hasMore ? String(slice[slice.length - 1].id) : null,
      };
    });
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
    const lookup = await this.pool.query(
      `SELECT * FROM public.handrail_lookup_invitation_by_hash($1)`,
      [params.tokenHash]
    );
    const meta = lookup.rows[0];
    if (!meta) {
      throw new HandrailError("NOT_FOUND", "Invitation token is invalid or unavailable");
    }
    const tenantId = String(meta.tenant_id);
    const invitationId = String(meta.invitation_id);

    return this.runInTenantTx(tenantId, async (client) => {
      const locked = await client.query(
        `SELECT * FROM organization_invitations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, invitationId]
      );
      const inv = locked.rows[0];
      if (!inv) {
        throw new HandrailError("NOT_FOUND", "Invitation token is invalid or unavailable");
      }
      const storedBuf = Buffer.from(String(inv.token_hash), "hex");
      const providedBuf = Buffer.from(params.tokenHash, "hex");
      if (storedBuf.length !== providedBuf.length || !timingSafeEqual(storedBuf, providedBuf)) {
        throw new HandrailError("NOT_FOUND", "Invitation token is invalid or unavailable");
      }
      const status = String(inv.status);
      if (status !== "pending") {
        throw new HandrailError("STATE_CONFLICT", `Invitation is no longer pending (status: ${status})`);
      }
      const expiresIso = toPgIso(inv.expires_at);
      if (expiresIso <= params.nowIso) {
        await client.query(`UPDATE organization_invitations SET status = 'expired', updated_at = $1 WHERE id = $2`, [
          params.nowIso,
          invitationId,
        ]);
        throw new HandrailError("STATE_CONFLICT", "Invitation has expired");
      }
      if (String(inv.email_normalized) !== params.verifiedEmailNormalized.trim().toLowerCase()) {
        throw new HandrailError("FORBIDDEN", "Verified identity email does not match invitation recipient");
      }

      const profile = await this.getOrganizationProfileTx(client, tenantId);
      if (!profile || profile.lifecycle_status === "closing" || profile.lifecycle_status === "closed") {
        throw new HandrailError("STATE_CONFLICT", "Organization is not accepting new memberships");
      }

      // Serialize concurrent membership accepts per tenant with a transaction-local advisory lock
      // (requires zero UPDATE privilege on `tenants` for least-privilege runtime roles)
      // and lock tenant_subscriptions to enforce durable active seat caps atomically.
      // Pending invitations and suspended/revoked memberships NEVER consume billable seats.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('handrail_seat_cap:' || $1::text))`, [tenantId]);
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      await this.ensureTenantSubscriptionTx(client, tenantId, defaultPlan, params.nowIso);
      const subLock = await client.query<{ max_active_seats: number }>(
        `SELECT max_active_seats FROM tenant_subscriptions WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId]
      );
      const maxActiveSeats = Number(subLock.rows[0]?.max_active_seats ?? defaultPlan.max_active_seats);

      const alreadyActiveSeat = await client.query(
        `SELECT 1
         FROM identity_memberships m
         JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
         WHERE m.tenant_id = $1 AND m.identity_id = $2 AND m.status = 'active' AND u.status = 'active'
         LIMIT 1`,
        [tenantId, params.identityId]
      );
      if (!alreadyActiveSeat.rows[0]) {
        const seatCountRes = await client.query<{ total: string }>(
          `SELECT COUNT(DISTINCT m.user_id) AS total
           FROM identity_memberships m
           JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
           WHERE m.tenant_id = $1 AND m.status = 'active' AND u.status = 'active'`,
          [tenantId]
        );
        const currentSeats = Number(seatCountRes.rows[0]?.total ?? 0);
        if (currentSeats >= maxActiveSeats) {
          throw new HandrailError(
            "STATE_CONFLICT",
            `Active human seat limit (${maxActiveSeats}) reached for this organization`
          );
        }
      }

      const invitedRoles = parseJsonField<HumanRbacRole[]>(inv.role_keys_json);
      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => invitedRoles.includes(r)) ?? "auditor";

      const existingM = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM identity_memberships WHERE tenant_id = $1 AND identity_id = $2`,
        [tenantId, params.identityId]
      );
      let userId: string;
      if (existingM.rows[0]) {
        userId = String(existingM.rows[0].user_id);
        await client.query(`UPDATE identity_memberships SET status = 'active', updated_at = $1 WHERE id = $2`, [
          params.nowIso,
          existingM.rows[0].id,
        ]);
        await client.query(`UPDATE users SET status = 'active' WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]);
      } else {
        const existingU = await client.query<{ id: string }>(
          `SELECT id FROM users WHERE tenant_id = $1 AND external_subject = $2`,
          [tenantId, params.identitySubject]
        );
        if (existingU.rows[0]) {
          userId = String(existingU.rows[0].id);
          await client.query(`UPDATE users SET status = 'active' WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]);
        } else {
          userId = randomUUID();
          await client.query(
            `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
             VALUES ($1,$2,$3,$4,'active',false,NULL,$5)`,
            [userId, tenantId, params.identitySubject, primaryRole, params.nowIso]
          );
        }
        await client.query(
          `INSERT INTO identity_memberships (tenant_id, identity_id, user_id, status, created_at, updated_at)
           VALUES ($1,$2,$3,'active',$4,$4)`,
          [tenantId, params.identityId, userId, params.nowIso]
        );
      }

      for (const roleKey of invitedRoles) {
        const parsedRole = HumanRbacRole.parse(roleKey);
        await client.query(
          `INSERT INTO user_role_bindings (tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at)
           VALUES ($1,$2,$3,$4,'invitation',$5,$6)
           ON CONFLICT (tenant_id, user_id, role_key) WHERE revoked_at IS NULL DO NOTHING`,
          [tenantId, userId, parsedRole, inv.invited_by_user_id, `Accepted invitation ${invitationId}`, params.nowIso]
        );
      }

      const updatedInv = await client.query(
        `UPDATE organization_invitations
         SET status = 'accepted', accepted_by_user_id = $1, accepted_at = $2, updated_at = $2
         WHERE tenant_id = $3 AND id = $4
         RETURNING *`,
        [userId, params.nowIso, tenantId, invitationId]
      );

      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: tenantId,
        aggregate_id: tenantId,
        event_type: "invitation.accepted",
        actor_id: userId,
        actor_role: primaryRole,
        payload: { invitation_id: invitationId, granted_roles: invitedRoles, grant_source: "invitation" },
        occurred_at: params.nowIso,
      });

      const rolesRes = await client.query<{ role_key: string }>(
        `SELECT DISTINCT role_key FROM user_role_bindings
         WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $3)`,
        [tenantId, userId, params.nowIso]
      );
      const activeRoles = rolesRes.rows
        .map((r) => HumanRbacRole.safeParse(r.role_key))
        .filter((p): p is { success: true; data: HumanRbacRole } => p.success)
        .map((p) => p.data);

      return {
        invitation: this.mapPgInvitation(updatedInv.rows[0], params.nowIso),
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM organization_invitations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.invitationId]
      );
      const inv = existing.rows[0];
      if (!inv) return null;
      if (String(inv.status) !== "pending") {
        throw new HandrailError("STATE_CONFLICT", `Invitation cannot be revoked from status '${String(inv.status)}'`);
      }
      const updated = await client.query(
        `UPDATE organization_invitations
         SET status = 'revoked', revoked_by_user_id = $1, revoked_at = $2, updated_at = $2
         WHERE tenant_id = $3 AND id = $4
         RETURNING *`,
        [params.actorId, params.nowIso, params.tenantId, params.invitationId]
      );
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "invitation.revoked",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { invitation_id: params.invitationId, reason: params.reason },
        occurred_at: params.nowIso,
      });
      return this.mapPgInvitation(updated.rows[0], params.nowIso);
    });
  }

  private async countActivePgOwners(
    client: PoolClient,
    tenantId: string,
    nowIso: string,
    excludeUserId?: string
  ): Promise<number> {
    // Serialize concurrent owner revocations/role changes per tenant to prevent last-owner race.
    await client.query(`SELECT id FROM tenants WHERE id = $1 FOR UPDATE`, [tenantId]);
    const res = excludeUserId
      ? await client.query<{ c: string }>(
          `SELECT COUNT(DISTINCT r.user_id) AS c
           FROM user_role_bindings r
           JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
           LEFT JOIN identity_memberships m ON m.tenant_id = r.tenant_id AND m.user_id = r.user_id
           WHERE r.tenant_id = $1 AND r.role_key = 'org_owner'
             AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > $2)
             AND u.status = 'active' AND (m.status IS NULL OR m.status = 'active')
             AND r.user_id != $3`,
          [tenantId, nowIso, excludeUserId]
        )
      : await client.query<{ c: string }>(
          `SELECT COUNT(DISTINCT r.user_id) AS c
           FROM user_role_bindings r
           JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
           LEFT JOIN identity_memberships m ON m.tenant_id = r.tenant_id AND m.user_id = r.user_id
           WHERE r.tenant_id = $1 AND r.role_key = 'org_owner'
             AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > $2)
             AND u.status = 'active' AND (m.status IS NULL OR m.status = 'active')`,
          [tenantId, nowIso]
        );
    return Number(res.rows[0]?.c ?? 0);
  }

  private async getPgMemberTx(
    client: PoolClient,
    tenantId: string,
    memberId: string,
    nowIso: string
  ): Promise<OrganizationMemberRow | null> {
    const res = await client.query(
      `SELECT
         m.id AS membership_id,
         m.identity_id,
         u.tenant_id,
         u.id AS user_id,
         u.external_subject,
         COALESCE(m.status, CASE WHEN u.status = 'active' THEN 'active' ELSE 'revoked' END) AS membership_status,
         u.status AS user_status,
         COALESCE(m.created_at, u.created_at) AS created_at,
         COALESCE(m.updated_at, u.created_at) AS updated_at,
         COALESCE(array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL), ARRAY[]::text[]) AS active_roles
       FROM users u
       LEFT JOIN identity_memberships m ON m.tenant_id = u.tenant_id AND m.user_id = u.id
       LEFT JOIN user_role_bindings r
         ON r.tenant_id = u.tenant_id AND r.user_id = u.id
        AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > $3)
       WHERE u.tenant_id = $1 AND (m.id::text = $2 OR u.id::text = $2)
       GROUP BY m.id, m.identity_id, u.tenant_id, u.id, u.external_subject, m.status, u.status, m.created_at, m.updated_at, u.created_at
       LIMIT 1`,
      [tenantId, memberId, nowIso]
    );
    const r = res.rows[0];
    if (!r) return null;
    const roles: HumanRbacRole[] = [];
    for (const rk of Array.isArray(r.active_roles) ? (r.active_roles as unknown[]) : []) {
      const p = HumanRbacRole.safeParse(String(rk));
      if (p.success) roles.push(p.data);
    }
    return {
      membership_id: r.membership_id ? String(r.membership_id) : null,
      identity_id: r.identity_id ? String(r.identity_id) : null,
      tenant_id: String(r.tenant_id),
      user_id: String(r.user_id),
      external_subject: String(r.external_subject),
      membership_status: String(r.membership_status) as MembershipStatus,
      user_status: String(r.user_status) as "active" | "disabled",
      roles,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
    };
  }

  async listMembers(
    tenantId: string,
    cursor?: string,
    limit = 50,
    nowIso = new Date().toISOString()
  ): Promise<{ members: OrganizationMemberRow[]; nextCursor: string | null }> {
    const safeLimit = Math.min(100, Math.max(1, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = cursor
        ? await client.query(
            `SELECT
               m.id AS membership_id, m.identity_id, u.tenant_id, u.id AS user_id, u.external_subject,
               COALESCE(m.status, CASE WHEN u.status = 'active' THEN 'active' ELSE 'revoked' END) AS membership_status,
               u.status AS user_status, COALESCE(m.created_at, u.created_at) AS created_at, COALESCE(m.updated_at, u.created_at) AS updated_at,
               COALESCE(array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL), ARRAY[]::text[]) AS active_roles
             FROM users u
             LEFT JOIN identity_memberships m ON m.tenant_id = u.tenant_id AND m.user_id = u.id
             LEFT JOIN user_role_bindings r ON r.tenant_id = u.tenant_id AND r.user_id = u.id AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > $3)
             WHERE u.tenant_id = $1 AND u.id > $2
             GROUP BY m.id, m.identity_id, u.tenant_id, u.id, u.external_subject, m.status, u.status, m.created_at, m.updated_at, u.created_at
             ORDER BY u.id ASC LIMIT $4`,
            [tenantId, cursor, nowIso, safeLimit + 1]
          )
        : await client.query(
            `SELECT
               m.id AS membership_id, m.identity_id, u.tenant_id, u.id AS user_id, u.external_subject,
               COALESCE(m.status, CASE WHEN u.status = 'active' THEN 'active' ELSE 'revoked' END) AS membership_status,
               u.status AS user_status, COALESCE(m.created_at, u.created_at) AS created_at, COALESCE(m.updated_at, u.created_at) AS updated_at,
               COALESCE(array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL), ARRAY[]::text[]) AS active_roles
             FROM users u
             LEFT JOIN identity_memberships m ON m.tenant_id = u.tenant_id AND m.user_id = u.id
             LEFT JOIN user_role_bindings r ON r.tenant_id = u.tenant_id AND r.user_id = u.id AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > $2)
             WHERE u.tenant_id = $1
             GROUP BY m.id, m.identity_id, u.tenant_id, u.id, u.external_subject, m.status, u.status, m.created_at, m.updated_at, u.created_at
             ORDER BY u.id ASC LIMIT $3`,
            [tenantId, nowIso, safeLimit + 1]
          );
      const hasMore = res.rows.length > safeLimit;
      const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
      const members: OrganizationMemberRow[] = slice.map((r) => {
        const roles: HumanRbacRole[] = [];
        for (const rk of Array.isArray(r.active_roles) ? (r.active_roles as unknown[]) : []) {
          const p = HumanRbacRole.safeParse(String(rk));
          if (p.success) roles.push(p.data);
        }
        return {
          membership_id: r.membership_id ? String(r.membership_id) : null,
          identity_id: r.identity_id ? String(r.identity_id) : null,
          tenant_id: String(r.tenant_id),
          user_id: String(r.user_id),
          external_subject: String(r.external_subject),
          membership_status: String(r.membership_status) as MembershipStatus,
          user_status: String(r.user_status) as "active" | "disabled",
          roles,
          created_at: toPgIso(r.created_at),
          updated_at: toPgIso(r.updated_at),
        };
      });
      return { members, nextCursor: hasMore ? members[members.length - 1].user_id : null };
    });
  }

  async getMemberById(
    tenantId: string,
    memberId: string,
    nowIso = new Date().toISOString()
  ): Promise<OrganizationMemberRow | null> {
    return this.runInTenantTx(tenantId, (client) => this.getPgMemberTx(client, tenantId, memberId, nowIso));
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const member = await this.getPgMemberTx(client, params.tenantId, params.memberId, params.nowIso);
      if (!member) throw new HandrailError("NOT_FOUND", "Organization member not found");
      if (params.status !== "active" && member.roles.includes("org_owner")) {
        const remaining = await this.countActivePgOwners(client, params.tenantId, params.nowIso, member.user_id);
        if (remaining === 0) {
          throw new HandrailError("STATE_CONFLICT", "Cannot suspend or revoke the last active org_owner");
        }
      }
      if (member.membership_id) {
        await client.query(`UPDATE identity_memberships SET status = $1, updated_at = $2 WHERE tenant_id = $3 AND id = $4`, [
          params.status,
          params.nowIso,
          params.tenantId,
          member.membership_id,
        ]);
      }
      await client.query(`UPDATE users SET status = $1 WHERE tenant_id = $2 AND id = $3`, [
        params.status === "active" ? "active" : "disabled",
        params.tenantId,
        member.user_id,
      ]);
      await this.appendAudit(client, {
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
      return (await this.getPgMemberTx(client, params.tenantId, member.user_id, params.nowIso))!;
    });
  }

  async listMemberRoles(tenantId: string, userId: string): Promise<RoleBindingRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM user_role_bindings WHERE tenant_id = $1 AND user_id = $2 ORDER BY granted_at DESC`,
        [tenantId, userId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        user_id: String(r.user_id),
        role_key: String(r.role_key) as HumanRbacRole,
        granted_by_user_id: r.granted_by_user_id ? String(r.granted_by_user_id) : null,
        grant_source: String(r.grant_source) as RoleGrantSource,
        grant_reason: r.grant_reason ? String(r.grant_reason) : null,
        granted_at: toPgIso(r.granted_at),
        expires_at: r.expires_at ? toPgIso(r.expires_at) : null,
        revoked_by_user_id: r.revoked_by_user_id ? String(r.revoked_by_user_id) : null,
        revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
      }));
    });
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const member = await this.getPgMemberTx(client, params.tenantId, params.userId, params.nowIso);
      if (!member) throw new HandrailError("NOT_FOUND", "Organization member not found");
      const nextSet = new Set(params.roles);
      if (member.roles.includes("org_owner") && !nextSet.has("org_owner")) {
        const remaining = await this.countActivePgOwners(client, params.tenantId, params.nowIso, member.user_id);
        if (remaining === 0) {
          throw new HandrailError("STATE_CONFLICT", "Cannot remove org_owner from the last active organization owner");
        }
      }
      await client.query(
        `UPDATE user_role_bindings SET revoked_by_user_id = $1, revoked_at = $2
         WHERE tenant_id = $3 AND user_id = $4 AND revoked_at IS NULL`,
        [params.actorId, params.nowIso, params.tenantId, member.user_id]
      );
      for (const roleKey of params.roles) {
        await client.query(
          `INSERT INTO user_role_bindings (tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at, expires_at)
           VALUES ($1,$2,$3,$4,'manual',$5,$6,$7)`,
          [params.tenantId, member.user_id, roleKey, params.actorId, params.reason, params.nowIso, params.expiresAt]
        );
      }
      const primaryRole = HUMAN_ROLE_PRIORITY.find((r) => nextSet.has(r)) ?? "auditor";
      await client.query(`UPDATE users SET role = $1 WHERE tenant_id = $2 AND id = $3`, [
        primaryRole,
        params.tenantId,
        member.user_id,
      ]);
      await this.appendAudit(client, {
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
      const updated = (await this.getPgMemberTx(client, params.tenantId, member.user_id, params.nowIso))!;
      const res = await client.query(
        `SELECT * FROM user_role_bindings WHERE tenant_id = $1 AND user_id = $2 ORDER BY granted_at DESC`,
        [params.tenantId, member.user_id]
      );
      const bindings: RoleBindingRow[] = res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        user_id: String(r.user_id),
        role_key: String(r.role_key) as HumanRbacRole,
        granted_by_user_id: r.granted_by_user_id ? String(r.granted_by_user_id) : null,
        grant_source: String(r.grant_source) as RoleGrantSource,
        grant_reason: r.grant_reason ? String(r.grant_reason) : null,
        granted_at: toPgIso(r.granted_at),
        expires_at: r.expires_at ? toPgIso(r.expires_at) : null,
        revoked_by_user_id: r.revoked_by_user_id ? String(r.revoked_by_user_id) : null,
        revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
      }));
      return { member: updated, bindings };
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const member = await this.getPgMemberTx(client, params.tenantId, params.userId, params.nowIso);
      if (!member) throw new HandrailError("NOT_FOUND", "Organization member not found");
      if (params.roleKey === "org_owner" && member.roles.includes("org_owner")) {
        const remaining = await this.countActivePgOwners(client, params.tenantId, params.nowIso, member.user_id);
        if (remaining === 0) {
          throw new HandrailError("STATE_CONFLICT", "Cannot revoke org_owner from the last active organization owner");
        }
      }
      const res = await client.query(
        `UPDATE user_role_bindings SET revoked_by_user_id = $1, revoked_at = $2
         WHERE tenant_id = $3 AND user_id = $4 AND role_key = $5 AND revoked_at IS NULL`,
        [params.actorId, params.nowIso, params.tenantId, member.user_id, params.roleKey]
      );
      const revoked = (res.rowCount ?? 0) > 0;
      const updated = (await this.getPgMemberTx(client, params.tenantId, member.user_id, params.nowIso))!;
      if (revoked) {
        const nextPrimary = HUMAN_ROLE_PRIORITY.find((r) => updated.roles.includes(r)) ?? "auditor";
        await client.query(`UPDATE users SET role = $1 WHERE tenant_id = $2 AND id = $3`, [
          nextPrimary,
          params.tenantId,
          member.user_id,
        ]);
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.tenantId,
          event_type: "member.role_revoked",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: {
            member_user_id: member.user_id,
            revoked_role: params.roleKey,
            remaining_roles: updated.roles,
            reason: params.reason,
          },
          occurred_at: params.nowIso,
        });
      }
      return { revoked, roles: updated.roles };
    });
  }

  async appendTenantAuditEvent(ev: AuditEventAppendInput): Promise<void> {
    await this.runInTenantTx(ev.tenant_id, async (client) => {
      await this.appendAudit(client, ev);
    });
  }

  async listOrganizationAuditPage(
    tenantId: string,
    cursor?: number,
    limit = 50
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }> {
    return this.getAuditEventsPage(tenantId, tenantId, cursor, limit);
  }

  async listEnvironments(tenantId: string): Promise<EnvironmentRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM environments WHERE tenant_id = $1 ORDER BY name ASC`, [tenantId]);
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        name: String(r.name),
        write_enabled: Boolean(r.write_enabled),
        kill_switch_state: Boolean(r.kill_switch_state),
        kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
        updated_at: toPgIso(r.updated_at),
      }));
    });
  }

  async createEnvironmentAtomic(params: {
    environment: EnvironmentRow;
    initialPolicy?: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<EnvironmentRow> {
    return this.runInTenantTx(params.environment.tenant_id, async (client) => {
      try {
        await client.query(
          `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            params.environment.id,
            params.environment.tenant_id,
            params.environment.name,
            params.environment.write_enabled,
            params.environment.kill_switch_state,
            params.environment.kill_switch_reason,
            params.environment.updated_at,
          ]
        );
      } catch (err) {
        if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
          throw new HandrailError("STATE_CONFLICT", `Environment '${params.environment.name}' already exists`);
        }
        throw err;
      }

      if (params.initialPolicy) {
        const p = params.initialPolicy;
        await client.query(
          `INSERT INTO policy_versions
           (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
          [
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
            p.published_at,
          ]
        );
      }

      await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM edge_gateways WHERE tenant_id = $1 ORDER BY last_heartbeat_at DESC NULLS LAST, edge_name ASC`,
        [tenantId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        edge_name: String(r.edge_name),
        bundle_version: Number(r.bundle_version),
        last_heartbeat_at: r.last_heartbeat_at ? toPgIso(r.last_heartbeat_at) : null,
        status: String(r.status),
      }));
    });
  }

  async registerAgentClientAtomic(params: {
    agent: AgentClientRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AgentClientRow> {
    return this.runInTenantTx(params.agent.tenant_id, async (client) => {
      const a = params.agent;
      const hasSod = await this.hasAgentSodSchema(client);
      try {
        if (hasSod) {
          await client.query(
            `INSERT INTO agent_clients
             (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_by_user_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)`,
            [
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
              a.created_at,
            ]
          );
        } else {
          await client.query(
            `INSERT INTO agent_clients
             (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
            [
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
              a.created_at,
            ]
          );
        }
      } catch (err) {
        if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
          throw new HandrailError("STATE_CONFLICT", `Agent client '${a.client_id}' already exists`);
        }
        throw err;
      }

      await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM execution_records WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY created_at ASC`,
        [tenantId, proposalId]
      );
      return res.rows.map((r) => ({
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
        created_at: toPgIso(r.created_at),
      }));
    });
  }

  async listExecutionAttempts(tenantId: string, proposalId: string): Promise<ExecutionAttemptRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM execution_attempts WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY started_at ASC`,
        [tenantId, proposalId]
      );
      return res.rows.map((r) => ({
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
        started_at: toPgIso(r.started_at),
        finished_at: r.finished_at ? toPgIso(r.finished_at) : null,
      }));
    });
  }

  async listCompensationRecords(tenantId: string, proposalId: string): Promise<CompensationRecordRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM compensation_records WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY created_at ASC`,
        [tenantId, proposalId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        proposal_id: String(r.proposal_id),
        status: String(r.status) as CompensationRecordRow["status"],
        changed_columns: parseJsonField<string[]>(r.changed_columns_json),
        undo_digest: r.undo_digest ? String(r.undo_digest) : null,
        blocked_reason: r.blocked_reason ? String(r.blocked_reason) : null,
        actor_id: String(r.actor_id),
        created_at: toPgIso(r.created_at),
      }));
    });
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
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO organizations (id, name, region, status, created_at) VALUES ($1, $2, $3, 'active', $4)`,
        [params.organizationId, params.name, params.region, params.nowIso]
      );
      await client.query(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
         VALUES ($1, $2, 'shared_rls', $3, 'active', $4)`,
        [params.tenantId, params.organizationId, params.retentionDays, params.nowIso]
      );

      // Establish transaction-local PostgreSQL FORCE RLS tenant context for the new tenant.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [params.tenantId]);

      await client.query(
        `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
         VALUES ($1, $2, $3, 'org_owner', 'active', $4, NULL, $5)`,
        [params.creatorUserId, params.tenantId, params.creatorSubject, params.creatorMfaVerified, params.nowIso]
      );

      await client.query(
        `INSERT INTO organization_lifecycle
         (tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, closed_at, updated_by_user_id, updated_at)
         VALUES ($1, $2, 'active', $3, false, NULL, $4, $5)`,
        [params.tenantId, params.organizationId, params.idpIssuer, params.creatorUserId, params.nowIso]
      );

      if (params.creatorIdentityId) {
        await client.query(
          `INSERT INTO identity_memberships (tenant_id, identity_id, user_id, status, created_at, updated_at)
           VALUES ($1, $2, $3, 'active', $4, $4)`,
          [params.tenantId, params.creatorIdentityId, params.creatorUserId, params.nowIso]
        );
      }

      await client.query(
        `INSERT INTO user_role_bindings
         (tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason, granted_at)
         VALUES ($1, $2, 'org_owner', $2, 'provisioning', 'Organization creator', $3)`,
        [params.tenantId, params.creatorUserId, params.nowIso]
      );

      await client.query(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
         VALUES ($1, $2, $3, $4, false, NULL, $5)`,
        [
          params.defaultEnv.id,
          params.tenantId,
          params.defaultEnv.name,
          params.defaultEnv.write_enabled,
          params.nowIso,
        ]
      );

      const act = params.defaultAction;
      await client.query(
        `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
        [
          act.id,
          params.tenantId,
          act.action_name,
          act.version,
          canonicalizeJson(act.definition),
          act.max_rows,
          act.enabled,
          act.created_at,
        ]
      );

      const pol = params.defaultPolicy;
      await client.query(
        `INSERT INTO policy_versions
         (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
        [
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
          pol.published_at,
        ]
      );

      await this.appendAudit(client, {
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

      await client.query("COMMIT");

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
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private mapPgEdgeCredential(r: Record<string, unknown>): EdgeCredentialRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      edge_id: String(r.edge_id),
      edge_name: String(r.edge_name),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      shadow_only: Boolean(r.shadow_only),
      expires_at: toPgIso(r.expires_at),
      revoked_at: r.revoked_at ? toPgIso(r.revoked_at) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: toPgIso(r.created_at),
    };
  }

  async enrollEdgeCredentialAtomic(params: {
    credential: EdgeCredentialRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<EdgeCredentialRow> {
    const c = params.credential;
    return this.runInTenantTx(c.tenant_id, async (client) => {
      try {
        await client.query(
          `INSERT INTO edge_credentials
           (id, tenant_id, environment_id, edge_id, edge_name, key_id, token_hash, shadow_only, expires_at, revoked_at, created_by_user_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            c.id,
            c.tenant_id,
            c.environment_id,
            c.edge_id,
            c.edge_name,
            c.key_id,
            c.token_hash,
            c.shadow_only,
            c.expires_at,
            c.revoked_at,
            c.created_by_user_id,
            c.created_at,
          ]
        );
      } catch (err) {
        if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
          throw new HandrailError("STATE_CONFLICT", `Edge '${c.edge_name}' is already enrolled`);
        }
        throw err;
      }

      await client.query(
        `INSERT INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
         VALUES ($1, $2, $3, $4, 0, NULL, 'enrolled')
         ON CONFLICT (id) DO UPDATE SET edge_name = EXCLUDED.edge_name, status = 'enrolled'`,
        [c.edge_id, c.tenant_id, c.environment_id, c.edge_name]
      );

      await this.appendAudit(client, {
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
    const res = await this.pool.query(`SELECT * FROM public.handrail_lookup_edge_credential_by_key_id($1)`, [keyId]);
    return res.rows[0] ? this.mapPgEdgeCredential(res.rows[0]) : null;
  }

  async listEdgeCredentials(tenantId: string): Promise<EdgeCredentialRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM edge_credentials WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [tenantId]
      );
      return res.rows.map((r) => this.mapPgEdgeCredential(r));
    });
  }

  async revokeEdgeCredentialAtomic(params: {
    tenantId: string;
    credentialId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<EdgeCredentialRow | null> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM edge_credentials WHERE tenant_id = $1 AND (id::text = $2 OR edge_id = $2) FOR UPDATE`,
        [params.tenantId, params.credentialId]
      );
      const row = existing.rows[0];
      if (!row) return null;
      const mapped = this.mapPgEdgeCredential(row);
      if (mapped.revoked_at) return mapped;

      await client.query(`UPDATE edge_credentials SET revoked_at = $1 WHERE tenant_id = $2 AND id = $3`, [
        params.nowIso,
        params.tenantId,
        mapped.id,
      ]);
      await client.query(`UPDATE edge_gateways SET status = 'revoked' WHERE tenant_id = $1 AND id = $2`, [
        params.tenantId,
        mapped.edge_id,
      ]);

      await this.appendAudit(client, {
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
    return this.runInTenantTx(event.tenant_id, async (client) => {
      const res = await client.query(
        `INSERT INTO usage_ledger_events
         (id, tenant_id, idempotency_key, event_type, kind, quantity, unit, event_time, recorded_at, source, dimensions_json, schema_version, adjustment_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,1,$12)
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
        [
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
          event.adjustment_reason ?? null,
        ]
      );
      return { duplicate: (res.rowCount ?? 0) === 0 };
    });
  }

  async countActiveHumanSeats(tenantId: string): Promise<number> {
    return this.runInTenantTx(tenantId, async (client) => {
      const result = await client.query<{ total: string }>(
        `SELECT COUNT(DISTINCT m.user_id) AS total
         FROM identity_memberships m
         JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
         WHERE m.tenant_id = $1 AND m.status = 'active' AND u.status = 'active'`,
        [tenantId]
      );
      return Number(result.rows[0].total);
    });
  }

  async summarizeDurableUsage(tenantId: string, sinceIso?: string): Promise<Record<string, number>> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = sinceIso
        ? await client.query<{ event_type: string; total: string }>(
            `SELECT event_type, COALESCE(SUM(quantity), 0) AS total
             FROM usage_ledger_events
             WHERE tenant_id = $1 AND event_time >= $2
             GROUP BY event_type`,
            [tenantId, sinceIso]
          )
        : await client.query<{ event_type: string; total: string }>(
            `SELECT event_type, COALESCE(SUM(quantity), 0) AS total
             FROM usage_ledger_events
             WHERE tenant_id = $1
             GROUP BY event_type`,
            [tenantId]
          );
      const out: Record<string, number> = {};
      for (const r of res.rows) {
        out[String(r.event_type)] = Number(r.total);
      }
      return out;
    });
  }

  async appendAuditEvent(ev: AuditEventAppendInput): Promise<void> {
    await this.runInTenantTx(ev.tenant_id, async (client) => {
      await this.appendAudit(client, ev);
    });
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
      leaseExpiresAt: r.lease_expires_at ? toPgIso(r.lease_expires_at) : null,
      nextAttemptAt: toPgIso(r.next_attempt_at),
      createdAt: toPgIso(r.created_at),
      expiresAt: toPgIso(r.expires_at),
      deliveredAt: r.delivered_at ? toPgIso(r.delivered_at) : null,
      providerMessageId: r.provider_message_id ? String(r.provider_message_id) : null,
      lastError: r.last_error ? String(r.last_error) : null,
    };
  }

  async enqueueNotificationEnvelope(
    envelope: NotificationEnvelopeRow
  ): Promise<{ envelope: NotificationEnvelopeRow; duplicate: boolean }> {
    return this.runInTenantTx(envelope.tenantId, async (client) => {
      const inserted = await client.query(
        `INSERT INTO notification_envelopes (
          id, tenant_id, kind, idempotency_key, kid, iv_hex, auth_tag_hex, ciphertext_base64,
          status, attempts, max_attempts, lease_id, lease_expires_at, next_attempt_at,
          created_at, expires_at, delivered_at, last_error
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
        RETURNING *`,
        [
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
          envelope.lastError,
        ]
      );
      if (inserted.rows[0]) {
        return { envelope: this.mapNotificationEnvelopeRow(inserted.rows[0]), duplicate: false };
      }
      const existing = await client.query(
        `SELECT * FROM notification_envelopes WHERE tenant_id = $1 AND idempotency_key = $2`,
        [envelope.tenantId, envelope.idempotencyKey]
      );
      if (!existing.rows[0]) {
        throw new Error("Notification envelope insert conflict without existing visible row");
      }
      return { envelope: this.mapNotificationEnvelopeRow(existing.rows[0]), duplicate: true };
    });
  }

  async claimNotificationEnvelopes(params: {
    tenantId: string;
    nowIso: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    limit: number;
  }): Promise<{ claimed: NotificationEnvelopeRow[]; expiredCount: number; failedCount: number }> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const expiredRes = await client.query(
        `UPDATE notification_envelopes
         SET status = 'expired', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
         WHERE tenant_id = $1
           AND (status IN ('pending', 'delivery_unknown') OR (status = 'sending' AND lease_expires_at <= $2))
           AND expires_at <= $2`,
        [params.tenantId, params.nowIso]
      );
      const failedRes = await client.query(
        `UPDATE notification_envelopes
         SET status = 'failed', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL,
             last_error = COALESCE(last_error, 'Delivery lease expired after maximum attempts')
         WHERE tenant_id = $1
           AND status = 'sending'
           AND lease_expires_at <= $2
           AND attempts >= max_attempts`,
        [params.tenantId, params.nowIso]
      );
      const claimedRes = await client.query(
        `WITH due AS (
           SELECT id FROM notification_envelopes
           WHERE tenant_id = $1
             AND expires_at > $2
             AND attempts < max_attempts
             AND (
               (status IN ('pending', 'delivery_unknown') AND next_attempt_at <= $2)
               OR (status = 'sending' AND lease_expires_at <= $2)
             )
           ORDER BY created_at ASC, id ASC
           LIMIT $5
           FOR UPDATE SKIP LOCKED
         )
         UPDATE notification_envelopes n
         SET status = 'sending',
             lease_id = $3,
             lease_expires_at = $4,
             attempts = n.attempts + 1
         FROM due
         WHERE n.tenant_id = $1 AND n.id = due.id
         RETURNING n.*`,
        [params.tenantId, params.nowIso, params.leaseId, params.leaseExpiresAtIso, params.limit]
      );
      return {
        claimed: claimedRes.rows.map((r) => this.mapNotificationEnvelopeRow(r)),
        expiredCount: expiredRes.rowCount ?? 0,
        failedCount: failedRes.rowCount ?? 0,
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const hasV2 = await client
        .query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notification_envelopes' AND column_name = 'provider_message_id'`
        )
        .then((r) => Number(r.rows[0]?.cnt ?? 0) > 0)
        .catch(() => false);
      const res = hasV2
        ? await client.query(
            `UPDATE notification_envelopes
             SET status = 'delivered', delivered_at = $4,
                 provider_message_id = COALESCE($5, provider_message_id),
                 ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
             WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'sending'`,
            [params.tenantId, params.id, params.leaseId, params.deliveredAtIso, params.providerMessageId ?? null]
          )
        : await client.query(
            `UPDATE notification_envelopes
             SET status = 'delivered', delivered_at = $4, ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
             WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'sending'`,
            [params.tenantId, params.id, params.leaseId, params.deliveredAtIso]
          );
      return (res.rowCount ?? 0) === 1;
    });
  }

  async markNotificationDeliveryUnknown(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<boolean> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE notification_envelopes
         SET status = 'delivery_unknown', lease_id = NULL, lease_expires_at = NULL,
             next_attempt_at = $4, last_error = $5
         WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'sending'`,
        [params.tenantId, params.id, params.leaseId, params.nextAttemptAtIso, params.errorMessage]
      );
      return (res.rowCount ?? 0) === 1;
    });
  }

  async markNotificationExpired(params: {
    tenantId: string;
    id: string;
    leaseId: string;
  }): Promise<boolean> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE notification_envelopes
         SET status = 'expired', ciphertext_base64 = '', lease_id = NULL, lease_expires_at = NULL
         WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'sending'`,
        [params.tenantId, params.id, params.leaseId]
      );
      return (res.rowCount ?? 0) === 1;
    });
  }

  async markNotificationRetryOrFailed(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<"pending" | "failed" | null> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query<{ status: string }>(
        `UPDATE notification_envelopes
         SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
             ciphertext_base64 = CASE WHEN attempts >= max_attempts THEN '' ELSE ciphertext_base64 END,
             lease_id = NULL,
             lease_expires_at = NULL,
             next_attempt_at = CASE WHEN attempts >= max_attempts THEN next_attempt_at ELSE $4 END,
             last_error = $5
         WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'sending'
         RETURNING status`,
        [params.tenantId, params.id, params.leaseId, params.nextAttemptAtIso, params.errorMessage]
      );
      const status = res.rows[0]?.status;
      return status === "failed" || status === "pending" ? status : null;
    });
  }

  async listNotificationEnvelopes(tenantId: string, limit = 100): Promise<NotificationEnvelopeRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM notification_envelopes
         WHERE tenant_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [tenantId, limit]
      );
      return res.rows.map((r) => this.mapNotificationEnvelopeRow(r));
    });
  }

  private mapBillingPlan(r: Record<string, unknown>): BillingPlanRow {
    return {
      plan_code: String(r.plan_code),
      plan_version: Number(r.plan_version),
      display_name: String(r.display_name),
      billing_interval: (r.billing_interval === "year" ? "year" : "month"),
      currency: (String(r.currency).trim().toUpperCase() === "USD" ? "USD" : "INR"),
      base_amount_minor: Number(r.base_amount_minor),
      per_seat_amount_minor: Number(r.per_seat_amount_minor),
      monthly_proposal_quota: Number(r.monthly_proposal_quota),
      max_active_edges: Number(r.max_active_edges),
      max_active_seats: Number(r.max_active_seats),
      evidence_retention_days: Number(r.evidence_retention_days),
      provider_plan_id: r.provider_plan_id ? String(r.provider_plan_id) : null,
      active: Boolean(r.active),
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
      currency: (String(r.currency ?? "INR").trim().toUpperCase() === "USD" ? "USD" : "INR"),
      base_amount_minor: Number(r.base_amount_minor ?? 0),
      per_seat_amount_minor: Number(r.per_seat_amount_minor ?? 0),
      max_active_seats: Number(r.max_active_seats ?? 10),
      monthly_proposal_quota: Number(r.monthly_proposal_quota ?? 10_000),
      state: r.state as DurableTenantSubscriptionRow["state"],
      provider: String(r.provider),
      provider_subscription_id: r.provider_subscription_id ? String(r.provider_subscription_id) : null,
      grace_until: r.grace_until ? toPgIso(r.grace_until) : null,
      current_period_start: toPgIso(r.current_period_start),
      current_period_end: toPgIso(r.current_period_end),
      disputed: Boolean(r.disputed),
      cancel_at_period_end: Boolean(r.cancel_at_period_end),
      cancelled_at: r.cancelled_at ? toPgIso(r.cancelled_at) : null,
      last_provider_event_at: r.last_provider_event_at ? toPgIso(r.last_provider_event_at) : null,
      last_reconciled_at: r.last_reconciled_at ? toPgIso(r.last_reconciled_at) : null,
      reconciliation_status: (String(r.reconciliation_status ?? "ok") as DurableTenantSubscriptionRow["reconciliation_status"]),
      reconcile_next_attempt_at: r.reconcile_next_attempt_at ? toPgIso(r.reconcile_next_attempt_at) : null,
      reconcile_failures: Number(r.reconcile_failures ?? 0),
      read_only_enforced: Boolean(r.read_only_enforced),
      target_writes_authorized: false,
      updated_at: toPgIso(r.updated_at),
    };
  }

  private mapBillingInvoiceRow(r: Record<string, unknown>): BillingInvoiceRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      provider: String(r.provider),
      provider_invoice_id: String(r.provider_invoice_id),
      amount_minor: Number(r.amount_minor),
      currency: String(r.currency).trim().toUpperCase(),
      status: r.status as BillingInvoiceRow["status"],
      period_start: toPgIso(r.period_start),
      period_end: toPgIso(r.period_end),
      created_at: toPgIso(r.created_at),
    };
  }

  private mapBillingAuditRow(r: Record<string, unknown>): BillingAuditEventRow {
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      event_type: String(r.event_type),
      provider: String(r.provider),
      provider_event_id: r.provider_event_id ? String(r.provider_event_id) : null,
      from_state: r.from_state ? String(r.from_state) : null,
      to_state: r.to_state ? String(r.to_state) : null,
      plan_code: String(r.plan_code),
      plan_version: Number(r.plan_version),
      details: parseJsonField<Record<string, unknown>>(r.details_json ?? {}),
      occurred_at: toPgIso(r.occurred_at),
      recorded_at: toPgIso(r.recorded_at),
    };
  }

  private async getBillingPlanTx(client: PoolClient, planCode: string): Promise<BillingPlanRow> {
    const res = await client.query(
      `SELECT * FROM billing_plans WHERE plan_code = $1 ORDER BY plan_version DESC LIMIT 1`,
      [planCode]
    );
    if (res.rows[0]) return this.mapBillingPlan(res.rows[0]);
    return FALLBACK_BILLING_PLANS[planCode] ?? FALLBACK_BILLING_PLANS.shadow_pilot_v1;
  }

  private async ensureTenantSubscriptionTx(
    client: PoolClient,
    tenantId: string,
    plan: BillingPlanRow,
    nowIso: string
  ): Promise<DurableTenantSubscriptionRow> {
    const periodEnd = new Date(Date.parse(nowIso) + 30 * 24 * 3600 * 1000).toISOString();
    await client.query(
      `INSERT INTO tenant_subscriptions (
         id, tenant_id, plan_code, plan_version, billing_interval, currency,
         base_amount_minor, per_seat_amount_minor, max_active_seats, monthly_proposal_quota,
         state, provider, provider_subscription_id, grace_until,
         current_period_start, current_period_end, disputed, cancel_at_period_end,
         read_only_enforced, reconciliation_status, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'trialing','none',NULL,NULL,$11,$12,false,false,false,'ok',$11)
       ON CONFLICT (tenant_id) DO NOTHING`,
      [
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
      ]
    );
    const res = await client.query(`SELECT * FROM tenant_subscriptions WHERE tenant_id = $1 FOR UPDATE`, [tenantId]);
    return this.mapSubscriptionRow(res.rows[0]);
  }

  hasDurableBillingStorage(): boolean {
    return true;
  }

  async listBillingPlans(): Promise<BillingPlanRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM billing_plans WHERE active = true ORDER BY base_amount_minor ASC, plan_code ASC`
    );
    return res.rows.length > 0 ? res.rows.map((r) => this.mapBillingPlan(r)) : Object.values(FALLBACK_BILLING_PLANS);
  }

  async getOrCreateTenantSubscription(
    tenantId: string,
    defaultPlanCode = "shadow_pilot_v1",
    nowIso = new Date().toISOString()
  ): Promise<DurableTenantSubscriptionRow> {
    return this.runInTenantTx(tenantId, async (client) => {
      const plan = await this.getBillingPlanTx(client, defaultPlanCode);
      return this.ensureTenantSubscriptionTx(client, tenantId, plan, nowIso);
    });
  }

  async lookupTenantByProviderSubscription(
    provider: string,
    providerSubscriptionId: string
  ): Promise<string | null> {
    const res = await this.pool.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM public.handrail_lookup_tenant_by_provider_subscription($1, $2)`,
      [provider, providerSubscriptionId]
    );
    return res.rows[0]?.tenant_id ? String(res.rows[0].tenant_id) : null;
  }

  async listRecentDurableUsageEvents(tenantId: string, limit = 50): Promise<DurableUsageEventRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM usage_ledger_events WHERE tenant_id = $1 ORDER BY event_time DESC, recorded_at DESC LIMIT $2`,
        [tenantId, limit]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        idempotency_key: String(r.idempotency_key),
        event_type: String(r.event_type),
        kind: (r.kind === "adjustment" ? "adjustment" : "usage"),
        quantity: Number(r.quantity),
        unit: String(r.unit),
        event_time: toPgIso(r.event_time),
        recorded_at: toPgIso(r.recorded_at),
        source: String(r.source),
        dimensions: parseJsonField<Record<string, string | number | boolean>>(r.dimensions_json ?? {}),
        schema_version: Number(r.schema_version ?? 1),
        adjustment_reason: r.adjustment_reason ? String(r.adjustment_reason) : null,
      }));
    });
  }

  async applyBillingWebhookAtomic(input: BillingWebhookApplyInput): Promise<{
    duplicate: boolean;
    ignoredOutOfOrder: boolean;
    subscription: DurableTenantSubscriptionRow;
    invoice: BillingInvoiceRow | null;
  }> {
    return this.runInTenantTx(input.tenant_id, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      const current = await this.ensureTenantSubscriptionTx(client, input.tenant_id, defaultPlan, input.nowIso);

      const dedupeRes = await client.query(
        `INSERT INTO billing_webhook_dedupe (provider, provider_event_id, tenant_id, event_type, processed_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (provider, provider_event_id) DO NOTHING`,
        [input.provider, input.provider_event_id, input.tenant_id, input.event_type, input.nowIso]
      );
      if ((dedupeRes.rowCount ?? 0) === 0) {
        return { duplicate: true, ignoredOutOfOrder: false, subscription: current, invoice: null };
      }

      const targetPlan = input.plan_code
        ? await this.getBillingPlanTx(client, input.plan_code)
        : await this.getBillingPlanTx(client, current.plan_code);

      const computed = computeNextSubscriptionFromWebhook({ current, input, targetPlan });
      if (computed.ignoredOutOfOrder) {
        await client.query(
          `INSERT INTO billing_webhook_inbox (
             provider, provider_event_id, tenant_id, event_type, occurred_at, status, payload_json, error_message, received_at, processed_at
           ) VALUES ($1,$2,$3,$4,$5,'ignored_out_of_order',$6::jsonb,'Event predates last_provider_event_at',$7,$7)
           ON CONFLICT (provider, provider_event_id) DO NOTHING`,
          [
            input.provider,
            input.provider_event_id,
            input.tenant_id,
            input.event_type,
            input.occurred_at,
            canonicalizeJson(input.payload_json ?? {}),
            input.nowIso,
          ]
        );
        return { duplicate: false, ignoredOutOfOrder: true, subscription: current, invoice: null };
      }
      if (computed.conflictError) {
        throw new HandrailError("STATE_CONFLICT", computed.conflictError);
      }

      const next = computed.next;
      await client.query(
        `UPDATE tenant_subscriptions
         SET plan_code = $1, plan_version = $2, billing_interval = $3, currency = $4,
             base_amount_minor = $5, per_seat_amount_minor = $6, max_active_seats = $7,
             monthly_proposal_quota = $8, state = $9, provider = $10,
             provider_subscription_id = $11, grace_until = $12,
             current_period_start = $13, current_period_end = $14,
             disputed = $15, cancel_at_period_end = $16, cancelled_at = $17,
             last_provider_event_at = $18, read_only_enforced = $19, updated_at = $20
         WHERE tenant_id = $21`,
        [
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
          next.disputed,
          next.cancel_at_period_end,
          next.cancelled_at,
          next.last_provider_event_at,
          next.read_only_enforced,
          next.updated_at,
          input.tenant_id,
        ]
      );

      let invoice: BillingInvoiceRow | null = null;
      if (input.invoice) {
        const inv = input.invoice;
        const invRes = await client.query(
          `INSERT INTO billing_invoices (
             id, tenant_id, provider, provider_invoice_id, amount_minor, currency, status, period_start, period_end, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (provider, provider_invoice_id) DO UPDATE SET status = EXCLUDED.status
           RETURNING *`,
          [
            randomUUID(),
            input.tenant_id,
            input.provider,
            inv.provider_invoice_id,
            inv.amount_minor,
            inv.currency.toUpperCase(),
            inv.status,
            inv.period_start,
            inv.period_end,
            input.nowIso,
          ]
        );
        if (invRes.rows[0]) invoice = this.mapBillingInvoiceRow(invRes.rows[0]);
      }

      await client.query(
        `INSERT INTO billing_webhook_inbox (
           provider, provider_event_id, tenant_id, event_type, occurred_at, status, payload_json, received_at, processed_at
         ) VALUES ($1,$2,$3,$4,$5,'processed',$6::jsonb,$7,$7)
         ON CONFLICT (provider, provider_event_id) DO NOTHING`,
        [
          input.provider,
          input.provider_event_id,
          input.tenant_id,
          input.event_type,
          input.occurred_at,
          canonicalizeJson(input.payload_json ?? {}),
          input.nowIso,
        ]
      );

      await client.query(
        `INSERT INTO billing_audit_events (
           id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
           plan_code, plan_version, details_json, occurred_at, recorded_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
        [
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
          input.nowIso,
        ]
      );

      await this.appendAudit(client, {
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
    return this.runInTenantTx(tenantId, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      const current = await this.ensureTenantSubscriptionTx(client, tenantId, defaultPlan, nowIso);
      if (current.state === "grace_period" && current.grace_until && current.grace_until <= nowIso) {
        const updatedRes = await client.query(
          `UPDATE tenant_subscriptions
           SET state = 'suspended', read_only_enforced = true, updated_at = $1
           WHERE tenant_id = $2
           RETURNING *`,
          [nowIso, tenantId]
        );
        await client.query(
          `INSERT INTO billing_audit_events (
             id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
             plan_code, plan_version, details_json, occurred_at, recorded_at
           ) VALUES ($1,$2,'subscription.grace_expired',$3,NULL,'grace_period','suspended',$4,$5,$6::jsonb,$7,$7)`,
          [
            randomUUID(),
            tenantId,
            current.provider,
            current.plan_code,
            current.plan_version,
            canonicalizeJson({ reason: "Grace period expired", target_writes_authorized: false }),
            nowIso,
          ]
        );
        return this.mapSubscriptionRow(updatedRes.rows[0]);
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
    if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
      throw new HandrailError("INVALID_REQUEST", "Quota reservation quantity must be positive");
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      await this.ensureTenantSubscriptionTx(client, params.tenantId, defaultPlan, params.nowIso);

      const sumRes = await client.query<{ committed: string }>(
        `SELECT COALESCE(SUM(
           CASE
             WHEN status = 'reserved' THEN reserved_quantity
             WHEN status = 'settled' THEN settled_quantity
             ELSE 0
           END
         ), 0) AS committed
         FROM quota_reservations
         WHERE tenant_id = $1 AND metric = $2 AND period_key = $3`,
        [params.tenantId, params.metric, params.periodKey]
      );
      const committed = Number(sumRes.rows[0]?.committed ?? 0);
      if (committed + params.quantity > params.limit) {
        return { allowed: false, committed, readOnlyFallback: true };
      }
      const id = randomUUID();
      const ins = await client.query(
        `INSERT INTO quota_reservations (
           id, tenant_id, metric, period_key, reserved_quantity, settled_quantity, status, created_at, settled_at
         ) VALUES ($1,$2,$3,$4,$5,0,'reserved',$6,NULL)
         RETURNING *`,
        [id, params.tenantId, params.metric, params.periodKey, params.quantity, params.nowIso]
      );
      const r = ins.rows[0];
      return {
        allowed: true,
        committed: committed + params.quantity,
        readOnlyFallback: false,
        reservation: {
          id: String(r.id),
          tenant_id: String(r.tenant_id),
          metric: String(r.metric),
          period_key: String(r.period_key),
          reserved_quantity: Number(r.reserved_quantity),
          settled_quantity: Number(r.settled_quantity),
          status: r.status as DurableQuotaReservationRow["status"],
          created_at: toPgIso(r.created_at),
          settled_at: r.settled_at ? toPgIso(r.settled_at) : null,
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
    if (!Number.isFinite(params.actualQuantity) || params.actualQuantity < 0) {
      throw new HandrailError("INVALID_REQUEST", "Settled quantity must be non-negative");
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM quota_reservations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.reservationId]
      );
      const r = existing.rows[0];
      if (!r) throw new HandrailError("NOT_FOUND", "Quota reservation not found");
      if (String(r.status) !== "reserved") {
        throw new HandrailError("STATE_CONFLICT", `Reservation is already '${String(r.status)}'`);
      }
      if (params.actualQuantity > Number(r.reserved_quantity)) {
        throw new HandrailError("INVALID_REQUEST", "Settled quantity cannot exceed reserved quantity");
      }
      const updated = await client.query(
        `UPDATE quota_reservations
         SET status = 'settled', settled_quantity = $1, settled_at = $2
         WHERE tenant_id = $3 AND id = $4
         RETURNING *`,
        [params.actualQuantity, params.nowIso, params.tenantId, params.reservationId]
      );
      const u = updated.rows[0];
      return {
        id: String(u.id),
        tenant_id: String(u.tenant_id),
        metric: String(u.metric),
        period_key: String(u.period_key),
        reserved_quantity: Number(u.reserved_quantity),
        settled_quantity: Number(u.settled_quantity),
        status: u.status as DurableQuotaReservationRow["status"],
        created_at: toPgIso(u.created_at),
        settled_at: u.settled_at ? toPgIso(u.settled_at) : null,
      };
    });
  }

  async releaseDurableQuota(params: {
    tenantId: string;
    reservationId: string;
    nowIso: string;
  }): Promise<DurableQuotaReservationRow> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const updated = await client.query(
        `UPDATE quota_reservations
         SET status = 'released', settled_quantity = 0, settled_at = $1
         WHERE tenant_id = $2 AND id = $3 AND status = 'reserved'
         RETURNING *`,
        [params.nowIso, params.tenantId, params.reservationId]
      );
      if (!updated.rows[0]) {
        throw new HandrailError("STATE_CONFLICT", "Reservation not found or already finalized");
      }
      const u = updated.rows[0];
      return {
        id: String(u.id),
        tenant_id: String(u.tenant_id),
        metric: String(u.metric),
        period_key: String(u.period_key),
        reserved_quantity: Number(u.reserved_quantity),
        settled_quantity: Number(u.settled_quantity),
        status: u.status as DurableQuotaReservationRow["status"],
        created_at: toPgIso(u.created_at),
        settled_at: u.settled_at ? toPgIso(u.settled_at) : null,
      };
    });
  }

  async getCommittedDurableQuota(tenantId: string, metric: string, periodKey: string): Promise<number> {
    return this.runInTenantTx(tenantId, async (client) => {
      const sumRes = await client.query<{ committed: string }>(
        `SELECT COALESCE(SUM(
           CASE
             WHEN status = 'reserved' THEN reserved_quantity
             WHEN status = 'settled' THEN settled_quantity
             ELSE 0
           END
         ), 0) AS committed
         FROM quota_reservations
         WHERE tenant_id = $1 AND metric = $2 AND period_key = $3`,
        [tenantId, metric, periodKey]
      );
      return Number(sumRes.rows[0]?.committed ?? 0);
    });
  }

  async listBillingInvoices(tenantId: string, limit = 50): Promise<BillingInvoiceRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM billing_invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantId, limit]
      );
      return res.rows.map((r) => this.mapBillingInvoiceRow(r));
    });
  }

  async listBillingAuditEvents(tenantId: string, limit = 100): Promise<BillingAuditEventRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM billing_audit_events WHERE tenant_id = $1 ORDER BY recorded_at DESC LIMIT $2`,
        [tenantId, limit]
      );
      return res.rows.map((r) => this.mapBillingAuditRow(r));
    });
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      const current = await this.ensureTenantSubscriptionTx(client, params.tenantId, defaultPlan, params.nowIso);
      // Do NOT activate entitlements or upgrade quotas on checkout creation; wait for verified webhook or reconciliation.
      const res = await client.query(
        `UPDATE tenant_subscriptions
         SET provider = $1, provider_subscription_id = $2, updated_at = $3
         WHERE tenant_id = $4
         RETURNING *`,
        [params.provider, params.providerSubscriptionId, params.nowIso, params.tenantId]
      );
      await client.query(
        `INSERT INTO billing_audit_events (
           id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
           plan_code, plan_version, details_json, occurred_at, recorded_at
         ) VALUES ($1,$2,'checkout.initiated',$3,$4,$5,$5,$6,$7,$8::jsonb,$9,$9)`,
        [
          randomUUID(),
          params.tenantId,
          params.provider,
          params.providerSubscriptionId,
          current.state,
          params.planCode,
          params.planVersion,
          canonicalizeJson({
            currency: params.currency,
            actor_id: params.actorId,
            target_writes_authorized: false,
          }),
          params.nowIso,
        ]
      );
      await this.appendAudit(client, {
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
      return this.mapSubscriptionRow(res.rows[0]);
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      const current = await this.ensureTenantSubscriptionTx(client, params.tenantId, defaultPlan, params.nowIso);
      const targetPlan = params.planCode
        ? await this.getBillingPlanTx(client, params.planCode)
        : await this.getBillingPlanTx(client, current.plan_code);
      const effectiveState = current.disputed || current.state === "cancelled" ? current.state : params.providerState;
      const readOnly = effectiveState === "suspended" || effectiveState === "cancelled";

      const hasBackoffCols = await client
        .query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'tenant_subscriptions' AND column_name = 'reconcile_next_attempt_at'`
        )
        .then((r) => Number(r.rows[0]?.cnt ?? 0) > 0)
        .catch(() => false);

      const res = hasBackoffCols
        ? await client.query(
            `UPDATE tenant_subscriptions
             SET state = $1, plan_code = $2, plan_version = $3, max_active_seats = $4,
                 monthly_proposal_quota = $5, read_only_enforced = $6,
                 current_period_start = COALESCE($7, current_period_start),
                 current_period_end = COALESCE($8, current_period_end),
                 cancel_at_period_end = COALESCE($9, cancel_at_period_end),
                 last_reconciled_at = $10, reconciliation_status = $11,
                 reconcile_next_attempt_at = NULL, reconcile_failures = 0, updated_at = $10
             WHERE tenant_id = $12
             RETURNING *`,
            [
              effectiveState,
              targetPlan.plan_code,
              targetPlan.plan_version,
              targetPlan.max_active_seats,
              targetPlan.monthly_proposal_quota,
              readOnly,
              params.currentPeriodStart ?? null,
              params.currentPeriodEnd ?? null,
              params.cancelAtPeriodEnd ?? null,
              params.nowIso,
              params.status,
              params.tenantId,
            ]
          )
        : await client.query(
            `UPDATE tenant_subscriptions
             SET state = $1, plan_code = $2, plan_version = $3, max_active_seats = $4,
                 monthly_proposal_quota = $5, read_only_enforced = $6,
                 current_period_start = COALESCE($7, current_period_start),
                 current_period_end = COALESCE($8, current_period_end),
                 cancel_at_period_end = COALESCE($9, cancel_at_period_end),
                 last_reconciled_at = $10, reconciliation_status = $11, updated_at = $10
             WHERE tenant_id = $12
             RETURNING *`,
            [
              effectiveState,
              targetPlan.plan_code,
              targetPlan.plan_version,
              targetPlan.max_active_seats,
              targetPlan.monthly_proposal_quota,
              readOnly,
              params.currentPeriodStart ?? null,
              params.currentPeriodEnd ?? null,
              params.cancelAtPeriodEnd ?? null,
              params.nowIso,
              params.status,
              params.tenantId,
            ]
          );
      await client.query(
        `INSERT INTO billing_audit_events (
           id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
           plan_code, plan_version, details_json, occurred_at, recorded_at
         ) VALUES ($1,$2,'subscription.reconciled',$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$10)`,
        [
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
        ]
      );
      return this.mapSubscriptionRow(res.rows[0]);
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      const current = await this.ensureTenantSubscriptionTx(client, params.tenantId, defaultPlan, params.nowIso);
      const hasBackoffCols = await client
        .query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'tenant_subscriptions' AND column_name = 'reconcile_next_attempt_at'`
        )
        .then((r) => Number(r.rows[0]?.cnt ?? 0) > 0)
        .catch(() => false);
      const res = hasBackoffCols
        ? await client.query(
            `UPDATE tenant_subscriptions
             SET reconciliation_status = 'provider_error',
                 reconcile_next_attempt_at = $1,
                 reconcile_failures = reconcile_failures + 1,
                 updated_at = $2
             WHERE tenant_id = $3
             RETURNING *`,
            [params.nextAttemptAtIso, params.nowIso, params.tenantId]
          )
        : await client.query(
            `UPDATE tenant_subscriptions
             SET reconciliation_status = 'provider_error', updated_at = $1
             WHERE tenant_id = $2
             RETURNING *`,
            [params.nowIso, params.tenantId]
          );
      await client.query(
        `INSERT INTO billing_audit_events (
           id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
           plan_code, plan_version, details_json, occurred_at, recorded_at
         ) VALUES ($1,$2,'subscription.reconciliation_failed',$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$10)`,
        [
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
        ]
      );
      return this.mapSubscriptionRow(res.rows[0]);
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
    return this.runInTenantTx(params.tenantId, async (client) => {
      const defaultPlan = await this.getBillingPlanTx(client, "shadow_pilot_v1");
      const current = await this.ensureTenantSubscriptionTx(client, params.tenantId, defaultPlan, params.nowIso);
      const nextState = params.cancelAtPeriodEnd ? current.state : "cancelled";
      const readOnly = nextState === "cancelled" || current.read_only_enforced;
      const cancelledAt = params.cancelAtPeriodEnd ? current.cancelled_at : params.nowIso;

      const res = await client.query(
        `UPDATE tenant_subscriptions
         SET state = $1, read_only_enforced = $2, cancel_at_period_end = $3, cancelled_at = $4, updated_at = $5
         WHERE tenant_id = $6
         RETURNING *`,
        [nextState, readOnly, params.cancelAtPeriodEnd, cancelledAt, params.nowIso, params.tenantId]
      );
      await client.query(
        `INSERT INTO billing_audit_events (
           id, tenant_id, event_type, provider, provider_event_id, from_state, to_state,
           plan_code, plan_version, details_json, occurred_at, recorded_at
         ) VALUES ($1,$2,'subscription.cancellation_requested',$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$10)`,
        [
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
        ]
      );
      await this.appendAudit(client, {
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
      return this.mapSubscriptionRow(res.rows[0]);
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
      next_attempt_at: toPgIso(r.next_attempt_at),
      last_error: r.last_error ? String(r.last_error) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
      dispatched_at: r.dispatched_at ? toPgIso(r.dispatched_at) : null,
      acknowledged_at: r.acknowledged_at ? toPgIso(r.acknowledged_at) : null,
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
      anchored: Boolean(r.anchored),
      leaf_opening: parseJsonField<CheckpointLeafOpeningV1>(r.leaf_opening_json),
      signed_tree_head: r.sth_json ? parseJsonField<SignedTreeHeadV1>(r.sth_json) : null,
      inclusion_proof: r.inclusion_proof_json
        ? parseJsonField<MerkleInclusionProofV1>(r.inclusion_proof_json)
        : null,
      consistency_proof: r.consistency_proof_json
        ? parseJsonField<MerkleConsistencyProofV1>(r.consistency_proof_json)
        : null,
      archive_record: r.archive_record_json
        ? parseJsonField<CheckpointArchiveRecordV1>(r.archive_record_json)
        : null,
      witness_receipt: r.witness_receipt_json
        ? parseJsonField<WitnessReceiptV1>(r.witness_receipt_json)
        : null,
      failure_reason: r.failure_reason ? String(r.failure_reason) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
      anchored_at: r.anchored_at ? toPgIso(r.anchored_at) : null,
    };
  }

  async listPendingCheckpointOutbox(
    tenantId: string,
    nowIso: string,
    limit = 200
  ): Promise<CheckpointOutboxRow[]> {
    if (!(await this.hasCheckpointOutboxSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM checkpoint_outbox
         WHERE tenant_id = $1
           AND status IN ('PENDING', 'DISPATCHED', 'DEGRADED_UNWITNESSED')
           AND next_attempt_at <= $2
         ORDER BY aggregate_id ASC, sequence ASC
         LIMIT $3`,
        [tenantId, nowIso, limit]
      );
      return res.rows.map((r) => this.mapCheckpointOutboxRow(r));
    });
  }

  async getCheckpointOutboxById(
    tenantId: string,
    checkpointId: string
  ): Promise<CheckpointOutboxRow | null> {
    if (!(await this.hasCheckpointOutboxSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM checkpoint_outbox WHERE tenant_id = $1 AND id = $2`,
        [tenantId, checkpointId]
      );
      return res.rows[0] ? this.mapCheckpointOutboxRow(res.rows[0]) : null;
    });
  }

  async claimCoalescedCheckpointBatch(params: {
    tenantId: string;
    nowIso: string;
    leaseDurationMs: number;
    limit?: number;
  }): Promise<CoalescedCheckpointBatchItem[]> {
    if (!(await this.hasCheckpointOutboxSchema())) return [];
    return this.runInTenantTx(params.tenantId, async (client) => {
      const limit = params.limit ?? 200;
      const res = await client.query(
        `SELECT * FROM checkpoint_outbox
         WHERE tenant_id = $1
           AND status IN ('PENDING', 'DISPATCHED', 'DEGRADED_UNWITNESSED')
           AND next_attempt_at <= $2
         ORDER BY aggregate_id ASC, sequence ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED`,
        [params.tenantId, params.nowIso, limit]
      );
      const rows = res.rows.map((r) => this.mapCheckpointOutboxRow(r));
      if (rows.length === 0) return [];

      let retentionDays: number = MIN_CONTRACTUAL_RETENTION_DAYS;
      const planRes = await client
        .query<{ evidence_retention_days: number }>(
          `SELECT bp.evidence_retention_days
           FROM tenant_subscriptions ts
           JOIN billing_plans bp ON bp.plan_code = ts.plan_code AND bp.plan_version = ts.plan_version
           WHERE ts.tenant_id = $1`,
          [params.tenantId]
        )
        .catch(() => ({ rows: [] as Array<{ evidence_retention_days: number }> }));
      if (planRes.rows[0]?.evidence_retention_days) {
        retentionDays = Math.max(Number(planRes.rows[0].evidence_retention_days), MIN_CONTRACTUAL_RETENTION_DAYS);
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
        await client.query(
          `UPDATE checkpoint_outbox
           SET status = 'DISPATCHED',
               coalesced_into_id = $1,
               attempts = attempts + 1,
               next_attempt_at = $2,
               dispatched_at = $3,
               updated_at = $3
           WHERE tenant_id = $4 AND id = ANY($5::uuid[])`,
          [head.id, leaseUntil, params.nowIso, params.tenantId, coveredOutboxIds]
        );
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
    if (!(await this.hasCheckpointOutboxSchema()) || params.outboxIds.length === 0) return;
    await this.runInTenantTx(params.tenantId, async (client) => {
      const targetStatus = params.freeze ? "FAILED" : "PENDING";
      await client.query(
        `UPDATE checkpoint_outbox
         SET status = CASE WHEN status IN ('ACKNOWLEDGED', 'FAILED') THEN status ELSE $1 END,
             last_error = $2,
             next_attempt_at = $3,
             updated_at = $4
         WHERE tenant_id = $5 AND id = ANY($6::uuid[])`,
        [targetStatus, params.error, params.nextAttemptAt, params.nowIso, params.tenantId, params.outboxIds]
      );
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
    if (!(await this.hasCheckpointOutboxSchema())) {
      throw new HandrailError(
        "INTERNAL_ERROR",
        "Checkpoint outbox tables require migration 011_checkpoint_outbox_and_anchors.sql",
        500
      );
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const r = params.result;
      const fullyAnchored =
        r.state === "ANCHORED" &&
        r.anchored === true &&
        r.signedTreeHead !== null &&
        r.inclusionProof !== null &&
        r.archiveRecord !== null &&
        r.witnessReceipt !== null;
      const anchorId = randomUUID();
      const anchoredAt = fullyAnchored ? params.nowIso : null;

      const upsertRes = await client.query(
        `INSERT INTO checkpoint_anchors (
          id, tenant_id, aggregate_id, covered_from_sequence, covered_to_sequence,
          checkpoint_id, batch_id, log_id, leaf_index, leaf_hash, tree_size, root_hash,
          state, anchored, leaf_opening_json, sth_json, inclusion_proof_json,
          consistency_proof_json, archive_record_json, witness_receipt_json,
          failure_reason, created_at, updated_at, anchored_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21,$22,$22,$23
        )
        ON CONFLICT (tenant_id, checkpoint_id) DO UPDATE SET
          batch_id = EXCLUDED.batch_id,
          log_id = EXCLUDED.log_id,
          leaf_index = EXCLUDED.leaf_index,
          leaf_hash = EXCLUDED.leaf_hash,
          tree_size = EXCLUDED.tree_size,
          root_hash = EXCLUDED.root_hash,
          state = EXCLUDED.state,
          anchored = EXCLUDED.anchored,
          leaf_opening_json = EXCLUDED.leaf_opening_json,
          sth_json = EXCLUDED.sth_json,
          inclusion_proof_json = EXCLUDED.inclusion_proof_json,
          consistency_proof_json = EXCLUDED.consistency_proof_json,
          archive_record_json = EXCLUDED.archive_record_json,
          witness_receipt_json = EXCLUDED.witness_receipt_json,
          failure_reason = EXCLUDED.failure_reason,
          updated_at = EXCLUDED.updated_at,
          anchored_at = COALESCE(checkpoint_anchors.anchored_at, EXCLUDED.anchored_at)
        RETURNING *`,
        [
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
          fullyAnchored,
          canonicalizeJson(params.opening),
          r.signedTreeHead ? canonicalizeJson(r.signedTreeHead) : null,
          r.inclusionProof ? canonicalizeJson(r.inclusionProof) : null,
          r.consistencyProof ? canonicalizeJson(r.consistencyProof) : null,
          r.archiveRecord ? canonicalizeJson(r.archiveRecord) : null,
          r.witnessReceipt ? canonicalizeJson(r.witnessReceipt) : null,
          r.failureReason,
          params.nowIso,
          anchoredAt,
        ]
      );

      const nextStatus: CheckpointOutboxStatus = fullyAnchored
        ? "ACKNOWLEDGED"
        : r.state === "WITNESS_PENDING"
          ? "DEGRADED_UNWITNESSED"
          : r.state === "FORK_DETECTED"
            ? "FAILED"
            : "PENDING";
      const nextAttemptAt = params.retryAtIso ?? params.nowIso;

      await client.query(
        `UPDATE checkpoint_outbox
         SET status = $1,
             coalesced_into_id = $2,
             last_error = $3,
             next_attempt_at = $4,
             updated_at = $5,
             acknowledged_at = CASE WHEN $1 = 'ACKNOWLEDGED' THEN COALESCE(acknowledged_at, $5) ELSE acknowledged_at END
         WHERE tenant_id = $6 AND id = ANY($7::uuid[])`,
        [
          nextStatus,
          params.headOutboxId,
          fullyAnchored ? null : r.failureReason,
          nextAttemptAt,
          params.nowIso,
          params.tenantId,
          params.coveredOutboxIds,
        ]
      );

      return this.mapCheckpointAnchorRow(upsertRes.rows[0]);
    });
  }

  async listCheckpointAnchors(tenantId: string, aggregateId?: string): Promise<CheckpointAnchorRow[]> {
    if (!(await this.hasCheckpointOutboxSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = aggregateId
        ? await client.query(
            `SELECT * FROM checkpoint_anchors
             WHERE tenant_id = $1 AND aggregate_id = $2
             ORDER BY covered_to_sequence DESC`,
            [tenantId, aggregateId]
          )
        : await client.query(
            `SELECT * FROM checkpoint_anchors
             WHERE tenant_id = $1
             ORDER BY updated_at DESC`,
            [tenantId]
          );
      return res.rows.map((r) => this.mapCheckpointAnchorRow(r));
    });
  }

  async listCheckpointAnchorsForAggregates(tenantId: string, aggregateIds: string[]): Promise<CheckpointAnchorRow[]> {
    if (!(await this.hasCheckpointOutboxSchema()) || aggregateIds.length === 0) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM checkpoint_anchors
         WHERE tenant_id = $1 AND aggregate_id = ANY($2::uuid[])
         ORDER BY aggregate_id ASC, covered_to_sequence DESC`,
        [tenantId, aggregateIds]
      );
      return res.rows.map((r) => this.mapCheckpointAnchorRow(r));
    });
  }

  async listCheckpointOutboxForAggregates(tenantId: string, aggregateIds: string[]): Promise<CheckpointOutboxRow[]> {
    if (!(await this.hasCheckpointOutboxSchema()) || aggregateIds.length === 0) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM checkpoint_outbox
         WHERE tenant_id = $1 AND aggregate_id = ANY($2::uuid[])
         ORDER BY aggregate_id ASC, sequence ASC`,
        [tenantId, aggregateIds]
      );
      return res.rows.map((r) => this.mapCheckpointOutboxRow(r));
    });
  }

  async getMaxAnchoredTreeSize(tenantId: string): Promise<number | null> {
    if (!(await this.hasCheckpointOutboxSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ max_tree_size: string | null }>(
        `SELECT MAX(tree_size)::text AS max_tree_size
         FROM checkpoint_anchors
         WHERE tenant_id = $1 AND anchored = true`,
        [tenantId]
      );
      const raw = res.rows[0]?.max_tree_size;
      return raw !== null && raw !== undefined ? Number(raw) : null;
    });
  }

  private mapIntegrationRow(r: Record<string, unknown>): TenantIntegrationRow {
    const rawCaps = parseJsonField<Partial<IntegrationCapabilities>>(r.capabilities_json);
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      connector_id: String(r.connector_id) as IntegrationConnectorId,
      category: String(r.category) as IntegrationCategory,
      display_name: String(r.display_name),
      version: String(r.version),
      auth_type: String(r.auth_type) as IntegrationAuthType,
      scopes: parseJsonField<string[]>(r.scopes_json),
      supported_operations: parseJsonField<string[]>(r.supported_operations_json),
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
      last_health_check_at: r.last_health_check_at ? toPgIso(r.last_health_check_at) : null,
      last_health_detail: r.last_health_detail ? String(r.last_health_detail) : null,
      disconnected_at: r.disconnected_at ? toPgIso(r.disconnected_at) : null,
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
    };
  }

  async listIntegrations(tenantId: string, environmentId?: string): Promise<TenantIntegrationRow[]> {
    if (!(await this.hasIntegrationsSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = environmentId
        ? await client.query(
            `SELECT * FROM tenant_integrations
             WHERE tenant_id = $1 AND environment_id = $2
             ORDER BY created_at DESC`,
            [tenantId, environmentId]
          )
        : await client.query(
            `SELECT * FROM tenant_integrations
             WHERE tenant_id = $1
             ORDER BY created_at DESC`,
            [tenantId]
          );
      return res.rows.map((r) => this.mapIntegrationRow(r));
    });
  }

  async getIntegrationById(tenantId: string, integrationId: string): Promise<TenantIntegrationRow | null> {
    if (!(await this.hasIntegrationsSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM tenant_integrations WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [tenantId, integrationId]
      );
      return res.rows[0] ? this.mapIntegrationRow(res.rows[0]) : null;
    });
  }

  async createIntegrationAtomic(params: {
    integration: TenantIntegrationRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<TenantIntegrationRow> {
    if (!(await this.hasIntegrationsSchema())) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Integration registry schema is unavailable");
    }
    const i = params.integration;
    return this.runInTenantTx(i.tenant_id, async (client) => {
      const res = await client.query(
        `INSERT INTO tenant_integrations (
           id, tenant_id, environment_id, connector_id, category, display_name, version, auth_type,
           scopes_json, supported_operations_json, capabilities_json, secret_ref,
           data_classification, region_handling, health_status,
           last_health_check_at, last_health_detail, disconnected_at,
           created_by_user_id, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13,$14,'unverified',NULL,NULL,NULL,$15,$16,$17)
         RETURNING *`,
        [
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
          i.updated_at,
        ]
      );

      await this.appendAudit(client, {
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

      return this.mapIntegrationRow(res.rows[0]);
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
    if (!(await this.hasIntegrationsSchema())) return null;
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM tenant_integrations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.integrationId]
      );
      if (!existing.rows[0]) return null;
      const prev = this.mapIntegrationRow(existing.rows[0]);

      const updated = await client.query(
        `UPDATE tenant_integrations
         SET health_status = $1, last_health_check_at = $2, last_health_detail = $3, updated_at = $2
         WHERE tenant_id = $4 AND id = $5
         RETURNING *`,
        [params.healthStatus, params.checkedAtIso, params.detail, params.tenantId, params.integrationId]
      );

      await this.appendAudit(client, {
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

      return this.mapIntegrationRow(updated.rows[0]);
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
    if (!(await this.hasIntegrationsSchema())) return null;
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM tenant_integrations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.integrationId]
      );
      if (!existing.rows[0]) return null;
      const prev = this.mapIntegrationRow(existing.rows[0]);
      if (prev.disconnected_at) return prev;

      const updated = await client.query(
        `UPDATE tenant_integrations
         SET health_status = 'disconnected',
             disconnected_at = $1,
             last_health_detail = $2,
             updated_at = $1
         WHERE tenant_id = $3 AND id = $4
         RETURNING *`,
        [params.nowIso, `Disconnected: ${params.reason}`, params.tenantId, params.integrationId]
      );

      await this.appendAudit(client, {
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

      return this.mapIntegrationRow(updated.rows[0]);
    });
  }

  // ---------------------------------------------------------------------------
  // Deterministic Alerts & Auditable Incidents (Slice 6 — PostgreSQL 16 FORCE RLS)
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
      enabled: Boolean(r.enabled),
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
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
      first_triggered_at: toPgIso(r.first_triggered_at),
      last_triggered_at: toPgIso(r.last_triggered_at),
      acknowledged_by: r.acknowledged_by ? String(r.acknowledged_by) : null,
      acknowledged_at: r.acknowledged_at ? toPgIso(r.acknowledged_at) : null,
      silenced_until: r.silenced_until ? toPgIso(r.silenced_until) : null,
      resolved_at: r.resolved_at ? toPgIso(r.resolved_at) : null,
      linked_proposal_id: r.linked_proposal_id ? String(r.linked_proposal_id) : null,
      linked_incident_id: r.linked_incident_id ? String(r.linked_incident_id) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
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
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
      resolved_at: r.resolved_at ? toPgIso(r.resolved_at) : null,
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
      created_at: toPgIso(r.created_at),
    };
  }

  async listAlertRules(tenantId: string, environmentId?: string): Promise<AlertRuleRow[]> {
    if (!(await this.hasAlertsSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = environmentId
        ? await client.query(
            `SELECT * FROM alert_rules
             WHERE tenant_id = $1 AND (environment_id = $2 OR environment_id IS NULL)
             ORDER BY created_at DESC`,
            [tenantId, environmentId]
          )
        : await client.query(`SELECT * FROM alert_rules WHERE tenant_id = $1 ORDER BY created_at DESC`, [tenantId]);
      return res.rows.map((r) => this.mapAlertRuleRow(r));
    });
  }

  async getAlertRuleById(tenantId: string, ruleId: string): Promise<AlertRuleRow | null> {
    if (!(await this.hasAlertsSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM alert_rules WHERE tenant_id = $1 AND id = $2 LIMIT 1`, [
        tenantId,
        ruleId,
      ]);
      return res.rows[0] ? this.mapAlertRuleRow(res.rows[0]) : null;
    });
  }

  async createAlertRuleAtomic(params: {
    rule: AlertRuleRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<AlertRuleRow> {
    if (!(await this.hasAlertsSchema())) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert rules schema is unavailable");
    }
    const r = params.rule;
    return this.runInTenantTx(r.tenant_id, async (client) => {
      const res = await client.query(
        `INSERT INTO alert_rules (
           id, tenant_id, environment_id, name, rule_type, severity, threshold, window_minutes,
           routing_channel, enabled, created_by_user_id, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
          r.id,
          r.tenant_id,
          r.environment_id,
          r.name,
          r.rule_type,
          r.severity,
          r.threshold,
          r.window_minutes,
          r.routing_channel,
          r.enabled,
          r.created_by_user_id,
          r.created_at,
          r.updated_at,
        ]
      );
      await this.appendAudit(client, {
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
      return this.mapAlertRuleRow(res.rows[0]);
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
    if (!(await this.hasAlertsSchema())) return null;
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(`SELECT * FROM alert_rules WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        params.tenantId,
        params.ruleId,
      ]);
      if (!existing.rows[0]) return null;
      const prev = this.mapAlertRuleRow(existing.rows[0]);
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
      const updated = await client.query(
        `UPDATE alert_rules
         SET name = $1, severity = $2, threshold = $3, window_minutes = $4, routing_channel = $5, enabled = $6, updated_at = $7
         WHERE tenant_id = $8 AND id = $9 RETURNING *`,
        [
          next.name,
          next.severity,
          next.threshold,
          next.window_minutes,
          next.routing_channel,
          next.enabled,
          params.nowIso,
          params.tenantId,
          params.ruleId,
        ]
      );
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "alert_rule.updated",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { rule_id: prev.id, name: next.name, enabled: next.enabled, severity: next.severity },
        occurred_at: params.nowIso,
      });
      return this.mapAlertRuleRow(updated.rows[0]);
    });
  }

  async listAlertInstances(tenantId: string, environmentId?: string): Promise<AlertInstanceRow[]> {
    if (!(await this.hasAlertsSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = environmentId
        ? await client.query(
            `SELECT * FROM alert_instances
             WHERE tenant_id = $1 AND (environment_id = $2 OR environment_id IS NULL)
             ORDER BY last_triggered_at DESC`,
            [tenantId, environmentId]
          )
        : await client.query(`SELECT * FROM alert_instances WHERE tenant_id = $1 ORDER BY last_triggered_at DESC`, [
            tenantId,
          ]);
      return res.rows.map((r) => this.mapAlertInstanceRow(r));
    });
  }

  async getAlertInstanceById(tenantId: string, alertId: string): Promise<AlertInstanceRow | null> {
    if (!(await this.hasAlertsSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM alert_instances WHERE tenant_id = $1 AND id = $2 LIMIT 1`, [
        tenantId,
        alertId,
      ]);
      return res.rows[0] ? this.mapAlertInstanceRow(res.rows[0]) : null;
    });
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
    if (!(await this.hasAlertsSchema())) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert instances schema is unavailable");
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM alert_instances WHERE tenant_id = $1 AND dedupe_key = $2 FOR UPDATE`,
        [params.tenantId, params.dedupeKey]
      );
      if (!existing.rows[0]) {
        const id = randomUUID();
        const ins = await client.query(
          `INSERT INTO alert_instances (
             id, tenant_id, environment_id, rule_id, dedupe_key, title, summary, severity, status,
             firing_count, first_triggered_at, last_triggered_at, acknowledged_by, acknowledged_at,
             silenced_until, resolved_at, linked_proposal_id, linked_incident_id, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'firing',1,$9,$9,NULL,NULL,NULL,NULL,$10,NULL,$9,$9) RETURNING *`,
          [
            id,
            params.tenantId,
            params.environmentId,
            params.ruleId,
            params.dedupeKey,
            params.title,
            params.summary,
            params.severity,
            params.nowIso,
            params.linkedProposalId,
          ]
        );
        await this.appendAudit(client, {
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
        return { alert: this.mapAlertInstanceRow(ins.rows[0]), created: true };
      }

      const prev = this.mapAlertInstanceRow(existing.rows[0]);
      const silenceActive =
        prev.status === "silenced" && prev.silenced_until !== null && prev.silenced_until > params.nowIso;
      const nextStatus: AlertInstanceStatus = silenceActive
        ? "silenced"
        : prev.status === "acknowledged"
          ? "acknowledged"
          : "firing";
      const nextResolvedAt = nextStatus === "firing" ? null : prev.resolved_at;
      const nextFirstTriggered = prev.status === "resolved" ? params.nowIso : prev.first_triggered_at;

      const upd = await client.query(
        `UPDATE alert_instances
         SET title = $1, summary = $2, severity = $3, status = $4, firing_count = firing_count + 1,
             first_triggered_at = $5, last_triggered_at = $6, resolved_at = $7,
             linked_proposal_id = COALESCE($8, linked_proposal_id), updated_at = $6
         WHERE tenant_id = $9 AND id = $10 RETURNING *`,
        [
          params.title,
          params.summary,
          params.severity,
          nextStatus,
          nextFirstTriggered,
          params.nowIso,
          nextResolvedAt,
          params.linkedProposalId,
          params.tenantId,
          prev.id,
        ]
      );
      return { alert: this.mapAlertInstanceRow(upd.rows[0]), created: false };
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
    if (!(await this.hasAlertsSchema())) return null;
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM alert_instances WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.alertId]
      );
      if (!existing.rows[0]) return null;
      const prev = this.mapAlertInstanceRow(existing.rows[0]);

      const updated =
        params.action === "ack"
          ? await client.query(
              `UPDATE alert_instances
               SET status = 'acknowledged', acknowledged_by = $1, acknowledged_at = $2, updated_at = $2
               WHERE tenant_id = $3 AND id = $4 RETURNING *`,
              [params.actorId, params.nowIso, params.tenantId, prev.id]
            )
          : params.action === "silence"
            ? await client.query(
                `UPDATE alert_instances
                 SET status = 'silenced', silenced_until = $1, updated_at = $2
                 WHERE tenant_id = $3 AND id = $4 RETURNING *`,
                [params.silencedUntilIso ?? params.nowIso, params.nowIso, params.tenantId, prev.id]
              )
            : await client.query(
                `UPDATE alert_instances
                 SET status = 'resolved', resolved_at = $1, silenced_until = NULL, updated_at = $1
                 WHERE tenant_id = $2 AND id = $3 RETURNING *`,
                [params.nowIso, params.tenantId, prev.id]
              );

      const eventType =
        params.action === "ack"
          ? "alert.acknowledged"
          : params.action === "silence"
            ? "alert.silenced"
            : "alert.resolved";
      await this.appendAudit(client, {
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

      return this.mapAlertInstanceRow(updated.rows[0]);
    });
  }

  async listIncidents(tenantId: string, environmentId?: string): Promise<IncidentRow[]> {
    if (!(await this.hasAlertsSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = environmentId
        ? await client.query(
            `SELECT * FROM incidents
             WHERE tenant_id = $1 AND (environment_id = $2 OR environment_id IS NULL)
             ORDER BY created_at DESC`,
            [tenantId, environmentId]
          )
        : await client.query(`SELECT * FROM incidents WHERE tenant_id = $1 ORDER BY created_at DESC`, [tenantId]);
      return res.rows.map((r) => this.mapIncidentRow(r));
    });
  }

  async getIncidentById(tenantId: string, incidentId: string): Promise<IncidentRow | null> {
    if (!(await this.hasAlertsSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM incidents WHERE tenant_id = $1 AND id = $2 LIMIT 1`, [
        tenantId,
        incidentId,
      ]);
      return res.rows[0] ? this.mapIncidentRow(res.rows[0]) : null;
    });
  }

  async listIncidentNotes(tenantId: string, incidentId: string): Promise<IncidentTimelineNoteRow[]> {
    if (!(await this.hasAlertsSchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM incident_timeline_notes
         WHERE tenant_id = $1 AND incident_id = $2
         ORDER BY created_at ASC`,
        [tenantId, incidentId]
      );
      return res.rows.map((r) => this.mapIncidentNoteRow(r));
    });
  }

  async createIncidentAtomic(params: {
    incident: IncidentRow;
    initialNote: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<IncidentRow> {
    if (!(await this.hasAlertsSchema())) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Incidents schema is unavailable");
    }
    const inc = params.incident;
    const note = params.initialNote;
    return this.runInTenantTx(inc.tenant_id, async (client) => {
      const res = await client.query(
        `INSERT INTO incidents (
           id, tenant_id, environment_id, title, summary, severity, status, owner_user_id,
           linked_alert_id, linked_proposal_id, resolution_summary, created_by_user_id,
           created_at, updated_at, resolved_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [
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
          inc.resolved_at,
        ]
      );
      await client.query(
        `INSERT INTO incident_timeline_notes (id, tenant_id, incident_id, actor_id, actor_role, kind, body, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [note.id, note.tenant_id, note.incident_id, note.actor_id, note.actor_role, note.kind, note.body, note.created_at]
      );
      if (inc.linked_alert_id) {
        await client.query(
          `UPDATE alert_instances SET linked_incident_id = $1, updated_at = $2 WHERE tenant_id = $3 AND id = $4`,
          [inc.id, params.nowIso, inc.tenant_id, inc.linked_alert_id]
        );
      }
      await this.appendAudit(client, {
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
      return this.mapIncidentRow(res.rows[0]);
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
    if (!(await this.hasAlertsSchema())) return null;
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(`SELECT * FROM incidents WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        params.tenantId,
        params.incidentId,
      ]);
      if (!existing.rows[0]) return null;
      const prev = this.mapIncidentRow(existing.rows[0]);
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
      const nextResolvedAt = nextStatus === "resolved" ? prev.resolved_at ?? params.nowIso : null;

      const updated = await client.query(
        `UPDATE incidents
         SET status = $1, severity = $2, owner_user_id = $3, resolution_summary = $4, updated_at = $5, resolved_at = $6
         WHERE tenant_id = $7 AND id = $8 RETURNING *`,
        [
          nextStatus,
          nextSeverity,
          nextOwner,
          nextResSummary,
          params.nowIso,
          nextResolvedAt,
          params.tenantId,
          prev.id,
        ]
      );
      const n = params.note;
      await client.query(
        `INSERT INTO incident_timeline_notes (id, tenant_id, incident_id, actor_id, actor_role, kind, body, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [n.id, n.tenant_id, n.incident_id, n.actor_id, n.actor_role, n.kind, n.body, n.created_at]
      );
      await this.appendAudit(client, {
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
      return this.mapIncidentRow(updated.rows[0]);
    });
  }

  async addIncidentNoteAtomic(params: {
    note: IncidentTimelineNoteRow;
    actorId: string;
    actorRole: string;
  }): Promise<IncidentTimelineNoteRow | null> {
    if (!(await this.hasAlertsSchema())) return null;
    const n = params.note;
    return this.runInTenantTx(n.tenant_id, async (client) => {
      const inc = await client.query(`SELECT id FROM incidents WHERE tenant_id = $1 AND id = $2 LIMIT 1`, [
        n.tenant_id,
        n.incident_id,
      ]);
      if (!inc.rows[0]) return null;
      await client.query(
        `INSERT INTO incident_timeline_notes (id, tenant_id, incident_id, actor_id, actor_role, kind, body, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [n.id, n.tenant_id, n.incident_id, n.actor_id, n.actor_role, n.kind, n.body, n.created_at]
      );
      await client.query(`UPDATE incidents SET updated_at = $1 WHERE tenant_id = $2 AND id = $3`, [
        n.created_at,
        n.tenant_id,
        n.incident_id,
      ]);
      await this.appendAudit(client, {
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
    if (!(await this.hasRevokedSessionsSchema())) return;
    await this.pool.query(
      `INSERT INTO public.revoked_sessions (session_id, tenant_id, user_id, reason, revoked_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (session_id) DO NOTHING`,
      [
        params.sessionId,
        params.tenantId ?? null,
        params.userId ?? null,
        params.reason,
        params.revokedAtIso,
        params.expiresAtIso,
      ]
    );
  }

  async isSessionRevoked(sessionId: string, nowIso: string): Promise<boolean> {
    if (!(await this.hasRevokedSessionsSchema())) return false;
    const res = await this.pool.query<{ session_id: string }>(
      `SELECT session_id FROM public.revoked_sessions WHERE session_id = $1 AND expires_at > $2 LIMIT 1`,
      [sessionId, nowIso]
    );
    return Boolean(res.rows[0]?.session_id);
  }

  async revokeUserSessions(params: {
    tenantId: string;
    userId: string;
    reason: string;
    revokedAtIso: string;
    expiresAtIso: string;
  }): Promise<void> {
    if (!(await this.hasRevokedSessionsSchema())) return;
    const watermarkId = `user_watermark:${randomUUID()}`;
    await this.pool.query(
      `INSERT INTO public.revoked_sessions (session_id, tenant_id, user_id, reason, revoked_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [watermarkId, params.tenantId, params.userId, params.reason, params.revokedAtIso, params.expiresAtIso]
    );
  }

  async getUserSessionsRevokedBefore(tenantId: string, userId: string, nowIso: string): Promise<number | null> {
    if (!(await this.hasRevokedSessionsSchema())) return null;
    const res = await this.pool.query<{ revoked_before: string | Date | null }>(
      `SELECT MAX(revoked_at) AS revoked_before
       FROM public.revoked_sessions
       WHERE tenant_id = $1
         AND user_id = $2
         AND session_id LIKE 'user_watermark:%'
         AND expires_at > $3`,
      [tenantId, userId, nowIso]
    );
    const raw = res.rows[0]?.revoked_before;
    if (!raw) return null;
    const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
    return Number.isFinite(ms) ? ms : null;
  }

  async consumeAuthRateLimit(params: {
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision | null> {
    if (!(await this.hasAuthRateLimitsSchema())) return null;
    const cost = params.cost ?? 1;
    const nowIso = new Date(params.nowMs).toISOString();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO public.auth_rate_limits (bucket_key, tokens, last_refill_ms, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (bucket_key) DO NOTHING`,
        [params.bucketKey, params.capacity, params.nowMs, nowIso]
      );
      const res = await client.query<{ tokens: number; last_refill_ms: string }>(
        `SELECT tokens, last_refill_ms FROM public.auth_rate_limits WHERE bucket_key = $1 FOR UPDATE`,
        [params.bucketKey]
      );
      const row = res.rows[0];
      const elapsedSec = Math.max(0, (params.nowMs - Number(row.last_refill_ms)) / 1000);
      const refilled = Math.min(params.capacity, Number(row.tokens) + elapsedSec * params.refillPerSecond);
      if (refilled >= cost) {
        const remaining = refilled - cost;
        await client.query(
          `UPDATE public.auth_rate_limits SET tokens = $1, last_refill_ms = $2, updated_at = $3 WHERE bucket_key = $4`,
          [remaining, params.nowMs, nowIso, params.bucketKey]
        );
        await client.query("COMMIT");
        return { allowed: true, remaining, retryAfterMs: 0 };
      }
      const deficit = cost - refilled;
      const retryAfterMs =
        params.refillPerSecond > 0 ? Math.max(1000, Math.ceil((deficit / params.refillPerSecond) * 1000)) : 1000;
      await client.query(
        `UPDATE public.auth_rate_limits SET tokens = $1, last_refill_ms = $2, updated_at = $3 WHERE bucket_key = $4`,
        [refilled, params.nowMs, nowIso, params.bucketKey]
      );
      await client.query("COMMIT");
      return { allowed: false, remaining: refilled, retryAfterMs };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async purgeExpiredRevokedSessions(nowIso: string): Promise<number> {
    if (!(await this.hasRevokedSessionsSchema())) return 0;
    const res = await this.pool.query(`DELETE FROM public.revoked_sessions WHERE expires_at <= $1`, [nowIso]);
    return Number(res.rowCount ?? 0);
  }

  private mapPgOrgOidcProvider(r: Record<string, unknown>): OrgOidcProviderRow {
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
      allowed_mfa_acr_values: parseJsonField<string[]>(r.allowed_mfa_acr_values_json),
      verified_email_domains: parseJsonField<string[]>(r.verified_email_domains_json),
      enabled: Boolean(r.enabled),
      created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
      updated_by_user_id: r.updated_by_user_id ? String(r.updated_by_user_id) : null,
      created_at: toPgIso(r.created_at),
      updated_at: toPgIso(r.updated_at),
    };
  }

  async upsertOrgOidcProviderAtomic(params: {
    provider: Omit<OrgOidcProviderRow, "id" | "created_at" | "updated_at"> & { id?: string };
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<OrgOidcProviderRow> {
    if (!(await this.hasOrgOidcSchema())) {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Per-organization OIDC provider storage is unavailable; apply migration 018"
      );
    }
    const p = params.provider;
    return this.runInTenantTx(p.tenant_id, async (client) => {
      try {
        const res = await client.query(
          `INSERT INTO public.org_oidc_providers (
             id, tenant_id, org_slug, issuer, client_id, client_secret_enc,
             authorization_endpoint, token_endpoint, jwks_uri, scopes, role_claim,
             allowed_mfa_acr_values_json, verified_email_domains_json, enabled,
             created_by_user_id, updated_by_user_id, created_at, updated_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$17)
           ON CONFLICT (tenant_id) DO UPDATE SET
             org_slug = EXCLUDED.org_slug,
             issuer = EXCLUDED.issuer,
             client_id = EXCLUDED.client_id,
             client_secret_enc = COALESCE(EXCLUDED.client_secret_enc, org_oidc_providers.client_secret_enc),
             authorization_endpoint = EXCLUDED.authorization_endpoint,
             token_endpoint = EXCLUDED.token_endpoint,
             jwks_uri = EXCLUDED.jwks_uri,
             scopes = EXCLUDED.scopes,
             role_claim = EXCLUDED.role_claim,
             allowed_mfa_acr_values_json = EXCLUDED.allowed_mfa_acr_values_json,
             verified_email_domains_json = EXCLUDED.verified_email_domains_json,
             enabled = EXCLUDED.enabled,
             updated_by_user_id = EXCLUDED.updated_by_user_id,
             updated_at = EXCLUDED.updated_at
           RETURNING *`,
          [
            p.id ?? randomUUID(),
            p.tenant_id,
            p.org_slug,
            p.issuer,
            p.client_id,
            p.client_secret_enc,
            p.authorization_endpoint,
            p.token_endpoint,
            p.jwks_uri,
            p.scopes,
            p.role_claim,
            canonicalizeJson(p.allowed_mfa_acr_values),
            canonicalizeJson(p.verified_email_domains),
            p.enabled,
            p.created_by_user_id ?? null,
            p.updated_by_user_id ?? null,
            params.nowIso,
          ]
        );
        const saved = this.mapPgOrgOidcProvider(res.rows[0] as Record<string, unknown>);
        await this.appendAudit(client, {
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
        if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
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
    if (!(await this.hasOrgOidcSchema())) return null;
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM public.org_oidc_providers WHERE tenant_id = $1 LIMIT 1`, [tenantId]);
      return res.rows[0] ? this.mapPgOrgOidcProvider(res.rows[0] as Record<string, unknown>) : null;
    });
  }

  async deleteOrgOidcProviderAtomic(params: {
    tenantId: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<boolean> {
    if (!(await this.hasOrgOidcSchema())) return false;
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `DELETE FROM public.org_oidc_providers WHERE tenant_id = $1 RETURNING org_slug, issuer`,
        [params.tenantId]
      );
      if ((res.rowCount ?? 0) === 0) return false;
      const removed = res.rows[0] as { org_slug: string; issuer: string };
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.tenantId,
        event_type: "organization.oidc_provider_removed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { org_slug: removed.org_slug, issuer: removed.issuer },
        occurred_at: params.nowIso,
      });
      return true;
    });
  }

  async lookupOrgOidcProviderBySlug(orgSlug: string): Promise<OrgOidcProviderRow | null> {
    if (!(await this.hasOrgOidcSchema())) return null;
    const res = await this.pool.query(`SELECT * FROM public.handrail_lookup_org_oidc_by_slug($1)`, [orgSlug]);
    return res.rows[0] ? this.mapPgOrgOidcProvider(res.rows[0] as Record<string, unknown>) : null;
  }

  async lookupOrgOidcProviderByTenant(tenantId: string): Promise<OrgOidcProviderRow | null> {
    if (!(await this.hasOrgOidcSchema())) return null;
    const res = await this.pool.query(`SELECT * FROM public.handrail_lookup_org_oidc_by_tenant($1)`, [tenantId]);
    return res.rows[0] ? this.mapPgOrgOidcProvider(res.rows[0] as Record<string, unknown>) : null;
  }

  async discoverOrgOidcProviderByEmailDomain(
    domain: string
  ): Promise<{ tenant_id: string; org_slug: string; issuer: string } | null> {
    if (!(await this.hasOrgOidcSchema())) return null;
    const res = await this.pool.query<{ tenant_id: string; org_slug: string; issuer: string }>(
      `SELECT tenant_id, org_slug, issuer FROM public.handrail_discover_org_oidc_by_domain($1)`,
      [domain]
    );
    const r = res.rows[0];
    if (!r) return null;
    return { tenant_id: String(r.tenant_id), org_slug: String(r.org_slug), issuer: String(r.issuer) };
  }

  async createLocalDevCredential(params: {
    identityId: string;
    emailNormalized: string;
    passwordHash: string;
    nowIso: string;
  }): Promise<void> {
    if (!(await this.hasLocalDevCredentialsSchema())) {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "Local credential storage is unavailable; apply db/migrations/015_developer_role_and_session_revocation.sql"
      );
    }
    try {
      await this.pool.query(
        `INSERT INTO public.local_dev_credentials (identity_id, email_normalized, password_hash, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $4)`,
        [params.identityId, params.emailNormalized.trim().toLowerCase(), params.passwordHash, params.nowIso]
      );
    } catch (err) {
      if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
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
    if (!(await this.hasLocalDevCredentialsSchema())) return null;
    const res = await this.pool.query(
      `SELECT identity_id, email_normalized, password_hash, created_at, updated_at
       FROM public.local_dev_credentials
       WHERE email_normalized = $1
       LIMIT 1`,
      [emailNormalized.trim().toLowerCase()]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      identity_id: String(row.identity_id),
      email_normalized: String(row.email_normalized),
      password_hash: String(row.password_hash),
      created_at: toPgIso(row.created_at),
      updated_at: toPgIso(row.updated_at),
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
    if (!(await this.hasWorkerHeartbeatsSchema())) return;
    await this.pool.query(
      `INSERT INTO public.worker_heartbeats
         (worker_name, last_started_at, last_success_at, last_error_at, last_error_summary, consecutive_failures, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (worker_name) DO UPDATE SET
         last_started_at = COALESCE(EXCLUDED.last_started_at, public.worker_heartbeats.last_started_at),
         last_success_at = COALESCE(EXCLUDED.last_success_at, public.worker_heartbeats.last_success_at),
         last_error_at = COALESCE(EXCLUDED.last_error_at, public.worker_heartbeats.last_error_at),
         last_error_summary = CASE
           WHEN EXCLUDED.last_success_at IS NOT NULL THEN NULL
           WHEN EXCLUDED.last_error_at IS NOT NULL THEN EXCLUDED.last_error_summary
           ELSE public.worker_heartbeats.last_error_summary
         END,
         consecutive_failures = CASE
           WHEN EXCLUDED.last_success_at IS NOT NULL THEN 0
           WHEN EXCLUDED.last_error_at IS NOT NULL THEN public.worker_heartbeats.consecutive_failures + 1
           ELSE public.worker_heartbeats.consecutive_failures
         END,
         updated_at = EXCLUDED.updated_at`,
      [
        params.workerName,
        params.startedAtIso ?? null,
        params.successAtIso ?? null,
        params.errorAtIso ?? null,
        params.errorSummary ?? null,
        params.errorAtIso ? 1 : 0,
        params.nowIso,
      ]
    );
  }

  async listWorkerHeartbeats(): Promise<import("./store.js").WorkerHeartbeatRow[]> {
    if (!(await this.hasWorkerHeartbeatsSchema())) return [];
    const res = await this.pool.query(`SELECT * FROM public.worker_heartbeats ORDER BY worker_name ASC`);
    return res.rows.map((r) => ({
      worker_name: String(r.worker_name),
      last_started_at: r.last_started_at ? toPgIso(r.last_started_at) : null,
      last_success_at: r.last_success_at ? toPgIso(r.last_success_at) : null,
      last_error_at: r.last_error_at ? toPgIso(r.last_error_at) : null,
      last_error_summary: r.last_error_summary ? String(r.last_error_summary) : null,
      consecutive_failures: Number(r.consecutive_failures ?? 0),
      updated_at: toPgIso(r.updated_at),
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return {
        ok: false,
        errorCode: "POLICY_UNAVAILABLE",
        errorMessage: "Agent-run checkpoint recovery storage is unavailable; apply migration 019",
      };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!res.rows[0]) {
        return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      }
      const run = mapPgAgentRun(res.rows[0] as Record<string, unknown>);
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
        const exp = await client.query(
          `UPDATE public.agent_runs
           SET status = 'expired', lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
               last_error = COALESCE(last_error, 'Wall-clock deadline expired'), updated_at = $1
           WHERE tenant_id = $2 AND id = $3 RETURNING *`,
          [params.nowIso, params.tenantId, params.runId]
        );
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.runId,
          event_type: "agent_run.expired",
          actor_id: params.workerId,
          actor_role: "worker",
          payload: { expired_at: params.nowIso, reason: "wall_clock_deadline_exceeded" },
          occurred_at: params.nowIso,
        });
        return {
          ok: false,
          errorCode: "PROPOSAL_EXPIRED",
          errorMessage: "Agent run wall-clock deadline has expired",
          run: mapPgAgentRun(exp.rows[0] as Record<string, unknown>),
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
        const cancelled = await client.query(
          `UPDATE public.agent_runs
           SET status = 'failed', cancel_requested = true, recovery_state = 'none',
               lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
               last_error = COALESCE(last_error, 'Recovered cancellation'), updated_at = $1
           WHERE tenant_id = $2 AND id = $3 RETURNING *`,
          [params.nowIso, params.tenantId, params.runId]
        );
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.runId,
          event_type: "agent_run.cancel_recovered",
          actor_id: params.workerId,
          actor_role: "worker",
          payload: { recovered_at: params.nowIso },
          occurred_at: params.nowIso,
        });
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Agent run was cancelling and has been safely finalized without executing further steps",
          run: mapPgAgentRun(cancelled.rows[0] as Record<string, unknown>),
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

      const cpRes = await client.query(
        `SELECT * FROM public.agent_checkpoints WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index DESC LIMIT 1`,
        [params.tenantId, params.runId]
      );
      const latestCp = cpRes.rows[0] ? mapPgAgentCheckpoint(cpRes.rows[0] as Record<string, unknown>) : null;
      const isRecovery = run.status === "running" || (run.lease_epoch ?? 0) > 0 || latestCp !== null;

      if (latestCp) {
        const cpSchemaVersion = latestCp.checkpoint_schema_version ?? 1;
        if (!params.supportedSchemaVersions.includes(cpSchemaVersion)) {
          const incompat = await client.query(
            `UPDATE public.agent_runs
             SET recovery_state = 'incompatible_checkpoint',
                 lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 last_recovery_error = $1, updated_at = $2
             WHERE tenant_id = $3 AND id = $4 RETURNING *`,
            [
              `Worker does not support checkpoint_schema_version=${cpSchemaVersion}`,
              params.nowIso,
              params.tenantId,
              params.runId,
            ]
          );
          await this.appendAudit(client, {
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
          return {
            ok: false,
            errorCode: "STATE_CONFLICT",
            errorMessage: `Incompatible checkpoint schema version (${cpSchemaVersion}); moved to incompatible_checkpoint`,
            run: mapPgAgentRun(incompat.rows[0] as Record<string, unknown>),
          };
        }

        const recomputedDigest = hashAgentCheckpointSnapshot(latestCp.snapshot_redacted);
        const pointerMismatch = Boolean(run.last_checkpoint_digest && run.last_checkpoint_digest !== latestCp.state_digest);
        if (recomputedDigest !== latestCp.state_digest || pointerMismatch) {
          const quarantined = await client.query(
            `UPDATE public.agent_runs
             SET recovery_state = 'operator_required',
                 lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 last_recovery_error = $1, updated_at = $2
             WHERE tenant_id = $3 AND id = $4 RETURNING *`,
            ["Checkpoint digest integrity verification failed", params.nowIso, params.tenantId, params.runId]
          );
          await this.appendAudit(client, {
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
          return {
            ok: false,
            errorCode: "DIGEST_MISMATCH",
            errorMessage: "Checkpoint digest integrity verification failed; run quarantined for operator review",
            run: mapPgAgentRun(quarantined.rows[0] as Record<string, unknown>),
          };
        }
      }

      const ambiguousRes = await client.query(
        `SELECT id, step_index, status, side_effect_capable
         FROM public.agent_step_attempts
         WHERE tenant_id = $1 AND run_id = $2 AND step_index >= $3
           AND (
             (side_effect_capable = true AND status IN ('started', 'provider_call_started', 'unknown'))
             OR status = 'provider_call_unknown'
           )
         LIMIT 5`,
        [params.tenantId, params.runId, run.current_step]
      );
      if (ambiguousRes.rows.length > 0) {
        const quarantined = await client.query(
          `UPDATE public.agent_runs
           SET recovery_state = 'operator_required',
               lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
               last_recovery_error = $1, updated_at = $2
           WHERE tenant_id = $3 AND id = $4 RETURNING *`,
          [
            `Incomplete side-effect or ambiguous provider step attempt (${ambiguousRes.rows[0]!.id}) requires reconciliation`,
            params.nowIso,
            params.tenantId,
            params.runId,
          ]
        );
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: params.runId,
          event_type: "agent_run.recovery_operator_required",
          actor_id: params.workerId,
          actor_role: "worker",
          payload: {
            blocking_attempt_ids: ambiguousRes.rows.map((r) => String(r.id)),
            current_step: run.current_step,
          },
          occurred_at: params.nowIso,
        });
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Incomplete side-effect or ambiguous provider step attempt requires operator reconciliation",
          run: mapPgAgentRun(quarantined.rows[0] as Record<string, unknown>),
        };
      }

      const nextEpoch = (run.lease_epoch ?? 0) + 1;
      const nextRecoveryAttempts = isRecovery ? (run.recovery_attempts ?? 0) + 1 : run.recovery_attempts ?? 0;
      const updated = await client.query(
        `UPDATE public.agent_runs
         SET status = 'running',
             lease_owner_id = $1,
             lease_token_hash = $2,
             lease_epoch = $3,
             lease_expires_at = $4,
             last_heartbeat_at = $5,
             recovery_state = 'none',
             runtime_version = $6,
             recovery_attempts = $7,
             next_recovery_at = NULL,
             last_recovery_error = NULL,
             updated_at = $5
         WHERE tenant_id = $8 AND id = $9
         RETURNING *`,
        [
          params.workerId,
          params.leaseTokenHash,
          nextEpoch,
          params.leaseExpiresAtIso,
          params.nowIso,
          params.runtimeVersion,
          nextRecoveryAttempts,
          params.tenantId,
          params.runId,
        ]
      );
      const claimedRun = mapPgAgentRun(updated.rows[0] as Record<string, unknown>);
      await this.appendAudit(client, {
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply migration 019" };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!res.rows[0]) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapPgAgentRun(res.rows[0] as Record<string, unknown>);
      const nowMs = Date.parse(params.nowIso);

      if (Date.parse(run.expires_at) <= nowMs) {
        return { ok: false, errorCode: "PROPOSAL_EXPIRED", errorMessage: "Agent run wall-clock deadline expired" };
      }
      if (
        run.status !== "running" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !leaseHashMatches(run.lease_token_hash, params.leaseTokenHash) ||
        !run.lease_expires_at ||
        Date.parse(run.lease_expires_at) <= nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale or unauthorized agent-run lease epoch/token",
        };
      }
      const upd = await client.query(
        `UPDATE public.agent_runs
         SET lease_expires_at = $1, last_heartbeat_at = $2, updated_at = $2
         WHERE tenant_id = $3 AND id = $4 RETURNING *`,
        [params.leaseExpiresAtIso, params.nowIso, params.tenantId, params.runId]
      );
      return { ok: true, run: mapPgAgentRun(upd.rows[0] as Record<string, unknown>) };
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply migration 019" };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!res.rows[0]) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapPgAgentRun(res.rows[0] as Record<string, unknown>);

      if (
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !leaseHashMatches(run.lease_token_hash, params.leaseTokenHash)
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale or unauthorized agent-run lease epoch/token",
        };
      }
      const nextStatus: AgentRunState = params.nextStatus ?? run.status;
      const nextRecoveryState: AgentRunRecoveryState = nextStatus === "running" ? "recovering" : "none";
      const upd = await client.query(
        `UPDATE public.agent_runs
         SET status = $1,
             lease_owner_id = NULL,
             lease_token_hash = NULL,
             lease_expires_at = NULL,
             recovery_state = $2,
             last_error = COALESCE($3, last_error),
             updated_at = $4
         WHERE tenant_id = $5 AND id = $6 RETURNING *`,
        [
          nextStatus,
          nextRecoveryState,
          nextStatus === "failed" ? (params.reason ?? "Worker marked run failed") : null,
          params.nowIso,
          params.tenantId,
          params.runId,
        ]
      );
      await this.appendAudit(client, {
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
      return { ok: true, run: mapPgAgentRun(upd.rows[0] as Record<string, unknown>) };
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply migration 019" };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const runRes = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!runRes.rows[0]) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapPgAgentRun(runRes.rows[0] as Record<string, unknown>);
      const nowMs = Date.parse(params.nowIso);

      if (Date.parse(run.expires_at) <= nowMs) {
        return { ok: false, errorCode: "PROPOSAL_EXPIRED", errorMessage: "Agent run wall-clock deadline expired" };
      }
      if (
        run.status !== "running" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !leaseHashMatches(run.lease_token_hash, params.leaseTokenHash) ||
        !run.lease_expires_at ||
        Date.parse(run.lease_expires_at) <= nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale or expired agent-run lease; cannot start step attempt",
        };
      }

      const existingIdem = await client.query(
        `SELECT * FROM public.agent_step_attempts
         WHERE tenant_id = $1 AND run_id = $2 AND idempotency_key = $3 LIMIT 1`,
        [params.tenantId, params.runId, params.attempt.idempotency_key]
      );
      if (existingIdem.rows[0]) {
        const existing = mapPgAgentStepAttempt(existingIdem.rows[0] as Record<string, unknown>);
        if (existing.input_digest !== params.attempt.input_digest || existing.step_index !== params.attempt.step_index) {
          return {
            ok: false,
            errorCode: "IDEMPOTENCY_CONFLICT",
            errorMessage: "Idempotency key already used with different step_index or input payload",
          };
        }
        return { ok: true, attempt: existing, idempotent: true };
      }

      const countRes = await client.query<{ max_num: string }>(
        `SELECT COALESCE(MAX(attempt_number), 0)::text AS max_num
         FROM public.agent_step_attempts
         WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3`,
        [params.tenantId, params.runId, params.attempt.step_index]
      );
      const nextNum = Number(countRes.rows[0]?.max_num ?? 0) + 1;
      if (nextNum > run.limits.max_retries_per_step + 1) {
        return {
          ok: false,
          errorCode: "RATE_LIMITED",
          errorMessage: `Step ${params.attempt.step_index} exceeded max_retries_per_step (${run.limits.max_retries_per_step})`,
        };
      }

      const a = params.attempt;
      const ins = await client.query(
        `INSERT INTO public.agent_step_attempts (
           id, tenant_id, run_id, step_index, attempt_number, idempotency_key, lease_epoch,
           kind, side_effect_capable, input_digest, input_redacted_json, status,
           provider, model, provider_request_key, budget_reservation_id,
           input_tokens, output_tokens, cost_micros, external_proposal_id, external_operation_ref,
           recovery_disposition, error_code, error_message, started_at, finished_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26
         ) RETURNING *`,
        [
          a.id,
          a.tenant_id,
          a.run_id,
          a.step_index,
          nextNum,
          a.idempotency_key,
          params.leaseEpoch,
          a.kind,
          a.side_effect_capable,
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
          a.finished_at,
        ]
      );
      return { ok: true, attempt: mapPgAgentStepAttempt(ins.rows[0] as Record<string, unknown>), idempotent: false };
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply migration 019" };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const runRes = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!runRes.rows[0]) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapPgAgentRun(runRes.rows[0] as Record<string, unknown>);
      if (
        run.status !== "running" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !leaseHashMatches(run.lease_token_hash, params.leaseTokenHash)
      ) {
        return { ok: false, errorCode: "STATE_CONFLICT", errorMessage: "Stale or unauthorized lease epoch/token" };
      }

      const upd = await client.query(
        `UPDATE public.agent_step_attempts
         SET status = $1,
             input_tokens = COALESCE($2, input_tokens),
             output_tokens = COALESCE($3, output_tokens),
             cost_micros = COALESCE($4, cost_micros),
             external_proposal_id = COALESCE($5, external_proposal_id),
             external_operation_ref = COALESCE($6, external_operation_ref),
             recovery_disposition = COALESCE($7, recovery_disposition),
             error_code = COALESCE($8, error_code),
             error_message = COALESCE($9, error_message),
             finished_at = $10
         WHERE tenant_id = $11 AND run_id = $12 AND id = $13 AND status <> 'committed'
         RETURNING *`,
        [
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
          params.attemptId,
        ]
      );
      if (!upd.rows[0]) {
        return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Uncommitted step attempt not found" };
      }
      return { ok: true, attempt: mapPgAgentStepAttempt(upd.rows[0] as Record<string, unknown>) };
    });
  }

  async listAgentStepAttempts(tenantId: string, runId: string): Promise<AgentStepAttemptRow[]> {
    if (!(await this.hasAgentRunRecoverySchema())) return [];
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM public.agent_step_attempts
         WHERE tenant_id = $1 AND run_id = $2
         ORDER BY step_index ASC, attempt_number ASC`,
        [tenantId, runId]
      );
      return res.rows.map((r) => mapPgAgentStepAttempt(r as Record<string, unknown>));
    });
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply migration 019" };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const runRes = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!runRes.rows[0]) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapPgAgentRun(runRes.rows[0] as Record<string, unknown>);
      const nowMs = Date.parse(params.nowIso);

      if (Date.parse(run.expires_at) <= nowMs) {
        return { ok: false, errorCode: "PROPOSAL_EXPIRED", errorMessage: "Agent run wall-clock deadline expired" };
      }
      if (
        run.status !== "running" ||
        run.recovery_state !== "none" ||
        run.lease_owner_id !== params.workerId ||
        (run.lease_epoch ?? 0) !== params.leaseEpoch ||
        !leaseHashMatches(run.lease_token_hash, params.leaseTokenHash) ||
        !run.lease_expires_at ||
        Date.parse(run.lease_expires_at) <= nowMs
      ) {
        return {
          ok: false,
          errorCode: "STATE_CONFLICT",
          errorMessage: "Stale, expired, or unauthorized agent-run lease; checkpoint commit rejected",
        };
      }

      // Check existing checkpoint at (tenant_id, run_id, step_index) — C2 immutability / idempotency rule
      const existingCpRes = await client.query(
        `SELECT * FROM public.agent_checkpoints
         WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3 LIMIT 1`,
        [params.tenantId, params.runId, params.step.step_index]
      );
      if (existingCpRes.rows[0]) {
        const existingCp = mapPgAgentCheckpoint(existingCpRes.rows[0] as Record<string, unknown>);
        if (existingCp.state_digest === params.checkpoint.state_digest) {
          const stepRes = await client.query(
            `SELECT * FROM public.agent_steps WHERE tenant_id = $1 AND run_id = $2 AND step_index = $3 LIMIT 1`,
            [params.tenantId, params.runId, params.step.step_index]
          );
          const sr = stepRes.rows[0] as Record<string, unknown> | undefined;
          const existingStep: AgentStepRow = sr
            ? {
                id: String(sr.id),
                tenant_id: String(sr.tenant_id),
                run_id: String(sr.run_id),
                step_index: Number(sr.step_index),
                kind: String(sr.kind),
                status: String(sr.status),
                input_redacted: parseJsonField<Record<string, unknown>>(sr.input_redacted_json),
                output_redacted: parseJsonField<Record<string, unknown>>(sr.output_redacted_json),
                proposal_id: sr.proposal_id ? String(sr.proposal_id) : null,
                error_code: sr.error_code ? String(sr.error_code) : null,
                duration_ms: Number(sr.duration_ms),
                created_at: toPgIso(sr.created_at),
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

      await client.query(
        `INSERT INTO public.agent_steps (
           id, tenant_id, run_id, step_index, kind, status, input_redacted_json, output_redacted_json,
           proposal_id, error_code, duration_ms, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12)`,
        [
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
          params.step.created_at,
        ]
      );

      if (params.attemptId) {
        await client.query(
          `UPDATE public.agent_step_attempts
           SET status = 'committed',
               input_tokens = CASE WHEN $1 > 0 THEN $1 ELSE input_tokens END,
               output_tokens = CASE WHEN $2 > 0 THEN $2 ELSE output_tokens END,
               cost_micros = CASE WHEN $3 > 0 THEN $3 ELSE cost_micros END,
               external_proposal_id = COALESCE($4, external_proposal_id),
               finished_at = $5
           WHERE tenant_id = $6 AND run_id = $7 AND id = $8`,
          [
            params.usageDelta.input_tokens,
            params.usageDelta.output_tokens,
            params.usageDelta.cost_micros,
            params.step.proposal_id,
            params.nowIso,
            params.tenantId,
            params.runId,
            params.attemptId,
          ]
        );
      }

      await client.query(
        `INSERT INTO public.trajectory_records (
           id, tenant_id, run_id, step_index, record_type, payload_redacted_json, digest, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
        [
          params.trajectory.id,
          params.trajectory.tenant_id,
          params.trajectory.run_id,
          params.trajectory.step_index,
          params.trajectory.record_type,
          canonicalizeJson(params.trajectory.payload_redacted),
          params.trajectory.digest,
          params.trajectory.created_at,
        ]
      );

      const cpIns = await client.query(
        `INSERT INTO public.agent_checkpoints (
           id, tenant_id, run_id, step_index, state_digest, snapshot_redacted_json,
           checkpoint_schema_version, runtime_version, prev_checkpoint_digest, envelope_digest,
           current_node_id, next_node_id, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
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
          params.checkpoint.created_at,
        ]
      );
      const savedCp = mapPgAgentCheckpoint(cpIns.rows[0] as Record<string, unknown>);

      const keepLease = params.nextStatus === "running";
      const runUpd = await client.query(
        `UPDATE public.agent_runs
         SET current_step = $1,
             usage_json = $2::jsonb,
             status = $3,
             last_checkpoint_id = $4,
             last_checkpoint_digest = $5,
             checkpoint_schema_version = $6,
             runtime_version = $7,
             last_heartbeat_at = $8,
             lease_owner_id = CASE WHEN $9 THEN lease_owner_id ELSE NULL END,
             lease_token_hash = CASE WHEN $9 THEN lease_token_hash ELSE NULL END,
             lease_expires_at = CASE WHEN $9 THEN $10::timestamptz ELSE NULL END,
             updated_at = $8
         WHERE tenant_id = $11 AND id = $12 RETURNING *`,
        [
          params.step.step_index + 1,
          canonicalizeJson(nextUsage),
          params.nextStatus,
          savedCp.id,
          savedCp.state_digest,
          savedCp.checkpoint_schema_version ?? 1,
          savedCp.runtime_version ?? "1.0.0",
          params.nowIso,
          keepLease,
          params.leaseExpiresAtIso,
          params.tenantId,
          params.runId,
        ]
      );
      const updatedRun = mapPgAgentRun(runUpd.rows[0] as Record<string, unknown>);

      await this.appendAudit(client, {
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      const expiredIds = await this.expireStaleAgentRuns(tenantId, nowIso);
      return { expiredIds, recoverableIds: [], cancelledRecoveredIds: [], operatorRequiredIds: [] };
    }
    return this.runInTenantTx(tenantId, async (client) => {
      const expiredRes = await client.query<{ id: string }>(
        `UPDATE public.agent_runs
         SET status = 'expired', lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
             updated_at = $1
         WHERE id IN (
           SELECT id FROM public.agent_runs
           WHERE tenant_id = $2
             AND status IN ('queued', 'running', 'waiting_approval', 'paused')
             AND expires_at <= $1
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id`,
        [nowIso, tenantId]
      );
      const expiredIds = expiredRes.rows.map((r) => String(r.id));
      for (const id of expiredIds) {
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: id,
          event_type: "agent_run.expired",
          actor_id: "run_coordinator",
          actor_role: "reaper",
          payload: { expired_at: nowIso },
          occurred_at: nowIso,
        });
      }

      // Recover runs stuck in cancelling whose worker died or never held a lease
      const cancelRes = await client.query<{ id: string }>(
        `UPDATE public.agent_runs
         SET status = 'failed', cancel_requested = true, recovery_state = 'none',
             lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
             last_error = COALESCE(last_error, 'Recovered cancellation after worker stop'),
             updated_at = $1
         WHERE id IN (
           SELECT id FROM public.agent_runs
           WHERE tenant_id = $2
             AND status = 'cancelling'
             AND (lease_expires_at IS NULL OR lease_expires_at <= $1)
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id`,
        [nowIso, tenantId]
      );
      const cancelledRecoveredIds = cancelRes.rows.map((r) => String(r.id));
      for (const id of cancelledRecoveredIds) {
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: id,
          event_type: "agent_run.cancel_recovered",
          actor_id: "run_coordinator",
          actor_role: "reaper",
          payload: { recovered_at: nowIso },
          occurred_at: nowIso,
        });
      }

      // Scan running runs with expired worker leases (still within wall-clock deadline)
      const staleLeased = await client.query(
        `SELECT * FROM public.agent_runs
         WHERE tenant_id = $1
           AND status = 'running'
           AND expires_at > $2
           AND recovery_state = 'none'
           AND lease_owner_id IS NOT NULL
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at <= $2
         FOR UPDATE SKIP LOCKED`,
        [tenantId, nowIso]
      );
      const recoverableIds: string[] = [];
      const operatorRequiredIds: string[] = [];

      for (const raw of staleLeased.rows) {
        const run = mapPgAgentRun(raw as Record<string, unknown>);
        const cpRes = await client.query(
          `SELECT * FROM public.agent_checkpoints WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index DESC LIMIT 1`,
          [tenantId, run.id]
        );
        const latestCp = cpRes.rows[0] ? mapPgAgentCheckpoint(cpRes.rows[0] as Record<string, unknown>) : null;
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
          const amb = await client.query(
            `SELECT id FROM public.agent_step_attempts
             WHERE tenant_id = $1 AND run_id = $2 AND step_index >= $3
               AND (
                 (side_effect_capable = true AND status IN ('started', 'provider_call_started', 'unknown'))
                 OR status = 'provider_call_unknown'
               )
             LIMIT 1`,
            [tenantId, run.id, run.current_step]
          );
          if (amb.rows.length > 0) {
            quarantineReason = `Ambiguous or side-effect-capable step attempt ${amb.rows[0]!.id} requires operator reconciliation`;
          }
        }

        if (quarantineReason) {
          await client.query(
            `UPDATE public.agent_runs
             SET lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 recovery_state = 'operator_required', last_recovery_error = $1, updated_at = $2
             WHERE tenant_id = $3 AND id = $4`,
            [quarantineReason, nowIso, tenantId, run.id]
          );
          await this.appendAudit(client, {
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
          await client.query(
            `UPDATE public.agent_runs
             SET lease_owner_id = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
                 recovery_state = 'recovering', next_recovery_at = $1, updated_at = $1
             WHERE tenant_id = $2 AND id = $3`,
            [nowIso, tenantId, run.id]
          );
          await this.appendAudit(client, {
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
    if (!(await this.hasAgentRunRecoverySchema())) {
      return { ok: false, errorCode: "POLICY_UNAVAILABLE", errorMessage: "Apply migration 019" };
    }
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM public.agent_runs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.runId]
      );
      if (!res.rows[0]) return { ok: false, errorCode: "NOT_FOUND", errorMessage: "Agent run not found" };
      const run = mapPgAgentRun(res.rows[0] as Record<string, unknown>);
      if (run.status === "completed" || run.status === "failed" || run.status === "expired") {
        return { ok: false, errorCode: "STATE_CONFLICT", errorMessage: "Terminal agent run cannot be resolved" };
      }

      if (params.clearAttemptIds.length > 0) {
        await client.query(
          `UPDATE public.agent_step_attempts
           SET status = 'failed', recovery_disposition = 'aborted', error_message = $1, finished_at = $2
           WHERE tenant_id = $3 AND run_id = $4 AND id = ANY($5::uuid[]) AND status <> 'committed'`,
          [params.reason, params.nowIso, params.tenantId, params.runId, params.clearAttemptIds]
        );
      }

      const nextStatus: AgentRunState = params.resolution === "abort_run" ? "failed" : "queued";
      const upd = await client.query(
        `UPDATE public.agent_runs
         SET status = $1,
             recovery_state = 'none',
             lease_owner_id = NULL,
             lease_token_hash = NULL,
             lease_expires_at = NULL,
             next_recovery_at = NULL,
             last_recovery_error = NULL,
             last_error = CASE WHEN $1 = 'failed' THEN $2 ELSE last_error END,
             updated_at = $3
         WHERE tenant_id = $4 AND id = $5 RETURNING *`,
        [nextStatus, params.reason, params.nowIso, params.tenantId, params.runId]
      );
      await this.appendAudit(client, {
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
      return { ok: true, run: mapPgAgentRun(upd.rows[0] as Record<string, unknown>) };
    });
  }
}
