import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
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

function mapPgProposal(r: Record<string, unknown>): ChangeProposalRow {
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
    reconciliation_required: Boolean(r.reconciliation_required),
    reconciliation_attempts: Number(r.reconciliation_attempts),
    parameters: typeof r.parameters_json === "string"
      ? (JSON.parse(r.parameters_json) as Record<string, unknown>)
      : (r.parameters_json as Record<string, unknown>),
    request_digest: String(r.request_digest),
    preview_digest: r.preview_digest ? String(r.preview_digest) : null,
    target_set_digest: r.target_set_digest ? String(r.target_set_digest) : null,
    idempotency_key_hash: String(r.idempotency_key_hash),
    reason: String(r.reason),
    revision: Number(r.revision),
    expires_at: new Date(String(r.expires_at)).toISOString(),
    undo_expires_at: r.undo_expires_at ? new Date(String(r.undo_expires_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  };
}

export class PostgresControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly pool: Pool) {}

  private async runInTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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

  private async appendAudit(
    client: PoolClient,
    ev: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">
  ): Promise<void> {
    const prevRes = await client.query<{ sequence: string; digest: string }>(
      `SELECT sequence, digest FROM audit_events WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY sequence DESC LIMIT 1 FOR UPDATE`,
      [ev.tenant_id, ev.aggregate_id]
    );
    const prev = prevRes.rows[0];
    const seq = prev ? Number(prev.sequence) + 1 : 1;
    const prevHash = prev ? prev.digest : null;
    const digest = hashAuditEvent(seq, ev.event_type, ev.payload, prevHash, ev.occurred_at);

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
        ev.occurred_at,
      ]
    );
  }

  async getSigningKeys(): Promise<SigningKeyRow[]> {
    const res = await this.pool.query(
      `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status != 'retired'`
    );
    return res.rows.map((r) => ({
      kid: String(r.kid),
      public_key_pem: String(r.public_key_pem),
      status: r.status as SigningKeyRow["status"],
      not_after: r.not_after ? new Date(String(r.not_after)).toISOString() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async upsertSigningKey(key: SigningKeyRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO signing_keys (kid, public_key_pem, status, not_after, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (kid) DO UPDATE SET public_key_pem = EXCLUDED.public_key_pem, status = EXCLUDED.status, not_after = EXCLUDED.not_after`,
      [key.kid, key.public_key_pem, key.status, key.not_after, key.created_at]
    );
  }

  async getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null> {
    const res = await this.pool.query(`SELECT * FROM environments WHERE tenant_id = $1 AND name = $2`, [tenantId, name]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      name: String(r.name),
      write_enabled: Boolean(r.write_enabled),
      kill_switch_state: Boolean(r.kill_switch_state),
      kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
      updated_at: new Date(String(r.updated_at)).toISOString(),
    };
  }

  async getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null> {
    const res = await this.pool.query(`SELECT * FROM environments WHERE tenant_id = $1 AND id = $2`, [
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
      updated_at: new Date(String(r.updated_at)).toISOString(),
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
    return this.runInTx(async (client) => {
      await client.query(
        `UPDATE environments SET kill_switch_state = $1, kill_switch_reason = $2, updated_at = $3 WHERE tenant_id = $4 AND id = $5`,
        [params.active, params.reason, params.nowIso, params.tenantId, params.environmentId]
      );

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

      const cancelled: string[] = [];
      if (params.active) {
        const queued = await client.query<{ id: string; revision: string }>(
          `SELECT id, revision FROM change_proposals WHERE tenant_id = $1 AND environment_id = $2 AND status IN ('PENDING_REVIEW', 'APPROVED') FOR UPDATE`,
          [params.tenantId, params.environmentId]
        );
        for (const p of queued.rows) {
          await client.query(
            `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'kill_switch_blocked', decision_source = 'policy', revision = revision + 1, updated_at = $1
             WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
            [params.nowIso, p.id, params.tenantId, Number(p.revision)]
          );
          await client.query(
            `UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE tenant_id = $1 AND proposal_id = $2 AND delivery_state = 'pending'`,
            [params.tenantId, p.id]
          );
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
      return cancelled;
    });
  }

  async getUserBySubject(tenantId: string, externalSubject: string): Promise<UserRow | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE tenant_id = $1 AND external_subject = $2`, [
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
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async getUserById(tenantId: string, userId: string): Promise<UserRow | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]);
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
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async findAgentByKeyId(keyId: string): Promise<AgentClientRow | null> {
    const res = await this.pool.query(`SELECT * FROM agent_clients WHERE key_id = $1`, [keyId]);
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
      scopes: r.scopes_json as string[],
      expires_at: new Date(String(r.expires_at)).toISOString(),
      revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null> {
    const res = await this.pool.query(`SELECT * FROM agent_clients WHERE tenant_id = $1 AND id = $2`, [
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
      scopes: r.scopes_json as string[],
      expires_at: new Date(String(r.expires_at)).toISOString(),
      revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listAgents(tenantId: string): Promise<AgentClientRow[]> {
    const res = await this.pool.query(`SELECT * FROM agent_clients WHERE tenant_id = $1 ORDER BY created_at DESC`, [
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
      scopes: r.scopes_json as string[],
      expires_at: new Date(String(r.expires_at)).toISOString(),
      revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean> {
    const res = await this.pool.query(`UPDATE agent_clients SET revoked_at = $1 WHERE tenant_id = $2 AND id = $3`, [
      revokedAtIso,
      tenantId,
      agentId,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  async listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]> {
    const res = await this.pool.query(`SELECT * FROM action_definitions WHERE tenant_id = $1 AND enabled = true`, [
      tenantId,
    ]);
    return res.rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      action_name: String(r.action_name),
      version: Number(r.version),
      definition: r.definition_json as ActionDefinition,
      max_rows: Number(r.max_rows),
      enabled: Boolean(r.enabled),
      created_at: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null> {
    const res =
      version !== undefined
        ? await this.pool.query(
            `SELECT * FROM action_definitions WHERE tenant_id = $1 AND action_name = $2 AND version = $3`,
            [tenantId, actionName, version]
          )
        : await this.pool.query(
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
      definition: r.definition_json as ActionDefinition,
      max_rows: Number(r.max_rows),
      enabled: Boolean(r.enabled),
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async upsertActionDefinition(row: ActionDefinitionRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
       ON CONFLICT (tenant_id, action_name, version) DO UPDATE SET definition_json = EXCLUDED.definition_json, max_rows = EXCLUDED.max_rows, enabled = EXCLUDED.enabled`,
      [row.id, row.tenant_id, row.action_name, row.version, canonicalizeJson(row.definition), row.max_rows, row.enabled, row.created_at]
    );
  }

  async getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null> {
    const res = await this.pool.query(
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
      rules: r.rules_json as PolicyRuleSetV2,
      signature: String(r.signature),
      kid: String(r.kid),
      valid_until: new Date(String(r.valid_until)).toISOString(),
      published_by: String(r.published_by),
      published_at: new Date(String(r.published_at)).toISOString(),
    };
  }

  async listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM policy_versions WHERE tenant_id = $1 AND environment_id = $2 ORDER BY version DESC`,
      [tenantId, environmentId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      version: Number(r.version),
      digest: String(r.digest),
      rules: r.rules_json as PolicyRuleSetV2,
      signature: String(r.signature),
      kid: String(r.kid),
      valid_until: new Date(String(r.valid_until)).toISOString(),
      published_by: String(r.published_by),
      published_at: new Date(String(r.published_at)).toISOString(),
    }));
  }

  async publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }> {
    return this.runInTx(async (client) => {
      const p = params.policy;
      await client.query(
        `INSERT INTO policy_versions (
          id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
        [p.id, p.tenant_id, p.environment_id, p.version, p.digest, canonicalizeJson(p.rules), p.signature, p.kid, p.valid_until, p.published_by, p.published_at]
      );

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

      const open = await client.query<{ id: string; revision: string; policy_version: string }>(
        `SELECT id, revision, policy_version FROM change_proposals
         WHERE tenant_id = $1 AND environment_id = $2 AND status IN ('PENDING_REVIEW', 'APPROVED') AND policy_version < $3 FOR UPDATE`,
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

      return { invalidatedProposalIds };
    });
  }

  async findIdempotency(
    tenantId: string,
    agentId: string,
    actionScope: string,
    keyHash: string
  ): Promise<{ request_fingerprint: string; proposal_id: string } | null> {
    const res = await this.pool.query<{ request_fingerprint: string; proposal_id: string }>(
      `SELECT request_fingerprint, proposal_id FROM idempotency_records
       WHERE tenant_id = $1 AND agent_id = $2 AND action_scope = $3 AND key_hash = $4`,
      [tenantId, agentId, actionScope, keyHash]
    );
    return res.rows[0] ?? null;
  }

  async createProposalAtomic(input: CreateProposalAtomicInput): Promise<void> {
    await this.runInTx(async (client) => {
      const pr = input.proposal;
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

      await client.query(
        `INSERT INTO idempotency_records (id, tenant_id, agent_id, action_scope, key_hash, request_fingerprint, proposal_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [input.idempotencyId, pr.tenant_id, pr.agent_id, input.actionScope, pr.idempotency_key_hash, pr.request_digest, pr.id, pr.created_at]
      );

      await this.appendAudit(client, input.initialEvent);

      if (input.outboxTask) {
        const ob = input.outboxTask;
        await client.query(
          `INSERT INTO outbox_events (
            id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, 0, NULL, 0, $6, $7)`,
          [ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at]
        );
      }
    });
  }

  async getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null> {
    const res = await this.pool.query(`SELECT * FROM change_proposals WHERE id = $1 AND tenant_id = $2`, [
      proposalId,
      tenantId,
    ]);
    return res.rows[0] ? mapPgProposal(res.rows[0]) : null;
  }

  async listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]> {
    const res = statusFilter
      ? await this.pool.query(`SELECT * FROM change_proposals WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC`, [
          tenantId,
          statusFilter,
        ])
      : await this.pool.query(`SELECT * FROM change_proposals WHERE tenant_id = $1 ORDER BY created_at DESC`, [
          tenantId,
        ]);
    return res.rows.map(mapPgProposal);
  }

  async getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null> {
    const res = await this.pool.query(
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
      redacted_diff: r.redacted_diff_json as ProposalSnapshotRow["redacted_diff"],
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null> {
    const res = await this.pool.query(
      `SELECT * FROM approval_decisions WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [tenantId, proposalId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      decision: r.decision as "approved" | "rejected",
      reviewer_id: String(r.reviewer_id),
      exact_preview_digest: String(r.exact_preview_digest),
      policy_version: Number(r.policy_version),
      artifact_json: r.artifact_json as Record<string, unknown> | null,
      reason: String(r.reason),
      consumed_at: r.consumed_at ? new Date(String(r.consumed_at)).toISOString() : null,
      expires_at: new Date(String(r.expires_at)).toISOString(),
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean> {
    return this.runInTx(async (client) => {
      const sets: string[] = ["status = $1", "revision = revision + 1", "updated_at = $2"];
      const params: unknown[] = [input.nextStatus, input.updatedAt];

      const push = (col: string, val: unknown) => {
        params.push(val);
        sets.push(`${col} = $${params.length}`);
      };

      if (input.terminalReason !== undefined) push("terminal_reason", input.terminalReason);
      if (input.decisionSource !== undefined) push("decision_source", input.decisionSource);
      if (input.reconciliationRequired !== undefined) push("reconciliation_required", input.reconciliationRequired);
      if (input.reconciliationAttempts !== undefined) push("reconciliation_attempts", input.reconciliationAttempts);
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
        await client.query(
          `UPDATE approval_decisions SET consumed_at = $1 WHERE tenant_id = $2 AND proposal_id = $3 AND decision = 'approved' AND consumed_at IS NULL`,
          [input.updatedAt, input.tenantId, input.consumeApprovalProposalId]
        );
      }

      if (input.execution) {
        const ex = input.execution;
        await client.query(
          `INSERT INTO execution_records (
            id, tenant_id, proposal_id, lease_id, epoch, status, receipt_id, affected_row_count, effect_digest, error_code, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [ex.id, ex.tenant_id, ex.proposal_id, ex.lease_id, ex.epoch, ex.status, ex.receipt_id, ex.affected_row_count, ex.effect_digest, ex.error_code, ex.created_at]
        );
      }

      if (input.compensation) {
        const cm = input.compensation;
        await client.query(
          `INSERT INTO compensation_records (
            id, tenant_id, proposal_id, status, changed_columns_json, undo_digest, blocked_reason, actor_id, created_at
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
          [cm.id, cm.tenant_id, cm.proposal_id, cm.status, canonicalizeJson(cm.changed_columns), cm.undo_digest, cm.blocked_reason, cm.actor_id, cm.created_at]
        );
      }

      if (input.completeLeaseId) {
        await client.query(
          `UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = $1 AND lease_id = $2`,
          [input.tenantId, input.completeLeaseId]
        );
      }

      if (input.outboxTask) {
        const ob = input.outboxTask;
        await client.query(
          `INSERT INTO outbox_events (
            id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, 0, NULL, 0, $6, $7)`,
          [ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at]
        );
      }

      await this.appendAudit(client, input.event);
      return true;
    });
  }

  async getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]> {
    const res = aggregateId
      ? await this.pool.query(
          `SELECT * FROM audit_events WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY sequence ASC`,
          [tenantId, aggregateId]
        )
      : await this.pool.query(
          `SELECT * FROM audit_events WHERE tenant_id = $1 ORDER BY occurred_at ASC, sequence ASC`,
          [tenantId]
        );

    return res.rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      event_type: String(r.event_type),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      payload: r.payload_json as Record<string, unknown>,
      prev_hash: r.prev_hash ? String(r.prev_hash) : null,
      digest: String(r.digest),
      occurred_at: new Date(String(r.occurred_at)).toISOString(),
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
    return this.runInTx(async (client) => {
      const claimRes = await client.query(
        `UPDATE outbox_events
         SET delivery_state = 'leased', lease_id = $1, epoch = epoch + 1, lease_expires_at = $2, attempts = attempts + 1
         WHERE id = (
           SELECT o.id FROM outbox_events o
           JOIN environments e ON e.id = o.environment_id AND e.tenant_id = o.tenant_id
           WHERE o.tenant_id = $3 AND o.environment_id = $4 AND o.delivery_state = 'pending' AND o.next_attempt_at <= $5
             AND e.kill_switch_state = FALSE
             AND (e.write_enabled = TRUE OR o.task_type = 'PREVIEW')
           ORDER BY o.created_at ASC LIMIT 1
           FOR UPDATE OF o, e SKIP LOCKED
         )
         RETURNING *`,
        [params.leaseId, params.leaseExpiresAtIso, params.tenantId, params.environmentId, params.nowIso]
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
            artifact_json: appRow.artifact_json as Record<string, unknown> | null,
            reason: String(appRow.reason),
            consumed_at: appRow.consumed_at ? new Date(String(appRow.consumed_at)).toISOString() : null,
            expires_at: new Date(String(appRow.expires_at)).toISOString(),
            created_at: new Date(String(appRow.created_at)).toISOString(),
          }
        : null;

      const outbox: OutboxEventRow = {
        id: String(obRow.id),
        tenant_id: String(obRow.tenant_id),
        environment_id: String(obRow.environment_id),
        proposal_id: String(obRow.proposal_id),
        task_type: obRow.task_type as EdgeTaskType,
        delivery_state: "leased",
        lease_id: params.leaseId,
        epoch: Number(obRow.epoch),
        lease_expires_at: params.leaseExpiresAtIso,
        attempts: Number(obRow.attempts),
        next_attempt_at: new Date(String(obRow.next_attempt_at)).toISOString(),
        created_at: new Date(String(obRow.created_at)).toISOString(),
      };

      return { outbox, proposal, approval };
    });
  }

  async getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null> {
    const res = await this.pool.query(`SELECT * FROM outbox_events WHERE tenant_id = $1 AND lease_id = $2`, [
      tenantId,
      leaseId,
    ]);
    const r = res.rows[0];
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
      lease_expires_at: r.lease_expires_at ? new Date(String(r.lease_expires_at)).toISOString() : null,
      attempts: Number(r.attempts),
      next_attempt_at: new Date(String(r.next_attempt_at)).toISOString(),
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
       VALUES ($1, $2, $3, $1, $4, $5, 'connected')
       ON CONFLICT (id) DO UPDATE SET bundle_version = EXCLUDED.bundle_version, last_heartbeat_at = EXCLUDED.last_heartbeat_at, status = 'connected'`,
      [params.edgeId, params.tenantId, params.environmentId, params.bundleVersion, params.nowIso]
    );
  }

  async insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO webhook_subscriptions (id, tenant_id, url, secret_hash, enabled, created_at) VALUES ($1, $2, $3, $4, true, $5)`,
      [params.id, params.tenantId, params.url, params.secretHash, params.nowIso]
    );
  }

  async sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }> {
    return this.runInTx(async (client) => {
      const expiredIds: string[] = [];
      const reconciliationIds: string[] = [];

      const expRows = await client.query<{ id: string; revision: string }>(
        `SELECT id, revision FROM change_proposals WHERE tenant_id = $1 AND status IN ('PENDING_REVIEW', 'APPROVED') AND expires_at <= $2 FOR UPDATE`,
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

      const staleLeases = await client.query<{
        outbox_id: string;
        proposal_id: string;
        epoch: string;
        environment_id: string;
        revision: string;
        status: string;
        reconciliation_attempts: string;
      }>(
        `SELECT o.id AS outbox_id, o.proposal_id, o.epoch, p.environment_id, p.revision, p.status, p.reconciliation_attempts
         FROM outbox_events o
         JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
         WHERE o.tenant_id = $1 AND o.delivery_state = 'leased' AND o.lease_expires_at <= $2
         FOR UPDATE OF o`,
        [params.tenantId, params.nowIso]
      );

      for (const sl of staleLeases.rows) {
        await client.query(`UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE id = $1 AND tenant_id = $2`, [
          sl.outbox_id,
          params.tenantId,
        ]);
        if (sl.status === "APPLYING" || sl.status === "UNDO_PENDING") {
          const nextAttempts = Number(sl.reconciliation_attempts) + 1;
          await client.query(
            `UPDATE change_proposals SET reconciliation_required = true, reconciliation_attempts = $1, revision = revision + 1, updated_at = $2
             WHERE id = $3 AND tenant_id = $4 AND revision = $5`,
            [nextAttempts, params.nowIso, sl.proposal_id, params.tenantId, Number(sl.revision)]
          );
          const nextAt = new Date(new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs).toISOString();
          await client.query(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
            ) VALUES ($1, $2, $3, $4, 'RECONCILE', 'pending', NULL, $5, NULL, 0, $6, $7)`,
            [randomUUID(), params.tenantId, sl.environment_id, sl.proposal_id, Number(sl.epoch), nextAt, params.nowIso]
          );
          await this.appendAudit(client, {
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
