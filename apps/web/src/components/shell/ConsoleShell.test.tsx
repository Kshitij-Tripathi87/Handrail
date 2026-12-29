// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../../App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Enterprise Console Shell (Slice 1 foundation)", () => {
  it("renders the 4-section sidebar, supports collapsible groups, Cmd/Ctrl+K command palette, and resets environment state on tenant switch", async () => {
    let activeTenantId = "tenant-a";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: activeTenantId === "tenant-a" ? "user-a" : "user-b",
            tenant_id: activeTenantId,
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            subject: "ops@handrail.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-shell-1" }), { status: 200 });
      }
      if (url === "/v1/identity/organizations") {
        return new Response(
          JSON.stringify({
            organizations: [
              {
                tenant_id: "tenant-a",
                organization_id: "org-a",
                organization_name: "Alpha Systems",
                region: "ap-south-1",
                lifecycle_status: "active",
                membership_status: "active",
                user_id: "user-a",
                roles: ["org_owner"],
              },
              {
                tenant_id: "tenant-b",
                organization_id: "org-b",
                organization_name: "Beta Cloud",
                region: "us-east-1",
                lifecycle_status: "active",
                membership_status: "active",
                user_id: "user-b",
                roles: ["org_owner"],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/identity/active-organization" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { tenant_id: string };
        activeTenantId = body.tenant_id;
        return new Response(JSON.stringify({ active_tenant_id: activeTenantId }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(
          JSON.stringify({
            environments: [
              {
                id: activeTenantId === "tenant-a" ? "env-alpha-1" : "env-beta-1",
                name: activeTenantId === "tenant-a" ? "alpha-shadow" : "beta-shadow",
                write_enabled: false,
                kill_switch_state: false,
                kill_switch_reason: null,
                active_policy_version: 1,
                active_policy_digest: "d1",
                active_policy_rules: null,
                edges: [],
                updated_at: "2026-12-29T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/v1/console/attention")) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            generated_at: "2026-12-29T12:00:00Z",
            environment_id: null,
            pending_approvals_count: 0,
            total_count: 0,
            critical_count: 0,
            warning_count: 0,
            items: [],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/v1/change-proposals")) {
        return new Response(JSON.stringify({ proposals: [] }), { status: 200 });
      }
      if (url === "/v1/edges") {
        return new Response(JSON.stringify({ gateways: [], credentials: [] }), { status: 200 });
      }
      if (url === "/v1/agents") {
        return new Response(JSON.stringify({ agents: [] }), { status: 200 });
      }
      if (url === "/health") {
        return new Response(JSON.stringify({ status: "ok", plane: "control-plane" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/"]} />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Operations" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Infrastructure" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Governance & Trust" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Administration" })).toBeTruthy();
    });

    // Collapsible navigation section works with aria-expanded
    const infraBtn = screen.getByRole("button", { name: "Infrastructure" });
    expect(infraBtn.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(infraBtn);
    expect(infraBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(infraBtn);
    expect(infraBtn.getAttribute("aria-expanded")).toBe("true");

    // Global Cmd/Ctrl+K command search opens and closes cleanly
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Search Handrail console" })).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Search Handrail console" })).toBeNull();
    });

    // Select Tenant A environment, then switch to Tenant B -> environment resets to ALL and shows Beta only
    const envSelect = (await screen.findByLabelText("Active environment")) as HTMLSelectElement;
    await waitFor(() => expect(screen.getByRole("option", { name: "alpha-shadow" })).toBeTruthy());
    fireEvent.change(envSelect, { target: { value: "env-alpha-1" } });
    expect(envSelect.value).toBe("env-alpha-1");

    const orgSelect = screen.getByLabelText("Active organization") as HTMLSelectElement;
    fireEvent.change(orgSelect, { target: { value: "tenant-b" } });

    await waitFor(() => {
      const updatedEnvSelect = screen.getByLabelText("Active environment") as HTMLSelectElement;
      expect(updatedEnvSelect.value).toBe("ALL");
      expect(screen.getByRole("option", { name: "beta-shadow" })).toBeTruthy();
      expect(screen.queryByRole("option", { name: "alpha-shadow" })).toBeNull();
    });
  });
});
