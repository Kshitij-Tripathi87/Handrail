-- Handrail Slice 4: Tenant-Scoped Integration Manifest & Connector Health Registry (SQLite STRICT).
-- Parity companion for db/migrations/013_integrations_registry.sql.

CREATE TABLE IF NOT EXISTS tenant_integrations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  environment_id TEXT NOT NULL REFERENCES environments(id),
  connector_id TEXT NOT NULL CHECK (connector_id IN (
    'mcp_server', 'ts_sdk', 'python_sdk', 'postgresql', 'mysql',
    'kubernetes_readonly', 'oidc_sso', 'saas_webhook_observer'
  )),
  category TEXT NOT NULL CHECK (category IN (
    'agent_framework_mcp', 'database', 'cloud_kubernetes', 'identity_sso', 'enterprise_saas'
  )),
  display_name TEXT NOT NULL CHECK (length(display_name) >= 2 AND length(display_name) <= 120),
  version TEXT NOT NULL,
  auth_type TEXT NOT NULL CHECK (auth_type IN (
    'edge_local_secret', 'scoped_bearer_token', 'oidc_pkce', 'read_only_service_account'
  )),
  scopes_json TEXT NOT NULL DEFAULT '[]',
  supported_operations_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL,
  secret_ref TEXT,
  data_classification TEXT NOT NULL DEFAULT 'restricted_pii_redacted' CHECK (data_classification IN (
    'public', 'internal', 'confidential', 'restricted_pii_redacted'
  )),
  region_handling TEXT NOT NULL DEFAULT 'tenant_default',
  health_status TEXT NOT NULL DEFAULT 'unverified' CHECK (health_status IN (
    'unverified', 'healthy', 'degraded', 'error', 'disconnected'
  )),
  last_health_check_at TEXT,
  last_health_detail TEXT,
  disconnected_at TEXT,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_tenant_integrations_env
  ON tenant_integrations (tenant_id, environment_id, created_at DESC);
