import React, { useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileCheck2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  XCircle,
} from "lucide-react";
import { consoleApi, ConsoleApiError, type ProposalDetailResponse, type ProposalEventRow, type SessionInfo } from "../api";
import { CopyExample } from "./CopyExample";
import { EvidenceAssurancePanel } from "./evidence/EvidenceAssurancePanel";
import { triggerJsonDownload } from "../lib/evidenceBundle";
import { canReconcileProposals, canReviewProposals, hasAnyRole, isReadOnlyObserver } from "../lib/rbac";

type StageState = "done" | "active" | "blocked" | "skipped" | "pending";

interface StageItem {
  key: string;
  label: string;
  detail: string;
  state: StageState;
}

const EVENT_LABELS: Record<string, string> = {
  "proposal.created": "Proposal submitted by agent",
  "proposal.shadow_preview_recorded": "Shadow preview and policy decision recorded (no target write)",
  "proposal.shadow_no_op_recorded": "Shadow no-op recorded (target already matches)",
  "proposal.no_op_recorded": "No-op recorded (no change required)",
  "proposal.policy_denied": "Denied by deterministic policy",
  "proposal.preview_failed": "Edge preview failed",
  "proposal.pending_review": "Queued for human reviewer approval",
  "proposal.auto_approved_non_prod": "Auto-approved by non-production policy",
  "proposal.approval_recorded": "Partial quorum approval recorded (awaiting additional reviewer)",
  "proposal.approved": "Signed human approval bound to exact diff",
  "proposal.rejected": "Rejected by human reviewer",
  "proposal.cancelled": "Cancelled before dispatch",
  "proposal.invalidated_policy_drift": "Invalidated due to policy version drift",
  "proposal.apply_queued": "Approved execution queued for Edge Gateway",
  "proposal.applied": "Committed on target and verified by independent readback",
  "proposal.stale": "Aborted as stale (target version changed after preview; 0 target receipts)",
  "proposal.reconciliation_required": "Uncertain outcome flagged — target receipt reconciliation required",
  "proposal.operator_intervention_required": "Reconciliation attempts exhausted — operator intervention required",
  "proposal.reconciled_applied": "Reconciled against target receipt ledger and verified as applied",
  "proposal.reconciled_by_operator": "Resolved by security administrator after receipt check",
  "proposal.failed": "Execution failed without verified commit",
  "proposal.undo_requested": "Conditional undo requested by human reviewer",
  "proposal.undone": "Compensating undo verified on target",
  "proposal.undo_blocked": "Undo blocked (target changed after Handrail applied)",
  "proposal.undo_failed": "Undo failed",
};

function describeEvent(ev: ProposalEventRow): string {
  return EVENT_LABELS[ev.event_type] ?? ev.event_type;
}

function buildStages(detail: ProposalDetailResponse, chainValid: boolean | null): StageItem[] {
  const { proposal, snapshot, approval, executions = [], attempts = [], compensations = [] } = detail;
  const isShadow = proposal.mode === "shadow";
  const isDenied = proposal.status === "REJECTED" && proposal.terminal_reason === "policy_denied";
  const isNoOp = proposal.status === "REJECTED" && proposal.terminal_reason === "no_op";
  const isHumanRejected = proposal.status === "REJECTED" && proposal.terminal_reason === "human_rejected";
  const latestExec = executions[executions.length - 1];
  const latestAttempt = attempts[attempts.length - 1];
  const latestComp = compensations[compensations.length - 1];

  const stage1: StageItem = {
    key: "proposed",
    label: "1. Proposed",
    detail: `Digest ${(proposal.request_digest ?? "pending").slice(0, 10)}`,
    state: "done",
  };

  let stage2State: StageState = snapshot ? "done" : "active";
  let stage2Detail = `Policy v${proposal.policy_version}`;
  if (isDenied) {
    stage2State = "blocked";
    stage2Detail = "Denied by policy";
  } else if (isNoOp) {
    stage2State = "done";
    stage2Detail = "No-op (already matches)";
  } else if (isShadow && snapshot) {
    stage2Detail = `Shadow evaluated (v${proposal.policy_version})`;
  }

  const stage2: StageItem = {
    key: "policy",
    label: "2. Policy & preview",
    detail: stage2Detail,
    state: stage2State,
  };

  let stage3State: StageState = "pending";
  let stage3Detail = "Awaiting preview";
  if (isShadow) {
    stage3State = "skipped";
    stage3Detail = "Shadow-only (no write)";
  } else if (isDenied || isNoOp) {
    stage3State = "skipped";
    stage3Detail = isDenied ? "Blocked before review" : "No change required";
  } else if (approval?.decision === "approved" && proposal.status !== "PENDING_REVIEW") {
    stage3State = "done";
    stage3Detail = `Signed by ${approval.reviewer_id.slice(0, 12)}`;
  } else if (approval?.decision === "approved" && proposal.status === "PENDING_REVIEW") {
    stage3State = "active";
    stage3Detail = "Partial quorum — awaiting additional approver";
  } else if (isHumanRejected || approval?.decision === "rejected") {
    stage3State = "blocked";
    stage3Detail = "Rejected by reviewer";
  } else if (proposal.status === "PENDING_REVIEW") {
    stage3State = "active";
    stage3Detail = "Waiting for human reviewer";
  } else if (proposal.status === "EXPIRED") {
    stage3State = "blocked";
    stage3Detail = "Approval window expired";
  }

  const stage3: StageItem = {
    key: "approval",
    label: "3. Human authorization",
    detail: stage3Detail,
    state: stage3State,
  };

  let stage4State: StageState = "pending";
  let stage4Detail = "Not dispatched";
  if (isShadow || isDenied || isNoOp || isHumanRejected) {
    stage4State = "skipped";
    stage4Detail = "Zero target writes";
  } else if (proposal.reconciliation_required) {
    stage4State = "blocked";
    stage4Detail = "Uncertain outcome; reconcile";
  } else if (proposal.status === "STALE") {
    stage4State = "blocked";
    stage4Detail = "Target drifted before apply (0 receipts)";
  } else if (proposal.status === "FAILED") {
    stage4State = "blocked";
    stage4Detail = latestExec?.error_code ?? "Execution failed";
  } else if (proposal.status === "APPLYING") {
    stage4State = "active";
    stage4Detail = "Dispatched to Edge";
  } else if (
    proposal.status === "APPLIED" ||
    proposal.status === "UNDONE" ||
    proposal.status === "UNDO_BLOCKED" ||
    proposal.status === "UNDO_PENDING"
  ) {
    stage4State = "done";
    stage4Detail = latestComp
      ? `Applied; undo ${latestComp.status.toLowerCase()}`
      : latestAttempt?.verification_status === "verified"
      ? `Verified (${latestExec?.affected_row_count ?? 1} row)`
      : `Executed (${latestExec?.affected_row_count ?? 1} row)`;
  }

  const stage4: StageItem = {
    key: "execution",
    label: "4. Edge & readback",
    detail: stage4Detail,
    state: stage4State,
  };

  const stage5: StageItem = {
    key: "evidence",
    label: "5. Evidence chain",
    detail: chainValid === true ? "Hash chain verified" : chainValid === false ? "Integrity warning" : "Inspect timeline",
    state: chainValid === true ? "done" : chainValid === false ? "blocked" : "active",
  };

  return [stage1, stage2, stage3, stage4, stage5];
}

function stageBadgeStyles(state: StageState): { container: string; icon: React.ReactNode } {
  switch (state) {
    case "done":
      return {
        container: "border-status-ok-border bg-status-ok-bg text-status-ok",
        icon: <CheckCircle2 className="w-4 h-4 text-status-ok shrink-0" strokeWidth={1.5} />,
      };
    case "active":
      return {
        container: "border-status-info-border bg-status-info-bg text-status-info",
        icon: <Clock className="w-4 h-4 text-status-info shrink-0" strokeWidth={1.5} />,
      };
    case "blocked":
      return {
        container: "border-status-danger-border bg-status-danger-bg text-status-danger",
        icon: <XCircle className="w-4 h-4 text-status-danger shrink-0" strokeWidth={1.5} />,
      };
    case "skipped":
      return {
        container: "border-hairline bg-surface-subtle text-ink-secondary",
        icon: <Lock className="w-4 h-4 text-ink-muted shrink-0" strokeWidth={1.5} />,
      };
    default:
      return {
        container: "border-hairline bg-surface text-ink-muted",
        icon: <Clock className="w-4 h-4 text-ink-muted shrink-0" strokeWidth={1.5} />,
      };
  }
}

export interface ExecutionInspectorProps {
  detail: ProposalDetailResponse;
  eventsData: { events: ProposalEventRow[]; chain_valid: { valid: boolean; brokenAt?: number } } | null;
  session: SessionInfo;
  onApprove?: () => void;
  onReject?: () => void;
  onRequestUndo?: () => void;
  onReconcile?: () => void;
  onDemoDispatchApply?: () => void;
  onRefreshEvidence?: () => void;
}

export function ExecutionInspector({
  detail,
  eventsData,
  session,
  onApprove,
  onReject,
  onRequestUndo,
  onReconcile,
  onDemoDispatchApply,
  onRefreshEvidence,
}: ExecutionInspectorProps) {
  const [showRawDiff, setShowRawDiff] = useState(false);
  const [showReceiptJson, setShowReceiptJson] = useState(false);
  const [showVerifyCli, setShowVerifyCli] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const { proposal, snapshot, approval, executions = [], attempts = [], compensations = [], environment, evidence_assurance } =
    detail;
  const chainValid = typeof eventsData?.chain_valid?.valid === "boolean" ? eventsData.chain_valid.valid : null;
  const eventList = Array.isArray(eventsData?.events) ? eventsData.events : [];
  const policyEvent = eventList.find((event) => typeof event.payload?.policy_decision === "string");
  const policyDecision =
    typeof policyEvent?.payload?.policy_decision === "string" ? policyEvent.payload.policy_decision : null;
  const stages = buildStages(detail, chainValid);

  const isObserver = isReadOnlyObserver(session);
  const allowReview = canReviewProposals(session);
  const allowReconcile = canReconcileProposals(session);
  const allowExportBundle = hasAnyRole(session, "auditor", "security_admin", "org_owner");
  const isShadow = proposal.mode === "shadow" || environment?.write_enabled === false;
  const latestExec = executions[executions.length - 1];
  const latestAttempt = attempts[attempts.length - 1];
  const latestComp = compensations[compensations.length - 1];
  const hadReconciliationEvent = eventList.some((e) => e.event_type === "proposal.reconciliation_required");
  const checkpointState = evidence_assurance?.external_checkpoint.state ?? "UNKNOWN";
  const witnessState = evidence_assurance?.witness_freshness.state ?? "UNKNOWN";

  const receiptSummary = {
    proposal_id: proposal.id,
    action: `${proposal.action_name}@${proposal.action_version}`,
    environment: environment?.name ?? proposal.environment_id,
    mode: proposal.mode,
    status: proposal.status,
    request_digest: proposal.request_digest,
    preview_digest: proposal.preview_digest,
    policy_version: proposal.policy_version,
    policy_decision: policyDecision,
    approval: approval
      ? {
          id: approval.id,
          decision: approval.decision,
          reviewer_id: approval.reviewer_id,
          exact_preview_digest: approval.exact_preview_digest ?? proposal.preview_digest,
          reason: approval.reason,
        }
      : null,
    execution: latestExec
      ? {
          receipt_id: latestExec.receipt_id,
          status: latestExec.status,
          affected_row_count: latestExec.affected_row_count,
          effect_digest: latestExec.effect_digest,
          verification_status: latestAttempt?.verification_status ?? "not_run",
        }
      : null,
    compensation: latestComp ?? null,
    audit_chain_verified: chainValid,
    audit_event_count: eventList.length,
    checkpoint_status: checkpointState,
    witness_freshness: witnessState,
  };

  const downloadEvidence = async () => {
    setDownloadBusy(true);
    setDownloadError(null);
    setDownloadNotice(null);
    try {
      const bundle = await consoleApi.getEvidenceBundle(proposal.id);
      const filename = `handrail-evidence-${proposal.id}.json`;
      triggerJsonDownload(filename, bundle);
      setDownloadNotice(
        bundle.anchor_status === "ANCHORED"
          ? `Downloaded server-built EvidenceBundleV2 (${filename}) — anchored through seq #${bundle.anchored_through_sequence}.`
          : `Downloaded server-built EvidenceBundleV2 (${filename}) — ${bundle.anchor_status} (${bundle.unanchored_tail_events} unanchored event(s)).`
      );
    } catch (e: unknown) {
      setDownloadError(
        e instanceof ConsoleApiError
          ? `[${e.code}] ${e.message}`
          : "Evidence bundle download failed. Refresh and try again."
      );
    } finally {
      setDownloadBusy(false);
    }
  };

  const outcomeBanner = (() => {
    if (isShadow) {
      return {
        tone: "border-status-info-border bg-status-info-bg text-status-info",
        title: "Shadow-only observation — zero target writes performed",
        body: snapshot
          ? `Edge previewed ${snapshot.row_count} matched row(s) with PII redacted. Policy v${proposal.policy_version}${
              policyDecision ? ` returned ${policyDecision}` : " evaluated the proposal"
            }. Customer target records were not modified.`
          : "Proposal received in shadow-only mode and queued for read-only Edge preview. No writes will be attempted.",
      };
    }
    if (proposal.operator_intervention_required) {
      return {
        tone: "border-status-danger-border bg-status-danger-bg text-status-danger",
        title: "Operator intervention required — reconciliation retry budget exhausted",
        body: "Automated Edge reconciliation exhausted its retry ceiling without confirming target state. Verify the target receipt ledger manually before resolving; Handrail will never blindly re-execute this mutation.",
      };
    }
    if (proposal.reconciliation_required) {
      return {
        tone: "border-status-info-border bg-status-info-bg text-status-info",
        title: "Uncertain outcome — target receipt reconciliation required",
        body: "An execution attempt lost acknowledgement or failed ambiguously. Handrail never blindly retries ambiguous writes; check the target receipt ledger before resolving.",
      };
    }
    if (proposal.status === "STALE") {
      return {
        tone: "border-status-warn-border bg-status-warn-bg text-status-warn",
        title: "Aborted as Stale — zero target receipts committed",
        body: "The target record version changed between preview and execution. Optimistic concurrency aborted the write cleanly; submit a fresh proposal if the change is still needed.",
      };
    }
    if (
      proposal.status === "APPLIED" &&
      hadReconciliationEvent &&
      latestExec?.receipt_id &&
      latestAttempt?.verification_status === "verified"
    ) {
      return {
        tone: "border-status-ok-border bg-status-ok-bg text-status-ok",
        title: "Reconciled and Verified — exactly one committed effect",
        body: "After an uncertain acknowledgement, Edge queried the target receipt ledger and independent readback confirmed the expected postcondition without duplicate writes.",
      };
    }
    if (proposal.status === "APPLIED" && latestAttempt?.verification_status === "verified") {
      return {
        tone: "border-status-ok-border bg-status-ok-bg text-status-ok",
        title: "Applied and verified via independent readback",
        body: `Target receipt ${latestExec?.receipt_id ?? "recorded"} confirmed ${
          latestExec?.affected_row_count ?? 1
        } affected row(s).`,
      };
    }
    if (proposal.status === "APPLIED") {
      return {
        tone: "border-status-warn-border bg-status-warn-bg text-status-warn",
        title: "Applied receipt recorded — independent readback not confirmed",
        body: "Target execution receipt was recorded, but independent postcondition readback is not confirmed as verified. Inspect the five evidence truths below.",
      };
    }
    if (proposal.status === "REJECTED" && proposal.terminal_reason === "policy_denied") {
      return {
        tone: "border-status-danger-border bg-status-danger-bg text-status-danger",
        title: "Blocked by deterministic policy — zero target writes",
        body: "Policy evaluation rejected this proposal before human review or execution.",
      };
    }
    if (proposal.status === "REJECTED" && proposal.terminal_reason === "no_op") {
      return {
        tone: "border-hairline bg-surface-subtle text-ink-secondary",
        title: "No-op — target already matches proposed values",
        body: "No mutation or dispatch was required because the target already reflects the requested state.",
      };
    }
    return null;
  })();

  const diffRows = snapshot?.redacted_diff ?? [];
  const redactedCols = diffRows[0]?.redacted_columns ?? [];

  return (
    <div className="space-y-5">
      {/* Header summary */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[16px] font-semibold text-ink break-all">
              {proposal.action_name}
              <span className="ml-1 text-[12px] font-normal text-ink-muted">v{proposal.action_version}</span>
            </h2>
            <span
              className={`inline-flex rounded-md border px-2 py-0.5 text-[11.5px] font-medium ${
                isShadow
                  ? "border-status-info-border bg-status-info-bg text-status-info"
                  : "border-status-warn-border bg-status-warn-bg text-status-warn"
              }`}
            >
              {environment?.name ?? "env"} ({isShadow ? "Shadow-only" : "Write-enabled"})
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-secondary tabular-nums">
            <span>
              Proposal: <code className="text-ink">{proposal.id}</code>
            </span>
            <span>Policy v{proposal.policy_version}</span>
            <span>Rows: {snapshot?.row_count ?? "Awaiting preview"}</span>
            {policyDecision && (
              <span className="font-medium text-ink">Policy decision: {policyDecision}</span>
            )}
            <span>Expires: {proposal.expires_at}</span>
          </div>
        </div>
      </div>

      {/* Plain-language outcome callout */}
      {outcomeBanner && (
        <div className={`rounded-xl border px-4 py-3 text-[12.5px] space-y-0.5 ${outcomeBanner.tone}`}>
          <div className="font-semibold">{outcomeBanner.title}</div>
          <p className="leading-relaxed opacity-90">{outcomeBanner.body}</p>
        </div>
      )}

      {/* 5-Stage Lifecycle Stepper */}
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5" aria-label="Execution lifecycle stages">
        {stages.map((st) => {
          const visual = stageBadgeStyles(st.state);
          return (
            <li key={st.key} className={`rounded-lg border px-3 py-2.5 text-[12px] ${visual.container}`}>
              <div className="flex items-center gap-1.5 font-medium">
                {visual.icon}
                <span>{st.label}</span>
              </div>
              <div className="mt-1 text-[11px] opacity-85 truncate" title={st.detail}>
                {st.detail}
              </div>
            </li>
          );
        })}
      </ol>

      {/* Five Independent Evidence Assurance Truths */}
      <EvidenceAssurancePanel
        truths={evidence_assurance ?? null}
        onRefresh={onRefreshEvidence}
      />

      {/* Untrusted agent rationale vs authoritative parameters */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-hairline bg-surface-subtle p-3.5 text-[12px]">
          <div className="font-medium text-ink">Authoritative typed parameters</div>
          <pre className="mt-2 code-block p-2.5 text-[11.5px]">
            {JSON.stringify(proposal.parameters, null, 2)}
          </pre>
        </div>
        <div className="rounded-xl border border-hairline bg-surface-subtle p-3.5 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">Agent rationale</span>
            <span className="rounded-md border border-hairline bg-surface px-1.5 py-0.5 text-[11px] text-ink-muted">Untrusted text</span>
          </div>
          <p className="mt-2 text-ink-secondary leading-relaxed">
            {proposal.reason || "No requester rationale provided."}
          </p>
          <div className="mt-2.5 text-[11px] text-ink-muted break-all font-mono">
            agent: {proposal.agent_id} · digest: {(proposal.request_digest ?? "").slice(0, 14)}
          </div>
        </div>
      </div>

      {/* Before / After Diff Preview */}
      {snapshot ? (
        <div className="rounded-xl border border-hairline bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-ink">
              Redacted Diff Preview ({snapshot.row_count} matched row{snapshot.row_count === 1 ? "" : "s"})
            </h3>
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-secondary">
              <span>
                Suppressed PII columns:{" "}
                <code className="rounded border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink">
                  {redactedCols.join(", ") || "none"}
                </code>
              </span>
              <button
                type="button"
                onClick={() => setShowRawDiff((v) => !v)}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-ink hover:underline"
              >
                {showRawDiff ? "Hide raw JSON" : "Show raw JSON"}
                {showRawDiff ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            </div>
          </div>

          {diffRows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-hairline">
              <table className="w-full text-left border-collapse">
                <thead className="table-head">
                  <tr>
                    <th className="table-th">Field</th>
                    <th className="table-th">Before (observed at preview)</th>
                    <th className="table-th">After (proposed change)</th>
                  </tr>
                </thead>
                <tbody>
                  {diffRows.flatMap((row, rowIdx) => {
                    const keys = Array.from(new Set([...Object.keys(row.before), ...Object.keys(row.after)]));
                    return keys.map((key) => {
                      const beforeVal = row.before[key];
                      const afterVal = row.after[key];
                      const changed = JSON.stringify(beforeVal) !== JSON.stringify(afterVal);
                      return (
                        <tr
                          key={`${rowIdx}:${key}`}
                          className={`border-b border-hairline last:border-b-0 ${changed ? "bg-status-ok-bg" : ""}`}
                        >
                          <td className="table-td font-mono text-[12px] text-ink font-medium">{key}</td>
                          <td className="table-td font-mono text-[12px] text-ink-secondary">{String(beforeVal ?? "—")}</td>
                          <td className={`table-td font-mono text-[12px] ${changed ? "text-status-ok font-semibold" : "text-ink-secondary"}`}>
                            {String(afterVal ?? "—")}
                            {changed && (
                              <span className="ml-2 rounded-md border border-status-ok-border bg-surface px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-status-ok">
                                Changed
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    });
                  })}
                </tbody>
              </table>
            </div>
          )}

          {showRawDiff && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
              <div>
                <div className="mb-1 text-[11.5px] font-medium text-ink-muted">Before (raw JSON)</div>
                <pre className="code-block">
                  {JSON.stringify(
                    diffRows.map((d) => d.before),
                    null,
                    2
                  )}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-[11.5px] font-medium text-status-ok">After (raw JSON)</div>
                <pre className="code-block border-status-ok-border">
                  {JSON.stringify(
                    diffRows.map((d) => d.after),
                    null,
                    2
                  )}
                </pre>
              </div>
            </div>
          )}

          {proposal.preview_digest && (
            <div className="text-[11.5px] text-ink-muted break-all">
              Bound preview digest: <code className="text-ink-secondary">{proposal.preview_digest}</code>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-hairline bg-surface-subtle p-3.5 text-[12.5px] text-ink-secondary">
          Waiting for Edge Gateway read-only preview snapshot. Check Edge heartbeat status in{" "}
          <Link to="/systems" className="text-accent-ink underline">
            Systems
          </Link>{" "}
          if this persists.
        </div>
      )}

      {/* Human authorization decision */}
      {approval && (
        <div
          className={`rounded-xl border p-3.5 text-[12.5px] ${
            approval.decision === "approved"
              ? "border-status-ok-border bg-status-ok-bg text-status-ok"
              : "border-status-danger-border bg-status-danger-bg text-status-danger"
          }`}
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <ShieldCheck className="w-4 h-4" strokeWidth={1.5} />
            <span>
              Human decision: {approval.decision === "approved" ? "Approved with signed binding" : "Rejected"}
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-1 text-[12px] text-ink-secondary">
            <div>
              Reviewer: <code className="text-ink">{approval.reviewer_id}</code>
            </div>
            <div>Reason: {approval.reason}</div>
          </div>
        </div>
      )}

      {/* Execution & independent readback verification */}
      {(latestExec || latestAttempt || latestComp) && (() => {
        const isPreviewOnlyAttempt = isShadow || !latestExec;
        return (
        <div className="rounded-xl border border-hairline bg-surface p-4 space-y-3 text-[12.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ink flex items-center gap-1.5">
              <FileCheck2 className="w-4 h-4 text-accent-ink" strokeWidth={1.5} />
              {isPreviewOnlyAttempt
                ? "Edge read-only preview attempts (zero writes)"
                : "Edge execution and independent readback"}
            </h3>
            {latestAttempt && (
              <span
                className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                  isPreviewOnlyAttempt
                    ? "border-status-info-border bg-status-info-bg text-status-info"
                    : latestAttempt.verification_status === "verified"
                    ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                    : latestAttempt.verification_status === "reconciliation_required"
                    ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                    : "border-status-danger-border bg-status-danger-bg text-status-danger"
                }`}
              >
                {isPreviewOnlyAttempt
                  ? "Preview read observed (no write)"
                  : `Readback: ${latestAttempt.verification_status}`}
              </span>
            )}
          </div>
          {latestExec && (
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[12px]">
              <div>
                <dt className="text-ink-muted">Target receipt ID</dt>
                <dd className="font-mono text-ink break-all">{latestExec.receipt_id ?? "none"}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Affected rows</dt>
                <dd className="font-medium text-ink tabular-nums">{latestExec.affected_row_count}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Effect digest</dt>
                <dd className="font-mono text-ink break-all">
                  {latestExec.effect_digest ? `${latestExec.effect_digest.slice(0, 18)}…` : "none"}
                </dd>
              </div>
            </dl>
          )}
          {attempts.length > 0 && (
            <div className="pt-2 border-t border-hairline">
              <div className="text-[11.5px] font-medium text-ink-secondary mb-2">
                {isPreviewOnlyAttempt ? `Preview attempts (${attempts.length})` : `Execution attempts (${attempts.length})`}
              </div>
              <div className="overflow-x-auto rounded-lg border border-hairline">
                <table className="w-full text-left border-collapse text-[12px]">
                  <thead className="table-head">
                    <tr>
                      <th className="table-th">Attempt / Epoch</th>
                      <th className="table-th">Edge</th>
                      <th className="table-th">Status</th>
                      <th className="table-th">{isPreviewOnlyAttempt ? "Check" : "Readback"}</th>
                      <th className="table-th">Started (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attempts.map((a) => (
                      <tr key={a.id} className="table-row">
                        <td className="table-td font-mono text-[11.5px] text-ink">
                          {a.lease_id.slice(0, 8)} (e{a.lease_epoch})
                        </td>
                        <td className="table-td font-mono text-[11.5px]">{a.edge_id.slice(0, 10)}</td>
                        <td className="table-td font-medium text-ink">{a.status}</td>
                        <td className="table-td font-mono text-[11.5px]">
                          {isPreviewOnlyAttempt ? "preview_observed" : a.verification_status}
                        </td>
                        <td className="table-td font-mono text-[11.5px] text-ink-muted tabular-nums">
                          {a.started_at.replace("T", " ").slice(0, 19)}Z
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {latestComp && (
            <div className="mt-2 rounded-lg border border-hairline bg-surface-subtle p-2.5 text-[12px] text-ink-secondary">
              <strong className="text-ink font-medium">Compensation ({latestComp.status}):</strong>{" "}
              {latestComp.blocked_reason
                ? latestComp.blocked_reason
                : latestComp.undo_digest
                ? `Restored changed columns; undo digest ${latestComp.undo_digest.slice(0, 16)}…`
                : "Queued for Edge Gateway verification"}
            </div>
          )}
        </div>
        );
      })()}

      {/* Action buttons */}
      {isObserver || isShadow ? (
        <div role="status" className="rounded-xl border border-status-info-border bg-status-info-bg px-3.5 py-2.5 text-[12px] text-status-info">
          Read-only observer / SHADOW mode: approval and database mutation controls are disabled. No target writes
          occur in shadow-only environments.
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {allowReview && proposal.status === "PENDING_REVIEW" && onApprove && (
            <button type="button" onClick={onApprove} className="btn-primary">
              Approve Proposal
            </button>
          )}
          {allowReview && proposal.status === "PENDING_REVIEW" && onReject && (
            <button type="button" onClick={onReject} className="btn-danger">
              Reject Proposal
            </button>
          )}
          {allowReview && proposal.status === "APPROVED" && onDemoDispatchApply && (
            <button type="button" onClick={onDemoDispatchApply} className="btn-primary">
              Dispatch approved execution via demo agent
            </button>
          )}
          {allowReview && proposal.status === "APPLIED" && onRequestUndo && (
            <button
              type="button"
              onClick={onRequestUndo}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-status-warn-border bg-status-warn-bg px-3 text-[12.5px] font-medium text-status-warn hover:opacity-90 transition-opacity"
            >
              <Undo2 className="w-3.5 h-3.5" strokeWidth={1.5} /> Request Undo
            </button>
          )}
          {allowReconcile && proposal.reconciliation_required && proposal.status === "APPLYING" && onReconcile && (
            <button
              type="button"
              onClick={onReconcile}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-status-info-border bg-status-info-bg px-3 text-[12.5px] font-medium text-status-info hover:opacity-90 transition-opacity"
            >
              <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.5} /> Reconcile
            </button>
          )}
        </div>
      )}

      {/* Audit Timeline & Portable Evidence Verification */}
      {eventsData && eventList.length > 0 && (
        <div className="rounded-xl border border-hairline bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <span className="font-semibold text-ink">Audit Timeline ({proposal.id})</span>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 text-[12px] font-medium ${
                  chainValid ? "text-status-ok" : "text-status-danger"
                }`}
              >
                {chainValid ? <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.5} />}
                Chain Integrity: {chainValid ? "Verified" : "Broken"}
              </span>
              <button
                type="button"
                disabled={downloadBusy || !allowExportBundle}
                title={
                  allowExportBundle
                    ? "Download server-built EvidenceBundleV2"
                    : "Requires auditor, security_admin, or org_owner role"
                }
                onClick={() => void downloadEvidence()}
                className="btn-primary h-7 px-2.5 text-[11.5px]"
              >
                <Download className="w-3 h-3" strokeWidth={1.5} />
                {downloadBusy ? "Downloading…" : "Download evidence"}
              </button>
              <button type="button" onClick={() => setShowVerifyCli((prev) => !prev)} className="btn-secondary h-7 px-2.5 text-[11.5px]">
                {showVerifyCli ? "Hide verify command" : "Verify offline"}
              </button>
              <button type="button" onClick={() => setShowReceiptJson((prev) => !prev)} className="btn-secondary h-7 px-2.5 text-[11.5px]">
                {showReceiptJson ? "Hide evidence receipt" : "Inspect evidence receipt"}
              </button>
            </div>
          </div>

          {downloadNotice && (
            <p role="status" className="text-[12px] text-status-ok bg-status-ok-bg border border-status-ok-border rounded-lg px-3 py-2">
              {downloadNotice}
            </p>
          )}

          {downloadError && (
            <p role="alert" className="text-[12px] text-status-danger bg-status-danger-bg border border-status-danger-border rounded-lg px-3 py-2">
              {downloadError}
            </p>
          )}

          {showVerifyCli && (
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3.5 space-y-2 text-[12px]">
              <CopyExample
                label="Offline verifier command (public keys only — no shared secret)"
                value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${proposal.id}.json --trust-store handrail-evidence-trust.json`}
                compact
              />
              <p className="text-[11.5px] text-ink-muted">
                <strong className="text-ink font-medium">Trust boundary:</strong> Supply an independently pinned{" "}
                <code>--trust-store</code> (and optional <code>--latest-tree-head</code> for freshness verification). Zero network calls or shared HMAC secrets required.
              </p>
            </div>
          )}

          {showReceiptJson && (
            <div className="space-y-1.5">
              <div className="text-[11.5px] text-ink-muted">
                Checkpoint status: <strong className="text-ink">{checkpointState}</strong> · Witness:{" "}
                <strong className="text-ink">{witnessState}</strong>.
              </div>
              <pre className="code-block max-h-64 overflow-auto text-[11.5px]">
                {JSON.stringify(receiptSummary, null, 2)}
              </pre>
            </div>
          )}

          <ol className="space-y-1.5 text-[12px]">
            {eventList.map((ev) => (
              <li
                key={ev.id}
                className="rounded-lg border border-hairline bg-surface-subtle px-3 py-2 flex flex-wrap items-baseline justify-between gap-2"
              >
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-ink">#{ev.sequence}</span>{" "}
                  <span className="font-medium text-ink">{describeEvent(ev)}</span>
                  <span className="ml-2 font-mono text-[11px] text-accent-ink">[{ev.event_type}]</span>
                  <div className="text-[11px] text-ink-muted font-mono mt-0.5 break-all">
                    actor={ev.actor_role} ({ev.actor_id}) · {ev.occurred_at}
                  </div>
                </div>
                <span className="text-[10.5px] font-mono text-ink-muted shrink-0 tabular-nums" title={ev.digest}>
                  sha256:{ev.digest.slice(0, 12)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
