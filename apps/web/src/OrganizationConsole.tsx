import React, { useCallback, useEffect, useState } from "react";
import { Building2, CreditCard, Lock, MailPlus, Users } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type IdentityOrganizationInfo,
  type OrganizationInvitationInfo,
  type OrganizationMemberInfo,
  type OrganizationProfileInfo,
  type OrganizationSubscriptionInfo,
  type OrganizationUsageInfo,
  type SessionInfo,
} from "./api";

const HUMAN_ROLE_OPTIONS = ["auditor", "reviewer", "policy_admin", "security_admin", "org_owner"] as const;

export function OrganizationPage({
  session,
  onSessionChange,
}: {
  session: SessionInfo | null;
  onSessionChange: (s: SessionInfo | null) => void;
}) {
  const [org, setOrg] = useState<OrganizationProfileInfo | null>(null);
  const [identityOrgs, setIdentityOrgs] = useState<IdentityOrganizationInfo[]>([]);
  const [members, setMembers] = useState<OrganizationMemberInfo[]>([]);
  const [invitations, setInvitations] = useState<OrganizationInvitationInfo[]>([]);
  const [usage, setUsage] = useState<OrganizationUsageInfo | null>(null);
  const [subInfo, setSubInfo] = useState<OrganizationSubscriptionInfo | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRoles, setInviteRoles] = useState<string[]>(["auditor"]);
  const [acceptToken, setAcceptToken] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const roles = session?.roles ?? (session ? [session.role] : []);
  const isOrgAdmin = roles.includes("org_owner") || roles.includes("security_admin");

  const loadAll = useCallback(async () => {
    if (!session) return;
    setErr(null);
    try {
      const [orgRes, memRes, invRes, usageRes, subRes] = await Promise.all([
        consoleApi.getOrganization(session.tenant_id),
        consoleApi.listMembers(session.tenant_id),
        consoleApi.listInvitations(session.tenant_id).catch(() => ({ invitations: [], nextCursor: null })),
        consoleApi.getOrganizationUsage(session.tenant_id).catch(() => null),
        consoleApi.getOrganizationSubscription(session.tenant_id).catch(() => null),
      ]);
      setOrg(orgRes.organization);
      setMembers(memRes.members);
      setInvitations(invRes.invitations);
      setUsage(usageRes);
      setSubInfo(subRes);
      try {
        const discovered = await consoleApi.listIdentityOrganizations();
        setIdentityOrgs(discovered.organizations);
      } catch {
        setIdentityOrgs([]);
      }
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Failed to load organization data");
    }
  }, [session]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSwitchOrg = async (tenantId: string) => {
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const updatedMe = await consoleApi.me();
      onSessionChange(updatedMe);
      setMsg("Switched active organization. Server resolved current roles.");
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Organization switch failed");
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createInvitation(session.tenant_id, inviteEmail, inviteRoles);
      setInviteEmail("");
      setMsg(`${res.notice} (Invitation ID: ${res.invitation.id})`);
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Invitation failed");
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    if (!session) return;
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.revokeInvitation(session.tenant_id, inviteId);
      setMsg(`Revoked invitation ${inviteId}.`);
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to revoke invitation");
    }
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.acceptInvitation(acceptToken);
      setAcceptToken("");
      const updatedMe = await consoleApi.me();
      onSessionChange(updatedMe);
      setMsg(`Joined ${res.membership.organization_name} with role(s): ${res.membership.roles.join(", ")}`);
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to accept invitation");
    }
  };

  const toggleInviteRole = (role: string) => {
    setInviteRoles((prev) =>
      prev.includes(role) ? (prev.length > 1 ? prev.filter((r) => r !== role) : prev) : [...prev, role]
    );
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Organization &amp; Access</h1>
        <div className="rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Sign in on the Settings page to view organization memberships, roles, usage, and subscription status.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Building2 className="w-5 h-5 text-sky-600" />
            Organization, Members &amp; Subscription
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            All tenant scope, memberships, and roles are resolved server-side per request.
          </p>
        </div>

        {identityOrgs.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <span>Switch Organization:</span>
            <select
              aria-label="Switch active organization"
              value={session.tenant_id}
              onChange={(e) => void handleSwitchOrg(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              {identityOrgs.map((item) => (
                <option key={item.tenant_id} value={item.tenant_id}>
                  {item.organization_name} ({item.lifecycle_status})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      {/* Organization Profile + Read-Only Gate G7 Readiness Indicator */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-2 text-sm">
          <h2 className="font-semibold text-slate-900">Organization Profile</h2>
          {org ? (
            <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
              <dt className="text-slate-500">Name</dt>
              <dd className="font-medium text-slate-900">{org.name}</dd>
              <dt className="text-slate-500">Lifecycle State</dt>
              <dd>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-slate-800">
                  {org.lifecycle_status.toUpperCase()}
                </span>
              </dd>
              <dt className="text-slate-500">Region</dt>
              <dd className="font-mono">{org.region}</dd>
              <dt className="text-slate-500">Evidence Retention</dt>
              <dd>{org.retention_days} days</dd>
              <dt className="text-slate-500">Legal Hold</dt>
              <dd>{org.legal_hold ? "Active" : "None"}</dd>
            </dl>
          ) : (
            <p className="text-xs text-slate-500">Loading profile...</p>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-2 text-sm">
          <h2 className="font-semibold text-slate-900 flex items-center gap-1.5">
            <Lock className="w-4 h-4 text-slate-700" />
            Gate G7 Readiness (Read-Only)
          </h2>
          <p className="text-xs text-slate-600">
            Customer target writes are governed by an independent signed launch decision (Gate G7).
            Commercial plans and RBAC roles never enable customer writes.
          </p>
          <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            Customer Target Writes:{" "}
            {subInfo?.g7_customer_writes_enabled ? "ENABLED (Signed G7)" : "DISABLED (Shadow-Only Boundary)"}
          </div>
        </section>
      </div>

      {/* Usage, Quotas & Subscription */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <CreditCard className="w-4 h-4 text-sky-600" />
          Usage, Quotas &amp; Subscription
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Current Plan</div>
            <div className="font-semibold text-slate-900 mt-1">
              {subInfo?.plan.display_name ?? "Shadow Pilot"}
            </div>
            <div className="font-mono text-slate-500 mt-0.5">
              {subInfo?.subscription.plan_code ?? "shadow_pilot_v1"} ({subInfo?.subscription.state ?? "trialing"})
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Monthly Proposal Usage ({usage?.period_key ?? "current"})</div>
            <div className="font-semibold text-slate-900 mt-1">
              {usage?.totals_by_metric?.["proposal.submitted"] ?? 0} /{" "}
              {usage?.monthly_proposal_quota ?? subInfo?.plan.monthly_proposal_quota ?? 10000}
            </div>
            <div className="text-slate-500 mt-0.5">
              Read-only fallback: {subInfo?.subscription.read_only_enforced ? "ENFORCED" : "Inactive"}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Entitlement Boundary</div>
            <div className="font-semibold text-slate-900 mt-1">Zero Write Authority</div>
            <div className="text-slate-500 mt-0.5">Billing state never bypasses deterministic policy</div>
          </div>
        </div>
      </section>

      {/* Members & Role Bindings */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <Users className="w-4 h-4 text-sky-600" />
          Members &amp; Role Bindings ({members.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Subject</th>
                <th className="py-2 pr-3">Membership</th>
                <th className="py-2 pr-3">Active Human Roles</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.user_id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-mono">{m.external_subject}</td>
                  <td className="py-2 pr-3">{m.membership_status}</td>
                  <td className="py-2 pr-3 font-mono">{m.roles.length > 0 ? m.roles.join(", ") : "none"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Invitations */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <MailPlus className="w-4 h-4 text-sky-600" />
          Organization Invitations
        </h2>

        {isOrgAdmin && (
          <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3 max-w-lg border-b border-slate-200 pb-4">
            <div className="text-xs font-medium text-slate-700">Issue One-Time Invitation (Fresh MFA Required)</div>
            <input
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="colleague@company.example"
              className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
            <div className="flex flex-wrap gap-3 text-xs">
              {HUMAN_ROLE_OPTIONS.map((role) => (
                <label key={role} className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={inviteRoles.includes(role)}
                    onChange={() => toggleInviteRole(role)}
                  />
                  <span className="font-mono">{role}</span>
                </label>
              ))}
            </div>
            <button
              type="submit"
              className="rounded bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
            >
              Send Invitation
            </button>
          </form>
        )}

        {invitations.length > 0 ? (
          <ul className="divide-y divide-slate-100 text-xs">
            {invitations.map((inv) => (
              <li key={inv.id} className="py-2 flex items-center justify-between gap-2">
                <div>
                  <span className="font-mono">{inv.email_normalized}</span> —{" "}
                  <span className="font-mono">{inv.roles.join(", ")}</span> —{" "}
                  <span className="uppercase font-medium">{inv.status}</span>
                </div>
                {isOrgAdmin && inv.status === "pending" && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeInvite(inv.id)}
                    className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">No invitations recorded.</p>
        )}

        <form onSubmit={(e) => void handleAcceptInvite(e)} className="pt-2 border-t border-slate-200 max-w-lg space-y-2">
          <div className="text-xs font-medium text-slate-700">Accept an Invitation Token</div>
          <div className="flex gap-2">
            <input
              type="password"
              value={acceptToken}
              onChange={(e) => setAcceptToken(e.target.value)}
              placeholder="Paste one-time invitation token"
              className="flex-1 rounded border border-slate-300 px-3 py-1.5 text-xs"
            />
            <button
              type="submit"
              className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              Accept
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
