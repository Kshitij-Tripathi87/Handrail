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
import { buildCurlQuickstart, buildPythonQuickstart, buildTypeScriptQuickstart } from "../lib/sdkSnippets";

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

export function AgentsPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");

  const [sectionTab, setSectionTab] = useState<"agents" | "edges">("agents");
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
  const [sdkTab, setSdkTab] = useState<"typescript" | "python" | "curl">("typescript");
  const [tokenCopied, setTokenCopied] = useState(false);

  const [issuedToken, setIssuedToken] = useState<{
    token: string;
    clientId: string;
    envName: string;
    expiresAt: string;
    scopes: string[];
  } | null>(null);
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
        <PageHeader title="Agents & Edge" subtitle="Scoped AI agent credentials, SDK onboarding, and outbound Edge runtimes." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const canManageAgentCreds = canManageAgents(session);
  const selectedEnv = envs.find((e) => e.id === envId) ?? envs[0];
  const origin =
    typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://handrail.example";
  const quickstartCtx = {
    baseUrl: origin,
    environmentName: selectedEnv?.name ?? "pilot-shadow",
    mode: "shadow" as const,
  };
  const tsSnippet = buildTypeScriptQuickstart(quickstartCtx);
  const pySnippet = buildPythonQuickstart(quickstartCtx);
  const curlSnippet = buildCurlQuickstart(quickstartCtx);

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
    <div className="space-y-5">
      <PageHeader
        title="Agents & Edge"
        subtitle="Register distinct least-privilege identities per agent and inspect outbound-only customer Edge runtimes. Agents can propose and read; they can never approve or access target database credentials."
        actions={
          <>
            <Link
              to="/systems"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
            >
              <Radio className="w-3.5 h-3.5 text-[#1d4ed8]" />
              Enroll Edge
            </Link>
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
          label="Active agents"
          value={loading ? "—" : activeAgentsCount}
          sublabel={`${scopedAgents.length} registered`}
          icon={<Bot className="w-4 h-4" />}
          iconBg="bg-[#eff4ff] text-[#1d4ed8]"
          active={sectionTab === "agents"}
          onClick={() => setSectionTab("agents")}
        />
        <StatCell
          label="Expiring within 7d"
          value={loading ? "—" : expiringSoonCount}
          sublabel={expiringSoonCount > 0 ? "rotate credentials" : "no urgent rotations"}
          icon={<Clock className="w-4 h-4" />}
          iconBg={expiringSoonCount > 0 ? "bg-[#fffaeb] text-[#b54708]" : "bg-[#f2f4f7] text-[#475467]"}
          valueTone={expiringSoonCount > 0 ? "text-[#b54708]" : "text-[#101828]"}
        />
        <StatCell
          label="Healthy Edge runtimes"
          value={loading ? "—" : healthyEdgesCount}
          sublabel={`${scopedCreds.filter((c) => !c.revoked_at).length} active credentials`}
          icon={<Radio className="w-4 h-4" />}
          iconBg={healthyEdgesCount > 0 ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#f2f4f7] text-[#475467]"}
          active={sectionTab === "edges"}
          onClick={() => setSectionTab("edges")}
        />
        <StatCell
          label="Sub-agent delegations"
          value={loading ? "—" : activeDelegationsCount}
          sublabel="attenuated tokens"
          icon={<KeyRound className="w-4 h-4" />}
          iconBg="bg-[#f2f4f7] text-[#475467]"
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
        <Link to="/integrations" className="text-[12px] font-medium text-[#1d4ed8] hover:underline">
          Open Integrations registry
        </Link>
      </div>

      {loading && (
        <p role="status" className="text-[12px] text-[#667085]">
          Loading agent identities and Edge runtimes...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
          {msg}
        </div>
      )}
      {err && (
        <ErrorState
          title="Unable to load infrastructure data."
          message={err}
          onRetry={() => {
            setErr(null);
            void load();
          }}
        />
      )}

      {sectionTab === "edges" ? (
        <DataTableCard
          title="Outbound-Only Edge Gateways"
          subtitle="Customer-hosted runtimes connect outbound over HTTPS. Target database credentials never leave Edge."
          toolbar={
            <Link
              to="/systems"
              className="rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af]"
            >
              Manage enrollments in Systems
            </Link>
          }
        >
          {scopedGateways.length === 0 && scopedCreds.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="No Edge Gateways enrolled"
                description="Enroll an outbound-only Edge Gateway in Systems & Environments to observe shadow previews and verify readbacks."
                action={
                  <Link
                    to="/systems"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af]"
                  >
                    Go to Systems &amp; Environments
                  </Link>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12px]">
                <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Edge Gateway</th>
                    <th className="px-4 py-2.5 font-medium">Environment</th>
                    <th className="px-4 py-2.5 font-medium">Boundary</th>
                    <th className="px-4 py-2.5 font-medium">Policy bundle</th>
                    <th className="px-4 py-2.5 font-medium">Last heartbeat</th>
                    <th className="px-4 py-2.5 font-medium">Health</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eaecf0]">
                  {(scopedCreds.length > 0 ? scopedCreds : scopedGateways.map((gw) => ({
                    id: gw.id,
                    edge_id: gw.id,
                    edge_name: gw.edge_name,
                    key_id: "static",
                    environment_id: gw.environment_id,
                    shadow_only: true,
                    expires_at: "",
                    created_at: "",
                    revoked_at: gw.status === "revoked" ? gw.last_heartbeat_at ?? "revoked" : null,
                  }))).map((cred) => {
                    const env = envs.find((e) => e.id === cred.environment_id);
                    const gw = scopedGateways.find((g) => g.id === cred.edge_id);
                    const assessment = assessEdgeConnection({
                      gateway: gw,
                      credential: cred.expires_at ? cred : undefined,
                      activePolicyVersion: env?.active_policy_version,
                    });
                    return (
                      <tr key={cred.id} className="hover:bg-[#f9fafb]">
                        <td className="px-4 py-3 font-mono font-medium text-[#101828]">{cred.edge_name}</td>
                        <td className="px-4 py-3 font-mono text-[#475467]">
                          {env?.name ?? cred.environment_id.slice(0, 8)}
                        </td>
                        <td className="px-4 py-3 text-[#475467]">
                          {cred.shadow_only ? "Shadow-only (G7 locked)" : "Write-capable"}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#475467]">
                          {gw ? `v${gw.bundle_version}` : "—"}
                        </td>
                        <td className="px-4 py-3 font-mono text-[#667085] tabular-nums">
                          {gw?.last_heartbeat_at ?? "Awaiting check-in"}
                        </td>
                        <td className="px-4 py-3">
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
      ) : (
        <>
          {/* Register Scoped Agent Identity */}
          {canManageAgentCreds ? (
            envs.length > 0 ? (
              <form
                onSubmit={(e) => void handleRegister(e)}
                className="console-card p-4 space-y-3.5"
              >
                <div>
                  <h2 className="text-[14px] font-semibold text-[#101828]">Register scoped agent identity</h2>
                  <p className="text-[12px] text-[#667085] mt-0.5">
                    Assign one token per agent and environment. Rotate by registering a replacement key and revoking the
                    previous credential.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-[12px]">
                  <div className="sm:col-span-2">
                    <label htmlFor="agent-client-id" className="block text-[#344054] font-medium mb-1">
                      Agent client name
                    </label>
                    <input
                      id="agent-client-id"
                      type="text"
                      required
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      placeholder="agent-support-triage"
                      className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 font-mono text-[#101828] focus:border-[#1d4ed8] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="agent-env-select" className="block text-[#344054] font-medium mb-1">
                      Target environment
                    </label>
                    <select
                      id="agent-env-select"
                      aria-label="Target environment"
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
                    <label htmlFor="agent-ttl-select" className="block text-[#344054] font-medium mb-1">
                      Token expiry
                    </label>
                    <select
                      id="agent-ttl-select"
                      value={ttlDays}
                      onChange={(e) => setTtlDays(Number(e.target.value))}
                      className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
                    >
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                    </select>
                  </div>
                </div>

                {selectedEnv && (
                  <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-3 py-2 text-[12px] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[#475467]">
                      <Lock className="w-3.5 h-3.5 text-[#1d4ed8] shrink-0" />
                      <span>
                        Effective scopes for <code className="text-[#101828]">{selectedEnv.name}</code>:{" "}
                        <strong className="font-mono text-[#101828]">
                          {selectedEnv.write_enabled ? "propose, read, apply" : "propose, read"}
                        </strong>
                        {!selectedEnv.write_enabled
                          ? " — shadow-only boundary rejects apply/write scopes server-side."
                          : " — human approval with fresh MFA is still required before execution."}
                      </span>
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="rounded-lg bg-[#1d4ed8] px-3.5 py-1.5 font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
                    >
                      {submitting ? "Registering..." : "Register agent"}
                    </button>
                  </div>
                )}

                {issuedToken && (
                  <div
                    aria-label="One-time agent bearer token"
                    className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] p-3.5 space-y-2 text-[12px] text-[#054f31]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold">
                        Bearer token for <code>{issuedToken.clientId}</code> (shown once — stored hashed):
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyToken()}
                          className="inline-flex items-center gap-1 rounded-md border border-[#abefc6] bg-white px-2.5 py-1 text-[12px] font-medium text-[#067647] hover:bg-[#ecfdf3]"
                        >
                          {tokenCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {tokenCopied ? "Copied token" : "Copy token"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setIssuedToken(null)}
                          className="rounded-md border border-[#abefc6] bg-white px-2.5 py-1 text-[12px] font-medium text-[#067647] hover:bg-[#ecfdf3]"
                        >
                          Hide token
                        </button>
                      </div>
                    </div>
                    <p>
                      Environment: <code>{issuedToken.envName}</code> · Scopes:{" "}
                      <code>{issuedToken.scopes.join(", ")}</code> · Expires{" "}
                      <span className="font-mono">{issuedToken.expiresAt}</span>.
                    </p>
                    <p>
                      Save this value as <code>HANDRAIL_TOKEN</code> in your agent&apos;s secret manager. Handrail never
                      stores or displays it again, and it is never persisted in browser storage.
                    </p>
                    <code className="block break-all rounded-lg bg-[#0f172a] p-2.5 text-[11px] text-slate-100">
                      {issuedToken.token}
                    </code>
                  </div>
                )}
              </form>
            ) : (
              <div className="console-card p-4 text-[12px] text-[#475467]">
                Create a shadow-only environment in{" "}
                <Link to="/systems" className="text-[#1d4ed8] underline font-medium">
                  Systems
                </Link>{" "}
                before registering an agent.
              </div>
            )
          ) : (
            <div className="rounded-xl border border-[#e4e7ec] bg-[#f9fafb] px-3.5 py-2.5 text-[12px] text-[#475467]">
              Read-only view: registering or revoking agent tokens requires <code>security_admin</code> or{" "}
              <code>org_owner</code>.
            </div>
          )}

          {/* Registered Agents Table + Interactive Detail Panel */}
          <div className={`grid grid-cols-1 ${selectedAgent ? "xl:grid-cols-3" : ""} gap-4 items-start`}>
            <div className={selectedAgent ? "xl:col-span-2" : ""}>
              <DataTableCard
                title={`Registered Agent Identities (${scopedAgents.length})`}
                subtitle="Click an agent to inspect scopes, environment policy version, and recent proposals. Secrets are hashed at rest."
              >
                {!loading && scopedAgents.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      title="No registered agents yet"
                      description={
                        canManageAgentCreds
                          ? "Use the registration form above to create a scoped identity for your first AI agent."
                          : "Ask a developer, security administrator, or organization owner to register an agent."
                      }
                    />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[12px]">
                      <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Client ID</th>
                          <th className="px-4 py-2.5 font-medium">Environment</th>
                          <th className="px-4 py-2.5 font-medium">Key ID</th>
                          <th className="px-4 py-2.5 font-medium">Scopes</th>
                          <th className="px-4 py-2.5 font-medium">Expires</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#eaecf0]">
                        {scopedAgents.map((ag) => {
                          const env = envs.find((e) => e.id === ag.environment_id);
                          const expired = !ag.revoked_at && Date.parse(ag.expires_at) <= now;
                          const isSelected = selectedAgent?.id === ag.id;
                          return (
                            <tr
                              key={ag.id}
                              onClick={() => setSelectedAgentId(isSelected ? null : ag.id)}
                              className={`cursor-pointer transition-colors ${
                                isSelected ? "bg-[#eff4ff]/70" : "hover:bg-[#f9fafb]"
                              }`}
                            >
                              <td className="px-4 py-3 font-mono font-medium text-[#101828]">{ag.client_id}</td>
                              <td className="px-4 py-3 font-mono text-[#475467]">
                                {ag.environment_name ?? env?.name ?? ag.environment_id.slice(0, 8)}
                              </td>
                              <td className="px-4 py-3 font-mono text-[#667085]">{ag.key_id}</td>
                              <td className="px-4 py-3 font-mono text-[#344054]">{ag.scopes.join(", ")}</td>
                              <td className="px-4 py-3 tabular-nums text-[#475467]">{ag.expires_at}</td>
                              <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                                {ag.revoked_at ? (
                                  <span className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-2 py-0.5 text-[11px] font-medium text-[#b42318]">
                                    Revoked
                                  </span>
                                ) : expired ? (
                                  <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-0.5 text-[11px] font-medium text-[#b54708]">
                                    Expired
                                  </span>
                                ) : canManageAgentCreds ? (
                                  <div className="flex items-center gap-2">
                                    <span className="rounded-md border border-[#abefc6] bg-[#ecfdf3] px-2 py-0.5 text-[11px] font-medium text-[#067647]">
                                      Active
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setRevokeId(ag.id)}
                                      className="rounded-md border border-[#fecdca] bg-white px-2 py-0.5 text-[11px] font-medium text-[#b42318] hover:bg-[#fef3f2]"
                                    >
                                      Revoke
                                    </button>
                                  </div>
                                ) : (
                                  <span className="rounded-md border border-[#abefc6] bg-[#ecfdf3] px-2 py-0.5 text-[11px] font-medium text-[#067647]">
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
              <aside className="console-card p-4 space-y-3 text-[12px]">
                <div className="flex items-start justify-between gap-2 border-b border-[#eaecf0] pb-2.5">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-[13px] text-[#101828] truncate">
                      {selectedAgent.client_id}
                    </div>
                    <div className="text-[#667085] font-mono text-[11px] mt-0.5">{selectedAgent.key_id}</div>
                  </div>
                  <button
                    type="button"
                    aria-label="Close agent detail"
                    onClick={() => setSelectedAgentId(null)}
                    className="rounded-md p-1 text-[#667085] hover:bg-[#f2f4f7]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <dl className="grid grid-cols-2 gap-2.5">
                  <div>
                    <dt className="text-[#667085]">Environment</dt>
                    <dd className="font-mono text-[#101828] mt-0.5">
                      {selectedAgent.environment_name ??
                        envs.find((e) => e.id === selectedAgent.environment_id)?.name ??
                        selectedAgent.environment_id.slice(0, 8)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#667085]">Policy version</dt>
                    <dd className="font-mono text-[#101828] mt-0.5">
                      v{envs.find((e) => e.id === selectedAgent.environment_id)?.active_policy_version ?? "—"}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[#667085]">Allowed scopes</dt>
                    <dd className="flex flex-wrap gap-1.5 mt-1">
                      {selectedAgent.scopes.map((scope) => (
                        <span
                          key={scope}
                          className="rounded-md border border-[#d0d5dd] bg-[#f9fafb] px-2 py-0.5 font-mono text-[11px] text-[#344054]"
                        >
                          {scope}
                        </span>
                      ))}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[#667085]">Token expiry</dt>
                    <dd className="font-mono text-[#344054] tabular-nums mt-0.5">{selectedAgent.expires_at}</dd>
                  </div>
                </dl>

                <div className="border-t border-[#eaecf0] pt-3 space-y-2">
                  <div className="font-medium text-[#101828]">
                    Recent proposals ({selectedAgentProposals.length})
                  </div>
                  {selectedAgentProposals.length === 0 ? (
                    <p className="text-[#667085]">No proposals recorded for this agent yet.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {selectedAgentProposals.map((p) => (
                        <li
                          key={p.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-2.5 py-1.5"
                        >
                          <Link
                            to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                            className="font-mono text-[#1d4ed8] hover:underline truncate"
                          >
                            {p.action_name}
                          </Link>
                          <span className="text-[11px] font-medium text-[#475467] shrink-0">{p.status}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </aside>
            )}
          </div>

          {/* Developer Quickstart — Canonical TypeScript, Python & HTTP Examples */}
          {selectedEnv && (
            <section
              aria-label="Send your first shadow proposal"
              className="console-card p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-[14px] font-semibold text-[#101828]">
                    Send your first shadow proposal ({selectedEnv.name})
                  </h2>
                  <p className="text-[12px] text-[#475467] mt-0.5 max-w-3xl">
                    Connect your existing agent via the canonical action <code>customer.set_support_tier@1</code>. Store the
                    bearer token in <code>HANDRAIL_TOKEN</code> and set <code>HANDRAIL_CUSTOMER_ID</code> to an approved
                    test record. Re-sending with the same <code>Idempotency-Key</code> returns the same proposal ID; changing
                    arguments with the same key returns <code>409 IDEMPOTENCY_CONFLICT</code>.
                  </p>
                </div>

                <div
                  role="tablist"
                  aria-label="SDK quickstart language"
                  className="inline-flex rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-0.5 shrink-0"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "typescript"}
                    onClick={() => setSdkTab("typescript")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium ${
                      sdkTab === "typescript" ? "bg-white text-[#1d4ed8] shadow-sm" : "text-[#475467] hover:text-[#101828]"
                    }`}
                  >
                    TypeScript SDK
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "python"}
                    onClick={() => setSdkTab("python")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium ${
                      sdkTab === "python" ? "bg-white text-[#1d4ed8] shadow-sm" : "text-[#475467] hover:text-[#101828]"
                    }`}
                  >
                    Python SDK
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sdkTab === "curl"}
                    onClick={() => setSdkTab("curl")}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium ${
                      sdkTab === "curl" ? "bg-white text-[#1d4ed8] shadow-sm" : "text-[#475467] hover:text-[#101828]"
                    }`}
                  >
                    HTTP (curl)
                  </button>
                </div>
              </div>

              {sdkTab === "typescript" && (
                <div className="space-y-2">
                  <div className="text-[12px] text-[#475467]">
                    Package: <code>@handrail/sdk</code> (workspace package <code>packages/sdk</code>). Uses{" "}
                    <code>HandrailClient</code>, <code>listAllowedActions</code>, <code>proposeChange</code>, and{" "}
                    <code>getChangeStatus</code>.
                  </div>
                  <CopyExample label="TypeScript example" value={tsSnippet} />
                </div>
              )}

              {sdkTab === "python" && (
                <div className="space-y-2">
                  <div className="text-[12px] text-[#475467]">
                    Install: <code>python -m pip install ./packages/sdk-python</code> (<code>handrail-sdk</code> v0.1.0,
                    Python 3.11+). Uses <code>HandrailClient</code> and Pydantic <code>CreateProposalRequest</code>.
                  </div>
                  <CopyExample label="Python example" value={pySnippet} />
                </div>
              )}

              {sdkTab === "curl" && (
                <div className="space-y-2">
                  <div className="text-[12px] text-[#475467]">
                    Raw HTTPS request against canonical OpenAPI v1 endpoint <code>POST /v1/change-proposals</code>. Never
                    paste live tokens directly into shell history.
                  </div>
                  <CopyExample label="HTTP curl example" value={curlSnippet} />
                </div>
              )}

              <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-3 py-2 text-[12px] text-[#475467] flex flex-wrap items-center justify-between gap-2">
                <span>
                  After running your agent, open{" "}
                  <Link to="/actions" className="text-[#1d4ed8] font-medium underline">
                    Proposals &amp; Executions
                  </Link>{" "}
                  or{" "}
                  <Link to="/" className="text-[#1d4ed8] font-medium underline">
                    Overview
                  </Link>{" "}
                  to inspect the policy decision, redacted diff, and evidence bundle.
                </span>
              </div>
            </section>
          )}

          {/* Sub-Agent Delegations */}
          {delegations.length > 0 && (
            <DataTableCard
              title={`Attenuated Sub-Agent Delegations (${delegations.length})`}
              subtitle="Bounded descendant credentials with enforced depth and call budgets."
            >
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Delegate</th>
                      <th className="px-4 py-2.5 font-medium">Depth</th>
                      <th className="px-4 py-2.5 font-medium">Scopes</th>
                      <th className="px-4 py-2.5 font-medium">Call budget</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eaecf0]">
                    {delegations.map((d) => (
                      <tr key={d.id}>
                        <td className="px-4 py-2.5 font-mono text-[#101828]">{d.delegate_name}</td>
                        <td className="px-4 py-2.5 tabular-nums text-[#475467]">
                          {d.depth} / {d.max_depth}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#475467]">{d.scopes.join(", ")}</td>
                        <td className="px-4 py-2.5 tabular-nums text-[#475467]">
                          {d.used_calls} / {d.max_calls}
                        </td>
                        <td className="px-4 py-2.5">
                          {d.revoked_at ? (
                            <span className="text-[#b42318] font-medium">Revoked</span>
                          ) : isAdmin ? (
                            <button
                              type="button"
                              onClick={() => setRevokeDelId(d.id)}
                              className="rounded-md border border-[#fecdca] bg-white px-2 py-0.5 text-[11px] font-medium text-[#b42318] hover:bg-[#fef3f2]"
                            >
                              Cascade revoke
                            </button>
                          ) : (
                            <span className="text-[#067647] font-medium">Active</span>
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
