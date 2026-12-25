import { describe, expect, it } from "vitest";
import type { ActionEvent } from "@handrail/contracts";
import {
  buildEventChain,
  computeDigest,
  createCheckpoint,
  verifyCheckpoint,
  verifyEventChain,
} from "../src/index.js";

function sampleEvents(): ActionEvent[] {
  const raw: ActionEvent[] = [
    {
      organizationId: "00000000-0000-0000-0000-000000000001",
      actionId: "00000000-0000-0000-0000-000000000002",
      seq: 1,
      eventType: "action.proposed",
      payload: { nested: { b: 2, a: 1 } },
      createdAt: "2026-12-25T00:00:00.000Z",
    },
    {
      organizationId: "00000000-0000-0000-0000-000000000001",
      actionId: "00000000-0000-0000-0000-000000000002",
      seq: 2,
      eventType: "action.approved",
      payload: { reviewer: "rev-1" },
      createdAt: "2026-12-25T00:01:00.000Z",
    },
  ];
  const chain = buildEventChain(raw);
  return raw.map((ev, idx) => ({
    ...ev,
    prevDigest: chain[idx].prevDigest ?? undefined,
    eventDigest: chain[idx].eventDigest,
  }));
}

describe("@handrail/evidence", () => {
  it("computes deterministic digests across nested object key orders", () => {
    expect(computeDigest({ a: 1, b: { y: 2, x: 3 } })).toBe(
      computeDigest({ b: { x: 3, y: 2 }, a: 1 })
    );
    expect(computeDigest({ b: { x: 3, y: 2 }, a: 1 })).not.toBe(
      computeDigest({ b: { x: 99, y: 2 }, a: 1 })
    );
  });

  it("detects chain tampering and missing digests", () => {
    const events = sampleEvents();
    expect(verifyEventChain(events)).toEqual({ valid: true });

    const tamperedPayload = events.map((ev, i) =>
      i === 0 ? { ...ev, payload: { nested: { b: 999, a: 1 } } } : ev
    );
    expect(verifyEventChain(tamperedPayload)).toEqual({ valid: false, brokenAt: 1 });

    const missingDigest = events.map((ev, i) => (i === 1 ? { ...ev, eventDigest: undefined } : ev));
    expect(verifyEventChain(missingDigest)).toEqual({ valid: false, brokenAt: 2 });
  });

  it("verifies checkpoint HMAC signatures and detects forged or modified anchors", () => {
    const secret = "operator-checkpoint-secret";
    const events = sampleEvents();
    const chain = buildEventChain(events);
    const checkpoint = createCheckpoint(chain, 2, secret, "s3://audit/cp-2.json");
    expect(checkpoint).not.toBeNull();
    if (!checkpoint) return;

    expect(verifyCheckpoint(chain, checkpoint, secret)).toEqual({ status: "verified" });
    expect(verifyCheckpoint(chain, checkpoint, "wrong-secret").status).toBe("invalid_signature");

    const forged = { ...checkpoint, hmac: "0".repeat(64) };
    expect(verifyCheckpoint(chain, forged, secret).status).toBe("invalid_signature");

    const truncatedChain = chain.slice(0, 1);
    expect(verifyCheckpoint(truncatedChain, checkpoint, secret).status).toBe("missing_anchor");

    const cpAt1 = createCheckpoint(chain, 1, secret, "s3://audit/cp-1.json")!;
    expect(verifyCheckpoint(chain, cpAt1, secret).status).toBe("unverified_tail");
  });
});
