import { z } from "zod";

/**
 * Handrail Independent Evidence Anchoring Protocol Contracts (ADR-015, D2.0).
 *
 * Designed holistically across:
 *  - D2: Independent Checkpoint Service, RFC 9162 Merkle log, KMS Ed25519, S3 Object Lock, Witness
 *  - D3: Public-key-only customer evidence bundle v2 & zero-dependency offline verifier
 *  - D4: 5-truths operator evidence console
 *  - D5: Two-account AWS staging (Account A Control Plane / Account B Evidence Security Domain)
 */

export const CHECKPOINT_LEAF_PROTOCOL_V1 = "handrail.checkpoint-leaf.v1" as const;
export const SIGNED_TREE_HEAD_PROTOCOL_V1 = "handrail.signed-tree-head.v1" as const;
export const CHECKPOINT_ARCHIVE_PROTOCOL_V1 = "handrail.checkpoint-archive.v1" as const;
export const CHECKPOINT_ARCHIVE_REF_PROTOCOL_V1 = "handrail.checkpoint-archive-ref.v1" as const;
export const WITNESS_RECEIPT_PROTOCOL_V1 = "handrail.witness-receipt.v1" as const;
export const MERKLE_INCLUSION_PROOF_PROTOCOL_V1 = "handrail.merkle-inclusion-proof.v1" as const;
export const MERKLE_CONSISTENCY_PROOF_PROTOCOL_V1 = "handrail.merkle-consistency-proof.v1" as const;
export const EVIDENCE_BUNDLE_PROTOCOL_V2 = "handrail.evidence-bundle.v2" as const;

/** Domain separation prefixes prepended to canonical JSON before Ed25519 RAW signing. */
export const SIGNED_TREE_HEAD_DOMAIN_PREFIX = "handrail.signed-tree-head.v1\n" as const;
export const WITNESS_RECEIPT_DOMAIN_PREFIX = "handrail.witness-receipt.v1\n" as const;

/** AWS KMS Ed25519 raw message signing byte limit (ED25519_SHA_512 + MessageType: RAW). */
export const KMS_ED25519_MAX_RAW_MESSAGE_BYTES = 4096 as const;

/** Minimum contractual immutable retention for shadow_pilot_v1 & production checkpoints (days). */
export const MIN_CONTRACTUAL_RETENTION_DAYS = 90 as const;

export const CHECKPOINT_SIGNATURE_ALGORITHM = "ED25519_SHA_512" as const;
export const CHECKPOINT_KMS_KEY_SPEC = "ECC_NIST_EDWARDS25519" as const;
export const CHECKPOINT_KMS_MESSAGE_TYPE = "RAW" as const;

export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;
export const NONCE_256_HEX_REGEX = /^[0-9a-f]{64}$/;

export const CHECKPOINT_LIFECYCLE_STATES = [
  "RECEIVED",
  "DEDUPLICATED",
  "APPENDED",
  "SIGNED",
  "ARCHIVED",
  "WITNESSED",
  "ANCHORED",
  "SIGN_FAILED",
  "ARCHIVE_FAILED",
  "WITNESS_PENDING",
  "FORK_DETECTED",
] as const;
export type CheckpointLifecycleState = (typeof CHECKPOINT_LIFECYCLE_STATES)[number];

export const CHECKPOINT_OUTBOX_STATUSES = [
  "PENDING",
  "DISPATCHED",
  "ACKNOWLEDGED",
  "DEGRADED_UNWITNESSED",
  "FAILED",
] as const;
export type CheckpointOutboxStatus = (typeof CHECKPOINT_OUTBOX_STATUSES)[number];

export const WITNESS_TRUST_DOMAINS = [
  "independent_external",
  "account_b_co_located",
  "local_test_double",
] as const;
export type WitnessTrustDomain = (typeof WITNESS_TRUST_DOMAINS)[number];

export const CHECKPOINT_ARCHIVE_PROVIDERS = [
  "aws_s3_object_lock",
  "local_object_lock_double",
] as const;
export type CheckpointArchiveProvider = (typeof CHECKPOINT_ARCHIVE_PROVIDERS)[number];

// ---------------------------------------------------------------------------
// 1. Privacy-preserving leaf commitment & external log leaf
// ---------------------------------------------------------------------------

/**
 * Private leaf opening held strictly in Account A and exported ONLY inside the
 * owning customer's evidence bundle. Never transmitted to Account B or the external log.
 */
export const CheckpointLeafOpeningV1Schema = z.object({
  protocol: z.literal(CHECKPOINT_LEAF_PROTOCOL_V1),
  tenantId: z.string().min(1),
  aggregateId: z.string().min(1),
  sequence: z.number().int().positive(),
  eventDigest: z.string().regex(SHA256_HEX_REGEX, "eventDigest must be 64 lowercase hex chars"),
  hashVersion: z.enum(["v1", "v2"]),
  checkpointId: z.string().uuid(),
  /** 256-bit cryptographically random nonce (64 lowercase hex chars). */
  nonce: z.string().regex(NONCE_256_HEX_REGEX, "nonce must be 64 lowercase hex chars (256 bits)"),
});
export type CheckpointLeafOpeningV1 = z.infer<typeof CheckpointLeafOpeningV1Schema>;

/**
 * Opaque commitment entry stored in Account B's append-only Merkle transparency log.
 * Contains ZERO tenant identifiers, customer IDs, aggregate IDs, or business payloads.
 */
export const CheckpointLeafV1Schema = z.object({
  protocol: z.literal(CHECKPOINT_LEAF_PROTOCOL_V1),
  submissionId: z.string().uuid(),
  leafIndex: z.number().int().nonnegative(),
  leafHash: z.string().regex(SHA256_HEX_REGEX, "leafHash must be 64 lowercase hex chars"),
  appendedAt: z.string().datetime(),
});
export type CheckpointLeafV1 = z.infer<typeof CheckpointLeafV1Schema>;

/**
 * Cross-account submission message placed by Account A's outbox publisher onto Account B's queue.
 * Strictly opaque: carries only submissionId (checkpointId), leafHash, and contractual retentionDays.
 */
export const CheckpointSubmissionMessageV1Schema = z.object({
  protocol: z.literal(CHECKPOINT_LEAF_PROTOCOL_V1),
  submissionId: z.string().uuid(),
  leafHash: z.string().regex(SHA256_HEX_REGEX, "leafHash must be 64 lowercase hex chars"),
  retentionDays: z.number().int().min(1),
  submittedAt: z.string().datetime(),
});
export type CheckpointSubmissionMessageV1 = z.infer<typeof CheckpointSubmissionMessageV1Schema>;

// ---------------------------------------------------------------------------
// 2. Signed Tree Head (STH) — AWS KMS ECC_NIST_EDWARDS25519 / ED25519_SHA_512 RAW
// ---------------------------------------------------------------------------

export const UnsignedSignedTreeHeadV1Schema = z.object({
  protocolVersion: z.literal(SIGNED_TREE_HEAD_PROTOCOL_V1),
  logId: z.string().min(1).max(128),
  treeSize: z.number().int().positive(),
  rootHash: z.string().regex(SHA256_HEX_REGEX, "rootHash must be 64 lowercase hex chars"),
  issuedAt: z.string().datetime(),
  keyId: z.string().min(1).max(256),
  keyArn: z.string().min(1).max(512).optional(),
  signatureAlgorithm: z.literal(CHECKPOINT_SIGNATURE_ALGORITHM),
});
export type UnsignedSignedTreeHeadV1 = z.infer<typeof UnsignedSignedTreeHeadV1Schema>;

export const SignedTreeHeadV1Schema = UnsignedSignedTreeHeadV1Schema.extend({
  /** Standard base64-encoded 64-byte raw Ed25519 signature over domain-separated canonical bytes. */
  signature: z.string().min(1),
});
export type SignedTreeHeadV1 = z.infer<typeof SignedTreeHeadV1Schema>;

// ---------------------------------------------------------------------------
// 3. RFC 9162 Merkle Inclusion & Consistency Proofs
// ---------------------------------------------------------------------------

export const MerkleInclusionProofV1Schema = z.object({
  protocolVersion: z.literal(MERKLE_INCLUSION_PROOF_PROTOCOL_V1),
  logId: z.string().min(1),
  leafIndex: z.number().int().nonnegative(),
  treeSize: z.number().int().positive(),
  leafHash: z.string().regex(SHA256_HEX_REGEX),
  rootHash: z.string().regex(SHA256_HEX_REGEX),
  hashes: z.array(z.string().regex(SHA256_HEX_REGEX)),
});
export type MerkleInclusionProofV1 = z.infer<typeof MerkleInclusionProofV1Schema>;

export const MerkleConsistencyProofV1Schema = z.object({
  protocolVersion: z.literal(MERKLE_CONSISTENCY_PROOF_PROTOCOL_V1),
  logId: z.string().min(1),
  firstTreeSize: z.number().int().nonnegative(),
  secondTreeSize: z.number().int().nonnegative(),
  firstRootHash: z.string().regex(SHA256_HEX_REGEX),
  secondRootHash: z.string().regex(SHA256_HEX_REGEX),
  hashes: z.array(z.string().regex(SHA256_HEX_REGEX)),
});
export type MerkleConsistencyProofV1 = z.infer<typeof MerkleConsistencyProofV1Schema>;

// ---------------------------------------------------------------------------
// 4. Version-Pinned Immutable S3 Object Lock Archive Record
// ---------------------------------------------------------------------------

export const CheckpointArchivePayloadV1Schema = z.object({
  protocolVersion: z.literal(CHECKPOINT_ARCHIVE_PROTOCOL_V1),
  logId: z.string().min(1),
  batchId: z.string().uuid(),
  treeSize: z.number().int().positive(),
  previousTreeSize: z.number().int().nonnegative(),
  previousRootHash: z.string().regex(SHA256_HEX_REGEX).nullable(),
  signedTreeHead: SignedTreeHeadV1Schema,
  leaves: z.array(CheckpointLeafV1Schema).min(1),
  consistencyProof: MerkleConsistencyProofV1Schema.nullable(),
  archivedAt: z.string().datetime(),
});
export type CheckpointArchivePayloadV1 = z.infer<typeof CheckpointArchivePayloadV1Schema>;

export const CheckpointArchiveRecordV1Schema = z.object({
  protocolVersion: z.literal(CHECKPOINT_ARCHIVE_REF_PROTOCOL_V1),
  provider: z.enum(CHECKPOINT_ARCHIVE_PROVIDERS),
  bucket: z.string().min(1),
  objectKey: z.string().min(1),
  /** Explicit immutable S3 VersionId; never rely on mutable "latest" object pointer. */
  versionId: z.string().min(1),
  etag: z.string().min(1),
  sha256Checksum: z.string().regex(SHA256_HEX_REGEX),
  sha256ChecksumBase64: z.string().min(1),
  /** Compliance-mode retention strictly required; Governance mode is rejected. */
  objectLockMode: z.literal("COMPLIANCE"),
  retainUntilDate: z.string().datetime(),
  retentionDays: z.number().int().positive(),
  /** Dedicated symmetric SSE-KMS encryption key (distinct from Ed25519 signing key). */
  kmsEncryptionKeyId: z.string().min(1),
  /** Timestamp of independent version-pinned GetObject + GetObjectRetention verification. */
  verifiedAt: z.string().datetime(),
  verifiedReadbackBytes: z.number().int().positive(),
});
export type CheckpointArchiveRecordV1 = z.infer<typeof CheckpointArchiveRecordV1Schema>;

// ---------------------------------------------------------------------------
// 5. Independent Witness Receipt
// ---------------------------------------------------------------------------

export const UnsignedWitnessReceiptV1Schema = z.object({
  protocolVersion: z.literal(WITNESS_RECEIPT_PROTOCOL_V1),
  witnessId: z.string().min(1).max(128),
  trustDomain: z.enum(WITNESS_TRUST_DOMAINS),
  logId: z.string().min(1).max(128),
  treeSize: z.number().int().positive(),
  rootHash: z.string().regex(SHA256_HEX_REGEX),
  previousTreeSize: z.number().int().nonnegative(),
  previousRootHash: z.string().regex(SHA256_HEX_REGEX).nullable(),
  consistencyVerified: z.literal(true),
  witnessedAt: z.string().datetime(),
  keyId: z.string().min(1).max(256),
  signatureAlgorithm: z.literal(CHECKPOINT_SIGNATURE_ALGORITHM),
});
export type UnsignedWitnessReceiptV1 = z.infer<typeof UnsignedWitnessReceiptV1Schema>;

export const WitnessReceiptV1Schema = UnsignedWitnessReceiptV1Schema.extend({
  signature: z.string().min(1),
});
export type WitnessReceiptV1 = z.infer<typeof WitnessReceiptV1Schema>;

// ---------------------------------------------------------------------------
// 6. Checkpoint Service Receipt & D3/D4 Forward-Compatible Evidence Contracts
// ---------------------------------------------------------------------------

export const CheckpointAnchorResultV1Schema = z.object({
  submissionId: z.string().uuid(),
  batchId: z.string().uuid(),
  logId: z.string().min(1),
  state: z.enum(CHECKPOINT_LIFECYCLE_STATES),
  anchored: z.boolean(),
  leafIndex: z.number().int().nonnegative(),
  leafHash: z.string().regex(SHA256_HEX_REGEX),
  treeSize: z.number().int().positive(),
  rootHash: z.string().regex(SHA256_HEX_REGEX),
  signedTreeHead: SignedTreeHeadV1Schema.nullable(),
  inclusionProof: MerkleInclusionProofV1Schema.nullable(),
  consistencyProof: MerkleConsistencyProofV1Schema.nullable(),
  archiveRecord: CheckpointArchiveRecordV1Schema.nullable(),
  witnessReceipt: WitnessReceiptV1Schema.nullable(),
  failureReason: z.string().nullable(),
  updatedAt: z.string().datetime(),
});
export type CheckpointAnchorResultV1 = z.infer<typeof CheckpointAnchorResultV1Schema>;

/**
 * Forward-compatible D3 customer anchor proof attachment inside EvidenceBundleV2.
 * Allows air-gapped public-key-only verification with zero shared secrets or Control Plane access.
 */
export interface EvidenceAnchorProofV2 {
  leafOpening: CheckpointLeafOpeningV1;
  signedTreeHead: SignedTreeHeadV1;
  inclusionProof: MerkleInclusionProofV1;
  consistencyProof: MerkleConsistencyProofV1 | null;
  archiveRecord: CheckpointArchiveRecordV1;
  witnessReceipt: WitnessReceiptV1 | null;
}

/**
 * Forward-compatible D4 operator evidence console model separating five distinct truths.
 * Missing anchor or witness must never render as successful verification.
 */
export interface ConsoleEvidenceFiveTruths {
  executionReceipt: {
    status: "present" | "missing" | "shadow_simulated";
    effectDigest: string | null;
  };
  targetReadback: {
    status: "verified" | "mismatch" | "pending_reconciliation" | "not_applicable_shadow";
    observedVersion: number | null;
  };
  auditChain: {
    status: "valid_v2" | "valid_mixed_v1_v2" | "valid_legacy_v1" | "corrupted";
    v2Events: number;
    legacyV1Events: number;
    brokenAtSequence: number | null;
  };
  externalCheckpoint: {
    status: "anchored" | "archived_unwitnessed" | "pending" | "failed" | "not_anchored";
    anchoredThroughSequence: number;
    unanchoredTailEvents: number;
    archiveVersionId: string | null;
    retainUntilDate: string | null;
  };
  witnessFreshness: {
    status: "witnessed_consistent" | "latest_head_confirmed" | "witness_pending" | "fork_or_rollback_detected" | "not_witnessed";
    trustDomain: WitnessTrustDomain | null;
    witnessedTreeSize: number | null;
    witnessedAt: string | null;
  };
}
