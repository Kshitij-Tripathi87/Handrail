// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "./App";
import { ActivationChecklist } from "./components/ActivationChecklist";

describe("@handrail/web Review Console", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a dedicated signed-out entry point and hides protected console navigation", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/config") {
        return new Response(
          JSON.stringify({
            oidc_enabled: true,
            local_login_enabled: false,
            production_mode: true,
            production_approvals_enabled: false,
            organization_membership_roles_enabled: false,
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "No session" } }), {
        status: 401,
      });
    });

    render(<App initialEntries={["/"]} />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Sign in to Handrail" })).toBeTruthy();
    });
    await waitFor(() => expect(screen.getByRole("link", { name: /Continue with Single Sign-On/i })).toBeTruthy());
    expect(screen.queryByRole("link", { name: "Overview" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(screen.queryByLabelText("Organisation / tenant ID")).toBeNull();
    expect(screen.getByText(/Gate G7 is disabled/i)).toBeTruthy();
  });

  it("logs in a synthetic demo persona with CSRF and opens the authenticated operator console", async () => {
    let loggedIn = false;
    let loginCsrfHeader: string | null = null;
    const demoPersona = {
      label: "Maya Lin",
      role: "org_owner, reviewer",
      tenant_id: "t1",
      username: "maya.lin@northstar.demo",
      password: "demo-password",
      description: "Synthetic owner persona.",
    };
    const session = {
      authenticated: true,
      id: "u1",
      tenant_id: "t1",
      role: "org_owner",
      roles: ["org_owner", "reviewer"],
      mfa_verified: true,
      synthetic_demo_mfa: false,
      auth_method: "local_dev",
      subject: demoPersona.username,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/auth/me") {
        return loggedIn
          ? new Response(JSON.stringify(session), { status: 200 })
          : new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "No session" } }), { status: 401 });
      }
      if (url === "/auth/identity") {
        return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "No identity" } }), { status: 401 });
      }
      if (url === "/auth/config") {
        return new Response(JSON.stringify({
          oidc_enabled: false,
          local_login_enabled: true,
          production_mode: false,
          production_approvals_enabled: false,
          organization_membership_roles_enabled: false,
        }), { status: 200 });
      }
      if (url === "/demo/status") {
        return new Response(JSON.stringify({
          enabled: true,
          organization_name: "Northstar FinOps",
          personas: [demoPersona],
          target_customers: [],
        }), { status: 200 });
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "anonymous-csrf-token" }), { status: 200 });
      }
      if (url === "/auth/login" && method === "POST") {
        loginCsrfHeader = new Headers(init?.headers).get("x-csrf-token");
        loggedIn = true;
        return new Response(JSON.stringify(session), { status: 200 });
      }
      if (url === "/v1/identity/organizations") {
        return new Response(JSON.stringify({ identity_id: null, active_tenant_id: "t1", organizations: [] }), { status: 200 });
      }
      if (url === "/health") {
        return new Response(JSON.stringify({ status: "ok", plane: "control-plane" }), { status: 200 });
      }
      if (url === "/v1/change-proposals") {
        return new Response(JSON.stringify({ proposals: [] }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(JSON.stringify({ environments: [] }), { status: 200 });
      }
      if (url === "/v1/edges") {
        return new Response(JSON.stringify({ gateways: [], credentials: [] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/"]} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Maya Lin/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Maya Lin/i }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
    });
    expect(loginCsrfHeader).toBe("anonymous-csrf-token");
    expect(screen.getByText(/maya\.lin@northstar\.demo \(org_owner\)/)).toBeTruthy();
  });

  it("loads live PENDING_REVIEW proposal diff and completes CSRF-protected human approval modal", async () => {
    let approved = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "reviewer",
            mfa_verified: true,
            subject: "reviewer",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-tok-1" }), { status: 200 });
      }
      if (url.startsWith("/v1/change-proposals?status=PENDING_REVIEW")) {
        return new Response(
          JSON.stringify({
            proposals: approved
              ? []
              : [
                  {
                    id: "p-101",
                    tenant_id: "t1",
                    environment_id: "e1",
                    agent_id: "a1",
                    action_name: "customer.set_support_tier",
                    action_version: 1,
                    policy_version: 1,
                    mode: "live",
                    status: "PENDING_REVIEW",
                    terminal_reason: null,
                    decision_source: null,
                    reconciliation_required: false,
                    parameters: { customer_id: "cus_101", support_tier: "priority" },
                    request_digest: "rd1",
                    preview_digest: "pd1",
                    target_set_digest: "tsd1",
                    reason: "VIP ticket",
                    revision: 1,
                    expires_at: "2026-12-26T10:00:00Z",
                    undo_expires_at: null,
                    created_at: "2026-12-25T10:00:00Z",
                    updated_at: "2026-12-25T10:00:00Z",
                  },
                ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/change-proposals/p-101") {
        return new Response(
          JSON.stringify({
            proposal: {
              id: "p-101",
              action_name: "customer.set_support_tier",
              action_version: 1,
              policy_version: 1,
              status: "PENDING_REVIEW",
              preview_digest: "pd1",
            },
            snapshot: {
              row_count: 1,
              pk_set_digest: "tsd1",
              redacted_diff: [
                {
                  before: { customer_id: "cus_101", support_tier: "standard" },
                  after: { customer_id: "cus_101", support_tier: "priority" },
                  redacted_columns: ["email", "phone", "payment_reference"],
                },
              ],
            },
            approval: null,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/change-proposals/p-101/approve" && init?.method === "POST") {
        approved = true;
        return new Response(JSON.stringify({ proposal_id: "p-101", status: "APPROVED" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/approvals"]} />);
    await waitFor(() => {
      expect(screen.getByText(/email, phone, payment_reference/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Approve Proposal" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeTruthy();

    const reasonInput = screen.getByLabelText(/Audit Reason/i);
    fireEvent.change(reasonInput, { target: { value: "Verified SLA approval" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign & Approve" }));

    await waitFor(() => {
      expect(approved).toBe(true);
    });
  });

  it("PILOT-SHADOW-009: displays SHADOW EVALUATED and NO-OP badges and hides approval/undo controls for OIDC auditor", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "oidc-sub-1",
            tenant_id: "t1",
            role: "auditor",
            mfa_verified: false,
            auth_method: "oidc",
            subject: "partner.observer@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/v1/change-proposals")) {
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: "p-shadow-1",
                tenant_id: "t1",
                environment_id: "e-shadow",
                agent_id: "a1",
                action_name: "customer.set_support_tier",
                action_version: 1,
                policy_version: 1,
                mode: "shadow",
                status: "PROPOSED",
                terminal_reason: null,
                decision_source: "policy",
                reconciliation_required: false,
                parameters: { customer_id: "cus_101", support_tier: "priority" },
                request_digest: "rd-s1",
                preview_digest: "pd-s1",
                target_set_digest: "tsd-s1",
                reason: "Shadow observation",
                revision: 1,
                expires_at: "2026-12-26T10:00:00Z",
                undo_expires_at: null,
                created_at: "2026-12-26T09:00:00Z",
                updated_at: "2026-12-26T09:00:00Z",
              },
              {
                id: "p-noop-1",
                tenant_id: "t1",
                environment_id: "e-shadow",
                agent_id: "a1",
                action_name: "customer.set_support_tier",
                action_version: 1,
                policy_version: 1,
                mode: "live",
                status: "REJECTED",
                terminal_reason: "no_op",
                decision_source: "policy",
                reconciliation_required: false,
                parameters: { customer_id: "cus_102", support_tier: "priority" },
                request_digest: "rd-n1",
                preview_digest: "pd-n1",
                target_set_digest: "tsd-n1",
                reason: "Already priority",
                revision: 1,
                expires_at: "2026-12-26T10:00:00Z",
                undo_expires_at: null,
                created_at: "2026-12-26T09:01:00Z",
                updated_at: "2026-12-26T09:01:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/actions"]} />);
    await waitFor(() => {
      expect(screen.getByText("SHADOW-ONLY OBSERVER")).toBeTruthy();
      expect(screen.getByText("SHADOW EVALUATED (No Write)")).toBeTruthy();
      expect(screen.getByText("NO-OP (Unchanged)")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /Request Undo/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve Proposal/i })).toBeNull();
  });

  it("renders Organization console with members, usage, subscription, and read-only Gate G7 boundary", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u-owner",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            auth_method: "oidc",
            subject: "owner@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1") {
        return new Response(
          JSON.stringify({
            organization: {
              tenant_id: "t1",
              organization_id: "o1",
              name: "Acme Pilot Org",
              region: "us-east-1",
              isolation_mode: "shared_rls",
              retention_days: 90,
              lifecycle_status: "active",
              idp_issuer: "https://idp.acme.test",
              legal_hold: false,
              closed_at: null,
              created_at: "2026-12-26T00:00:00Z",
              updated_at: "2026-12-26T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/members") {
        return new Response(
          JSON.stringify({
            members: [
              {
                membership_id: "m1",
                identity_id: "id1",
                tenant_id: "t1",
                user_id: "u-owner",
                external_subject: "owner@acme.test",
                membership_status: "active",
                user_status: "active",
                roles: ["org_owner"],
                created_at: "2026-12-26T00:00:00Z",
                updated_at: "2026-12-26T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/invitations") {
        return new Response(JSON.stringify({ invitations: [], nextCursor: null }), { status: 200 });
      }
      if (url === "/v1/organizations/t1/usage") {
        return new Response(
          JSON.stringify({
            tenant_id: "t1",
            period_key: "2026-12",
            plan_code: "hosted_enterprise_v1",
            plan_version: 1,
            monthly_proposal_quota: 1000000,
            committed_proposals: 12,
            totals_by_metric: { "proposal.submitted": 12 },
            target_writes_authorized: false,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/subscription") {
        return new Response(
          JSON.stringify({
            subscription: {
              id: "sub-1",
              plan_code: "hosted_enterprise_v1",
              plan_version: 1,
              state: "active",
              provider: "mock",
              grace_until: null,
              read_only_enforced: false,
              target_writes_authorized: false,
            },
            plan: {
              plan_code: "hosted_enterprise_v1",
              display_name: "Hosted Control Plane — Enterprise",
              monthly_proposal_quota: 1000000,
              max_active_edges: 25,
              max_active_seats: 500,
              evidence_retention_days: 365,
              target_writes_authorized: false,
            },
            g7_customer_writes_enabled: false,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/identity/organizations") {
        return new Response(JSON.stringify({ identity_id: "id1", active_tenant_id: "t1", organizations: [] }), {
          status: 200,
        });
      }
      if (url === "/v1/organizations/t1/notifications") {
        return new Response(JSON.stringify({ notifications: [] }), { status: 200 });
      }
      if (url === "/v1/organizations/t1/audit") {
        return new Response(JSON.stringify({ events: [], nextCursor: null }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(JSON.stringify({ environments: [] }), { status: 200 });
      }
      if (url === "/v1/agents") {
        return new Response(JSON.stringify({ agents: [] }), { status: 200 });
      }
      if (url === "/v1/change-proposals") {
        return new Response(JSON.stringify({ proposals: [] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/organization"]} />);
    await waitFor(() => {
      expect(screen.getByText("Acme Pilot Org")).toBeTruthy();
      expect(screen.getByText(/DISABLED \(Shadow-Only Boundary\)/i)).toBeTruthy();
      expect(screen.getByText(/Hosted Control Plane — Enterprise/i)).toBeTruthy();
      expect(screen.getByText("owner@acme.test")).toBeTruthy();
      expect(screen.getByText(/Organization onboarding progress/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Create organization/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Edit settings/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: /Edit roles/i })).toBeTruthy();
    });
    // Gate G7 must be read-only — never a write-enable toggle
    expect(screen.queryByRole("button", { name: /Enable.*Write/i })).toBeNull();
  });

  it("renders Execution Inspector with 5-stage lifecycle, readback verification, and Policy Simulator", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner", "reviewer"],
            mfa_verified: true,
            subject: "owner@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-1" }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(
          JSON.stringify({
            environments: [
              {
                id: "env-1",
                name: "pilot-shadow",
                write_enabled: false,
                kill_switch_state: false,
                kill_switch_reason: null,
                active_policy_version: 1,
                active_policy_digest: "dig1",
                active_policy_rules: { schema_version: 1, policy_id: "p1", version: 1, environment: "pilot-shadow", valid_until: "2027-01-01T00:00:00Z", default_decision: "deny", rules: [] },
                edges: [],
                updated_at: "2026-12-26T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/policies/env-1/simulate") {
        return new Response(
          JSON.stringify({
            simulated: true,
            environment: "pilot-shadow",
            environment_mode: "shadow_only",
            effective_mode: "shadow",
            decision: "REQUIRE_APPROVAL",
            rule_id: "require_approval.customer.set_support_tier",
            reason: "Human reviewer approval required (role: reviewer)",
            redacted_diff: [
              {
                before: { customer_id: "cus_101", support_tier: "standard" },
                after: { customer_id: "cus_101", support_tier: "priority" },
                redacted_columns: ["email", "phone"],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/policies"]} />);
    await waitFor(() => {
      expect(screen.getByText(/Deterministic Policy Simulator/i)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Simulate policy/i }));
    await waitFor(() => {
      expect(screen.getByText(/Decision: REQUIRE_APPROVAL/i)).toBeTruthy();
      expect(screen.getByText(/email, phone/i)).toBeTruthy();
    });
  });

  it("renders OnboardingGate for an authenticated unbound first-login OIDC identity and extracts #token= from URL hash", async () => {
    const syntheticInviteToken = ["hr_inv_", "a".repeat(32)].join("");
    window.location.hash = `#token=${syntheticInviteToken}`;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "No tenant selected" } }), {
          status: 401,
        });
      }
      if (url === "/auth/identity") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            identity_id: "id-new-1",
            subject: "alex.chen@veridian.demo",
            verified_email: "alex.chen@veridian.demo",
            active_tenant_id: null,
            mfa_verified: true,
            synthetic_demo_mfa: true,
            auth_method: "oidc",
            organizations: [],
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-onboard" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/"]} />);
    await waitFor(() => {
      expect(screen.getByText(/Welcome to Handrail/i)).toBeTruthy();
      expect(screen.getByText(/Synthetic demo MFA \(non-production\)/i)).toBeTruthy();
      expect(screen.getByRole("heading", { name: /Create a new organization/i })).toBeTruthy();
      expect(screen.getByRole("heading", { name: /Accept an invitation/i })).toBeTruthy();
      expect((screen.getByPlaceholderText("hr_inv_...") as HTMLInputElement).value).toBe(syntheticInviteToken);
    });
    window.location.hash = "";
  });

  it("renders SystemsPage Edge Gateway enrollment form and Incident Recovery Dead-Letter Outbox panel", async () => {
    let enrolled = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner", "security_admin"],
            mfa_verified: true,
            subject: "owner@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-sys" }), { status: 200 });
      }
      if (url === "/v1/identity/organizations") {
        return new Response(JSON.stringify({ identity_id: "id1", active_tenant_id: "t1", organizations: [] }), {
          status: 200,
        });
      }
      if (url === "/v1/environments") {
        return new Response(
          JSON.stringify({
            environments: [
              {
                id: "env-1",
                name: "pilot-shadow",
                write_enabled: false,
                kill_switch_state: false,
                kill_switch_reason: null,
                active_policy_version: 1,
                active_policy_digest: "d1",
                active_policy_rules: null,
                edges: [],
                updated_at: "2026-12-26T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/edges") {
        return new Response(
          JSON.stringify({
            gateways: [],
            credentials: enrolled
              ? [
                  {
                    id: "ec-1",
                    edge_id: "edge_01",
                    edge_name: "edge-new-01",
                    key_id: "k1",
                    environment_id: "env-1",
                    shadow_only: true,
                    expires_at: "2027-01-25T00:00:00Z",
                    created_at: "2026-12-26T00:00:00Z",
                    revoked_at: null,
                  },
                ]
              : [],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/environments/env-1/edges/enroll" && init?.method === "POST") {
        enrolled = true;
        return new Response(
          JSON.stringify({
            edge: {
              id: "ec-1",
              edge_id: "edge_01",
              edge_name: "edge-new-01",
              key_id: "k1",
              environment_id: "env-1",
              environment_name: "pilot-shadow",
              shadow_only: true,
              expires_at: "2027-01-25T00:00:00Z",
              created_at: "2026-12-26T00:00:00Z",
              revoked_at: null,
            },
            token: "hr_edg_testkey.testsecret",
            enrollment_env: {
              HANDRAIL_TENANT_ID: "t1",
              HANDRAIL_ENVIRONMENT_ID: "env-1",
              HANDRAIL_EDGE_ID: "edge_01",
            },
            notice: "Store this token securely.",
          }),
          { status: 201 }
        );
      }
      if (url === "/v1/outbox/dead-letter") {
        return new Response(
          JSON.stringify({
            tasks: [
              {
                id: "dl-1",
                environment_id: "env-1",
                proposal_id: "prop-err-1",
                task_type: "PREVIEW",
                status: "DEAD_LETTER",
                attempts: 5,
                dead_letter_reason: "Edge disconnected mid-preview",
                last_error_code: "EDGE_OFFLINE",
                updated_at: "2026-12-26T10:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/systems"]} />);
    await waitFor(() => {
      expect(screen.getByText(/Enroll outbound-only Edge Gateway/i)).toBeTruthy();
      expect(screen.getByText(/Incident Recovery — Dead-Letter Outbox/i)).toBeTruthy();
      expect(screen.getByText(/Edge disconnected mid-preview/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("edge-aws-prod-shadow-01"), { target: { value: "edge-new-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Enroll Edge" }));

    await waitFor(() => {
      expect(screen.getByText(/hr_edg_testkey\.testsecret/i)).toBeTruthy();
    });
  });

  it("remounts pages on organization switch so plaintext tokens never leak across tenants", async () => {
    let activeTenantId = "t-org-a";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: activeTenantId === "t-org-a" ? "u-a" : "u-b",
            tenant_id: activeTenantId,
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            subject: "multi-org-owner",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-switch-1" }), { status: 200 });
      }
      if (url === "/v1/identity/organizations") {
        return new Response(
          JSON.stringify({
            organizations: [
              {
                tenant_id: "t-org-a",
                organization_id: "org-a",
                organization_name: "Org Alpha",
                region: "us-east-1",
                lifecycle_status: "active",
                membership_status: "active",
                user_id: "u-a",
                roles: ["org_owner"],
              },
              {
                tenant_id: "t-org-b",
                organization_id: "org-b",
                organization_name: "Org Beta",
                region: "eu-west-1",
                lifecycle_status: "active",
                membership_status: "active",
                user_id: "u-b",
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
                id: activeTenantId === "t-org-a" ? "env-a" : "env-b",
                name: activeTenantId === "t-org-a" ? "alpha-shadow" : "beta-shadow",
                write_enabled: false,
                kill_switch_state: false,
                active_policy_version: 1,
                edges: [],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/edges") {
        return new Response(JSON.stringify({ gateways: [], credentials: [] }), { status: 200 });
      }
      if (url === "/v1/outbox/dead-letter") {
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 });
      }
      if (url === "/v1/environments/env-a/edges/enroll" && method === "POST") {
        return new Response(
          JSON.stringify({
            edge: {
              id: "cred-a",
              edge_id: "edge-a",
              edge_name: "edge-alpha",
              key_id: "ek-alpha",
              environment_id: "env-a",
              shadow_only: true,
              expires_at: "2027-01-25T00:00:00Z",
              created_at: "2026-12-26T00:00:00Z",
              revoked_at: null,
            },
            token: "hr_edg_alpha_secret_only_for_org_a",
            enrollment_env: { HANDRAIL_TENANT_ID: "t-org-a" },
            notice: "Store securely.",
          }),
          { status: 201 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/systems"]} />);
    await waitFor(() => {
      expect(screen.getByLabelText("Active organization")).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("edge-aws-prod-shadow-01"), { target: { value: "edge-alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Enroll Edge" }));

    await waitFor(() => {
      expect(screen.getByText(/hr_edg_alpha_secret_only_for_org_a/)).toBeTruthy();
    });

    // Switch to Org Beta -> SystemsPage MUST remount and clear Org Alpha's plaintext Edge token
    fireEvent.change(screen.getByLabelText("Active organization"), { target: { value: "t-org-b" } });
    await waitFor(() => {
      expect(screen.queryByText(/hr_edg_alpha_secret_only_for_org_a/)).toBeNull();
    });
  });

  it("renders live ActivationChecklist distinguishing enrolled-not-checked-in Edge from recent heartbeat and links to proposal trace", async () => {
    let heartbeatSeen = false;
    let proposalSeen = false;
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") {
        return new Response(JSON.stringify({ status: "ok", plane: "control-plane" }), { status: 200 });
      }
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            subject: "founder@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/identity/organizations") {
        return new Response(
          JSON.stringify({
            organizations: [
              {
                tenant_id: "t1",
                organization_id: "o1",
                organization_name: "Acme Clean Tenant",
                region: "us-east-1",
                lifecycle_status: "active",
                membership_status: "active",
                user_id: "u1",
                roles: ["org_owner"],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/environments") {
        return new Response(
          JSON.stringify({
            environments: [
              {
                id: "env-shadow",
                name: "pilot-shadow",
                write_enabled: false,
                kill_switch_state: false,
                kill_switch_reason: null,
                active_policy_version: 1,
                active_policy_digest: "pol-dig-1",
                active_policy_rules: null,
                edges: heartbeatSeen
                  ? [
                      {
                        id: "edge-1",
                        tenant_id: "t1",
                        environment_id: "env-shadow",
                        edge_name: "edge-acme-01",
                        bundle_version: 1,
                        last_heartbeat_at: nowIso,
                        status: "connected",
                      },
                    ]
                  : [],
                updated_at: nowIso,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/edges") {
        return new Response(
          JSON.stringify({
            gateways: heartbeatSeen
              ? [
                  {
                    id: "edge-1",
                    tenant_id: "t1",
                    environment_id: "env-shadow",
                    edge_name: "edge-acme-01",
                    bundle_version: 1,
                    last_heartbeat_at: nowIso,
                    status: "connected",
                  },
                ]
              : [],
            credentials: [
              {
                id: "ec-1",
                edge_id: "edge-1",
                edge_name: "edge-acme-01",
                key_id: "ek1",
                environment_id: "env-shadow",
                shadow_only: true,
                expires_at: futureIso,
                revoked_at: null,
                created_at: nowIso,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/agents") {
        return new Response(
          JSON.stringify({
            agents: [
              {
                id: "ag-1",
                client_id: "agent-triage",
                key_id: "ak1",
                environment_id: "env-shadow",
                scopes: ["propose", "read"],
                expires_at: futureIso,
                revoked_at: null,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/change-proposals") {
        return new Response(
          JSON.stringify({
            proposals: proposalSeen
              ? [
                  {
                    id: "prop-first-1",
                    tenant_id: "t1",
                    environment_id: "env-shadow",
                    agent_id: "ag-1",
                    action_name: "customer.set_support_tier",
                    action_version: 1,
                    policy_version: 1,
                    mode: "shadow",
                    status: "PROPOSED",
                    terminal_reason: null,
                    decision_source: "policy",
                    reconciliation_required: false,
                    parameters: { customer_id: "cus_101", support_tier: "priority" },
                    request_digest: "rd-1",
                    preview_digest: "pd-1",
                    target_set_digest: "tsd-1",
                    reason: "First shadow preview",
                    revision: 1,
                    expires_at: futureIso,
                    undo_expires_at: null,
                    created_at: nowIso,
                    updated_at: nowIso,
                  },
                ]
              : [],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/members") {
        return new Response(JSON.stringify({ members: [], nextCursor: null }), { status: 200 });
      }
      if (url === "/v1/organizations/t1/invitations") {
        return new Response(JSON.stringify({ invitations: [], nextCursor: null }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/"]} />);
    await waitFor(() => {
      expect(screen.getAllByText(/Waiting for first heartbeat/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText("Acme Clean Tenant")).toBeTruthy();
    });

    cleanup();
    render(
      <MemoryRouter>
        <ActivationChecklist
          session={{
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            subject: "founder@acme.test",
          }}
        />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getAllByText(/Waiting for first heartbeat/i).length).toBeGreaterThanOrEqual(1);
    });

    heartbeatSeen = true;
    proposalSeen = true;
    fireEvent.click(screen.getByRole("button", { name: /Refresh setup/i }));

    await waitFor(() => {
      expect(screen.getByText(/5 of 5 required complete/i)).toBeTruthy();
      const inspectLink = screen.getByRole("link", { name: "Inspect shadow result" });
      expect(inspectLink.getAttribute("href")).toContain("/actions?proposal=prop-first-1");
    });
  });

  it("renders AgentsPage tabbed TS/Python/curl quickstarts without leaking raw one-time bearer tokens into snippets", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            subject: "owner@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-ag" }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(
          JSON.stringify({
            environments: [
              {
                id: "env-1",
                name: "pilot-shadow",
                write_enabled: false,
                kill_switch_state: false,
                kill_switch_reason: null,
                active_policy_version: 1,
                active_policy_digest: "d1",
                active_policy_rules: null,
                edges: [],
                updated_at: "2026-12-28T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/agents" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            agent: {
              id: "ag-new",
              client_id: "agent-triage-1",
              key_id: "ak-1",
              environment_id: "env-1",
              environment_name: "pilot-shadow",
              scopes: ["propose", "read"],
              expires_at: "2027-01-27T00:00:00Z",
              revoked_at: null,
            },
            token: "hr_ag_ak1_supersecretvalue",
            notice: "Copy once",
          }),
          { status: 201 }
        );
      }
      if (url === "/v1/agents") {
        return new Response(JSON.stringify({ agents: [] }), { status: 200 });
      }
      if (url === "/v1/agents/delegations") {
        return new Response(JSON.stringify({ delegations: [] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/agents"]} />);
    await waitFor(() => {
      expect(screen.getByPlaceholderText("agent-support-triage")).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("agent-support-triage"), { target: { value: "agent-triage-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Register agent" }));

    await waitFor(() => {
      expect(screen.getByText("hr_ag_ak1_supersecretvalue")).toBeTruthy();
    });

    // TypeScript snippet must NOT contain raw bearer token
    const tsPre = screen.getByLabelText("TypeScript example");
    expect(tsPre.textContent).toContain("proposeChange");
    expect(tsPre.textContent).not.toContain("hr_ag_ak1_supersecretvalue");

    // Switch to Python SDK tab -> must use Python SDK and not contain raw token
    fireEvent.click(screen.getByRole("tab", { name: "Python SDK" }));
    const pyPre = screen.getByLabelText("Python example");
    expect(pyPre.textContent).toContain("propose_change");
    expect(pyPre.textContent).not.toContain("hr_ag_ak1_supersecretvalue");

    // Switch to HTTP (curl) tab -> must reference $HANDRAIL_TOKEN, not raw token
    fireEvent.click(screen.getByRole("tab", { name: "HTTP (curl)" }));
    const curlPre = screen.getByLabelText("HTTP curl example");
    expect(curlPre.textContent).toContain("/v1/change-proposals");
    expect(curlPre.textContent).not.toContain("hr_ag_ak1_supersecretvalue");

    // Hide token button scrubs token from DOM
    fireEvent.click(screen.getByRole("button", { name: "Hide token" }));
    expect(screen.queryByText("hr_ag_ak1_supersecretvalue")).toBeNull();
  });

  it("renders dedicated Usage & Billing page with current active human seats, deferred billing disclosure, and zero write authority", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "org_owner",
            roles: ["org_owner"],
            mfa_verified: true,
            subject: "owner@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/usage") {
        return new Response(
          JSON.stringify({
            tenant_id: "t1",
            period_key: "2026-12",
            plan_code: "shadow_pilot_v1",
            plan_version: 1,
            monthly_proposal_quota: 10000,
            committed_proposals: 7,
            totals_by_metric: { "proposal.submitted": 7 },
            target_writes_authorized: false,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/subscription") {
        return new Response(
          JSON.stringify({
            active_human_seats: 2,
            subscription: {
              id: "sub-1",
              plan_code: "shadow_pilot_v1",
              plan_version: 1,
              state: "trialing",
              provider: "none",
              grace_until: null,
              read_only_enforced: false,
              target_writes_authorized: false,
            },
            plan: {
              plan_code: "shadow_pilot_v1",
              display_name: "Shadow Pilot",
              monthly_proposal_quota: 10000,
              max_active_edges: 5,
              max_active_seats: 25,
              evidence_retention_days: 90,
              target_writes_authorized: false,
            },
            g7_customer_writes_enabled: false,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/organizations/t1/invitations") {
        return new Response(
          JSON.stringify({
            invitations: [
              {
                id: "inv-1",
                tenant_id: "t1",
                email_normalized: "pending@acme.test",
                roles: ["auditor"],
                status: "pending",
                policy_version: null,
                invited_by_user_id: "u1",
                accepted_by_user_id: null,
                expires_at: "2027-01-01T00:00:00Z",
                created_at: "2026-12-28T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/billing"]} />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Usage & Billing/i })).toBeTruthy();
      expect(screen.getByText(/1 pending/i)).toBeTruthy();
      expect(screen.getByText(/DISABLED \(Shadow-Only Boundary\)/i)).toBeTruthy();
      expect(screen.getByText(/not invoice-ready monthly seat-day proration/i)).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /Checkout|Upgrade|Pay/i })).toBeNull();
  });

  it("handles 403 on dead-letter outbox gracefully for reviewer on SystemsPage and confirms Edge revocation via dialog for admin", async () => {
    let revoked = false;
    let role: "reviewer" | "security_admin" = "reviewer";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role,
            roles: [role],
            mfa_verified: true,
            subject: `${role}@acme.test`,
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-rev" }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(
          JSON.stringify({
            environments: [
              {
                id: "env-1",
                name: "pilot-shadow",
                write_enabled: false,
                kill_switch_state: false,
                kill_switch_reason: null,
                active_policy_version: 1,
                active_policy_digest: "d1",
                active_policy_rules: null,
                edges: [],
                updated_at: "2026-12-28T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/edges") {
        return new Response(
          JSON.stringify({
            gateways: [],
            credentials: [
              {
                id: "cred-1",
                edge_id: "edge-1",
                edge_name: "edge-shadow-01",
                key_id: "ek-1",
                environment_id: "env-1",
                shadow_only: true,
                expires_at: "2027-01-28T00:00:00Z",
                revoked_at: revoked ? "2026-12-28T10:00:00Z" : null,
                created_at: "2026-12-28T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/outbox/dead-letter") {
        if (role === "reviewer") {
          return new Response(
            JSON.stringify({ error: { code: "FORBIDDEN", message: "Auditor or admin required", request_id: "r1" } }),
            { status: 403 }
          );
        }
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 });
      }
      if (url === "/v1/edges/cred-1/revoke" && init?.method === "POST") {
        revoked = true;
        return new Response(JSON.stringify({ revoked: true, edge_id: "edge-1" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    // Reviewer sees environments & Edges cleanly despite 403 on dead-letter outbox
    const first = render(<App initialEntries={["/systems"]} />);
    await waitFor(() => {
      expect(screen.getAllByText("pilot-shadow").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/Dead-letter inspection requires/i)).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    first.unmount();

    // Security admin must confirm Edge revocation via ConfirmationDialog
    role = "security_admin";
    render(<App initialEntries={["/systems"]} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Audit Reason/i), { target: { value: "Scheduled rotation" } });
    fireEvent.click(screen.getByRole("button", { name: "Revoke Credential" }));

    await waitFor(() => {
      expect(revoked).toBe(true);
      expect(screen.getAllByText("Revoked").length).toBeGreaterThanOrEqual(1);
    });
  });

  it("renders EvidencePage with per-proposal bundle download, offline verifier command, and honest checkpoint disclosure", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "auditor",
            roles: ["auditor"],
            mfa_verified: false,
            subject: "auditor@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/change-proposals") {
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: "prop-ev-100",
                tenant_id: "t1",
                environment_id: "env-1",
                agent_id: "ag-1",
                action_name: "customer.set_support_tier",
                action_version: 1,
                policy_version: 1,
                mode: "shadow",
                status: "PROPOSED",
                terminal_reason: null,
                decision_source: "policy",
                reconciliation_required: false,
                parameters: { customer_id: "cus_101", support_tier: "priority" },
                request_digest: "rd-1",
                preview_digest: "pd-1",
                target_set_digest: "tsd-1",
                reason: "Audit check",
                revision: 1,
                expires_at: "2026-12-29T00:00:00Z",
                undo_expires_at: null,
                created_at: "2026-12-28T00:00:00Z",
                updated_at: "2026-12-28T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/v1/evidence/status?")) {
        return new Response(
          JSON.stringify({
            statuses: [],
            requested_count: 1,
            returned_count: 0,
            generated_at: "2026-12-28T00:00:00Z",
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/evidence"]} />);
    await waitFor(() => {
      expect(screen.getByText(/Verification Boundary & Public-Key Trust Bootstrap/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Download bundle/i })).toBeTruthy();
      expect(screen.getByLabelText("Offline v2 verifier command (public keys only)").textContent).toContain(
        "node packages/verify/dist/cli.js --bundle handrail-evidence-prop-ev-100.json --trust-store handrail-evidence-trust.json"
      );
    });
    expect(screen.queryByText(/--hmac-secret-file/i)).toBeNull();
  });

  it("shows honest read-only labels and role hints on ActivationChecklist for a non-admin auditor", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") {
        return new Response(JSON.stringify({ status: "ok", plane: "control-plane" }), { status: 200 });
      }
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u-aud",
            tenant_id: "t1",
            role: "auditor",
            roles: ["auditor"],
            mfa_verified: false,
            subject: "auditor@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/identity/organizations") {
        return new Response(JSON.stringify({ organizations: [] }), { status: 200 });
      }
      if (url === "/v1/environments") {
        return new Response(JSON.stringify({ environments: [] }), { status: 200 });
      }
      if (url === "/v1/edges") {
        return new Response(JSON.stringify({ gateways: [], credentials: [] }), { status: 200 });
      }
      if (url === "/v1/agents") {
        return new Response(JSON.stringify({ agents: [] }), { status: 200 });
      }
      if (url === "/v1/change-proposals") {
        return new Response(JSON.stringify({ proposals: [] }), { status: 200 });
      }
      if (url === "/v1/organizations/t1/members") {
        return new Response(JSON.stringify({ members: [], nextCursor: null }), { status: 200 });
      }
      if (url === "/v1/organizations/t1/invitations") {
        return new Response(JSON.stringify({ invitations: [], nextCursor: null }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(
      <MemoryRouter>
        <ActivationChecklist
          session={{
            authenticated: true,
            id: "u-aud",
            tenant_id: "t1",
            role: "auditor",
            roles: ["auditor"],
            mfa_verified: false,
            subject: "auditor@acme.test",
          }}
        />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getAllByText(/Requires org_owner or security_admin/i).length).toBeGreaterThanOrEqual(3);
      expect(screen.getByRole("link", { name: "View systems" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "View Edge status" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "View agents" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "View team & roles" })).toBeTruthy();
    });
    expect(screen.queryByRole("link", { name: "Create environment" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Enroll Edge" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Register agent" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Invite reviewers and auditors" })).toBeNull();
  });
});
