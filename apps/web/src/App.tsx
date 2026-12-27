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
  Play,
  PlusCircle,
  Radio,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import { ExecutionInspector } from "./ExecutionInspector";
import { OnboardingGate } from "./OnboardingGate";
import { OrganizationPage } from "./OrganizationConsole";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type AuthConfigInfo,
  type DeadLetterTaskInfo,
  type DelegationInfo,
  type DemoStatusInfo,
  type EdgeCredentialInfo,
  type EnvironmentInfo,
  type IdentityOrganizationInfo,
  type IdentitySessionInfo,
  type PolicySimulationResult,
  type ProposalDetailResponse,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "./api";

const STATUS_BADGE_MAP: Record<ProposalState, { bg: string; text: string; label: string }> = {
  PROPOSED: { bg: "bg-slate-100", text: "text-slate-700", label: "Proposed" },
  PENDING_REVIEW: { bg: "bg-amber-100", text: "text-amber-900", label: "Pending Review" },
  APPROVED: { bg: "bg-sky-100", text: "text-sky-900", label: "Approved" },
  APPLYING: { bg: "bg-indigo-100", text: "text-indigo-900", label: "Applying" },
  APPLIED: { bg: "bg-emerald-100", text: "text-emerald-900", label: "Applied" },
  STALE: { bg: "bg-orange-100", text: "text-orange-900", label: "Stale" },
  FAILED: { bg: "bg-rose-100", text: "text-rose-900", label: "Failed" },
  REJECTED: { bg: "bg-rose-100", text: "text-rose-900", label: "Rejected" },
  EXPIRED: { bg: "bg-slate-200", text: "text-slate-700", label: "Expired" },
  UNDO_PENDING: { bg: "bg-purple-100", text: "text-purple-900", label: "Undo Pending" },
  UNDONE: { bg: "bg-teal-100", text: "text-teal-900", label: "Undone" },
  UNDO_BLOCKED: { bg: "bg-red-100", text: "text-red-900", label: "Undo Blocked" },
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
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-rose-100 text-rose-900">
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
              className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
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
              danger ? "bg-rose-700 hover:bg-rose-800" : "bg-sky-700 hover:bg-sky-800"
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
  unboundIdentity: IdentitySessionInfo | null;
  identityOrgs: IdentityOrganizationInfo[];
  authChecked: boolean;
  demoStatus: DemoStatusInfo | null;
  onSessionChange: (s: SessionInfo | null) => void;
  onRefreshIdentity: () => Promise<void>;
  onRefreshDemo: () => Promise<void>;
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

function OverviewPage({
  session,
  authChecked,
  demoStatus,
  onRefreshDemo,
}: {
  session: SessionInfo | null;
  authChecked: boolean;
  demoStatus: DemoStatusInfo | null;
  onRefreshDemo: () => Promise<void>;
}) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [health, setHealth] = useState<string>("checking");
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    void consoleApi
      .health()
      .then((h) => setHealth(h.status))
      .catch(() => setHealth("unreachable"));

    if (!session) return;
    try {
      const [pRes, eRes] = await Promise.all([consoleApi.listProposals(), consoleApi.listEnvironments()]);
      setProposals(pRes.proposals);
      setEnvs(eRes.environments);
      setLastRefreshed(new Date().toISOString());
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Failed to load Control Plane data");
    }
  }, [session]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const runDemoScenario = async (scenario: "shadow" | "live_approval" | "policy_deny" | "no_op") => {
    setDemoBusy(true);
    setDemoNotice(null);
    setErr(null);
    try {
      const res = await consoleApi.triggerDemoScenario(scenario);
      setDemoNotice(`${res.summary} (Proposal ${res.proposal_id.slice(0, 8)} — ${res.status})`);
      await Promise.all([loadOverview(), onRefreshDemo()]);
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
      await Promise.all([loadOverview(), onRefreshDemo()]);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : "Target reset failed");
    } finally {
      setDemoBusy(false);
    }
  };

  const count = (st: ProposalState) => proposals.filter((p) => p.status === st).length;
  const shadowCount = proposals.filter((p) => p.mode === "shadow").length;
  const reconCount = proposals.filter((p) => p.reconciliation_required).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Overview</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Real-time control plane posture across protected environments, Edge Gateways, and agent proposals.
          </p>
        </div>
        <span className="text-xs font-mono text-slate-500 tabular-nums">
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
      {demoNotice && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {demoNotice}
        </div>
      )}

      {/* Local Synthetic Demo Scenario Runner (never present in production) */}
      {session && demoStatus?.enabled && session.role !== "auditor" && (
        <section className="rounded-lg border border-sky-200 bg-sky-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-sky-950 flex items-center gap-1.5">
                <Play className="w-4 h-4 text-sky-700" />
                Interactive Synthetic Demo Runner (Disposable Local Target)
              </h2>
              <p className="text-xs text-sky-900">
                Triggers real scoped agent HTTP proposals through the live Edge Gateway against disposable local SQLite
                customer rows.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("shadow")}
                className="rounded bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
              >
                Send shadow proposal
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("live_approval")}
                className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                Send synthetic review proposal
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("policy_deny")}
                className="rounded border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-50 disabled:opacity-50"
              >
                Trigger policy deny
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("no_op")}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Send no-op proposal
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void resetSyntheticDemoTarget()}
                className="rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-amber-100 disabled:opacity-50"
              >
                Reset synthetic target
              </button>
            </div>
          </div>
          {demoStatus.target_customers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-sky-950">
              <span className="text-sky-800 font-sans font-medium">Disposable target rows:</span>
              {demoStatus.target_customers.map((c) => (
                <span key={c.customer_id} className="rounded bg-white border border-sky-200 px-2 py-0.5">
                  {c.customer_id}={c.support_tier} (v{c.version})
                </span>
              ))}
              {demoStatus.dataset_digest && (
                <span className="text-[11px] text-slate-600">
                  sha256:{demoStatus.dataset_digest.slice(0, 12)}
                </span>
              )}
            </div>
          )}
        </section>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Shadow Evaluated (No Write)</div>
          <div className="mt-1 text-2xl font-semibold text-sky-800 tabular-nums">{session ? shadowCount : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Pending Review</div>
          <div className="mt-1 text-2xl font-semibold text-amber-700 tabular-nums">
            {session ? count("PENDING_REVIEW") : "--"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Applied Changes</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-700 tabular-nums">
            {session ? count("APPLIED") : "--"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Needs Reconciliation</div>
          <div className="mt-1 text-2xl font-semibold text-indigo-700 tabular-nums">
            {session ? reconCount : "--"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Stale / Undo Blocked</div>
          <div className="mt-1 text-2xl font-semibold text-rose-700 tabular-nums">
            {session ? count("STALE") + count("UNDO_BLOCKED") : "--"}
          </div>
        </div>
      </div>

      {session && envs.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">Protected Environments &amp; Connected Edges</h2>
            <Link to="/systems" className="text-xs font-medium text-sky-700 hover:underline">
              Manage systems
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {envs.map((env) => (
              <div key={env.id} className="rounded border border-slate-200 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-1 font-medium">
                  <span className="uppercase tracking-wide text-slate-800">{env.name}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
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
                <div className="mt-1.5 text-xs text-slate-600">
                  Policy v{env.active_policy_version ?? "--"} | Connected Edges: {env.edges?.length ?? 0} |{" "}
                  {env.write_enabled
                    ? "Human approval enforced before dispatch"
                    : "Read-only database boundary enforced; no APPLY or UNDO permitted"}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {session && proposals.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent Agent Proposals</h2>
            <Link to="/actions" className="text-xs font-medium text-sky-700 hover:underline">
              Open full ledger
            </Link>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {proposals.slice(0, 6).map((p) => (
              <div key={p.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-mono font-medium text-slate-900">{p.action_name}</span>{" "}
                  <span className="text-slate-500">({p.mode})</span>
                  <span className="ml-2 text-slate-600">{p.reason}</span>
                </div>
                <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ApprovalsPage({
  session,
  demoStatus,
  onRefreshDemo,
}: {
  session: SessionInfo | null;
  demoStatus: DemoStatusInfo | null;
  onRefreshDemo: () => Promise<void>;
}) {
  const [queue, setQueue] = useState<ProposalSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProposalDetailResponse | null>(null);
  const [eventsData, setEventsData] = useState<{
    events: ProposalEventRow[];
    chain_valid: { valid: boolean; brokenAt?: number };
  } | null>(null);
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
        setEventsData(null);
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
    void consoleApi.getProposalEvents(selectedId).then(setEventsData).catch(() => setEventsData(null));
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
        if (demoStatus?.enabled) {
          await consoleApi.triggerDemoScenario("dispatch_apply", detail.proposal.id).catch(() => undefined);
          await onRefreshDemo();
          setNotice(
            `Approved proposal ${detail.proposal.id} and dispatched to live Edge Gateway for verified execution.`
          );
        } else {
          setNotice(`Approved proposal ${detail.proposal.id}`);
        }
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
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Approvals Queue</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Every approval cryptographically binds to the exact preview digest, policy version, and reviewer MFA.
          </p>
        </div>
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
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
          No pending proposals await human review.{" "}
          <Link to="/actions" className="text-sky-700 underline">
            Inspect completed proposals in Actions
          </Link>
          .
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
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium text-slate-800">{p.action_name}</span>
                  <StatusBadge status={p.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500 truncate">{p.reason || "No requester rationale"}</div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2 rounded-lg border border-slate-200 bg-white p-5">
            {detail ? (
              <ExecutionInspector
                detail={detail}
                eventsData={eventsData}
                session={session}
                onApprove={() => {
                  setModalError(null);
                  setModalAction("approve");
                }}
                onReject={() => {
                  setModalError(null);
                  setModalAction("reject");
                }}
              />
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

function ActionsPage({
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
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
    const statusArg = filter === "ALL" ? undefined : (filter as ProposalState);
    const res = await consoleApi.listProposals(statusArg);
    setProposals(res.proposals);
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
                      onClick={() => setSelectedId(p.id)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100"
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
                    {session.role === "auditor" && <span className="text-slate-400">Observer (read-only)</span>}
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
              selectedDetail.proposal.status === "APPLIED" && selectedDetail.proposal.mode !== "shadow"
                ? () => setUndoTarget(selectedDetail.proposal)
                : undefined
            }
            onReconcile={
              selectedDetail.proposal.reconciliation_required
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

function PoliciesPage({ session }: { session: SessionInfo | null }) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [selectedEnvId, setSelectedEnvId] = useState("");
  const [rulesText, setRulesText] = useState("");
  const [simAction, setSimAction] = useState("customer.set_support_tier");
  const [simMode, setSimMode] = useState<"shadow" | "live">("shadow");
  const [simCurrentTier, setSimCurrentTier] = useState("standard");
  const [simProposedTier, setSimProposedTier] = useState("priority");
  const [simRowCount, setSimRowCount] = useState("1");
  const [simResult, setSimResult] = useState<PolicySimulationResult | null>(null);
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

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEnvId) return;
    setErr(null);
    try {
      let draft: Record<string, unknown> | undefined;
      try {
        const parsed = JSON.parse(rulesText) as Record<string, unknown>;
        if (parsed && Object.keys(parsed).length > 0) draft = parsed;
      } catch {
        // If editor JSON is incomplete, fall back to active server policy
      }
      const res = await consoleApi.simulatePolicy(selectedEnvId, {
        action_name: simAction.trim(),
        mode: simMode,
        row_count: Number.parseInt(simRowCount, 10) || 0,
        before_row: { customer_id: "cus_101", support_tier: simCurrentTier, email: "vip@example.test" },
        proposed_updates: { support_tier: simProposedTier },
        ...(draft ? { draft_rules: draft } : {}),
      });
      setSimResult(res);
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : (error as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Deterministic Policies</h1>
        <p className="text-xs text-slate-600 mt-0.5">
          Simulate rules before publishing. Publishing a new version invalidates open approvals created under older
          versions (policy drift protection).
        </p>
      </div>

      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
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
                setSimResult(null);
              }}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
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
              rows={13}
              value={rulesText}
              onChange={(e) => setRulesText(e.target.value)}
              className="w-full rounded border border-slate-300 p-3 font-mono text-xs"
            />
          </div>

          {session.role !== "auditor" && (
            <button
              type="submit"
              className="rounded bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
            >
              Publish Policy Version
            </button>
          )}
        </form>

        {/* Deterministic Dry-Run Simulator */}
        <form onSubmit={(e) => void handleSimulate(e)} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Deterministic Policy Simulator (Dry Run)</h2>
          <p className="text-xs text-slate-600">
            Tests your draft or active policy against sample target rows with zero database side effects.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div>
              <label htmlFor="sim-action" className="block text-slate-700 mb-1">
                Action
              </label>
              <input
                id="sim-action"
                type="text"
                value={simAction}
                onChange={(e) => setSimAction(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label htmlFor="sim-mode" className="block text-slate-700 mb-1">
                Requested mode
              </label>
              <select
                id="sim-mode"
                value={simMode}
                onChange={(e) => setSimMode(e.target.value as "shadow" | "live")}
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
              >
                <option value="shadow">shadow</option>
                <option value="live">live</option>
              </select>
            </div>
            <div>
              <label htmlFor="sim-before" className="block text-slate-700 mb-1">
                Current support_tier
              </label>
              <select
                id="sim-before"
                value={simCurrentTier}
                onChange={(e) => setSimCurrentTier(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
              >
                <option value="standard">standard</option>
                <option value="priority">priority</option>
              </select>
            </div>
            <div>
              <label htmlFor="sim-after" className="block text-slate-700 mb-1">
                Proposed support_tier
              </label>
              <select
                id="sim-after"
                value={simProposedTier}
                onChange={(e) => setSimProposedTier(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
              >
                <option value="priority">priority</option>
                <option value="standard">standard</option>
              </select>
            </div>
            <div>
              <label htmlFor="sim-rows" className="block text-slate-700 mb-1">
                Matched rows
              </label>
              <input
                id="sim-rows"
                type="number"
                min={0}
                max={100}
                value={simRowCount}
                onChange={(e) => setSimRowCount(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5"
              />
            </div>
          </div>

          <button
            type="submit"
            className="rounded border border-slate-300 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            Simulate policy
          </button>

          {simResult && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">Decision: {simResult.decision}</span>
                <span className="font-mono text-slate-600">rule={simResult.rule_id}</span>
              </div>
              <p className="text-slate-700">{simResult.reason}</p>
              {simResult.redacted_diff.length > 0 && (
                <div className="text-[11px] text-slate-600">
                  Redacted columns verified:{" "}
                  <code>{simResult.redacted_diff[0].redacted_columns.join(", ") || "none"}</code>
                </div>
              )}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}

function SystemsPage({ session }: { session: SessionInfo | null }) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
  const [deadLetters, setDeadLetters] = useState<DeadLetterTaskInfo[]>([]);
  const [ksTarget, setKsTarget] = useState<{ env: EnvironmentInfo; nextState: boolean } | null>(null);
  const [replayTarget, setReplayTarget] = useState<DeadLetterTaskInfo | null>(null);
  const [newEnvName, setNewEnvName] = useState("");
  const [enrollEnvId, setEnrollEnvId] = useState("");
  const [enrollEdgeName, setEnrollEdgeName] = useState("");
  const [enrolledSecret, setEnrolledSecret] = useState<{
    edgeName: string;
    token: string;
    envVars: Record<string, string>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const [envRes, edgeRes, dlqRes] = await Promise.all([
      consoleApi.listEnvironments(),
      consoleApi.listEdges().catch(() => ({ gateways: [], credentials: [] })),
      consoleApi.listDeadLetterOutbox().catch(() => ({ tasks: [] })),
    ]);
    setEnvs(envRes.environments);
    setEdgeCreds(edgeRes.credentials);
    setDeadLetters(dlqRes.tasks);
    if (envRes.environments.length > 0 && !enrollEnvId) {
      setEnrollEnvId(envRes.environments[0].id);
    }
  }, [session, enrollEnvId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createEnvironment(newEnvName.trim(), false);
      setNewEnvName("");
      setMsg(
        `Created shadow-only environment '${res.environment.name}' with signed policy v${res.initial_policy_version}.`
      );
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to create environment");
    }
  };

  const handleEnrollEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollEnvId) return;
    setErr(null);
    setMsg(null);
    setEnrolledSecret(null);
    try {
      const targetEnv = envs.find((x) => x.id === enrollEnvId);
      const res = await consoleApi.enrollEdge(enrollEnvId, enrollEdgeName.trim(), !targetEnv?.write_enabled);
      setEnrollEdgeName("");
      setEnrolledSecret({
        edgeName: res.edge.edge_name,
        token: res.token,
        envVars: res.enrollment_env,
      });
      setMsg(`Enrolled Edge Gateway '${res.edge.edge_name}' (${res.edge.edge_id}).`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge enrollment failed");
    }
  };

  const handleRevokeEdge = async (credId: string) => {
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.revokeEdge(credId);
      setMsg(`Revoked Edge credential (${res.edge_id}).`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge revocation failed");
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Systems &amp; Edge Gateways</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = (session.roles ?? [session.role]).some((r) => r === "org_owner" || r === "security_admin");

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Systems, Edges &amp; Kill Switch</h1>
        <p className="text-xs text-slate-600 mt-0.5">
          Database credentials and AES-256-GCM preimages stay inside the customer-side outbound-only Edge Execution
          Gateway. The Control Plane holds zero target database credentials.
        </p>
      </div>

      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      {isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <form
            onSubmit={(e) => void handleCreateEnv(e)}
            className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5"
          >
            <label htmlFor="new-env-name" className="block text-xs font-semibold text-slate-900">
              Provision shadow-only environment
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="new-env-name"
                type="text"
                required
                value={newEnvName}
                onChange={(e) => setNewEnvName(e.target.value)}
                placeholder="e.g. prod-shadow or qa-shadow"
                className="flex-1 min-w-[160px] rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
              >
                <PlusCircle className="w-3.5 h-3.5" /> Create environment
              </button>
            </div>
          </form>

          {envs.length > 0 && (
            <form
              onSubmit={(e) => void handleEnrollEdge(e)}
              className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5"
            >
              <label htmlFor="enroll-edge-name" className="block text-xs font-semibold text-slate-900">
                Enroll outbound-only Edge Gateway
              </label>
              <div className="flex flex-wrap gap-2 text-xs">
                <input
                  id="enroll-edge-name"
                  type="text"
                  required
                  value={enrollEdgeName}
                  onChange={(e) => setEnrollEdgeName(e.target.value)}
                  placeholder="edge-aws-prod-shadow-01"
                  className="flex-1 min-w-[140px] rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
                <select
                  aria-label="Edge environment"
                  value={enrollEnvId}
                  onChange={(e) => setEnrollEnvId(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1.5"
                >
                  {envs.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
                >
                  Enroll Edge
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {enrolledSecret && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-xs text-emerald-950">
          <div className="font-semibold">
            Edge credential for <code>{enrolledSecret.edgeName}</code> (shown once — save into your Edge secret file):
          </div>
          <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-[11px] text-slate-100">
            {Object.entries(enrolledSecret.envVars)
              .map(([k, v]) => `${k}=${v}`)
              .join("\n") + `\nHANDRAIL_EDGE_TOKEN=${enrolledSecret.token}`}
          </pre>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {envs.map((env) => (
          <div key={env.id} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-900 uppercase">{env.name}</div>
                <div className="text-[11px] font-mono text-slate-500">{env.id}</div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <span
                  className={`px-2 py-0.5 rounded text-xs font-medium ${
                    env.write_enabled ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900"
                  }`}
                >
                  {env.write_enabled ? "Write-Enabled" : "Shadow-Only"}
                </span>
                <span
                  className={`px-2 py-0.5 rounded text-xs font-medium ${
                    env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Operational"}
                </span>
              </div>
            </div>

            {env.kill_switch_reason && <div className="text-xs text-rose-700">Reason: {env.kill_switch_reason}</div>}

            {/* Connected Edge Gateways */}
            <div className="rounded border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
              <div className="font-medium text-slate-800 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-sky-700" />
                Connected Edge Gateways ({env.edges?.length ?? 0})
              </div>
              {env.edges && env.edges.length > 0 ? (
                env.edges.map((edge) => (
                  <div key={edge.id} className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="text-slate-900">
                      {edge.edge_name} ({edge.status})
                    </span>
                    <span className="text-slate-500">
                      bundle v{edge.bundle_version} | hb: {edge.last_heartbeat_at ?? "never"}
                    </span>
                  </div>
                ))
              ) : (
                <div className="text-slate-500">
                  No Edge heartbeat observed yet. Enroll an Edge above or deploy{" "}
                  <code>deploy/compose/compose.pilot-edge.yaml</code>.
                </div>
              )}
            </div>

            {session.role !== "auditor" && (
              <button
                type="button"
                onClick={() => {
                  setErr(null);
                  setKsTarget({ env, nextState: !env.kill_switch_state });
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium text-white ${
                  env.kill_switch_state ? "bg-emerald-700 hover:bg-emerald-800" : "bg-rose-700 hover:bg-rose-800"
                }`}
              >
                {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Enrolled Edge Credentials */}
      {edgeCreds.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
          <h2 className="text-sm font-semibold text-slate-900">Enrolled Edge Credentials ({edgeCreds.length})</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Edge</th>
                  <th className="py-2 pr-3">Key ID</th>
                  <th className="py-2 pr-3">Boundary</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 pr-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {edgeCreds.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-3 font-mono">{c.edge_name}</td>
                    <td className="py-2 pr-3 font-mono">{c.key_id}</td>
                    <td className="py-2 pr-3">{c.shadow_only ? "Shadow-only" : "Write-capable"}</td>
                    <td className="py-2 pr-3 tabular-nums">{c.expires_at}</td>
                    <td className="py-2 pr-3">
                      {c.revoked_at ? (
                        <span className="text-rose-700 font-medium">Revoked</span>
                      ) : isAdmin ? (
                        <button
                          type="button"
                          onClick={() => void handleRevokeEdge(c.id)}
                          className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="text-emerald-700">Active</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Incident Recovery: Dead-Letter Outbox */}
      <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Incident Recovery — Dead-Letter Outbox ({deadLetters.length})
          </h2>
          <span className="text-xs text-slate-500">Failed or expired Edge leases require operator review</span>
        </div>
        {deadLetters.length === 0 ? (
          <p className="text-xs text-slate-500">No dead-lettered Edge tasks. All deliveries are healthy.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Task</th>
                  <th className="py-2 pr-3">Proposal</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3">Attempts</th>
                  <th className="py-2 pr-3">Recovery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deadLetters.map((dlq) => (
                  <tr key={dlq.id}>
                    <td className="py-2 pr-3 font-mono">{dlq.task_type}</td>
                    <td className="py-2 pr-3 font-mono">{dlq.proposal_id.slice(0, 12)}</td>
                    <td className="py-2 pr-3">{dlq.dead_letter_reason ?? dlq.last_error_code ?? "lease_expired"}</td>
                    <td className="py-2 pr-3 tabular-nums">{dlq.attempts}</td>
                    <td className="py-2 pr-3">
                      {session.role !== "auditor" ? (
                        <button
                          type="button"
                          onClick={() => setReplayTarget(dlq)}
                          className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-sky-900 hover:bg-sky-100"
                        >
                          Replay task
                        </button>
                      ) : (
                        <span className="text-slate-400">Observer</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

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

      <ConfirmationDialog
        open={replayTarget !== null}
        title="Replay Dead-Letter Outbox Task"
        description={`Idempotently requeue ${replayTarget?.task_type ?? "task"} for proposal ${replayTarget?.proposal_id ?? ""} with higher priority.`}
        confirmLabel="Replay task"
        busy={busy}
        error={err}
        onCancel={() => setReplayTarget(null)}
        onConfirm={async (reason) => {
          if (!replayTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.replayDeadLetterOutbox(replayTarget.id, reason);
            setReplayTarget(null);
            setMsg("Requeued dead-letter task with audit record.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Replay failed");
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
  const [delegations, setDelegations] = useState<DelegationInfo[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [clientId, setClientId] = useState("");
  const [envId, setEnvId] = useState("");
  const [issuedToken, setIssuedToken] = useState<{ token: string; clientId: string; envName: string } | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const [agRes, envRes, delRes] = await Promise.all([
      consoleApi.listAgents(),
      consoleApi.listEnvironments().catch(() => ({ environments: [] })),
      consoleApi.listDelegations().catch(() => ({ delegations: [] })),
    ]);
    setAgents(agRes.agents);
    setEnvs(envRes.environments);
    setDelegations(delRes.delegations);
    if (envRes.environments.length > 0 && !envId) {
      setEnvId(envRes.environments[0].id);
    }
  }, [session, envId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevokeDelegation = async (delId: string) => {
    setErr(null);
    try {
      await consoleApi.revokeDelegation(delId);
      await load();
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Delegation revocation failed");
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envId) return;
    setErr(null);
    setIssuedToken(null);
    try {
      const selectedEnv = envs.find((x) => x.id === envId);
      const scopes = selectedEnv?.write_enabled ? ["propose", "read", "apply"] : ["propose", "read"];
      const res = await consoleApi.registerAgent(clientId.trim(), envId, scopes);
      setClientId("");
      setIssuedToken({
        token: res.token,
        clientId: res.agent.client_id,
        envName: res.agent.environment_name ?? selectedEnv?.name ?? "pilot-shadow",
      });
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Agent registration failed");
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Agent Identities</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = (session.roles ?? [session.role]).some((r) => r === "org_owner" || r === "security_admin");

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Agent Identities &amp; Token Scopes</h1>
        <p className="text-xs text-slate-600 mt-0.5">
          Each external agent receives a dedicated least-privilege bearer token. Agents never receive target database
          credentials.
        </p>
      </div>

      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      {isAdmin && envs.length > 0 && (
        <form
          onSubmit={(e) => void handleRegister(e)}
          className="rounded-lg border border-slate-200 bg-white p-4 space-y-3"
        >
          <div className="text-sm font-semibold text-slate-900">Register scoped agent identity</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <input
              type="text"
              required
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="agent-support-triage"
              className="rounded border border-slate-300 px-3 py-1.5 font-mono"
            />
            <select
              aria-label="Target environment"
              value={envId}
              onChange={(e) => setEnvId(e.target.value)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5"
            >
              {envs.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="rounded bg-sky-700 px-3.5 py-1.5 font-medium text-white hover:bg-sky-800"
            >
              Register agent
            </button>
          </div>
          {issuedToken && (
            <div className="rounded border border-emerald-200 bg-emerald-50 p-3 space-y-2 text-xs text-emerald-950">
              <div className="font-semibold">
                Bearer token for <code>{issuedToken.clientId}</code> (shown once — stored hashed):
              </div>
              <pre className="overflow-x-auto rounded bg-slate-900 p-2.5 text-[11px] text-slate-100">
{`curl -X POST ${typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://handrail.example"}/v1/change-proposals \\
  -H "Authorization: Bearer ${issuedToken.token}" \\
  -H "Idempotency-Key: demo-req-1" \\
  -H "Content-Type: application/json" \\
  -d '{"action_name":"customer.set_support_tier","environment":"${issuedToken.envName}","parameters":{"customer_id":"cus_101","support_tier":"priority"},"reason":"VIP escalation","mode":"shadow"}'`}
              </pre>
            </div>
          )}
        </form>
      )}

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
                <td className="p-3 tabular-nums">{ag.expires_at}</td>
                <td className="p-3">
                  {ag.revoked_at ? (
                    <span className="text-rose-700 font-medium">Revoked</span>
                  ) : session.role !== "auditor" ? (
                    <button
                      type="button"
                      onClick={() => setRevokeId(ag.id)}
                      className="rounded border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
                    >
                      Revoke
                    </button>
                  ) : (
                    <span className="text-emerald-700">Active</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {delegations.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Attenuated Sub-Agent Delegations ({delegations.length})
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Delegate</th>
                  <th className="py-2 pr-3">Depth</th>
                  <th className="py-2 pr-3">Scopes</th>
                  <th className="py-2 pr-3">Call budget</th>
                  <th className="py-2 pr-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {delegations.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3 font-mono">{d.delegate_name}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {d.depth} / {d.max_depth}
                    </td>
                    <td className="py-2 pr-3 font-mono">{d.scopes.join(", ")}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {d.used_calls} / {d.max_calls}
                    </td>
                    <td className="py-2 pr-3">
                      {d.revoked_at ? (
                        <span className="text-rose-700 font-medium">Revoked</span>
                      ) : isAdmin ? (
                        <button
                          type="button"
                          onClick={() => void handleRevokeDelegation(d.id)}
                          className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                        >
                          Cascade revoke
                        </button>
                      ) : (
                        <span className="text-emerald-700">Active</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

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
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">test/fixtures/eval-tasks.json</code> plus{" "}
          <strong>108 red-team cases</strong>.
        </p>
        <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600">
          <li>Prompt injection resistance (authoritative typed arguments vs untrusted model rationale)</li>
          <li>Zero-match, broad-filter row cap, malformed JSON, and escalation refusal gates</li>
          <li>Live LLM adapters (OpenAI, Anthropic, Gemini, Ollama, vLLM) run only when explicitly invoked with keys</li>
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
        <h1 className="text-xl font-semibold text-slate-900">Evidence &amp; Audit Exports</h1>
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
      <h1 className="text-xl font-semibold text-slate-900">Evidence &amp; Audit Exports</h1>
      <div className="rounded border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
        <strong>Verification Boundary Disclosure:</strong> Audit hash chains detect retroactive modification within
        archived entries. External WORM checkpoint anchoring is required to detect privileged database tail rewrites.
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
  demoStatus,
  onSessionChange,
}: {
  session: SessionInfo | null;
  demoStatus: DemoStatusInfo | null;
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

  const handleQuickPersona = async (tId: string, user: string, pw: string) => {
    setErr(null);
    try {
      const s = await consoleApi.login(tId, user, pw);
      onSessionChange(s);
      setMsg(`Signed in as ${s.subject} (${s.role})`);
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Demo sign-in failed");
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
            Signed in as <strong>{session.subject}</strong> — Role:{" "}
            <span className="font-mono">{(session.roles ?? [session.role]).join(", ")}</span> — MFA Assurance:{" "}
            <strong>
              {session.synthetic_demo_mfa || (demoStatus?.enabled && session.mfa_verified)
                ? "Synthetic demo MFA (non-production)"
                : session.mfa_verified
                ? "Verified via IdP"
                : "Not verified"}
            </strong>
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
        <div className="space-y-4 max-w-xl">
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

          {demoStatus?.enabled && demoStatus.personas.length > 0 && !authConfig?.production_mode && (
            <div className="rounded-lg border border-sky-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Synthetic Demo Personas ({demoStatus.organization_name})
              </h2>
              <p className="text-xs text-slate-600">
                Select a local demo identity to explore organization administration, human approval, or read-only shadow
                observation.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {demoStatus.personas.map((p) => (
                  <button
                    key={`${p.tenant_id}:${p.username}`}
                    type="button"
                    onClick={() => void handleQuickPersona(p.tenant_id, p.username, p.password)}
                    className="rounded-md border border-slate-200 bg-slate-50 p-3 text-left hover:border-sky-400 hover:bg-sky-50"
                  >
                    <div className="text-xs font-semibold text-slate-900">{p.label}</div>
                    <div className="text-[11px] font-mono text-sky-800 mt-0.5">{p.role}</div>
                    <div className="text-[11px] text-slate-600 mt-1">{p.description}</div>
                  </button>
                ))}
              </div>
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
              <button type="submit" className="rounded bg-sky-700 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-800">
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

function ConsoleShell({
  session,
  unboundIdentity,
  identityOrgs,
  authChecked,
  demoStatus,
  onSessionChange,
  onRefreshIdentity,
  onRefreshDemo,
}: AuthGateProps) {
  const location = useLocation();

  const handleHeaderSwitch = async (tenantId: string) => {
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const updated = await consoleApi.me();
      onSessionChange(updated);
      await onRefreshIdentity();
    } catch {
      // Ignore header switch failure; user can inspect errors on Organization page.
    }
  };

  return (
    <div className="min-h-screen bg-[#f5f7fa] text-[#0f1c2e] flex flex-col overflow-x-hidden">
      <header className="min-h-14 border-b border-[#dce3ec] bg-white px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0 font-semibold text-[#0f1c2e]">
          <ShieldAlert className="w-5 h-5 text-[#0b5cad]" />
          <span>Handrail</span>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {session?.role === "auditor"
              ? "SHADOW-ONLY OBSERVER"
              : demoStatus?.enabled
              ? "Synthetic Demo Console"
              : "Control Plane Console"}
          </span>
          {session && identityOrgs.length > 1 && (
            <select
              aria-label="Active organization"
              value={session.tenant_id}
              onChange={(e) => void handleHeaderSwitch(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-normal text-slate-800"
            >
              {identityOrgs.map((org) => (
                <option key={org.tenant_id} value={org.tenant_id}>
                  {org.organization_name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-600">
          {session ? (
            <span className="inline-flex items-center gap-1 text-emerald-800 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="break-all">
                {session.subject} ({session.role})
              </span>
            </span>
          ) : unboundIdentity?.authenticated ? (
            <span className="inline-flex items-center gap-1 text-sky-800 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{unboundIdentity.subject} (select organization)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-800">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Unauthenticated
            </span>
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-w-0">
        <aside className="w-full md:w-56 border-b md:border-b-0 md:border-r border-[#dce3ec] bg-white p-3 sm:p-4">
          <nav aria-label="Main navigation" className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium ${
                    active ? "bg-sky-50 text-[#0b5cad]" : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl">
          {!session && unboundIdentity?.authenticated && location.pathname !== "/settings" ? (
            <OnboardingGate
              identity={unboundIdentity}
              onBound={(bound) => {
                onSessionChange(bound);
                void onRefreshIdentity();
              }}
              onLogout={() => {
                void consoleApi.logout().then(() => {
                  onSessionChange(null);
                  void onRefreshIdentity();
                });
              }}
            />
          ) : (
            <Routes>
              <Route
                path="/"
                element={
                  <OverviewPage
                    session={session}
                    authChecked={authChecked}
                    demoStatus={demoStatus}
                    onRefreshDemo={onRefreshDemo}
                  />
                }
              />
              <Route
                path="/approvals"
                element={
                  <ApprovalsPage session={session} demoStatus={demoStatus} onRefreshDemo={onRefreshDemo} />
                }
              />
              <Route
                path="/actions"
                element={
                  <ActionsPage session={session} demoStatus={demoStatus} onRefreshDemo={onRefreshDemo} />
                }
              />
              <Route path="/policies" element={<PoliciesPage session={session} />} />
              <Route path="/systems" element={<SystemsPage session={session} />} />
              <Route path="/agents" element={<AgentsPage session={session} />} />
              <Route
                path="/organization"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route
                path="/invitations/accept"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route path="/evaluations" element={<EvaluationsPage />} />
              <Route path="/evidence" element={<EvidencePage session={session} />} />
              <Route
                path="/settings"
                element={
                  <SettingsPage session={session} demoStatus={demoStatus} onSessionChange={onSessionChange} />
                }
              />
            </Routes>
          )}
        </main>
      </div>
    </div>
  );
}

export default function App({ initialEntries }: { initialEntries?: string[] } = {}) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [unboundIdentity, setUnboundIdentity] = useState<IdentitySessionInfo | null>(null);
  const [identityOrgs, setIdentityOrgs] = useState<IdentityOrganizationInfo[]>([]);
  const [authChecked, setAuthChecked] = useState(false);
  const [demoStatus, setDemoStatus] = useState<DemoStatusInfo | null>(null);

  const refreshDemo = useCallback(async () => {
    const status = await consoleApi.getDemoStatus();
    setDemoStatus(status);
  }, []);

  const refreshIdentity = useCallback(async () => {
    try {
      const s = await consoleApi.me();
      setSession(s);
      setUnboundIdentity(null);
      try {
        const discovered = await consoleApi.listIdentityOrganizations();
        setIdentityOrgs(Array.isArray(discovered.organizations) ? discovered.organizations : []);
      } catch {
        setIdentityOrgs([]);
      }
    } catch {
      setSession(null);
      setIdentityOrgs([]);
      try {
        const ident = await consoleApi.identity();
        setUnboundIdentity(ident.authenticated ? ident : null);
      } catch {
        setUnboundIdentity(null);
      }
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void refreshIdentity();
    void refreshDemo();
  }, [refreshIdentity, refreshDemo]);

  const handleSessionChange = (next: SessionInfo | null) => {
    setSession(next);
    if (next) {
      setUnboundIdentity(null);
      void consoleApi
        .listIdentityOrganizations()
        .then((d) => setIdentityOrgs(Array.isArray(d.organizations) ? d.organizations : []))
        .catch(() => setIdentityOrgs([]));
    } else {
      setIdentityOrgs([]);
      setUnboundIdentity(null);
    }
  };

  if (initialEntries) {
    return (
      <MemoryRouter initialEntries={initialEntries}>
        <ConsoleShell
          session={session}
          unboundIdentity={unboundIdentity}
          identityOrgs={identityOrgs}
          authChecked={authChecked}
          demoStatus={demoStatus}
          onSessionChange={handleSessionChange}
          onRefreshIdentity={refreshIdentity}
          onRefreshDemo={refreshDemo}
        />
      </MemoryRouter>
    );
  }

  return (
    <BrowserRouter>
      <ConsoleShell
        session={session}
        unboundIdentity={unboundIdentity}
        identityOrgs={identityOrgs}
        authChecked={authChecked}
        demoStatus={demoStatus}
        onSessionChange={handleSessionChange}
        onRefreshIdentity={refreshIdentity}
        onRefreshDemo={refreshDemo}
      />
    </BrowserRouter>
  );
}
