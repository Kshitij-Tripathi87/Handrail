import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  KeyRound,
  LogOut,
  MailPlus,
  Moon,
  PlusCircle,
  Sun,
} from "lucide-react";
import { consoleApi, ConsoleApiError, type IdentitySessionInfo, type SessionInfo } from "../api";
import { useTheme } from "../lib/theme";

function HandrailMark({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M3.5 6.5H16.5M3.5 13.5H16.5M6.5 3.5V16.5M13.5 3.5V16.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Full-screen Workspace Onboarding Gate shown after sign-in/sign-up when the
 * identity is not yet bound to an active organization.
 */
export function OnboardingGate({
  identity,
  onBound,
  onLogout,
}: {
  identity: IdentitySessionInfo;
  onBound: (session: SessionInfo) => void;
  onLogout: () => void;
}) {
  const { theme, toggleTheme } = useTheme();
  const [orgName, setOrgName] = useState("");
  const [orgRegion, setOrgRegion] = useState("us-east-1");
  const [orgRetention, setOrgRetention] = useState("90");
  const [inviteToken, setInviteToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const hash = window.location.hash || "";
    const match = /token=(hr_inv_[0-9a-f]+)/i.exec(hash);
    if (match?.[1]) {
      setInviteToken(match[1]);
      // Scrub one-time token from the browser URL bar immediately after reading.
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);

  const activeOrgs = identity.organizations.filter(
    (org) => org.membership_status === "active" && org.lifecycle_status !== "closed"
  );
  const inactiveOrgs = identity.organizations.filter(
    (org) => org.membership_status !== "active" || org.lifecycle_status === "closed"
  );

  const selectOrganization = async (tenantId: string) => {
    setBusy(true);
    setErr(null);
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const session = await consoleApi.me();
      onBound(session);
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? e.message : "Failed to open organization.");
    } finally {
      setBusy(false);
    }
  };

  const handleProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.provisionOrganization({
        name: orgName.trim(),
        region: orgRegion.trim() || "us-east-1",
        retention_days: Number.parseInt(orgRetention, 10) || 90,
      });
      setMsg(`Created '${res.organization.name}' with environment '${res.default_environment.name}'.`);
      const session = await consoleApi.me();
      onBound(session);
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? e.message : "Failed to create organization.");
    } finally {
      setBusy(false);
    }
  };

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.acceptInvitation(inviteToken.trim());
      setInviteToken("");
      const session = await consoleApi.me();
      onBound(session);
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? e.message : "Failed to accept invitation.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-ink flex flex-col">
      <header className="h-[56px] px-6 sm:px-8 border-b border-hairline flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ink text-canvas">
            <HandrailMark className="h-4 w-4" />
          </span>
          <span className="text-[14px] font-semibold tracking-[-0.02em] text-ink">Handrail</span>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="hidden sm:inline-block font-mono text-[12px] text-ink-muted truncate max-w-[240px]">
            {identity.verified_email ?? identity.subject}
          </span>
          {identity.auth_method === "oidc" && !identity.mfa_verified && (
            <a
              href="/auth/oidc/step-up?return_to=%2F"
              className="inline-flex h-8 items-center rounded-lg bg-accent px-3 text-[12px] font-medium text-white hover:bg-accent-hover transition-colors"
            >
              Verify with MFA
            </a>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onLogout}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12px] font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink disabled:opacity-50 transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-[780px] space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
              Welcome to Handrail
            </h1>
            <p className="text-[13px] text-ink-secondary">
              Select an existing workspace, create a new organization, or accept a team invitation
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[12px] text-ink-muted">
              <span>
                Signed in as <code className="font-mono text-ink-secondary">{identity.subject}</code>
              </span>
              {identity.synthetic_demo_mfa ? (
                <span>Synthetic demo MFA (non-production)</span>
              ) : identity.auth_method === "oidc" ? (
                <span>{identity.mfa_verified ? "OIDC SSO · MFA verified" : "OIDC SSO"}</span>
              ) : null}
            </div>
          </div>

          {msg && (
            <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-4 py-2.5 text-[12.5px] text-status-ok">
              {msg}
            </div>
          )}
          {err && (
            <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-4 py-2.5 text-[12.5px] text-status-danger">
              {err}
            </div>
          )}

          {activeOrgs.length > 0 && (
            <section className="console-card p-5 space-y-3">
              <h2 className="text-[13.5px] font-semibold text-ink flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-status-ok" strokeWidth={1.5} aria-hidden="true" />
                Your organizations ({activeOrgs.length})
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {activeOrgs.map((org) => (
                  <button
                    key={org.tenant_id}
                    type="button"
                    disabled={busy}
                    onClick={() => void selectOrganization(org.tenant_id)}
                    className="group flex items-center justify-between gap-3 rounded-lg border border-hairline bg-surface-subtle p-4 text-left hover:border-border-strong hover:bg-surface-hover disabled:opacity-50 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[13.5px] text-ink flex items-center gap-2 truncate">
                        <Building2 className="h-3.5 w-3.5 text-ink-muted shrink-0" strokeWidth={1.5} aria-hidden="true" />
                        <span className="truncate">{org.organization_name}</span>
                      </div>
                      <div className="mt-1 text-[11.5px] font-mono text-ink-muted">
                        {org.region} · {org.roles.join(", ")}
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 text-ink-muted group-hover:text-ink shrink-0 transition-colors" strokeWidth={1.5} />
                  </button>
                ))}
              </div>
            </section>
          )}

          {inactiveOrgs.length > 0 && (
            <section className="rounded-xl border border-status-warn-border bg-status-warn-bg p-4 space-y-2 text-[12px] text-status-warn">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" strokeWidth={1.5} />
                Inactive memberships ({inactiveOrgs.length})
              </div>
              <ul className="space-y-1 font-mono text-[11.5px]">
                {inactiveOrgs.map((org) => (
                  <li key={org.tenant_id}>
                    {org.organization_name} — {org.membership_status} / {org.lifecycle_status}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
            <form onSubmit={(e) => void handleProvision(e)} className="console-card p-6 space-y-4">
              <div className="space-y-1">
                <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                  <PlusCircle className="w-4 h-4 text-accent-ink" strokeWidth={1.5} aria-hidden="true" />
                  Create a new organization
                </h2>
                <p className="text-[12px] text-ink-muted">
                  Initializes a clean tenant with <code className="font-mono text-ink-secondary">pilot-shadow</code> and assigns you as owner
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label htmlFor="onboard-org-name" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Organization name
                  </label>
                  <input
                    id="onboard-org-name"
                    type="text"
                    required
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder="Acme Platform Security"
                    className="h-10 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 text-[13px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="onboard-org-region" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                      Region
                    </label>
                    <input
                      id="onboard-org-region"
                      type="text"
                      value={orgRegion}
                      onChange={(e) => setOrgRegion(e.target.value)}
                      className="h-9 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 font-mono text-[12.5px] text-ink focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="onboard-org-ret" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                      Retention (days)
                    </label>
                    <input
                      id="onboard-org-ret"
                      type="number"
                      min={7}
                      max={3650}
                      value={orgRetention}
                      onChange={(e) => setOrgRetention(e.target.value)}
                      className="h-9 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 font-mono text-[12.5px] text-ink tabular-nums focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="h-10 w-full rounded-lg bg-accent px-4 text-[13px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {busy ? "Creating…" : "Create organization"}
              </button>
            </form>

            <form onSubmit={(e) => void handleAccept(e)} className="console-card p-6 space-y-4">
              <div className="space-y-1">
                <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                  <MailPlus className="w-4 h-4 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
                  Accept an invitation
                </h2>
                <p className="text-[12px] text-ink-muted">
                  Paste a single-use <code className="font-mono text-ink-secondary">hr_inv_...</code> invite token sent to your work email
                </p>
              </div>

              <div>
                <label htmlFor="onboard-invite-token" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                  One-time invitation token
                </label>
                <input
                  id="onboard-invite-token"
                  type="password"
                  required
                  value={inviteToken}
                  onChange={(e) => setInviteToken(e.target.value)}
                  placeholder="hr_inv_..."
                  className="h-10 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 font-mono text-[13px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface-subtle px-4 text-[13px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50 transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5" strokeWidth={1.5} aria-hidden="true" />
                {busy ? "Accepting…" : "Accept invitation"}
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
