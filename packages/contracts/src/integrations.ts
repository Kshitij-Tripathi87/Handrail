import { z } from "zod";

/**
 * Handrail Integration Manifest & Connector Registry Contracts (Slice 4).
 *
 * Shadow-only beta invariants:
 *  - `capabilities.mutate` is strictly `false` (target mutations remain locked behind Gate G7).
 *  - Control Plane NEVER stores customer target credentials; `secret_ref` holds a non-secret
 *    reference pointer resolved exclusively inside the customer-side Edge Gateway.
 *  - Saving an integration always starts in `unverified` state; `healthy` requires an
 *    authenticated capability & connectivity verification (`POST /v1/integrations/:id/test`).
 */

export const INTEGRATION_CATEGORIES = [
  "agent_framework_mcp",
  "database",
  "cloud_kubernetes",
  "identity_sso",
  "enterprise_saas",
] as const;
export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];

export const INTEGRATION_CONNECTOR_IDS = [
  "mcp_server",
  "ts_sdk",
  "python_sdk",
  "postgresql",
  "mysql",
  "kubernetes_readonly",
  "oidc_sso",
  "saas_webhook_observer",
] as const;
export type IntegrationConnectorId = (typeof INTEGRATION_CONNECTOR_IDS)[number];

export const INTEGRATION_AUTH_TYPES = [
  "edge_local_secret",
  "scoped_bearer_token",
  "oidc_pkce",
  "read_only_service_account",
] as const;
export type IntegrationAuthType = (typeof INTEGRATION_AUTH_TYPES)[number];

export const INTEGRATION_HEALTH_STATUSES = [
  "unverified",
  "healthy",
  "degraded",
  "error",
  "disconnected",
] as const;
export type IntegrationHealthStatus = (typeof INTEGRATION_HEALTH_STATUSES)[number];

export const INTEGRATION_DATA_CLASSIFICATIONS = [
  "public",
  "internal",
  "confidential",
  "restricted_pii_redacted",
] as const;
export type IntegrationDataClassification = (typeof INTEGRATION_DATA_CLASSIFICATIONS)[number];

export const IntegrationCapabilitiesSchema = z
  .object({
    read: z.boolean(),
    preview: z.boolean(),
    verify: z.boolean(),
    mutate: z.literal(false),
  })
  .strict();
export type IntegrationCapabilities = z.infer<typeof IntegrationCapabilitiesSchema>;

export const IntegrationManifestSchema = z
  .object({
    connector_id: z.enum(INTEGRATION_CONNECTOR_IDS),
    vendor_protocol: z.string().min(1),
    display_name: z.string().min(1),
    category: z.enum(INTEGRATION_CATEGORIES),
    version: z.string().min(1),
    api_compatibility: z.string().min(1),
    auth_type: z.enum(INTEGRATION_AUTH_TYPES),
    default_scopes: z.array(z.string().min(1)),
    supported_operations: z.array(z.string().min(1)),
    capabilities: IntegrationCapabilitiesSchema,
    health_check_method: z.string().min(1),
    revoke_disconnect_method: z.string().min(1),
    beta_stage: z.enum(["validated_beta", "partner_scoped"]),
    description: z.string().min(1),
  })
  .strict();
export type IntegrationManifest = z.infer<typeof IntegrationManifestSchema>;

export const CreateIntegrationRequestSchema = z
  .object({
    connector_id: z.enum(INTEGRATION_CONNECTOR_IDS),
    environment_id: z.string().uuid(),
    display_name: z.string().trim().min(2).max(120),
    scopes: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    secret_ref: z.string().trim().max(256).nullable().optional(),
    data_classification: z.enum(INTEGRATION_DATA_CLASSIFICATIONS).default("restricted_pii_redacted"),
    region_handling: z.string().trim().min(2).max(64).default("tenant_default"),
  })
  .strict();
export type CreateIntegrationRequest = z.infer<typeof CreateIntegrationRequestSchema>;

export const DisconnectIntegrationRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(500).default("Disconnected by administrator"),
  })
  .strict();
export type DisconnectIntegrationRequest = z.infer<typeof DisconnectIntegrationRequestSchema>;

export const IntegrationRecordSchema = z
  .object({
    id: z.string().uuid(),
    tenant_id: z.string().uuid(),
    environment_id: z.string().uuid(),
    environment_name: z.string().optional(),
    connector_id: z.enum(INTEGRATION_CONNECTOR_IDS),
    category: z.enum(INTEGRATION_CATEGORIES),
    display_name: z.string().min(1),
    version: z.string().min(1),
    auth_type: z.enum(INTEGRATION_AUTH_TYPES),
    scopes: z.array(z.string()),
    supported_operations: z.array(z.string()),
    capabilities: IntegrationCapabilitiesSchema,
    secret_ref: z.string().nullable(),
    data_classification: z.enum(INTEGRATION_DATA_CLASSIFICATIONS),
    region_handling: z.string().min(1),
    health_status: z.enum(INTEGRATION_HEALTH_STATUSES),
    last_health_check_at: z.string().datetime().nullable(),
    last_health_detail: z.string().nullable(),
    disconnected_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .strict();
export type IntegrationRecord = z.infer<typeof IntegrationRecordSchema>;

export const INTEGRATION_MANIFEST_CATALOG: readonly IntegrationManifest[] = [
  {
    connector_id: "mcp_server",
    vendor_protocol: "Model Context Protocol (MCP 2025-06)",
    display_name: "MCP Agent Bridge",
    category: "agent_framework_mcp",
    version: "1.0.0",
    api_compatibility: "handrail/v1",
    auth_type: "scoped_bearer_token",
    default_scopes: ["read", "propose"],
    supported_operations: ["customer.set_support_tier@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    health_check_method: "Verify active environment-scoped agent client registration and non-expired bearer key.",
    revoke_disconnect_method: "Disconnect manifest and revoke associated agent bearer credentials immediately.",
    beta_stage: "validated_beta",
    description:
      "Routes AI agent tool proposals through @handrail/mcp-server with deterministic policy checks and zero direct DB credentials.",
  },
  {
    connector_id: "ts_sdk",
    vendor_protocol: "Handrail TypeScript SDK (@handrail/sdk)",
    display_name: "TypeScript Agent SDK",
    category: "agent_framework_mcp",
    version: "0.1.0",
    api_compatibility: "handrail/v1",
    auth_type: "scoped_bearer_token",
    default_scopes: ["read", "propose"],
    supported_operations: ["customer.set_support_tier@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    health_check_method: "Verify active scoped agent identity bound to the selected environment.",
    revoke_disconnect_method: "Disconnect integration and revoke scoped agent token.",
    beta_stage: "validated_beta",
    description:
      "Typed Node.js/TypeScript client with idempotent proposal submission, status polling, and shadow-only enforcement.",
  },
  {
    connector_id: "python_sdk",
    vendor_protocol: "Handrail Python SDK (handrail-sdk)",
    display_name: "Python Agent SDK",
    category: "agent_framework_mcp",
    version: "0.1.0",
    api_compatibility: "handrail/v1",
    auth_type: "scoped_bearer_token",
    default_scopes: ["read", "propose"],
    supported_operations: ["customer.set_support_tier@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    health_check_method: "Verify active scoped agent identity bound to the selected environment.",
    revoke_disconnect_method: "Disconnect integration and revoke scoped agent token.",
    beta_stage: "validated_beta",
    description:
      "Sync and async Pydantic-validated Python client for LangGraph, CrewAI, AutoGen, and custom agent runtimes.",
  },
  {
    connector_id: "postgresql",
    vendor_protocol: "PostgreSQL 16 (TLS + CA-pinned via Customer Edge)",
    display_name: "PostgreSQL Read-Only Target",
    category: "database",
    version: "1.0.0",
    api_compatibility: "pg/16",
    auth_type: "edge_local_secret",
    default_scopes: ["target:read", "target:preview", "target:verify"],
    supported_operations: ["customer.set_support_tier@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    health_check_method:
      "Verify active outbound Edge Gateway heartbeat (<=5m), unrevoked Edge credential, and policy watermark parity.",
    revoke_disconnect_method: "Disconnect integration and revoke Edge credential; DB credentials never leave customer Edge.",
    beta_stage: "validated_beta",
    description:
      "Customer-side read-only PostgreSQL role with PII column suppression at SQL compile time and zero Control Plane DB credentials.",
  },
  {
    connector_id: "mysql",
    vendor_protocol: "MySQL 8.4 InnoDB (TLS via Customer Edge)",
    display_name: "MySQL 8.4 Read-Only Target",
    category: "database",
    version: "1.0.0",
    api_compatibility: "mysql/8.4",
    auth_type: "edge_local_secret",
    default_scopes: ["target:read", "target:preview", "target:verify"],
    supported_operations: ["customer.set_support_tier@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    health_check_method:
      "Verify active outbound Edge Gateway heartbeat (<=5m), unrevoked Edge credential, and policy watermark parity.",
    revoke_disconnect_method: "Disconnect integration and revoke Edge credential; DB credentials never leave customer Edge.",
    beta_stage: "validated_beta",
    description:
      "Adapter-contract qualified MySQL 8.4 connector running inside customer Edge with strict read-only preview & verification.",
  },
  {
    connector_id: "kubernetes_readonly",
    vendor_protocol: "Kubernetes API (Read-Only ServiceAccount via Edge)",
    display_name: "Kubernetes Read-Only Inventory",
    category: "cloud_kubernetes",
    version: "0.9.0-beta",
    api_compatibility: "k8s/1.30+",
    auth_type: "read_only_service_account",
    default_scopes: ["cluster:inventory:read", "workload:status:read"],
    supported_operations: ["cluster.inventory.read@1"],
    capabilities: { read: true, preview: true, verify: true, mutate: false },
    health_check_method:
      "Verify outbound Edge Gateway heartbeat and Helm runtime enrollment in the target environment.",
    revoke_disconnect_method: "Disconnect integration and revoke Edge credential or Kubernetes ServiceAccount token.",
    beta_stage: "validated_beta",
    description:
      "Least-privilege read-only cluster and workload inventory observed via Edge Helm deployment with zero mutation RBAC.",
  },
  {
    connector_id: "oidc_sso",
    vendor_protocol: "OpenID Connect (Authorization Code + PKCE S256 + JWKS)",
    display_name: "OIDC Identity Provider (SSO)",
    category: "identity_sso",
    version: "1.0.0",
    api_compatibility: "oidc/1.0",
    auth_type: "oidc_pkce",
    default_scopes: ["openid", "profile", "email"],
    supported_operations: ["identity.authenticate", "identity.mfa_stepup"],
    capabilities: { read: true, preview: false, verify: true, mutate: false },
    health_check_method: "Verify organization IdP issuer configuration and active federated session boundary.",
    revoke_disconnect_method: "Clear IdP issuer binding in Team & Access and revoke active federated sessions.",
    beta_stage: "validated_beta",
    description:
      "Federated human login with strict issuer/audience/nonce/expiry verification and fresh IdP MFA checks (SAML/SCIM enterprise tier planned).",
  },
  {
    connector_id: "saas_webhook_observer",
    vendor_protocol: "Design-Partner SaaS Connector (Shadow Observer)",
    display_name: "Enterprise SaaS Read Observer",
    category: "enterprise_saas",
    version: "0.1.0-preview",
    api_compatibility: "partner-scoped",
    auth_type: "edge_local_secret",
    default_scopes: ["saas:read"],
    supported_operations: [],
    capabilities: { read: true, preview: true, verify: false, mutate: false },
    health_check_method: "Requires design-partner connector enrollment and verified outbound Edge check-in.",
    revoke_disconnect_method: "Disconnect integration and revoke partner OAuth token at customer Edge.",
    beta_stage: "partner_scoped",
    description:
      "Partner-scoped read-only SaaS connector template (CRM/ticketing). Health verification activates only after partner enrollment.",
  },
];

export function getIntegrationManifest(connectorId: IntegrationConnectorId): IntegrationManifest {
  const found = INTEGRATION_MANIFEST_CATALOG.find((m) => m.connector_id === connectorId);
  if (!found) {
    throw new Error(`Unknown integration connector '${connectorId}'`);
  }
  return found;
}
