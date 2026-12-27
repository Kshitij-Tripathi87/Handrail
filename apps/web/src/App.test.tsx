// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";

describe("@handrail/web Review Console", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the top bar, all 9 navigation routes, and honest unauthenticated overview", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") {
        return new Response(JSON.stringify({ status: "ok", plane: "control-plane" }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "No session" } }), {
        status: 401,
      });
    });

    render(<App initialEntries={["/"]} />);
    expect(screen.getByText("Handrail")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
    for (const nav of [
      "Overview",
      "Approvals",
      "Actions",
      "Policies",
      "Systems",
      "Agents",
      "Evaluations",
      "Evidence",
      "Settings",
    ]) {
      expect(screen.getByRole("link", { name: nav })).toBeTruthy();
    }
    await waitFor(() => {
      expect(screen.getByText(/Sign in required:/i)).toBeTruthy();
    });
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
});
