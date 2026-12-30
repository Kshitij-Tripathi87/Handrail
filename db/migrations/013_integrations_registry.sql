-- Handrail Slice 4: Tenant-Scoped Integration Manifest & Connector Health Registry.
--
-- Safety invariants:
--  1. Control Plane stores ONLY connector manifest metadata and non-secret `secret_ref`
--     pointers resolved inside the customer-side Edge Gateway; raw DB passwords or tokens
--     are rejected at validation time.
--  2. `capabilities_json` hard-enforces `mutate = false` in shadow-only beta (Gate G7 stays disabled).
--  3. Newly registered integrations always begin in `health_status = 'unverified'` until an
--     explicit authenticated capability & connectivity check succeeds.
--  4. PostgreSQL FORCE ROW LEVEL SECURITY strictly isolates tenant_integrations by app.tenant_id.
BEGIN;

CREATE TABLE IF NOT EXISTS public.tenant_integrations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  environment_id uuid NOT NULL REFERENCES public.environments(id),
  connector_id text NOT NULL CHECK (connector_id IN (
    'mcp_server', 'ts_sdk', 'python_sdk', 'postgresql', 'mysql',
    'kubernetes_readonly', 'oidc_sso', 'saas_webhook_observer'
  )),
  category text NOT NULL CHECK (category IN (
    'agent_framework_mcp', 'database', 'cloud_kubernetes', 'identity_sso', 'enterprise_saas'
  )),
  display_name text NOT NULL CHECK (length(display_name) >= 2 AND length(display_name) <= 120),
  version text NOT NULL,
  auth_type text NOT NULL CHECK (auth_type IN (
    'edge_local_secret', 'scoped_bearer_token', 'oidc_pkce', 'read_only_service_account'
  )),
  scopes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  supported_operations_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  capabilities_json jsonb NOT NULL CHECK ((capabilities_json->>'mutate') = 'false'),
  secret_ref text,
  data_classification text NOT NULL DEFAULT 'restricted_pii_redacted' CHECK (data_classification IN (
    'public', 'internal', 'confidential', 'restricted_pii_redacted'
  )),
  region_handling text NOT NULL DEFAULT 'tenant_default',
  health_status text NOT NULL DEFAULT 'unverified' CHECK (health_status IN (
    'unverified', 'healthy', 'degraded', 'error', 'disconnected'
  )),
  last_health_check_at timestamptz,
  last_health_detail text,
  disconnected_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tenant_integrations_env
  ON public.tenant_integrations (tenant_id, environment_id, created_at DESC);

ALTER TABLE public.tenant_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_integrations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.tenant_integrations;
CREATE POLICY handrail_tenant_isolation ON public.tenant_integrations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.tenant_integrations TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
