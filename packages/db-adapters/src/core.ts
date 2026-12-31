import { createHash } from "node:crypto";
import { canonicalizeJson, HandrailError, type CanonicalErrorCode } from "@handrail/contracts";
import type { ActionDefinition, ActionRegistry } from "@handrail/action-contracts";

export type Engine = "sqlite" | "postgres" | "mysql";

export interface Capabilities {
  engine: Engine;
  supportsSelectForUpdate: boolean;
  supportsRepeatableRead: boolean;
  transactionMode: "immediate" | "repeatable_read";
}

export interface CompiledPlan {
  action: string;
  actionVersion: number;
  connection: string;
  table: string;
  primaryKey: string[];
  selectorColumns: string[];
  selectorValues: Record<string, string | number>;
  updateColumns: string[];
  updateValues: Record<string, unknown>;
  readColumns: string[];
  maxRows: number;
  undoMode: "conditional_restore_changed_columns" | "none";
  executionMode: "table_update" | "stored_function";
  functionSchema?: string;
  functionName?: string;
  argumentOrder?: string[];
}

export interface SnapshotRow {
  pkKey: string;
  pkValues: Record<string, unknown>;
  rowDigest: string;
  values: Record<string, unknown>;
}

export interface PreviewSnapshot {
  rowCount: number;
  pkSet: string[];
  targetSetDigest: string;
  rows: SnapshotRow[];
}

export type PreviewResult =
  | { status: "OK"; snapshot: PreviewSnapshot }
  | { status: "ZERO_MATCH" }
  | { status: "ROW_LIMIT_EXCEEDED"; observedCount: number };

export interface LeaseContext {
  proposalId: string;
  requestDigest: string;
  actionVersion: number;
  policyVersion: number;
  leaseId: string;
  epoch: number;
  executedAtIso: string;
}

export interface PreimageRow {
  pkKey: string;
  pkValues: Record<string, unknown>;
  beforeValues: Record<string, unknown>;
  appliedValues: Record<string, unknown>;
}

export interface DecryptedPreimage {
  proposalId: string;
  actionVersion: number;
  rows: PreimageRow[];
}

export interface ReceiptRecord {
  receiptId: string;
  proposalId: string;
  kind: "apply" | "undo";
  requestDigest: string;
  targetSetDigest: string;
  affectedCount: number;
  effectDigest: string;
  leaseId: string;
  epoch: number;
  actionVersion: number;
  policyVersion: number;
  appliedValues: Record<string, unknown>;
  executedAt: string;
}

export type ApplyOutcome =
  | { status: "APPLIED"; receipt: ReceiptRecord; preimageRows: PreimageRow[]; changedCount: number }
  | { status: "STALE"; reason: string }
  | { status: "ROW_LIMIT_EXCEEDED"; observedCount: number }
  | { status: "FAILED"; errorCode: CanonicalErrorCode; message: string };

export type UndoOutcome =
  | { status: "UNDONE"; receipt: ReceiptRecord; restoredCount: number }
  | { status: "UNDO_BLOCKED"; reason: string; divergedColumns: string[] }
  | { status: "FAILED"; errorCode: CanonicalErrorCode; message: string };

export type FailpointPhase =
  | "before_update"
  | "before_receipt_insert"
  | "before_db_commit"
  | "after_db_commit_before_sync"
  | "after_journal_intent_before_target"
  | "after_target_commit_before_local_outbox"
  | "after_local_outbox_before_cp_flush"
  | "receipt_read_unavailable"
  | "bundle_stale"
  | "kill_switch_mid_flight"
  | "control_plane_unreachable";

export interface FaultInjector {
  check(phase: FailpointPhase): Promise<void> | void;
}

export interface DatabaseAdapter {
  readonly capabilities: Capabilities;
  preview(plan: CompiledPlan): Promise<PreviewResult>;
  apply(
    plan: CompiledPlan,
    expected: PreviewSnapshot,
    lease: LeaseContext,
    faultInjector?: FaultInjector
  ): Promise<ApplyOutcome>;
  undo(
    plan: CompiledPlan,
    preimage: DecryptedPreimage,
    lease: LeaseContext,
    faultInjector?: FaultInjector
  ): Promise<UndoOutcome>;
  readReceipt(
    proposalId: string,
    kind: "apply" | "undo",
    requestDigest: string,
    faultInjector?: FaultInjector
  ): Promise<ReceiptRecord | null>;
  healthCheck(): Promise<{ ok: boolean; serverVersion?: string; error?: string }>;
}

const SAFE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function assertSafeIdentifier(ident: string): string {
  if (!SAFE_IDENT_RE.test(ident)) {
    throw new HandrailError("INVALID_REQUEST", `Unsafe SQL identifier '${ident}'`);
  }
  return ident;
}

export function quoteIdent(ident: string, engine: Engine): string {
  const safe = assertSafeIdentifier(ident);
  return engine === "mysql" ? `\`${safe}\`` : `"${safe}"`;
}

export function compileActionPlan(
  def: ActionDefinition,
  rawParameters: Record<string, unknown>,
  registry: ActionRegistry
): CompiledPlan {
  const { selectorValues, updateValues } = registry.validateParameters(def, rawParameters);
  const selectorColumns = Object.keys(selectorValues).sort();
  const updateColumns = Object.keys(updateValues).sort();

  const colSet = new Set<string>([
    ...def.target.primary_key,
    ...selectorColumns,
    ...(def.target.concurrency_columns ?? []),
    ...def.sensitivity.display_columns,
    ...updateColumns,
  ]);

  return {
    action: def.action,
    actionVersion: def.version,
    connection: def.connection,
    table: assertSafeIdentifier(def.target.table),
    primaryKey: def.target.primary_key.map(assertSafeIdentifier),
    selectorColumns,
    selectorValues,
    updateColumns,
    updateValues,
    readColumns: [...colSet].sort(),
    maxRows: def.limits.max_rows,
    undoMode: def.undo.mode,
    executionMode: def.target.execution_mode ?? "table_update",
    ...(def.target.function_schema ? { functionSchema: assertSafeIdentifier(def.target.function_schema) } : {}),
    ...(def.target.function_name ? { functionName: assertSafeIdentifier(def.target.function_name) } : {}),
    ...(def.target.argument_order ? { argumentOrder: [...def.target.argument_order] } : {}),
  };
}

export function resolveStoredFunctionArgs(
  plan: CompiledPlan,
  lease: LeaseContext,
  row: SnapshotRow
): unknown[] {
  if (!plan.argumentOrder || plan.argumentOrder.length === 0) {
    throw new HandrailError("INVALID_REQUEST", "Stored function execution requires argumentOrder");
  }
  return plan.argumentOrder.map((token) => {
    if (token === "$proposal_id") return lease.proposalId;
    if (token === "$request_digest") return lease.requestDigest;
    if (token === "$expected_version") return row.values.version ?? null;
    if (token === "$executed_at") return lease.executedAtIso;
    if (token in plan.selectorValues) return plan.selectorValues[token];
    if (token in plan.updateValues) return plan.updateValues[token];
    if (token in row.pkValues) return row.pkValues[token];
    throw new HandrailError("INVALID_REQUEST", `Unknown stored function argument '${token}'`);
  });
}

export function serializePk(row: Record<string, unknown>, primaryKey: string[]): string {
  return canonicalizeJson(primaryKey.map((col) => row[col]));
}

export function pickColumns(row: Record<string, unknown>, cols: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const col of cols) {
    if (col in row) out[col] = row[col];
  }
  return out;
}

export function sha256Canonical(val: unknown): string {
  return createHash("sha256").update(canonicalizeJson(val), "utf8").digest("hex");
}

export function canonicalValueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "boolean" && (b === 0 || b === 1)) return (a ? 1 : 0) === b;
  if (typeof b === "boolean" && (a === 0 || a === 1)) return (b ? 1 : 0) === a;
  return canonicalizeJson(a) === canonicalizeJson(b);
}

export function buildPreviewSnapshot(plan: CompiledPlan, rawRows: Array<Record<string, unknown>>): PreviewResult {
  if (rawRows.length === 0) {
    return { status: "ZERO_MATCH" };
  }
  if (rawRows.length > plan.maxRows) {
    return { status: "ROW_LIMIT_EXCEEDED", observedCount: rawRows.length };
  }

  const rows: SnapshotRow[] = rawRows
    .map((raw) => {
      const pkValues = pickColumns(raw, plan.primaryKey);
      const pkKey = serializePk(raw, plan.primaryKey);
      const values = pickColumns(raw, plan.readColumns);
      return {
        pkKey,
        pkValues,
        rowDigest: sha256Canonical(values),
        values,
      };
    })
    .sort((a, b) => a.pkKey.localeCompare(b.pkKey));

  const pkSet = rows.map((r) => r.pkKey);
  const targetSetDigest = sha256Canonical(pkSet);

  return {
    status: "OK",
    snapshot: {
      rowCount: rows.length,
      pkSet,
      targetSetDigest,
      rows,
    },
  };
}

export function classifyPreApplyRows(
  plan: CompiledPlan,
  expected: PreviewSnapshot,
  lockedRows: Array<Record<string, unknown>>
):
  | { ok: false; kind: "STALE"; reason: string }
  | { ok: false; kind: "ROW_LIMIT_EXCEEDED"; observedCount: number }
  | {
      ok: true;
      rowsToMutate: SnapshotRow[];
      noopRows: SnapshotRow[];
      preimageRows: PreimageRow[];
    } {
  const current = buildPreviewSnapshot(plan, lockedRows);
  if (current.status === "ZERO_MATCH") {
    return { ok: false, kind: "STALE", reason: "Previously matched target row(s) disappeared before apply" };
  }
  if (current.status === "ROW_LIMIT_EXCEEDED") {
    return { ok: false, kind: "ROW_LIMIT_EXCEEDED", observedCount: current.observedCount };
  }

  if (current.snapshot.targetSetDigest !== expected.targetSetDigest) {
    return {
      ok: false,
      kind: "STALE",
      reason: "Target PK set changed since preview (missing or newly matching phantom row detected)",
    };
  }

  const expectedByPk = new Map(expected.rows.map((r) => [r.pkKey, r]));
  const rowsToMutate: SnapshotRow[] = [];
  const noopRows: SnapshotRow[] = [];
  const preimageRows: PreimageRow[] = [];

  for (const cur of current.snapshot.rows) {
    const exp = expectedByPk.get(cur.pkKey);
    if (!exp || exp.rowDigest !== cur.rowDigest) {
      return {
        ok: false,
        kind: "STALE",
        reason: `Row ${cur.pkKey} changed since preview snapshot`,
      };
    }

    const beforeValues = pickColumns(cur.values, plan.updateColumns);
    const appliedValues = pickColumns(plan.updateValues, plan.updateColumns);
    const changed = plan.updateColumns.some((col) => !canonicalValueEqual(cur.values[col], plan.updateValues[col]));
    if (changed) {
      rowsToMutate.push(cur);
    } else {
      noopRows.push(cur);
    }
    preimageRows.push({
      pkKey: cur.pkKey,
      pkValues: cur.pkValues,
      beforeValues,
      appliedValues,
    });
  }

  return { ok: true, rowsToMutate, noopRows, preimageRows };
}

export function classifyUndoRows(
  plan: CompiledPlan,
  preimage: DecryptedPreimage,
  lockedRows: Array<Record<string, unknown>>
):
  | { ok: false; divergedColumns: string[]; reason: string }
  | { ok: true; restores: Array<{ pkValues: Record<string, unknown>; restoreValues: Record<string, unknown> }> } {
  const lockedByPk = new Map<string, Record<string, unknown>>();
  for (const r of lockedRows) {
    lockedByPk.set(serializePk(r, plan.primaryKey), r);
  }

  const divergedColumns = new Set<string>();
  const restores: Array<{ pkValues: Record<string, unknown>; restoreValues: Record<string, unknown> }> = [];

  for (const pRow of preimage.rows) {
    const current = lockedByPk.get(pRow.pkKey);
    if (!current) {
      return {
        ok: false,
        divergedColumns: plan.primaryKey,
        reason: `Row ${pRow.pkKey} no longer exists`,
      };
    }

    const restoreValues: Record<string, unknown> = {};
    for (const [col, appliedVal] of Object.entries(pRow.appliedValues)) {
      if (!canonicalValueEqual(current[col], appliedVal)) {
        divergedColumns.add(col);
      } else if (col in pRow.beforeValues && !canonicalValueEqual(pRow.beforeValues[col], appliedVal)) {
        restoreValues[col] = pRow.beforeValues[col];
      }
    }
    if (Object.keys(restoreValues).length > 0) {
      restores.push({ pkValues: pRow.pkValues, restoreValues });
    }
  }

  if (divergedColumns.size > 0) {
    return {
      ok: false,
      divergedColumns: [...divergedColumns].sort(),
      reason: `Changed column(s) [${[...divergedColumns].sort().join(", ")}] were modified by a later actor`,
    };
  }

  return { ok: true, restores };
}
