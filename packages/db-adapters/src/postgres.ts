import type { Pool, PoolClient } from "pg";
import { v4 as uuidv4 } from "uuid";
import { canonicalizeJson } from "@handrail/contracts";
import {
  buildPreviewSnapshot,
  classifyPreApplyRows,
  classifyUndoRows,
  quoteIdent,
  resolveStoredFunctionArgs,
  sha256Canonical,
  type ApplyOutcome,
  type Capabilities,
  type CompiledPlan,
  type DatabaseAdapter,
  type DecryptedPreimage,
  type FaultInjector,
  type LeaseContext,
  type PreviewResult,
  type PreviewSnapshot,
  type ReceiptRecord,
  type UndoOutcome,
} from "./core.js";

export interface PostgresAdapterOptions {
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
}

function buildPgWhere(cols: string[], values: Record<string, unknown>, startIdx = 1): { clause: string; params: unknown[] } {
  const parts = cols.map((c, idx) => `${quoteIdent(c, "postgres")} = $${startIdx + idx}`);
  const params = cols.map((c) => values[c]);
  return { clause: parts.join(" AND "), params };
}

function parsePositiveTimeoutMs(raw: unknown, fallback: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(60_000, Math.max(100, Math.trunc(num)));
}

export function createPostgresAdapter(pool: Pool, opts: PostgresAdapterOptions = {}): DatabaseAdapter {
  const statementTimeoutMs = parsePositiveTimeoutMs(
    opts.statementTimeoutMs ?? process.env.HANDRAIL_DB_STATEMENT_TIMEOUT_MS,
    5000
  );
  const lockTimeoutMs = parsePositiveTimeoutMs(
    opts.lockTimeoutMs ?? process.env.HANDRAIL_DB_LOCK_TIMEOUT_MS,
    1500
  );

  const capabilities: Capabilities = {
    engine: "postgres",
    supportsSelectForUpdate: true,
    supportsRepeatableRead: true,
    transactionMode: "repeatable_read",
  };

  async function selectMatchingRows(
    executor: Pool | PoolClient,
    plan: CompiledPlan,
    forUpdate: boolean
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "postgres")).join(", ");
    const tableSql = quoteIdent(plan.table, "postgres");
    const orderSql = plan.primaryKey.map((k) => `${quoteIdent(k, "postgres")} ASC`).join(", ");
    const { clause, params } = buildPgWhere(plan.selectorColumns, plan.selectorValues, 1);
    const lockSql = forUpdate ? " FOR UPDATE" : "";
    const sql = `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} ORDER BY ${orderSql} LIMIT $${params.length + 1}${lockSql}`;
    const res = await executor.query(sql, [...params, plan.maxRows + 1]);
    return res.rows as Array<Record<string, unknown>>;
  }

  async function selectRowsByPks(
    client: PoolClient,
    plan: CompiledPlan,
    pkList: Array<Record<string, unknown>>
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "postgres")).join(", ");
    const tableSql = quoteIdent(plan.table, "postgres");
    const out: Array<Record<string, unknown>> = [];
    for (const pkVals of pkList) {
      const { clause, params } = buildPgWhere(plan.primaryKey, pkVals, 1);
      const res = await client.query(`SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} FOR UPDATE`, params);
      out.push(...(res.rows as Array<Record<string, unknown>>));
    }
    return out;
  }

  async function insertReceipt(
    client: PoolClient,
    kind: "apply" | "undo",
    lease: LeaseContext,
    targetSetDigest: string,
    affectedCount: number,
    appliedValues: Record<string, unknown>
  ): Promise<ReceiptRecord> {
    const receiptId = uuidv4();
    const effectDigest = sha256Canonical({
      proposalId: lease.proposalId,
      kind,
      affectedCount,
      appliedValues,
      targetSetDigest,
    });
    await client.query(
      `INSERT INTO handrail_execution_receipt (
        receipt_id, proposal_id, kind, request_digest, target_set_digest,
        affected_count, effect_digest, lease_id, epoch, action_version,
        policy_version, applied_values_json, executed_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
      [
        receiptId,
        lease.proposalId,
        kind,
        lease.requestDigest,
        targetSetDigest,
        affectedCount,
        effectDigest,
        lease.leaseId,
        lease.epoch,
        lease.actionVersion,
        lease.policyVersion,
        canonicalizeJson(appliedValues),
        lease.executedAtIso,
      ]
    );
    return {
      receiptId,
      proposalId: lease.proposalId,
      kind,
      requestDigest: lease.requestDigest,
      targetSetDigest,
      affectedCount,
      effectDigest,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      actionVersion: lease.actionVersion,
      policyVersion: lease.policyVersion,
      appliedValues,
      executedAt: lease.executedAtIso,
    };
  }

  return {
    capabilities,

    async preview(plan: CompiledPlan): Promise<PreviewResult> {
      const rows = await selectMatchingRows(pool, plan, false);
      return buildPreviewSnapshot(plan, rows);
    },

    async apply(
      plan: CompiledPlan,
      expected: PreviewSnapshot,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<ApplyOutcome> {
      const client = await pool.connect();
      let commitAttempted = false;
      try {
        await client.query("BEGIN");
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query(`SET LOCAL statement_timeout = '${Math.trunc(statementTimeoutMs)}ms'`);
        await client.query(`SET LOCAL lock_timeout = '${Math.trunc(lockTimeoutMs)}ms'`);

        const lockedRows = await selectMatchingRows(client, plan, true);
        const check = classifyPreApplyRows(plan, expected, lockedRows);
        if (!check.ok) {
          await client.query("ROLLBACK");
          if (check.kind === "ROW_LIMIT_EXCEEDED") {
            return { status: "ROW_LIMIT_EXCEEDED", observedCount: check.observedCount };
          }
          return { status: "STALE", reason: check.reason };
        }

        await faultInjector?.check("before_update");

        if (plan.executionMode === "stored_function") {
          if (!plan.functionName) {
            throw new Error("Stored function execution requires functionName");
          }
          const fnRef = plan.functionSchema
            ? `${quoteIdent(plan.functionSchema, "postgres")}.${quoteIdent(plan.functionName, "postgres")}`
            : quoteIdent(plan.functionName, "postgres");
          for (const row of check.rowsToMutate) {
            const fnArgs = resolveStoredFunctionArgs(plan, lease, row);
            const placeholders = fnArgs.map((_, idx) => `$${idx + 1}`).join(", ");
            await client.query(`SELECT * FROM ${fnRef}(${placeholders})`, fnArgs);
          }
          // Independent postcondition readback inside the same transaction
          const postRows = await selectRowsByPks(
            client,
            plan,
            check.rowsToMutate.map((r) => r.pkValues)
          );
          if (postRows.length !== check.rowsToMutate.length) {
            throw new Error("Stored function postcondition failed: row count mismatch after execution");
          }
          for (const postRow of postRows) {
            for (const col of plan.updateColumns) {
              if (postRow[col] !== plan.updateValues[col]) {
                throw new Error(
                  `Stored function postcondition failed: column '${col}' expected '${String(plan.updateValues[col])}', observed '${String(postRow[col])}'`
                );
              }
            }
          }
        } else {
          const tableSql = quoteIdent(plan.table, "postgres");
          for (const row of check.rowsToMutate) {
            const setSql = plan.updateColumns
              .map((c, idx) => `${quoteIdent(c, "postgres")} = $${idx + 1}`)
              .join(", ");
            const setParams = plan.updateColumns.map((c) => plan.updateValues[c]);
            const tsIdx = setParams.length + 1;
            const { clause, params: pkParams } = buildPgWhere(plan.primaryKey, row.pkValues, tsIdx + 1);
            const res = await client.query(
              `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = $${tsIdx} WHERE ${clause}`,
              [...setParams, lease.executedAtIso, ...pkParams]
            );
            if ((res.rowCount ?? 0) !== 1) {
              throw new Error(`Expected 1 row updated, got ${res.rowCount}`);
            }
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const receipt = await insertReceipt(
          client,
          "apply",
          lease,
          expected.targetSetDigest,
          check.rowsToMutate.length,
          plan.updateValues
        );

        await faultInjector?.check("before_db_commit");
        commitAttempted = true;
        await client.query("COMMIT");

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "APPLIED",
          receipt,
          preimageRows: check.preimageRows,
          changedCount: check.rowsToMutate.length,
        };
      } catch (err) {
        if (!commitAttempted) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        if (commitAttempted) throw err;
        const pgErr = err as { code?: string; message: string };
        if (pgErr.code === "40001") {
          return {
            status: "STALE",
            reason: `Concurrent update conflict under REPEATABLE READ (${pgErr.code}): ${pgErr.message}`,
          };
        }
        if (pgErr.code === "55P03" || pgErr.code === "40P01") {
          return {
            status: "FAILED",
            errorCode: "RATE_LIMITED",
            message: `Lock/deadlock failure (${pgErr.code}): ${pgErr.message}`,
          };
        }
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: pgErr.message };
      } finally {
        client.release();
      }
    },

    async undo(
      plan: CompiledPlan,
      preimage: DecryptedPreimage,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<UndoOutcome> {
      if (plan.undoMode === "none") {
        return { status: "FAILED", errorCode: "UNDO_NOT_ALLOWED", message: "Undo is disabled for this action" };
      }
      if (plan.executionMode === "stored_function") {
        return {
          status: "FAILED",
          errorCode: "UNDO_NOT_ALLOWED",
          message: "Stored function actions cannot use direct table undo",
        };
      }

      const client = await pool.connect();
      let commitAttempted = false;
      try {
        await client.query("BEGIN");
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query(`SET LOCAL statement_timeout = '${Math.trunc(statementTimeoutMs)}ms'`);
        await client.query(`SET LOCAL lock_timeout = '${Math.trunc(lockTimeoutMs)}ms'`);

        const lockedRows = await selectRowsByPks(
          client,
          plan,
          preimage.rows.map((r) => r.pkValues)
        );
        const check = classifyUndoRows(plan, preimage, lockedRows);
        if (!check.ok) {
          await client.query("ROLLBACK");
          return {
            status: "UNDO_BLOCKED",
            reason: check.reason,
            divergedColumns: check.divergedColumns,
          };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "postgres");
        for (const restore of check.restores) {
          const cols = Object.keys(restore.restoreValues).sort();
          const setSql = cols.map((c, idx) => `${quoteIdent(c, "postgres")} = $${idx + 1}`).join(", ");
          const setParams = cols.map((c) => restore.restoreValues[c]);
          const tsIdx = setParams.length + 1;
          const { clause, params: pkParams } = buildPgWhere(plan.primaryKey, restore.pkValues, tsIdx + 1);
          const res = await client.query(
            `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = $${tsIdx} WHERE ${clause}`,
            [...setParams, lease.executedAtIso, ...pkParams]
          );
          if ((res.rowCount ?? 0) !== 1) {
            throw new Error(`Expected 1 row restored, got ${res.rowCount}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const targetSetDigest = sha256Canonical(preimage.rows.map((r) => r.pkKey).sort());
        const receipt = await insertReceipt(
          client,
          "undo",
          lease,
          targetSetDigest,
          check.restores.length,
          preimage.rows[0]?.beforeValues ?? {}
        );

        await faultInjector?.check("before_db_commit");
        commitAttempted = true;
        await client.query("COMMIT");

        await faultInjector?.check("after_db_commit_before_sync");
        return { status: "UNDONE", receipt, restoredCount: check.restores.length };
      } catch (err) {
        if (!commitAttempted) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        if (commitAttempted) throw err;
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: (err as Error).message };
      } finally {
        client.release();
      }
    },

    async readReceipt(
      proposalId: string,
      kind: "apply" | "undo",
      requestDigest: string,
      faultInjector?: FaultInjector
    ): Promise<ReceiptRecord | null> {
      await faultInjector?.check("receipt_read_unavailable");
      const res = await pool.query(
        `SELECT receipt_id, proposal_id, kind, request_digest, target_set_digest,
                affected_count, effect_digest, lease_id, epoch, action_version,
                policy_version, applied_values_json, executed_at
         FROM handrail_execution_receipt
         WHERE proposal_id = $1 AND kind = $2 AND request_digest = $3`,
        [proposalId, kind, requestDigest]
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        receiptId: row.receipt_id,
        proposalId: row.proposal_id,
        kind: row.kind,
        requestDigest: row.request_digest,
        targetSetDigest: row.target_set_digest,
        affectedCount: Number(row.affected_count),
        effectDigest: row.effect_digest,
        leaseId: row.lease_id,
        epoch: Number(row.epoch),
        actionVersion: Number(row.action_version),
        policyVersion: Number(row.policy_version),
        appliedValues: typeof row.applied_values_json === "string"
          ? (JSON.parse(row.applied_values_json) as Record<string, unknown>)
          : (row.applied_values_json as Record<string, unknown>),
        executedAt: String(row.executed_at),
      };
    },

    async healthCheck() {
      try {
        const res = await pool.query<{ server_version: string }>("SHOW server_version");
        return { ok: true, serverVersion: res.rows[0]?.server_version };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export interface ReadOnlyRoleProbe {
  name: string;
  passed: boolean;
  code?: string;
  detail: string;
}

/**
 * PILOT-SHADOW-002: Database-enforced read-only boundary verifier for partner
 * PostgreSQL shadow roles. Checks approved SELECT, PII column privileges and
 * effective write privileges using catalog/privilege metadata only. This is
 * deliberately non-mutating and safe to run against a partner database.
 */
export async function verifyReadOnlyPostgresRole(pool: Pool): Promise<{
  ok: boolean;
  probes: ReadOnlyRoleProbe[];
}> {
  const probes: ReadOnlyRoleProbe[] = [];

  try {
    const res = await pool.query(
      `SELECT customer_id, support_tier, version, updated_at FROM public.customers LIMIT 1`
    );
    probes.push({
      name: "approved_snapshot_select",
      passed: true,
      detail: `SELECT succeeded (${res.rowCount ?? 0} row(s) sampled)`,
    });
  } catch (err) {
    const pgErr = err as { code?: string; message?: string };
    probes.push({
      name: "approved_snapshot_select",
      passed: false,
      code: pgErr.code,
      detail: pgErr.message ?? "SELECT failed",
    });
  }

  // Never read PII columns during a partner preflight. Inspect effective
  // column privileges instead, so a misconfigured role cannot exfiltrate PII
  // merely because the verification command was run.
  const piiPrivileges = await pool.query<{
    can_read_email: boolean;
    can_read_phone: boolean;
    can_read_payment_reference: boolean;
  }>(
    `SELECT
       has_column_privilege(current_user, 'public.customers', 'email', 'SELECT') AS can_read_email,
       has_column_privilege(current_user, 'public.customers', 'phone', 'SELECT') AS can_read_phone,
       has_column_privilege(current_user, 'public.customers', 'payment_reference', 'SELECT') AS can_read_payment_reference`
  );
  const pii = piiPrivileges.rows[0];
  const piiDenied = Boolean(pii) && !pii.can_read_email && !pii.can_read_phone && !pii.can_read_payment_reference;
  probes.push({
    name: "pii_column_select_denied",
    passed: piiDenied,
    detail: piiDenied ? "Effective SELECT privilege is absent for email, phone and payment_reference" : `PII SELECT privilege detected: ${JSON.stringify(pii)}`,
  });

  // Check effective privileges without issuing any mutation statement.
  // This function is intentionally safe to run against a real partner DSN.
  const dmlPrivileges = await pool.query<{
    can_insert: boolean;
    can_update_table: boolean;
    can_delete: boolean;
    can_truncate: boolean;
    can_reference: boolean;
    can_trigger: boolean;
    can_insert_columns: boolean;
    can_update_columns: boolean;
    can_reference_columns: boolean;
  }>(
    `SELECT
       has_table_privilege(current_user, 'public.customers', 'INSERT') AS can_insert,
       has_table_privilege(current_user, 'public.customers', 'UPDATE') AS can_update_table,
       has_table_privilege(current_user, 'public.customers', 'DELETE') AS can_delete,
       has_table_privilege(current_user, 'public.customers', 'TRUNCATE') AS can_truncate,
       has_table_privilege(current_user, 'public.customers', 'REFERENCES') AS can_reference,
       has_table_privilege(current_user, 'public.customers', 'TRIGGER') AS can_trigger,
       COALESCE((SELECT bool_or(has_column_privilege(current_user, 'public.customers', a.attname, 'INSERT'))
                   FROM pg_attribute a
                   JOIN pg_class c ON c.oid = a.attrelid
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'customers'
                    AND a.attnum > 0 AND NOT a.attisdropped), false) AS can_insert_columns,
       COALESCE((SELECT bool_or(has_column_privilege(current_user, 'public.customers', a.attname, 'UPDATE'))
                   FROM pg_attribute a
                   JOIN pg_class c ON c.oid = a.attrelid
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'customers'
                    AND a.attnum > 0 AND NOT a.attisdropped), false) AS can_update_columns,
       COALESCE((SELECT bool_or(has_column_privilege(current_user, 'public.customers', a.attname, 'REFERENCES'))
                   FROM pg_attribute a
                   JOIN pg_class c ON c.oid = a.attrelid
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'customers'
                    AND a.attnum > 0 AND NOT a.attisdropped), false) AS can_reference_columns`
  );
  const dml = dmlPrivileges.rows[0];
  const noDml = Boolean(dml) && !Object.values(dml).some(Boolean);
  probes.push({
    name: "effective_dml_privileges_denied",
    passed: noDml,
    detail: noDml ? "No effective INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER privileges on customers" : `Effective target write privileges detected: ${JSON.stringify(dml)}`,
  });

  const roleRes = await pool.query<{
    rolsuper: boolean; rolinherit: boolean; rolcreaterole: boolean;
    rolcreatedb: boolean; rolreplication: boolean; rolbypassrls: boolean;
  }>(
    `SELECT rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
       FROM pg_roles WHERE rolname = current_user`
  );
  const role = roleRes.rows[0];
  const roleSafe = Boolean(role) &&
    !role.rolsuper && !role.rolinherit && !role.rolcreaterole &&
    !role.rolcreatedb && !role.rolreplication && !role.rolbypassrls;
  probes.push({
    name: "restricted_login_role_attributes",
    passed: roleSafe,
    detail: roleSafe ? "Login role has no superuser, create, replication, bypass-RLS or inherit attributes" : "Role missing or has unsafe attributes",
  });

  const memberships = await pool.query<{ parent_role: string; inherit_option: boolean; set_option: boolean }>(
    `SELECT parent.rolname AS parent_role, m.inherit_option, m.set_option
       FROM pg_auth_members m
       JOIN pg_roles member_role ON member_role.oid = m.member
       JOIN pg_roles parent ON parent.oid = m.roleid
      WHERE member_role.rolname = current_user`
  );
  probes.push({
    name: "zero_role_memberships",
    passed: memberships.rows.length === 0,
    detail: memberships.rows.length === 0 ? "No parent-role memberships or SET ROLE paths" : `Unexpected memberships: ${JSON.stringify(memberships.rows)}`,
  });

  const ownership = await pool.query<{
    owns_database: boolean; owned_schema_count: number; owned_relation_count: number;
  }>(
    `SELECT
       EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
                WHERE d.datname = current_database() AND r.rolname = current_user) AS owns_database,
       (SELECT count(*)::int FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner
         WHERE r.rolname = current_user) AS owned_schema_count,
       (SELECT count(*)::int FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
         WHERE r.rolname = current_user) AS owned_relation_count`
  );
  const owned = ownership.rows[0];
  const ownsNothing = Boolean(owned) && !owned.owns_database &&
    Number(owned.owned_schema_count) === 0 && Number(owned.owned_relation_count) === 0;
  probes.push({
    name: "zero_database_schema_object_ownership",
    passed: ownsNothing,
    detail: ownsNothing ? "Role owns no database, schema or relation" : `Unexpected ownership: ${JSON.stringify(owned)}`,
  });

  const createPrivileges = await pool.query<{ database_create: boolean; public_schema_create: boolean }>(
    `SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
            has_schema_privilege(current_user, 'public', 'CREATE') AS public_schema_create`
  );
  const canCreate = createPrivileges.rows[0];
  const noCreate = Boolean(canCreate) && !canCreate.database_create && !canCreate.public_schema_create;
  probes.push({
    name: "no_database_or_public_schema_create",
    passed: noCreate,
    detail: noCreate ? "No database/schema CREATE privilege" : `Unexpected CREATE privileges: ${JSON.stringify(canCreate)}`,
  });

  const roSetting = await pool.query<{ default_transaction_read_only?: string }>(
    `SHOW default_transaction_read_only`
  );
  const settingVal = Object.values(roSetting.rows[0] ?? {})[0];
  probes.push({
    name: "default_transaction_read_only_on",
    passed: settingVal === "on",
    detail: `default_transaction_read_only=${String(settingVal ?? "unknown")}`,
  });

  const writeGrants = await pool.query<{ privilege_type: string; table_name: string }>(
    `SELECT privilege_type, table_name
       FROM information_schema.role_table_grants
      WHERE grantee IN (current_user, 'PUBLIC')
        AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')`
  );
  probes.push({
    name: "zero_write_table_grants",
    passed: writeGrants.rows.length === 0,
    detail:
      writeGrants.rows.length === 0
        ? "Zero write grants observed in information_schema.role_table_grants"
        : `Found write grants: ${JSON.stringify(writeGrants.rows)}`,
  });

  return { ok: probes.every((p) => p.passed), probes };
}