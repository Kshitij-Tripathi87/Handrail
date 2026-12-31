// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  consoleApi,
  type AlertsOverviewResponse,
  type IncidentRecord,
  type SessionInfo,
} from "../api";
import { AlertsPage } from "./AlertsPage";
import { IncidentsPage } from "./IncidentsPage";

const ownerSession: SessionInfo = {
  authenticated: true,
  id: "u-owner",
  tenant_id: "t-1",
  role: "org_owner",
  roles: ["org_owner", "security_admin"],
  mfa_verified: true,
  subject: "owner@acme.test",
};

const auditorSession: SessionInfo = {
  ...ownerSession,
  id: "u-auditor",
  role: "auditor",
  roles: ["auditor"],
  subject: "auditor@acme.test",
};

const alertsFixture: AlertsOverviewResponse = {
  rules: [
    {
      id: "00000000-0000-4000-8000-000000000101",
      tenant_id: "t-1",
      environment_id: "00000000-0000-4000-8000-000000000010",
      environment_name: "pilot-shadow",
      name: "Edge gateway offline > 5m",
      rule_type: "edge_offline",
      severity: "critical",
      threshold: 1,
      window_minutes: 15,
      routing_channel: "pagerduty_secops",
      enabled: true,
      created_by_user_id: "u-owner",
      created_at: "2026-12-29T10:00:00.000Z",
      updated_at: "2026-12-29T10:00:00.000Z",
    },
  ],
  alerts: [
    {
      id: "00000000-0000-4000-8000-000000000201",
      tenant_id: "t-1",
      environment_id: "00000000-0000-4000-8000-000000000010",
      environment_name: "pilot-shadow",
      rule_id: "00000000-0000-4000-8000-000000000101",
      rule_name: "Edge gateway offline > 5m",
      dedupe_key: "rule:00000000-0000-4000-8000-000000000101:env",
      title: "Edge gateway offline > 5m",
      summary: "1 Edge Gateway(s) in pilot-shadow are offline or revoked.",
      severity: "critical",
      status: "firing",
      firing_count: 3,
      first_triggered_at: "2026-12-29T10:00:00.000Z",
      last_triggered_at: "2026-12-29T10:15:00.000Z",
      acknowledged_by: null,
      acknowledged_at: null,
      silenced_until: null,
      resolved_at: null,
      linked_proposal_id: null,
      linked_incident_id: null,
      created_at: "2026-12-29T10:00:00.000Z",
      updated_at: "2026-12-29T10:15:00.000Z",
    },
  ],
  summary: {
    active_count: 1,
    firing_count: 1,
    acknowledged_count: 0,
    critical_active: 1,
    warning_active: 0,
    silenced_count: 0,
    resolved_24h: 0,
    median_resolve_minutes_24h: null,
    enabled_rules_count: 1,
  },
  hourly_volume: [
    { bucket_start: "2026-12-29T10:00:00.000Z", label: "10:00", critical: 1, warning: 0, info: 0 },
  ],
  noisiest_rules: [
    {
      rule_id: "00000000-0000-4000-8000-000000000101",
      rule_name: "Edge gateway offline > 5m",
      environment_name: "pilot-shadow",
      trigger_count: 3,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AlertsPage & IncidentsPage (Slice 6)", () => {
  it("renders Alert volume chart, Noisiest rules, acknowledges firing alert, and hides admin controls for auditors", async () => {
    vi.spyOn(consoleApi, "getAlertsOverview").mockResolvedValue(alertsFixture);
    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [] });
    vi.spyOn(consoleApi, "getConsoleAttention").mockResolvedValue({
      schema_version: 1,
      environment_id: null,
      generated_at: "2026-12-29T10:15:00.000Z",
      total_count: 0,
      critical_count: 0,
      warning_count: 0,
      pending_approvals_count: 0,
      items: [],
    });
    const ackSpy = vi.spyOn(consoleApi, "acknowledgeAlert").mockResolvedValue({
      alert: { ...alertsFixture.alerts[0], status: "acknowledged", acknowledged_by: "owner@acme.test" },
    });

    const { unmount } = render(
      <MemoryRouter>
        <AlertsPage session={ownerSession} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Alert volume")).toBeTruthy();
      expect(screen.getByText("Noisiest rules")).toBeTruthy();
      expect(screen.getAllByText("Edge gateway offline > 5m").length).toBeGreaterThanOrEqual(2);
      expect(screen.getByText("3×")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));
    await waitFor(() => {
      expect(ackSpy).toHaveBeenCalledWith(alertsFixture.alerts[0].id, "Acknowledged in Alerts console");
    });

    unmount();

    render(
      <MemoryRouter>
        <AlertsPage session={auditorSession} />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText("Alert volume")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /New alert rule/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Silence$/i })).toBeNull();
  });

  it("declares an incident, renders its auditable timeline, and appends an investigation finding", async () => {
    const inc: IncidentRecord = {
      id: "00000000-0000-4000-8000-000000000301",
      tenant_id: "t-1",
      environment_id: null,
      title: "Edge heartbeat dropped",
      summary: "Confirmed container restart in customer VPC.",
      severity: "sev1_critical",
      status: "open",
      owner_user_id: "u-owner",
      linked_alert_id: null,
      linked_proposal_id: null,
      resolution_summary: null,
      created_by_user_id: "u-owner",
      created_at: "2026-12-29T10:15:00.000Z",
      updated_at: "2026-12-29T10:15:00.000Z",
      resolved_at: null,
    };

    vi.spyOn(consoleApi, "listIncidents")
      .mockResolvedValueOnce({
        incidents: [],
        summary: { open_count: 0, investigating_count: 0, mitigated_count: 0, resolved_count: 0 },
      })
      .mockResolvedValue({
        incidents: [inc],
        summary: { open_count: 1, investigating_count: 0, mitigated_count: 0, resolved_count: 0 },
      });
    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [] });
    vi.spyOn(consoleApi, "listProposals").mockResolvedValue({ proposals: [] });
    vi.spyOn(consoleApi, "listDeadLetterOutbox").mockResolvedValue({ tasks: [] });
    const createSpy = vi.spyOn(consoleApi, "createIncident").mockResolvedValue({ incident: inc });
    vi.spyOn(consoleApi, "getIncident").mockResolvedValue({
      incident: inc,
      notes: [
        {
          id: "n-1",
          tenant_id: "t-1",
          incident_id: inc.id,
          actor_id: "owner@acme.test",
          actor_role: "org_owner",
          kind: "status_change",
          body: "Incident declared (sev1_critical): Confirmed container restart in customer VPC.",
          created_at: "2026-12-29T10:15:00.000Z",
        },
      ],
    });
    const noteSpy = vi.spyOn(consoleApi, "addIncidentNote").mockResolvedValue({
      note: {
        id: "n-2",
        tenant_id: "t-1",
        incident_id: inc.id,
        actor_id: "owner@acme.test",
        actor_role: "org_owner",
        kind: "comment",
        body: "Verified zero customer writes occurred.",
        created_at: "2026-12-29T10:16:00.000Z",
      },
    });

    render(
      <MemoryRouter>
        <IncidentsPage session={ownerSession} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/No operational incidents declared/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Declare incident/i }));
    fireEvent.change(screen.getByLabelText("Incident title"), { target: { value: "Edge heartbeat dropped" } });
    fireEvent.change(screen.getByLabelText(/Summary & initial evidence/i), {
      target: { value: "Confirmed container restart in customer VPC." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create incident" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalled();
      expect(screen.getByText(/Auditable timeline \(1\)/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("Investigation note"), {
      target: { value: "Verified zero customer writes occurred." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(noteSpy).toHaveBeenCalledWith(inc.id, "Verified zero customer writes occurred.", "comment");
    });
  });
});
