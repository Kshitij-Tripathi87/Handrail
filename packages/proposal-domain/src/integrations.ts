import {
  getIntegrationManifest,
  HandrailError,
  INTEGRATION_MANIFEST_CATALOG,
  type IntegrationHealthStatus,
  type IntegrationRecord,
} from "@handrail/contracts";
import type { ControlPlaneStore, TenantIntegrationRow } from "./store.js";

const EDGE_HEARTBEAT_STALE_MS = 5 * 60 * 1000;

/**
 * Patterns matching raw credentials, connection-string passwords, bearer tokens, or private keys.
 * Handrail Control Plane NEVER stores customer target secrets — only non-secret pointer references
 * resolved inside the customer-side Edge Gateway (e.g., `edge_secret://prod/pg-readonly`).
 */
const RAW_SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "credential-bearing connection URI", regex: /:\/\/[^/\s:@]+:[^/\s@]+@/i },
  {
    label: "inline password or secret assignment",
    regex: /\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]\s*\S+/i,
  },
  { label: "Handrail bearer token", regex: /\bhr_(ag|edg|inv|del)_[A-Za-z0-9._-]+/i },
  {
    label: "vendor API key or token",
    regex: /\b(sk_(live|test)_[A-Za-z0-9]+|ghp_[A-Za-z0-9]+|gho_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})/,
  },
  { label: "PEM private key block", regex: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/i },
  { label: "Bearer authorization header", regex: /\bBearer\s+[A-Za-z0-9._-]{12,}/i },
];

export function assertNonSecretIntegrationField(fieldName: string, value: string | null | undefined): void {
  if (!value) return;
  for (const rule of RAW_SECRET_PATTERNS) {
    if (rule.regex.test(value)) {
      throw new HandrailError(
        "INVALID_REQUEST",
        `${fieldName} appears to contain a raw secret (${rule.label}). Handrail Control Plane never stores target credentials; supply a non-secret Edge pointer such as 'edge_secret://env/pg-readonly' instead.`
      );
    }
  }
}

export function formatIntegrationRecord(
  row: TenantIntegrationRow,
  envNamesById: ReadonlyMap<string, string>
): IntegrationRecord {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    environment_id: row.environment_id,
    ...(envNamesById.has(row.environment_id) ? { environment_name: envNamesById.get(row.environment_id) } : {}),
    connector_id: row.connector_id,
    category: row.category,
    display_name: row.display_name,
    version: row.version,
    auth_type: row.auth_type,
    scopes: row.scopes,
    supported_operations: row.supported_operations,
    capabilities: {
      read: row.capabilities.read,
      preview: row.capabilities.preview,
      verify: row.capabilities.verify,
      mutate: false,
    },
    secret_ref: row.secret_ref,
    data_classification: row.data_classification,
    region_handling: row.region_handling,
    health_status: row.health_status,
    last_health_check_at: row.last_health_check_at,
    last_health_detail: row.last_health_detail,
    disconnected_at: row.disconnected_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function evaluateIntegrationHealth(params: {
  store: ControlPlaneStore;
  tenantId: string;
  integration: TenantIntegrationRow;
  nowMs: number;
}): Promise<{
  status: IntegrationHealthStatus;
  detail: string;
  manifest_version: string;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}> {
  const { store, tenantId, integration, nowMs } = params;
  const manifest = getIntegrationManifest(integration.connector_id);
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  if (integration.disconnected_at || integration.health_status === "disconnected") {
    checks.push({
      name: "lifecycle",
      ok: false,
      detail: "Integration is disconnected.",
    });
    return {
      status: "disconnected",
      detail: "Integration has been disconnected. Register a new connector manifest to reconnect.",
      manifest_version: manifest.version,
      checks,
    };
  }

  const env = await store.getEnvironmentById(tenantId, integration.environment_id);
  if (!env) {
    checks.push({ name: "environment", ok: false, detail: "Bound environment does not exist." });
    return {
      status: "error",
      detail: "Bound environment no longer exists in this organization.",
      manifest_version: manifest.version,
      checks,
    };
  }
  checks.push({
    name: "environment",
    ok: !env.kill_switch_state,
    detail: env.kill_switch_state
      ? `Kill switch active on '${env.name}'`
      : `Environment '${env.name}' active (${env.write_enabled ? "write_enabled" : "shadow_only"})`,
  });

  if (env.kill_switch_state) {
    return {
      status: "error",
      detail: `Environment '${env.name}' kill switch is active — connector operations are halted.`,
      manifest_version: manifest.version,
      checks,
    };
  }

  // Gate G7 shadow-only invariant check
  checks.push({
    name: "mutation_boundary",
    ok: integration.capabilities.mutate === false,
    detail: "Shadow-only beta boundary enforced (capabilities.mutate = false; Gate G7 disabled).",
  });

  if (
    integration.connector_id === "postgresql" ||
    integration.connector_id === "mysql" ||
    integration.connector_id === "kubernetes_readonly"
  ) {
    const [gateways, credentials, activePolicy] = await Promise.all([
      store.listEdgeGateways ? store.listEdgeGateways(tenantId) : Promise.resolve([]),
      store.listEdgeCredentials ? store.listEdgeCredentials(tenantId) : Promise.resolve([]),
      store.getActivePolicyVersion(tenantId, env.id),
    ]);

    const envEdges = gateways.filter((g) => g.environment_id === env.id);
    const envCreds = credentials.filter((c) => c.environment_id === env.id);
    const credByEdgeId = new Map(envCreds.map((c) => [c.edge_id, c]));

    if (envEdges.length === 0 && envCreds.length === 0) {
      checks.push({
        name: "edge_gateway",
        ok: false,
        detail: "No Edge Gateway enrolled or reporting for this environment.",
      });
      return {
        status: "degraded",
        detail:
          "No outbound Edge Gateway has checked in for this environment yet. Enroll and start Edge to verify target connectivity.",
        manifest_version: manifest.version,
        checks,
      };
    }

    const activeEdges = envEdges.filter((edge) => {
      if (edge.status === "revoked") return false;
      const cred = credByEdgeId.get(edge.id);
      if (cred) {
        if (cred.revoked_at !== null) return false;
        if (Date.parse(cred.expires_at) <= nowMs) return false;
      }
      return true;
    });

    if (activeEdges.length === 0) {
      const hasPendingCred = envCreds.some((c) => c.revoked_at === null && Date.parse(c.expires_at) > nowMs);
      if (hasPendingCred) {
        checks.push({
          name: "edge_gateway",
          ok: false,
          detail: "Edge credential is enrolled, awaiting first outbound Edge heartbeat.",
        });
        return {
          status: "degraded",
          detail:
            "Edge credential is enrolled, but no outbound Edge Gateway heartbeat has been received yet.",
          manifest_version: manifest.version,
          checks,
        };
      }
      checks.push({
        name: "edge_gateway",
        ok: false,
        detail: "All Edge credentials for this environment are revoked or expired.",
      });
      return {
        status: "error",
        detail:
          "All Edge credentials for this environment are revoked or expired. Enroll a fresh Edge credential.",
        manifest_version: manifest.version,
        checks,
      };
    }

    const freshEdges = activeEdges.filter(
      (e) => e.last_heartbeat_at !== null && nowMs - Date.parse(e.last_heartbeat_at) <= EDGE_HEARTBEAT_STALE_MS
    );
    if (freshEdges.length === 0) {
      checks.push({
        name: "edge_heartbeat",
        ok: false,
        detail: "Edge heartbeat is stale (> 5 minutes old).",
      });
      return {
        status: "degraded",
        detail:
          "Edge Gateway heartbeat is stale (> 5 minutes old). Verify the customer-side Edge process is running.",
        manifest_version: manifest.version,
        checks,
      };
    }
    checks.push({
      name: "edge_heartbeat",
      ok: true,
      detail: `${freshEdges.length} active Edge Gateway(s) reported heartbeat within 5 minutes.`,
    });

    const syncedEdge = activePolicy
      ? freshEdges.find((e) => e.bundle_version >= activePolicy.version)
      : freshEdges[0];
    if (!syncedEdge) {
      const maxReported = Math.max(...freshEdges.map((e) => e.bundle_version));
      checks.push({
        name: "policy_watermark",
        ok: false,
        detail: `Edge bundle v${maxReported} lags active policy v${activePolicy?.version ?? 0}.`,
      });
      return {
        status: "degraded",
        detail: `Edge Gateway is behind active policy v${activePolicy?.version ?? 0} (reported bundle v${maxReported}). Awaiting policy bundle sync.`,
        manifest_version: manifest.version,
        checks,
      };
    }

    const friendlyEdgeName = credByEdgeId.get(syncedEdge.id)?.edge_name || syncedEdge.edge_name;

    checks.push({
      name: "policy_watermark",
      ok: true,
      detail: `Edge '${friendlyEdgeName}' synced at policy v${syncedEdge.bundle_version}.`,
    });

    return {
      status: "healthy",
      detail: `Verified via active outbound Edge Gateway '${friendlyEdgeName}' (policy v${syncedEdge.bundle_version}, read/preview/verify only).`,
      manifest_version: manifest.version,
      checks,
    };
  }

  if (
    integration.connector_id === "mcp_server" ||
    integration.connector_id === "ts_sdk" ||
    integration.connector_id === "python_sdk"
  ) {
    const agents = await store.listAgents(tenantId);
    const envAgents = agents.filter((a) => a.environment_id === env.id);
    const activeAgents = envAgents.filter(
      (a) =>
        a.revoked_at === null &&
        Date.parse(a.expires_at) > nowMs &&
        (a.scopes.includes("propose") || a.scopes.includes("read"))
    );

    if (activeAgents.length > 0) {
      checks.push({
        name: "agent_credentials",
        ok: true,
        detail: `${activeAgents.length} active environment-scoped agent credential(s) found.`,
      });
      return {
        status: "healthy",
        detail: `Verified ${activeAgents.length} active environment-scoped agent credential(s) with shadow-only proposal scopes.`,
        manifest_version: manifest.version,
        checks,
      };
    }

    if (envAgents.length > 0) {
      checks.push({
        name: "agent_credentials",
        ok: false,
        detail: "All registered agent credentials for this environment are revoked or expired.",
      });
      return {
        status: "error",
        detail:
          "All registered agent credentials for this environment are revoked or expired. Register a fresh scoped agent key.",
        manifest_version: manifest.version,
        checks,
      };
    }

    checks.push({
      name: "agent_credentials",
      ok: false,
      detail: "No agent credentials registered in this environment yet.",
    });
    return {
      status: "degraded",
      detail:
        "No active agent credentials are registered in this environment yet. Register an agent in Agents & Edge to complete SDK/MCP setup.",
      manifest_version: manifest.version,
      checks,
    };
  }

  if (integration.connector_id === "oidc_sso") {
    const profile = store.getOrganizationProfile ? await store.getOrganizationProfile(tenantId) : null;
    const issuer = profile?.idp_issuer?.trim();
    if (issuer) {
      checks.push({
        name: "idp_issuer",
        ok: true,
        detail: `Organization OIDC IdP issuer '${issuer}' is configured.`,
      });
      return {
        status: "healthy",
        detail: `Verified organization OIDC IdP issuer '${issuer}' configured with PKCE S256.`,
        manifest_version: manifest.version,
        checks,
      };
    }
    checks.push({
      name: "idp_issuer",
      ok: false,
      detail: "No OIDC IdP issuer configured on organization profile.",
    });
    return {
      status: "degraded",
      detail:
        "No OIDC IdP issuer is configured on this organization profile yet. Configure IdP issuer in Team & Access or Settings.",
      manifest_version: manifest.version,
      checks,
    };
  }

  // saas_webhook_observer (partner_scoped)
  checks.push({
    name: "partner_enrollment",
    ok: false,
    detail: "Design-partner SaaS connector requires partner enrollment and outbound Edge validation.",
  });
  return {
    status: "degraded",
    detail:
      "Partner-scoped SaaS observer requires design-partner connector enrollment and outbound Edge validation before reporting healthy.",
    manifest_version: manifest.version,
    checks,
  };
}

export function listIntegrationCatalog() {
  return INTEGRATION_MANIFEST_CATALOG;
}
