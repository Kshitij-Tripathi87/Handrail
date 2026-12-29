import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertOctagon, Info, RefreshCw } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type DeadLetterTaskInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { DataTableCard, EmptyState, ErrorState, PageHeader } from "../components/ui/ConsolePrimitives";

export function IncidentsPage({
  session,
  activeEnvironmentId,
}: {
  session: SessionInfo | null;
  activeEnvironmentId: string;
}) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [deadLetters, setDeadLetters] = useState<DeadLetterTaskInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setErr(null);
    try {
      const [pRes, dlRes] = await Promise.all([
        consoleApi.listProposals(undefined, activeEnvironmentId === "ALL" ? undefined : activeEnvironmentId),
        consoleApi.listDeadLetterOutbox().catch(() => ({ tasks: [] as DeadLetterTaskInfo[] })),
      ]);
      const allProposals = Array.isArray(pRes?.proposals) ? pRes.proposals : [];
      setProposals(
        allProposals.filter(
          (p) =>
            p.reconciliation_required ||
            Boolean(p.operator_intervention_required) ||
            p.status === "UNDO_BLOCKED" ||
            p.status === "FAILED"
        )
      );
      const allDlq = Array.isArray(dlRes?.tasks) ? dlRes.tasks : [];
      setDeadLetters(
        activeEnvironmentId === "ALL"
          ? allDlq
          : allDlq.filter((t) => t.environment_id === activeEnvironmentId)
      );
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Recovery queue unavailable");
    } finally {
      setLoading(false);
    }
  }, [session, activeEnvironmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Incidents" subtitle="Reconciliation, operator intervention, and recovery queue." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Incidents"
        subtitle="Uncertain outcomes, operator-intervention escalations, blocked undos, and dead-letter outbox tasks requiring investigation."
        actions={
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      <div
        role="note"
        className="rounded-xl border border-[#b2ddff] bg-[#eff8ff] px-4 py-3 text-[12.5px] text-[#175cd3] flex items-start gap-2.5"
      >
        <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <strong>Recovery &amp; reconciliation queue (Slice 6 incident casework upcoming):</strong> Persistent incident
          grouping, ownership assignment, and investigation case timelines (`OPEN → INVESTIGATING → RESOLVED → CLOSED`)
          will arrive in Slice 6. Below are live persisted operations currently requiring operator review or recovery.
        </div>
      </div>

      {err && <ErrorState title="Could not load recovery items." message={err} onRetry={() => void load()} />}

      <DataTableCard
        title={`Proposals requiring reconciliation or investigation (${proposals.length})`}
        subtitle="Uncertain outcomes are never blindly retried; inspect the target receipt before resolving."
      >
        {loading ? (
          <div role="status" className="p-6 text-[13px] text-[#667085]">
            Checking proposals for reconciliation and failure states…
          </div>
        ) : proposals.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No proposals require reconciliation or incident follow-up"
              description="Any operation with a lost target acknowledgement, exhausted reconciliation attempts, failed execution, or blocked undo will appear here."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5">Proposal</th>
                  <th className="px-4 py-2.5">State</th>
                  <th className="px-4 py-2.5">Condition</th>
                  <th className="px-4 py-2.5">Updated (UTC)</th>
                  <th className="px-4 py-2.5 text-right">Investigate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f2f4f7]">
                {proposals.map((p) => (
                  <tr key={p.id} className="hover:bg-[#f9fafb]">
                    <td className="px-4 py-3">
                      <div className="font-mono font-medium text-[#101828]">{p.action_name}</div>
                      <div className="font-mono text-[11px] text-[#667085]">{p.id}</div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    </td>
                    <td className="px-4 py-3 text-[12px]">
                      {p.operator_intervention_required ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[#b42318]">
                          <AlertOctagon className="w-3.5 h-3.5" />
                          Operator intervention required
                        </span>
                      ) : p.reconciliation_required ? (
                        <span className="font-medium text-[#b54708]">Reconciliation required</span>
                      ) : p.status === "UNDO_BLOCKED" ? (
                        <span className="font-medium text-[#b42318]">Undo blocked (target drift)</span>
                      ) : (
                        <span className="text-[#475467]">Execution failed</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11.5px] text-[#667085] tabular-nums">
                      {p.updated_at.replace("T", " ").slice(0, 19)}Z
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                        className="text-[12px] font-medium text-[#1d4ed8] hover:underline"
                      >
                        Inspect &amp; reconcile
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DataTableCard>

      {deadLetters.length > 0 && (
        <DataTableCard
          title={`Dead-letter outbox tasks (${deadLetters.length})`}
          subtitle="Tasks that exhausted delivery retries; manage replays in Systems & Environments."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5">Task</th>
                  <th className="px-4 py-2.5">Proposal</th>
                  <th className="px-4 py-2.5">Attempts</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f2f4f7]">
                {deadLetters.map((dl) => (
                  <tr key={dl.id} className="hover:bg-[#f9fafb]">
                    <td className="px-4 py-2.5 font-mono text-[#101828]">{dl.task_type}</td>
                    <td className="px-4 py-2.5 font-mono text-[#475467]">{dl.proposal_id.slice(0, 14)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{dl.attempts}</td>
                    <td className="px-4 py-2.5 text-[#475467]">
                      {dl.dead_letter_reason ?? dl.last_error_code ?? "Retry budget exhausted"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link
                        to={`/systems?environment=${encodeURIComponent(dl.environment_id)}`}
                        className="text-[12px] font-medium text-[#1d4ed8] hover:underline"
                      >
                        Open Systems
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataTableCard>
      )}
    </div>
  );
}
