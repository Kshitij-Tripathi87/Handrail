import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Clock, Lock, RefreshCw, ShieldAlert } from "lucide-react";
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
import { EmptyState, ErrorState, PageHeader } from "../components/ui/ConsolePrimitives";
import { canReviewProposals, isReadOnlyObserver } from "../lib/rbac";

function formatExpiryCountdown(expiresAt: string): { label: string; urgent: boolean; expired: boolean } {
  const ms = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(ms)) return { label: expiresAt.slice(11, 19) + "Z", urgent: false, expired: false };
  if (ms <= 0) return { label: "Expired", urgent: true, expired: true };
  const mins = Math.ceil(ms / 60_000);
  if (mins <= 15) return { label: `Expires in ${mins}m`, urgent: true, expired: false };
  if (mins < 120) return { label: `${mins}m left`, urgent: false, expired: false };
  const hours = Math.floor(mins / 60);
  return { label: `${hours}h left`, urgent: false, expired: false };
}

export function ApprovalsPage({
  session,
  demoStatus,
  activeEnvironmentId = "ALL",
  onRefreshDemo,
}: {
  session: SessionInfo | null;
  demoStatus: DemoStatusInfo | null;
  activeEnvironmentId?: string;
  onRefreshDemo: () => Promise<void>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedProposalId = searchParams.get("proposal");

  const [queue, setQueue] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(requestedProposalId);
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
      const envArg = activeEnvironmentId && activeEnvironmentId !== "ALL" ? activeEnvironmentId : undefined;
      const [res, envRes] = await Promise.all([
        consoleApi.listProposals("PENDING_REVIEW", envArg),
        consoleApi.listEnvironments().catch(() => ({ environments: [] as EnvironmentInfo[] })),
      ]);
      const items = Array.isArray(res?.proposals) ? res.proposals : [];
      setQueue(items);
      setEnvs(Array.isArray(envRes?.environments) ? envRes.environments : []);
      setSelectedId((prev) => {
        if (items.length === 0) return null;
        if (requestedProposalId && items.some((p) => p.id === requestedProposalId)) return requestedProposalId;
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
  }, [session, activeEnvironmentId, requestedProposalId]);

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
        <PageHeader title="Approvals" subtitle="Exact-action human authorization queue." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isObserver = isReadOnlyObserver(session);
  const canReview = canReviewProposals(session);
  const envNameById = new Map(envs.map((e) => [e.id, e.name]));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Approvals"
        subtitle="Human approvals cryptographically bind to the exact redacted diff digest, policy version, separation of duties, and fresh reviewer MFA. There is no bulk approve-all."
        meta={
          <span className="tabular-nums">
            {queue.length} proposal{queue.length === 1 ? "" : "s"} awaiting human review
          </span>
        }
        actions={
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadQueue()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      {/* Role / MFA / Demo boundary banner */}
      {demoStatus?.enabled ? (
        <div className="rounded-xl border border-[#fedf89] bg-[#fffaeb] px-4 py-2.5 text-[12.5px] text-[#b54708] flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[#dc6803] shrink-0" />
          <span>
            <strong>Synthetic local demo queue:</strong> Proposals here target disposable local SQLite rows only.
            Customer production writes remain disabled by Gate G7.
          </span>
        </div>
      ) : (
        <div className="rounded-xl border border-[#b2ddff] bg-[#eff8ff] px-4 py-2.5 text-[12.5px] text-[#175cd3] flex items-center gap-2">
          <Lock className="w-4 h-4 text-[#175cd3] shrink-0" />
          <span>
            <strong>Shadow-only customer mode:</strong> Customer shadow proposals are evaluated in{" "}
            <Link to="/actions" className="underline font-medium">
              Proposals &amp; Executions
            </Link>{" "}
            with zero target mutations. Write approvals require a separately authorized Gate G7 deployment.
          </span>
        </div>
      )}

      {!canReview && (
        <div className="rounded-xl border border-[#e4e7ec] bg-[#f9fafb] px-4 py-2.5 text-[12.5px] text-[#475467]">
          You are signed in with role <code>{(session.roles ?? [session.role]).join(", ")}</code>.{" "}
          {isObserver
            ? "Auditors can inspect pending items in read-only mode; approving or rejecting requires the reviewer role and fresh MFA."
            : "Approving or rejecting proposals requires the reviewer, security_admin, or org_owner role."}
        </div>
      )}

      {canReview && !session.mfa_verified && (
        <div className="rounded-xl border border-[#fedf89] bg-[#fffaeb] px-4 py-2.5 text-[12.5px] text-[#b54708]">
          Your current session does not carry verified MFA assurance. Server-side approval requires fresh MFA step-up.
        </div>
      )}

      {loadError && <ErrorState title="Approval queue unavailable." message={loadError} onRetry={() => void loadQueue()} />}
      {detailError && (
        <div role="alert" className="rounded-xl border border-[#fecdca] bg-[#fef3f2] px-4 py-2.5 text-[12.5px] text-[#b42318]">
          Proposal details unavailable: {detailError}
        </div>
      )}
      {eventsError && (
        <div role="alert" className="rounded-xl border border-[#fedf89] bg-[#fffaeb] px-4 py-2.5 text-[12.5px] text-[#b54708]">
          Proposal audit events unavailable: {eventsError}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-4 py-2.5 text-[12.5px] text-[#067647]">
          {notice}
        </div>
      )}

      {loading ? (
        <p role="status" className="text-[13px] text-[#667085]">
          Loading pending proposals...
        </p>
      ) : queue.length === 0 ? (
        <EmptyState
          title="No pending proposals await human review"
          description="Shadow-only proposals record their policy decision directly without requiring write approval. Inspect all observed and completed proposals in Proposals & Executions."
          action={
            <Link
              to="/actions"
              className="inline-flex items-center rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
            >
              Open Proposals &amp; Executions
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-4 console-card divide-y divide-[#f2f4f7] overflow-hidden self-start">
            <div className="px-4 py-3 border-b border-[#eaecf0] bg-[#f9fafb] flex items-center justify-between text-[12px] font-medium text-[#667085]">
              <span>Pending queue ({queue.length})</span>
              <span>Exact-action binding</span>
            </div>
            {queue.map((p) => {
              const expiry = formatExpiryCountdown(p.expires_at);
              const envName = envNameById.get(p.environment_id) ?? p.environment_id.slice(0, 8);
              const active = selectedId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(p.id);
                    const next = new URLSearchParams(searchParams);
                    next.set("proposal", p.id);
                    setSearchParams(next, { replace: true });
                  }}
                  className={`w-full text-left p-3.5 transition-colors space-y-1.5 ${
                    active ? "bg-[#eff4ff]/70 ring-1 ring-inset ring-[#b2ddff]" : "hover:bg-[#f9fafb]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12.5px] font-semibold text-[#101828] truncate">
                      {p.action_name}
                    </span>
                    <StatusBadge status={p.status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#475467]">
                    <span className="font-mono rounded bg-[#f2f4f7] px-1.5 py-0.5">{envName}</span>
                    <span>Policy v{p.policy_version}</span>
                    <span className="font-mono">agent:{p.agent_id.slice(0, 8)}</span>
                  </div>
                  <div className="font-mono text-[11px] text-[#475467] truncate">
                    {JSON.stringify(p.parameters)}
                  </div>
                  <div className="text-[12px] text-[#667085] truncate">
                    {p.reason || "No requester rationale"}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] font-mono tabular-nums">
                    <span className="text-[#667085]">{p.created_at.replace("T", " ").slice(0, 16)}Z</span>
                    <span
                      className={`inline-flex items-center gap-1 font-sans font-medium ${
                        expiry.urgent ? "text-[#b42318]" : "text-[#667085]"
                      }`}
                    >
                      <Clock className="w-3 h-3" aria-hidden="true" />
                      {expiry.label}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-8 console-card p-5">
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
              <div className="text-[13px] text-[#667085]">
                Select a proposal from the queue to inspect its exact preview diff, bound digest, and evidence.
              </div>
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
