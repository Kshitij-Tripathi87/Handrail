import { createRequire } from "node:module";
import type { Pool, PoolClient } from "pg";
import {
  canonicalizeJson,
  CHECKPOINT_LEAF_PROTOCOL_V1,
  type CheckpointArchiveRecordV1,
  type CheckpointLeafV1,
  type CheckpointLifecycleState,
  type MerkleConsistencyProofV1,
  type SignedTreeHeadV1,
  type SigningKeyStatus,
  type WitnessReceiptV1,
} from "@handrail/contracts";
import {
  computeMerkleRoot,
  EMPTY_MERKLE_ROOT_HEX,
  generateMerkleConsistencyProof,
} from "@handrail/evidence";
import type {
  AppendBatchOptimisticInput,
  AppendBatchOptimisticResult,
  CheckpointBatchRecord,
  CheckpointLogHeadRecord,
  CheckpointSigningKeyDescriptor,
  CheckpointStateStore,
} from "./interfaces.js";

type SqlValue = string | number | bigint | Uint8Array | null;

/**
 * Raised when a checkpoint batch compare-and-swap transition observes a newer or
 * terminal state (`ANCHORED` / `FORK_DETECTED`), preventing stale recovery workers
 * from overwriting authoritative progress (WP-R4, Workstream D2).
 */
export class CheckpointBatchConflictError extends Error {
  readonly code = "BATCH_STATE_CONFLICT" as const;

  constructor(
    public readonly batchId: string,
    public readonly actualState: CheckpointLifecycleState,
    public readonly attemptedState: CheckpointLifecycleState,
    public readonly expectedStates?: readonly CheckpointLifecycleState[]
  ) {
    super(
      expectedStates
        ? `BATCH_STATE_CONFLICT: batch ${batchId} is in state '${actualState}', expected [${expectedStates.join(", ")}] before transition to '${attemptedState}'`
        : `BATCH_STATE_CONFLICT: cannot transition terminal batch ${batchId} from '${actualState}' to '${attemptedState}'`
    );
    this.name = "CheckpointBatchConflictError";
  }
}

const TERMINAL_BATCH_STATES: ReadonlySet<CheckpointLifecycleState> = new Set([
  "ANCHORED",
  "FORK_DETECTED",
]);

function normalizeExpectedStates(
  expected?: CheckpointLifecycleState | readonly CheckpointLifecycleState[]
): readonly CheckpointLifecycleState[] | undefined {
  if (!expected) return undefined;
  return typeof expected === "string" ? [expected] : expected;
}

export interface CheckpointSqliteDb {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: SqlValue[]): { changes: number };
    get(...params: SqlValue[]): Record<string, unknown> | undefined;
    all(...params: SqlValue[]): Array<Record<string, unknown>>;
  };
  close(): void;
}

const require = createRequire(import.meta.url);

export function openCheckpointSqlite(path: string): CheckpointSqliteDb {
  const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => CheckpointSqliteDb };
  const db = new mod.DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
  return db;
}

function parseJsonOrNull<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") return JSON.parse(raw) as T;
  return raw as T;
}

function mapBatchRow(row: Record<string, unknown>, leaves: CheckpointLeafV1[]): CheckpointBatchRecord {
  const toIso = (val: unknown): string =>
    val instanceof Date ? val.toISOString() : new Date(String(val)).toISOString();
  const toIsoOrNull = (val: unknown): string | null =>
    val === null || val === undefined ? null : toIso(val);

  return {
    batchId: String(row.batch_id),
    logId: String(row.log_id),
    state: String(row.state) as CheckpointLifecycleState,
    previousTreeSize: Number(row.previous_tree_size),
    previousRootHash: row.previous_root_hash ? String(row.previous_root_hash) : null,
    treeSize: Number(row.tree_size),
    rootHash: String(row.root_hash),
    retentionDays: Number(row.retention_days),
    leaves,
    signedTreeHead: parseJsonOrNull<SignedTreeHeadV1>(row.sth_json),
    consistencyProof: parseJsonOrNull<MerkleConsistencyProofV1>(row.consistency_proof_json),
    archiveRecord: parseJsonOrNull<CheckpointArchiveRecordV1>(row.archive_record_json),
    witnessReceipt: parseJsonOrNull<WitnessReceiptV1>(row.witness_receipt_json),
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    anchoredAt: toIsoOrNull(row.anchored_at),
  };
}

function mapLeafRow(row: Record<string, unknown>): CheckpointLeafV1 {
  const appendedAt =
    row.appended_at instanceof Date ? row.appended_at.toISOString() : new Date(String(row.appended_at)).toISOString();
  return {
    protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
    submissionId: String(row.submission_id),
    leafIndex: Number(row.leaf_index),
    leafHash: String(row.leaf_hash),
    appendedAt,
  };
}

function mapKeyRow(row: Record<string, unknown>): CheckpointSigningKeyDescriptor {
  const toIsoOrNull = (val: unknown): string | null =>
    val === null || val === undefined
      ? null
      : val instanceof Date
        ? val.toISOString()
        : new Date(String(val)).toISOString();
  return {
    kid: String(row.kid),
    ...(row.key_arn ? { keyArn: String(row.key_arn) } : {}),
    publicKeyPem: String(row.public_key_pem),
    purpose: "evidence_checkpoint",
    status: String(row.status) as SigningKeyStatus,
    notBefore: toIsoOrNull(row.not_before),
    notAfter: toIsoOrNull(row.not_after),
    revokedAt: toIsoOrNull(row.revoked_at),
    compromisedAt: toIsoOrNull(row.compromised_at),
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : new Date(String(row.created_at)).toISOString(),
  };
}

function dedupeIncomingSubmissions(
  submissions: Array<{ submissionId: string; leafHash: string }>
):
  | { ok: true; unique: Array<{ submissionId: string; leafHash: string }> }
  | { ok: false; submissionId: string; existingLeafHash: string; incomingLeafHash: string } {
  const seen = new Map<string, string>();
  const unique: Array<{ submissionId: string; leafHash: string }> = [];
  for (const s of submissions) {
    const prev = seen.get(s.submissionId);
    if (prev !== undefined) {
      if (prev !== s.leafHash) {
        return {
          ok: false,
          submissionId: s.submissionId,
          existingLeafHash: prev,
          incomingLeafHash: s.leafHash,
        };
      }
      continue;
    }
    seen.set(s.submissionId, s.leafHash);
    unique.push(s);
  }
  return { ok: true, unique };
}

// ---------------------------------------------------------------------------
// Durable SQLite Account B State Store
// ---------------------------------------------------------------------------

export class SqliteCheckpointStateStore implements CheckpointStateStore {
  readonly providerName = "sqlite_durable" as const;

  constructor(private readonly db: CheckpointSqliteDb) {}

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
        // ignore rollback error
      }
      throw err;
    }
  }

  private getLeavesForBatchSync(batchId: string): CheckpointLeafV1[] {
    const rows = this.db
      .prepare(`SELECT * FROM checkpoint_leaves WHERE batch_id = ? ORDER BY leaf_index ASC`)
      .all(batchId);
    return rows.map(mapLeafRow);
  }

  private getBatchByIdSync(batchId: string): CheckpointBatchRecord | null {
    const row = this.db.prepare(`SELECT * FROM checkpoint_batches WHERE batch_id = ?`).get(batchId);
    if (!row) return null;
    return mapBatchRow(row, this.getLeavesForBatchSync(batchId));
  }

  async getLogHead(logId: string): Promise<CheckpointLogHeadRecord> {
    const row = this.db.prepare(`SELECT * FROM checkpoint_log_head WHERE log_id = ?`).get(logId);
    if (!row) {
      return {
        logId,
        treeSize: 0,
        rootHash: EMPTY_MERKLE_ROOT_HEX,
        lastBatchId: null,
        updatedAt: new Date(0).toISOString(),
      };
    }
    return {
      logId: String(row.log_id),
      treeSize: Number(row.tree_size),
      rootHash: String(row.root_hash),
      lastBatchId: row.last_batch_id ? String(row.last_batch_id) : null,
      updatedAt: String(row.updated_at),
    };
  }

  async getAllLeafHashes(logId: string, upToTreeSize?: number): Promise<string[]> {
    const rows =
      upToTreeSize !== undefined
        ? this.db
            .prepare(
              `SELECT leaf_hash FROM checkpoint_leaves WHERE log_id = ? AND leaf_index < ? ORDER BY leaf_index ASC`
            )
            .all(logId, upToTreeSize)
        : this.db
            .prepare(`SELECT leaf_hash FROM checkpoint_leaves WHERE log_id = ? ORDER BY leaf_index ASC`)
            .all(logId);
    return rows.map((r) => String(r.leaf_hash));
  }

  async getLeafBySubmissionId(
    logId: string,
    submissionId: string
  ): Promise<{ leaf: CheckpointLeafV1; batch: CheckpointBatchRecord } | null> {
    const leafRow = this.db
      .prepare(`SELECT * FROM checkpoint_leaves WHERE log_id = ? AND submission_id = ?`)
      .get(logId, submissionId);
    if (!leafRow) return null;
    const batch = this.getBatchByIdSync(String(leafRow.batch_id));
    if (!batch) return null;
    return { leaf: mapLeafRow(leafRow), batch };
  }

  async getBatchById(batchId: string): Promise<CheckpointBatchRecord | null> {
    return this.getBatchByIdSync(batchId);
  }

  async listBatchesByStates(
    logId: string,
    states: readonly CheckpointLifecycleState[]
  ): Promise<CheckpointBatchRecord[]> {
    if (states.length === 0) return [];
    const placeholders = states.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM checkpoint_batches
         WHERE log_id = ? AND state IN (${placeholders})
         ORDER BY tree_size ASC`
      )
      .all(logId, ...states);
    return rows.map((r) => mapBatchRow(r, this.getLeavesForBatchSync(String(r.batch_id))));
  }

  async appendBatchOptimistic(input: AppendBatchOptimisticInput): Promise<AppendBatchOptimisticResult> {
    const intra = dedupeIncomingSubmissions(input.submissions);
    if (!intra.ok) {
      return {
        kind: "submission_conflict",
        submissionId: intra.submissionId,
        existingLeafHash: intra.existingLeafHash,
        incomingLeafHash: intra.incomingLeafHash,
      };
    }

    return this.runInTx(() => {
      const deduplicatedSubmissionIds: string[] = [];
      const existingBatches = new Map<string, CheckpointBatchRecord>();
      const newItems: Array<{ submissionId: string; leafHash: string }> = [];

      for (const item of intra.unique) {
        const existing = this.db
          .prepare(`SELECT * FROM checkpoint_leaves WHERE log_id = ? AND submission_id = ?`)
          .get(input.logId, item.submissionId);
        if (existing) {
          const existingHash = String(existing.leaf_hash);
          if (existingHash !== item.leafHash) {
            return {
              kind: "submission_conflict",
              submissionId: item.submissionId,
              existingLeafHash: existingHash,
              incomingLeafHash: item.leafHash,
            };
          }
          deduplicatedSubmissionIds.push(item.submissionId);
          const batch = this.getBatchByIdSync(String(existing.batch_id));
          if (batch) {
            existingBatches.set(item.submissionId, batch);
          }
        } else {
          newItems.push(item);
        }
      }

      if (newItems.length === 0) {
        return {
          kind: "all_deduplicated",
          existingBatches,
          deduplicatedSubmissionIds,
        };
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO checkpoint_log_head (log_id, tree_size, root_hash, last_batch_id, updated_at)
           VALUES (?, 0, ?, NULL, ?)`
        )
        .run(input.logId, EMPTY_MERKLE_ROOT_HEX, input.nowIso);

      const headRow = this.db
        .prepare(`SELECT * FROM checkpoint_log_head WHERE log_id = ?`)
        .get(input.logId) as Record<string, unknown>;
      const actualTreeSize = Number(headRow.tree_size);
      const previousRootHash = actualTreeSize === 0 ? null : String(headRow.root_hash);

      if (actualTreeSize !== input.expectedTreeSize) {
        return {
          kind: "concurrency_conflict",
          actualTreeSize,
        };
      }

      const existingLeafHashes = this.db
        .prepare(`SELECT leaf_hash FROM checkpoint_leaves WHERE log_id = ? ORDER BY leaf_index ASC`)
        .all(input.logId)
        .map((r) => String(r.leaf_hash));

      const allLeafHashes = [...existingLeafHashes, ...newItems.map((i) => i.leafHash)];
      const newTreeSize = allLeafHashes.length;
      const newRootHash = computeMerkleRoot(allLeafHashes);
      const consistencyProof =
        actualTreeSize > 0
          ? generateMerkleConsistencyProof(allLeafHashes, actualTreeSize, newTreeSize, input.logId)
          : null;

      this.db
        .prepare(
          `INSERT INTO checkpoint_batches (
            batch_id, log_id, state, previous_tree_size, previous_root_hash,
            tree_size, root_hash, retention_days, sth_json, consistency_proof_json,
            archive_record_json, witness_receipt_json, failure_reason,
            created_at, updated_at, anchored_at
          ) VALUES (?, ?, 'APPENDED', ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?, NULL)`
        )
        .run(
          input.batchId,
          input.logId,
          actualTreeSize,
          previousRootHash,
          newTreeSize,
          newRootHash,
          input.retentionDays,
          consistencyProof ? canonicalizeJson(consistencyProof) : null,
          input.nowIso,
          input.nowIso
        );

      const insertLeaf = this.db.prepare(
        `INSERT INTO checkpoint_leaves (log_id, leaf_index, batch_id, submission_id, leaf_hash, appended_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (let i = 0; i < newItems.length; i += 1) {
        insertLeaf.run(
          input.logId,
          actualTreeSize + i,
          input.batchId,
          newItems[i].submissionId,
          newItems[i].leafHash,
          input.nowIso
        );
      }

      const updateHead = this.db
        .prepare(
          `UPDATE checkpoint_log_head
           SET tree_size = ?, root_hash = ?, last_batch_id = ?, updated_at = ?
           WHERE log_id = ? AND tree_size = ?`
        )
        .run(newTreeSize, newRootHash, input.batchId, input.nowIso, input.logId, actualTreeSize);

      if (updateHead.changes !== 1) {
        throw new Error(`Optimistic checkpoint_log_head update failed for log ${input.logId}`);
      }

      const batch = this.getBatchByIdSync(input.batchId)!;
      return {
        kind: "appended",
        batch,
        deduplicatedSubmissionIds,
        appendedSubmissionIds: newItems.map((i) => i.submissionId),
      };
    });
  }

  async updateBatchProgress(params: {
    batchId: string;
    state: CheckpointLifecycleState;
    expectedState?: CheckpointLifecycleState | readonly CheckpointLifecycleState[];
    signedTreeHead?: SignedTreeHeadV1 | null;
    archiveRecord?: CheckpointArchiveRecordV1 | null;
    witnessReceipt?: WitnessReceiptV1 | null;
    failureReason?: string | null;
    nowIso: string;
    anchoredAt?: string | null;
  }): Promise<CheckpointBatchRecord> {
    return this.runInTx(() => {
      const current = this.getBatchByIdSync(params.batchId);
      if (!current) {
        throw new Error(`Checkpoint batch ${params.batchId} not found`);
      }
      if (TERMINAL_BATCH_STATES.has(current.state) && params.state !== current.state) {
        throw new CheckpointBatchConflictError(params.batchId, current.state, params.state);
      }
      const expectedList = normalizeExpectedStates(params.expectedState);
      if (expectedList && !expectedList.includes(current.state)) {
        throw new CheckpointBatchConflictError(params.batchId, current.state, params.state, expectedList);
      }
      const nextSth = params.signedTreeHead !== undefined ? params.signedTreeHead : current.signedTreeHead;
      const nextArchive = params.archiveRecord !== undefined ? params.archiveRecord : current.archiveRecord;
      const nextWitness = params.witnessReceipt !== undefined ? params.witnessReceipt : current.witnessReceipt;
      const nextFailure = params.failureReason !== undefined ? params.failureReason : current.failureReason;
      const nextAnchoredAt =
        params.anchoredAt !== undefined
          ? params.anchoredAt
          : params.state === "ANCHORED"
            ? current.anchoredAt ?? params.nowIso
            : current.anchoredAt;

      if (params.state === "ANCHORED" && (!nextSth || !nextArchive || !nextWitness)) {
        throw new Error(
          "Invariant violation: checkpoint batch cannot transition to ANCHORED without signedTreeHead, archiveRecord, and witnessReceipt"
        );
      }

      const res = this.db
        .prepare(
          `UPDATE checkpoint_batches
           SET state = ?, sth_json = ?, archive_record_json = ?, witness_receipt_json = ?,
               failure_reason = ?, updated_at = ?, anchored_at = ?
           WHERE batch_id = ? AND state = ?`
        )
        .run(
          params.state,
          nextSth ? canonicalizeJson(nextSth) : null,
          nextArchive ? canonicalizeJson(nextArchive) : null,
          nextWitness ? canonicalizeJson(nextWitness) : null,
          nextFailure,
          params.nowIso,
          nextAnchoredAt,
          params.batchId,
          current.state
        );

      if (res.changes !== 1) {
        throw new CheckpointBatchConflictError(params.batchId, current.state, params.state, expectedList);
      }

      return this.getBatchByIdSync(params.batchId)!;
    });
  }

  async upsertSigningKey(key: CheckpointSigningKeyDescriptor): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO checkpoint_signing_keys (
          kid, key_arn, public_key_pem, purpose, status,
          not_before, not_after, revoked_at, compromised_at, created_at
        ) VALUES (?, ?, ?, 'evidence_checkpoint', ?, ?, ?, ?, ?, ?)
        ON CONFLICT (kid) DO UPDATE SET
          key_arn = excluded.key_arn,
          public_key_pem = excluded.public_key_pem,
          status = excluded.status,
          not_before = excluded.not_before,
          not_after = excluded.not_after,
          revoked_at = excluded.revoked_at,
          compromised_at = excluded.compromised_at`
      )
      .run(
        key.kid,
        key.keyArn ?? null,
        key.publicKeyPem,
        key.status,
        key.notBefore,
        key.notAfter,
        key.revokedAt,
        key.compromisedAt,
        key.createdAt
      );
  }

  async listSigningKeys(): Promise<CheckpointSigningKeyDescriptor[]> {
    const rows = this.db
      .prepare(`SELECT * FROM checkpoint_signing_keys ORDER BY created_at ASC, kid ASC`)
      .all();
    return rows.map(mapKeyRow);
  }
}

// ---------------------------------------------------------------------------
// Durable PostgreSQL 16 Account B State Store
// ---------------------------------------------------------------------------

export class PostgresCheckpointStateStore implements CheckpointStateStore {
  readonly providerName = "postgres_durable" as const;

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

  private async getLeavesForBatch(client: PoolClient | Pool, batchId: string): Promise<CheckpointLeafV1[]> {
    const res = await client.query(
      `SELECT * FROM checkpoint_leaves WHERE batch_id = $1 ORDER BY leaf_index ASC`,
      [batchId]
    );
    return res.rows.map(mapLeafRow);
  }

  private async getBatchByIdWithClient(
    client: PoolClient | Pool,
    batchId: string,
    forUpdate = false
  ): Promise<CheckpointBatchRecord | null> {
    const sql = forUpdate
      ? `SELECT * FROM checkpoint_batches WHERE batch_id = $1 FOR UPDATE`
      : `SELECT * FROM checkpoint_batches WHERE batch_id = $1`;
    const res = await client.query(sql, [batchId]);
    if (!res.rows[0]) return null;
    const leaves = await this.getLeavesForBatch(client, batchId);
    return mapBatchRow(res.rows[0], leaves);
  }

  async getLogHead(logId: string): Promise<CheckpointLogHeadRecord> {
    const res = await this.pool.query(`SELECT * FROM checkpoint_log_head WHERE log_id = $1`, [logId]);
    const row = res.rows[0];
    if (!row) {
      return {
        logId,
        treeSize: 0,
        rootHash: EMPTY_MERKLE_ROOT_HEX,
        lastBatchId: null,
        updatedAt: new Date(0).toISOString(),
      };
    }
    return {
      logId: String(row.log_id),
      treeSize: Number(row.tree_size),
      rootHash: String(row.root_hash),
      lastBatchId: row.last_batch_id ? String(row.last_batch_id) : null,
      updatedAt:
        row.updated_at instanceof Date
          ? row.updated_at.toISOString()
          : new Date(String(row.updated_at)).toISOString(),
    };
  }

  async getAllLeafHashes(logId: string, upToTreeSize?: number): Promise<string[]> {
    const res =
      upToTreeSize !== undefined
        ? await this.pool.query<{ leaf_hash: string }>(
            `SELECT leaf_hash FROM checkpoint_leaves WHERE log_id = $1 AND leaf_index < $2 ORDER BY leaf_index ASC`,
            [logId, upToTreeSize]
          )
        : await this.pool.query<{ leaf_hash: string }>(
            `SELECT leaf_hash FROM checkpoint_leaves WHERE log_id = $1 ORDER BY leaf_index ASC`,
            [logId]
          );
    return res.rows.map((r) => r.leaf_hash);
  }

  async getLeafBySubmissionId(
    logId: string,
    submissionId: string
  ): Promise<{ leaf: CheckpointLeafV1; batch: CheckpointBatchRecord } | null> {
    const res = await this.pool.query(
      `SELECT * FROM checkpoint_leaves WHERE log_id = $1 AND submission_id = $2`,
      [logId, submissionId]
    );
    const leafRow = res.rows[0];
    if (!leafRow) return null;
    const batch = await this.getBatchByIdWithClient(this.pool, String(leafRow.batch_id));
    if (!batch) return null;
    return { leaf: mapLeafRow(leafRow), batch };
  }

  async getBatchById(batchId: string): Promise<CheckpointBatchRecord | null> {
    return this.getBatchByIdWithClient(this.pool, batchId);
  }

  async listBatchesByStates(
    logId: string,
    states: readonly CheckpointLifecycleState[]
  ): Promise<CheckpointBatchRecord[]> {
    if (states.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM checkpoint_batches
       WHERE log_id = $1 AND state = ANY($2::text[])
       ORDER BY tree_size ASC`,
      [logId, [...states]]
    );
    const out: CheckpointBatchRecord[] = [];
    for (const row of res.rows) {
      out.push(mapBatchRow(row, await this.getLeavesForBatch(this.pool, String(row.batch_id))));
    }
    return out;
  }

  async appendBatchOptimistic(input: AppendBatchOptimisticInput): Promise<AppendBatchOptimisticResult> {
    const intra = dedupeIncomingSubmissions(input.submissions);
    if (!intra.ok) {
      return {
        kind: "submission_conflict",
        submissionId: intra.submissionId,
        existingLeafHash: intra.existingLeafHash,
        incomingLeafHash: intra.incomingLeafHash,
      };
    }

    return this.runInTx(async (client) => {
      await client.query(
        `INSERT INTO checkpoint_log_head (log_id, tree_size, root_hash, last_batch_id, updated_at)
         VALUES ($1, 0, $2, NULL, $3)
         ON CONFLICT (log_id) DO NOTHING`,
        [input.logId, EMPTY_MERKLE_ROOT_HEX, input.nowIso]
      );

      const headRes = await client.query(
        `SELECT * FROM checkpoint_log_head WHERE log_id = $1 FOR UPDATE`,
        [input.logId]
      );
      const headRow = headRes.rows[0] as Record<string, unknown>;
      const actualTreeSize = Number(headRow.tree_size);
      const previousRootHash = actualTreeSize === 0 ? null : String(headRow.root_hash);

      const deduplicatedSubmissionIds: string[] = [];
      const existingBatches = new Map<string, CheckpointBatchRecord>();
      const newItems: Array<{ submissionId: string; leafHash: string }> = [];

      for (const item of intra.unique) {
        const ex = await client.query(
          `SELECT * FROM checkpoint_leaves WHERE log_id = $1 AND submission_id = $2`,
          [input.logId, item.submissionId]
        );
        if (ex.rows[0]) {
          const existingHash = String(ex.rows[0].leaf_hash);
          if (existingHash !== item.leafHash) {
            return {
              kind: "submission_conflict",
              submissionId: item.submissionId,
              existingLeafHash: existingHash,
              incomingLeafHash: item.leafHash,
            };
          }
          deduplicatedSubmissionIds.push(item.submissionId);
          const batch = await this.getBatchByIdWithClient(client, String(ex.rows[0].batch_id));
          if (batch) existingBatches.set(item.submissionId, batch);
        } else {
          newItems.push(item);
        }
      }

      if (newItems.length === 0) {
        return {
          kind: "all_deduplicated",
          existingBatches,
          deduplicatedSubmissionIds,
        };
      }

      if (actualTreeSize !== input.expectedTreeSize) {
        return {
          kind: "concurrency_conflict",
          actualTreeSize,
        };
      }

      const existingLeavesRes = await client.query<{ leaf_hash: string }>(
        `SELECT leaf_hash FROM checkpoint_leaves WHERE log_id = $1 ORDER BY leaf_index ASC`,
        [input.logId]
      );
      const allLeafHashes = [...existingLeavesRes.rows.map((r) => r.leaf_hash), ...newItems.map((i) => i.leafHash)];
      const newTreeSize = allLeafHashes.length;
      const newRootHash = computeMerkleRoot(allLeafHashes);
      const consistencyProof =
        actualTreeSize > 0
          ? generateMerkleConsistencyProof(allLeafHashes, actualTreeSize, newTreeSize, input.logId)
          : null;

      await client.query(
        `INSERT INTO checkpoint_batches (
          batch_id, log_id, state, previous_tree_size, previous_root_hash,
          tree_size, root_hash, retention_days, sth_json, consistency_proof_json,
          archive_record_json, witness_receipt_json, failure_reason,
          created_at, updated_at, anchored_at
        ) VALUES ($1,$2,'APPENDED',$3,$4,$5,$6,$7,NULL,$8::jsonb,NULL,NULL,NULL,$9,$9,NULL)`,
        [
          input.batchId,
          input.logId,
          actualTreeSize,
          previousRootHash,
          newTreeSize,
          newRootHash,
          input.retentionDays,
          consistencyProof ? canonicalizeJson(consistencyProof) : null,
          input.nowIso,
        ]
      );

      for (let i = 0; i < newItems.length; i += 1) {
        await client.query(
          `INSERT INTO checkpoint_leaves (log_id, leaf_index, batch_id, submission_id, leaf_hash, appended_at)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [input.logId, actualTreeSize + i, input.batchId, newItems[i].submissionId, newItems[i].leafHash, input.nowIso]
        );
      }

      const upd = await client.query(
        `UPDATE checkpoint_log_head
         SET tree_size = $1, root_hash = $2, last_batch_id = $3, updated_at = $4
         WHERE log_id = $5 AND tree_size = $6`,
        [newTreeSize, newRootHash, input.batchId, input.nowIso, input.logId, actualTreeSize]
      );
      if (upd.rowCount !== 1) {
        throw new Error(`Optimistic checkpoint_log_head update failed for log ${input.logId}`);
      }

      const batch = (await this.getBatchByIdWithClient(client, input.batchId))!;
      return {
        kind: "appended",
        batch,
        deduplicatedSubmissionIds,
        appendedSubmissionIds: newItems.map((i) => i.submissionId),
      };
    });
  }

  async updateBatchProgress(params: {
    batchId: string;
    state: CheckpointLifecycleState;
    expectedState?: CheckpointLifecycleState | readonly CheckpointLifecycleState[];
    signedTreeHead?: SignedTreeHeadV1 | null;
    archiveRecord?: CheckpointArchiveRecordV1 | null;
    witnessReceipt?: WitnessReceiptV1 | null;
    failureReason?: string | null;
    nowIso: string;
    anchoredAt?: string | null;
  }): Promise<CheckpointBatchRecord> {
    return this.runInTx(async (client) => {
      const current = await this.getBatchByIdWithClient(client, params.batchId, true);
      if (!current) {
        throw new Error(`Checkpoint batch ${params.batchId} not found`);
      }
      if (TERMINAL_BATCH_STATES.has(current.state) && params.state !== current.state) {
        throw new CheckpointBatchConflictError(params.batchId, current.state, params.state);
      }
      const expectedList = normalizeExpectedStates(params.expectedState);
      if (expectedList && !expectedList.includes(current.state)) {
        throw new CheckpointBatchConflictError(params.batchId, current.state, params.state, expectedList);
      }
      const nextSth = params.signedTreeHead !== undefined ? params.signedTreeHead : current.signedTreeHead;
      const nextArchive = params.archiveRecord !== undefined ? params.archiveRecord : current.archiveRecord;
      const nextWitness = params.witnessReceipt !== undefined ? params.witnessReceipt : current.witnessReceipt;
      const nextFailure = params.failureReason !== undefined ? params.failureReason : current.failureReason;
      const nextAnchoredAt =
        params.anchoredAt !== undefined
          ? params.anchoredAt
          : params.state === "ANCHORED"
            ? current.anchoredAt ?? params.nowIso
            : current.anchoredAt;

      if (params.state === "ANCHORED" && (!nextSth || !nextArchive || !nextWitness)) {
        throw new Error(
          "Invariant violation: checkpoint batch cannot transition to ANCHORED without signedTreeHead, archiveRecord, and witnessReceipt"
        );
      }

      const upd = await client.query(
        `UPDATE checkpoint_batches
         SET state = $1, sth_json = $2::jsonb, archive_record_json = $3::jsonb,
             witness_receipt_json = $4::jsonb, failure_reason = $5, updated_at = $6, anchored_at = $7
         WHERE batch_id = $8 AND state = $9`,
        [
          params.state,
          nextSth ? canonicalizeJson(nextSth) : null,
          nextArchive ? canonicalizeJson(nextArchive) : null,
          nextWitness ? canonicalizeJson(nextWitness) : null,
          nextFailure,
          params.nowIso,
          nextAnchoredAt,
          params.batchId,
          current.state,
        ]
      );
      if (upd.rowCount !== 1) {
        throw new CheckpointBatchConflictError(params.batchId, current.state, params.state, expectedList);
      }

      return (await this.getBatchByIdWithClient(client, params.batchId))!;
    });
  }

  async upsertSigningKey(key: CheckpointSigningKeyDescriptor): Promise<void> {
    await this.pool.query(
      `INSERT INTO checkpoint_signing_keys (
        kid, key_arn, public_key_pem, purpose, status,
        not_before, not_after, revoked_at, compromised_at, created_at
      ) VALUES ($1,$2,$3,'evidence_checkpoint',$4,$5,$6,$7,$8,$9)
      ON CONFLICT (kid) DO UPDATE SET
        key_arn = EXCLUDED.key_arn,
        public_key_pem = EXCLUDED.public_key_pem,
        status = EXCLUDED.status,
        not_before = EXCLUDED.not_before,
        not_after = EXCLUDED.not_after,
        revoked_at = EXCLUDED.revoked_at,
        compromised_at = EXCLUDED.compromised_at`,
      [
        key.kid,
        key.keyArn ?? null,
        key.publicKeyPem,
        key.status,
        key.notBefore,
        key.notAfter,
        key.revokedAt,
        key.compromisedAt,
        key.createdAt,
      ]
    );
  }

  async listSigningKeys(): Promise<CheckpointSigningKeyDescriptor[]> {
    const res = await this.pool.query(
      `SELECT * FROM checkpoint_signing_keys ORDER BY created_at ASC, kid ASC`
    );
    return res.rows.map(mapKeyRow);
  }
}
