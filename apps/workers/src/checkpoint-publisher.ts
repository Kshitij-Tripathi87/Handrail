import {
  CHECKPOINT_LEAF_PROTOCOL_V1,
  type CheckpointAnchorResultV1,
  type CheckpointSubmissionMessageV1,
} from "@handrail/contracts";
import { verifyCheckpointLeafOpening, verifyMerkleInclusionProof } from "@handrail/evidence";
import type { HandrailTelemetry } from "@handrail/observability";
import type { CoalescedCheckpointBatchItem, ControlPlaneStore } from "@handrail/proposal-domain";

/**
 * Account A -> Account B cross-account ingestion queue publisher contract (ADR-015, D2.2).
 *
 * Strictly transmits opaque leaf commitments (`submissionId`, `leafHash`, `retentionDays`, `submittedAt`)
 * — NEVER tenant IDs, customer IDs, aggregate IDs, event digests, nonces, or business payloads.
 */
export interface CheckpointQueuePublisher {
  enqueue(message: CheckpointSubmissionMessageV1): Promise<{ messageId: string }>;
}

/**
 * Optional read-only Account B status/receipt client used by Account A's publisher
 * to reconcile confirmed anchor receipts back into tenant-scoped `checkpoint_anchors`.
 */
export interface CheckpointReceiptClient {
  getReceipt(submissionId: string): Promise<CheckpointAnchorResultV1 | null>;
}

export interface CheckpointOutboxPublisherOptions {
  store: ControlPlaneStore;
  queue: CheckpointQueuePublisher;
  receiptClient?: CheckpointReceiptClient;
  telemetry?: HandrailTelemetry;
  now?: () => Date;
  leaseDurationMs?: number;
  retryDelayMs?: number;
  batchLimitPerTenant?: number;
  /** Optional crash/fault hook for deterministic failure-injection tests (D2.6). */
  afterQueueEnqueueHook?: (item: CoalescedCheckpointBatchItem, messageId: string) => Promise<void> | void;
}

export interface CheckpointPublishReport {
  acquired: boolean;
  claimedAggregates: number;
  enqueuedCount: number;
  dispatchFailedCount: number;
  anchoredCount: number;
  degradedUnwitnessedCount: number;
  reconciledFailedCount: number;
  frozenCount: number;
}

/**
 * Account A Control Plane Checkpoint Outbox Publisher (ADR-015, D2.2).
 *
 * Reads uncommitted/pending rows from `checkpoint_outbox` (which committed atomically
 * with `audit_events`), batches and coalesces per aggregate to the highest pending
 * sequence, sends strictly opaque leaf commitments to Account B's durable queue,
 * and reconciles returned anchor receipts into `checkpoint_anchors` without ever
 * holding Account B signing keys or S3 archive write permissions.
 */
export class CheckpointOutboxPublisher {
  private readonly store: ControlPlaneStore;
  private readonly queue: CheckpointQueuePublisher;
  private readonly receiptClient?: CheckpointReceiptClient;
  private readonly telemetry?: HandrailTelemetry;
  private readonly now: () => Date;
  private readonly leaseDurationMs: number;
  private readonly retryDelayMs: number;
  private readonly batchLimitPerTenant: number;
  private readonly afterQueueEnqueueHook?: (
    item: CoalescedCheckpointBatchItem,
    messageId: string
  ) => Promise<void> | void;

  constructor(opts: CheckpointOutboxPublisherOptions) {
    this.store = opts.store;
    this.queue = opts.queue;
    this.receiptClient = opts.receiptClient;
    this.telemetry = opts.telemetry;
    this.now = opts.now ?? (() => new Date());
    this.leaseDurationMs = opts.leaseDurationMs ?? 30_000;
    this.retryDelayMs = opts.retryDelayMs ?? 15_000;
    this.batchLimitPerTenant = opts.batchLimitPerTenant ?? 200;
    this.afterQueueEnqueueHook = opts.afterQueueEnqueueHook;
  }

  /**
   * Claims coalesced pending outbox entries per tenant and enqueues strictly opaque
   * commitment messages onto Account B's durable queue.
   */
  async publishPendingOnce(): Promise<CheckpointPublishReport> {
    if (!this.store.claimCoalescedCheckpointBatch || !this.store.recordCheckpointDispatchFailure) {
      return {
        acquired: false,
        claimedAggregates: 0,
        enqueuedCount: 0,
        dispatchFailedCount: 0,
        anchoredCount: 0,
        degradedUnwitnessedCount: 0,
        reconciledFailedCount: 0,
        frozenCount: 0,
      };
    }

    const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:checkpoint_publisher", async () => {
      const tenants = await this.store.listActiveTenantIds();
      const nowIso = this.now().toISOString();
      const retryAtIso = new Date(this.now().getTime() + this.retryDelayMs).toISOString();

      let claimedAggregates = 0;
      let enqueuedCount = 0;
      let dispatchFailedCount = 0;
      let anchoredCount = 0;
      let degradedUnwitnessedCount = 0;
      let reconciledFailedCount = 0;
      let frozenCount = 0;

      for (const tenantId of tenants) {
        const batch = await this.store.claimCoalescedCheckpointBatch!({
          tenantId,
          nowIso,
          leaseDurationMs: this.leaseDurationMs,
          limit: this.batchLimitPerTenant,
        });
        claimedAggregates += batch.length;

        for (const item of batch) {
          // WP-R4 Workstream D1: on retry / stale-lease recovery, check Account B's durable
          // deduplication receipt store BEFORE re-enqueuing so already-anchored or conflicting
          // submissions reconcile immediately without redundant queue sends.
          const isRetryOrRecovery =
            (item.attempts ?? 1) > 1 ||
            item.previousStatus === "DISPATCHED" ||
            item.previousStatus === "DEGRADED_UNWITNESSED";
          if (this.receiptClient && isRetryOrRecovery) {
            try {
              const existingReceipt = await this.receiptClient.getReceipt(item.headOutboxId);
              if (existingReceipt) {
                const isConflict =
                  existingReceipt.submissionId !== item.headOutboxId ||
                  existingReceipt.leafHash !== item.leafHash;
                if (
                  isConflict ||
                  existingReceipt.state === "ANCHORED" ||
                  existingReceipt.state === "FORK_DETECTED"
                ) {
                  const outcome = await this.reconcileItemReceipt(item, nowIso, retryAtIso, existingReceipt);
                  if (outcome === "anchored") anchoredCount += 1;
                  else if (outcome === "degraded_unwitnessed") degradedUnwitnessedCount += 1;
                  else if (outcome === "frozen") {
                    frozenCount += 1;
                    reconciledFailedCount += 1;
                  } else if (outcome === "failed") reconciledFailedCount += 1;
                  continue;
                }
              }
            } catch {
              // Fall through to standard enqueue path if pre-check lookup transiently fails
            }
          }

          const message: CheckpointSubmissionMessageV1 = {
            protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
            submissionId: item.headOutboxId,
            leafHash: item.leafHash,
            retentionDays: item.retentionDays,
            submittedAt: nowIso,
          };

          let enqueuedMessageId: string;
          try {
            const enqueued = await this.queue.enqueue(message);
            enqueuedMessageId = enqueued.messageId;
            enqueuedCount += 1;
            this.telemetry?.inc("handrail_checkpoint_outbox_enqueued_total", 1);
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            const isSubmissionConflict = errMsg.includes("SUBMISSION_CONFLICT");
            dispatchFailedCount += 1;
            this.telemetry?.inc("handrail_checkpoint_outbox_dispatch_failed_total", 1);
            if (isSubmissionConflict) {
              frozenCount += 1;
              this.telemetry?.inc("handrail_checkpoint_fork_detected_total", 1);
            }
            await this.store.recordCheckpointDispatchFailure!({
              tenantId,
              outboxIds: item.coveredOutboxIds,
              error: isSubmissionConflict ? `CONFLICT_FROZEN: ${errMsg}` : errMsg,
              nextAttemptAt: retryAtIso,
              nowIso,
              freeze: isSubmissionConflict,
            });
            continue;
          }

          if (this.afterQueueEnqueueHook) {
            await this.afterQueueEnqueueHook(item, enqueuedMessageId);
          }

          if (this.receiptClient) {
            const outcome = await this.reconcileItemReceipt(item, nowIso, retryAtIso);
            if (outcome === "anchored") anchoredCount += 1;
            else if (outcome === "degraded_unwitnessed") degradedUnwitnessedCount += 1;
            else if (outcome === "frozen") {
              frozenCount += 1;
              reconciledFailedCount += 1;
            } else if (outcome === "failed") reconciledFailedCount += 1;
          }
        }
      }

      return {
        claimedAggregates,
        enqueuedCount,
        dispatchFailedCount,
        anchoredCount,
        degradedUnwitnessedCount,
        reconciledFailedCount,
        frozenCount,
      };
    });

    return {
      acquired: lockRes.acquired,
      claimedAggregates: lockRes.result?.claimedAggregates ?? 0,
      enqueuedCount: lockRes.result?.enqueuedCount ?? 0,
      dispatchFailedCount: lockRes.result?.dispatchFailedCount ?? 0,
      anchoredCount: lockRes.result?.anchoredCount ?? 0,
      degradedUnwitnessedCount: lockRes.result?.degradedUnwitnessedCount ?? 0,
      reconciledFailedCount: lockRes.result?.reconciledFailedCount ?? 0,
      frozenCount: lockRes.result?.frozenCount ?? 0,
    };
  }

  /**
   * Reconciles a specific batch item against Account B's receipt client (or a directly supplied receipt)
   * with cryptographic verification of leaf opening + Merkle inclusion proof before recording `ANCHORED`.
   */
  async reconcileItemReceipt(
    item: CoalescedCheckpointBatchItem,
    nowIso: string = this.now().toISOString(),
    retryAtIso: string = new Date(this.now().getTime() + this.retryDelayMs).toISOString(),
    directReceipt?: CheckpointAnchorResultV1 | null
  ): Promise<"pending" | "anchored" | "degraded_unwitnessed" | "failed" | "frozen"> {
    if (!this.store.recordCheckpointAnchorResult) {
      return "pending";
    }
    const receipt = directReceipt !== undefined ? directReceipt : await this.receiptClient?.getReceipt(item.headOutboxId);
    if (!receipt) {
      return "pending";
    }
    if (receipt.submissionId !== item.headOutboxId || receipt.leafHash !== item.leafHash) {
      this.telemetry?.inc("handrail_checkpoint_fork_detected_total", 1);
      await this.store.recordCheckpointDispatchFailure?.({
        tenantId: item.tenantId,
        outboxIds: item.coveredOutboxIds,
        error: `CONFLICT_FROZEN: Account B receipt mismatch for submission ${item.headOutboxId} (expected leafHash ${item.leafHash}, got ${receipt.leafHash})`,
        nextAttemptAt: retryAtIso,
        nowIso,
        freeze: true,
      });
      return "frozen";
    }

    // Defense-in-depth: Account A independently verifies leaf opening and Merkle inclusion
    // before ever accepting an ANCHORED claim from Account B.
    let validatedReceipt = receipt;
    if (receipt.anchored) {
      const openingCheck = verifyCheckpointLeafOpening(item.opening, receipt.leafHash);
      const inclusionCheck = receipt.inclusionProof
        ? verifyMerkleInclusionProof(receipt.inclusionProof)
        : { ok: false, reason: "Missing inclusionProof on ANCHORED receipt" };
      const inclusionMatchesHead =
        receipt.inclusionProof &&
        receipt.signedTreeHead &&
        receipt.inclusionProof.leafHash === item.leafHash &&
        receipt.inclusionProof.rootHash === receipt.signedTreeHead.rootHash &&
        receipt.inclusionProof.treeSize === receipt.signedTreeHead.treeSize;

      if (
        !openingCheck.ok ||
        !inclusionCheck.ok ||
        !inclusionMatchesHead ||
        !receipt.archiveRecord ||
        !receipt.witnessReceipt
      ) {
        this.telemetry?.inc("handrail_checkpoint_fork_detected_total", 1);
        validatedReceipt = {
          ...receipt,
          state: "FORK_DETECTED",
          anchored: false,
          failureReason:
            openingCheck.reason ??
            inclusionCheck.reason ??
            "Receipt failed Account A inclusion/archive/witness completeness check",
        };
      }
    }

    const saved = await this.store.recordCheckpointAnchorResult({
      tenantId: item.tenantId,
      headOutboxId: item.headOutboxId,
      coveredOutboxIds: item.coveredOutboxIds,
      coveredFromSequence: item.coveredFromSequence,
      coveredToSequence: item.coveredToSequence,
      opening: item.opening,
      result: validatedReceipt,
      nowIso,
      retryAtIso,
    });

    if (saved.anchored) {
      this.telemetry?.inc("handrail_checkpoint_anchored_total", 1);
      return "anchored";
    }
    if (saved.state === "WITNESS_PENDING") {
      this.telemetry?.inc("handrail_checkpoint_degraded_unwitnessed_total", 1);
      return "degraded_unwitnessed";
    }
    if (saved.state === "FORK_DETECTED") {
      this.telemetry?.inc("handrail_checkpoint_reconcile_failed_total", 1);
      return "frozen";
    }
    this.telemetry?.inc("handrail_checkpoint_reconcile_failed_total", 1);
    return "failed";
  }
}

export interface HttpCheckpointQueueClientOptions {
  baseUrl: string;
  authToken: string;
  /** Optional mTLS client-cert fingerprint forwarded over PrivateLink/mesh. */
  mtlsFingerprint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Account A HTTP client for submitting strictly opaque checkpoint leaf commitments
 * to Account B's isolated Checkpoint Service (`/v1/checkpoints/submit` & `/v1/checkpoints/:id`).
 */
export class HttpCheckpointQueueClient implements CheckpointQueuePublisher, CheckpointReceiptClient {
  private readonly baseUrl: string;
  private readonly authToken: string;
  private readonly mtlsFingerprint?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpCheckpointQueueClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.authToken = opts.authToken;
    this.mtlsFingerprint = opts.mtlsFingerprint;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private buildHeaders(includeJsonContentType = false): Record<string, string> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.authToken}`,
    };
    if (includeJsonContentType) {
      headers["content-type"] = "application/json";
    }
    if (this.mtlsFingerprint) {
      headers["x-handrail-mtls-fingerprint"] = this.mtlsFingerprint;
    }
    return headers;
  }

  async enqueue(message: CheckpointSubmissionMessageV1): Promise<{ messageId: string }> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/checkpoints/submit`, {
      method: "POST",
      headers: this.buildHeaders(true),
      body: JSON.stringify({ submissions: [message] }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Checkpoint service submit failed (HTTP ${res.status}): ${body.slice(0, 240)}`);
    }
    return { messageId: message.submissionId };
  }

  async getReceipt(submissionId: string): Promise<CheckpointAnchorResultV1 | null> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/v1/checkpoints/${encodeURIComponent(submissionId)}`,
      {
        method: "GET",
        headers: this.buildHeaders(false),
        signal: AbortSignal.timeout(this.timeoutMs),
      }
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Checkpoint service receipt query failed (HTTP ${res.status}): ${body.slice(0, 240)}`);
    }
    return (await res.json()) as CheckpointAnchorResultV1;
  }
}
