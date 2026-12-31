import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Lock, ReceiptText, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { PageHeader } from "../components/ui/ConsolePrimitives";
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
        <PageHeader title="Usage & Billing" subtitle="Plan snapshots, atomic seat caps, proposal quotas, and billing audit" />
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
    <div className="space-y-6">
      <PageHeader
        title="Usage & Billing"
        subtitle="Database-authoritative plan snapshots, atomic seat caps, proposal quotas, and invoices"
        actions={
          <>
            {hasLinkedProvider && (
              <button
                type="button"
                disabled={reconciling}
                onClick={() => void handleReconcile()}
                className="btn-primary"
              >
                Reconcile provider
              </button>
            )}
            <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary">
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </>
        }
      />

      {loading && (
        <p role="status" className="text-[12px] text-ink-muted">
          Loading subscription and metered usage...
        </p>
      )}
      {actionMsg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
          {actionMsg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-[12.5px] text-status-danger">
          {err}
        </div>
      )}

      {!loading && !err && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <section className="console-card p-5 space-y-2.5">
              <div className="text-[12px] font-medium text-ink-muted">Current plan snapshot</div>
              <div className="text-[18px] font-semibold text-ink">
                {subInfo?.plan.display_name ?? "Shadow Pilot"}
              </div>
              <div className="text-[12px] font-mono text-ink-secondary">
                {subInfo?.subscription.plan_code ?? usage?.plan_code ?? "shadow_pilot_v1"} v
                {subInfo?.subscription.plan_version ?? 1} ·{" "}
                <span>{subInfo?.subscription.state ?? "trialing"}</span>
              </div>
              <dl className="pt-2.5 border-t border-hairline grid grid-cols-2 gap-y-1.5 text-[12px]">
                <dt className="text-ink-muted">Price snapshot</dt>
                <dd className="font-medium text-ink tabular-nums text-right">
                  {formatMinor(baseAmount, currency)}/{interval}
                </dd>
                <dt className="text-ink-muted">Per active seat</dt>
                <dd className="font-medium text-ink tabular-nums text-right">
                  {formatMinor(perSeatAmount, currency)}/{interval}
                </dd>
                <dt className="text-ink-muted">Max active Edges</dt>
                <dd className="font-medium text-ink tabular-nums text-right">
                  {subInfo?.plan.max_active_edges ?? "--"}
                </dd>
                <dt className="text-ink-muted">Evidence retention</dt>
                <dd className="font-medium text-ink tabular-nums text-right">
                  {subInfo?.plan.evidence_retention_days ?? "--"} days
                </dd>
                <dt className="text-ink-muted">Reconciliation</dt>
                <dd className="font-medium text-ink text-right">
                  {subInfo?.subscription.reconciliation_status ?? "ok"}
                </dd>
              </dl>
              {subInfo?.subscription.cancel_at_period_end && (
                <div className="rounded-lg border border-status-warn-border bg-status-warn-bg px-3 py-1.5 text-[11.5px] text-status-warn">
                  Scheduled to cancel at end of current billing period.
                </div>
              )}
              {subInfo?.subscription.disputed && (
                <div className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-1.5 text-[11.5px] text-status-danger">
                  Account suspended due to active payment dispute; audit evidence remains preserved.
                </div>
              )}
            </section>

            <section className="console-card p-5 space-y-2.5">
              <div className="flex items-center justify-between text-[12px] font-medium text-ink-muted">
                <span>Current active human seats</span>
                <Users className="w-4 h-4 text-accent-ink" />
              </div>
              <div className="text-[24px] font-semibold text-ink tabular-nums tracking-tight">
                {typeof activeSeats === "number" ? activeSeats : "Unavailable"}
                {maxSeats !== null && (
                  <span className="text-[14px] font-normal text-ink-muted"> / {maxSeats}</span>
                )}
              </div>
              <p className="text-[12px] text-ink-secondary leading-relaxed">
                Enforced atomically at membership acceptance. Pending invitations
                {pendingInvites !== null ? ` (${pendingInvites} pending)` : ""} and suspended members are excluded.
              </p>
              <Link to="/organization" className="inline-block text-[12px] font-medium text-accent-ink hover:underline">
                Manage members and invitations
              </Link>
            </section>

            <section className="console-card p-5 space-y-2.5">
              <div className="text-[12px] font-medium text-ink-muted">
                Monthly proposal usage ({usage?.period_key ?? "current"})
              </div>
              <div className="text-[24px] font-semibold text-ink tabular-nums tracking-tight">
                {submitted.toLocaleString()}
                <span className="text-[14px] font-normal text-ink-muted"> / {quota.toLocaleString()}</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-surface-hover overflow-hidden" aria-hidden="true">
                <div className="h-full bg-accent rounded-full" style={{ width: `${quotaPct}%` }} />
              </div>
              <div className="text-[12px] text-ink-secondary tabular-nums">
                Approvals: {usage?.totals_by_metric?.["approval.task_created"] ?? 0} · Verified executions:{" "}
                {usage?.totals_by_metric?.["execution.verified"] ?? 0}
              </div>
              <p className="text-[11.5px] text-ink-muted">
                Persisted atomically; duplicate idempotent replays never double-count usage.
              </p>
            </section>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="console-card p-5 space-y-3 text-[12.5px]">
              <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                <ReceiptText className="w-4 h-4 text-accent-ink" />
                Invoices
              </h2>
              {invoices.length === 0 ? (
                <p className="text-[12px] text-ink-muted">
                  No invoices recorded yet. Confirmed provider invoices appear here automatically.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="table-head">
                      <tr>
                        <th className="table-th pl-0">Invoice</th>
                        <th className="table-th">Amount</th>
                        <th className="table-th">Status</th>
                        <th className="table-th pr-0">Recorded</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoices.map((inv) => (
                        <tr key={inv.id} className="table-row">
                          <td className="table-td pl-0 font-mono text-[11.5px] text-ink">{inv.provider_invoice_id}</td>
                          <td className="table-td tabular-nums text-ink">
                            {formatMinor(inv.amount_minor, inv.currency)}
                          </td>
                          <td className="table-td text-[11.5px] text-ink-secondary">{inv.status}</td>
                          <td className="table-td pr-0 text-ink-muted tabular-nums">{inv.created_at.slice(0, 10)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="console-card p-5 space-y-3 text-[12.5px]">
              <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-accent-ink" />
                Billing &amp; Entitlement Audit
              </h2>
              {auditEvents.length === 0 ? (
                <p className="text-[12px] text-ink-muted">No billing lifecycle events recorded yet.</p>
              ) : (
                <ul className="divide-y divide-hairline">
                  {auditEvents.slice(0, 8).map((ev) => (
                    <li key={ev.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-[11.5px] text-ink">{ev.event_type}</span>
                        {ev.from_state && ev.to_state && (
                          <span className="text-ink-muted ml-1.5 text-[11.5px]">
                            ({ev.from_state} → {ev.to_state})
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono text-ink-muted tabular-nums shrink-0">
                        {ev.recorded_at.slice(0, 19).replace("T", " ")}Z
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <section className="console-card p-5 space-y-2.5 text-[12px]">
              <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                <Lock className="w-4 h-4 text-ink-muted" />
                Authority &amp; Gate G7 Boundary
              </h2>
              <p className="text-ink-secondary leading-relaxed">
                Commercial plan state, seat quotas, and subscription tiers never grant RBAC roles, bypass policy
                evaluation, or authorize customer target database writes.
              </p>
              <div className="rounded-lg border border-status-warn-border bg-status-warn-bg px-3 py-2 font-medium text-status-warn">
                Customer Target Writes:{" "}
                {subInfo?.g7_customer_writes_enabled ? "ENABLED (Signed G7)" : "DISABLED (Shadow-Only Boundary)"}
              </div>
              <div className="text-ink-secondary">
                Read-only billing fallback:{" "}
                <strong className="text-ink">{subInfo?.subscription.read_only_enforced ? "Enforced" : "Inactive"}</strong>
              </div>
            </section>

            <section className="console-card p-5 space-y-2.5 text-[12px]">
              <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-accent-ink" />
                Payment Provider &amp; Tax Notice
              </h2>
              <p className="text-ink-secondary leading-relaxed">
                Active seat counts reflect live database memberships, not invoice-ready monthly seat-day proration.
                Razorpay Subscriptions sits behind a provider-neutral adapter while the database remains authoritative.
              </p>
              <p className="text-ink-muted">
                International recurring-card checkout:{" "}
                <strong className="text-ink">
                  {subInfo?.international_checkout_enabled ? "Enabled" : "Disabled (merchant eligibility required)"}
                </strong>
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
