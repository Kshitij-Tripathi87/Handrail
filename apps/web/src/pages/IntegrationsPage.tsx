import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bot, Database, KeyRound, Lock, Plug, RefreshCw, Server } from "lucide-react";
import {
  consoleApi,
  type AgentInfo,
  type AuthConfigInfo,
  type EdgeCredentialInfo,
  type EdgeGatewayInfo,
  type EnvironmentInfo,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { PageHeader } from "../components/ui/ConsolePrimitives";

export function IntegrationsPage({ session }: { session: SessionInfo | null }) {
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [gateways, setGateways] = useState<EdgeGatewayInfo[]>([]);
  const [creds, setCreds] = useState<EdgeCredentialInfo[]>([]);
  const [authConfig, setAuthConfig] = useState<AuthConfigInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [aRes, eRes, edgeRes, cfg] = await Promise.all([
        consoleApi.listAgents().catch(() => ({ agents: [] as AgentInfo[] })),
        consoleApi.listEnvironments().catch(() => ({ environments: [] as EnvironmentInfo[] })),
        consoleApi.listEdges().catch(() => ({ gateways: [] as EdgeGatewayInfo[], credentials: [] as EdgeCredentialInfo[] })),
        consoleApi.authConfig().catch(() => null),
      ]);
      setAgents(Array.isArray(aRes?.agents) ? aRes.agents : []);
      setEnvs(Array.isArray(eRes?.environments) ? eRes.environments : []);
      setGateways(Array.isArray(edgeRes?.gateways) ? edgeRes.gateways : []);
      setCreds(Array.isArray(edgeRes?.credentials) ? edgeRes.credentials : []);
      setAuthConfig(cfg);
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Integrations" subtitle="Agent frameworks, databases, identity, and target connectors." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const activeAgents = agents.filter((a) => !a.revoked_at).length;
  const activeEdges = creds.filter((c) => !c.revoked_at).length;

  const categories = [
    {
      id: "mcp-sdk",
      title: "Agent Frameworks & MCP",
      status: "Available in shadow beta",
      statusCls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]",
      icon: Bot,
      liveMetric: loading ? "Checking…" : `${activeAgents} active agent client(s)`,
      scope: "TypeScript SDK, Python SDK, REST API, and @handrail/mcp-server proposal submission.",
      actionTo: "/agents",
      actionLabel: "Manage Agents & SDKs",
    },
    {
      id: "databases",
      title: "Databases (PostgreSQL & MySQL)",
      status: "Read-only preview & verify",
      statusCls: "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]",
      icon: Database,
      liveMetric: loading ? "Checking…" : `${envs.length} environment(s) · ${gateways.length} gateway(s) / ${activeEdges} credential(s)`,
      scope: "Customer-side outbound-only Edge holds DB credentials with CA-verified TLS. Writes locked by Gate G7.",
      actionTo: "/systems",
      actionLabel: "Manage Systems & Edge",
    },
    {
      id: "oidc-sso",
      title: "Identity Providers & SSO",
      status: authConfig?.oidc_enabled ? "OIDC PKCE enabled" : "Local dev mode",
      statusCls: authConfig?.oidc_enabled
        ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
        : "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]",
      icon: KeyRound,
      liveMetric: authConfig?.organization_membership_roles_enabled
        ? "Server-resolved org membership roles"
        : "Read-only observer / single-tenant mode",
      scope: "OIDC Authorization Code + PKCE (S256) with JWKS verification. SAML and SCIM remain planned enterprise tiers.",
      actionTo: "/organization",
      actionLabel: "Team & Access",
    },
    {
      id: "cloud-k8s",
      title: "Cloud & Kubernetes",
      status: "Planned (Slice 4)",
      statusCls: "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]",
      icon: Server,
      liveMetric: "Helm deployment manifests available for Edge",
      scope: "Least-privilege read-only cluster/cloud inventory and health connectors will be validated in Slice 4.",
      actionTo: "/systems",
      actionLabel: "View Edge manifests",
    },
    {
      id: "saas",
      title: "Enterprise SaaS & Business Apps",
      status: "Design-partner scoped",
      statusCls: "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]",
      icon: Plug,
      liveMetric: "Not connected",
      scope: "Connector registry manifests and first design-partner SaaS connectors are scoped after core MCP/DB qualification.",
      actionTo: "/settings",
      actionLabel: "Review workspace settings",
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Integrations"
        subtitle="Controlled connectivity across AI agent frameworks, customer-side database Edges, and enterprise identity providers."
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

      <div className="rounded-xl border border-[#e4e7ec] bg-white px-4 py-3 text-[12.5px] text-[#475467] flex items-start gap-2.5">
        <Lock className="w-4 h-4 text-[#1d4ed8] shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <strong className="text-[#101828]">Shadow-only connector guarantee:</strong> All target integrations operate
          strictly in read, preview, and verification mode during the shadow beta. Target credentials stay inside your
          outbound-only Edge Gateway and never enter the hosted Control Plane.
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {categories.map((cat) => {
          const Icon = cat.icon;
          return (
            <article key={cat.id} className="console-card p-4 flex flex-col justify-between gap-3">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f2f4f7] text-[#344054]">
                      <Icon className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="text-[14px] font-semibold text-[#101828]">{cat.title}</h2>
                      <div className="text-[12px] text-[#667085]">{cat.liveMetric}</div>
                    </div>
                  </div>
                  <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium shrink-0 ${cat.statusCls}`}>
                    {cat.status}
                  </span>
                </div>
                <p className="text-[12.5px] text-[#475467] leading-relaxed">{cat.scope}</p>
              </div>
              <div className="pt-2 border-t border-[#f2f4f7] flex items-center justify-between text-[12px]">
                <span className="text-[#667085]">Mutation capability: Disabled (G7)</span>
                <Link to={cat.actionTo} className="font-medium text-[#1d4ed8] hover:underline">
                  {cat.actionLabel}
                </Link>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
