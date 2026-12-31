import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCanonicalAuditValue,
  canonicalizeJson,
  normalizeAuditTimestamp,
} from "@handrail/contracts";
import { DEFAULT_PLANS } from "@handrail/billing-contracts";
import { signEnvelope } from "@handrail/action-contracts";
import {
  FALLBACK_BILLING_PLANS,
  hashAuditEvent,
  hashAuditEventV2,
  openControlPlaneSqlite,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import { verifyOfflineBundle, type ExportedAuditEvent } from "@handrail/verify";
import { WorkersRuntime } from "../../apps/workers/src/runtime.js";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");

interface GoldenVectors {
  protocol_v2: string;
  v2_chain: ExportedAuditEvent[];
  v1_to_v2_upgrade_chain: ExportedAuditEvent[];
  v2_edge_case_event: ExportedAuditEvent;
  canonicalization_edge_cases: Array<{
    name: string;
    input: unknown;
    canonical_json: string;
    sha256: string;
  }>;
  timestamp_normalization_cases: Array<{
    input: string;
    expected_utc_ms: string;
  }>;
}

function loadGoldenVectors(): GoldenVectors {
  return JSON.parse(
    readFileSync(resolve(ROOT, "packages/verify/fixtures/audit-event-v2-vectors.json"), "utf8")
  ) as GoldenVectors;
}

describe("PR-D1 (ADR-015): Audit Event v2 Hashing, Golden Vectors, Export Verification & Key Lifecycle", () => {
  let harness: FullPilotHarness | null = null;
  let extraCleanup: (() => void) | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
    if (extraCleanup) {
      extraCleanup();
      extraCleanup = null;
    }
  });

  it("matches cross-package golden test vectors byte-for-byte in @handrail/proposal-domain", () => {
    const vectors = loadGoldenVectors();

    for (const ev of vectors.v2_chain) {
      const computed = hashAuditEventV2({
        tenantId: ev.tenant_id!,
        aggregateId: ev.aggregate_id,
        eventId: ev.id!,
        sequence: ev.sequence,
        eventType: ev.event_type,
        actorId: ev.actor_id!,
        actorRole: ev.actor_role!,
        payload: ev.payload,
        previousDigest: ev.prev_hash,
        occurredAt: ev.occurred_at,
      });
      expect(computed).toBe(ev.digest);
    }

    const [legacyV1, upgradedV2] = vectors.v1_to_v2_upgrade_chain;
    expect(
      hashAuditEvent(
        legacyV1.sequence,
        legacyV1.event_type,
        legacyV1.payload,
        legacyV1.prev_hash,
        legacyV1.occurred_at
      )
    ).toBe(legacyV1.digest);
    expect(
      hashAuditEventV2({
        tenantId: upgradedV2.tenant_id!,
        aggregateId: upgradedV2.aggregate_id,
        eventId: upgradedV2.id!,
        sequence: upgradedV2.sequence,
        eventType: upgradedV2.event_type,
        actorId: upgradedV2.actor_id!,
        actorRole: upgradedV2.actor_role!,
        payload: upgradedV2.payload,
        previousDigest: upgradedV2.prev_hash,
        occurredAt: upgradedV2.occurred_at,
      })
    ).toBe(upgradedV2.digest);

    // Expanded canonicalization edge cases (Unicode, surrogate pairs, escapes, numbers, empty containers, leap day)
    for (const tc of vectors.canonicalization_edge_cases) {
      expect(canonicalizeJson(tc.input), tc.name).toBe(tc.canonical_json);
      expect(createHash("sha256").update(canonicalizeJson(tc.input), "utf8").digest("hex"), tc.name).toBe(tc.sha256);
    }
    for (const tsCase of vectors.timestamp_normalization_cases) {
      expect(normalizeAuditTimestamp(tsCase.input)).toBe(tsCase.expected_utc_ms);
    }
    const edge = vectors.v2_edge_case_event;
    expect(
      hashAuditEventV2({
        tenantId: edge.tenant_id!,
        aggregateId: edge.aggregate_id,
        eventId: edge.id!,
        sequence: edge.sequence,
        eventType: edge.event_type,
        actorId: edge.actor_id!,
        actorRole: edge.actor_role!,
        payload: edge.payload,
        previousDigest: edge.prev_hash,
        occurredAt: edge.occurred_at,
      })
    ).toBe(edge.digest);
  });

  it("normalizes timestamps to UTC milliseconds and rejects non-canonical payload values before hashing", () => {
    expect(normalizeAuditTimestamp("2026-12-28T21:30:00+05:30")).toBe("2026-12-28T16:00:00.000Z");
    expect(() => normalizeAuditTimestamp("not-a-timestamp")).toThrow(/Invalid audit timestamp/i);

    expect(() => assertCanonicalAuditValue({ a: Number.NaN })).toThrow(/Non-finite/i);
    expect(() => assertCanonicalAuditValue({ a: Number.POSITIVE_INFINITY })).toThrow(/Non-finite/i);
    expect(() => assertCanonicalAuditValue({ a: -0 })).toThrow(/Negative zero/i);
    expect(() => assertCanonicalAuditValue({ arr: [1, undefined, 2] })).toThrow(/Undefined array/i);

    // Valid object with undefined optional property is allowed (omitted deterministically)
    expect(() => assertCanonicalAuditValue({ keep: 1, drop: undefined })).not.toThrow();
  });

  it("writes hash_version='v2' end-to-end, detects privileged metadata tampering in API, exports, workers, and offline verifier", async () => {
    harness = await createFullPilotHarness("pr-d1-v2-tamper");
    const agentHeader = { authorization: `Bearer ${harness.agentToken}` };

    const propRes = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "pr-d1-k1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(propRes.statusCode).toBe(202);
    const { proposal_id } = propRes.json() as { proposal_id: string };
    await harness.edge.pollOnce();

    const auditor = await harness.loginAndCsrf("auditor");

    // 1. Events API returns v2 events and valid chain
    const evRes = await harness.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/events`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(evRes.statusCode).toBe(200);
    const evBody = evRes.json() as {
      events: ExportedAuditEvent[];
      chain_valid: { valid: boolean; brokenAt?: number };
      protocol_summary: { hash_versions: string[]; v2_count: number; legacy_v1_count: number };
    };
    expect(evBody.events.length).toBeGreaterThanOrEqual(2);
    expect(evBody.events.every((e) => e.hash_version === "v2")).toBe(true);
    expect(evBody.chain_valid).toEqual({ valid: true });
    expect(evBody.protocol_summary.hash_versions).toEqual(["v2"]);
    expect(evBody.protocol_summary.legacy_v1_count).toBe(0);

    // evidence_heads records last_hash_version = 'v2'
    const headRow = harness.cpDb
      .prepare(`SELECT last_hash_version FROM evidence_heads WHERE tenant_id = ? AND aggregate_id = ?`)
      .get(harness.tenantAId, proposal_id) as { last_hash_version: string };
    expect(headRow.last_hash_version).toBe("v2");

    // 2. Audit export verifies stored digests, emits integrity headers, and verifies offline
    const jsonlRes = await harness.app.inject({
      method: "GET",
      url: "/v1/audit/exports?format=jsonl",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(jsonlRes.statusCode).toBe(200);
    expect(jsonlRes.headers["x-handrail-chain-verified"]).toBe("true");
    expect(jsonlRes.headers["x-handrail-broken-aggregates"]).toBe("0");
    expect(jsonlRes.headers["x-handrail-evidence-protocols"]).toBe("v2");
    expect(jsonlRes.headers["x-handrail-checkpoint-status"]).toBe("not_anchored");
    expect(jsonlRes.headers["x-handrail-export-sha256"]).toBe(
      createHash("sha256").update(jsonlRes.body, "utf8").digest("hex")
    );

    const exportedEvents = jsonlRes.body
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ExportedAuditEvent);
    const offlineOk = verifyOfflineBundle({ bundle: { events: exportedEvents } });
    expect(offlineOk.ok).toBe(true);
    expect(offlineOk.aggregates.every((a) => a.v2_events > 0 && a.legacy_v1_events === 0)).toBe(true);

    const csvRes = await harness.app.inject({
      method: "GET",
      url: "/v1/audit/exports?format=csv",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body.split("\n")[0]).toContain("tenant_id");
    expect(csvRes.body.split("\n")[0]).toContain("hash_version");

    // 3. Simulate privileged DBA bypassing append-only trigger and tampering ONLY actor_id (a metadata field unbound in v1!)
    const targetEventId = evBody.events[0].id!;
    harness.cpDb.exec("DROP TRIGGER audit_events_no_update;");
    harness.cpDb
      .prepare(`UPDATE audit_events SET actor_id = 'spoofed-insider' WHERE id = ?`)
      .run(targetEventId);

    // Control Plane events API immediately detects metadata tampering
    const tamperedEvRes = await harness.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/events`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(tamperedEvRes.json().chain_valid).toEqual({ valid: false, brokenAt: 1 });

    // Normal audit export MUST fail closed with HTTP 409 on corrupt chain (F-1: never return 200 success for tampered history!)
    const tamperedNormalExport = await harness.app.inject({
      method: "GET",
      url: "/v1/audit/exports?format=jsonl",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(tamperedNormalExport.statusCode).toBe(409);
    expect(tamperedNormalExport.json().error.code).toBe("STATE_CONFLICT");
    expect(tamperedNormalExport.json().error.details.broken_aggregates).toContain(proposal_id);

    // Explicit ?forensic=true returns an unmistakable INVALID_FORENSIC_ONLY JSON envelope
    const tamperedForensicExport = await harness.app.inject({
      method: "GET",
      url: "/v1/audit/exports?forensic=true",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(tamperedForensicExport.statusCode).toBe(200);
    expect(tamperedForensicExport.headers["x-handrail-chain-verified"]).toBe("false");
    expect(tamperedForensicExport.headers["x-handrail-forensic-export"]).toBe("true");
    const forensicBody = tamperedForensicExport.json() as {
      integrity_status: string;
      chain_verified: boolean;
      broken_aggregates: string[];
      events: ExportedAuditEvent[];
    };
    expect(forensicBody.integrity_status).toBe("INVALID_FORENSIC_ONLY");
    expect(forensicBody.chain_verified).toBe(false);
    expect(forensicBody.broken_aggregates).toContain(proposal_id);

    // Offline verifier rejects the exported tampered stream
    const offlineBad = verifyOfflineBundle({ bundle: { events: forensicBody.events } });
    expect(offlineBad.ok).toBe(false);
    const brokenAgg = offlineBad.aggregates.find((a) => a.aggregate_id === proposal_id);
    expect(brokenAgg?.chain_valid).toBe(false);
    expect(brokenAgg?.broken_at_sequence).toBe(1);

    // WorkersRuntime detects metadata tampering too
    const detected: string[] = [];
    const worker = new WorkersRuntime({
      store: harness.store,
      onEvidenceTamper: (aggIds) => detected.push(...aggIds),
    });
    const workerRes = await worker.runEvidenceVerifierOnce();
    expect(workerRes.brokenAggregates).toContain(`${harness.tenantAId}:${proposal_id}`);
    expect(detected).toContain(`${harness.tenantAId}:${proposal_id}`);
  });

  it("supports monotonic v1 -> v2 upgrade across pre-migration rows and rejects v2 -> v1 downgrade", async () => {
    const dir = mkdtempSync(join(tmpdir(), "handrail-pr-d1-upgrade-"));
    const dbPath = join(dir, "cp.sqlite");
    const db = openControlPlaneSqlite(dbPath);
    extraCleanup = () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    };

    // Apply pre-PR-D1 migrations 001..006 first
    for (const mig of [
      "db/sqlite/001_control_plane.sql",
      "db/sqlite/002_backend_scale_and_harness.sql",
      "db/sqlite/003_production_identity_and_lifecycle.sql",
      "db/sqlite/004_billing_metering_and_subscriptions.sql",
      "db/sqlite/005_edge_credentials.sql",
      "db/sqlite/006_durable_notification_envelopes.sql",
    ]) {
      db.exec(readFileSync(resolve(ROOT, mig), "utf8"));
    }

    const orgId = randomUUID();
    const tenantId = randomUUID();
    const aggId = randomUUID();
    const t1 = "2026-12-27T10:00:00.000Z";
    db.prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, 'Legacy Org', 'ap-south-1', 'active', ?)`).run(orgId, t1);
    db.prepare(`INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 90, 'active', ?)`).run(tenantId, orgId, t1);

    // Write seq 1 under pre-migration store (produces legacy v1 event)
    const legacyStore = new SqliteControlPlaneStore(db);
    await legacyStore.appendTenantAuditEvent({
      id: randomUUID(),
      tenant_id: tenantId,
      aggregate_id: aggId,
      event_type: "proposal.created",
      actor_id: "legacy-agent",
      actor_role: "agent",
      payload: { step: 1 },
      occurred_at: t1,
    });

    // Apply PR-D1 migration 008 and reopen store
    db.exec(readFileSync(resolve(ROOT, "db/sqlite/008_evidence_v2_and_key_lifecycle.sql"), "utf8"));
    const v2Store = new SqliteControlPlaneStore(db);

    // Write seq 2 with non-UTC offset timestamp -> normalized to UTC ms and hashed as v2
    await v2Store.appendTenantAuditEvent({
      id: randomUUID(),
      tenant_id: tenantId,
      aggregate_id: aggId,
      event_type: "approval.granted",
      actor_id: "reviewer-1",
      actor_role: "reviewer",
      payload: { step: 2 },
      occurred_at: "2026-12-28T21:30:00+05:30",
    });

    const events = await v2Store.getAuditEvents(tenantId, aggId);
    expect(events).toHaveLength(2);
    expect(events[0].hash_version).toBe("v1");
    expect(events[1].hash_version).toBe("v2");
    expect(events[1].occurred_at).toBe("2026-12-28T16:00:00.000Z");

    const verified = verifyOfflineBundle({ bundle: { events } });
    expect(verified.ok).toBe(true);
    expect(verified.aggregates[0].hash_versions).toEqual(["v1", "v2"]);
    expect(verified.aggregates[0].legacy_v1_events).toBe(1);
    expect(verified.aggregates[0].v2_events).toBe(1);
    expect(verified.limitations.join(" ")).toMatch(/legacy v1/i);

    // DB-level no-downgrade trigger refuses raw SQL INSERT of hash_version='v1' after a v2 event (F-4)
    expect(() =>
      db
        .prepare(
          `INSERT INTO audit_events (
            id, tenant_id, aggregate_id, sequence, hash_version, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
          ) VALUES (?, ?, ?, 3, 'v1', 'forged.downgrade', 'attacker', 'org_owner', '{}', ?, 'deadbeef', '2026-12-28T16:01:00.000Z')`
        )
        .run(randomUUID(), tenantId, aggId, events[1].digest)
    ).toThrow(/downgrade from v2 to v1 is forbidden/i);

    // Forging a v1 event after v2 (downgrade attack) MUST also fail offline verification
    const downgradedSeq3Digest = hashAuditEvent(3, "forged.downgrade", { evil: true }, events[1].digest, "2026-12-28T16:01:00.000Z");
    const downgraded: ExportedAuditEvent[] = [
      ...events,
      {
        id: randomUUID(),
        tenant_id: tenantId,
        aggregate_id: aggId,
        sequence: 3,
        hash_version: "v1",
        event_type: "forged.downgrade",
        actor_id: "attacker",
        actor_role: "org_owner",
        payload: { evil: true },
        prev_hash: events[1].digest,
        digest: downgradedSeq3Digest,
        occurred_at: "2026-12-28T16:01:00.000Z",
      },
    ];
    const downgradeRes = verifyOfflineBundle({ bundle: { events: downgraded } });
    expect(downgradeRes.ok).toBe(false);
    expect(downgradeRes.aggregates[0].broken_at_sequence).toBe(3);
    expect(downgradeRes.aggregates[0].failure_reason).toMatch(/downgrade/i);
  });

  it("enforces signing_keys purpose separation, not_before, and revocation in Control Plane dispatch and edgeGetKeys", async () => {
    harness = await createFullPilotHarness("pr-d1-key-lifecycle");
    const agentHeader = { authorization: `Bearer ${harness.agentToken}` };

    const checkpointKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    await harness.store.upsertSigningKey({
      kid: "evcp-ed25519-k1",
      public_key_pem: checkpointKp.publicKey,
      purpose: "evidence_checkpoint",
      status: "active",
      not_before: "2026-12-01T00:00:00.000Z",
      not_after: "2027-12-01T00:00:00.000Z",
      created_at: harness.clock.nowIso(),
    });

    // Evidence checkpoint keys must never be exposed on /edge/v1/keys
    const edgeKeys = await harness.service.edgeGetKeys();
    expect(edgeKeys[harness.keys.kid]).toBeDefined();
    expect(edgeKeys["evcp-ed25519-k1"]).toBeUndefined();

    // Auditor public key-history endpoint (GET /v1/evidence/keys, F-3) exposes all historical keys & purposes; reviewer gets 403
    const auditorSession = await harness.loginAndCsrf("auditor");
    const reviewerPre = await harness.loginAndCsrf("reviewer");
    const revKeysRes = await harness.app.inject({
      method: "GET",
      url: "/v1/evidence/keys",
      headers: { cookie: reviewerPre.cookieHeader },
    });
    expect(revKeysRes.statusCode).toBe(403);

    const audKeysRes = await harness.app.inject({
      method: "GET",
      url: "/v1/evidence/keys",
      headers: { cookie: auditorSession.cookieHeader },
    });
    expect(audKeysRes.statusCode).toBe(200);
    const audKeysBody = audKeysRes.json() as {
      keys: Array<{ kid: string; purpose: string; status: string }>;
      limitations: string[];
    };
    const approvalKid = harness.keys.kid;
    expect(audKeysBody.keys.some((k) => k.kid === "evcp-ed25519-k1" && k.purpose === "evidence_checkpoint")).toBe(true);
    expect(audKeysBody.keys.some((k) => k.kid === approvalKid && k.purpose === "approval")).toBe(true);
    expect(audKeysBody.limitations.join(" ")).toMatch(/out-of-band/i);

    // Reconciled shadow_pilot_v1 retention (F-5): must cover >= 90 days (30-day pilot + review/export window)
    expect(DEFAULT_PLANS.shadow_pilot_v1.evidence_retention_days).toBeGreaterThanOrEqual(90);
    expect(FALLBACK_BILLING_PLANS.shadow_pilot_v1.evidence_retention_days).toBeGreaterThanOrEqual(90);
    const seededPlanRow = harness.cpDb
      .prepare(`SELECT evidence_retention_days FROM billing_plans WHERE plan_code = 'shadow_pilot_v1'`)
      .get() as { evidence_retention_days: number };
    expect(seededPlanRow.evidence_retention_days).toBeGreaterThanOrEqual(90);

    // Create and approve a proposal
    const createRes = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "pr-d1-key-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "live",
      },
    });
    const { proposal_id } = createRes.json() as { proposal_id: string };
    await harness.edge.pollOnce();

    const reviewer = await harness.loginAndCsrf("reviewer");
    const detail = (
      await harness.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: reviewer.cookieHeader },
      })
    ).json();

    const approveRes = await harness.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: {
        preview_digest: detail.proposal.preview_digest,
        policy_version: detail.proposal.policy_version,
      },
    });
    expect(approveRes.statusCode).toBe(200);

    // 1. Replace stored approval artifact signature with one signed by the evidence_checkpoint key -> MUST reject wrong purpose
    const storedApproval = await harness.store.getLatestApproval(harness.tenantAId, proposal_id);
    expect(storedApproval?.artifact_json).toBeTruthy();
    const { signature: _origSig, ...unsignedArt } = storedApproval!.artifact_json as Record<string, unknown>;
    void _origSig;
    const wrongUnsigned = { ...unsignedArt, kid: "evcp-ed25519-k1" };
    const wrongPurposeArtifact = {
      ...wrongUnsigned,
      signature: signEnvelope(wrongUnsigned, checkpointKp.privateKey),
    };
    harness.cpDb
      .prepare(`UPDATE approval_decisions SET artifact_json = ? WHERE id = ?`)
      .run(JSON.stringify(wrongPurposeArtifact), storedApproval!.id);

    const wrongPurposeApply = await harness.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: agentHeader,
    });
    expect(wrongPurposeApply.statusCode).toBe(403);
    expect(wrongPurposeApply.json().error.message).toMatch(/wrong purpose/i);

    // Restore original approval artifact, then set signing key not_before in the future -> MUST reject
    harness.cpDb
      .prepare(`UPDATE approval_decisions SET artifact_json = ? WHERE id = ?`)
      .run(JSON.stringify(storedApproval!.artifact_json), storedApproval!.id);
    harness.cpDb
      .prepare(`UPDATE signing_keys SET not_before = '2026-12-30T00:00:00.000Z' WHERE kid = ?`)
      .run(harness.keys.kid);

    const notBeforeApply = await harness.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: agentHeader,
    });
    expect(notBeforeApply.statusCode).toBe(403);
    expect(notBeforeApply.json().error.message).toMatch(/not_before/i);

    // Clear not_before, then revoke signing key via store.revokeSigningKey -> MUST reject dispatch AND hide from edgeGetKeys
    harness.cpDb.prepare(`UPDATE signing_keys SET not_before = NULL WHERE kid = ?`).run(harness.keys.kid);
    const revoked = await harness.store.revokeSigningKey!({
      kid: harness.keys.kid,
      revokedAt: harness.clock.nowIso(),
      compromisedAt: harness.clock.nowIso(),
      reason: "Emergency key compromise drill",
    });
    expect(revoked).toBe(true);
    expect((await harness.service.edgeGetKeys())[harness.keys.kid]).toBeUndefined();

    const revokedApply = await harness.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: agentHeader,
    });
    expect(revokedApply.statusCode).toBe(403);
    expect(revokedApply.json().error.message).toMatch(/not active/i);

    // Revoked key remains visible in GET /v1/evidence/keys for historical forensic verification (F-3)
    const postRevokeKeys = (
      await harness.app.inject({
        method: "GET",
        url: "/v1/evidence/keys",
        headers: { cookie: auditorSession.cookieHeader },
      })
    ).json() as { keys: Array<{ kid: string; status: string; compromised_at: string | null }> };
    const revokedEntry = postRevokeKeys.keys.find((k) => k.kid === approvalKid);
    expect(revokedEntry?.status).toBe("revoked");
    expect(revokedEntry?.compromised_at).toBeTruthy();
  });
});
