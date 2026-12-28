import React, { useState } from "react";
import { canonicalizeJson } from "@handrail/contracts";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCheck2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  XCircle,
} from "lucide-react";
import type { ProposalDetailResponse, ProposalEventRow, SessionInfo } from "./api";
import { canReconcileProposals, canReviewProposals, isReadOnlyObserver } from "./lib/rbac";

type StageState = "done" | "active" | "blocked" | "skipped" | "pending";

interface StageItem {
  key: string;
  label: string;
  detail: string;
  state: StageState;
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
  } else if (approval?.decision === "approved") {
    stage3State = "done";
    stage3Detail = `Signed by ${approval.reviewer_id.slice(0, 12)}`;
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
    stage4Detail = "Target drifted before apply";
  } else if (proposal.status === "FAILED") {
    stage4State = "blocked";
    stage4Detail = latestExec?.error_code ?? "Execution failed";
  } else if (proposal.status === "APPLYING") {
    stage4State = "active";
    stage4Detail = "Dispatched to Edge";
  } else if (proposal.status === "APPLIED" || proposal.status === "UNDONE" || proposal.status === "UNDO_BLOCKED" || proposal.status === "UNDO_PENDING") {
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
        container: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
        icon: <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />,
      };
    case "active":
      return {
        container: "border-sky-300 bg-sky-50 text-sky-950",
        icon: <Clock className="w-4 h-4 text-sky-700 shrink-0" />,
      };
    case "blocked":
      return {
        container: "border-rose-300 bg-rose-50 text-rose-950",
        icon: <XCircle className="w-4 h-4 text-rose-700 shrink-0" />,
      };
    case "skipped":
      return {
        container: "border-slate-200 bg-slate-50 text-slate-600",
        icon: <Lock className="w-4 h-4 text-slate-500 shrink-0" />,
      };
    default:
      return {
        container: "border-slate-200 bg-white text-slate-500",
        icon: <Clock className="w-4 h-4 text-slate-400 shrink-0" />,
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
}: ExecutionInspectorProps) {
  const [showReceiptJson, setShowReceiptJson] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const { proposal, snapshot, approval, executions = [], attempts = [], compensations = [], environment } = detail;
  const chainValid = typeof eventsData?.chain_valid?.valid === "boolean" ? eventsData.chain_valid.valid : null;
  const eventList = Array.isArray(eventsData?.events) ? eventsData.events : [];
  const policyDecision = eventList.find((event) => typeof event.payload?.policy_decision === "string")?.payload.policy_decision;
  const stages = buildStages(detail, chainValid);

  const isObserver = isReadOnlyObserver(session);
  const allowReview = canReviewProposals(session);
  const allowReconcile = canReconcileProposals(session);
  const isShadow = proposal.mode === "shadow" || environment?.write_enabled === false;
  const latestExec = executions[executions.length - 1];
  const latestAttempt = attempts[attempts.length - 1];
  const latestComp = compensations[compensations.length - 1];

  const receiptSummary = {
    proposal_id: proposal.id,
    action: `${proposal.action_name}@${proposal.action_version}`,
    environment: environment?.name ?? proposal.environment_id,
    mode: proposal.mode,
    status: proposal.status,
    request_digest: proposal.request_digest,
    preview_digest: proposal.preview_digest,
    policy_version: proposal.policy_version,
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
          verification_status: latestAttempt?.verification_status ?? "executed",
        }
      : null,
    compensation: latestComp ?? null,
    audit_chain_verified: chainValid,
    audit_event_count: eventList.length,
  };

  const downloadEvidence = async () => {
    setDownloadError(false);
    try {
      const events = eventList.filter((event) => event.aggregate_id === proposal.id);
      if (!chainValid || events.length !== eventList.length || !events.length) {
        throw new Error("The selected proposal does not have a complete audit chain");
      }
      const contents = {
        proposal: {
          id: proposal.id, action: receiptSummary.action, environment: receiptSummary.environment,
          mode: proposal.mode, status: proposal.status, request_digest: proposal.request_digest,
          preview_digest: proposal.preview_digest, policy_version: proposal.policy_version,
        },
        approval: receiptSummary.approval,
        execution_receipts: executions,
        verification: attempts,
        events,
      };
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalizeJson(contents)));
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const bundle = { ...contents, manifest: { version: 1, proposal_id: proposal.id, sha256 } };
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `handrail-evidence-${proposal.id}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setDownloadError(true);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header summary */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900 break-all">
              {proposal.action_name}
              <span className="ml-1 text-xs font-normal text-slate-500">v{proposal.action_version}</span>
            </h2>
            <span
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                isShadow ? "bg-sky-100 text-sky-900" : "bg-amber-100 text-amber-900"
              }`}
            >
              {environment?.name ?? "env"} ({isShadow ? "Shadow-only" : "Write-enabled"})
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
            <span>
              Proposal: <code className="text-slate-800">{proposal.id}</code>
            </span>
            <span>Policy v{proposal.policy_version}</span>
            <span>Rows: {snapshot?.row_count ?? "Awaiting preview"}</span>
            {typeof policyDecision === "string" && <span>Policy decision: {policyDecision}</span>}
          </div>
        </div>
      </div>

      {/* 5-Stage Lifecycle Stepper */}
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5" aria-label="Execution lifecycle stages">
        {stages.map((st) => {
          const visual = stageBadgeStyles(st.state);
          return (
            <li key={st.key} className={`rounded-md border px-3 py-2.5 text-xs ${visual.container}`}>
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

      {/* Untrusted agent rationale vs authoritative parameters */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 text-xs">
          <div className="font-medium text-slate-800">Authoritative typed parameters</div>
          <pre className="mt-1.5 overflow-x-auto text-[11px] text-slate-800">
            {JSON.stringify(proposal.parameters, null, 2)}
          </pre>
        </div>
        <div className="rounded-md border border-slate-200 bg-white p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-slate-800">Agent rationale</span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">Untrusted text</span>
          </div>
          <p className="mt-1.5 text-slate-700 leading-relaxed">
            {proposal.reason || "No requester rationale provided."}
          </p>
          <div className="mt-2 text-[11px] text-slate-500">
            Agent principal: <code>{proposal.agent_id}</code>
          </div>
        </div>
      </div>

      {/* Before / After Diff Preview with explicit PII redaction */}
      {snapshot ? (
        <div className="rounded-md border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-900">
              Redacted Diff Preview ({snapshot.row_count} matched row{snapshot.row_count === 1 ? "" : "s"})
            </h3>
            <div className="text-xs text-slate-600">
              Suppressed PII columns:{" "}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">
                {snapshot.redacted_diff[0]?.redacted_columns.join(", ") || "none"}
              </code>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div>
              <div className="mb-1 text-[11px] font-medium text-slate-600">Before (observed at preview)</div>
              <pre className="rounded bg-slate-50 p-3 border border-slate-200 overflow-x-auto">
                {JSON.stringify(
                  snapshot.redacted_diff.map((d) => d.before),
                  null,
                  2
                )}
              </pre>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-medium text-emerald-800">After (proposed change)</div>
              <pre className="rounded bg-emerald-50 p-3 border border-emerald-200 overflow-x-auto">
                {JSON.stringify(
                  snapshot.redacted_diff.map((d) => d.after),
                  null,
                  2
                )}
              </pre>
            </div>
          </div>

          {proposal.preview_digest && (
            <div className="text-[11px] text-slate-500 break-all">
              Bound preview digest: <code>{proposal.preview_digest}</code>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
          Waiting for Edge Gateway read-only preview snapshot.
        </div>
      )}

      {/* Human authorization / shadow boundary / controls */}
      {approval && (
        <div
          className={`rounded-md border p-3.5 text-xs ${
            approval.decision === "approved"
              ? "border-emerald-200 bg-emerald-50/70 text-emerald-950"
              : "border-rose-200 bg-rose-50 text-rose-950"
          }`}
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <ShieldCheck className="w-4 h-4" />
            <span>
              Human decision: {approval.decision === "approved" ? "Approved with signed binding" : "Rejected"}
            </span>
          </div>
          <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px]">
            <div>
              Reviewer: <code>{approval.reviewer_id}</code>
            </div>
            <div>Reason: {approval.reason}</div>
          </div>
        </div>
      )}

      {/* Execution & independent readback verification */}
      {(latestExec || latestAttempt || latestComp) && (
        <div className="rounded-md border border-slate-200 bg-white p-4 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-900 flex items-center gap-1.5">
              <FileCheck2 className="w-4 h-4 text-sky-700" />
              Edge execution and independent readback
            </h3>
            {latestAttempt && (
              <span
                className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                  latestAttempt.verification_status === "verified"
                    ? "bg-emerald-100 text-emerald-900"
                    : latestAttempt.verification_status === "reconciliation_required"
                    ? "bg-amber-100 text-amber-900"
                    : "bg-rose-100 text-rose-900"
                }`}
              >
                Readback: {latestAttempt.verification_status}
              </span>
            )}
          </div>
          {latestExec && (
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px]">
              <div>
                <dt className="text-slate-500">Target receipt ID</dt>
                <dd className="font-mono text-slate-900 break-all">{latestExec.receipt_id ?? "none"}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Affected rows</dt>
                <dd className="font-medium text-slate-900 tabular-nums">{latestExec.affected_row_count}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Effect digest</dt>
                <dd className="font-mono text-slate-900 break-all">
                  {latestExec.effect_digest ? `${latestExec.effect_digest.slice(0, 18)}...` : "none"}
                </dd>
              </div>
            </dl>
          )}
          {latestComp && (
            <div className="mt-2 rounded border border-slate-200 bg-slate-50 p-2.5 text-[11px]">
              <strong>Compensation ({latestComp.status}):</strong>{" "}
              {latestComp.blocked_reason
                ? latestComp.blocked_reason
                : latestComp.undo_digest
                ? `Restored changed columns; undo digest ${latestComp.undo_digest.slice(0, 16)}...`
                : "Queued for Edge Gateway verification"}
            </div>
          )}
        </div>
      )}

      {/* Action buttons (strictly hidden for read-only observer or shadow-only proposals) */}
      {isObserver || isShadow ? (
        <div role="status" className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
          Read-only observer / SHADOW mode: approval and database mutation controls are disabled. No target writes
          occur in shadow-only environments.
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          {allowReview && proposal.status === "PENDING_REVIEW" && onApprove && (
            <button
              type="button"
              onClick={onApprove}
              className="rounded bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800"
            >
              Approve Proposal
            </button>
          )}
          {allowReview && proposal.status === "PENDING_REVIEW" && onReject && (
            <button
              type="button"
              onClick={onReject}
              className="rounded bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800"
            >
              Reject Proposal
            </button>
          )}
          {allowReview && proposal.status === "APPROVED" && onDemoDispatchApply && (
            <button
              type="button"
              onClick={onDemoDispatchApply}
              className="rounded bg-sky-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-800"
            >
              Dispatch approved execution via demo agent
            </button>
          )}
          {allowReview && proposal.status === "APPLIED" && onRequestUndo && (
            <button
              type="button"
              onClick={onRequestUndo}
              className="inline-flex items-center gap-1.5 rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              <Undo2 className="w-3.5 h-3.5" /> Request Undo
            </button>
          )}
          {allowReconcile && proposal.reconciliation_required && proposal.status === "APPLYING" && onReconcile && (
            <button
              type="button"
              onClick={onReconcile}
              className="inline-flex items-center gap-1.5 rounded border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-900 hover:bg-indigo-100"
            >
              <AlertTriangle className="w-3.5 h-3.5" /> Reconcile
            </button>
          )}
        </div>
      )}

      {/* Audit Timeline & Receipt Verification */}
      {eventsData && eventList.length > 0 && (
        <div className="rounded-md border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-900">Audit Timeline ({proposal.id})</span>
            <div className="flex items-center gap-3">
              <span
                className={`inline-flex items-center gap-1 font-medium ${
                  chainValid ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {chainValid ? (
                  <ShieldCheck className="w-3.5 h-3.5" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5" />
                )}
                Chain Integrity: {chainValid ? "Verified" : "Broken"}
              </span>
              <button
                type="button"
                onClick={() => setShowReceiptJson((prev) => !prev)}
                className="rounded border border-slate-300 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
              >
                {showReceiptJson ? "Hide evidence receipt" : "Inspect evidence receipt"}
              </button>
              <button type="button" disabled={!chainValid} onClick={() => void downloadEvidence()}
                className="rounded border border-slate-300 px-2 py-0.5 text-[11px] font-medium disabled:opacity-50">
                Download evidence
              </button>
            </div>
          </div>

          {downloadError && <p role="alert" className="text-xs text-rose-700">Evidence download failed. Refresh the proposal and try again.</p>}
          {showReceiptJson && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-500">
                Run <code>handrail-verify --bundle handrail-evidence-{proposal.id}.json</code>.
                The report shows audit chain integrity and whether an independent checkpoint was supplied.
              </div>
              <pre className="max-h-64 overflow-auto rounded bg-slate-900 p-3 text-[11px] text-slate-100">
                {JSON.stringify(receiptSummary, null, 2)}
              </pre>
            </div>
          )}

          <div className="space-y-1.5 text-xs font-mono">
            {eventList.map((ev) => (
              <div
                key={ev.id}
                className="rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 flex flex-wrap items-baseline justify-between gap-2"
              >
                <div className="break-all">
                  <span className="font-semibold text-slate-900">#{ev.sequence}</span>{" "}
                  <span className="text-sky-800">[{ev.event_type}]</span> by {ev.actor_role} ({ev.actor_id}) @{" "}
                  {ev.occurred_at}
                </div>
                <span className="text-[10px] text-slate-500" title={ev.digest}>
                  sha256:{ev.digest.slice(0, 12)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
