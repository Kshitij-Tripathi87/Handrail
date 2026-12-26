import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  canonicalizeJson,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type EdgeTaskType,
  type ProposalState,
} from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  hashAuditEvent,
  type ActionDefinitionRow,
  type AgentCheckpointRow,
  type AgentClientRow,
  type AgentRunRow,
  type AgentStepRow,
  type ApprovalDecisionRow,
  type AuditEventRow,
  type ChangeProposalRow,
  type ControlPlaneStore,
  type CreateProposalAtomicInput,
  type CreateProposalAtomicResult,
  type DelegationChainRow,
  type EnvironmentRow,
  type OutboxEventRow,
  type PolicyVersionRow,
  type ProposalSnapshotRow,
  type RateLimitDecision,
  type SigningKeyRow,
  type TenantQuotaRow,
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
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    expires_at: String(r.expires_at),
  };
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

  constructor(private readonly db: SqliteDb) {
    const tbl = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'evidence_heads'`)
      .get() as { name?: string } | undefined;
    this.hasV2Schema = Boolean(tbl?.name);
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

  private appendAuditSync(ev: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">): void {
    let seq: number;
    let prevHash: string | null;

    if (this.hasV2Schema) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
           VALUES (?, ?, 0, NULL, ?)`
        )
        .run(ev.tenant_id, ev.aggregate_id, ev.occurred_at);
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

    const digest = hashAuditEvent(seq, ev.event_type, ev.payload, prevHash, ev.occurred_at);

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
        ev.occurred_at
      );

    if (this.hasV2Schema) {
      this.db
        .prepare(
          `UPDATE evidence_heads SET last_sequence = ?, last_digest = ?, updated_at = ? WHERE tenant_id = ? AND aggregate_id = ?`
        )
        .run(seq, digest, ev.occurred_at, ev.tenant_id, ev.aggregate_id);
    }
  }

  async getSigningKeys(includeRetired = false): Promise<SigningKeyRow[]> {
    const sql = includeRetired
      ? `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys`
      : `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status != 'retired'`;
    return this.db.prepare(sql).all() as unknown as SigningKeyRow[];
  }

  async upsertSigningKey(key: SigningKeyRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO signing_keys (kid, public_key_pem, status, not_after, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(key.kid, key.public_key_pem, key.status, key.not_after, key.created_at);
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
    const r = this.db
      .prepare(
        `SELECT * FROM approval_decisions WHERE tenant_id = ? AND proposal_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(tenantId, proposalId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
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
    };
  }

  async transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean> {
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
        this.db
          .prepare(
            `UPDATE approval_decisions SET consumed_at = ? WHERE tenant_id = ? AND proposal_id = ? AND decision = 'approved' AND consumed_at IS NULL`
          )
          .run(input.updatedAt, input.tenantId, input.consumeApprovalProposalId);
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

      if (input.completeLeaseId) {
        this.db
          .prepare(`UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = ? AND lease_id = ?`)
          .run(input.tenantId, input.completeLeaseId);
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
    leaseId: string;
    leaseToken?: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null> {
    const leaseToken = params.leaseToken ?? randomBytes(16).toString("base64url");
    return this.runInTx(() => {
      const orderClause = this.hasV2Schema ? "o.priority DESC, o.created_at ASC" : "o.created_at ASC";
      const candidate = this.db
        .prepare(
          `SELECT o.* FROM outbox_events o
           JOIN environments e ON e.id = o.environment_id AND e.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.environment_id = ? AND o.delivery_state = 'pending' AND o.next_attempt_at <= ?
             AND e.kill_switch_state = 0
             AND (e.write_enabled = 1 OR o.task_type = 'PREVIEW')
           ORDER BY ${orderClause} LIMIT 1`
        )
        .get(params.tenantId, params.environmentId, params.nowIso) as Record<string, unknown> | undefined;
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
        this.db
          .prepare(
            `UPDATE execution_attempts SET status = 'acked' WHERE tenant_id = ? AND lease_id = ? AND status = 'leased'`
          )
          .run(params.tenantId, params.leaseId);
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
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }> {
    return this.runInTx(() => {
      const expiredIds: string[] = [];
      const reconciliationIds: string[] = [];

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
          `SELECT o.id AS outbox_id, o.proposal_id, o.lease_id, o.epoch, p.environment_id, p.revision, p.status, p.reconciliation_attempts
           FROM outbox_events o
           JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.delivery_state = 'leased' AND o.lease_expires_at <= ?`
        )
        .all(params.tenantId, params.nowIso) as Array<{
        outbox_id: string;
        proposal_id: string;
        lease_id: string | null;
        epoch: number;
        environment_id: string;
        revision: number;
        status: string;
        reconciliation_attempts: number;
      }>;

      for (const sl of staleLeases) {
        if (this.hasV2Schema) {
          this.db
            .prepare(
              `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'lease_expired' WHERE id = ? AND tenant_id = ?`
            )
            .run(sl.outbox_id, params.tenantId);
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

        if (sl.status === "APPLYING" || sl.status === "UNDO_PENDING") {
          const nextAttempts = Number(sl.reconciliation_attempts) + 1;
          this.db
            .prepare(
              `UPDATE change_proposals SET reconciliation_required = 1, reconciliation_attempts = ?, revision = revision + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND revision = ?`
            )
            .run(nextAttempts, params.nowIso, sl.proposal_id, params.tenantId, sl.revision);

          const nextAt = new Date(new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs).toISOString();
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
              ) VALUES (?, ?, ?, ?, 'RECONCILE', 'pending', NULL, ?, NULL, 0, ?, ?)`
            )
            .run(randomUUID(), params.tenantId, sl.environment_id, sl.proposal_id, sl.epoch, nextAt, params.nowIso);

          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: sl.proposal_id,
            event_type: "proposal.reconciliation_flagged",
            actor_id: "reaper",
            actor_role: "reaper",
            payload: { stale_outbox_id: sl.outbox_id, attempt: nextAttempts },
            occurred_at: params.nowIso,
          });
          reconciliationIds.push(sl.proposal_id);
        }
      }

      return { expiredIds, reconciliationIds };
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
  }): Promise<{ rateLimitBucketsDeleted: number }> {
    if (!this.hasV2Schema) return { rateLimitBucketsDeleted: 0 };
    const res = this.db
      .prepare(`DELETE FROM rate_limit_buckets WHERE tenant_id = ? AND updated_at < ?`)
      .run(params.tenantId, params.olderThanIso);
    return { rateLimitBucketsDeleted: Number(res.changes) };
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
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      run_id: String(r.run_id),
      step_index: Number(r.step_index),
      state_digest: String(r.state_digest),
      snapshot_redacted: JSON.parse(String(r.snapshot_redacted_json)) as Record<string, unknown>,
      created_at: String(r.created_at),
    };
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
    const res = this.db
      .prepare(
        `UPDATE ai_budget_usage SET status = 'expired', settled_at = ? WHERE tenant_id = ? AND status = 'reserved' AND created_at <= ?`
      )
      .run(nowIso, tenantId, olderThanIso);
    return Number(res.changes);
  }
}
