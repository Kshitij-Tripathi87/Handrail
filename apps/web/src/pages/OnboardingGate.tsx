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
      <div className="rounded-lg border border-[#dce3ec] bg-white p-6 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Building2 className="w-5 h-5 text-[#0b5cad] shrink-0" />
            Welcome to Handrail — Select or create your organization
          </h1>
          <button
            type="button"
            disabled={busy}
            onClick={onLogout}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Sign out
          </button>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          <span>
            Signed in as <code className="text-slate-900">{identity.subject}</code>
            {identity.verified_email ? ` (${identity.verified_email})` : ""}
          </span>
          <span>
            Provider: <strong>{identity.auth_method === "oidc" ? "OIDC SSO" : "Local Dev"}</strong>
          </span>
          <span>
            MFA:{" "}
            <strong>
              {identity.synthetic_demo_mfa
                ? "Synthetic demo MFA (non-production)"
                : identity.mfa_verified
                ? "Verified via IdP"
                : "Not verified"}
            </strong>
          </span>
        </div>
        <p className="text-xs text-slate-600 max-w-prose">
          Tenant membership is never inferred from email domain. Choose an active organization, accept a one-time
          invitation sent to your verified email, or provision a new isolated shadow-only organization.
        </p>
      </div>

      <DeploymentBoundaryBanner defaultExpanded={false} isDemo={Boolean(identity.synthetic_demo_mfa)} />

      {msg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          {err}
        </div>
      )}

      {activeOrgs.length > 0 && (
        <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            Your organizations ({activeOrgs.length})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {activeOrgs.map((org) => (
              <button
                key={org.tenant_id}
                type="button"
                disabled={busy}
                onClick={() => void selectOrganization(org.tenant_id)}
                className="rounded-md border border-slate-200 bg-slate-50 p-4 text-left hover:border-sky-400 hover:bg-sky-50 disabled:opacity-50"
              >
                <div className="font-semibold text-sm text-slate-900">{org.organization_name}</div>
                <div className="mt-1 text-xs font-mono text-slate-600">
                  {org.region} | {org.lifecycle_status}
                </div>
                <div className="mt-1.5 text-xs text-sky-900 font-medium">
                  Roles: {org.roles.join(", ")}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {inactiveOrgs.length > 0 && (
        <section className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 space-y-2 text-xs text-amber-950">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700" />
            Inactive or suspended memberships ({inactiveOrgs.length})
          </div>
          <p>
            You cannot open organizations where your membership is suspended or revoked. Ask an organization owner to
            reactivate your membership or issue a fresh invitation.
          </p>
          <ul className="space-y-1 font-mono">
            {inactiveOrgs.map((org) => (
              <li key={org.tenant_id}>
                {org.organization_name} — membership: {org.membership_status}, organization: {org.lifecycle_status}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <form
          onSubmit={(e) => void handleProvision(e)}
          className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <PlusCircle className="w-4 h-4 text-[#0b5cad]" />
            Create a new organization
          </h2>
          <p className="text-xs text-slate-600">
            Starts in server-locked read-only <code>pilot-shadow</code> mode with signed policy v1 and binds you as{" "}
            <code>org_owner</code>.
          </p>
          <div>
            <label htmlFor="onboard-org-name" className="block text-xs font-medium text-slate-700 mb-1">
              Organization name
            </label>
            <input
              id="onboard-org-name"
              type="text"
              required
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="Acme Platform Security"
              className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="onboard-org-region" className="block text-xs font-medium text-slate-700 mb-1">
                Region metadata
              </label>
              <input
                id="onboard-org-region"
                type="text"
                value={orgRegion}
                onChange={(e) => setOrgRegion(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
              <p className="text-[11px] text-slate-500 mt-0.5">Metadata label; hosting region is set by deployment.</p>
            </div>
            <div>
              <label htmlFor="onboard-org-ret" className="block text-xs font-medium text-slate-700 mb-1">
                Retention (days)
              </label>
              <input
                id="onboard-org-ret"
                type="number"
                min={7}
                max={3650}
                value={orgRetention}
                onChange={(e) => setOrgRetention(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
              <p className="text-[11px] text-slate-500 mt-0.5">Audit evidence retention window.</p>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-[#0b5cad] px-4 py-2 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
          >
            {busy ? "Creating..." : "Create organization"}
          </button>
        </form>

        <form
          onSubmit={(e) => void handleAccept(e)}
          className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <MailPlus className="w-4 h-4 text-[#0b5cad]" />
            Accept an invitation
          </h2>
          <p className="text-xs text-slate-600">
            Paste a one-time <code>hr_inv_...</code> token issued to your verified email address. Tokens are single-use
            and scrubbed from URLs automatically.
          </p>
          <div>
            <label htmlFor="onboard-invite-token" className="block text-xs font-medium text-slate-700 mb-1">
              One-time invitation token
            </label>
            <input
              id="onboard-invite-token"
              type="password"
              required
              value={inviteToken}
              onChange={(e) => setInviteToken(e.target.value)}
              placeholder="hr_inv_..."
              className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm font-mono"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {busy ? "Accepting..." : "Accept invitation"}
          </button>
        </form>
      </div>
    </div>
  );
}
