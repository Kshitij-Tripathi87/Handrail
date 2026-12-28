import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Undo2 } from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type DemoStatusInfo,
  type ProposalDetailResponse,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { ExecutionInspector } from "../ExecutionInspector";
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
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [filter, setFilter] = useState<string>("ALL");
  const [search, setSearch] = useSearchParams();
  const selectedId = search.get("proposal");
  const [selectedDetail, setSelectedDetail] = useState<ProposalDetailResponse | null>(null);
  const [eventsData, setEventsData] = useState<{
    events: ProposalEventRow[];
    chain_valid: { valid: boolean; brokenAt?: number };
  } | null>(null);
  const [undoTarget, setUndoTarget] = useState<ProposalSummary | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<ProposalSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const statusArg = filter === "ALL" ? undefined : (filter as ProposalState);
      const res = await consoleApi.listProposals(statusArg);
      setProposals(res.proposals);
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load proposals");
    }
  }, [session, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadSelected = useCallback(
    async (id: string) => {
      if (!session) return;
      const [det, ev] = await Promise.all([
        consoleApi.getProposal(id).catch(() => null),
        consoleApi.getProposalEvents(id).catch(() => null),
      ]);
      setSelectedDetail(det);
      setEventsData(ev);
    },
    [session]
  );

  useEffect(() => {
    if (!selectedId || !session) return;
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Actions &amp; Audit Ledger</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Select any proposal to inspect its 5-stage execution trace, redacted diff, readback verification, and signed
            hash chain.
          </p>
        </div>
        <button
          type="button"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs hover:bg-slate-50"
          onClick={() => {
            void load();
            if (selectedId) void loadSelected(selectedId);
          }}
        >
          Refresh actions
        </button>
        <select
          aria-label="Filter status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="ALL">All Statuses</option>
          <option value="PENDING_REVIEW">PENDING_REVIEW</option>
          <option value="APPROVED">APPROVED</option>
          <option value="APPLIED">APPLIED</option>
          <option value="STALE">STALE</option>
          <option value="UNDONE">UNDONE</option>
          <option value="UNDO_BLOCKED">UNDO_BLOCKED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
      </div>

      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="p-3">Action</th>
              <th className="p-3">Mode</th>
              <th className="p-3">Status</th>
              <th className="p-3">Parameters</th>
              <th className="p-3">Controls</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {proposals.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-4 text-center text-slate-500">
                  No proposals observed for this filter.
                </td>
              </tr>
            ) : (
              proposals.map((p) => (
                <tr key={p.id} className={selectedId === p.id ? "bg-sky-50/70" : "hover:bg-slate-50"}>
                  <td className="p-3 font-mono">{p.action_name}</td>
                  <td className="p-3 uppercase font-mono text-xs">{p.mode}</td>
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
                      onClick={() => setSearch({ proposal: p.id })}
                      className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100"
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

      {selectedId && selectedDetail && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <ExecutionInspector
            detail={selectedDetail}
            eventsData={eventsData}
            session={session}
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
            await consoleApi.reconcileProposal(reconcileTarget.id, "APPLIED", attestation);
            setReconcileTarget(null);
            await load();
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
