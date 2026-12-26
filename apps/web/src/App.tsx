import React, { useCallback, useEffect, useRef, useState } from "react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Bot,
  Building2,
  CheckCircle2,
  Database,
  FileText,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import { OrganizationPage } from "./OrganizationConsole";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type AuthConfigInfo,
  type EnvironmentInfo,
  type ProposalDetailResponse,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "./api";

const STATUS_BADGE_MAP: Record<ProposalState, { bg: string; text: string; label: string }> = {
  PROPOSED: { bg: "bg-slate-100", text: "text-slate-700", label: "Proposed" },
  PENDING_REVIEW: { bg: "bg-amber-100", text: "text-amber-800", label: "Pending Review" },
  APPROVED: { bg: "bg-sky-100", text: "text-sky-800", label: "Approved" },
  APPLYING: { bg: "bg-indigo-100", text: "text-indigo-800", label: "Applying" },
  APPLIED: { bg: "bg-emerald-100", text: "text-emerald-800", label: "Applied" },
  STALE: { bg: "bg-orange-100", text: "text-orange-800", label: "Stale" },
  FAILED: { bg: "bg-rose-100", text: "text-rose-800", label: "Failed" },
  REJECTED: { bg: "bg-rose-100", text: "text-rose-800", label: "Rejected" },
  EXPIRED: { bg: "bg-slate-200", text: "text-slate-700", label: "Expired" },
  UNDO_PENDING: { bg: "bg-purple-100", text: "text-purple-800", label: "Undo Pending" },
  UNDONE: { bg: "bg-teal-100", text: "text-teal-800", label: "Undone" },
  UNDO_BLOCKED: { bg: "bg-red-100", text: "text-red-800", label: "Undo Blocked" },
};

export function StatusBadge({
  status,
  mode,
  terminalReason,
}: {
  status: ProposalState;
  mode?: "shadow" | "live";
  terminalReason?: string | null;
}) {
  if (status === "PROPOSED" && mode === "shadow") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-sky-100 text-sky-900">
        SHADOW EVALUATED (No Write)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "no_op") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-slate-200 text-slate-800">
        NO-OP (Unchanged)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "policy_denied") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-rose-100 text-rose-800">
        Policy Denied
      </span>
    );
  }
  const style = STATUS_BADGE_MAP[status] ?? { bg: "bg-slate-100", text: "text-slate-700", label: status };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${style.bg} ${style.text}`}>
      {style.label}
    </span>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  requireReason?: boolean;
  reasonPlaceholder?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel,
  requireReason = true,
  reasonPlaceholder = "Document rationale for the audit log...",
  danger = false,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setReason("");
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
      return;
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = requireReason ? inputRef.current : confirmRef.current;
    target?.focus();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, requireReason, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialog-title"
    >
      <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl border border-slate-200">
        <h2 id="dialog-title" className="text-lg font-semibold text-slate-900">
          {title}
        </h2>
        <p className="mt-2 text-sm text-slate-600">{description}</p>

        {requireReason && (
          <div className="mt-4">
            <label htmlFor="dialog-reason" className="block text-xs font-medium text-slate-700 mb-1">
              Audit Reason (required)
            </label>
            <input
              id="dialog-reason"
              ref={inputRef}
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder}
              className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
            />
          </div>
        )}

        {error && (
          <div role="alert" className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy || (requireReason && reason.trim().length === 0)}
            onClick={() => onConfirm(reason.trim())}
            className={`rounded px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${
              danger ? "bg-rose-600 hover:bg-rose-700" : "bg-sky-600 hover:bg-sky-700"
            }`}
          >
            {busy ? "Submitting..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface AuthGateProps {
  session: SessionInfo | null;
  authChecked: boolean;
  onSessionChange: (s: SessionInfo | null) => void;
}

function UnauthenticatedBanner({ onGoSettings }: { onGoSettings?: () => void }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <strong>Sign in required:</strong> Authenticate an operator session under{" "}
      <Link to="/settings" onClick={onGoSettings} className="underline font-semibold">
        Settings
      </Link>{" "}
      to view protected Control Plane queues, review diffs, and issue signed human approvals.
    </div>
  );
}

function OverviewPage({ session, authChecked }: { session: SessionInfo | null; authChecked: boolean }) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [health, setHealth] = useState<string>("checking");
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void consoleApi
      .health()
      .then((h) => setHealth(h.status))
      .catch(() => setHealth("unreachable"));

    if (!session) return;
    Promise.all([consoleApi.listProposals(), consoleApi.listEnvironments()])
      .then(([pRes, eRes]) => {
        setProposals(pRes.proposals);
        setEnvs(eRes.environments);
        setLastRefreshed(new Date().toISOString());
        setErr(null);
      })
      .catch((e: unknown) => {
        setErr(e instanceof Error ? e.message : "Failed to load Control Plane data");
      });
  }, [session]);

  const count = (st: ProposalState) => proposals.filter((p) => p.status === st).length;
  const shadowCount = proposals.filter((p) => p.mode === "shadow").length;
  const reconCount = proposals.filter((p) => p.reconciliation_required).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Overview</h1>
        <span className="text-xs font-mono text-slate-500">
          Control Plane Health: {health}
          {lastRefreshed ? ` | Refreshed: ${lastRefreshed}` : ""}
        </span>
      </div>

      {authChecked && !session && <UnauthenticatedBanner />}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">
          {err}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Shadow Evaluated (No Write)</div>
          <div className="mt-1 text-2xl font-semibold text-sky-800">{session ? shadowCount : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Pending Review</div>
          <div className="mt-1 text-2xl font-semibold text-amber-700">{session ? count("PENDING_REVIEW") : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Applied Changes</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-700">{session ? count("APPLIED") : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Needs Reconciliation</div>
          <div className="mt-1 text-2xl font-semibold text-indigo-700">{session ? reconCount : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Stale / Undo Blocked</div>
          <div className="mt-1 text-2xl font-semibold text-rose-700">
            {session ? count("STALE") + count("UNDO_BLOCKED") : "--"}
          </div>
        </div>
      </div>

      {session && envs.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-slate-800 mb-3">Protected Environments</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {envs.map((env) => (
              <div key={env.id} className="rounded border border-slate-200 p-3 text-sm">
                <div className="flex items-center justify-between font-medium">
                  <span className="uppercase tracking-wide text-slate-700">{env.name}</span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded text-xs ${
                        env.write_enabled ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900"
                      }`}
                    >
                      {env.write_enabled ? "WRITE-ENABLED" : "SHADOW-ONLY (ZERO WRITES)"}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-xs ${
                        env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {env.kill_switch_state ? "KILL SWITCH ACTIVE" : "ACTIVE"}
                    </span>
                  </div>
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  Policy v{env.active_policy_version ?? "--"} |{" "}
                  {env.write_enabled
                    ? "Human approval enforced in production"
                    : "Read-only database boundary enforced; no APPLY or UNDO permitted"}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ApprovalsPage({ session }: { session: SessionInfo | null }) {
  const [queue, setQueue] = useState<ProposalSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProposalDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [modalAction, setModalAction] = useState<"approve" | "reject" | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const res = await consoleApi.listProposals("PENDING_REVIEW");
      setQueue(res.proposals);
      if (res.proposals.length > 0 && (!selectedId || !res.proposals.some((p) => p.id === selectedId))) {
        setSelectedId(res.proposals[0].id);
      } else if (res.proposals.length === 0) {
        setSelectedId(null);
        setDetail(null);
      }
    } finally {
      setLoading(false);
    }
  }, [session, selectedId]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!selectedId || !session) return;
    void consoleApi.getProposal(selectedId).then(setDetail).catch(() => setDetail(null));
  }, [selectedId, session]);

  const handleConfirm = async (reason: string) => {
    if (!detail || !modalAction) return;
    setModalBusy(true);
    setModalError(null);
    try {
      if (modalAction === "approve") {
        await consoleApi.approveProposal(
          detail.proposal.id,
          detail.proposal.preview_digest ?? "",
          detail.proposal.policy_version,
          reason
        );
        setNotice(`Approved proposal ${detail.proposal.id}`);
      } else {
        await consoleApi.rejectProposal(detail.proposal.id, reason);
        setNotice(`Rejected proposal ${detail.proposal.id}`);
      }
      setModalAction(null);
      await loadQueue();
    } catch (e: unknown) {
      setModalError(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Action failed");
    } finally {
      setModalBusy(false);
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Approvals</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Approvals Queue</h1>
        <button
          type="button"
          onClick={() => void loadQueue()}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      {notice && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading pending proposals...</div>
      ) : queue.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          No pending proposals await human review.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
            {queue.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`w-full text-left p-3 hover:bg-slate-50 ${selectedId === p.id ? "bg-sky-50" : ""}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-slate-800">{p.action_name}</span>
                  <StatusBadge status={p.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500 truncate">{p.reason || "No requester rationale"}</div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2 rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            {detail ? (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">{detail.proposal.action_name}</h2>
                    <div className="mt-1 font-mono text-xs text-slate-500">
                      ID: {detail.proposal.id} | Policy v{detail.proposal.policy_version} | Rows:{" "}
                      {detail.snapshot?.row_count ?? 0}
                    </div>
                  </div>
                  <StatusBadge status={detail.proposal.status} />
                </div>

                {detail.snapshot && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-slate-600">
                      Redacted Diff Preview (suppressed columns:{" "}
                      <span className="font-mono">
                        {detail.snapshot.redacted_diff[0]?.redacted_columns.join(", ") || "none"}
                      </span>
                      )
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <pre className="rounded bg-slate-50 p-3 border border-slate-200 overflow-x-auto">
                        {JSON.stringify(
                          detail.snapshot.redacted_diff.map((d) => d.before),
                          null,
                          2
                        )}
                      </pre>
                      <pre className="rounded bg-emerald-50 p-3 border border-emerald-200 overflow-x-auto">
                        {JSON.stringify(
                          detail.snapshot.redacted_diff.map((d) => d.after),
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  </div>
                )}

                {session.role === "auditor" || detail.proposal.mode === "shadow" ? (
                  <div
                    role="status"
                    className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"
                  >
                    Read-only observer / SHADOW mode: approval and database mutation controls are disabled. No target
                    writes occur in shadow-only environments.
                  </div>
                ) : (
                  <div className="flex gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setModalAction("approve");
                      }}
                      className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
                    >
                      Approve Proposal
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setModalAction("reject");
                      }}
                      className="rounded bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-700"
                    >
                      Reject Proposal
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="text-sm text-slate-500">Select a proposal to inspect its preview diff.</div>
            )}
          </div>
        </div>
      )}

      <ConfirmationDialog
        open={modalAction !== null}
        title={modalAction === "approve" ? "Confirm Human Approval" : "Confirm Rejection"}
        description={
          modalAction === "approve"
            ? `Bind a single-use SignedApprovalArtifact to preview digest ${detail?.proposal.preview_digest ?? ""}.`
            : "Rejecting this proposal permanently prevents execution."
        }
        confirmLabel={modalAction === "approve" ? "Sign & Approve" : "Reject Proposal"}
        danger={modalAction === "reject"}
        busy={modalBusy}
        error={modalError}
        onCancel={() => setModalAction(null)}
        onConfirm={(r) => void handleConfirm(r)}
      />
    </div>
  );
}

function ActionsPage({ session }: { session: SessionInfo | null }) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [filter, setFilter] = useState<string>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [eventsData, setEventsData] = useState<{ events: ProposalEventRow[]; chain_valid: { valid: boolean } } | null>(
    null
  );
  const [undoTarget, setUndoTarget] = useState<ProposalSummary | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<ProposalSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const statusArg = filter === "ALL" ? undefined : (filter as ProposalState);
    const res = await consoleApi.listProposals(statusArg);
    setProposals(res.proposals);
  }, [session, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedId || !session) return;
    void consoleApi.getProposalEvents(selectedId).then(setEventsData).catch(() => setEventsData(null));
  }, [selectedId, session]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Actions & Audit Ledger</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Actions & Audit Ledger</h1>
        <select
          aria-label="Filter status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
        >
          <option value="ALL">All Statuses</option>
          <option value="PENDING_REVIEW">PENDING_REVIEW</option>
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
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="p-3 font-mono">{p.action_name}</td>
                  <td className="p-3 uppercase font-mono text-xs">{p.mode}</td>
                  <td className="p-3">
                    <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    {p.reconciliation_required && (
                      <span className="ml-2 text-xs font-semibold text-indigo-700">Reconcile Needed</span>
                    )}
                  </td>
                  <td className="p-3 font-mono text-slate-600">{JSON.stringify(p.parameters)}</td>
                  <td className="p-3 flex gap-2 items-center">
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-100"
                    >
                      Events
                    </button>
                    {session.role !== "auditor" && p.mode !== "shadow" && p.status === "APPLIED" && (
                      <button
                        type="button"
                        onClick={() => setUndoTarget(p)}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-amber-800 hover:bg-amber-100"
                      >
                        <Undo2 className="w-3 h-3" /> Request Undo
                      </button>
                    )}
                    {session.role !== "auditor" && p.reconciliation_required && p.status === "APPLYING" && (
                      <button
                        type="button"
                        onClick={() => setReconcileTarget(p)}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-indigo-800 hover:bg-indigo-100"
                      >
                        Reconcile
                      </button>
                    )}
                    {session.role === "auditor" && (
                      <span className="text-slate-400">Observer (read-only)</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selectedId && eventsData && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
          <div className="flex items-center justify-between text-sm font-medium">
            <span>Audit Timeline ({selectedId})</span>
            <span className={eventsData.chain_valid.valid ? "text-emerald-700" : "text-rose-700"}>
              Chain Integrity: {eventsData.chain_valid.valid ? "Verified" : "Broken"}
            </span>
          </div>
          <div className="space-y-1 text-xs font-mono">
            {eventsData.events.map((ev) => (
              <div key={ev.id} className="rounded bg-slate-50 px-2 py-1">
                #{ev.sequence} [{ev.event_type}] by {ev.actor_role} ({ev.actor_id}) @ {ev.occurred_at}
              </div>
            ))}
          </div>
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
            setUndoTarget(null);
            await load();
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

function PoliciesPage({ session }: { session: SessionInfo | null }) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [selectedEnvId, setSelectedEnvId] = useState("");
  const [rulesText, setRulesText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    void consoleApi.listEnvironments().then((r) => {
      setEnvs(r.environments);
      if (r.environments.length > 0) {
        setSelectedEnvId(r.environments[0].id);
        setRulesText(JSON.stringify(r.environments[0].active_policy_rules ?? {}, null, 2));
      }
    });
  }, [session]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Policies</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErr(null);
    try {
      const parsed = JSON.parse(rulesText) as Record<string, unknown>;
      const res = await consoleApi.publishPolicy(selectedEnvId, parsed);
      setMsg(
        `Published policy v${res.policy.version}. Invalidated open proposals: ${res.invalidated_proposal_ids.length}`
      );
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : (error as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Deterministic Policies</h1>
      <p className="text-xs text-slate-600">
        Publishing a new version automatically invalidates pending approvals created under older versions (policy drift protection).
      </p>

      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      <form onSubmit={(e) => void handlePublish(e)} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
        <div>
          <label htmlFor="pol-env" className="block text-xs font-medium text-slate-700 mb-1">
            Environment
          </label>
          <select
            id="pol-env"
            value={selectedEnvId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedEnvId(id);
              const env = envs.find((x) => x.id === id);
              setRulesText(JSON.stringify(env?.active_policy_rules ?? {}, null, 2));
            }}
            className="rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            {envs.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name} (v{env.active_policy_version ?? 0})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="pol-json" className="block text-xs font-medium text-slate-700 mb-1">
            Versioned Policy Ruleset JSON
          </label>
          <textarea
            id="pol-json"
            rows={12}
            value={rulesText}
            onChange={(e) => setRulesText(e.target.value)}
            className="w-full rounded border border-slate-300 p-3 font-mono text-xs"
          />
        </div>

        <button type="submit" className="rounded bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700">
          Publish Policy Version
        </button>
      </form>
    </div>
  );
}

function SystemsPage({ session }: { session: SessionInfo | null }) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [ksTarget, setKsTarget] = useState<{ env: EnvironmentInfo; nextState: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const res = await consoleApi.listEnvironments();
    setEnvs(res.environments);
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Systems & Edge Gateways</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Systems, Edges & Kill Switch</h1>
      <p className="text-xs text-slate-600">
        Database write credentials and AES-256-GCM preimages stay inside the customer-side Edge Execution Gateway. Control Plane enforces kill switches and issues signed assignments.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {envs.map((env) => (
          <div key={env.id} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-slate-900 uppercase">{env.name}</div>
              <span
                className={`px-2 py-0.5 rounded text-xs font-medium ${
                  env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                }`}
              >
                {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Operational"}
              </span>
            </div>
            {env.kill_switch_reason && (
              <div className="text-xs text-rose-700">Reason: {env.kill_switch_reason}</div>
            )}
            <button
              type="button"
              onClick={() => {
                setErr(null);
                setKsTarget({ env, nextState: !env.kill_switch_state });
              }}
              className={`rounded px-3 py-1.5 text-xs font-medium text-white ${
                env.kill_switch_state ? "bg-emerald-600 hover:bg-emerald-700" : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
            </button>
          </div>
        ))}
      </div>

      <ConfirmationDialog
        open={ksTarget !== null}
        title={ksTarget?.nextState ? "Engage Environment Kill Switch" : "Clear Kill Switch"}
        description={
          ksTarget?.nextState
            ? "Immediately blocks new proposals and cancels queued PENDING_REVIEW / APPROVED items."
            : "Resumes proposal ingestion and Edge execution after verification."
        }
        confirmLabel={ksTarget?.nextState ? "Activate Kill Switch" : "Resume Environment"}
        danger={ksTarget?.nextState}
        busy={busy}
        error={err}
        onCancel={() => setKsTarget(null)}
        onConfirm={async (reason) => {
          if (!ksTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.setKillSwitch(ksTarget.env.id, ksTarget.nextState, reason);
            setKsTarget(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

function AgentsPage({ session }: { session: SessionInfo | null }) {
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const res = await consoleApi.listAgents();
    setAgents(res.agents);
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Agent Identities</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Agent Identities & Token Scopes</h1>
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="p-3">Client ID</th>
              <th className="p-3">Key ID</th>
              <th className="p-3">Scopes</th>
              <th className="p-3">Expires</th>
              <th className="p-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {agents.map((ag) => (
              <tr key={ag.id}>
                <td className="p-3 font-mono">{ag.client_id}</td>
                <td className="p-3 font-mono">{ag.key_id}</td>
                <td className="p-3 font-mono">{ag.scopes.join(", ")}</td>
                <td className="p-3">{ag.expires_at}</td>
                <td className="p-3">
                  {ag.revoked_at ? (
                    <span className="text-rose-700 font-medium">Revoked</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setRevokeId(ag.id)}
                      className="rounded border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
                    >
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ConfirmationDialog
        open={revokeId !== null}
        title="Revoke Agent Token"
        description="Immediately rejects all future requests using this agent bearer token."
        confirmLabel="Revoke Immediately"
        requireReason={false}
        danger
        onCancel={() => setRevokeId(null)}
        onConfirm={async () => {
          if (!revokeId) return;
          try {
            await consoleApi.revokeAgent(revokeId);
            setRevokeId(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Revoke failed");
          }
        }}
      />
    </div>
  );
}

function EvaluationsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Deterministic Evaluations</h1>
      <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm text-slate-700">
        <p>
          Handrail ships an offline deterministic multi-family evaluation suite covering <strong>22 fixtures</strong> in{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">test/fixtures/eval-tasks.json</code>.
        </p>
        <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600">
          <li>Tested prompt injection resistance (authoritative tool arguments vs untrusted model rationale)</li>
          <li>Zero-match, broad-filter row cap, malformed JSON, and escalation refusal gates</li>
          <li>Live LLM adapters (OpenAI, Anthropic, Gemini, Ollama, vLLM) run only when explicitly invoked with API keys</li>
        </ul>
        <div className="rounded bg-slate-900 p-3 font-mono text-xs text-slate-100">
          pnpm --filter @handrail/tests test:evals
        </div>
      </div>
    </div>
  );
}

function EvidencePage({ session }: { session: SessionInfo | null }) {
  const [previewText, setPreviewText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Evidence & Audit Exports</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const runExport = async (fmt: "jsonl" | "csv") => {
    setErr(null);
    try {
      const body = await consoleApi.exportAudit(fmt);
      setPreviewText(body);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Export failed");
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Evidence & Audit Exports</h1>
      <div className="rounded border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
        <strong>Verification Boundary Disclosure:</strong> Audit hash chains detect retroactive modification within archived entries. External WORM checkpoint anchoring is required to detect privileged database tail rewrites.
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => void runExport("jsonl")}
          className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          Export Redacted JSONL
        </button>
        <button
          type="button"
          onClick={() => void runExport("csv")}
          className="rounded border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Export Redacted CSV
        </button>
      </div>
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}
      {previewText && (
        <pre className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white p-4 font-mono text-xs">
          {previewText}
        </pre>
      )}
    </div>
  );
}

function SettingsPage({
  session,
  onSessionChange,
}: {
  session: SessionInfo | null;
  onSessionChange: (s: SessionInfo | null) => void;
}) {
  const [tenantId, setTenantId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [authConfig, setAuthConfig] = useState<AuthConfigInfo | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void consoleApi
      .authConfig()
      .then(setAuthConfig)
      .catch(() => setAuthConfig(null));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const s = await consoleApi.login(tenantId.trim(), username.trim(), password);
      onSessionChange(s);
      setMsg(`Signed in as ${s.subject} (${s.role})`);
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Login failed");
    }
  };

  const handleLogout = async () => {
    await consoleApi.logout();
    onSessionChange(null);
    setMsg("Signed out");
  };

  const handleWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await consoleApi.registerWebhook(webhookUrl.trim(), webhookSecret);
      setMsg(`Webhook registered: ${res.url}`);
      setWebhookUrl("");
      setWebhookSecret("");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed");
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Operator Settings</h1>
      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      {session ? (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm">
          <div>
            Signed in as <strong>{session.subject}</strong> — Role: <span className="font-mono">{session.role}</span> —
            MFA Verified: <strong>{session.mfa_verified ? "Yes" : "No"}</strong>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign Out
          </button>
        </div>
      ) : (
        <div className="space-y-4 max-w-md">
          {authConfig?.oidc_enabled && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-sky-900">Partner Single Sign-On (OIDC)</h2>
              <p className="text-xs text-sky-800">
                Authenticate via your configured OIDC identity provider for read-only shadow pilot access.
              </p>
              <a
                href="/auth/oidc/start"
                className="inline-block rounded bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
              >
                Sign In with OIDC
              </a>
            </div>
          )}

          {authConfig?.production_mode || authConfig?.local_login_enabled === false ? (
            <div className="rounded border border-slate-200 bg-white p-4 text-xs text-slate-600">
              Local password login is disabled in production mode. Use OIDC single sign-on above.
            </div>
          ) : (
            <form onSubmit={(e) => void handleLogin(e)} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-800">Human Operator Sign-In (Local Dev Only)</h2>
              <input
                type="text"
                placeholder="Tenant UUID"
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <input
                type="text"
                placeholder="Username / External Subject"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <button type="submit" className="rounded bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">
                Sign In
              </button>
            </form>
          )}
        </div>
      )}

      {session && session.role !== "auditor" && (
        <form onSubmit={(e) => void handleWebhook(e)} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 max-w-md">
          <h2 className="text-sm font-semibold text-slate-800">Event Webhook Subscription (HTTPS / SSRF Guarded)</h2>
          <input
            type="url"
            placeholder="https://hooks.customer.example/handrail"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            required
            className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            placeholder="HMAC Signing Secret"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            required
            className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
          <button type="submit" className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50">
            Register Webhook
          </button>
        </form>
      )}
    </div>
  );
}

const NAV_ITEMS = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/approvals", label: "Approvals", icon: ShieldCheck },
  { to: "/actions", label: "Actions", icon: Activity },
  { to: "/policies", label: "Policies", icon: Shield },
  { to: "/systems", label: "Systems", icon: Database },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/organization", label: "Organization", icon: Building2 },
  { to: "/evaluations", label: "Evaluations", icon: FlaskConical },
  { to: "/evidence", label: "Evidence", icon: FileText },
  { to: "/settings", label: "Settings", icon: KeyRound },
];

function ConsoleShell({ session, authChecked, onSessionChange }: AuthGateProps) {
  const location = useLocation();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="h-14 border-b border-slate-200 bg-white px-6 flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <ShieldAlert className="w-5 h-5 text-sky-600" />
          <span>Handrail</span>
          <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-600">
            {session?.role === "auditor" ? "SHADOW-ONLY OBSERVER" : "Control Plane Console"}
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-600">
          {session ? (
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <CheckCircle2 className="w-4 h-4" />
              {session.subject} ({session.role})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-700">
              <AlertTriangle className="w-4 h-4" />
              Unauthenticated
            </span>
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row">
        <aside className="w-full md:w-56 border-b md:border-b-0 md:border-r border-slate-200 bg-white p-4">
          <nav aria-label="Main navigation" className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium ${
                    active ? "bg-sky-50 text-sky-700" : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 p-6 max-w-6xl">
          <Routes>
            <Route path="/" element={<OverviewPage session={session} authChecked={authChecked} />} />
            <Route path="/approvals" element={<ApprovalsPage session={session} />} />
            <Route path="/actions" element={<ActionsPage session={session} />} />
            <Route path="/policies" element={<PoliciesPage session={session} />} />
            <Route path="/systems" element={<SystemsPage session={session} />} />
            <Route path="/agents" element={<AgentsPage session={session} />} />
            <Route
              path="/organization"
              element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
            />
            <Route path="/evaluations" element={<EvaluationsPage />} />
            <Route path="/evidence" element={<EvidencePage session={session} />} />
            <Route path="/settings" element={<SettingsPage session={session} onSessionChange={onSessionChange} />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export default function App({ initialEntries }: { initialEntries?: string[] } = {}) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    void consoleApi
      .me()
      .then((s) => setSession(s))
      .catch(() => setSession(null))
      .finally(() => setAuthChecked(true));
  }, []);

  if (initialEntries) {
    return (
      <MemoryRouter initialEntries={initialEntries}>
        <ConsoleShell session={session} authChecked={authChecked} onSessionChange={setSession} />
      </MemoryRouter>
    );
  }

  return (
    <BrowserRouter>
      <ConsoleShell session={session} authChecked={authChecked} onSessionChange={setSession} />
    </BrowserRouter>
  );
}
