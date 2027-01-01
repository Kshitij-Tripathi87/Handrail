// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { consoleApi, type ConsoleRecoverySummaryResponse, type SessionInfo } from "../api";
import { RecoveryPage } from "./RecoveryPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_RECOVERY: ConsoleRecoverySummaryResponse = {
  schema_version: 1,
  generated_at: "2026-12-28T20:00:00.000Z",
  environment_id: null,
  g7_customer_writes_enabled: false,
  counts: {
    proposals_needing_reconciliation: 1,
    proposals_operator_intervention: 1,
    agent_runs_quarantined: 1,
    agent_runs_recovering: 0,
    checkpoints_unanchored_or_degraded: 1,
    checkpoints_fork_detected: 1,
    dead_letter_tasks: 2,
    notifications_delivery_unknown: 1,
    billing_reconciliation_issues: 1,
  },
  proposals: [
    {
      proposal_id: "prop-uncertain-1234",
      action_name: "customer.set_support_tier",
      environment_id: "env-staging",
      environment_name: "staging",
      status: "APPLYING",
      mode: "live",
      reconciliation_required: true,
      operator_intervention_required: true,
      reconciliation_attempts: 3,
      target_write_possible: true,
      receipt_status: "uncertain",
      readback_status: "reconciliation_required",
      updated_at: "2026-12-28T19:59:00.000Z",
      link_to: "/actions?proposal=prop-uncertain-1234",
    },
  ],
  agent_runs: [
    {
      run_id: "run-quarantined-9999",
      agent_id: "agent-1",
      environment_id: "env-staging",
      environment_name: "staging",
      status: "running",
      recovery_state: "operator_required",
      current_step: 2,
      lease_epoch: 3,
      recovery_count: 1,
      ambiguous_attempts: 1,
      last_error: "Ambiguous provider step attempt",
      updated_at: "2026-12-28T19:58:00.000Z",
    },
  ],
  evidence_checkpoints: [
    {
      aggregate_id: "prop-forked-5555",
      checkpoint_id: "ckpt-fork-1",
      state: "FORK_DETECTED",
      anchored: false,
      failure_reason: "WITNESS_FORK_DETECTED: conflicting tree root",
      updated_at: "2026-12-28T19:57:00.000Z",
      link_to: "/evidence?proposal=prop-forked-5555",
    },
  ],
  dead_letters: [
    {
      id: "dlq-preview-1",
      proposal_id: "prop-prev-1111",
      task_type: "PREVIEW",
      environment_id: "env-staging",
      environment_name: "staging",
      attempts: 5,
      dead_letter_reason: "Edge offline",
      replay_safe: true,
      created_at: "2026-12-28T19:56:00.000Z",
    },
    {
      id: "dlq-apply-2",
      proposal_id: "prop-uncertain-1234",
      task_type: "APPLY",
      environment_id: "env-staging",
      environment_name: "staging",
      attempts: 5,
      dead_letter_reason: "Lost ack after dispatch",
      replay_safe: false,
      created_at: "2026-12-28T19:55:00.000Z",
    },
  ],
  notifications: [
    {
      id: "notif-unk-1",
      kind: "invitation",
      status: "delivery_unknown",
      attempts: 1,
      max_attempts: 3,
      provider_message_id: null,
      last_error: "Ambiguous relay timeout",
      expires_at: "2026-12-29T19:55:00.000Z",
      created_at: "2026-12-28T19:55:00.000Z",
    },
  ],
  billing: {
    state: "active",
    plan_code: "hosted_team_v1",
    reconciliation_status: "provider_error",
    last_reconciled_at: "2026-12-28T18:00:00.000Z",
    reconcile_failures: 2,
    read_only_enforced: false,
    target_writes_authorized: false,
  },
};

function makeSession(role: SessionInfo["role"]): SessionInfo {
  return {
    authenticated: true,
    id: `user-${role}`,
    tenant_id: "00000000-0000-4000-8000-000000000001",
    role,
    roles: [role],
    mfa_verified: true,
    subject: `${role}@northstar.test`,
  };
}

describe("WP-R6 RecoveryPage Operator Recovery UX", () => {
  it("renders FORK_DETECTED alert, uncertain proposals, quarantined runs, and hides mutating controls from read-only auditors", async () => {
    vi.spyOn(consoleApi, "getConsoleRecovery").mockResolvedValue(SAMPLE_RECOVERY);

    render(
      <MemoryRouter>
        <RecoveryPage session={makeSession("auditor")} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Evidence fork or conflict detected/i)).toBeTruthy();
    });
    expect(screen.getByText("customer.set_support_tier")).toBeTruthy();
    expect(screen.getByText("FORK_DETECTED")).toBeTruthy();
    expect(screen.getByText(/Notification · delivery_unknown/i)).toBeTruthy();
    expect(screen.getByText(/Billing · provider_error/i)).toBeTruthy();

    // Auditor must NEVER see mutating disposition buttons, and NO user ever sees blind "Retry APPLY" or "Force complete"
    expect(screen.queryByRole("button", { name: /Resume checkpoint/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Abort run/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Replay task/i })).toBeNull();
    expect(screen.queryByText(/Retry APPLY/i)).toBeNull();
    expect(screen.queryByText(/Force complete/i)).toBeNull();
  });

  it("allows security_admin to resume quarantined runs via audited confirmation while blocking APPLY DLQ replay", async () => {
    vi.spyOn(consoleApi, "getConsoleRecovery").mockResolvedValue(SAMPLE_RECOVERY);
    const recoverSpy = vi.spyOn(consoleApi, "recoverAgentRun").mockResolvedValue({
      run: { id: "run-quarantined-9999", status: "queued", recovery_state: "recoverable" },
    });

    render(
      <MemoryRouter>
        <RecoveryPage session={makeSession("security_admin")} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Resume checkpoint/i })).toBeTruthy();
    });

    // Only the PREVIEW dead-letter task gets a Replay button; the APPLY task stays blocked ("Reconcile before action")
    expect(screen.getAllByRole("button", { name: /Replay task/i })).toHaveLength(1);
    expect(screen.getByText(/Reconcile before action/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Resume checkpoint/i }));
    const reasonInput = await screen.findByPlaceholderText(/Document rationale for the audit log/i);
    fireEvent.change(reasonInput, { target: { value: "Verified upstream provider did not commit duplicate call" } });
    fireEvent.click(screen.getByRole("button", { name: /^Resume run$/i }));

    await waitFor(() => {
      expect(recoverSpy).toHaveBeenCalledWith("run-quarantined-9999", {
        resolution: "requeue_from_checkpoint",
        reason: "Verified upstream provider did not commit duplicate call",
      });
    });
  });
});
