import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Lock, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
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
import { ExecutionInspector } from "../components/ExecutionInspector";
import { canReviewProposals, isReadOnlyObserver } from "../lib/rbac";

export function ApprovalsPage({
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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [modalAction, setModalAction] = useState<"approve" | "reject" | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await consoleApi.listProposals("PENDING_REVIEW");
      const items = Array.isArray(res?.proposals) ? res.proposals : [];
      setQueue(items);
      setSelectedId((prev) => {
        if (items.length === 0) return null;
        if (prev && items.some((p) => p.id === prev)) return prev;
        return items[0].id;
      });
      if (items.length === 0) {
        setDetail(null);
        setEventsData(null);
        setDetailError(null);
        setEventsError(null);
      }
    } catch (e: unknown) {
      setLoadError(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load approval queue");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!selectedId || !session) {
      setDetail(null);
      setEventsData(null);
      setDetailError(null);
      setEventsError(null);
      return;
    }
    let active = true;
    setDetail(null);
    setEventsData(null);
    setDetailError(null);
    setEventsError(null);
    void consoleApi
      .getProposal(selectedId)
      .then((d) => {
        if (active) {
          setDetail(d);
          setDetailError(null);
        }
      })
      .catch((e: unknown) => {
        if (active) {
          setDetail(null);
          setDetailError(
            e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load proposal details"
          );
        }
      });
    void consoleApi
      .getProposalEvents(selectedId)
      .then((ev) => {
        if (active) {
          setEventsData(ev);
          setEventsError(null);
        }
      })
      .catch((e: unknown) => {
        if (active) {
          setEventsData(null);
          setEventsError(
            e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load proposal audit events"
          );
        }
      });
    return () => {
      active = false;
    };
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
          const dispatch = await consoleApi
            .triggerDemoScenario("dispatch_apply", detail.proposal.id)
            .then(
              (result) => result.summary,
              () => "Dispatch could not be confirmed. Check the action timeline."
            );
          await onRefreshDemo();
          setNotice(`Approved proposal ${detail.proposal.id}. ${dispatch}`);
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

  const isObserver = isReadOnlyObserver(session);
  const canReview = canReviewProposals(session);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#0b5cad]" />
            Approvals Queue
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
            Human approvals cryptographically bind to the exact redacted diff digest, policy version, requester
            separation of duties, and fresh reviewer MFA. Shadow-only environments never enter the write approval queue.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadQueue()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {/* Role / MFA / Demo boundary banner */}
      {demoStatus?.enabled ? (
        <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            <strong>Synthetic local demo queue:</strong> Proposals here target disposable local SQLite rows only.
            Customer production writes remain disabled by Gate G7.
          </span>
        </div>
      ) : (
        <div className="rounded-md border border-sky-200 bg-sky-50/70 px-3.5 py-2.5 text-xs text-sky-950 flex items-center gap-2">
          <Lock className="w-4 h-4 text-sky-700 shrink-0" />
          <span>
            <strong>Shadow-only customer mode:</strong> Customer shadow proposals are evaluated in{" "}
            <Link to="/actions" className="underline font-medium">
              Actions
            </Link>{" "}
            with zero target mutations. Write approvals require a separately authorized Gate G7 deployment.
          </span>
        </div>
      )}

      {!canReview && (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700">
          You are signed in with role <code>{(session.roles ?? [session.role]).join(", ")}</code>.{" "}
          {isObserver
            ? "Auditors can inspect pending items in read-only mode; approving or rejecting requires the reviewer role and fresh MFA."
            : "Approving or rejecting proposals requires the reviewer, security_admin, or org_owner role."}
        </div>
      )}

      {canReview && !session.mfa_verified && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
          Your current session does not carry verified MFA assurance. Server-side approval requires fresh MFA step-up.
        </div>
      )}

      {loadError && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {loadError}
        </div>
      )}
      {detailError && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          Proposal details unavailable: {detailError}
        </div>
      )}
      {eventsError && (
        <div role="alert" className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Proposal audit events unavailable: {eventsError}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {notice}
        </div>
      )}

      {loading ? (
        <p role="status" className="text-sm text-slate-500">
          Loading pending proposals...
        </p>
      ) : queue.length === 0 ? (
        <div className="rounded-lg border border-[#dce3ec] bg-white p-8 text-center space-y-2">
          <div className="text-sm font-medium text-slate-900">No pending proposals await human review</div>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Shadow-only proposals record their policy decision directly without requiring write approval. Inspect all
            observed and completed proposals in{" "}
            <Link to="/actions" className="text-[#0b5cad] underline font-medium">
              Actions
            </Link>
            .
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-lg border border-[#dce3ec] bg-white divide-y divide-slate-100">
            {queue.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`w-full text-left p-3.5 hover:bg-slate-50 space-y-1.5 ${
                  selectedId === p.id ? "bg-sky-50/80 ring-1 ring-inset ring-sky-200" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-900">{p.action_name}</span>
                  <StatusBadge status={p.status} />
                </div>
                <div className="font-mono text-[11px] text-slate-700 truncate">
                  {JSON.stringify(p.parameters)}
                </div>
                <div className="text-xs text-slate-600 truncate">{p.reason || "No requester rationale"}</div>
                <div className="text-[11px] font-mono text-slate-500 flex flex-wrap justify-between gap-1">
                  <span>agent:{p.agent_id.slice(0, 8)}</span>
                  <span>exp:{p.expires_at.slice(11, 19)}Z</span>
                </div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2 rounded-lg border border-[#dce3ec] bg-white p-5">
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
            ? `Bind a single-use SignedApprovalArtifact to preview digest ${detail?.proposal.preview_digest ?? ""}. If the policy or target record changes before execution, Handrail rejects the write as stale.`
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
