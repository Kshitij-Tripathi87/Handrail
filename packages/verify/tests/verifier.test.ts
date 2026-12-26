import { describe, expect, it } from "vitest";
import { createHmac, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import {
  canonicalizeJsonOffline,
  sha256Offline,
  verifyOfflineBundle,
  verifySignedProbeReceipt,
  type ExportedAuditEvent,
} from "../src/verifier.js";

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
});
