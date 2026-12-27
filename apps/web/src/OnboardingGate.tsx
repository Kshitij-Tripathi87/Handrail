import React, { useEffect, useState } from "react";
import { Building2, CheckCircle2, KeyRound, MailPlus, PlusCircle } from "lucide-react";
import { consoleApi, ConsoleApiError, type IdentitySessionInfo, type SessionInfo } from "./api";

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
      const session = await consoleApi.me();
      onBound(session);
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Failed to accept invitation");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6 py-4">
      <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Building2 className="w-5 h-5 text-[#0b5cad]" />
            Welcome to Handrail — Select or create your organization
          </h1>
          <button
            type="button"
            onClick={onLogout}
            className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign out
          </button>
        </div>
        <p className="text-xs text-slate-600">
          Signed in as <code className="text-slate-900">{identity.subject}</code>
          {identity.verified_email ? ` (${identity.verified_email})` : ""} | MFA:{" "}
          <strong>
            {identity.synthetic_demo_mfa
              ? "Synthetic demo MFA (non-production)"
              : identity.mfa_verified
              ? "Verified"
              : "Not verified"}
          </strong>
          . Tenant scope is never inferred from email domain — choose an existing membership, accept an invitation, or
          provision a new isolated organization.
        </p>
      </div>

      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">{msg}</div>}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          {err}
        </div>
      )}

      {identity.organizations.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            Your organizations ({identity.organizations.length})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {identity.organizations.map((org) => (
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <form
          onSubmit={(e) => void handleProvision(e)}
          className="rounded-lg border border-slate-200 bg-white p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <PlusCircle className="w-4 h-4 text-[#0b5cad]" />
            Create a new organization
          </h2>
          <p className="text-xs text-slate-600">
            Starts in read-only <code>pilot-shadow</code> mode with signed policy v1 and binds you as{" "}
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
                Region
              </label>
              <input
                id="onboard-org-region"
                type="text"
                value={orgRegion}
                onChange={(e) => setOrgRegion(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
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
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-[#0b5cad] px-4 py-2 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
          >
            Create organization
          </button>
        </form>

        <form
          onSubmit={(e) => void handleAccept(e)}
          className="rounded-lg border border-slate-200 bg-white p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <MailPlus className="w-4 h-4 text-[#0b5cad]" />
            Accept an invitation
          </h2>
          <p className="text-xs text-slate-600">
            Paste a one-time <code>hr_inv_...</code> token issued to your verified email address.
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
            Accept invitation
          </button>
        </form>
      </div>
    </div>
  );
}
