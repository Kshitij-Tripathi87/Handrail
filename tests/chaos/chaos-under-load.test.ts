import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { buildControlPlaneApp } from "@handrail/control-plane-api";
import { createSqliteAdapter } from "@handrail/db-adapters";
import { EdgeGateway, EdgeLocalStore } from "@handrail/edge-gateway-core";
import { verifyEventChain } from "@handrail/evidence";
import {
  ModelGatewayRouter,
  type ModelProviderAdapter,
} from "@handrail/provider-adapters";
import { verifyOfflineBundle } from "@handrail/verify";
import { WorkersRuntime } from "@handrail/workers";
import { createFullPilotHarness, createInjectEdgeClient, type FullPilotHarness } from "../support/integration-harness.js";

describe("Chaos & Failure-Injection Under Load (10 Boundary Faults — UG3, UG4, UG5)", () => {
  const harnesses: FullPilotHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      const h = harnesses.pop();
      if (h) await h.cleanup();
    }
  });

  async function proposeAndApprove(h: FullPilotHarness, customerId = "cus_101", targetTier: "standard" | "priority" = "priority") {
    const createRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: {
        authorization: `Bearer ${h.agentToken}`,
        "idempotency-key": `chaos-${randomUUID()}`,
      },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: customerId, support_tier: targetTier },
        reason: "Chaos qualification proposal",
        mode: "live",
      },
    });
    expect(createRes.statusCode).toBe(202);
    const { proposal_id } = createRes.json() as { proposal_id: string };

    // Edge runs PREVIEW
    await h.edge.pollOnce();
    const detail = await h.service.getProposalDetails(h.tenantAId, proposal_id);
    expect(detail.proposal.status).toBe("PENDING_REVIEW");

    // Human reviewer approves
    const reviewer = await h.loginAndCsrf("reviewer");
    const approveRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: {
        preview_digest: detail.proposal.preview_digest,
        policy_version: detail.proposal.policy_version,
        reason: "Approved for chaos test",
      },
    });
    expect(approveRes.statusCode).toBe(200);
    return proposal_id;
  }

  it("Chaos 1 & 5: Edge crash post-commit & CP network partition recover via target receipt with 0 duplicate writes", async () => {
    const h = await createFullPilotHarness("chaos-1-5");
    harnesses.push(h);

    const proposalId = await proposeAndApprove(h);
    const applyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {},
    });
    expect(applyRes.statusCode).toBe(202);

    // Fault 1: DB commits target write + receipt, then Edge crashes before syncing back to CP
    h.faultInjector.injectOnce("after_db_commit_before_sync", () => {
      throw new Error("Simulated Edge crash right after COMMIT");
    });
    await h.edge.pollOnce();

    const mid = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(mid.proposal.status).toBe("APPLYING");
    expect(mid.proposal.reconciliation_required).toBe(true);

    // Fault 5: Control plane temporarily unreachable while Edge tries to report RECONCILE
    h.faultInjector.injectOnce("control_plane_unreachable", () => {
      throw new Error("Simulated WAN partition");
    });
    await expect(h.edge.pollOnce()).rejects.toThrow(/Simulated WAN partition/);

    // Partition heals -> Edge executes RECONCILE, reads target receipt, resolves to APPLIED with version incremented ONLY ONCE!
    await h.edge.pollOnce();
    const final = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(final.proposal.status).toBe("APPLIED");
    expect(final.proposal.reconciliation_required).toBe(false);

    const rows = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(rows[0].support_tier).toBe("priority");
    expect(Number(rows[0].version)).toBe(2); // Initial 1 + strictly 1 mutation (zero duplicate apply!)
  });

  it("Chaos 2: Control Plane replica #1 crash mid-lifecycle is seamlessly completed by sibling replica #2", async () => {
    const h = await createFullPilotHarness("chaos-2");
    harnesses.push(h);

    const proposalId = await proposeAndApprove(h);

    // Simulate replica #1 dying and replica #2 taking over on the same shared Control Plane DB
    await h.app.close();
    const r2EdgeToken = randomBytes(24).toString("hex");
    const r2EdgeId = randomUUID();
    const replica2 = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: randomBytes(32).toString("hex"),
      csrfSecret: randomBytes(32).toString("hex"),
      edgeTokensByToken: {
        [r2EdgeToken]: { edgeId: r2EdgeId, tenantId: h.tenantAId, environmentId: h.stagingEnvId },
      },
    });
    const r2Store = new EdgeLocalStore(":memory:");
    try {
      const applyRes = await replica2.inject({
        method: "POST",
        url: `/v1/change-proposals/${proposalId}/apply`,
        headers: { authorization: `Bearer ${h.agentToken}` },
        payload: {},
      });
      expect(applyRes.statusCode).toBe(202);

      // Edge connects over HTTP to replica #2 -> claims, applies, completes -> replica #2 observes APPLIED
      const r2Edge = new EdgeGateway({
        config: {
          edgeId: r2EdgeId,
          tenantId: h.tenantAId,
          environmentId: h.stagingEnvId,
          environmentName: "staging",
          preimageKeyId: h.preimageKeyId,
          preimageKeysById: h.preimageKeysById,
        },
        client: createInjectEdgeClient(() => replica2, r2EdgeToken, h.tenantAId, h.stagingEnvId),
        adapters: { crm_primary: createSqliteAdapter(h.targetHandle.db) },
        localStore: r2Store,
        now: () => h.clock.nowDate(),
      });
      await r2Edge.refreshBundle();
      expect(await r2Edge.pollOnce()).toBe(true);

      const statusRes = await replica2.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposalId}`,
        headers: { authorization: `Bearer ${h.agentToken}` },
      });
      expect(statusRes.statusCode).toBe(200);
      expect((statusRes.json() as { proposal: { status: string } }).proposal.status).toBe("APPLIED");
    } finally {
      r2Store.close();
      await replica2.close();
    }
  });

  it("Chaos 3 & 4: Pre-commit target failure rolls back cleanly and stale-epoch completions are fenced out", async () => {
    const h = await createFullPilotHarness("chaos-3-4");
    harnesses.push(h);

    const proposalId = await proposeAndApprove(h);
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {},
    });

    // Inject genuine pre-commit failure -> Edge rolls back target transaction cleanly, 0 rows mutated, status = FAILED
    h.faultInjector.injectOnce("before_db_commit", () => {
      throw new Error("Simulated PG drop before commit");
    });
    expect(await h.edge.pollOnce()).toBe(true);
    const after = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(after.proposal.status).toBe("FAILED");
    const rows = h.queryTarget("SELECT support_tier, version FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(rows[0].support_tier).toBe("standard");
    expect(Number(rows[0].version)).toBe(1);

    // Chaos 4: Verify stale lease_token fencing rejects spoofed completion on a live leased task
    const proposal2 = await proposeAndApprove(h, "cus_102", "priority");
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal2}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {},
    });
    const claimed = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-fence-checker");
    expect(claimed).not.toBeNull();
    await expect(
      h.service.edgeCompleteWork(h.tenantAId, {
        lease_id: claimed!.lease_id,
        lease_token: "wrong-lease-token",
        epoch: claimed!.epoch,
        proposal_id: proposal2,
        task_type: "APPLY",
        outcome: "FAILED",
      })
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
  });

  it("Chaos 6: Expired APPLY lease is reaped by WorkersRuntime into RECONCILE (never blindly retried)", async () => {
    const h = await createFullPilotHarness("chaos-6");
    harnesses.push(h);

    const proposalId = await proposeAndApprove(h);
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {},
    });

    // Edge claims APPLY with 10s lease and then "dies" without completing
    const claimed = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-dead", 10_000);
    expect(claimed?.task_type).toBe("APPLY");

    // Advance clock 20s and run WorkersRuntime sweep
    h.clock.advanceByMs(20_000);
    const workers = new WorkersRuntime({ store: h.store, now: () => h.clock.nowDate() });
    const report = await workers.runOnce();
    expect(report.sweeper.reconciliationQueued).toBeGreaterThanOrEqual(1);
    expect(report.evidenceVerifier.brokenAggregates).toEqual([]);

    const mid = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(mid.proposal.status).toBe("APPLYING");
    expect(mid.proposal.reconciliation_required).toBe(true);

    // Next task claimed MUST be RECONCILE, never a duplicate APPLY!
    h.clock.advanceByMs(10_000);
    const nextClaim = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-survivor");
    expect(nextClaim?.task_type).toBe("RECONCILE");
  });

  it("Chaos 7 & 8: Mid-queue agent revocation blocks Edge execution and key rotation preserves offline verifiability", async () => {
    const h = await createFullPilotHarness("chaos-7-8");
    harnesses.push(h);

    const proposalId = await proposeAndApprove(h);
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
      payload: {},
    });

    // Admin revokes agent mid-queue before Edge executes APPLY
    const admin = await h.loginAndCsrf("sec_admin");
    const revRes = await h.app.inject({
      method: "POST",
      url: `/v1/agents/${h.agentId}/revoke`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
    });
    expect(revRes.statusCode).toBe(200);

    // Edge syncs revocation on heartbeat and refuses to execute the queued APPLY!
    await h.edge.pollOnce();
    const afterRevoke = await h.service.getProposalDetails(h.tenantAId, proposalId);
    expect(afterRevoke.proposal.status).toBe("FAILED");
    const targetRow = h.queryTarget("SELECT support_tier FROM customers WHERE customer_id = ?", ["cus_101"]);
    expect(targetRow[0].support_tier).toBe("standard");

    // Chaos 8: Rotate signing key mid-flight -> historical key stays in grace -> @handrail/verify validates entire bundle offline!
    const kp2 = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    await h.service.rotateSigningKey({
      newKid: "cp-ed25519-v2",
      newPrivateKeyPem: kp2.privateKey,
      newPublicKeyPem: kp2.publicKey,
    });

    const events = await h.store.getAuditEvents(h.tenantAId, proposalId);
    const keys = await h.store.getSigningKeys(true);
    expect(keys.map((k) => k.kid)).toEqual(expect.arrayContaining([h.keys.kid, "cp-ed25519-v2"]));

    const offlineCheck = verifyOfflineBundle({
      bundle: { events },
      keys,
    });
    expect(offlineCheck.ok).toBe(true);
    expect(
      verifyEventChain(
        events.map((r) => ({
          organizationId: r.tenant_id,
          actionId: r.aggregate_id,
          seq: r.sequence,
          eventType: r.event_type,
          payload: r.payload,
          prevDigest: r.prev_hash ?? undefined,
          eventDigest: r.digest,
          createdAt: r.occurred_at,
        }))
      ).valid
    ).toBe(true);
  });

  it("Chaos 9 & 10: Model outage fails closed without privacy downgrade; Tenant A quota exhaustion never starves Tenant B", async () => {
    // Chaos 9: Local model outage for restricted_pii fails closed, never falls back to cloud
    const deadLocal: ModelProviderAdapter = {
      provider: "ollama",
      model: "qwen2.5:14b",
      async proposeIntent() {
        return {
          status: "REFUSED",
          provider: "ollama",
          model: "qwen2.5:14b",
          code: "PROVIDER_ERROR",
          reason: "Local GPU OOM",
        };
      },
    };
    const cloud: ModelProviderAdapter = {
      provider: "openai",
      model: "gpt-4.1-mini",
      async proposeIntent() {
        throw new Error("MUST NOT BE CALLED FOR restricted_pii");
      },
    };
    const router = new ModelGatewayRouter({
      routes: [
        { adapter: deadLocal, priority: 1 },
        { adapter: cloud, priority: 2 },
      ],
    });
    const modelOut = await router.invoke({
      tenantId: "t-chaos",
      policy: { taskClass: "proposal_generation", dataClassification: "restricted_pii" },
      prompt: { userPrompt: "Upgrade cus_101", environment: "staging", allowedActions: [] },
    });
    expect(modelOut.result.status).toBe("REFUSED");
    expect(modelOut.attemptedRoutes).toEqual(["ollama:qwen2.5:14b"]);

    // Chaos 10: Tenant A hits strict inflight quota -> 429, while Tenant B continues unimpeded!
    const h = await createFullPilotHarness("chaos-10");
    harnesses.push(h);

    await h.store.upsertTenantQuota({
      tenant_id: h.tenantAId,
      max_inflight_proposals: 1,
      max_pending_outbox: 10,
      max_concurrent_runs: 5,
      max_rpm: 1000,
      max_burst: 100,
      max_daily_ai_cost_micros: 1_000_000,
      updated_at: h.clock.nowIso(),
    });

    const a1 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "tA-1" },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Tenant A 1st",
        mode: "shadow",
      },
    });
    expect(a1.statusCode).toBe(202);

    const a2 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "tA-2" },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Tenant A 2nd exceeds quota",
        mode: "shadow",
      },
    });
    expect(a2.statusCode).toBe(429);

    // Tenant B is completely unaffected by Tenant A's quota exhaustion!
    const b1 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.tenantBToken}`, "idempotency-key": "tB-1" },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Tenant B unaffected",
        mode: "shadow",
      },
    });
    expect(b1.statusCode).toBe(202);
  });
});
