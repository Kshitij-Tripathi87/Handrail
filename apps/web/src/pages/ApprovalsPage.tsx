import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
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
      setQueue(res.proposals);
      setSelectedId((prev) => {
        if (res.proposals.length === 0) return null;
        if (prev && res.proposals.some((p) => p.id === prev)) return prev;
        return res.proposals[0].id;
      });
      if (res.proposals.length === 0) {
        setDetail(null);
        setEventsData(null);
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
    if (!selectedId || !session) return;
    let active = true;
    void consoleApi
      .getProposal(selectedId)
      .then((d) => {
        if (active) setDetail(d);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    void consoleApi
      .getProposalEvents(selectedId)
      .then((ev) => {
        if (active) setEventsData(ev);
      })
      .catch(() => {
        if (active) setEventsData(null);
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
          const dispatch = await consoleApi.triggerDemoScenario("dispatch_apply", detail.proposal.id)
            .then((result) => result.summary, () => "Dispatch could not be confirmed. Check the action timeline.");
          await onRefreshDemo();
          setNotice(
            `Approved proposal ${detail.proposal.id}. ${dispatch}`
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

      {loadError && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {loadError}
        </div>
      )}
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
