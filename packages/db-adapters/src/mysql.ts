import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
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

function buildMysqlWhere(cols: string[], values: Record<string, unknown>): { clause: string; params: unknown[] } {
  const parts = cols.map((c) => `${quoteIdent(c, "mysql")} = ?`);
  const params = cols.map((c) => values[c]);
  return { clause: parts.join(" AND "), params };
}

function toMysqlTimestamp(iso: string): string {
  // Format ISO UTC into MySQL DATETIME(6): YYYY-MM-DD HH:MM:SS.ssssss
  return iso.replace("T", " ").replace("Z", "").slice(0, 26);
}

export function createMysqlAdapter(pool: Pool): DatabaseAdapter {
  const capabilities: Capabilities = {
    engine: "mysql",
    supportsSelectForUpdate: true,
    supportsRepeatableRead: true,
    transactionMode: "repeatable_read",
  };

  async function verifyIndexCoverage(conn: Pool | PoolConnection, plan: CompiledPlan): Promise<void> {
    const tableSql = quoteIdent(plan.table, "mysql");
    const [rows] = await conn.query<RowDataPacket[]>(`SHOW INDEX FROM ${tableSql}`);
    const indexedLeadingCols = new Set<string>();
    for (const r of rows) {
      if (Number(r.Seq_in_index) === 1 && typeof r.Column_name === "string") {
        indexedLeadingCols.add(r.Column_name);
      }
    }
    const covered = plan.selectorColumns.some((col) => indexedLeadingCols.has(col));
    if (!covered) {
      throw new HandrailError(
        "SELECTOR_NOT_LOCKS_SAFE",
        `Selector columns [${plan.selectorColumns.join(", ")}] on table '${plan.table}' lack an index prefix for safe InnoDB locking`
      );
    }
  }

  async function selectMatchingRows(
    conn: Pool | PoolConnection,
    plan: CompiledPlan,
    forUpdate: boolean
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "mysql")).join(", ");
    const tableSql = quoteIdent(plan.table, "mysql");
    const orderSql = plan.primaryKey.map((k) => `${quoteIdent(k, "mysql")} ASC`).join(", ");
    const { clause, params } = buildMysqlWhere(plan.selectorColumns, plan.selectorValues);
    const lockSql = forUpdate ? " FOR UPDATE" : "";
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} ORDER BY ${orderSql} LIMIT ?${lockSql}`,
      [...params, plan.maxRows + 1]
    );
    return rows as Array<Record<string, unknown>>;
  }

  async function selectRowsByPks(
    conn: PoolConnection,
    plan: CompiledPlan,
    pkList: Array<Record<string, unknown>>
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "mysql")).join(", ");
    const tableSql = quoteIdent(plan.table, "mysql");
    const out: Array<Record<string, unknown>> = [];
    for (const pkVals of pkList) {
      const { clause, params } = buildMysqlWhere(plan.primaryKey, pkVals);
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} FOR UPDATE`,
        params
      );
      out.push(...(rows as Array<Record<string, unknown>>));
    }
    return out;
  }

  async function insertReceipt(
    conn: PoolConnection,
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
    await conn.query(
      `INSERT INTO handrail_execution_receipt (
        receipt_id, proposal_id, kind, request_digest, target_set_digest,
        affected_count, effect_digest, lease_id, epoch, action_version,
        policy_version, applied_values_json, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        toMysqlTimestamp(lease.executedAtIso),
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
      await verifyIndexCoverage(pool, plan);
      const rows = await selectMatchingRows(pool, plan, false);
      return buildPreviewSnapshot(plan, rows);
    },

    async apply(
      plan: CompiledPlan,
      expected: PreviewSnapshot,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<ApplyOutcome> {
      const conn = await pool.getConnection();
      let commitAttempted = false;
      try {
        await verifyIndexCoverage(conn, plan);
        await conn.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await conn.beginTransaction();

        const lockedRows = await selectMatchingRows(conn, plan, true);
        const check = classifyPreApplyRows(plan, expected, lockedRows);
        if (!check.ok) {
          await conn.rollback();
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
            ? `${quoteIdent(plan.functionSchema, "mysql")}.${quoteIdent(plan.functionName, "mysql")}`
            : quoteIdent(plan.functionName, "mysql");
          for (const row of check.rowsToMutate) {
            const fnArgs = resolveStoredFunctionArgs(plan, lease, row).map((v) =>
              typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v) ? toMysqlTimestamp(v) : v
            );
            const placeholders = fnArgs.map(() => "?").join(", ");
            await conn.query(`CALL ${fnRef}(${placeholders})`, fnArgs);
          }
          const postRows = await selectRowsByPks(
            conn,
            plan,
            check.rowsToMutate.map((r) => r.pkValues)
          );
          if (postRows.length !== check.rowsToMutate.length) {
            throw new Error("Stored procedure postcondition failed: row count mismatch");
          }
          for (const postRow of postRows) {
            for (const col of plan.updateColumns) {
              if (postRow[col] !== plan.updateValues[col]) {
                throw new Error(
                  `Stored procedure postcondition failed: column '${col}' expected '${String(plan.updateValues[col])}', observed '${String(postRow[col])}'`
                );
              }
            }
          }
        } else {
          const tableSql = quoteIdent(plan.table, "mysql");
          const ts = toMysqlTimestamp(lease.executedAtIso);
          for (const row of check.rowsToMutate) {
            const setSql = plan.updateColumns.map((c) => `${quoteIdent(c, "mysql")} = ?`).join(", ");
            const setParams = plan.updateColumns.map((c) => plan.updateValues[c]);
            const { clause, params: pkParams } = buildMysqlWhere(plan.primaryKey, row.pkValues);
            const [res] = await conn.query<ResultSetHeader>(
              `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`,
              [...setParams, ts, ...pkParams]
            );
            // Assert changedRows === 1 for rowsToMutate (without CLIENT_FOUND_ROWS, avoids silent no-op masking)
            if (res.changedRows !== 1) {
              throw new Error(`Expected 1 row changed, got changedRows=${res.changedRows}`);
            }
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const receipt = await insertReceipt(
          conn,
          "apply",
          lease,
          expected.targetSetDigest,
          check.rowsToMutate.length,
          plan.updateValues
        );

        await faultInjector?.check("before_db_commit");
        commitAttempted = true;
        await conn.commit();

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "APPLIED",
          receipt,
          preimageRows: check.preimageRows,
          changedCount: check.rowsToMutate.length,
        };
      } catch (err) {
        if (!commitAttempted) {
          await conn.rollback().catch(() => undefined);
        }
        if (commitAttempted) throw err;
        if (err instanceof HandrailError) {
          return { status: "FAILED", errorCode: err.code, message: err.message };
        }
        const myErr = err as { errno?: number; message: string };
        if (myErr.errno === 1205 || myErr.errno === 1213) {
          return { status: "FAILED", errorCode: "RATE_LIMITED", message: `InnoDB lock/deadlock: ${myErr.message}` };
        }
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: myErr.message };
      } finally {
        conn.release();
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

      const conn = await pool.getConnection();
      let commitAttempted = false;
      try {
        await conn.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await conn.beginTransaction();

        const lockedRows = await selectRowsByPks(
          conn,
          plan,
          preimage.rows.map((r) => r.pkValues)
        );
        const check = classifyUndoRows(plan, preimage, lockedRows);
        if (!check.ok) {
          await conn.rollback();
          return {
            status: "UNDO_BLOCKED",
            reason: check.reason,
            divergedColumns: check.divergedColumns,
          };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "mysql");
        const ts = toMysqlTimestamp(lease.executedAtIso);
        for (const restore of check.restores) {
          const cols = Object.keys(restore.restoreValues).sort();
          const setSql = cols.map((c) => `${quoteIdent(c, "mysql")} = ?`).join(", ");
          const setParams = cols.map((c) => restore.restoreValues[c]);
          const { clause, params: pkParams } = buildMysqlWhere(plan.primaryKey, restore.pkValues);
          const [res] = await conn.query<ResultSetHeader>(
            `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`,
            [...setParams, ts, ...pkParams]
          );
          if (res.changedRows !== 1) {
            throw new Error(`Expected 1 row restored, got changedRows=${res.changedRows}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const targetSetDigest = sha256Canonical(preimage.rows.map((r) => r.pkKey).sort());
        const receipt = await insertReceipt(
          conn,
          "undo",
          lease,
          targetSetDigest,
          check.restores.length,
          preimage.rows[0]?.beforeValues ?? {}
        );

        await faultInjector?.check("before_db_commit");
        commitAttempted = true;
        await conn.commit();

        await faultInjector?.check("after_db_commit_before_sync");
        return { status: "UNDONE", receipt, restoredCount: check.restores.length };
      } catch (err) {
        if (!commitAttempted) {
          await conn.rollback().catch(() => undefined);
        }
        if (commitAttempted) throw err;
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: (err as Error).message };
      } finally {
        conn.release();
      }
    },

    async readReceipt(
      proposalId: string,
      kind: "apply" | "undo",
      requestDigest: string,
      faultInjector?: FaultInjector
    ): Promise<ReceiptRecord | null> {
      await faultInjector?.check("receipt_read_unavailable");
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT receipt_id, proposal_id, kind, request_digest, target_set_digest,
                affected_count, effect_digest, lease_id, epoch, action_version,
                policy_version, applied_values_json, executed_at
         FROM handrail_execution_receipt
         WHERE proposal_id = ? AND kind = ? AND request_digest = ?`,
        [proposalId, kind, requestDigest]
      );
      const row = rows[0];
      if (!row) return null;
      return {
        receiptId: String(row.receipt_id),
        proposalId: String(row.proposal_id),
        kind: row.kind as "apply" | "undo",
        requestDigest: String(row.request_digest),
        targetSetDigest: String(row.target_set_digest),
        affectedCount: Number(row.affected_count),
        effectDigest: String(row.effect_digest),
        leaseId: String(row.lease_id),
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
        const [rows] = await pool.query<RowDataPacket[]>("SELECT VERSION() AS v");
        return { ok: true, serverVersion: String(rows[0]?.v ?? "unknown") };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}
