import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  HelpCircle,
  Layers,
  Plug,
  PlusCircle,
  Radio,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type DeadLetterTaskInfo,
  type EdgeCredentialInfo,
  type EnvironmentInfo,
  type IntegrationRecord,
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { CopyExample } from "../components/CopyExample";
import { DeploymentBoundaryBanner } from "../components/DeploymentBoundaryBanner";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  DataTableCard,
  ErrorState,
  PageHeader,
  StatCell,
  StatStrip,
} from "../components/ui/ConsolePrimitives";
import { assessEdgeConnection, type EdgeConnectionAssessment } from "../lib/edgeStatus";
import { canManageSecurity } from "../lib/rbac";

function edgeBadgeClass(tone: EdgeConnectionAssessment["tone"]): string {
  switch (tone) {
    case "emerald":
      return "border-status-ok-border bg-status-ok-bg text-status-ok";
    case "amber":
      return "border-status-warn-border bg-status-warn-bg text-status-warn";
    case "rose":
      return "border-status-danger-border bg-status-danger-bg text-status-danger";
    case "sky":
      return "border-status-info-border bg-status-info-bg text-status-info";
    default:
      return "border-hairline bg-surface-subtle text-ink-secondary";
  }
}

export function SystemsPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [deadLetters, setDeadLetters] = useState<DeadLetterTaskInfo[]>([]);
  const [dlqForbidden, setDlqForbidden] = useState(false);

  const [ksTarget, setKsTarget] = useState<{ env: EnvironmentInfo; nextState: boolean } | null>(null);
  const [replayTarget, setReplayTarget] = useState<DeadLetterTaskInfo | null>(null);
  const [revokeCredTarget, setRevokeCredTarget] = useState<EdgeCredentialInfo | null>(null);

  const [newEnvName, setNewEnvName] = useState("");
  const [enrollEnvId, setEnrollEnvId] = useState("");
  const [credentialDays, setCredentialDays] = useState(1);
  const [enrollEdgeName, setEnrollEdgeName] = useState("");
  const [deployTab, setDeployTab] = useState<"compose" | "helm">("compose");
  const [showTroubleshoot, setShowTroubleshoot] = useState(false);
  const [enrolledSecret, setEnrolledSecret] = useState<{
    edgeName: string;
    edgeId: string;
    envName: string;
    expiresAt: string;
    shadowOnly: boolean;
    token: string;
    envVars: Record<string, string>;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [envRes, edgeRes, intRes, dlqRes] = await Promise.all([
        consoleApi.listEnvironments(),
        consoleApi.listEdges(),
        consoleApi.listIntegrations().catch(() => ({ integrations: [] as IntegrationRecord[] })),
        consoleApi.listDeadLetterOutbox().catch((e: unknown) => {
          if (e instanceof ConsoleApiError && e.status === 403) {
            setDlqForbidden(true);
            return { tasks: [] as DeadLetterTaskInfo[] };
          }
          throw e;
        }),
      ]);
      const environments = Array.isArray(envRes?.environments) ? envRes.environments : [];
      setEnvs(environments);
      setEdgeCreds(Array.isArray(edgeRes?.credentials) ? edgeRes.credentials : []);
      setIntegrations(Array.isArray(intRes?.integrations) ? intRes.integrations : []);
      setDeadLetters(Array.isArray(dlqRes?.tasks) ? dlqRes.tasks : []);
      setEnrollEnvId((prev) => {
        if (prev && environments.some((e) => e.id === prev)) return prev;
        if (requestedEnv && environments.some((e) => e.id === requestedEnv)) return requestedEnv;
        if (activeEnvironmentId !== "ALL" && environments.some((e) => e.id === activeEnvironmentId)) {
          return activeEnvironmentId;
        }
        return environments[0]?.id ?? "";
      });
      setErr(null);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load systems");
    } finally {
      setLoading(false);
    }
  }, [session, requestedEnv, activeEnvironmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createEnvironment(newEnvName.trim(), false);
      setNewEnvName("");
      setMsg(
        `Created shadow-only environment '${res.environment.name}' with signed policy v${res.initial_policy_version}.`
      );
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to create environment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnrollEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollEnvId) return;
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    setEnrolledSecret(null);
    try {
      const targetEnv = envs.find((x) => x.id === enrollEnvId);
      const res = await consoleApi.enrollEdge(enrollEnvId, enrollEdgeName.trim(), !targetEnv?.write_enabled, credentialDays);
      setEnrollEdgeName("");
      setEnrolledSecret({
        edgeName: res.edge.edge_name,
        edgeId: res.edge.edge_id,
        envName: res.edge.environment_name ?? targetEnv?.name ?? "pilot-shadow",
        expiresAt: res.edge.expires_at,
        shadowOnly: res.edge.shadow_only,
        token: res.token,
        envVars: res.enrollment_env,
      });
      setMsg(
        `Enrolled Edge Gateway '${res.edge.edge_name}' (${res.edge.edge_id}). Status remains waiting until first heartbeat.`
      );
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge enrollment failed");
    } finally {
      setSubmitting(false);
    }
  };

  const visibleEnvs = useMemo(
    () => (activeEnvironmentId !== "ALL" ? envs.filter((e) => e.id === activeEnvironmentId) : envs),
    [envs, activeEnvironmentId]
  );

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Systems & Environments" subtitle="Shadow-only environments, Edge enrollment, and emergency kill switches" />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const origin =
    typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://handrail.example";

  const healthyEdgeCount = visibleEnvs.reduce((acc, env) => {
    const envCredList = edgeCreds.filter((c) => c.environment_id === env.id);
    const healthyInEnv = (env.edges ?? []).filter((edge) => {
      const cred = envCredList.find((item) => item.edge_id === edge.id);
      return assessEdgeConnection({ gateway: edge, credential: cred, activePolicyVersion: env.active_policy_version })
        .healthy;
    }).length;
    return acc + healthyInEnv;
  }, 0);

  const activeIntegrations = integrations.filter(
    (i) =>
      i.health_status !== "disconnected" &&
      (activeEnvironmentId === "ALL" || i.environment_id === activeEnvironmentId)
  );
  const shadowOnlyCount = visibleEnvs.filter((e) => !e.write_enabled).length;

  const composeEnvBlock = enrolledSecret
    ? [
        ...Object.entries(enrolledSecret.envVars).map(([key, value]) => `${key}=${value}`),
        `HANDRAIL_CONTROL_PLANE_URL=${origin}`,
        "HANDRAIL_DB_CONNECTION_NAME=crm_primary",
        "HANDRAIL_EDGE_TOKEN_HOST_PATH=/secure/edge_token",
        "HANDRAIL_DB_URL_HOST_PATH=/secure/partner_target_db_url",
        "HANDRAIL_DB_CA_HOST_PATH=/secure/partner_pg_ca.pem",
      ].join("\n")
    : "";

  const helmValuesCommand = enrolledSecret
    ? [
        "# 1. Populate Kubernetes Secret 'handrail-edge-secrets' via your KMS / External Secrets Operator",
        "#    Keys required: HANDRAIL_EDGE_TOKEN, HANDRAIL_EDGE_ID, HANDRAIL_TENANT_ID, HANDRAIL_ENVIRONMENT_ID, HANDRAIL_DB_URL",
        "# 2. Mount your PostgreSQL CA certificate in ConfigMap 'handrail-target-db-ca' under key 'ca.pem'",
        `helm upgrade --install handrail-edge deploy/helm/edge-gateway \\`,
        `  --set controlPlane.url=${JSON.stringify(origin)} \\`,
        `  --set controlPlane.environmentName=${JSON.stringify(enrolledSecret.envName)} \\`,
        `  --set controlPlane.shadowOnly=${enrolledSecret.shadowOnly ? "true" : "false"}`,
      ].join("\n")
    : "";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Systems & Environments"
        subtitle="Shadow-only environments, Edge enrollment, heartbeat telemetry, and kill switches"
        actions={
          <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary">
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Protected environments"
          value={loading ? "—" : visibleEnvs.length}
          sublabel={`${shadowOnlyCount} shadow-only (G7 locked)`}
          icon={<Layers className="w-4 h-4" />}
          iconBg="bg-accent-soft text-accent-ink"
        />
        <StatCell
          label="Healthy Edge Gateways"
          value={loading ? "—" : healthyEdgeCount}
          sublabel={`${edgeCreds.filter((c) => !c.revoked_at).length} active credentials`}
          icon={<Radio className="w-4 h-4" />}
          iconBg={healthyEdgeCount > 0 ? "bg-status-ok-bg text-status-ok" : "bg-surface-subtle text-ink-muted"}
        />
        <StatCell
          label="Registered integrations"
          value={loading ? "—" : activeIntegrations.length}
          sublabel="non-secret Edge pointers"
          icon={<Plug className="w-4 h-4" />}
          iconBg="bg-surface-subtle text-ink-muted"
          to="/integrations"
        />
        <StatCell
          label="Dead-letter tasks"
          value={loading ? "—" : deadLetters.length}
          sublabel={deadLetters.length > 0 ? "operator review needed" : "outbox queue clear"}
          icon={<AlertTriangle className="w-4 h-4" />}
          iconBg={deadLetters.length > 0 ? "bg-status-warn-bg text-status-warn" : "bg-surface-subtle text-ink-muted"}
          valueTone={deadLetters.length > 0 ? "text-status-warn" : "text-ink"}
        />
      </StatStrip>

      <DeploymentBoundaryBanner />

      {loading && (
        <p role="status" className="text-[12px] text-ink-muted">
          Loading environments and Edge Gateways...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Unable to load systems"
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {!loading && !err && visibleEnvs.length === 0 && (
        <div className="console-card p-5 text-[13px] text-ink-secondary">
          No environments configured yet.{" "}
          {isAdmin
            ? "Create a shadow-only environment below to begin enrolling an Edge Gateway."
            : "Ask an organization owner or security administrator to create a shadow-only environment."}
        </div>
      )}

      {isAdmin ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <form onSubmit={(e) => void handleCreateEnv(e)} className="console-card p-5 space-y-3">
            <div>
              <label htmlFor="new-env-name" className="block text-[14px] font-semibold text-ink">
                Provision shadow-only environment
              </label>
              <p className="text-[12px] text-ink-muted mt-0.5">
                Server-locked to observe and evaluate with zero target writes
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                id="new-env-name"
                type="text"
                required
                value={newEnvName}
                onChange={(e) => setNewEnvName(e.target.value)}
                placeholder="e.g. prod-shadow or qa-shadow"
                className="field-input flex-1 min-w-[160px] font-mono"
              />
              <button type="submit" disabled={submitting} className="btn-primary h-9 px-3.5">
                <PlusCircle className="w-3.5 h-3.5" /> Create environment
              </button>
            </div>
          </form>

          {envs.length > 0 && (
            <form onSubmit={(e) => void handleEnrollEdge(e)} className="console-card p-5 space-y-3">
              <div>
                <label htmlFor="enroll-edge-name" className="block text-[14px] font-semibold text-ink">
                  Enroll outbound-only Edge Gateway
                </label>
                <p className="text-[12px] text-ink-muted mt-0.5">
                  Issues a one-time scoped credential; waits for first outbound heartbeat
                </p>
              </div>
              <div className="space-y-2.5 text-[12px]">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    id="enroll-edge-name"
                    type="text"
                    required
                    value={enrollEdgeName}
                    onChange={(e) => setEnrollEdgeName(e.target.value)}
                    placeholder="edge-aws-prod-shadow-01"
                    className="field-input font-mono"
                  />
                  <select
                    aria-label="Edge environment"
                    value={enrollEnvId}
                    onChange={(e) => setEnrollEnvId(e.target.value)}
                    className="field-select w-full"
                  >
                    {envs.map((env) => (
                      <option key={env.id} value={env.id}>
                        {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-ink-secondary">
                    <span>Lifetime</span>
                    <select
                      aria-label="Credential lifetime"
                      value={credentialDays}
                      onChange={(event) => setCredentialDays(Number(event.target.value))}
                      className="field-select h-8"
                    >
                      <option value={1}>1 day</option>
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                    </select>
                  </label>
                  <button type="submit" disabled={submitting} className="btn-primary">
                    Enroll Edge
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-hairline bg-surface-subtle px-4 py-2.5 text-[12px] text-ink-secondary">
          Read-only access: enrolling Edges, creating environments, and toggling kill switches require{" "}
          <code>security_admin</code> or <code>org_owner</code>.
        </div>
      )}

      {enrolledSecret && (
        <section
          aria-label="One-time Edge enrollment credential"
          className="rounded-xl border border-status-ok-border bg-status-ok-bg p-5 space-y-4 text-[12px]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-[14px] font-semibold text-status-ok">
                One-time Edge credential for <code>{enrolledSecret.edgeName}</code>
              </div>
              <p className="text-ink-secondary">
                Shown once. Store in a protected secret file — avoid shell history or chat logs. Expires{" "}
                <span className="font-mono text-ink">{enrolledSecret.expiresAt}</span>.
              </p>
            </div>
            <button type="button" onClick={() => setEnrolledSecret(null)} className="btn-secondary">
              Hide credential
            </button>
          </div>

          <pre className="code-block">
            {Object.entries(enrolledSecret.envVars)
              .map(([k, v]) => `${k}=${v}`)
              .join("\n") + `\nHANDRAIL_EDGE_TOKEN=${enrolledSecret.token}`}
          </pre>

          <div className="space-y-3 border-t border-status-ok-border pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-ink">
                Customer-side deployment runbook (outbound-only HTTPS)
              </div>
              <div
                role="tablist"
                aria-label="Edge deployment method"
                className="inline-flex rounded-lg border border-hairline bg-surface p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={deployTab === "compose"}
                  onClick={() => setDeployTab("compose")}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    deployTab === "compose" ? "bg-accent text-white" : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  Docker Compose
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={deployTab === "helm"}
                  onClick={() => setDeployTab("helm")}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    deployTab === "helm" ? "bg-accent text-white" : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  Kubernetes Helm
                </button>
              </div>
            </div>

            <ol className="list-decimal pl-5 space-y-1 text-ink-secondary">
              <li>
                Provision a read-only PostgreSQL role (<code className="text-ink">deploy/pilot/sql/001_handrail_shadow_reader.sql</code>) and export your CA certificate.
              </li>
              <li>
                Store <code className="text-ink">HANDRAIL_EDGE_TOKEN</code>, target read-only URL, and CA cert in host secret files or Kubernetes secrets.
              </li>
              <li>Start the Edge runtime below so it connects outbound over HTTPS.</li>
              <li>
                Return to{" "}
                <Link to="/" className="text-accent-ink underline font-medium">
                  Overview
                </Link>{" "}
                or click <strong className="text-ink">Refresh</strong> to confirm heartbeat and policy parity.
              </li>
            </ol>

            {deployTab === "compose" ? (
              <div className="space-y-3">
                <CopyExample
                  label="Edge configuration"
                  description="Save as pilot-edge.env on your Edge host and replace the three /secure/* file paths."
                  value={composeEnvBlock}
                  compact
                />
                <CopyExample
                  label="Edge startup command"
                  description="Run from your Handrail deployment directory."
                  value="docker compose --env-file pilot-edge.env -f deploy/compose/compose.pilot-edge.yaml up -d --build"
                  compact
                />
              </div>
            ) : (
              <CopyExample
                label="Helm deployment command"
                description="Uses deploy/helm/edge-gateway with secretRef handrail-edge-secrets and ConfigMap handrail-target-db-ca."
                value={helmValuesCommand}
                compact
              />
            )}
          </div>
        </section>
      )}

      {/* Environments & Real Heartbeat Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visibleEnvs.map((env) => {
          const envCredList = edgeCreds.filter((c) => c.environment_id === env.id);
          const envGateways = env.edges ?? [];
          const envIntegrations = integrations.filter(
            (i) => i.environment_id === env.id && i.health_status !== "disconnected"
          );
          const checkedInCount = envGateways.filter((g) => Boolean(g.last_heartbeat_at)).length;

          return (
            <div key={env.id} className="console-card p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[14px] text-ink font-mono">{env.name}</div>
                  <div className="text-[11px] font-mono text-ink-muted">
                    {env.id} · Policy v{env.active_policy_version ?? "--"}
                    {env.active_policy_digest ? ` (${env.active_policy_digest.slice(0, 10)})` : ""}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      env.write_enabled
                        ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                        : "border-status-info-border bg-status-info-bg text-status-info"
                    }`}
                  >
                    {env.write_enabled ? "Write-Enabled" : "Shadow-Only · G7 disabled"}
                  </span>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      env.kill_switch_state
                        ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                        : "border-status-ok-border bg-status-ok-bg text-status-ok"
                    }`}
                  >
                    {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Stop inactive"}
                  </span>
                </div>
              </div>

              {env.kill_switch_reason && (
                <div className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-[12px] text-status-danger">
                  Kill switch reason: {env.kill_switch_reason}
                </div>
              )}

              <div className="rounded-lg border border-hairline bg-surface-subtle p-3 space-y-2 text-[12px]">
                <div className="font-medium text-ink flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-accent-ink" />
                    Edge Gateways ({checkedInCount} checked in · {envCredList.length} enrolled)
                  </span>
                  <Link
                    to={`/integrations?environment=${encodeURIComponent(env.id)}`}
                    className="text-[11px] font-medium text-accent-ink hover:underline"
                  >
                    {envIntegrations.length} integration(s)
                  </Link>
                </div>

                {envGateways.length > 0 ? (
                  <div className="space-y-1.5">
                    {envGateways.map((edge) => {
                      const cred = envCredList.find((item) => item.edge_id === edge.id);
                      const assessment = assessEdgeConnection({
                        gateway: edge,
                        credential: cred,
                        activePolicyVersion: env.active_policy_version,
                      });
                      return (
                        <div
                          key={edge.id}
                          className="rounded-lg border border-hairline bg-surface px-3 py-2 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-medium text-ink">
                              {cred?.edge_name ?? edge.edge_name}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${edgeBadgeClass(
                                assessment.tone
                              )}`}
                            >
                              {assessment.healthy ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : assessment.tone === "rose" ? (
                                <ShieldAlert className="w-3 h-3" />
                              ) : (
                                <Clock className="w-3 h-3" />
                              )}
                              {assessment.label}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-ink-muted flex flex-wrap justify-between gap-1 tabular-nums">
                            <span>bundle v{edge.bundle_version}</span>
                            <span>hb: {edge.last_heartbeat_at ?? "never"}</span>
                          </div>
                          {!assessment.healthy && <p className="text-[11px] text-ink-secondary">{assessment.detail}</p>}
                        </div>
                      );
                    })}
                  </div>
                ) : envCredList.length > 0 ? (
                  <div className="rounded-lg border border-status-warn-border bg-status-warn-bg px-3 py-2 text-status-warn">
                    <strong>Pending check-in:</strong> Credential enrolled, awaiting first Edge heartbeat over outbound HTTPS.
                  </div>
                ) : (
                  <div className="text-ink-muted">
                    No Edge enrolled yet. Enroll an Edge above and deploy{" "}
                    <code className="text-ink-secondary">compose.pilot-edge.yaml</code> or{" "}
                    <code className="text-ink-secondary">deploy/helm/edge-gateway</code>.
                  </div>
                )}
              </div>

              {isAdmin && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setErr(null);
                      setKsTarget({ env, nextState: !env.kill_switch_state });
                    }}
                    className={
                      env.kill_switch_state
                        ? "inline-flex h-8 items-center justify-center rounded-lg border border-status-ok-border bg-status-ok-bg px-3 text-[12px] font-medium text-status-ok hover:opacity-90 transition-opacity"
                        : "btn-danger"
                    }
                  >
                    {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
                  </button>
                  <Link
                    to={`/agents?environment=${encodeURIComponent(env.id)}`}
                    className="text-[12px] font-medium text-accent-ink hover:underline"
                  >
                    Configure agents for {env.name}
                  </Link>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Enrolled Edge Credentials Table */}
      {edgeCreds.length > 0 && (
        <DataTableCard
          title={`Enrolled Edge Credentials (${edgeCreds.length})`}
          subtitle="Revoking a credential immediately blocks future heartbeats and task claims"
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="table-head">
                <tr>
                  <th className="table-th">Edge</th>
                  <th className="table-th">Environment</th>
                  <th className="table-th">Key ID</th>
                  <th className="table-th">Boundary</th>
                  <th className="table-th">Expires</th>
                  <th className="table-th">Check-in state</th>
                  <th className="table-th">Actions</th>
                </tr>
              </thead>
              <tbody>
                {edgeCreds.map((c) => {
                  const env = envs.find((e) => e.id === c.environment_id);
                  const gw = env?.edges?.find((g) => g.id === c.edge_id);
                  const assessment = assessEdgeConnection({
                    gateway: gw,
                    credential: c,
                    activePolicyVersion: env?.active_policy_version,
                  });
                  return (
                    <tr key={c.id} className="table-row">
                      <td className="table-td font-mono font-medium text-ink">{c.edge_name}</td>
                      <td className="table-td font-mono text-ink-secondary">{env?.name ?? c.environment_id.slice(0, 8)}</td>
                      <td className="table-td font-mono text-ink-muted">{c.key_id}</td>
                      <td className="table-td text-ink-secondary">{c.shadow_only ? "Shadow-only" : "Write-capable"}</td>
                      <td className="table-td tabular-nums text-ink-muted">{c.expires_at}</td>
                      <td className="table-td">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${edgeBadgeClass(
                            assessment.tone
                          )}`}
                        >
                          {assessment.label}
                        </span>
                      </td>
                      <td className="table-td">
                        {c.revoked_at ? (
                          <span className="text-status-danger font-medium">Revoked</span>
                        ) : isAdmin ? (
                          <button
                            type="button"
                            onClick={() => {
                              setErr(null);
                              setRevokeCredTarget(c);
                            }}
                            className="rounded-md border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-[11px] font-medium text-status-danger hover:opacity-90"
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-ink-muted">Active</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </DataTableCard>
      )}

      {/* Edge Troubleshooting Guide */}
      <section className="console-card p-5">
        <button
          type="button"
          aria-expanded={showTroubleshoot}
          onClick={() => setShowTroubleshoot((v) => !v)}
          className="w-full flex items-center justify-between text-left text-[13.5px] font-semibold text-ink"
        >
          <span className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-accent-ink" />
            Troubleshooting Edge connectivity and check-in failures
          </span>
          {showTroubleshoot ? (
            <ChevronUp className="w-4 h-4 text-ink-muted" />
          ) : (
            <ChevronDown className="w-4 h-4 text-ink-muted" />
          )}
        </button>
        {showTroubleshoot && (
          <dl className="mt-3.5 pt-3.5 border-t border-hairline grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="font-semibold text-ink">Waiting for first heartbeat</dt>
              <dd className="text-ink-secondary mt-1">
                Verify the Edge container is running, <code>HANDRAIL_CONTROL_PLANE_URL</code> points to this Control
                Plane over HTTPS, and outbound TCP/443 egress is allowed.
              </dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="font-semibold text-ink">Expired or revoked credential (HTTP 401)</dt>
              <dd className="text-ink-secondary mt-1">
                Enroll a new Edge credential above, replace the file at <code>HANDRAIL_EDGE_TOKEN_HOST_PATH</code>, and
                restart the Edge container.
              </dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="font-semibold text-ink">PostgreSQL TLS / CA failure</dt>
              <dd className="text-ink-secondary mt-1">
                Production Edges require an absolute <code>HANDRAIL_DB_CA_FILE</code> path and reject insecure{" "}
                <code>sslmode</code> overrides in <code>HANDRAIL_DB_URL</code>.
              </dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="font-semibold text-ink">Stale policy watermark or wrong environment</dt>
              <dd className="text-ink-secondary mt-1">
                Confirm <code>HANDRAIL_ENVIRONMENT_ID</code> and <code>HANDRAIL_ENVIRONMENT_NAME</code> match the
                enrolled environment. Edges refresh bundles every 60s.
              </dd>
            </div>
          </dl>
        )}
      </section>

      {/* Incident Recovery — Dead-Letter Outbox */}
      <DataTableCard
        title={`Incident Recovery — Dead-Letter Outbox (${deadLetters.length})`}
        subtitle="Failed or expired Edge leases require operator review before idempotent replay"
      >
        <div className="p-4">
          {dlqForbidden ? (
            <p className="text-[12px] text-ink-secondary">
              Dead-letter inspection requires <code>auditor</code>, <code>security_admin</code>, or <code>org_owner</code>.
            </p>
          ) : deadLetters.length === 0 ? (
            <p className="text-[12px] text-ink-muted">No dead-lettered Edge tasks. Outbox delivery queue is clear.</p>
          ) : (
            <div className="overflow-x-auto -mx-4">
              <table className="w-full text-left text-[12.5px]">
                <thead className="table-head">
                  <tr>
                    <th className="table-th">Task</th>
                    <th className="table-th">Proposal</th>
                    <th className="table-th">Reason</th>
                    <th className="table-th">Attempts</th>
                    <th className="table-th">Recovery</th>
                  </tr>
                </thead>
                <tbody>
                  {deadLetters.map((dlq) => (
                    <tr key={dlq.id} className="table-row">
                      <td className="table-td font-mono text-ink">{dlq.task_type}</td>
                      <td className="table-td font-mono">
                        <Link
                          to={`/actions?proposal=${encodeURIComponent(dlq.proposal_id)}`}
                          className="text-accent-ink hover:underline"
                        >
                          {dlq.proposal_id.slice(0, 12)}
                        </Link>
                      </td>
                      <td className="table-td text-ink-secondary">
                        {dlq.dead_letter_reason ?? dlq.last_error_code ?? "lease_expired"}
                      </td>
                      <td className="table-td tabular-nums text-ink-muted">{dlq.attempts}</td>
                      <td className="table-td">
                        {isAdmin ? (
                          <button
                            type="button"
                            onClick={() => setReplayTarget(dlq)}
                            className="rounded-md border border-status-info-border bg-status-info-bg px-2 py-0.5 text-[11px] font-medium text-status-info hover:opacity-90"
                          >
                            Replay task
                          </button>
                        ) : (
                          <span className="text-ink-muted">Read-only</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </DataTableCard>

      <ConfirmationDialog
        open={revokeCredTarget !== null}
        title="Revoke Edge Gateway Credential"
        description={`Immediately revoke credential '${revokeCredTarget?.edge_name ?? ""}' (${revokeCredTarget?.key_id ?? ""}). Future heartbeats and work claims using this token will be rejected.`}
        confirmLabel="Revoke Credential"
        danger
        busy={busy}
        error={err}
        onCancel={() => setRevokeCredTarget(null)}
        onConfirm={async (reason) => {
          if (!revokeCredTarget) return;
          setBusy(true);
          setErr(null);
          try {
            const res = await consoleApi.revokeEdge(revokeCredTarget.id, reason);
            setRevokeCredTarget(null);
            setMsg(`Revoked Edge credential (${res.edge_id}).`);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Edge revocation failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={ksTarget !== null}
        title={ksTarget?.nextState ? "Engage Environment Kill Switch" : "Clear Kill Switch"}
        description={
          ksTarget?.nextState
            ? "Immediately blocks new proposals and cancels queued PENDING_REVIEW / APPROVED items. Cannot recall an already-dispatched target call."
            : "Resumes proposal ingestion and Edge execution after verification."
        }
        confirmLabel={ksTarget?.nextState ? "Activate Kill Switch" : "Resume Environment"}
        danger={ksTarget?.nextState}
        busy={busy}
        error={err}
        onCancel={() => setKsTarget(null)}
        onConfirm={async (reason) => {
          if (!ksTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.setKillSwitch(ksTarget.env.id, ksTarget.nextState, reason);
            setKsTarget(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={replayTarget !== null}
        title="Replay Dead-Letter Outbox Task"
        description={`Idempotently requeue ${replayTarget?.task_type ?? "task"} for proposal ${replayTarget?.proposal_id ?? ""} with higher priority.`}
        confirmLabel="Replay task"
        busy={busy}
        error={err}
        onCancel={() => setReplayTarget(null)}
        onConfirm={async (reason) => {
          if (!replayTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.replayDeadLetterOutbox(replayTarget.id, reason);
            setReplayTarget(null);
            setMsg("Requeued dead-letter task with audit record.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Replay failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
