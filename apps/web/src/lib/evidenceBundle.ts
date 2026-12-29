import {
  assertCanonicalAuditValue,
  AUDIT_EVENT_PROTOCOL_V2,
  canonicalizeJson,
  CHECKPOINT_LEAF_PROTOCOL_V1,
  EVIDENCE_BUNDLE_PROTOCOL_V2,
  EVIDENCE_CANONICALIZATION_V1,
  EVIDENCE_TRUST_STORE_DOMAIN_PREFIX,
  EVIDENCE_TRUST_STORE_PROTOCOL_V1,
  normalizeAuditTimestamp,
  SIGNED_TREE_HEAD_DOMAIN_PREFIX,
  WITNESS_RECEIPT_DOMAIN_PREFIX,
  type AuditEventHashVersion,
  type CheckpointLeafOpeningV1,
  type EvidenceBundleV2,
  type EvidenceTrustStoreV1,
  type MerkleInclusionProofV1,
  type SignedTreeHeadV1,
  type WitnessReceiptV1,
} from "@handrail/contracts";
import type { ProposalDetailResponse, ProposalEventRow } from "../api";

const HEX64 = /^[0-9a-f]{64}$/;

export interface PortableEvidenceBundle {
  proposal: {
    id: string;
    tenant_id?: string;
    action: string;
    environment: string;
    mode: "shadow" | "live";
    status: string;
    request_digest: string;
    preview_digest: string | null;
    policy_version: number;
  };
  approval: {
    id: string;
    decision: "approved" | "rejected";
    reviewer_id: string;
    exact_preview_digest: string | null;
    reason: string;
  } | null;
  execution_receipts: NonNullable<ProposalDetailResponse["executions"]>;
  verification: NonNullable<ProposalDetailResponse["attempts"]>;
  events: ProposalEventRow[];
  manifest: {
    version: 1;
    proposal_id: string;
    sha256: string;
  };
}

export interface BrowserVerificationReport {
  ok: boolean;
  schemaVersion: 1 | 2;
  overallStatus:
    | "VERIFIED_ANCHORED"
    | "VALID_UNANCHORED"
    | "VALID_WITH_UNANCHORED_TAIL"
    | "ARCHIVED_UNWITNESSED"
    | "UNTRUSTED_KEY_BOOTSTRAP"
    | "INVALID_FORENSIC_ONLY"
    | "INVALID";
  proposalId: string | null;
  manifestStatus: "valid" | "invalid" | "missing";
  eventCount: number;
  sequenceContiguous: boolean;
  chainValid: boolean;
  brokenAtSequence: number | null;
  hashVersions: AuditEventHashVersion[];
  v2Events: number;
  legacyV1Events: number;
  checkpointStatus:
    | "not_provided"
    | "anchored"
    | "valid_with_unanchored_tail"
    | "archived_unwitnessed"
    | "untrusted_key_bootstrap"
    | "invalid";
  trustStoreVerified: boolean;
  trustStoreRootFingerprint: string | null;
  witnessVerified: boolean;
  witnessTrustDomain: string | null;
  archiveVersionId: string | null;
  archiveRetainUntil: string | null;
  anchoredEvents: number;
  unanchoredEvents: number;
  errors: string[];
  warnings: string[];
  limitations: string[];
  error?: string;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, "");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function pemToSpkiBytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  return base64ToBytes(body);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function sha256BytesBrowser(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return new Uint8Array(digest);
}

async function sha256HexBrowser(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalizeJson(value));
  return bytesToHex(await sha256BytesBrowser(bytes));
}

async function verifyEd25519Browser(
  messageBytes: Uint8Array,
  signatureBase64: string,
  publicKeyPem: string
): Promise<boolean> {
  try {
    const sigBytes = base64ToBytes(signatureBase64);
    if (sigBytes.byteLength !== 64) return false;
    const spki = pemToSpkiBytes(publicKeyPem);
    const key = await crypto.subtle.importKey("spki", toArrayBuffer(spki), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, toArrayBuffer(sigBytes), toArrayBuffer(messageBytes));
  } catch {
    return false;
  }
}

async function computeSpkiFingerprintBrowser(publicKeyPem: string): Promise<string> {
  const spki = pemToSpkiBytes(publicKeyPem);
  return bytesToHex(await sha256BytesBrowser(spki));
}

/** RFC 9162 §2.1.1 leaf hash: SHA-256(0x00 || UTF-8(canonicalizeJson(opening))). */
export async function computeCheckpointLeafHashBrowser(opening: CheckpointLeafOpeningV1): Promise<string> {
  const payloadBytes = new TextEncoder().encode(
    canonicalizeJson({
      protocol: opening.protocol,
      tenantId: opening.tenantId,
      aggregateId: opening.aggregateId,
      sequence: opening.sequence,
      eventDigest: opening.eventDigest,
      hashVersion: opening.hashVersion,
      checkpointId: opening.checkpointId,
      nonce: opening.nonce,
    })
  );
  const prefixed = new Uint8Array(1 + payloadBytes.byteLength);
  prefixed[0] = 0x00;
  prefixed.set(payloadBytes, 1);
  return bytesToHex(await sha256BytesBrowser(prefixed));
}

/** RFC 9162 §2.1.3.2 inclusion proof verification using Web Crypto SHA-256. */
export async function verifyMerkleInclusionProofBrowser(
  proof: Pick<MerkleInclusionProofV1, "leafIndex" | "treeSize" | "leafHash" | "rootHash" | "hashes">
): Promise<{ ok: boolean; reason?: string }> {
  const { leafIndex, treeSize, leafHash, rootHash, hashes } = proof;
  if (!Number.isInteger(treeSize) || treeSize < 1 || !Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= treeSize) {
    return { ok: false, reason: "Invalid leafIndex or treeSize" };
  }
  if (!HEX64.test(leafHash) || !HEX64.test(rootHash) || !Array.isArray(hashes)) {
    return { ok: false, reason: "Invalid inclusion proof digest format" };
  }

  let fn = leafIndex;
  let sn = treeSize - 1;
  let r = hexToBytes(leafHash);

  for (let i = 0; i < hashes.length; i += 1) {
    const hHex = hashes[i];
    if (typeof hHex !== "string" || !HEX64.test(hHex)) {
      return { ok: false, reason: `Invalid proof hash at index ${i}` };
    }
    if (sn === 0) {
      return { ok: false, reason: "Extraneous hashes in inclusion proof" };
    }
    const p = hexToBytes(hHex);
    const lsbFn = fn % 2 === 1;
    const buf = new Uint8Array(1 + 32 + 32);
    buf[0] = 0x01;
    if (lsbFn || fn === sn) {
      buf.set(p, 1);
      buf.set(r, 33);
      r = await sha256BytesBrowser(buf);
      if (!lsbFn) {
        while (fn !== 0 && fn % 2 === 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      buf.set(r, 1);
      buf.set(p, 33);
      r = await sha256BytesBrowser(buf);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }

  if (sn !== 0) return { ok: false, reason: "Truncated inclusion proof" };
  if (bytesToHex(r) !== rootHash) return { ok: false, reason: "Inclusion proof root mismatch" };
  return { ok: true };
}

async function verifyTrustStoreBrowser(
  store: EvidenceTrustStoreV1,
  expectedRootFingerprint?: string
): Promise<{ ok: boolean; rootFingerprint?: string; reason?: string }> {
  if (!store || store.schema_version !== 1 || store.protocol_version !== EVIDENCE_TRUST_STORE_PROTOCOL_V1) {
    return { ok: false, reason: "Unsupported EvidenceTrustStore schema_version or protocol_version" };
  }
  try {
    const fingerprint = await computeSpkiFingerprintBrowser(store.root_public_key_pem);
    if (expectedRootFingerprint) {
      const expected = expectedRootFingerprint.trim().toLowerCase();
      if (fingerprint !== expected) {
        return { ok: false, rootFingerprint: fingerprint, reason: "Trust store root fingerprint mismatch" };
      }
    }
    const { signature, ...unsigned } = store;
    const normalized = { ...unsigned, issued_at: normalizeAuditTimestamp(unsigned.issued_at) };
    const msg = new TextEncoder().encode(`${EVIDENCE_TRUST_STORE_DOMAIN_PREFIX}${canonicalizeJson(normalized)}`);
    const valid = await verifyEd25519Browser(msg, signature, store.root_public_key_pem);
    return valid
      ? { ok: true, rootFingerprint: fingerprint }
      : { ok: false, rootFingerprint: fingerprint, reason: "Trust store root Ed25519 signature verification failed" };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

async function verifySthBrowser(sth: SignedTreeHeadV1, publicKeyPem: string): Promise<boolean> {
  const { signature, ...unsigned } = sth;
  const normalized = {
    protocolVersion: unsigned.protocolVersion,
    logId: unsigned.logId,
    treeSize: unsigned.treeSize,
    rootHash: unsigned.rootHash,
    issuedAt: normalizeAuditTimestamp(unsigned.issuedAt),
    keyId: unsigned.keyId,
    ...(unsigned.keyArn !== undefined ? { keyArn: unsigned.keyArn } : {}),
    signatureAlgorithm: unsigned.signatureAlgorithm,
  };
  const msg = new TextEncoder().encode(`${SIGNED_TREE_HEAD_DOMAIN_PREFIX}${canonicalizeJson(normalized)}`);
  return verifyEd25519Browser(msg, signature, publicKeyPem);
}

async function verifyWitnessReceiptBrowser(receipt: WitnessReceiptV1, publicKeyPem: string): Promise<boolean> {
  const { signature, ...unsigned } = receipt;
  const normalized = {
    protocolVersion: unsigned.protocolVersion,
    witnessId: unsigned.witnessId,
    trustDomain: unsigned.trustDomain,
    logId: unsigned.logId,
    treeSize: unsigned.treeSize,
    rootHash: unsigned.rootHash,
    previousTreeSize: unsigned.previousTreeSize,
    previousRootHash: unsigned.previousRootHash,
    consistencyVerified: unsigned.consistencyVerified,
    witnessedAt: normalizeAuditTimestamp(unsigned.witnessedAt),
    keyId: unsigned.keyId,
    signatureAlgorithm: unsigned.signatureAlgorithm,
  };
  const msg = new TextEncoder().encode(`${WITNESS_RECEIPT_DOMAIN_PREFIX}${canonicalizeJson(normalized)}`);
  return verifyEd25519Browser(msg, signature, publicKeyPem);
}

/**
 * Legacy v1 client-side bundle builder retained strictly for v1 backwards-compatibility tests.
 * Production console downloads use server-built `EvidenceBundleV2` via
 * `GET /v1/change-proposals/:id/evidence-bundle` (ADR-015, D3).
 */
export async function buildPortableEvidenceBundle(
  detail: ProposalDetailResponse,
  eventsData: { events: ProposalEventRow[]; chain_valid: { valid: boolean; brokenAt?: number } } | null
): Promise<PortableEvidenceBundle> {
  const { proposal, approval, executions = [], attempts = [], environment } = detail;
  const eventList = Array.isArray(eventsData?.events) ? eventsData.events : [];
  const events = eventList.filter((event) => event.aggregate_id === proposal.id);
  if (!eventsData?.chain_valid?.valid || events.length !== eventList.length || events.length === 0) {
    throw new Error("The selected proposal does not have a complete verified audit event chain.");
  }

  const contents = {
    proposal: {
      id: proposal.id,
      tenant_id: proposal.tenant_id,
      action: `${proposal.action_name}@${proposal.action_version}`,
      environment: environment?.name ?? proposal.environment_id,
      mode: proposal.mode,
      status: proposal.status,
      request_digest: proposal.request_digest,
      preview_digest: proposal.preview_digest,
      policy_version: proposal.policy_version,
    },
    approval: approval
      ? {
          id: approval.id,
          decision: approval.decision,
          reviewer_id: approval.reviewer_id,
          exact_preview_digest: approval.exact_preview_digest ?? proposal.preview_digest,
          reason: approval.reason,
        }
      : null,
    execution_receipts: executions,
    verification: attempts,
    events,
  };

  const sha256 = await sha256HexBrowser(contents);
  return {
    ...contents,
    manifest: {
      version: 1,
      proposal_id: proposal.id,
      sha256,
    },
  };
}

export function triggerJsonDownload(filename: string, data: unknown): void {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  const type = filename.endsWith(".csv")
    ? "text/csv;charset=utf-8"
    : filename.endsWith(".jsonl")
      ? "application/x-ndjson;charset=utf-8"
      : "application/json;charset=utf-8";
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function verifyEventChainBrowser(
  rawEvents: ProposalEventRow[],
  expectedTenantIdInit: string | null
): Promise<{
  eventCount: number;
  sequenceContiguous: boolean;
  chainValid: boolean;
  brokenAtSequence: number | null;
  hashVersions: AuditEventHashVersion[];
  v2Events: number;
  legacyV1Events: number;
}> {
  const sorted = [...rawEvents].sort((a, b) => a.sequence - b.sequence);
  let expectedSeq = 1;
  let prevDigest: string | null = null;
  let expectedTenantId = expectedTenantIdInit;
  let sequenceContiguous = true;
  let chainValid = true;
  let brokenAtSequence: number | null = null;
  let seenV2 = false;
  let v2Events = 0;
  let legacyV1Events = 0;
  const seenVersions = new Set<AuditEventHashVersion>();

  for (const ev of sorted) {
    const version: AuditEventHashVersion = ev.hash_version ?? "v1";
    if (version !== "v1" && version !== "v2") {
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
      continue;
    }
    seenVersions.add(version);
    if (ev.sequence !== expectedSeq) {
      sequenceContiguous = false;
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }
    if ((ev.prev_hash ?? null) !== prevDigest) {
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }
    if (seenV2 && version === "v1") {
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }

    let computed: string | null = null;
    if (version === "v2") {
      seenV2 = true;
      v2Events += 1;
      if (!ev.id || !ev.tenant_id || !ev.aggregate_id || !ev.actor_id || !ev.actor_role) {
        chainValid = false;
        brokenAtSequence = brokenAtSequence ?? ev.sequence;
      } else if (expectedTenantId !== null && ev.tenant_id !== expectedTenantId) {
        chainValid = false;
        brokenAtSequence = brokenAtSequence ?? ev.sequence;
      } else {
        expectedTenantId = ev.tenant_id;
        try {
          const occurredAt = normalizeAuditTimestamp(ev.occurred_at);
          assertCanonicalAuditValue(ev.payload, "$.payload");
          computed = await sha256HexBrowser({
            protocol: AUDIT_EVENT_PROTOCOL_V2,
            tenantId: ev.tenant_id,
            aggregateId: ev.aggregate_id,
            eventId: ev.id,
            sequence: ev.sequence,
            eventType: ev.event_type,
            actorId: ev.actor_id,
            actorRole: ev.actor_role,
            payload: ev.payload,
            previousDigest: prevDigest,
            occurredAt,
          });
        } catch {
          chainValid = false;
          brokenAtSequence = brokenAtSequence ?? ev.sequence;
        }
      }
    } else {
      legacyV1Events += 1;
      computed = await sha256HexBrowser({
        seq: ev.sequence,
        eventType: ev.event_type,
        payload: ev.payload,
        prevDigest,
        createdAt: ev.occurred_at,
      });
    }

    if (!computed || ev.digest !== computed) {
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }
    prevDigest = computed ?? ev.digest;
    expectedSeq = ev.sequence + 1;
  }

  return {
    eventCount: sorted.length,
    sequenceContiguous,
    chainValid,
    brokenAtSequence,
    hashVersions: [...seenVersions],
    v2Events,
    legacyV1Events,
  };
}

/**
 * Verifies a local portable JSON evidence bundle (legacy v1 or D3 `EvidenceBundleV2`)
 * entirely in-browser using Web Crypto (zero uploads, zero network, zero shared secrets).
 */
export async function verifyEvidenceBundleInBrowser(
  rawText: string,
  options: { trustStoreJson?: string; expectedRootFingerprint?: string } = {}
): Promise<BrowserVerificationReport> {
  const emptyFail = (error: string): BrowserVerificationReport => ({
    ok: false,
    schemaVersion: 1,
    overallStatus: "INVALID",
    proposalId: null,
    manifestStatus: "invalid",
    eventCount: 0,
    sequenceContiguous: false,
    chainValid: false,
    brokenAtSequence: null,
    hashVersions: [],
    v2Events: 0,
    legacyV1Events: 0,
    checkpointStatus: "not_provided",
    trustStoreVerified: false,
    trustStoreRootFingerprint: null,
    witnessVerified: false,
    witnessTrustDomain: null,
    archiveVersionId: null,
    archiveRetainUntil: null,
    anchoredEvents: 0,
    unanchoredEvents: 0,
    errors: [error],
    warnings: [],
    limitations: [],
    error,
  });

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return emptyFail("File is not valid JSON.");
  }

  // -------------------------------------------------------------------------
  // D3 EvidenceBundleV2 path (Web Crypto SHA-256 + Ed25519 + RFC 9162 + TrustStore)
  // -------------------------------------------------------------------------
  if (parsed.schema_version === 2) {
    const bundle = parsed as unknown as EvidenceBundleV2;
    const errors: string[] = [];
    const warnings: string[] = [];
    const limitations: string[] = [
      "Browser verification ran strictly locally via Web Crypto (file was never uploaded).",
      "Offline verification checks Account B's recorded archive claims without calling AWS S3 live.",
    ];

    const isForensicOnly = bundle.export?.integrity_mode === "INVALID_FORENSIC_ONLY";
    if (isForensicOnly) {
      errors.push("Bundle is marked INVALID_FORENSIC_ONLY and cannot be accepted as valid verified evidence.");
    }
    if (bundle.export?.protocol_version !== EVIDENCE_BUNDLE_PROTOCOL_V2) {
      errors.push("Unsupported EvidenceBundleV2 protocol_version.");
    }

    const { manifest, ...unsignedBody } = parsed;
    let manifestStatus: "valid" | "invalid" | "missing" = "missing";
    if (manifest && typeof manifest === "object") {
      const m = manifest as { algorithm?: unknown; canonicalization?: unknown; digest?: unknown };
      const computed = await sha256HexBrowser(unsignedBody);
      manifestStatus =
        m.algorithm === "SHA-256" && m.canonicalization === EVIDENCE_CANONICALIZATION_V1 && m.digest === computed
          ? "valid"
          : "invalid";
      if (manifestStatus === "invalid") {
        errors.push("Manifest SHA-256 digest mismatch: bundle was altered after export.");
      }
    } else {
      errors.push("Missing bundle manifest.");
    }

    const rawEvents = Array.isArray(bundle.events) ? (bundle.events as unknown as ProposalEventRow[]) : [];
    const proposalId = bundle.proposal?.id ?? null;
    const tenantId = bundle.proposal?.tenant_id ?? null;
    const chain = await verifyEventChainBrowser(rawEvents, tenantId);
    if (!chain.chainValid || !chain.sequenceContiguous) {
      errors.push(`Audit event chain failed at sequence #${chain.brokenAtSequence ?? "?"}.`);
    }
    if (chain.legacyV1Events > 0) {
      limitations.push(
        `${chain.legacyV1Events} legacy v1 event(s) do not cryptographically bind tenant_id, aggregate_id, event id, or actor metadata.`
      );
    }

    // Parse and verify optional separately-provided trust store
    let trustStore: EvidenceTrustStoreV1 | null = null;
    let trustStoreVerified = false;
    let trustStoreRootFingerprint: string | null = null;
    if (options.trustStoreJson?.trim()) {
      try {
        trustStore = JSON.parse(options.trustStoreJson) as EvidenceTrustStoreV1;
        const tsCheck = await verifyTrustStoreBrowser(trustStore, options.expectedRootFingerprint);
        trustStoreVerified = tsCheck.ok;
        trustStoreRootFingerprint = tsCheck.rootFingerprint ?? null;
        if (!tsCheck.ok) {
          errors.push(tsCheck.reason ?? "Trust store verification failed.");
        }
      } catch {
        errors.push("Supplied trust store is not valid JSON.");
      }
    }

    let checkpointStatus: BrowserVerificationReport["checkpointStatus"] = "not_provided";
    let witnessVerified = false;
    let witnessTrustDomain: string | null = null;
    let archiveVersionId: string | null = null;
    let archiveRetainUntil: string | null = null;
    let anchoredEvents = 0;
    let unanchoredEvents = chain.eventCount;
    let trustBootstrapFailure = false;

    if (bundle.anchor) {
      const { leafOpening, signedTreeHead, inclusionProof, archiveRecord, witnessReceipt } = bundle.anchor;
      archiveVersionId = archiveRecord?.versionId ?? null;
      archiveRetainUntil = archiveRecord?.retainUntilDate ?? null;
      witnessTrustDomain = witnessReceipt?.trustDomain ?? null;

      if (!trustStore || !trustStoreVerified) {
        trustBootstrapFailure = true;
        errors.push("Anchored v2 bundle requires an independently supplied, valid Trust Store JSON file.");
      }

      if (leafOpening.protocol !== CHECKPOINT_LEAF_PROTOCOL_V1 || leafOpening.tenantId !== tenantId || leafOpening.aggregateId !== proposalId) {
        errors.push("Leaf commitment opening identity does not match bundle proposal/tenant.");
      }
      const targetEv = rawEvents.find((e) => e.sequence === leafOpening.sequence);
      if (!targetEv || targetEv.digest !== leafOpening.eventDigest) {
        errors.push(`Leaf opening digest does not match exported event at sequence #${leafOpening.sequence}.`);
      }
      const recomputedLeaf = await computeCheckpointLeafHashBrowser(leafOpening);
      if (recomputedLeaf !== inclusionProof.leafHash) {
        errors.push("Recomputed privacy-preserving leaf commitment does not match inclusion proof leafHash.");
      }
      if (
        inclusionProof.rootHash !== signedTreeHead.rootHash ||
        inclusionProof.treeSize !== signedTreeHead.treeSize ||
        inclusionProof.logId !== signedTreeHead.logId
      ) {
        errors.push("Merkle inclusion proof does not match SignedTreeHead metadata.");
      }
      const incRes = await verifyMerkleInclusionProofBrowser(inclusionProof);
      if (!incRes.ok) {
        errors.push(incRes.reason ?? "Merkle inclusion proof failed.");
      }

      if (!archiveRecord?.versionId || archiveRecord.objectLockMode !== "COMPLIANCE" || archiveRecord.retentionDays < 90) {
        errors.push("Archive record failed Object Lock COMPLIANCE / VersionId / >=90d retention check.");
      }

      if (trustStore && trustStoreVerified) {
        const cpKey = trustStore.checkpoint_keys.find((k) => k.kid === signedTreeHead.keyId);
        if (!cpKey) {
          trustBootstrapFailure = true;
          errors.push(`Checkpoint key '${signedTreeHead.keyId}' not found in supplied trust store.`);
        } else if (cpKey.purpose !== "evidence_checkpoint" || cpKey.status === "revoked") {
          errors.push(`Checkpoint key '${cpKey.kid}' is revoked or has invalid purpose '${cpKey.purpose}'.`);
        } else {
          const sthOk = await verifySthBrowser(signedTreeHead, cpKey.public_key_pem);
          if (!sthOk) errors.push("SignedTreeHeadV1 Ed25519 signature verification failed.");
        }

        if (!witnessReceipt) {
          warnings.push("Archived without witness receipt (ARCHIVED_UNWITNESSED — not fully anchored).");
        } else {
          const wKey = trustStore.witness_keys.find((k) => k.kid === witnessReceipt.keyId);
          if (!wKey) {
            trustBootstrapFailure = true;
            errors.push(`Witness key '${witnessReceipt.keyId}' not found in supplied trust store.`);
          } else if (wKey.trust_domain !== witnessReceipt.trustDomain || wKey.witness_id !== witnessReceipt.witnessId) {
            errors.push("Witness receipt trust domain or witnessId does not match trust store.");
          } else if (
            witnessReceipt.treeSize !== signedTreeHead.treeSize ||
            witnessReceipt.rootHash !== signedTreeHead.rootHash ||
            witnessReceipt.logId !== signedTreeHead.logId
          ) {
            errors.push("Witness receipt does not match SignedTreeHead.");
          } else {
            const wOk = await verifyWitnessReceiptBrowser(witnessReceipt, wKey.public_key_pem);
            if (!wOk) {
              errors.push("WitnessReceiptV1 Ed25519 signature verification failed.");
            } else {
              witnessVerified = true;
            }
          }
        }
      }

      if (errors.length === 0 && witnessVerified) {
        anchoredEvents = Math.min(leafOpening.sequence, chain.eventCount);
        unanchoredEvents = Math.max(0, chain.eventCount - anchoredEvents);
        checkpointStatus = unanchoredEvents > 0 ? "valid_with_unanchored_tail" : "anchored";
      } else if (trustBootstrapFailure) {
        checkpointStatus = "untrusted_key_bootstrap";
      } else if (!witnessReceipt && errors.length === 0) {
        checkpointStatus = "archived_unwitnessed";
      } else {
        checkpointStatus = "invalid";
      }
    } else {
      limitations.push("No external checkpoint is attached; bundle is valid-unanchored.");
    }

    let overallStatus: BrowserVerificationReport["overallStatus"];
    if (isForensicOnly) overallStatus = "INVALID_FORENSIC_ONLY";
    else if (manifestStatus !== "valid" || !chain.chainValid || !chain.sequenceContiguous) overallStatus = "INVALID";
    else if (trustBootstrapFailure) overallStatus = "UNTRUSTED_KEY_BOOTSTRAP";
    else if (errors.length > 0) overallStatus = "INVALID";
    else if (!bundle.anchor) overallStatus = "VALID_UNANCHORED";
    else if (!witnessVerified) overallStatus = "ARCHIVED_UNWITNESSED";
    else if (unanchoredEvents > 0) overallStatus = "VALID_WITH_UNANCHORED_TAIL";
    else overallStatus = "VERIFIED_ANCHORED";

    return {
      ok: overallStatus === "VERIFIED_ANCHORED",
      schemaVersion: 2,
      overallStatus,
      proposalId,
      manifestStatus,
      eventCount: chain.eventCount,
      sequenceContiguous: chain.sequenceContiguous,
      chainValid: chain.chainValid,
      brokenAtSequence: chain.brokenAtSequence,
      hashVersions: chain.hashVersions,
      v2Events: chain.v2Events,
      legacyV1Events: chain.legacyV1Events,
      checkpointStatus,
      trustStoreVerified,
      trustStoreRootFingerprint,
      witnessVerified,
      witnessTrustDomain,
      archiveVersionId,
      archiveRetainUntil,
      anchoredEvents,
      unanchoredEvents,
      errors,
      warnings,
      limitations,
      ...(errors.length > 0 ? { error: errors[0] } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Legacy v1 bundle path (preserved cleanly for backwards compatibility)
  // -------------------------------------------------------------------------
  const rawEvents = Array.isArray(parsed.events) ? (parsed.events as ProposalEventRow[]) : [];
  if (rawEvents.length === 0) {
    return emptyFail("Bundle contains no audit events.");
  }

  const { manifest, ...contents } = parsed;
  let manifestStatus: "valid" | "invalid" | "missing" = "missing";
  let proposalId: string | null = rawEvents[0]?.aggregate_id ?? null;

  if (manifest && typeof manifest === "object") {
    const m = manifest as { version?: unknown; proposal_id?: unknown; sha256?: unknown };
    proposalId = typeof m.proposal_id === "string" ? m.proposal_id : proposalId;
    const computed = await sha256HexBrowser(contents);
    const matchesProposal =
      typeof m.proposal_id === "string" && rawEvents.every((ev) => ev.aggregate_id === m.proposal_id);
    manifestStatus = m.version === 1 && matchesProposal && m.sha256 === computed ? "valid" : "invalid";
  }

  const proposalObj =
    parsed.proposal && typeof parsed.proposal === "object"
      ? (parsed.proposal as Record<string, unknown>)
      : null;
  const initialTenant =
    typeof proposalObj?.tenant_id === "string" && proposalObj.tenant_id.length > 0
      ? proposalObj.tenant_id
      : null;
  const chain = await verifyEventChainBrowser(rawEvents, initialTenant);
  const ok = chain.chainValid && chain.sequenceContiguous && manifestStatus !== "invalid";
  const limitations: string[] = [
    "Manifest and hash-chain checks verify that the supplied file has not been altered since export.",
    `${chain.eventCount} event(s) are outside an external checkpoint anchor (unanchored tail). Independent externally signed checkpoints (ADR-015) are required to detect privileged database tail rewrites.`,
  ];
  if (chain.legacyV1Events > 0) {
    limitations.push(
      `${chain.legacyV1Events} legacy v1 event(s) do not cryptographically bind tenant_id, aggregate_id, event id, or actor metadata.`
    );
  }

  return {
    ok,
    schemaVersion: 1,
    overallStatus: ok ? "VALID_UNANCHORED" : "INVALID",
    proposalId,
    manifestStatus,
    eventCount: chain.eventCount,
    sequenceContiguous: chain.sequenceContiguous,
    chainValid: chain.chainValid,
    brokenAtSequence: chain.brokenAtSequence,
    hashVersions: chain.hashVersions,
    v2Events: chain.v2Events,
    legacyV1Events: chain.legacyV1Events,
    checkpointStatus: "not_provided",
    trustStoreVerified: false,
    trustStoreRootFingerprint: null,
    witnessVerified: false,
    witnessTrustDomain: null,
    archiveVersionId: null,
    archiveRetainUntil: null,
    anchoredEvents: 0,
    unanchoredEvents: chain.eventCount,
    errors: ok ? [] : ["Legacy v1 bundle integrity verification failed."],
    warnings: [],
    limitations,
  };
}
