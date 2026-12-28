import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CreditCard, Lock, RefreshCw, ShieldCheck, Users } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type OrganizationInvitationInfo,
  type OrganizationSubscriptionInfo,
  type OrganizationUsageInfo,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";

export function BillingPage({ session }: { session: SessionInfo | null }) {
  const [usage, setUsage] = useState<OrganizationUsageInfo | null>(null);
  const [subInfo, setSubInfo] = useState<OrganizationSubscriptionInfo | null>(null);
  const [pendingInvites, setPendingInvites] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setErr(null);
    try {
      const [usageRes, subRes, invRes] = await Promise.all([
        consoleApi.getOrganizationUsage(session.tenant_id),
        consoleApi.getOrganizationSubscription(session.tenant_id),
        consoleApi.listInvitations(session.tenant_id).catch(() => null),
      ]);
      setUsage(usageRes);
      setSubInfo(subRes);
      if (invRes && Array.isArray(invRes.invitations)) {
        setPendingInvites(
          invRes.invitations.filter((inv: OrganizationInvitationInfo) => inv.status === "pending").length
        );
      } else {
        setPendingInvites(null);
      }
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load usage and plan data");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Usage &amp; Billing</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const submitted = usage?.totals_by_metric?.["proposal.submitted"] ?? usage?.committed_proposals ?? 0;
  const quota = usage?.monthly_proposal_quota ?? subInfo?.plan.monthly_proposal_quota ?? 10000;
  const quotaPct = quota > 0 ? Math.min(100, Math.round((submitted / quota) * 100)) : 0;
  const activeSeats = subInfo?.active_human_seats;
  const maxSeats = subInfo?.plan.max_active_seats ?? null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-[#0b5cad]" />
            Usage &amp; Billing
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Authoritative server-side plan limits, metered proposal counts, and current active human seat counts.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {loading && (
        <p role="status" className="text-xs text-slate-500">
          Loading subscription and metered usage...
        </p>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {err}
        </div>
      )}

      {!loading && !err && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-2">
              <div className="text-xs font-medium text-slate-500">Current plan</div>
              <div className="text-lg font-semibold text-slate-900">
                {subInfo?.plan.display_name ?? "Shadow Pilot"}
              </div>
              <div className="text-xs font-mono text-slate-600">
                {subInfo?.subscription.plan_code ?? usage?.plan_code ?? "shadow_pilot_v1"} ·{" "}
                <span className="uppercase">{subInfo?.subscription.state ?? "trialing"}</span>
              </div>
              <dl className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-y-1 text-xs">
                <dt className="text-slate-500">Max active Edges</dt>
                <dd className="font-medium text-slate-900 tabular-nums text-right">
                  {subInfo?.plan.max_active_edges ?? "--"}
                </dd>
                <dt className="text-slate-500">Evidence retention</dt>
                <dd className="font-medium text-slate-900 tabular-nums text-right">
                  {subInfo?.plan.evidence_retention_days ?? "--"} days
                </dd>
              </dl>
            </section>

            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Current active human seats</span>
                <Users className="w-4 h-4 text-[#0b5cad]" />
              </div>
              <div className="text-2xl font-semibold text-slate-900 tabular-nums">
                {typeof activeSeats === "number" ? activeSeats : "Unavailable"}
                {maxSeats !== null && (
                  <span className="text-sm font-normal text-slate-500"> / {maxSeats}</span>
                )}
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Counts distinct active users with active organization membership. Pending invitations
                {pendingInvites !== null ? ` (${pendingInvites} pending)` : ""} and suspended members are excluded.
              </p>
              <Link to="/organization" className="inline-block text-xs font-medium text-[#0b5cad] hover:underline">
                Manage members and invitations
              </Link>
            </section>

            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-2">
              <div className="text-xs font-medium text-slate-500">
                Monthly proposal usage ({usage?.period_key ?? "current"})
              </div>
              <div className="text-2xl font-semibold text-slate-900 tabular-nums">
                {submitted.toLocaleString()}
                <span className="text-sm font-normal text-slate-500"> / {quota.toLocaleString()}</span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden" aria-hidden="true">
                <div className="h-full bg-[#0b5cad]" style={{ width: `${quotaPct}%` }} />
              </div>
              <div className="text-xs text-slate-600 tabular-nums">
                Approvals created: {usage?.totals_by_metric?.["approval.task_created"] ?? 0} · Verified executions:{" "}
                {usage?.totals_by_metric?.["execution.verified"] ?? 0}
              </div>
              <p className="text-[11px] text-slate-500">
                Unique accepted proposals are metered durably. Idempotent duplicate replays do not increment usage.
              </p>
            </section>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-2.5 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Lock className="w-4 h-4 text-slate-700" />
                Authority &amp; Gate G7 Boundary
              </h2>
              <p className="text-slate-600 leading-relaxed">
                Commercial plan state, seat quotas, and subscription tiers never grant RBAC roles, bypass policy
                evaluation, or authorize customer target database writes.
              </p>
              <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 font-medium text-amber-950">
                Customer Target Writes:{" "}
                {subInfo?.g7_customer_writes_enabled ? "ENABLED (Signed G7)" : "DISABLED (Shadow-Only Boundary)"}
              </div>
              <div className="text-slate-600">
                Read-only billing fallback:{" "}
                <strong>{subInfo?.subscription.read_only_enforced ? "Enforced" : "Inactive"}</strong>
              </div>
            </section>

            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-2.5 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0b5cad]" />
                Commercial Billing Scope Notice
              </h2>
              <p className="text-slate-600 leading-relaxed">
                Active human seat counts shown above reflect live database memberships, not invoice-ready monthly
                seat-day proration. Self-serve payment checkout, tax invoices, payment methods, and automated dunning
                are intentionally deferred for this release.
              </p>
              <p className="text-slate-500">
                Contact your Handrail account administrator to adjust pilot capacity or retention entitlements.
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
