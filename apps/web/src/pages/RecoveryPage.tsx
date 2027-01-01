import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertOctagon, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type ConsoleRecoverySummaryResponse,
  type RecoveryAgentRunItem,
  type RecoveryDeadLetterItem,
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  DataTableCard,
  ErrorState,
  PageHeader,
  StatCell,
  StatStrip,
} from "../components/ui/ConsolePrimitives";
import { canManageSecurity } from "../lib/rbac";

function tonePill(state: string): string {
  const upper = state.toUpperCase();
  if (
    upper.includes("FORK") ||
    upper.includes("FROZEN") ||
    upper === "OPERATOR_REQUIRED" ||
    upper === "INCOMPATIBLE_CHECKPOINT" ||
    upper === "FAILED" ||
    upper === "PROVIDER_ERROR"
  ) {
    return "border-status-danger-border bg-status-danger-bg text-status-danger";
  }
  if (
    upper.includes("PENDING") ||
    upper.includes("UNKNOWN") ||
    upper === "RECOVERABLE" ||
    upper === "RECOVERING" ||
    upper === "DRIFT_DETECTED"
  ) {
    return "border-status-warn-border bg-status-warn-bg text-status-warn";
  }
  return "border-hairline bg-surface-subtle text-ink-secondary";
}

export function RecoveryPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [summary, setSummary] = useState<ConsoleRecoverySummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [runAction, setRunAction] = useState<{
    run: RecoveryAgentRunItem;
    resolution: "requeue_from_checkpoint" | "abort_run";
  } | null>(null);
  const [replayTarget, setReplayTarget] = useState<RecoveryDeadLetterItem | null>(null);

  const canAct = session ? canManageSecurity(session) : false;

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const envArg = activeEnvironmentId === "ALL" ? undefined : activeEnvironmentId;
      const data = await consoleApi.getConsoleRecovery(envArg);
      setSummary(data);
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load recovery summary");
    } finally {
      setLoading(false);
    }
  }, [session, activeEnvironmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return <UnauthenticatedBanner />;
  }

  const counts = summary?.counts;
  const totalOpenItems = counts
    ? counts.proposals_needing_reconciliation +
      counts.agent_runs_quarantined +
      counts.agent_runs_recovering +
      counts.checkpoints_unanchored_or_degraded +
      counts.checkpoints_fork_detected +
      counts.dead_letter_tasks +
      counts.notifications_delivery_unknown +
      counts.billing_reconciliation_issues
    : 0;

  const handleResolveRun = async (reason: string) => {
    if (!runAction) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.recoverAgentRun(runAction.run.run_id, {
        resolution: runAction.resolution,
        reason,
      });
      setMsg(
        runAction.resolution === "requeue_from_checkpoint"
          ? `Run ${runAction.run.run_id.slice(0, 8)} requeued from last committed checkpoint.`
          : `Run ${runAction.run.run_id.slice(0, 8)} aborted with audit trail.`
      );
      setRunAction(null);
      await load();
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to resolve agent run recovery");
    } finally {
      setBusy(false);
    }
  };

  const handleReplayDlq = async (reason: string) => {
    if (!replayTarget) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.replayDeadLetterOutbox(replayTarget.id, reason);
      setMsg(`Replayed non-write ${replayTarget.task_type} task for proposal ${replayTarget.proposal_id.slice(0, 8)}.`);
      setReplayTarget(null);
      await load();
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to replay dead-letter task");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Recovery"
        subtitle="Uncertain executions, quarantined agent runs, degraded evidence checkpoints, and dead-letter queues."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        }
      />

      {err && <ErrorState title="Recovery data unavailable" message={err} onRetry={() => void load()} />}

      {msg && (
        <div className="rounded-xl border border-status-ok-border bg-status-ok-bg px-4 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}

      {counts && counts.checkpoints_fork_detected > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-status-danger-border bg-status-danger-bg px-4 py-3 text-[12.5px] text-status-danger"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <span className="font-semibold">Evidence fork or conflict detected ({counts.checkpoints_fork_detected}).</span>{" "}
            Affected checkpoint submissions are frozen and require security incident investigation.
          </div>
        </div>
      )}

      <StatStrip columns={4}>
        <StatCell
          label="Uncertain proposals"
          value={counts ? String(counts.proposals_needing_reconciliation) : "—"}
          sublabel={
            counts && counts.proposals_operator_intervention > 0
              ? `${counts.proposals_operator_intervention} operator required`
              : "Target receipt verification"
          }
          valueTone={counts && counts.proposals_needing_reconciliation > 0 ? "text-status-danger" : "text-ink"}
        />
        <StatCell
          label="Quarantined runs"
          value={counts ? String(counts.agent_runs_quarantined) : "—"}
          sublabel={
            counts && counts.agent_runs_recovering > 0
              ? `${counts.agent_runs_recovering} auto-recovering`
              : "Checkpoint boundary"
          }
          valueTone={counts && counts.agent_runs_quarantined > 0 ? "text-status-danger" : "text-ink"}
        />
        <StatCell
          label="Degraded checkpoints"
          value={
            counts
              ? String(counts.checkpoints_unanchored_or_degraded + counts.checkpoints_fork_detected)
              : "—"
          }
          sublabel={
            counts && counts.checkpoints_fork_detected > 0
              ? `${counts.checkpoints_fork_detected} fork / frozen`
              : "Witness & archive"
          }
          valueTone={
            counts && counts.checkpoints_fork_detected > 0
              ? "text-status-danger"
              : counts && counts.checkpoints_unanchored_or_degraded > 0
                ? "text-status-warn"
                : "text-ink"
          }
        />
        <StatCell
          label="Dead-letter & delivery"
          value={
            counts
              ? String(
                  counts.dead_letter_tasks +
                    counts.notifications_delivery_unknown +
                    counts.billing_reconciliation_issues
                )
              : "—"
          }
          sublabel="Outbox, email & billing"
          valueTone={
            counts &&
            counts.dead_letter_tasks +
              counts.notifications_delivery_unknown +
              counts.billing_reconciliation_issues >
              0
              ? "text-status-warn"
              : "text-ink"
          }
        />
      </StatStrip>

      {!loading && summary && totalOpenItems === 0 && (
        <div className="console-card flex items-center gap-3 px-5 py-6 text-[13px] text-ink-secondary">
          <CheckCircle2 className="h-4 w-4 text-status-ok shrink-0" />
          <span>All execution leases, agent checkpoints, evidence anchors, and delivery queues are clear.</span>
        </div>
      )}

      {summary && summary.proposals.length > 0 && (
        <DataTableCard
          title="Uncertain executions"
          subtitle="Verify the target receipt before reconciling. Blind APPLY retry is disabled."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-hairline text-[11px] uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Proposal</th>
                  <th className="px-4 py-2.5 font-medium">Environment</th>
                  <th className="px-4 py-2.5 font-medium">State</th>
                  <th className="px-4 py-2.5 font-medium">Write possible</th>
                  <th className="px-4 py-2.5 font-medium">Attempts</th>
                  <th className="px-4 py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {summary.proposals.map((p) => (
                  <tr key={p.proposal_id} className="hover:bg-surface-hover/50">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-ink">{p.action_name}</div>
                      <div className="font-mono text-[11px] text-ink-muted">{p.proposal_id.slice(0, 12)}</div>
                    </td>
                    <td className="px-4 py-2.5 text-ink-secondary">{p.environment_name ?? p.environment_id}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${tonePill(
                          p.operator_intervention_required ? "OPERATOR_REQUIRED" : "RECONCILIATION_PENDING"
                        )}`}
                      >
                        {p.operator_intervention_required ? "Operator required" : "Reconciliation required"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-ink-secondary">
                      {p.target_write_possible ? "Yes (verify receipt)" : "No (shadow / pre-dispatch)"}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-ink-secondary tabular-nums">
                      {p.reconciliation_attempts}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link
                        to={p.link_to}
                        className="inline-flex items-center gap-1 rounded-md border border-hairline px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-surface-hover"
                      >
                        <AlertOctagon className="h-3.5 w-3.5" />
                        Inspect & reconcile
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataTableCard>
      )}

      {summary && summary.agent_runs.length > 0 && (
        <DataTableCard
          title="Agent-run checkpoint recovery"
          subtitle="Quarantined runs hold ambiguous step attempts and require explicit operator disposition."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-hairline text-[11px] uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Run</th>
                  <th className="px-4 py-2.5 font-medium">Recovery state</th>
                  <th className="px-4 py-2.5 font-medium">Step / Epoch</th>
                  <th className="px-4 py-2.5 font-medium">Ambiguous attempts</th>
                  <th className="px-4 py-2.5 font-medium text-right">Disposition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {summary.agent_runs.map((run) => {
                  const isQuarantined =
                    run.recovery_state === "operator_required" ||
                    run.recovery_state === "incompatible_checkpoint";
                  return (
                    <tr key={run.run_id} className="hover:bg-surface-hover/50">
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[12px] text-ink">{run.run_id.slice(0, 12)}</div>
                        <div className="text-[11px] text-ink-muted">{run.environment_name ?? run.environment_id}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${tonePill(
                            run.recovery_state
                          )}`}
                        >
                          {run.recovery_state}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-secondary tabular-nums">
                        step {run.current_step} · epoch {run.lease_epoch}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-secondary tabular-nums">
                        {run.ambiguous_attempts}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {isQuarantined && canAct ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setRunAction({ run, resolution: "requeue_from_checkpoint" })}
                              disabled={busy}
                              className="rounded-md border border-hairline px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-surface-hover"
                            >
                              Resume checkpoint
                            </button>
                            <button
                              type="button"
                              onClick={() => setRunAction({ run, resolution: "abort_run" })}
                              disabled={busy}
                              className="rounded-md border border-status-danger-border px-2.5 py-1 text-[12px] font-medium text-status-danger hover:bg-status-danger-bg"
                            >
                              Abort run
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-ink-muted">
                            {isQuarantined ? "Admin role required" : "Awaiting worker lease"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </DataTableCard>
      )}

      {summary &&
        (summary.evidence_checkpoints.length > 0 ||
          summary.dead_letters.length > 0 ||
          summary.notifications.length > 0 ||
          (summary.billing && summary.billing.reconciliation_status !== "ok")) && (
          <DataTableCard
            title="Checkpoints, dead-letter & delivery"
            subtitle="Evidence anchoring status is tracked independently of target execution outcomes."
          >
            <div className="divide-y divide-hairline text-[12.5px]">
              {summary.evidence_checkpoints.map((cp) => (
                <div key={cp.checkpoint_id} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${tonePill(cp.state)}`}
                      >
                        {cp.state}
                      </span>
                      <span className="font-mono text-[11.5px] text-ink">{cp.aggregate_id.slice(0, 12)}</span>
                    </div>
                    {cp.failure_reason && (
                      <p className="mt-1 truncate text-[11.5px] text-ink-muted">{cp.failure_reason}</p>
                    )}
                  </div>
                  <Link
                    to={cp.link_to}
                    className="shrink-0 text-[12px] font-medium text-accent-ink hover:underline"
                  >
                    View evidence
                  </Link>
                </div>
              ))}

              {summary.dead_letters.map((dl) => (
                <div key={dl.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex rounded-md border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-[11px] font-medium text-status-warn">
                        DLQ · {dl.task_type}
                      </span>
                      <span className="font-mono text-[11.5px] text-ink">{dl.proposal_id.slice(0, 12)}</span>
                    </div>
                    {dl.dead_letter_reason && (
                      <p className="mt-1 truncate text-[11.5px] text-ink-muted">{dl.dead_letter_reason}</p>
                    )}
                  </div>
                  {dl.replay_safe && canAct ? (
                    <button
                      type="button"
                      onClick={() => setReplayTarget(dl)}
                      disabled={busy}
                      className="shrink-0 rounded-md border border-hairline px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-surface-hover"
                    >
                      Replay task
                    </button>
                  ) : (
                    <span className="shrink-0 text-[11.5px] text-ink-muted">
                      {dl.replay_safe ? "Admin role required" : "Reconcile before action"}
                    </span>
                  )}
                </div>
              ))}

              {summary.notifications.map((n) => (
                <div key={n.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${tonePill(n.status)}`}
                      >
                        Notification · {n.status}
                      </span>
                      <span className="font-mono text-[11.5px] text-ink-secondary">
                        {n.attempts}/{n.max_attempts} attempts
                      </span>
                    </div>
                    {n.last_error && <p className="mt-1 truncate text-[11.5px] text-ink-muted">{n.last_error}</p>}
                  </div>
                  <span className="shrink-0 text-[11.5px] text-ink-muted">{n.kind}</span>
                </div>
              ))}

              {summary.billing && summary.billing.reconciliation_status !== "ok" && (
                <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${tonePill(
                        summary.billing.reconciliation_status
                      )}`}
                    >
                      Billing · {summary.billing.reconciliation_status}
                    </span>
                    <span className="text-[12px] text-ink-secondary">
                      Plan {summary.billing.plan_code} ({summary.billing.state})
                    </span>
                  </div>
                  <Link to="/billing" className="shrink-0 text-[12px] font-medium text-accent-ink hover:underline">
                    Open billing
                  </Link>
                </div>
              )}
            </div>
          </DataTableCard>
        )}

      <ConfirmationDialog
        open={Boolean(runAction)}
        title={
          runAction?.resolution === "requeue_from_checkpoint"
            ? "Resume agent run from last committed checkpoint?"
            : "Abort quarantined agent run?"
        }
        description={
          runAction?.resolution === "requeue_from_checkpoint"
            ? `Confirms you verified ambiguous step attempts for run ${runAction?.run.run_id.slice(0, 12)} and authorizes resuming from committed step ${runAction?.run.current_step}.`
            : `Terminally aborts quarantined run ${runAction?.run.run_id.slice(0, 12)} without re-executing pending steps.`
        }
        confirmLabel={runAction?.resolution === "requeue_from_checkpoint" ? "Resume run" : "Abort run"}
        danger={runAction?.resolution === "abort_run"}
        requireReason
        busy={busy}
        onCancel={() => setRunAction(null)}
        onConfirm={(reason) => void handleResolveRun(reason)}
      />

      <ConfirmationDialog
        open={Boolean(replayTarget)}
        title={`Replay dead-letter ${replayTarget?.task_type ?? ""} task?`}
        description={`Re-enqueues non-write task for proposal ${replayTarget?.proposal_id.slice(0, 12)} with a fresh attempt budget.`}
        confirmLabel="Replay task"
        requireReason
        busy={busy}
        onCancel={() => setReplayTarget(null)}
        onConfirm={(reason) => void handleReplayDlq(reason)}
      />
    </div>
  );
}
