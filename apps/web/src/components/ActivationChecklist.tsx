import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  RefreshCw,
  Users,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type EdgeCredentialInfo,
  type EdgeGatewayInfo,
  type EnvironmentInfo,
  type OrganizationInvitationInfo,
  type OrganizationMemberInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { assessEdgeConnection } from "../lib/edgeStatus";
import { canManageSecurity } from "../lib/rbac";

interface SetupSnapshot {
  environments: EnvironmentInfo[];
  agents: AgentInfo[];
  gateways: EdgeGatewayInfo[];
  credentials: EdgeCredentialInfo[];
  proposals: ProposalSummary[];
  members: OrganizationMemberInfo[];
  invitations: OrganizationInvitationInfo[];
}

interface ChecklistStep {
  id: string;
  label: string;
  done: boolean;
  optional?: boolean;
  blocked?: boolean;
  stateLabel: string;
  tone: "emerald" | "sky" | "amber" | "rose" | "slate";
  detail: string;
  roleHint?: string;
  to: string;
  actionLabel: string;
}

async function loadSetupSnapshot(tenantId: string): Promise<SetupSnapshot> {
  const [envRes, agentRes, edgeRes, propRes, memRes, invRes] = await Promise.all([
    consoleApi.listEnvironments(),
    consoleApi.listAgents(),
    consoleApi.listEdges(),
    consoleApi.listProposals(),
    consoleApi.listMembers(tenantId).catch(() => ({ members: [] as OrganizationMemberInfo[], nextCursor: null })),
    consoleApi.listInvitations(tenantId).catch(() => ({ invitations: [] as OrganizationInvitationInfo[], nextCursor: null })),
  ]);
  return {
    environments: Array.isArray(envRes?.environments) ? envRes.environments : [],
    agents: Array.isArray(agentRes?.agents) ? agentRes.agents : [],
    gateways: Array.isArray(edgeRes?.gateways) ? edgeRes.gateways : [],
    credentials: Array.isArray(edgeRes?.credentials) ? edgeRes.credentials : [],
    proposals: Array.isArray(propRes?.proposals) ? propRes.proposals : [],
    members: Array.isArray(memRes?.members) ? memRes.members : [],
    invitations: Array.isArray(invRes?.invitations) ? invRes.invitations : [],
  };
}

function pillClasses(tone: ChecklistStep["tone"]): string {
  switch (tone) {
    case "emerald":
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "sky":
      return "bg-sky-100 text-sky-900 border-sky-200";
    case "amber":
      return "bg-amber-100 text-amber-950 border-amber-200";
    case "rose":
      return "bg-rose-100 text-rose-900 border-rose-200";
    default:
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

export function ActivationChecklist({ session }: { session: SessionInfo }) {
  const [data, setData] = useState<SetupSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState("");
  const [expandedWhenDone, setExpandedWhenDone] = useState(false);

  const isAdmin = canManageSecurity(session);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snapshot = await loadSetupSnapshot(session.tenant_id);
      setData(snapshot);
    } catch (ex: unknown) {
      setError(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Setup status unavailable");
    } finally {
      setLoading(false);
    }
  }, [session.tenant_id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const now = Date.now();
  const shadowEnvs = data?.environments.filter((env) => env.write_enabled === false) ?? [];
  const env =
    shadowEnvs.find((item) => item.id === selection) ??
    shadowEnvs.find((item) => item.name === "pilot-shadow") ??
    shadowEnvs[0];

  const envCreds = data?.credentials.filter((item) => item.environment_id === env?.id) ?? [];
  const activeCreds = envCreds.filter((item) => !item.revoked_at && Date.parse(item.expires_at) > now);
  const envGateways = data?.gateways.filter((item) => item.environment_id === env?.id) ?? [];

  // Match the most recent heartbeat belonging to an active, unrevoked credential
  const activeHeartbeatGateway = envGateways
    .filter((gw) => activeCreds.some((cred) => cred.edge_id === gw.id) && gw.last_heartbeat_at)
    .sort((a, b) => String(b.last_heartbeat_at).localeCompare(String(a.last_heartbeat_at)))[0];

  const matchingCred = activeHeartbeatGateway
    ? activeCreds.find((c) => c.edge_id === activeHeartbeatGateway.id)
    : activeCreds[0] ?? envCreds[0];

  const edgeAssessment = assessEdgeConnection({
    gateway: activeHeartbeatGateway,
    credential: matchingCred,
    activePolicyVersion: env?.active_policy_version,
    now,
  });

  const activeAgent = data?.agents.find(
    (item) =>
      item.environment_id === env?.id &&
      !item.revoked_at &&
      Date.parse(item.expires_at) > now &&
      item.scopes.includes("propose")
  );

  const inspectedShadowProposal = data?.proposals.find(
    (item) => item.environment_id === env?.id && item.mode === "shadow" && Boolean(item.preview_digest)
  );
  const pendingShadowProposal = !inspectedShadowProposal
    ? data?.proposals.find((item) => item.environment_id === env?.id && item.mode === "shadow")
    : undefined;

  const teamInvited = (data?.members.length ?? 0) >= 2 || (data?.invitations.length ?? 0) > 0;
  const query = env ? `?environment=${encodeURIComponent(env.id)}` : "";

  const envReady = Boolean(env && (env.active_policy_version ?? 0) >= 1 && !env.kill_switch_state);
  const envBlocked = Boolean(env?.kill_switch_state);

  const edgeDetail = (() => {
    if (edgeAssessment.state === "connected") {
      return `Recent heartbeat · ${activeHeartbeatGateway?.last_heartbeat_at} (policy bundle v${activeHeartbeatGateway?.bundle_version}).`;
    }
    if (edgeAssessment.state === "waiting_heartbeat") {
      return "Waiting for first heartbeat. Start the enrolled Edge container on your network and verify outbound HTTPS connectivity, then refresh.";
    }
    if (edgeAssessment.state === "revoked" || edgeAssessment.state === "expired") {
      return "Credential expired or revoked. Enroll a replacement credential in Systems and update your Edge secret store.";
    }
    if (edgeAssessment.state === "stale_policy") {
      return edgeAssessment.detail;
    }
    if (edgeAssessment.state === "stale_heartbeat") {
      return `${edgeAssessment.label} · ${activeHeartbeatGateway?.last_heartbeat_at}. Check the Edge process and outbound connection, then refresh.`;
    }
    return isAdmin
      ? "Enroll an outbound-only Edge in Systems, then deploy it inside your network with read-only target access."
      : "No Edge has checked in yet. Ask an organization owner or security admin to enroll and start an Edge.";
  })();

  const requiredSteps: ChecklistStep[] = [
    {
      id: "org",
      label: "Organization membership active",
      done: true,
      stateLabel: "Confirmed",
      tone: "emerald",
      detail: `Signed in as ${session.subject} (${(session.roles ?? [session.role]).join(", ")}).`,
      to: "/organization",
      actionLabel: "View organization",
    },
    {
      id: "env",
      label: "Select a shadow environment",
      done: envReady,
      blocked: envBlocked,
      stateLabel: envBlocked ? "Blocked (kill switch)" : envReady ? "Confirmed" : "Pending",
      tone: envBlocked ? "rose" : envReady ? "emerald" : "amber",
      detail: envBlocked
        ? `Environment '${env?.name}' has its emergency kill switch active. Clear the kill switch in Systems before sending proposals.`
        : env
        ? `${env.name} — shadow-only (zero customer writes), active policy v${env.active_policy_version ?? "unavailable"}.`
        : "No shadow-only environment found. Create one in Systems to establish a safe observation boundary.",
      roleHint: !envReady && !isAdmin ? "Requires org_owner or security_admin" : undefined,
      to: `/systems${query}`,
      actionLabel: env ? "Inspect environment" : isAdmin ? "Create environment" : "View systems",
    },
    {
      id: "edge",
      label: "Connect your Edge",
      done: edgeAssessment.healthy,
      blocked: edgeAssessment.state === "revoked" || edgeAssessment.state === "expired",
      stateLabel: edgeAssessment.healthy ? "Confirmed" : edgeAssessment.label,
      tone: edgeAssessment.healthy ? "emerald" : edgeAssessment.tone,
      detail: edgeDetail,
      roleHint: !edgeAssessment.healthy && !isAdmin ? "Requires org_owner or security_admin" : undefined,
      to: `/systems${query}`,
      actionLabel: !isAdmin
        ? "View Edge status"
        : edgeAssessment.state === "not_configured" ||
          edgeAssessment.state === "revoked" ||
          edgeAssessment.state === "expired"
        ? "Enroll Edge"
        : "Check Edge status",
    },
    {
      id: "agent",
      label: "Register an agent",
      done: Boolean(activeAgent),
      stateLabel: activeAgent ? "Confirmed" : "Pending",
      tone: activeAgent ? "emerald" : "slate",
      detail: activeAgent
        ? `Active agent '${activeAgent.client_id}' scoped to [${activeAgent.scopes.join(", ")}] (expires ${activeAgent.expires_at}).`
        : isAdmin
        ? "Issue a dedicated environment-scoped bearer token in Agents and store it in your agent's secret manager."
        : "No active agent token is registered for this shadow environment yet. Ask an organization owner or security admin to register one.",
      roleHint: !activeAgent && !isAdmin ? "Requires org_owner or security_admin" : undefined,
      to: `/agents${query}`,
      actionLabel: activeAgent ? "View SDK quickstart" : isAdmin ? "Register agent" : "View agents",
    },
    {
      id: "proposal",
      label: inspectedShadowProposal ? "Inspect shadow result" : "Send a shadow proposal",
      done: Boolean(inspectedShadowProposal),
      stateLabel: inspectedShadowProposal
        ? "Confirmed"
        : pendingShadowProposal
        ? "Awaiting Edge preview"
        : "Pending",
      tone: inspectedShadowProposal ? "emerald" : pendingShadowProposal ? "amber" : "slate",
      detail: inspectedShadowProposal
        ? `Proposal ${inspectedShadowProposal.id.slice(0, 8)} evaluated with redacted preview and zero target writes.`
        : pendingShadowProposal
        ? `Proposal ${pendingShadowProposal.id.slice(0, 8)} was received and is waiting for your Edge to return its read-only preview.`
        : "Run the TypeScript or Python SDK quickstart with an approved test customer ID to observe your first policy decision.",
      to: inspectedShadowProposal
        ? `/actions?proposal=${encodeURIComponent(inspectedShadowProposal.id)}`
        : pendingShadowProposal
        ? `/actions?proposal=${encodeURIComponent(pendingShadowProposal.id)}`
        : `/agents${query}`,
      actionLabel: inspectedShadowProposal
        ? "Inspect shadow result"
        : pendingShadowProposal
        ? "View pending proposal"
        : "Open SDK quickstart",
    },
  ];

  const completedRequired = requiredSteps.filter((s) => s.done).length;
  const allRequiredDone = completedRequired === requiredSteps.length;
  const nextStep = requiredSteps.find((s) => !s.done);

  if (allRequiredDone && !expandedWhenDone) {
    return (
      <section
        aria-label="First shadow proposal"
        className="console-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[12.5px]"
      >
        <div className="flex items-center gap-2 text-ink-secondary min-w-0">
          <CheckCircle2 className="w-4 h-4 text-status-ok shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span className="truncate">
            Shadow pipeline active on <code className="text-ink">{env?.name}</code> ({completedRequired} of{" "}
            {requiredSteps.length} required complete)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {inspectedShadowProposal && (
            <Link
              to={`/actions?proposal=${encodeURIComponent(inspectedShadowProposal.id)}`}
              className="font-medium text-accent-ink hover:underline"
            >
              Inspect shadow result
            </Link>
          )}
          <button
            type="button"
            onClick={() => setExpandedWhenDone(true)}
            className="inline-flex items-center gap-1 text-[12px] text-ink-muted hover:text-ink transition-colors"
          >
            <span>Show checklist</span>
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="First shadow proposal"
      className="console-card p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-[14px] font-medium text-ink">First shadow proposal</h2>
          {data && (
            <span className="rounded-full border border-hairline bg-surface-subtle px-2.5 py-0.5 text-[11.5px] font-medium text-ink-secondary tabular-nums">
              {completedRequired} / {requiredSteps.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {allRequiredDone && (
            <button
              type="button"
              onClick={() => setExpandedWhenDone(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink"
            >
              <span>Collapse</span>
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            aria-label="Refresh setup"
            disabled={loading}
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink disabled:opacity-50"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {error}. Use Refresh setup to retry.
        </div>
      ) : loading && !data ? (
        <p role="status" className="text-xs text-slate-500">
          Checking organization setup...
        </p>
      ) : (
        <>
          {shadowEnvs.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label htmlFor="checklist-shadow-env" className="font-medium text-slate-700">
                Shadow environment
              </label>
              <select
                id="checklist-shadow-env"
                value={env?.id ?? ""}
                onChange={(e) => setSelection(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-mono text-slate-800"
              >
                {shadowEnvs.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {allRequiredDone && !expandedWhenDone ? (
            <div className="rounded-md border border-emerald-200 bg-emerald-50/70 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-emerald-950">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  Shadow observation pipeline is operational on <code>{env?.name}</code>.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {inspectedShadowProposal && (
                  <Link
                    to={`/actions?proposal=${encodeURIComponent(inspectedShadowProposal.id)}`}
                    className="font-medium text-[#0b5cad] underline"
                  >
                    Inspect shadow result
                  </Link>
                )}
                <Link to="/organization" className="font-medium text-slate-700 underline">
                  {isAdmin ? "Invite reviewers and auditors" : "View team & roles"}
                </Link>
              </div>
            </div>
          ) : (
            <>
              <ol className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {requiredSteps.map((step, index) => {
                  const isNext = nextStep?.id === step.id;
                  const effectiveTone: ChecklistStep["tone"] = step.done
                    ? "emerald"
                    : step.blocked
                    ? "rose"
                    : isNext && step.tone === "slate"
                    ? "sky"
                    : step.tone;
                  const effectiveBadge = step.done
                    ? "Confirmed"
                    : step.stateLabel !== "Pending"
                    ? step.stateLabel
                    : isNext
                    ? "Next step"
                    : "Pending";

                  return (
                    <li
                      key={step.id}
                      className={`p-3.5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 ${
                        isNext ? "bg-sky-50/40" : "bg-white"
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="mt-0.5 shrink-0" aria-hidden="true">
                          {step.done ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                          ) : step.blocked ? (
                            <AlertTriangle className="w-4 h-4 text-rose-700" />
                          ) : effectiveTone === "amber" ? (
                            <Clock className="w-4 h-4 text-amber-700" />
                          ) : (
                            <Circle className="w-4 h-4 text-slate-400" />
                          )}
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-mono text-slate-400 tabular-nums">{index + 1}.</span>
                            <Link to={step.to} className="text-sm font-medium text-slate-900 hover:text-[#0b5cad] hover:underline">
                              {step.label}
                            </Link>
                            <span
                              className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${pillClasses(
                                effectiveTone
                              )}`}
                            >
                              {effectiveBadge}
                            </span>
                            {step.roleHint && (
                              <span className="text-[11px] text-amber-800 font-medium">{step.roleHint}</span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 leading-relaxed">{step.detail}</p>
                        </div>
                      </div>

                      <div className="sm:shrink-0 pl-6 sm:pl-0">
                        <Link
                          to={step.to}
                          className={`inline-block rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                            isNext && !step.roleHint
                              ? "bg-[#0b5cad] text-white hover:bg-sky-800"
                              : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          {step.actionLabel}
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ol>

              {/* Recommended / optional teammate step */}
              <div className="rounded-md border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0 text-slate-700">
                  <Users className="w-4 h-4 text-[#0b5cad] shrink-0" />
                  <span>
                    <strong className="text-slate-900">Recommended (optional):</strong>{" "}
                    {teamInvited
                      ? `${data?.members.length ?? 1} member(s) and ${data?.invitations.length ?? 0} invitation(s) configured.`
                      : "Invite separate reviewers, security administrators, and read-only auditors so governance does not depend on a single owner."}
                  </span>
                </div>
                <Link to="/organization" className="font-medium text-[#0b5cad] hover:underline shrink-0">
                  {isAdmin ? "Invite reviewers and auditors" : "View team & roles"}
                </Link>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
