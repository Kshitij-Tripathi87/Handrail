// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { EdgeCredentialInfo, EdgeGatewayInfo, EnvironmentInfo, ProposalSummary, SessionInfo } from "../api";
import { OverviewPage } from "./OverviewPage";

vi.mock("../components/ActivationChecklist", () => ({
  ActivationChecklist: () => <div data-testid="activation-checklist" />,
}));

vi.mock("../components/DeploymentBoundaryBanner", () => ({
  DeploymentBoundaryBanner: () => <div data-testid="deployment-boundary" />,
}));

const session: SessionInfo = {
  authenticated: true,
  id: "user-1",
  tenant_id: "tenant-1",
  role: "org_owner",
  roles: ["org_owner"],
  mfa_verified: true,
  subject: "owner@example.test",
};

const environment: EnvironmentInfo = {
  id: "env-1",
  name: "pilot-shadow",
  mode: "shadow_only",
  write_enabled: false,
  kill_switch_state: false,
  kill_switch_reason: null,
  active_policy_version: 1,
  active_policy_digest: "policy-digest",
  active_policy_rules: {},
  edges: [],
  updated_at: "2026-12-28T12:00:00.000Z",
};

const proposal: ProposalSummary = {
  id: "proposal-1",
  tenant_id: "tenant-1",
  environment_id: "env-1",
  agent_id: "agent-1",
  action_name: "customer.set_support_tier",
  action_version: 1,
  policy_version: 1,
  mode: "shadow",
  status: "PROPOSED",
  terminal_reason: null,
  decision_source: "policy",
  reconciliation_required: false,
  parameters: { customer_id: "cus_101", support_tier: "priority" },
  request_digest: "request-digest",
  preview_digest: null,
  target_set_digest: null,
  reason: "First shadow observation",
  revision: 1,
  expires_at: "2026-12-29T12:00:00.000Z",
  undo_expires_at: null,
  created_at: "2026-12-28T12:00:00.000Z",
  updated_at: "2026-12-28T12:00:00.000Z",
};

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderOverview() {
  return render(
    <MemoryRouter>
      <OverviewPage
        session={session}
        authChecked
        demoStatus={null}
        onRefreshDemo={async () => undefined}
      />
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("OverviewPage data truthfulness", () => {
  it("shows loading instead of zero counts or a false empty state before the first response", async () => {
    let resolveProposals!: (response: Response) => void;
    let resolveEnvironments!: (response: Response) => void;
    const proposalsResponse = new Promise<Response>((resolve) => {
      resolveProposals = resolve;
    });
    const environmentsResponse = new Promise<Response>((resolve) => {
      resolveEnvironments = resolve;
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") return jsonResponse({ status: "ok", plane: "control-plane" });
      if (url === "/v1/change-proposals") return proposalsResponse;
      if (url === "/v1/environments") return environmentsResponse;
      if (url === "/v1/edges") return jsonResponse({ gateways: [], credentials: [] });
      return jsonResponse({});
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByText("Loading overview data…")).toBeTruthy();
      expect(screen.getByText("Loading recent agent proposals…")).toBeTruthy();
    });
    expect(screen.queryByText(/No proposals received yet/)).toBeNull();
    expect(screen.getAllByText("…").length).toBeGreaterThan(0);

    resolveProposals(jsonResponse({ proposals: [] }));
    resolveEnvironments(jsonResponse({ environments: [environment] }));

    await waitFor(() => {
      expect(screen.getByText(/No proposals received yet/)).toBeTruthy();
    });
    expect(screen.queryByText("Loading overview data…")).toBeNull();
  });

  it("reports Edge inventory as unknown when its request fails instead of showing a false zero", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") return jsonResponse({ status: "ok", plane: "control-plane" });
      if (url === "/v1/change-proposals") return jsonResponse({ proposals: [] });
      if (url === "/v1/environments") return jsonResponse({ environments: [environment] });
      if (url === "/v1/edges") {
        return jsonResponse(
          { error: { code: "SERVICE_UNAVAILABLE", message: "Edge inventory unavailable" } },
          503
        );
      }
      return jsonResponse({});
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByText(/Edge inventory is unavailable/)).toBeTruthy();
      expect(screen.getByText(/Edge inventory unavailable/)).toBeTruthy();
    });
    expect(screen.queryByText(/Recent-heartbeat Edges: 0 \/ 0 registered/)).toBeNull();
    expect(screen.getByText(/No proposals received yet/)).toBeTruthy();
  });

  it("uses the dedicated Edge inventory gateway list for environment counts", async () => {
    const gateway: EdgeGatewayInfo = {
      id: "edge-1",
      tenant_id: "tenant-1",
      environment_id: "env-1",
      edge_name: "partner-edge",
      bundle_version: 1,
      last_heartbeat_at: new Date().toISOString(),
      status: "connected",
    };
    const credential: EdgeCredentialInfo = {
      id: "credential-1",
      edge_id: "edge-1",
      edge_name: "partner-edge",
      key_id: "edge-key-1",
      environment_id: "env-1",
      shadow_only: true,
      expires_at: "2099-01-01T00:00:00.000Z",
      revoked_at: null,
      created_at: "2026-12-28T12:00:00.000Z",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") return jsonResponse({ status: "ok", plane: "control-plane" });
      if (url === "/v1/change-proposals") return jsonResponse({ proposals: [] });
      // Deliberately omit edges from the environment projection: /v1/edges is authoritative.
      if (url === "/v1/environments") return jsonResponse({ environments: [environment] });
      if (url === "/v1/edges") return jsonResponse({ gateways: [gateway], credentials: [credential] });
      return jsonResponse({});
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByText(/Recent-heartbeat Edges: 1 \/ 1 registered/)).toBeTruthy();
    });
  });

  it("preserves the last successful proposal snapshot when a later refresh fails", async () => {
    let proposalRequestCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") return jsonResponse({ status: "ok", plane: "control-plane" });
      if (url === "/v1/change-proposals") {
        proposalRequestCount += 1;
        return proposalRequestCount === 1
          ? jsonResponse({ proposals: [proposal] })
          : jsonResponse(
              { error: { code: "SERVICE_UNAVAILABLE", message: "Proposal service unavailable" } },
              503
            );
      }
      if (url === "/v1/environments") return jsonResponse({ environments: [environment] });
      if (url === "/v1/edges") return jsonResponse({ gateways: [], credentials: [] });
      return jsonResponse({});
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByText("customer.set_support_tier")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => {
      expect(screen.getByText(/Refresh failed\. Showing the last successfully loaded snapshot/)).toBeTruthy();
    });
    expect(screen.getByText("customer.set_support_tier")).toBeTruthy();
    expect(proposalRequestCount).toBe(2);
  });

  it("renders authoritative server overview KPIs, execution activity chart, attention items, and five-truths evidence summary", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") return jsonResponse({ status: "ok", plane: "control-plane" });
      if (url.startsWith("/v1/change-proposals")) return jsonResponse({ proposals: [proposal] });
      if (url === "/v1/environments") return jsonResponse({ environments: [environment] });
      if (url === "/v1/edges") return jsonResponse({ gateways: [], credentials: [] });
      if (url.startsWith("/v1/console/overview")) {
        return jsonResponse({
          schema_version: 1,
          generated_at: "2026-12-29T12:00:00.000Z",
          window: { range: "24h", from: "2026-12-28T12:00:00.000Z", to: "2026-12-29T12:00:00.000Z" },
          environment_id: null,
          shadow_only_boundary: { g7_customer_writes_enabled: false, shadow_environments: 1, write_enabled_environments: 0 },
          kpis: {
            proposals_observed: 4,
            shadow_evaluated: 2,
            awaiting_approval: 1,
            dispatched_executing: 1,
            reconciliation_required: 1,
            operator_intervention_required: 0,
            independently_verified: 0,
            executed_unverified: 1,
          },
          failures: { total: 1, failed: 0, stale: 0, policy_denied: 1, human_rejected: 0, expired: 0, undo_blocked: 0 },
          activity_series: [
            {
              bucket_start: "2026-12-29T11:00:00.000Z",
              bucket_end: "2026-12-29T12:00:00.000Z",
              label: "11:00",
              proposed: 3,
              verified: 0,
              failed: 1,
            },
          ],
          attention_items: [
            {
              id: "reconcile:p-1",
              kind: "reconciliation_required",
              severity: "critical",
              title: "Reconciliation required (customer.set_support_tier)",
              detail: "Execution outcome is uncertain; verify target receipt ledger.",
              resource_type: "proposal",
              resource_id: "p-1",
              environment_id: "env-1",
              environment_name: "pilot-shadow",
              occurred_at: "2026-12-29T11:55:00.000Z",
              link_to: "/actions?proposal=p-1",
            },
          ],
          agent_health: { total: 1, active: 1, expiring_soon: 0, revoked: 0, expired: 0 },
          edge_health: { total_gateways: 1, total_credentials: 1, connected: 1, waiting_heartbeat: 0, stale_heartbeat: 0, stale_policy: 0, revoked: 0, expired: 0, unknown: 0 },
          evidence_assurance: {
            evaluated_proposals: 4,
            total_proposals_in_window: 4,
            event_chain: { v2_valid: 4, v1_legacy_valid: 0, invalid: 0, unavailable: 0 },
            external_checkpoint: { anchored: 0, archived_unwitnessed: 0, pending: 1, not_submitted: 3, failed: 0 },
            witness_freshness: { consistent_independent: 0, consistent_non_independent: 0, older: 0, pending_or_unavailable: 4, fork_or_rollback: 0 },
          },
          recurring_signals: [
            {
              id: "signal:policy_denials",
              category: "policy_denials",
              label: "Policy denials in window",
              count: 1,
              severity: "info",
              detail: "1 proposal(s) blocked deterministically by active policy rules.",
              link_to: "/actions?outcome=policy_denied",
            },
          ],
          recent_activity: [],
        });
      }
      return jsonResponse({});
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByTestId("kpi-proposals-observed").textContent).toBe("4");
      expect(screen.getByTestId("kpi-dispatched-executing").textContent).toBe("1");
      expect(screen.getByTestId("kpi-independently-verified").textContent).toBe("0");
      expect(screen.getByText(/1 receipt unverified/)).toBeTruthy();
      expect(screen.getByText("Reconciliation required (customer.set_support_tier)")).toBeTruthy();
      expect(screen.getByText("Pending / Local")).toBeTruthy();
      expect(screen.getByText("Policy denials in window")).toBeTruthy();
    });
  });

  it("shows partial failure notice and dash (never zero) for verified count when /v1/console/overview fails", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") return jsonResponse({ status: "ok", plane: "control-plane" });
      if (url.startsWith("/v1/change-proposals")) return jsonResponse({ proposals: [proposal] });
      if (url === "/v1/environments") return jsonResponse({ environments: [environment] });
      if (url === "/v1/edges") return jsonResponse({ gateways: [], credentials: [] });
      if (url.startsWith("/v1/console/overview")) {
        return jsonResponse({ error: { code: "SERVICE_UNAVAILABLE", message: "Overview down" } }, 503);
      }
      return jsonResponse({});
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByText(/Authoritative readback verification and Five-Truths evidence aggregate are unavailable/)).toBeTruthy();
      expect(screen.getByTestId("kpi-independently-verified").textContent).toBe("—");
    });
  });
});
