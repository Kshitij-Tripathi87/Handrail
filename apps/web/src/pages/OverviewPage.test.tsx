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
});
