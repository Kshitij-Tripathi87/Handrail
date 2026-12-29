import { afterEach, describe, expect, it } from "vitest";
import type { ConsoleActivityResponse, ConsoleAttentionResponse, ConsoleOverviewResponse } from "@handrail/contracts";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Console Overview, Attention, and Activity APIs (tenant isolation & metric reconciliation)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("reconciles Overview KPIs, activity buckets, and separates dispatched vs. independently verified outcomes", async () => {
    h = await createFullPilotHarness("console-overview-reconcile");
    const reviewer = await h.loginAndCsrf("reviewer");

    // 1. Submit one shadow proposal and one live proposal awaiting approval
    const shadowRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "ov-shadow-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Shadow observation for overview KPI",
        mode: "shadow",
      },
    });
    expect(shadowRes.statusCode).toBe(202);
    await h.edge.pollOnce();

    const liveRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "ov-live-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_102", support_tier: "priority" },
        reason: "Live proposal awaiting review",
        mode: "live",
      },
    });
    expect(liveRes.statusCode).toBe(202);
    const liveProposalId = (liveRes.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    // Check overview while live proposal is PENDING_REVIEW
    const ov1Res = await h.app.inject({
      method: "GET",
      url: "/v1/console/overview?range=24h",
      headers: { cookie: reviewer.cookieHeader },
    });
    expect(ov1Res.statusCode).toBe(200);
    const ov1 = ov1Res.json() as ConsoleOverviewResponse;

    const listRes = await h.app.inject({
      method: "GET",
      url: "/v1/change-proposals",
      headers: { cookie: reviewer.cookieHeader },
    });
    expect(listRes.statusCode).toBe(200);
    const listProposals = (listRes.json() as { proposals: unknown[] }).proposals;

    // Exact KPI reconciliation against /v1/change-proposals
    expect(ov1.schema_version).toBe(1);
    expect(ov1.kpis.proposals_observed).toBe(listProposals.length);
    expect(ov1.kpis.proposals_observed).toBe(2);
    expect(ov1.kpis.shadow_evaluated).toBe(1);
    expect(ov1.kpis.awaiting_approval).toBe(1);
    expect(ov1.kpis.dispatched_executing).toBe(0);
    expect(ov1.kpis.independently_verified).toBe(0);
    expect(ov1.shadow_only_boundary.g7_customer_writes_enabled).toBe(false);

    // Activity chart bucket totals must equal proposals_observed
    const bucketTotal = ov1.activity_series.reduce((sum, b) => sum + b.proposed + b.verified + b.failed, 0);
    expect(bucketTotal).toBe(ov1.kpis.proposals_observed);

    // Approve live proposal (APPROVED = dispatched/in-flight, NOT independently verified yet!)
    const det = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${liveProposalId}`,
        headers: { cookie: reviewer.cookieHeader },
      })
    ).json();
    const approveRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${liveProposalId}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: {
        preview_digest: det.proposal.preview_digest,
        policy_version: det.proposal.policy_version,
        reason: "Approved for synthetic execution verification test",
      },
    });
    expect(approveRes.statusCode).toBe(200);

    const ovApproved = (
      await h.app.inject({
        method: "GET",
        url: "/v1/console/overview?range=24h",
        headers: { cookie: reviewer.cookieHeader },
      })
    ).json() as ConsoleOverviewResponse;
    expect(ovApproved.kpis.awaiting_approval).toBe(0);
    expect(ovApproved.kpis.dispatched_executing).toBe(1);
    // Critical truth invariant: APPROVED/DISPATCHED must NEVER be counted as independently_verified
    expect(ovApproved.kpis.independently_verified).toBe(0);

    // Apply via agent + Edge with verified readback
    const applyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${liveProposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(applyRes.statusCode).toBe(202);
    await h.edge.pollOnce();

    const ovVerified = (
      await h.app.inject({
        method: "GET",
        url: "/v1/console/overview?range=24h",
        headers: { cookie: reviewer.cookieHeader },
      })
    ).json() as ConsoleOverviewResponse;
    expect(ovVerified.kpis.dispatched_executing).toBe(0);
    expect(ovVerified.kpis.independently_verified).toBe(1);
    expect(ovVerified.evidence_assurance.event_chain.v2_valid).toBe(2);
    expect(ovVerified.evidence_assurance.event_chain.invalid).toBe(0);
    expect(ovVerified.recent_activity.length).toBeGreaterThan(0);

    // Activity pagination & search endpoint
    const actRes = await h.app.inject({
      method: "GET",
      url: "/v1/activity?limit=3&cursor=0",
      headers: { cookie: reviewer.cookieHeader },
    });
    expect(actRes.statusCode).toBe(200);
    const actBody = actRes.json() as ConsoleActivityResponse;
    expect(actBody.events.length).toBe(3);
    expect(actBody.total_matching).toBeGreaterThan(3);
    expect(actBody.next_cursor).toBe(3);
  });

  it("enforces strict cross-tenant isolation on overview, attention, activity, and environment_id filtering", async () => {
    h = await createFullPilotHarness("console-overview-tenant-isolation");

    // Seed data in Tenant A
    const propA = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "iso-prop-a" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Tenant A secret rationale token-alpha-999",
        mode: "shadow",
      },
    });
    expect(propA.statusCode).toBe(202);
    await h.edge.pollOnce();

    // Sign in as Tenant B reviewer
    const tenantBUser = await h.loginAndCsrf("tenant_b_reviewer", undefined, h.tenantBId);

    // Tenant B overview must see ZERO of Tenant A's proposals or activity
    const ovBRes = await h.app.inject({
      method: "GET",
      url: "/v1/console/overview?range=all",
      headers: { cookie: tenantBUser.cookieHeader },
    });
    expect(ovBRes.statusCode).toBe(200);
    const ovB = ovBRes.json() as ConsoleOverviewResponse;
    expect(ovB.kpis.proposals_observed).toBe(0);
    expect(JSON.stringify(ovB)).not.toContain("token-alpha-999");

    // Tenant B attention must not see Tenant A items
    const attBRes = await h.app.inject({
      method: "GET",
      url: "/v1/console/attention",
      headers: { cookie: tenantBUser.cookieHeader },
    });
    expect(attBRes.statusCode).toBe(200);
    const attB = attBRes.json() as ConsoleAttentionResponse;
    expect(attB.pending_approvals_count).toBe(0);
    expect(JSON.stringify(attB)).not.toContain(h.stagingEnvId);

    // Tenant B activity search for Tenant A's rationale/proposal returns 0 events
    const actBRes = await h.app.inject({
      method: "GET",
      url: "/v1/activity?q=token-alpha-999",
      headers: { cookie: tenantBUser.cookieHeader },
    });
    expect(actBRes.statusCode).toBe(200);
    expect((actBRes.json() as ConsoleActivityResponse).events).toHaveLength(0);

    // Tenant B passing Tenant A's environment_id receives 404 NOT_FOUND across all endpoints
    for (const url of [
      `/v1/console/overview?environment_id=${encodeURIComponent(h.stagingEnvId)}`,
      `/v1/console/attention?environment_id=${encodeURIComponent(h.stagingEnvId)}`,
      `/v1/activity?environment_id=${encodeURIComponent(h.stagingEnvId)}`,
      `/v1/change-proposals?environment_id=${encodeURIComponent(h.stagingEnvId)}`,
    ]) {
      const res = await h.app.inject({
        method: "GET",
        url,
        headers: { cookie: tenantBUser.cookieHeader },
      });
      expect(res.statusCode, `Cross-tenant probe ${url} must return 404`).toBe(404);
      expect(res.json().error.code).toBe("NOT_FOUND");
    }

    // Unauthenticated callers rejected with 401
    for (const url of ["/v1/console/overview", "/v1/console/attention", "/v1/activity"]) {
      const res = await h.app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(401);
    }
  });
});
