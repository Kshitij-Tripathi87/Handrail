import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertOctagon, RefreshCw, Search, Undo2 } from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type DemoStatusInfo,
  type EnvironmentInfo,
  type ProposalDetailResponse,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { ExecutionInspector } from "../components/ExecutionInspector";
import { DataTableCard, ErrorState, PageHeader, SegmentedTabs } from "../components/ui/ConsolePrimitives";
import { canReconcileProposals, canReviewProposals, isReadOnlyObserver } from "../lib/rbac";

type QuickTab = "all" | "shadow" | "pending" | "reconcile" | "applied" | "failed";

export function ActionsPage({
  session,
  demoStatus,
  activeEnvironmentId = "ALL",
  onRefreshDemo,
}: {
  session: SessionInfo | null;
  demoStatus: DemoStatusInfo | null;
  activeEnvironmentId?: string;
  onRefreshDemo: () => Promise<void>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("proposal");
  const initialStatus = searchParams.get("status") || "ALL";
  const initialOutcome = searchParams.get("outcome") || "ALL";
  const initialEnv = searchParams.get("env") || activeEnvironmentId;

  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [quickTab, setQuickTab] = useState<QuickTab>(() => {
    if (initialOutcome === "reconciliation_required") return "reconcile";
    if (initialOutcome === "failed_or_denied" || initialOutcome === "policy_denied") return "failed";
    if (initialStatus === "PENDING_REVIEW") return "pending";
    if (initialStatus === "APPLIED") return "applied";
    return "all";
  });
  const [statusFilter, setStatusFilter] = useState<string>(initialStatus);
  const [modeFilter, setModeFilter] = useState<"ALL" | "shadow" | "live">("ALL");
  const [envFilter, setEnvFilter] = useState<string>(initialEnv);
  const [agentFilter, setAgentFilter] = useState<string>("ALL");
  const [outcomeFilter, setOutcomeFilter] = useState<string>(initialOutcome);
  const [queryText, setQueryText] = useState<string>("");

  const [selectedDetail, setSelectedDetail] = useState<ProposalDetailResponse | null>(null);
  const [eventsData, setEventsData] = useState<{
    events: ProposalEventRow[];
    chain_valid: { valid: boolean; brokenAt?: number };
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [undoTarget, setUndoTarget] = useState<ProposalSummary | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<ProposalSummary | null>(null);
  const [reconcileResolution, setReconcileResolution] = useState<"APPLIED" | "FAILED">("APPLIED");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!searchParams.get("env")) {
      setEnvFilter(activeEnvironmentId);
    }
  }, [activeEnvironmentId, searchParams]);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const statusArg = statusFilter === "ALL" ? undefined : (statusFilter as ProposalState);
      const [res, envRes] = await Promise.all([
        consoleApi.listProposals(statusArg),
        consoleApi.listEnvironments().catch(() => ({ environments: [] as EnvironmentInfo[] })),
      ]);
      setProposals(Array.isArray(res?.proposals) ? res.proposals : []);
      setEnvs(Array.isArray(envRes?.environments) ? envRes.environments : []);
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load proposals");
    } finally {
      setLoading(false);
    }
  }, [session, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadSelected = useCallback(
    async (id: string) => {
      if (!session) return;
      setDetailLoading(true);
      try {
        const [det, ev] = await Promise.all([
          consoleApi.getProposal(id).catch(() => null),
          consoleApi.getProposalEvents(id).catch(() => null),
        ]);
        setSelectedDetail(det);
        setEventsData(ev);
      } finally {
        setDetailLoading(false);
      }
    },
    [session]
  );

  useEffect(() => {
    if (!selectedId || !session) {
      setSelectedDetail(null);
      setEventsData(null);
      return;
    }
    void loadSelected(selectedId);
  }, [selectedId, session, loadSelected]);

  const agentIds = useMemo(
    () => Array.from(new Set(proposals.map((p) => p.agent_id))).sort(),
    [proposals]
  );

  const tabCounts = useMemo(() => {
    const base = envFilter === "ALL" ? proposals : proposals.filter((p) => p.environment_id === envFilter);
    return {
      all: base.length,
      shadow: base.filter((p) => p.mode === "shadow").length,
      pending: base.filter((p) => p.status === "PENDING_REVIEW").length,
      reconcile: base.filter((p) => p.reconciliation_required || Boolean(p.operator_intervention_required)).length,
      applied: base.filter((p) => p.status === "APPLIED").length,
      failed: base.filter(
        (p) =>
          p.status === "FAILED" ||
          p.status === "STALE" ||
          p.status === "UNDO_BLOCKED" ||
          p.status === "EXPIRED" ||
          (p.status === "REJECTED" && p.terminal_reason !== "no_op")
      ).length,
    };
  }, [proposals, envFilter]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Proposals & Executions" subtitle="Complete agent proposal and execution audit ledger." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const allowUndo = canReviewProposals(session);
  const allowReconcile = canReconcileProposals(session);
  const observerOnly = isReadOnlyObserver(session);

  const q = queryText.trim().toLowerCase();
  const filteredProposals = proposals.filter((p) => {
    if (modeFilter !== "ALL" && p.mode !== modeFilter) return false;
    if (envFilter !== "ALL" && p.environment_id !== envFilter) return false;
    if (agentFilter !== "ALL" && p.agent_id !== agentFilter) return false;

    if (quickTab === "shadow" && p.mode !== "shadow") return false;
    if (quickTab === "pending" && p.status !== "PENDING_REVIEW") return false;
    if (quickTab === "reconcile" && !p.reconciliation_required && !p.operator_intervention_required) return false;
    if (quickTab === "applied" && p.status !== "APPLIED") return false;
    if (
      quickTab === "failed" &&
      !(
        p.status === "FAILED" ||
        p.status === "STALE" ||
        p.status === "UNDO_BLOCKED" ||
        p.status === "EXPIRED" ||
        (p.status === "REJECTED" && p.terminal_reason !== "no_op")
      )
    ) {
      return false;
    }

    if (outcomeFilter === "policy_denied" && !(p.status === "REJECTED" && p.terminal_reason === "policy_denied")) {
      return false;
    }
    if (outcomeFilter === "no_op" && !(p.status === "REJECTED" && p.terminal_reason === "no_op")) {
      return false;
    }
    if (outcomeFilter === "reconciliation_required" && !p.reconciliation_required && !p.operator_intervention_required) {
      return false;
    }
    if (outcomeFilter === "operator_intervention_required" && !p.operator_intervention_required) {
      return false;
    }
    if (
      outcomeFilter === "failed_or_denied" &&
      !(
        p.status === "FAILED" ||
        p.status === "STALE" ||
        p.status === "UNDO_BLOCKED" ||
        p.status === "EXPIRED" ||
        (p.status === "REJECTED" && p.terminal_reason !== "no_op")
      )
    ) {
      return false;
    }

    if (!q) return true;
    const hay = [p.id, p.action_name, p.agent_id, p.reason, JSON.stringify(p.parameters)].join(" ").toLowerCase();
    return hay.includes(q);
  });

  const envNameById = new Map(envs.map((e) => [e.id, e.name]));

  const selectProposal = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("proposal", id);
    setSearchParams(next);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Proposals & Executions"
        subtitle="Inspect every proposed action, deterministic policy evaluation, redacted diff, target receipt, independent readback, and verifiable evidence bundle."
        meta={<span className="tabular-nums">{filteredProposals.length} of {proposals.length} shown</span>}
        actions={
          <button
            type="button"
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
            onClick={() => {
              void load();
              if (selectedId) void loadSelected(selectedId);
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh actions
          </button>
        }
      />

      {/* Quick lifecycle tabs + structured filter bar */}
      <div className="console-card p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedTabs<QuickTab>
            ariaLabel="Quick lifecycle filters"
            value={quickTab}
            onChange={(next) => {
              setQuickTab(next);
              if (next === "all") {
                setOutcomeFilter("ALL");
                setStatusFilter("ALL");
              }
            }}
            options={[
              { value: "all", label: "All", count: tabCounts.all },
              { value: "shadow", label: "Shadow", count: tabCounts.shadow },
              { value: "pending", label: "Pending review", count: tabCounts.pending },
              { value: "reconcile", label: "Reconcile", count: tabCounts.reconcile },
              { value: "applied", label: "Applied", count: tabCounts.applied },
              { value: "failed", label: "Failed & Denied", count: tabCounts.failed },
            ]}
          />

          {(statusFilter !== "ALL" ||
            modeFilter !== "ALL" ||
            outcomeFilter !== "ALL" ||
            agentFilter !== "ALL" ||
            queryText) && (
            <button
              type="button"
              onClick={() => {
                setQuickTab("all");
                setStatusFilter("ALL");
                setModeFilter("ALL");
                setOutcomeFilter("ALL");
                setAgentFilter("ALL");
                setQueryText("");
              }}
              className="text-[12px] font-medium text-[#1d4ed8] hover:underline"
            >
              Clear filters
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#98a2b3] absolute left-2.5 top-2" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search proposals"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Search by proposal ID, customer, action, agent, or rationale..."
              className="w-full rounded-lg border border-[#d0d5dd] bg-white pl-8 pr-3 py-1.5 text-[12px] text-[#101828]"
            />
          </div>
          <select
            aria-label="Filter status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#344054]"
          >
            <option value="ALL">All Statuses</option>
            <option value="PROPOSED">PROPOSED</option>
            <option value="PENDING_REVIEW">PENDING_REVIEW</option>
            <option value="APPROVED">APPROVED</option>
            <option value="APPLYING">APPLYING</option>
            <option value="APPLIED">APPLIED</option>
            <option value="STALE">STALE</option>
            <option value="FAILED">FAILED</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="UNDONE">UNDONE</option>
            <option value="UNDO_BLOCKED">UNDO_BLOCKED</option>
            <option value="REJECTED">REJECTED</option>
          </select>
          <select
            aria-label="Filter outcome"
            value={outcomeFilter}
            onChange={(e) => setOutcomeFilter(e.target.value)}
            className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#344054]"
          >
            <option value="ALL">All Outcomes</option>
            <option value="policy_denied">Policy denied</option>
            <option value="no_op">No-op</option>
            <option value="reconciliation_required">Reconciliation required</option>
            <option value="operator_intervention_required">Operator intervention</option>
            <option value="failed_or_denied">Failed / Stale / Denied</option>
          </select>
          <select
            aria-label="Filter mode"
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as "ALL" | "shadow" | "live")}
            className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#344054]"
          >
            <option value="ALL">All Modes</option>
            <option value="shadow">Shadow (No Write)</option>
            <option value="live">Live / Synthetic</option>
          </select>
          {envs.length > 1 && (
            <select
              aria-label="Filter environment"
              value={envFilter}
              onChange={(e) => setEnvFilter(e.target.value)}
              className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#344054]"
            >
              <option value="ALL">All Environments</option>
              {envs.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name}
                </option>
              ))}
            </select>
          )}
          {agentIds.length > 1 && (
            <select
              aria-label="Filter agent"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] font-mono text-[#344054]"
            >
              <option value="ALL">All Agents</option>
              {agentIds.map((aid) => (
                <option key={aid} value={aid}>
                  agent:{aid.slice(0, 10)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {loading && (
        <p role="status" className="text-[12px] text-[#667085]">
          Loading actions ledger...
        </p>
      )}
      {err && <ErrorState title="Proposals ledger unavailable." message={err} onRetry={() => void load()} />}

      <DataTableCard>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
              <tr>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Environment / Mode</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Parameters</th>
                <th className="px-4 py-2.5">Created (UTC)</th>
                <th className="px-4 py-2.5">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f2f4f7]">
              {filteredProposals.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-[#667085]">
                    {proposals.length === 0 ? (
                      <span>
                        No proposals observed yet. Register an agent and run the SDK quickstart in{" "}
                        <Link to="/agents" className="text-[#1d4ed8] underline font-medium">
                          Agents &amp; Edge
                        </Link>
                        .
                      </span>
                    ) : (
                      "No proposals match the current filter."
                    )}
                  </td>
                </tr>
              ) : (
                filteredProposals.map((p) => (
                  <tr key={p.id} className={selectedId === p.id ? "bg-[#eff4ff]/70" : "hover:bg-[#f9fafb]"}>
                    <td className="px-4 py-3">
                      <div className="font-mono font-medium text-[#101828]">{p.action_name}</div>
                      <div className="font-mono text-[11px] text-[#667085]">
                        {p.id.slice(0, 12)} · agent:{p.agent_id.slice(0, 8)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-[#344054]">
                        {envNameById.get(p.environment_id) ?? p.environment_id.slice(0, 8)}
                      </div>
                      <div className="font-mono text-[11px] text-[#667085]">
                        {p.mode} · policy v{p.policy_version}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                        {p.operator_intervention_required ? (
                          <span className="inline-flex items-center gap-1 rounded border border-[#fecdca] bg-[#fef3f2] px-1.5 py-0.5 text-[11px] font-medium text-[#b42318]">
                            <AlertOctagon className="w-3 h-3" />
                            Operator Intervention
                          </span>
                        ) : p.reconciliation_required ? (
                          <span className="inline-flex items-center rounded border border-[#c7d7fe] bg-[#eef4ff] px-1.5 py-0.5 text-[11px] font-medium text-[#1d4ed8]">
                            Reconcile Needed
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11.5px] text-[#475467] max-w-[240px] truncate">
                      {JSON.stringify(p.parameters)}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11.5px] text-[#667085] tabular-nums whitespace-nowrap">
                      {p.created_at.replace("T", " ").slice(0, 19)}Z
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <button
                          type="button"
                          onClick={() => selectProposal(p.id)}
                          className="rounded-md border border-[#d0d5dd] bg-white px-2.5 py-1 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                        >
                          Events
                        </button>
                        {allowUndo && p.mode !== "shadow" && p.status === "APPLIED" && (
                          <button
                            type="button"
                            onClick={() => setUndoTarget(p)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-1 text-[12px] font-medium text-[#b54708] hover:bg-[#fef0c7]"
                          >
                            <Undo2 className="w-3 h-3" /> Request Undo
                          </button>
                        )}
                        {allowReconcile && p.reconciliation_required && p.status === "APPLYING" && (
                          <button
                            type="button"
                            onClick={() => {
                              setReconcileResolution("APPLIED");
                              setReconcileTarget(p);
                            }}
                            className="rounded-md border border-[#c7d7fe] bg-[#eef4ff] px-2 py-1 text-[12px] font-medium text-[#1d4ed8] hover:bg-[#e0eaff]"
                          >
                            Reconcile
                          </button>
                        )}
                        {observerOnly && <span className="text-[11px] text-[#98a2b3]">Observer (read-only)</span>}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </DataTableCard>

      {selectedId && detailLoading && !selectedDetail && (
        <p role="status" className="text-[12px] text-[#667085]">
          Loading proposal trace and audit events...
        </p>
      )}

      {selectedId && selectedDetail && (
        <div className="console-card p-5">
          <ExecutionInspector
            detail={selectedDetail}
            eventsData={eventsData}
            session={session}
            onRefreshEvidence={() => void loadSelected(selectedDetail.proposal.id)}
            onRequestUndo={
              allowUndo && selectedDetail.proposal.status === "APPLIED" && selectedDetail.proposal.mode !== "shadow"
                ? () => setUndoTarget(selectedDetail.proposal)
                : undefined
            }
            onReconcile={
              allowReconcile && selectedDetail.proposal.reconciliation_required
                ? () => {
                    setReconcileResolution("APPLIED");
                    setReconcileTarget(selectedDetail.proposal);
                  }
                : undefined
            }
            onDemoDispatchApply={
              demoStatus?.enabled && selectedDetail.proposal.status === "APPROVED"
                ? async () => {
                    await consoleApi.triggerDemoScenario("dispatch_apply", selectedDetail.proposal.id);
                    await Promise.all([load(), loadSelected(selectedDetail.proposal.id), onRefreshDemo()]);
                  }
                : undefined
            }
          />
        </div>
      )}

      <ConfirmationDialog
        open={undoTarget !== null}
        title="Confirm Conditional Undo"
        description="Restores changed columns ONLY if current database values match what Handrail applied (never overwrites later operator edits)."
        confirmLabel="Queue Undo"
        danger
        busy={busy}
        error={err}
        onCancel={() => setUndoTarget(null)}
        onConfirm={async (reason) => {
          if (!undoTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.requestUndo(undoTarget.id, reason);
            const targetId = undoTarget.id;
            setUndoTarget(null);
            await Promise.all([load(), onRefreshDemo()]);
            if (selectedId === targetId) await loadSelected(targetId);
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Undo failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={reconcileTarget !== null}
        title="Resolve Reconciliation as Applied"
        description="Confirm target DB receipt verification before resolving an in-flight proposal. Never mark APPLIED unless a matching durable target receipt exists."
        confirmLabel="Mark Reconciled (APPLIED)"
        busy={busy}
        error={err}
        onCancel={() => setReconcileTarget(null)}
        onConfirm={async (attestation) => {
          if (!reconcileTarget) return;
          setBusy(true);
          setErr(null);
          try {
            const targetId = reconcileTarget.id;
            await consoleApi.reconcileProposal(targetId, reconcileResolution, attestation);
            setReconcileTarget(null);
            await Promise.all([load(), onRefreshDemo()]);
            if (selectedId === targetId) await loadSelected(targetId);
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Reconciliation failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
