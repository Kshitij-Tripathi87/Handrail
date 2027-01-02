import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  Lock,
  Radio,
  RefreshCw,
  X,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type AgentWhoamiInfo,
  type DelegationInfo,
  type EdgeCredentialInfo,
  type EdgeGatewayInfo,
  type EnvironmentInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { CopyExample } from "../components/CopyExample";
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
import { assessEdgeConnection, type EdgeConnectionAssessment } from "../lib/edgeStatus";
import { canManageAgents, canManageSecurity } from "../lib/rbac";
import {
  buildCurlQuickstart,
  buildMcpConfigSnippet,
  buildMcpVerifySnippet,
  buildPythonQuickstart,
  buildTypeScriptQuickstart,
} from "../lib/sdkSnippets";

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

export function AgentsPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");
  const requestedTab = query.get("tab") === "edges" ? "edges" : "agents";

  const [sectionTab, setSectionTab] = useState<"agents" | "edges">(requestedTab);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [delegations, setDelegations] = useState<DelegationInfo[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [edgeGateways, setEdgeGateways] = useState<EdgeGatewayInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  const [clientId, setClientId] = useState("");
  const [envId, setEnvId] = useState("");
  const [ttlDays, setTtlDays] = useState(30);
  const [sdkTab, setSdkTab] = useState<"typescript" | "mcp" | "python" | "curl">("typescript");
  const [tokenCopied, setTokenCopied] = useState(false);

  const [newEnvName, setNewEnvName] = useState("");
  const [newEnvWriteEnabled, setNewEnvWriteEnabled] = useState(false);
  const [creatingEnv, setCreatingEnv] = useState(false);

  const [edgeName, setEdgeName] = useState("");
  const [edgeEnvId, setEdgeEnvId] = useState("");
  const [edgeShadowOnly, setEdgeShadowOnly] = useState(true);
  const [edgeTtlDays, setEdgeTtlDays] = useState(90);
  const [enrollingEdge, setEnrollingEdge] = useState(false);
  const [edgeTokenCopied, setEdgeTokenCopied] = useState(false);
  const [enrolledEdge, setEnrolledEdge] = useState<{
    edgeName: string;
    token: string;
    envName: string;
    shadowOnly: boolean;
    enrollmentEnv: Record<string, string>;
  } | null>(null);

  const [issuedToken, setIssuedToken] = useState<{
    token: string;
    clientId: string;
    envName: string;
    expiresAt: string;
    scopes: string[];
  } | null>(null);
  const [edgeRunTab, setEdgeRunTab] = useState<"local" | "compose" | "helm">("local");
  const [verifyTokenInput, setVerifyTokenInput] = useState("");
  const [verifyingAgent, setVerifyingAgent] = useState(false);
  const [verifiedAgent, setVerifiedAgent] = useState<AgentWhoamiInfo | null>(null);
  const [verifyAgentErr, setVerifyAgentErr] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [revokeDelId, setRevokeDelId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [agRes, envRes, delRes, edgeRes, propRes] = await Promise.all([
        consoleApi.listAgents(),
        consoleApi.listEnvironments(),
        consoleApi.listDelegations().catch(() => ({ delegations: [] as DelegationInfo[] })),
        consoleApi
          .listEdges()
          .catch(() => ({ gateways: [] as EdgeGatewayInfo[], credentials: [] as EdgeCredentialInfo[] })),
        consoleApi.listProposals().catch(() => ({ proposals: [] as ProposalSummary[] })),
      ]);
      const environments = Array.isArray(envRes?.environments) ? envRes.environments : [];
      setAgents(Array.isArray(agRes?.agents) ? agRes.agents : []);
      setEnvs(environments);
      setDelegations(Array.isArray(delRes?.delegations) ? delRes.delegations : []);
      setEdgeGateways(Array.isArray(edgeRes?.gateways) ? edgeRes.gateways : []);
      setEdgeCreds(Array.isArray(edgeRes?.credentials) ? edgeRes.credentials : []);
      setProposals(Array.isArray(propRes?.proposals) ? propRes.proposals : []);
      setEnvId((prev) => {
        if (prev && environments.some((e) => e.id === prev)) return prev;
        if (requestedEnv && environments.some((e) => e.id === requestedEnv)) return requestedEnv;
        if (activeEnvironmentId !== "ALL" && environments.some((e) => e.id === activeEnvironmentId)) {
          return activeEnvironmentId;
        }
        return environments[0]?.id ?? "";
      });
      setEdgeEnvId((prev) => {
        if (prev && environments.some((e) => e.id === prev)) return prev;
        if (requestedEnv && environments.some((e) => e.id === requestedEnv)) return requestedEnv;
        if (activeEnvironmentId !== "ALL" && environments.some((e) => e.id === activeEnvironmentId)) {
          return activeEnvironmentId;
        }
        return environments[0]?.id ?? "";
      });
      setErr(null);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load agent identities");
    } finally {
      setLoading(false);
    }
  }, [session, requestedEnv, activeEnvironmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (query.get("tab") === "edges") {
      setSectionTab("edges");
    }
  }, [query]);

  const handleCreateEnvironment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEnvName.trim()) return;
    setCreatingEnv(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createEnvironment(newEnvName.trim(), newEnvWriteEnabled);
      setNewEnvName("");
      setNewEnvWriteEnabled(false);
      setEdgeEnvId(res.environment.id);
      setEnvId(res.environment.id);
      setEdgeShadowOnly(!res.environment.write_enabled);
      setMsg(`Created environment '${res.environment.name}' (policy v${res.initial_policy_version}).`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Environment creation failed");
    } finally {
      setCreatingEnv(false);
    }
  };

  const handleEnrollEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!edgeEnvId || !edgeName.trim()) return;
    setEnrollingEdge(true);
    setErr(null);
    setMsg(null);
    setEnrolledEdge(null);
    setEdgeTokenCopied(false);
    try {
      const targetEnv = envs.find((x) => x.id === edgeEnvId);
      const effectiveShadow = targetEnv?.write_enabled ? edgeShadowOnly : true;
      const res = await consoleApi.enrollEdge(edgeEnvId, edgeName.trim(), effectiveShadow, edgeTtlDays);
      setEdgeName("");
      setEnrolledEdge({
        edgeName: res.edge.edge_name,
        token: res.token,
        envName: targetEnv?.name ?? edgeEnvId.slice(0, 8),
        shadowOnly: res.edge.shadow_only,
        enrollmentEnv: res.enrollment_env,
      });
      setMsg(`Enrolled Edge Gateway '${res.edge.edge_name}'.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge enrollment failed");
    } finally {
      setEnrollingEdge(false);
    }
  };

  const handleCopyEdgeToken = async () => {
    if (!enrolledEdge) return;
    try {
      await navigator.clipboard.writeText(enrolledEdge.token);
      setEdgeTokenCopied(true);
      window.setTimeout(() => setEdgeTokenCopied(false), 2500);
    } catch {
      setEdgeTokenCopied(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envId) return;
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    setIssuedToken(null);
    setTokenCopied(false);
    try {
      const selectedEnv = envs.find((x) => x.id === envId);
      const scopes = selectedEnv?.write_enabled ? ["propose", "read", "apply"] : ["propose", "read"];
      const res = await consoleApi.registerAgent(clientId.trim(), envId, scopes, ttlDays);
      setClientId("");
      setIssuedToken({
        token: res.token,
        clientId: res.agent.client_id,
        envName: res.agent.environment_name ?? selectedEnv?.name ?? "pilot-shadow",
        expiresAt: res.agent.expires_at,
        scopes: res.agent.scopes,
      });
      setMsg(`Registered agent '${res.agent.client_id}' scoped to ${res.agent.scopes.join(", ")}.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Agent registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyToken = async () => {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken.token);
      setTokenCopied(true);
      window.setTimeout(() => setTokenCopied(false), 2500);
    } catch {
      setTokenCopied(false);
    }
  };

  const now = Date.now();
  const scopedAgents = useMemo(
    () =>
      activeEnvironmentId !== "ALL"
        ? agents.filter((a) => a.environment_id === activeEnvironmentId)
        : agents,
    [agents, activeEnvironmentId]
  );

  const scopedGateways = useMemo(
    () =>
      activeEnvironmentId !== "ALL"
        ? edgeGateways.filter((g) => g.environment_id === activeEnvironmentId)
        : edgeGateways,
    [edgeGateways, activeEnvironmentId]
  );

  const scopedCreds = useMemo(
    () =>
      activeEnvironmentId !== "ALL"
        ? edgeCreds.filter((c) => c.environment_id === activeEnvironmentId)
        : edgeCreds,
    [edgeCreds, activeEnvironmentId]
  );

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Agents & Edge" subtitle="Scoped agent identities, SDK setup, and outbound Edge runtimes" />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const canManageAgentCreds = canManageAgents(session);
  const selectedEnv = envs.find((e) => e.id === envId) ?? envs[0];
  const selectedEdgeEnv = envs.find((e) => e.id === edgeEnvId) ?? envs[0];
  const origin =
    typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://handrail.example";
  const quickstartCtx = {
    baseUrl: origin,
    environmentName: selectedEnv?.name ?? "pilot-shadow",
    mode: (selectedEnv?.write_enabled ? "live" : "shadow") as "shadow" | "live",
  };
  const tsSnippet = buildTypeScriptQuickstart(quickstartCtx);
  const mcpSnippet = buildMcpConfigSnippet(quickstartCtx);
  const mcpVerifySnippet = buildMcpVerifySnippet(quickstartCtx);
  const pySnippet = buildPythonQuickstart(quickstartCtx);
  const curlSnippet = buildCurlQuickstart(quickstartCtx);

  const runAgentVerify = async (rawToken: string) => {
    const cleaned = rawToken.trim();
    if (!cleaned) return;
    setVerifyingAgent(true);
    setVerifiedAgent(null);
    setVerifyAgentErr(null);
    try {
      const info = await consoleApi.verifyAgentToken(cleaned);
      setVerifiedAgent(info);
    } catch (ex: unknown) {
      setVerifyAgentErr(
        ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Agent sign-in verification failed"
      );
    } finally {
      setVerifyingAgent(false);
    }
  };

  const activeAgentsCount = scopedAgents.filter((a) => !a.revoked_at && Date.parse(a.expires_at) > now).length;
  const expiringSoonCount = scopedAgents.filter(
    (a) => !a.revoked_at && Date.parse(a.expires_at) > now && Date.parse(a.expires_at) - now <= 7 * 86_400_000
  ).length;
  const healthyEdgesCount = scopedGateways.filter((gw) => {
    const env = envs.find((e) => e.id === gw.environment_id);
    const cred = scopedCreds.find((c) => c.edge_id === gw.id);
    return assessEdgeConnection({ gateway: gw, credential: cred, activePolicyVersion: env?.active_policy_version }).healthy;
  }).length;
  const activeDelegationsCount = delegations.filter((d) => !d.revoked_at).length;

  const selectedAgent = scopedAgents.find((a) => a.id === selectedAgentId) ?? null;
  const selectedAgentProposals = selectedAgent
    ? proposals.filter((p) => p.agent_id === selectedAgent.id).slice(0, 5)
    : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agents & Edge"
        actions={
          <button type="button" disabled={loading} onClick={() => void load()} className="btn-secondary">
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Active agents"
          value={loading ? "—" : activeAgentsCount}
          sublabel={`${scopedAgents.length} registered`}
          icon={<Bot className="w-4 h-4" />}
          iconBg="bg-accent-soft text-accent-ink"
          active={sectionTab === "agents"}
          onClick={() => setSectionTab("agents")}
        />
        <StatCell
          label="Expiring within 7d"
          value={loading ? "—" : expiringSoonCount}
          sublabel={expiringSoonCount > 0 ? "rotate credentials" : "no urgent rotations"}
          icon={<Clock className="w-4 h-4" />}
          iconBg={expiringSoonCount > 0 ? "bg-status-warn-bg text-status-warn" : "bg-surface-subtle text-ink-muted"}
          valueTone={expiringSoonCount > 0 ? "text-status-warn" : "text-ink"}
        />
        <StatCell
          label="Healthy Edge runtimes"
          value={loading ? "—" : healthyEdgesCount}
          sublabel={`${scopedCreds.filter((c) => !c.revoked_at).length} active credentials`}
          icon={<Radio className="w-4 h-4" />}
          iconBg={healthyEdgesCount > 0 ? "bg-status-ok-bg text-status-ok" : "bg-surface-subtle text-ink-muted"}
          active={sectionTab === "edges"}
          onClick={() => setSectionTab("edges")}
        />
        <StatCell
          label="Sub-agent delegations"
          value={loading ? "—" : activeDelegationsCount}
          sublabel="attenuated tokens"
          icon={<KeyRound className="w-4 h-4" />}
          iconBg="bg-surface-subtle text-ink-muted"
        />
      </StatStrip>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          ariaLabel="Infrastructure view"
          value={sectionTab}
          onChange={setSectionTab}
          options={[
            { value: "agents", label: "Agents & SDKs", count: scopedAgents.length },
            { value: "edges", label: "Edge Gateways", count: Math.max(scopedGateways.length, scopedCreds.length) },
          ]}
        />
      </div>

      {loading && (
        <p role="status" className="text-[12px] text-ink-muted">
          Loading agent identities and Edge runtimes...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Unable to load infrastructure data"
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {sectionTab === "edges" ? (
        <div className="space-y-5">
          {isAdmin && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <form onSubmit={(e) => void handleCreateEnvironment(e)} className="console-card p-5 space-y-3.5">
                <h2 className="text-[14px] font-semibold text-ink">Create environment</h2>
                <div className="space-y-3 text-[12px]">
                  <div>
                    <label htmlFor="new-env-name" className="block text-ink-secondary font-medium mb-1">
                      Environment name
                    </label>
                    <input
                      id="new-env-name"
                      type="text"
                      required
                      value={newEnvName}
                      onChange={(e) => setNewEnvName(e.target.value)}
                      placeholder="staging-shadow"
                      className="field-input font-mono"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-ink-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newEnvWriteEnabled}
                      onChange={(e) => setNewEnvWriteEnabled(e.target.checked)}
                      className="rounded border-border-strong"
                    />
                    <span>Write-enabled (non-production dev only)</span>
                  </label>
                </div>
                <button type="submit" disabled={creatingEnv} className="btn-primary">
                  {creatingEnv ? "Creating..." : "Create environment"}
                </button>
              </form>

              <form onSubmit={(e) => void handleEnrollEdge(e)} className="console-card p-5 space-y-3.5">
                <h2 className="text-[14px] font-semibold text-ink">Enroll outbound Edge Gateway</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                  <div>
                    <label htmlFor="edge-name-input" className="block text-ink-secondary font-medium mb-1">
                      Edge name
                    </label>
                    <input
                      id="edge-name-input"
                      type="text"
                      required
                      value={edgeName}
                      onChange={(e) => setEdgeName(e.target.value)}
                      placeholder="edge-local-01"
                      className="field-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="edge-env-select" className="block text-ink-secondary font-medium mb-1">
                      Environment
                    </label>
                    <select
                      id="edge-env-select"
                      value={edgeEnvId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setEdgeEnvId(nextId);
                        const match = envs.find((x) => x.id === nextId);
                        if (match && !match.write_enabled) setEdgeShadowOnly(true);
                      }}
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
                    <label htmlFor="edge-ttl-select" className="block text-ink-secondary font-medium mb-1">
                      Credential expiry
                    </label>
                    <select
                      id="edge-ttl-select"
                      value={edgeTtlDays}
                      onChange={(e) => setEdgeTtlDays(Number(e.target.value))}
                      className="field-select w-full"
                    >
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                      <option value={180}>180 days</option>
                    </select>
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="flex items-center gap-2 text-ink-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedEdgeEnv?.write_enabled ? edgeShadowOnly : true}
                        disabled={!selectedEdgeEnv?.write_enabled}
                        onChange={(e) => setEdgeShadowOnly(e.target.checked)}
                        className="rounded border-border-strong"
                      />
                      <span>Shadow-only boundary</span>
                    </label>
                  </div>
                </div>
                <button type="submit" disabled={enrollingEdge || !edgeEnvId} className="btn-primary">
                  {enrollingEdge ? "Enrolling..." : "Enroll Edge"}
                </button>
              </form>
            </div>
          )}

          {enrolledEdge && (
            <div
              aria-label="One-time Edge enrollment token"
              className="rounded-xl border border-status-ok-border bg-status-ok-bg p-4 space-y-2.5 text-[12px] text-status-ok"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold">
                  Edge token for <code>{enrolledEdge.edgeName}</code> ({enrolledEdge.envName}) — shown once
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => void handleCopyEdgeToken()} className="btn-secondary">
                    {edgeTokenCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {edgeTokenCopied ? "Copied token" : "Copy token"}
                  </button>
                  <button type="button" onClick={() => setEnrolledEdge(null)} className="btn-secondary">
                    Hide token
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-ink-secondary">HANDRAIL_EDGE_TOKEN (one-time secret)</div>
                <code className="code-block block break-all">{enrolledEdge.token}</code>
              </div>

              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-ink">Run downloaded Edge runtime</span>
                  <div role="tablist" aria-label="Edge runtime method" className="inline-flex rounded-md border border-hairline bg-surface p-0.5 text-[11px]">
                    {(
                      [
                        { id: "local", label: "Local Node CLI" },
                        { id: "compose", label: "Docker Compose" },
                        { id: "helm", label: "Kubernetes Helm" },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={edgeRunTab === t.id}
                        onClick={() => setEdgeRunTab(t.id)}
                        className={`rounded px-2 py-0.5 font-medium transition-colors ${
                          edgeRunTab === t.id ? "bg-accent text-white" : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
                {edgeRunTab === "local" && (
                  <pre className="code-block overflow-x-auto max-h-48">
                    {`${Object.entries(enrolledEdge.enrollmentEnv)
                      .map(([k, v]) => `${k}=${v}`)
                      .join("\n")}\n\n# Start your downloaded Edge runtime (outbound-only HTTPS):\nnode apps/edge-gateway/dist/index.js`}
                  </pre>
                )}
                {edgeRunTab === "compose" && (
                  <pre className="code-block overflow-x-auto max-h-48">
                    {`# Save enrollment vars into deploy/compose/.env.edge, then launch:\ndocker compose -f deploy/compose/docker-compose.edge.yml --env-file deploy/compose/.env.edge up -d`}
                  </pre>
                )}
                {edgeRunTab === "helm" && (
                  <pre className="code-block overflow-x-auto max-h-48">
                    {`helm upgrade --install handrail-edge deploy/helm/handrail-edge \\\n  --namespace handrail-edge --create-namespace \\\n  --set controlPlane.url=${origin} \\\n  --set edge.environment=${enrolledEdge.envName}`}
                  </pre>
                )}
              </div>
            </div>
          )}

          <DataTableCard title="Outbound-Only Edge Gateways">
            {scopedGateways.length === 0 && scopedCreds.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title="No Edge Gateways enrolled"
                  description="Enroll an outbound Edge Gateway above and launch apps/edge-gateway to start heartbeats."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px]">
                  <thead className="table-head">
                    <tr>
                      <th className="table-th">Edge Gateway</th>
                      <th className="table-th">Environment</th>
                      <th className="table-th">Boundary</th>
                      <th className="table-th">Policy bundle</th>
                      <th className="table-th">Last heartbeat</th>
                      <th className="table-th">Health</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(scopedCreds.length > 0
                      ? scopedCreds
                      : scopedGateways.map((gw) => ({
                          id: gw.id,
                          edge_id: gw.id,
                          edge_name: gw.edge_name,
                          key_id: "static",
                          environment_id: gw.environment_id,
                          shadow_only: true,
                          expires_at: "",
                          created_at: "",
                          revoked_at: gw.status === "revoked" ? gw.last_heartbeat_at ?? "revoked" : null,
                        }))
                    ).map((cred) => {
                      const env = envs.find((e) => e.id === cred.environment_id);
                      const gw = scopedGateways.find((g) => g.id === cred.edge_id);
                      const assessment = assessEdgeConnection({
                        gateway: gw,
                        credential: cred.expires_at ? cred : undefined,
                        activePolicyVersion: env?.active_policy_version,
                      });
                      return (
                        <tr key={cred.id} className="table-row">
                          <td className="table-td font-mono font-medium text-ink">{cred.edge_name}</td>
                          <td className="table-td font-mono text-ink-secondary">
                            {env?.name ?? cred.environment_id.slice(0, 8)}
                          </td>
                          <td className="table-td text-ink-secondary">
                            {cred.shadow_only ? "Shadow-only" : "Write-capable"}
                          </td>
                          <td className="table-td font-mono text-ink-secondary">
                            {gw ? `v${gw.bundle_version}` : "—"}
                          </td>
                          <td className="table-td font-mono text-ink-muted tabular-nums">
                            {gw?.last_heartbeat_at ?? "Awaiting check-in"}
                          </td>
                          <td className="table-td">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${edgeBadgeClass(
                                assessment.tone
                              )}`}
                            >
                              {assessment.healthy ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <Clock className="w-3 h-3" />
                              )}
                              {assessment.label}
                            </span>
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
      ) : (
        <>
          {canManageAgentCreds ? (
            envs.length > 0 ? (
              <form onSubmit={(e) => void handleRegister(e)} className="console-card p-5 space-y-4">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">Register scoped agent identity</h2>
                  <p className="text-[12px] text-ink-muted mt-0.5">
                    One hashed bearer token per agent and environment
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-[12px]">
                  <div className="sm:col-span-2">
                    <label htmlFor="agent-client-id" className="block text-ink-secondary font-medium mb-1">
                      Agent client name
                    </label>
                    <input
                      id="agent-client-id"
                      type="text"
                      required
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      placeholder="agent-support-triage"
                      className="field-input font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="agent-env-select" className="block text-ink-secondary font-medium mb-1">
                      Target environment
                    </label>
                    <select
                      id="agent-env-select"
                      aria-label="Target environment"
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
                    <label htmlFor="agent-ttl-select" className="block text-ink-secondary font-medium mb-1">
                      Token expiry
                    </label>
                    <select
                      id="agent-ttl-select"
                      value={ttlDays}
                      onChange={(e) => setTtlDays(Number(e.target.value))}
                      className="field-select w-full"
                    >
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                    </select>
                  </div>
                </div>

                {selectedEnv && (
                  <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[12px] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-ink-secondary">
                      <Lock className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                      <span>
                        Scopes for <code className="text-ink">{selectedEnv.name}</code>:{" "}
                        <strong className="font-mono text-ink">
                          {selectedEnv.write_enabled ? "propose, read, apply" : "propose, read"}
                        </strong>
                        {!selectedEnv.write_enabled
                          ? " — shadow-only rejects write scopes server-side"
                          : " — fresh MFA approval required before execution"}
                      </span>
                    </div>
                    <button type="submit" disabled={submitting} className="btn-primary">
                      {submitting ? "Registering..." : "Register agent"}
                    </button>
                  </div>
                )}

                {issuedToken && (
                  <div
                    aria-label="One-time agent bearer token"
                    className="rounded-xl border border-status-ok-border bg-status-ok-bg p-4 space-y-2.5 text-[12px] text-status-ok"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold">
                        Bearer token for <code>{issuedToken.clientId}</code> (shown once — stored hashed)
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={verifyingAgent}
                          onClick={() => void runAgentVerify(issuedToken.token)}
                          className="btn-secondary"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {verifyingAgent ? "Verifying…" : "Verify sign-in"}
                        </button>
                        <button type="button" onClick={() => void handleCopyToken()} className="btn-secondary">
                          {tokenCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {tokenCopied ? "Copied token" : "Copy token"}
                        </button>
                        <button type="button" onClick={() => setIssuedToken(null)} className="btn-secondary">
                          Hide token
                        </button>
                      </div>
                    </div>
                    <p className="text-ink-secondary">
                      Environment: <code className="text-ink">{issuedToken.envName}</code> · Scopes:{" "}
                      <code className="text-ink">{issuedToken.scopes.join(", ")}</code> · Expires{" "}
                      <span className="font-mono text-ink">{issuedToken.expiresAt}</span>
                    </p>
                    <p className="text-ink-secondary">
                      Store as <code className="text-ink">HANDRAIL_TOKEN</code> in your secret manager. Never persisted in browser storage.
                    </p>
                    <code className="code-block block break-all">{issuedToken.token}</code>
                    {verifiedAgent && (
                      <div role="status" className="rounded-lg border border-status-ok-border bg-surface px-3 py-2 text-[12px] text-status-ok font-mono">
                        Agent sign-in verified: {verifiedAgent.client_id} · env={verifiedAgent.environment_name ?? verifiedAgent.environment_id} · scopes=[{verifiedAgent.scopes.join(", ")}]
                      </div>
                    )}
                    {verifyAgentErr && (
                      <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-[12px] text-status-danger">
                        {verifyAgentErr}
                      </div>
                    )}
                  </div>
                )}
              </form>
            ) : (
              <div className="console-card p-4 text-[12.5px] text-ink-secondary flex items-center justify-between gap-3">
                <span>Create an environment before registering an agent.</span>
                <button type="button" onClick={() => setSectionTab("edges")} className="btn-secondary">
                  Open Edge Gateways
                </button>
              </div>
            )
          ) : (
            <div className="rounded-xl border border-hairline bg-surface-subtle px-4 py-2.5 text-[12px] text-ink-secondary">
              Read-only view: registering or revoking agent tokens requires <code>developer</code>,{" "}
              <code>security_admin</code>, or <code>org_owner</code>.
            </div>
          )}

          {/* Registered Agents Table + Interactive Detail Panel */}
          <div className={`grid grid-cols-1 ${selectedAgent ? "xl:grid-cols-3" : ""} gap-4 items-start`}>
            <div className={selectedAgent ? "xl:col-span-2" : ""}>
              <DataTableCard
                title={`Registered Agent Identities (${scopedAgents.length})`}
                subtitle="Select an agent to inspect scopes, policy version, and recent proposals"
              >
                {!loading && scopedAgents.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      title="No registered agents yet"
                      description={
                        canManageAgentCreds
                          ? "Use the form above to register a scoped identity for your first AI agent."
                          : "Ask a developer, security administrator, or organization owner to register an agent."
                      }
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[12.5px]">
                      <thead className="table-head">
                        <tr>
                          <th className="table-th">Client ID</th>
                          <th className="table-th">Environment</th>
                          <th className="table-th">Key ID</th>
                          <th className="table-th">Scopes</th>
                          <th className="table-th">Expires</th>
                          <th className="table-th">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {scopedAgents.map((ag) => {
                          const env = envs.find((e) => e.id === ag.environment_id);
                          const expired = !ag.revoked_at && Date.parse(ag.expires_at) <= now;
                          const isSelected = selectedAgent?.id === ag.id;
                          return (
                            <tr
                              key={ag.id}
                              onClick={() => setSelectedAgentId(isSelected ? null : ag.id)}
                              className={`table-row cursor-pointer ${isSelected ? "bg-accent-soft" : ""}`}
                            >
                              <td className="table-td font-mono font-medium text-ink">{ag.client_id}</td>
                              <td className="table-td font-mono text-ink-secondary">
                                {ag.environment_name ?? env?.name ?? ag.environment_id.slice(0, 8)}
                              </td>
                              <td className="table-td font-mono text-ink-muted">{ag.key_id}</td>
                              <td className="table-td font-mono text-ink-secondary">{ag.scopes.join(", ")}</td>
                              <td className="table-td tabular-nums text-ink-muted">{ag.expires_at}</td>
                              <td className="table-td" onClick={(e) => e.stopPropagation()}>
                                {ag.revoked_at ? (
                                  <span className="rounded-md border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-[11px] font-medium text-status-danger">
                                    Revoked
                                  </span>
                                ) : expired ? (
                                  <span className="rounded-md border border-status-warn-border bg-status-warn-bg px-2 py-0.5 text-[11px] font-medium text-status-warn">
                                    Expired
                                  </span>
                                ) : canManageAgentCreds ? (
                                  <div className="flex items-center gap-2">
                                    <span className="rounded-md border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-[11px] font-medium text-status-ok">
                                      Active
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setRevokeId(ag.id)}
                                      className="rounded-md border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-[11px] font-medium text-status-danger hover:opacity-90 transition-opacity"
                                    >
                                      Revoke
                                    </button>
                                  </div>
                                ) : (
                                  <span className="rounded-md border border-status-ok-border bg-status-ok-bg px-2 py-0.5 text-[11px] font-medium text-status-ok">
                                    Active
                                  </span>
                                )}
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

            {selectedAgent && (
              <aside className="console-card p-5 space-y-3.5 text-[12px]">
                <div className="flex items-start justify-between gap-2 border-b border-hairline pb-3">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-[13px] text-ink truncate">
                      {selectedAgent.client_id}
                    </div>
                    <div className="text-ink-muted font-mono text-[11px] mt-0.5">{selectedAgent.key_id}</div>
                  </div>
                  <button
                    type="button"
                    aria-label="Close agent detail"
                    onClick={() => setSelectedAgentId(null)}
                    className="btn-icon h-7 w-7"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <dl className="grid grid-cols-2 gap-3">
                  <div>
                    <dt className="text-ink-muted">Environment</dt>
                    <dd className="font-mono text-ink mt-0.5">
                      {selectedAgent.environment_name ??
                        envs.find((e) => e.id === selectedAgent.environment_id)?.name ??
                        selectedAgent.environment_id.slice(0, 8)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">Policy version</dt>
                    <dd className="font-mono text-ink mt-0.5">
                      v{envs.find((e) => e.id === selectedAgent.environment_id)?.active_policy_version ?? "—"}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-ink-muted">Allowed scopes</dt>
                    <dd className="flex flex-wrap gap-1.5 mt-1">
                      {selectedAgent.scopes.map((scope) => (
                        <span
                          key={scope}
                          className="rounded-md border border-hairline bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-ink-secondary"
                        >
                          {scope}
                        </span>
                      ))}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-ink-muted">Token expiry</dt>
                    <dd className="font-mono text-ink-secondary tabular-nums mt-0.5">{selectedAgent.expires_at}</dd>
                  </div>
                </dl>

                <div className="border-t border-hairline pt-3 space-y-2">
                  <div className="font-medium text-ink">
                    Recent proposals ({selectedAgentProposals.length})
                  </div>
                  {selectedAgentProposals.length === 0 ? (
                    <p className="text-ink-muted">No proposals recorded for this agent yet.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {selectedAgentProposals.map((p) => (
                        <li
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1.5"
                        >
                          <Link
                            to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                            className="font-mono text-accent-ink hover:underline truncate"
                          >
                            {p.action_name}
                          </Link>
                          <span className="text-[11px] font-medium text-ink-muted shrink-0">{p.status}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </aside>
            )}
          </div>

          {/* Connect an Agent — Required Headers, MCP Server, TypeScript/Python SDK & HTTP */}
          {selectedEnv && (
            <section aria-label="Connect an agent" className="console-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[14px] font-semibold text-ink">
                  Connect an agent ({selectedEnv.name})
                </h2>

                <div
                  role="tablist"
                  aria-label="SDK quickstart language"
                  className="inline-flex rounded-lg border border-hairline bg-surface-subtle p-0.5 shrink-0"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "typescript"}
                    onClick={() => setSdkTab("typescript")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                      sdkTab === "typescript" ? "bg-surface text-ink border border-hairline" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    TypeScript SDK
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "mcp"}
                    onClick={() => setSdkTab("mcp")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                      sdkTab === "mcp" ? "bg-surface text-ink border border-hairline" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    MCP Server
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "python"}
                    onClick={() => setSdkTab("python")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                      sdkTab === "python" ? "bg-surface text-ink border border-hairline" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    Python SDK
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "curl"}
                    onClick={() => setSdkTab("curl")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium transition-colors ${
                      sdkTab === "curl" ? "bg-surface text-ink border border-hairline" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    HTTP (curl)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 rounded-lg border border-hairline bg-surface-subtle p-3 font-mono text-[11.5px]">
                <div>
                  <span className="text-ink-muted block font-sans text-[10.5px]">Endpoint</span>
                  <span className="text-ink">POST /v1/change-proposals</span>
                </div>
                <div>
                  <span className="text-ink-muted block font-sans text-[10.5px]">Authorization</span>
                  <span className="text-ink">Bearer &lt;HANDRAIL_TOKEN&gt;</span>
                </div>
                <div>
                  <span className="text-ink-muted block font-sans text-[10.5px]">Idempotency-Key</span>
                  <span className="text-ink">unique-per-proposal</span>
                </div>
                <div>
                  <span className="text-ink-muted block font-sans text-[10.5px]">Content-Type</span>
                  <span className="text-ink">application/json</span>
                </div>
              </div>

              {sdkTab === "typescript" && (
                <div className="space-y-2">
                  <div className="text-[12px] text-ink-secondary">
                    <code className="text-ink">@handrail/sdk</code>
                  </div>
                  <CopyExample label="TypeScript example" value={tsSnippet} />
                </div>
              )}

              {sdkTab === "mcp" && (
                <div className="space-y-3">
                  <div className="text-[12px] text-ink-secondary">
                    Stdio MCP server (<code className="text-ink">@handrail/mcp-server</code>) — run locally with your agent client
                  </div>
                  <CopyExample label="Verify MCP sign-in" value={mcpVerifySnippet} />
                  <CopyExample label="MCP config" value={mcpSnippet} />
                </div>
              )}

              {sdkTab === "python" && (
                <div className="space-y-2">
                  <div className="text-[12px] text-ink-secondary">
                    <code className="text-ink">python -m pip install ./packages/sdk-python</code>
                  </div>
                  <CopyExample label="Python example" value={pySnippet} />
                </div>
              )}

              {sdkTab === "curl" && (
                <div className="space-y-2">
                  <CopyExample label="HTTP curl example" value={curlSnippet} />
                </div>
              )}
              <div className="border-t border-hairline pt-4 space-y-2">
                <div className="text-[12px] font-medium text-ink">Verify an agent token (live GET /v1/agents/whoami)</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="password"
                    aria-label="Agent bearer token to verify"
                    value={verifyTokenInput}
                    onChange={(e) => {
                      setVerifyTokenInput(e.target.value);
                      setVerifiedAgent(null);
                      setVerifyAgentErr(null);
                    }}
                    placeholder="hr_ag_..."
                    className="field-input font-mono flex-1 min-w-[220px]"
                  />
                  <button
                    type="button"
                    disabled={verifyingAgent || !verifyTokenInput.trim()}
                    onClick={() => void runAgentVerify(verifyTokenInput)}
                    className="btn-secondary"
                  >
                    {verifyingAgent ? "Verifying…" : "Test sign-in"}
                  </button>
                </div>
                {verifiedAgent && !issuedToken && (
                  <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3 py-2 text-[12px] text-status-ok font-mono">
                    Agent sign-in verified: {verifiedAgent.client_id} · env={verifiedAgent.environment_name ?? verifiedAgent.environment_id} · scopes=[{verifiedAgent.scopes.join(", ")}]
                  </div>
                )}
                {verifyAgentErr && !issuedToken && (
                  <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-[12px] text-status-danger">
                    {verifyAgentErr}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Sub-Agent Delegations */}
          {delegations.length > 0 && (
            <DataTableCard
              title={`Attenuated Sub-Agent Delegations (${delegations.length})`}
              subtitle="Bounded descendant credentials with enforced depth and call budgets"
            >
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px]">
                  <thead className="table-head">
                    <tr>
                      <th className="table-th">Delegate</th>
                      <th className="table-th">Depth</th>
                      <th className="table-th">Scopes</th>
                      <th className="table-th">Call budget</th>
                      <th className="table-th">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {delegations.map((d) => (
                      <tr key={d.id} className="table-row">
                        <td className="table-td font-mono text-ink">{d.delegate_name}</td>
                        <td className="table-td tabular-nums text-ink-secondary">
                          {d.depth} / {d.max_depth}
                        </td>
                        <td className="table-td font-mono text-ink-secondary">{d.scopes.join(", ")}</td>
                        <td className="table-td tabular-nums text-ink-secondary">
                          {d.used_calls} / {d.max_calls}
                        </td>
                        <td className="table-td">
                          {d.revoked_at ? (
                            <span className="text-status-danger font-medium">Revoked</span>
                          ) : isAdmin ? (
                            <button
                              type="button"
                              onClick={() => setRevokeDelId(d.id)}
                              className="rounded-md border border-status-danger-border bg-status-danger-bg px-2 py-0.5 text-[11px] font-medium text-status-danger hover:opacity-90"
                            >
                              Cascade revoke
                            </button>
                          ) : (
                            <span className="text-status-ok font-medium">Active</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </DataTableCard>
          )}
        </>
      )}

      <ConfirmationDialog
        open={revokeId !== null}
        title="Revoke Agent Token"
        description="Immediately rejects all future requests using this agent bearer token and cascades revocation to any child delegations."
        confirmLabel="Revoke Immediately"
        requireReason={false}
        danger
        busy={busy}
        error={err}
        onCancel={() => setRevokeId(null)}
        onConfirm={async () => {
          if (!revokeId) return;
          setBusy(true);
          try {
            await consoleApi.revokeAgent(revokeId);
            setRevokeId(null);
            setMsg("Agent token revoked.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Revoke failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={revokeDelId !== null}
        title="Cascade Revoke Sub-Agent Delegation"
        description="Immediately revokes this delegated token and all descendant delegations."
        confirmLabel="Cascade Revoke"
        requireReason={false}
        danger
        busy={busy}
        error={err}
        onCancel={() => setRevokeDelId(null)}
        onConfirm={async () => {
          if (!revokeDelId) return;
          setBusy(true);
          try {
            await consoleApi.revokeDelegation(revokeDelId);
            setRevokeDelId(null);
            setMsg("Delegation and descendants revoked.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Delegation revocation failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
