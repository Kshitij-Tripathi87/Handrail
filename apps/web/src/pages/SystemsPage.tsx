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
      return "border-[#abefc6] bg-[#ecfdf3] text-[#067647]";
    case "amber":
      return "border-[#fedf89] bg-[#fffaeb] text-[#b54708]";
    case "rose":
      return "border-[#fecdca] bg-[#fef3f2] text-[#b42318]";
    case "sky":
      return "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]";
    default:
      return "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]";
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
        <PageHeader title="Systems & Environments" subtitle="Shadow-only environments, Edge enrollment, and emergency kill switches." />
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
    <div className="space-y-5">
      <PageHeader
        title="Systems & Environments"
        subtitle="Manage shadow-only environments, enroll customer-side outbound-only Edge Gateways, monitor real heartbeat telemetry, and operate emergency kill switches."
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
          label="Protected environments"
          value={loading ? "—" : visibleEnvs.length}
          sublabel={`${shadowOnlyCount} shadow-only (G7 locked)`}
          icon={<Layers className="w-4 h-4" />}
          iconBg="bg-[#eff4ff] text-[#1d4ed8]"
        />
        <StatCell
          label="Healthy Edge Gateways"
          value={loading ? "—" : healthyEdgeCount}
          sublabel={`${edgeCreds.filter((c) => !c.revoked_at).length} active credentials`}
          icon={<Radio className="w-4 h-4" />}
          iconBg={healthyEdgeCount > 0 ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#f2f4f7] text-[#475467]"}
        />
        <StatCell
          label="Registered integrations"
          value={loading ? "—" : activeIntegrations.length}
          sublabel="non-secret Edge pointers"
          icon={<Plug className="w-4 h-4" />}
          iconBg="bg-[#f2f4f7] text-[#475467]"
          to="/integrations"
        />
        <StatCell
          label="Dead-letter tasks"
          value={loading ? "—" : deadLetters.length}
          sublabel={deadLetters.length > 0 ? "operator review needed" : "outbox queue clear"}
          icon={<AlertTriangle className="w-4 h-4" />}
          iconBg={deadLetters.length > 0 ? "bg-[#fffaeb] text-[#b54708]" : "bg-[#f2f4f7] text-[#475467]"}
          valueTone={deadLetters.length > 0 ? "text-[#b54708]" : "text-[#101828]"}
        />
      </StatStrip>

      <DeploymentBoundaryBanner />

      {loading && (
        <p role="status" className="text-[12px] text-[#667085]">
          Loading environments and Edge Gateways...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Unable to load systems."
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {!loading && !err && visibleEnvs.length === 0 && (
        <div className="console-card p-5 text-[13px] text-[#475467]">
          No environments configured yet.{" "}
          {isAdmin
            ? "Create a shadow-only environment below to begin enrolling an Edge Gateway."
            : "Ask an organization owner or security administrator to create a shadow-only environment."}
        </div>
      )}

      {isAdmin ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <form
            onSubmit={(e) => void handleCreateEnv(e)}
            className="console-card p-4 space-y-2.5"
          >
            <div>
              <label htmlFor="new-env-name" className="block text-[14px] font-semibold text-[#101828]">
                Provision shadow-only environment
              </label>
              <p className="text-[12px] text-[#667085] mt-0.5">
                New customer environments are server-locked to observe and evaluate with zero target database writes.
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
                className="flex-1 min-w-[160px] rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-mono text-[#101828]"
              />
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
              >
                <PlusCircle className="w-3.5 h-3.5" /> Create environment
              </button>
            </div>
          </form>

          {envs.length > 0 && (
            <form
              onSubmit={(e) => void handleEnrollEdge(e)}
              className="console-card p-4 space-y-2.5"
            >
              <div>
                <label htmlFor="enroll-edge-name" className="block text-[14px] font-semibold text-[#101828]">
                  Enroll outbound-only Edge Gateway
                </label>
                <p className="text-[12px] text-[#667085] mt-0.5">
                  Issues a one-time scoped credential. Edge stays in <em>Waiting for first heartbeat</em> until it
                  authenticates from your network.
                </p>
              </div>
              <div className="space-y-2 text-[12px]">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    id="enroll-edge-name"
                    type="text"
                    required
                    value={enrollEdgeName}
                    onChange={(e) => setEnrollEdgeName(e.target.value)}
                    placeholder="edge-aws-prod-shadow-01"
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 font-mono text-[#101828]"
                  />
                  <select
                    aria-label="Edge environment"
                    value={enrollEnvId}
                    onChange={(e) => setEnrollEnvId(e.target.value)}
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2 py-1.5 text-[#101828]"
                  >
                    {envs.map((env) => (
                      <option key={env.id} value={env.id}>
                        {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[#344054]">
                    <span>Lifetime</span>
                    <select
                      aria-label="Credential lifetime"
                      value={credentialDays}
                      onChange={(event) => setCredentialDays(Number(event.target.value))}
                      className="rounded-lg border border-[#d0d5dd] bg-white px-2 py-1.5 text-[#101828]"
                    >
                      <option value={1}>1 day</option>
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                    </select>
                  </label>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="rounded-lg bg-[#101828] px-3.5 py-1.5 font-medium text-white hover:bg-[#1d2939] disabled:opacity-50"
                  >
                    Enroll Edge
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-[#e4e7ec] bg-[#f9fafb] px-3.5 py-2.5 text-[12px] text-[#475467]">
          Read-only access: enrolling Edges, creating environments, and toggling kill switches require{" "}
          <code>security_admin</code> or <code>org_owner</code>.
        </div>
      )}

      {enrolledSecret && (
        <section
          aria-label="One-time Edge enrollment credential"
          className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] p-4 space-y-4 text-[12px] text-[#054f31]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-[14px] font-semibold text-[#054f31]">
                One-time Edge credential for <code>{enrolledSecret.edgeName}</code>
              </div>
              <p className="text-[#067647]">
                Shown once and never retrievable again. Copy the token directly into your secret manager or protected
                secret file — avoid shell history, tickets, or chat logs. Expires{" "}
                <span className="font-mono">{enrolledSecret.expiresAt}</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEnrolledSecret(null)}
              className="rounded-md border border-[#abefc6] bg-white px-2.5 py-1 text-[12px] font-medium text-[#067647] hover:bg-[#ecfdf3]"
            >
              Hide credential
            </button>
          </div>

          <pre className="overflow-x-auto rounded-lg bg-[#0f172a] p-3 text-[11px] text-slate-100">
            {Object.entries(enrolledSecret.envVars)
              .map(([k, v]) => `${k}=${v}`)
              .join("\n") + `\nHANDRAIL_EDGE_TOKEN=${enrolledSecret.token}`}
          </pre>

          <div className="space-y-2.5 border-t border-[#abefc6] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-[#054f31]">
                Customer-side deployment runbook (outbound-only HTTPS)
              </div>
              <div role="tablist" aria-label="Edge deployment method" className="inline-flex rounded-lg border border-[#abefc6] bg-white p-0.5">
                <button
                  type="button"
                  role="tab"
                  aria-selected={deployTab === "compose"}
                  onClick={() => setDeployTab("compose")}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium ${
                    deployTab === "compose" ? "bg-[#101828] text-white" : "text-[#344054] hover:bg-[#f9fafb]"
                  }`}
                >
                  Docker Compose
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={deployTab === "helm"}
                  onClick={() => setDeployTab("helm")}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium ${
                    deployTab === "helm" ? "bg-[#101828] text-white" : "text-[#344054] hover:bg-[#f9fafb]"
                  }`}
                >
                  Kubernetes Helm
                </button>
              </div>
            </div>

            <ol className="list-decimal pl-5 space-y-1 text-[#054f31]">
              <li>
                Provision a DBA-approved read-only PostgreSQL role (<code>deploy/pilot/sql/001_handrail_shadow_reader.sql</code>) and export your PostgreSQL CA certificate.
              </li>
              <li>
                Store the one-time <code>HANDRAIL_EDGE_TOKEN</code>, target read-only PostgreSQL URL, and CA certificate in protected host files or your Kubernetes secret manager.
              </li>
              <li>Start the Edge runtime below so it connects outbound to Handrail over HTTPS.</li>
              <li>
                Return to{" "}
                <Link to="/" className="underline font-medium">
                  Overview
                </Link>{" "}
                or click <strong>Refresh</strong> above to confirm <strong>Recent heartbeat</strong> and policy bundle parity.
              </li>
            </ol>

            {deployTab === "compose" ? (
              <div className="space-y-3">
                <CopyExample
                  label="Edge configuration"
                  description="Save as pilot-edge.env on your Edge host and replace the three /secure/* file paths (raw token stays in /secure/edge_token)."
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
                description="Uses deploy/helm/edge-gateway chart with secretRef handrail-edge-secrets and ConfigMap handrail-target-db-ca."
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
            <div key={env.id} className="console-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[14px] text-[#101828] font-mono">{env.name}</div>
                  <div className="text-[11px] font-mono text-[#667085]">
                    {env.id} · Policy v{env.active_policy_version ?? "--"}
                    {env.active_policy_digest ? ` (${env.active_policy_digest.slice(0, 10)})` : ""}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      env.write_enabled
                        ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                        : "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]"
                    }`}
                  >
                    {env.write_enabled ? "Write-Enabled" : "Shadow-Only · G7 disabled"}
                  </span>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      env.kill_switch_state
                        ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                        : "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                    }`}
                  >
                    {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Stop inactive"}
                  </span>
                </div>
              </div>

              {env.kill_switch_reason && (
                <div className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-1.5 text-[12px] text-[#b42318]">
                  Kill switch reason: {env.kill_switch_reason}
                </div>
              )}

              <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-3 space-y-2 text-[12px]">
                <div className="font-medium text-[#101828] flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-[#1d4ed8]" />
                    Edge Gateways ({checkedInCount} checked in · {envCredList.length} enrolled)
                  </span>
                  <Link
                    to={`/integrations?environment=${encodeURIComponent(env.id)}`}
                    className="text-[11px] font-medium text-[#1d4ed8] hover:underline"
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
                          className="rounded-lg border border-[#eaecf0] bg-white px-2.5 py-2 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-medium text-[#101828]">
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
                          <div className="font-mono text-[11px] text-[#667085] flex flex-wrap justify-between gap-1">
                            <span>bundle v{edge.bundle_version}</span>
                            <span>hb: {edge.last_heartbeat_at ?? "never"}</span>
                          </div>
                          {!assessment.healthy && <p className="text-[11px] text-[#475467]">{assessment.detail}</p>}
                        </div>
                      );
                    })}
                  </div>
                ) : envCredList.length > 0 ? (
                  <div className="rounded-lg border border-[#fedf89] bg-[#fffaeb] px-2.5 py-2 text-[#b54708]">
                    <strong>Pending check-in:</strong> Credential enrolled, but no Edge heartbeat has arrived yet.
                    Start your Edge container and verify outbound HTTPS connectivity.
                  </div>
                ) : (
                  <div className="text-[#667085]">
                    No Edge enrolled yet. Enroll an Edge above and deploy{" "}
                    <code>deploy/compose/compose.pilot-edge.yaml</code> or <code>deploy/helm/edge-gateway</code>.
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
                    className={`rounded-lg px-3 py-1.5 text-[12px] font-medium text-white ${
                      env.kill_switch_state ? "bg-[#067647] hover:bg-[#054f31]" : "bg-[#b42318] hover:bg-[#912018]"
                    }`}
                  >
                    {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
                  </button>
                  <Link
                    to={`/agents?environment=${encodeURIComponent(env.id)}`}
                    className="text-[12px] font-medium text-[#1d4ed8] hover:underline"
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
          subtitle="Revoking a credential immediately blocks future heartbeats and task claims."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Edge</th>
                  <th className="px-4 py-2.5 font-medium">Environment</th>
                  <th className="px-4 py-2.5 font-medium">Key ID</th>
                  <th className="px-4 py-2.5 font-medium">Boundary</th>
                  <th className="px-4 py-2.5 font-medium">Expires</th>
                  <th className="px-4 py-2.5 font-medium">Check-in state</th>
                  <th className="px-4 py-2.5 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecf0]">
                {edgeCreds.map((c) => {
                  const env = envs.find((e) => e.id === c.environment_id);
                  const gw = env?.edges?.find((g) => g.id === c.edge_id);
                  const assessment = assessEdgeConnection({
                    gateway: gw,
                    credential: c,
                    activePolicyVersion: env?.active_policy_version,
                  });
                  return (
                    <tr key={c.id} className="hover:bg-[#f9fafb]">
                      <td className="px-4 py-2.5 font-mono font-medium text-[#101828]">{c.edge_name}</td>
                      <td className="px-4 py-2.5 font-mono text-[#475467]">{env?.name ?? c.environment_id.slice(0, 8)}</td>
                      <td className="px-4 py-2.5 font-mono text-[#667085]">{c.key_id}</td>
                      <td className="px-4 py-2.5 text-[#475467]">{c.shadow_only ? "Shadow-only" : "Write-capable"}</td>
                      <td className="px-4 py-2.5 tabular-nums text-[#475467]">{c.expires_at}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${edgeBadgeClass(
                            assessment.tone
                          )}`}
                        >
                          {assessment.label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        {c.revoked_at ? (
                          <span className="text-[#b42318] font-medium">Revoked</span>
                        ) : isAdmin ? (
                          <button
                            type="button"
                            onClick={() => {
                              setErr(null);
                              setRevokeCredTarget(c);
                            }}
                            className="rounded-md border border-[#fecdca] bg-white px-2 py-0.5 text-[11px] font-medium text-[#b42318] hover:bg-[#fef3f2]"
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-[#667085]">Active</span>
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
      <section className="console-card p-4">
        <button
          type="button"
          aria-expanded={showTroubleshoot}
          onClick={() => setShowTroubleshoot((v) => !v)}
          className="w-full flex items-center justify-between text-left text-[14px] font-semibold text-[#101828]"
        >
          <span className="flex items-center gap-1.5">
            <HelpCircle className="w-4 h-4 text-[#1d4ed8]" />
            Troubleshooting Edge connectivity and check-in failures
          </span>
          {showTroubleshoot ? <ChevronUp className="w-4 h-4 text-[#667085]" /> : <ChevronDown className="w-4 h-4 text-[#667085]" />}
        </button>
        {showTroubleshoot && (
          <dl className="mt-3 pt-3 border-t border-[#eaecf0] grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
            <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-3">
              <dt className="font-semibold text-[#101828]">Waiting for first heartbeat</dt>
              <dd className="text-[#475467] mt-1">
                Verify the Edge container is running, <code>HANDRAIL_CONTROL_PLANE_URL</code> points to this Control
                Plane over HTTPS, and outbound TCP/443 egress is permitted by your firewall or NetworkPolicy.
              </dd>
            </div>
            <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-3">
              <dt className="font-semibold text-[#101828]">Expired or revoked credential (HTTP 401)</dt>
              <dd className="text-[#475467] mt-1">
                Enroll a new Edge credential above, replace the secret file at <code>HANDRAIL_EDGE_TOKEN_HOST_PATH</code>
                , and restart the Edge container.
              </dd>
            </div>
            <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-3">
              <dt className="font-semibold text-[#101828]">PostgreSQL TLS / CA failure</dt>
              <dd className="text-[#475467] mt-1">
                Production Edges require an absolute <code>HANDRAIL_DB_CA_FILE</code> path and reject insecure{" "}
                <code>sslmode</code> overrides in <code>HANDRAIL_DB_URL</code>.
              </dd>
            </div>
            <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-3">
              <dt className="font-semibold text-[#101828]">Stale policy watermark or wrong environment</dt>
              <dd className="text-[#475467] mt-1">
                Confirm <code>HANDRAIL_ENVIRONMENT_ID</code> and <code>HANDRAIL_ENVIRONMENT_NAME</code> match the
                enrolled environment. Edges refresh signed bundles automatically every 60s.
              </dd>
            </div>
          </dl>
        )}
      </section>

      {/* Incident Recovery — Dead-Letter Outbox */}
      <DataTableCard
        title={`Incident Recovery — Dead-Letter Outbox (${deadLetters.length})`}
        subtitle="Failed or expired Edge leases require operator review before idempotent replay."
      >
        <div className="p-4">
          {dlqForbidden ? (
            <p className="text-[12px] text-[#475467]">
              Dead-letter inspection requires <code>auditor</code>, <code>security_admin</code>, or <code>org_owner</code>.
            </p>
          ) : deadLetters.length === 0 ? (
            <p className="text-[12px] text-[#667085]">No dead-lettered Edge tasks. Outbox delivery queue is clear.</p>
          ) : (
            <div className="overflow-x-auto -mx-4">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Task</th>
                    <th className="px-4 py-2 font-medium">Proposal</th>
                    <th className="px-4 py-2 font-medium">Reason</th>
                    <th className="px-4 py-2 font-medium">Attempts</th>
                    <th className="px-4 py-2 font-medium">Recovery</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaecf0]">
                  {deadLetters.map((dlq) => (
                    <tr key={dlq.id}>
                      <td className="px-4 py-2.5 font-mono text-[#101828]">{dlq.task_type}</td>
                      <td className="px-4 py-2.5 font-mono">
                        <Link
                          to={`/actions?proposal=${encodeURIComponent(dlq.proposal_id)}`}
                          className="text-[#1d4ed8] hover:underline"
                        >
                          {dlq.proposal_id.slice(0, 12)}
                        </Link>
                      </td>
                      <td className="px-4 py-2.5 text-[#344054]">
                        {dlq.dead_letter_reason ?? dlq.last_error_code ?? "lease_expired"}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-[#475467]">{dlq.attempts}</td>
                      <td className="px-4 py-2.5">
                        {isAdmin ? (
                          <button
                            type="button"
                            onClick={() => setReplayTarget(dlq)}
                            className="rounded-md border border-[#b2ddff] bg-[#eff8ff] px-2 py-0.5 text-[11px] font-medium text-[#175cd3] hover:bg-[#d1e9ff]"
                          >
                            Replay task
                          </button>
                        ) : (
                          <span className="text-[#667085]">Read-only</span>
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
