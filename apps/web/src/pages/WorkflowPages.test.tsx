// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  consoleApi,
  ConsoleApiError,
  type EnvironmentInfo,
  type ProposalDetailResponse,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { ActionsPage } from "./ActionsPage";
import { ApprovalsPage } from "./ApprovalsPage";
import { PoliciesPage } from "./PoliciesPage";

vi.mock("../components/ExecutionInspector", () => ({
  ExecutionInspector: ({
    detail,
    onReconcile,
  }: {
    detail: { proposal: { status: string } };
    onReconcile?: () => void;
  }) => (
    <div>
      <span data-testid="inspected-proposal-status">{detail.proposal.status}</span>
      {onReconcile ? (
        <button type="button" onClick={onReconcile}>
          Open reconciliation
        </button>
      ) : null}
    </div>
  ),
}));

const ownerSession: SessionInfo = {
  authenticated: true,
  id: "user-owner",
  tenant_id: "tenant-1",
  role: "org_owner",
  roles: ["org_owner"],
  mfa_verified: true,
  subject: "owner@example.test",
};

const reviewerSession: SessionInfo = {
  ...ownerSession,
  id: "user-reviewer",
  role: "reviewer",
  roles: ["reviewer"],
  subject: "reviewer@example.test",
};

function proposalFor(status: ProposalSummary["status"]): ProposalSummary {
  return {
    id: "proposal-1",
    tenant_id: "tenant-1",
    environment_id: "environment-1",
    agent_id: "agent-1",
    action_name: "customer.set_support_tier",
    action_version: 1,
    policy_version: 1,
    mode: "live",
    status,
    terminal_reason: null,
    decision_source: "policy",
    reconciliation_required: status === "APPLYING",
    parameters: { customer_id: "cus_101", support_tier: "priority" },
    request_digest: "request-digest",
    preview_digest: "preview-digest",
    target_set_digest: "target-set-digest",
    reason: "Verified support-tier change",
    revision: 2,
    expires_at: "2027-01-01T12:00:00.000Z",
    undo_expires_at: null,
    created_at: "2026-12-28T12:00:00.000Z",
    updated_at: "2026-12-28T12:00:00.000Z",
  };
}

function detailFor(status: ProposalSummary["status"]): ProposalDetailResponse {
  return {
    proposal: proposalFor(status),
    snapshot: null,
    approval: null,
  };
}

const eventSnapshot: {
  proposal_id: string;
  events: ProposalEventRow[];
  chain_valid: { valid: boolean; brokenAt?: number };
} = {
  proposal_id: "proposal-1",
  events: [],
  chain_valid: { valid: true },
};

const environment: EnvironmentInfo = {
  id: "environment-1",
  name: "pilot-shadow",
  mode: "shadow_only",
  write_enabled: false,
  kill_switch_state: false,
  kill_switch_reason: null,
  active_policy_version: 1,
  active_policy_digest: "policy-digest",
  active_policy_rules: {
    schema_version: 1,
    policy_id: "policy-1",
    version: 1,
    environment: "pilot-shadow",
    valid_until: "2027-01-01T00:00:00.000Z",
    default_decision: "deny",
    rules: [],
  },
  edges: [],
  updated_at: "2026-12-28T12:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Workflow page error and refresh handling", () => {
  it("reloads selected action detail after reconciliation", async () => {
    const listProposals = vi
      .spyOn(consoleApi, "listProposals")
      .mockResolvedValueOnce({ proposals: [proposalFor("APPLYING")] })
      .mockResolvedValueOnce({ proposals: [proposalFor("APPLIED")] });
    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [environment] });
    const getProposal = vi
      .spyOn(consoleApi, "getProposal")
      .mockResolvedValueOnce(detailFor("APPLYING"))
      .mockResolvedValueOnce(detailFor("APPLIED"));
    vi.spyOn(consoleApi, "getProposalEvents").mockResolvedValue(eventSnapshot);
    const reconcileProposal = vi
      .spyOn(consoleApi, "reconcileProposal")
      .mockResolvedValue({ proposal_id: "proposal-1", status: "APPLIED" });
    const onRefreshDemo = vi.fn().mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={["/actions?proposal=proposal-1"]}>
        <ActionsPage session={ownerSession} demoStatus={null} onRefreshDemo={onRefreshDemo} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId("inspected-proposal-status").textContent).toBe("APPLYING");
    });
    fireEvent.click(screen.getByRole("button", { name: "Open reconciliation" }));
    fireEvent.change(screen.getByLabelText(/Audit Reason/i), {
      target: { value: "Verified target receipt and readback" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mark Reconciled (APPLIED)" }));

    await waitFor(() => {
      expect(screen.getByTestId("inspected-proposal-status").textContent).toBe("APPLIED");
    });
    expect(reconcileProposal).toHaveBeenCalledWith(
      "proposal-1",
      "APPLIED",
      "Verified target receipt and readback"
    );
    expect(getProposal).toHaveBeenCalledTimes(2);
    expect(listProposals).toHaveBeenCalledTimes(2);
    expect(onRefreshDemo).toHaveBeenCalledTimes(1);
  });

  it("displays proposal detail and event fetch failures instead of silently clearing the inspector", async () => {
    vi.spyOn(consoleApi, "listProposals").mockResolvedValue({
      proposals: [proposalFor("PENDING_REVIEW")],
    });
    vi.spyOn(consoleApi, "getProposal").mockRejectedValue(
      new ConsoleApiError(503, "SERVICE_UNAVAILABLE", "Proposal detail service unavailable")
    );
    vi.spyOn(consoleApi, "getProposalEvents").mockRejectedValue(
      new ConsoleApiError(503, "SERVICE_UNAVAILABLE", "Proposal event service unavailable")
    );

    render(
      <MemoryRouter>
        <ApprovalsPage
          session={reviewerSession}
          demoStatus={null}
          onRefreshDemo={async () => undefined}
        />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Proposal details unavailable: \[SERVICE_UNAVAILABLE\] Proposal detail service unavailable/)).toBeTruthy();
      expect(screen.getByText(/Proposal audit events unavailable: \[SERVICE_UNAVAILABLE\] Proposal event service unavailable/)).toBeTruthy();
    });
  });

  it("rejects invalid draft policy JSON without calling the active-policy simulation path", async () => {
    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [environment] });
    const simulatePolicy = vi.spyOn(consoleApi, "simulatePolicy").mockResolvedValue({
      simulated: true,
      environment: "pilot-shadow",
      environment_mode: "shadow_only",
      effective_mode: "shadow",
      decision: "DENY",
      rule_id: "default-deny",
      reason: "No matching allow rule",
      redacted_diff: [],
    });

    render(
      <MemoryRouter>
        <PoliciesPage session={ownerSession} />
      </MemoryRouter>
    );

    const editor = await screen.findByLabelText("Versioned Policy Ruleset JSON");
    fireEvent.change(editor, { target: { value: '{"schema_version": 1,' } });
    fireEvent.click(screen.getByRole("button", { name: "Simulate policy" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Draft policy JSON is invalid");
    });
    expect(simulatePolicy).not.toHaveBeenCalled();
  });
});
