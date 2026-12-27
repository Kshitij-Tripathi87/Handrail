import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  Building2,
  CheckCircle2,
  Circle,
  CreditCard,
  Lock,
  MailPlus,
  PlusCircle,
  Settings2,
  ShieldAlert,
  Users,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type EnvironmentInfo,
  type IdentityOrganizationInfo,
  type NotificationDeliveryInfo,
  type OrganizationInvitationInfo,
  type OrganizationMemberInfo,
  type OrganizationProfileInfo,
  type OrganizationSubscriptionInfo,
  type OrganizationUsageInfo,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "./api";

const HUMAN_ROLE_OPTIONS = ["auditor", "reviewer", "policy_admin", "security_admin", "org_owner"] as const;

function formatMinorAmount(amountMinor: number, currency: string): string {
  const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
  const fractionDigits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amountMinor / 10 ** fractionDigits);
}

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
  const [notifications, setNotifications] = useState<NotificationDeliveryInfo[]>([]);
  const [orgAudit, setOrgAudit] = useState<ProposalEventRow[]>([]);
  const [usage, setUsage] = useState<OrganizationUsageInfo | null>(null);
  const [subInfo, setSubInfo] = useState<OrganizationSubscriptionInfo | null>(null);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);

  // Settings form state
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editRegion, setEditRegion] = useState("");
  const [editRetention, setEditRetention] = useState("90");
  const [editIdpIssuer, setEditIdpIssuer] = useState("");
  const [editLegalHold, setEditLegalHold] = useState(false);

  // Create new organization state
  const [createOpen, setCreateOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgRegion, setNewOrgRegion] = useState("us-east-1");
  const [newOrgRetention, setNewOrgRetention] = useState("90");

  // Lifecycle transition state
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [lifecycleTarget, setLifecycleTarget] = useState<"suspended" | "active" | "closing" | null>(null);

  // Member role editor state
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [memberDraftRoles, setMemberDraftRoles] = useState<string[]>([]);
  const [memberReason, setMemberReason] = useState("");

  // Invitations state
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRoles, setInviteRoles] = useState<string[]>(["auditor"]);
  const [lastIssuedToken, setLastIssuedToken] = useState<string | null>(null);
  const [acceptToken, setAcceptToken] = useState("");

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const roles = session?.roles ?? (session ? [session.role] : []);
  const isOrgAdmin = roles.includes("org_owner") || roles.includes("security_admin");

  const loadAll = useCallback(async () => {
    if (!session) return;
    setErr(null);
    try {
      const [orgRes, memRes, invRes, usageRes, subRes, notifRes, auditRes, envRes, agRes, propRes] = await Promise.all([
        consoleApi.getOrganization(session.tenant_id),
        consoleApi.listMembers(session.tenant_id),
        consoleApi.listInvitations(session.tenant_id).catch(() => ({ invitations: [], nextCursor: null })),
        consoleApi.getOrganizationUsage(session.tenant_id).catch(() => null),
        consoleApi.getOrganizationSubscription(session.tenant_id).catch(() => null),
        consoleApi.listOrganizationNotifications(session.tenant_id).catch(() => ({ notifications: [] })),
        consoleApi.listOrganizationAudit(session.tenant_id).catch(() => ({ events: [], nextCursor: null })),
        consoleApi.listEnvironments().catch(() => ({ environments: [] })),
        consoleApi.listAgents().catch(() => ({ agents: [] })),
        consoleApi.listProposals().catch(() => ({ proposals: [] })),
      ]);
      setOrg(orgRes.organization);
      setEditName(orgRes.organization.name);
      setEditRegion(orgRes.organization.region);
      setEditRetention(String(orgRes.organization.retention_days));
      setEditIdpIssuer(orgRes.organization.idp_issuer ?? "");
      setEditLegalHold(orgRes.organization.legal_hold);
      setMembers(memRes.members);
      setInvitations(invRes.invitations);
      setUsage(usageRes);
      setSubInfo(subRes);
      setNotifications(notifRes.notifications);
      setOrgAudit(auditRes.events);
      setEnvs(envRes.environments);
      setAgents(agRes.agents);
      setProposals(propRes.proposals);
      try {
        const discovered = await consoleApi.listIdentityOrganizations();
        setIdentityOrgs(Array.isArray(discovered.organizations) ? discovered.organizations : []);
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

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.provisionOrganization({
        name: newOrgName.trim(),
        region: newOrgRegion.trim() || "us-east-1",
        retention_days: Number.parseInt(newOrgRetention, 10) || 90,
      });
      setNewOrgName("");
      setCreateOpen(false);
      const updatedMe = await consoleApi.me();
      onSessionChange(updatedMe);
      setMsg(
        `Created organization '${res.organization.name}' with shadow-only environment '${res.default_environment.name}'.`
      );
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to create organization");
    }
  };

  const handleSaveOrgSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.updateOrganization(session.tenant_id, {
        name: editName.trim(),
        region: editRegion.trim(),
        retention_days: Number.parseInt(editRetention, 10) || 90,
        idp_issuer: editIdpIssuer.trim() ? editIdpIssuer.trim() : null,
        legal_hold: editLegalHold,
      });
      setOrg(res.organization);
      setEditOpen(false);
      setMsg("Saved organization settings and recorded audit event.");
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to update organization settings");
    }
  };

  const handleLifecycleTransition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !lifecycleTarget) return;
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.transitionOrganizationLifecycle(
        session.tenant_id,
        lifecycleTarget,
        lifecycleReason.trim()
      );
      setLifecycleTarget(null);
      setLifecycleReason("");
      setMsg(
        `Organization transitioned to '${res.profile.lifecycle_status}'. Cancelled ${res.cancelledProposalIds.length} queued proposal(s), revoked ${res.revokedAgentIds.length} agent(s).`
      );
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Lifecycle transition failed");
    }
  };

  const handleSaveMemberRoles = async (userId: string) => {
    if (!session) return;
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.setMemberRoles(
        session.tenant_id,
        userId,
        memberDraftRoles,
        memberReason.trim() || "Updated roles from Organization Console"
      );
      setEditingMemberId(null);
      setMemberReason("");
      setMsg("Updated member roles. Active on next request.");
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to update member roles");
    }
  };

  const handleMemberStatus = async (member: OrganizationMemberInfo, nextStatus: "active" | "suspended" | "revoked") => {
    if (!session) return;
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.updateMemberStatus(
        session.tenant_id,
        member.user_id,
        nextStatus,
        `Status set to ${nextStatus} by operator`
      );
      setMsg(`Updated membership for ${member.external_subject} to ${nextStatus}.`);
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to update member status");
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setErr(null);
    setMsg(null);
    setLastIssuedToken(null);
    try {
      const res = await consoleApi.createInvitation(session.tenant_id, inviteEmail, inviteRoles);
      setInviteEmail("");
      if (res.delivery_token) {
        setLastIssuedToken(res.delivery_token);
      }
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

  const toggleRoleIn = (list: string[], setter: React.Dispatch<React.SetStateAction<string[]>>, role: string) => {
    setter(list.includes(role) ? (list.length > 1 ? list.filter((r) => r !== role) : list) : [...list, role]);
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Organization &amp; Access</h1>
        <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Sign in on the{" "}
          <Link to="/settings" className="underline font-semibold">
            Settings
          </Link>{" "}
          page to create or manage an organization, review members, and inspect usage.
        </div>
      </div>
    );
  }

  const connectedEdges = envs.flatMap((e) => e.edges ?? []);
  const activeAgents = agents.filter((a) => !a.revoked_at);
  const onboardingSteps = [
    { label: "Organization provisioned", done: Boolean(org), to: "/organization" },
    { label: "Team members & roles reviewed", done: members.length >= 2 || invitations.length > 0, to: "/organization" },
    { label: "Environment & policy active", done: envs.some((e) => (e.active_policy_version ?? 0) >= 1), to: "/policies" },
    { label: "Edge Gateway heartbeat connected", done: connectedEdges.length > 0, to: "/systems" },
    { label: "Scoped agent registered", done: activeAgents.length > 0, to: "/agents" },
    { label: "First policy-evaluated proposal traced", done: proposals.length > 0, to: "/actions" },
  ];
  const completedCount = onboardingSteps.filter((s) => s.done).length;

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden">
      {/* Header & Organization Switcher / Creation */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Building2 className="w-5 h-5 text-sky-700" />
            Organization, Members &amp; Governance
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Tenant scope, memberships, and roles are resolved server-side per request under PostgreSQL FORCE RLS.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {identityOrgs.length > 1 && (
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <span>Organization:</span>
              <select
                aria-label="Switch active organization"
                value={session.tenant_id}
                onChange={(e) => void handleSwitchOrg(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                {identityOrgs.map((item) => (
                  <option key={item.tenant_id} value={item.tenant_id}>
                    {item.organization_name} ({item.lifecycle_status})
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            <PlusCircle className="w-3.5 h-3.5 text-sky-700" />
            Create organization
          </button>
        </div>
      </div>

      {msg && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{msg}</div>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {err}
        </div>
      )}

      {/* Self-service organization creation */}
      {createOpen && (
        <form
          onSubmit={(e) => void handleCreateOrg(e)}
          className="rounded-lg border border-sky-200 bg-sky-50/50 p-4 space-y-3 max-w-xl"
        >
          <div className="text-sm font-semibold text-slate-900">Provision a new organization</div>
          <p className="text-xs text-slate-600">
            Creates an isolated tenant with a server-locked read-only <code>pilot-shadow</code> environment, default
            signed policy v1, and binds your identity as <code>org_owner</code>.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              placeholder="Organization name"
              className="sm:col-span-2 rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
            <input
              type="text"
              value={newOrgRegion}
              onChange={(e) => setNewOrgRegion(e.target.value)}
              placeholder="Region (us-east-1)"
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs text-slate-700 flex items-center gap-2">
              Retention (days):
              <input
                type="number"
                min={7}
                max={3650}
                value={newOrgRetention}
                onChange={(e) => setNewOrgRetention(e.target.value)}
                className="w-24 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
              />
            </label>
            <button
              type="submit"
              className="rounded bg-sky-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
            >
              Provision organization
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Guided Onboarding Readiness Checklist */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Organization onboarding progress</h2>
          <span className="text-xs font-medium text-slate-600 tabular-nums">
            {completedCount} of {onboardingSteps.length} complete
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {onboardingSteps.map((step) => (
            <Link
              key={step.label}
              to={step.to}
              className={`flex items-center gap-2 rounded-md border px-3 py-2 transition-colors ${
                step.done
                  ? "border-emerald-200 bg-emerald-50/50 text-emerald-950"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              {step.done ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <Circle className="w-4 h-4 text-slate-400 shrink-0" />
              )}
              <span>{step.label}</span>
            </Link>
          ))}
        </div>
      </section>

      {/* Organization Profile, Settings, Lifecycle + Gate G7 Boundary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-900 flex items-center gap-1.5">
              <Settings2 className="w-4 h-4 text-sky-700" />
              Organization profile
            </h2>
            {isOrgAdmin && org && org.lifecycle_status !== "closed" && (
              <button
                type="button"
                onClick={() => setEditOpen((v) => !v)}
                className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {editOpen ? "Close editor" : "Edit settings"}
              </button>
            )}
          </div>

          {org && !editOpen && (
            <>
              <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
                <dt className="text-slate-500">Name</dt>
                <dd className="font-medium text-slate-900">{org.name}</dd>
                <dt className="text-slate-500">Lifecycle state</dt>
                <dd>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-slate-800">
                    {org.lifecycle_status.toUpperCase()}
                  </span>
                </dd>
                <dt className="text-slate-500">Region</dt>
                <dd className="font-mono">{org.region}</dd>
                <dt className="text-slate-500">Evidence retention</dt>
                <dd className="tabular-nums">{org.retention_days} days</dd>
                <dt className="text-slate-500">OIDC issuer</dt>
                <dd className="font-mono break-all">{org.idp_issuer ?? "Not configured"}</dd>
                <dt className="text-slate-500">Legal hold</dt>
                <dd>{org.legal_hold ? "Active" : "None"}</dd>
              </dl>

              {isOrgAdmin && org.lifecycle_status !== "closed" && (
                <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2">
                  {org.lifecycle_status === "active" && (
                    <button
                      type="button"
                      onClick={() => setLifecycleTarget("suspended")}
                      className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                    >
                      Suspend organization
                    </button>
                  )}
                  {org.lifecycle_status === "suspended" && (
                    <button
                      type="button"
                      onClick={() => setLifecycleTarget("active")}
                      className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
                    >
                      Resume organization
                    </button>
                  )}
                  {(org.lifecycle_status === "active" || org.lifecycle_status === "suspended") && (
                    <button
                      type="button"
                      onClick={() => setLifecycleTarget("closing")}
                      className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100"
                    >
                      Initiate close
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {org && editOpen && (
            <form onSubmit={(e) => void handleSaveOrgSettings(e)} className="space-y-2.5 text-xs">
              <div>
                <label htmlFor="org-name" className="block text-slate-700 mb-1">
                  Organization name
                </label>
                <input
                  id="org-name"
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="org-region" className="block text-slate-700 mb-1">
                    Region
                  </label>
                  <input
                    id="org-region"
                    type="text"
                    required
                    value={editRegion}
                    onChange={(e) => setEditRegion(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="org-ret" className="block text-slate-700 mb-1">
                    Retention days
                  </label>
                  <input
                    id="org-ret"
                    type="number"
                    min={1}
                    max={3650}
                    value={editRetention}
                    onChange={(e) => setEditRetention(e.target.value)}
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="org-idp" className="block text-slate-700 mb-1">
                  HTTPS OIDC IdP issuer (optional)
                </label>
                <input
                  id="org-idp"
                  type="url"
                  value={editIdpIssuer}
                  onChange={(e) => setEditIdpIssuer(e.target.value)}
                  placeholder="https://idp.company.example"
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={editLegalHold}
                  onChange={(e) => setEditLegalHold(e.target.checked)}
                />
                <span>Legal hold (retain audit evidence indefinitely)</span>
              </label>
              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  className="rounded bg-sky-700 px-3 py-1.5 font-medium text-white hover:bg-sky-800"
                >
                  Save settings
                </button>
                <button
                  type="button"
                  onClick={() => setEditOpen(false)}
                  className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {lifecycleTarget && (
            <form
              onSubmit={(e) => void handleLifecycleTransition(e)}
              className="rounded border border-rose-200 bg-rose-50/70 p-3 space-y-2 text-xs"
            >
              <div className="font-semibold text-rose-900">
                Confirm transition to &ldquo;{lifecycleTarget}&rdquo;
              </div>
              <p className="text-rose-800">
                {lifecycleTarget === "closing"
                  ? "Closing drains pending proposals, engages kill switches, revokes agents/invitations, and preserves audit evidence."
                  : lifecycleTarget === "suspended"
                  ? "Suspending blocks new proposals, approvals, and invitations while preserving read-only evidence."
                  : "Resuming restores normal organization operations."}
              </p>
              <input
                type="text"
                required
                value={lifecycleReason}
                onChange={(e) => setLifecycleReason(e.target.value)}
                placeholder="Audit reason (required)"
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="rounded bg-rose-700 px-3 py-1 font-medium text-white hover:bg-rose-800"
                >
                  Confirm transition
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLifecycleTarget(null);
                    setLifecycleReason("");
                  }}
                  className="rounded border border-slate-300 bg-white px-3 py-1 text-slate-700"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {!org && <p className="text-xs text-slate-500">Loading profile...</p>}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm">
          <h2 className="font-semibold text-slate-900 flex items-center gap-1.5">
            <Lock className="w-4 h-4 text-slate-700" />
            Gate G7 Readiness (Read-Only)
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            Customer target writes require an independent signed Gate G7 launch decision, DBA-reviewed action schemas,
            and fresh IdP MFA. Commercial plans and RBAC roles never enable customer writes.
          </p>
          <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            Customer Target Writes:{" "}
            {subInfo?.g7_customer_writes_enabled ? "ENABLED (Signed G7)" : "DISABLED (Shadow-Only Boundary)"}
          </div>
          <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            <strong>Deployment separation:</strong> Local synthetic demos run strictly against disposable test data.
            Partner shadow pilots run read-only with zero mutations.
          </div>
        </section>
      </div>

      {/* Monthly per-seat commercial model and usage visibility */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-sky-700" />
            Usage, Quotas &amp; Plan Limits
          </h2>
          <span className="text-xs text-slate-500">Monthly per-active-seat pricing · payment collection not configured</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 text-xs">
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Current plan</div>
            <div className="font-semibold text-slate-900 mt-1">
              {subInfo?.plan.display_name ?? "Shadow Pilot"}
            </div>
            <div className="font-mono text-slate-500 mt-0.5">
              {subInfo?.subscription.plan_code ?? "shadow_pilot_v1"} ({subInfo?.subscription.state ?? "trialing"})
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Billable human seats</div>
            <div className="font-semibold text-slate-900 mt-1 tabular-nums">
              {subInfo?.seat_billing?.available
                ? `${subInfo.seat_billing.active_seats} / ${subInfo.seat_billing.maximum_seats}`
                : "Seat count unavailable"}
            </div>
            <div className="text-slate-500 mt-0.5">
              Active memberships only; pending invitations and machine identities are excluded.
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Estimated monthly seat charge</div>
            <div className="font-semibold text-slate-900 mt-1 tabular-nums">
              {subInfo?.seat_billing?.available && subInfo.seat_billing.price_configured && subInfo.seat_billing.currency && subInfo.seat_billing.monthly_total_minor !== null
                ? formatMinorAmount(subInfo.seat_billing.monthly_total_minor, subInfo.seat_billing.currency)
                : "Price not configured"}
            </div>
            <div className="text-slate-500 mt-0.5">
              {subInfo?.seat_billing?.available && subInfo.seat_billing.price_configured && subInfo.seat_billing.currency && subInfo.seat_billing.unit_amount_minor !== null
                ? `${formatMinorAmount(subInfo.seat_billing.unit_amount_minor, subInfo.seat_billing.currency)} per active seat / month`
                : "Platform operator must configure the per-seat price before a charge can be quoted."}
            </div>
            {subInfo?.seat_billing?.available && subInfo.seat_billing.over_plan_seat_limit && (
              <div className="mt-1 text-amber-800">Current active seats exceed this plan's seat limit.</div>
            )}
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Monthly proposal usage ({usage?.period_key ?? "current"})</div>
            <div className="font-semibold text-slate-900 mt-1 tabular-nums">
              {usage?.totals_by_metric?.["proposal.submitted"] ?? 0} /{" "}
              {usage?.monthly_proposal_quota ?? subInfo?.plan.monthly_proposal_quota ?? 10000}
            </div>
            <div className="text-slate-500 mt-0.5 tabular-nums">
              Approvals: {usage?.totals_by_metric?.["approval.task_created"] ?? 0} | Verified executions:{" "}
              {usage?.totals_by_metric?.["execution.verified"] ?? 0}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Entitlement boundary</div>
            <div className="font-semibold text-slate-900 mt-1">Zero write authority</div>
            <div className="text-slate-500 mt-0.5">
              Read-only fallback: {subInfo?.subscription.read_only_enforced ? "ENFORCED" : "Inactive"}
            </div>
          </div>
        </div>
      </section>

      {/* Members & Interactive Role Bindings */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-sky-700" />
            Members &amp; Role Bindings ({members.length})
          </h2>
          <span className="text-xs text-slate-500">Human allowlist only; last org_owner is protected</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Subject</th>
                <th className="py-2 pr-3">Membership</th>
                <th className="py-2 pr-3">Active human roles</th>
                {isOrgAdmin && <th className="py-2 pr-3">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const isEditing = editingMemberId === m.user_id;
                return (
                  <React.Fragment key={m.user_id}>
                    <tr className="border-b border-slate-100">
                      <td className="py-2 pr-3 font-mono">{m.external_subject}</td>
                      <td className="py-2 pr-3">{m.membership_status}</td>
                      <td className="py-2 pr-3 font-mono">{m.roles.length > 0 ? m.roles.join(", ") : "none"}</td>
                      {isOrgAdmin && (
                        <td className="py-2 pr-3 flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMemberId(isEditing ? null : m.user_id);
                              setMemberDraftRoles(m.roles.length > 0 ? [...m.roles] : ["auditor"]);
                              setMemberReason("");
                            }}
                            className="rounded border border-slate-300 px-2 py-0.5 text-slate-700 hover:bg-slate-50"
                          >
                            {isEditing ? "Cancel" : "Edit roles"}
                          </button>
                          {m.membership_status === "active" ? (
                            <button
                              type="button"
                              onClick={() => void handleMemberStatus(m, "suspended")}
                              className="rounded border border-amber-300 px-2 py-0.5 text-amber-800 hover:bg-amber-50"
                            >
                              Suspend
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleMemberStatus(m, "active")}
                              className="rounded border border-emerald-300 px-2 py-0.5 text-emerald-800 hover:bg-emerald-50"
                            >
                              Reactivate
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                    {isEditing && (
                      <tr className="border-b border-slate-200 bg-slate-50">
                        <td colSpan={4} className="p-3 space-y-2">
                          <div className="flex flex-wrap gap-3">
                            {HUMAN_ROLE_OPTIONS.map((role) => (
                              <label key={role} className="inline-flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={memberDraftRoles.includes(role)}
                                  onChange={() => toggleRoleIn(memberDraftRoles, setMemberDraftRoles, role)}
                                />
                                <span className="font-mono">{role}</span>
                              </label>
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <input
                              type="text"
                              value={memberReason}
                              onChange={(e) => setMemberReason(e.target.value)}
                              placeholder="Audit reason for role update"
                              className="flex-1 min-w-[200px] rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveMemberRoles(m.user_id)}
                              className="rounded bg-sky-700 px-3 py-1 font-medium text-white hover:bg-sky-800"
                            >
                              Save roles
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Invitations & Encrypted Notification Delivery Log */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <MailPlus className="w-4 h-4 text-sky-700" />
          Organization Invitations &amp; Delivery Queue
        </h2>

        {isOrgAdmin && (
          <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3 max-w-lg border-b border-slate-200 pb-4">
            <div className="text-xs font-medium text-slate-700">Issue one-time invitation (fresh MFA required)</div>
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
                    onChange={() => toggleRoleIn(inviteRoles, setInviteRoles, role)}
                  />
                  <span className="font-mono">{role}</span>
                </label>
              ))}
            </div>
            <button
              type="submit"
              className="rounded bg-sky-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
            >
              Send Invitation
            </button>
            {lastIssuedToken && (
              <div className="rounded border border-sky-200 bg-sky-50 p-2.5 text-xs text-sky-950 break-all">
                <div className="font-semibold">One-time demo token (shown once in non-production):</div>
                <code className="mt-1 block">{lastIssuedToken}</code>
              </div>
            )}
          </form>
        )}

        {invitations.length > 0 ? (
          <ul className="divide-y divide-slate-100 text-xs">
            {invitations.map((inv) => (
              <li key={inv.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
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

        {notifications.length > 0 && (
          <div className="pt-2 border-t border-slate-200 space-y-1.5">
            <div className="text-xs font-medium text-slate-700">
              Encrypted notification delivery log (tokens redacted)
            </div>
            <div className="space-y-1 text-xs font-mono">
              {notifications.map((n) => (
                <div key={n.id} className="rounded bg-slate-50 px-2.5 py-1 flex flex-wrap justify-between gap-2">
                  <span>
                    {n.kind} [{n.status}] key={n.key_id}
                  </span>
                  <span className="text-slate-500">{n.delivered_at ?? n.created_at}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleAcceptInvite(e)} className="pt-2 border-t border-slate-200 max-w-lg space-y-2">
          <div className="text-xs font-medium text-slate-700">Accept an invitation token</div>
          <div className="flex flex-wrap gap-2">
            <input
              type="password"
              value={acceptToken}
              onChange={(e) => setAcceptToken(e.target.value)}
              placeholder="Paste one-time invitation token"
              className="flex-1 min-w-0 rounded border border-slate-300 px-3 py-1.5 text-xs"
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

      {/* Organization Security & Admin Audit Feed */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Activity className="w-4 h-4 text-sky-700" />
            Organization Audit &amp; Security Activity ({orgAudit.length})
          </h2>
          <ShieldAlert className="w-4 h-4 text-slate-400" />
        </div>
        {orgAudit.length === 0 ? (
          <p className="text-xs text-slate-500">No organization administrative events recorded yet.</p>
        ) : (
          <div className="space-y-1.5 text-xs font-mono max-h-64 overflow-y-auto">
            {orgAudit.map((ev) => (
              <div
                key={ev.id}
                className="rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 flex flex-wrap justify-between gap-2"
              >
                <span className="break-all">
                  #{ev.sequence} [{ev.event_type}] by {ev.actor_role} ({ev.actor_id.slice(0, 12)}) @ {ev.occurred_at}
                </span>
                <span className="text-[10px] text-slate-500">sha256:{ev.digest.slice(0, 10)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
