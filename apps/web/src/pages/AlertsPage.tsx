import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Flame,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Siren,
  X,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AlertInstanceRecord,
  type AlertRuleType,
  type AlertSeverity,
  type AlertsOverviewResponse,
  type ConsoleAttentionResponse,
  type EnvironmentInfo,
  type SessionInfo,
} from "../api";
import { AlertVolumeChart } from "../components/charts/AlertVolumeChart";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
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
import { RowActionMenu, type RowActionItem } from "../components/ui/RowActionMenu";
import { cleanOperationalTitle, formatActorName, initialsForActor } from "../lib/formatters";
import { canManageSecurity, canRespondToAlerts } from "../lib/rbac";

const RULE_TYPE_LABELS: Record<AlertRuleType, string> = {
  edge_offline: "Edge offline or stale heartbeat",
  dlq_non_empty: "Dead-letter outbox non-empty",
  reconciliation_required: "Proposal requires reconciliation",
  approval_sla_breach: "Approval SLA breach",
  approval_expiring: "Pending approval expiring soon",
  edge_credential_expiring: "Edge credential expiring soon",
  policy_denial_spike: "Policy denial spike",
  evidence_chain_invalid: "Evidence hash chain invalid / tamper",
  checkpoint_unanchored_backlog: "Unanchored checkpoint backlog",
  witness_stale_or_fork: "Witness stale, degraded, or fork detected",
  kill_switch_engaged: "Environment kill switch engaged",
};

function severityBadge(sev: AlertSeverity): { label: string; cls: string } {
  switch (sev) {
    case "critical":
      return { label: "Critical", cls: "border-status-danger-border bg-status-danger-bg text-status-danger" };
    case "warning":
      return { label: "Warning", cls: "border-status-warn-border bg-status-warn-bg text-status-warn" };
    default:
      return { label: "Info", cls: "border-hairline bg-surface-subtle text-ink-secondary" };
  }
}

function formatUtcShort(iso: string): string {
  return iso.replace("T", " ").slice(0, 16) + " UTC";
}

function formatDurationSince(iso: string, endIso?: string | null): string {
  const startMs = Date.parse(iso);
  const endMs = endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "—";
  const mins = Math.max(0, Math.round((endMs - startMs) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

type AlertViewTab = "active" | "silenced" | "resolved" | "rules";

export function AlertsPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const navigate = useNavigate();
  const [data, setData] = useState<AlertsOverviewResponse | null>(null);
  const [attention, setAttention] = useState<ConsoleAttentionResponse | null>(null);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [tab, setTab] = useState<AlertViewTab>("active");

  const [showNewRule, setShowNewRule] = useState(false);
  const [ruleName, setRuleName] = useState("");
  const [ruleType, setRuleType] = useState<AlertRuleType>("edge_offline");
  const [ruleSeverity, setRuleSeverity] = useState<AlertSeverity>("critical");
  const [ruleEnvId, setRuleEnvId] = useState<string>("ALL");
  const [ruleThreshold, setRuleThreshold] = useState("1");
  const [ruleWindow, setRuleWindow] = useState("15");
  const [ruleChannel, setRuleChannel] = useState("console_inbox");

  const [silenceTarget, setSilenceTarget] = useState<AlertInstanceRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const envParam = activeEnvironmentId !== "ALL" ? activeEnvironmentId : undefined;

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [alertsRes, envRes, attRes] = await Promise.all([
        consoleApi.getAlertsOverview(envParam),
        consoleApi.listEnvironments().catch(() => ({ environments: [] as EnvironmentInfo[] })),
        consoleApi.getConsoleAttention(envParam).catch(() => null),
      ]);
      setData(alertsRes);
      setEnvs(Array.isArray(envRes?.environments) ? envRes.environments : []);
      setAttention(attRes);
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load alerts");
    } finally {
      setLoading(false);
    }
  }, [session, envParam]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createAlertRule({
        name: ruleName.trim(),
        environment_id: ruleEnvId === "ALL" ? null : ruleEnvId,
        rule_type: ruleType,
        severity: ruleSeverity,
        threshold: Math.max(1, Number.parseInt(ruleThreshold, 10) || 1),
        window_minutes: Math.max(1, Number.parseInt(ruleWindow, 10) || 15),
        routing_channel: ruleChannel.trim() || "console_inbox",
        enabled: true,
      });
      setRuleName("");
      setShowNewRule(false);
      setMsg(`Rule '${res.rule.name}' created.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to create alert rule");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEvaluate = async () => {
    setEvaluating(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.evaluateAlertRules(envParam);
      setData({
        rules: res.rules,
        alerts: res.alerts,
        summary: res.summary,
        hourly_volume: res.hourly_volume,
        noisiest_rules: res.noisiest_rules,
      });
      setMsg(
        `Evaluated ${res.evaluation.evaluated_rules} rule(s) · ${res.evaluation.firing_upserted} firing · ${res.evaluation.auto_resolved} resolved`
      );
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Rule evaluation failed");
    } finally {
      setEvaluating(false);
    }
  };

  const handleAck = async (alert: AlertInstanceRecord) => {
    setBusyId(alert.id);
    setErr(null);
    try {
      await consoleApi.acknowledgeAlert(alert.id, "Acknowledged in Alerts console");
      setMsg(`Acknowledged '${alert.title}'.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Acknowledge failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleResolve = async (alert: AlertInstanceRecord) => {
    setBusyId(alert.id);
    setErr(null);
    try {
      await consoleApi.resolveAlert(alert.id, "Resolved in Alerts console");
      setMsg(`Resolved '${alert.title}'.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Resolve failed");
    } finally {
      setBusyId(null);
    }
  };

  const handlePromoteToIncident = async (alert: AlertInstanceRecord) => {
    setBusyId(alert.id);
    setErr(null);
    try {
      const sev = alert.severity === "critical" ? "sev1_critical" : alert.severity === "warning" ? "sev2_high" : "sev3_medium";
      const res = await consoleApi.createIncident({
        title: alert.title,
        summary: alert.summary,
        severity: sev,
        environment_id: alert.environment_id,
        linked_alert_id: alert.id,
        linked_proposal_id: alert.linked_proposal_id,
      });
      setMsg(`Promoted to incident '${res.incident.title}'.`);
      navigate(`/incidents?incident=${encodeURIComponent(res.incident.id)}`);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to promote alert to incident");
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleRule = async (ruleId: string, enabled: boolean) => {
    setBusyId(ruleId);
    setErr(null);
    try {
      await consoleApi.updateAlertRule(ruleId, { enabled });
      setMsg(enabled ? "Rule enabled." : "Rule paused.");
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to update alert rule");
    } finally {
      setBusyId(null);
    }
  };

  const visibleAlerts = useMemo(() => {
    const all = data?.alerts ?? [];
    if (tab === "active") return all.filter((a) => a.status === "firing" || a.status === "acknowledged");
    if (tab === "silenced") return all.filter((a) => a.status === "silenced");
    if (tab === "resolved") return all.filter((a) => a.status === "resolved");
    return [];
  }, [data?.alerts, tab]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Alerts" />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const canRespond = canRespondToAlerts(session);
  const summary = data?.summary;
  const rules = data?.rules ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Alerts"
        meta={summary ? <span className="tabular-nums">{summary.enabled_rules_count} active rule(s)</span> : undefined}
        actions={
          <>
            {canRespond && (
              <button
                type="button"
                disabled={evaluating || loading}
                onClick={() => void handleEvaluate()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 text-[12.5px] font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink disabled:opacity-50 transition-colors"
              >
                <Play className="w-3.5 h-3.5 text-accent-ink" strokeWidth={1.5} />
                <span>{evaluating ? "Evaluating…" : "Evaluate rules"}</span>
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowNewRule((v) => !v)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12.5px] font-medium text-white hover:bg-accent-hover transition-colors"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>New alert rule</span>
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              aria-label="Refresh alerts"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink disabled:opacity-50 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Active alerts"
          value={loading && !summary ? "—" : (summary?.active_count ?? 0)}
          sublabel={`${summary?.firing_count ?? 0} firing`}
          icon={<Bell className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-surface-subtle text-ink-secondary border border-hairline"
          active={tab === "active"}
          onClick={() => setTab("active")}
        />
        <StatCell
          label="Critical"
          value={loading && !summary ? "—" : (summary?.critical_active ?? 0)}
          sublabel={summary?.critical_active ? "attention" : "clear"}
          icon={<ShieldAlert className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-status-danger-bg text-status-danger border border-status-danger-border"
          valueTone={(summary?.critical_active ?? 0) > 0 ? "text-status-danger" : "text-ink"}
        />
        <StatCell
          label="Warning"
          value={loading && !summary ? "—" : (summary?.warning_active ?? 0)}
          sublabel={`${summary?.silenced_count ?? 0} silenced`}
          icon={<AlertTriangle className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-status-warn-bg text-status-warn border border-status-warn-border"
          valueTone={(summary?.warning_active ?? 0) > 0 ? "text-status-warn" : "text-ink"}
        />
        <StatCell
          label="Resolved · 24h"
          value={loading && !summary ? "—" : (summary?.resolved_24h ?? 0)}
          sublabel={
            summary?.median_resolve_minutes_24h !== null && summary?.median_resolve_minutes_24h !== undefined
              ? `median ${summary.median_resolve_minutes_24h}m`
              : "24h"
          }
          icon={<CheckCircle2 className="w-4 h-4" strokeWidth={1.5} />}
          iconBg="bg-status-ok-bg text-status-ok border border-status-ok-border"
          active={tab === "resolved"}
          onClick={() => setTab("resolved")}
        />
      </StatStrip>

      {msg && (
        <div role="status" className="rounded-xl border border-status-ok-border bg-status-ok-bg px-4 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && <ErrorState title="Alert operation failed." message={err} onRetry={() => void load()} />}

      {isAdmin && showNewRule && (
        <form
          aria-label="Create deterministic alert rule"
          onSubmit={(e) => void handleCreateRule(e)}
          className="console-card p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-medium text-ink">New alert rule</h2>
            <button
              type="button"
              aria-label="Close new alert rule form"
              onClick={() => setShowNewRule(false)}
              className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12.5px]">
            <div className="sm:col-span-2">
              <label htmlFor="alert-rule-name" className="block font-medium text-ink-secondary mb-1">
                Rule name
              </label>
              <input
                id="alert-rule-name"
                type="text"
                required
                minLength={3}
                maxLength={120}
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="Edge gateway offline > 5m"
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-1.5 text-ink"
              />
            </div>
            <div>
              <label htmlFor="alert-rule-type" className="block font-medium text-ink-secondary mb-1">
                Condition
              </label>
              <select
                id="alert-rule-type"
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as AlertRuleType)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-2.5 py-1.5 text-ink"
              >
                {(Object.keys(RULE_TYPE_LABELS) as AlertRuleType[]).map((rt) => (
                  <option key={rt} value={rt}>
                    {RULE_TYPE_LABELS[rt]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="alert-rule-severity" className="block font-medium text-ink-secondary mb-1">
                Severity
              </label>
              <select
                id="alert-rule-severity"
                value={ruleSeverity}
                onChange={(e) => setRuleSeverity(e.target.value as AlertSeverity)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-2.5 py-1.5 text-ink"
              >
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </select>
            </div>
            <div>
              <label htmlFor="alert-rule-env" className="block font-medium text-ink-secondary mb-1">
                Environment
              </label>
              <select
                id="alert-rule-env"
                value={ruleEnvId}
                onChange={(e) => setRuleEnvId(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-2.5 py-1.5 text-ink"
              >
                <option value="ALL">All environments</option>
                {envs.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="alert-rule-threshold" className="block font-medium text-ink-secondary mb-1">
                Threshold
              </label>
              <input
                id="alert-rule-threshold"
                type="number"
                min={1}
                max={100000}
                value={ruleThreshold}
                onChange={(e) => setRuleThreshold(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-1.5 text-ink"
              />
            </div>
            <div>
              <label htmlFor="alert-rule-window" className="block font-medium text-ink-secondary mb-1">
                Window (min)
              </label>
              <input
                id="alert-rule-window"
                type="number"
                min={1}
                max={10080}
                value={ruleWindow}
                onChange={(e) => setRuleWindow(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-1.5 text-ink"
              />
            </div>
            <div>
              <label htmlFor="alert-rule-channel" className="block font-medium text-ink-secondary mb-1">
                Channel
              </label>
              <input
                id="alert-rule-channel"
                type="text"
                value={ruleChannel}
                onChange={(e) => setRuleChannel(e.target.value)}
                placeholder="console_inbox"
                className="w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-1.5 font-mono text-ink"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewRule(false)}
              className="rounded-lg border border-hairline bg-surface-subtle px-3 py-1.5 text-[12.5px] font-medium text-ink-secondary hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-accent px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting ? "Saving…" : "Create alert rule"}
            </button>
          </div>
        </form>
      )}

      {/* 2-column Alert Volume + Noisiest Rules */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <section className="console-card p-5 lg:col-span-2">
          <AlertVolumeChart buckets={data?.hourly_volume ?? []} />
        </section>

        <section className="console-card p-5 flex flex-col gap-3">
          <h2 className="text-[14px] font-medium text-ink">Noisiest rules</h2>

          {!data || data.noisiest_rules.length === 0 ? (
            <div className="rounded-lg border border-hairline bg-surface-subtle p-5 text-[12px] text-ink-muted text-center">
              No triggers recorded
            </div>
          ) : (
            <ul className="divide-y divide-hairline">
              {data.noisiest_rules.map((nr) => (
                <li key={`${nr.rule_id ?? nr.rule_name}`} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink truncate">{nr.rule_name}</div>
                    <div className="text-[11.5px] font-mono text-ink-muted truncate">{nr.environment_name}</div>
                  </div>
                  <span className="font-mono text-[13px] font-semibold text-ink tabular-nums shrink-0">
                    {nr.trigger_count}×
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Main Alerts & Rules Table — 56px Kestrel rows, clean overflow menu */}
      <DataTableCard
        title={tab === "rules" ? `Rules (${rules.length})` : `Active alerts (${visibleAlerts.length})`}
        toolbar={
          <SegmentedTabs
            ariaLabel="Alert lifecycle view"
            value={tab}
            onChange={setTab}
            options={[
              { value: "active", label: "Active", count: summary?.active_count ?? 0 },
              { value: "silenced", label: "Silenced", count: summary?.silenced_count ?? 0 },
              { value: "resolved", label: "Resolved", count: (data?.alerts ?? []).filter((a) => a.status === "resolved").length },
              { value: "rules", label: "Rules", count: rules.length },
            ]}
          />
        }
      >
        {tab === "rules" ? (
          rules.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No alert rules"
                description="Create a rule to monitor Edge health, dead-letter queues, or reconciliation."
                action={
                  isAdmin ? (
                    <button
                      type="button"
                      onClick={() => setShowNewRule(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-accent-hover"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New alert rule
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-hairline bg-surface-subtle text-[12px] text-ink-muted">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Rule</th>
                    <th className="px-4 py-2.5 font-medium">Scope</th>
                    <th className="px-4 py-2.5 font-medium">Severity</th>
                    <th className="px-4 py-2.5 font-medium">Channel</th>
                    <th className="px-5 py-2.5 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {rules.map((r) => {
                    const sev = severityBadge(r.severity);
                    return (
                      <tr key={r.id} className="hover:bg-surface-hover transition-colors">
                        <td className="px-5 py-3.5">
                          <div className="font-medium text-ink">{r.name}</div>
                          <div className="text-[11.5px] text-ink-muted mt-0.5">
                            {RULE_TYPE_LABELS[r.rule_type]} · &ge;{r.threshold} / {r.window_minutes}m
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[12px] text-ink-secondary">
                          {r.environment_name ?? "all environments"}
                        </td>
                        <td className="px-4 py-3.5">
                          <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${sev.cls}`}>
                            {sev.label}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-[12px] text-ink-muted">{r.routing_channel}</td>
                        <td className="px-5 py-3.5 text-right">
                          <div className="inline-flex items-center gap-2.5">
                            <span className={`text-[12px] font-medium ${r.enabled ? "text-status-ok" : "text-ink-muted"}`}>
                              {r.enabled ? "Enabled" : "Paused"}
                            </span>
                            {isAdmin && (
                              <button
                                type="button"
                                disabled={busyId === r.id}
                                onClick={() => void handleToggleRule(r.id, !r.enabled)}
                                className="text-[12px] font-medium text-accent-ink hover:underline disabled:opacity-50"
                              >
                                {r.enabled ? "Pause" : "Enable"}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : visibleAlerts.length === 0 ? (
          <div className="p-5">
            <EmptyState title={`No ${tab} alerts`} description="All monitored signals are clear." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
                <thead className="border-b border-hairline bg-surface-subtle text-[12px] text-ink-muted">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Alert</th>
                    <th className="px-3 py-2.5 font-medium">Scope</th>
                    <th className="px-3 py-2.5 font-medium">Severity</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-3 py-2.5 font-medium">Duration</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
              <tbody className="divide-y divide-hairline">
                {visibleAlerts.map((alert) => {
                  const sev = severityBadge(alert.severity);
                  const isBusy = busyId === alert.id;
                  const ackLabel = alert.acknowledged_by ? formatActorName(alert.acknowledged_by, session) : null;

                  const menuItems: RowActionItem[] = [];
                  if (isAdmin && (alert.status === "firing" || alert.status === "acknowledged")) {
                    menuItems.push({
                      id: "silence",
                      label: "Silence for 60m",
                      icon: <BellOff className="w-3.5 h-3.5" />,
                      disabled: isBusy,
                      onSelect: () => setSilenceTarget(alert),
                    });
                  }
                  if (canRespond && !alert.linked_incident_id && alert.status === "firing") {
                    menuItems.push({
                      id: "promote",
                      label: "Promote to incident",
                      icon: <Siren className="w-3.5 h-3.5" />,
                      disabled: isBusy,
                      onSelect: () => void handlePromoteToIncident(alert),
                    });
                  }
                  if (canRespond && alert.status !== "resolved") {
                    menuItems.push({
                      id: "resolve",
                      label: "Mark resolved",
                      icon: <Check className="w-3.5 h-3.5" />,
                      dividerBefore: menuItems.length > 0,
                      disabled: isBusy,
                      onSelect: () => void handleResolve(alert),
                    });
                  }

                  return (
                    <tr key={alert.id} className="hover:bg-surface-hover transition-colors">
                      <td className="px-4 py-3.5 max-w-[280px]">
                        <div className="font-medium text-ink flex items-center gap-1.5">
                          <span className="truncate">{alert.title}</span>
                          {alert.firing_count > 1 && (
                            <span className="font-mono text-[11px] text-ink-muted shrink-0">({alert.firing_count}×)</span>
                          )}
                        </div>
                        <div className="text-[12px] text-ink-muted mt-0.5 truncate">{alert.summary}</div>
                      </td>
                      <td className="px-3 py-3.5 font-mono text-[12px] text-ink-secondary whitespace-nowrap">
                        {alert.environment_name ?? "all environments"}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap">
                        <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${sev.cls}`}>
                          {sev.label}
                        </span>
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap">
                        {alert.status === "firing" ? (
                          <span className="inline-flex items-center gap-1.5 text-status-danger font-medium text-[12.5px]">
                            <Flame className="w-3.5 h-3.5" strokeWidth={1.5} />
                            <span>Firing</span>
                          </span>
                        ) : alert.status === "acknowledged" ? (
                          <div className="flex items-center gap-2">
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-subtle border border-hairline text-[10px] font-semibold text-ink-secondary">
                              {initialsForActor(ackLabel)}
                            </span>
                            <div>
                              <span className="text-ink font-medium text-[12.5px]">Acknowledged</span>
                              {ackLabel && <div className="text-[11px] text-ink-muted">{ackLabel}</div>}
                            </div>
                          </div>
                        ) : alert.status === "silenced" ? (
                          <span className="inline-flex items-center gap-1.5 text-ink-secondary font-medium text-[12.5px]">
                            <BellOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                            <span>Silenced</span>
                          </span>
                        ) : (
                          <span className="text-status-ok font-medium text-[12.5px]">Resolved</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 whitespace-nowrap tabular-nums">
                        <div className="text-[12.5px] font-medium text-ink">
                          {formatDurationSince(alert.first_triggered_at, alert.resolved_at)}
                        </div>
                        <div className="font-mono text-[11px] text-ink-muted">
                          {formatUtcShort(alert.last_triggered_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {canRespond && alert.status === "firing" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAck(alert)}
                              className="rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50 transition-colors"
                            >
                              Acknowledge
                            </button>
                          )}
                          {canRespond && alert.status === "acknowledged" && !alert.linked_incident_id && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePromoteToIncident(alert)}
                              className="rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[12px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-50 transition-colors"
                            >
                              Promote to incident
                            </button>
                          )}
                          {alert.linked_incident_id && (
                            <Link
                              to={`/incidents?incident=${encodeURIComponent(alert.linked_incident_id)}`}
                              className="text-[12px] font-medium text-accent-ink hover:underline px-1.5"
                            >
                              Open incident
                            </Link>
                          )}
                          <RowActionMenu label={`Actions for ${alert.title}`} items={menuItems} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DataTableCard>

      {attention && attention.items.length > 0 && (
        <DataTableCard title={`Live telemetry signals (${attention.items.length})`}>
          <div className="divide-y divide-hairline">
            {attention.items.slice(0, 4).map((item) => (
              <div key={item.id} className="px-5 py-3 flex items-center justify-between gap-4 text-[12.5px]">
                <div className="min-w-0 flex-1 flex items-center gap-2">
                  <span className="font-medium text-ink shrink-0">{cleanOperationalTitle(item.title)}</span>
                  <span className="text-ink-muted truncate">{item.detail}</span>
                </div>
                <Link to={item.link_to} className="font-medium text-accent-ink hover:underline shrink-0 whitespace-nowrap">
                  Open
                </Link>
              </div>
            ))}
          </div>
        </DataTableCard>
      )}

      <ConfirmationDialog
        open={silenceTarget !== null}
        title="Silence alert for 60 minutes"
        description={`Suppress '${silenceTarget?.title ?? ""}' for 60 minutes. Logged in the tenant audit trail.`}
        confirmLabel="Silence alert"
        busy={busyId !== null}
        error={err}
        onCancel={() => setSilenceTarget(null)}
        onConfirm={async (reason) => {
          if (!silenceTarget) return;
          setBusyId(silenceTarget.id);
          setErr(null);
          try {
            await consoleApi.silenceAlert(silenceTarget.id, 60, reason);
            setSilenceTarget(null);
            setMsg(`Silenced '${silenceTarget.title}' for 60 minutes.`);
            await load();
          } catch (ex: unknown) {
            setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Silence failed");
          } finally {
            setBusyId(null);
          }
        }}
      />
    </div>
  );
}
