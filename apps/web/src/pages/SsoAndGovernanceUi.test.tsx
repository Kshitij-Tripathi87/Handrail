// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  consoleApi,
  type EnvironmentInfo,
  type OrgOidcProviderInfo,
  type SessionInfo,
} from "../api";
import { ThemeProvider } from "../lib/theme";
import { PoliciesPage } from "./PoliciesPage";
import { SettingsPage } from "./SettingsPage";
import { SignInPage } from "./SignInPage";

const ownerSession: SessionInfo = {
  authenticated: true,
  id: "u-owner",
  tenant_id: "00000000-0000-4000-8000-000000000001",
  role: "org_owner",
  roles: ["org_owner", "policy_admin"],
  mfa_verified: true,
  subject: "owner@acme.example",
};

const secAdminSession: SessionInfo = {
  authenticated: true,
  id: "u-sec",
  tenant_id: "00000000-0000-4000-8000-000000000001",
  role: "security_admin",
  roles: ["security_admin"],
  mfa_verified: true,
  subject: "sec@acme.example",
};

const savedProviderFixture: OrgOidcProviderInfo = {
  id: "oidc-1",
  tenant_id: ownerSession.tenant_id,
  org_slug: "acme-corp",
  issuer: "https://idp.acme.example",
  client_id: "handrail-acme",
  client_secret_configured: true,
  authorization_endpoint: null,
  token_endpoint: null,
  jwks_uri: null,
  scopes: "openid profile email",
  role_claim: "groups",
  allowed_mfa_acr_values: [],
  verified_email_domains: ["acme.example"],
  enabled: true,
  created_at: "2027-01-01T00:00:00.000Z",
  updated_at: "2027-01-01T00:00:00.000Z",
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Wave 2 Web Console UI: SSO Discovery, Org OIDC Settings & Policy SoD/Quorum", () => {
  it("SignInPage discovers organization SSO slug by work email and links to /auth/oidc/start?org=<slug>", async () => {
    vi.spyOn(consoleApi, "authConfig").mockResolvedValue({
      oidc_enabled: false,
      local_login_enabled: false,
      production_mode: true,
      production_approvals_enabled: false,
      organization_membership_roles_enabled: true,
    });
    const discoverSpy = vi
      .spyOn(consoleApi, "discoverOrgOidc")
      .mockResolvedValueOnce({ sso_enabled: true, org_slug: "acme-corp" })
      .mockResolvedValueOnce({ sso_enabled: false, org_slug: null });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/approvals"]}>
          <SignInPage demoStatus={null} onSessionChange={vi.fn()} />
        </MemoryRouter>
      </ThemeProvider>
    );

    const emailInput = await screen.findByLabelText("Work email for organization SSO");
    fireEvent.change(emailInput, { target: { value: "alice@acme.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      const ssoLink = screen.getByRole("link", { name: /Continue with acme-corp SSO/i });
      expect(ssoLink.getAttribute("href")).toBe("/auth/oidc/start?org=acme-corp&return_to=%2Fapprovals");
    });
    expect(discoverSpy).toHaveBeenCalledWith("alice@acme.example");

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const retryInput = await screen.findByLabelText("Work email for organization SSO");
    fireEvent.change(retryInput, { target: { value: "stranger@unknown.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(screen.getByText(/No organization SSO provider is configured for that domain/i)).toBeTruthy();
    });
  });

  it("SignInPage routes email-first flow to inline signup (org name + password checklist + visibility toggle), sign-in, and SSO", async () => {
    vi.spyOn(consoleApi, "authConfig").mockResolvedValue({
      oidc_enabled: false,
      local_login_enabled: true,
      local_registration_enabled: true,
      production_mode: false,
      production_approvals_enabled: false,
      organization_membership_roles_enabled: true,
    });
    const identifySpy = vi
      .spyOn(consoleApi, "identifyAuth")
      .mockResolvedValueOnce({
        identifier_kind: "email",
        sso_enabled: false,
        org_slug: null,
        next_step: "register",
      })
      .mockResolvedValueOnce({
        identifier_kind: "org_slug",
        sso_enabled: true,
        org_slug: "veridian-sec",
        next_step: "sso",
      });

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={["/"]}>
          <SignInPage demoStatus={null} onSessionChange={vi.fn()} />
        </MemoryRouter>
      </ThemeProvider>
    );

    const idInput = await screen.findByLabelText("Work email for organization SSO");
    fireEvent.change(idInput, { target: { value: "newfounder@acme.dev" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // New email routes straight to inline account + org creation with live password checklist & toggle
    await screen.findByLabelText("Organization name");
    expect(screen.getByRole("list", { name: "Password requirements" })).toBeTruthy();
    const regPass = screen.getByLabelText("Password") as HTMLInputElement;
    expect(regPass.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(regPass.type).toBe("text");

    // Change back -> enter org slug -> routes straight to SSO button
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const ssoInput = await screen.findByLabelText("Work email for organization SSO");
    fireEvent.change(ssoInput, { target: { value: "veridian-sec" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      const link = screen.getByRole("link", { name: /Continue with veridian-sec SSO/i });
      expect(link.getAttribute("href")).toBe("/auth/oidc/start?org=veridian-sec");
    });
    expect(identifySpy).toHaveBeenNthCalledWith(1, "newfounder@acme.dev");
    expect(identifySpy).toHaveBeenNthCalledWith(2, "veridian-sec");
  });

  it("SettingsPage supports OIDC discovery testing, provider preset fill, and revoking all sessions", async () => {
    vi.spyOn(consoleApi, "authConfig").mockResolvedValue({
      oidc_enabled: false,
      local_login_enabled: true,
      production_mode: false,
      production_approvals_enabled: false,
      organization_membership_roles_enabled: true,
    });
    vi.spyOn(consoleApi, "getOrgOidcProvider").mockResolvedValue({ provider: null });
    const testSpy = vi.spyOn(consoleApi, "testOrgOidcProvider").mockResolvedValue({
      ok: true,
      issuer: "https://accounts.google.com",
      authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      token_endpoint: "https://oauth2.googleapis.com/token",
      jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
      jwks_reachable: true,
      jwks_key_count: 2,
    });
    const revokeAllSpy = vi.spyOn(consoleApi, "revokeAllSessions").mockResolvedValue({ revoked: true });
    const onSessionChange = vi.fn();

    render(
      <MemoryRouter>
        <SettingsPage session={ownerSession} demoStatus={null} onSessionChange={onSessionChange} />
      </MemoryRouter>
    );

    await screen.findByRole("button", { name: "Google Workspace" });
    fireEvent.click(screen.getByRole("button", { name: "Google Workspace" }));
    fireEvent.click(screen.getByRole("button", { name: /Test OIDC Discovery/i }));

    await waitFor(() => {
      expect(testSpy).toHaveBeenCalledWith(
        ownerSession.tenant_id,
        expect.objectContaining({ issuer: "https://accounts.google.com" })
      );
      expect(screen.getByText(/OIDC discovery verified \(2 JWKS signing keys reachable\)/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Sign out all devices" }));
    await waitFor(() => {
      expect(revokeAllSpy).toHaveBeenCalledTimes(1);
      expect(onSessionChange).toHaveBeenCalledWith(null);
    });
  });

  it("SettingsPage allows org_owner to configure, preserve encrypted secret on update, and remove org OIDC provider", async () => {
    vi.spyOn(consoleApi, "authConfig").mockResolvedValue({
      oidc_enabled: true,
      local_login_enabled: false,
      production_mode: true,
      production_approvals_enabled: false,
      organization_membership_roles_enabled: true,
    });
    vi.spyOn(consoleApi, "getOrgOidcProvider").mockResolvedValue({ provider: null });
    const upsertSpy = vi.spyOn(consoleApi, "upsertOrgOidcProvider").mockResolvedValue({
      provider: savedProviderFixture,
    });
    const deleteSpy = vi.spyOn(consoleApi, "deleteOrgOidcProvider").mockResolvedValue({ removed: true });

    render(
      <MemoryRouter>
        <SettingsPage session={ownerSession} demoStatus={null} onSessionChange={vi.fn()} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Organization SSO (OIDC)")).toBeTruthy();
      expect(screen.getByText("Not configured")).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("acme-corp"), { target: { value: "acme-corp" } });
    fireEvent.change(screen.getByPlaceholderText("https://idp.acme.com"), {
      target: { value: "https://idp.acme.example" },
    });
    fireEvent.change(screen.getByPlaceholderText("handrail-console"), { target: { value: "handrail-acme" } });
    fireEvent.change(screen.getByPlaceholderText("Optional for public PKCE clients"), {
      target: { value: "top-secret-value" },
    });
    fireEvent.change(screen.getByPlaceholderText("acme.com, corp.acme.com"), {
      target: { value: "acme.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save SSO Provider" }));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        ownerSession.tenant_id,
        expect.objectContaining({
          org_slug: "acme-corp",
          issuer: "https://idp.acme.example",
          client_id: "handrail-acme",
          client_secret: "top-secret-value",
          verified_email_domains: ["acme.example"],
          enabled: true,
        })
      );
      expect(screen.getByText("Active")).toBeTruthy();
    });

    // Subsequent save without typing a new secret omits client_secret so encrypted secret is preserved
    fireEvent.click(screen.getByRole("button", { name: "Save SSO Provider" }));
    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledTimes(2);
    });
    const secondPayload = upsertSpy.mock.calls[1]?.[1];
    expect(secondPayload?.client_secret).toBeUndefined();

    // 2-step removal confirmation
    fireEvent.click(screen.getByRole("button", { name: /Remove Provider/i }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Remove" }));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith(ownerSession.tenant_id);
      expect(screen.getByText("Not configured")).toBeTruthy();
    });
  });

  it("SettingsPage shows read-only OIDC summary to non-owners without edit or delete buttons", async () => {
    vi.spyOn(consoleApi, "authConfig").mockResolvedValue({
      oidc_enabled: true,
      local_login_enabled: false,
      production_mode: true,
      production_approvals_enabled: false,
      organization_membership_roles_enabled: true,
    });
    vi.spyOn(consoleApi, "getOrgOidcProvider").mockResolvedValue({ provider: savedProviderFixture });

    render(
      <MemoryRouter>
        <SettingsPage session={secAdminSession} demoStatus={null} onSessionChange={vi.fn()} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("acme-corp")).toBeTruthy();
      expect(screen.getByText("https://idp.acme.example")).toBeTruthy();
      expect(screen.getByText(/secret encrypted at rest/i)).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Save SSO Provider" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove Provider/i })).toBeNull();
  });

  it("PoliciesPage displays quorum and creator SoD columns and syncs live governance controls into published JSON", async () => {
    const envWithQuorum: EnvironmentInfo = {
      id: "00000000-0000-4000-8000-000000000020",
      name: "staging",
      mode: "write_enabled",
      write_enabled: true,
      kill_switch_state: false,
      kill_switch_reason: null,
      active_policy_version: 2,
      active_policy_digest: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      active_policy_rules: {
        schema_version: 1,
        policy_id: "pol-staging",
        version: 2,
        environment: "staging",
        valid_until: "2027-06-01T00:00:00.000Z",
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            max_rows_override: 1,
            decision: "require_approval",
            approver_role: "reviewer",
            approval_ttl_seconds: 900,
            enforce_creator_sod: false,
            min_approvals: 2,
          },
        ],
      },
      edges: [],
      updated_at: "2027-01-01T00:00:00.000Z",
    };

    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [envWithQuorum] });
    vi.spyOn(consoleApi, "listPolicyVersions").mockResolvedValue({
      environment_id: envWithQuorum.id,
      environment_name: "staging",
      write_enabled: true,
      active_version: 2,
      versions: [],
    });
    const publishSpy = vi.spyOn(consoleApi, "publishPolicy").mockResolvedValue({
      policy: { version: 3, digest: "dddd" },
      invalidated_proposal_ids: [],
    });

    render(
      <MemoryRouter>
        <PoliciesPage session={ownerSession} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Approval Quorum & Separation of Duties")).toBeTruthy();
      expect(screen.getAllByText("2 distinct").length).toBeGreaterThanOrEqual(1);
    });

    // Update quorum -> 3 distinct, approver role -> security_admin, enable Creator SoD
    fireEvent.change(screen.getByLabelText("Approver role for customer.set_support_tier"), {
      target: { value: "security_admin" },
    });
    fireEvent.change(screen.getByLabelText("Approval quorum for customer.set_support_tier"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByLabelText("Enforce creator SoD for customer.set_support_tier"));

    fireEvent.click(screen.getByRole("button", { name: "Publish Policy Version" }));

    await waitFor(() => {
      expect(publishSpy).toHaveBeenCalledWith(
        envWithQuorum.id,
        expect.objectContaining({
          rules: [
            expect.objectContaining({
              action: "customer.set_support_tier",
              approver_role: "security_admin",
              min_approvals: 3,
              enforce_creator_sod: true,
            }),
          ],
        })
      );
    });
  });
});
