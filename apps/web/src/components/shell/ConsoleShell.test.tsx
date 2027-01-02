// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../../App";
import { RowActionMenu } from "../ui/RowActionMenu";
import { cleanOperationalTitle, formatActionTitle, formatActorName } from "../../lib/formatters";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  try {
    window.localStorage?.clear?.();
  } catch {
    // Node 25 jsdom without --localstorage-file
  }
  document.documentElement.dataset.theme = "dark";
  document.documentElement.classList.add("dark");
});

describe("Enterprise Console Shell (Stage 1 Dual-Theme Hybrid Shell)", () => {
  it("renders the minimal 5-view sidebar, toggles Graphite Dark / Kestrel Light, collapses to icon rail, supports Cmd/Ctrl+K, and resets state on tenant switch", async () => {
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
      expect(screen.getByRole("link", { name: "Overview" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Approvals" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Proposals" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Agents & Edge" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Policies" })).toBeTruthy();
    });

    // Secondary/admin clutter is intentionally excluded from the minimal sidebar
    const navEl = document.getElementById("handrail-sidebar-nav");
    expect(navEl?.textContent).not.toContain("Billing");
    expect(navEl?.textContent).not.toContain("Alerts & Incidents");
    expect(navEl?.textContent).not.toContain("Settings");
    expect(navEl?.textContent).not.toContain("Team & Access");

    // Graphite Dark is the default theme, toggling switches to Kestrel Light cleanly
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    // Sidebar rail collapses to compact icon rail and expands cleanly
    const sidebar = document.getElementById("handrail-sidebar-nav");
    expect(sidebar?.getAttribute("data-collapsed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Collapse navigation rail" }));
    expect(sidebar?.getAttribute("data-collapsed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Expand navigation rail" }));
    expect(sidebar?.getAttribute("data-collapsed")).toBe("false");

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

  it("renders accessible RowActionMenu and clean domain formatters", () => {
    const onAck = vi.fn();
    render(
      <RowActionMenu
        label="Alert actions"
        items={[
          { id: "ack", label: "Acknowledge", onSelect: onAck },
          { id: "resolve", label: "Resolve", tone: "danger", dividerBefore: true, onSelect: () => undefined },
        ]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Alert actions" }));
    expect(screen.getByRole("menu", { name: "Alert actions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Acknowledge" }));
    expect(onAck).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

    expect(formatActionTitle("customer.set_support_tier@1")).toBe("Update customer support tier");
    expect(cleanOperationalTitle("Edge credential revoked (dc3fb8ec-5c9f-47fd-b4eb-fe9d46c59999)")).toBe(
      "Edge credential revoked"
    );
    expect(
      formatActorName("11111111-2222-3333-4444-555555555555", {
        id: "11111111-2222-3333-4444-555555555555",
        subject: "alex.chen@veridian.demo",
      })
    ).toBe("alex.chen@veridian.demo");
  });
});
