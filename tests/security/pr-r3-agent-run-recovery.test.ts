import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { HandrailTelemetry } from "@handrail/observability";
import { WorkersRuntime } from "@handrail/workers";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("WP-R3: Durable Agent-Run Leasing, Atomic Checkpoints, Integrity & Recovery", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  async function createRun(harness: FullPilotHarness, limits?: Record<string, number>) {
    const res = await harness.app.inject({
      method: "POST",
      url: "/v1/agent-runs",
      headers: { authorization: `Bearer ${harness.agentToken}` },
      payload: {
        environment: "staging",
        objective: "Verify customer support tier upgrade safely",
        allowed_actions: ["customer.set_support_tier"],
        ...(limits ? { limits } : {}),
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { run: { id: string; status: string } }).run;
  }

  it("R3.1: fences multi-worker leases, recovers expired running runs from durable checkpoints via runCoordinatorOnce, and rejects stale-epoch workers", async () => {
    h = await createFullPilotHarness("r3-lease-fencing");
    const telemetry = new HandrailTelemetry();
    const workers = new WorkersRuntime({
      store: h.store,
      telemetry,
      now: () => h!.clock.nowDate(),
    });
    const run = await createRun(h);

    // 1. Worker 1 claims queued run -> epoch 1, lease_token returned once, lease_token_hash never leaked
    const claim1 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "worker-1", lease_ttl_ms: 15_000, runtime_version: "1.0.0" },
    });
    expect(claim1.statusCode).toBe(200);
    const lease1 = claim1.json() as {
      run: Record<string, unknown>;
      lease_token: string;
      lease_epoch: number;
      recovered: boolean;
      checkpoint: unknown;
    };
    expect(lease1.lease_epoch).toBe(1);
    expect(lease1.lease_token).toMatch(/^hr_rl_/);
    expect(lease1.recovered).toBe(false);
    expect(lease1.checkpoint).toBeNull();
    expect(lease1.run).not.toHaveProperty("lease_token_hash");

    // 2. Worker 2 MUST NOT steal active unexpired lease
    const stealAttempt = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "worker-2", lease_ttl_ms: 15_000 },
    });
    expect(stealAttempt.statusCode).toBe(409);

    // 3. Worker 1 starts attempt & atomically commits Step 0 checkpoint
    const att0 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/attempts`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "worker-1",
        lease_epoch: 1,
        lease_token: lease1.lease_token,
        step_index: 0,
        logical_action_name: "fetch_customer_context",
        kind: "tool",
        side_effect_capable: false,
        input_redacted: { customer_id: "cus_101" },
      },
    });
    expect(att0.statusCode).toBe(201);
    const attempt0Id = (att0.json() as { attempt: { id: string } }).attempt.id;

    const commit0 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "worker-1",
        lease_epoch: 1,
        lease_token: lease1.lease_token,
        step_index: 0,
        expected_prev_checkpoint_digest: null,
        attempt_id: attempt0Id,
        kind: "tool",
        input_redacted: { customer_id: "cus_101" },
        output_redacted: { current_tier: "standard" },
        current_node_id: "inspect_customer",
        next_node_id: "propose_upgrade",
        state_redacted: { customer_id: "cus_101", verified_tier: "standard" },
        usage_delta: { input_tokens: 120, output_tokens: 45, cost_micros: 500, tool_calls: 1, proposals_created: 0 },
        next_status: "running",
        lease_ttl_ms: 15_000,
      },
    });
    expect(commit0.statusCode).toBe(200);
    const cp0 = commit0.json() as {
      idempotent: boolean;
      run: { current_step: number; last_checkpoint_digest: string };
      checkpoint: { id: string; state_digest: string; next_node_id: string };
    };
    expect(cp0.idempotent).toBe(false);
    expect(cp0.run.current_step).toBe(1);
    expect(cp0.checkpoint.next_node_id).toBe("propose_upgrade");

    // 4. Simulate Worker 1 crash: advance clock past 15s lease TTL (still well within 300s wall-clock deadline)
    h.clock.advanceByMs(20_000);

    // 5. Run Coordinator marks the run recoverable instead of expiring it!
    const coord = await workers.runCoordinatorOnce();
    expect(coord.acquired).toBe(true);
    expect(coord.expiredRuns).toBe(0);
    expect(coord.recoverableRuns).toBe(1);
    expect(telemetry.toPrometheusText()).toContain('handrail_agent_run_recovery_total{result="recoverable"} 1');

    // 6. Worker 2 claims recovered run -> epoch 2 + verified Step 0 checkpoint returned
    const claim2 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "worker-2", lease_ttl_ms: 20_000, runtime_version: "1.0.0" },
    });
    expect(claim2.statusCode).toBe(200);
    const lease2 = claim2.json() as {
      lease_token: string;
      lease_epoch: number;
      recovered: boolean;
      checkpoint: { id: string; state_digest: string; next_node_id: string } | null;
    };
    expect(lease2.lease_epoch).toBe(2);
    expect(lease2.recovered).toBe(true);
    expect(lease2.checkpoint?.id).toBe(cp0.checkpoint.id);
    expect(lease2.checkpoint?.state_digest).toBe(cp0.checkpoint.state_digest);

    // 7. Stale Worker 1 wakes up -> heartbeat, attempt, AND commit MUST ALL be fenced off (409)
    const staleHb = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/heartbeat`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "worker-1", lease_epoch: 1, lease_token: lease1.lease_token },
    });
    expect(staleHb.statusCode).toBe(409);

    const staleCommit = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "worker-1",
        lease_epoch: 1,
        lease_token: lease1.lease_token,
        step_index: 1,
        expected_prev_checkpoint_digest: cp0.checkpoint.state_digest,
        kind: "system",
        current_node_id: "stale_node",
        next_status: "completed",
      },
    });
    expect(staleCommit.statusCode).toBe(409);

    // 8. Worker 2 completes Step 1 cleanly using Step 0 checkpoint digest
    const commit1 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "worker-2",
        lease_epoch: 2,
        lease_token: lease2.lease_token,
        step_index: 1,
        expected_prev_checkpoint_digest: cp0.checkpoint.state_digest,
        kind: "system",
        current_node_id: "propose_upgrade",
        next_node_id: null,
        state_redacted: { customer_id: "cus_101", done: true },
        usage_delta: { input_tokens: 80, output_tokens: 20, cost_micros: 200, tool_calls: 0, proposals_created: 1 },
        next_status: "completed",
      },
    });
    expect(commit1.statusCode).toBe(200);
    expect(commit1.json().run.status).toBe("completed");
    expect(commit1.json().run.usage.steps).toBe(2);
    expect(commit1.json().run.usage.input_tokens).toBe(200);

    // 9. Details endpoint exposes steps, attempts, latest_checkpoint, trajectory and NEVER lease_token_hash
    const detail = await h.app.inject({
      method: "GET",
      url: `/v1/agent-runs/${run.id}`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json() as {
      run: Record<string, unknown>;
      steps: unknown[];
      attempts: Array<{ status: string }>;
      trajectory: unknown[];
    };
    expect(body.run).not.toHaveProperty("lease_token_hash");
    expect(body.steps).toHaveLength(2);
    expect(body.attempts).toHaveLength(1);
    expect(body.attempts[0]!.status).toBe("committed");
    expect(body.trajectory).toHaveLength(2);
  });

  it("R3.2: enforces idempotent checkpoint replay, blocks conflicting overwrite, blocks raw secrets in checkpoints, and enforces budget caps", async () => {
    h = await createFullPilotHarness("r3-immutability-secrets");
    const run = await createRun(h, { max_cost_micros: 1_000, max_steps: 4 });

    const claim = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w-sec", lease_ttl_ms: 30_000 },
    });
    const { lease_token, lease_epoch } = claim.json() as { lease_token: string; lease_epoch: number };

    // 1. Rejects live credentials / private keys / DB URLs in checkpoint payloads (WP-R3 §C4)
    for (const leakedState of [
      { raw_tok: "hr_ag_livekey1234567890" },
      { conn: "postgresql://admin:secret@db.internal:5432/prod" },
      { client_secret: "plain-oidc-secret" },
      { pem: "-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----" },
    ]) {
      const leakRes = await h.app.inject({
        method: "POST",
        url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
        headers: { authorization: `Bearer ${h.agentToken}` },
        payload: {
          worker_id: "w-sec",
          lease_epoch,
          lease_token,
          step_index: 0,
          expected_prev_checkpoint_digest: null,
          kind: "tool",
          current_node_id: "n0",
          state_redacted: leakedState,
          next_status: "running",
        },
      });
      expect(leakRes.statusCode).toBe(400);
    }

    // 2. Rejects step exceeding max_cost_micros hard budget limit (429 RATE_LIMITED)
    const overBudget = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w-sec",
        lease_epoch,
        lease_token,
        step_index: 0,
        expected_prev_checkpoint_digest: null,
        kind: "model",
        current_node_id: "n0",
        state_redacted: { step: 0 },
        usage_delta: { input_tokens: 100, output_tokens: 50, cost_micros: 1_500, tool_calls: 0, proposals_created: 0 },
        next_status: "running",
      },
    });
    expect(overBudget.statusCode).toBe(429);

    // 3. Valid Step 0 commit
    const step0Payload = {
      worker_id: "w-sec",
      lease_epoch,
      lease_token,
      step_index: 0,
      expected_prev_checkpoint_digest: null,
      kind: "model" as const,
      current_node_id: "n0",
      next_node_id: "n1",
      state_redacted: { summary: "safe-redacted-state" },
      usage_delta: { input_tokens: 100, output_tokens: 40, cost_micros: 300, tool_calls: 0, proposals_created: 0 },
      next_status: "running" as const,
    };
    const okCommit = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: step0Payload,
    });
    expect(okCommit.statusCode).toBe(200);
    expect(okCommit.json().idempotent).toBe(false);

    // 4. Exact idempotent retry at step 0 succeeds without duplicating trajectory or usage
    const replay = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: step0Payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().idempotent).toBe(true);
    expect(replay.json().run.usage.cost_micros).toBe(300);

    // 5. Conflicting overwrite at step 0 with DIFFERENT state_redacted MUST FAIL CLOSED (422 DIGEST_MISMATCH)
    const conflict = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        ...step0Payload,
        state_redacted: { summary: "tampered-different-content" },
      },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("DIGEST_MISMATCH");
  });

  it("R3.3: quarantines tampered checkpoints and incompatible schema versions, and enforces MFA + RBAC on operator recovery resolution", async () => {
    h = await createFullPilotHarness("r3-tamper-compat");
    const owner = await h.loginAndCsrf("org_owner");
    const run = await createRun(h);

    // Seed a least-privilege developer to verify 403 on /recovery/resolve
    const devId = randomUUID();
    const devPw = "DevR3Pass!2027#";
    h.cpDb
      .prepare(
        `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
         VALUES (?, ?, 'r3-dev', 'developer', 'active', 1, ?, ?)`
      )
      .run(devId, h.tenantAId, bcrypt.hashSync(devPw, 6), h.clock.nowIso());
    const dev = await h.loginAndCsrf("r3-dev", devPw);

    const claim1 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w1", lease_ttl_ms: 10_000 },
    });
    const l1 = claim1.json() as { lease_token: string; lease_epoch: number };

    const c0 = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w1",
        lease_epoch: l1.lease_epoch,
        lease_token: l1.lease_token,
        step_index: 0,
        expected_prev_checkpoint_digest: null,
        kind: "tool",
        current_node_id: "step0",
        next_node_id: "step1",
        state_redacted: { step: 0, ok: true },
        next_status: "running",
        lease_ttl_ms: 10_000,
      },
    });
    expect(c0.statusCode).toBe(200);
    h.clock.advanceByMs(15_000);

    // 1. Incompatible worker schema version ([2] vs stored v1) -> quarantined to incompatible_checkpoint
    const incompatClaim = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w-v2-only", lease_ttl_ms: 10_000, supported_checkpoint_schema_versions: [2] },
    });
    expect(incompatClaim.statusCode).toBe(409);

    const afterIncompat = await h.store.getAgentRun(h.tenantAId, run.id);
    expect(afterIncompat?.recovery_state).toBe("incompatible_checkpoint");

    // Operator requeues so we can test direct checkpoint tamper quarantine next
    const devBlocked = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/recovery/resolve`,
      headers: { cookie: dev.cookieHeader, "x-csrf-token": dev.csrfToken },
      payload: { resolution: "requeue_from_checkpoint", reason: "Unauthorized dev attempt" },
    });
    expect(devBlocked.statusCode).toBe(403);

    const ownerRequeue = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/recovery/resolve`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { resolution: "requeue_from_checkpoint", reason: "Deployed compatible v1 worker pool" },
    });
    expect(ownerRequeue.statusCode).toBe(200);
    expect(ownerRequeue.json().run.recovery_state).toBe("none");

    // 2. Tamper directly with agent_checkpoints.snapshot_redacted_json in SQLite -> claim MUST fail closed with 422 & quarantine!
    h.cpDb
      .prepare(`UPDATE agent_checkpoints SET snapshot_redacted_json = ? WHERE tenant_id = ? AND run_id = ?`)
      .run(JSON.stringify({ hacked: true }), h.tenantAId, run.id);

    const tamperClaim = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w2", lease_ttl_ms: 10_000 },
    });
    expect(tamperClaim.statusCode).toBe(409);
    expect(tamperClaim.json().error.code).toBe("DIGEST_MISMATCH");

    const afterTamper = await h.store.getAgentRun(h.tenantAId, run.id);
    expect(afterTamper?.recovery_state).toBe("operator_required");

    // Owner aborts compromised run cleanly
    const ownerAbort = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/recovery/resolve`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { resolution: "abort_run", reason: "Confirmed checkpoint tampering during incident review" },
    });
    expect(ownerAbort.statusCode).toBe(200);
    expect(ownerAbort.json().run.status).toBe("failed");
  });

  it("R3.4: enforces step idempotency conflicts, quarantines ambiguous provider_call_unknown attempts, and preserves waiting_approval / paused / cancelling / expired gates", async () => {
    h = await createFullPilotHarness("r3-status-and-provider-ambiguity");
    const owner = await h.loginAndCsrf("org_owner");
    const workers = new WorkersRuntime({ store: h.store, now: () => h!.clock.nowDate() });

    // --- A. Provider call ambiguity + idempotency conflict ---
    const runA = await createRun(h);
    const claimA = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w-llm", lease_ttl_ms: 10_000 },
    });
    const lA = claimA.json() as { lease_token: string; lease_epoch: number };

    const attStart = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/attempts`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w-llm",
        lease_epoch: lA.lease_epoch,
        lease_token: lA.lease_token,
        step_index: 0,
        logical_action_name: "llm_plan_tier_change",
        kind: "model",
        idempotency_key: "stable-llm-key-001",
        input_redacted: { prompt_hash: "abc123" },
        provider: "anthropic",
        model: "claude-sonnet",
      },
    });
    expect(attStart.statusCode).toBe(201);
    const attId = (attStart.json() as { attempt: { id: string; status: string } }).attempt.id;
    expect(attStart.json().attempt.status).toBe("provider_call_started");

    // Idempotent replay with same input returns 200
    const attReplay = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/attempts`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w-llm",
        lease_epoch: lA.lease_epoch,
        lease_token: lA.lease_token,
        step_index: 0,
        logical_action_name: "llm_plan_tier_change",
        kind: "model",
        idempotency_key: "stable-llm-key-001",
        input_redacted: { prompt_hash: "abc123" },
      },
    });
    expect(attReplay.statusCode).toBe(200);
    expect(attReplay.json().idempotent).toBe(true);

    // Same key + CHANGED input -> 409 IDEMPOTENCY_CONFLICT!
    const attConflict = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/attempts`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w-llm",
        lease_epoch: lA.lease_epoch,
        lease_token: lA.lease_token,
        step_index: 0,
        logical_action_name: "llm_plan_tier_change",
        kind: "model",
        idempotency_key: "stable-llm-key-001",
        input_redacted: { prompt_hash: "DIFFERENT_PROMPT" },
      },
    });
    expect(attConflict.statusCode).toBe(409);
    expect(attConflict.json().error.code).toBe("IDEMPOTENCY_CONFLICT");

    // Mark ambiguous network failure -> provider_call_unknown, then expire lease
    const markUnknown = await h.app.inject({
      method: "PATCH",
      url: `/v1/agent-runs/${runA.id}/attempts/${attId}`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w-llm",
        lease_epoch: lA.lease_epoch,
        lease_token: lA.lease_token,
        status: "provider_call_unknown",
        recovery_disposition: "reconcile_external",
        error_code: "UPSTREAM_TIMEOUT",
      },
    });
    expect(markUnknown.statusCode).toBe(200);

    h.clock.advanceByMs(15_000);
    const coord1 = await workers.runCoordinatorOnce();
    expect(coord1.operatorRequiredRuns).toBe(1);
    expect((await h.store.getAgentRun(h.tenantAId, runA.id))?.recovery_state).toBe("operator_required");

    // Operator clears the ambiguous attempt and requeues -> new worker can now claim cleanly!
    const resolved = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/recovery/resolve`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        resolution: "requeue_from_checkpoint",
        reason: "Verified upstream provider did not bill or execute request",
        clear_attempt_ids: [attId],
      },
    });
    expect(resolved.statusCode).toBe(200);
    const reclaimA = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w-llm-2", lease_ttl_ms: 15_000 },
    });
    expect(reclaimA.statusCode).toBe(200);

    // --- B. waiting_approval gate MUST NEVER be bypassed by lease claim ---
    const commitWait = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/checkpoints/commit`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        worker_id: "w-llm-2",
        lease_epoch: reclaimA.json().lease_epoch,
        lease_token: reclaimA.json().lease_token,
        step_index: 0,
        expected_prev_checkpoint_digest: null,
        kind: "proposal",
        step_status: "waiting_approval",
        current_node_id: "await_human_approval",
        next_node_id: "post_approval",
        next_status: "waiting_approval",
      },
    });
    expect(commitWait.statusCode).toBe(200);
    expect(commitWait.json().run.status).toBe("waiting_approval");

    const bypassWait = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runA.id}/lease/claim`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { worker_id: "w-bypass", lease_ttl_ms: 15_000 },
    });
    expect(bypassWait.statusCode).toBe(409);

    // --- C. cancelling run recovers safely to failed without executing further steps ---
    const runC = await createRun(h);
    await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${runC.id}/cancel`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { reason: "Operator stop" },
    });
    const coordCancel = await workers.runCoordinatorOnce();
    expect(coordCancel.cancelledRecoveredRuns).toBe(1);
    expect((await h.store.getAgentRun(h.tenantAId, runC.id))?.status).toBe("failed");

    // --- D. Wall-clock deadline expiry terminates even runs with valid checkpoints ---
    h.clock.advanceByMs(400_000);
    const coordExpire = await workers.runCoordinatorOnce();
    expect(coordExpire.expiredRuns).toBeGreaterThanOrEqual(1);
    expect((await h.store.getAgentRun(h.tenantAId, runA.id))?.status).toBe("expired");
  });
});
