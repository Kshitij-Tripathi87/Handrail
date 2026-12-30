import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Flame,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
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
import { canManageSecurity, hasAnyRole } from "../lib/rbac";

const RULE_TYPE_LABELS: Record<AlertRuleType, string> = {
  edge_offline: "Edge offline or stale heartbeat",
  dlq_non_empty: "Dead-letter outbox non-empty",
  reconciliation_required: "Proposal requires reconciliation",
  approval_sla_breach: "Approval SLA breach",
  policy_denial_spike: "Policy denial spike",
  checkpoint_unanchored_backlog: "Unanchored checkpoint backlog",
  kill_switch_engaged: "Environment kill switch engaged",
};

function severityBadge(sev: AlertSeverity): { label: string; cls: string } {
  switch (sev) {
    case "critical":
      return { label: "Critical", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" };
    case "warning":
      return { label: "Warning", cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" };
    default:
      return { label: "Info", cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]" };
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

function formatActorLabel(actor: string, session: SessionInfo | null): string {
  if (session && actor === session.id) return session.subject;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(actor) ? `${actor.slice(0, 8)}…` : actor;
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

  // New alert rule form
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
      setMsg(`Created deterministic alert rule '${res.rule.name}'. Click Evaluate rules to test live telemetry.`);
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
        `Evaluated ${res.evaluation.evaluated_rules} enabled rule(s): ${res.evaluation.firing_upserted} firing condition(s), ${res.evaluation.auto_resolved} auto-resolved.`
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
      setMsg(`Acknowledged alert '${alert.title}'.`);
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
      setMsg(`Resolved alert '${alert.title}'.`);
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
      setMsg(`Promoted alert to incident '${res.incident.title}'.`);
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
      setMsg(enabled ? "Alert rule enabled." : "Alert rule paused.");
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
        <PageHeader title="Alerts" subtitle="Deterministic alert rules, deduplicated alert instances, and routing." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const canRespond = hasAnyRole(session, "reviewer", "security_admin", "org_owner");
  const summary = data?.summary;
  const rules = data?.rules ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Alerts"
        subtitle={
          summary
            ? `${summary.enabled_rules_count} active alert rule(s) · deterministic evaluation against live Control Plane telemetry`
            : "Deterministic alert rules, deduplicated alert instances, and auditable incident escalation."
        }
        actions={
          <>
            <button
              type="button"
              disabled={evaluating || loading}
              onClick={() => void handleEvaluate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 text-[#1d4ed8]" />
              {evaluating ? "Evaluating…" : "Evaluate rules"}
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowNewRule((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af]"
              >
                <Plus className="w-3.5 h-3.5" />
                New alert rule
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </>
        }
      />

      {/* 4-cell KPI Strip matching Enterprise Console visual system */}
      <StatStrip columns={4}>
        <StatCell
          label="Active alerts"
          value={loading && !summary ? "—" : (summary?.active_count ?? 0)}
          sublabel={`${summary?.firing_count ?? 0} firing now`}
          icon={<Bell className="w-4 h-4" />}
          iconBg="bg-[#f2f4f7] text-[#344054]"
          active={tab === "active"}
          onClick={() => setTab("active")}
        />
        <StatCell
          label="Critical"
          value={loading && !summary ? "—" : (summary?.critical_active ?? 0)}
          sublabel={summary?.critical_active ? "immediate attention" : "clear"}
          icon={<ShieldAlert className="w-4 h-4" />}
          iconBg="bg-[#fef3f2] text-[#d92d20]"
          valueTone={(summary?.critical_active ?? 0) > 0 ? "text-[#b42318]" : "text-[#101828]"}
        />
        <StatCell
          label="Warning"
          value={loading && !summary ? "—" : (summary?.warning_active ?? 0)}
          sublabel={`${summary?.silenced_count ?? 0} silenced`}
          icon={<AlertTriangle className="w-4 h-4" />}
          iconBg="bg-[#fffaeb] text-[#dc6803]"
          valueTone={(summary?.warning_active ?? 0) > 0 ? "text-[#b54708]" : "text-[#101828]"}
        />
        <StatCell
          label="Resolved · 24h"
          value={loading && !summary ? "—" : (summary?.resolved_24h ?? 0)}
          sublabel={
            summary?.median_resolve_minutes_24h !== null && summary?.median_resolve_minutes_24h !== undefined
              ? `median ${summary.median_resolve_minutes_24h}m to resolve`
              : "no resolutions in 24h"
          }
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg="bg-[#ecfdf3] text-[#067647]"
          active={tab === "resolved"}
          onClick={() => setTab("resolved")}
        />
      </StatStrip>

      {msg && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
          {msg}
        </div>
      )}
      {err && <ErrorState title="Alert operation failed." message={err} onRetry={() => void load()} />}

      {/* Create Alert Rule Form */}
      {isAdmin && showNewRule && (
        <form
          aria-label="Create deterministic alert rule"
          onSubmit={(e) => void handleCreateRule(e)}
          className="console-card p-4 space-y-3.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[#101828]">Create deterministic alert rule</h2>
              <p className="text-[12px] text-[#667085] mt-0.5">
                Rules evaluate live persisted Control Plane state and deduplicate active incidents by tenant and scope.
              </p>
            </div>
            <button
              type="button"
              aria-label="Close new alert rule form"
              onClick={() => setShowNewRule(false)}
              className="rounded-md p-1 text-[#667085] hover:bg-[#f2f4f7]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
            <div className="sm:col-span-2">
              <label htmlFor="alert-rule-name" className="block font-medium text-[#344054] mb-1">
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
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[#101828]"
              />
            </div>
            <div>
              <label htmlFor="alert-rule-type" className="block font-medium text-[#344054] mb-1">
                Condition
              </label>
              <select
                id="alert-rule-type"
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as AlertRuleType)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
              >
                {(Object.keys(RULE_TYPE_LABELS) as AlertRuleType[]).map((rt) => (
                  <option key={rt} value={rt}>
                    {RULE_TYPE_LABELS[rt]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="alert-rule-severity" className="block font-medium text-[#344054] mb-1">
                Severity
              </label>
              <select
                id="alert-rule-severity"
                value={ruleSeverity}
                onChange={(e) => setRuleSeverity(e.target.value as AlertSeverity)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
              >
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </select>
            </div>

            <div>
              <label htmlFor="alert-rule-env" className="block font-medium text-[#344054] mb-1">
                Environment scope
              </label>
              <select
                id="alert-rule-env"
                value={ruleEnvId}
                onChange={(e) => setRuleEnvId(e.target.value)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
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
              <label htmlFor="alert-rule-threshold" className="block font-medium text-[#344054] mb-1">
                Threshold
              </label>
              <input
                id="alert-rule-threshold"
                type="number"
                min={1}
                max={100000}
                value={ruleThreshold}
                onChange={(e) => setRuleThreshold(e.target.value)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[#101828]"
              />
            </div>
            <div>
              <label htmlFor="alert-rule-window" className="block font-medium text-[#344054] mb-1">
                Window (minutes)
              </label>
              <input
                id="alert-rule-window"
                type="number"
                min={1}
                max={10080}
                value={ruleWindow}
                onChange={(e) => setRuleWindow(e.target.value)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[#101828]"
              />
            </div>
            <div>
              <label htmlFor="alert-rule-channel" className="block font-medium text-[#344054] mb-1">
                Routing channel
              </label>
              <input
                id="alert-rule-channel"
                type="text"
                value={ruleChannel}
                onChange={(e) => setRuleChannel(e.target.value)}
                placeholder="console_inbox"
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 font-mono text-[#101828]"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewRule(false)}
              className="rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#1d4ed8] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
            >
              {submitting ? "Saving…" : "Create alert rule"}
            </button>
          </div>
        </form>
      )}

      {/* 2-Column Visual Insight Row (Alert Volume + Noisiest Rules) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="console-card p-4 lg:col-span-2">
          <AlertVolumeChart buckets={data?.hourly_volume ?? []} />
        </section>

        <section className="console-card p-4 flex flex-col justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[#101828]">Noisiest rules</h2>
            <p className="text-[12px] text-[#667085]">Ranked by persisted trigger count</p>
          </div>

          {!data || data.noisiest_rules.length === 0 ? (
            <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-4 text-[12px] text-[#667085]">
              No rules have triggered yet. Create a rule and click <strong>Evaluate rules</strong> to inspect live telemetry.
            </div>
          ) : (
            <ul className="divide-y divide-[#eaecf0]">
              {data.noisiest_rules.map((nr) => (
                <li key={`${nr.rule_id ?? nr.rule_name}`} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#101828] truncate">{nr.rule_name}</div>
                    <div className="text-[11px] font-mono text-[#667085] truncate">{nr.environment_name}</div>
                  </div>
                  <span className="font-mono text-[12.5px] font-semibold text-[#101828] tabular-nums shrink-0">
                    {nr.trigger_count}×
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="text-[11px] text-[#667085] border-t border-[#f2f4f7] pt-2">
            Deduplicated by tenant and rule scope — never inflates duplicate alert storms.
          </div>
        </section>
      </div>

      {/* Main Alerts & Rules Table */}
      <DataTableCard
        title={tab === "rules" ? `Deterministic Alert Rules (${rules.length})` : `Alerts (${visibleAlerts.length})`}
        subtitle={
          tab === "rules"
            ? "Enable, pause, or evaluate rules against real persisted Control Plane state."
            : "Sorted by most recent trigger. Acknowledge, silence, resolve, or promote directly into an auditable incident."
        }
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
            <div className="p-4">
              <EmptyState
                title="No alert rules configured yet"
                description={
                  isAdmin
                    ? "Create a deterministic rule (such as Edge offline, Dead-letter non-empty, or Checkpoint backlog) to monitor your tenant continuously."
                    : "Ask an organization owner or security administrator to configure alert rules."
                }
                action={
                  isAdmin ? (
                    <button
                      type="button"
                      onClick={() => setShowNewRule(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af]"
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
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Rule</th>
                    <th className="px-4 py-2.5 font-medium">Condition</th>
                    <th className="px-4 py-2.5 font-medium">Scope</th>
                    <th className="px-4 py-2.5 font-medium">Severity</th>
                    <th className="px-4 py-2.5 font-medium">Routing</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaecf0]">
                  {rules.map((r) => {
                    const sev = severityBadge(r.severity);
                    return (
                      <tr key={r.id} className="hover:bg-[#f9fafb]">
                        <td className="px-4 py-3 font-medium text-[#101828]">{r.name}</td>
                        <td className="px-4 py-3 text-[#475467]">
                          <div>{RULE_TYPE_LABELS[r.rule_type]}</div>
                          <div className="text-[11px] font-mono text-[#667085]">
                            threshold &ge; {r.threshold} · window {r.window_minutes}m
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-[#475467]">
                          {r.environment_name ?? "all environments"}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${sev.cls}`}>
                            {sev.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-[#667085]">{r.routing_channel}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                                r.enabled
                                  ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                                  : "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]"
                              }`}
                            >
                              {r.enabled ? "Enabled" : "Paused"}
                            </span>
                            {isAdmin && (
                              <button
                                type="button"
                                disabled={busyId === r.id}
                                onClick={() => void handleToggleRule(r.id, !r.enabled)}
                                className="text-[11px] font-medium text-[#1d4ed8] hover:underline disabled:opacity-50"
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
          <div className="p-4">
            <EmptyState
              title={`No ${tab} alerts`}
              description={
                tab === "active"
                  ? "No deterministic alert rules are currently firing. Create rules or click Evaluate rules to re-check live telemetry."
                  : `No alerts are currently in the ${tab} state.`
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Alert</th>
                  <th className="px-4 py-2.5 font-medium">Scope</th>
                  <th className="px-4 py-2.5 font-medium">Severity</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Triggered</th>
                  <th className="px-4 py-2.5 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecf0]">
                {visibleAlerts.map((alert) => {
                  const sev = severityBadge(alert.severity);
                  const isBusy = busyId === alert.id;
                  return (
                    <tr key={alert.id} className="hover:bg-[#f9fafb]">
                      <td className="px-4 py-3">
                        <div className="font-medium text-[#101828] flex items-center gap-1.5">
                          <span>{alert.title}</span>
                          {alert.firing_count > 1 && (
                            <span className="font-mono text-[11px] text-[#667085]">({alert.firing_count}×)</span>
                          )}
                        </div>
                        <div className="text-[11.5px] text-[#667085] mt-0.5 max-w-md">{alert.summary}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[#475467] whitespace-nowrap">
                        {alert.environment_name ?? "all environments"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${sev.cls}`}>
                          {sev.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {alert.status === "firing" ? (
                          <span className="inline-flex items-center gap-1 text-[#b42318] font-medium">
                            <Flame className="w-3.5 h-3.5" />
                            Firing
                          </span>
                        ) : alert.status === "acknowledged" ? (
                          <div>
                            <span className="text-[#101828] font-medium">Acknowledged</span>
                            {alert.acknowledged_by && (
                              <div className="text-[11px] text-[#667085]">
                                {formatActorLabel(alert.acknowledged_by, session)}
                              </div>
                            )}
                          </div>
                        ) : alert.status === "silenced" ? (
                          <div>
                            <span className="inline-flex items-center gap-1 text-[#475467] font-medium">
                              <BellOff className="w-3 h-3" />
                              Silenced
                            </span>
                            {alert.silenced_until && (
                              <div className="text-[11px] font-mono text-[#667085]">
                                until {formatUtcShort(alert.silenced_until)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#067647] font-medium">Resolved</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-mono text-[11px] text-[#475467] tabular-nums">
                          {formatUtcShort(alert.last_triggered_at)}
                        </div>
                        <div className="text-[11px] text-[#667085] tabular-nums">
                          {formatDurationSince(alert.first_triggered_at, alert.resolved_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canRespond && alert.status === "firing" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAck(alert)}
                              className="rounded-md border border-[#d0d5dd] bg-white px-2 py-1 text-[11px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
                            >
                              Acknowledge
                            </button>
                          )}
                          {isAdmin && (alert.status === "firing" || alert.status === "acknowledged") && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setSilenceTarget(alert)}
                              className="rounded-md border border-[#d0d5dd] bg-white px-2 py-1 text-[11px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
                            >
                              Silence
                            </button>
                          )}
                          {canRespond && !alert.linked_incident_id && alert.status !== "resolved" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePromoteToIncident(alert)}
                              className="rounded-md border border-[#b2ddff] bg-[#eff8ff] px-2 py-1 text-[11px] font-medium text-[#175cd3] hover:bg-[#d1e9ff] disabled:opacity-50"
                            >
                              Promote to incident
                            </button>
                          )}
                          {alert.linked_incident_id && (
                            <Link
                              to={`/incidents?incident=${encodeURIComponent(alert.linked_incident_id)}`}
                              className="text-[11px] font-medium text-[#1d4ed8] hover:underline"
                            >
                              Open incident
                            </Link>
                          )}
                          {canRespond && alert.status !== "resolved" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResolve(alert)}
                              className="rounded-md border border-[#abefc6] bg-[#ecfdf3] px-2 py-1 text-[11px] font-medium text-[#067647] hover:bg-[#d1fadf] disabled:opacity-50"
                            >
                              Resolve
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
        )}
      </DataTableCard>

      {/* Live Unruled Attention Signals (never hides unruled operational hazards) */}
      {attention && attention.items.length > 0 && (
        <DataTableCard
          title={`Live Control Plane Attention Signals (${attention.items.length})`}
          subtitle="Direct real-time signals from Edge heartbeats, reconciliation tasks, and evidence verification."
        >
          <div className="divide-y divide-[#eaecf0]">
            {attention.items.slice(0, 5).map((item) => (
              <div key={item.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-[12px]">
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-[#101828]">{item.title}</span>
                  <span className="text-[#667085] ml-2">{item.detail}</span>
                </div>
                <Link to={item.link_to} className="font-medium text-[#1d4ed8] hover:underline shrink-0">
                  Open record
                </Link>
              </div>
            ))}
          </div>
        </DataTableCard>
      )}

      <ConfirmationDialog
        open={silenceTarget !== null}
        title="Silence Alert for 60 Minutes"
        description={`Temporarily suppress '${silenceTarget?.title ?? ""}' for 60 minutes. Suppression is recorded in the immutable tenant audit log.`}
        confirmLabel="Silence Alert"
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
