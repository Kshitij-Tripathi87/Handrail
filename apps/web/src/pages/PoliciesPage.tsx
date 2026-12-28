import React, { useEffect, useState } from "react";
import {
  consoleApi,
  ConsoleApiError,
  type EnvironmentInfo,
  type PolicySimulationResult,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { canPublishPolicies } from "../lib/rbac";

export function PoliciesPage({ session }: { session: SessionInfo | null }) {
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
    let active = true;
    void consoleApi
      .listEnvironments()
      .then((r) => {
        if (!active) return;
        setEnvs(r.environments);
        if (r.environments.length > 0) {
          setSelectedEnvId(r.environments[0].id);
          setRulesText(JSON.stringify(r.environments[0].active_policy_rules ?? {}, null, 2));
        }
      })
      .catch((e: unknown) => {
        if (active) {
          setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load environments");
        }
      });
    return () => {
      active = false;
    };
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
        // Fall back to active server policy if draft JSON is incomplete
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

          {canPublishPolicies(session) && (
            <button
              type="submit"
              className="rounded bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
            >
              Publish Policy Version
            </button>
          )}
        </form>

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
