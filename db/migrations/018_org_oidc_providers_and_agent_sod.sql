-- 018_org_oidc_providers_and_agent_sod.sql
-- Security Hardening Wave 2 (S7):
-- 1. Per-organization OIDC IdP bindings with strict 1:1 issuer->tenant isolation and FORCE RLS.
-- 2. Human-to-agent Separation of Duties (agent_clients.created_by_user_id, change_proposals.initiator_user_id).
BEGIN;

CREATE TABLE IF NOT EXISTS public.org_oidc_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE RESTRICT,
  org_slug text NOT NULL UNIQUE CHECK (org_slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
  issuer text NOT NULL UNIQUE CHECK (length(issuer) BETWEEN 8 AND 2048),
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 512),
  client_secret_enc text NULL,
  authorization_endpoint text NULL CHECK (authorization_endpoint IS NULL OR length(authorization_endpoint) BETWEEN 8 AND 2048),
  token_endpoint text NULL CHECK (token_endpoint IS NULL OR length(token_endpoint) BETWEEN 8 AND 2048),
  jwks_uri text NULL CHECK (jwks_uri IS NULL OR length(jwks_uri) BETWEEN 8 AND 2048),
  scopes text NOT NULL DEFAULT 'openid profile email',
  role_claim text NOT NULL DEFAULT 'groups',
  allowed_mfa_acr_values_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(allowed_mfa_acr_values_json) = 'array'),
  verified_email_domains_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(verified_email_domains_json) = 'array'),
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NULL,
  updated_by_user_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, created_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE public.org_oidc_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_oidc_providers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_oidc_providers_tenant_isolation ON public.org_oidc_providers;
CREATE POLICY org_oidc_providers_tenant_isolation ON public.org_oidc_providers
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Narrow SECURITY DEFINER pre-auth lookup helpers so /auth/oidc/start?org=<slug>,
-- /auth/oidc/callback, and /auth/oidc/discover resolve per-tenant IdP settings without
-- disabling FORCE RLS on org_oidc_providers.
CREATE OR REPLACE FUNCTION public.handrail_lookup_org_oidc_by_slug(p_org_slug text)
RETURNS SETOF public.org_oidc_providers
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT p.*
  FROM public.org_oidc_providers AS p
  WHERE p.org_slug = lower(btrim(p_org_slug))
    AND p.enabled = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.handrail_lookup_org_oidc_by_tenant(p_tenant_id uuid)
RETURNS SETOF public.org_oidc_providers
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT p.*
  FROM public.org_oidc_providers AS p
  WHERE p.tenant_id = p_tenant_id
    AND p.enabled = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.handrail_discover_org_oidc_by_domain(p_domain text)
RETURNS TABLE (
  tenant_id uuid,
  org_slug text,
  issuer text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT p.tenant_id, p.org_slug, p.issuer
  FROM public.org_oidc_providers AS p
  WHERE p.enabled = true
    AND p.verified_email_domains_json ? lower(btrim(p_domain))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.handrail_lookup_org_oidc_by_slug(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handrail_lookup_org_oidc_by_tenant(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handrail_discover_org_oidc_by_domain(text) FROM PUBLIC;

-- Human-to-Agent Separation of Duties tracking columns
ALTER TABLE public.agent_clients
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid NULL;

ALTER TABLE public.change_proposals
  ADD COLUMN IF NOT EXISTS initiator_user_id uuid NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.org_oidc_providers TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_lookup_org_oidc_by_slug(text) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_lookup_org_oidc_by_tenant(uuid) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_discover_org_oidc_by_domain(text) TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
