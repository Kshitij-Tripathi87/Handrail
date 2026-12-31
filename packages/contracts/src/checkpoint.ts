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
export const EVIDENCE_TRUST_STORE_PROTOCOL_V1 = "handrail.evidence-trust-store.v1" as const;
export const EVIDENCE_CANONICALIZATION_V1 = "handrail.canonical-json.v1" as const;

/** Domain separation prefixes prepended to canonical JSON before Ed25519 RAW signing. */
export const SIGNED_TREE_HEAD_DOMAIN_PREFIX = "handrail.signed-tree-head.v1\n" as const;
export const WITNESS_RECEIPT_DOMAIN_PREFIX = "handrail.witness-receipt.v1\n" as const;
export const EVIDENCE_TRUST_STORE_DOMAIN_PREFIX = "handrail.evidence-trust-store.v1\n" as const;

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

// ---------------------------------------------------------------------------
// 7. Independently Bootstrapped Public-Key Trust Store (ADR-015, D3.4)
// ---------------------------------------------------------------------------

export const TrustedPublicKeyEntryV1Schema = z.object({
  kid: z.string().min(1),
  key_arn: z.string().min(1).nullable().optional(),
  public_key_pem: z.string().min(1),
  purpose: z.enum(["approval", "policy", "evidence_checkpoint"]),
  algorithm: z.literal(CHECKPOINT_SIGNATURE_ALGORITHM),
  status: z.enum(["active", "grace", "retired", "revoked"]),
  not_before: z.string().datetime().nullable(),
  not_after: z.string().datetime().nullable(),
  retired_at: z.string().datetime().nullable().optional(),
  revoked_at: z.string().datetime().nullable(),
  compromised_at: z.string().datetime().nullable(),
  revocation_reason: z.string().nullable().optional(),
});
export type TrustedPublicKeyEntryV1 = z.infer<typeof TrustedPublicKeyEntryV1Schema>;

export const TrustedWitnessKeyEntryV1Schema = z.object({
  kid: z.string().min(1),
  witness_id: z.string().min(1),
  trust_domain: z.enum(WITNESS_TRUST_DOMAINS),
  public_key_pem: z.string().min(1),
  algorithm: z.literal(CHECKPOINT_SIGNATURE_ALGORITHM),
  status: z.enum(["active", "grace", "retired", "revoked"]),
  not_before: z.string().datetime().nullable(),
  not_after: z.string().datetime().nullable(),
  revoked_at: z.string().datetime().nullable(),
  compromised_at: z.string().datetime().nullable(),
});
export type TrustedWitnessKeyEntryV1 = z.infer<typeof TrustedWitnessKeyEntryV1Schema>;

export const UnsignedEvidenceTrustStoreV1Schema = z.object({
  schema_version: z.literal(1),
  protocol_version: z.literal(EVIDENCE_TRUST_STORE_PROTOCOL_V1),
  store_version: z.number().int().positive(),
  issued_at: z.string().datetime(),
  root_key_id: z.string().min(1),
  root_public_key_pem: z.string().min(1),
  checkpoint_keys: z.array(TrustedPublicKeyEntryV1Schema),
  witness_keys: z.array(TrustedWitnessKeyEntryV1Schema),
  approval_keys: z.array(TrustedPublicKeyEntryV1Schema).optional(),
  signature_algorithm: z.literal(CHECKPOINT_SIGNATURE_ALGORITHM),
});
export type UnsignedEvidenceTrustStoreV1 = z.infer<typeof UnsignedEvidenceTrustStoreV1Schema>;

export const EvidenceTrustStoreV1Schema = UnsignedEvidenceTrustStoreV1Schema.extend({
  signature: z.string().min(1),
});
export type EvidenceTrustStoreV1 = z.infer<typeof EvidenceTrustStoreV1Schema>;

// ---------------------------------------------------------------------------
// 8. Five Separate Evidence Truths (D4 Product Contract)
// ---------------------------------------------------------------------------

export const EXECUTION_OUTCOME_TRUTH_STATES = [
  "NOT_ATTEMPTED",
  "DISPATCHED",
  "EXECUTED_RECEIPT_RECORDED",
  "EXECUTION_UNCERTAIN",
  "EXECUTION_FAILED",
  "COMPENSATED",
  "COMPENSATION_BLOCKED",
] as const;
export type ExecutionOutcomeTruthState = (typeof EXECUTION_OUTCOME_TRUTH_STATES)[number];

export const TARGET_READBACK_TRUTH_STATES = [
  "NOT_REQUIRED",
  "PENDING",
  "VERIFIED",
  "MISMATCH",
  "UNAVAILABLE",
  "NOT_RUN",
] as const;
export type TargetReadbackTruthState = (typeof TARGET_READBACK_TRUTH_STATES)[number];

export const EVENT_CHAIN_TRUTH_STATES = [
  "V1_VALID_LEGACY",
  "V2_VALID",
  "V1_TO_V2_VALID",
  "INVALID",
  "INCOMPLETE",
  "NOT_AVAILABLE",
] as const;
export type EventChainTruthState = (typeof EVENT_CHAIN_TRUTH_STATES)[number];

export const EXTERNAL_CHECKPOINT_TRUTH_STATES = [
  "NOT_SUBMITTED",
  "ANCHOR_PENDING",
  "SIGNED",
  "ARCHIVED",
  "ANCHORED",
  "SIGN_FAILED",
  "ARCHIVE_FAILED",
  "INVALID",
] as const;
export type ExternalCheckpointTruthState = (typeof EXTERNAL_CHECKPOINT_TRUTH_STATES)[number];

export const WITNESS_FRESHNESS_TRUTH_STATES = [
  "CONSISTENT_CURRENT",
  "CONSISTENT_BUT_OLDER",
  "WITNESS_PENDING",
  "WITNESS_UNAVAILABLE",
  "ROLLBACK_DETECTED",
  "FORK_DETECTED",
  "TRUST_DOMAIN_UNVERIFIED",
] as const;
export type WitnessFreshnessTruthState = (typeof WITNESS_FRESHNESS_TRUTH_STATES)[number];

export const TruthDimensionBaseSchema = z.object({
  label: z.string().min(1),
  proves: z.string().min(1),
  does_not_prove: z.string().min(1),
  updated_at: z.string().datetime().nullable(),
  reference_id: z.string().nullable(),
  warning: z.string().nullable(),
});

export const ConsoleEvidenceFiveTruthsSchema = z.object({
  execution_outcome: TruthDimensionBaseSchema.extend({
    state: z.enum(EXECUTION_OUTCOME_TRUTH_STATES),
    effect_digest: z.string().nullable(),
    affected_row_count: z.number().int().nonnegative().nullable(),
  }),
  target_readback: TruthDimensionBaseSchema.extend({
    state: z.enum(TARGET_READBACK_TRUTH_STATES),
    verification_status: z.string().nullable(),
  }),
  event_chain: TruthDimensionBaseSchema.extend({
    state: z.enum(EVENT_CHAIN_TRUTH_STATES),
    event_count: z.number().int().nonnegative(),
    v2_events: z.number().int().nonnegative(),
    legacy_v1_events: z.number().int().nonnegative(),
    broken_at_sequence: z.number().int().positive().nullable(),
  }),
  external_checkpoint: TruthDimensionBaseSchema.extend({
    state: z.enum(EXTERNAL_CHECKPOINT_TRUTH_STATES),
    anchored_through_sequence: z.number().int().nonnegative(),
    unanchored_tail_events: z.number().int().nonnegative(),
    archive_version_id: z.string().nullable(),
    retain_until_date: z.string().datetime().nullable(),
  }),
  witness_freshness: TruthDimensionBaseSchema.extend({
    state: z.enum(WITNESS_FRESHNESS_TRUTH_STATES),
    trust_domain: z.enum(WITNESS_TRUST_DOMAINS).nullable(),
    witnessed_tree_size: z.number().int().positive().nullable(),
    latest_known_tree_size: z.number().int().positive().nullable(),
  }),
});
export type ConsoleEvidenceFiveTruths = z.infer<typeof ConsoleEvidenceFiveTruthsSchema>;

// ---------------------------------------------------------------------------
// 9. Server-Built EvidenceBundleV2 & Freshness Reference Contracts (D3)
// ---------------------------------------------------------------------------

export const EvidenceAnchorProofV2Schema = z.object({
  leafOpening: CheckpointLeafOpeningV1Schema,
  signedTreeHead: SignedTreeHeadV1Schema,
  inclusionProof: MerkleInclusionProofV1Schema,
  consistencyProof: MerkleConsistencyProofV1Schema.nullable(),
  archiveRecord: CheckpointArchiveRecordV1Schema,
  witnessReceipt: WitnessReceiptV1Schema.nullable(),
});
export type EvidenceAnchorProofV2 = z.infer<typeof EvidenceAnchorProofV2Schema>;

export const EvidenceBundleEventV2Schema = z.object({
  id: z.string().min(1),
  tenant_id: z.string().min(1),
  aggregate_id: z.string().min(1),
  sequence: z.number().int().positive(),
  hash_version: z.enum(["v1", "v2"]),
  event_type: z.string().min(1),
  actor_id: z.string().min(1),
  actor_role: z.string().min(1),
  payload: z.record(z.unknown()),
  prev_hash: z.string().nullable(),
  digest: z.string().min(1),
  occurred_at: z.string().datetime(),
});
export type EvidenceBundleEventV2 = z.infer<typeof EvidenceBundleEventV2Schema>;

export const EvidenceBundleV2Schema = z.object({
  schema_version: z.literal(2),
  export: z.object({
    export_id: z.string().uuid(),
    exported_at: z.string().datetime(),
    protocol_version: z.literal(EVIDENCE_BUNDLE_PROTOCOL_V2),
    producer: z.literal("Handrail"),
    integrity_mode: z.enum(["STANDARD", "INVALID_FORENSIC_ONLY"]),
  }),
  proposal: z.object({
    id: z.string().min(1),
    tenant_id: z.string().min(1),
    action: z.string().min(1),
    action_name: z.string().min(1),
    action_version: z.number().int().positive(),
    environment_id: z.string().min(1),
    environment: z.string().min(1),
    mode: z.enum(["shadow", "live"]),
    status: z.string().min(1),
    terminal_reason: z.string().nullable(),
    decision_source: z.string().nullable(),
    reconciliation_required: z.boolean(),
    parameters: z.record(z.unknown()),
    request_digest: z.string().min(1),
    preview_digest: z.string().nullable(),
    target_set_digest: z.string().nullable(),
    policy_version: z.number().int().nonnegative(),
    policy_digest: z.string(),
    expires_at: z.string().datetime(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  }),
  approval: z
    .object({
      id: z.string().min(1),
      decision: z.enum(["approved", "rejected"]),
      reviewer_id: z.string().min(1),
      exact_preview_digest: z.string().nullable(),
      policy_version: z.number().int().nonnegative().nullable(),
      reason: z.string(),
      approved_at: z.string().datetime(),
      artifact: z.record(z.unknown()).nullable(),
    })
    .nullable(),
  execution: z.object({
    source_authenticity: z.literal("control_plane_recorded_source_record"),
    receipts: z.array(
      z.object({
        id: z.string().min(1),
        lease_id: z.string().min(1),
        epoch: z.number().int().nonnegative(),
        status: z.string().min(1),
        receipt_id: z.string().nullable(),
        affected_row_count: z.number().int().nonnegative(),
        effect_digest: z.string().nullable(),
        error_code: z.string().nullable(),
        created_at: z.string().datetime(),
      })
    ),
  }),
  readback: z.object({
    attempts: z.array(
      z.object({
        id: z.string().min(1),
        edge_id: z.string().min(1),
        lease_id: z.string().min(1),
        lease_epoch: z.number().int().nonnegative(),
        status: z.string().min(1),
        verification_status: z.string().min(1),
        target_receipt_digest: z.string().nullable(),
        error_code: z.string().nullable(),
        started_at: z.string().datetime(),
        finished_at: z.string().datetime().nullable(),
      })
    ),
    compensations: z.array(
      z.object({
        id: z.string().min(1),
        status: z.string().min(1),
        changed_columns: z.array(z.string()),
        undo_digest: z.string().nullable(),
        blocked_reason: z.string().nullable(),
        actor_id: z.string().min(1),
        created_at: z.string().datetime(),
      })
    ),
  }),
  events: z.array(EvidenceBundleEventV2Schema),
  event_chain: z.object({
    protocols: z.array(z.enum(["v1", "v2"])),
    event_count: z.number().int().nonnegative(),
    v2_events: z.number().int().nonnegative(),
    legacy_v1_events: z.number().int().nonnegative(),
    last_sequence: z.number().int().nonnegative(),
    last_digest: z.string().nullable(),
    chain_valid: z.boolean(),
    broken_at_sequence: z.number().int().positive().nullable(),
    failure_reason: z.string().nullable(),
  }),
  anchor_status: z.enum(EXTERNAL_CHECKPOINT_TRUTH_STATES),
  anchored_through_sequence: z.number().int().nonnegative(),
  unanchored_tail_events: z.number().int().nonnegative(),
  anchor: EvidenceAnchorProofV2Schema.nullable(),
  five_truths: ConsoleEvidenceFiveTruthsSchema,
  checkpoint_key_history: z.array(TrustedPublicKeyEntryV1Schema),
  witness_key_history: z.array(TrustedWitnessKeyEntryV1Schema),
  trust: z.object({
    bootstrap_required: z.literal(true),
    root_fingerprint_sha256: z.string().regex(SHA256_HEX_REGEX).nullable(),
    trust_store_version: z.number().int().positive().nullable(),
    note: z.string().min(1),
  }),
  limitations: z.array(z.string()),
  manifest: z.object({
    algorithm: z.literal("SHA-256"),
    canonicalization: z.literal(EVIDENCE_CANONICALIZATION_V1),
    digest: z.string().regex(SHA256_HEX_REGEX),
  }),
});
export type EvidenceBundleV2 = z.infer<typeof EvidenceBundleV2Schema>;

export const LatestWitnessedTreeHeadFileV1Schema = z.object({
  signed_tree_head: SignedTreeHeadV1Schema,
  witness_receipt: WitnessReceiptV1Schema,
  consistency_proof: MerkleConsistencyProofV1Schema.nullable().optional(),
});
export type LatestWitnessedTreeHeadFileV1 = z.infer<typeof LatestWitnessedTreeHeadFileV1Schema>;

export const ProposalEvidenceStatusSummarySchema = z.object({
  proposal_id: z.string().min(1),
  anchor_status: z.enum(EXTERNAL_CHECKPOINT_TRUTH_STATES),
  anchored_through_sequence: z.number().int().nonnegative(),
  unanchored_tail_events: z.number().int().nonnegative(),
  five_truths: ConsoleEvidenceFiveTruthsSchema,
});
export type ProposalEvidenceStatusSummary = z.infer<typeof ProposalEvidenceStatusSummarySchema>;
