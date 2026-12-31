// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { INTEGRATION_MANIFEST_CATALOG } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type EnvironmentInfo,
  type IntegrationRecord,
  type SessionInfo,
} from "../api";
import { IntegrationsPage } from "./IntegrationsPage";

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

const envFixture: EnvironmentInfo = {
  id: "00000000-0000-4000-8000-000000000010",
  name: "pilot-shadow",
  mode: "shadow_only",
  write_enabled: false,
  kill_switch_state: false,
  kill_switch_reason: null,
  active_policy_version: 1,
  active_policy_digest: "dig-1",
  active_policy_rules: null,
  edges: [],
  updated_at: "2026-12-29T12:00:00.000Z",
};

function makeIntegration(overrides: Partial<IntegrationRecord> = {}): IntegrationRecord {
  return {
    id: "00000000-0000-4000-8000-000000000099",
    tenant_id: "t-1",
    environment_id: envFixture.id,
    environment_name: "pilot-shadow",
    connector_id: "postgresql",
    category: "database",
    display_name: "Primary CRM PostgreSQL",
    version: "1.0.0",
    auth_type: "edge_local_secret",
    scopes: ["target:read", "target:preview", "target:verify"],
    supported_operations: ["customer.set_support_tier@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    secret_ref: "edge_secret://pilot-shadow/crm-pg-readonly",
    data_classification: "restricted_pii_redacted",
    region_handling: "tenant_default",
    health_status: "unverified",
    last_health_check_at: null,
    last_health_detail: null,
    disconnected_at: null,
    created_at: "2026-12-29T12:00:00.000Z",
    updated_at: "2026-12-29T12:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("IntegrationsPage", () => {
  it("registers a connector in Unverified state and transitions to Healthy after explicit health check", async () => {
    const unverifiedRec = makeIntegration({ health_status: "unverified" });
    const healthyRec = makeIntegration({
      health_status: "healthy",
      last_health_check_at: "2026-12-29T12:05:00.000Z",
      last_health_detail: "Verified via active outbound Edge Gateway 'edge-01' (policy v1, read/preview/verify only).",
    });

    const listIntegrations = vi
      .spyOn(consoleApi, "listIntegrations")
      .mockResolvedValueOnce({
        integrations: [],
        catalog: [...INTEGRATION_MANIFEST_CATALOG],
        shadow_only_beta: true,
        target_writes_authorized: false,
      })
      .mockResolvedValueOnce({
        integrations: [unverifiedRec],
        catalog: [...INTEGRATION_MANIFEST_CATALOG],
        shadow_only_beta: true,
        target_writes_authorized: false,
      })
      .mockResolvedValueOnce({
        integrations: [healthyRec],
        catalog: [...INTEGRATION_MANIFEST_CATALOG],
        shadow_only_beta: true,
        target_writes_authorized: false,
      });

    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [envFixture] });
    const createIntegration = vi.spyOn(consoleApi, "createIntegration").mockResolvedValue({
      integration: unverifiedRec,
      manifest: INTEGRATION_MANIFEST_CATALOG.find((m) => m.connector_id === "postgresql")!,
      notice: "Integration registered in 'unverified' state. Run an explicit health check to verify.",
    });
    const testIntegration = vi.spyOn(consoleApi, "testIntegration").mockResolvedValue({
      integration: healthyRec,
      health_status: "healthy",
      detail: healthyRec.last_health_detail!,
      checked_at: "2026-12-29T12:05:00.000Z",
      checks: [
        { name: "environment", ok: true, detail: "Environment 'pilot-shadow' active (shadow_only)" },
        { name: "edge_heartbeat", ok: true, detail: "1 active Edge Gateway(s) reported heartbeat within 5 minutes." },
      ],
    });

    render(
      <MemoryRouter>
        <IntegrationsPage session={ownerSession} />
      </MemoryRouter>
    );

    // Empty state + inline form
    await waitFor(() => {
      expect(screen.getByText(/No integrations registered yet/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Primary CRM PostgreSQL" } });
    fireEvent.change(screen.getByLabelText(/Non-secret Edge reference pointer/i), {
      target: { value: "edge_secret://pilot-shadow/crm-pg-readonly" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save manifest \(unverified\)/i }));

    await waitFor(() => {
      expect(createIntegration).toHaveBeenCalledWith({
        connector_id: "postgresql",
        environment_id: envFixture.id,
        display_name: "Primary CRM PostgreSQL",
        secret_ref: "edge_secret://pilot-shadow/crm-pg-readonly",
        data_classification: "restricted_pii_redacted",
      });
      expect(screen.getAllByText("Primary CRM PostgreSQL").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Unverified").length).toBeGreaterThan(0);
    });

    // Run explicit health check -> transitions to Healthy with deterministic checks
    fireEvent.click(screen.getByRole("button", { name: "Run health check" }));

    await waitFor(() => {
      expect(testIntegration).toHaveBeenCalledWith(unverifiedRec.id);
      expect(screen.getAllByText("Healthy").length).toBeGreaterThan(0);
      expect(screen.getByText("edge_heartbeat")).toBeTruthy();
    });
    expect(listIntegrations).toHaveBeenCalledTimes(3);
  });

  it("hides mutation controls for read-only auditors and lets developers trigger health checks and surface API errors", async () => {
    vi.spyOn(consoleApi, "listIntegrations").mockResolvedValue({
      integrations: [makeIntegration({ health_status: "degraded" })],
      catalog: [...INTEGRATION_MANIFEST_CATALOG],
      shadow_only_beta: true,
      target_writes_authorized: false,
    });
    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [envFixture] });
    vi.spyOn(consoleApi, "testIntegration").mockRejectedValue(
      new ConsoleApiError(503, "POLICY_UNAVAILABLE", "Edge registry temporarily unreachable")
    );

    const { unmount } = render(
      <MemoryRouter>
        <IntegrationsPage session={auditorSession} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Read-only view:/i)).toBeTruthy();
      expect(screen.getByText("Primary CRM PostgreSQL")).toBeTruthy();
    });

    // Read-only auditor must see ZERO mutation buttons (OWASP API5 enforcement)
    expect(screen.queryByRole("button", { name: /Register integration/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run health check" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Disconnect$/i })).toBeNull();

    unmount();

    // Least-privilege developer MAY trigger health checks and sees truthful error banner on failure
    const developerSession: SessionInfo = {
      ...ownerSession,
      id: "u-dev",
      role: "developer",
      roles: ["developer"],
      subject: "dev@acme.test",
    };
    render(
      <MemoryRouter>
        <IntegrationsPage session={developerSession} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Run health check" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Run health check" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Edge registry temporarily unreachable");
    });
  });
});
