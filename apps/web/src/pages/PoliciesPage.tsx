import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileDiff,
  GitBranch,
  History,
  Lock,
  Play,
  RefreshCw,
  Shield,
  ShieldCheck,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type EnvironmentInfo,
  type PolicySimulationResult,
  type PolicyVersionHistoryItem,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  DataTableCard,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedTabs,
  StatCell,
  StatStrip,
} from "../components/ui/ConsolePrimitives";
import { computePolicyDiff, type ParsedPolicyRuleset } from "../lib/policyDiff";
import { canPublishPolicies } from "../lib/rbac";

type PoliciesTab = "editor" | "history";

export function PoliciesPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [selectedEnvId, setSelectedEnvId] = useState("");
  const [versions, setVersions] = useState<PolicyVersionHistoryItem[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<PoliciesTab>("editor");

  const [rulesText, setRulesText] = useState("");
  const [diffBaseVersion, setDiffBaseVersion] = useState<string>("");
  const [diffTargetVersion, setDiffTargetVersion] = useState<string>("draft");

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

  const loadVersions = useCallback(async (envId: string) => {
    if (!envId) {
      setVersions([]);
      return;
    }
    setVersionsLoading(true);
    try {
      const res = await consoleApi.listPolicyVersions(envId);
      const list = Array.isArray(res?.versions) ? res.versions : [];
      setVersions(list);
      if (list.length > 0) {
        const latest = String(list[0].version);
        const previous = list.length > 1 ? String(list[1].version) : latest;
        setDiffBaseVersion((prev) =>
          prev && list.some((v) => String(v.version) === prev) ? prev : previous
        );
        setDiffTargetVersion((prev) =>
          prev === "draft" || (prev && list.some((v) => String(v.version) === prev)) ? prev : latest
        );
      } else {
        setDiffBaseVersion("");
        setDiffTargetVersion("draft");
      }
    } catch {
      setVersions([]);
    } finally {
      setVersionsLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const r = await consoleApi.listEnvironments();
      const environments = Array.isArray(r?.environments) ? r.environments : [];
      setEnvs(environments);
      if (environments.length > 0) {
        let nextTarget = environments[0];
        setSelectedEnvId((prev) => {
          const preferred =
            environments.find((e) => e.id === prev) ??
            (activeEnvironmentId !== "ALL" ? environments.find((e) => e.id === activeEnvironmentId) : undefined) ??
            environments[0];
          nextTarget = preferred;
          setRulesText(JSON.stringify(preferred.active_policy_rules ?? {}, null, 2));
          return preferred.id;
        });
        await loadVersions(nextTarget.id);
      } else {
        setVersions([]);
      }
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load environments");
    } finally {
      setLoading(false);
    }
  }, [session, activeEnvironmentId, loadVersions]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedEnv = envs.find((x) => x.id === selectedEnvId);
  const activeSummary = (selectedEnv?.active_policy_rules ?? null) as ParsedPolicyRuleset | null;

  const parsedDraft = useMemo<{ value: Record<string, unknown> | null; error: string | null }>(() => {
    const trimmed = rulesText.trim();
    if (!trimmed) return { value: null, error: null };
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { value: null, error: "Draft policy must be a JSON object." };
      }
      return { value: parsed as Record<string, unknown>, error: null };
    } catch {
      return { value: null, error: "Draft policy JSON has a syntax error." };
    }
  }, [rulesText]);

  const activeVsDraftDiff = useMemo(
    () =>
      selectedEnv?.active_policy_rules && parsedDraft.value
        ? computePolicyDiff(selectedEnv.active_policy_rules, parsedDraft.value)
        : null,
    [selectedEnv?.active_policy_rules, parsedDraft.value]
  );

  const selectedDiff = useMemo(() => {
    const baseObj =
      versions.find((v) => String(v.version) === diffBaseVersion)?.rules ??
      selectedEnv?.active_policy_rules ??
      null;
    const targetObj =
      diffTargetVersion === "draft"
        ? parsedDraft.value
        : versions.find((v) => String(v.version) === diffTargetVersion)?.rules ?? null;
    if (!baseObj || !targetObj) return null;
    return computePolicyDiff(baseObj, targetObj);
  }, [versions, diffBaseVersion, diffTargetVersion, selectedEnv?.active_policy_rules, parsedDraft.value]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Policies" subtitle="Deterministic deny-by-default rulesets, version history, and dry-run simulation." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const allowPublish = canPublishPolicies(session);
  const explicitRulesCount = Array.isArray(activeSummary?.rules) ? activeSummary.rules.length : 0;

  const handleEnvironmentSwitch = (id: string) => {
    setSelectedEnvId(id);
    const env = envs.find((x) => x.id === id);
    setRulesText(JSON.stringify(env?.active_policy_rules ?? {}, null, 2));
    setSimResult(null);
    setMsg(null);
    setErr(null);
    void loadVersions(id);
  };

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
    <div className="space-y-5">
      <PageHeader
        title="Policies"
        subtitle="Deterministic, deny-by-default authorization rulesets signed per environment. Simulate draft rules before publishing; publishing a new version invalidates open approvals bound to prior versions."
        actions={
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Active policy version"
          value={loading ? "—" : selectedEnv ? `v${selectedEnv.active_policy_version ?? 0}` : "—"}
          sublabel={selectedEnv?.active_policy_digest ? `sha256 ${selectedEnv.active_policy_digest.slice(0, 10)}` : "not published"}
          icon={<ShieldCheck className="w-4 h-4" />}
          iconBg="bg-[#eff4ff] text-[#1d4ed8]"
        />
        <StatCell
          label="Published versions"
          value={loading || versionsLoading ? "—" : versions.length || (selectedEnv?.active_policy_version ? 1 : 0)}
          sublabel="immutable signed bundles"
          icon={<History className="w-4 h-4" />}
          iconBg="bg-[#f2f4f7] text-[#475467]"
          active={activeTab === "history"}
          onClick={() => setActiveTab("history")}
        />
        <StatCell
          label="Explicit rules"
          value={loading ? "—" : explicitRulesCount}
          sublabel={`default: ${activeSummary?.default_decision ?? "deny"}`}
          icon={<Shield className="w-4 h-4" />}
          iconBg="bg-[#f2f4f7] text-[#475467]"
          active={activeTab === "editor"}
          onClick={() => setActiveTab("editor")}
        />
        <StatCell
          label="Execution boundary"
          value={selectedEnv?.write_enabled ? "Write-enabled" : "Shadow-only"}
          sublabel={selectedEnv?.write_enabled ? "MFA approval required" : "Gate G7 disabled"}
          icon={<Lock className="w-4 h-4" />}
          iconBg={selectedEnv?.write_enabled ? "bg-[#fffaeb] text-[#b54708]" : "bg-[#eff8ff] text-[#175cd3]"}
        />
      </StatStrip>

      {/* Toolbar: Environment selector + View tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedTabs
            ariaLabel="Policy workspace view"
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { value: "editor", label: "Rules & Simulator" },
              { value: "history", label: "Version History & Diff", count: versions.length || undefined },
            ]}
          />
          {activeVsDraftDiff?.hasChanges && (
            <button
              type="button"
              onClick={() => {
                if (selectedEnv?.active_policy_version) {
                  setDiffBaseVersion(String(selectedEnv.active_policy_version));
                }
                setDiffTargetVersion("draft");
                setActiveTab("history");
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#fedf89] bg-[#fffaeb] px-2.5 py-1 text-[11px] font-medium text-[#b54708] hover:bg-[#fef0c7]"
            >
              <FileDiff className="w-3.5 h-3.5" />
              Unpublished draft changes — review diff
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[12px]">
          <label htmlFor="pol-env" className="font-medium text-[#344054]">
            Environment
          </label>
          <select
            id="pol-env"
            value={selectedEnvId}
            onChange={(e) => handleEnvironmentSwitch(e.target.value)}
            className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#101828]"
          >
            {envs.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name} (v{env.active_policy_version ?? 0} · {env.write_enabled ? "write-enabled" : "shadow-only"})
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && (
        <p role="status" className="text-[12px] text-[#667085]">
          Loading active policies...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Policy operation failed."
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {activeTab === "history" ? (
        <div className="space-y-4">
          {/* Immutable Signed Version History */}
          <DataTableCard
            title={`Signed Policy Version History — ${selectedEnv?.name ?? "environment"}`}
            subtitle="Every published policy bundle is canonically hashed, Ed25519-signed, and enforced on Edge gateways."
          >
            {versionsLoading ? (
              <p role="status" className="p-4 text-[12px] text-[#667085]">
                Loading version history...
              </p>
            ) : versions.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title="No published version history found"
                  description="Select an environment with published policy versions or publish your first policy bundle from the editor."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Version</th>
                      <th className="px-4 py-2.5 font-medium">Digest (SHA-256)</th>
                      <th className="px-4 py-2.5 font-medium">Signing key</th>
                      <th className="px-4 py-2.5 font-medium">Valid until</th>
                      <th className="px-4 py-2.5 font-medium">Published at</th>
                      <th className="px-4 py-2.5 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eaecf0]">
                    {versions.map((ver, idx) => (
                      <tr key={ver.id} className="hover:bg-[#f9fafb]">
                        <td className="px-4 py-2.5 font-mono font-semibold text-[#101828] whitespace-nowrap">
                          v{ver.version}
                          {idx === 0 && (
                            <span className="ml-2 rounded-md border border-[#abefc6] bg-[#ecfdf3] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[#067647]">
                              Active
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#475467]">{ver.digest.slice(0, 16)}…</td>
                        <td className="px-4 py-2.5 font-mono text-[#667085]">{ver.kid}</td>
                        <td className="px-4 py-2.5 font-mono text-[#475467] tabular-nums whitespace-nowrap">
                          {ver.valid_until}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#667085] tabular-nums whitespace-nowrap">
                          {ver.published_at}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setRulesText(JSON.stringify(ver.rules, null, 2));
                                setActiveTab("editor");
                                setMsg(`Loaded policy v${ver.version} into the editor (not yet published).`);
                              }}
                              className="rounded-md border border-[#d0d5dd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                            >
                              Load into editor
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDiffBaseVersion(String(ver.version));
                                setDiffTargetVersion(idx === 0 ? "draft" : String(versions[0].version));
                              }}
                              className="text-[11px] font-medium text-[#1d4ed8] hover:underline"
                            >
                              Compare
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </DataTableCard>

          {/* Deterministic Side-by-Side Policy Diff */}
          <section aria-label="Policy diff inspector" className="console-card p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eaecf0] pb-3">
              <div>
                <h2 className="text-[14px] font-semibold text-[#101828] flex items-center gap-1.5">
                  <GitBranch className="w-4 h-4 text-[#1d4ed8]" />
                  Deterministic Policy Diff
                </h2>
                <p className="text-[12px] text-[#667085] mt-0.5">
                  Compare any two published versions or inspect unpublished draft edits before signing and publishing.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <label className="inline-flex items-center gap-1.5 text-[#344054]">
                  <span>Base</span>
                  <select
                    aria-label="Diff base version"
                    value={diffBaseVersion}
                    onChange={(e) => setDiffBaseVersion(e.target.value)}
                    className="rounded-lg border border-[#d0d5dd] bg-white px-2 py-1 text-[#101828]"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={String(v.version)}>
                        v{v.version} ({v.digest.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                </label>
                <span className="text-[#667085]">to</span>
                <label className="inline-flex items-center gap-1.5 text-[#344054]">
                  <span>Target</span>
                  <select
                    aria-label="Diff target version"
                    value={diffTargetVersion}
                    onChange={(e) => setDiffTargetVersion(e.target.value)}
                    className="rounded-lg border border-[#d0d5dd] bg-white px-2 py-1 text-[#101828]"
                  >
                    <option value="draft">Current editor draft</option>
                    {versions.map((v) => (
                      <option key={v.id} value={String(v.version)}>
                        v{v.version} ({v.digest.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {diffTargetVersion === "draft" && parsedDraft.error ? (
              <div role="alert" className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[12px] text-[#b42318]">
                {parsedDraft.error} Fix the JSON in the editor to compute the draft diff.
              </div>
            ) : !selectedDiff ? (
              <p className="text-[12px] text-[#667085]">Select two policy versions to compare.</p>
            ) : !selectedDiff.hasChanges ? (
              <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-3.5 py-3 text-[12px] text-[#475467]">
                No differences detected between the selected policy versions.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2 text-[11px] font-medium">
                  <span className="rounded-md border border-[#abefc6] bg-[#ecfdf3] px-2 py-0.5 text-[#067647]">
                    +{selectedDiff.addedRules} rule(s) added
                  </span>
                  <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-0.5 text-[#b54708]">
                    ~{selectedDiff.modifiedRules} rule(s) modified
                  </span>
                  <span className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-2 py-0.5 text-[#b42318]">
                    -{selectedDiff.removedRules} rule(s) removed
                  </span>
                  <span className="rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2 py-0.5 text-[#475467]">
                    {selectedDiff.metadataChanges.length} metadata field(s) changed
                  </span>
                </div>

                {selectedDiff.metadataChanges.length > 0 && (
                  <div className="space-y-1.5">
                    <h3 className="text-[12px] font-semibold text-[#101828]">Metadata changes</h3>
                    <div className="divide-y divide-[#eaecf0] rounded-lg border border-[#eaecf0] bg-white text-[12px]">
                      {selectedDiff.metadataChanges.map((mc) => (
                        <div key={mc.field} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-medium text-[#101828]">{mc.field}</span>
                          <span className="font-mono text-[11px]">
                            <span className="text-[#b42318] line-through mr-2">{mc.before}</span>
                            <span className="text-[#067647]">{mc.after}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedDiff.ruleChanges.some((r) => r.kind !== "unchanged") && (
                  <div className="space-y-1.5">
                    <h3 className="text-[12px] font-semibold text-[#101828]">Rule-level semantic changes</h3>
                    <div className="space-y-2">
                      {selectedDiff.ruleChanges
                        .filter((r) => r.kind !== "unchanged")
                        .map((rc) => (
                          <div
                            key={rc.key}
                            className={`rounded-lg border p-3 text-[12px] space-y-1.5 ${
                              rc.kind === "added"
                                ? "border-[#abefc6] bg-[#ecfdf3]/60"
                                : rc.kind === "removed"
                                  ? "border-[#fecdca] bg-[#fef3f2]/60"
                                  : "border-[#fedf89] bg-[#fffaeb]/60"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-[#101828]">{rc.action}</span>
                              <span className="text-[11px] font-medium capitalize text-[#344054]">{rc.kind}</span>
                            </div>
                            {rc.fieldChanges.length > 0 && (
                              <ul className="space-y-1 text-[11px] font-mono">
                                {rc.fieldChanges.map((fc) => (
                                  <li key={fc.field}>
                                    <span className="text-[#475467]">{fc.field}:</span>{" "}
                                    <span className="text-[#b42318] line-through mr-1.5">{fc.before}</span>
                                    <span className="text-[#067647]">{fc.after}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <h3 className="text-[12px] font-semibold text-[#101828]">Unified JSON diff</h3>
                  <pre className="max-h-80 overflow-auto rounded-lg border border-[#eaecf0] bg-[#0f172a] p-3 font-mono text-[11px] leading-5">
                    {selectedDiff.lineDiff.map((row, idx) => (
                      <div
                        key={idx}
                        className={
                          row.type === "added"
                            ? "bg-emerald-950/70 text-emerald-200 px-1"
                            : row.type === "removed"
                              ? "bg-rose-950/70 text-rose-200 px-1"
                              : "text-slate-300 px-1"
                        }
                      >
                        {row.type === "added" ? "+ " : row.type === "removed" ? "- " : "  "}
                        {row.line}
                      </div>
                    ))}
                  </pre>
                </div>
              </div>
            )}
          </section>
        </div>
      ) : (
        <>
          {/* Active Policy Summary Card */}
          {selectedEnv && activeSummary && (
            <DataTableCard
              title={`Active Policy Rules — ${selectedEnv.name} (v${selectedEnv.active_policy_version ?? 0})`}
              subtitle={`default=${activeSummary.default_decision ?? "deny"} · valid until ${activeSummary.valid_until ?? "unspecified"}`}
            >
              {Array.isArray(activeSummary.rules) && activeSummary.rules.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Action</th>
                        <th className="px-4 py-2.5 font-medium">Decision</th>
                        <th className="px-4 py-2.5 font-medium">Approver role</th>
                        <th className="px-4 py-2.5 font-medium">Max rows</th>
                        <th className="px-4 py-2.5 font-medium">Approval TTL</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eaecf0]">
                      {activeSummary.rules.map((r, i) => (
                        <tr key={`${r.action ?? "rule"}-${i}`} className="hover:bg-[#f9fafb]">
                          <td className="px-4 py-2.5 font-mono font-medium text-[#101828]">{r.action ?? "*"}</td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-flex rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                                r.decision === "deny"
                                  ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                                  : r.decision === "require_approval"
                                    ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                                    : "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                              }`}
                            >
                              {r.decision ?? "deny"}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[#475467]">{r.approver_role ?? "—"}</td>
                          <td className="px-4 py-2.5 tabular-nums text-[#475467]">{r.max_rows_override ?? 1}</td>
                          <td className="px-4 py-2.5 tabular-nums text-[#475467]">
                            {r.approval_ttl_seconds ? `${r.approval_ttl_seconds}s` : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="p-4 text-[12px] text-[#667085]">
                  No explicit allow/review rules configured — default deny applies.
                </p>
              )}
            </DataTableCard>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <form
              onSubmit={(e) => void handlePublish(e)}
              className="console-card p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="pol-json" className="block text-[13px] font-semibold text-[#101828]">
                  Versioned Policy Ruleset JSON
                </label>
                {parsedDraft.error ? (
                  <span className="text-[11px] font-medium text-[#b42318]">Syntax error</span>
                ) : activeVsDraftDiff?.hasChanges ? (
                  <span className="text-[11px] font-medium text-[#b54708]">Modified from active</span>
                ) : (
                  <span className="text-[11px] text-[#667085]">Matches active v{selectedEnv?.active_policy_version ?? 0}</span>
                )}
              </div>
              <textarea
                id="pol-json"
                rows={15}
                readOnly={!allowPublish}
                value={rulesText}
                onChange={(e) => setRulesText(e.target.value)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white p-3 font-mono text-[12px] text-[#101828] read-only:bg-[#f9fafb] focus:border-[#1d4ed8] focus:outline-none"
              />

              {allowPublish ? (
                <div className="space-y-2.5">
                  <p className="text-[11.5px] text-[#b54708]">
                    Publishing increments the Ed25519-signed policy version and automatically invalidates open approvals
                    bound to prior versions.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={submitting || !selectedEnvId}
                      className="rounded-lg bg-[#1d4ed8] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
                    >
                      {submitting ? "Publishing..." : "Publish Policy Version"}
                    </button>
                    {activeVsDraftDiff?.hasChanges && (
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedEnv?.active_policy_version) {
                            setDiffBaseVersion(String(selectedEnv.active_policy_version));
                          }
                          setDiffTargetVersion("draft");
                          setActiveTab("history");
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-2 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                      >
                        <FileDiff className="w-3.5 h-3.5" />
                        Inspect diff
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-[12px] text-[#667085]">
                  Read-only view: publishing policies requires <code>policy_admin</code> or <code>org_owner</code>.
                </p>
              )}
            </form>

            <form
              onSubmit={(e) => void handleSimulate(e)}
              className="console-card p-4 space-y-3"
            >
              <div>
                <h2 className="text-[14px] font-semibold text-[#101828]">Deterministic Policy Simulator (Dry Run)</h2>
                <p className="text-[12px] text-[#667085] mt-0.5">
                  Evaluates your draft or active policy against sample target rows with zero database side effects.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
                <div>
                  <label htmlFor="sim-action" className="block font-medium text-[#344054] mb-1">
                    Action
                  </label>
                  <input
                    id="sim-action"
                    type="text"
                    value={simAction}
                    onChange={(e) => setSimAction(e.target.value)}
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 font-mono text-[#101828]"
                  />
                </div>
                <div>
                  <label htmlFor="sim-mode" className="block font-medium text-[#344054] mb-1">
                    Requested mode
                  </label>
                  <select
                    id="sim-mode"
                    value={simMode}
                    onChange={(e) => setSimMode(e.target.value as "shadow" | "live")}
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
                  >
                    <option value="shadow">shadow</option>
                    <option value="live">live</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sim-before" className="block font-medium text-[#344054] mb-1">
                    Current support_tier
                  </label>
                  <select
                    id="sim-before"
                    value={simCurrentTier}
                    onChange={(e) => setSimCurrentTier(e.target.value)}
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
                  >
                    <option value="standard">standard</option>
                    <option value="priority">priority</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sim-after" className="block font-medium text-[#344054] mb-1">
                    Proposed support_tier
                  </label>
                  <select
                    id="sim-after"
                    value={simProposedTier}
                    onChange={(e) => setSimProposedTier(e.target.value)}
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
                  >
                    <option value="priority">priority</option>
                    <option value="standard">standard</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sim-rows" className="block font-medium text-[#344054] mb-1">
                    Matched rows
                  </label>
                  <input
                    id="sim-rows"
                    type="number"
                    min={0}
                    max={100}
                    value={simRowCount}
                    onChange={(e) => setSimRowCount(e.target.value)}
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !selectedEnvId}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#101828] px-3.5 py-2 text-[12px] font-medium text-white hover:bg-[#1d2939] disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Simulate policy
              </button>

              {simResult && (
                <div className="rounded-xl border border-[#eaecf0] bg-[#f9fafb] p-3.5 space-y-2 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#101828]">Decision: {simResult.decision}</span>
                    <span className="font-mono text-[11px] text-[#475467]">
                      rule={simResult.rule_id} · env={simResult.environment_mode}
                    </span>
                  </div>
                  <p className="text-[#344054]">{simResult.reason}</p>
                  {simResult.redacted_diff.length > 0 && (
                    <div className="text-[11px] text-[#475467]">
                      Redacted columns verified:{" "}
                      <code className="text-[#101828]">
                        {simResult.redacted_diff[0].redacted_columns.join(", ") || "none"}
                      </code>
                    </div>
                  )}
                </div>
              )}
            </form>
          </div>
        </>
      )}
    </div>
  );
}
