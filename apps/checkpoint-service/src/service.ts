import { randomUUID } from "node:crypto";
import {
  CHECKPOINT_ARCHIVE_PROTOCOL_V1,
  CheckpointSubmissionMessageV1Schema,
  MIN_CONTRACTUAL_RETENTION_DAYS,
  SIGNED_TREE_HEAD_PROTOCOL_V1,
  type CheckpointAnchorResultV1,
  type CheckpointArchivePayloadV1,
  type CheckpointLifecycleState,
  type CheckpointSubmissionMessageV1,
  type MerkleConsistencyProofV1,
  type SignedTreeHeadV1,
} from "@handrail/contracts";
import {
  generateMerkleConsistencyProof,
  generateMerkleInclusionProof,
  verifyMerkleConsistencyProof,
  verifySignedTreeHeadSignature,
  verifyWitnessReceiptSignature,
} from "@handrail/evidence";
import type { HandrailTelemetry } from "@handrail/observability";
import { WitnessRejectionError } from "./adapters/witness.js";
import { CheckpointBatchConflictError } from "./state-store.js";
import type {
  CheckpointArchive,
  CheckpointBatchRecord,
  CheckpointQueue,
  CheckpointSigner,
  CheckpointSigningKeyDescriptor,
  CheckpointStateStore,
  CheckpointWitness,
  WitnessKeyDescriptor,
} from "./interfaces.js";

export interface CheckpointServiceCrashHooks {
  beforePersistAppend?: (submissions: CheckpointSubmissionMessageV1[]) => Promise<void> | void;
  afterAppend?: (batch: CheckpointBatchRecord) => Promise<void> | void;
  afterSign?: (batch: CheckpointBatchRecord) => Promise<void> | void;
  afterArchive?: (batch: CheckpointBatchRecord) => Promise<void> | void;
  afterWitness?: (batch: CheckpointBatchRecord) => Promise<void> | void;
  beforeQueueAcknowledge?: (receiptHandle: string, submissionId: string) => Promise<void> | void;
}

export interface CheckpointServiceOptions {
  logId: string;
  nodeEnv?: string;
  stateStore: CheckpointStateStore;
  signer: CheckpointSigner;
  archive: CheckpointArchive;
  witness: CheckpointWitness;
  queue?: CheckpointQueue;
  telemetry?: HandrailTelemetry;
  now?: () => Date;
  minRetentionDays?: number;
  crashHooks?: CheckpointServiceCrashHooks;
}

export class CheckpointLogFrozenError extends Error {
  readonly code = "FORK_FROZEN" as const;

  constructor(
    public readonly logId: string,
    public readonly forkBatchId: string,
    public readonly forkReason: string | null
  ) {
    super(
      `FORK_FROZEN: checkpoint log '${logId}' is frozen due to FORK_DETECTED on batch '${forkBatchId}' (${forkReason ?? "equivocation detected"}); manual security incident resolution required`
    );
    this.name = "CheckpointLogFrozenError";
  }
}

export interface CheckpointHealthStatus {
  status: "ok" | "degraded";
  frozen: boolean;
  logId: string;
  treeSize: number;
  rootHash: string;
  witnessTrustDomain: string;
  witnessedTreeSize: number | null;
  incompleteBatches: number;
  witnessPendingBatches: number;
  forkDetectedBatches: number;
  archiveProvider: string;
  signerProvider: string;
  stateStoreProvider: string;
}

const INCOMPLETE_STATES: readonly CheckpointLifecycleState[] = [
  "APPENDED",
  "SIGN_FAILED",
  "SIGNED",
  "ARCHIVE_FAILED",
  "ARCHIVED",
  "WITNESS_PENDING",
  "WITNESSED",
];

/**
 * Account B Independent Checkpoint Service (ADR-015, D2.3).
 *
 * Strictly isolated from Account A's Control Plane database:
 *  - Processes ONLY opaque leaf commitments (`submissionId`, `leafHash`, `retentionDays`).
 *  - Owns append-only RFC 9162 Merkle sequence state in its own durable `CheckpointStateStore`.
 *  - Enforces strict resumable lifecycle:
 *      RECEIVED -> DEDUPLICATED -> APPENDED -> SIGNED -> ARCHIVED -> WITNESSED -> ANCHORED
 *  - Never reports `ANCHORED` until BOTH version-pinned S3 Object Lock readback verification
 *    AND Witness consistency + signature verification succeed.
 *  - Fails closed in `NODE_ENV=production` if any test double adapter is configured.
 */
export class CheckpointService {
  readonly logId: string;
  private readonly nodeEnv: string;
  private readonly stateStore: CheckpointStateStore;
  private readonly signer: CheckpointSigner;
  private readonly archive: CheckpointArchive;
  private readonly witness: CheckpointWitness;
  private readonly queue?: CheckpointQueue;
  private readonly telemetry?: HandrailTelemetry;
  private readonly now: () => Date;
  private readonly minRetentionDays: number;
  private readonly crashHooks: CheckpointServiceCrashHooks;
  private initialized = false;

  constructor(opts: CheckpointServiceOptions) {
    if (!opts.logId.trim()) {
      throw new Error("CheckpointService requires a non-empty logId");
    }
    this.logId = opts.logId.trim();
    this.nodeEnv = opts.nodeEnv ?? process.env.NODE_ENV ?? "development";
    this.stateStore = opts.stateStore;
    this.signer = opts.signer;
    this.archive = opts.archive;
    this.witness = opts.witness;
    this.queue = opts.queue;
    this.telemetry = opts.telemetry;
    this.now = opts.now ?? (() => new Date());
    this.minRetentionDays = opts.minRetentionDays ?? MIN_CONTRACTUAL_RETENTION_DAYS;
    this.crashHooks = opts.crashHooks ?? {};

    if (this.nodeEnv === "production") {
      if (this.signer.isTestDouble) {
        throw new Error("Production fail-closed: LocalEd25519CheckpointSigner is forbidden in production");
      }
      if (this.archive.isTestDouble) {
        throw new Error("Production fail-closed: LocalObjectLockCheckpointArchive is forbidden in production");
      }
      if (this.witness.isTestDouble || this.witness.trustDomain === "local_test_double") {
        throw new Error("Production fail-closed: local test double witness is forbidden in production");
      }
      if (this.queue?.isTestDouble) {
        throw new Error("Production fail-closed: LocalDurableCheckpointQueue is forbidden in production");
      }
    }
  }

  /** Verifies KMS key config, S3 Object Lock bucket config, and syncs public key history. */
  async initialize(): Promise<void> {
    const activeKey = await this.signer.verifyKeyConfiguration();
    await this.archive.verifyBucketConfiguration();
    const allKeys = await this.signer.getPublicKeyHistory();
    for (const key of allKeys) {
      await this.stateStore.upsertSigningKey(key);
    }
    await this.stateStore.upsertSigningKey(activeKey);
    this.initialized = true;
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  /**
   * Fail-closed guard (WP-R4, Workstream D2): if ANY batch in this log entered
   * `FORK_DETECTED`, freeze all further appends and finalizations — never auto-heal.
   */
  private async assertLogNotFrozen(): Promise<void> {
    const forks = await this.stateStore.listBatchesByStates(this.logId, ["FORK_DETECTED"]);
    if (forks.length > 0) {
      throw new CheckpointLogFrozenError(this.logId, forks[0].batchId, forks[0].failureReason);
    }
  }

  private async updateBatchCas(
    params: Parameters<CheckpointStateStore["updateBatchProgress"]>[0]
  ): Promise<{ batch: CheckpointBatchRecord; conflicted: boolean }> {
    try {
      const updated = await this.stateStore.updateBatchProgress(params);
      return { batch: updated, conflicted: false };
    } catch (err) {
      if (err instanceof CheckpointBatchConflictError) {
        const latest = await this.stateStore.getBatchById(params.batchId);
        if (latest) {
          return { batch: latest, conflicted: true };
        }
      }
      throw err;
    }
  }

  /**
   * Re-verifies a persisted `SignedTreeHeadV1` against batch metadata and stored public signing
   * keys before advancing from `SIGNED` / `ARCHIVE_FAILED` into archive or witness stages (WP-R4).
   */
  private async verifyPersistedSignedTreeHead(
    batch: CheckpointBatchRecord
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const sth = batch.signedTreeHead;
    if (!sth) {
      return { ok: false, reason: "Missing signedTreeHead" };
    }
    if (sth.logId !== batch.logId || sth.treeSize !== batch.treeSize || sth.rootHash !== batch.rootHash) {
      return {
        ok: false,
        reason: `Persisted SignedTreeHeadV1 mismatch against batch ${batch.batchId} (${sth.logId}/${sth.treeSize}/${sth.rootHash} != ${batch.logId}/${batch.treeSize}/${batch.rootHash})`,
      };
    }
    let keys = await this.stateStore.listSigningKeys();
    let key = keys.find((k) => k.kid === sth.keyId);
    if (!key) {
      const refreshed = await this.signer.getPublicKeyHistory();
      for (const k of refreshed) {
        await this.stateStore.upsertSigningKey(k);
      }
      keys = await this.stateStore.listSigningKeys();
      key = keys.find((k) => k.kid === sth.keyId);
    }
    if (!key) {
      return { ok: false, reason: `Persisted SignedTreeHeadV1 references unknown signing key '${sth.keyId}'` };
    }
    if (key.purpose !== "evidence_checkpoint") {
      return { ok: false, reason: `Signing key '${sth.keyId}' has invalid purpose '${key.purpose}'` };
    }
    const sigCheck = verifySignedTreeHeadSignature(sth, key.publicKeyPem);
    if (!sigCheck.ok) {
      return { ok: false, reason: `Persisted SignedTreeHeadV1 signature invalid: ${sigCheck.reason ?? "bad signature"}` };
    }
    return { ok: true };
  }

  /**
   * Builds a deterministic CheckpointArchivePayloadV1 anchored to `signedTreeHead.issuedAt`
   * so retries after lost S3 responses resolve the exact same content-addressed object key.
   */
  private buildArchivePayload(batch: CheckpointBatchRecord): CheckpointArchivePayloadV1 {
    if (!batch.signedTreeHead) {
      throw new Error(`Cannot build archive payload for batch ${batch.batchId} without signedTreeHead`);
    }
    return {
      protocolVersion: CHECKPOINT_ARCHIVE_PROTOCOL_V1,
      logId: batch.logId,
      batchId: batch.batchId,
      treeSize: batch.treeSize,
      previousTreeSize: batch.previousTreeSize,
      previousRootHash: batch.previousRootHash,
      signedTreeHead: batch.signedTreeHead,
      leaves: batch.leaves,
      consistencyProof: batch.consistencyProof,
      archivedAt: batch.signedTreeHead.issuedAt,
    };
  }

  /**
   * Advances a persisted batch strictly through its remaining stages:
   *   APPENDED/SIGN_FAILED -> SIGNED -> ARCHIVED -> WITNESSED -> ANCHORED
   * Never creates duplicate leaves, never alters treeSize, and never re-signs a conflicting STH.
   */
  async advanceBatch(initialBatch: CheckpointBatchRecord): Promise<CheckpointBatchRecord> {
    await this.ensureInitialized();
    let batch = (await this.stateStore.getBatchById(initialBatch.batchId)) ?? initialBatch;

    if (batch.state === "ANCHORED" || batch.state === "FORK_DETECTED") {
      return batch;
    }

    await this.assertLogNotFrozen();

    // Stage 1: APPENDED / SIGN_FAILED -> SIGNED (AWS KMS Ed25519 RAW)
    if (!batch.signedTreeHead) {
      let signedTransitioned = false;
      try {
        const sth = await this.signer.signTreeHead({
          protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
          logId: batch.logId,
          treeSize: batch.treeSize,
          rootHash: batch.rootHash,
          issuedAt: this.now().toISOString(),
        });

        // Sync active key history in case a rotation occurred
        const keys = await this.signer.getPublicKeyHistory();
        for (const k of keys) {
          await this.stateStore.upsertSigningKey(k);
        }
        const signingKey = keys.find((k) => k.kid === sth.keyId);
        if (!signingKey || !verifySignedTreeHeadSignature(sth, signingKey.publicKeyPem).ok) {
          throw new Error(`SignedTreeHeadV1 failed signature verification against key '${sth.keyId}'`);
        }

        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "SIGNED",
          signedTreeHead: sth,
          failureReason: null,
          nowIso: this.now().toISOString(),
        });
        batch = cas.batch;
        if (batch.state === "ANCHORED" || batch.state === "FORK_DETECTED") {
          return batch;
        }
        if (!cas.conflicted) {
          this.telemetry?.inc("handrail_checkpoint_signed_total", 1);
          signedTransitioned = true;
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        this.telemetry?.inc("handrail_checkpoint_sign_failed_total", 1);
        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "SIGN_FAILED",
          failureReason: reason,
          nowIso: this.now().toISOString(),
        });
        return cas.batch;
      }
      if (signedTransitioned && this.crashHooks.afterSign) {
        await this.crashHooks.afterSign(batch);
      }
    } else {
      // WP-R4 Workstream D2: re-read & verify persisted STH + public key ID before archiving/witnessing
      const persistedCheck = await this.verifyPersistedSignedTreeHead(batch);
      if (!persistedCheck.ok) {
        this.telemetry?.inc("handrail_checkpoint_fork_detected_total", 1);
        console.error(
          JSON.stringify({
            ts: this.now().toISOString(),
            service: "handrail-checkpoint-service",
            event: "checkpoint_fork_detected",
            severity: "CRITICAL",
            log_id: batch.logId,
            batch_id: batch.batchId,
            tree_size: batch.treeSize,
            reason: `SIGNED_STH_INTEGRITY_FAILED: ${persistedCheck.reason}`,
          })
        );
        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "FORK_DETECTED",
          failureReason: `SIGNED_STH_INTEGRITY_FAILED: ${persistedCheck.reason}`,
          nowIso: this.now().toISOString(),
        });
        return cas.batch;
      }
    }

    // Stage 2: SIGNED / ARCHIVE_FAILED -> ARCHIVED (S3 Object Lock COMPLIANCE + pinned VersionId readback)
    if (!batch.archiveRecord) {
      let archivedTransitioned = false;
      try {
        const archiveInput = {
          payload: this.buildArchivePayload(batch),
          retentionDays: Math.max(batch.retentionDays, this.minRetentionDays),
          nowIso: batch.signedTreeHead!.issuedAt,
        };
        // Check whether a prior attempt already wrote & verified this exact content-addressed object
        // (handles D2.6 failure #6: S3 accepted PUT, service lost the response)
        const existingVerified = this.archive.findExistingVerifiedArchive
          ? await this.archive.findExistingVerifiedArchive(archiveInput)
          : null;
        const archiveRecord = existingVerified ?? (await this.archive.archiveAndVerify(archiveInput));

        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "ARCHIVED",
          archiveRecord,
          failureReason: null,
          nowIso: this.now().toISOString(),
        });
        batch = cas.batch;
        if (batch.state === "ANCHORED" || batch.state === "FORK_DETECTED") {
          return batch;
        }
        if (!cas.conflicted) {
          this.telemetry?.inc("handrail_checkpoint_archived_total", 1);
          archivedTransitioned = true;
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        this.telemetry?.inc("handrail_checkpoint_archive_failed_total", 1);
        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "ARCHIVE_FAILED",
          failureReason: reason,
          nowIso: this.now().toISOString(),
        });
        return cas.batch;
      }
      if (archivedTransitioned && this.crashHooks.afterArchive) {
        await this.crashHooks.afterArchive(batch);
      }
    } else {
      // Re-verify pinned archive version integrity before advancing
      const recheck = await this.archive.verifyExistingRecord(batch.archiveRecord);
      if (!recheck.ok) {
        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "ARCHIVE_FAILED",
          archiveRecord: null,
          failureReason: `Version-pinned archive re-verification failed: ${recheck.reason}`,
          nowIso: this.now().toISOString(),
        });
        return cas.batch;
      }
    }

    // Stage 3: ARCHIVED / WITNESS_PENDING -> WITNESSED -> ANCHORED
    if (!batch.witnessReceipt) {
      let witnessedTransitioned = false;
      try {
        const observed = await this.witness.getLatestObservedHead(batch.logId);
        let proofForWitness: MerkleConsistencyProofV1 | null = batch.consistencyProof;
        if (observed) {
          if (observed.treeSize < batch.treeSize) {
            const leavesUpToBatch = await this.stateStore.getAllLeafHashes(batch.logId, batch.treeSize);
            proofForWitness = generateMerkleConsistencyProof(
              leavesUpToBatch,
              observed.treeSize,
              batch.treeSize,
              batch.logId
            );
          } else if (observed.treeSize === batch.treeSize) {
            proofForWitness = null;
          }
        } else {
          proofForWitness = null;
        }

        const receipt = await this.witness.submitTreeHead({
          signedTreeHead: batch.signedTreeHead!,
          consistencyProof: proofForWitness,
        });

        // Verify the witness signature independently before accepting WITNESSED -> ANCHORED
        const witnessKeys = await this.witness.getPublicKeys();
        const wKey = witnessKeys.find((k) => k.kid === receipt.keyId);
        if (!wKey) {
          throw new Error(`Unknown witness public key '${receipt.keyId}'`);
        }
        const witnessSigCheck = verifyWitnessReceiptSignature(receipt, wKey.publicKeyPem);
        if (!witnessSigCheck.ok) {
          throw new Error(`Witness receipt signature invalid: ${witnessSigCheck.reason}`);
        }
        if (
          receipt.logId !== batch.logId ||
          receipt.treeSize !== batch.treeSize ||
          receipt.rootHash !== batch.rootHash
        ) {
          throw new Error("Witness receipt does not match batch logId/treeSize/rootHash");
        }

        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "WITNESSED",
          witnessReceipt: receipt,
          failureReason: null,
          nowIso: this.now().toISOString(),
        });
        batch = cas.batch;
        if (batch.state === "ANCHORED" || batch.state === "FORK_DETECTED") {
          return batch;
        }
        if (!cas.conflicted) {
          this.telemetry?.inc("handrail_checkpoint_witnessed_total", 1);
          witnessedTransitioned = true;
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (
          err instanceof WitnessRejectionError &&
          (err.code === "WITNESS_FORK_DETECTED" ||
            err.code === "WITNESS_ROLLBACK_DETECTED" ||
            err.code === "WITNESS_CONSISTENCY_FAILED")
        ) {
          this.telemetry?.inc("handrail_checkpoint_fork_detected_total", 1);
          console.error(
            JSON.stringify({
              ts: this.now().toISOString(),
              service: "handrail-checkpoint-service",
              event: "checkpoint_fork_detected",
              severity: "CRITICAL",
              log_id: batch.logId,
              batch_id: batch.batchId,
              tree_size: batch.treeSize,
              reason: `${err.code}: ${reason}`,
            })
          );
          const cas = await this.updateBatchCas({
            batchId: batch.batchId,
            expectedState: batch.state,
            state: "FORK_DETECTED",
            failureReason: `${err.code}: ${reason}`,
            nowIso: this.now().toISOString(),
          });
          return cas.batch;
        }
        // Missing/unavailable witness MUST remain WITNESS_PENDING, NEVER ANCHORED
        this.telemetry?.inc("handrail_checkpoint_witness_pending_total", 1);
        const cas = await this.updateBatchCas({
          batchId: batch.batchId,
          expectedState: batch.state,
          state: "WITNESS_PENDING",
          failureReason: reason,
          nowIso: this.now().toISOString(),
        });
        return cas.batch;
      }
      if (witnessedTransitioned && this.crashHooks.afterWitness) {
        await this.crashHooks.afterWitness(batch);
      }
    }

    // Stage 4: WITNESSED -> ANCHORED (only when STH + verified version-pinned Archive + verified WitnessReceipt all exist)
    const nowIso = this.now().toISOString();
    const cas = await this.updateBatchCas({
      batchId: batch.batchId,
      expectedState: batch.state,
      state: "ANCHORED",
      failureReason: null,
      nowIso,
      anchoredAt: nowIso,
    });
    batch = cas.batch;
    if (!cas.conflicted) {
      this.telemetry?.inc("handrail_checkpoint_anchored_total", 1);
    }
    return batch;
  }

  /** Resumes any incomplete batches in strict ascending treeSize order (crash/outage recovery). */
  async resumeIncompleteBatches(): Promise<CheckpointBatchRecord[]> {
    await this.ensureInitialized();
    await this.assertLogNotFrozen();
    const pending = await this.stateStore.listBatchesByStates(this.logId, INCOMPLETE_STATES);
    const updated: CheckpointBatchRecord[] = [];
    for (const batch of pending) {
      const next = await this.advanceBatch(batch);
      updated.push(next);
      if (next.state === "FORK_DETECTED") {
        break;
      }
    }
    return updated;
  }

  /**
   * Processes a batch of opaque leaf commitment submissions idempotently through the full
   * RECEIVED -> DEDUPLICATED -> APPENDED -> SIGNED -> ARCHIVED -> WITNESSED -> ANCHORED lifecycle.
   */
  async processSubmissionBatch(rawSubmissions: readonly CheckpointSubmissionMessageV1[]): Promise<CheckpointAnchorResultV1[]> {
    await this.ensureInitialized();
    await this.assertLogNotFrozen();
    if (rawSubmissions.length === 0) return [];
    const parsed = rawSubmissions.map((m) => CheckpointSubmissionMessageV1Schema.parse(m));

    if (this.crashHooks.beforePersistAppend) {
      await this.crashHooks.beforePersistAppend(parsed);
    }

    const maxRetention = Math.max(
      this.minRetentionDays,
      ...parsed.map((p) => p.retentionDays)
    );

    // Retry optimistic append on concurrent writer conflict
    let attempts = 0;
    while (attempts < 5) {
      attempts += 1;
      const head = await this.stateStore.getLogHead(this.logId);
      const batchId = randomUUID();
      const appendRes = await this.stateStore.appendBatchOptimistic({
        logId: this.logId,
        batchId,
        expectedTreeSize: head.treeSize,
        submissions: parsed.map((p) => ({ submissionId: p.submissionId, leafHash: p.leafHash })),
        retentionDays: maxRetention,
        nowIso: this.now().toISOString(),
      });

      if (appendRes.kind === "concurrency_conflict") {
        continue;
      }
      if (appendRes.kind === "submission_conflict") {
        throw new Error(
          `SUBMISSION_CONFLICT: submissionId '${appendRes.submissionId}' already anchored with leafHash '${appendRes.existingLeafHash}', cannot overwrite with '${appendRes.incomingLeafHash}'`
        );
      }
      if (appendRes.kind === "all_deduplicated") {
        // Resume any incomplete batches for deduplicated submissions in treeSize order
        const uniqueBatches = [...new Map([...appendRes.existingBatches.values()].map((b) => [b.batchId, b])).values()];
        uniqueBatches.sort((a, b) => a.treeSize - b.treeSize);
        for (const existingBatch of uniqueBatches) {
          if (existingBatch.state !== "ANCHORED" && existingBatch.state !== "FORK_DETECTED") {
            await this.advanceBatch(existingBatch);
          }
        }
        const results: CheckpointAnchorResultV1[] = [];
        for (const msg of parsed) {
          const rec = await this.getReceipt(msg.submissionId);
          if (rec) results.push(rec);
        }
        return results;
      }

      // Newly appended batch
      this.telemetry?.inc("handrail_checkpoint_leaves_appended_total", appendRes.appendedSubmissionIds.length);
      if (this.crashHooks.afterAppend) {
        await this.crashHooks.afterAppend(appendRes.batch);
      }

      // Resume any earlier incomplete batches first so witness advances monotonically
      const earlierIncomplete = (await this.stateStore.listBatchesByStates(this.logId, INCOMPLETE_STATES)).filter(
        (b) => b.treeSize < appendRes.batch.treeSize
      );
      for (const earlier of earlierIncomplete) {
        await this.advanceBatch(earlier);
      }

      await this.advanceBatch(appendRes.batch);

      const results: CheckpointAnchorResultV1[] = [];
      for (const msg of parsed) {
        const rec = await this.getReceipt(msg.submissionId);
        if (rec) results.push(rec);
      }
      return results;
    }

    throw new Error("Exceeded optimistic concurrency retries appending checkpoint batch");
  }

  /**
   * Consumes up to `maxMessages` from Account B's durable ingestion queue, processes them
   * through the checkpoint pipeline, and deletes queue messages ONLY once persisted
   * (preserving redelivery on crash-before-persist or witness/archive retry as needed).
   */
  async consumeQueueOnce(maxMessages = 10, visibilityTimeoutMs = 30_000): Promise<{
    received: number;
    acknowledged: number;
    results: CheckpointAnchorResultV1[];
  }> {
    if (!this.queue) {
      throw new Error("CheckpointService was constructed without a CheckpointQueue");
    }
    const deliveries = await this.queue.receive(maxMessages, visibilityTimeoutMs);
    if (deliveries.length === 0) {
      return { received: 0, acknowledged: 0, results: [] };
    }

    const results = await this.processSubmissionBatch(deliveries.map((d) => d.message));
    const resultBySubmission = new Map(results.map((r) => [r.submissionId, r]));

    let acknowledged = 0;
    for (const delivery of deliveries) {
      const res = resultBySubmission.get(delivery.message.submissionId);
      // Acknowledge/delete from queue ONLY when terminally ANCHORED
      if (res && res.anchored && res.state === "ANCHORED") {
        if (this.crashHooks.beforeQueueAcknowledge) {
          await this.crashHooks.beforeQueueAcknowledge(delivery.receiptHandle, delivery.message.submissionId);
        }
        await this.queue.acknowledge(delivery.receiptHandle);
        acknowledged += 1;
      }
    }

    return { received: deliveries.length, acknowledged, results };
  }

  /** Returns the current durable status & full proof receipt for a given submissionId (checkpointId). */
  async getReceipt(submissionId: string): Promise<CheckpointAnchorResultV1 | null> {
    const found = await this.stateStore.getLeafBySubmissionId(this.logId, submissionId);
    if (!found) return null;
    const { leaf, batch } = found;
    const leafHashes = await this.stateStore.getAllLeafHashes(this.logId, batch.treeSize);
    const inclusionProof = generateMerkleInclusionProof(leafHashes, leaf.leafIndex, this.logId, batch.treeSize);

    const anchored =
      batch.state === "ANCHORED" &&
      batch.signedTreeHead !== null &&
      batch.archiveRecord !== null &&
      batch.witnessReceipt !== null;

    return {
      submissionId: leaf.submissionId,
      batchId: batch.batchId,
      logId: this.logId,
      state: batch.state,
      anchored,
      leafIndex: leaf.leafIndex,
      leafHash: leaf.leafHash,
      treeSize: batch.treeSize,
      rootHash: batch.rootHash,
      signedTreeHead: batch.signedTreeHead,
      inclusionProof,
      consistencyProof: batch.consistencyProof,
      archiveRecord: batch.archiveRecord,
      witnessReceipt: batch.witnessReceipt,
      failureReason: batch.failureReason,
      updatedAt: batch.updatedAt,
    };
  }

  async getLatestAnchoredTreeHead(): Promise<{
    signedTreeHead: SignedTreeHeadV1;
    witnessReceipt: CheckpointBatchRecord["witnessReceipt"];
    archiveRecord: CheckpointBatchRecord["archiveRecord"];
  } | null> {
    const anchored = await this.stateStore.listBatchesByStates(this.logId, ["ANCHORED"]);
    if (anchored.length === 0) return null;
    const latest = anchored[anchored.length - 1];
    if (!latest.signedTreeHead) return null;
    return {
      signedTreeHead: latest.signedTreeHead,
      witnessReceipt: latest.witnessReceipt,
      archiveRecord: latest.archiveRecord,
    };
  }

  async getConsistencyProof(firstTreeSize: number, secondTreeSize?: number): Promise<MerkleConsistencyProofV1> {
    const head = await this.stateStore.getLogHead(this.logId);
    const targetSecond = secondTreeSize ?? head.treeSize;
    if (targetSecond > head.treeSize || firstTreeSize < 0 || firstTreeSize > targetSecond) {
      throw new Error(
        `Invalid consistency proof range (${firstTreeSize} -> ${targetSecond}) for log treeSize ${head.treeSize}`
      );
    }
    const leaves = await this.stateStore.getAllLeafHashes(this.logId, targetSecond);
    const proof = generateMerkleConsistencyProof(leaves, firstTreeSize, targetSecond, this.logId);
    const check = verifyMerkleConsistencyProof(proof);
    if (!check.ok) {
      throw new Error(`Internal consistency proof verification failed: ${check.reason}`);
    }
    return proof;
  }

  async getPublicKeyBundle(): Promise<{
    logId: string;
    checkpointKeys: CheckpointSigningKeyDescriptor[];
    witnessKeys: WitnessKeyDescriptor[];
  }> {
    await this.ensureInitialized();
    const [checkpointKeys, witnessKeys] = await Promise.all([
      this.stateStore.listSigningKeys(),
      this.witness.getPublicKeys(),
    ]);
    return { logId: this.logId, checkpointKeys, witnessKeys };
  }

  async getHealth(): Promise<CheckpointHealthStatus> {
    const [head, incomplete, forks, observed] = await Promise.all([
      this.stateStore.getLogHead(this.logId),
      this.stateStore.listBatchesByStates(this.logId, INCOMPLETE_STATES),
      this.stateStore.listBatchesByStates(this.logId, ["FORK_DETECTED"]),
      this.witness.getLatestObservedHead(this.logId).catch(() => null),
    ]);
    const witnessPending = incomplete.filter((b) => b.state === "WITNESS_PENDING").length;
    const frozen = forks.length > 0;
    const degraded = incomplete.length > 0 || frozen;
    return {
      status: degraded ? "degraded" : "ok",
      frozen,
      logId: this.logId,
      treeSize: head.treeSize,
      rootHash: head.rootHash,
      witnessTrustDomain: this.witness.trustDomain,
      witnessedTreeSize: observed?.treeSize ?? null,
      incompleteBatches: incomplete.length,
      witnessPendingBatches: witnessPending,
      forkDetectedBatches: forks.length,
      archiveProvider: this.archive.providerName,
      signerProvider: this.signer.providerName,
      stateStoreProvider: this.stateStore.providerName,
    };
  }
}
