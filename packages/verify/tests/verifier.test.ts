import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createHmac, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import {
  canonicalizeJsonOffline,
  computeAuditEventDigestV2Offline,
  computeCheckpointLeafHashOffline,
  sha256Offline,
  verifyCheckpointLeafOpeningOffline,
  verifyMerkleConsistencyProofOffline,
  verifyMerkleInclusionProofOffline,
  verifyOfflineBundle,
  verifySignedEnvelopeWithKeyHistory,
  verifySignedProbeReceipt,
  verifySignedTreeHeadOffline,
  verifyWitnessReceiptOffline,
  type ExportedAuditEvent,
  type OfflineCheckpointLeafOpeningV1,
  type OfflineMerkleConsistencyProofV1,
  type OfflineMerkleInclusionProofV1,
  type OfflineSignedTreeHeadV1,
  type OfflineWitnessReceiptV1,
} from "../src/index.js";

function makeChain(aggId: string, count: number): ExportedAuditEvent[] {
  const events: ExportedAuditEvent[] = [];
  let prev: string | null = null;
  for (let seq = 1; seq <= count; seq += 1) {
    const occurred_at = `2026-12-26T10:00:0${seq}.000Z`;
    const payload = { step: seq };
    const digest = sha256Offline({
      seq,
      eventType: `event.${seq}`,
      payload,
      prevDigest: prev,
      createdAt: occurred_at,
    });
    events.push({
      aggregate_id: aggId,
      sequence: seq,
      event_type: `event.${seq}`,
      payload,
      prev_hash: prev,
      digest,
      occurred_at,
    });
    prev = digest;
  }
  return events;
}

describe("@handrail/verify offline verifier (ADR-012)", () => {
  it("verifies intact hash chains, rotated Ed25519 keys, proposal/approval/receipt linkage, and reports unanchored tails honestly", () => {
    const events = makeChain("agg-1", 4);
    const secret = randomBytes(16).toString("hex");
    // Anchor at sequence 2 -> events 3 and 4 are an unanchored tail
    const cpDigest = events[1].digest;
    const cpHmac = createHmac("sha256", secret).update(`2:${cpDigest}`, "utf8").digest("hex");

    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const unsignedApproval = {
      proposal_id: "prop-1",
      proposal_digest: "req-digest-1",
      approved_at: "2026-12-26T10:00:02.000Z",
      kid: "kid-grace-1",
    };
    const sig = cryptoSign(null, Buffer.from(canonicalizeJsonOffline(unsignedApproval), "utf8"), kp.privateKey).toString(
      "base64url"
    );

    const res = verifyOfflineBundle({
      bundle: {
        events,
        signed_envelopes: [{ label: "approval-1", envelope: { ...unsignedApproval, signature: sig } }],
        linkage: [
          {
            proposal_id: "prop-1",
            request_digest: "req-digest-1",
            approval_artifact: { ...unsignedApproval, signature: sig },
            target_receipt: { proposalId: "prop-1", requestDigest: "req-digest-1", effectDigest: "eff-1" },
          },
        ],
      },
      keys: [{ kid: "kid-grace-1", public_key_pem: kp.publicKey, status: "grace", not_after: "2026-12-27T00:00:00.000Z" }],
      checkpoints: [{ aggregate_id: "agg-1", lastSeq: 2, lastEventDigest: cpDigest, hmac: cpHmac }],
      checkpointHmacSecret: secret,
    });

    expect(res.ok).toBe(true);
    expect(res.aggregates[0].checkpoint_status).toBe("unverified_tail");
    expect(res.aggregates[0].anchored_events).toBe(2);
    expect(res.aggregates[0].unanchored_tail_events).toBe(2);
    expect(res.limitations.join(" ")).toMatch(/unanchored tail/i);
  });

  it("fails closed on tampered event payload, sequence gap, or forged signature", () => {
    const events = makeChain("agg-tamper", 3);
    events[1].payload = { step: 999 };
    const tampered = verifyOfflineBundle({ bundle: { events } });
    expect(tampered.ok).toBe(false);
    expect(tampered.aggregates[0].broken_at_sequence).toBe(2);

    const gapEvents = makeChain("agg-gap", 3).filter((e) => e.sequence !== 2);
    const gapRes = verifyOfflineBundle({ bundle: { events: gapEvents } });
    expect(gapRes.ok).toBe(false);
    expect(gapRes.aggregates[0].sequence_contiguous).toBe(false);
  });

  it("verifies signed black-box probe receipts and rejects tampered probe output", () => {
    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const core = { schema_version: 1, probe_id: "p1", passed: true, checks: [] };
    const unsigned = {
      ...core,
      receipt_digest: sha256Offline(core),
      kid: "probe-k1",
      public_key_pem: kp.publicKey,
    };
    const signature = cryptoSign(null, Buffer.from(canonicalizeJsonOffline(unsigned), "utf8"), kp.privateKey).toString(
      "base64url"
    );
    const receipt = { ...unsigned, signature };

    expect(verifySignedProbeReceipt(receipt).ok).toBe(true);
    expect(verifySignedProbeReceipt({ ...receipt, passed: false }).ok).toBe(false);
  });

  it("verifies cross-package v2 golden vectors, catches per-field metadata tampering, cross-tenant splicing, and v2->v1 downgrade", () => {
    const vectors = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../fixtures/audit-event-v2-vectors.json"), "utf8")
    ) as {
      v2_chain: ExportedAuditEvent[];
      v1_to_v2_upgrade_chain: ExportedAuditEvent[];
    };

    expect(
      computeAuditEventDigestV2Offline({
        tenantId: vectors.v2_chain[0].tenant_id!,
        aggregateId: vectors.v2_chain[0].aggregate_id,
        eventId: vectors.v2_chain[0].id!,
        sequence: vectors.v2_chain[0].sequence,
        eventType: vectors.v2_chain[0].event_type,
        actorId: vectors.v2_chain[0].actor_id!,
        actorRole: vectors.v2_chain[0].actor_role!,
        payload: vectors.v2_chain[0].payload,
        previousDigest: vectors.v2_chain[0].prev_hash,
        occurredAt: vectors.v2_chain[0].occurred_at,
      })
    ).toBe(vectors.v2_chain[0].digest);

    const v2Ok = verifyOfflineBundle({ bundle: { events: vectors.v2_chain } });
    expect(v2Ok.ok).toBe(true);
    expect(v2Ok.aggregates[0].hash_versions).toEqual(["v2"]);
    expect(v2Ok.aggregates[0].v2_events).toBe(2);
    expect(v2Ok.aggregates[0].legacy_v1_events).toBe(0);

    // Every single field in v2 is cryptographically bound
    const fieldMutations: Array<[string, Partial<ExportedAuditEvent>]> = [
      ["id", { id: "00000000-0000-4000-8000-000000000000" }],
      ["tenant_id", { tenant_id: "99999999-9999-4999-8999-999999999999" }],
      ["aggregate_id", { aggregate_id: "88888888-8888-4888-8888-888888888888" }],
      ["actor_id", { actor_id: "evil-actor" }],
      ["actor_role", { actor_role: "org_owner" }],
      ["event_type", { event_type: "proposal.tampered" }],
      ["payload", { payload: { forged: 1 } }],
      ["occurred_at", { occurred_at: "2026-12-28T16:00:00.124Z" }],
      ["missing actor_id", { actor_id: undefined }],
    ];
    for (const [label, patch] of fieldMutations) {
      const tampered = vectors.v2_chain.map((e, i) => (i === 0 ? { ...e, ...patch } : e));
      const res = verifyOfflineBundle({ bundle: { events: tampered } });
      expect(res.ok, `Tampering ${label} must fail verification`).toBe(false);
    }

    // Cross-tenant bundle proposal mismatch is rejected
    const wrongTenantProposal = verifyOfflineBundle({
      bundle: {
        proposal: { id: vectors.v2_chain[0].aggregate_id, tenant_id: "99999999-9999-4999-8999-999999999999" },
        events: vectors.v2_chain,
      },
    });
    expect(wrongTenantProposal.ok).toBe(false);
    expect(wrongTenantProposal.aggregates[0].failure_reason).toMatch(/cross-tenant/i);

    // Monotonic v1 -> v2 upgrade passes with legacy_v1 disclosure
    const upgradeRes = verifyOfflineBundle({ bundle: { events: vectors.v1_to_v2_upgrade_chain } });
    expect(upgradeRes.ok).toBe(true);
    expect(upgradeRes.aggregates[0].hash_versions).toEqual(["v1", "v2"]);
    expect(upgradeRes.aggregates[0].legacy_v1_events).toBe(1);
    expect(upgradeRes.aggregates[0].v2_events).toBe(1);
    expect(upgradeRes.limitations.join(" ")).toMatch(/legacy v1/i);

    // v2 -> v1 downgrade fails
    const downgradeEvents: ExportedAuditEvent[] = [
      vectors.v2_chain[0],
      {
        ...vectors.v2_chain[1],
        hash_version: "v1",
        digest: sha256Offline({
          seq: 2,
          eventType: vectors.v2_chain[1].event_type,
          payload: vectors.v2_chain[1].payload,
          prevDigest: vectors.v2_chain[0].digest,
          createdAt: vectors.v2_chain[1].occurred_at,
        }),
      },
    ];
    const downgradeRes = verifyOfflineBundle({ bundle: { events: downgradeEvents } });
    expect(downgradeRes.ok).toBe(false);
    expect(downgradeRes.aggregates[0].failure_reason).toMatch(/downgrade/i);
  });

  it("enforces key purpose separation, not_before bounds, and revoked/compromised_at semantics (ADR-015)", () => {
    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const unsigned = {
      proposal_id: "prop-1",
      proposal_digest: "req-1",
      approved_at: "2026-12-28T12:00:00.000Z",
      kid: "k-life-1",
    };
    const sig = cryptoSign(null, Buffer.from(canonicalizeJsonOffline(unsigned), "utf8"), kp.privateKey).toString(
      "base64url"
    );
    const signed = { ...unsigned, signature: sig };

    // Wrong key purpose rejected
    const wrongPurpose = verifySignedEnvelopeWithKeyHistory(
      signed,
      [{ kid: "k-life-1", public_key_pem: kp.publicKey, purpose: "evidence_checkpoint", status: "active" }],
      { expectedPurpose: "approval" }
    );
    expect(wrongPurpose.ok).toBe(false);
    expect(wrongPurpose.reason).toMatch(/purpose/i);

    // Before not_before rejected
    const tooEarly = verifySignedEnvelopeWithKeyHistory(signed, [
      {
        kid: "k-life-1",
        public_key_pem: kp.publicKey,
        purpose: "approval",
        status: "active",
        not_before: "2026-12-28T13:00:00.000Z",
      },
    ]);
    expect(tooEarly.ok).toBe(false);
    expect(tooEarly.reason).toMatch(/not_before/i);

    // Revoked key fails closed by default even with compromised_at after signing time
    const revokedKey = {
      kid: "k-life-1",
      public_key_pem: kp.publicKey,
      purpose: "approval" as const,
      status: "revoked" as const,
      revoked_at: "2026-12-28T15:00:00.000Z",
      compromised_at: "2026-12-28T14:00:00.000Z",
    };
    expect(verifySignedEnvelopeWithKeyHistory(signed, [revokedKey]).ok).toBe(false);

    // Explicit pre-compromise historical check succeeds with warning ONLY when signed strictly before compromised_at
    const preComp = verifySignedEnvelopeWithKeyHistory(signed, [revokedKey], {
      expectedPurpose: "approval",
      allowPreCompromiseHistorical: true,
    });
    expect(preComp.ok).toBe(true);
    expect(preComp.warning).toMatch(/KEY_REVOKED_POST_SIGNING/);

    // Post-compromise signature MUST still fail even with allowPreCompromiseHistorical
    const postComp = verifySignedEnvelopeWithKeyHistory(
      signed,
      [{ ...revokedKey, compromised_at: "2026-12-28T11:00:00.000Z" }],
      { expectedPurpose: "approval", allowPreCompromiseHistorical: true }
    );
    expect(postComp.ok).toBe(false);
    expect(postComp.reason).toMatch(/compromise/i);
  });

  it("matches all expanded canonicalization edge-case vectors byte-for-byte in zero-dep offline verifier", () => {
    const vectors = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../fixtures/audit-event-v2-vectors.json"), "utf8")
    ) as {
      v2_edge_case_event: ExportedAuditEvent;
      v2_edge_case_canonical_preimage: string;
      canonicalization_edge_cases: Array<{
        name: string;
        input: unknown;
        canonical_json: string;
        sha256: string;
      }>;
    };

    for (const tc of vectors.canonicalization_edge_cases) {
      expect(canonicalizeJsonOffline(tc.input), `${tc.name} canonical JSON`).toBe(tc.canonical_json);
      expect(sha256Offline(tc.input), `${tc.name} sha256`).toBe(tc.sha256);
    }

    const verified = verifyOfflineBundle({ bundle: { events: [vectors.v2_edge_case_event] } });
    expect(verified.ok).toBe(true);
    expect(verified.aggregates[0].v2_events).toBe(1);
    expect(verified.aggregates[0].last_digest).toBe(vectors.v2_edge_case_event.digest);
  });

  it("verifies RFC 9162 inclusion/consistency proofs, privacy leaf openings, Ed25519 STHs, and Witness receipts offline using public keys only", () => {
    const merkleVec = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../fixtures/merkle-rfc9162-vectors.json"), "utf8")
    ) as {
      inclusion_proofs: OfflineMerkleInclusionProofV1[];
      consistency_proofs: OfflineMerkleConsistencyProofV1[];
      privacy_leaf_commitment: { opening: OfflineCheckpointLeafOpeningV1; leaf_hash: string };
    };

    for (const p of merkleVec.inclusion_proofs) {
      expect(verifyMerkleInclusionProofOffline(p)).toEqual({ ok: true });
    }
    for (const p of merkleVec.consistency_proofs) {
      expect(verifyMerkleConsistencyProofOffline(p)).toEqual({ ok: true });
    }
    expect(computeCheckpointLeafHashOffline(merkleVec.privacy_leaf_commitment.opening)).toBe(
      merkleVec.privacy_leaf_commitment.leaf_hash
    );
    expect(
      verifyCheckpointLeafOpeningOffline(
        merkleVec.privacy_leaf_commitment.opening,
        merkleVec.privacy_leaf_commitment.leaf_hash
      )
    ).toEqual({ ok: true });

    const cpKey = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const witnessKey = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const unsignedSth = {
      protocolVersion: "handrail.signed-tree-head.v1" as const,
      logId: "handrail-log-v1",
      treeSize: 8,
      rootHash: merkleVec.inclusion_proofs[merkleVec.inclusion_proofs.length - 1].rootHash,
      issuedAt: "2026-12-28T18:00:00.000Z",
      keyId: "evcp-k1",
      signatureAlgorithm: "ED25519_SHA_512" as const,
    };
    const sthMsg = Buffer.from(`handrail.signed-tree-head.v1\n${canonicalizeJsonOffline(unsignedSth)}`, "utf8");
    const sth: OfflineSignedTreeHeadV1 = {
      ...unsignedSth,
      signature: cryptoSign(null, sthMsg, cpKey.privateKey).toString("base64"),
    };

    // Valid evidence_checkpoint key verifies
    expect(
      verifySignedTreeHeadOffline(sth, [
        { kid: "evcp-k1", public_key_pem: cpKey.publicKey, purpose: "evidence_checkpoint", status: "active" },
      ])
    ).toEqual({ ok: true });

    // Approval key CANNOT verify a checkpoint STH
    expect(
      verifySignedTreeHeadOffline(sth, [
        { kid: "evcp-k1", public_key_pem: cpKey.publicKey, purpose: "approval", status: "active" },
      ]).ok
    ).toBe(false);

    // Witness receipt verified offline with public key only
    const unsignedWitness = {
      protocolVersion: "handrail.witness-receipt.v1" as const,
      witnessId: "witness-ext-1",
      trustDomain: "independent_external" as const,
      logId: "handrail-log-v1",
      treeSize: 8,
      rootHash: unsignedSth.rootHash,
      previousTreeSize: 5,
      previousRootHash: merkleVec.consistency_proofs[5].firstRootHash,
      consistencyVerified: true as const,
      witnessedAt: "2026-12-28T18:00:02.000Z",
      keyId: "wit-k1",
      signatureAlgorithm: "ED25519_SHA_512" as const,
    };
    const witnessMsg = Buffer.from(`handrail.witness-receipt.v1\n${canonicalizeJsonOffline(unsignedWitness)}`, "utf8");
    const receipt: OfflineWitnessReceiptV1 = {
      ...unsignedWitness,
      signature: cryptoSign(null, witnessMsg, witnessKey.privateKey).toString("base64"),
    };
    expect(
      verifyWitnessReceiptOffline(receipt, [
        { kid: "wit-k1", public_key_pem: witnessKey.publicKey, status: "active" },
      ])
    ).toEqual({ ok: true });
    expect(
      verifyWitnessReceiptOffline({ ...receipt, treeSize: 9 }, [
        { kid: "wit-k1", public_key_pem: witnessKey.publicKey, status: "active" },
      ]).ok
    ).toBe(false);
  });
});
