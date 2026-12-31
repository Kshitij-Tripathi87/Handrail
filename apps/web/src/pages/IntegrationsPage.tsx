import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Database,
  KeyRound,
  Lock,
  Plug,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Unplug,
  X,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type EnvironmentInfo,
  type IntegrationCategory,
  type IntegrationConnectorId,
  type IntegrationDataClassification,
  type IntegrationHealthStatus,
  type IntegrationHealthTestResponse,
  type IntegrationManifest,
  type IntegrationRecord,
  type SessionInfo,
} from "../api";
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
import { canManageIntegrations } from "../lib/rbac";

const CATEGORY_META: Record<IntegrationCategory, { label: string; icon: typeof Plug }> = {
  agent_framework_mcp: { label: "Agent Frameworks & MCP", icon: Bot },
  database: { label: "Databases", icon: Database },
  cloud_kubernetes: { label: "Cloud & Kubernetes", icon: Server },
  identity_sso: { label: "Identity & SSO", icon: KeyRound },
  enterprise_saas: { label: "Enterprise SaaS", icon: Plug },
};

const HEALTH_STYLE: Record<IntegrationHealthStatus, { label: string; cls: string }> = {
  healthy: { label: "Healthy", cls: "border-status-ok-border bg-status-ok-bg text-status-ok" },
  unverified: { label: "Unverified", cls: "border-status-info-border bg-status-info-bg text-status-info" },
  degraded: { label: "Degraded", cls: "border-status-warn-border bg-status-warn-bg text-status-warn" },
  error: { label: "Error", cls: "border-status-danger-border bg-status-danger-bg text-status-danger" },
  disconnected: { label: "Disconnected", cls: "border-hairline bg-surface-subtle text-ink-muted" },
};

type StatusFilter = "all" | "healthy" | "unverified" | "attention" | "disconnected";

function authTypeLabel(authType: IntegrationRecord["auth_type"]): string {
  switch (authType) {
    case "edge_local_secret":
      return "Edge-local secret pointer";
    case "scoped_bearer_token":
      return "Scoped agent bearer key";
    case "oidc_pkce":
      return "OIDC PKCE S256";
    case "read_only_service_account":
      return "Read-only ServiceAccount";
    default:
      return authType;
  }
}

export function IntegrationsPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");

  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [catalog, setCatalog] = useState<IntegrationManifest[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lastCheckById, setLastCheckById] = useState<Record<string, IntegrationHealthTestResponse>>({});

  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [connectorId, setConnectorId] = useState<IntegrationConnectorId>("postgresql");
  const [envId, setEnvId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [secretRef, setSecretRef] = useState("");
  const [dataClassification, setDataClassification] =
    useState<IntegrationDataClassification>("restricted_pii_redacted");

  const [disconnectTarget, setDisconnectTarget] = useState<IntegrationRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const effectiveEnvFilter =
    requestedEnv && requestedEnv !== "ALL"
      ? requestedEnv
      : activeEnvironmentId !== "ALL"
        ? activeEnvironmentId
        : undefined;

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [intRes, envRes] = await Promise.all([
        consoleApi.listIntegrations(effectiveEnvFilter),
        consoleApi.listEnvironments(),
      ]);
      const items = Array.isArray(intRes?.integrations) ? intRes.integrations : [];
      const manifests = Array.isArray(intRes?.catalog) ? intRes.catalog : [];
      const environments = Array.isArray(envRes?.environments) ? envRes.environments : [];
      setIntegrations(items);
      setCatalog(manifests);
      setEnvs(environments);
      setEnvId((prev) => {
        if (prev && environments.some((e) => e.id === prev)) return prev;
        if (effectiveEnvFilter && environments.some((e) => e.id === effectiveEnvFilter)) {
          return effectiveEnvFilter;
        }
        return environments[0]?.id ?? "";
      });
      setErr(null);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load integrations");
    } finally {
      setLoading(false);
    }
  }, [session, effectiveEnvFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envId) return;
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createIntegration({
        connector_id: connectorId,
        environment_id: envId,
        display_name: displayName.trim(),
        secret_ref: secretRef.trim() ? secretRef.trim() : null,
        data_classification: dataClassification,
      });
      setDisplayName("");
      setSecretRef("");
      setShowRegisterForm(false);
      setSelectedId(res.integration.id);
      setMsg(res.notice);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to register integration");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRunHealthCheck = async (integration: IntegrationRecord) => {
    setTestingId(integration.id);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.testIntegration(integration.id);
      setLastCheckById((prev) => ({ ...prev, [integration.id]: res }));
      setSelectedId(integration.id);
      setMsg(`Health check for '${integration.display_name}': ${res.health_status} — ${res.detail}`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Connector health check failed");
    } finally {
      setTestingId(null);
    }
  };

  const filteredIntegrations = useMemo(() => {
    return integrations.filter((item) => {
      if (statusFilter === "all") return true;
      if (statusFilter === "healthy") return item.health_status === "healthy";
      if (statusFilter === "unverified") return item.health_status === "unverified";
      if (statusFilter === "attention") {
        return item.health_status === "degraded" || item.health_status === "error";
      }
      return item.health_status === "disconnected";
    });
  }, [integrations, statusFilter]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Integrations" subtitle="Connector manifests and live Edge, agent, and IdP verification" />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageIntegrations(session);
  const activeCount = integrations.filter((i) => i.health_status !== "disconnected").length;
  const healthyCount = integrations.filter((i) => i.health_status === "healthy").length;
  const unverifiedCount = integrations.filter((i) => i.health_status === "unverified").length;
  const attentionCount = integrations.filter(
    (i) => i.health_status === "degraded" || i.health_status === "error"
  ).length;
  const disconnectedCount = integrations.filter((i) => i.health_status === "disconnected").length;

  const selectedIntegration = integrations.find((i) => i.id === selectedId) ?? null;
  const selectedManifest = selectedIntegration
    ? catalog.find((c) => c.connector_id === selectedIntegration.connector_id) ?? null
    : null;
  const selectedFormManifest = catalog.find((c) => c.connector_id === connectorId) ?? null;
  const selectedLastCheck = selectedIntegration ? lastCheckById[selectedIntegration.id] ?? null : null;

  const formVisible = isAdmin && (showRegisterForm || (!loading && integrations.length === 0 && envs.length > 0));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Integrations"
        subtitle="Non-secret connector manifests with explicit read, preview, and verify boundaries"
        actions={
          <>
            {isAdmin && envs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRegisterForm((v) => !v)}
                className={formVisible ? "btn-secondary" : "btn-primary"}
              >
                {formVisible ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                {formVisible ? "Close form" : "Register integration"}
              </button>
            )}
            <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary">
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Active manifests"
          value={loading ? "—" : activeCount}
          sublabel={`${integrations.length} total registered`}
          icon={<Plug className="w-4 h-4" />}
          iconBg="bg-accent-soft text-accent-ink"
          active={statusFilter === "all"}
          onClick={() => setStatusFilter("all")}
        />
        <StatCell
          label="Verified healthy"
          value={loading ? "—" : healthyCount}
          sublabel="passed live health check"
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg={healthyCount > 0 ? "bg-status-ok-bg text-status-ok" : "bg-surface-subtle text-ink-muted"}
          active={statusFilter === "healthy"}
          onClick={() => setStatusFilter("healthy")}
        />
        <StatCell
          label="Unverified or degraded"
          value={loading ? "—" : unverifiedCount + attentionCount}
          sublabel={`${unverifiedCount} unverified · ${attentionCount} degraded/error`}
          icon={<AlertTriangle className="w-4 h-4" />}
          iconBg={
            unverifiedCount + attentionCount > 0
              ? "bg-status-warn-bg text-status-warn"
              : "bg-surface-subtle text-ink-muted"
          }
          valueTone={unverifiedCount + attentionCount > 0 ? "text-status-warn" : "text-ink"}
          active={statusFilter === "unverified" || statusFilter === "attention"}
          onClick={() => setStatusFilter(attentionCount > 0 ? "attention" : "unverified")}
        />
        <StatCell
          label="Mutation capability"
          value="Disabled"
          sublabel="Gate G7 shadow-only beta"
          icon={<Lock className="w-4 h-4" />}
          iconBg="bg-surface-subtle text-ink-muted"
        />
      </StatStrip>

      <div className="rounded-xl border border-hairline bg-surface-subtle px-4 py-2.5 text-[12px] text-ink-secondary flex items-center gap-2.5">
        <Lock className="w-3.5 h-3.5 text-accent-ink shrink-0" aria-hidden="true" />
        <span>
          <strong className="text-ink">Zero Control Plane target secrets:</strong> supply only non-secret Edge pointers
          such as <code className="text-ink">edge_secret://pilot-shadow/pg-readonly</code>.
        </span>
      </div>

      {loading && (
        <p role="status" className="text-[12px] text-ink-muted">
          Loading registered integrations and connector catalog...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Integration request failed"
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {!isAdmin && (
        <div className="rounded-xl border border-hairline bg-surface-subtle px-4 py-2.5 text-[12px] text-ink-secondary">
          Read-only view: registering, testing, or disconnecting integrations requires <code>developer</code>,{" "}
          <code>security_admin</code>, or <code>org_owner</code>.
        </div>
      )}

      {/* Register Integration Form */}
      {formVisible && (
        <form
          aria-label="Register integration manifest"
          onSubmit={(e) => void handleRegister(e)}
          className="console-card p-5 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-ink">Register integration manifest</h2>
              <p className="text-[12px] text-ink-muted mt-0.5">
                Starts unverified with <code className="text-ink-secondary">mutate: false</code> until health-checked
              </p>
            </div>
            {integrations.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRegisterForm(false)}
                className="btn-icon h-7 w-7"
                aria-label="Close registration form"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
            <div>
              <label htmlFor="int-connector" className="block font-medium text-ink-secondary mb-1">
                Connector
              </label>
              <select
                id="int-connector"
                value={connectorId}
                onChange={(e) => setConnectorId(e.target.value as IntegrationConnectorId)}
                className="field-select w-full"
              >
                {catalog.map((m) => (
                  <option key={m.connector_id} value={m.connector_id}>
                    {m.display_name} ({m.beta_stage === "validated_beta" ? "Beta" : "Partner scoped"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="int-env" className="block font-medium text-ink-secondary mb-1">
                Environment
              </label>
              <select
                id="int-env"
                value={envId}
                onChange={(e) => setEnvId(e.target.value)}
                className="field-select w-full"
              >
                {envs.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="int-display-name" className="block font-medium text-ink-secondary mb-1">
                Display name
              </label>
              <input
                id="int-display-name"
                type="text"
                required
                minLength={2}
                maxLength={120}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Primary CRM PostgreSQL"
                className="field-input"
              />
            </div>

            <div>
              <label htmlFor="int-classification" className="block font-medium text-ink-secondary mb-1">
                Data classification
              </label>
              <select
                id="int-classification"
                value={dataClassification}
                onChange={(e) => setDataClassification(e.target.value as IntegrationDataClassification)}
                className="field-select w-full"
              >
                <option value="restricted_pii_redacted">Restricted (PII redacted)</option>
                <option value="confidential">Confidential</option>
                <option value="internal">Internal</option>
                <option value="public">Public</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-[12px] items-end">
            <div className="lg:col-span-2">
              <label htmlFor="int-secret-ref" className="block font-medium text-ink-secondary mb-1">
                Non-secret Edge reference pointer (optional)
              </label>
              <input
                id="int-secret-ref"
                type="text"
                maxLength={256}
                value={secretRef}
                onChange={(e) => setSecretRef(e.target.value)}
                placeholder="edge_secret://pilot-shadow/crm-pg-readonly"
                className="field-input font-mono"
              />
            </div>
            <div className="flex justify-end">
              <button type="submit" disabled={submitting || !envId} className="btn-primary h-9 px-4">
                {submitting ? "Registering..." : "Save manifest (unverified)"}
              </button>
            </div>
          </div>

          {selectedFormManifest && (
            <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2 text-[12px] text-ink-secondary flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong className="text-ink">{selectedFormManifest.vendor_protocol}</strong> · Auth:{" "}
                {authTypeLabel(selectedFormManifest.auth_type)} · Verification: {selectedFormManifest.health_check_method}
              </span>
              <span className="font-mono text-[11px] text-ink-muted">mutate: false</span>
            </div>
          )}
        </form>
      )}

      {/* Registered Integrations Table + Detail Inspector */}
      <div className={`grid grid-cols-1 ${selectedIntegration ? "xl:grid-cols-3" : ""} gap-4 items-start`}>
        <div className={selectedIntegration ? "xl:col-span-2" : ""}>
          <DataTableCard
            title={`Registered Integrations (${filteredIntegrations.length})`}
            subtitle="Run a live health check to verify Edge heartbeat, policy sync, or scoped agent readiness"
            toolbar={
              <SegmentedTabs
                ariaLabel="Filter integrations by health"
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { value: "all", label: "All", count: integrations.length },
                  { value: "healthy", label: "Healthy", count: healthyCount },
                  { value: "unverified", label: "Unverified", count: unverifiedCount },
                  { value: "attention", label: "Degraded / Error", count: attentionCount },
                  { value: "disconnected", label: "Disconnected", count: disconnectedCount },
                ]}
              />
            }
          >
            {!loading && filteredIntegrations.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title={
                    integrations.length === 0
                      ? "No integrations registered yet"
                      : "No integrations match this status filter"
                  }
                  description={
                    integrations.length === 0
                      ? isAdmin
                        ? "Register a PostgreSQL, MySQL, MCP, SDK, Kubernetes, or OIDC connector manifest above, then run a health check."
                        : "Ask an organization owner or security administrator to register your first connector manifest."
                      : "Switch back to All to inspect every registered connector manifest."
                  }
                  action={
                    integrations.length > 0 ? (
                      <button type="button" onClick={() => setStatusFilter("all")} className="btn-secondary">
                        Show all integrations
                      </button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px]">
                  <thead className="table-head">
                    <tr>
                      <th className="table-th">Connector</th>
                      <th className="table-th">Environment</th>
                      <th className="table-th">Capabilities</th>
                      <th className="table-th">Health status</th>
                      <th className="table-th">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredIntegrations.map((item) => {
                      const catMeta = CATEGORY_META[item.category];
                      const CatIcon = catMeta.icon;
                      const healthMeta = HEALTH_STYLE[item.health_status];
                      const isSelected = selectedIntegration?.id === item.id;
                      const isTesting = testingId === item.id;

                      return (
                        <tr
                          key={item.id}
                          onClick={() => setSelectedId(isSelected ? null : item.id)}
                          className={`table-row cursor-pointer ${isSelected ? "bg-accent-soft" : ""}`}
                        >
                          <td className="table-td">
                            <div className="flex items-start gap-2.5">
                              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface-subtle text-ink-secondary">
                                <CatIcon className="w-3.5 h-3.5" aria-hidden="true" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-medium text-ink">{item.display_name}</div>
                                <div className="text-[11px] font-mono text-ink-muted">
                                  {item.connector_id} · v{item.version}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="table-td font-mono text-ink-secondary whitespace-nowrap">
                            {item.environment_name ??
                              envs.find((e) => e.id === item.environment_id)?.name ??
                              item.environment_id.slice(0, 8)}
                          </td>
                          <td className="table-td">
                            <div className="flex flex-wrap gap-1">
                              {item.capabilities.read && (
                                <span className="rounded border border-hairline bg-surface-subtle px-1.5 py-0.5 text-[11px] text-ink-secondary">
                                  Read
                                </span>
                              )}
                              {item.capabilities.preview && (
                                <span className="rounded border border-hairline bg-surface-subtle px-1.5 py-0.5 text-[11px] text-ink-secondary">
                                  Preview
                                </span>
                              )}
                              {item.capabilities.verify && (
                                <span className="rounded border border-hairline bg-surface-subtle px-1.5 py-0.5 text-[11px] text-ink-secondary">
                                  Verify
                                </span>
                              )}
                              <span className="rounded border border-hairline bg-canvas px-1.5 py-0.5 text-[11px] text-ink-muted">
                                Mutate: off
                              </span>
                            </div>
                          </td>
                          <td className="table-td">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${healthMeta.cls}`}
                            >
                              {item.health_status === "healthy" ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : item.health_status === "unverified" ? (
                                <Clock className="w-3 h-3" />
                              ) : (
                                <AlertTriangle className="w-3 h-3" />
                              )}
                              {healthMeta.label}
                            </span>
                            {item.last_health_check_at && (
                              <div className="text-[11px] font-mono text-ink-muted mt-0.5 tabular-nums whitespace-nowrap">
                                {item.last_health_check_at.replace("T", " ").replace(".000Z", " UTC")}
                              </div>
                            )}
                          </td>
                          <td className="table-td" onClick={(e) => e.stopPropagation()}>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isAdmin && item.health_status !== "disconnected" && (
                                <button
                                  type="button"
                                  disabled={isTesting}
                                  onClick={() => void handleRunHealthCheck(item)}
                                  className="btn-secondary h-7 px-2.5 text-[11.5px]"
                                >
                                  <Activity className="w-3 h-3 text-accent-ink" />
                                  {isTesting ? "Checking..." : "Run health check"}
                                </button>
                              )}
                              {isAdmin && item.health_status !== "disconnected" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setErr(null);
                                    setDisconnectTarget(item);
                                  }}
                                  className="btn-danger h-7 px-2 text-[11.5px]"
                                >
                                  <Unplug className="w-3 h-3" />
                                  Disconnect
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
        </div>

        {/* Manifest Detail Inspector */}
        {selectedIntegration && (
          <aside aria-label="Integration manifest details" className="console-card p-5 space-y-3.5 text-[12px]">
            <div className="flex items-start justify-between gap-2 border-b border-hairline pb-3">
              <div className="min-w-0">
                <div className="font-semibold text-[13px] text-ink truncate">
                  {selectedIntegration.display_name}
                </div>
                <div className="text-[11px] font-mono text-ink-muted mt-0.5">
                  {selectedIntegration.connector_id} · v{selectedIntegration.version}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close integration details"
                onClick={() => setSelectedId(null)}
                className="btn-icon h-7 w-7"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {selectedIntegration.last_health_detail && (
              <div className="rounded-lg border border-hairline bg-surface-subtle p-3 space-y-1">
                <div className="font-medium text-ink flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-accent-ink" />
                  Latest verification detail
                </div>
                <p className="text-ink-secondary leading-relaxed">{selectedIntegration.last_health_detail}</p>
              </div>
            )}

            {selectedLastCheck && selectedLastCheck.checks.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-medium text-ink">Deterministic checks</div>
                <ul className="space-y-1.5">
                  {selectedLastCheck.checks.map((chk) => (
                    <li
                      key={chk.name}
                      className="rounded-lg border border-hairline bg-surface-subtle px-2.5 py-2 flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] text-ink">{chk.name}</div>
                        <div className="text-[11px] text-ink-muted">{chk.detail}</div>
                      </div>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${
                          chk.ok ? "text-status-ok" : "text-status-warn"
                        }`}
                      >
                        {chk.ok ? "Pass" : "Fail"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <dl className="grid grid-cols-2 gap-3 pt-2 border-t border-hairline">
              <div>
                <dt className="text-ink-muted">Auth boundary</dt>
                <dd className="text-ink mt-0.5">{authTypeLabel(selectedIntegration.auth_type)}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Data classification</dt>
                <dd className="font-mono text-ink mt-0.5">{selectedIntegration.data_classification}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-ink-muted">Non-secret Edge pointer</dt>
                <dd className="font-mono text-ink mt-0.5 break-all">
                  {selectedIntegration.secret_ref ?? "None configured"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-ink-muted">Scopes</dt>
                <dd className="font-mono text-ink-secondary mt-0.5">
                  {selectedIntegration.scopes.join(", ") || "—"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-ink-muted">Supported operations</dt>
                <dd className="font-mono text-ink-secondary mt-0.5">
                  {selectedIntegration.supported_operations.join(", ") || "None (partner-scoped)"}
                </dd>
              </div>
              {selectedManifest && (
                <div className="col-span-2">
                  <dt className="text-ink-muted">Disconnect / revocation policy</dt>
                  <dd className="text-ink-secondary mt-0.5 leading-relaxed">
                    {selectedManifest.revoke_disconnect_method}
                  </dd>
                </div>
              )}
            </dl>
          </aside>
        )}
      </div>

      {/* Validated Beta Connector Catalog */}
      {catalog.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-ink">Connector manifest catalog</h2>
              <p className="text-[12px] text-ink-muted">
                All beta connectors enforce <code className="text-ink-secondary">mutate: false</code>
              </p>
            </div>
            <div className="flex items-center gap-3 text-[12px]">
              <Link to="/agents" className="font-medium text-accent-ink hover:underline">
                Agents &amp; Edge
              </Link>
              <Link to="/systems" className="font-medium text-accent-ink hover:underline">
                Systems &amp; Environments
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {catalog.map((manifest) => {
              const catMeta = CATEGORY_META[manifest.category];
              const CatIcon = catMeta.icon;
              return (
                <article key={manifest.connector_id} className="console-card p-4 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface-subtle text-ink-secondary">
                        <CatIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      </div>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${
                          manifest.beta_stage === "validated_beta"
                            ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                            : "border-hairline bg-surface-subtle text-ink-muted"
                        }`}
                      >
                        {manifest.beta_stage === "validated_beta" ? "Validated beta" : "Partner scoped"}
                      </span>
                    </div>
                    <div>
                      <h3 className="text-[13px] font-semibold text-ink leading-snug">
                        {manifest.display_name}
                      </h3>
                      <div className="text-[11px] text-ink-muted mt-0.5">{catMeta.label}</div>
                    </div>
                    <p className="text-[12px] text-ink-secondary leading-relaxed">{manifest.description}</p>
                  </div>

                  <div className="pt-2.5 border-t border-hairline flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono text-ink-muted">{manifest.api_compatibility}</span>
                    {isAdmin && envs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setConnectorId(manifest.connector_id);
                          setDisplayName(manifest.display_name);
                          setShowRegisterForm(true);
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="font-medium text-accent-ink hover:underline"
                      >
                        Configure
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <ConfirmationDialog
        open={disconnectTarget !== null}
        title="Disconnect Integration"
        description={`Mark '${disconnectTarget?.display_name ?? ""}' (${disconnectTarget?.connector_id ?? ""}) as disconnected and record an audit event. Associated Edge or agent credentials can be revoked separately if needed.`}
        confirmLabel="Disconnect Integration"
        danger
        busy={busy}
        error={err}
        onCancel={() => setDisconnectTarget(null)}
        onConfirm={async (reason) => {
          if (!disconnectTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.disconnectIntegration(disconnectTarget.id, reason);
            setDisconnectTarget(null);
            setMsg(`Disconnected '${disconnectTarget.display_name}' and recorded audit event.`);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Disconnect failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
