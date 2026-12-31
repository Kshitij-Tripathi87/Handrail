import React, { useEffect, useState } from "react";
import { AlertTriangle, Building2, CheckCircle2, KeyRound, MailPlus, PlusCircle } from "lucide-react";
import { consoleApi, ConsoleApiError, type IdentitySessionInfo, type SessionInfo } from "../api";
import { DeploymentBoundaryBanner } from "../components/DeploymentBoundaryBanner";

/**
 * First-Login Unbound Identity Onboarding Gate.
 * Shown when a user has authenticated via OIDC (or holds an identity session)
 * without an active selected organization yet. Supports:
 * 1. Selecting an existing verified membership
 * 2. Provisioning a new organization (with server-locked pilot-shadow env)
 * 3. Accepting a one-time invitation token (including #token= URL fragment)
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
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Failed to select organization");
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
      setMsg(`Provisioned '${res.organization.name}' with shadow-only environment '${res.default_environment.name}'.`);
      const session = await consoleApi.me();
      onBound(session);
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Failed to provision organization");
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
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Failed to accept invitation");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-5 py-2">
      <div className="console-card p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-ink flex items-center gap-2">
            <Building2 className="w-4 h-4 text-accent-ink shrink-0" strokeWidth={1.5} />
            Welcome to Handrail — Select or create your organization
          </h1>
          <div className="flex items-center gap-2">
            {identity.auth_method === "oidc" && !identity.mfa_verified && (
              <a
                href="/auth/oidc/step-up?return_to=%2F"
                className="rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-accent-hover transition-colors"
              >
                Verify with MFA
              </a>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onLogout}
              className="rounded-lg border border-hairline bg-surface-subtle px-3 py-1.5 text-[12px] font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink disabled:opacity-50 transition-colors"
            >
              Sign out
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-secondary">
          <span>
            Signed in as <code className="text-ink font-mono">{identity.subject}</code>
            {identity.verified_email ? ` (${identity.verified_email})` : ""}
          </span>
          <span>
            Provider: <strong className="text-ink">{identity.auth_method === "oidc" ? "OIDC SSO" : "Local Dev"}</strong>
          </span>
          <span>
            MFA:{" "}
            <strong className="text-ink">
              {identity.synthetic_demo_mfa
                ? "Synthetic demo MFA (non-production)"
                : identity.mfa_verified
                ? "Verified via IdP"
                : "Not verified"}
            </strong>
          </span>
        </div>
      </div>

      <DeploymentBoundaryBanner defaultExpanded={false} isDemo={Boolean(identity.synthetic_demo_mfa)} />

      {msg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-4 py-2 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-4 py-2 text-[12.5px] text-status-danger">
          {err}
        </div>
      )}

      {activeOrgs.length > 0 && (
        <section className="console-card p-5 space-y-3">
          <h2 className="text-[13.5px] font-semibold text-ink flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-status-ok" strokeWidth={1.5} />
            Your organizations ({activeOrgs.length})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {activeOrgs.map((org) => (
              <button
                key={org.tenant_id}
                type="button"
                disabled={busy}
                onClick={() => void selectOrganization(org.tenant_id)}
                className="rounded-lg border border-hairline bg-surface-subtle p-4 text-left hover:border-border-strong hover:bg-surface-hover disabled:opacity-50 transition-colors"
              >
                <div className="font-semibold text-[13.5px] text-ink">{org.organization_name}</div>
                <div className="mt-1 text-[11.5px] font-mono text-ink-muted">
                  {org.region} · {org.lifecycle_status}
                </div>
                <div className="mt-1.5 text-[11.5px] text-accent-ink font-medium">
                  Roles: {org.roles.join(", ")}
                </div>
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <form
          onSubmit={(e) => void handleProvision(e)}
          className="console-card p-5 space-y-3"
        >
          <h2 className="text-[13.5px] font-semibold text-ink flex items-center gap-1.5">
            <PlusCircle className="w-4 h-4 text-accent-ink" strokeWidth={1.5} />
            Create a new organization
          </h2>
          <p className="text-[12px] text-ink-secondary">
            Starts in read-only <code className="font-mono text-ink">pilot-shadow</code> mode and binds you as{" "}
            <code className="font-mono text-ink">org_owner</code>.
          </p>
          <div>
            <label htmlFor="onboard-org-name" className="block text-[12px] font-medium text-ink-secondary mb-1">
              Organization name
            </label>
            <input
              id="onboard-org-name"
              type="text"
              required
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="Acme Platform Security"
              className="w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-1.5 text-[13px] text-ink placeholder:text-ink-muted"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="onboard-org-region" className="block text-[12px] font-medium text-ink-secondary mb-1">
                Region
              </label>
              <input
                id="onboard-org-region"
                type="text"
                value={orgRegion}
                onChange={(e) => setOrgRegion(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-2.5 py-1.5 text-[13px] text-ink"
              />
            </div>
            <div>
              <label htmlFor="onboard-org-ret" className="block text-[12px] font-medium text-ink-secondary mb-1">
                Retention (days)
              </label>
              <input
                id="onboard-org-ret"
                type="number"
                min={7}
                max={3650}
                value={orgRetention}
                onChange={(e) => setOrgRetention(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-2.5 py-1.5 text-[13px] text-ink tabular-nums"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-accent px-4 py-2 text-[12.5px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
          >
            {busy ? "Creating…" : "Create organization"}
          </button>
        </form>

        <form
          onSubmit={(e) => void handleAccept(e)}
          className="console-card p-5 space-y-3"
        >
          <h2 className="text-[13.5px] font-semibold text-ink flex items-center gap-1.5">
            <MailPlus className="w-4 h-4 text-accent-ink" strokeWidth={1.5} />
            Accept an invitation
          </h2>
          <p className="text-[12px] text-ink-secondary">
            Paste a single-use <code className="font-mono text-ink">hr_inv_...</code> token issued to your verified email.
          </p>
          <div>
            <label htmlFor="onboard-invite-token" className="block text-[12px] font-medium text-ink-secondary mb-1">
              One-time invitation token
            </label>
            <input
              id="onboard-invite-token"
              type="password"
              required
              value={inviteToken}
              onChange={(e) => setInviteToken(e.target.value)}
              placeholder="hr_inv_..."
              className="w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-1.5 text-[13px] font-mono text-ink placeholder:text-ink-muted"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-subtle px-4 py-2 text-[12.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50 transition-colors"
          >
            <KeyRound className="w-3.5 h-3.5" strokeWidth={1.5} />
            {busy ? "Accepting…" : "Accept invitation"}
          </button>
        </form>
      </div>
    </div>
  );
}
