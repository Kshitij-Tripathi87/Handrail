import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import type { Pool } from "pg";
import {
  canonicalizeJson,
  CHECKPOINT_SIGNATURE_ALGORITHM,
  normalizeAuditTimestamp,
  WITNESS_RECEIPT_PROTOCOL_V1,
  type SignedTreeHeadV1,
  type UnsignedWitnessReceiptV1,
  type WitnessReceiptV1,
  type WitnessTrustDomain,
} from "@handrail/contracts";
import {
  encodeWitnessReceiptSigningBytes,
  verifyMerkleConsistencyProof,
  verifySignedTreeHeadSignature,
} from "@handrail/evidence";
import type {
  CheckpointSigningKeyDescriptor,
  CheckpointWitness,
  WitnessKeyDescriptor,
  WitnessSubmissionInput,
} from "../interfaces.js";
import { openCheckpointSqlite, type CheckpointSqliteDb } from "../state-store.js";

export type WitnessRejectionCode =
  | "WITNESS_UNAVAILABLE"
  | "WITNESS_UNTRUSTED_LOG_KEY"
  | "WITNESS_INVALID_STH_SIGNATURE"
  | "WITNESS_ROLLBACK_DETECTED"
  | "WITNESS_FORK_DETECTED"
  | "WITNESS_CONSISTENCY_FAILED";

export class WitnessRejectionError extends Error {
  constructor(
    public readonly code: WitnessRejectionCode,
    message: string
  ) {
    super(message);
    this.name = "WitnessRejectionError";
  }
}

export interface WitnessObservedHead {
  logId: string;
  treeSize: number;
  rootHash: string;
  receipt: WitnessReceiptV1;
}

export interface WitnessStateStore {
  getObservedHead(logId: string): Promise<WitnessObservedHead | null>;
  saveObservedHead(head: WitnessObservedHead): Promise<void>;
}

/**
 * Durable SQLite state store strictly owned by the Witness (isolated from Account A
 * and isolated from Account B's Checkpoint Service database).
 */
export class SqliteWitnessStateStore implements WitnessStateStore {
  private readonly db: CheckpointSqliteDb;

  constructor(sqlitePath: string) {
    this.db = openCheckpointSqlite(sqlitePath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS witness_observed_heads (
        log_id TEXT NOT NULL PRIMARY KEY,
        tree_size INTEGER NOT NULL CHECK (tree_size >= 1),
        root_hash TEXT NOT NULL CHECK (length(root_hash) = 64),
        receipt_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  async getObservedHead(logId: string): Promise<WitnessObservedHead | null> {
    const row = this.db
      .prepare(`SELECT * FROM witness_observed_heads WHERE log_id = ?`)
      .get(logId);
    if (!row) return null;
    return {
      logId: String(row.log_id),
      treeSize: Number(row.tree_size),
      rootHash: String(row.root_hash),
      receipt: JSON.parse(String(row.receipt_json)) as WitnessReceiptV1,
    };
  }

  async saveObservedHead(head: WitnessObservedHead): Promise<void> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(`SELECT tree_size, root_hash FROM witness_observed_heads WHERE log_id = ?`)
        .get(head.logId);
      if (existing) {
        const prevSize = Number(existing.tree_size);
        const prevRoot = String(existing.root_hash);
        if (head.treeSize < prevSize) {
          throw new WitnessRejectionError(
            "WITNESS_ROLLBACK_DETECTED",
            `Durable witness refused rollback from ${prevSize} to ${head.treeSize}`
          );
        }
        if (head.treeSize === prevSize && head.rootHash !== prevRoot) {
          throw new WitnessRejectionError(
            "WITNESS_FORK_DETECTED",
            `Durable witness refused conflicting root at treeSize ${prevSize}`
          );
        }
      }
      this.db
        .prepare(
          `INSERT INTO witness_observed_heads (log_id, tree_size, root_hash, receipt_json, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (log_id) DO UPDATE SET
             tree_size = excluded.tree_size,
             root_hash = excluded.root_hash,
             receipt_json = excluded.receipt_json,
             updated_at = excluded.updated_at`
        )
        .run(
          head.logId,
          head.treeSize,
          head.rootHash,
          canonicalizeJson(head.receipt),
          head.receipt.witnessedAt
        );
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}

export class InMemoryWitnessStateStore implements WitnessStateStore {
  private readonly heads = new Map<string, WitnessObservedHead>();
  async getObservedHead(logId: string): Promise<WitnessObservedHead | null> {
    return this.heads.get(logId) ?? null;
  }
  async saveObservedHead(head: WitnessObservedHead): Promise<void> {
    this.heads.set(head.logId, head);
  }
}

/**
 * Durable PostgreSQL 16 state store strictly owned by the Independent Witness.
 * Uses `SELECT ... FOR UPDATE` row locking to atomically enforce monotonic tree sizes
 * and reject equivocation/rollback across multiple Witness tasks.
 */
export class PostgresWitnessStateStore implements WitnessStateStore {
  constructor(private readonly pool: Pool) {}

  async ensureSchema(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS witness_observed_heads (
        log_id TEXT NOT NULL PRIMARY KEY,
        tree_size INTEGER NOT NULL CHECK (tree_size >= 1),
        root_hash TEXT NOT NULL CHECK (length(root_hash) = 64),
        receipt_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
    `);
  }

  async getObservedHead(logId: string): Promise<WitnessObservedHead | null> {
    const res = await this.pool.query(
      `SELECT log_id, tree_size, root_hash, receipt_json FROM witness_observed_heads WHERE log_id = $1`,
      [logId]
    );
    const row = res.rows[0];
    if (!row) return null;
    const receipt =
      typeof row.receipt_json === "string"
        ? (JSON.parse(row.receipt_json) as WitnessReceiptV1)
        : (row.receipt_json as WitnessReceiptV1);
    return {
      logId: String(row.log_id),
      treeSize: Number(row.tree_size),
      rootHash: String(row.root_hash),
      receipt,
    };
  }

  async saveObservedHead(head: WitnessObservedHead): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query<{ tree_size: number; root_hash: string }>(
        `SELECT tree_size, root_hash FROM witness_observed_heads WHERE log_id = $1 FOR UPDATE`,
        [head.logId]
      );
      if (existing.rows[0]) {
        const prevSize = Number(existing.rows[0].tree_size);
        const prevRoot = String(existing.rows[0].root_hash);
        if (head.treeSize < prevSize) {
          throw new WitnessRejectionError(
            "WITNESS_ROLLBACK_DETECTED",
            `Durable witness refused rollback from ${prevSize} to ${head.treeSize}`
          );
        }
        if (head.treeSize === prevSize && head.rootHash !== prevRoot) {
          throw new WitnessRejectionError(
            "WITNESS_FORK_DETECTED",
            `Durable witness refused conflicting root at treeSize ${prevSize}`
          );
        }
      }
      await client.query(
        `INSERT INTO witness_observed_heads (log_id, tree_size, root_hash, receipt_json, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
         ON CONFLICT (log_id) DO UPDATE SET
           tree_size = EXCLUDED.tree_size,
           root_hash = EXCLUDED.root_hash,
           receipt_json = EXCLUDED.receipt_json,
           updated_at = EXCLUDED.updated_at`,
        [head.logId, head.treeSize, head.rootHash, canonicalizeJson(head.receipt), head.receipt.witnessedAt]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

export interface WitnessRawSigner {
  keyId: string;
  publicKeyPem: string;
  signRaw(bytes: Uint8Array): Promise<string>;
}

export interface DurableCheckpointWitnessOptions {
  witnessId: string;
  trustDomain: WitnessTrustDomain;
  isTestDouble: boolean;
  stateStore: WitnessStateStore;
  trustedLogKeys: () => Promise<CheckpointSigningKeyDescriptor[]> | CheckpointSigningKeyDescriptor[];
  now?: () => Date;
  keyId?: string;
  /** Optional persistent PEM Ed25519 keypair (for split-container / staging witness). */
  keyPair?: { publicKeyPem: string; privateKeyPem: string };
  /** Optional external hardware/KMS Ed25519 signer (for production AWS Witness). */
  rawSigner?: WitnessRawSigner;
}

/**
 * Independent Witness implementation (ADR-015, D2.5).
 *
 * Enforces append-only log integrity and split-view / equivocation detection:
 *  1. Verifies SignedTreeHeadV1 signature against pinned trusted log public keys.
 *  2. Rejects rollback (treeSize < lastTreeSize).
 *  3. Rejects equivocation / fork (treeSize === lastTreeSize && rootHash !== lastRootHash).
 *  4. Requires and verifies RFC 9162 consistency proof on every tree growth.
 *  5. Persists new head atomically and signs WitnessReceiptV1 with its own Ed25519 key
 *     binding `trustDomain` honestly.
 */
export class DurableCheckpointWitness implements CheckpointWitness {
  readonly witnessId: string;
  readonly trustDomain: WitnessTrustDomain;
  readonly isTestDouble: boolean;

  private readonly stateStore: WitnessStateStore;
  private readonly trustedLogKeys: () => Promise<CheckpointSigningKeyDescriptor[]> | CheckpointSigningKeyDescriptor[];
  private readonly now: () => Date;
  private readonly keyId: string;
  private readonly publicKeyPem: string;
  private readonly privateKeyPem: string | null;
  private readonly rawSigner?: WitnessRawSigner;
  private readonly createdAt: string;

  /** Programmable outage switch for D2.6 failure injection (failure #7). */
  public unavailable = false;
  /** Programmable fault injection: persist observed head durably, then lose HTTP response (WP-R4). */
  public loseNextResponseAfterCommit = false;

  constructor(opts: DurableCheckpointWitnessOptions) {
    this.witnessId = opts.witnessId;
    this.trustDomain = opts.trustDomain;
    this.isTestDouble = opts.isTestDouble;
    this.stateStore = opts.stateStore;
    this.trustedLogKeys = opts.trustedLogKeys;
    this.now = opts.now ?? (() => new Date());
    this.createdAt = this.now().toISOString();
    if (opts.rawSigner) {
      this.keyId = opts.rawSigner.keyId;
      this.publicKeyPem = opts.rawSigner.publicKeyPem;
      this.privateKeyPem = null;
      this.rawSigner = opts.rawSigner;
    } else if (opts.keyPair) {
      this.keyId = opts.keyId ?? `${opts.witnessId}-ed25519-k1`;
      this.publicKeyPem = opts.keyPair.publicKeyPem;
      this.privateKeyPem = opts.keyPair.privateKeyPem;
    } else {
      this.keyId = opts.keyId ?? `${opts.witnessId}-ed25519-k1`;
      const kp = generateKeyPairSync("ed25519", {
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });
      this.publicKeyPem = kp.publicKey;
      this.privateKeyPem = kp.privateKey;
    }
  }

  private async verifySubmittedSth(sth: SignedTreeHeadV1): Promise<void> {
    const keys = await this.trustedLogKeys();
    const key = keys.find((k) => k.kid === sth.keyId);
    if (!key) {
      throw new WitnessRejectionError(
        "WITNESS_UNTRUSTED_LOG_KEY",
        `Witness '${this.witnessId}' does not recognize log signing key '${sth.keyId}'`
      );
    }
    if (key.purpose !== "evidence_checkpoint") {
      throw new WitnessRejectionError(
        "WITNESS_UNTRUSTED_LOG_KEY",
        `Log key '${sth.keyId}' has invalid purpose '${key.purpose}'`
      );
    }
    if (key.status === "revoked") {
      throw new WitnessRejectionError(
        "WITNESS_UNTRUSTED_LOG_KEY",
        `Log key '${sth.keyId}' is revoked and cannot witness new tree heads`
      );
    }
    const sigCheck = verifySignedTreeHeadSignature(sth, key.publicKeyPem);
    if (!sigCheck.ok) {
      throw new WitnessRejectionError(
        "WITNESS_INVALID_STH_SIGNATURE",
        sigCheck.reason ?? "SignedTreeHeadV1 signature invalid"
      );
    }
  }

  async submitTreeHead(input: WitnessSubmissionInput): Promise<WitnessReceiptV1> {
    if (this.unavailable) {
      throw new WitnessRejectionError(
        "WITNESS_UNAVAILABLE",
        `Witness '${this.witnessId}' is temporarily unavailable`
      );
    }

    const { signedTreeHead: sth, consistencyProof } = input;
    await this.verifySubmittedSth(sth);

    const last = await this.stateStore.getObservedHead(sth.logId);
    if (last) {
      if (sth.treeSize < last.treeSize) {
        throw new WitnessRejectionError(
          "WITNESS_ROLLBACK_DETECTED",
          `Rollback rejected for log '${sth.logId}': submitted treeSize ${sth.treeSize} < witnessed treeSize ${last.treeSize}`
        );
      }
      if (sth.treeSize === last.treeSize) {
        if (sth.rootHash !== last.rootHash) {
          throw new WitnessRejectionError(
            "WITNESS_FORK_DETECTED",
            `Equivocation fork detected for log '${sth.logId}' at treeSize ${sth.treeSize}: witnessed root ${last.rootHash} != submitted root ${sth.rootHash}`
          );
        }
        // Idempotent replay of exact already-witnessed tree head
        return last.receipt;
      }

      // Growth: sth.treeSize > last.treeSize requires a valid RFC 9162 consistency proof
      if (!consistencyProof) {
        throw new WitnessRejectionError(
          "WITNESS_CONSISTENCY_FAILED",
          `Missing consistency proof from treeSize ${last.treeSize} to ${sth.treeSize}`
        );
      }
      if (
        consistencyProof.logId !== sth.logId ||
        consistencyProof.firstTreeSize !== last.treeSize ||
        consistencyProof.secondTreeSize !== sth.treeSize ||
        consistencyProof.firstRootHash !== last.rootHash ||
        consistencyProof.secondRootHash !== sth.rootHash
      ) {
        throw new WitnessRejectionError(
          "WITNESS_CONSISTENCY_FAILED",
          `Consistency proof endpoints (${consistencyProof.firstTreeSize} -> ${consistencyProof.secondTreeSize}) do not match witnessed head (${last.treeSize}) and submitted STH (${sth.treeSize})`
        );
      }
      const check = verifyMerkleConsistencyProof(consistencyProof);
      if (!check.ok) {
        throw new WitnessRejectionError(
          "WITNESS_CONSISTENCY_FAILED",
          `RFC 9162 consistency proof failed: ${check.reason}`
        );
      }
    }

    const unsignedReceipt: UnsignedWitnessReceiptV1 = {
      protocolVersion: WITNESS_RECEIPT_PROTOCOL_V1,
      witnessId: this.witnessId,
      trustDomain: this.trustDomain,
      logId: sth.logId,
      treeSize: sth.treeSize,
      rootHash: sth.rootHash,
      previousTreeSize: last?.treeSize ?? 0,
      previousRootHash: last?.rootHash ?? null,
      consistencyVerified: true,
      witnessedAt: normalizeAuditTimestamp(this.now().toISOString()),
      keyId: this.keyId,
      signatureAlgorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
    };
    const msgBytes = encodeWitnessReceiptSigningBytes(unsignedReceipt);
    const signature = this.rawSigner
      ? await this.rawSigner.signRaw(msgBytes)
      : cryptoSign(null, msgBytes, this.privateKeyPem!).toString("base64");
    const receipt: WitnessReceiptV1 = { ...unsignedReceipt, signature };

    await this.stateStore.saveObservedHead({
      logId: sth.logId,
      treeSize: sth.treeSize,
      rootHash: sth.rootHash,
      receipt,
    });

    if (this.loseNextResponseAfterCommit) {
      this.loseNextResponseAfterCommit = false;
      throw new WitnessRejectionError(
        "WITNESS_UNAVAILABLE",
        `Injected lost response after witness '${this.witnessId}' durably committed treeSize ${sth.treeSize}`
      );
    }

    return receipt;
  }

  async getLatestObservedHead(
    logId: string
  ): Promise<{ treeSize: number; rootHash: string; receipt: WitnessReceiptV1 } | null> {
    const head = await this.stateStore.getObservedHead(logId);
    return head ? { treeSize: head.treeSize, rootHash: head.rootHash, receipt: head.receipt } : null;
  }

  async getPublicKeys(): Promise<WitnessKeyDescriptor[]> {
    return [
      {
        kid: this.keyId,
        witnessId: this.witnessId,
        trustDomain: this.trustDomain,
        publicKeyPem: this.publicKeyPem,
        status: "active",
        createdAt: this.createdAt,
      },
    ];
  }
}

/**
 * HTTP witness client for separate administrative trust-domain deployment (D5).
 */
export class HttpCheckpointWitnessClient implements CheckpointWitness {
  readonly witnessId: string;
  readonly trustDomain: WitnessTrustDomain;
  readonly isTestDouble = false;

  private readonly baseUrl: string;
  private readonly authToken: string;

  constructor(opts: {
    witnessId: string;
    trustDomain: Exclude<WitnessTrustDomain, "local_test_double">;
    baseUrl: string;
    authToken: string;
  }) {
    this.witnessId = opts.witnessId;
    this.trustDomain = opts.trustDomain;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.authToken = opts.authToken;
  }

  async submitTreeHead(input: WitnessSubmissionInput): Promise<WitnessReceiptV1> {
    const res = await fetch(`${this.baseUrl}/v1/witness/tree-heads`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.authToken}`,
      },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const body = await res.text();
      if (res.status === 409) {
        let code: WitnessRejectionCode = "WITNESS_FORK_DETECTED";
        try {
          const parsed = JSON.parse(body) as { code?: string };
          if (
            parsed.code === "WITNESS_FORK_DETECTED" ||
            parsed.code === "WITNESS_ROLLBACK_DETECTED" ||
            parsed.code === "WITNESS_CONSISTENCY_FAILED"
          ) {
            code = parsed.code;
          }
        } catch {
          // keep default WITNESS_FORK_DETECTED
        }
        throw new WitnessRejectionError(code, `Remote witness rejected STH (409): ${body}`);
      }
      throw new WitnessRejectionError("WITNESS_UNAVAILABLE", `Remote witness HTTP ${res.status}: ${body}`);
    }
    return (await res.json()) as WitnessReceiptV1;
  }

  async getLatestObservedHead(
    logId: string
  ): Promise<{ treeSize: number; rootHash: string; receipt: WitnessReceiptV1 } | null> {
    const res = await fetch(`${this.baseUrl}/v1/witness/logs/${encodeURIComponent(logId)}/latest`, {
      headers: { authorization: `Bearer ${this.authToken}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Remote witness latest query failed: HTTP ${res.status}`);
    }
    return (await res.json()) as { treeSize: number; rootHash: string; receipt: WitnessReceiptV1 };
  }

  async getPublicKeys(): Promise<WitnessKeyDescriptor[]> {
    const res = await fetch(`${this.baseUrl}/v1/witness/keys`, {
      headers: { authorization: `Bearer ${this.authToken}` },
    });
    if (!res.ok) {
      throw new Error(`Remote witness keys query failed: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { keys: WitnessKeyDescriptor[] };
    return body.keys;
  }
}
