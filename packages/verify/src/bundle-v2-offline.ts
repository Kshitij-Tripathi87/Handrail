import { createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify } from "node:crypto";
import {
  canonicalizeJsonOffline,
  normalizeAuditTimestampOffline,
  verifyOfflineBundle,
  verifySignedEnvelopeWithKeyHistory,
  type ExportedAuditEvent,
  type KeyHistoryEntry,
  type SignedEnvelopeInput,
} from "./verifier.js";
import {
  verifyCheckpointLeafOpeningOffline,
  verifyMerkleConsistencyProofOffline,
  verifyMerkleInclusionProofOffline,
  verifySignedTreeHeadOffline,
  verifyWitnessReceiptOffline,
  type OfflineCheckpointLeafOpeningV1,
  type OfflineMerkleConsistencyProofV1,
  type OfflineMerkleInclusionProofV1,
  type OfflineSignedTreeHeadV1,
  type OfflineWitnessReceiptV1,
} from "./merkle-offline.js";

/**
 * Zero-dependency offline verifier for Handrail `EvidenceBundleV2` and independently
 * bootstrapped `EvidenceTrustStoreV1` (ADR-015, D3.3 / D3.4 / D3.7).
 *
 * Imports ONLY Node built-ins (`node:crypto`) — zero network, zero DB, zero shared secrets.
 */

const HEX64 = /^[0-9a-f]{64}$/;
const TRUST_STORE_DOMAIN_PREFIX = "handrail.evidence-trust-store.v1\n";

export interface OfflineTrustedPublicKeyEntry {
  kid: string;
  key_arn?: string | null;
  public_key_pem: string;
  purpose: "approval" | "policy" | "evidence_checkpoint";
  algorithm: "ED25519_SHA_512";
  status: "active" | "grace" | "retired" | "revoked";
  not_before: string | null;
  not_after: string | null;
  retired_at?: string | null;
  revoked_at: string | null;
  compromised_at: string | null;
  revocation_reason?: string | null;
}

export interface OfflineTrustedWitnessKeyEntry {
  kid: string;
  witness_id: string;
  trust_domain: "independent_external" | "account_b_co_located" | "local_test_double";
  public_key_pem: string;
  algorithm: "ED25519_SHA_512";
  status: "active" | "grace" | "retired" | "revoked";
  not_before: string | null;
  not_after: string | null;
  revoked_at: string | null;
  compromised_at: string | null;
}

export interface OfflineEvidenceTrustStoreV1 {
  schema_version: 1;
  protocol_version: "handrail.evidence-trust-store.v1";
  store_version: number;
  issued_at: string;
  root_key_id: string;
  root_public_key_pem: string;
  checkpoint_keys: OfflineTrustedPublicKeyEntry[];
  witness_keys: OfflineTrustedWitnessKeyEntry[];
  approval_keys?: OfflineTrustedPublicKeyEntry[];
  signature_algorithm: "ED25519_SHA_512";
  signature: string;
}

export interface OfflineArchiveRecordV1 {
  protocolVersion: "handrail.checkpoint-archive-ref.v1";
  provider: "aws_s3_object_lock" | "local_object_lock_double";
  bucket: string;
  objectKey: string;
  versionId: string;
  etag: string;
  sha256Checksum: string;
  sha256ChecksumBase64: string;
  objectLockMode: "COMPLIANCE";
  retainUntilDate: string;
  retentionDays: number;
  kmsEncryptionKeyId: string;
  verifiedAt: string;
  verifiedReadbackBytes: number;
}

export interface OfflineEvidenceBundleV2 {
  schema_version: 2;
  export: {
    export_id: string;
    exported_at: string;
    protocol_version: "handrail.evidence-bundle.v2";
    producer: "Handrail";
    integrity_mode: "STANDARD" | "INVALID_FORENSIC_ONLY";
  };
  proposal: {
    id: string;
    tenant_id: string;
    action: string;
    environment: string;
    mode: "shadow" | "live";
    status: string;
    request_digest: string;
    preview_digest: string | null;
    policy_version: number;
    [key: string]: unknown;
  };
  approval: {
    id: string;
    decision: "approved" | "rejected";
    reviewer_id: string;
    exact_preview_digest: string | null;
    policy_version: number | null;
    reason: string;
    approved_at: string;
    artifact: Record<string, unknown> | null;
  } | null;
  execution: {
    source_authenticity: string;
    receipts: Array<Record<string, unknown>>;
  };
  readback: {
    attempts: Array<Record<string, unknown>>;
    compensations: Array<Record<string, unknown>>;
  };
  events: ExportedAuditEvent[];
  event_chain: {
    protocols: Array<"v1" | "v2">;
    event_count: number;
    v2_events: number;
    legacy_v1_events: number;
    last_sequence: number;
    last_digest: string | null;
    chain_valid: boolean;
    broken_at_sequence: number | null;
    failure_reason: string | null;
  };
  anchor_status: string;
  anchored_through_sequence: number;
  unanchored_tail_events: number;
  anchor: {
    leafOpening: OfflineCheckpointLeafOpeningV1;
    signedTreeHead: OfflineSignedTreeHeadV1;
    inclusionProof: OfflineMerkleInclusionProofV1;
    consistencyProof: OfflineMerkleConsistencyProofV1 | null;
    archiveRecord: OfflineArchiveRecordV1;
    witnessReceipt: OfflineWitnessReceiptV1 | null;
  } | null;
  five_truths?: Record<string, unknown>;
  checkpoint_key_history?: OfflineTrustedPublicKeyEntry[];
  witness_key_history?: OfflineTrustedWitnessKeyEntry[];
  trust?: Record<string, unknown>;
  limitations: string[];
  manifest: {
    algorithm: "SHA-256";
    canonicalization: "handrail.canonical-json.v1";
    digest: string;
  };
}

export interface OfflineLatestTreeHeadInput {
  signed_tree_head: OfflineSignedTreeHeadV1;
  witness_receipt: OfflineWitnessReceiptV1;
  consistency_proof?: OfflineMerkleConsistencyProofV1 | null;
}

export type OfflineV2OverallStatus =
  | "VERIFIED_ANCHORED"
  | "VALID_UNANCHORED"
  | "VALID_WITH_UNANCHORED_TAIL"
  | "ARCHIVED_UNWITNESSED"
  | "UNTRUSTED_KEY_BOOTSTRAP"
  | "INVALID_FORENSIC_ONLY"
  | "INVALID";

export type OfflineV2FreshnessStatus =
  | "CONSISTENT_CURRENT"
  | "CONSISTENT_BUT_OLDER"
  | "UNCHECKED_OFFLINE"
  | "UNCHECKED_NO_ANCHOR"
  | "ROLLBACK_DETECTED"
  | "FORK_DETECTED"
  | "CONSISTENCY_FAILED";

export interface OfflineBundleV2VerificationResult {
  ok: boolean;
  exit_code: 0 | 1 | 2 | 3;
  schema_version: 2;
  overall_status: OfflineV2OverallStatus;
  proposal_id: string | null;
  tenant_id: string | null;
  manifest_valid: boolean;
  chain_valid: boolean;
  chain_protocol: "V2_VALID" | "V1_TO_V2_VALID" | "V1_VALID_LEGACY" | "INVALID" | "NOT_AVAILABLE";
  event_count: number;
  v2_events: number;
  legacy_v1_events: number;
  broken_at_sequence: number | null;
  trust_store_verified: boolean;
  trust_store_root_fingerprint: string | null;
  anchor_verified: boolean;
  anchored_events: number;
  unanchored_tail_events: number;
  archive_claim_valid: boolean;
  archive_version_id: string | null;
  archive_retain_until: string | null;
  witness_verified: boolean;
  witness_trust_domain: string | null;
  freshness_status: OfflineV2FreshnessStatus;
  linkage_valid: boolean;
  errors: string[];
  warnings: string[];
  limitations: string[];
}

export function computeSpkiFingerprintSha256Offline(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}

export function verifyEvidenceTrustStoreOffline(
  store: OfflineEvidenceTrustStoreV1,
  expectedRootFingerprint?: string
): { ok: boolean; rootFingerprint?: string; reason?: string } {
  if (!store || typeof store !== "object") {
    return { ok: false, reason: "Trust store must be a JSON object" };
  }
  if (store.schema_version !== 1 || store.protocol_version !== "handrail.evidence-trust-store.v1") {
    return { ok: false, reason: "Unsupported EvidenceTrustStore schema_version or protocol_version" };
  }
  if (store.signature_algorithm !== "ED25519_SHA_512" || typeof store.signature !== "string" || !store.signature) {
    return { ok: false, reason: "Invalid trust store signature metadata" };
  }
  try {
    const fingerprint = computeSpkiFingerprintSha256Offline(store.root_public_key_pem);
    if (expectedRootFingerprint) {
      const expected = expectedRootFingerprint.trim().toLowerCase();
      if (!HEX64.test(expected)) {
        return { ok: false, reason: "Expected root fingerprint must be a 64-char lowercase SHA-256 hex digest" };
      }
      if (!timingSafeEqual(Buffer.from(fingerprint, "hex"), Buffer.from(expected, "hex"))) {
        return {
          ok: false,
          rootFingerprint: fingerprint,
          reason: `Trust store root fingerprint mismatch: expected ${expected}, got ${fingerprint}`,
        };
      }
    }
    const { signature, ...unsigned } = store;
    const normalizedUnsigned = {
      ...unsigned,
      issued_at: normalizeAuditTimestampOffline(unsigned.issued_at),
    };
    const msg = Buffer.from(`${TRUST_STORE_DOMAIN_PREFIX}${canonicalizeJsonOffline(normalizedUnsigned)}`, "utf8");
    const sig = Buffer.from(signature, "base64");
    if (sig.byteLength !== 64) {
      return { ok: false, rootFingerprint: fingerprint, reason: "Invalid trust store Ed25519 signature length" };
    }
    const valid = cryptoVerify(null, msg, createPublicKey(store.root_public_key_pem), sig);
    if (!valid) {
      return { ok: false, rootFingerprint: fingerprint, reason: "Trust store root signature verification failed" };
    }
    return { ok: true, rootFingerprint: fingerprint };
  } catch (err) {
    return { ok: false, reason: `Trust store verification failed: ${(err as Error).message}` };
  }
}

function toKeyHistoryEntry(entry: OfflineTrustedPublicKeyEntry): KeyHistoryEntry {
  return {
    kid: entry.kid,
    public_key_pem: entry.public_key_pem,
    purpose: entry.purpose,
    status: entry.status,
    not_before: entry.not_before,
    not_after: entry.not_after,
    revoked_at: entry.revoked_at,
    compromised_at: entry.compromised_at,
    revocation_reason: entry.revocation_reason ?? null,
  };
}

function toWitnessKeyHistoryEntry(entry: OfflineTrustedWitnessKeyEntry): KeyHistoryEntry {
  return {
    kid: entry.kid,
    public_key_pem: entry.public_key_pem,
    status: entry.status,
    not_before: entry.not_before,
    not_after: entry.not_after,
    revoked_at: entry.revoked_at,
    compromised_at: entry.compromised_at,
  };
}

/**
 * Enforces strict conservative compromise policy (D3.4):
 *  - Ordinary retirement (`retired`) verifies historical signatures inside `[not_before, not_after]`.
 *  - `revoked` WITHOUT a trustworthy `compromised_at` timestamp fails closed unconditionally.
 *  - `revoked` WITH `compromised_at` fails at/after `compromised_at`, and requires explicit opt-in before it.
 */
function checkConservativeRevocationPolicy(
  key: { kid: string; status: string; compromised_at: string | null; revoked_at: string | null },
  signedAtIso: string,
  allowPreCompromiseHistorical: boolean
): { ok: boolean; reason?: string; warning?: string } {
  if (key.status !== "revoked") return { ok: true };
  if (!key.compromised_at) {
    return {
      ok: false,
      reason: `KEY_REVOKED_NO_COMPROMISE_BOUNDARY: Key '${key.kid}' was emergency-revoked without a trustworthy compromised_at timestamp; fails closed conservatively`,
    };
  }
  const signedMs = Date.parse(signedAtIso);
  const compMs = Date.parse(key.compromised_at);
  if (!Number.isFinite(signedMs) || !Number.isFinite(compMs) || signedMs >= compMs) {
    return {
      ok: false,
      reason: `KEY_COMPROMISED: Key '${key.kid}' signature at ${signedAtIso} is at or after compromise cutoff ${key.compromised_at}`,
    };
  }
  if (!allowPreCompromiseHistorical) {
    return {
      ok: false,
      reason: `KEY_REVOKED: Key '${key.kid}' is revoked; pass --allow-pre-compromise-historical to evaluate signatures strictly predating ${key.compromised_at}`,
    };
  }
  return {
    ok: true,
    warning: `Key '${key.kid}' was subsequently compromised at ${key.compromised_at}; signature at ${signedAtIso} predates cutoff`,
  };
}

export function verifyEvidenceBundleV2Offline(params: {
  bundle: OfflineEvidenceBundleV2;
  trustStore?: OfflineEvidenceTrustStoreV1 | null;
  expectedRootFingerprint?: string;
  latestTreeHead?: OfflineLatestTreeHeadInput | null;
  allowPreCompromiseHistorical?: boolean;
}): OfflineBundleV2VerificationResult {
  const { bundle, trustStore, expectedRootFingerprint, latestTreeHead } = params;
  const allowPreComp = Boolean(params.allowPreCompromiseHistorical);

  const errors: string[] = [];
  const warnings: string[] = [];
  const limitations: string[] = [
    "Offline verification ran with zero network calls, zero database access, and zero shared HMAC secrets.",
    "Archive Object Lock metadata reflects Account B's recorded readback claim; offline verification does not contact AWS S3 live.",
  ];

  // Fail closed on unknown schema / protocol version
  if (
    !bundle ||
    typeof bundle !== "object" ||
    bundle.schema_version !== 2 ||
    bundle.export?.protocol_version !== "handrail.evidence-bundle.v2"
  ) {
    return {
      ok: false,
      exit_code: 1,
      schema_version: 2,
      overall_status: "INVALID",
      proposal_id: null,
      tenant_id: null,
      manifest_valid: false,
      chain_valid: false,
      chain_protocol: "NOT_AVAILABLE",
      event_count: 0,
      v2_events: 0,
      legacy_v1_events: 0,
      broken_at_sequence: null,
      trust_store_verified: false,
      trust_store_root_fingerprint: null,
      anchor_verified: false,
      anchored_events: 0,
      unanchored_tail_events: 0,
      archive_claim_valid: false,
      archive_version_id: null,
      archive_retain_until: null,
      witness_verified: false,
      witness_trust_domain: null,
      freshness_status: "UNCHECKED_NO_ANCHOR",
      linkage_valid: false,
      errors: ["Unsupported mandatory bundle schema_version or protocol_version (expected schema_version=2, handrail.evidence-bundle.v2)"],
      warnings,
      limitations,
    };
  }

  const proposalId = bundle.proposal?.id ?? null;
  const tenantId = bundle.proposal?.tenant_id ?? null;

  // 1. Reject forensic-only bundles unconditionally as normal verified evidence
  const isForensicOnly = bundle.export.integrity_mode === "INVALID_FORENSIC_ONLY";
  if (isForensicOnly) {
    errors.push("FORENSIC_EXPORT_NOT_VERIFIED: Bundle is marked INVALID_FORENSIC_ONLY and cannot be accepted as valid verified evidence");
  }

  // 2. Verify canonical SHA-256 manifest over every field except `manifest`
  let manifestValid = false;
  if (
    bundle.manifest &&
    bundle.manifest.algorithm === "SHA-256" &&
    bundle.manifest.canonicalization === "handrail.canonical-json.v1" &&
    HEX64.test(bundle.manifest.digest)
  ) {
    const { manifest: _omitted, ...unsignedBody } = bundle;
    void _omitted;
    const recomputed = createHash("sha256").update(canonicalizeJsonOffline(unsignedBody), "utf8").digest("hex");
    manifestValid = timingSafeEqual(Buffer.from(recomputed, "hex"), Buffer.from(bundle.manifest.digest, "hex"));
    if (!manifestValid) {
      errors.push("Manifest SHA-256 digest mismatch: bundle contents were modified after export");
    }
  } else {
    errors.push("Missing or malformed bundle manifest");
  }

  // 3. Verify complete event chain under declared v1/v2 protocols
  const events = Array.isArray(bundle.events) ? bundle.events : [];
  const chainReport = verifyOfflineBundle({
    bundle: {
      proposal: { id: proposalId ?? undefined, tenant_id: tenantId ?? undefined },
      events,
    },
  });
  const agg = chainReport.aggregates[0] ?? null;
  const multiAggError = chainReport.aggregates.length > 1;
  if (multiAggError) {
    errors.push("Bundle events span multiple aggregate IDs; expected single proposal aggregate");
  }
  const aggIdMismatch = Boolean(agg && proposalId && agg.aggregate_id !== proposalId);
  if (aggIdMismatch) {
    errors.push(`Audit event aggregate_id '${agg?.aggregate_id}' does not match proposal.id '${proposalId}'`);
  }
  const chainValid = Boolean(agg && agg.chain_valid && agg.sequence_contiguous && !multiAggError && !aggIdMismatch);
  if (!chainValid) {
    errors.push(agg?.failure_reason ?? "Audit event chain verification failed");
  }
  const eventCount = agg?.event_count ?? events.length;
  const v2Events = agg?.v2_events ?? 0;
  const legacyV1Events = agg?.legacy_v1_events ?? 0;
  const brokenAt = agg?.broken_at_sequence ?? null;
  const chainProtocol: OfflineBundleV2VerificationResult["chain_protocol"] =
    eventCount === 0
      ? "NOT_AVAILABLE"
      : !chainValid
        ? "INVALID"
        : legacyV1Events === 0
          ? "V2_VALID"
          : v2Events === 0
            ? "V1_VALID_LEGACY"
            : "V1_TO_V2_VALID";
  if (legacyV1Events > 0) {
    limitations.push(
      `${legacyV1Events} legacy v1 event(s) do not cryptographically bind tenant_id, aggregate_id, event id, or actor attribution.`
    );
  }

  // 4. Verify proposal/approval/execution linkage
  let linkageValid = true;
  if (bundle.approval) {
    if (
      bundle.approval.exact_preview_digest &&
      bundle.proposal.preview_digest &&
      bundle.approval.exact_preview_digest !== bundle.proposal.preview_digest
    ) {
      linkageValid = false;
      errors.push("Approval exact_preview_digest does not match proposal.preview_digest");
    }
    if (bundle.approval.artifact && typeof bundle.approval.artifact === "object") {
      const art = bundle.approval.artifact as Record<string, unknown>;
      if (art.proposal_id && art.proposal_id !== proposalId) {
        linkageValid = false;
        errors.push("Signed approval artifact proposal_id mismatch");
      }
      if (art.proposal_digest && art.proposal_digest !== bundle.proposal.request_digest) {
        linkageValid = false;
        errors.push("Signed approval artifact proposal_digest does not match proposal.request_digest");
      }
      if (art.preview_digest && bundle.proposal.preview_digest && art.preview_digest !== bundle.proposal.preview_digest) {
        linkageValid = false;
        errors.push("Signed approval artifact preview_digest mismatch");
      }
      if (trustStore?.approval_keys && trustStore.approval_keys.length > 0 && typeof art.kid === "string" && typeof art.signature === "string") {
        const envCheck = verifySignedEnvelopeWithKeyHistory(
          art as SignedEnvelopeInput,
          trustStore.approval_keys.map(toKeyHistoryEntry),
          { expectedPurpose: "approval", allowPreCompromiseHistorical: allowPreComp }
        );
        if (!envCheck.ok) {
          linkageValid = false;
          errors.push(`Approval artifact signature verification failed: ${envCheck.reason}`);
        } else if (envCheck.warning) {
          warnings.push(envCheck.warning);
        }
      }
    }
  }
  if (bundle.execution?.receipts?.length > 0) {
    limitations.push(
      `Bundle contains ${bundle.execution.receipts.length} target execution receipt record(s) classified as '${bundle.execution.source_authenticity}' (unsigned source records).`
    );
  }

  // 5. Verify independently bootstrapped Trust Store (if provided)
  let trustStoreVerified = false;
  let trustStoreFingerprint: string | null = null;
  if (trustStore) {
    const tsCheck = verifyEvidenceTrustStoreOffline(trustStore, expectedRootFingerprint);
    trustStoreVerified = tsCheck.ok;
    trustStoreFingerprint = tsCheck.rootFingerprint ?? null;
    if (!tsCheck.ok) {
      errors.push(tsCheck.reason ?? "EvidenceTrustStoreV1 verification failed");
    }
  }

  // 6. Verify External Anchor Proof (Privacy leaf opening, Merkle inclusion, Ed25519 STH, Archive, Witness)
  let anchorVerified = false;
  let archiveClaimValid = false;
  let witnessVerified = false;
  let anchoredEvents = 0;
  let unanchoredTailEvents = eventCount;
  let archiveVersionId: string | null = null;
  let archiveRetainUntil: string | null = null;
  let witnessTrustDomain: string | null = null;
  let freshnessStatus: OfflineV2FreshnessStatus = "UNCHECKED_NO_ANCHOR";
  let trustBootstrapFailure = false;

  if (bundle.anchor === null) {
    limitations.push("No external checkpoint anchor is attached; events remain unanchored.");
  } else {
    const { leafOpening, signedTreeHead, inclusionProof, archiveRecord, witnessReceipt } = bundle.anchor;
    archiveVersionId = archiveRecord?.versionId ?? null;
    archiveRetainUntil = archiveRecord?.retainUntilDate ?? null;
    witnessTrustDomain = witnessReceipt?.trustDomain ?? null;

    if (!trustStore || !trustStoreVerified) {
      trustBootstrapFailure = true;
      errors.push(
        "UNTRUSTED_KEY_BOOTSTRAP: Anchored EvidenceBundleV2 requires a valid, separately supplied --trust-store; embedded bundle keys are never implicitly trusted"
      );
    }

    // 6a. Leaf opening identity + commitment check
    if (leafOpening.tenantId !== tenantId) {
      errors.push(`Leaf opening tenantId '${leafOpening.tenantId}' does not match proposal.tenant_id '${tenantId}'`);
    }
    if (leafOpening.aggregateId !== proposalId) {
      errors.push(`Leaf opening aggregateId '${leafOpening.aggregateId}' does not match proposal.id '${proposalId}'`);
    }
    const targetEvent = events.find((e) => e.sequence === leafOpening.sequence);
    if (!targetEvent) {
      errors.push(`Leaf opening sequence #${leafOpening.sequence} is missing from exported events`);
    } else {
      if (targetEvent.digest !== leafOpening.eventDigest) {
        errors.push(`Leaf opening eventDigest does not match event digest at sequence #${leafOpening.sequence}`);
      }
      if ((targetEvent.hash_version ?? "v1") !== leafOpening.hashVersion) {
        errors.push(`Leaf opening hashVersion does not match event at sequence #${leafOpening.sequence}`);
      }
    }
    const openingCheck = verifyCheckpointLeafOpeningOffline(leafOpening, inclusionProof.leafHash);
    if (!openingCheck.ok) {
      errors.push(openingCheck.reason ?? "Privacy leaf commitment verification failed");
    }

    // 6b. RFC 9162 Merkle inclusion proof check
    if (
      inclusionProof.logId !== signedTreeHead.logId ||
      inclusionProof.treeSize !== signedTreeHead.treeSize ||
      inclusionProof.rootHash !== signedTreeHead.rootHash
    ) {
      errors.push("Merkle inclusion proof does not bind to SignedTreeHead logId/treeSize/rootHash");
    }
    const incCheck = verifyMerkleInclusionProofOffline(inclusionProof);
    if (!incCheck.ok) {
      errors.push(incCheck.reason ?? "Merkle inclusion proof verification failed");
    }

    // 6c. Archive record integrity claims check
    const issuedMs = Date.parse(signedTreeHead.issuedAt);
    const retainMs = Date.parse(archiveRecord.retainUntilDate);
    const minRetainMs = Number.isFinite(issuedMs) ? issuedMs + 90 * 86_400_000 - 60_000 : Number.NaN;
    if (
      !archiveRecord.versionId ||
      archiveRecord.objectLockMode !== "COMPLIANCE" ||
      !HEX64.test(archiveRecord.sha256Checksum) ||
      archiveRecord.retentionDays < 90 ||
      !Number.isFinite(retainMs) ||
      (Number.isFinite(minRetainMs) && retainMs < minRetainMs) ||
      archiveRecord.kmsEncryptionKeyId === signedTreeHead.keyId ||
      (signedTreeHead.keyArn && archiveRecord.kmsEncryptionKeyId === signedTreeHead.keyArn) ||
      archiveRecord.verifiedReadbackBytes <= 0
    ) {
      archiveClaimValid = false;
      errors.push(
        "Archive record failed Object Lock COMPLIANCE, VersionId, checksum, retention (>= 90d), or key-separation check"
      );
    } else {
      archiveClaimValid = true;
    }

    // 6d. SignedTreeHead Ed25519 signature check strictly against trustStore.checkpoint_keys
    if (trustStore && trustStoreVerified) {
      const matchedCpKey = trustStore.checkpoint_keys.find((k) => k.kid === signedTreeHead.keyId);
      if (!matchedCpKey) {
        trustBootstrapFailure = true;
        errors.push(`UNTRUSTED_KEY_BOOTSTRAP: Checkpoint signing key '${signedTreeHead.keyId}' is not present in trusted trust store`);
      } else {
        const revPolicy = checkConservativeRevocationPolicy(matchedCpKey, signedTreeHead.issuedAt, allowPreComp);
        if (!revPolicy.ok) {
          errors.push(revPolicy.reason!);
        } else {
          if (revPolicy.warning) warnings.push(revPolicy.warning);
          const sthCheck = verifySignedTreeHeadOffline(
            signedTreeHead,
            trustStore.checkpoint_keys.map(toKeyHistoryEntry),
            { allowPreCompromiseHistorical: allowPreComp }
          );
          if (!sthCheck.ok) {
            errors.push(sthCheck.reason ?? "SignedTreeHeadV1 signature verification failed");
          } else if (sthCheck.warning) {
            warnings.push(sthCheck.warning);
          }
        }
      }

      // 6e. Witness receipt check strictly against trustStore.witness_keys
      if (!witnessReceipt) {
        warnings.push("Archive record present, but WitnessReceiptV1 is missing (ARCHIVED_UNWITNESSED — not fully anchored)");
      } else {
        const matchedWitnessKey = trustStore.witness_keys.find((k) => k.kid === witnessReceipt.keyId);
        if (!matchedWitnessKey) {
          trustBootstrapFailure = true;
          errors.push(`UNTRUSTED_KEY_BOOTSTRAP: Witness signing key '${witnessReceipt.keyId}' is not present in trusted trust store`);
        } else {
          if (matchedWitnessKey.witness_id !== witnessReceipt.witnessId) {
            errors.push(`Witness receipt witnessId '${witnessReceipt.witnessId}' does not match trusted key witness_id '${matchedWitnessKey.witness_id}'`);
          }
          if (matchedWitnessKey.trust_domain !== witnessReceipt.trustDomain) {
            errors.push(
              `Witness trust domain mismatch: receipt claims '${witnessReceipt.trustDomain}', trust store pins '${matchedWitnessKey.trust_domain}'`
            );
          }
          if (
            witnessReceipt.logId !== signedTreeHead.logId ||
            witnessReceipt.treeSize !== signedTreeHead.treeSize ||
            witnessReceipt.rootHash !== signedTreeHead.rootHash
          ) {
            errors.push("Witness receipt does not match SignedTreeHead logId/treeSize/rootHash");
          }
          const wRevPolicy = checkConservativeRevocationPolicy(matchedWitnessKey, witnessReceipt.witnessedAt, allowPreComp);
          if (!wRevPolicy.ok) {
            errors.push(wRevPolicy.reason!);
          } else {
            if (wRevPolicy.warning) warnings.push(wRevPolicy.warning);
            const wSigCheck = verifyWitnessReceiptOffline(
              witnessReceipt,
              trustStore.witness_keys.map(toWitnessKeyHistoryEntry),
              { allowPreCompromiseHistorical: allowPreComp }
            );
            if (!wSigCheck.ok) {
              errors.push(wSigCheck.reason ?? "WitnessReceiptV1 signature verification failed");
            } else {
              witnessVerified =
                matchedWitnessKey.witness_id === witnessReceipt.witnessId &&
                matchedWitnessKey.trust_domain === witnessReceipt.trustDomain &&
                witnessReceipt.logId === signedTreeHead.logId &&
                witnessReceipt.treeSize === signedTreeHead.treeSize &&
                witnessReceipt.rootHash === signedTreeHead.rootHash;
              if (witnessReceipt.trustDomain === "local_test_double") {
                warnings.push("Witness trust_domain is 'local_test_double' (not an independently administered production witness)");
              } else if (witnessReceipt.trustDomain === "account_b_co_located") {
                warnings.push("Witness is co-located in Account B (protects against Account A compromise only)");
              }
            }
          }
        }
      }

      // 6f. Optional freshness comparison against separately supplied --latest-tree-head
      if (latestTreeHead) {
        const latestSth = latestTreeHead.signed_tree_head;
        const latestWit = latestTreeHead.witness_receipt;
        const latestSthCheck = verifySignedTreeHeadOffline(
          latestSth,
          trustStore.checkpoint_keys.map(toKeyHistoryEntry),
          { allowPreCompromiseHistorical: allowPreComp }
        );
        const latestWitCheck = verifyWitnessReceiptOffline(
          latestWit,
          trustStore.witness_keys.map(toWitnessKeyHistoryEntry),
          { allowPreCompromiseHistorical: allowPreComp }
        );
        if (!latestSthCheck.ok) {
          errors.push(`Latest tree head STH verification failed: ${latestSthCheck.reason}`);
          freshnessStatus = "CONSISTENCY_FAILED";
        } else if (!latestWitCheck.ok) {
          errors.push(`Latest tree head witness receipt verification failed: ${latestWitCheck.reason}`);
          freshnessStatus = "CONSISTENCY_FAILED";
        } else if (latestWit.treeSize !== latestSth.treeSize || latestWit.rootHash !== latestSth.rootHash || latestWit.logId !== latestSth.logId) {
          errors.push("Latest tree head witness receipt does not match latest STH");
          freshnessStatus = "CONSISTENCY_FAILED";
        } else if (latestSth.logId !== signedTreeHead.logId) {
          errors.push("Latest tree head logId does not match bundle STH logId");
          freshnessStatus = "CONSISTENCY_FAILED";
        } else if (latestSth.treeSize < signedTreeHead.treeSize) {
          errors.push(
            `ROLLBACK_DETECTED: Supplied latest tree head size (${latestSth.treeSize}) is smaller than bundle tree size (${signedTreeHead.treeSize})`
          );
          freshnessStatus = "ROLLBACK_DETECTED";
        } else if (latestSth.treeSize === signedTreeHead.treeSize) {
          if (latestSth.rootHash !== signedTreeHead.rootHash) {
            errors.push(
              `FORK_DETECTED: Different roots at identical tree size ${latestSth.treeSize}`
            );
            freshnessStatus = "FORK_DETECTED";
          } else {
            freshnessStatus = "CONSISTENT_CURRENT";
          }
        } else {
          const cProof = latestTreeHead.consistency_proof;
          if (
            !cProof ||
            cProof.logId !== signedTreeHead.logId ||
            cProof.firstTreeSize !== signedTreeHead.treeSize ||
            cProof.secondTreeSize !== latestSth.treeSize ||
            cProof.firstRootHash !== signedTreeHead.rootHash ||
            cProof.secondRootHash !== latestSth.rootHash
          ) {
            errors.push(
              `CONSISTENCY_FAILED: Missing or mismatched RFC 9162 consistency proof from tree size ${signedTreeHead.treeSize} to ${latestSth.treeSize}`
            );
            freshnessStatus = "CONSISTENCY_FAILED";
          } else {
            const consCheck = verifyMerkleConsistencyProofOffline(cProof);
            if (!consCheck.ok) {
              errors.push(`CONSISTENCY_FAILED: ${consCheck.reason}`);
              freshnessStatus = "CONSISTENCY_FAILED";
            } else {
              freshnessStatus = "CONSISTENT_BUT_OLDER";
              warnings.push(
                `Checkpoint is cryptographically valid at tree size ${signedTreeHead.treeSize}, which is older than latest witnessed tree size ${latestSth.treeSize}`
              );
            }
          }
        }
      } else {
        freshnessStatus = "UNCHECKED_OFFLINE";
        limitations.push(
          "No --latest-tree-head supplied: offline verification proves validity at the signed checkpoint time, not whether newer checkpoints exist."
        );
      }
    }

    if (errors.length === 0 && witnessVerified && archiveClaimValid) {
      anchorVerified = true;
      anchoredEvents = Math.min(leafOpening.sequence, eventCount);
      unanchoredTailEvents = Math.max(0, eventCount - anchoredEvents);
      if (unanchoredTailEvents > 0) {
        warnings.push(`${unanchoredTailEvents} event(s) after sequence #${anchoredEvents} remain unanchored.`);
      }
    }
  }

  // Determine canonical overall status and deterministic CLI exit code
  let overallStatus: OfflineV2OverallStatus;
  let exitCode: 0 | 1 | 2 | 3;

  if (isForensicOnly) {
    overallStatus = "INVALID_FORENSIC_ONLY";
    exitCode = 1;
  } else if (!manifestValid || !chainValid || !linkageValid) {
    overallStatus = "INVALID";
    exitCode = 1;
  } else if (trustBootstrapFailure) {
    overallStatus = "UNTRUSTED_KEY_BOOTSTRAP";
    exitCode = 3;
  } else if (errors.length > 0) {
    overallStatus = "INVALID";
    exitCode = 1;
  } else if (bundle.anchor === null) {
    overallStatus = "VALID_UNANCHORED";
    exitCode = 2;
  } else if (!witnessVerified) {
    overallStatus = "ARCHIVED_UNWITNESSED";
    exitCode = 2;
  } else if (unanchoredTailEvents > 0) {
    overallStatus = "VALID_WITH_UNANCHORED_TAIL";
    exitCode = 2;
  } else {
    overallStatus = "VERIFIED_ANCHORED";
    exitCode = 0;
  }

  return {
    ok: exitCode === 0,
    exit_code: exitCode,
    schema_version: 2,
    overall_status: overallStatus,
    proposal_id: proposalId,
    tenant_id: tenantId,
    manifest_valid: manifestValid,
    chain_valid: chainValid,
    chain_protocol: chainProtocol,
    event_count: eventCount,
    v2_events: v2Events,
    legacy_v1_events: legacyV1Events,
    broken_at_sequence: brokenAt,
    trust_store_verified: trustStoreVerified,
    trust_store_root_fingerprint: trustStoreFingerprint,
    anchor_verified: anchorVerified,
    anchored_events: anchoredEvents,
    unanchored_tail_events: unanchoredTailEvents,
    archive_claim_valid: archiveClaimValid,
    archive_version_id: archiveVersionId,
    archive_retain_until: archiveRetainUntil,
    witness_verified: witnessVerified,
    witness_trust_domain: witnessTrustDomain,
    freshness_status: freshnessStatus,
    linkage_valid: linkageValid,
    errors,
    warnings,
    limitations,
  };
}
