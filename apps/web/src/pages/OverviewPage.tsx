import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type ConsoleActivityBucket,
  type ConsoleAttentionItem,
  type ConsoleOverviewResponse,
  type ConsoleTimeRange,
  type DemoStatusInfo,
  type EdgeCredentialInfo,
  type EdgeGatewayInfo,
  type EnvironmentInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { ActivationChecklist } from "../components/ActivationChecklist";
import { DeploymentBoundaryBanner } from "../components/DeploymentBoundaryBanner";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { ActivityChart } from "../components/ui/ActivityChart";
import {
  DataTableCard,
  ErrorState,
  PageHeader,
  PartialFailureNotice,
  SegmentedTabs,
  StatCell,
  StatStrip,
} from "../components/ui/ConsolePrimitives";
import { assessEdgeConnection } from "../lib/edgeStatus";
import { canTriggerDemo } from "../lib/rbac";

const VALID_RANGES: readonly ConsoleTimeRange[] = ["24h", "7d", "30d", "all"];

function parseRangeParam(raw: string | null): ConsoleTimeRange {
  if (raw && (VALID_RANGES as readonly string[]).includes(raw)) {
    return raw as ConsoleTimeRange;
  }
  return "24h";
}

function isValidOverviewPayload(value: unknown): value is ConsoleOverviewResponse {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { schema_version?: unknown }).schema_version === 1 &&
      typeof (value as { kpis?: unknown }).kpis === "object" &&
      Array.isArray((value as { activity_series?: unknown }).activity_series)
  );
}

function filterProposalsByRange(proposals: ProposalSummary[], range: ConsoleTimeRange, nowMs: number): ProposalSummary[] {
  if (range === "all") return proposals;
  const windowMs =
    range === "24h"
      ? 24 * 60 * 60_000
      : range === "7d"
      ? 7 * 24 * 60 * 60_000
      : 30 * 24 * 60 * 60_000;
  const cutoff = nowMs - windowMs;
  return proposals.filter((p) => {
    const ts = Date.parse(p.created_at);
    return !Number.isFinite(ts) || ts >= cutoff;
  });
}

function buildFallbackSeries(proposals: ProposalSummary[], range: ConsoleTimeRange, nowMs: number): ConsoleActivityBucket[] {
  const bucketCount = range === "24h" ? 24 : range === "7d" ? 7 : range === "30d" ? 15 : 12;
  const spanMs =
    range === "24h"
      ? 24 * 60 * 60_000
      : range === "7d"
      ? 7 * 24 * 60 * 60_000
      : range === "30d"
      ? 30 * 24 * 60 * 60_000
      : 24 * 60 * 60_000;
  const fromMs = nowMs - spanMs;
  const stepMs = spanMs / bucketCount;
  const buckets: ConsoleActivityBucket[] = Array.from({ length: bucketCount }, (_, i) => {
    const start = Math.round(fromMs + i * stepMs);
    const end = i === bucketCount - 1 ? nowMs : Math.round(fromMs + (i + 1) * stepMs);
    const d = new Date(start);
    return {
      bucket_start: d.toISOString(),
      bucket_end: new Date(end).toISOString(),
      label: range === "24h" ? `${String(d.getUTCHours()).padStart(2, "0")}:00` : d.toISOString().slice(5, 10),
      proposed: 0,
      verified: 0,
      failed: 0,
    };
  });
  for (const p of proposals) {
    const ts = Date.parse(p.created_at);
    if (!Number.isFinite(ts)) continue;
    const idx = Math.max(0, Math.min(bucketCount - 1, Math.floor((ts - fromMs) / stepMs)));
    const b = buckets[idx];
    if (!b) continue;
    if (
      p.status === "FAILED" ||
      p.status === "STALE" ||
      p.status === "UNDO_BLOCKED" ||
      p.status === "EXPIRED" ||
      (p.status === "REJECTED" && p.terminal_reason !== "no_op")
    ) {
      b.failed += 1;
    } else {
      b.proposed += 1;
    }
  }
  return buckets;
}

export function OverviewPage({
  session,
  authChecked,
  demoStatus,
  activeEnvironmentId = "ALL",
  onRefreshDemo,
  onRefreshShell,
}: {
  session: SessionInfo | null;
  authChecked: boolean;
  demoStatus: DemoStatusInfo | null;
  activeEnvironmentId?: string;
  onSelectEnvironment?: (envId: string) => void;
  onRefreshDemo: () => Promise<void>;
  onRefreshShell?: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const range = parseRangeParam(searchParams.get("range"));
  const effectiveEnvId = searchParams.get("env") || activeEnvironmentId;

  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [edgeGateways, setEdgeGateways] = useState<EdgeGatewayInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
  const [overviewData, setOverviewData] = useState<ConsoleOverviewResponse | null>(null);
  const [overviewUnavailable, setOverviewUnavailable] = useState(false);

  const [health, setHealth] = useState<string>("checking");
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [hasEdgeInventory, setHasEdgeInventory] = useState(false);
  const [edgeInventoryError, setEdgeInventoryError] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [recentTab, setRecentTab] = useState<"proposals" | "activity">("proposals");
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Monotonic sequence guard ensures stale responses can never overwrite newer refreshes
  const requestSeqRef = useRef(0);

  const setRange = (nextRange: ConsoleTimeRange) => {
    const next = new URLSearchParams(searchParams);
    next.set("range", nextRange);
    setSearchParams(next, { replace: true });
  };

  const loadOverview = useCallback(async () => {
    const mySeq = ++requestSeqRef.current;

    void consoleApi
      .health()
      .then((h) => {
        if (mySeq === requestSeqRef.current) setHealth(h.status);
      })
      .catch(() => {
        if (mySeq === requestSeqRef.current) setHealth("unreachable");
      });

    if (!session) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr(null);

    const envFilterArg = effectiveEnvId && effectiveEnvId !== "ALL" ? effectiveEnvId : undefined;

    try {
      const edgeRequest = consoleApi.listEdges().then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const })
      );
      const overviewRequest = consoleApi
        .getConsoleOverview({ range, environmentId: envFilterArg })
        .then(
          (value) => (isValidOverviewPayload(value) ? { ok: true as const, value } : { ok: false as const }),
          () => ({ ok: false as const })
        );

      const [pRes, eRes, edgeRes, ovRes] = await Promise.all([
        consoleApi.listProposals(undefined, envFilterArg),
        consoleApi.listEnvironments(),
        edgeRequest,
        overviewRequest,
      ]);

      if (mySeq !== requestSeqRef.current) return;

      setProposals(Array.isArray(pRes?.proposals) ? pRes.proposals : []);
      setEnvs(Array.isArray(eRes?.environments) ? eRes.environments : []);

      if (edgeRes.ok) {
        setEdgeGateways(Array.isArray(edgeRes.value?.gateways) ? edgeRes.value.gateways : []);
        setEdgeCreds(Array.isArray(edgeRes.value?.credentials) ? edgeRes.value.credentials : []);
        setHasEdgeInventory(true);
        setEdgeInventoryError(false);
      } else {
        // Keep the last known Edge inventory, never present it as freshly checked or zero
        setEdgeInventoryError(true);
      }

      if (ovRes.ok) {
        setOverviewData(ovRes.value);
        setOverviewUnavailable(false);
      } else {
        setOverviewUnavailable(true);
      }

      setLastRefreshed(new Date().toISOString());
      setHasLoaded(true);
      setErr(null);
    } catch (e: unknown) {
      if (mySeq !== requestSeqRef.current) return;
      setErr(e instanceof Error ? e.message : "Failed to load Control Plane data");
    } finally {
      if (mySeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [session, range, effectiveEnvId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const runDemoScenario = async (
    scenario: "shadow" | "live_approval" | "policy_deny" | "no_op" | "stale_version" | "lost_ack"
  ) => {
    setDemoBusy(true);
    setDemoNotice(null);
    setErr(null);
    try {
      const res = await consoleApi.triggerDemoScenario(scenario);
      setDemoNotice(`${res.summary} (Proposal ${res.proposal_id.slice(0, 8)} — ${res.status})`);
      await Promise.all([loadOverview(), onRefreshDemo(), onRefreshShell?.()]);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Demo scenario failed");
    } finally {
      setDemoBusy(false);
    }
  };

  const resetSyntheticDemoTarget = async () => {
    setDemoBusy(true);
    setDemoNotice(null);
    setErr(null);
    try {
      const res = await consoleApi.resetDemoTarget();
      setDemoNotice(
        `Reset ${res.customer_count} synthetic customers (cus_101–cus_105); cleared ${res.receipts_cleared} receipt(s). Digest: ${res.dataset_digest.slice(0, 12)}`
      );
      await Promise.all([loadOverview(), onRefreshDemo(), onRefreshShell?.()]);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Target reset failed");
    } finally {
      setDemoBusy(false);
    }
  };

  const scopedEnvs = useMemo(
    () =>
      effectiveEnvId && effectiveEnvId !== "ALL"
        ? envs.filter((e) => e.id === effectiveEnvId)
        : envs,
    [envs, effectiveEnvId]
  );

  const windowProposals = useMemo(
    () => filterProposalsByRange(proposals, range, Date.now()),
    [proposals, range]
  );

  const countStatus = (st: ProposalState) => windowProposals.filter((p) => p.status === st).length;

  // Authoritative KPIs: reconcile against server overview when available, and NEVER fabricate verified counts
  const proposalsObserved = overviewData ? overviewData.kpis.proposals_observed : windowProposals.length;
  const shadowCount = overviewData
    ? overviewData.kpis.shadow_evaluated
    : windowProposals.filter((p) => p.mode === "shadow").length;
  const awaitingApproval = overviewData ? overviewData.kpis.awaiting_approval : countStatus("PENDING_REVIEW");
  const dispatchedExecuting = overviewData
    ? overviewData.kpis.dispatched_executing
    : countStatus("APPROVED") + countStatus("APPLYING") + countStatus("UNDO_PENDING");
  const reconCount = overviewData
    ? overviewData.kpis.reconciliation_required
    : windowProposals.filter((p) => p.reconciliation_required).length;
  const operatorInterventionCount = overviewData
    ? overviewData.kpis.operator_intervention_required
    : windowProposals.filter((p) => Boolean(p.operator_intervention_required)).length;

  // Independent readback verification requires server overview evidence — never equate APPLIED with verified
  const verifiedMetric: React.ReactNode = !session
    ? "--"
    : overviewData
    ? overviewData.kpis.independently_verified
    : loading && !hasLoaded
    ? "…"
    : "—";

  const executedUnverifiedCount = overviewData ? overviewData.kpis.executed_unverified : null;

  const failuresBreakdown = overviewData
    ? overviewData.failures
    : {
        failed: countStatus("FAILED"),
        stale: countStatus("STALE"),
        policy_denied: windowProposals.filter((p) => p.status === "REJECTED" && p.terminal_reason === "policy_denied")
          .length,
        human_rejected: windowProposals.filter(
          (p) => p.status === "REJECTED" && p.terminal_reason !== "policy_denied" && p.terminal_reason !== "no_op"
        ).length,
        expired: countStatus("EXPIRED"),
        undo_blocked: countStatus("UNDO_BLOCKED"),
        total:
          countStatus("FAILED") +
          countStatus("STALE") +
          countStatus("UNDO_BLOCKED") +
          countStatus("EXPIRED") +
          windowProposals.filter((p) => p.status === "REJECTED" && p.terminal_reason !== "no_op").length,
      };

  const metricValue = (value: number): React.ReactNode =>
    !session ? "--" : hasLoaded ? value : loading ? "…" : "—";

  const activitySeries = useMemo(() => {
    if (overviewData) return overviewData.activity_series;
    if (!hasLoaded) return [];
    return buildFallbackSeries(windowProposals, range, Date.now());
  }, [overviewData, hasLoaded, windowProposals, range]);

  const attentionItems: ConsoleAttentionItem[] = overviewData?.attention_items ?? [];
  const recurringSignals = overviewData?.recurring_signals ?? [];
  const evidenceAssurance = overviewData?.evidence_assurance ?? null;
  const recentActivity = overviewData?.recent_activity ?? [];

  const envQuerySuffix = effectiveEnvId && effectiveEnvId !== "ALL" ? `&env=${encodeURIComponent(effectiveEnvId)}` : "";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Overview"
        subtitle="Agent execution activity, human approval posture, Edge heartbeats, and independent evidence assurance."
        meta={
          <>
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <span
                className={`h-2 w-2 rounded-full ${
                  health === "ok" ? "bg-[#12b76a]" : health === "checking" ? "bg-[#98a2b3]" : "bg-[#f04438]"
                }`}
                aria-hidden="true"
              />
              Health: <strong className={health === "ok" ? "text-[#067647]" : "text-[#b54708]"}>{health}</strong>
            </span>
            {lastRefreshed && (
              <span className="font-mono tabular-nums">Refreshed {lastRefreshed.slice(11, 19)}Z</span>
            )}
            {effectiveEnvId && effectiveEnvId !== "ALL" && (
              <span>
                Environment:{" "}
                <strong className="font-mono text-[#101828]">
                  {envs.find((e) => e.id === effectiveEnvId)?.name ?? effectiveEnvId.slice(0, 8)}
                </strong>
              </span>
            )}
          </>
        }
        actions={
          session ? (
            <>
              <SegmentedTabs<ConsoleTimeRange>
                ariaLabel="Overview time range"
                value={range}
                onChange={setRange}
                options={[
                  { value: "24h", label: "24h" },
                  { value: "7d", label: "7d" },
                  { value: "30d", label: "30d" },
                  { value: "all", label: "All" },
                ]}
              />
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  void loadOverview();
                  void onRefreshShell?.();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
            </>
          ) : undefined
        }
      />

      {authChecked && !session && <UnauthenticatedBanner />}

      {session && !hasLoaded && loading && (
        <div role="status" className="console-card px-4 py-3 text-[12.5px] text-[#475467]">
          Loading overview data…
        </div>
      )}

      {err && (
        <ErrorState
          title={
            hasLoaded
              ? "Refresh failed. Showing the last successfully loaded snapshot."
              : "Overview data is unavailable."
          }
          message={`${err} ${hasLoaded ? "Refresh the page to retry." : "Refresh to retry."}`}
          onRetry={() => void loadOverview()}
        />
      )}

      {session && hasLoaded && overviewUnavailable && !err && (
        <PartialFailureNotice
          message="Authoritative readback verification and Five-Truths evidence aggregate are unavailable. Do not assume readback or external checkpointing succeeded."
          onRetry={() => void loadOverview()}
        />
      )}

      {demoNotice && (
        <div
          role="status"
          className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-4 py-2.5 text-[12.5px] text-[#067647]"
        >
          {demoNotice}
        </div>
      )}

      {/* Primary Segmented KPI Strip — strictly separating Observed, Awaiting Approval, Executing, Reconciliation, and Independently Verified */}
      <StatStrip columns={5}>
        <StatCell
          label="Proposals observed"
          value={metricValue(proposalsObserved)}
          sublabel={hasLoaded ? `${shadowCount} shadow` : undefined}
          icon={<Activity className="w-4 h-4" />}
          iconBg="bg-[#eff8ff] text-[#175cd3]"
          to={`/actions?range=${range}${envQuerySuffix}`}
          testId="kpi-proposals-observed"
        />
        <StatCell
          label="Awaiting approval"
          value={metricValue(awaitingApproval)}
          sublabel="human review"
          icon={<Clock className="w-4 h-4" />}
          iconBg="bg-[#fffaeb] text-[#b54708]"
          valueTone={hasLoaded && awaitingApproval > 0 ? "text-[#b54708]" : "text-[#101828]"}
          to="/approvals"
          testId="kpi-awaiting-approval"
        />
        <StatCell
          label="Dispatched / executing"
          value={metricValue(dispatchedExecuting)}
          sublabel="in flight"
          icon={<RefreshCw className="w-4 h-4" />}
          iconBg="bg-[#eef4ff] text-[#1d4ed8]"
          to={`/actions?status=APPLYING${envQuerySuffix}`}
          testId="kpi-dispatched-executing"
        />
        <StatCell
          label="Reconciliation required"
          value={metricValue(reconCount)}
          sublabel={
            hasLoaded && operatorInterventionCount > 0
              ? `${operatorInterventionCount} escalated`
              : "uncertain outcomes"
          }
          icon={<AlertTriangle className="w-4 h-4" />}
          iconBg={hasLoaded && reconCount > 0 ? "bg-[#fef3f2] text-[#d92d20]" : "bg-[#f2f4f7] text-[#475467]"}
          valueTone={hasLoaded && reconCount > 0 ? "text-[#b42318]" : "text-[#101828]"}
          to={`/actions?outcome=reconciliation_required${envQuerySuffix}`}
          testId="kpi-reconciliation-required"
        />
        <StatCell
          label="Independently verified"
          value={verifiedMetric}
          sublabel={
            executedUnverifiedCount && executedUnverifiedCount > 0
              ? `${executedUnverifiedCount} receipt unverified`
              : "readback confirmed"
          }
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg="bg-[#ecfdf3] text-[#067647]"
          valueTone={overviewData && overviewData.kpis.independently_verified > 0 ? "text-[#067647]" : "text-[#101828]"}
          to={`/actions?status=APPLIED${envQuerySuffix}`}
          testId="kpi-independently-verified"
        />
      </StatStrip>

      {/* Explicit failures & denials breakdown bar */}
      {session && hasLoaded && (
        <div className="console-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="font-medium text-[#475467]">
            Non-applied &amp; failure breakdown ({range}):
          </span>
          <div className="flex flex-wrap items-center gap-2 tabular-nums">
            <Link
              to={`/actions?outcome=policy_denied${envQuerySuffix}`}
              className="rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2 py-0.5 text-[#344054] hover:border-[#d0d5dd]"
            >
              Policy denied: <strong>{failuresBreakdown.policy_denied}</strong>
            </Link>
            <Link
              to={`/actions?status=STALE${envQuerySuffix}`}
              className="rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2 py-0.5 text-[#344054] hover:border-[#d0d5dd]"
            >
              Stale: <strong>{failuresBreakdown.stale}</strong>
            </Link>
            <Link
              to={`/actions?status=FAILED${envQuerySuffix}`}
              className="rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2 py-0.5 text-[#344054] hover:border-[#d0d5dd]"
            >
              Failed: <strong>{failuresBreakdown.failed}</strong>
            </Link>
            <Link
              to={`/actions?status=UNDO_BLOCKED${envQuerySuffix}`}
              className="rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2 py-0.5 text-[#344054] hover:border-[#d0d5dd]"
            >
              Undo blocked: <strong>{failuresBreakdown.undo_blocked}</strong>
            </Link>
            <Link
              to={`/actions?status=EXPIRED${envQuerySuffix}`}
              className="rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2 py-0.5 text-[#344054] hover:border-[#d0d5dd]"
            >
              Expired: <strong>{failuresBreakdown.expired}</strong>
            </Link>
          </div>
        </div>
      )}

      {/* Main 2-column command grid: Execution activity chart (left) + Needs attention panel (right) */}
      {session && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8">
            <ActivityChart
              series={activitySeries}
              range={range}
              loading={loading && !hasLoaded}
              unavailable={Boolean(err && !hasLoaded)}
              onSelectCategory={(cat) => {
                if (cat === "failed") navigate(`/actions?outcome=failed_or_denied${envQuerySuffix}`);
                else if (cat === "verified") navigate(`/actions?status=APPLIED${envQuerySuffix}`);
                else navigate(`/actions?range=${range}${envQuerySuffix}`);
              }}
            />
          </div>

          <section aria-label="Needs attention" className="lg:col-span-4 console-card p-4 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold text-[#101828]">Needs attention</h2>
                <p className="text-[12px] text-[#667085] mt-0.5">
                  Prioritized deterministic risks &amp; escalations
                </p>
              </div>
              <Link to="/alerts" className="text-[12px] font-medium text-[#1d4ed8] hover:underline shrink-0">
                All signals
              </Link>
            </div>

            {!hasLoaded && loading ? (
              <div role="status" className="py-8 text-center text-[12px] text-[#667085]">
                Evaluating operational risks…
              </div>
            ) : overviewUnavailable ? (
              <div role="status" className="rounded-lg border border-[#fedf89] bg-[#fffaeb] p-3 text-[12px] text-[#b54708]">
                Attention queue is temporarily unavailable. Check Approvals and Systems directly.
              </div>
            ) : attentionItems.length === 0 ? (
              <div className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-4 text-center space-y-1">
                <CheckCircle2 className="w-5 h-5 text-[#067647] mx-auto" aria-hidden="true" />
                <div className="text-[12.5px] font-medium text-[#101828]">No urgent risks detected</div>
                <p className="text-[11.5px] text-[#667085]">
                  No unresolved reconciliation tasks, stale Edges, or broken audit chains.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#f2f4f7] -mx-1">
                {attentionItems.slice(0, 5).map((item) => (
                  <li key={item.id}>
                    <Link
                      to={item.link_to}
                      className="flex items-start justify-between gap-2.5 rounded-lg px-2 py-2 hover:bg-[#f9fafb]"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#101828] truncate flex items-center gap-1.5">
                          {item.severity === "critical" ? (
                            <ShieldAlert className="w-3.5 h-3.5 text-[#d92d20] shrink-0" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-[#dc6803] shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate">{item.title}</span>
                        </div>
                        <div className="text-[11.5px] text-[#667085] truncate mt-0.5">{item.detail}</div>
                      </div>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium shrink-0 ${
                          item.severity === "critical"
                            ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                            : "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                        }`}
                      >
                        {item.severity === "critical" ? "Critical" : "Warning"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            <div className="pt-2 border-t border-[#f2f4f7] flex items-center justify-between text-[11.5px] text-[#667085]">
              <span>{attentionItems.length} active signal(s)</span>
              <Link to="/incidents" className="font-medium text-[#475467] hover:text-[#101828]">
                Recovery queue
              </Link>
            </div>
          </section>
        </div>
      )}

      {/* Three-column Operational Health, Evidence Assurance & Recurring Control Signals */}
      {session && hasLoaded && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* 1. Protected Environments & Edge Posture */}
          <section aria-label="Protected environments and Edge posture" className="console-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#101828]">Protected Environments &amp; Edge Posture</h2>
              <Link to="/systems" className="text-[12px] font-medium text-[#1d4ed8] hover:underline shrink-0">
                Manage systems
              </Link>
            </div>

            {edgeInventoryError && (
              <PartialFailureNotice
                message={
                  hasEdgeInventory
                    ? "Edge inventory refresh failed. Showing the last successfully loaded Edge snapshot. Refresh to retry."
                    : "Edge inventory is unavailable. Edge health is unknown until it can be loaded. Refresh to retry."
                }
              />
            )}

            {scopedEnvs.length === 0 ? (
              <div className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-3.5 text-[12px] text-[#475467] space-y-1.5">
                <p>
                  No protected environments are configured for this organization yet. Create a shadow-only environment in
                  Systems to begin safely.
                </p>
                <Link to="/systems" className="inline-block font-medium text-[#1d4ed8] hover:underline">
                  Open Systems
                </Link>
              </div>
            ) : (
              <div className="space-y-2.5">
                {scopedEnvs.map((env) => {
                  const envEdges = edgeGateways.filter((gateway) => gateway.environment_id === env.id);
                  const healthyCount = envEdges.filter((gw) => {
                    const cred = edgeCreds.find((c) => c.edge_id === gw.id);
                    return assessEdgeConnection({
                      gateway: gw,
                      credential: cred,
                      activePolicyVersion: env.active_policy_version,
                    }).healthy;
                  }).length;

                  return (
                    <div key={env.id} className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb]/60 p-3 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <Link
                          to={`/systems?environment=${encodeURIComponent(env.id)}`}
                          className="font-mono text-[12.5px] font-semibold text-[#101828] hover:text-[#1d4ed8] hover:underline"
                        >
                          {env.name}
                        </Link>
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10.5px] font-medium ${
                              env.write_enabled
                                ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                                : "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]"
                            }`}
                          >
                            {env.write_enabled ? "WRITE-ENABLED" : "SHADOW-ONLY (ZERO WRITES)"}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10.5px] font-medium ${
                              env.kill_switch_state
                                ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                                : "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                            }`}
                          >
                            {env.kill_switch_state ? "KILL SWITCH ACTIVE" : "Stop inactive"}
                          </span>
                        </div>
                      </div>
                      <div className="text-[12px] text-[#475467] tabular-nums">
                        Policy v{env.active_policy_version ?? "--"} ·{" "}
                        {hasEdgeInventory ? (
                          <>Recent-heartbeat Edges: {healthyCount} / {envEdges.length} registered</>
                        ) : (
                          "Edge inventory unavailable"
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. Evidence Assurance (Three cryptographic/external dimensions, never collapsed) */}
          <section aria-label="Evidence assurance summary" className="console-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#101828] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#1d4ed8]" aria-hidden="true" />
                Evidence assurance
              </h2>
              <Link to="/evidence" className="text-[12px] font-medium text-[#1d4ed8] hover:underline shrink-0">
                Verify offline
              </Link>
            </div>

            {!evidenceAssurance ? (
              <div role="status" className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-3.5 text-[12px] text-[#667085]">
                Server-verified evidence assurance summary is unavailable. Inspect proposals directly in Evidence &amp;
                Verification.
              </div>
            ) : evidenceAssurance.evaluated_proposals === 0 ? (
              <div className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-3.5 text-[12px] text-[#667085]">
                No proposals in this window to verify yet. Once proposals are recorded, event-chain, checkpoint archive,
                and witness states appear independently here.
              </div>
            ) : (
              <div className="divide-y divide-[#eaecf0] rounded-lg border border-[#e4e7ec] text-[12px]">
                <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-[#101828]">Event chain</div>
                    <div className="text-[11px] text-[#667085] tabular-nums">
                      {evidenceAssurance.event_chain.v2_valid} v2 valid · {evidenceAssurance.event_chain.v1_legacy_valid}{" "}
                      legacy
                    </div>
                  </div>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      evidenceAssurance.event_chain.invalid > 0
                        ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                        : evidenceAssurance.event_chain.v2_valid > 0
                        ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                        : "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]"
                    }`}
                  >
                    {evidenceAssurance.event_chain.invalid > 0
                      ? `${evidenceAssurance.event_chain.invalid} invalid`
                      : evidenceAssurance.event_chain.v2_valid > 0
                      ? "Verified"
                      : "Unobserved"}
                  </span>
                </div>

                <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-[#101828]">External checkpoint / archive</div>
                    <div className="text-[11px] text-[#667085] tabular-nums">
                      {evidenceAssurance.external_checkpoint.anchored} anchored ·{" "}
                      {evidenceAssurance.external_checkpoint.pending + evidenceAssurance.external_checkpoint.not_submitted}{" "}
                      pending/local
                    </div>
                  </div>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      evidenceAssurance.external_checkpoint.failed > 0
                        ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                        : evidenceAssurance.external_checkpoint.anchored === evidenceAssurance.evaluated_proposals
                        ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                        : "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                    }`}
                  >
                    {evidenceAssurance.external_checkpoint.failed > 0
                      ? `${evidenceAssurance.external_checkpoint.failed} failed`
                      : evidenceAssurance.external_checkpoint.anchored === evidenceAssurance.evaluated_proposals
                      ? "Anchored"
                      : "Pending / Local"}
                  </span>
                </div>

                <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-[#101828]">Independent witness</div>
                    <div className="text-[11px] text-[#667085] tabular-nums">
                      {evidenceAssurance.witness_freshness.consistent_independent} external ·{" "}
                      {evidenceAssurance.witness_freshness.pending_or_unavailable} pending
                    </div>
                  </div>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      evidenceAssurance.witness_freshness.fork_or_rollback > 0
                        ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                        : evidenceAssurance.witness_freshness.consistent_independent ===
                          evidenceAssurance.evaluated_proposals
                        ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                        : "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]"
                    }`}
                  >
                    {evidenceAssurance.witness_freshness.fork_or_rollback > 0
                      ? "Fork / Rollback"
                      : evidenceAssurance.witness_freshness.consistent_independent ===
                        evidenceAssurance.evaluated_proposals
                      ? "Current"
                      : "Unwitnessed / Local"}
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* 3. Recurring Control Signals */}
          <section aria-label="Recurring control signals" className="console-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#101828]">Recurring control signals</h2>
              <Link to="/activity" className="text-[12px] font-medium text-[#1d4ed8] hover:underline shrink-0">
                Audit log
              </Link>
            </div>

            {recurringSignals.length === 0 ? (
              <div className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-3.5 text-[12px] text-[#667085]">
                No repeated policy denials, reconciliation loops, or Edge drift signals recorded in this window.
              </div>
            ) : (
              <ul className="divide-y divide-[#f2f4f7]">
                {recurringSignals.map((sig) => (
                  <li key={sig.id}>
                    <Link
                      to={sig.link_to}
                      className="flex items-start justify-between gap-3 py-2 hover:bg-[#f9fafb] rounded px-1.5 -mx-1.5"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#101828] truncate">{sig.label}</div>
                        <div className="text-[11.5px] text-[#667085] line-clamp-2">{sig.detail}</div>
                      </div>
                      <span className="font-mono text-[13px] font-semibold text-[#101828] tabular-nums shrink-0">
                        {sig.count}×
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* Interactive Synthetic Demo Runner (strictly local demo mode only) */}
      {session && demoStatus?.enabled && canTriggerDemo(session) && (
        <section className="rounded-xl border border-[#fedf89] bg-[#fffaeb]/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[13.5px] font-semibold text-[#101828] flex items-center gap-1.5">
                <Play className="w-4 h-4 text-[#b54708]" />
                Interactive Synthetic Demo Runner (Disposable Local Target)
              </h2>
              <p className="text-[12px] text-[#475467]">
                Triggers real scoped agent HTTP proposals through the local synthetic Edge Gateway against disposable
                local SQLite customer rows. Separate from shadow-only customer pilots.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("shadow")}
                className="rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
              >
                Send shadow proposal
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("live_approval")}
                className="rounded-lg bg-[#067647] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#05603a] disabled:opacity-50"
              >
                Send synthetic review proposal
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("stale_version")}
                className="rounded-lg border border-[#fedf89] bg-white px-3 py-1.5 text-[12px] font-medium text-[#b54708] hover:bg-[#fffaeb] disabled:opacity-50"
              >
                Prepare stale version
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("lost_ack")}
                className="rounded-lg border border-[#fedf89] bg-white px-3 py-1.5 text-[12px] font-medium text-[#b54708] hover:bg-[#fffaeb] disabled:opacity-50"
              >
                Prepare lost acknowledgement
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("policy_deny")}
                className="rounded-lg border border-[#fecdca] bg-white px-3 py-1.5 text-[12px] font-medium text-[#b42318] hover:bg-[#fef3f2] disabled:opacity-50"
              >
                Trigger policy deny
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("no_op")}
                className="rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
              >
                Send no-op proposal
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void resetSyntheticDemoTarget()}
                className="rounded-lg border border-[#fedf89] bg-[#fef0c7]/60 px-3 py-1.5 text-[12px] font-medium text-[#b54708] hover:bg-[#fef0c7] disabled:opacity-50"
              >
                Reset synthetic target
              </button>
            </div>
          </div>
          {demoStatus.target_customers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[12px] font-mono text-[#101828]">
              <span className="text-[#475467] font-sans font-medium">Disposable target rows:</span>
              {demoStatus.target_customers.map((c) => (
                <span key={c.customer_id} className="rounded-md bg-white border border-[#fedf89] px-2 py-0.5">
                  {c.customer_id}={c.support_tier} (v{c.version})
                </span>
              ))}
              {demoStatus.dataset_digest && (
                <span className="text-[11px] text-[#667085]">sha256:{demoStatus.dataset_digest.slice(0, 12)}</span>
              )}
            </div>
          )}
        </section>
      )}

      {/* Recent Proposals & Recent Audit Activity table */}
      {session && (
        <DataTableCard
          title="Recent Agent Proposals & Activity"
          subtitle="Click any proposal or event to inspect its policy decision, redacted diff, readback, and evidence."
          toolbar={
            <div className="flex items-center gap-2">
              <SegmentedTabs<"proposals" | "activity">
                ariaLabel="Recent feed view"
                value={recentTab}
                onChange={setRecentTab}
                options={[
                  { value: "proposals", label: "Proposals", count: proposals.length },
                  { value: "activity", label: "Audit activity", count: recentActivity.length },
                ]}
              />
              <Link to="/actions" className="text-[12px] font-medium text-[#1d4ed8] hover:underline px-1">
                Open full ledger
              </Link>
            </div>
          }
        >
          {recentTab === "proposals" ? (
            !hasLoaded ? (
              <div
                role={loading ? "status" : "alert"}
                className="p-5 text-[12.5px] text-[#475467]"
              >
                {loading
                  ? "Loading recent agent proposals…"
                  : "Proposal activity could not be loaded. Refresh to retry."}
              </div>
            ) : proposals.length === 0 ? (
              <div className="p-5 text-[12.5px] text-[#475467]">
                No proposals received yet. Follow the setup checklist below to enroll your Edge, register an agent, and
                submit your first shadow proposal.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px]">
                  <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
                    <tr>
                      <th className="px-4 py-2.5">Action</th>
                      <th className="px-4 py-2.5">Environment</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Rationale</th>
                      <th className="px-4 py-2.5 text-right">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f2f4f7]">
                    {proposals.slice(0, 8).map((p) => (
                      <tr key={p.id} className="hover:bg-[#f9fafb]">
                        <td className="px-4 py-2.5">
                          <Link
                            to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                            className="font-mono font-medium text-[#101828] hover:text-[#1d4ed8] hover:underline"
                          >
                            {p.action_name}
                          </Link>
                          <div className="font-mono text-[11px] text-[#667085]">
                            {p.id.slice(0, 12)} · {p.mode}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[12px] text-[#475467]">
                          {envs.find((e) => e.id === p.environment_id)?.name ?? p.environment_id.slice(0, 8)}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                        </td>
                        <td className="px-4 py-2.5 text-[#475467] max-w-xs truncate">
                          {p.reason || "No requester rationale"}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Link
                            to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                            className="text-[12px] font-medium text-[#1d4ed8] hover:underline"
                          >
                            Inspect
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : recentActivity.length === 0 ? (
            <div className="p-5 text-[12.5px] text-[#475467]">
              No audit events recorded in this time window.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12.5px]">
                <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
                  <tr>
                    <th className="px-4 py-2.5">Event</th>
                    <th className="px-4 py-2.5">Actor</th>
                    <th className="px-4 py-2.5">Resource</th>
                    <th className="px-4 py-2.5">Timestamp (UTC)</th>
                    <th className="px-4 py-2.5 text-right">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f2f4f7]">
                  {recentActivity.slice(0, 10).map((ev) => (
                    <tr key={`${ev.id}:${ev.sequence}`} className="hover:bg-[#f9fafb]">
                      <td className="px-4 py-2.5 font-medium text-[#101828]">{ev.label}</td>
                      <td className="px-4 py-2.5 font-mono text-[12px] text-[#475467]">
                        {ev.actor_id.slice(0, 14)} ({ev.actor_role})
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[12px] text-[#475467]">
                        {ev.aggregate_id.slice(0, 12)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11.5px] text-[#667085] tabular-nums">
                        {ev.occurred_at.replace("T", " ").slice(0, 19)}Z
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {ev.link_to ? (
                          <Link to={ev.link_to} className="text-[12px] font-medium text-[#1d4ed8] hover:underline">
                            Inspect
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DataTableCard>
      )}

      {/* First-customer shadow activation checklist & deployment boundary */}
      {session && <ActivationChecklist session={session} />}

      {session && <DeploymentBoundaryBanner isDemo={Boolean(demoStatus?.enabled)} />}
    </div>
  );
}
