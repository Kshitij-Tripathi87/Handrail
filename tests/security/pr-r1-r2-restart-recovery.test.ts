import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EdgeLocalStore } from "@handrail/edge-gateway-core";
import { WorkersRuntime } from "@handrail/workers";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");
const CHILD_SCRIPT = resolve(import.meta.dirname, "../support/edge-crash-child.ts");
const requireFromTests = createRequire(import.meta.url);
// Load TypeScript directly in the child process; no CLI wrapper or auxiliary IPC server.
const TSX_LOADER = pathToFileURL(requireFromTests.resolve("tsx")).href;

interface ChildRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function runEdgeChildProcess(env: Record<string, string>): Promise<ChildRunResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ["--import", TSX_LOADER, CHILD_SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", rejectPromise);
    child.on("close", (exitCode) => {
      resolvePromise({ exitCode, stdout, stderr });
    });
  });
}

async function createApprovedApplyingProposal(
  h: FullPilotHarness,
  customerId: string,
  targetTier: "priority" | "standard",
  idemPrefix: string
): Promise<{ proposalId: string; previewDigest: string }> {
  const agentHeader = { authorization: `Bearer ${h.agentToken}` };
  const createRes = await h.app.inject({
    method: "POST",
    url: "/v1/change-proposals",
    headers: { ...agentHeader, "idempotency-key": `${idemPrefix}-create` },
    payload: {
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: customerId, support_tier: targetTier },
      reason: "Restart recovery qualification",
      mode: "live",
    },
  });
  expect(createRes.statusCode).toBe(202);
  const { proposal_id: proposalId } = createRes.json() as { proposal_id: string };

  // Complete PREVIEW using in-process Edge
  expect(await h.edge.pollOnce()).toBe(true);
  const detail = await h.service.getProposalDetails(h.tenantAId, proposalId);
  expect(detail.proposal.status).toBe("PENDING_REVIEW");

  // Approve as MFA-verified reviewer
  const reviewer = await h.loginAndCsrf("reviewer");
  const approveRes = await h.app.inject({
    method: "POST",
    url: `/v1/change-proposals/${proposalId}/approve`,
    headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
    payload: {
      preview_digest: detail.proposal.preview_digest,
      policy_version: detail.proposal.policy_version,
      reason: "Approved for restart recovery test",
    },
  });
  expect(approveRes.statusCode).toBe(200);

  // Queue APPLY task
  const applyRes = await h.app.inject({
    method: "POST",
    url: `/v1/change-proposals/${proposalId}/apply`,
    headers: agentHeader,
    payload: {},
  });
  expect(applyRes.statusCode).toBe(202);

  return { proposalId, previewDigest: detail.proposal.preview_digest! };
}

describe("DRR-1 (R1 + R2): Real OS Process-Termination Restart Recovery & Completion Idempotency", () => {
  const harnesses: FullPilotHarness[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function childEnvFor(
    h: FullPilotHarness,
    cpUrl: string,
    localDbPath: string,
    overrides: Partial<Record<string, string>> = {}
  ): Record<string, string> {
    const preimageKeyHex = h.preimageKeysById[h.preimageKeyId].toString("hex");
    return {
      HANDRAIL_TEST_CP_URL: cpUrl,
      HANDRAIL_TEST_EDGE_TOKEN: "edge-tok-test-secret",
      HANDRAIL_TEST_EDGE_ID: h.edgeId,
      HANDRAIL_TEST_TENANT_ID: h.tenantAId,
      HANDRAIL_TEST_ENV_ID: h.stagingEnvId,
      HANDRAIL_TEST_TARGET_DB: h.targetHandle.path,
      HANDRAIL_TEST_EDGE_LOCAL_DB: localDbPath,
      HANDRAIL_TEST_PREIMAGE_KEY_HEX: preimageKeyHex,
      HANDRAIL_TEST_NOW_ISO: h.clock.nowIso(),
      ...overrides,
    };
  }

  it("R2-P1: Edge OS crash AFTER target commit and BEFORE local outbox recovers from target receipt with zero duplicate mutations", async () => {
    const h = await createFullPilotHarness("drr1-post-commit-crash");
    harnesses.push(h);
    const dir = mkdtempSync(join(tmpdir(), "handrail-r2-p1-"));
    tempDirs.push(dir);
    const childLocalDb = join(dir, "edge-local.sqlite");

    const { proposalId } = await createApprovedApplyingProposal(h, "cus_101", "priority", "r2-p1");
    const cpUrl = await h.app.listen({ host: "127.0.0.1", port: 0 });
    const sharedEdgeId = h.edgeId;

    // Child 1: commits target UPDATE + handrail_execution_receipt, then dies with exit 137 BEFORE local completion outbox
    const crashed = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "execute_once",
        HANDRAIL_TEST_CRASH_AT: "after_target_commit_before_local_outbox",
      })
    );
    expect(crashed.exitCode).toBe(137);
    expect(crashed.stderr).toContain("SIMULATED_CRASH_AT=after_target_commit_before_local_outbox");

    // Verify target already committed ONCE, while CP still sees APPLYING and Edge journal holds target_intent_persisted
    const midRow = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(midRow[0].support_tier).toBe("priority");
    expect(Number(midRow[0].version)).toBe(2);
    const midReceipts = h.queryTarget("SELECT receipt_id FROM handrail_execution_receipt WHERE proposal_id = ?", [proposalId]);
    expect(midReceipts).toHaveLength(1);
    expect((await h.service.getProposalDetails(h.tenantAId, proposalId)).proposal.status).toBe("APPLYING");

    const inspectStore = new EdgeLocalStore(childLocalDb);
    expect(inspectStore.getSchemaVersion()).toBe(2);
    expect(inspectStore.listOutbox()).toHaveLength(0);
    const incomplete = inspectStore.listIncompleteJournals();
    expect(incomplete).toHaveLength(1);
    expect(incomplete[0].stage).toBe("target_intent_persisted");
    expect(incomplete[0].effect_state).toBe("commit_unknown");
    inspectStore.close();

    // Child 2: fresh OS process restarts against the SAME persistent Edge SQLite -> recovers receipt & delivers APPLIED
    const recovered = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "recover_only",
        HANDRAIL_TEST_CRASH_AT: "none",
      })
    );
    expect(recovered.exitCode, recovered.stderr).toBe(0);
    const parsed = JSON.parse(recovered.stdout.trim()) as {
      recovery: { recoveredFromReceipt: number; flushedOutbox: number; unresolvedCount: number };
      metrics: { pendingOutboxCount: number; recoveryCompleted: boolean };
    };
    expect(parsed.recovery.recoveredFromReceipt).toBe(1);
    expect(parsed.recovery.flushedOutbox).toBe(1);
    expect(parsed.recovery.unresolvedCount).toBe(0);
    expect(parsed.metrics.pendingOutboxCount).toBe(0);
    expect(parsed.metrics.recoveryCompleted).toBe(true);

    // Control Plane converged to APPLIED, target STILL has exactly 1 receipt and version 2 (zero duplicate apply!)
    const finalDetail = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(finalDetail.proposal.status).toBe("APPLIED");
    expect(finalDetail.executions).toHaveLength(1);
    const finalReceipts = h.queryTarget("SELECT receipt_id FROM handrail_execution_receipt WHERE proposal_id = ?", [proposalId]);
    expect(finalReceipts).toHaveLength(1);
    const finalCustomer = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(finalCustomer[0].support_tier).toBe("priority");
    expect(Number(finalCustomer[0].version)).toBe(2);
  }, 30_000);

  it("R1+R2-P2: Late receipt-bearing completion AFTER lease expiry & reaper dead-letter is strictly validated, supersedes pending RECONCILE, and rejects forged tokens/digests", async () => {
    const h = await createFullPilotHarness("drr1-late-receipt-reaper");
    harnesses.push(h);
    const dir = mkdtempSync(join(tmpdir(), "handrail-r2-p2-"));
    tempDirs.push(dir);
    const childLocalDb = join(dir, "edge-local.sqlite");

    const { proposalId } = await createApprovedApplyingProposal(h, "cus_101", "priority", "r2-p2");
    const cpUrl = await h.app.listen({ host: "127.0.0.1", port: 0 });
    const sharedEdgeId = h.edgeId;

    // Child 1 commits target then crashes before local outbox
    const crashed = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "execute_once",
        HANDRAIL_TEST_CRASH_AT: "after_target_commit_before_local_outbox",
      })
    );
    expect(crashed.exitCode).toBe(137);

    // Inspect original lease from journal before advancing clock
    const jStore = new EdgeLocalStore(childLocalDb);
    const origJournal = jStore.listIncompleteJournals()[0];
    jStore.close();
    expect(origJournal).toBeTruthy();

    // Advance Control Plane clock past 15s lease TTL and run WorkersRuntime sweeper -> original outbox becomes dead_letter & RECONCILE queued!
    h.clock.advanceByMs(25_000);
    const workers = new WorkersRuntime({ store: h.store, now: () => h.clock.nowDate() });
    const sweep = await workers.runSweeperOnce();
    expect(sweep.reconciliationQueued).toBe(1);

    const deadOutbox = await h.store.getOutboxByLease(h.tenantAId, origJournal.lease_id);
    expect(deadOutbox?.delivery_state).toBe("dead_letter");

    // Negative check 1: Forged lease_token on late receipt MUST fail closed (409 STATE_CONFLICT)
    const targetReceiptRow = h.queryTarget(
      "SELECT receipt_id, effect_digest, affected_count FROM handrail_execution_receipt WHERE proposal_id = ?",
      [proposalId]
    )[0];
    await expect(
      h.service.edgeCompleteWork(
        h.tenantAId,
        {
          lease_id: origJournal.lease_id,
          lease_token: "forged-token",
          epoch: origJournal.epoch,
          proposal_id: proposalId,
          task_type: "APPLY",
          outcome: "APPLIED",
          receipt: {
            receiptId: String(targetReceiptRow.receipt_id),
            proposalId,
            kind: "apply",
            requestDigest: origJournal.request_digest,
            targetSetDigest: "tsd-test",
            effectDigest: String(targetReceiptRow.effect_digest),
            affectedCount: Number(targetReceiptRow.affected_count),
            leaseId: origJournal.lease_id,
            epoch: origJournal.epoch,
            actionVersion: origJournal.action_version,
            policyVersion: origJournal.policy_version,
            appliedValues: { support_tier: "priority" },
            executedAt: h.clock.nowIso(),
          },
        },
        { edgeId: sharedEdgeId, environmentId: h.stagingEnvId, shadowOnly: false }
      )
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    // Negative check 2: Receipt with mismatched requestDigest MUST fail closed (409 DIGEST_MISMATCH)
    await expect(
      h.service.edgeCompleteWork(
        h.tenantAId,
        {
          lease_id: origJournal.lease_id,
          lease_token: origJournal.lease_token ?? undefined,
          epoch: origJournal.epoch,
          proposal_id: proposalId,
          task_type: "APPLY",
          outcome: "APPLIED",
          receipt: {
            receiptId: String(targetReceiptRow.receipt_id),
            proposalId,
            kind: "apply",
            requestDigest: "0".repeat(64),
            targetSetDigest: "tsd-test",
            effectDigest: String(targetReceiptRow.effect_digest),
            affectedCount: Number(targetReceiptRow.affected_count),
            leaseId: origJournal.lease_id,
            epoch: origJournal.epoch,
            actionVersion: origJournal.action_version,
            policyVersion: origJournal.policy_version,
            appliedValues: { support_tier: "priority" },
            executedAt: h.clock.nowIso(),
          },
        },
        { edgeId: sharedEdgeId, environmentId: h.stagingEnvId, shadowOnly: false }
      )
    ).rejects.toMatchObject({ code: "DIGEST_MISMATCH" });

    // Child 2 restarts with SAME persistent Edge SQLite -> recovers real receipt and delivers late completion!
    const recovered = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "recover_only",
        HANDRAIL_TEST_CRASH_AT: "none",
        HANDRAIL_TEST_NOW_ISO: h.clock.nowIso(),
      })
    );
    expect(recovered.exitCode, recovered.stderr).toBe(0);
    const parsed = JSON.parse(recovered.stdout.trim()) as {
      recovery: { recoveredFromReceipt: number; flushedOutbox: number };
    };
    expect(parsed.recovery.recoveredFromReceipt).toBe(1);
    expect(parsed.recovery.flushedOutbox).toBe(1);

    // Control Plane accepted late receipt -> APPLIED, reconciliation_required=false, competing pending RECONCILE superseded!
    const detail = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(detail.proposal.status).toBe("APPLIED");
    expect(detail.proposal.reconciliation_required).toBe(false);
    expect(detail.executions).toHaveLength(1);

    const pendingReconciles = h.cpDb
      .prepare(
        `SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? AND proposal_id = ? AND task_type = 'RECONCILE' AND delivery_state = 'pending'`
      )
      .get(h.tenantAId, proposalId) as { cnt: number };
    expect(Number(pendingReconciles.cnt)).toBe(0);
  }, 30_000);

  it("R2-P3: Edge OS crash BEFORE target commit NEVER blindly re-executes APPLY; emits RECONCILIATION_REQUIRED instead", async () => {
    const h = await createFullPilotHarness("drr1-pre-commit-crash");
    harnesses.push(h);
    const dir = mkdtempSync(join(tmpdir(), "handrail-r2-p3-"));
    tempDirs.push(dir);
    const childLocalDb = join(dir, "edge-local.sqlite");

    const { proposalId } = await createApprovedApplyingProposal(h, "cus_101", "priority", "r2-p3");
    const cpUrl = await h.app.listen({ host: "127.0.0.1", port: 0 });
    const sharedEdgeId = h.edgeId;

    // Child 1 persists journal target_intent_persisted and dies BEFORE calling adapter.apply()
    const crashed = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "execute_once",
        HANDRAIL_TEST_CRASH_AT: "after_journal_intent_before_target",
      })
    );
    expect(crashed.exitCode).toBe(137);

    // Target is completely untouched (zero writes, zero receipts)
    expect(h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"])[0]).toMatchObject({
      support_tier: "standard",
      version: 1,
    });
    expect(h.queryTarget("SELECT receipt_id FROM handrail_execution_receipt WHERE proposal_id = ?", [proposalId])).toHaveLength(0);

    // Child 2 restarts -> recoverOnStartup() checks receipt, finds NONE, MUST NOT call apply(), emits RECONCILIATION_REQUIRED!
    const recovered = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "recover_only",
        HANDRAIL_TEST_CRASH_AT: "none",
      })
    );
    expect(recovered.exitCode, recovered.stderr).toBe(0);
    const parsed = JSON.parse(recovered.stdout.trim()) as {
      recovery: { recoveredFromReceipt: number; flaggedForReconciliation: number; flushedOutbox: number };
    };
    expect(parsed.recovery.recoveredFromReceipt).toBe(0);
    expect(parsed.recovery.flaggedForReconciliation).toBe(1);
    expect(parsed.recovery.flushedOutbox).toBe(1);

    // Target MUST STILL be untouched — zero blind mutation on restart!
    expect(h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"])[0]).toMatchObject({
      support_tier: "standard",
      version: 1,
    });
    const detail = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(detail.proposal.status).toBe("APPLYING");
    expect(detail.proposal.reconciliation_required).toBe(true);
  }, 30_000);

  it("R1+R2-P4: Edge crash AFTER local outbox flush recovery + lost CP HTTP response idempotent replay + conflicting payload 409 IDEMPOTENCY_CONFLICT", async () => {
    const h = await createFullPilotHarness("drr1-outbox-idem");
    harnesses.push(h);
    const dir = mkdtempSync(join(tmpdir(), "handrail-r2-p4-"));
    tempDirs.push(dir);
    const childLocalDb = join(dir, "edge-local.sqlite");

    const { proposalId } = await createApprovedApplyingProposal(h, "cus_102", "priority", "r2-p4");
    const cpUrl = await h.app.listen({ host: "127.0.0.1", port: 0 });
    const sharedEdgeId = h.edgeId;

    // Child 1 persists completion outbox locally and dies BEFORE sending HTTP completion to Control Plane
    const crashed = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "execute_once",
        HANDRAIL_TEST_CRASH_AT: "after_local_outbox_before_cp_flush",
      })
    );
    expect(crashed.exitCode).toBe(137);

    // Capture exact persisted completion payload before Child 2 flushes it
    const storeBefore = new EdgeLocalStore(childLocalDb);
    const pendingItems = storeBefore.listOutbox();
    expect(pendingItems).toHaveLength(1);
    const exactPayload = JSON.parse(pendingItems[0].payload_json) as Record<string, unknown>;
    storeBefore.close();

    // Child 2 restarts -> flushes durable outbox -> CP transitions to APPLIED
    const recovered = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, childLocalDb, {
        HANDRAIL_TEST_EDGE_ID: sharedEdgeId,
        HANDRAIL_TEST_MODE: "recover_only",
        HANDRAIL_TEST_CRASH_AT: "none",
      })
    );
    expect(recovered.exitCode, recovered.stderr).toBe(0);
    const detailAfter1 = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(detailAfter1.proposal.status).toBe("APPLIED");
    const auditCountAfter1 = (await h.store.getAuditEvents(h.tenantAId, proposalId)).length;

    // Simulate lost HTTP response after CP commit: replay EXACT SAME payload -> 200 idempotent_replay, ZERO extra audit/executions!
    const replayRes = await h.app.inject({
      method: "POST",
      url: "/edge/v1/work/complete",
      headers: { authorization: "Bearer edge-tok-test-secret" },
      payload: exactPayload,
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json()).toMatchObject({ proposal_id: proposalId, status: "APPLIED", idempotent_replay: true });
    expect((await h.store.getAuditEvents(h.tenantAId, proposalId)).length).toBe(auditCountAfter1);
    expect((await h.service.getProposalDetails(h.tenantAId, proposalId)).executions).toHaveLength(1);

    // Replay SAME (outbox_id, epoch) with CONFLICTING outcome -> 409 IDEMPOTENCY_CONFLICT + security audit event!
    const conflictRes = await h.app.inject({
      method: "POST",
      url: "/edge/v1/work/complete",
      headers: { authorization: "Bearer edge-tok-test-secret" },
      payload: { ...exactPayload, outcome: "FAILED", receipt: undefined, error_code: "INTERNAL_ERROR" },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe("IDEMPOTENCY_CONFLICT");

    const eventsAfterConflict = await h.store.getAuditEvents(h.tenantAId, proposalId);
    expect(eventsAfterConflict.some((e) => e.event_type === "edge.completion_idempotency_conflict")).toBe(true);
    expect((await h.service.getProposalDetails(h.tenantAId, proposalId)).proposal.status).toBe("APPLIED");
  }, 30_000);

  it("R1+R2-P5: Bounded reaper deduplicates RECONCILE & escalates to operator_intervention_required, corrupt Edge SQLite fails closed, and CP restart preserves pending proposals", async () => {
    const h = await createFullPilotHarness("drr1-reaper-corrupt-cp");
    harnesses.push(h);
    const dir = mkdtempSync(join(tmpdir(), "handrail-r2-p5-"));
    tempDirs.push(dir);

    // 1. Corrupt local Edge SQLite file MUST fail closed and preserve exact bytes on disk (never overwrite/recreate!)
    const corruptPath = join(dir, "corrupt-edge.sqlite");
    const corruptBytes = Buffer.from("THIS IS NOT A VALID SQLITE DATABASE FILE - CORRUPTED DISK SECTOR");
    writeFileSync(corruptPath, corruptBytes);
    expect(() => new EdgeLocalStore(corruptPath)).toThrow();
    expect(readFileSync(corruptPath).equals(corruptBytes)).toBe(true);

    // 2. Control Plane stops before dispatch -> restartProcesses() preserves pending proposal durably
    const createBeforeRestart = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "r1-cp-restart-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Survive CP restart before dispatch",
        mode: "shadow",
      },
    });
    expect(createBeforeRestart.statusCode).toBe(202);
    const { proposal_id: durablePropId } = createBeforeRestart.json() as { proposal_id: string };

    await h.restartProcesses();
    expect(await h.edge.pollOnce()).toBe(true);
    const afterRestart = await h.service.getProposalDetails(h.tenantAId, durablePropId);
    expect(afterRestart.proposal.status).toBe("PROPOSED");
    expect(afterRestart.proposal.preview_digest).toBeTruthy();

    // 3. Bounded reaper: stale APPLY & RECONCILE leases NEVER re-queue APPLY, deduplicate RECONCILE, and escalate at max attempts
    const { proposalId } = await createApprovedApplyingProposal(h, "cus_102", "priority", "r1-reaper-bound");
    const applyClaim = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-lost-1", 5_000);
    expect(applyClaim?.task_type).toBe("APPLY");

    // Attempt 1 expired -> queued RECONCILE #1
    h.clock.advanceByMs(10_000);
    const s1 = await h.store.sweepExpiredAndStale({
      tenantId: h.tenantAId,
      nowIso: h.clock.nowIso(),
      reconcileRetryDelayMs: 1_000,
      maxReconciliationAttempts: 2,
    });
    expect(s1.reconciliationIds).toEqual([proposalId]);

    // Running sweep again immediately does NOT create duplicate RECONCILE rows
    const s1Dup = await h.store.sweepExpiredAndStale({
      tenantId: h.tenantAId,
      nowIso: h.clock.nowIso(),
      reconcileRetryDelayMs: 1_000,
      maxReconciliationAttempts: 2,
    });
    expect(s1Dup.reconciliationIds).toEqual([]);

    // Claim RECONCILE #1 and let it expire -> queued RECONCILE #2
    h.clock.advanceByMs(5_000);
    const r1Claim = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-lost-2", 5_000);
    expect(r1Claim?.task_type).toBe("RECONCILE");
    h.clock.advanceByMs(10_000);
    const s2 = await h.store.sweepExpiredAndStale({
      tenantId: h.tenantAId,
      nowIso: h.clock.nowIso(),
      reconcileRetryDelayMs: 1_000,
      maxReconciliationAttempts: 2,
    });
    expect(s2.reconciliationIds).toEqual([proposalId]);

    // Claim RECONCILE #2 and let it expire -> exceeds maxReconciliationAttempts (2) -> escalates to operator_intervention_required!
    h.clock.advanceByMs(10_000);
    const r2Claim = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-lost-3", 5_000);
    expect(r2Claim?.task_type).toBe("RECONCILE");
    h.clock.advanceByMs(10_000);
    const s3 = await h.store.sweepExpiredAndStale({
      tenantId: h.tenantAId,
      nowIso: h.clock.nowIso(),
      reconcileRetryDelayMs: 1_000,
      maxReconciliationAttempts: 2,
    });
    expect(s3.reconciliationIds).toEqual([]);
    expect(s3.operatorRequiredIds).toEqual([proposalId]);

    // Verify zero new pending APPLY or RECONCILE tasks exist and proposal.operator_intervention_required is true!
    const finalProp = (await h.service.getProposalDetails(h.tenantAId, proposalId)).proposal;
    expect(finalProp.operator_intervention_required).toBe(true);
    const pendingTasks = h.cpDb
      .prepare(`SELECT task_type FROM outbox_events WHERE tenant_id = ? AND proposal_id = ? AND delivery_state = 'pending'`)
      .all(h.tenantAId, proposalId) as Array<{ task_type: string }>;
    expect(pendingTasks).toHaveLength(0);
    const applyTaskCount = h.cpDb
      .prepare(`SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? AND proposal_id = ? AND task_type = 'APPLY'`)
      .get(h.tenantAId, proposalId) as { cnt: number };
    expect(Number(applyTaskCount.cnt)).toBe(1); // NEVER blindly re-queued APPLY!

    // 4. Post-restart security boundary check: shadowOnly Edge refuses mutation recovery & persists quarantined state
    const shadowLocalPath = join(dir, "shadow-edge.sqlite");
    const shadowStore = new EdgeLocalStore(shadowLocalPath);
    shadowStore.acceptAssignmentAtomic({
      leaseId: "11111111-1111-4111-8111-111111111111",
      tenantId: h.tenantAId,
      environmentId: h.stagingEnvId,
      edgeId: h.edgeId,
      proposalId,
      taskType: "APPLY",
      epoch: 1,
      nonce: "shadow-nonce-1",
      assignmentDigest: "a".repeat(64),
      assignmentJson: "{}",
      requestDigest: "b".repeat(64),
      actionName: "customer.set_support_tier",
      actionVersion: 1,
      policyVersion: 1,
      leaseToken: "tok",
      expiresAt: "2099-01-01T00:00:00.000Z",
      nowIso: h.clock.nowIso(),
    });
    shadowStore.close();

    const cpUrl = await h.app.listen({ host: "127.0.0.1", port: 0 });
    const shadowChild = await runEdgeChildProcess(
      childEnvFor(h, cpUrl, shadowLocalPath, {
        HANDRAIL_TEST_MODE: "recover_only",
        HANDRAIL_TEST_CRASH_AT: "none",
        HANDRAIL_TEST_SHADOW_ONLY: "1",
      })
    );
    expect(shadowChild.exitCode, shadowChild.stderr).toBe(0);
    const shadowReport = JSON.parse(shadowChild.stdout.trim()) as {
      recovery: { recoveredFromReceipt: number; flaggedForReconciliation: number };
      journals: Array<{ stage: string }>;
    };
    expect(shadowReport.recovery.recoveredFromReceipt).toBe(0);
    expect(shadowReport.journals[0].stage).toBe("quarantined");
  }, 30_000);
});
