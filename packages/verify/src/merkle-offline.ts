import { createHash, createPublicKey, timingSafeEqual, verify as cryptoVerify } from "node:crypto";
import {
  canonicalizeJsonOffline,
  normalizeAuditTimestampOffline,
  type KeyHistoryEntry,
  type OfflineAuditEventHashVersion,
} from "./verifier.js";

/**
 * Zero-dependency offline verification for RFC 9162 Merkle proofs,
 * privacy-preserving leaf commitments (`handrail.checkpoint-leaf.v1`),
 * Ed25519 Signed Tree Heads (`handrail.signed-tree-head.v1`), and
 * Witness Receipts (`handrail.witness-receipt.v1`) — ADR-015 (D2 / D3).
 *
 * Imports ONLY Node built-ins (`node:crypto`) — zero network, zero DB, zero shared secrets.
 */

export const OFFLINE_EMPTY_MERKLE_ROOT_HEX = createHash("sha256").update(Buffer.alloc(0)).digest("hex");
const HEX64 = /^[0-9a-f]{64}$/;
const LEAF_PREFIX = Buffer.from([0x00]);
const NODE_PREFIX = Buffer.from([0x01]);
const STH_DOMAIN_PREFIX = "handrail.signed-tree-head.v1\n";
const WITNESS_DOMAIN_PREFIX = "handrail.witness-receipt.v1\n";
const MAX_KMS_RAW_BYTES = 4096;

export interface OfflineCheckpointLeafOpeningV1 {
  protocol: "handrail.checkpoint-leaf.v1";
  tenantId: string;
  aggregateId: string;
  sequence: number;
  eventDigest: string;
  hashVersion: OfflineAuditEventHashVersion;
  checkpointId: string;
  nonce: string;
}

export interface OfflineMerkleInclusionProofV1 {
  protocolVersion: "handrail.merkle-inclusion-proof.v1";
  logId: string;
  leafIndex: number;
  treeSize: number;
  leafHash: string;
  rootHash: string;
  hashes: string[];
}

export interface OfflineMerkleConsistencyProofV1 {
  protocolVersion: "handrail.merkle-consistency-proof.v1";
  logId: string;
  firstTreeSize: number;
  secondTreeSize: number;
  firstRootHash: string;
  secondRootHash: string;
  hashes: string[];
}

export interface OfflineSignedTreeHeadV1 {
  protocolVersion: "handrail.signed-tree-head.v1";
  logId: string;
  treeSize: number;
  rootHash: string;
  issuedAt: string;
  keyId: string;
  keyArn?: string;
  signatureAlgorithm: "ED25519_SHA_512";
  signature: string;
}

export interface OfflineWitnessReceiptV1 {
  protocolVersion: "handrail.witness-receipt.v1";
  witnessId: string;
  trustDomain: "independent_external" | "account_b_co_located" | "local_test_double";
  logId: string;
  treeSize: number;
  rootHash: string;
  previousTreeSize: number;
  previousRootHash: string | null;
  consistencyVerified: true;
  witnessedAt: string;
  keyId: string;
  signatureAlgorithm: "ED25519_SHA_512";
  signature: string;
}

function hashChildren(left: Buffer, right: Buffer): Buffer {
  return createHash("sha256").update(NODE_PREFIX).update(left).update(right).digest();
}

function isPow2(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export function hashMerkleLeafOffline(rawLeafBytes: Uint8Array | Buffer): string {
  return createHash("sha256").update(LEAF_PREFIX).update(rawLeafBytes).digest("hex");
}

export function computeCheckpointLeafHashOffline(opening: OfflineCheckpointLeafOpeningV1): string {
  if (opening.protocol !== "handrail.checkpoint-leaf.v1") {
    throw new Error(`Unsupported leaf opening protocol '${String(opening.protocol)}'`);
  }
  if (!opening.tenantId || !opening.aggregateId || !opening.checkpointId) {
    throw new Error("Leaf opening requires non-empty tenantId, aggregateId, and checkpointId");
  }
  if (!Number.isInteger(opening.sequence) || opening.sequence < 1) {
    throw new Error(`Invalid leaf opening sequence ${opening.sequence}`);
  }
  if (!HEX64.test(opening.eventDigest)) {
    throw new Error("Leaf opening eventDigest must be 64 lowercase hex chars");
  }
  if (!HEX64.test(opening.nonce)) {
    throw new Error("Leaf opening nonce must be 64 lowercase hex chars (256 bits)");
  }
  if (opening.hashVersion !== "v1" && opening.hashVersion !== "v2") {
    throw new Error(`Invalid leaf opening hashVersion '${String(opening.hashVersion)}'`);
  }
  const canonical = canonicalizeJsonOffline({
    protocol: opening.protocol,
    tenantId: opening.tenantId,
    aggregateId: opening.aggregateId,
    sequence: opening.sequence,
    eventDigest: opening.eventDigest,
    hashVersion: opening.hashVersion,
    checkpointId: opening.checkpointId,
    nonce: opening.nonce,
  });
  return hashMerkleLeafOffline(Buffer.from(canonical, "utf8"));
}

export function verifyCheckpointLeafOpeningOffline(
  opening: OfflineCheckpointLeafOpeningV1,
  expectedLeafHash: string
): { ok: boolean; reason?: string } {
  if (!HEX64.test(expectedLeafHash)) {
    return { ok: false, reason: "Expected leafHash must be 64 lowercase hex chars" };
  }
  try {
    const computed = computeCheckpointLeafHashOffline(opening);
    const match = timingSafeEqual(Buffer.from(computed, "hex"), Buffer.from(expectedLeafHash, "hex"));
    return match ? { ok: true } : { ok: false, reason: "Leaf opening commitment mismatch" };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

export function verifyMerkleInclusionProofOffline(
  proof: Pick<OfflineMerkleInclusionProofV1, "leafIndex" | "treeSize" | "leafHash" | "rootHash" | "hashes">
): { ok: boolean; reason?: string } {
  const { leafIndex, treeSize, leafHash, rootHash, hashes } = proof;
  if (!Number.isInteger(treeSize) || treeSize < 1) {
    return { ok: false, reason: `Invalid treeSize ${treeSize}` };
  }
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= treeSize) {
    return { ok: false, reason: `leafIndex ${leafIndex} out of bounds for treeSize ${treeSize}` };
  }
  if (!HEX64.test(leafHash) || !HEX64.test(rootHash) || !Array.isArray(hashes)) {
    return { ok: false, reason: "Invalid inclusion proof digest format" };
  }

  let fn = leafIndex;
  let sn = treeSize - 1;
  let r: Buffer = Buffer.from(leafHash, "hex");

  for (let i = 0; i < hashes.length; i += 1) {
    const hHex = hashes[i];
    if (typeof hHex !== "string" || !HEX64.test(hHex)) {
      return { ok: false, reason: `Invalid proof hash at index ${i}` };
    }
    if (sn === 0) {
      return { ok: false, reason: "Extraneous hashes in inclusion proof" };
    }
    const p = Buffer.from(hHex, "hex");
    const lsbFn = fn % 2 === 1;
    if (lsbFn || fn === sn) {
      r = hashChildren(p, r);
      if (!lsbFn) {
        while (fn !== 0 && fn % 2 === 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      r = hashChildren(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }

  if (sn !== 0) {
    return { ok: false, reason: "Truncated inclusion proof" };
  }
  if (!timingSafeEqual(r, Buffer.from(rootHash, "hex"))) {
    return { ok: false, reason: "Inclusion proof root mismatch" };
  }
  return { ok: true };
}

export function verifyMerkleConsistencyProofOffline(
  proof: Pick<
    OfflineMerkleConsistencyProofV1,
    "firstTreeSize" | "secondTreeSize" | "firstRootHash" | "secondRootHash" | "hashes"
  >
): { ok: boolean; reason?: string } {
  const { firstTreeSize, secondTreeSize, firstRootHash, secondRootHash, hashes } = proof;
  if (!Number.isInteger(firstTreeSize) || !Number.isInteger(secondTreeSize) || firstTreeSize < 0 || secondTreeSize < 0) {
    return { ok: false, reason: "Tree sizes must be non-negative integers" };
  }
  if (firstTreeSize > secondTreeSize) {
    return { ok: false, reason: `Tree rollback detected (${firstTreeSize} > ${secondTreeSize})` };
  }
  if (!HEX64.test(firstRootHash) || !HEX64.test(secondRootHash) || !Array.isArray(hashes)) {
    return { ok: false, reason: "Invalid consistency proof digest format" };
  }

  const firstBuf = Buffer.from(firstRootHash, "hex");
  const secondBuf = Buffer.from(secondRootHash, "hex");

  if (firstTreeSize === 0) {
    if (hashes.length !== 0 || firstRootHash !== OFFLINE_EMPTY_MERKLE_ROOT_HEX) {
      return { ok: false, reason: "Invalid empty-tree consistency proof" };
    }
    return { ok: true };
  }
  if (firstTreeSize === secondTreeSize) {
    if (hashes.length !== 0) {
      return { ok: false, reason: "Equal-size consistency proof must have empty hashes" };
    }
    return timingSafeEqual(firstBuf, secondBuf)
      ? { ok: true }
      : { ok: false, reason: "Fork detected: root mismatch at identical tree size" };
  }
  if (hashes.length === 0) {
    return { ok: false, reason: "Non-trivial consistency proof cannot be empty" };
  }

  const proofBufs: Buffer[] = [];
  for (let i = 0; i < hashes.length; i += 1) {
    if (typeof hashes[i] !== "string" || !HEX64.test(hashes[i])) {
      return { ok: false, reason: `Invalid consistency proof hash at index ${i}` };
    }
    proofBufs.push(Buffer.from(hashes[i], "hex"));
  }

  const working: Buffer[] = isPow2(firstTreeSize) ? [firstBuf, ...proofBufs] : [...proofBufs];
  let fn = firstTreeSize - 1;
  let sn = secondTreeSize - 1;
  if (fn % 2 === 1) {
    while (fn % 2 === 1) {
      fn = Math.floor(fn / 2);
      sn = Math.floor(sn / 2);
    }
  }
  let fr: Buffer = working[0];
  let sr: Buffer = working[0];

  for (let i = 1; i < working.length; i += 1) {
    if (sn === 0) {
      return { ok: false, reason: "Extraneous hashes in consistency proof" };
    }
    const c = working[i];
    const lsbFn = fn % 2 === 1;
    if (lsbFn || fn === sn) {
      fr = hashChildren(c, fr);
      sr = hashChildren(c, sr);
      if (!lsbFn) {
        while (fn !== 0 && fn % 2 === 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      sr = hashChildren(sr, c);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }

  if (sn !== 0) {
    return { ok: false, reason: "Truncated consistency proof" };
  }
  if (!timingSafeEqual(fr, firstBuf)) {
    return { ok: false, reason: "Consistency proof failed first root reconstruction" };
  }
  if (!timingSafeEqual(sr, secondBuf)) {
    return { ok: false, reason: "Consistency proof failed second root reconstruction" };
  }
  return { ok: true };
}

function validateKeyLifecycleAtTimestamp(
  keyEntry: KeyHistoryEntry,
  timestampIso: string,
  expectedPurpose?: "evidence_checkpoint",
  allowPreCompromiseHistorical?: boolean
): { ok: boolean; reason?: string; warning?: string } {
  if (expectedPurpose && keyEntry.purpose && keyEntry.purpose !== expectedPurpose) {
    return {
      ok: false,
      reason: `Signing key '${keyEntry.kid}' has purpose '${keyEntry.purpose}', expected '${expectedPurpose}'`,
    };
  }
  const signedMs = Date.parse(timestampIso);
  if (!Number.isFinite(signedMs)) {
    return { ok: false, reason: `Invalid signed timestamp '${timestampIso}'` };
  }
  if (keyEntry.not_before && signedMs < Date.parse(keyEntry.not_before)) {
    return { ok: false, reason: `Key '${keyEntry.kid}' was not yet valid at ${timestampIso}` };
  }
  if (keyEntry.not_after && signedMs > Date.parse(keyEntry.not_after)) {
    return { ok: false, reason: `Key '${keyEntry.kid}' expired before ${timestampIso}` };
  }
  if (keyEntry.status === "revoked") {
    const cutoffIso = keyEntry.compromised_at ?? keyEntry.revoked_at;
    if (!cutoffIso) {
      return { ok: false, reason: `Key '${keyEntry.kid}' is revoked (KEY_UNTRUSTED)` };
    }
    const cutoffMs = Date.parse(cutoffIso);
    if (signedMs >= cutoffMs) {
      return {
        ok: false,
        reason: `Key '${keyEntry.kid}' was revoked/compromised at ${cutoffIso} (KEY_UNTRUSTED)`,
      };
    }
    if (!allowPreCompromiseHistorical) {
      return {
        ok: false,
        reason: `Key '${keyEntry.kid}' is revoked; historical pre-compromise acceptance requires explicit opt-in`,
      };
    }
    return {
      ok: true,
      warning: `Key '${keyEntry.kid}' was subsequently revoked at ${cutoffIso}; signature predates cutoff`,
    };
  }
  return { ok: true };
}

export function verifySignedTreeHeadOffline(
  sth: OfflineSignedTreeHeadV1,
  keys: KeyHistoryEntry[],
  options?: { allowPreCompromiseHistorical?: boolean }
): { ok: boolean; reason?: string; warning?: string } {
  if (sth.protocolVersion !== "handrail.signed-tree-head.v1") {
    return { ok: false, reason: `Unsupported STH protocolVersion '${String(sth.protocolVersion)}'` };
  }
  if (sth.signatureAlgorithm !== "ED25519_SHA_512") {
    return { ok: false, reason: `Unsupported STH signatureAlgorithm '${String(sth.signatureAlgorithm)}'` };
  }
  if (!Number.isInteger(sth.treeSize) || sth.treeSize < 1 || !HEX64.test(sth.rootHash)) {
    return { ok: false, reason: "Invalid STH treeSize or rootHash" };
  }
  const keyEntry = keys.find((k) => k.kid === sth.keyId);
  if (!keyEntry) {
    return { ok: false, reason: `Unknown checkpoint signing key '${sth.keyId}'` };
  }
  const normalizedIssuedAt = normalizeAuditTimestampOffline(sth.issuedAt);
  const lifecycle = validateKeyLifecycleAtTimestamp(
    keyEntry,
    normalizedIssuedAt,
    "evidence_checkpoint",
    options?.allowPreCompromiseHistorical
  );
  if (!lifecycle.ok) {
    return lifecycle;
  }
  try {
    const unsigned = {
      protocolVersion: sth.protocolVersion,
      logId: sth.logId,
      treeSize: sth.treeSize,
      rootHash: sth.rootHash,
      issuedAt: normalizedIssuedAt,
      keyId: sth.keyId,
      ...(sth.keyArn !== undefined ? { keyArn: sth.keyArn } : {}),
      signatureAlgorithm: sth.signatureAlgorithm,
    };
    const msg = Buffer.from(`${STH_DOMAIN_PREFIX}${canonicalizeJsonOffline(unsigned)}`, "utf8");
    if (msg.byteLength > MAX_KMS_RAW_BYTES) {
      return { ok: false, reason: "SignedTreeHead statement exceeds 4096-byte KMS RAW limit" };
    }
    const sig = Buffer.from(sth.signature, "base64");
    if (sig.byteLength !== 64) {
      return { ok: false, reason: `Invalid Ed25519 signature byte length (${sig.byteLength})` };
    }
    const valid = cryptoVerify(null, msg, createPublicKey(keyEntry.public_key_pem), sig);
    if (!valid) {
      return { ok: false, reason: "INVALID_SIGNATURE: SignedTreeHeadV1 Ed25519 signature check failed" };
    }
    return { ok: true, ...(lifecycle.warning ? { warning: lifecycle.warning } : {}) };
  } catch (err) {
    return { ok: false, reason: `STH signature verification error: ${(err as Error).message}` };
  }
}

export function verifyWitnessReceiptOffline(
  receipt: OfflineWitnessReceiptV1,
  witnessKeys: KeyHistoryEntry[],
  options?: { allowPreCompromiseHistorical?: boolean }
): { ok: boolean; reason?: string; warning?: string } {
  if (receipt.protocolVersion !== "handrail.witness-receipt.v1") {
    return { ok: false, reason: `Unsupported witness receipt protocolVersion '${String(receipt.protocolVersion)}'` };
  }
  if (receipt.signatureAlgorithm !== "ED25519_SHA_512" || receipt.consistencyVerified !== true) {
    return { ok: false, reason: "Witness receipt must use ED25519_SHA_512 and consistencyVerified=true" };
  }
  const keyEntry = witnessKeys.find((k) => k.kid === receipt.keyId);
  if (!keyEntry) {
    return { ok: false, reason: `Unknown witness signing key '${receipt.keyId}'` };
  }
  const normalizedWitnessedAt = normalizeAuditTimestampOffline(receipt.witnessedAt);
  const lifecycle = validateKeyLifecycleAtTimestamp(
    keyEntry,
    normalizedWitnessedAt,
    undefined,
    options?.allowPreCompromiseHistorical
  );
  if (!lifecycle.ok) {
    return lifecycle;
  }
  try {
    const unsigned = {
      protocolVersion: receipt.protocolVersion,
      witnessId: receipt.witnessId,
      trustDomain: receipt.trustDomain,
      logId: receipt.logId,
      treeSize: receipt.treeSize,
      rootHash: receipt.rootHash,
      previousTreeSize: receipt.previousTreeSize,
      previousRootHash: receipt.previousRootHash,
      consistencyVerified: receipt.consistencyVerified,
      witnessedAt: normalizedWitnessedAt,
      keyId: receipt.keyId,
      signatureAlgorithm: receipt.signatureAlgorithm,
    };
    const msg = Buffer.from(`${WITNESS_DOMAIN_PREFIX}${canonicalizeJsonOffline(unsigned)}`, "utf8");
    const sig = Buffer.from(receipt.signature, "base64");
    if (sig.byteLength !== 64) {
      return { ok: false, reason: `Invalid witness Ed25519 signature byte length (${sig.byteLength})` };
    }
    const valid = cryptoVerify(null, msg, createPublicKey(keyEntry.public_key_pem), sig);
    if (!valid) {
      return { ok: false, reason: "INVALID_SIGNATURE: WitnessReceiptV1 Ed25519 signature check failed" };
    }
    return { ok: true, ...(lifecycle.warning ? { warning: lifecycle.warning } : {}) };
  } catch (err) {
    return { ok: false, reason: `Witness receipt verification error: ${(err as Error).message}` };
  }
}
