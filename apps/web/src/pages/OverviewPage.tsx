import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Play } from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type DemoStatusInfo,
  type EnvironmentInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { ActivationChecklist } from "../components/ActivationChecklist";
import { canManageSecurity, canTriggerDemo } from "../lib/rbac";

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

  const runDemoScenario = async (scenario: "shadow" | "live_approval" | "policy_deny" | "no_op" | "stale_version" | "lost_ack") => {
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

      {session && canManageSecurity(session) && <ActivationChecklist />}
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

      {session && demoStatus?.enabled && canTriggerDemo(session) && (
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
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("stale_version")}
                className="rounded border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-950 disabled:opacity-50">
                Prepare stale version
              </button>
              <button type="button" disabled={demoBusy} onClick={() => void runDemoScenario("lost_ack")}
                className="rounded border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-950 disabled:opacity-50">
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
                  Policy v{env.active_policy_version ?? "--"} | Registered Edges: {env.edges?.length ?? 0} |{" "}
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
