import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ActionEvent } from "@handrail/contracts";
import {
  buildEventChain,
  computeAuditEventDigestV2,
  computeDigest,
  createCheckpoint,
  verifyCheckpoint,
  verifyEventChain,
  verifyEventChainDetailed,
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

  it("matches cross-package golden test vectors for handrail.audit-event.v2 and rejects per-field tampering or downgrade", () => {
    const vectors = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../verify/fixtures/audit-event-v2-vectors.json"), "utf8")
    ) as {
      v2_chain: Array<{
        id: string;
        tenant_id: string;
        aggregate_id: string;
        sequence: number;
        hash_version: "v1" | "v2";
        event_type: string;
        actor_id: string;
        actor_role: string;
        payload: Record<string, unknown>;
        prev_hash: string | null;
        digest: string;
        occurred_at: string;
      }>;
      v1_to_v2_upgrade_chain: Array<{
        id: string;
        tenant_id: string;
        aggregate_id: string;
        sequence: number;
        hash_version: "v1" | "v2";
        event_type: string;
        actor_id: string;
        actor_role: string;
        payload: Record<string, unknown>;
        prev_hash: string | null;
        digest: string;
        occurred_at: string;
      }>;
    };

    const toActionEvents = (rows: typeof vectors.v2_chain): ActionEvent[] =>
      rows.map((r) => ({
        organizationId: r.tenant_id,
        actionId: r.aggregate_id,
        eventId: r.id,
        actorId: r.actor_id,
        actorRole: r.actor_role,
        hashVersion: r.hash_version,
        seq: r.sequence,
        eventType: r.event_type,
        payload: r.payload,
        prevDigest: r.prev_hash,
        eventDigest: r.digest,
        createdAt: r.occurred_at,
      }));

    const v2ActionEvents = toActionEvents(vectors.v2_chain);
    expect(computeAuditEventDigestV2({
      tenantId: vectors.v2_chain[0].tenant_id,
      aggregateId: vectors.v2_chain[0].aggregate_id,
      eventId: vectors.v2_chain[0].id,
      sequence: vectors.v2_chain[0].sequence,
      eventType: vectors.v2_chain[0].event_type,
      actorId: vectors.v2_chain[0].actor_id,
      actorRole: vectors.v2_chain[0].actor_role,
      payload: vectors.v2_chain[0].payload,
      previousDigest: vectors.v2_chain[0].prev_hash,
      occurredAt: vectors.v2_chain[0].occurred_at,
    })).toBe(vectors.v2_chain[0].digest);

    const rebuilt = buildEventChain(v2ActionEvents);
    expect(rebuilt.map((l) => l.eventDigest)).toEqual(vectors.v2_chain.map((v) => v.digest));

    const v2Detailed = verifyEventChainDetailed(v2ActionEvents);
    expect(v2Detailed.valid).toBe(true);
    expect(v2Detailed.v2Count).toBe(2);
    expect(v2Detailed.legacyV1Count).toBe(0);

    // Every security-relevant field mutation must break v2 verification
    const mutations: Array<[string, Partial<ActionEvent>]> = [
      ["tenantId", { organizationId: "99999999-9999-4999-8999-999999999999" }],
      ["aggregateId", { actionId: "99999999-9999-4999-8999-999999999998" }],
      ["eventId", { eventId: "tampered-event-id" }],
      ["actorId", { actorId: "spoofed-actor" }],
      ["actorRole", { actorRole: "org_owner" }],
      ["eventType", { eventType: "proposal.forged" }],
      ["payload", { payload: { forged: true } }],
      ["createdAt", { createdAt: "2026-12-28T16:00:00.124Z" }],
    ];
    for (const [label, patch] of mutations) {
      const mutated = v2ActionEvents.map((ev, idx) => (idx === 0 ? { ...ev, ...patch } : ev));
      const res = verifyEventChainDetailed(mutated);
      expect(res.valid, `Mutation of ${label} must fail v2 verification`).toBe(false);
    }

    // Monotonic v1 -> v2 upgrade passes
    const upgradeEvents = toActionEvents(vectors.v1_to_v2_upgrade_chain);
    const upgradeRes = verifyEventChainDetailed(upgradeEvents);
    expect(upgradeRes.valid).toBe(true);
    expect(upgradeRes.hashVersions).toEqual(["v1", "v2"]);
    expect(upgradeRes.legacyV1Count).toBe(1);
    expect(upgradeRes.v2Count).toBe(1);

    // v2 -> v1 downgrade is rejected
    const downgradeEvents: ActionEvent[] = [
      v2ActionEvents[0],
      { ...v2ActionEvents[1], hashVersion: "v1" },
    ];
    const downgradeRes = verifyEventChainDetailed(downgradeEvents);
    expect(downgradeRes.valid).toBe(false);
    expect(downgradeRes.brokenAt).toBe(2);
    expect(downgradeRes.reason).toMatch(/downgrade/i);
  });

  it("matches expanded canonicalization edge-case vectors (Unicode, escapes, primitives, numbers, empty containers, leap day)", () => {
    const vectors = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../verify/fixtures/audit-event-v2-vectors.json"), "utf8")
    ) as {
      v2_edge_case_event: {
        id: string;
        tenant_id: string;
        aggregate_id: string;
        sequence: number;
        hash_version: "v2";
        event_type: string;
        actor_id: string;
        actor_role: string;
        payload: Record<string, unknown>;
        prev_hash: null;
        occurred_at: string;
        digest: string;
      };
      canonicalization_edge_cases: Array<{
        name: string;
        input: unknown;
        canonical_json: string;
        sha256: string;
      }>;
    };

    for (const tc of vectors.canonicalization_edge_cases) {
      expect(computeDigest(tc.input), tc.name).toBe(tc.sha256);
    }

    const ev = vectors.v2_edge_case_event;
    expect(
      computeAuditEventDigestV2({
        tenantId: ev.tenant_id,
        aggregateId: ev.aggregate_id,
        eventId: ev.id,
        sequence: ev.sequence,
        eventType: ev.event_type,
        actorId: ev.actor_id,
        actorRole: ev.actor_role,
        payload: { ...ev.payload, omitted_undefined: undefined },
        previousDigest: ev.prev_hash,
        occurredAt: ev.occurred_at,
      })
    ).toBe(ev.digest);
  });
});
