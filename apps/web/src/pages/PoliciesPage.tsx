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

  const draftRules = useMemo(() => {
    const raw = parsedDraft.value?.rules;
    return Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  }, [parsedDraft.value]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Policies" subtitle="Deterministic deny-by-default rulesets, signed version history, and simulation" />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const allowPublish = canPublishPolicies(session);
  const explicitRulesCount = Array.isArray(activeSummary?.rules) ? activeSummary.rules.length : 0;

  const updateDraftRule = (index: number, patch: Record<string, unknown>) => {
    if (!parsedDraft.value || !Array.isArray(parsedDraft.value.rules)) return;
    const nextRules = (parsedDraft.value.rules as Array<Record<string, unknown>>).map((rule, idx) =>
      idx === index ? { ...rule, ...patch } : rule
    );
    setRulesText(JSON.stringify({ ...parsedDraft.value, rules: nextRules }, null, 2));
  };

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
    <div className="space-y-6">
      <PageHeader
        title="Policies"
        subtitle="Deny-by-default Ed25519-signed rulesets, version diffs, and dry-run simulation"
        actions={
          <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary">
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
          iconBg="bg-accent-soft text-accent-ink"
        />
        <StatCell
          label="Published versions"
          value={loading || versionsLoading ? "—" : versions.length || (selectedEnv?.active_policy_version ? 1 : 0)}
          sublabel="immutable signed bundles"
          icon={<History className="w-4 h-4" />}
          iconBg="bg-surface-subtle text-ink-muted"
          active={activeTab === "history"}
          onClick={() => setActiveTab("history")}
        />
        <StatCell
          label="Explicit rules"
          value={loading ? "—" : explicitRulesCount}
          sublabel={`default: ${activeSummary?.default_decision ?? "deny"}`}
          icon={<Shield className="w-4 h-4" />}
          iconBg="bg-surface-subtle text-ink-muted"
          active={activeTab === "editor"}
          onClick={() => setActiveTab("editor")}
        />
        <StatCell
          label="Execution boundary"
          value={selectedEnv?.write_enabled ? "Write-enabled" : "Shadow-only"}
          sublabel={selectedEnv?.write_enabled ? "MFA approval required" : "Gate G7 disabled"}
          icon={<Lock className="w-4 h-4" />}
          iconBg={selectedEnv?.write_enabled ? "bg-status-warn-bg text-status-warn" : "bg-status-info-bg text-status-info"}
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-status-warn-border bg-status-warn-bg px-2.5 py-1 text-[11.5px] font-medium text-status-warn hover:opacity-90 transition-opacity"
            >
              <FileDiff className="w-3.5 h-3.5" />
              Unpublished draft changes — review diff
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[12px]">
          <label htmlFor="pol-env" className="font-medium text-ink-secondary">
            Environment
          </label>
          <select
            id="pol-env"
            value={selectedEnvId}
            onChange={(e) => handleEnvironmentSwitch(e.target.value)}
            className="field-select h-8"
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
        <p role="status" className="text-[12px] text-ink-muted">
          Loading active policies...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Policy operation failed"
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {activeTab === "history" ? (
        <div className="space-y-4">
          <DataTableCard
            title={`Signed Policy Version History — ${selectedEnv?.name ?? "environment"}`}
            subtitle="Canonically hashed and Ed25519-signed bundles enforced on Edge gateways"
          >
            {versionsLoading ? (
              <p role="status" className="p-4 text-[12px] text-ink-muted">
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
                <table className="w-full text-left text-[12.5px]">
                  <thead className="table-head">
                    <tr>
                      <th className="table-th">Version</th>
                      <th className="table-th">Digest (SHA-256)</th>
                      <th className="table-th">Signing key</th>
                      <th className="table-th">Valid until</th>
                      <th className="table-th">Published at</th>
                      <th className="table-th">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {versions.map((ver, idx) => (
                      <tr key={ver.id} className="table-row">
                        <td className="table-td font-mono font-semibold text-ink whitespace-nowrap">
                          v{ver.version}
                          {idx === 0 && (
                            <span className="ml-2 rounded-md border border-status-ok-border bg-status-ok-bg px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-status-ok">
                              Active
                            </span>
                          )}
                        </td>
                        <td className="table-td font-mono text-ink-secondary">{ver.digest.slice(0, 16)}…</td>
                        <td className="table-td font-mono text-ink-muted">{ver.kid}</td>
                        <td className="table-td font-mono text-ink-secondary tabular-nums whitespace-nowrap">
                          {ver.valid_until}
                        </td>
                        <td className="table-td font-mono text-ink-muted tabular-nums whitespace-nowrap">
                          {ver.published_at}
                        </td>
                        <td className="table-td whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setRulesText(JSON.stringify(ver.rules, null, 2));
                                setActiveTab("editor");
                                setMsg(`Loaded policy v${ver.version} into the editor (not yet published).`);
                              }}
                              className="btn-secondary h-7 px-2.5 text-[11.5px]"
                            >
                              Load into editor
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDiffBaseVersion(String(ver.version));
                                setDiffTargetVersion(idx === 0 ? "draft" : String(versions[0].version));
                              }}
                              className="text-[11.5px] font-medium text-accent-ink hover:underline"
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

          {/* Deterministic Policy Diff */}
          <section aria-label="Policy diff inspector" className="console-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-3.5">
              <div>
                <h2 className="text-[14px] font-semibold text-ink flex items-center gap-1.5">
                  <GitBranch className="w-4 h-4 text-accent-ink" />
                  Deterministic Policy Diff
                </h2>
                <p className="text-[12px] text-ink-muted mt-0.5">
                  Compare published versions or unpublished editor drafts
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <label className="inline-flex items-center gap-1.5 text-ink-secondary">
                  <span>Base</span>
                  <select
                    aria-label="Diff base version"
                    value={diffBaseVersion}
                    onChange={(e) => setDiffBaseVersion(e.target.value)}
                    className="field-select h-8"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={String(v.version)}>
                        v{v.version} ({v.digest.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                </label>
                <span className="text-ink-muted">to</span>
                <label className="inline-flex items-center gap-1.5 text-ink-secondary">
                  <span>Target</span>
                  <select
                    aria-label="Diff target version"
                    value={diffTargetVersion}
                    onChange={(e) => setDiffTargetVersion(e.target.value)}
                    className="field-select h-8"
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
              <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-[12px] text-status-danger">
                {parsedDraft.error} Fix the JSON in the editor to compute the draft diff.
              </div>
            ) : !selectedDiff ? (
              <p className="text-[12px] text-ink-muted">Select two policy versions to compare.</p>
            ) : !selectedDiff.hasChanges ? (
              <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-3 text-[12px] text-ink-secondary">
                No differences detected between the selected policy versions.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2 text-[11px] font-medium">
                  <span className="rounded-md border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-status-ok">
                    +{selectedDiff.addedRules} rule(s) added
                  </span>
                  <span className="rounded-md border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-status-warn">
                    ~{selectedDiff.modifiedRules} rule(s) modified
                  </span>
                  <span className="rounded-md border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-status-danger">
                    -{selectedDiff.removedRules} rule(s) removed
                  </span>
                  <span className="rounded-md border border-hairline bg-surface-subtle px-2 py-0.5 text-ink-secondary">
                    {selectedDiff.metadataChanges.length} metadata field(s) changed
                  </span>
                </div>

                {selectedDiff.metadataChanges.length > 0 && (
                  <div className="space-y-1.5">
                    <h3 className="text-[12px] font-semibold text-ink">Metadata changes</h3>
                    <div className="divide-y divide-hairline rounded-lg border border-hairline bg-surface-subtle text-[12px]">
                      {selectedDiff.metadataChanges.map((mc) => (
                        <div key={mc.field} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-medium text-ink">{mc.field}</span>
                          <span className="font-mono text-[11px]">
                            <span className="text-status-danger line-through mr-2">{mc.before}</span>
                            <span className="text-status-ok">{mc.after}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedDiff.ruleChanges.some((r) => r.kind !== "unchanged") && (
                  <div className="space-y-1.5">
                    <h3 className="text-[12px] font-semibold text-ink">Rule-level semantic changes</h3>
                    <div className="space-y-2">
                      {selectedDiff.ruleChanges
                        .filter((r) => r.kind !== "unchanged")
                        .map((rc) => (
                          <div
                            key={rc.key}
                            className={`rounded-lg border p-3 text-[12px] space-y-1.5 ${
                              rc.kind === "added"
                                ? "border-status-ok-border bg-status-ok-bg"
                                : rc.kind === "removed"
                                  ? "border-status-danger-border bg-status-danger-bg"
                                  : "border-status-warn-border bg-status-warn-bg"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-ink">{rc.action}</span>
                              <span className="text-[11px] font-medium capitalize text-ink-secondary">{rc.kind}</span>
                            </div>
                            {rc.fieldChanges.length > 0 && (
                              <ul className="space-y-1 text-[11px] font-mono">
                                {rc.fieldChanges.map((fc) => (
                                  <li key={fc.field}>
                                    <span className="text-ink-secondary">{fc.field}:</span>{" "}
                                    <span className="text-status-danger line-through mr-1.5">{fc.before}</span>
                                    <span className="text-status-ok">{fc.after}</span>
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
                  <h3 className="text-[12px] font-semibold text-ink">Unified JSON diff</h3>
                  <pre className="code-block max-h-80 overflow-auto leading-5">
                    {selectedDiff.lineDiff.map((row, idx) => (
                      <div
                        key={idx}
                        className={
                          row.type === "added"
                            ? "bg-status-ok-bg text-status-ok px-1"
                            : row.type === "removed"
                              ? "bg-status-danger-bg text-status-danger px-1"
                              : "text-ink-secondary px-1"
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
          {selectedEnv && activeSummary && (
            <DataTableCard
              title={`Active Policy Rules — ${selectedEnv.name} (v${selectedEnv.active_policy_version ?? 0})`}
              subtitle={`default=${activeSummary.default_decision ?? "deny"} · valid until ${activeSummary.valid_until ?? "unspecified"}`}
            >
              {Array.isArray(activeSummary.rules) && activeSummary.rules.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[12.5px]">
                    <thead className="table-head">
                      <tr>
                        <th className="table-th">Action</th>
                        <th className="table-th">Decision</th>
                        <th className="table-th">Approver role</th>
                        <th className="table-th">Quorum</th>
                        <th className="table-th">Creator SoD</th>
                        <th className="table-th">Max rows</th>
                        <th className="table-th">Approval TTL</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeSummary.rules.map((r, i) => {
                        const minApprovals = typeof r.min_approvals === "number" ? r.min_approvals : 1;
                        const creatorSod = r.enforce_creator_sod === true;
                        return (
                          <tr key={`${r.action ?? "rule"}-${i}`} className="table-row">
                            <td className="table-td font-mono font-medium text-ink">{r.action ?? "*"}</td>
                            <td className="table-td">
                              <span
                                className={`inline-flex rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${
                                  r.decision === "deny"
                                    ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                                    : r.decision === "require_approval"
                                      ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                                      : "border-status-ok-border bg-status-ok-bg text-status-ok"
                                }`}
                              >
                                {r.decision ?? "deny"}
                              </span>
                            </td>
                            <td className="table-td font-mono text-ink-secondary">{r.approver_role ?? "—"}</td>
                            <td className="table-td tabular-nums">
                              <span
                                className={
                                  minApprovals > 1
                                    ? "inline-flex rounded-md border border-accent-border bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-ink"
                                    : "text-ink-secondary"
                                }
                              >
                                {minApprovals > 1 ? `${minApprovals} distinct` : "1"}
                              </span>
                            </td>
                            <td className="table-td">
                              {creatorSod ? (
                                <span className="inline-flex rounded-md border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-[11px] font-medium text-status-ok">
                                  Enforced
                                </span>
                              ) : (
                                <span className="text-ink-muted">Off</span>
                              )}
                            </td>
                            <td className="table-td tabular-nums text-ink-secondary">{r.max_rows_override ?? 1}</td>
                            <td className="table-td tabular-nums text-ink-secondary">
                              {r.approval_ttl_seconds ? `${r.approval_ttl_seconds}s` : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="p-4 text-[12px] text-ink-muted">
                  No explicit allow/review rules configured — default deny applies.
                </p>
              )}
            </DataTableCard>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <form onSubmit={(e) => void handlePublish(e)} className="console-card p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="pol-json" className="block text-[13.5px] font-semibold text-ink">
                  Versioned Policy Ruleset JSON
                </label>
                {parsedDraft.error ? (
                  <span className="text-[11px] font-medium text-status-danger">Syntax error</span>
                ) : activeVsDraftDiff?.hasChanges ? (
                  <span className="text-[11px] font-medium text-status-warn">Modified from active</span>
                ) : (
                  <span className="text-[11px] text-ink-muted">Matches active v{selectedEnv?.active_policy_version ?? 0}</span>
                )}
              </div>
              {allowPublish && draftRules.length > 0 && (
                <div
                  aria-label="Approval governance controls"
                  className="rounded-lg border border-hairline bg-surface-subtle p-3 space-y-2.5 text-[12px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">Approval Quorum &amp; Separation of Duties</span>
                    <span className="text-[11px] text-ink-muted">Syncs live with JSON</span>
                  </div>
                  <div className="space-y-2">
                    {draftRules.map((rule, idx) => {
                      const actionLabel = typeof rule.action === "string" ? rule.action : `rule #${idx + 1}`;
                      const roleVal = typeof rule.approver_role === "string" ? rule.approver_role : "reviewer";
                      const quorumVal = typeof rule.min_approvals === "number" ? rule.min_approvals : 1;
                      const sodVal = rule.enforce_creator_sod === true;
                      return (
                        <div
                          key={`${actionLabel}-${idx}`}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-md border border-hairline bg-surface px-2.5 py-2"
                        >
                          <span className="sm:col-span-4 font-mono text-[11.5px] font-medium text-ink truncate">
                            {actionLabel}
                          </span>
                          <label className="sm:col-span-3 flex items-center gap-1.5 text-[11px] text-ink-muted">
                            <span className="sr-only">Approver role for {actionLabel}</span>
                            <select
                              aria-label={`Approver role for ${actionLabel}`}
                              value={roleVal}
                              onChange={(e) => updateDraftRule(idx, { approver_role: e.target.value })}
                              className="field-select h-7 w-full text-[11.5px]"
                            >
                              <option value="reviewer">reviewer</option>
                              <option value="security_admin">security_admin</option>
                              <option value="org_owner">org_owner</option>
                            </select>
                          </label>
                          <label className="sm:col-span-2 flex items-center gap-1.5 text-[11px] text-ink-muted">
                            <span className="sr-only">Approval quorum for {actionLabel}</span>
                            <select
                              aria-label={`Approval quorum for ${actionLabel}`}
                              value={String(quorumVal)}
                              onChange={(e) =>
                                updateDraftRule(idx, { min_approvals: Number.parseInt(e.target.value, 10) || 1 })
                              }
                              className="field-select h-7 w-full text-[11.5px] tabular-nums"
                            >
                              <option value="1">1 approver</option>
                              <option value="2">2 distinct</option>
                              <option value="3">3 distinct</option>
                            </select>
                          </label>
                          <label className="sm:col-span-3 flex items-center justify-end gap-1.5 text-[11.5px] text-ink-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              aria-label={`Enforce creator SoD for ${actionLabel}`}
                              checked={sodVal}
                              onChange={(e) => updateDraftRule(idx, { enforce_creator_sod: e.target.checked })}
                              className="rounded border-border-strong"
                            />
                            <span>Creator SoD</span>
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <textarea
                id="pol-json"
                rows={15}
                readOnly={!allowPublish}
                value={rulesText}
                onChange={(e) => setRulesText(e.target.value)}
                className="field-textarea font-mono text-[12px] leading-relaxed"
              />

              {allowPublish ? (
                <div className="space-y-2.5">
                  <p className="text-[11.5px] text-status-warn">
                    Publishing signs a new version and invalidates open approvals bound to prior versions.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="submit" disabled={submitting || !selectedEnvId} className="btn-primary">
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
                        className="btn-secondary"
                      >
                        <FileDiff className="w-3.5 h-3.5" />
                        Inspect diff
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-[12px] text-ink-muted">
                  Read-only view: publishing policies requires <code>policy_admin</code> or <code>org_owner</code>.
                </p>
              )}
            </form>

            <form onSubmit={(e) => void handleSimulate(e)} className="console-card p-5 space-y-3.5">
              <div>
                <h2 className="text-[14px] font-semibold text-ink">Deterministic Policy Simulator (Dry Run)</h2>
                <p className="text-[12px] text-ink-muted mt-0.5">
                  Evaluates draft or active policy against sample rows with zero side effects
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                <div>
                  <label htmlFor="sim-action" className="block font-medium text-ink-secondary mb-1">
                    Action
                  </label>
                  <input
                    id="sim-action"
                    type="text"
                    value={simAction}
                    onChange={(e) => setSimAction(e.target.value)}
                    className="field-input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="sim-mode" className="block font-medium text-ink-secondary mb-1">
                    Requested mode
                  </label>
                  <select
                    id="sim-mode"
                    value={simMode}
                    onChange={(e) => setSimMode(e.target.value as "shadow" | "live")}
                    className="field-select w-full"
                  >
                    <option value="shadow">shadow</option>
                    <option value="live">live</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sim-before" className="block font-medium text-ink-secondary mb-1">
                    Current support_tier
                  </label>
                  <select
                    id="sim-before"
                    value={simCurrentTier}
                    onChange={(e) => setSimCurrentTier(e.target.value)}
                    className="field-select w-full"
                  >
                    <option value="standard">standard</option>
                    <option value="priority">priority</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sim-after" className="block font-medium text-ink-secondary mb-1">
                    Proposed support_tier
                  </label>
                  <select
                    id="sim-after"
                    value={simProposedTier}
                    onChange={(e) => setSimProposedTier(e.target.value)}
                    className="field-select w-full"
                  >
                    <option value="priority">priority</option>
                    <option value="standard">standard</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="sim-rows" className="block font-medium text-ink-secondary mb-1">
                    Matched rows
                  </label>
                  <input
                    id="sim-rows"
                    type="number"
                    min={0}
                    max={100}
                    value={simRowCount}
                    onChange={(e) => setSimRowCount(e.target.value)}
                    className="field-input tabular-nums"
                  />
                </div>
              </div>

              <button type="submit" disabled={submitting || !selectedEnvId} className="btn-primary">
                <Play className="w-3.5 h-3.5" />
                Simulate policy
              </button>

              {simResult && (
                <div className="rounded-xl border border-hairline bg-surface-subtle p-3.5 space-y-2 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">Decision: {simResult.decision}</span>
                    <span className="font-mono text-[11px] text-ink-muted">
                      rule={simResult.rule_id} · env={simResult.environment_mode}
                    </span>
                  </div>
                  <p className="text-ink-secondary">{simResult.reason}</p>
                  {simResult.redacted_diff.length > 0 && (
                    <div className="text-[11px] text-ink-muted">
                      Redacted columns verified:{" "}
                      <code className="text-ink">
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
