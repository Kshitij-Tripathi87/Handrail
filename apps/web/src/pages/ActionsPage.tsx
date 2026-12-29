import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { RefreshCw, Search, Undo2 } from "lucide-react";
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
import { canReconcileProposals, canReviewProposals, isReadOnlyObserver } from "../lib/rbac";

export function ActionsPage({
  session,
  demoStatus,
  onRefreshDemo,
}: {
  session: SessionInfo | null;
  demoStatus: DemoStatusInfo | null;
  onRefreshDemo: () => Promise<void>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("proposal");

  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [modeFilter, setModeFilter] = useState<"ALL" | "shadow" | "live">("ALL");
  const [envFilter, setEnvFilter] = useState<string>("ALL");
  const [queryText, setQueryText] = useState<string>("");

  const [selectedDetail, setSelectedDetail] = useState<ProposalDetailResponse | null>(null);
  const [eventsData, setEventsData] = useState<{
    events: ProposalEventRow[];
    chain_valid: { valid: boolean; brokenAt?: number };
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [undoTarget, setUndoTarget] = useState<ProposalSummary | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<ProposalSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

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

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Actions &amp; Audit Ledger</h1>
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
    if (!q) return true;
    const hay = [
      p.id,
      p.action_name,
      p.agent_id,
      p.reason,
      JSON.stringify(p.parameters),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });

  const envNameById = new Map(envs.map((e) => [e.id, e.name]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Actions &amp; Audit Ledger</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Inspect every proposed action, its policy decision, redacted diff, independent readback, and downloadable
            evidence bundle.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          onClick={() => {
            void load();
            if (selectedId) void loadSelected(selectedId);
          }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh actions
        </button>
      </div>

      {/* Filter and search toolbar */}
      <div className="rounded-lg border border-[#dce3ec] bg-white p-3 flex flex-wrap items-center gap-2.5 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search proposals"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Search by proposal ID, customer, action, agent, or rationale..."
            className="w-full rounded border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
          />
        </div>
        <select
          aria-label="Filter status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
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
          aria-label="Filter mode"
          value={modeFilter}
          onChange={(e) => setModeFilter(e.target.value as "ALL" | "shadow" | "live")}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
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
            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Environments</option>
            {envs.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {loading && (
        <p role="status" className="text-xs text-slate-500">
          Loading actions ledger...
        </p>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {err}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-[#dce3ec] bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="p-3">Action</th>
              <th className="p-3">Environment / Mode</th>
              <th className="p-3">Status</th>
              <th className="p-3">Parameters</th>
              <th className="p-3">Controls</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredProposals.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-5 text-center text-slate-500">
                  {proposals.length === 0 ? (
                    <span>
                      No proposals observed yet. Register an agent and run the SDK quickstart in{" "}
                      <Link to="/agents" className="text-[#0b5cad] underline font-medium">
                        Agents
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
                <tr key={p.id} className={selectedId === p.id ? "bg-sky-50/70" : "hover:bg-slate-50"}>
                  <td className="p-3">
                    <div className="font-mono font-medium text-slate-900">{p.action_name}</div>
                    <div className="font-mono text-[11px] text-slate-500">{p.id.slice(0, 12)}</div>
                  </td>
                  <td className="p-3">
                    <div className="font-mono text-slate-800">
                      {envNameById.get(p.environment_id) ?? p.environment_id.slice(0, 8)}
                    </div>
                    <div className="uppercase font-mono text-[11px] text-slate-500">{p.mode}</div>
                  </td>
                  <td className="p-3">
                    <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    {p.reconciliation_required && (
                      <span className="ml-2 text-xs font-semibold text-indigo-700">Reconcile Needed</span>
                    )}
                  </td>
                  <td className="p-3 font-mono text-slate-600">{JSON.stringify(p.parameters)}</td>
                  <td className="p-3 flex flex-wrap gap-2 items-center">
                    <button
                      type="button"
                      onClick={() => setSearchParams({ proposal: p.id })}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Events
                    </button>
                    {allowUndo && p.mode !== "shadow" && p.status === "APPLIED" && (
                      <button
                        type="button"
                        onClick={() => setUndoTarget(p)}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-amber-800 hover:bg-amber-100"
                      >
                        <Undo2 className="w-3 h-3" /> Request Undo
                      </button>
                    )}
                    {allowReconcile && p.reconciliation_required && p.status === "APPLYING" && (
                      <button
                        type="button"
                        onClick={() => setReconcileTarget(p)}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-indigo-800 hover:bg-indigo-100"
                      >
                        Reconcile
                      </button>
                    )}
                    {observerOnly && <span className="text-slate-400">Observer (read-only)</span>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selectedId && detailLoading && !selectedDetail && (
        <p role="status" className="text-xs text-slate-500">
          Loading proposal trace and audit events...
        </p>
      )}

      {selectedId && selectedDetail && (
        <div className="rounded-lg border border-[#dce3ec] bg-white p-5">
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
                ? () => setReconcileTarget(selectedDetail.proposal)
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
        description="Confirm target DB receipt verification before resolving an in-flight proposal."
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
            await consoleApi.reconcileProposal(targetId, "APPLIED", attestation);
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
