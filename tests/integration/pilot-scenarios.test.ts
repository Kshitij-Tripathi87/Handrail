import { afterEach, describe, expect, it } from "vitest";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Handrail End-to-End Pilot Scenarios (T01-T06, T10-T21)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  async function proposeAndPreview(harness: FullPilotHarness, body: Record<string, unknown>, idempotencyKey: string) {
    const res = await harness.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: {
        authorization: `Bearer ${harness.agentToken}`,
        "idempotency-key": idempotencyKey,
      },
      payload: body,
    });
    if (res.statusCode === 202 || res.statusCode === 200) {
      await harness.edge.pollOnce();
    }
    return res;
  }

  it("T01: Full happy-path live change proposal -> human approve -> apply -> receipt -> verified chain", async () => {
    h = await createFullPilotHarness("t01");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const proposeRes = await proposeAndPreview(
      h,
      {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "VIP onboarding SLA",
        mode: "live",
      },
      "idem-t01"
    );
    expect(proposeRes.statusCode).toBe(202);
    const { proposal_id } = proposeRes.json() as { proposal_id: string };

    const session = await h.loginAndCsrf("reviewer");
    const detailRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}`,
      headers: { cookie: session.cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    const details = detailRes.json() as {
      proposal: { status: string; preview_digest: string; policy_version: number };
      snapshot: { row_count: number; redacted_diff: Array<{ before: Record<string, unknown>; after: Record<string, unknown> }> };
    };
    expect(details.proposal.status).toBe("PENDING_REVIEW");
    expect(details.snapshot.row_count).toBe(1);
    expect(details.snapshot.redacted_diff[0].before.support_tier).toBe("standard");
    expect(details.snapshot.redacted_diff[0].after.support_tier).toBe("priority");

    const approveRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: {
        preview_digest: details.proposal.preview_digest,
        policy_version: details.proposal.policy_version,
        reason: "Verified support contract",
      },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().status).toBe("APPROVED");

    const applyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: agentHeader,
    });
    expect(applyRes.statusCode).toBe(202);

    const processed = await h.edge.pollOnce();
    expect(processed).toBe(true);

    const finalRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}`,
      headers: agentHeader,
    });
    expect(finalRes.json().proposal.status).toBe("APPLIED");

    const rows = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(rows[0]).toEqual({ support_tier: "priority", version: 2 });

    const receipts = h.queryTarget("SELECT kind, affected_count FROM handrail_execution_receipt WHERE proposal_id = ?", [
      proposal_id,
    ]);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toEqual({ kind: "apply", affected_count: 1 });

    const eventsRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/events`,
      headers: agentHeader,
    });
    expect(eventsRes.json().chain_valid).toEqual({ valid: true });
  });

  it("Shadow mode records redacted preview without ever entering approval or mutating target DB", async () => {
    h = await createFullPilotHarness("shadow");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const res = await proposeAndPreview(
      h,
      {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Shadow dry run",
        mode: "shadow",
      },
      "idem-shadow"
    );
    expect(res.statusCode).toBe(202);
    const { proposal_id } = res.json() as { proposal_id: string };

    const detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: agentHeader,
      })
    ).json();
    expect(detail.proposal.status).toBe("PROPOSED");
    expect(detail.snapshot.row_count).toBe(1);

    const session = await h.loginAndCsrf("reviewer");
    const approveErr = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: { preview_digest: detail.proposal.preview_digest, policy_version: detail.proposal.policy_version },
    });
    expect(approveErr.statusCode).toBe(409);

    const rows = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(rows[0]).toEqual({ support_tier: "standard", version: 1 });
  });

  it("T02 & T03 & T04 & T05 & T06: Unknown actions, strict schema checks, zero-match, row cap, and selector guards", async () => {
    h = await createFullPilotHarness("t02-t06");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    // T02: unregistered action rejected before persistence
    const t02 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-t02" },
      payload: {
        action_name: "customer.drop_table",
        environment: "staging",
        parameters: { customer_id: "cus_101" },
        mode: "live",
      },
    });
    expect(t02.statusCode).toBe(403);
    expect(t02.json().error.code).toBe("ACTION_NOT_ALLOWED");

    // T03a: unexpected top-level field -> 422 UNKNOWN_FIELD
    const t03a = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-t03a" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "live",
        raw_sql: "DELETE FROM customers",
      },
    });
    expect(t03a.statusCode).toBe(422);
    expect(t03a.json().error.code).toBe("UNKNOWN_FIELD");

    // T03b: invalid parameter enum -> 422 TYPE_MISMATCH
    const t03b = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-t03b" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "ultra_free" },
        mode: "live",
      },
    });
    expect(t03b.statusCode).toBe(422);

    // T04: zero match fails preview with FAILED, 0 writes
    const t04 = await proposeAndPreview(
      h,
      {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_missing", support_tier: "priority" },
        mode: "live",
      },
      "k-t04"
    );
    const t04Detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${t04.json().proposal_id}`,
        headers: agentHeader,
      })
    ).json();
    expect(t04Detail.proposal.status).toBe("FAILED");

    // T05 & T06: selector matching 2 rows violates max_rows=1 (ROW_LIMIT_EXCEEDED) & missing required unique selector fails 422
    const t06MissingSelector = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-t06-missing" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { support_tier: "priority" },
        mode: "live",
      },
    });
    expect(t06MissingSelector.statusCode).toBe(422);

    const t05 = await proposeAndPreview(
      h,
      {
        action_name: "customer.bulk_tier_test",
        environment: "staging",
        parameters: { support_tier: "priority" },
        mode: "live",
      },
      "k-t05"
    );
    const t05Detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${t05.json().proposal_id}`,
        headers: agentHeader,
      })
    ).json();
    expect(t05Detail.proposal.status).toBe("FAILED");
    const rows = h.queryTarget("SELECT support_tier FROM customers ORDER BY customer_id ASC");
    expect(rows.map((r) => r.support_tier)).toEqual(["standard", "standard"]);
  });

  it("T10 & T11: Idempotent replay returns same proposal; conflicting body returns 409 IDEMPOTENCY_CONFLICT", async () => {
    h = await createFullPilotHarness("t10-t11");
    const headers = {
      authorization: `Bearer ${h.agentToken}`,
      "idempotency-key": "same-key-101",
    };
    const body = {
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Retry safety",
      mode: "live",
    };

    const first = await h.app.inject({ method: "POST", url: "/v1/change-proposals", headers, payload: body });
    expect(first.statusCode).toBe(202);

    const replay = await h.app.inject({ method: "POST", url: "/v1/change-proposals", headers, payload: body });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().duplicate).toBe(true);
    expect(replay.json().proposal_id).toBe(first.json().proposal_id);

    const conflict = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers,
      payload: { ...body, parameters: { customer_id: "cus_102", support_tier: "priority" } },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("T12 & T13: Competing write after preview yields STALE at apply time with zero partial writes", async () => {
    h = await createFullPilotHarness("t12-t13");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const res = await proposeAndPreview(
      h,
      {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "live",
      },
      "k-t12"
    );
    const { proposal_id } = res.json() as { proposal_id: string };
    const session = await h.loginAndCsrf("reviewer");
    const detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: session.cookieHeader },
      })
    ).json();

    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: {
        preview_digest: detail.proposal.preview_digest,
        policy_version: detail.proposal.policy_version,
      },
    });

    // External operator bumps cus_101 watched column before Edge applies
    h.execTarget("UPDATE customers SET support_tier = 'priority', version = version + 1 WHERE customer_id = ?", [
      "cus_101",
    ]);

    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: agentHeader,
    });
    await h.edge.pollOnce();

    const after = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}`, headers: agentHeader })
    ).json();
    expect(after.proposal.status).toBe("STALE");
    expect(h.queryTarget("SELECT * FROM handrail_execution_receipt WHERE proposal_id = ?", [proposal_id])).toHaveLength(
      0
    );
    expect(h.queryTarget("SELECT version FROM customers WHERE customer_id = 'cus_101'")[0].version).toBe(2);
  });

  it("T14 & T15: Policy drift invalidates open approvals; human rejection is terminal", async () => {
    h = await createFullPilotHarness("t14-t15");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const p1 = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "live",
        },
        "k-t14"
      )
    ).json().proposal_id as string;

    const p2 = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_102", support_tier: "priority" },
          mode: "live",
        },
        "k-t15"
      )
    ).json().proposal_id as string;

    const reviewerSession = await h.loginAndCsrf("reviewer");
    const rejRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2}/reject`,
      headers: { cookie: reviewerSession.cookieHeader, "x-csrf-token": reviewerSession.csrfToken },
      payload: { reason: "Customer billing hold" },
    });
    expect(rejRes.statusCode).toBe(200);
    expect(rejRes.json().status).toBe("REJECTED");

    const applyRejected = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2}/apply`,
      headers: agentHeader,
    });
    expect(applyRejected.statusCode).toBe(409);

    // T14: Policy admin publishes policy v2 -> invalidates open p1 with policy_drift
    const policyAdmin = await h.loginAndCsrf("policy_admin");
    const pubRes = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: policyAdmin.cookieHeader, "x-csrf-token": policyAdmin.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-staging",
        version: 2,
        environment: "staging",
        valid_until: "2026-12-27T10:00:00.000Z",
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            decision: "require_approval",
            approver_role: "reviewer",
            approval_ttl_seconds: 900,
          },
        ],
      },
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.json().invalidated_proposal_ids).toContain(p1);

    const p1Detail = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${p1}`, headers: agentHeader })
    ).json();
    expect(p1Detail.proposal.status).toBe("REJECTED");
    expect(p1Detail.proposal.terminal_reason).toBe("policy_drift");
  });

  it("T16 & T17: Survives Control Plane + Edge process restart and supports conditional undo", async () => {
    h = await createFullPilotHarness("t16-t17");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const { proposal_id } = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "live",
        },
        "k-t16"
      )
    ).json() as { proposal_id: string };

    // Full restart mid-workflow while PENDING_REVIEW!
    await h.restartProcesses();

    // T16: Resubmitting with same idempotency key returns identical proposal_id
    const resumed = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-t16" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "live",
      },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().proposal_id).toBe(proposal_id);

    const session = await h.loginAndCsrf("reviewer");
    const detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: session.cookieHeader },
      })
    ).json();

    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: {
        preview_digest: detail.proposal.preview_digest,
        policy_version: detail.proposal.policy_version,
      },
    });

    await h.app.inject({ method: "POST", url: `/v1/change-proposals/${proposal_id}/apply`, headers: agentHeader });
    await h.edge.pollOnce();
    expect(h.queryTarget("SELECT support_tier FROM customers WHERE customer_id = 'cus_101'")[0].support_tier).toBe(
      "priority"
    );

    // Restart AGAIN to verify encrypted preimage in EdgeLocalStore survives restart for T17 undo
    await h.restartProcesses();
    const sessionAfterRestart = await h.loginAndCsrf("reviewer");

    const undoReq = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/undo`,
      headers: { cookie: sessionAfterRestart.cookieHeader, "x-csrf-token": sessionAfterRestart.csrfToken },
      payload: { reason: "Revert unintended VIP upgrade" },
    });
    expect(undoReq.statusCode).toBe(202);
    await h.edge.pollOnce();

    const finalDetail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: sessionAfterRestart.cookieHeader },
      })
    ).json();
    expect(finalDetail.proposal.status).toBe("UNDONE");

    const restored = h.queryTarget(
      "SELECT support_tier, email, phone, payment_reference FROM customers WHERE customer_id = 'cus_101'"
    )[0];
    expect(restored).toEqual({
      support_tier: "standard",
      email: "alice@acme.test",
      phone: "+1-555-0101",
      payment_reference: "pm_secret_101",
    });
  });

  it("T18: Conditional undo blocks cleanly (UNDO_BLOCKED) if changed column was edited afterwards", async () => {
    h = await createFullPilotHarness("t18");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const { proposal_id } = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "live",
        },
        "k-t18"
      )
    ).json() as { proposal_id: string };

    const session = await h.loginAndCsrf("reviewer");
    const detail = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: session.cookieHeader },
      })
    ).json();
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: {
        preview_digest: detail.proposal.preview_digest,
        policy_version: detail.proposal.policy_version,
      },
    });
    await h.app.inject({ method: "POST", url: `/v1/change-proposals/${proposal_id}/apply`, headers: agentHeader });
    await h.edge.pollOnce();

    // Operator manually flips support_tier back to 'standard' after APPLIED
    h.execTarget("UPDATE customers SET support_tier = 'standard' WHERE customer_id = 'cus_101'");

    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/undo`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: { reason: "Attempt unsafe undo" },
    });
    await h.edge.pollOnce();

    const afterUndo = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: session.cookieHeader },
      })
    ).json();
    expect(afterUndo.proposal.status).toBe("UNDO_BLOCKED");
    expect(h.queryTarget("SELECT support_tier FROM customers WHERE customer_id = 'cus_101'")[0].support_tier).toBe(
      "standard"
    );
    expect(
      h.queryTarget("SELECT * FROM handrail_execution_receipt WHERE proposal_id = ? AND kind = 'undo'", [proposal_id])
    ).toHaveLength(0);
  });

  it("T19: Commit timeout pre-commit rolls back to FAILED; post-commit timeout reconciles to APPLIED without duplicate write", async () => {
    h = await createFullPilotHarness("t19");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };
    const session = await h.loginAndCsrf("reviewer");

    // 19a: before_db_commit -> rolls back cleanly to FAILED
    const pFail = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "live",
        },
        "k-t19a"
      )
    ).json().proposal_id as string;

    const dFail = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${pFail}`, headers: { cookie: session.cookieHeader } })
    ).json();
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${pFail}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: { preview_digest: dFail.proposal.preview_digest, policy_version: dFail.proposal.policy_version },
    });
    await h.app.inject({ method: "POST", url: `/v1/change-proposals/${pFail}/apply`, headers: agentHeader });

    h.faultInjector.injectOnce("before_db_commit", () => {
      throw new Error("Simulated pre-commit disk timeout");
    });
    await h.edge.pollOnce();
    const afterFail = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${pFail}`, headers: agentHeader })
    ).json();
    expect(afterFail.proposal.status).toBe("FAILED");
    expect(h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = 'cus_101'")[0]).toEqual({
      support_tier: "standard",
      version: 1,
    });

    // 19b: after_db_commit_before_sync -> target DB committed, CP marks RECONCILIATION_REQUIRED, next poll reconciles via readReceipt
    const pRec = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "live",
        },
        "k-t19b"
      )
    ).json().proposal_id as string;

    const dRec = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${pRec}`, headers: { cookie: session.cookieHeader } })
    ).json();
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${pRec}/approve`,
      headers: { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken },
      payload: { preview_digest: dRec.proposal.preview_digest, policy_version: dRec.proposal.policy_version },
    });
    await h.app.inject({ method: "POST", url: `/v1/change-proposals/${pRec}/apply`, headers: agentHeader });

    h.faultInjector.injectOnce("after_db_commit_before_sync", () => {
      throw new Error("Simulated commit ack timeout");
    });
    await h.edge.pollOnce();

    const mid = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${pRec}`, headers: agentHeader })
    ).json();
    expect(mid.proposal.status).toBe("APPLYING");
    expect(mid.proposal.reconciliation_required).toBe(true);

    // Reconcile poll runs readReceipt and finishes APPLIED without touching version again (remains 2!)
    await h.edge.pollOnce();
    const settled = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${pRec}`, headers: agentHeader })
    ).json();
    expect(settled.proposal.status).toBe("APPLIED");
    expect(settled.proposal.reconciliation_required).toBe(false);
    expect(h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = 'cus_101'")[0]).toEqual({
      support_tier: "priority",
      version: 2,
    });
  });

  it("T20 & T21: Kill switch blocks queued work cleanly; edge outbox buffers during disconnect and reconciles on recovery", async () => {
    h = await createFullPilotHarness("t20-t21");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };
    const reviewer = await h.loginAndCsrf("reviewer");
    const secAdmin = await h.loginAndCsrf("sec_admin");

    // T21: Disconnect right when flushOutbox sends completion, then reconnect
    const { proposal_id } = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          mode: "live",
        },
        "k-t21"
      )
    ).json() as { proposal_id: string };
    const det = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}`, headers: { cookie: reviewer.cookieHeader } })
    ).json();
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: { preview_digest: det.proposal.preview_digest, policy_version: det.proposal.policy_version },
    });
    await h.app.inject({ method: "POST", url: `/v1/change-proposals/${proposal_id}/apply`, headers: agentHeader });

    // T21: Commit succeeds on edge, then control_plane_unreachable blocks post-execution flushOutbox -> buffered in edge_outbox
    let unreachableChecks = 0;
    h.faultInjector.injectAlways("control_plane_unreachable", () => {
      unreachableChecks += 1;
      if (unreachableChecks === 2) {
        throw new Error("Simulated CP outage during flushOutbox");
      }
    });
    await h.edge.pollOnce();

    // Control Plane still sees APPLYING while Edge holds buffered completion in SQLite edge_outbox
    const bufferedState = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}`, headers: agentHeader })
    ).json();
    expect(bufferedState.proposal.status).toBe("APPLYING");

    // Next poll while unreachable still active fails closed
    h.faultInjector.injectAlways("control_plane_unreachable", () => {
      throw new Error("Control plane unreachable");
    });
    await expect(h.edge.pollOnce()).rejects.toThrow(/unreachable/i);

    // Recover connectivity -> flushOutbox delivers buffered receipt -> APPLIED with no duplicate write
    h.faultInjector.clear();
    await h.edge.pollOnce();
    const recoveredState = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}`, headers: agentHeader })
    ).json();
    expect(recoveredState.proposal.status).toBe("APPLIED");
    expect(h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = 'cus_101'")[0]).toEqual({
      support_tier: "priority",
      version: 2,
    });

    // T20: Create second proposal, approve -> pending, then trigger Kill Switch -> cancels queued work & blocks new proposals
    const p2 = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_102", support_tier: "priority" },
          mode: "live",
        },
        "k-t20-queued"
      )
    ).json().proposal_id as string;

    const ksRes = await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/kill-switch`,
      headers: { cookie: secAdmin.cookieHeader, "x-csrf-token": secAdmin.csrfToken },
      payload: { active: true, reason: "Incident containment" },
    });
    expect(ksRes.statusCode).toBe(200);
    expect(ksRes.json().cancelled_proposal_ids).toContain(p2);

    const blockedPropose = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "k-t20-after" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_102", support_tier: "priority" },
        mode: "live",
      },
    });
    expect(blockedPropose.statusCode).toBe(503);
    expect(blockedPropose.json().error.code).toBe("KILL_SWITCH_ACTIVE");

    // Advance clock past proposal TTL and test sweep expiry cleanly after clearing kill switch
    await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/kill-switch`,
      headers: { cookie: secAdmin.cookieHeader, "x-csrf-token": secAdmin.csrfToken },
      payload: { active: false, reason: "Resolved" },
    });
    await h.edge.refreshBundle();
    const p3 = (
      await proposeAndPreview(
        h,
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_102", support_tier: "priority" },
          mode: "live",
        },
        "k-expiry"
      )
    ).json().proposal_id as string;

    h.clock.advanceByMs(1000 * 1000);
    const swept = await h.service.sweep(h.tenantAId);
    expect(swept.expiredIds).toContain(p3);
    const expiredDetail = (
      await h.app.inject({ method: "GET", url: `/v1/change-proposals/${p3}`, headers: agentHeader })
    ).json();
    expect(expiredDetail.proposal.status).toBe("EXPIRED");
  });
});
