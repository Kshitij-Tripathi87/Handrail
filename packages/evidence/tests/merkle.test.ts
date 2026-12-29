import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHECKPOINT_LEAF_PROTOCOL_V1,
  CHECKPOINT_SIGNATURE_ALGORITHM,
  SIGNED_TREE_HEAD_PROTOCOL_V1,
  WITNESS_RECEIPT_PROTOCOL_V1,
  type CheckpointLeafOpeningV1,
  type MerkleConsistencyProofV1,
  type MerkleInclusionProofV1,
  type SignedTreeHeadV1,
  type WitnessReceiptV1,
} from "@handrail/contracts";
import {
  computeCheckpointLeafHash,
  computeMerkleRoot,
  createCheckpointLeafCommitment,
  EMPTY_MERKLE_ROOT_HEX,
  encodeSignedTreeHeadSigningBytes,
  encodeWitnessReceiptSigningBytes,
  generateMerkleConsistencyProof,
  generateMerkleInclusionProof,
  hashMerkleLeafBytes,
  hashMerkleNodeHex,
  verifyCheckpointLeafOpening,
  verifyMerkleConsistencyProof,
  verifyMerkleInclusionProof,
  verifySignedTreeHeadSignature,
  verifyWitnessReceiptSignature,
} from "../src/index.js";

function makeDeterministicLeaves(count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(hashMerkleLeafBytes(Buffer.from(`handrail-leaf-${i}`, "utf8")));
  }
  return out;
}

describe("RFC 9162 Merkle engine, privacy commitments, and Ed25519 STH/Witness verification (D2.1)", () => {
  it("matches golden RFC 9162 roots, inclusion proofs, consistency proofs, and privacy commitment vector", () => {
    const fixture = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../verify/fixtures/merkle-rfc9162-vectors.json"), "utf8")
    ) as {
      raw_leaf_hex_inputs: string[];
      leaf_hashes: string[];
      roots_by_size: Record<string, string>;
      inclusion_proofs: MerkleInclusionProofV1[];
      consistency_proofs: MerkleConsistencyProofV1[];
      privacy_leaf_commitment: { opening: CheckpointLeafOpeningV1; leaf_hash: string };
    };

    expect(computeMerkleRoot([])).toBe(EMPTY_MERKLE_ROOT_HEX);
    expect(EMPTY_MERKLE_ROOT_HEX).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(fixture.roots_by_size["1"]).toBe("6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d");

    const computedLeaves = fixture.raw_leaf_hex_inputs.map((hex) => hashMerkleLeafBytes(Buffer.from(hex, "hex")));
    expect(computedLeaves).toEqual(fixture.leaf_hashes);

    for (let sz = 0; sz <= computedLeaves.length; sz += 1) {
      expect(computeMerkleRoot(computedLeaves.slice(0, sz))).toBe(fixture.roots_by_size[String(sz)]);
    }

    for (const proof of fixture.inclusion_proofs) {
      expect(verifyMerkleInclusionProof(proof).ok).toBe(true);
      const regenerated = generateMerkleInclusionProof(computedLeaves, proof.leafIndex, proof.logId, proof.treeSize);
      expect(regenerated).toEqual(proof);
    }

    for (const proof of fixture.consistency_proofs) {
      expect(verifyMerkleConsistencyProof(proof).ok).toBe(true);
      const regenerated = generateMerkleConsistencyProof(
        computedLeaves,
        proof.firstTreeSize,
        proof.secondTreeSize,
        proof.logId
      );
      expect(regenerated).toEqual(proof);
    }

    expect(computeCheckpointLeafHash(fixture.privacy_leaf_commitment.opening)).toBe(
      fixture.privacy_leaf_commitment.leaf_hash
    );
    expect(
      verifyCheckpointLeafOpening(
        fixture.privacy_leaf_commitment.opening,
        fixture.privacy_leaf_commitment.leaf_hash
      ).ok
    ).toBe(true);
  });

  it("verifies inclusion proofs across every leaf index for sizes 1..33 and power-of-two boundaries up to 257", () => {
    const leaves = makeDeterministicLeaves(257);

    // Exhaustive sizes 1..33
    for (let size = 1; size <= 33; size += 1) {
      const root = computeMerkleRoot(leaves.slice(0, size));
      for (let idx = 0; idx < size; idx += 1) {
        const proof = generateMerkleInclusionProof(leaves, idx, "log-boundary", size);
        expect(proof.rootHash).toBe(root);
        expect(verifyMerkleInclusionProof(proof)).toEqual({ ok: true });
      }
    }

    // Large power-of-two boundaries: 64, 127, 128, 129, 255, 256, 257
    for (const size of [64, 127, 128, 129, 255, 256, 257]) {
      for (const idx of [0, 1, Math.floor(size / 2) - 1, Math.floor(size / 2), size - 2, size - 1]) {
        const proof = generateMerkleInclusionProof(leaves, idx, "log-large", size);
        expect(verifyMerkleInclusionProof(proof)).toEqual({ ok: true });
      }
    }
  });

  it("verifies consistency proofs for every (m, n) pair in 1..25 and large boundary jumps up to 257", () => {
    const leaves = makeDeterministicLeaves(257);

    for (let n = 1; n <= 25; n += 1) {
      for (let m = 1; m <= n; m += 1) {
        const proof = generateMerkleConsistencyProof(leaves, m, n, "log-cons");
        expect(verifyMerkleConsistencyProof(proof)).toEqual({ ok: true });
      }
    }

    const boundaryPairs: Array<[number, number]> = [
      [0, 1],
      [0, 257],
      [1, 64],
      [1, 256],
      [31, 32],
      [32, 33],
      [63, 64],
      [64, 65],
      [64, 257],
      [127, 128],
      [128, 256],
      [129, 257],
      [255, 256],
      [256, 257],
    ];
    for (const [m, n] of boundaryPairs) {
      const proof = generateMerkleConsistencyProof(leaves, m, n, "log-large-cons");
      expect(verifyMerkleConsistencyProof(proof), `(${m}, ${n})`).toEqual({ ok: true });
    }
  });

  it("rejects domain-separation forgery, sibling swaps, truncation, extra hashes, rollback, and split-view forks", () => {
    const leaves = makeDeterministicLeaves(10);

    // 1. Leaf vs internal-node domain separation (0x00 vs 0x01): hashing (left || right) as a leaf != internal node
    const nodeHash = hashMerkleNodeHex(leaves[0], leaves[1]);
    const leafOfConcat = hashMerkleLeafBytes(Buffer.concat([Buffer.from(leaves[0], "hex"), Buffer.from(leaves[1], "hex")]));
    expect(leafOfConcat).not.toBe(nodeHash);

    // 2. Tampered inclusion proof cases
    const proof = generateMerkleInclusionProof(leaves, 4, "log-sec", 9);
    expect(verifyMerkleInclusionProof({ ...proof, hashes: proof.hashes.slice(0, -1) }).ok).toBe(false);
    expect(verifyMerkleInclusionProof({ ...proof, hashes: [...proof.hashes, leaves[0]] }).ok).toBe(false);
    expect(verifyMerkleInclusionProof({ ...proof, hashes: [...proof.hashes].reverse() }).ok).toBe(false);
    expect(verifyMerkleInclusionProof({ ...proof, leafIndex: 5 }).ok).toBe(false);
    expect(verifyMerkleInclusionProof({ ...proof, leafHash: leaves[5] }).ok).toBe(false);

    // 3. Rollback & fork detection in consistency proofs
    const cons = generateMerkleConsistencyProof(leaves, 4, 9, "log-sec");
    expect(
      verifyMerkleConsistencyProof({
        ...cons,
        firstTreeSize: 9,
        secondTreeSize: 4,
      }).ok
    ).toBe(false);

    // Same tree size, different root -> equivocation fork
    const forkedLeaves = [...leaves];
    forkedLeaves[2] = hashMerkleLeafBytes(Buffer.from("attacker-rewritten-leaf", "utf8"));
    const forkedRoot9 = computeMerkleRoot(forkedLeaves.slice(0, 9));
    expect(
      verifyMerkleConsistencyProof({
        firstTreeSize: 9,
        secondTreeSize: 9,
        firstRootHash: cons.secondRootHash,
        secondRootHash: forkedRoot9,
        hashes: [],
      }).ok
    ).toBe(false);

    // Mutated historical leaf in newer tree -> consistency proof from old root MUST fail
    const forkedCons = generateMerkleConsistencyProof(forkedLeaves, 4, 9, "log-sec");
    expect(
      verifyMerkleConsistencyProof({
        ...forkedCons,
        firstRootHash: cons.firstRootHash, // original pre-fork root at size 4
      }).ok
    ).toBe(false);
  });

  it("enforces 256-bit nonce privacy commitments and domain-separated Ed25519 STH / Witness signing", () => {
    const c1 = createCheckpointLeafCommitment({
      tenantId: "11111111-1111-4111-8111-111111111111",
      aggregateId: "22222222-2222-4222-8222-222222222222",
      sequence: 1,
      eventDigest: "a".repeat(64),
      hashVersion: "v2",
      checkpointId: "99999999-9999-4999-8999-999999999901",
    });
    const c2 = createCheckpointLeafCommitment({
      tenantId: "11111111-1111-4111-8111-111111111111",
      aggregateId: "22222222-2222-4222-8222-222222222222",
      sequence: 1,
      eventDigest: "a".repeat(64),
      hashVersion: "v2",
      checkpointId: "99999999-9999-4999-8999-999999999901",
    });
    // Distinct 256-bit random nonces yield unlinkable commitments
    expect(c1.opening.nonce).toHaveLength(64);
    expect(c1.opening.nonce).not.toBe(c2.opening.nonce);
    expect(c1.leafHash).not.toBe(c2.leafHash);
    expect(verifyCheckpointLeafOpening(c1.opening, c1.leafHash).ok).toBe(true);
    // Changing tenantId in opening invalidates commitment
    expect(
      verifyCheckpointLeafOpening({ ...c1.opening, tenantId: "other-tenant" }, c1.leafHash).ok
    ).toBe(false);
    // Short nonce rejected
    expect(
      verifyCheckpointLeafOpening({ ...c1.opening, nonce: "abcd" }, c1.leafHash).ok
    ).toBe(false);
    expect(c1.opening.protocol).toBe(CHECKPOINT_LEAF_PROTOCOL_V1);

    // STH & Witness domain separation and <= 4096-byte KMS RAW enforcement
    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const unsignedSth = {
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId: "handrail-log-ap-south-1",
      treeSize: 1,
      rootHash: c1.leafHash,
      issuedAt: "2026-12-28T18:00:00.000Z",
      keyId: "evcp-ed25519-k1",
      signatureAlgorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
    } as const;
    const sthBytes = encodeSignedTreeHeadSigningBytes(unsignedSth);
    expect(sthBytes.byteLength).toBeLessThan(4096);
    expect(sthBytes.toString("utf8").startsWith("handrail.signed-tree-head.v1\n")).toBe(true);

    const sth: SignedTreeHeadV1 = {
      ...unsignedSth,
      signature: cryptoSign(null, sthBytes, kp.privateKey).toString("base64"),
    };
    expect(verifySignedTreeHeadSignature(sth, kp.publicKey)).toEqual({ ok: true });
    expect(verifySignedTreeHeadSignature({ ...sth, treeSize: 2 }, kp.publicKey).ok).toBe(false);

    const unsignedWitness = {
      protocolVersion: WITNESS_RECEIPT_PROTOCOL_V1,
      witnessId: "witness-local-1",
      trustDomain: "local_test_double" as const,
      logId: "handrail-log-ap-south-1",
      treeSize: 1,
      rootHash: c1.leafHash,
      previousTreeSize: 0,
      previousRootHash: null,
      consistencyVerified: true as const,
      witnessedAt: "2026-12-28T18:00:01.000Z",
      keyId: "witness-ed25519-k1",
      signatureAlgorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
    };
    const witnessBytes = encodeWitnessReceiptSigningBytes(unsignedWitness);
    expect(witnessBytes.toString("utf8").startsWith("handrail.witness-receipt.v1\n")).toBe(true);
    const witnessReceipt: WitnessReceiptV1 = {
      ...unsignedWitness,
      signature: cryptoSign(null, witnessBytes, kp.privateKey).toString("base64"),
    };
    expect(verifyWitnessReceiptSignature(witnessReceipt, kp.publicKey)).toEqual({ ok: true });
    // Cross-domain replay: signing bytes of witness cannot validate as STH
    expect(verifySignedTreeHeadSignature({ ...sth, signature: witnessReceipt.signature }, kp.publicKey).ok).toBe(false);
  });
});
