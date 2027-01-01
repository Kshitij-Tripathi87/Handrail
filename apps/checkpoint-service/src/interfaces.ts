import type {
  CheckpointArchivePayloadV1,
  CheckpointArchiveRecordV1,
  CheckpointLeafV1,
  CheckpointLifecycleState,
  CheckpointSubmissionMessageV1,
  MerkleConsistencyProofV1,
  SignedTreeHeadV1,
  SigningKeyStatus,
  UnsignedSignedTreeHeadV1,
  WitnessReceiptV1,
  WitnessTrustDomain,
} from "@handrail/contracts";

/**
 * Core Account B Adapter Interfaces for Handrail Independent Checkpoint Service (ADR-015, D2.4).
 *
 * All external AWS services (KMS Ed25519, S3 Object Lock, SQS FIFO, Witness, Durable DB)
 * sit behind explicit dependency-injected interfaces so production credentials are never
 * required for unit/contract/fault-injection testing.
 */

export interface CheckpointSigningKeyDescriptor {
  kid: string;
  keyArn?: string;
  publicKeyPem: string;
  purpose: "evidence_checkpoint";
  status: SigningKeyStatus;
  notBefore: string | null;
  notAfter: string | null;
  revokedAt: string | null;
  compromisedAt: string | null;
  createdAt: string;
}

export interface CheckpointSigner {
  readonly providerName: "aws_kms_ed25519" | "local_ed25519_double";
  readonly isTestDouble: boolean;
  /** Validates key spec (ECC_NIST_EDWARDS25519), usage (SIGN_VERIFY), and purpose separation. */
  verifyKeyConfiguration(): Promise<CheckpointSigningKeyDescriptor>;
  /** Signs domain-separated SignedTreeHeadV1 bytes (<= 4096B, ED25519_SHA_512, MessageType: RAW). */
  signTreeHead(unsigned: Omit<UnsignedSignedTreeHeadV1, "keyId" | "keyArn" | "signatureAlgorithm">): Promise<SignedTreeHeadV1>;
  /** Lists active and historical public verification keys for offline verifier distribution. */
  getPublicKeyHistory(): Promise<CheckpointSigningKeyDescriptor[]>;
}

export interface CheckpointArchivePutInput {
  payload: CheckpointArchivePayloadV1;
  retentionDays: number;
  nowIso: string;
}

export interface CheckpointArchive {
  readonly providerName: "aws_s3_object_lock" | "local_object_lock_double";
  readonly isTestDouble: boolean;
  /** Verifies bucket versioning and Object Lock COMPLIANCE readiness. */
  verifyBucketConfiguration(): Promise<void>;
  /**
   * Writes content-addressed immutable checkpoint object, then independently reads back
   * by exact VersionId + checks ObjectLockMode=COMPLIANCE + RetainUntilDate + SHA-256.
   */
  archiveAndVerify(input: CheckpointArchivePutInput): Promise<CheckpointArchiveRecordV1>;
  /**
   * Re-verifies a previously recorded version-pinned archive object by exact VersionId
   * (never by mutable latest key pointer).
   */
  verifyExistingRecord(record: CheckpointArchiveRecordV1): Promise<{ ok: boolean; reason?: string }>;
  /**
   * Attempts to recover an already-written version-pinned archive object for a deterministic
   * content-addressed key (e.g. when S3 succeeded but the PUT response was lost).
   */
  findExistingVerifiedArchive?(input: CheckpointArchivePutInput): Promise<CheckpointArchiveRecordV1 | null>;
}

export interface QueuedCheckpointDelivery {
  receiptHandle: string;
  messageId: string;
  receiveCount: number;
  message: CheckpointSubmissionMessageV1;
}

export interface CheckpointQueue {
  readonly providerName: "aws_sqs_fifo" | "local_durable_fifo_double";
  readonly isTestDouble: boolean;
  enqueue(message: CheckpointSubmissionMessageV1): Promise<{ messageId: string }>;
  receive(maxMessages: number, visibilityTimeoutMs?: number): Promise<QueuedCheckpointDelivery[]>;
  acknowledge(receiptHandle: string): Promise<void>;
}

export interface WitnessSubmissionInput {
  signedTreeHead: SignedTreeHeadV1;
  consistencyProof: MerkleConsistencyProofV1 | null;
}

export interface WitnessKeyDescriptor {
  kid: string;
  witnessId: string;
  trustDomain: WitnessTrustDomain;
  publicKeyPem: string;
  status: SigningKeyStatus;
  createdAt: string;
}

export interface CheckpointWitness {
  readonly witnessId: string;
  readonly trustDomain: WitnessTrustDomain;
  readonly isTestDouble: boolean;
  submitTreeHead(input: WitnessSubmissionInput): Promise<WitnessReceiptV1>;
  getLatestObservedHead(logId: string): Promise<{ treeSize: number; rootHash: string; receipt: WitnessReceiptV1 } | null>;
  getPublicKeys(): Promise<WitnessKeyDescriptor[]>;
}

export interface CheckpointLogHeadRecord {
  logId: string;
  treeSize: number;
  rootHash: string;
  lastBatchId: string | null;
  updatedAt: string;
}

export interface CheckpointBatchRecord {
  batchId: string;
  logId: string;
  state: CheckpointLifecycleState;
  previousTreeSize: number;
  previousRootHash: string | null;
  treeSize: number;
  rootHash: string;
  retentionDays: number;
  leaves: CheckpointLeafV1[];
  signedTreeHead: SignedTreeHeadV1 | null;
  consistencyProof: MerkleConsistencyProofV1 | null;
  archiveRecord: CheckpointArchiveRecordV1 | null;
  witnessReceipt: WitnessReceiptV1 | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  anchoredAt: string | null;
}

export interface AppendBatchOptimisticInput {
  logId: string;
  batchId: string;
  expectedTreeSize: number;
  submissions: Array<{ submissionId: string; leafHash: string }>;
  retentionDays: number;
  nowIso: string;
}

export type AppendBatchOptimisticResult =
  | {
      kind: "appended";
      batch: CheckpointBatchRecord;
      deduplicatedSubmissionIds: string[];
      appendedSubmissionIds: string[];
    }
  | {
      kind: "all_deduplicated";
      existingBatches: Map<string, CheckpointBatchRecord>;
      deduplicatedSubmissionIds: string[];
    }
  | {
      kind: "concurrency_conflict";
      actualTreeSize: number;
    }
  | {
      kind: "submission_conflict";
      submissionId: string;
      existingLeafHash: string;
      incomingLeafHash: string;
    };

export interface CheckpointStateStore {
  readonly providerName: "sqlite_durable" | "postgres_durable";
  getLogHead(logId: string): Promise<CheckpointLogHeadRecord>;
  getAllLeafHashes(logId: string, upToTreeSize?: number): Promise<string[]>;
  getLeafBySubmissionId(logId: string, submissionId: string): Promise<{ leaf: CheckpointLeafV1; batch: CheckpointBatchRecord } | null>;
  getBatchById(batchId: string): Promise<CheckpointBatchRecord | null>;
  listBatchesByStates(logId: string, states: readonly CheckpointLifecycleState[]): Promise<CheckpointBatchRecord[]>;
  appendBatchOptimistic(input: AppendBatchOptimisticInput): Promise<AppendBatchOptimisticResult>;
  updateBatchProgress(params: {
    batchId: string;
    state: CheckpointLifecycleState;
    /** Optional compare-and-swap precondition on prior persisted batch state (WP-R4). */
    expectedState?: CheckpointLifecycleState | readonly CheckpointLifecycleState[];
    signedTreeHead?: SignedTreeHeadV1 | null;
    archiveRecord?: CheckpointArchiveRecordV1 | null;
    witnessReceipt?: WitnessReceiptV1 | null;
    failureReason?: string | null;
    nowIso: string;
    anchoredAt?: string | null;
  }): Promise<CheckpointBatchRecord>;
  upsertSigningKey(key: CheckpointSigningKeyDescriptor): Promise<void>;
  listSigningKeys(): Promise<CheckpointSigningKeyDescriptor[]>;
}
