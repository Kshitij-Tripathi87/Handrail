import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  Building2,
  CreditCard,
  Lock,
  MailPlus,
  PlusCircle,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Users,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type IdentityOrganizationInfo,
  type NotificationDeliveryInfo,
  type OrganizationInvitationInfo,
  type OrganizationMemberInfo,
  type OrganizationProfileInfo,
  type OrganizationSubscriptionInfo,
  type OrganizationUsageInfo,
  type ProposalEventRow,
  type SessionInfo,
} from "./api";
import { ConfirmationDialog } from "./components/ConfirmationDialog";
import { HUMAN_ROLE_DEFINITIONS } from "./lib/roles";

const HUMAN_ROLE_OPTIONS = ["auditor", "reviewer", "policy_admin", "security_admin", "org_owner"] as const;

function inviteStatusBadge(status: OrganizationInvitationInfo["status"]): string {
  switch (status) {
    case "accepted":
      return "bg-emerald-100 text-emerald-900";
    case "pending":
      return "bg-sky-100 text-sky-900";
    case "revoked":
      return "bg-rose-100 text-rose-900";
    default:
      return "bg-slate-200 text-slate-700";
  }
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
  const [loading, setLoading] = useState(true);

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

  // Member role editor & status confirmation state
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [memberDraftRoles, setMemberDraftRoles] = useState<string[]>([]);
  const [memberReason, setMemberReason] = useState("");
  const [memberStatusTarget, setMemberStatusTarget] = useState<{
    member: OrganizationMemberInfo;
    nextStatus: "active" | "suspended";
  } | null>(null);

  // Invitations state
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRoles, setInviteRoles] = useState<string[]>(["auditor"]);
  const [lastIssuedToken, setLastIssuedToken] = useState<string | null>(null);
  const [acceptToken, setAcceptToken] = useState("");

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const roles = session?.roles ?? (session ? [session.role] : []);
  const isOrgAdmin = roles.includes("org_owner") || roles.includes("security_admin");

  const loadAll = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setErr(null);
    try {
      const [orgRes, memRes, invRes, usageRes, subRes, notifRes, auditRes] = await Promise.all([
        consoleApi.getOrganization(session.tenant_id),
        consoleApi.listMembers(session.tenant_id),
        consoleApi.listInvitations(session.tenant_id).catch(() => ({ invitations: [], nextCursor: null })),
        consoleApi.getOrganizationUsage(session.tenant_id).catch(() => null),
        consoleApi.getOrganizationSubscription(session.tenant_id).catch(() => null),
        consoleApi.listOrganizationNotifications(session.tenant_id).catch(() => ({ notifications: [] })),
        consoleApi.listOrganizationAudit(session.tenant_id).catch(() => ({ events: [], nextCursor: null })),
      ]);
      setOrg(orgRes.organization);
      setEditName(orgRes.organization.name);
      setEditRegion(orgRes.organization.region);
      setEditRetention(String(orgRes.organization.retention_days));
      setEditIdpIssuer(orgRes.organization.idp_issuer ?? "");
      setEditLegalHold(orgRes.organization.legal_hold);
      setMembers(Array.isArray(memRes?.members) ? memRes.members : []);
      setInvitations(Array.isArray(invRes?.invitations) ? invRes.invitations : []);
      setUsage(usageRes);
      setSubInfo(subRes);
      setNotifications(Array.isArray(notifRes?.notifications) ? notifRes.notifications : []);
      setOrgAudit(Array.isArray(auditRes?.events) ? auditRes.events : []);
      try {
        const discovered = await consoleApi.listIdentityOrganizations();
        setIdentityOrgs(Array.isArray(discovered.organizations) ? discovered.organizations : []);
      } catch {
        setIdentityOrgs([]);
      }
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Failed to load organization data");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    const hash = window.location.hash || "";
    const match = /token=(hr_inv_[0-9a-f]+)/i.exec(hash);
    if (match?.[1]) {
      setAcceptToken(match[1]);
      // Scrub one-time invitation token from the browser URL bar immediately after reading.
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSwitchOrg = async (tenantId: string) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const updatedMe = await consoleApi.me();
      onSessionChange(updatedMe);
      setMsg("Switched active organization. Server resolved current roles.");
    } catch (e) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Organization switch failed");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOrgSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  };

  const handleLifecycleTransition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !lifecycleTarget) return;
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMemberRoles = async (userId: string) => {
    if (!session) return;
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    if (!session) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.revokeInvitation(session.tenant_id, inviteId);
      setMsg(`Revoked invitation ${inviteId}.`);
      await loadAll();
    } catch (ex) {
      setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to revoke invitation");
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  };

  const toggleRoleIn = (list: string[], setter: React.Dispatch<React.SetStateAction<string[]>>, role: string) => {
    setter(list.includes(role) ? (list.length > 1 ? list.filter((r) => r !== role) : list) : [...list, role]);
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Organization &amp; Team</h1>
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

  const pendingInvitationsCount = invitations.filter((inv) => inv.status === "pending").length;

  return (
    <div className="space-y-5 min-w-0 overflow-x-hidden">
      {/* Header & Organization Switcher / Creation */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Building2 className="w-5 h-5 text-[#0b5cad]" />
            Organization, Team &amp; Access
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
                disabled={busy}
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
            disabled={loading}
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            <PlusCircle className="w-3.5 h-3.5 text-[#0b5cad]" />
            Create organization
          </button>
        </div>
      </div>

      {msg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {msg}
        </div>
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
              placeholder="Region metadata (us-east-1)"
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
              disabled={busy}
              className="rounded bg-[#0b5cad] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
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

      {/* Link to live activation checklist on Overview */}
      <div className="rounded-md border border-[#dce3ec] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-slate-600">
          Track live shadow environment, Edge heartbeat, agent registration, and first proposal readiness on Overview.
        </span>
        <Link to="/" className="font-medium text-[#0b5cad] underline">
          Organization onboarding progress
        </Link>
      </div>

      {/* Organization Profile, Settings, Lifecycle + Gate G7 Boundary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-900 flex items-center gap-1.5">
              <Settings2 className="w-4 h-4 text-[#0b5cad]" />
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
                <dt className="text-slate-500">Region metadata</dt>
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
                    Region metadata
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
                  disabled={busy}
                  className="rounded bg-[#0b5cad] px-3 py-1.5 font-medium text-white hover:bg-sky-800 disabled:opacity-50"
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
                  disabled={busy}
                  className="rounded bg-rose-700 px-3 py-1 font-medium text-white hover:bg-rose-800 disabled:opacity-50"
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

        <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3 text-sm">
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

      {/* Plan, Active Seats & Usage Summary (links to dedicated Billing page) */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[#0b5cad]" />
            Usage, Quotas &amp; Plan Limits
          </h2>
          <Link to="/billing" className="text-xs font-medium text-[#0b5cad] hover:underline">
            Open Usage &amp; Billing details
          </Link>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Current plan</div>
            <div className="font-semibold text-slate-900 mt-1">
              {subInfo?.plan.display_name ?? "Shadow Pilot"}
            </div>
            <div className="font-mono text-slate-500 mt-0.5">
              {subInfo?.subscription.plan_code ?? "shadow_pilot_v1"} ({subInfo?.subscription.state ?? "trialing"})
            </div>
            <div className="mt-1 text-slate-600 tabular-nums">
              Current active human seats:{" "}
              <strong>{typeof subInfo?.active_human_seats === "number" ? subInfo.active_human_seats : "Unavailable"}</strong>
              {pendingInvitationsCount > 0 ? ` · ${pendingInvitationsCount} pending invite(s) excluded` : ""}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Monthly proposal usage ({usage?.period_key ?? "current"})</div>
            <div className="font-semibold text-slate-900 mt-1 tabular-nums">
              {usage?.totals_by_metric?.["proposal.submitted"] ?? 0} /{" "}
              {usage?.monthly_proposal_quota ?? subInfo?.plan.monthly_proposal_quota ?? 10000}
            </div>
            <div className="text-slate-500 mt-0.5 tabular-nums">
              Approvals: {usage?.totals_by_metric?.["approval.task_created"] ?? 0} · Verified executions:{" "}
              {usage?.totals_by_metric?.["execution.verified"] ?? 0}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3">
            <div className="text-slate-500">Commercial scope</div>
            <div className="font-semibold text-slate-900 mt-1">Zero write authority</div>
            <div className="text-slate-500 mt-0.5">
              Payment checkout &amp; monthly seat-day invoicing deferred. Read-only fallback:{" "}
              {subInfo?.subscription.read_only_enforced ? "ENFORCED" : "Inactive"}
            </div>
          </div>
        </div>
      </section>

      {/* Members & Interactive Role Bindings */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-[#0b5cad]" />
            Members &amp; Role Bindings ({members.length})
          </h2>
          <span className="text-xs text-slate-500">
            Human allowlist only; suspended members are excluded from active seats and last org_owner is protected
          </span>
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
                      <td className="py-2 pr-3">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${
                            m.membership_status === "active"
                              ? "bg-emerald-100 text-emerald-900"
                              : m.membership_status === "suspended"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-rose-100 text-rose-900"
                          }`}
                        >
                          {m.membership_status}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-mono">{m.roles.length > 0 ? m.roles.join(", ") : "none"}</td>
                      {isOrgAdmin && (
                        <td className="py-2 pr-3 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMemberId(isEditing ? null : m.user_id);
                                setMemberDraftRoles(m.roles.length > 0 ? [...m.roles] : ["auditor"]);
                                setMemberReason("");
                              }}
                              className="rounded border border-slate-300 px-2 py-0.5 text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              {isEditing ? "Cancel" : "Edit roles"}
                            </button>
                            {m.membership_status === "active" ? (
                              <button
                                type="button"
                                onClick={() => setMemberStatusTarget({ member: m, nextStatus: "suspended" })}
                                className="rounded border border-amber-300 px-2 py-0.5 text-amber-800 hover:bg-amber-50 whitespace-nowrap"
                              >
                                Suspend
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setMemberStatusTarget({ member: m, nextStatus: "active" })}
                                className="rounded border border-emerald-300 px-2 py-0.5 text-emerald-800 hover:bg-emerald-50 whitespace-nowrap"
                              >
                                Reactivate
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                    {isEditing && (
                      <tr className="border-b border-slate-200 bg-slate-50">
                        <td colSpan={4} className="p-3 space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {HUMAN_ROLE_DEFINITIONS.map((roleDef) => (
                              <label
                                key={roleDef.key}
                                className="flex items-start gap-2 rounded border border-slate-200 bg-white p-2 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  className="mt-0.5"
                                  checked={memberDraftRoles.includes(roleDef.key)}
                                  onChange={() => toggleRoleIn(memberDraftRoles, setMemberDraftRoles, roleDef.key)}
                                />
                                <div className="min-w-0">
                                  <div className="font-mono font-semibold text-slate-900">{roleDef.key}</div>
                                  <div className="text-[11px] text-slate-600">{roleDef.summary}</div>
                                </div>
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
                              disabled={busy}
                              onClick={() => void handleSaveMemberRoles(m.user_id)}
                              className="rounded bg-[#0b5cad] px-3 py-1 font-medium text-white hover:bg-sky-800 disabled:opacity-50"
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

      {/* Invitations & Role Reference Guide */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <MailPlus className="w-4 h-4 text-[#0b5cad]" />
            Organization Invitations &amp; Delivery Queue
          </h2>
          <span className="text-xs text-slate-500">
            Pending invitations do not count toward active human seats until accepted.
          </span>
        </div>

        {isOrgAdmin && (
          <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3 border-b border-slate-200 pb-4">
            <div className="text-xs font-medium text-slate-700">
              Invite a teammate (one-time token · fresh MFA required)
            </div>
            <div className="max-w-lg">
              <label htmlFor="invite-email" className="sr-only">
                Invitee email address
              </label>
              <input
                id="invite-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="colleague@company.example"
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
              {HUMAN_ROLE_DEFINITIONS.filter((r) => HUMAN_ROLE_OPTIONS.includes(r.key)).map((roleDef) => (
                <label
                  key={roleDef.key}
                  className={`flex items-start gap-2 rounded border p-2.5 cursor-pointer ${
                    inviteRoles.includes(roleDef.key)
                      ? "border-sky-300 bg-sky-50/60"
                      : "border-slate-200 bg-white hover:bg-slate-50"
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={inviteRoles.includes(roleDef.key)}
                    onChange={() => toggleRoleIn(inviteRoles, setInviteRoles, roleDef.key)}
                  />
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-slate-900">{roleDef.key}</div>
                    <div className="text-[11px] text-slate-600 mt-0.5">{roleDef.capabilities}</div>
                  </div>
                </label>
              ))}
            </div>

            <button
              type="submit"
              disabled={busy}
              className="rounded bg-[#0b5cad] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
            >
              Send Invitation
            </button>
            {lastIssuedToken && (
              <div className="rounded border border-sky-200 bg-sky-50 p-2.5 text-xs text-sky-950 break-all max-w-xl">
                <div className="font-semibold">One-time demo token (shown once in non-production):</div>
                <code className="mt-1 block">{lastIssuedToken}</code>
              </div>
            )}
          </form>
        )}

        {invitations.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Email</th>
                  <th className="py-2 pr-3">Roles</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Expires</th>
                  {isOrgAdmin && <th className="py-2 pr-3">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invitations.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-2 pr-3 font-mono">{inv.email_normalized}</td>
                    <td className="py-2 pr-3 font-mono">{inv.roles.join(", ")}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${inviteStatusBadge(
                          inv.status
                        )}`}
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-slate-600">{inv.expires_at}</td>
                    {isOrgAdmin && (
                      <td className="py-2 pr-3">
                        {inv.status === "pending" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRevokeInvite(inv.id)}
                            className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
              disabled={busy || !acceptToken.trim()}
              className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              Accept
            </button>
          </div>
        </form>
      </section>

      {/* Organization Security & Admin Audit Feed */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#0b5cad]" />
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

      <ConfirmationDialog
        open={memberStatusTarget !== null}
        title={
          memberStatusTarget?.nextStatus === "suspended"
            ? "Suspend Organization Member"
            : "Reactivate Organization Member"
        }
        description={
          memberStatusTarget?.nextStatus === "suspended"
            ? `Suspending ${memberStatusTarget.member.external_subject} immediately blocks their access on the next request and removes them from the active human seat count.`
            : `Reactivating ${memberStatusTarget?.member.external_subject ?? ""} restores their tenant access under their assigned roles.`
        }
        confirmLabel={memberStatusTarget?.nextStatus === "suspended" ? "Suspend Member" : "Reactivate Member"}
        danger={memberStatusTarget?.nextStatus === "suspended"}
        busy={busy}
        error={err}
        onCancel={() => setMemberStatusTarget(null)}
        onConfirm={async (reason) => {
          if (!memberStatusTarget || !session) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.updateMemberStatus(
              session.tenant_id,
              memberStatusTarget.member.user_id,
              memberStatusTarget.nextStatus,
              reason
            );
            setMsg(
              `Updated membership for ${memberStatusTarget.member.external_subject} to ${memberStatusTarget.nextStatus}.`
            );
            setMemberStatusTarget(null);
            await loadAll();
          } catch (ex) {
            setErr(ex instanceof ConsoleApiError ? `${ex.code}: ${ex.message}` : "Failed to update member status");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
