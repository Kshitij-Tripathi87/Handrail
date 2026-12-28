import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Play, RefreshCw } from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type DemoStatusInfo,
  type EdgeCredentialInfo,
  type EdgeGatewayInfo,
  type EnvironmentInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { ActivationChecklist } from "../components/ActivationChecklist";
import { DeploymentBoundaryBanner } from "../components/DeploymentBoundaryBanner";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { assessEdgeConnection } from "../lib/edgeStatus";
import { canTriggerDemo } from "../lib/rbac";

export function OverviewPage({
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
  const [edgeGateways, setEdgeGateways] = useState<EdgeGatewayInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
  const [health, setHealth] = useState<string>("checking");
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [hasEdgeInventory, setHasEdgeInventory] = useState(false);
  const [edgeInventoryError, setEdgeInventoryError] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    void consoleApi
      .health()
      .then((h) => setHealth(h.status))
      .catch(() => setHealth("unreachable"));

    if (!session) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const edgeRequest = consoleApi.listEdges().then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const })
      );
      const [pRes, eRes, edgeRes] = await Promise.all([
        consoleApi.listProposals(),
        consoleApi.listEnvironments(),
        edgeRequest,
      ]);
      setProposals(Array.isArray(pRes?.proposals) ? pRes.proposals : []);
      setEnvs(Array.isArray(eRes?.environments) ? eRes.environments : []);
      if (edgeRes.ok) {
        setEdgeGateways(Array.isArray(edgeRes.value?.gateways) ? edgeRes.value.gateways : []);
        setEdgeCreds(Array.isArray(edgeRes.value?.credentials) ? edgeRes.value.credentials : []);
        setHasEdgeInventory(true);
        setEdgeInventoryError(false);
      } else {
        // Keep the last known Edge inventory, but never present it as freshly checked.
        setEdgeInventoryError(true);
      }
      setLastRefreshed(new Date().toISOString());
      setHasLoaded(true);
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Failed to load Control Plane data");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const runDemoScenario = async (
    scenario: "shadow" | "live_approval" | "policy_deny" | "no_op" | "stale_version" | "lost_ack"
  ) => {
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
  const metricValue = (value: number) =>
    !session ? "--" : hasLoaded ? value : loading ? "…" : "—";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Overview</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Activation readiness, environment safety boundaries, Edge heartbeats, and agent proposal activity.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            Health: <strong className={health === "ok" ? "text-emerald-700" : "text-amber-700"}>{health}</strong>
            {lastRefreshed ? ` · Refreshed ${lastRefreshed.slice(11, 19)}Z` : ""}
          </span>
          {session && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          )}
        </div>
      </div>

      {authChecked && !session && <UnauthenticatedBanner />}

      {session && <DeploymentBoundaryBanner isDemo={Boolean(demoStatus?.enabled)} />}

      {session && <ActivationChecklist session={session} />}

      {session && !hasLoaded && loading && (
        <div role="status" className="rounded border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
          Loading overview data…
        </div>
      )}

      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          <strong>{hasLoaded ? "Refresh failed. Showing the last successfully loaded snapshot." : "Overview data is unavailable."}</strong>{" "}
          {err}
          {hasLoaded ? " Refresh the page to retry." : " Refresh to retry."}
        </div>
      )}
      {demoNotice && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
          {demoNotice}
        </div>
      )}

      {session && demoStatus?.enabled && canTriggerDemo(session) && (
        <section className="rounded-lg border border-amber-200 bg-amber-50/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Play className="w-4 h-4 text-amber-700" />
                Interactive Synthetic Demo Runner (Disposable Local Target)
              </h2>
              <p className="text-xs text-slate-700">
                Triggers real scoped agent HTTP proposals through the local synthetic Edge Gateway against disposable
                local SQLite customer rows. Separate from shadow-only customer pilots.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("shadow")}
                className="rounded bg-[#0b5cad] px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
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
                onClick={() => void runDemoScenario("stale_version")}
                className="rounded border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-amber-50 disabled:opacity-50"
              >
                Prepare stale version
              </button>
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => void runDemoScenario("lost_ack")}
                className="rounded border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-amber-50 disabled:opacity-50"
              >
                Prepare lost acknowledgement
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
                className="rounded border border-amber-300 bg-amber-100/70 px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-amber-100 disabled:opacity-50"
              >
                Reset synthetic target
              </button>
            </div>
          </div>
          {demoStatus.target_customers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-800">
              <span className="text-slate-700 font-sans font-medium">Disposable target rows:</span>
              {demoStatus.target_customers.map((c) => (
                <span key={c.customer_id} className="rounded bg-white border border-amber-200 px-2 py-0.5">
                  {c.customer_id}={c.support_tier} (v{c.version})
                </span>
              ))}
              {demoStatus.dataset_digest && (
                <span className="text-[11px] text-slate-500">sha256:{demoStatus.dataset_digest.slice(0, 12)}</span>
              )}
            </div>
          )}
        </section>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Link to="/actions" className="rounded-lg border border-[#dce3ec] bg-white p-4 hover:border-sky-300 transition-colors">
          <div className="text-xs font-medium text-slate-500">Shadow Evaluated (No Write)</div>
          <div className="mt-1 text-2xl font-semibold text-sky-800 tabular-nums">{metricValue(shadowCount)}</div>
        </Link>
        <Link to="/approvals" className="rounded-lg border border-[#dce3ec] bg-white p-4 hover:border-amber-300 transition-colors">
          <div className="text-xs font-medium text-slate-500">Pending Review</div>
          <div className="mt-1 text-2xl font-semibold text-amber-700 tabular-nums">
            {metricValue(count("PENDING_REVIEW"))}
          </div>
        </Link>
        <Link to="/actions" className="rounded-lg border border-[#dce3ec] bg-white p-4 hover:border-emerald-300 transition-colors">
          <div className="text-xs font-medium text-slate-500">Applied Changes</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-700 tabular-nums">
            {metricValue(count("APPLIED"))}
          </div>
        </Link>
        <Link to="/actions" className="rounded-lg border border-[#dce3ec] bg-white p-4 hover:border-indigo-300 transition-colors">
          <div className="text-xs font-medium text-slate-500">Needs Reconciliation</div>
          <div className="mt-1 text-2xl font-semibold text-indigo-700 tabular-nums">
            {metricValue(reconCount)}
          </div>
        </Link>
        <Link to="/actions" className="rounded-lg border border-[#dce3ec] bg-white p-4 hover:border-rose-300 transition-colors">
          <div className="text-xs font-medium text-slate-500">Stale / Undo Blocked</div>
          <div className="mt-1 text-2xl font-semibold text-rose-700 tabular-nums">
            {metricValue(count("STALE") + count("UNDO_BLOCKED"))}
          </div>
        </Link>
      </div>

      {session && hasLoaded && envs.length === 0 && (
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2">
          <h2 className="text-sm font-semibold text-slate-900">Protected Environments &amp; Edge Posture</h2>
          <p className="text-xs text-slate-600">
            No protected environments are configured for this organization yet. Create a shadow-only environment in Systems to begin safely.
          </p>
          <Link to="/systems" className="text-xs font-medium text-[#0b5cad] hover:underline">
            Open Systems
          </Link>
        </section>
      )}

      {session && hasLoaded && envs.length > 0 && (
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Protected Environments &amp; Edge Posture</h2>
            <Link to="/systems" className="text-xs font-medium text-[#0b5cad] hover:underline">
              Manage systems
            </Link>
          </div>
          {edgeInventoryError && (
            <div role="status" className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              {hasEdgeInventory
                ? "Edge inventory refresh failed. Showing the last successfully loaded Edge snapshot."
                : "Edge inventory is unavailable. Edge health is unknown until it can be loaded."} Refresh to retry.
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {envs.map((env) => {
              const envEdges = edgeGateways.filter((gateway) => gateway.environment_id === env.id);
              const healthyCount = envEdges.filter((gw) => {
                const cred = edgeCreds.find((c) => c.edge_id === gw.id);
                return assessEdgeConnection({
                  gateway: gw,
                  credential: cred,
                  activePolicyVersion: env.active_policy_version,
                }).healthy;
              }).length;

              return (
                <div key={env.id} className="rounded-md border border-slate-200 p-3.5 text-sm space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1 font-medium">
                    <Link
                      to={`/systems?environment=${encodeURIComponent(env.id)}`}
                      className="font-mono text-slate-900 hover:text-[#0b5cad] hover:underline"
                    >
                      {env.name}
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-medium ${
                          env.write_enabled ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900"
                        }`}
                      >
                        {env.write_enabled ? "WRITE-ENABLED" : "SHADOW-ONLY (ZERO WRITES)"}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-medium ${
                          env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                        }`}
                      >
                        {env.kill_switch_state ? "KILL SWITCH ACTIVE" : "Stop inactive"}
                      </span>
                    </div>
                  </div>
                  <div className="text-xs text-slate-600 tabular-nums">
                    Policy v{env.active_policy_version ?? "--"} ·{" "}
                    {hasEdgeInventory
                      ? <>Recent-heartbeat Edges: {healthyCount} / {envEdges.length} registered</>
                      : "Edge inventory unavailable"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {env.write_enabled
                      ? "Human approval with exact diff binding enforced before dispatch."
                      : "Read-only database boundary enforced; APPLY and UNDO are disabled server-side."}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {session && (
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent Agent Proposals</h2>
            <Link to="/actions" className="text-xs font-medium text-[#0b5cad] hover:underline">
              Open full ledger
            </Link>
          </div>
          {!hasLoaded ? (
            <div role={loading ? "status" : "alert"} className="rounded border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              {loading ? "Loading recent agent proposals…" : "Proposal activity could not be loaded. Refresh to retry."}
            </div>
          ) : proposals.length === 0 ? (
            <div className="rounded border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              No proposals received yet. Follow the setup checklist above to enroll your Edge, register an agent, and
              submit your first shadow proposal.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {proposals.slice(0, 6).map((p) => (
                <div key={p.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                      className="font-mono font-medium text-slate-900 hover:text-[#0b5cad] hover:underline"
                    >
                      {p.action_name}
                    </Link>{" "}
                    <span className="text-slate-500">({p.mode})</span>
                    {p.reason && <span className="ml-2 text-slate-600">{p.reason}</span>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    <Link
                      to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                      className="text-xs font-medium text-[#0b5cad] hover:underline"
                    >
                      Inspect
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
