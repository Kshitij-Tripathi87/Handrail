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
import { cleanOperationalTitle, formatActionTitle } from "../lib/formatters";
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
      setDemoNotice(`${res.summary} (${res.proposal_id.slice(0, 8)} · ${res.status})`);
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
      setDemoNotice(`Reset ${res.customer_count} rows · cleared ${res.receipts_cleared} receipt(s)`);
      await Promise.all([loadOverview(), onRefreshDemo(), onRefreshShell?.()]);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Target reset failed");
    } finally {
      setDemoBusy(false);
    }
  };

  const scopedEnvs = useMemo(
    () => (effectiveEnvId && effectiveEnvId !== "ALL" ? envs.filter((e) => e.id === effectiveEnvId) : envs),
    [envs, effectiveEnvId]
  );

  const windowProposals = useMemo(
    () => filterProposalsByRange(proposals, range, Date.now()),
    [proposals, range]
  );

  const countStatus = (st: ProposalState) => windowProposals.filter((p) => p.status === st).length;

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
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        meta={
          <>
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  health === "ok" ? "bg-status-ok" : health === "checking" ? "bg-ink-muted" : "bg-status-danger"
                }`}
                aria-hidden="true"
              />
              <span>{health}</span>
            </span>
            {lastRefreshed && <span className="font-mono tabular-nums">{lastRefreshed.slice(11, 16)} UTC</span>}
            {effectiveEnvId && effectiveEnvId !== "ALL" && (
              <span className="font-mono text-ink">
                {envs.find((e) => e.id === effectiveEnvId)?.name ?? effectiveEnvId.slice(0, 8)}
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
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink disabled:opacity-50 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Refresh</span>
              </button>
            </>
          ) : undefined
        }
      />

      {authChecked && !session && <UnauthenticatedBanner />}

      {session && !hasLoaded && loading && (
        <div role="status" className="console-card px-4 py-3 text-[12.5px] text-ink-secondary">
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
          message={err}
          onRetry={() => void loadOverview()}
        />
      )}

      {session && hasLoaded && overviewUnavailable && !err && (
        <PartialFailureNotice
          message="Authoritative readback verification and Five-Truths evidence aggregate are unavailable."
          onRetry={() => void loadOverview()}
        />
      )}

      {demoNotice && (
        <div
          role="status"
          className="rounded-xl border border-status-ok-border bg-status-ok-bg px-4 py-2.5 text-[12.5px] text-status-ok"
        >
          {demoNotice}
        </div>
      )}

      {/* Single merged KPI strip — strict separation of Observed, Approval, Executing, Reconciliation, Verified */}
      <StatStrip columns={5}>
        <StatCell
          label="Proposals"
          value={metricValue(proposalsObserved)}
          sublabel={hasLoaded ? `${shadowCount} shadow` : undefined}
          icon={<Activity className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-status-info-bg text-status-info border border-status-info-border"
          to={`/proposals?range=${range}${envQuerySuffix}`}
          testId="kpi-proposals-observed"
        />
        <StatCell
          label="Awaiting approval"
          value={metricValue(awaitingApproval)}
          sublabel="review"
          icon={<Clock className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-status-warn-bg text-status-warn border border-status-warn-border"
          valueTone={hasLoaded && awaitingApproval > 0 ? "text-status-warn" : "text-ink"}
          to="/approvals"
          testId="kpi-awaiting-approval"
        />
        <StatCell
          label="Executing"
          value={metricValue(dispatchedExecuting)}
          sublabel="in flight"
          icon={<RefreshCw className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-accent-soft text-accent-ink border border-accent-border"
          to={`/proposals?status=APPLYING${envQuerySuffix}`}
          testId="kpi-dispatched-executing"
        />
        <StatCell
          label="Reconciliation"
          value={metricValue(reconCount)}
          sublabel={hasLoaded && operatorInterventionCount > 0 ? `${operatorInterventionCount} escalated` : "uncertain"}
          icon={<AlertTriangle className="w-4 h-4" strokeWidth={1.5} />}
          iconBg={
            hasLoaded && reconCount > 0
              ? "bg-status-danger-bg text-status-danger border border-status-danger-border"
              : "bg-surface-subtle text-ink-muted border border-hairline"
          }
          valueTone={hasLoaded && reconCount > 0 ? "text-status-danger" : "text-ink"}
          to={`/proposals?outcome=reconciliation_required${envQuerySuffix}`}
          testId="kpi-reconciliation-required"
        />
        <StatCell
          label="Verified"
          value={verifiedMetric}
          sublabel={
            executedUnverifiedCount && executedUnverifiedCount > 0
              ? `${executedUnverifiedCount} receipt unverified`
              : "readback"
          }
          icon={<CheckCircle2 className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-status-ok-bg text-status-ok border border-status-ok-border"
          valueTone={overviewData && overviewData.kpis.independently_verified > 0 ? "text-status-ok" : "text-ink"}
          to={`/proposals?status=APPLIED${envQuerySuffix}`}
          testId="kpi-independently-verified"
        />
      </StatStrip>

      {/* Non-applied failures strip — shown ONLY when failures or denials exist */}
      {session && hasLoaded && failuresBreakdown.total > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-muted tabular-nums">
          <span>Exceptions ({range}):</span>
          {failuresBreakdown.policy_denied > 0 && (
            <Link to={`/proposals?outcome=policy_denied${envQuerySuffix}`} className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-ink-secondary hover:text-ink">
              Denied <strong className="text-ink">{failuresBreakdown.policy_denied}</strong>
            </Link>
          )}
          {failuresBreakdown.stale > 0 && (
            <Link to={`/proposals?status=STALE${envQuerySuffix}`} className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-ink-secondary hover:text-ink">
              Stale <strong className="text-ink">{failuresBreakdown.stale}</strong>
            </Link>
          )}
          {failuresBreakdown.failed > 0 && (
            <Link to={`/proposals?status=FAILED${envQuerySuffix}`} className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-ink-secondary hover:text-ink">
              Failed <strong className="text-status-danger">{failuresBreakdown.failed}</strong>
            </Link>
          )}
          {failuresBreakdown.undo_blocked > 0 && (
            <Link to={`/proposals?status=UNDO_BLOCKED${envQuerySuffix}`} className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-ink-secondary hover:text-ink">
              Undo blocked <strong className="text-ink">{failuresBreakdown.undo_blocked}</strong>
            </Link>
          )}
          {failuresBreakdown.expired > 0 && (
            <Link to={`/proposals?status=EXPIRED${envQuerySuffix}`} className="rounded-md border border-hairline bg-surface px-2 py-0.5 text-ink-secondary hover:text-ink">
              Expired <strong className="text-ink">{failuresBreakdown.expired}</strong>
            </Link>
          )}
        </div>
      )}

      {/* Hero 2-column row: Activity Chart (left) + Needs Attention (right) */}
      {session && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8">
            <ActivityChart
              series={activitySeries}
              range={range}
              loading={loading && !hasLoaded}
              unavailable={Boolean(err && !hasLoaded)}
              onSelectCategory={(cat) => {
                if (cat === "failed") navigate(`/proposals?outcome=failed_or_denied${envQuerySuffix}`);
                else if (cat === "verified") navigate(`/proposals?status=APPLIED${envQuerySuffix}`);
                else navigate(`/proposals?range=${range}${envQuerySuffix}`);
              }}
            />
          </div>

          <section aria-label="Needs attention" className="lg:col-span-4 console-card p-5 flex flex-col justify-between gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-medium text-ink">Needs attention</h2>
              <Link to="/alerts" className="text-[12px] font-medium text-accent-ink hover:underline">
                Alerts
              </Link>
            </div>

            {!hasLoaded && loading ? (
              <div role="status" className="py-8 text-center text-[12px] text-ink-muted">
                Checking…
              </div>
            ) : overviewUnavailable ? (
              <div role="status" className="rounded-lg border border-status-warn-border bg-status-warn-bg p-3 text-[12px] text-status-warn">
                Attention queue unavailable
              </div>
            ) : attentionItems.length === 0 ? (
              <div className="rounded-lg border border-hairline bg-surface-subtle py-7 px-4 text-center space-y-1.5">
                <CheckCircle2 className="w-5 h-5 text-status-ok mx-auto" strokeWidth={1.5} aria-hidden="true" />
                <div className="text-[13px] font-medium text-ink">All clear</div>
              </div>
            ) : (
              <ul className="divide-y divide-hairline -mx-1">
                {attentionItems.slice(0, 4).map((item) => (
                  <li key={item.id}>
                    <Link
                      to={item.link_to}
                      className="flex items-center justify-between gap-2.5 rounded-lg px-2 py-2.5 hover:bg-surface-hover transition-colors"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        {item.severity === "critical" ? (
                          <ShieldAlert className="w-3.5 h-3.5 text-status-danger shrink-0" strokeWidth={1.5} aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-status-warn shrink-0" strokeWidth={1.5} aria-hidden="true" />
                        )}
                        <span className="text-[12.5px] font-medium text-ink truncate">
                          {cleanOperationalTitle(item.title)}
                        </span>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${
                          item.severity === "critical"
                            ? "bg-status-danger-bg text-status-danger"
                            : "bg-status-warn-bg text-status-warn"
                        }`}
                      >
                        {item.severity === "critical" ? "Critical" : "Warning"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            <div className="pt-2 border-t border-hairline flex items-center justify-between text-[11.5px] text-ink-muted tabular-nums">
              <span>{attentionItems.length} active</span>
              <Link to="/incidents" className="text-ink-secondary hover:text-ink transition-colors">
                Incidents
              </Link>
            </div>
          </section>
        </div>
      )}

      {/* Compact Posture & Evidence Row (2 columns when no recurring signals, 3 columns when active) */}
      {session && hasLoaded && (
        <div className={`grid grid-cols-1 gap-5 ${recurringSignals.length > 0 ? "lg:grid-cols-3" : "lg:grid-cols-2"}`}>
          <section aria-label="Protected environments and Edge posture" className="console-card p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-medium text-ink">Environments</h2>
              <Link to="/systems" className="text-[12px] font-medium text-accent-ink hover:underline">
                Manage
              </Link>
            </div>

            {edgeInventoryError && (
              <PartialFailureNotice
                message={
                  hasEdgeInventory
                    ? "Edge inventory refresh failed. Showing last known snapshot."
                    : "Edge inventory is unavailable."
                }
              />
            )}

            {scopedEnvs.length === 0 ? (
              <div className="rounded-lg border border-hairline bg-surface-subtle p-4 text-[12.5px] text-ink-secondary flex items-center justify-between gap-3">
                <span>No environments configured</span>
                <Link to="/systems" className="font-medium text-accent-ink hover:underline shrink-0">
                  Create
                </Link>
              </div>
            ) : (
              <div className="divide-y divide-hairline rounded-lg border border-hairline">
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
                    <div key={env.id} className="px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <Link
                          to={`/systems?environment=${encodeURIComponent(env.id)}`}
                          className="font-mono text-[13px] font-medium text-ink hover:text-accent-ink hover:underline"
                        >
                          {env.name}
                        </Link>
                        <div className="text-[11.5px] text-ink-muted tabular-nums mt-0.5">
                          Policy v{env.active_policy_version ?? "--"} ·{" "}
                          {hasEdgeInventory
                            ? `Recent-heartbeat Edges: ${healthyCount} / ${envEdges.length} registered`
                            : "Edge inventory unavailable"}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                            env.write_enabled
                              ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                              : "border-status-info-border bg-status-info-bg text-status-info"
                          }`}
                        >
                          {env.write_enabled ? "Write-enabled" : "Shadow-only"}
                        </span>
                        {env.kill_switch_state && (
                          <span className="rounded-full border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-[10.5px] font-medium text-status-danger">
                            Kill switch
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section aria-label="Evidence assurance summary" className="console-card p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-medium text-ink flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
                <span>Evidence assurance</span>
              </h2>
              <Link to="/evidence" className="text-[12px] font-medium text-accent-ink hover:underline">
                Verify
              </Link>
            </div>

            {!evidenceAssurance ? (
              <div role="status" className="rounded-lg border border-hairline bg-surface-subtle p-4 text-[12px] text-ink-muted">
                Evidence summary unavailable
              </div>
            ) : evidenceAssurance.evaluated_proposals === 0 ? (
              <div className="rounded-lg border border-hairline bg-surface-subtle p-4 text-[12px] text-ink-muted">
                No proposals evaluated in this window
              </div>
            ) : (
              <div className="divide-y divide-hairline rounded-lg border border-hairline text-[12.5px]">
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-ink-secondary">Event chain</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      evidenceAssurance.event_chain.invalid > 0
                        ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                        : evidenceAssurance.event_chain.v2_valid > 0
                        ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                        : "border-hairline bg-surface-subtle text-ink-muted"
                    }`}
                  >
                    {evidenceAssurance.event_chain.invalid > 0
                      ? `${evidenceAssurance.event_chain.invalid} invalid`
                      : evidenceAssurance.event_chain.v2_valid > 0
                      ? "Verified"
                      : "Unobserved"}
                  </span>
                </div>

                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-ink-secondary">External checkpoint</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      evidenceAssurance.external_checkpoint.failed > 0
                        ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                        : evidenceAssurance.external_checkpoint.anchored === evidenceAssurance.evaluated_proposals
                        ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                        : "border-status-warn-border bg-status-warn-bg text-status-warn"
                    }`}
                  >
                    {evidenceAssurance.external_checkpoint.failed > 0
                      ? `${evidenceAssurance.external_checkpoint.failed} failed`
                      : evidenceAssurance.external_checkpoint.anchored === evidenceAssurance.evaluated_proposals
                      ? "Anchored"
                      : "Pending / Local"}
                  </span>
                </div>

                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-ink-secondary">Independent witness</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      evidenceAssurance.witness_freshness.fork_or_rollback > 0
                        ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                        : evidenceAssurance.witness_freshness.consistent_independent ===
                          evidenceAssurance.evaluated_proposals
                        ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                        : "border-hairline bg-surface-subtle text-ink-muted"
                    }`}
                  >
                    {evidenceAssurance.witness_freshness.fork_or_rollback > 0
                      ? "Fork / Rollback"
                      : evidenceAssurance.witness_freshness.consistent_independent ===
                        evidenceAssurance.evaluated_proposals
                      ? "Current"
                      : "Local"}
                  </span>
                </div>
              </div>
            )}
          </section>

          {recurringSignals.length > 0 && (
            <section aria-label="Recurring control signals" className="console-card p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-medium text-ink">Control signals</h2>
                <Link to="/activity" className="text-[12px] font-medium text-accent-ink hover:underline">
                  Audit log
                </Link>
              </div>
              <ul className="divide-y divide-hairline">
                {recurringSignals.slice(0, 4).map((sig) => (
                  <li key={sig.id}>
                    <Link
                      to={sig.link_to}
                      className="flex items-center justify-between gap-3 py-2.5 hover:bg-surface-hover rounded-lg px-2 -mx-2 transition-colors"
                    >
                      <span className="text-[12.5px] font-medium text-ink truncate">{sig.label}</span>
                      <span className="font-mono text-[12.5px] font-semibold text-ink tabular-nums shrink-0">
                        {sig.count}×
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {/* Synthetic Demo Runner (local demo mode only) */}
      {session && demoStatus?.enabled && canTriggerDemo(session) && (
        <section className="console-card p-4 space-y-3 border-status-warn-border">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13px] font-medium text-ink flex items-center gap-2">
              <Play className="w-3.5 h-3.5 text-status-warn" strokeWidth={1.5} />
              <span>Synthetic Demo Runner</span>
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("shadow")} className="rounded-lg bg-accent px-2.5 py-1 text-[12px] font-medium text-white hover:bg-accent-hover disabled:opacity-50">
                Shadow
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("live_approval")} className="rounded-lg border border-status-ok-border bg-status-ok-bg px-2.5 py-1 text-[12px] font-medium text-status-ok disabled:opacity-50">
                Review
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("stale_version")} className="rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink disabled:opacity-50">
                Stale
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("lost_ack")} className="rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink disabled:opacity-50">
                Lost ack
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("policy_deny")} className="rounded-lg border border-status-danger-border bg-status-danger-bg px-2.5 py-1 text-[12px] font-medium text-status-danger disabled:opacity-50">
                Invalid target
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("no_op")} className="rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink disabled:opacity-50">
                No-op
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void resetSyntheticDemoTarget()} className="rounded-lg border border-status-warn-border bg-status-warn-bg px-2.5 py-1 text-[12px] font-medium text-status-warn disabled:opacity-50">
                Reset
              </button>
            </div>
          </div>
          {demoStatus.target_customers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-mono text-ink-secondary">
              {demoStatus.target_customers.map((c) => (
                <span key={c.customer_id} className="rounded bg-surface-subtle border border-hairline px-2 py-0.5">
                  {c.customer_id}={c.support_tier} (v{c.version})
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Recent Proposals Table — calm 56px Kestrel rows */}
      {session && (
        <DataTableCard
          title="Recent proposals"
          toolbar={
            <div className="flex items-center gap-3">
              <SegmentedTabs<"proposals" | "activity">
                ariaLabel="Recent feed view"
                value={recentTab}
                onChange={setRecentTab}
                options={[
                  { value: "proposals", label: "Proposals", count: proposals.length },
                  { value: "activity", label: "Audit", count: recentActivity.length },
                ]}
              />
              <Link to="/proposals" className="text-[12px] font-medium text-accent-ink hover:underline">
                View all
              </Link>
            </div>
          }
        >
          {recentTab === "proposals" ? (
            !hasLoaded ? (
              <div role={loading ? "status" : "alert"} className="p-5 text-[12.5px] text-ink-secondary">
                {loading ? "Loading recent agent proposals…" : "Proposal activity unavailable."}
              </div>
            ) : proposals.length === 0 ? (
              <div className="p-5 text-[12.5px] text-ink-muted">No proposals received yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-hairline bg-surface-subtle text-[12px] font-medium text-ink-muted">
                    <tr>
                      <th className="px-5 py-2.5">Action</th>
                      <th className="px-4 py-2.5">Environment</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Reason</th>
                      <th className="px-5 py-2.5 text-right">Inspect</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {proposals.slice(0, 6).map((p) => (
                      <tr key={p.id} className="hover:bg-surface-hover transition-colors">
                        <td className="px-5 py-3.5">
                          <Link
                            to={`/proposals?proposal=${encodeURIComponent(p.id)}`}
                            className="font-medium text-ink hover:text-accent-ink hover:underline"
                          >
                            {formatActionTitle(p.action_name)}
                          </Link>
                          <div className="font-mono text-[11.5px] text-ink-muted mt-0.5 flex items-center gap-1.5">
                            <span>{p.action_name}</span>
                            <span aria-hidden="true">·</span>
                            <span>{p.id.slice(0, 8)}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[12px] text-ink-secondary whitespace-nowrap">
                          {envs.find((e) => e.id === p.environment_id)?.name ?? p.environment_id.slice(0, 8)}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                        </td>
                        <td className="px-4 py-3.5 text-ink-secondary max-w-xs truncate">
                          {p.reason || "—"}
                        </td>
                        <td className="px-5 py-3.5 text-right whitespace-nowrap">
                          <Link
                            to={`/proposals?proposal=${encodeURIComponent(p.id)}`}
                            className="text-[12.5px] font-medium text-accent-ink hover:underline"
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
            <div className="p-5 text-[12.5px] text-ink-muted">No audit events recorded.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-hairline bg-surface-subtle text-[12px] font-medium text-ink-muted">
                  <tr>
                    <th className="px-5 py-2.5">Event</th>
                    <th className="px-4 py-2.5">Actor</th>
                    <th className="px-4 py-2.5">Time (UTC)</th>
                    <th className="px-5 py-2.5 text-right">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {recentActivity.slice(0, 8).map((ev) => (
                    <tr key={`${ev.id}:${ev.sequence}`} className="hover:bg-surface-hover transition-colors">
                      <td className="px-5 py-3 font-medium text-ink">{ev.label}</td>
                      <td className="px-4 py-3 font-mono text-[12px] text-ink-secondary">
                        {ev.actor_id.slice(0, 12)} · {ev.actor_role}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11.5px] text-ink-muted tabular-nums">
                        {ev.occurred_at.replace("T", " ").slice(0, 19)}Z
                      </td>
                      <td className="px-5 py-3 text-right">
                        {ev.link_to ? (
                          <Link to={ev.link_to} className="text-[12.5px] font-medium text-accent-ink hover:underline">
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

      {session && <ActivationChecklist session={session} />}
      {session && <DeploymentBoundaryBanner isDemo={Boolean(demoStatus?.enabled)} />}
    </div>
  );
}
