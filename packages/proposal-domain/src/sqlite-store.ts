import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { canonicalizeJson, type EdgeTaskType, type ProposalState } from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  hashAuditEvent,
  type ActionDefinitionRow,
  AgentClientRow,
  ApprovalDecisionRow,
  AuditEventRow,
  ChangeProposalRow,
  ControlPlaneStore,
  CreateProposalAtomicInput,
  EnvironmentRow,
  OutboxEventRow,
  PolicyVersionRow,
  ProposalSnapshotRow,
  SigningKeyRow,
  TransitionAtomicInput,
  UserRow,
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

export class SqliteControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly db: SqliteDb) {}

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
    const prev = this.db
      .prepare(
        `SELECT sequence, digest FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? ORDER BY sequence DESC LIMIT 1`
      )
      .get(ev.tenant_id, ev.aggregate_id) as { sequence: number; digest: string } | undefined;

    const seq = prev ? Number(prev.sequence) + 1 : 1;
    const prevHash = prev ? prev.digest : null;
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
  }

  async getSigningKeys(): Promise<SigningKeyRow[]> {
    return this.db
      .prepare(`SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status != 'retired'`)
      .all() as unknown as SigningKeyRow[];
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

      const cancelled: string[] = [];
      if (params.active) {
        const queued = this.db
          .prepare(
            `SELECT id, revision FROM change_proposals WHERE tenant_id = ? AND environment_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED')`
          )
          .all(params.tenantId, params.environmentId) as Array<{ id: string; revision: number }>;

        for (const p of queued) {
          this.db
            .prepare(
              `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'kill_switch_blocked', decision_source = 'policy', revision = revision + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND revision = ?`
            )
            .run(params.nowIso, p.id, params.tenantId, p.revision);

          this.db
            .prepare(
              `UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE tenant_id = ? AND proposal_id = ? AND delivery_state = 'pending'`
            )
            .run(params.tenantId, p.id);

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
    const res = this.db
      .prepare(`UPDATE agent_clients SET revoked_at = ? WHERE tenant_id = ? AND id = ?`)
      .run(revokedAtIso, tenantId, agentId);
    return Number(res.changes) > 0;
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

      // T14: Policy drift invalidates pending/approved proposals created against older policy versions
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

  async createProposalAtomic(input: CreateProposalAtomicInput): Promise<void> {
    this.runInTx(() => {
      const pr = input.proposal;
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

      this.appendAuditSync(input.initialEvent);

      if (input.outboxTask) {
        const ob = input.outboxTask;
        this.db
          .prepare(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
          )
          .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at);
      }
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
      if (Number(res.changes) !== 1) {
        return false;
      }

      if (input.snapshot) {
        const s = input.snapshot;
        this.db
          .prepare(
            `INSERT OR REPLACE INTO proposal_row_snapshots (
              id, tenant_id, proposal_id, row_count, pk_set_digest, redacted_diff_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(s.id, s.tenant_id, s.proposal_id, s.row_count, s.pk_set_digest, canonicalizeJson(s.redacted_diff), s.created_at);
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

      if (input.completeLeaseId) {
        this.db
          .prepare(`UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = ? AND lease_id = ?`)
          .run(input.tenantId, input.completeLeaseId);
      }

      if (input.outboxTask) {
        const ob = input.outboxTask;
        this.db
          .prepare(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
          )
          .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at);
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

  async getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]> {
    return this.getAuditEvents(tenantId);
  }

  async claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null> {
    return this.runInTx(() => {
      const candidate = this.db
        .prepare(
          `SELECT o.* FROM outbox_events o
           JOIN environments e ON e.id = o.environment_id AND e.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.environment_id = ? AND o.delivery_state = 'pending' AND o.next_attempt_at <= ?
             AND e.kill_switch_state = 0
             AND (e.write_enabled = 1 OR o.task_type = 'PREVIEW')
           ORDER BY o.created_at ASC LIMIT 1`
        )
        .get(params.tenantId, params.environmentId, params.nowIso) as Record<string, unknown> | undefined;
      if (!candidate) return null;

      const outboxId = String(candidate.id);
      const nextEpoch = Number(candidate.epoch) + 1;
      this.db
        .prepare(
          `UPDATE outbox_events SET delivery_state = 'leased', lease_id = ?, epoch = ?, lease_expires_at = ?, attempts = attempts + 1
           WHERE id = ? AND tenant_id = ? AND delivery_state = 'pending'`
        )
        .run(params.leaseId, nextEpoch, params.leaseExpiresAtIso, outboxId, params.tenantId);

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

      const outbox: OutboxEventRow = {
        id: outboxId,
        tenant_id: String(candidate.tenant_id),
        environment_id: String(candidate.environment_id),
        proposal_id: String(candidate.proposal_id),
        task_type: candidate.task_type as EdgeTaskType,
        delivery_state: "leased",
        lease_id: params.leaseId,
        epoch: nextEpoch,
        lease_expires_at: params.leaseExpiresAtIso,
        attempts: Number(candidate.attempts) + 1,
        next_attempt_at: String(candidate.next_attempt_at),
        created_at: String(candidate.created_at),
      };

      return { outbox, proposal, approval };
    });
  }

  async getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND lease_id = ?`)
      .get(tenantId, leaseId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      proposal_id: String(r.proposal_id),
      task_type: r.task_type as EdgeTaskType,
      delivery_state: r.delivery_state as OutboxEventRow["delivery_state"],
      lease_id: r.lease_id ? String(r.lease_id) : null,
      epoch: Number(r.epoch),
      lease_expires_at: r.lease_expires_at ? String(r.lease_expires_at) : null,
      attempts: Number(r.attempts),
      next_attempt_at: String(r.next_attempt_at),
      created_at: String(r.created_at),
    };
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
          `SELECT o.id AS outbox_id, o.proposal_id, o.epoch, p.environment_id, p.revision, p.status, p.reconciliation_attempts
           FROM outbox_events o
           JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.delivery_state = 'leased' AND o.lease_expires_at <= ?`
        )
        .all(params.tenantId, params.nowIso) as Array<{
        outbox_id: string;
        proposal_id: string;
        epoch: number;
        environment_id: string;
        revision: number;
        status: string;
        reconciliation_attempts: number;
      }>;

      for (const sl of staleLeases) {
        this.db
          .prepare(`UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE id = ? AND tenant_id = ?`)
          .run(sl.outbox_id, params.tenantId);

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
}
