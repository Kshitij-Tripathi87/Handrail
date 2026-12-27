-- Handrail Production MVP: Dynamic Tenant-Scoped Edge Gateway Enrollment & Credentials.
-- Additive to 002..006. Enables hosted organizations to enroll and revoke their own
-- outbound-only Edge Gateways with hashed bearer tokens (hr_edg_*) under FORCE RLS.
BEGIN;

CREATE TABLE IF NOT EXISTS public.edge_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  environment_id uuid NOT NULL,
  edge_id text NOT NULL CHECK (length(edge_id) BETWEEN 3 AND 128),
  edge_name text NOT NULL CHECK (length(edge_name) BETWEEN 2 AND 128),
  key_id text NOT NULL UNIQUE CHECK (length(key_id) BETWEEN 4 AND 64),
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  shadow_only boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, edge_id),
  FOREIGN KEY (tenant_id, environment_id) REFERENCES public.environments(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_edge_credentials_tenant_env
  ON public.edge_credentials (tenant_id, environment_id, revoked_at);

CREATE OR REPLACE FUNCTION public.handrail_lookup_edge_credential_by_key_id(
  p_key_id text
)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  environment_id uuid,
  edge_id text,
  edge_name text,
  key_id text,
  token_hash text,
  shadow_only boolean,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c.id,
    c.tenant_id,
    c.environment_id,
    c.edge_id,
    c.edge_name,
    c.key_id,
    c.token_hash,
    c.shadow_only,
    c.expires_at,
    c.revoked_at,
    c.created_by_user_id,
    c.created_at
  FROM public.edge_credentials AS c
  WHERE c.key_id = p_key_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.handrail_lookup_edge_credential_by_key_id(text) FROM PUBLIC;

ALTER TABLE public.edge_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.edge_credentials FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.edge_credentials;
CREATE POLICY handrail_tenant_isolation ON public.edge_credentials
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.edge_credentials TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_lookup_edge_credential_by_key_id(text) TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
