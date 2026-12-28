import { createRequire } from "node:module";
import { v4 as uuidv4 } from "uuid";
import { canonicalizeJson } from "@handrail/contracts";
import {
  buildPreviewSnapshot,
  classifyPreApplyRows,
  classifyUndoRows,
  quoteIdent,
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

type SQLInputValue = string | number | bigint | Uint8Array | null;

export interface SqliteStatementLike {
  all(...params: SQLInputValue[]): unknown[];
  get(...params: SQLInputValue[]): unknown;
  run(...params: SQLInputValue[]): { changes: number | bigint };
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

const require = createRequire(import.meta.url);

function loadSqlite(): { DatabaseSync: new (path: string) => SqliteDatabaseLike } {
  return require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabaseLike };
}

export function openSqliteConnection(filename: string): SqliteDatabaseLike {
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

function toSqlParam(v: unknown): SQLInputValue {
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "bigint") {
    return v;
  }
  if (typeof v === "boolean") {
    return v ? 1 : 0;
  }
  return JSON.stringify(v);
}

function buildWhere(cols: string[], values: Record<string, unknown>): { clause: string; params: SQLInputValue[] } {
  const parts = cols.map((c) => `${quoteIdent(c, "sqlite")} = ?`);
  const params = cols.map((c) => toSqlParam(values[c]));
  return { clause: parts.join(" AND "), params };
}

export function createSqliteAdapter(db: SqliteDatabaseLike): DatabaseAdapter {
  const capabilities: Capabilities = {
    engine: "sqlite",
    supportsSelectForUpdate: false,
    supportsRepeatableRead: false,
    transactionMode: "immediate",
  };

  function selectMatchingRows(plan: CompiledPlan): Array<Record<string, unknown>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "sqlite")).join(", ");
    const tableSql = quoteIdent(plan.table, "sqlite");
    const orderSql = plan.primaryKey.map((k) => `${quoteIdent(k, "sqlite")} ASC`).join(", ");
    const { clause, params } = buildWhere(plan.selectorColumns, plan.selectorValues);
    const sql = `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} ORDER BY ${orderSql} LIMIT ?`;
    return db.prepare(sql).all(...params, plan.maxRows + 1) as Array<Record<string, unknown>>;
  }

  function selectRowsByPks(
    plan: CompiledPlan,
    pkList: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "sqlite")).join(", ");
    const tableSql = quoteIdent(plan.table, "sqlite");
    const out: Array<Record<string, unknown>> = [];
    for (const pkVals of pkList) {
      const { clause, params } = buildWhere(plan.primaryKey, pkVals);
      const rows = db
        .prepare(`SELECT ${colsSql} FROM ${tableSql} WHERE ${clause}`)
        .all(...params) as Array<Record<string, unknown>>;
      out.push(...rows);
    }
    return out;
  }

  function insertReceipt(
    kind: "apply" | "undo",
    lease: LeaseContext,
    targetSetDigest: string,
    affectedCount: number,
    appliedValues: Record<string, unknown>
  ): ReceiptRecord {
    const receiptId = uuidv4();
    const effectDigest = sha256Canonical({
      proposalId: lease.proposalId,
      kind,
      affectedCount,
      appliedValues,
      targetSetDigest,
    });
    db.prepare(
      `INSERT INTO handrail_execution_receipt (
        receipt_id, proposal_id, kind, request_digest, target_set_digest,
        affected_count, effect_digest, lease_id, epoch, action_version,
        policy_version, applied_values_json, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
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
      lease.executedAtIso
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
      const rows = selectMatchingRows(plan);
      return buildPreviewSnapshot(plan, rows);
    },

    async apply(
      plan: CompiledPlan,
      expected: PreviewSnapshot,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<ApplyOutcome> {
      if (plan.executionMode === "stored_function") {
        return {
          status: "FAILED",
          errorCode: "INVALID_REQUEST",
          message: "SQLite target adapter does not support stored_function execution mode",
        };
      }
      db.exec("BEGIN IMMEDIATE");
      let commitAttempted = false;
      try {
        const lockedRows = selectMatchingRows(plan);
        const check = classifyPreApplyRows(plan, expected, lockedRows);
        if (!check.ok) {
          db.exec("ROLLBACK");
          if (check.kind === "ROW_LIMIT_EXCEEDED") {
            return { status: "ROW_LIMIT_EXCEEDED", observedCount: check.observedCount };
          }
          return { status: "STALE", reason: check.reason };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "sqlite");
        const setSql = plan.updateColumns.map((c) => `${quoteIdent(c, "sqlite")} = ?`).join(", ");
        const setParams = plan.updateColumns.map((c) => toSqlParam(plan.updateValues[c]));

        for (const row of check.rowsToMutate) {
          const { clause, params: pkParams } = buildWhere(plan.primaryKey, row.pkValues);
          const stmt = db.prepare(
            `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`
          );
          const res = stmt.run(...setParams, lease.executedAtIso, ...pkParams);
          if (res.changes !== 1) {
            throw new Error(`Expected 1 row updated, got ${res.changes}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const receipt = insertReceipt(
          "apply",
          lease,
          expected.targetSetDigest,
          check.rowsToMutate.length,
          plan.updateValues
        );

        await faultInjector?.check("before_db_commit");
        commitAttempted = true;
        db.exec("COMMIT");

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "APPLIED",
          receipt,
          preimageRows: check.preimageRows,
          changedCount: check.rowsToMutate.length,
        };
      } catch (err) {
        if (!commitAttempted) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback errors
          }
        }
        if (commitAttempted) {
          throw err;
        }
        return {
          status: "FAILED",
          errorCode: "INTERNAL_ERROR",
          message: (err as Error).message,
        };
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

      db.exec("BEGIN IMMEDIATE");
      let commitAttempted = false;
      try {
        const currentRows = selectRowsByPks(
          plan,
          preimage.rows.map((r) => r.pkValues)
        );
        const check = classifyUndoRows(plan, preimage, currentRows);
        if (!check.ok) {
          db.exec("ROLLBACK");
          return {
            status: "UNDO_BLOCKED",
            reason: check.reason,
            divergedColumns: check.divergedColumns,
          };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "sqlite");
        for (const restore of check.restores) {
          const cols = Object.keys(restore.restoreValues).sort();
          const setSql = cols.map((c) => `${quoteIdent(c, "sqlite")} = ?`).join(", ");
          const setParams = cols.map((c) => toSqlParam(restore.restoreValues[c]));
          const { clause, params: pkParams } = buildWhere(plan.primaryKey, restore.pkValues);
          const res = db
            .prepare(`UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`)
            .run(...setParams, lease.executedAtIso, ...pkParams);
          if (res.changes !== 1) {
            throw new Error(`Expected 1 row restored, got ${res.changes}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const targetSetDigest = sha256Canonical(preimage.rows.map((r) => r.pkKey).sort());
        const receipt = insertReceipt(
          "undo",
          lease,
          targetSetDigest,
          check.restores.length,
          preimage.rows[0]?.beforeValues ?? {}
        );

        await faultInjector?.check("before_db_commit");
        commitAttempted = true;
        db.exec("COMMIT");

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "UNDONE",
          receipt,
          restoredCount: check.restores.length,
        };
      } catch (err) {
        if (!commitAttempted) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback errors
          }
        }
        if (commitAttempted) throw err;
        return {
          status: "FAILED",
          errorCode: "INTERNAL_ERROR",
          message: (err as Error).message,
        };
      }
    },

    async readReceipt(
      proposalId: string,
      kind: "apply" | "undo",
      requestDigest: string,
      faultInjector?: FaultInjector
    ): Promise<ReceiptRecord | null> {
      await faultInjector?.check("receipt_read_unavailable");
      const row = db
        .prepare(
          `SELECT receipt_id, proposal_id, kind, request_digest, target_set_digest,
                  affected_count, effect_digest, lease_id, epoch, action_version,
                  policy_version, applied_values_json, executed_at
           FROM handrail_execution_receipt
           WHERE proposal_id = ? AND kind = ? AND request_digest = ?`
        )
        .get(proposalId, kind, requestDigest) as
        | {
            receipt_id: string;
            proposal_id: string;
            kind: "apply" | "undo";
            request_digest: string;
            target_set_digest: string;
            affected_count: number;
            effect_digest: string;
            lease_id: string;
            epoch: number;
            action_version: number;
            policy_version: number;
            applied_values_json: string;
            executed_at: string;
          }
        | undefined;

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
        appliedValues: JSON.parse(row.applied_values_json) as Record<string, unknown>,
        executedAt: row.executed_at,
      };
    },

    async healthCheck() {
      try {
        const row = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
        return { ok: true, serverVersion: row.v };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}
