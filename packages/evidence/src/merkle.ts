/**
 * RFC 9162 binary Merkle tree engine, privacy-preserving leaf commitments,
 * and Ed25519 SignedTreeHead / WitnessReceipt canonical signing & verification (ADR-015, D2.1).
 *
 * RFC 9162 is an Experimental RFC used strictly as Handrail's algorithmic reference
 * for 0x00/0x01 domain-separated SHA-256 hashing, inclusion proofs (PATH), and
 * consistency proofs (SUBPROOF). Handrail does not claim Certificate Transparency
 * protocol conformance.
 */

import {
  createHash,
  createPublicKey,
  randomBytes,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from "node:crypto";
import {
  canonicalizeJson,
  CHECKPOINT_LEAF_PROTOCOL_V1,
  CheckpointLeafOpeningV1Schema,
  EVIDENCE_TRUST_STORE_DOMAIN_PREFIX,
  KMS_ED25519_MAX_RAW_MESSAGE_BYTES,
  MERKLE_CONSISTENCY_PROOF_PROTOCOL_V1,
  MERKLE_INCLUSION_PROOF_PROTOCOL_V1,
  normalizeAuditTimestamp,
  SHA256_HEX_REGEX,
  SIGNED_TREE_HEAD_DOMAIN_PREFIX,
  UnsignedEvidenceTrustStoreV1Schema,
  UnsignedSignedTreeHeadV1Schema,
  UnsignedWitnessReceiptV1Schema,
  WITNESS_RECEIPT_DOMAIN_PREFIX,
  type AuditEventHashVersion,
  type CheckpointLeafOpeningV1,
  type EvidenceTrustStoreV1,
  type MerkleConsistencyProofV1,
  type MerkleInclusionProofV1,
  type SignedTreeHeadV1,
  type UnsignedEvidenceTrustStoreV1,
  type UnsignedSignedTreeHeadV1,
  type UnsignedWitnessReceiptV1,
  type WitnessReceiptV1,
} from "@handrail/contracts";

/** RFC 9162 §2.1.1: MTH({}) = SHA-256("") */
export const EMPTY_MERKLE_ROOT_HEX = createHash("sha256").update(Buffer.alloc(0)).digest("hex");

const LEAF_PREFIX = Buffer.from([0x00]);
const NODE_PREFIX = Buffer.from([0x01]);

function assertHexDigest(hex: string, label: string): Buffer {
  if (typeof hex !== "string" || !SHA256_HEX_REGEX.test(hex)) {
    throw new Error(`${label} must be a 64-character lowercase SHA-256 hex digest`);
  }
  return Buffer.from(hex, "hex");
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/** Largest power of 2 strictly less than n (for integer n >= 2). */
export function largestPowerOfTwoLessThan(n: number): number {
  if (!Number.isInteger(n) || n < 2) {
    throw new Error(`largestPowerOfTwoLessThan requires integer n >= 2, received ${n}`);
  }
  let k = 1;
  while (k * 2 < n) {
    k *= 2;
  }
  return k;
}

/** RFC 9162 §2.1.1 leaf hash: SHA-256(0x00 || rawLeafBytes). */
export function hashMerkleLeafBytes(rawLeafBytes: Uint8Array | Buffer): string {
  return createHash("sha256").update(LEAF_PREFIX).update(rawLeafBytes).digest("hex");
}

/** RFC 9162 §2.1.1 internal node hash: SHA-256(0x01 || leftBytes || rightBytes). */
export function hashMerkleNodeHex(leftHex: string, rightHex: string): string {
  const left = assertHexDigest(leftHex, "left node hash");
  const right = assertHexDigest(rightHex, "right node hash");
  return createHash("sha256").update(NODE_PREFIX).update(left).update(right).digest("hex");
}

function hashChildrenBuf(left: Buffer, right: Buffer): Buffer {
  return createHash("sha256").update(NODE_PREFIX).update(left).update(right).digest();
}

// ---------------------------------------------------------------------------
// Privacy-preserving leaf commitments (ADR-015 Section 3B)
// ---------------------------------------------------------------------------

/** Generates a cryptographically random 256-bit nonce (64 lowercase hex chars). */
export function generateLeafCommitmentNonce(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Computes the opaque Merkle leaf commitment:
 *   SHA-256(0x00 || UTF-8(canonicalizeJson({
 *     protocol: "handrail.checkpoint-leaf.v1",
 *     tenantId, aggregateId, sequence, eventDigest, hashVersion, checkpointId, nonce
 *   })))
 */
export function computeCheckpointLeafHash(opening: CheckpointLeafOpeningV1): string {
  const parsed = CheckpointLeafOpeningV1Schema.parse(opening);
  const canonicalPayload = Buffer.from(
    canonicalizeJson({
      protocol: parsed.protocol,
      tenantId: parsed.tenantId,
      aggregateId: parsed.aggregateId,
      sequence: parsed.sequence,
      eventDigest: parsed.eventDigest,
      hashVersion: parsed.hashVersion,
      checkpointId: parsed.checkpointId,
      nonce: parsed.nonce,
    }),
    "utf8"
  );
  return hashMerkleLeafBytes(canonicalPayload);
}

export function createCheckpointLeafCommitment(input: {
  tenantId: string;
  aggregateId: string;
  sequence: number;
  eventDigest: string;
  hashVersion: AuditEventHashVersion;
  checkpointId: string;
  nonce?: string;
}): { opening: CheckpointLeafOpeningV1; leafHash: string } {
  const opening: CheckpointLeafOpeningV1 = CheckpointLeafOpeningV1Schema.parse({
    protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
    tenantId: input.tenantId,
    aggregateId: input.aggregateId,
    sequence: input.sequence,
    eventDigest: input.eventDigest,
    hashVersion: input.hashVersion,
    checkpointId: input.checkpointId,
    nonce: input.nonce ?? generateLeafCommitmentNonce(),
  });
  return {
    opening,
    leafHash: computeCheckpointLeafHash(opening),
  };
}

export function verifyCheckpointLeafOpening(
  opening: CheckpointLeafOpeningV1,
  expectedLeafHash: string
): { ok: boolean; reason?: string } {
  if (!SHA256_HEX_REGEX.test(expectedLeafHash)) {
    return { ok: false, reason: "Expected leafHash must be a valid 64-char lowercase SHA-256 hex digest" };
  }
  const parsed = CheckpointLeafOpeningV1Schema.safeParse(opening);
  if (!parsed.success) {
    return { ok: false, reason: `Invalid leaf opening: ${parsed.error.issues[0]?.message ?? "schema error"}` };
  }
  const recomputed = computeCheckpointLeafHash(parsed.data);
  const match = timingSafeEqual(Buffer.from(recomputed, "hex"), Buffer.from(expectedLeafHash, "hex"));
  return match
    ? { ok: true }
    : { ok: false, reason: "Recomputed privacy-preserving leaf commitment does not match anchored leafHash" };
}

// ---------------------------------------------------------------------------
// RFC 9162 Merkle Tree Hash (MTH), Inclusion Proof (PATH), Consistency Proof (SUBPROOF)
// ---------------------------------------------------------------------------

function computeRangeHash(leaves: readonly Buffer[], start: number, end: number, memo: Map<string, Buffer>): Buffer {
  const len = end - start;
  if (len === 0) {
    return Buffer.from(EMPTY_MERKLE_ROOT_HEX, "hex");
  }
  if (len === 1) {
    return leaves[start];
  }
  const key = `${start}:${end}`;
  const cached = memo.get(key);
  if (cached) return cached;
  const k = largestPowerOfTwoLessThan(len);
  const left = computeRangeHash(leaves, start, start + k, memo);
  const right = computeRangeHash(leaves, start + k, end, memo);
  const combined = hashChildrenBuf(left, right);
  memo.set(key, combined);
  return combined;
}

function toLeafBuffers(leafHashes: readonly string[]): Buffer[] {
  return leafHashes.map((h, idx) => assertHexDigest(h, `leafHashes[${idx}]`));
}

/**
 * Computes RFC 9162 MTH(D[0..n-1]) over already 0x00-domain-separated 32-byte leaf hashes.
 */
export function computeMerkleRoot(leafHashes: readonly string[]): string {
  if (leafHashes.length === 0) {
    return EMPTY_MERKLE_ROOT_HEX;
  }
  const leaves = toLeafBuffers(leafHashes);
  const memo = new Map<string, Buffer>();
  return computeRangeHash(leaves, 0, leaves.length, memo).toString("hex");
}

function buildInclusionPath(
  leaves: readonly Buffer[],
  leafIndex: number,
  start: number,
  end: number,
  memo: Map<string, Buffer>
): Buffer[] {
  const len = end - start;
  if (len <= 1) {
    return [];
  }
  const k = largestPowerOfTwoLessThan(len);
  if (leafIndex < k) {
    const sub = buildInclusionPath(leaves, leafIndex, start, start + k, memo);
    sub.push(computeRangeHash(leaves, start + k, end, memo));
    return sub;
  }
  const sub = buildInclusionPath(leaves, leafIndex - k, start + k, end, memo);
  sub.push(computeRangeHash(leaves, start, start + k, memo));
  return sub;
}

/** Generates an RFC 9162 §2.1.3.1 inclusion proof PATH(leafIndex, D[0..n-1]). */
export function generateMerkleInclusionProof(
  leafHashes: readonly string[],
  leafIndex: number,
  logId: string,
  treeSize: number = leafHashes.length
): MerkleInclusionProofV1 {
  if (!Number.isInteger(treeSize) || treeSize < 1 || treeSize > leafHashes.length) {
    throw new Error(`Invalid treeSize ${treeSize} for ${leafHashes.length} leaves`);
  }
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= treeSize) {
    throw new Error(`Invalid leafIndex ${leafIndex} for treeSize ${treeSize}`);
  }
  const leaves = toLeafBuffers(leafHashes.slice(0, treeSize));
  const memo = new Map<string, Buffer>();
  const rootHash = computeRangeHash(leaves, 0, treeSize, memo).toString("hex");
  const path = buildInclusionPath(leaves, leafIndex, 0, treeSize, memo).map((b) => b.toString("hex"));
  return {
    protocolVersion: MERKLE_INCLUSION_PROOF_PROTOCOL_V1,
    logId,
    leafIndex,
    treeSize,
    leafHash: leafHashes[leafIndex],
    rootHash,
    hashes: path,
  };
}

/** Verifies an RFC 9162 §2.1.3.2 Merkle inclusion proof. */
export function verifyMerkleInclusionProof(
  proof: Pick<MerkleInclusionProofV1, "leafIndex" | "treeSize" | "leafHash" | "rootHash" | "hashes">
): { ok: boolean; reason?: string } {
  const { leafIndex, treeSize, leafHash, rootHash, hashes } = proof;
  if (!Number.isInteger(treeSize) || treeSize < 1) {
    return { ok: false, reason: `Invalid treeSize ${treeSize}` };
  }
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= treeSize) {
    return { ok: false, reason: `leafIndex ${leafIndex} out of bounds for treeSize ${treeSize}` };
  }
  if (!SHA256_HEX_REGEX.test(leafHash) || !SHA256_HEX_REGEX.test(rootHash)) {
    return { ok: false, reason: "leafHash and rootHash must be 64-char lowercase hex SHA-256 digests" };
  }
  if (!Array.isArray(hashes)) {
    return { ok: false, reason: "Inclusion proof hashes must be an array" };
  }

  let fn = leafIndex;
  let sn = treeSize - 1;
  let r: Buffer = Buffer.from(leafHash, "hex");

  for (let i = 0; i < hashes.length; i += 1) {
    const hHex = hashes[i];
    if (typeof hHex !== "string" || !SHA256_HEX_REGEX.test(hHex)) {
      return { ok: false, reason: `Invalid proof hash at index ${i}` };
    }
    if (sn === 0) {
      return { ok: false, reason: "Inclusion proof contains extraneous sibling hashes" };
    }
    const p = Buffer.from(hHex, "hex");
    const lsbFn = fn % 2 === 1;
    if (lsbFn || fn === sn) {
      r = hashChildrenBuf(p, r);
      if (!lsbFn) {
        while (fn !== 0 && fn % 2 === 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      r = hashChildrenBuf(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }

  if (sn !== 0) {
    return { ok: false, reason: "Inclusion proof is truncated (did not reach tree root)" };
  }
  const expectedRoot = Buffer.from(rootHash, "hex");
  if (!timingSafeEqual(r, expectedRoot)) {
    return { ok: false, reason: "Inclusion proof computed root does not match expected rootHash" };
  }
  return { ok: true };
}

function buildConsistencySubproof(
  leaves: readonly Buffer[],
  m: number,
  start: number,
  end: number,
  b: boolean,
  memo: Map<string, Buffer>
): Buffer[] {
  const n = end - start;
  if (m === n) {
    return b ? [] : [computeRangeHash(leaves, start, end, memo)];
  }
  const k = largestPowerOfTwoLessThan(n);
  if (m <= k) {
    const sub = buildConsistencySubproof(leaves, m, start, start + k, b, memo);
    sub.push(computeRangeHash(leaves, start + k, end, memo));
    return sub;
  }
  const sub = buildConsistencySubproof(leaves, m - k, start + k, end, false, memo);
  sub.push(computeRangeHash(leaves, start, start + k, memo));
  return sub;
}

/** Generates an RFC 9162 §2.1.4.1 consistency proof PROOF(firstTreeSize, D[0..secondTreeSize-1]). */
export function generateMerkleConsistencyProof(
  leafHashes: readonly string[],
  firstTreeSize: number,
  secondTreeSize: number,
  logId: string
): MerkleConsistencyProofV1 {
  if (
    !Number.isInteger(firstTreeSize) ||
    !Number.isInteger(secondTreeSize) ||
    firstTreeSize < 0 ||
    secondTreeSize < firstTreeSize ||
    secondTreeSize > leafHashes.length
  ) {
    throw new Error(
      `Invalid consistency proof bounds firstTreeSize=${firstTreeSize}, secondTreeSize=${secondTreeSize}, leaves=${leafHashes.length}`
    );
  }
  const leaves = toLeafBuffers(leafHashes.slice(0, secondTreeSize));
  const memo = new Map<string, Buffer>();
  const firstRootHash = computeRangeHash(leaves, 0, firstTreeSize, memo).toString("hex");
  const secondRootHash = computeRangeHash(leaves, 0, secondTreeSize, memo).toString("hex");
  const hashes =
    firstTreeSize === 0 || firstTreeSize === secondTreeSize
      ? []
      : buildConsistencySubproof(leaves, firstTreeSize, 0, secondTreeSize, true, memo).map((b) =>
          b.toString("hex")
        );
  return {
    protocolVersion: MERKLE_CONSISTENCY_PROOF_PROTOCOL_V1,
    logId,
    firstTreeSize,
    secondTreeSize,
    firstRootHash,
    secondRootHash,
    hashes,
  };
}

/** Verifies an RFC 9162 §2.1.4.2 Merkle consistency proof between two tree heads. */
export function verifyMerkleConsistencyProof(
  proof: Pick<
    MerkleConsistencyProofV1,
    "firstTreeSize" | "secondTreeSize" | "firstRootHash" | "secondRootHash" | "hashes"
  >
): { ok: boolean; reason?: string } {
  const { firstTreeSize, secondTreeSize, firstRootHash, secondRootHash, hashes } = proof;
  if (!Number.isInteger(firstTreeSize) || !Number.isInteger(secondTreeSize) || firstTreeSize < 0 || secondTreeSize < 0) {
    return { ok: false, reason: "Tree sizes must be non-negative integers" };
  }
  if (firstTreeSize > secondTreeSize) {
    return {
      ok: false,
      reason: `Tree rollback detected: firstTreeSize (${firstTreeSize}) > secondTreeSize (${secondTreeSize})`,
    };
  }
  if (!SHA256_HEX_REGEX.test(firstRootHash) || !SHA256_HEX_REGEX.test(secondRootHash)) {
    return { ok: false, reason: "firstRootHash and secondRootHash must be 64-char lowercase SHA-256 hex digests" };
  }
  if (!Array.isArray(hashes)) {
    return { ok: false, reason: "Consistency proof hashes must be an array" };
  }

  const firstBuf = Buffer.from(firstRootHash, "hex");
  const secondBuf = Buffer.from(secondRootHash, "hex");

  if (firstTreeSize === 0) {
    if (hashes.length !== 0) {
      return { ok: false, reason: "Consistency proof from empty tree (size 0) must have empty hashes" };
    }
    if (firstRootHash !== EMPTY_MERKLE_ROOT_HEX) {
      return { ok: false, reason: "Empty tree (size 0) must use SHA-256('') root hash" };
    }
    return { ok: true };
  }

  if (firstTreeSize === secondTreeSize) {
    if (hashes.length !== 0) {
      return { ok: false, reason: "Consistency proof for equal tree sizes must have empty hashes" };
    }
    if (!timingSafeEqual(firstBuf, secondBuf)) {
      return { ok: false, reason: "Equivocation/fork detected: different roots for identical tree size" };
    }
    return { ok: true };
  }

  if (hashes.length === 0) {
    return { ok: false, reason: "Consistency proof for growing tree cannot be empty" };
  }

  const proofBufs: Buffer[] = [];
  for (let i = 0; i < hashes.length; i += 1) {
    const h = hashes[i];
    if (typeof h !== "string" || !SHA256_HEX_REGEX.test(h)) {
      return { ok: false, reason: `Invalid consistency proof hash at index ${i}` };
    }
    proofBufs.push(Buffer.from(h, "hex"));
  }

  const working: Buffer[] = isPowerOfTwo(firstTreeSize) ? [firstBuf, ...proofBufs] : [...proofBufs];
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
      return { ok: false, reason: "Consistency proof contains extraneous hashes" };
    }
    const c = working[i];
    const lsbFn = fn % 2 === 1;
    if (lsbFn || fn === sn) {
      fr = hashChildrenBuf(c, fr);
      sr = hashChildrenBuf(c, sr);
      if (!lsbFn) {
        while (fn !== 0 && fn % 2 === 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      sr = hashChildrenBuf(sr, c);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }

  if (sn !== 0) {
    return { ok: false, reason: "Consistency proof is truncated (did not reach second tree root)" };
  }
  if (!timingSafeEqual(fr, firstBuf)) {
    return { ok: false, reason: "Consistency proof failed: reconstructed first root does not match firstRootHash" };
  }
  if (!timingSafeEqual(sr, secondBuf)) {
    return { ok: false, reason: "Consistency proof failed: reconstructed second root does not match secondRootHash" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Domain-separated Ed25519 RAW signing bytes & verification (STH + WitnessReceipt)
// ---------------------------------------------------------------------------

/**
 * Encodes canonical domain-separated signing bytes for SignedTreeHeadV1:
 *   UTF-8("handrail.signed-tree-head.v1\n" + canonicalizeJson(unsignedSth))
 * Enforces AWS KMS Ed25519 RAW message size bound (<= 4096 bytes).
 */
export function encodeSignedTreeHeadSigningBytes(sth: UnsignedSignedTreeHeadV1): Buffer {
  const normalized: UnsignedSignedTreeHeadV1 = UnsignedSignedTreeHeadV1Schema.parse({
    protocolVersion: sth.protocolVersion,
    logId: sth.logId,
    treeSize: sth.treeSize,
    rootHash: sth.rootHash,
    issuedAt: normalizeAuditTimestamp(sth.issuedAt),
    keyId: sth.keyId,
    ...(sth.keyArn !== undefined ? { keyArn: sth.keyArn } : {}),
    signatureAlgorithm: sth.signatureAlgorithm,
  });
  const bytes = Buffer.from(`${SIGNED_TREE_HEAD_DOMAIN_PREFIX}${canonicalizeJson(normalized)}`, "utf8");
  if (bytes.byteLength > KMS_ED25519_MAX_RAW_MESSAGE_BYTES) {
    throw new Error(
      `SignedTreeHeadV1 canonical statement (${bytes.byteLength} bytes) exceeds AWS KMS ED25519_SHA_512 RAW limit (${KMS_ED25519_MAX_RAW_MESSAGE_BYTES} bytes)`
    );
  }
  return bytes;
}

/** Verifies a SignedTreeHeadV1 Ed25519 signature (compatible with AWS KMS ED25519_SHA_512 MessageType: RAW). */
export function verifySignedTreeHeadSignature(
  sth: SignedTreeHeadV1,
  publicKeyPem: string
): { ok: boolean; reason?: string } {
  try {
    const { signature, ...unsigned } = sth;
    if (typeof signature !== "string" || signature.length === 0) {
      return { ok: false, reason: "Missing SignedTreeHeadV1 signature" };
    }
    const messageBytes = encodeSignedTreeHeadSigningBytes(unsigned);
    const sigBytes = Buffer.from(signature, "base64");
    if (sigBytes.byteLength !== 64) {
      return { ok: false, reason: `Invalid Ed25519 signature byte length: expected 64, got ${sigBytes.byteLength}` };
    }
    const pubKey = createPublicKey(publicKeyPem);
    const valid = cryptoVerify(null, messageBytes, pubKey, sigBytes);
    return valid ? { ok: true } : { ok: false, reason: "SignedTreeHeadV1 Ed25519 signature verification failed" };
  } catch (err) {
    return { ok: false, reason: `SignedTreeHeadV1 verification error: ${(err as Error).message}` };
  }
}

/**
 * Encodes canonical domain-separated signing bytes for WitnessReceiptV1:
 *   UTF-8("handrail.witness-receipt.v1\n" + canonicalizeJson(unsignedReceipt))
 */
export function encodeWitnessReceiptSigningBytes(receipt: UnsignedWitnessReceiptV1): Buffer {
  const normalized: UnsignedWitnessReceiptV1 = UnsignedWitnessReceiptV1Schema.parse({
    protocolVersion: receipt.protocolVersion,
    witnessId: receipt.witnessId,
    trustDomain: receipt.trustDomain,
    logId: receipt.logId,
    treeSize: receipt.treeSize,
    rootHash: receipt.rootHash,
    previousTreeSize: receipt.previousTreeSize,
    previousRootHash: receipt.previousRootHash,
    consistencyVerified: receipt.consistencyVerified,
    witnessedAt: normalizeAuditTimestamp(receipt.witnessedAt),
    keyId: receipt.keyId,
    signatureAlgorithm: receipt.signatureAlgorithm,
  });
  const bytes = Buffer.from(`${WITNESS_RECEIPT_DOMAIN_PREFIX}${canonicalizeJson(normalized)}`, "utf8");
  if (bytes.byteLength > KMS_ED25519_MAX_RAW_MESSAGE_BYTES) {
    throw new Error(
      `WitnessReceiptV1 canonical statement (${bytes.byteLength} bytes) exceeds max raw message size (${KMS_ED25519_MAX_RAW_MESSAGE_BYTES} bytes)`
    );
  }
  return bytes;
}

/** Verifies a WitnessReceiptV1 Ed25519 signature. */
export function verifyWitnessReceiptSignature(
  receipt: WitnessReceiptV1,
  publicKeyPem: string
): { ok: boolean; reason?: string } {
  try {
    const { signature, ...unsigned } = receipt;
    if (typeof signature !== "string" || signature.length === 0) {
      return { ok: false, reason: "Missing WitnessReceiptV1 signature" };
    }
    const messageBytes = encodeWitnessReceiptSigningBytes(unsigned);
    const sigBytes = Buffer.from(signature, "base64");
    if (sigBytes.byteLength !== 64) {
      return { ok: false, reason: `Invalid Ed25519 witness signature length: expected 64, got ${sigBytes.byteLength}` };
    }
    const pubKey = createPublicKey(publicKeyPem);
    const valid = cryptoVerify(null, messageBytes, pubKey, sigBytes);
    return valid ? { ok: true } : { ok: false, reason: "WitnessReceiptV1 Ed25519 signature verification failed" };
  } catch (err) {
    return { ok: false, reason: `WitnessReceiptV1 verification error: ${(err as Error).message}` };
  }
}

// ---------------------------------------------------------------------------
// Independently Bootstrapped Evidence Trust Store Signing & Verification (D3.4)
// ---------------------------------------------------------------------------

/** Computes the canonical SHA-256 hex fingerprint of an SPKI public key PEM (for out-of-band pinning). */
export function computePublicKeyFingerprintSha256(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}

export function encodeEvidenceTrustStoreSigningBytes(store: UnsignedEvidenceTrustStoreV1): Buffer {
  const parsed = UnsignedEvidenceTrustStoreV1Schema.parse({
    ...store,
    issued_at: normalizeAuditTimestamp(store.issued_at),
  });
  return Buffer.from(`${EVIDENCE_TRUST_STORE_DOMAIN_PREFIX}${canonicalizeJson(parsed)}`, "utf8");
}

/** Signs an EvidenceTrustStoreV1 with the customer/offline root Ed25519 private key. */
export function signEvidenceTrustStore(
  unsigned: UnsignedEvidenceTrustStoreV1,
  rootPrivateKeyPem: string
): EvidenceTrustStoreV1 {
  const parsed = UnsignedEvidenceTrustStoreV1Schema.parse({
    ...unsigned,
    issued_at: normalizeAuditTimestamp(unsigned.issued_at),
  });
  const msg = encodeEvidenceTrustStoreSigningBytes(parsed);
  const sig = cryptoSign(null, msg, rootPrivateKeyPem).toString("base64");
  return { ...parsed, signature: sig };
}

/** Verifies an EvidenceTrustStoreV1 root signature and optional out-of-band pinned root fingerprint. */
export function verifyEvidenceTrustStore(
  store: EvidenceTrustStoreV1,
  expectedRootFingerprintSha256?: string
): { ok: boolean; rootFingerprintSha256?: string; reason?: string } {
  try {
    const { signature, ...unsigned } = store;
    if (typeof signature !== "string" || signature.length === 0) {
      return { ok: false, reason: "Missing EvidenceTrustStoreV1 root signature" };
    }
    const fingerprint = computePublicKeyFingerprintSha256(unsigned.root_public_key_pem);
    if (expectedRootFingerprintSha256) {
      const normalizedExpected = expectedRootFingerprintSha256.trim().toLowerCase();
      if (!SHA256_HEX_REGEX.test(normalizedExpected)) {
        return { ok: false, reason: "Expected root fingerprint must be a 64-char lowercase SHA-256 hex digest" };
      }
      if (!timingSafeEqual(Buffer.from(fingerprint, "hex"), Buffer.from(normalizedExpected, "hex"))) {
        return {
          ok: false,
          rootFingerprintSha256: fingerprint,
          reason: `Trust store root fingerprint mismatch: expected ${normalizedExpected}, got ${fingerprint}`,
        };
      }
    }
    const msg = encodeEvidenceTrustStoreSigningBytes(unsigned);
    const sigBytes = Buffer.from(signature, "base64");
    if (sigBytes.byteLength !== 64) {
      return { ok: false, reason: `Invalid trust store Ed25519 signature byte length (${sigBytes.byteLength})` };
    }
    const valid = cryptoVerify(null, msg, createPublicKey(unsigned.root_public_key_pem), sigBytes);
    if (!valid) {
      return { ok: false, rootFingerprintSha256: fingerprint, reason: "Trust store root signature verification failed" };
    }
    return { ok: true, rootFingerprintSha256: fingerprint };
  } catch (err) {
    return { ok: false, reason: `Trust store verification error: ${(err as Error).message}` };
  }
}
