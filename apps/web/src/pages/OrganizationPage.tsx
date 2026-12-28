import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Building2, CreditCard, Lock, PlusCircle, RefreshCw } from "lucide-react";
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
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { OrgAuditPanel } from "../components/organization/OrgAuditPanel";
import { OrgInvitationsPanel } from "../components/organization/OrgInvitationsPanel";
import { OrgMembersTable } from "../components/organization/OrgMembersTable";
import { OrgProfileCard } from "../components/organization/OrgProfileCard";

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

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editRegion, setEditRegion] = useState("");
  const [editRetention, setEditRetention] = useState("90");
  const [editIdpIssuer, setEditIdpIssuer] = useState("");
  const [editLegalHold, setEditLegalHold] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgRegion, setNewOrgRegion] = useState("us-east-1");
  const [newOrgRetention, setNewOrgRetention] = useState("90");

  const [lifecycleReason, setLifecycleReason] = useState("");
  const [lifecycleTarget, setLifecycleTarget] = useState<"suspended" | "active" | "closing" | null>(null);

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [memberDraftRoles, setMemberDraftRoles] = useState<string[]>([]);
  const [memberReason, setMemberReason] = useState("");
  const [memberStatusTarget, setMemberStatusTarget] = useState<{
    member: OrganizationMemberInfo;
    nextStatus: "active" | "suspended";
  } | null>(null);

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

      <div className="rounded-md border border-[#dce3ec] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-slate-600">
          Track live shadow environment, Edge heartbeat, agent registration, and first proposal readiness on Overview.
        </span>
        <Link to="/" className="font-medium text-[#0b5cad] underline">
          Organization onboarding progress
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <OrgProfileCard
          org={org}
          isOrgAdmin={isOrgAdmin}
          busy={busy}
          editOpen={editOpen}
          setEditOpen={setEditOpen}
          editName={editName}
          setEditName={setEditName}
          editRegion={editRegion}
          setEditRegion={setEditRegion}
          editRetention={editRetention}
          setEditRetention={setEditRetention}
          editIdpIssuer={editIdpIssuer}
          setEditIdpIssuer={setEditIdpIssuer}
          editLegalHold={editLegalHold}
          setEditLegalHold={setEditLegalHold}
          lifecycleTarget={lifecycleTarget}
          setLifecycleTarget={setLifecycleTarget}
          lifecycleReason={lifecycleReason}
          setLifecycleReason={setLifecycleReason}
          onSaveSettings={handleSaveOrgSettings}
          onLifecycleTransition={handleLifecycleTransition}
        />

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
              Provider-backed checkout is implemented when billing credentials are configured; monthly seat-day proration and automated tax invoicing remain deferred. Read-only fallback:{" "}
              {subInfo?.subscription.read_only_enforced ? "ENFORCED" : "Inactive"}
            </div>
          </div>
        </div>
      </section>

      <OrgMembersTable
        members={members}
        isOrgAdmin={isOrgAdmin}
        busy={busy}
        editingMemberId={editingMemberId}
        setEditingMemberId={setEditingMemberId}
        memberDraftRoles={memberDraftRoles}
        setMemberDraftRoles={setMemberDraftRoles}
        memberReason={memberReason}
        setMemberReason={setMemberReason}
        toggleRole={toggleRoleIn}
        onSaveMemberRoles={handleSaveMemberRoles}
        onSelectStatusTarget={setMemberStatusTarget}
      />

      <OrgInvitationsPanel
        isOrgAdmin={isOrgAdmin}
        busy={busy}
        inviteEmail={inviteEmail}
        setInviteEmail={setInviteEmail}
        inviteRoles={inviteRoles}
        setInviteRoles={setInviteRoles}
        lastIssuedToken={lastIssuedToken}
        invitations={invitations}
        notifications={notifications}
        acceptToken={acceptToken}
        setAcceptToken={setAcceptToken}
        toggleRole={toggleRoleIn}
        onCreateInvite={handleCreateInvite}
        onRevokeInvite={handleRevokeInvite}
        onAcceptInvite={handleAcceptInvite}
      />

      <OrgAuditPanel events={orgAudit} />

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
