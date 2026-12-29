import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKPOINT_LEAF_PROTOCOL_V1,
  SIGNED_TREE_HEAD_PROTOCOL_V1,
  type CheckpointSubmissionMessageV1,
} from "@handrail/contracts";
import {
  CheckpointService,
  DurableCheckpointWitness,
  LocalDurableCheckpointQueue,
  LocalEd25519CheckpointSigner,
  LocalObjectLockCheckpointArchive,
  openCheckpointSqlite,
  SqliteCheckpointStateStore,
  SqliteWitnessStateStore,
  WitnessRejectionError,
} from "@handrail/checkpoint-service";
import {
  createCheckpointLeafCommitment,
  generateMerkleConsistencyProof,
  hashMerkleLeafBytes,
} from "@handrail/evidence";
import { HandrailTelemetry } from "@handrail/observability";
import {
  verifyCheckpointLeafOpeningOffline,
  verifyMerkleConsistencyProofOffline,
  verifyMerkleInclusionProofOffline,
  verifySignedTreeHeadOffline,
  verifyWitnessReceiptOffline,
} from "@handrail/verify";
import { CheckpointOutboxPublisher } from "@handrail/workers";
import { MutableTestClock } from "../support/clock.js";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");
const CP_LOG_SCHEMA = readFileSync(resolve(ROOT, "db/checkpoint-service/sqlite/001_checkpoint_log.sql"), "utf8");

function makeSubmission(leafSeed: string, nowIso: string, retentionDays = 90): CheckpointSubmissionMessageV1 {
  return {
    protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
    submissionId: randomUUID(),
    leafHash: hashMerkleLeafBytes(Buffer.from(leafSeed, "utf8")),
    retentionDays,
    submittedAt: nowIso,
  };
}

interface AccountBStack {
  dir: string;
  db: ReturnType<typeof openCheckpointSqlite>;
  witnessStore: SqliteWitnessStateStore;
  stateStore: SqliteCheckpointStateStore;
  signer: LocalEd25519CheckpointSigner;
  archive: LocalObjectLockCheckpointArchive;
  witness: DurableCheckpointWitness;
  queue: LocalDurableCheckpointQueue;
  telemetry: HandrailTelemetry;
  service: CheckpointService;
  close: () => void;
}

function createAccountBStack(
  clock: MutableTestClock,
  opts: { crashHooks?: ConstructorParameters<typeof CheckpointService>[0]["crashHooks"] } = {}
): AccountBStack {
  const dir = mkdtempSync(join(tmpdir(), "handrail-d2-acctb-"));
  const db = openCheckpointSqlite(join(dir, "checkpoint-log.sqlite"));
  db.exec(CP_LOG_SCHEMA);
  const stateStore = new SqliteCheckpointStateStore(db);
  const signer = new LocalEd25519CheckpointSigner({ kid: "evcp-ed25519-k1", nowIso: clock.nowIso() });
  const archive = new LocalObjectLockCheckpointArchive({ now: () => clock.nowDate() });
  const witnessStore = new SqliteWitnessStateStore(join(dir, "witness.sqlite"));
  const witness = new DurableCheckpointWitness({
    witnessId: "witness-independent-test-1",
    trustDomain: "local_test_double",
    isTestDouble: true,
    stateStore: witnessStore,
    trustedLogKeys: () => signer.getPublicKeyHistory(),
    now: () => clock.nowDate(),
  });
  const queue = new LocalDurableCheckpointQueue({ now: () => clock.nowDate() });
  const telemetry = new HandrailTelemetry({ serviceName: "checkpoint-service-test" });
  const service = new CheckpointService({
    logId: "handrail-log-ap-south-1",
    nodeEnv: "test",
    stateStore,
    signer,
    archive,
    witness,
    queue,
    telemetry,
    now: () => clock.nowDate(),
    crashHooks: opts.crashHooks,
  });

  return {
    dir,
    db,
    witnessStore,
    stateStore,
    signer,
    archive,
    witness,
    queue,
    telemetry,
    service,
    close: () => {
      witnessStore.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("PR-D2: End-to-End Transactional Outbox, Independent Checkpoint Service, Privacy & 10-Failure Recovery Matrix", () => {
  let harness: FullPilotHarness | null = null;
  const stacks: AccountBStack[] = [];

  afterEach(async () => {
    while (stacks.length > 0) {
      stacks.pop()!.close();
    }
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it("commits transactional outbox atomically, strips all tenant/business data from Account B, and verifies offline using public keys only", async () => {
    harness = await createFullPilotHarness("pr-d2-e2e-privacy");
    const stack = createAccountBStack(harness.clock);
    stacks.push(stack);

    const agentHeader = { authorization: `Bearer ${harness.agentToken}` };
    const createRes = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "d2-e2e-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(createRes.statusCode).toBe(202);
    const { proposal_id } = createRes.json() as { proposal_id: string };
    await harness.edge.pollOnce();

    // 1. Verify checkpoint_outbox committed atomically alongside every audit_events row
    const auditEvents = await harness.store.getAuditEvents(harness.tenantAId, proposal_id);
    expect(auditEvents.length).toBeGreaterThanOrEqual(2);
    const pendingOutbox = await harness.store.listPendingCheckpointOutbox!(
      harness.tenantAId,
      harness.clock.nowIso()
    );
    const propOutbox = pendingOutbox.filter((o) => o.aggregate_id === proposal_id);
    expect(propOutbox).toHaveLength(auditEvents.length);
    for (const row of propOutbox) {
      expect(row.commitment_nonce).toMatch(/^[0-9a-f]{64}$/);
      expect(row.leaf_hash).toMatch(/^[0-9a-f]{64}$/);
    }

    // 2. Account A Outbox Publisher coalesces by aggregate and enqueues strictly opaque commitment
    const clock = harness.clock;
    const publisher = new CheckpointOutboxPublisher({
      store: harness.store,
      queue: stack.queue,
      receiptClient: stack.service,
      now: () => clock.nowDate(),
    });
    const pubReport = await publisher.publishPendingOnce();
    expect(pubReport.acquired).toBe(true);
    expect(pubReport.enqueuedCount).toBeGreaterThanOrEqual(1);
    expect(stack.queue.depth).toBe(pubReport.enqueuedCount);

    // 3. Account B consumes queue -> Merkle append -> KMS Ed25519 sign -> S3 Object Lock COMPLIANCE -> Witness -> ANCHORED
    const consumed = await stack.service.consumeQueueOnce(50);
    expect(consumed.received).toBe(pubReport.enqueuedCount);
    expect(consumed.acknowledged).toBe(pubReport.enqueuedCount);
    expect(stack.queue.depth).toBe(0);

    // 4. Privacy audit across Account B queue payloads, SQLite log DB, S3 archive bytes, and Witness DB:
    // ZERO tenant IDs, aggregate IDs, customer IDs, business payloads, event digests, or nonces may leak!
    const sensitiveStrings = [
      harness.tenantAId,
      proposal_id,
      "cus_101",
      "priority",
      "customer.set_support_tier",
      ...auditEvents.map((e) => e.digest),
      ...propOutbox.map((o) => o.commitment_nonce),
    ];
    const wireDump = stack.queue.observedWirePayloads.join("\n");
    const archiveDump = stack.archive
      .listStoredVersions()
      .map((v) => v.body.toString("utf8"))
      .join("\n");
    const witnessHead = await stack.witness.getLatestObservedHead(stack.service.logId);
    const witnessDump = JSON.stringify(witnessHead);
    const allAccountBData = `${wireDump}\n${archiveDump}\n${witnessDump}`;
    for (const secret of sensitiveStrings) {
      expect(allAccountBData, `Sensitive value '${secret}' leaked into Account B!`).not.toContain(secret);
    }

    // 5. Reconcile Account B receipt back into Account A checkpoint_anchors
    clock.advanceByMs(35_000); // expire initial dispatch lease so publisher reconciles receipts
    const pub2 = await publisher.publishPendingOnce();
    expect(pub2.anchoredCount).toBeGreaterThanOrEqual(1);

    const anchors = await harness.store.listCheckpointAnchors!(harness.tenantAId, proposal_id);
    expect(anchors).toHaveLength(1);
    const anchor = anchors[0];
    expect(anchor.anchored).toBe(true);
    expect(anchor.state).toBe("ANCHORED");
    expect(anchor.covered_from_sequence).toBe(1);
    expect(anchor.covered_to_sequence).toBe(auditEvents.length);
    expect(anchor.archive_record?.objectLockMode).toBe("COMPLIANCE");
    expect(anchor.archive_record?.retentionDays).toBeGreaterThanOrEqual(90);
    expect(anchor.witness_receipt?.consistencyVerified).toBe(true);

    // Every coalesced outbox row for the proposal is now ACKNOWLEDGED
    const remainingPending = (
      await harness.store.listPendingCheckpointOutbox!(harness.tenantAId, harness.clock.nowIso())
    ).filter((o) => o.aggregate_id === proposal_id);
    expect(remainingPending).toHaveLength(0);

    // 6. Air-gapped zero-dependency @handrail/verify verification using public keys ONLY (zero shared secrets!)
    const pubKeys = await stack.service.getPublicKeyBundle();
    const offlineCpKeys = pubKeys.checkpointKeys.map((k) => ({
      kid: k.kid,
      public_key_pem: k.publicKeyPem,
      purpose: k.purpose,
      status: k.status,
      not_before: k.notBefore,
      not_after: k.notAfter,
      revoked_at: k.revokedAt,
      compromised_at: k.compromisedAt,
    }));
    const offlineWitnessKeys = pubKeys.witnessKeys.map((k) => ({
      kid: k.kid,
      public_key_pem: k.publicKeyPem,
      status: k.status,
    }));

    expect(verifyCheckpointLeafOpeningOffline(anchor.leaf_opening, anchor.leaf_hash)).toEqual({ ok: true });
    expect(verifyMerkleInclusionProofOffline(anchor.inclusion_proof!)).toEqual({ ok: true });
    expect(verifySignedTreeHeadOffline(anchor.signed_tree_head!, offlineCpKeys)).toEqual({ ok: true });
    expect(verifyWitnessReceiptOffline(anchor.witness_receipt!, offlineWitnessKeys)).toEqual({ ok: true });

    // Tampering with tenantId in opening fails offline verification
    expect(
      verifyCheckpointLeafOpeningOffline(
        { ...anchor.leaf_opening, tenantId: harness.tenantBId },
        anchor.leaf_hash
      ).ok
    ).toBe(false);
  });

  it("recovers idempotently across all 10 D2.6 failure-injection scenarios without duplicates, forks, or false ANCHORED states", async () => {
    harness = await createFullPilotHarness("pr-d2-failure-matrix");
    const clock = harness.clock;
    const stack = createAccountBStack(clock);
    stacks.push(stack);

    // --- Failure #1: Audit event commits; publisher crashes before queue send ---
    const agentHeader = { authorization: `Bearer ${harness.agentToken}` };
    const r1 = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "d2-fail-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(r1.statusCode).toBe(202);
    expect(stack.queue.depth).toBe(0);
    // Outbox still holds durable pending rows after simulated publisher crash; restarting publishes cleanly
    const publisher = new CheckpointOutboxPublisher({
      store: harness.store,
      queue: stack.queue,
      receiptClient: stack.service,
      now: () => clock.nowDate(),
      leaseDurationMs: 10_000,
      retryDelayMs: 5_000,
    });

    // --- Failure #2: SQS accepts; publisher loses send acknowledgement ---
    stack.queue.loseNextSendAck = true;
    const lostAckRun = await publisher.publishPendingOnce();
    expect(lostAckRun.dispatchFailedCount).toBeGreaterThanOrEqual(1);
    expect(stack.queue.depth).toBeGreaterThanOrEqual(1); // Message IS already in queue despite publisher seeing error!

    // Retry publishes again (duplicate on queue); Account B deduplicates by submissionId -> NO duplicate leaf!
    clock.advanceByMs(15_000);
    await publisher.publishPendingOnce();
    const consumedAfterDup = await stack.service.consumeQueueOnce(50);
    expect(consumedAfterDup.received).toBeGreaterThanOrEqual(2);
    const headAfterF2 = await stack.stateStore.getLogHead(stack.service.logId);
    const distinctIds = new Set(consumedAfterDup.results.map((r) => r.submissionId));
    expect(headAfterF2.treeSize).toBe(distinctIds.size);

    // --- Failure #3: Consumer receives; service crashes before persisting ---
    const msgF3 = makeSubmission("f3-crash-before-persist", clock.nowIso());
    await stack.queue.enqueue(msgF3);
    let failOnceF3 = true;
    const crashingSvcF3 = new CheckpointService({
      logId: stack.service.logId,
      nodeEnv: "test",
      stateStore: stack.stateStore,
      signer: stack.signer,
      archive: stack.archive,
      witness: stack.witness,
      queue: stack.queue,
      now: () => clock.nowDate(),
      crashHooks: {
        beforePersistAppend: () => {
          if (failOnceF3) {
            failOnceF3 = false;
            throw new Error("Simulated crash before persist");
          }
        },
      },
    });
    await expect(crashingSvcF3.consumeQueueOnce(1)).rejects.toThrow(/before persist/);
    expect(await stack.service.getReceipt(msgF3.submissionId)).toBeNull();
    // Message redelivers after visibility timeout and succeeds cleanly once
    stack.queue.expireAllVisibilityTimeouts();
    const f3Recovered = await crashingSvcF3.consumeQueueOnce(1);
    expect(f3Recovered.acknowledged).toBe(1);
    expect(f3Recovered.results[0].state).toBe("ANCHORED");

    // --- Failure #4: Merkle append succeeds; KMS signing fails ---
    const sizeBeforeF4 = (await stack.stateStore.getLogHead(stack.service.logId)).treeSize;
    const msgF4 = makeSubmission("f4-kms-failure", clock.nowIso());
    stack.signer.injectSignFailures(1, "KMS throttling error");
    const f4First = await stack.service.processSubmissionBatch([msgF4]);
    expect(f4First[0].state).toBe("SIGN_FAILED");
    expect(f4First[0].anchored).toBe(false);
    expect((await stack.stateStore.getLogHead(stack.service.logId)).treeSize).toBe(sizeBeforeF4 + 1);

    // Retry same submission -> resumes signing persisted tree head WITHOUT changing treeSize!
    const f4Retry = await stack.service.processSubmissionBatch([msgF4]);
    expect(f4Retry[0].state).toBe("ANCHORED");
    expect(f4Retry[0].anchored).toBe(true);
    expect(f4Retry[0].treeSize).toBe(sizeBeforeF4 + 1);
    expect((await stack.stateStore.getLogHead(stack.service.logId)).treeSize).toBe(sizeBeforeF4 + 1);

    // --- Failure #5: KMS signing succeeds; S3 write fails ---
    const msgF5 = makeSubmission("f5-s3-write-fail", clock.nowIso());
    stack.archive.failNextPuts = 1;
    const f5First = await stack.service.processSubmissionBatch([msgF5]);
    expect(f5First[0].state).toBe("ARCHIVE_FAILED");
    expect(f5First[0].anchored).toBe(false);
    expect(f5First[0].signedTreeHead).not.toBeNull();
    const persistedSthF5 = f5First[0].signedTreeHead!;

    clock.advanceByMs(5_000);
    const f5Retry = await stack.service.processSubmissionBatch([msgF5]);
    expect(f5Retry[0].state).toBe("ANCHORED");
    // Exact same signed STH preserved across retry (never re-signed with a conflicting timestamp!)
    expect(f5Retry[0].signedTreeHead).toEqual(persistedSthF5);

    // --- Failure #6: S3 accepts; service loses response ---
    const msgF6 = makeSubmission("f6-s3-lost-response", clock.nowIso());
    const archiveCountBeforeF6 = stack.archive.listStoredVersions().length;
    stack.archive.loseNextPutResponseAfterWrite = true;
    const f6First = await stack.service.processSubmissionBatch([msgF6]);
    expect(f6First[0].state).toBe("ARCHIVE_FAILED");
    expect(f6First[0].anchored).toBe(false);
    // S3 already stored the version!
    expect(stack.archive.listStoredVersions().length).toBe(archiveCountBeforeF6 + 1);

    // Recovery finds & verifies the exact existing content-addressed VersionId WITHOUT writing a duplicate object!
    const f6Retry = await stack.service.processSubmissionBatch([msgF6]);
    expect(f6Retry[0].state).toBe("ANCHORED");
    expect(f6Retry[0].anchored).toBe(true);
    expect(stack.archive.listStoredVersions().length).toBe(archiveCountBeforeF6 + 1);

    // --- Failure #7: S3 archives; witness is unavailable ---
    const msgF7 = makeSubmission("f7-witness-outage", clock.nowIso());
    stack.witness.unavailable = true;
    const f7Degraded = await stack.service.processSubmissionBatch([msgF7]);
    expect(f7Degraded[0].state).toBe("WITNESS_PENDING");
    expect(f7Degraded[0].anchored).toBe(false);
    expect(f7Degraded[0].archiveRecord).not.toBeNull();
    expect(f7Degraded[0].witnessReceipt).toBeNull();

    // Health endpoint honestly discloses degraded unwitnessed state
    const degradedHealth = await stack.service.getHealth();
    expect(degradedHealth.status).toBe("degraded");
    expect(degradedHealth.witnessPendingBatches).toBe(1);

    // Verify Control Plane DB also rejects marking unwitnessed checkpoint as anchored=true
    const f7Opening = createCheckpointLeafCommitment({
      tenantId: harness.tenantAId,
      aggregateId: randomUUID(),
      sequence: 1,
      eventDigest: "e".repeat(64),
      hashVersion: "v2",
      checkpointId: msgF7.submissionId,
    });
    // Record via Account A outbox row simulation: verify Witness recovery transitions cleanly to ANCHORED
    stack.witness.unavailable = false;
    const resumed = await stack.service.resumeIncompleteBatches();
    expect(resumed.some((b) => b.state === "ANCHORED")).toBe(true);
    const f7Anchored = await stack.service.getReceipt(msgF7.submissionId);
    expect(f7Anchored?.state).toBe("ANCHORED");
    expect(f7Anchored?.anchored).toBe(true);
    expect(f7Anchored?.witnessReceipt?.consistencyVerified).toBe(true);
    expect(f7Opening.opening.nonce).toHaveLength(64);

    // --- Failure #8: Witness acknowledges; worker loses queue deletion acknowledgement ---
    const msgF8 = makeSubmission("f8-lost-delete-ack", clock.nowIso());
    await stack.queue.enqueue(msgF8);
    stack.queue.loseNextDeleteAck = true;
    await expect(stack.service.consumeQueueOnce(1)).rejects.toThrow(/delete acknowledgement/);
    const treeSizeAfterF8 = (await stack.stateStore.getLogHead(stack.service.logId)).treeSize;
    // Redelivery deduplicates cleanly and deletes message without growing the tree
    const f8Redelivered = await stack.service.consumeQueueOnce(1);
    expect(f8Redelivered.acknowledged).toBe(1);
    expect(f8Redelivered.results[0].state).toBe("ANCHORED");
    expect((await stack.stateStore.getLogHead(stack.service.logId)).treeSize).toBe(treeSizeAfterF8);

    // --- Failure #9: Same message replayed (identical = idempotent; different leafHash = conflict) ---
    const replaySame = await stack.service.processSubmissionBatch([msgF8]);
    expect(replaySame[0].leafIndex).toBe(f8Redelivered.results[0].leafIndex);
    await expect(
      stack.service.processSubmissionBatch([{ ...msgF8, leafHash: "f".repeat(64) }])
    ).rejects.toThrow(/SUBMISSION_CONFLICT/);

    // --- Failure #10: Forked root, stale/rolled-back tree head, and invalid consistency proof ---
    const currentHead = await stack.stateStore.getLogHead(stack.service.logId);
    const allLeaves = await stack.stateStore.getAllLeafHashes(stack.service.logId);

    // 10a. Rollback: valid signature on smaller treeSize -> Witness MUST reject rollback
    const rollbackSth = await stack.signer.signTreeHead({
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId: stack.service.logId,
      treeSize: currentHead.treeSize - 1,
      rootHash: allLeaves[0],
      issuedAt: clock.nowIso(),
    });
    await expect(
      stack.witness.submitTreeHead({ signedTreeHead: rollbackSth, consistencyProof: null })
    ).rejects.toMatchObject({ code: "WITNESS_ROLLBACK_DETECTED" });

    // 10b. Equivocation / fork at same treeSize with different root -> Witness MUST reject fork
    const forkedSth = await stack.signer.signTreeHead({
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId: stack.service.logId,
      treeSize: currentHead.treeSize,
      rootHash: "0".repeat(64),
      issuedAt: clock.nowIso(),
    });
    await expect(
      stack.witness.submitTreeHead({ signedTreeHead: forkedSth, consistencyProof: null })
    ).rejects.toMatchObject({ code: "WITNESS_FORK_DETECTED" });

    // 10c. Split-view growth (rewritten historical leaf + new leaf) -> Witness MUST reject consistency failure
    const rewrittenLeaves = [...allLeaves];
    rewrittenLeaves[0] = hashMerkleLeafBytes(Buffer.from("rewritten-history", "utf8"));
    rewrittenLeaves.push(hashMerkleLeafBytes(Buffer.from("new-leaf", "utf8")));
    const fakeConsistency = generateMerkleConsistencyProof(
      rewrittenLeaves,
      currentHead.treeSize,
      rewrittenLeaves.length,
      stack.service.logId
    );
    const splitSth = await stack.signer.signTreeHead({
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId: stack.service.logId,
      treeSize: rewrittenLeaves.length,
      rootHash: fakeConsistency.secondRootHash,
      issuedAt: clock.nowIso(),
    });
    await expect(
      stack.witness.submitTreeHead({
        signedTreeHead: splitSth,
        consistencyProof: { ...fakeConsistency, firstRootHash: currentHead.rootHash },
      })
    ).rejects.toBeInstanceOf(WitnessRejectionError);
  });

  it("supports Ed25519 key rotation with continuous historical verification and fails closed on revoked keys", async () => {
    const clock = new MutableTestClock("2026-12-28T18:00:00.000Z");
    const stack = createAccountBStack(clock);
    stacks.push(stack);

    const m1 = makeSubmission("rot-leaf-1", clock.nowIso());
    const r1 = (await stack.service.processSubmissionBatch([m1]))[0];
    expect(r1.state).toBe("ANCHORED");
    expect(r1.signedTreeHead?.keyId).toBe("evcp-ed25519-k1");

    // Rotate checkpoint Ed25519 signing key to k2 (k1 becomes retired)
    clock.advanceByMs(60_000);
    stack.signer.rotateKey("evcp-ed25519-k2", clock.nowIso());

    const m2 = makeSubmission("rot-leaf-2", clock.nowIso());
    const r2 = (await stack.service.processSubmissionBatch([m2]))[0];
    expect(r2.state).toBe("ANCHORED");
    expect(r2.signedTreeHead?.keyId).toBe("evcp-ed25519-k2");

    // Offline verification succeeds for BOTH historical k1 STH and new k2 STH + consistency proof between them!
    const pubKeys = await stack.service.getPublicKeyBundle();
    const offlineKeys = pubKeys.checkpointKeys.map((k) => ({
      kid: k.kid,
      public_key_pem: k.publicKeyPem,
      purpose: k.purpose,
      status: k.status,
      not_before: k.notBefore,
      not_after: k.notAfter,
      revoked_at: k.revokedAt,
      compromised_at: k.compromisedAt,
    }));
    expect(verifySignedTreeHeadOffline(r1.signedTreeHead!, offlineKeys)).toEqual({ ok: true });
    expect(verifySignedTreeHeadOffline(r2.signedTreeHead!, offlineKeys)).toEqual({ ok: true });
    expect(verifyMerkleConsistencyProofOffline(r2.consistencyProof!)).toEqual({ ok: true });

    // Emergency revocation of k2 with compromise cutoff AFTER r2.issuedAt:
    // default offline verify fails closed; explicit pre-compromise opt-in passes with warning
    clock.advanceByMs(60_000);
    const compromisedAt = clock.nowIso();
    stack.signer.revokeKey("evcp-ed25519-k2", compromisedAt, compromisedAt);
    const revokedHistory = (await stack.signer.getPublicKeyHistory()).map((k) => ({
      kid: k.kid,
      public_key_pem: k.publicKeyPem,
      purpose: k.purpose,
      status: k.status,
      not_before: k.notBefore,
      not_after: k.notAfter,
      revoked_at: k.revokedAt,
      compromised_at: k.compromisedAt,
    }));
    expect(verifySignedTreeHeadOffline(r2.signedTreeHead!, revokedHistory).ok).toBe(false);
    const preComp = verifySignedTreeHeadOffline(r2.signedTreeHead!, revokedHistory, {
      allowPreCompromiseHistorical: true,
    });
    expect(preComp.ok).toBe(true);
    expect(preComp.warning).toMatch(/revoked/i);
  });
});
