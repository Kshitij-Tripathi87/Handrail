import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CreditCard, Lock, ReceiptText, RefreshCw, ShieldCheck, Users } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type OrganizationInvitationInfo,
  type OrganizationSubscriptionInfo,
  type OrganizationUsageInfo,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";

function formatMinor(amountMinor: number, currency: string): string {
  const major = amountMinor / 100;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: currency.toUpperCase(),
      maximumFractionDigits: major % 1 === 0 ? 0 : 2,
    }).format(major);
  } catch {
    return `${currency.toUpperCase()} ${major.toFixed(2)}`;
  }
}

export function BillingPage({ session }: { session: SessionInfo | null }) {
  const [usage, setUsage] = useState<OrganizationUsageInfo | null>(null);
  const [subInfo, setSubInfo] = useState<OrganizationSubscriptionInfo | null>(null);
  const [pendingInvites, setPendingInvites] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);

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

  const handleReconcile = async () => {
    if (!session) return;
    setReconciling(true);
    setActionMsg(null);
    setErr(null);
    try {
      const res = await consoleApi.reconcileBilling(session.tenant_id);
      setActionMsg(
        res.drifted
          ? "Provider reconciliation completed: state drift detected and synced to database."
          : "Provider reconciliation completed: database matches payment provider state."
      );
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Reconciliation failed");
    } finally {
      setReconciling(false);
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Usage &amp; Billing</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const submitted = usage?.totals_by_metric?.["proposal.submitted"] ?? usage?.committed_proposals ?? 0;
  const quota =
    usage?.monthly_proposal_quota ??
    subInfo?.subscription.monthly_proposal_quota ??
    subInfo?.plan.monthly_proposal_quota ??
    10000;
  const quotaPct = quota > 0 ? Math.min(100, Math.round((submitted / quota) * 100)) : 0;
  const activeSeats = subInfo?.active_human_seats;
  const maxSeats = subInfo?.subscription.max_active_seats ?? subInfo?.plan.max_active_seats ?? null;
  const currency = subInfo?.subscription.currency ?? subInfo?.plan.currency ?? "INR";
  const baseAmount = subInfo?.subscription.base_amount_minor ?? subInfo?.plan.base_amount_minor ?? 0;
  const perSeatAmount = subInfo?.subscription.per_seat_amount_minor ?? subInfo?.plan.per_seat_amount_minor ?? 0;
  const interval = subInfo?.subscription.billing_interval ?? subInfo?.plan.billing_interval ?? "month";
  const invoices = subInfo?.invoices ?? [];
  const auditEvents = subInfo?.billing_audit ?? [];
  const hasLinkedProvider =
    Boolean(subInfo?.subscription.provider_subscription_id) &&
    subInfo?.subscription.provider !== "none";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-[#0b5cad]" />
            Usage &amp; Billing
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Durable database-authoritative plan snapshots, atomic seat caps, proposal quotas, invoices, and audit history.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasLinkedProvider && (
            <button
              type="button"
              disabled={reconciling}
              onClick={() => void handleReconcile()}
              className="inline-flex items-center gap-1.5 rounded border border-[#0b5cad]/30 bg-white px-3 py-1.5 text-xs font-medium text-[#0b5cad] hover:bg-slate-50 disabled:opacity-50"
            >
              Reconcile provider
            </button>
          )}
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
      </div>

      {loading && (
        <p role="status" className="text-xs text-slate-500">
          Loading subscription and metered usage...
        </p>
      )}
      {actionMsg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {actionMsg}
        </div>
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
              <div className="text-xs font-medium text-slate-500">Current plan snapshot</div>
              <div className="text-lg font-semibold text-slate-900">
                {subInfo?.plan.display_name ?? "Shadow Pilot"}
              </div>
              <div className="text-xs font-mono text-slate-600">
                {subInfo?.subscription.plan_code ?? usage?.plan_code ?? "shadow_pilot_v1"} v
                {subInfo?.subscription.plan_version ?? 1} ·{" "}
                <span className="uppercase">{subInfo?.subscription.state ?? "trialing"}</span>
              </div>
              <dl className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-y-1 text-xs">
                <dt className="text-slate-500">Price snapshot</dt>
                <dd className="font-medium text-slate-900 tabular-nums text-right">
                  {formatMinor(baseAmount, currency)}/{interval}
                </dd>
                <dt className="text-slate-500">Per active seat</dt>
                <dd className="font-medium text-slate-900 tabular-nums text-right">
                  {formatMinor(perSeatAmount, currency)}/{interval}
                </dd>
                <dt className="text-slate-500">Max active Edges</dt>
                <dd className="font-medium text-slate-900 tabular-nums text-right">
                  {subInfo?.plan.max_active_edges ?? "--"}
                </dd>
                <dt className="text-slate-500">Evidence retention</dt>
                <dd className="font-medium text-slate-900 tabular-nums text-right">
                  {subInfo?.plan.evidence_retention_days ?? "--"} days
                </dd>
                <dt className="text-slate-500">Reconciliation</dt>
                <dd className="font-medium text-slate-900 text-right">
                  {subInfo?.subscription.reconciliation_status ?? "ok"}
                </dd>
              </dl>
              {subInfo?.subscription.cancel_at_period_end && (
                <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  Scheduled to cancel at end of current billing period.
                </div>
              )}
              {subInfo?.subscription.disputed && (
                <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900">
                  Account suspended due to active payment dispute; audit evidence remains preserved.
                </div>
              )}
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
                Enforced atomically at membership acceptance. Counts distinct active users with active membership.
                Pending invitations{pendingInvites !== null ? ` (${pendingInvites} pending)` : ""} and
                suspended/revoked members are excluded.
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
                Quota reservations and settlements are persisted atomically in the database. Duplicate idempotent
                replays never double-count usage.
              </p>
            </section>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <ReceiptText className="w-4 h-4 text-[#0b5cad]" />
                Invoices
              </h2>
              {invoices.length === 0 ? (
                <p className="text-slate-500">
                  No invoices recorded yet. Paid invoices appear here automatically once confirmed by verified
                  payment-provider webhooks.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                        <th className="py-1.5 pr-3">Invoice</th>
                        <th className="py-1.5 pr-3">Amount</th>
                        <th className="py-1.5 pr-3">Status</th>
                        <th className="py-1.5">Recorded</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.map((inv) => (
                        <tr key={inv.id} className="border-b border-slate-100">
                          <td className="py-1.5 pr-3 font-mono text-[11px] text-slate-700">{inv.provider_invoice_id}</td>
                          <td className="py-1.5 pr-3 tabular-nums text-slate-900">
                            {formatMinor(inv.amount_minor, inv.currency)}
                          </td>
                          <td className="py-1.5 pr-3 uppercase text-[11px] text-slate-700">{inv.status}</td>
                          <td className="py-1.5 text-slate-600 tabular-nums">{inv.created_at.slice(0, 10)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0b5cad]" />
                Billing &amp; Entitlement Audit
              </h2>
              {auditEvents.length === 0 ? (
                <p className="text-slate-500">No billing lifecycle events recorded for this organization yet.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {auditEvents.slice(0, 8).map((ev) => (
                    <li key={ev.id} className="py-1.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-[11px] text-slate-800">{ev.event_type}</span>
                        {ev.from_state && ev.to_state && (
                          <span className="text-slate-500 ml-1.5">
                            ({ev.from_state} → {ev.to_state})
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                        {ev.recorded_at.slice(0, 19).replace("T", " ")}Z
                      </span>
                    </li>
                  ))}
                </ul>
              )}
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
                Payment Provider &amp; Tax Notice
              </h2>
              <p className="text-slate-600 leading-relaxed">
                Active human seat counts reflect live database memberships, not invoice-ready monthly seat-day
                proration. Razorpay Subscriptions sits behind Handrail&apos;s provider-neutral billing adapter; the
                database remains authoritative for entitlements. Live paid checkout requires operator credentials and
                reconciliation sign-off before public launch.
              </p>
              <p className="text-slate-500">
                International recurring-card checkout:{" "}
                <strong>
                  {subInfo?.international_checkout_enabled ? "Enabled" : "Disabled (merchant eligibility required)"}
                </strong>
                .
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
