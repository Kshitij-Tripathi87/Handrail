import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKPOINT_LEAF_PROTOCOL_V1,
  CHECKPOINT_SIGNATURE_ALGORITHM,
  EVIDENCE_TRUST_STORE_PROTOCOL_V1,
  SIGNED_TREE_HEAD_PROTOCOL_V1,
  type CheckpointAnchorResultV1,
  type CheckpointSubmissionMessageV1,
  type EvidenceBundleV2,
} from "@handrail/contracts";
import {
  buildCheckpointServer,
  CheckpointBatchConflictError,
  CheckpointLogFrozenError,
  CheckpointService,
  DurableCheckpointWitness,
  LocalDurableCheckpointQueue,
  LocalEd25519CheckpointSigner,
  LocalObjectLockCheckpointArchive,
  openCheckpointSqlite,
  SqliteCheckpointStateStore,
  SqliteWitnessStateStore,
  type CheckpointServiceCrashHooks,
} from "@handrail/checkpoint-service";
import { hashMerkleLeafBytes, signEvidenceTrustStore } from "@handrail/evidence";
import { HandrailTelemetry } from "@handrail/observability";
import {
  verifyEvidenceBundleV2Offline,
  type OfflineEvidenceBundleV2,
  type OfflineEvidenceTrustStoreV1,
} from "@handrail/verify";
import { CheckpointOutboxPublisher } from "@handrail/workers";
import { MutableTestClock } from "../support/clock.js";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");
const CP_LOG_SCHEMA = readFileSync(resolve(ROOT, "db/checkpoint-service/sqlite/001_checkpoint_log.sql"), "utf8");

function makeSubmission(label: string, nowIso: string, retentionDays = 90): CheckpointSubmissionMessageV1 {
  return {
    protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
    submissionId: randomUUID(),
    leafHash: hashMerkleLeafBytes(Buffer.from(label, "utf8")),
    retentionDays,
    submittedAt: nowIso,
  };
}

interface RecoveryAccountB {
  dir: string;
  dbPath: string;
  witnessDbPath: string;
  db: ReturnType<typeof openCheckpointSqlite>;
  witnessStore: SqliteWitnessStateStore;
  stateStore: SqliteCheckpointStateStore;
  signer: LocalEd25519CheckpointSigner;
  archive: LocalObjectLockCheckpointArchive;
  witness: DurableCheckpointWitness;
  queue: LocalDurableCheckpointQueue;
  telemetry: HandrailTelemetry;
  service: CheckpointService;
  createRestartedService: (crashHooks?: CheckpointServiceCrashHooks) => CheckpointService;
  close: () => void;
}

function createRecoveryAccountB(
  clock: MutableTestClock,
  crashHooks?: CheckpointServiceCrashHooks
): RecoveryAccountB {
  const dir = mkdtempSync(join(tmpdir(), "handrail-r4-acctb-"));
  const dbPath = join(dir, "checkpoint-log.sqlite");
  const witnessDbPath = join(dir, "witness.sqlite");
  const db = openCheckpointSqlite(dbPath);
  db.exec(CP_LOG_SCHEMA);
  const stateStore = new SqliteCheckpointStateStore(db);
  const signer = new LocalEd25519CheckpointSigner({ kid: "r4-evcp-ed25519-k1", nowIso: clock.nowIso() });
  const archive = new LocalObjectLockCheckpointArchive({ now: () => clock.nowDate() });
  const witnessStore = new SqliteWitnessStateStore(witnessDbPath);
  const witness = new DurableCheckpointWitness({
    witnessId: "r4-independent-witness-1",
    trustDomain: "local_test_double",
    isTestDouble: true,
    stateStore: witnessStore,
    trustedLogKeys: () => signer.getPublicKeyHistory(),
    now: () => clock.nowDate(),
  });
  const queue = new LocalDurableCheckpointQueue({ now: () => clock.nowDate() });
  const telemetry = new HandrailTelemetry({ serviceName: "checkpoint-service-r4" });

  const buildService = (hooks?: CheckpointServiceCrashHooks) =>
    new CheckpointService({
      logId: "handrail-r4-log-ap-south-1",
      nodeEnv: "test",
      stateStore,
      signer,
      archive,
      witness,
      queue,
      telemetry,
      now: () => clock.nowDate(),
      crashHooks: hooks,
    });

  const service = buildService(crashHooks);
  return {
    dir,
    dbPath,
    witnessDbPath,
    db,
    witnessStore,
    stateStore,
    signer,
    archive,
    witness,
    queue,
    telemetry,
    service,
    createRestartedService: buildService,
    close: () => {
      witnessStore.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("WP-R4: Independent Evidence Pipeline Crash Matrix, CAS, Fork Freeze & Unanchored Tail Truthfulness", () => {
  let harness: FullPilotHarness | null = null;
  const stacks: RecoveryAccountB[] = [];

  afterEach(async () => {
    while (stacks.length > 0) {
      stacks.pop()!.close();
    }
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it("R4.1: recovers cleanly across all 6 Account A / Account B crash boundaries with zero duplicate leaves", async () => {
    harness = await createFullPilotHarness("pr-r4-crash-matrix");
    const clock = harness.clock;
    const stack = createRecoveryAccountB(clock);
    stacks.push(stack);

    // 1. Account A crash AFTER queue.enqueue (outbox stays DISPATCHED -> Account B anchors -> restart reconciles via pre-enqueue dedupe lookup without re-enqueuing!)
    const agentHeader = { authorization: `Bearer ${harness.agentToken}` };
    const createRes = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "r4-crash-after-enqueue" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(createRes.statusCode).toBe(202);
    const { proposal_id } = createRes.json() as { proposal_id: string };

    const crashingPublisher = new CheckpointOutboxPublisher({
      store: harness.store,
      queue: stack.queue,
      receiptClient: stack.service,
      now: () => clock.nowDate(),
      leaseDurationMs: 10_000,
      afterQueueEnqueueHook: () => {
        throw new Error("Simulated abrupt Account A crash after SQS enqueue");
      },
    });
    await expect(crashingPublisher.publishPendingOnce()).rejects.toThrow(/after SQS enqueue/);
    const enqueuedDepth = stack.queue.depth;
    expect(enqueuedDepth).toBeGreaterThanOrEqual(1);

    // Account B drains and anchors while Account A is down
    const drained = await stack.service.consumeQueueOnce(50);
    expect(drained.acknowledged).toBe(enqueuedDepth);
    expect(stack.queue.depth).toBe(0);

    // Account A restarts after lease expiry -> pre-enqueue dedupe check finds ANCHORED receipt without re-enqueuing!
    clock.advanceByMs(15_000);
    const recoveredPublisher = new CheckpointOutboxPublisher({
      store: harness.store,
      queue: stack.queue,
      receiptClient: stack.service,
      now: () => clock.nowDate(),
      leaseDurationMs: 10_000,
    });
    const recReport = await recoveredPublisher.publishPendingOnce();
    expect(recReport.anchoredCount).toBeGreaterThanOrEqual(1);
    expect(recReport.enqueuedCount).toBe(0);
    expect(stack.queue.depth).toBe(0);

    const anchors = await harness.store.listCheckpointAnchors!(harness.tenantAId, proposal_id);
    expect(anchors).toHaveLength(1);
    expect(anchors[0].anchored).toBe(true);

    // 2. Crash afterAppend -> persisted in APPENDED -> restart resumeIncompleteBatches -> ANCHORED (treeSize += 1 exactly)
    const sizeBeforeAppendCrash = (await stack.stateStore.getLogHead(stack.service.logId)).treeSize;
    const msgAfterAppend = makeSubmission("r4-crash-after-append", clock.nowIso());
    const svcCrashAppend = stack.createRestartedService({
      afterAppend: () => {
        throw new Error("Simulated crash after APPENDED");
      },
    });
    await expect(svcCrashAppend.processSubmissionBatch([msgAfterAppend])).rejects.toThrow(/after APPENDED/);
    const persistedAppended = await stack.service.getReceipt(msgAfterAppend.submissionId);
    expect(persistedAppended?.state).toBe("APPENDED");
    expect(persistedAppended?.anchored).toBe(false);

    const restartedAfterAppend = stack.createRestartedService();
    const resumedAppend = await restartedAfterAppend.resumeIncompleteBatches();
    expect(resumedAppend.some((b) => b.state === "ANCHORED")).toBe(true);
    expect((await stack.stateStore.getLogHead(stack.service.logId)).treeSize).toBe(sizeBeforeAppendCrash + 1);

    // 3. Crash afterSign -> persisted in SIGNED -> restart re-verifies STH and archives exact STH without re-signing!
    const msgAfterSign = makeSubmission("r4-crash-after-sign", clock.nowIso());
    const svcCrashSign = stack.createRestartedService({
      afterSign: () => {
        throw new Error("Simulated crash after SIGNED");
      },
    });
    await expect(svcCrashSign.processSubmissionBatch([msgAfterSign])).rejects.toThrow(/after SIGNED/);
    const persistedSigned = await stack.service.getReceipt(msgAfterSign.submissionId);
    expect(persistedSigned?.state).toBe("SIGNED");
    expect(persistedSigned?.signedTreeHead).not.toBeNull();
    expect(persistedSigned?.archiveRecord).toBeNull();
    const sthBeforeRestart = persistedSigned!.signedTreeHead!;

    clock.advanceByMs(5_000);
    const resumedSign = await stack.createRestartedService().resumeIncompleteBatches();
    expect(resumedSign.some((b) => b.state === "ANCHORED")).toBe(true);
    const anchoredAfterSign = await stack.service.getReceipt(msgAfterSign.submissionId);
    expect(anchoredAfterSign?.state).toBe("ANCHORED");
    expect(anchoredAfterSign?.signedTreeHead).toEqual(sthBeforeRestart);

    // 4. Crash afterArchive -> persisted in ARCHIVED -> restart re-verifies pinned VersionId and witnesses -> ANCHORED
    const msgAfterArchive = makeSubmission("r4-crash-after-archive", clock.nowIso());
    const svcCrashArchive = stack.createRestartedService({
      afterArchive: () => {
        throw new Error("Simulated crash after ARCHIVED");
      },
    });
    await expect(svcCrashArchive.processSubmissionBatch([msgAfterArchive])).rejects.toThrow(/after ARCHIVED/);
    const persistedArchived = await stack.service.getReceipt(msgAfterArchive.submissionId);
    expect(persistedArchived?.state).toBe("ARCHIVED");
    expect(persistedArchived?.archiveRecord?.versionId).toBeTruthy();
    expect(persistedArchived?.witnessReceipt).toBeNull();
    const versionIdBeforeRestart = persistedArchived!.archiveRecord!.versionId;

    await stack.createRestartedService().resumeIncompleteBatches();
    const anchoredAfterArchive = await stack.service.getReceipt(msgAfterArchive.submissionId);
    expect(anchoredAfterArchive?.state).toBe("ANCHORED");
    expect(anchoredAfterArchive?.archiveRecord?.versionId).toBe(versionIdBeforeRestart);

    // 5. Crash afterWitness -> persisted in WITNESSED -> restart finalizes ANCHORED with exact witness receipt
    const msgAfterWitness = makeSubmission("r4-crash-after-witness", clock.nowIso());
    const svcCrashWitness = stack.createRestartedService({
      afterWitness: () => {
        throw new Error("Simulated crash after WITNESSED");
      },
    });
    await expect(svcCrashWitness.processSubmissionBatch([msgAfterWitness])).rejects.toThrow(/after WITNESSED/);
    const persistedWitnessed = await stack.service.getReceipt(msgAfterWitness.submissionId);
    expect(persistedWitnessed?.state).toBe("WITNESSED");
    expect(persistedWitnessed?.anchored).toBe(false);
    expect(persistedWitnessed?.witnessReceipt).not.toBeNull();
    const receiptBeforeRestart = persistedWitnessed!.witnessReceipt!;

    await stack.createRestartedService().resumeIncompleteBatches();
    const anchoredAfterWitness = await stack.service.getReceipt(msgAfterWitness.submissionId);
    expect(anchoredAfterWitness?.state).toBe("ANCHORED");
    expect(anchoredAfterWitness?.witnessReceipt).toEqual(receiptBeforeRestart);

    // 6. Crash beforeQueueAcknowledge -> redelivered message deduplicates with ZERO treeSize growth
    const msgBeforeAck = makeSubmission("r4-crash-before-ack", clock.nowIso());
    await stack.queue.enqueue(msgBeforeAck);
    const sizeBeforeAckMsg = (await stack.stateStore.getLogHead(stack.service.logId)).treeSize;
    const svcCrashBeforeAck = stack.createRestartedService({
      beforeQueueAcknowledge: () => {
        throw new Error("Simulated crash before SQS deleteMessage");
      },
    });
    await expect(svcCrashBeforeAck.consumeQueueOnce(1)).rejects.toThrow(/before SQS deleteMessage/);
    expect((await stack.stateStore.getLogHead(stack.service.logId)).treeSize).toBe(sizeBeforeAckMsg + 1);
    expect(stack.queue.depth).toBe(1);

    stack.queue.expireAllVisibilityTimeouts();
    const redelivered = await stack.createRestartedService().consumeQueueOnce(1);
    expect(redelivered.acknowledged).toBe(1);
    expect(stack.queue.depth).toBe(0);
    expect((await stack.stateStore.getLogHead(stack.service.logId)).treeSize).toBe(sizeBeforeAckMsg + 1);
  });

  it("R4.2: handles Witness lost-response idempotently and enforces S3 Object Lock exact-VersionId immutability", async () => {
    const clock = new MutableTestClock("2026-12-28T21:00:00.000Z");
    const stack = createRecoveryAccountB(clock);
    stacks.push(stack);

    // Witness durably commits head, then loses HTTP response!
    stack.witness.loseNextResponseAfterCommit = true;
    const msg = makeSubmission("r4-witness-lost-response", clock.nowIso());
    const firstRes = await stack.service.processSubmissionBatch([msg]);
    expect(firstRes[0].state).toBe("WITNESS_PENDING");
    expect(firstRes[0].anchored).toBe(false);

    // Witness ALREADY durably persisted the head for treeSize 1
    const durableHead = await stack.witness.getLatestObservedHead(stack.service.logId);
    expect(durableHead?.treeSize).toBe(1);
    const committedReceipt = durableHead!.receipt;

    // Restart CheckpointService -> resume retries exact same STH -> Witness returns exact identical receipt idempotently!
    clock.advanceByMs(10_000);
    await stack.createRestartedService().resumeIncompleteBatches();
    const recovered = await stack.service.getReceipt(msg.submissionId);
    expect(recovered?.state).toBe("ANCHORED");
    expect(recovered?.anchored).toBe(true);
    expect(recovered?.witnessReceipt).toEqual(committedReceipt);

    // S3 Object Lock COMPLIANCE delete denial + mutable-key overwrite/delete-marker resistance
    const archiveRef = recovered!.archiveRecord!;
    expect(() => stack.archive.attemptDeleteVersion(archiveRef.objectKey, archiveRef.versionId)).toThrow(
      /COMPLIANCE retention/i
    );
    stack.archive.injectDeleteMarkerOrNewerVersion(archiveRef.objectKey);
    stack.archive.injectDeleteMarkerOrNewerVersion(archiveRef.objectKey, Buffer.from("forged-latest-version"));
    const pinnedVerify = await stack.archive.verifyExistingRecord(archiveRef);
    expect(pinnedVerify).toEqual({ ok: true });
  });

  it("R4.3: enforces compare-and-swap (expectedState) and terminal immutability on Account B batches", async () => {
    const clock = new MutableTestClock("2026-12-28T21:10:00.000Z");
    const stack = createRecoveryAccountB(clock);
    stacks.push(stack);

    // Pause right after APPENDED to test CAS & concurrent advancement
    const msg = makeSubmission("r4-cas-race", clock.nowIso());
    const svcPause = stack.createRestartedService({
      afterAppend: () => {
        throw new Error("Pause after APPENDED");
      },
    });
    await expect(svcPause.processSubmissionBatch([msg])).rejects.toThrow(/Pause after APPENDED/);
    const receipt = (await stack.service.getReceipt(msg.submissionId))!;
    expect(receipt.state).toBe("APPENDED");

    // Stale expectedState MUST fail closed with CheckpointBatchConflictError
    await expect(
      stack.stateStore.updateBatchProgress({
        batchId: receipt.batchId,
        expectedState: "SIGNED",
        state: "ARCHIVE_FAILED",
        failureReason: "stale-worker",
        nowIso: clock.nowIso(),
      })
    ).rejects.toBeInstanceOf(CheckpointBatchConflictError);

    // Two concurrent advanceBatch calls converge cleanly to ANCHORED
    const batch = (await stack.stateStore.getBatchById(receipt.batchId))!;
    const [r1, r2] = await Promise.all([
      stack.createRestartedService().advanceBatch(batch),
      stack.createRestartedService().advanceBatch(batch),
    ]);
    expect(r1.state).toBe("ANCHORED");
    expect(r2.state).toBe("ANCHORED");

    // Terminal ANCHORED batch CANNOT be overwritten back to any non-terminal state
    await expect(
      stack.stateStore.updateBatchProgress({
        batchId: receipt.batchId,
        state: "WITNESS_PENDING",
        failureReason: "late-out-of-order-write",
        nowIso: clock.nowIso(),
      })
    ).rejects.toThrow(/BATCH_STATE_CONFLICT/);
  });

  it("R4.4: detects tampered persisted SIGNED STH on resume and freezes further appends on FORK_DETECTED", async () => {
    const clock = new MutableTestClock("2026-12-28T21:20:00.000Z");
    const stack = createRecoveryAccountB(clock);
    stacks.push(stack);

    // Pause in SIGNED state
    const msg1 = makeSubmission("r4-tampered-sth", clock.nowIso());
    const svcPause = stack.createRestartedService({
      afterSign: () => {
        throw new Error("Pause after SIGNED");
      },
    });
    await expect(svcPause.processSubmissionBatch([msg1])).rejects.toThrow(/Pause after SIGNED/);
    const signedReceipt = (await stack.service.getReceipt(msg1.submissionId))!;
    expect(signedReceipt.state).toBe("SIGNED");

    // Corrupt persisted STH signature in Account B DB before restart
    const forgedSth = {
      ...signedReceipt.signedTreeHead!,
      signature: Buffer.alloc(64, 0xaa).toString("base64"),
    };
    stack.db
      .prepare(`UPDATE checkpoint_batches SET sth_json = ? WHERE batch_id = ?`)
      .run(JSON.stringify(forgedSth), signedReceipt.batchId);

    // Restart + resumeIncompleteBatches MUST detect invalid STH -> FORK_DETECTED (never archive/witness!)
    const restarted = stack.createRestartedService();
    const resumed = await restarted.resumeIncompleteBatches();
    expect(resumed).toHaveLength(1);
    expect(resumed[0].state).toBe("FORK_DETECTED");
    expect(resumed[0].failureReason).toMatch(/SIGNED_STH_INTEGRITY_FAILED/);
    expect(resumed[0].archiveRecord).toBeNull();

    // Health exposes degraded + frozen = true
    const health = await restarted.getHealth();
    expect(health.status).toBe("degraded");
    expect(health.frozen).toBe(true);
    expect(health.forkDetectedBatches).toBe(1);

    // Subsequent appends AND resume attempts MUST fail closed with FORK_FROZEN
    const msg2 = makeSubmission("r4-blocked-after-fork", clock.nowIso());
    await expect(restarted.processSubmissionBatch([msg2])).rejects.toBeInstanceOf(CheckpointLogFrozenError);
    await expect(restarted.resumeIncompleteBatches()).rejects.toBeInstanceOf(CheckpointLogFrozenError);

    // HTTP /v1/checkpoints/submit returns 409 FORK_FROZEN while /healthz & /v1/checkpoints/:id remain readable
    const server = buildCheckpointServer({
      service: restarted,
      serviceAuthToken: "r4-test-service-token-1234567890",
    });
    const submitRes = await server.inject({
      method: "POST",
      url: "/v1/checkpoints/submit",
      headers: { authorization: "Bearer r4-test-service-token-1234567890" },
      payload: { submissions: [msg2] },
    });
    expect(submitRes.statusCode).toBe(409);
    expect((submitRes.json() as { code: string }).code).toBe("FORK_FROZEN");

    const receiptRes = await server.inject({
      method: "GET",
      url: `/v1/checkpoints/${msg1.submissionId}`,
      headers: { authorization: "Bearer r4-test-service-token-1234567890" },
    });
    expect(receiptRes.statusCode).toBe(200);
    expect((receiptRes.json() as CheckpointAnchorResultV1).state).toBe("FORK_DETECTED");
    await server.close();
  });

  it("R4.5: freezes Account A outbox on conflicting Account B receipt and reports D3 unanchored tail truthfully", async () => {
    harness = await createFullPilotHarness("pr-r4-conflict-and-tail");
    const clock = harness.clock;
    const stack = createRecoveryAccountB(clock);
    stacks.push(stack);

    const agentHeader = { authorization: `Bearer ${harness.agentToken}` };
    const p1Res = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "r4-conflict-prop" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(p1Res.statusCode).toBe(202);
    const { proposal_id: conflictProposalId } = p1Res.json() as { proposal_id: string };

    // Simulate a rogue/conflicting Account B receipt with mismatched leafHash
    const telemetryA = new HandrailTelemetry({ serviceName: "workers-r4-test" });
    const conflictingPublisher = new CheckpointOutboxPublisher({
      store: harness.store,
      queue: stack.queue,
      receiptClient: {
        async getReceipt(submissionId: string): Promise<CheckpointAnchorResultV1> {
          return {
            submissionId,
            batchId: randomUUID(),
            logId: stack.service.logId,
            state: "ANCHORED",
            anchored: true,
            leafIndex: 0,
            leafHash: "f".repeat(64), // MISMATCH!
            treeSize: 1,
            rootHash: "f".repeat(64),
            signedTreeHead: {
              protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
              logId: stack.service.logId,
              treeSize: 1,
              rootHash: "f".repeat(64),
              issuedAt: clock.nowIso(),
              keyId: "rogue-key",
              signatureAlgorithm: "ED25519_SHA_512",
              signature: Buffer.alloc(64, 1).toString("base64"),
            },
            inclusionProof: null,
            consistencyProof: null,
            archiveRecord: null,
            witnessReceipt: null,
            failureReason: null,
            updatedAt: clock.nowIso(),
          };
        },
      },
      telemetry: telemetryA,
      now: () => clock.nowDate(),
      leaseDurationMs: 5_000,
    });

    const firstTick = await conflictingPublisher.publishPendingOnce();
    expect(firstTick.frozenCount).toBeGreaterThanOrEqual(1);
    expect(telemetryA.snapshot().counters.handrail_checkpoint_fork_detected_total).toBeGreaterThanOrEqual(1);

    // Outbox rows for conflictProposalId are now terminally FAILED (frozen) and NOT re-claimed on subsequent ticks!
    const outboxRows = await harness.store.listCheckpointOutboxForAggregates!(harness.tenantAId, [
      conflictProposalId,
    ]);
    expect(outboxRows.length).toBeGreaterThanOrEqual(1);
    for (const row of outboxRows) {
      expect(row.status).toBe("FAILED");
      expect(row.last_error).toMatch(/CONFLICT_FROZEN/);
    }
    clock.advanceByMs(60_000);
    const secondTick = await conflictingPublisher.publishPendingOnce();
    expect(secondTick.claimedAggregates).toBe(0);

    // Now test D3 EvidenceBundleV2 unanchored-tail truthfulness on a fresh proposal:
    // Anchor seq 1 -> Edge adds seq 2 while Witness is unavailable -> export MUST report unanchored tail honestly!
    const p2Res = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "r4-tail-prop" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "standard" },
        mode: "shadow",
      },
    });
    expect(p2Res.statusCode).toBe(202);
    const { proposal_id: tailPropId } = p2Res.json() as { proposal_id: string };

    // Anchor initial proposal event(s) cleanly
    const cleanQueue = new LocalDurableCheckpointQueue({ now: () => clock.nowDate() });
    const cleanSvc = new CheckpointService({
      logId: "handrail-r4-tail-log",
      nodeEnv: "test",
      stateStore: stack.stateStore,
      signer: stack.signer,
      archive: stack.archive,
      witness: stack.witness,
      queue: cleanQueue,
      now: () => clock.nowDate(),
    });
    const cleanPub = new CheckpointOutboxPublisher({
      store: harness.store,
      queue: cleanQueue,
      receiptClient: cleanSvc,
      now: () => clock.nowDate(),
      leaseDurationMs: 5_000,
    });
    await cleanPub.publishPendingOnce();
    await cleanSvc.consumeQueueOnce(50);
    clock.advanceByMs(10_000);
    const anchoredInitial = await cleanPub.publishPendingOnce();
    expect(anchoredInitial.anchoredCount).toBeGreaterThanOrEqual(1);

    // Now Edge executes shadow previews (draining both p1 and p2) -> appends new audit event(s) for tailPropId AFTER anchored sequence, while witness is down!
    const eventsBeforeEdge = await harness.store.getAuditEvents(harness.tenantAId, tailPropId);
    stack.witness.unavailable = true;
    await harness.edge.pollOnce();
    await harness.edge.pollOnce();
    const eventsAfterEdge = await harness.store.getAuditEvents(harness.tenantAId, tailPropId);
    expect(eventsAfterEdge.length).toBeGreaterThan(eventsBeforeEdge.length);

    await cleanPub.publishPendingOnce();
    await cleanSvc.consumeQueueOnce(50);
    clock.advanceByMs(10_000);
    const degradedTick = await cleanPub.publishPendingOnce();
    expect(degradedTick.degradedUnwitnessedCount).toBeGreaterThanOrEqual(1);

    const auditor = await harness.loginAndCsrf("auditor");
    const partialRes = await harness.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${tailPropId}/evidence-bundle`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(partialRes.statusCode).toBe(200);
    const partialBundle = partialRes.json() as EvidenceBundleV2;
    // Earlier prefix is anchored, while newer tail event(s) are honestly reported as unanchored!
    expect(partialBundle.five_truths.external_checkpoint.anchored_through_sequence).toBeGreaterThanOrEqual(1);
    expect(partialBundle.five_truths.external_checkpoint.unanchored_tail_events).toBeGreaterThanOrEqual(1);
    expect(partialBundle.five_truths.external_checkpoint.anchored_through_sequence).toBeLessThan(
      partialBundle.event_chain.event_count
    );
    expect(partialBundle.five_truths.external_checkpoint.warning).toMatch(/outside the latest external checkpoint/i);

    // Witness recovers -> resumeIncompleteBatches -> Account A reconciles -> bundle covers ALL events (0 unanchored tail) and passes offline verify (exit 0)!
    stack.witness.unavailable = false;
    await cleanSvc.resumeIncompleteBatches();
    clock.advanceByMs(20_000);
    const recoveredTail = await cleanPub.publishPendingOnce();
    expect(recoveredTail.anchoredCount).toBeGreaterThanOrEqual(1);

    const fullRes = await harness.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${tailPropId}/evidence-bundle`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(fullRes.statusCode).toBe(200);
    const fullBundle = fullRes.json() as EvidenceBundleV2;
    expect(fullBundle.anchor_status).toBe("ANCHORED");
    expect(fullBundle.five_truths.external_checkpoint.state).toBe("ANCHORED");
    expect(fullBundle.five_truths.external_checkpoint.unanchored_tail_events).toBe(0);
    expect(fullBundle.five_truths.external_checkpoint.anchored_through_sequence).toBe(
      fullBundle.event_chain.event_count
    );
    const pubKeys = await cleanSvc.getPublicKeyBundle();
    const rootKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const trustStore = signEvidenceTrustStore(
      {
        schema_version: 1,
        protocol_version: EVIDENCE_TRUST_STORE_PROTOCOL_V1,
        store_version: 1,
        issued_at: clock.nowIso(),
        root_key_id: "r4-root-k1",
        root_public_key_pem: rootKp.publicKey,
        checkpoint_keys: pubKeys.checkpointKeys.map((k) => ({
          kid: k.kid,
          ...(k.keyArn ? { key_arn: k.keyArn } : {}),
          public_key_pem: k.publicKeyPem,
          purpose: "evidence_checkpoint" as const,
          algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
          status: k.status,
          not_before: k.notBefore,
          not_after: k.notAfter,
          revoked_at: k.revokedAt,
          compromised_at: k.compromisedAt,
        })),
        witness_keys: pubKeys.witnessKeys.map((k) => ({
          kid: k.kid,
          witness_id: k.witnessId,
          trust_domain: k.trustDomain,
          public_key_pem: k.publicKeyPem,
          algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
          status: k.status,
          not_before: null,
          not_after: null,
          revoked_at: null,
          compromised_at: null,
        })),
        signature_algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
      },
      rootKp.privateKey
    );
    const offlineCheck = verifyEvidenceBundleV2Offline({
      bundle: fullBundle as unknown as OfflineEvidenceBundleV2,
      trustStore: trustStore as unknown as OfflineEvidenceTrustStoreV1,
    });
    expect(offlineCheck.exit_code).toBe(0);
    expect(offlineCheck.overall_status).toBe("VERIFIED_ANCHORED");

    // Verify a newer FORK_DETECTED anchor is NEVER hidden by an earlier ANCHORED prefix on the same proposal
    const tailAnchors = await harness.store.listCheckpointAnchors!(harness.tenantAId, tailPropId);
    expect(tailAnchors.length).toBeGreaterThanOrEqual(1);
    const tailOutbox = await harness.store.listCheckpointOutboxForAggregates!(harness.tenantAId, [tailPropId]);
    const olderOutbox = tailOutbox[0]!;
    await harness.store.recordCheckpointAnchorResult!({
      tenantId: harness.tenantAId,
      headOutboxId: olderOutbox.id,
      coveredOutboxIds: [olderOutbox.id],
      coveredFromSequence: olderOutbox.sequence,
      coveredToSequence: olderOutbox.sequence,
      opening: {
        protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
        tenantId: harness.tenantAId,
        aggregateId: tailPropId,
        sequence: olderOutbox.sequence,
        eventDigest: olderOutbox.event_digest,
        hashVersion: olderOutbox.hash_version,
        checkpointId: olderOutbox.id,
        nonce: olderOutbox.commitment_nonce,
      },
      result: {
        submissionId: olderOutbox.id,
        batchId: randomUUID(),
        logId: cleanSvc.logId,
        state: "FORK_DETECTED",
        anchored: false,
        leafIndex: 0,
        leafHash: olderOutbox.leaf_hash,
        treeSize: 99,
        rootHash: "0".repeat(64),
        signedTreeHead: null,
        inclusionProof: null,
        consistencyProof: null,
        archiveRecord: null,
        witnessReceipt: null,
        failureReason: "WITNESS_FORK_DETECTED: conflicting tree head",
        updatedAt: clock.nowIso(),
      },
      nowIso: clock.nowIso(),
    });
    const forkedRes = await harness.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${tailPropId}/evidence-bundle`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(forkedRes.statusCode).toBe(200);
    const forkedBundle = forkedRes.json() as EvidenceBundleV2;
    expect(forkedBundle.anchor_status).toBe("INVALID");
    expect(forkedBundle.five_truths.external_checkpoint.state).toBe("INVALID");
    expect(forkedBundle.five_truths.witness_freshness.state).toBe("FORK_DETECTED");
  });
});
