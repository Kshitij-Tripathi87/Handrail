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
import { canManageSecurity } from "../lib/rbac";

const CATEGORY_META: Record<IntegrationCategory, { label: string; icon: typeof Plug }> = {
  agent_framework_mcp: { label: "Agent Frameworks & MCP", icon: Bot },
  database: { label: "Databases", icon: Database },
  cloud_kubernetes: { label: "Cloud & Kubernetes", icon: Server },
  identity_sso: { label: "Identity & SSO", icon: KeyRound },
  enterprise_saas: { label: "Enterprise SaaS", icon: Plug },
};

const HEALTH_STYLE: Record<IntegrationHealthStatus, { label: string; cls: string }> = {
  healthy: { label: "Healthy", cls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]" },
  unverified: { label: "Unverified", cls: "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]" },
  degraded: { label: "Degraded", cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" },
  error: { label: "Error", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" },
  disconnected: { label: "Disconnected", cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]" },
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

  // Registration form state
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
        <PageHeader
          title="Integrations"
          subtitle="Controlled connectivity across AI agent frameworks, customer-side database Edges, and enterprise identity providers."
        />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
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
    <div className="space-y-5">
      <PageHeader
        title="Integrations"
        subtitle="Register connector manifests with explicit read/preview/verify capabilities. Connectors start unverified until an authenticated health check confirms live Edge, agent, or IdP readiness."
        actions={
          <>
            {isAdmin && envs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRegisterForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af]"
              >
                <Plus className="w-3.5 h-3.5" />
                {formVisible ? "Close form" : "Register integration"}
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

      <StatStrip columns={4}>
        <StatCell
          label="Active manifests"
          value={loading ? "—" : activeCount}
          sublabel={`${integrations.length} total registered`}
          icon={<Plug className="w-4 h-4" />}
          iconBg="bg-[#eff4ff] text-[#1d4ed8]"
          active={statusFilter === "all"}
          onClick={() => setStatusFilter("all")}
        />
        <StatCell
          label="Verified healthy"
          value={loading ? "—" : healthyCount}
          sublabel="passed live health check"
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg={healthyCount > 0 ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#f2f4f7] text-[#475467]"}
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
              ? "bg-[#fffaeb] text-[#b54708]"
              : "bg-[#f2f4f7] text-[#475467]"
          }
          valueTone={unverifiedCount + attentionCount > 0 ? "text-[#b54708]" : "text-[#101828]"}
          active={statusFilter === "unverified" || statusFilter === "attention"}
          onClick={() => setStatusFilter(attentionCount > 0 ? "attention" : "unverified")}
        />
        <StatCell
          label="Mutation capability"
          value="Disabled"
          sublabel="Gate G7 shadow-only beta"
          icon={<Lock className="w-4 h-4" />}
          iconBg="bg-[#f2f4f7] text-[#475467]"
        />
      </StatStrip>

      <div className="rounded-xl border border-[#e4e7ec] bg-white px-4 py-3 text-[12.5px] text-[#475467] flex items-start gap-2.5">
        <Lock className="w-4 h-4 text-[#1d4ed8] shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <strong className="text-[#101828]">Zero Control Plane target secrets:</strong> Handrail rejects raw
          connection-string passwords, bearer tokens, and private keys. Supply only non-secret Edge pointers such as{" "}
          <code className="text-[#101828]">edge_secret://pilot-shadow/pg-readonly</code>; credentials remain exclusively
          inside your outbound-only Edge Gateway.
        </div>
      </div>

      {loading && (
        <p role="status" className="text-[12px] text-[#667085]">
          Loading registered integrations and connector catalog...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Integration request failed."
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {!isAdmin && (
        <div className="rounded-xl border border-[#e4e7ec] bg-[#f9fafb] px-3.5 py-2.5 text-[12px] text-[#475467]">
          Read-only view: registering or disconnecting integrations requires <code>security_admin</code> or{" "}
          <code>org_owner</code> with fresh MFA. Any authenticated member may run a read-only health check.
        </div>
      )}

      {/* Register Integration Form */}
      {formVisible && (
        <form
          aria-label="Register integration manifest"
          onSubmit={(e) => void handleRegister(e)}
          className="console-card p-4 space-y-3.5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[#101828]">Register integration manifest</h2>
              <p className="text-[12px] text-[#667085] mt-0.5">
                New connectors begin in <strong>Unverified</strong> state with <code>mutate: false</code> until an
                explicit health check confirms live Edge, agent, or IdP readiness.
              </p>
            </div>
            {integrations.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRegisterForm(false)}
                className="rounded-md p-1 text-[#667085] hover:bg-[#f2f4f7]"
                aria-label="Close registration form"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
            <div>
              <label htmlFor="int-connector" className="block font-medium text-[#344054] mb-1">
                Connector
              </label>
              <select
                id="int-connector"
                value={connectorId}
                onChange={(e) => setConnectorId(e.target.value as IntegrationConnectorId)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
              >
                {catalog.map((m) => (
                  <option key={m.connector_id} value={m.connector_id}>
                    {m.display_name} ({m.beta_stage === "validated_beta" ? "Beta" : "Partner scoped"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="int-env" className="block font-medium text-[#344054] mb-1">
                Environment
              </label>
              <select
                id="int-env"
                value={envId}
                onChange={(e) => setEnvId(e.target.value)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
              >
                {envs.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="int-display-name" className="block font-medium text-[#344054] mb-1">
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
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[#101828]"
              />
            </div>

            <div>
              <label htmlFor="int-classification" className="block font-medium text-[#344054] mb-1">
                Data classification
              </label>
              <select
                id="int-classification"
                value={dataClassification}
                onChange={(e) => setDataClassification(e.target.value as IntegrationDataClassification)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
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
              <label htmlFor="int-secret-ref" className="block font-medium text-[#344054] mb-1">
                Non-secret Edge reference pointer (optional)
              </label>
              <input
                id="int-secret-ref"
                type="text"
                maxLength={256}
                value={secretRef}
                onChange={(e) => setSecretRef(e.target.value)}
                placeholder="edge_secret://pilot-shadow/crm-pg-readonly"
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 font-mono text-[#101828]"
              />
              <p className="text-[11px] text-[#667085] mt-1">
                Resolved strictly inside your customer Edge Gateway. Never paste raw passwords, tokens, or connection URIs with credentials.
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !envId}
                className="rounded-lg bg-[#1d4ed8] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
              >
                {submitting ? "Registering..." : "Save manifest (unverified)"}
              </button>
            </div>
          </div>

          {selectedFormManifest && (
            <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-3 py-2 text-[12px] text-[#475467] flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong className="text-[#101828]">{selectedFormManifest.vendor_protocol}</strong> · Auth:{" "}
                {authTypeLabel(selectedFormManifest.auth_type)} · Verification: {selectedFormManifest.health_check_method}
              </span>
              <span className="font-mono text-[11px] text-[#667085]">mutate: false</span>
            </div>
          )}
        </form>
      )}

      {/* Registered Integrations Table + Detail Inspector */}
      <div className={`grid grid-cols-1 ${selectedIntegration ? "xl:grid-cols-3" : ""} gap-4 items-start`}>
        <div className={selectedIntegration ? "xl:col-span-2" : ""}>
          <DataTableCard
            title={`Registered Integrations (${filteredIntegrations.length})`}
            subtitle="Run a live health check on any connector to verify Edge heartbeat, policy sync, or scoped agent readiness."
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
                      <button
                        type="button"
                        onClick={() => setStatusFilter("all")}
                        className="rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                      >
                        Show all integrations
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
                      <th className="px-4 py-2.5 font-medium">Connector</th>
                      <th className="px-4 py-2.5 font-medium">Environment</th>
                      <th className="px-4 py-2.5 font-medium">Capabilities</th>
                      <th className="px-4 py-2.5 font-medium">Health status</th>
                      <th className="px-4 py-2.5 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eaecf0]">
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
                          className={`cursor-pointer transition-colors ${
                            isSelected ? "bg-[#eff4ff]/70" : "hover:bg-[#f9fafb]"
                          }`}
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-start gap-2.5">
                              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#f2f4f7] text-[#344054]">
                                <CatIcon className="w-3.5 h-3.5" aria-hidden="true" />
                              </div>
                              <div className="min-w-0">
                                <div className="font-medium text-[#101828]">{item.display_name}</div>
                                <div className="text-[11px] font-mono text-[#667085]">
                                  {item.connector_id} · v{item.version}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[#475467] whitespace-nowrap">
                            {item.environment_name ??
                              envs.find((e) => e.id === item.environment_id)?.name ??
                              item.environment_id.slice(0, 8)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1">
                              {item.capabilities.read && (
                                <span className="rounded border border-[#e4e7ec] bg-[#f9fafb] px-1.5 py-0.5 text-[11px] text-[#344054]">
                                  Read
                                </span>
                              )}
                              {item.capabilities.preview && (
                                <span className="rounded border border-[#e4e7ec] bg-[#f9fafb] px-1.5 py-0.5 text-[11px] text-[#344054]">
                                  Preview
                                </span>
                              )}
                              {item.capabilities.verify && (
                                <span className="rounded border border-[#e4e7ec] bg-[#f9fafb] px-1.5 py-0.5 text-[11px] text-[#344054]">
                                  Verify
                                </span>
                              )}
                              <span className="rounded border border-[#e4e7ec] bg-white px-1.5 py-0.5 text-[11px] text-[#667085]">
                                Mutate: off
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3">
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
                              <div className="text-[11px] font-mono text-[#667085] mt-0.5 tabular-nums whitespace-nowrap">
                                {item.last_health_check_at.replace("T", " ").replace(".000Z", " UTC")}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.health_status !== "disconnected" && (
                                <button
                                  type="button"
                                  disabled={isTesting}
                                  onClick={() => void handleRunHealthCheck(item)}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#d0d5dd] bg-white px-2.5 py-1 text-[11px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
                                >
                                  <Activity className="w-3 h-3 text-[#1d4ed8]" />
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
                                  className="inline-flex items-center gap-1 rounded-md border border-[#fecdca] bg-white px-2 py-1 text-[11px] font-medium text-[#b42318] hover:bg-[#fef3f2]"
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
          <aside aria-label="Integration manifest details" className="console-card p-4 space-y-3 text-[12px]">
            <div className="flex items-start justify-between gap-2 border-b border-[#eaecf0] pb-2.5">
              <div className="min-w-0">
                <div className="font-semibold text-[13px] text-[#101828] truncate">
                  {selectedIntegration.display_name}
                </div>
                <div className="text-[11px] font-mono text-[#667085] mt-0.5">
                  {selectedIntegration.connector_id} · v{selectedIntegration.version}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close integration details"
                onClick={() => setSelectedId(null)}
                className="rounded-md p-1 text-[#667085] hover:bg-[#f2f4f7]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedIntegration.last_health_detail && (
              <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-2.5 space-y-1">
                <div className="font-medium text-[#101828] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#1d4ed8]" />
                  Latest verification detail
                </div>
                <p className="text-[#475467] leading-relaxed">{selectedIntegration.last_health_detail}</p>
              </div>
            )}

            {selectedLastCheck && selectedLastCheck.checks.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-medium text-[#101828]">Deterministic checks</div>
                <ul className="space-y-1">
                  {selectedLastCheck.checks.map((chk) => (
                    <li
                      key={chk.name}
                      className="rounded-lg border border-[#eaecf0] bg-white px-2.5 py-1.5 flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] text-[#101828]">{chk.name}</div>
                        <div className="text-[11px] text-[#667085]">{chk.detail}</div>
                      </div>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${
                          chk.ok ? "text-[#067647]" : "text-[#b54708]"
                        }`}
                      >
                        {chk.ok ? "Pass" : "Fail"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <dl className="grid grid-cols-2 gap-2.5 pt-1 border-t border-[#eaecf0]">
              <div>
                <dt className="text-[#667085]">Auth boundary</dt>
                <dd className="text-[#101828] mt-0.5">{authTypeLabel(selectedIntegration.auth_type)}</dd>
              </div>
              <div>
                <dt className="text-[#667085]">Data classification</dt>
                <dd className="font-mono text-[#101828] mt-0.5">{selectedIntegration.data_classification}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[#667085]">Non-secret Edge pointer</dt>
                <dd className="font-mono text-[#101828] mt-0.5 break-all">
                  {selectedIntegration.secret_ref ?? "None configured"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[#667085]">Scopes</dt>
                <dd className="font-mono text-[#344054] mt-0.5">
                  {selectedIntegration.scopes.join(", ") || "—"}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[#667085]">Supported operations</dt>
                <dd className="font-mono text-[#344054] mt-0.5">
                  {selectedIntegration.supported_operations.join(", ") || "None (partner-scoped)"}
                </dd>
              </div>
              {selectedManifest && (
                <div className="col-span-2">
                  <dt className="text-[#667085]">Disconnect / revocation policy</dt>
                  <dd className="text-[#475467] mt-0.5 leading-relaxed">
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
              <h2 className="text-[15px] font-semibold text-[#101828]">Connector manifest catalog</h2>
              <p className="text-[12px] text-[#667085]">
                Validated shadow-only connectors for beta, plus partner-scoped extension points. All manifests enforce{" "}
                <code>mutate: false</code>.
              </p>
            </div>
            <div className="flex items-center gap-3 text-[12px]">
              <Link to="/agents" className="font-medium text-[#1d4ed8] hover:underline">
                Agents &amp; Edge
              </Link>
              <Link to="/systems" className="font-medium text-[#1d4ed8] hover:underline">
                Systems &amp; Environments
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {catalog.map((manifest) => {
              const catMeta = CATEGORY_META[manifest.category];
              const CatIcon = catMeta.icon;
              return (
                <article key={manifest.connector_id} className="console-card p-3.5 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#f2f4f7] text-[#344054]">
                        <CatIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      </div>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-medium shrink-0 ${
                          manifest.beta_stage === "validated_beta"
                            ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                            : "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]"
                        }`}
                      >
                        {manifest.beta_stage === "validated_beta" ? "Validated beta" : "Partner scoped"}
                      </span>
                    </div>
                    <div>
                      <h3 className="text-[13px] font-semibold text-[#101828] leading-snug">
                        {manifest.display_name}
                      </h3>
                      <div className="text-[11px] text-[#667085] mt-0.5">{catMeta.label}</div>
                    </div>
                    <p className="text-[12px] text-[#475467] leading-relaxed">{manifest.description}</p>
                  </div>

                  <div className="pt-2 border-t border-[#f2f4f7] flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono text-[#667085]">{manifest.api_compatibility}</span>
                    {isAdmin && envs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setConnectorId(manifest.connector_id);
                          setDisplayName(manifest.display_name);
                          setShowRegisterForm(true);
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="font-medium text-[#1d4ed8] hover:underline"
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
