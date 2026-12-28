import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, Shield } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type EnvironmentInfo,
  type PolicySimulationResult,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { canPublishPolicies } from "../lib/rbac";

interface ParsedPolicyRule {
  action?: string;
  allowed_environments?: string[];
  max_rows_override?: number;
  decision?: string;
  approver_role?: string;
  approval_ttl_seconds?: number;
}

interface ParsedPolicySummary {
  policy_id?: string;
  default_decision?: string;
  valid_until?: string;
  rules?: ParsedPolicyRule[];
}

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
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const r = await consoleApi.listEnvironments();
      const environments = Array.isArray(r?.environments) ? r.environments : [];
      setEnvs(environments);
      if (environments.length > 0) {
        setSelectedEnvId((prev) => {
          const target = environments.find((e) => e.id === prev) ?? environments[0];
          setRulesText(JSON.stringify(target.active_policy_rules ?? {}, null, 2));
          return target.id;
        });
      }
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load environments");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Policies</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const selectedEnv = envs.find((x) => x.id === selectedEnvId);
  const activeSummary = (selectedEnv?.active_policy_rules ?? null) as ParsedPolicySummary | null;
  const allowPublish = canPublishPolicies(session);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setMsg(null);
    setErr(null);
    try {
      const parsed = JSON.parse(rulesText) as Record<string, unknown>;
      const res = await consoleApi.publishPolicy(selectedEnvId, parsed);
      setMsg(
        `Published policy v${res.policy.version}. Invalidated open proposals: ${res.invalidated_proposal_ids.length}`
      );
      await load();
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : (error as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEnvId) return;
    setSubmitting(true);
    setErr(null);
    setSimResult(null);
    try {
      let draft: Record<string, unknown> | undefined;
      const draftText = rulesText.trim();
      if (draftText.length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(draftText) as unknown;
        } catch {
          throw new Error("Draft policy JSON is invalid. Correct the JSON before running the simulation.");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Draft policy must be a JSON object. Correct it before running the simulation.");
        }
        draft = parsed as Record<string, unknown>;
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
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Shield className="w-5 h-5 text-[#0b5cad]" />
            Deterministic Policies
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
            All policy decisions are deterministic and deny-by-default. Simulate rules before publishing; publishing a
            new version automatically invalidates open approvals created under older versions.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {loading && (
        <p role="status" className="text-xs text-slate-500">
          Loading active policies...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {err}
        </div>
      )}

      {/* Active Policy Summary Card */}
      {selectedEnv && activeSummary && (
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-900">
              Active Policy Summary — <code>{selectedEnv.name}</code> (v{selectedEnv.active_policy_version ?? 0})
            </div>
            <div className="font-mono text-[11px] text-slate-500">
              default={activeSummary.default_decision ?? "deny"} · valid until{" "}
              {activeSummary.valid_until ?? "unspecified"}
            </div>
          </div>
          {Array.isArray(activeSummary.rules) && activeSummary.rules.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-1.5 pr-3">Action</th>
                    <th className="py-1.5 pr-3">Decision</th>
                    <th className="py-1.5 pr-3">Approver role</th>
                    <th className="py-1.5 pr-3">Max rows</th>
                    <th className="py-1.5 pr-3">Approval TTL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeSummary.rules.map((r, i) => (
                    <tr key={`${r.action ?? "rule"}-${i}`}>
                      <td className="py-1.5 pr-3 font-mono text-slate-900">{r.action ?? "*"}</td>
                      <td className="py-1.5 pr-3 font-mono">{r.decision ?? "deny"}</td>
                      <td className="py-1.5 pr-3 font-mono">{r.approver_role ?? "—"}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{r.max_rows_override ?? 1}</td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {r.approval_ttl_seconds ? `${r.approval_ttl_seconds}s` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-slate-600">No explicit allow/review rules configured — default deny applies.</p>
          )}
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form
          onSubmit={(e) => void handlePublish(e)}
          className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3"
        >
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
                  {env.name} (v{env.active_policy_version ?? 0} · {env.write_enabled ? "write-enabled" : "shadow-only"})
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
              readOnly={!allowPublish}
              value={rulesText}
              onChange={(e) => setRulesText(e.target.value)}
              className="w-full rounded border border-slate-300 p-3 font-mono text-xs read-only:bg-slate-50"
            />
          </div>

          {allowPublish ? (
            <div className="space-y-2">
              <p className="text-[11px] text-amber-800">
                Warning: Publishing increments the signed policy version and invalidates open approvals bound to prior
                versions.
              </p>
              <button
                type="submit"
                disabled={submitting || !selectedEnvId}
                className="rounded bg-[#0b5cad] px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50"
              >
                {submitting ? "Publishing..." : "Publish Policy Version"}
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Read-only view: publishing policies requires <code>policy_admin</code> or <code>org_owner</code>.
            </p>
          )}
        </form>

        <form
          onSubmit={(e) => void handleSimulate(e)}
          className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3"
        >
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
            disabled={submitting || !selectedEnvId}
            className="rounded border border-slate-300 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Simulate policy
          </button>

          {simResult && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">Decision: {simResult.decision}</span>
                <span className="font-mono text-slate-600">
                  rule={simResult.rule_id} · env={simResult.environment_mode}
                </span>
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
