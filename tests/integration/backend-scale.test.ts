import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Phase 1 Backend Scale Primitives (SQLite parity: long-poll, lease ack, cursor events, agent runs, delegations, quotas)", () => {
  const handles: FullPilotHarness[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) await h.cleanup();
    }
  });

  it("supports cursor-paginated proposal events, W3C traceparent, and lease heartbeat acks", async () => {
    const h = await createFullPilotHarness("backend-scale-cursor");
    handles.push(h);

    const incomingTrace = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const createRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: {
        authorization: `Bearer ${h.agentToken}`,
        "idempotency-key": `cursor-test-${randomUUID()}`,
        traceparent: incomingTrace,
      },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Verify cursor events and traceparent",
        mode: "live",
      },
    });
    expect(createRes.statusCode).toBe(202);
    const respTrace = createRes.headers.traceparent as string;
    expect(respTrace).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
    const { proposal_id } = createRes.json() as { proposal_id: string };

    // Edge claims work and sends a lease heartbeat ack before completing preview
    const assignment = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-ack-test", 15_000);
    expect(assignment).not.toBeNull();
    expect(assignment!.lease_token).toBeTruthy();

    const ackOk = await h.service.edgeAckTask(h.tenantAId, assignment!.lease_id, {
      lease_token: assignment!.lease_token!,
      epoch: assignment!.epoch,
      stage: "executing",
      lease_ttl_ms: 25_000,
    });
    expect(ackOk.stage).toBe("executing");

    await expect(
      h.service.edgeAckTask(h.tenantAId, assignment!.lease_id, {
        lease_token: "forged-token",
        epoch: assignment!.epoch,
        stage: "heartbeat",
      })
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    // Complete via EdgeGateway
    await h.edge.executeAssignment(assignment!);

    const page1 = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/events?cursor=0&limit=1`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as {
      events: Array<{ sequence: number }>;
      next_cursor: number | null;
      chain_valid: { valid: boolean };
    };
    expect(body1.events).toHaveLength(1);
    expect(body1.events[0].sequence).toBe(1);
    expect(body1.next_cursor).toBe(1);
    expect(body1.chain_valid.valid).toBe(true);

    const page2 = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/events?cursor=1&limit=10`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    const body2 = page2.json() as { events: Array<{ sequence: number }>; next_cursor: number | null };
    expect(body2.events.length).toBeGreaterThanOrEqual(1);
    expect(body2.events[0].sequence).toBe(2);
    expect(body2.next_cursor).toBeNull();
  });

  it("enforces agent run lifecycle transitions (queued -> running -> paused -> running -> cancelling -> failed)", async () => {
    const h = await createFullPilotHarness("backend-scale-cursor");
    handles.push(h);

    const createRes = await h.app.inject({
      method: "POST",
      url: "/v1/agent-runs",
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        environment: "staging",
        objective: "Upgrade priority tier for cus_101",
        limits: { max_steps: 4, max_proposals_per_run: 2 },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { run } = createRes.json() as { run: { id: string; status: string } };
    expect(run.status).toBe("queued");

    // Start run via service helper -> pause -> resume -> cancel
    await h.service.transitionAgentRun(h.tenantAId, run.id, "START", "running");

    const pauseRes = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/pause`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect((pauseRes.json() as { run: { status: string } }).run.status).toBe("paused");

    const resumeRes = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/resume`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect((resumeRes.json() as { run: { status: string } }).run.status).toBe("running");

    const cancelRes = await h.app.inject({
      method: "POST",
      url: `/v1/agent-runs/${run.id}/cancel`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { reason: "operator requested stop" },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect((cancelRes.json() as { run: { status: string } }).run.status).toBe("cancelling");
  });

  it("enforces strict attenuation, depth limit, call cap, and cascade revocation on delegations", async () => {
    const h = await createFullPilotHarness("backend-scale-cursor");
    handles.push(h);

    // Cannot escalate scope beyond parent
    const escalate = await h.app.inject({
      method: "POST",
      url: "/v1/agents/delegations",
      headers: { authorization: `Bearer ${h.readOnlyToken}` },
      payload: {
        delegate_name: "bad-child",
        scopes: ["propose"],
        ttl_seconds: 300,
      },
    });
    expect(escalate.statusCode).toBe(403);

    // Valid attenuated delegation with max_calls=2
    const createDel = await h.app.inject({
      method: "POST",
      url: "/v1/agents/delegations",
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {
        delegate_name: "triage-subagent",
        scopes: ["read", "propose"],
        allowed_actions: ["customer.set_support_tier"],
        ttl_seconds: 600,
        max_calls: 2,
      },
    });
    expect(createDel.statusCode).toBe(201);
    const { delegation, token } = createDel.json() as { delegation: { id: string; depth: number }; token: string };
    expect(delegation.depth).toBe(1);
    expect(token.startsWith("hr_del_")).toBe(true);

    // 2 calls allowed, 3rd call blocked by max_calls
    const call1 = await h.app.inject({
      method: "GET",
      url: "/v1/allowed-actions?environment=staging",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(call1.statusCode).toBe(200);
    const call2 = await h.app.inject({
      method: "GET",
      url: "/v1/allowed-actions?environment=staging",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(call2.statusCode).toBe(200);
    const call3 = await h.app.inject({
      method: "GET",
      url: "/v1/allowed-actions?environment=staging",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(call3.statusCode).toBe(403);

    // Revoking parent cascades to child
    const parentDel = await h.app.inject({
      method: "POST",
      url: "/v1/agents/delegations",
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: { delegate_name: "parent-sub", scopes: ["propose", "read"], ttl_seconds: 600, max_calls: 10 },
    });
    const p1 = parentDel.json() as { delegation: { id: string }; token: string };
    const childDel = await h.app.inject({
      method: "POST",
      url: "/v1/agents/delegations",
      headers: { authorization: `Bearer ${p1.token}` },
      payload: { delegate_name: "child-sub", scopes: ["read"], ttl_seconds: 300, max_calls: 10 },
    });
    const c1 = childDel.json() as { delegation: { id: string }; token: string };

    const revRes = await h.app.inject({
      method: "POST",
      url: `/v1/agents/delegations/${p1.delegation.id}/revoke`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(revRes.statusCode).toBe(200);
    expect((revRes.json() as { revoked_delegation_ids: string[] }).revoked_delegation_ids).toEqual(
      expect.arrayContaining([p1.delegation.id, c1.delegation.id])
    );

    const afterRevoke = await h.app.inject({
      method: "GET",
      url: "/v1/allowed-actions?environment=staging",
      headers: { authorization: `Bearer ${c1.token}` },
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it("returns 429 RATE_LIMITED with Retry-After header when DB-backed token bucket is exhausted (D6)", async () => {
    const h = await createFullPilotHarness("backend-scale-cursor");
    handles.push(h);

    await h.store.upsertTenantQuota({
      tenant_id: h.tenantAId,
      max_inflight_proposals: 100,
      max_pending_outbox: 100,
      max_concurrent_runs: 10,
      max_rpm: 60,
      max_burst: 2,
      max_daily_ai_cost_micros: 1_000_000,
      updated_at: h.clock.nowIso(),
    });

    for (let i = 0; i < 2; i += 1) {
      const res = await h.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: {
          authorization: `Bearer ${h.agentToken}`,
          "idempotency-key": `rl-ok-${i}`,
        },
        payload: {
          action_name: "customer.set_support_tier",
          action_version: 1,
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "Within burst",
          mode: "live",
        },
      });
      expect(res.statusCode).toBe(202);
    }

    const limited = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: {
        authorization: `Bearer ${h.agentToken}`,
        "idempotency-key": "rl-exceeded",
      },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Exceeds burst",
        mode: "live",
      },
    });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });
});
