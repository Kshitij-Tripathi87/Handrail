import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  HelpCircle,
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
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { CopyExample } from "../components/CopyExample";
import { DeploymentBoundaryBanner } from "../components/DeploymentBoundaryBanner";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { assessEdgeConnection, type EdgeConnectionAssessment } from "../lib/edgeStatus";
import { canManageSecurity } from "../lib/rbac";

function edgeBadgeClass(tone: EdgeConnectionAssessment["tone"]): string {
  switch (tone) {
    case "emerald":
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "amber":
      return "bg-amber-100 text-amber-950 border-amber-200";
    case "rose":
      return "bg-rose-100 text-rose-900 border-rose-200";
    case "sky":
      return "bg-sky-100 text-sky-900 border-sky-200";
    default:
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

export function SystemsPage({ session }: { session: SessionInfo | null }) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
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
      const [envRes, edgeRes, dlqRes] = await Promise.all([
        consoleApi.listEnvironments(),
        consoleApi.listEdges(),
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
      setDeadLetters(Array.isArray(dlqRes?.tasks) ? dlqRes.tasks : []);
      setEnrollEnvId((prev) =>
        prev && environments.some((e) => e.id === prev)
          ? prev
          : environments.find((item) => item.id === requestedEnv)?.id ?? environments[0]?.id ?? ""
      );
      setErr(null);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load systems");
    } finally {
      setLoading(false);
    }
  }, [session, requestedEnv]);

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
      setMsg(`Enrolled Edge Gateway '${res.edge.edge_name}' (${res.edge.edge_id}). Status remains waiting until first heartbeat.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge enrollment failed");
    } finally {
      setSubmitting(false);
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Systems &amp; Environments</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const origin =
    typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://handrail.example";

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
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Systems, Environments &amp; Edge Gateways</h1>
          <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
            Manage shadow-only environments, enroll customer-side outbound-only Edge Gateways, monitor real heartbeat
            status, and operate emergency kill switches.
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

      <DeploymentBoundaryBanner />

      {loading && (
        <p role="status" className="text-xs text-slate-500">
          Loading environments and Edge Gateways...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-center justify-between gap-2">
          <span>{err}</span>
          <button
            type="button"
            className="underline font-medium"
            onClick={() => {
              setErr(null);
              void load();
            }}
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !err && envs.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 text-sm text-slate-600">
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
            className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5"
          >
            <div>
              <label htmlFor="new-env-name" className="block text-sm font-semibold text-slate-900">
                Provision shadow-only environment
              </label>
              <p className="text-xs text-slate-500 mt-0.5">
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
                className="flex-1 min-w-[160px] rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded bg-[#0b5cad] px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
              >
                <PlusCircle className="w-3.5 h-3.5" /> Create environment
              </button>
            </div>
          </form>

          {envs.length > 0 && (
            <form
              onSubmit={(e) => void handleEnrollEdge(e)}
              className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5"
            >
              <div>
                <label htmlFor="enroll-edge-name" className="block text-sm font-semibold text-slate-900">
                  Enroll outbound-only Edge Gateway
                </label>
                <p className="text-xs text-slate-500 mt-0.5">
                  Issues a one-time scoped credential. Edge stays in <em>Waiting for first heartbeat</em> until it
                  authenticates from your network.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs items-center">
                <input
                  id="enroll-edge-name"
                  type="text"
                  required
                  value={enrollEdgeName}
                  onChange={(e) => setEnrollEdgeName(e.target.value)}
                  placeholder="edge-aws-prod-shadow-01"
                  className="flex-1 min-w-[140px] rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
                <select
                  aria-label="Edge environment"
                  value={enrollEnvId}
                  onChange={(e) => setEnrollEnvId(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1.5"
                >
                  {envs.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 text-slate-700">
                  <span>Lifetime</span>
                  <select
                    aria-label="Credential lifetime"
                    value={credentialDays}
                    onChange={(event) => setCredentialDays(Number(event.target.value))}
                    className="rounded border border-slate-300 bg-white px-2 py-1.5"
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
                  className="rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Enroll Edge
                </button>
              </div>
            </form>
          )}
        </div>
      ) : (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
          Read-only access: enrolling Edges, creating environments, and toggling kill switches require{" "}
          <code>security_admin</code> or <code>org_owner</code>.
        </div>
      )}

      {enrolledSecret && (
        <section
          aria-label="One-time Edge enrollment credential"
          className="rounded-lg border border-emerald-300 bg-emerald-50/70 p-4 space-y-4 text-xs text-emerald-950"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-emerald-950">
                One-time Edge credential for <code>{enrolledSecret.edgeName}</code>
              </div>
              <p className="text-emerald-900">
                Shown once and never retrievable again. Copy the token directly into your secret manager or protected
                secret file — avoid shell history, tickets, or chat logs. Expires{" "}
                <span className="font-mono">{enrolledSecret.expiresAt}</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEnrolledSecret(null)}
              className="rounded border border-emerald-400 bg-white px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-50"
            >
              Hide credential
            </button>
          </div>

          <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-[11px] text-slate-100">
            {Object.entries(enrolledSecret.envVars)
              .map(([k, v]) => `${k}=${v}`)
              .join("\n") + `\nHANDRAIL_EDGE_TOKEN=${enrolledSecret.token}`}
          </pre>

          <div className="space-y-2.5 border-t border-emerald-200 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-emerald-950">
                Customer-side deployment runbook (outbound-only HTTPS)
              </div>
              <div role="tablist" aria-label="Edge deployment method" className="inline-flex rounded border border-emerald-300 bg-white p-0.5">
                <button
                  type="button"
                  role="tab"
                  aria-selected={deployTab === "compose"}
                  onClick={() => setDeployTab("compose")}
                  className={`rounded px-2.5 py-1 text-xs font-medium ${
                    deployTab === "compose" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Docker Compose
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={deployTab === "helm"}
                  onClick={() => setDeployTab("helm")}
                  className={`rounded px-2.5 py-1 text-xs font-medium ${
                    deployTab === "helm" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Kubernetes Helm
                </button>
              </div>
            </div>

            <ol className="list-decimal pl-5 space-y-1 text-emerald-950">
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
        {envs.map((env) => {
          const envCredList = edgeCreds.filter((c) => c.environment_id === env.id);
          const envGateways = env.edges ?? [];
          const checkedInCount = envGateways.filter((g) => Boolean(g.last_heartbeat_at)).length;

          return (
            <div key={env.id} className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-900 font-mono">{env.name}</div>
                  <div className="text-[11px] font-mono text-slate-500">
                    {env.id} · Policy v{env.active_policy_version ?? "--"}
                    {env.active_policy_digest ? ` (${env.active_policy_digest.slice(0, 10)})` : ""}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      env.write_enabled ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900"
                    }`}
                  >
                    {env.write_enabled ? "Write-Enabled" : "Shadow-Only"}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Stop inactive"}
                  </span>
                </div>
              </div>

              {env.kill_switch_reason && (
                <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
                  Kill switch reason: {env.kill_switch_reason}
                </div>
              )}

              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
                <div className="font-medium text-slate-800 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-[#0b5cad]" />
                    Edge Gateways ({checkedInCount} checked in · {envCredList.length} enrolled)
                  </span>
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
                          className="rounded border border-slate-200 bg-white px-2.5 py-2 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-medium text-slate-900">{edge.edge_name}</span>
                            <span
                              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${edgeBadgeClass(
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
                          <div className="font-mono text-[11px] text-slate-500 flex flex-wrap justify-between gap-1">
                            <span>bundle v{edge.bundle_version}</span>
                            <span>hb: {edge.last_heartbeat_at ?? "never"}</span>
                          </div>
                          {!assessment.healthy && <p className="text-[11px] text-slate-600">{assessment.detail}</p>}
                        </div>
                      );
                    })}
                  </div>
                ) : envCredList.length > 0 ? (
                  <div className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-amber-950">
                    <strong>Pending check-in:</strong> Credential enrolled, but no Edge heartbeat has arrived yet.
                    Start your Edge container and verify outbound HTTPS connectivity.
                  </div>
                ) : (
                  <div className="text-slate-500">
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
                    className={`rounded px-3 py-1.5 text-xs font-medium text-white ${
                      env.kill_switch_state ? "bg-emerald-700 hover:bg-emerald-800" : "bg-rose-700 hover:bg-rose-800"
                    }`}
                  >
                    {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
                  </button>
                  <Link
                    to={`/agents?environment=${encodeURIComponent(env.id)}`}
                    className="text-xs font-medium text-[#0b5cad] hover:underline"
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
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Enrolled Edge Credentials ({edgeCreds.length})</h2>
            <span className="text-xs text-slate-500">
              Revoking a credential immediately blocks future heartbeats and task claims.
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Edge</th>
                  <th className="py-2 pr-3">Environment</th>
                  <th className="py-2 pr-3">Key ID</th>
                  <th className="py-2 pr-3">Boundary</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 pr-3">Check-in state</th>
                  <th className="py-2 pr-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {edgeCreds.map((c) => {
                  const env = envs.find((e) => e.id === c.environment_id);
                  const gw = env?.edges?.find((g) => g.id === c.edge_id);
                  const assessment = assessEdgeConnection({
                    gateway: gw,
                    credential: c,
                    activePolicyVersion: env?.active_policy_version,
                  });
                  return (
                    <tr key={c.id}>
                      <td className="py-2 pr-3 font-mono font-medium text-slate-900">{c.edge_name}</td>
                      <td className="py-2 pr-3 font-mono text-slate-600">{env?.name ?? c.environment_id.slice(0, 8)}</td>
                      <td className="py-2 pr-3 font-mono text-slate-600">{c.key_id}</td>
                      <td className="py-2 pr-3">{c.shadow_only ? "Shadow-only" : "Write-capable"}</td>
                      <td className="py-2 pr-3 tabular-nums">{c.expires_at}</td>
                      <td className="py-2 pr-3">
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${edgeBadgeClass(
                            assessment.tone
                          )}`}
                        >
                          {assessment.label}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        {c.revoked_at ? (
                          <span className="text-rose-700 font-medium">Revoked</span>
                        ) : isAdmin ? (
                          <button
                            type="button"
                            onClick={() => {
                              setErr(null);
                              setRevokeCredTarget(c);
                            }}
                            className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                          >
                            Revoke
                          </button>
                        ) : (
                          <span className="text-slate-500">Active</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Edge Troubleshooting Guide */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-4">
        <button
          type="button"
          aria-expanded={showTroubleshoot}
          onClick={() => setShowTroubleshoot((v) => !v)}
          className="w-full flex items-center justify-between text-left text-sm font-semibold text-slate-900"
        >
          <span className="flex items-center gap-1.5">
            <HelpCircle className="w-4 h-4 text-[#0b5cad]" />
            Troubleshooting Edge connectivity and check-in failures
          </span>
          {showTroubleshoot ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
        </button>
        {showTroubleshoot && (
          <dl className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="font-semibold text-slate-900">Waiting for first heartbeat</dt>
              <dd className="text-slate-600 mt-1">
                Verify the Edge container is running, <code>HANDRAIL_CONTROL_PLANE_URL</code> points to this Control
                Plane over HTTPS, and outbound TCP/443 egress is permitted by your firewall or NetworkPolicy.
              </dd>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="font-semibold text-slate-900">Expired or revoked credential (HTTP 401)</dt>
              <dd className="text-slate-600 mt-1">
                Enroll a new Edge credential above, replace the secret file at <code>HANDRAIL_EDGE_TOKEN_HOST_PATH</code>
                , and restart the Edge container.
              </dd>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="font-semibold text-slate-900">PostgreSQL TLS / CA failure</dt>
              <dd className="text-slate-600 mt-1">
                Production Edges require an absolute <code>HANDRAIL_DB_CA_FILE</code> path and reject insecure{" "}
                <code>sslmode</code> overrides in <code>HANDRAIL_DB_URL</code>.
              </dd>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="font-semibold text-slate-900">Stale policy watermark or wrong environment</dt>
              <dd className="text-slate-600 mt-1">
                Confirm <code>HANDRAIL_ENVIRONMENT_ID</code> and <code>HANDRAIL_ENVIRONMENT_NAME</code> match the
                enrolled environment. Edges refresh signed bundles automatically every 60s.
              </dd>
            </div>
          </dl>
        )}
      </section>

      {/* Incident Recovery — Dead-Letter Outbox */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700" />
            Incident Recovery — Dead-Letter Outbox ({deadLetters.length})
          </h2>
          <span className="text-xs text-slate-500">Failed or expired Edge leases require operator review</span>
        </div>
        {dlqForbidden ? (
          <p className="text-xs text-slate-600">
            Dead-letter inspection requires <code>auditor</code>, <code>security_admin</code>, or <code>org_owner</code>.
          </p>
        ) : deadLetters.length === 0 ? (
          <p className="text-xs text-slate-500">No dead-lettered Edge tasks. Outbox delivery queue is clear.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Task</th>
                  <th className="py-2 pr-3">Proposal</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3">Attempts</th>
                  <th className="py-2 pr-3">Recovery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deadLetters.map((dlq) => (
                  <tr key={dlq.id}>
                    <td className="py-2 pr-3 font-mono">{dlq.task_type}</td>
                    <td className="py-2 pr-3 font-mono">
                      <Link
                        to={`/actions?proposal=${encodeURIComponent(dlq.proposal_id)}`}
                        className="text-[#0b5cad] hover:underline"
                      >
                        {dlq.proposal_id.slice(0, 12)}
                      </Link>
                    </td>
                    <td className="py-2 pr-3">{dlq.dead_letter_reason ?? dlq.last_error_code ?? "lease_expired"}</td>
                    <td className="py-2 pr-3 tabular-nums">{dlq.attempts}</td>
                    <td className="py-2 pr-3">
                      {isAdmin ? (
                        <button
                          type="button"
                          onClick={() => setReplayTarget(dlq)}
                          className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-sky-900 hover:bg-sky-100"
                        >
                          Replay task
                        </button>
                      ) : (
                        <span className="text-slate-400">Read-only</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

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
