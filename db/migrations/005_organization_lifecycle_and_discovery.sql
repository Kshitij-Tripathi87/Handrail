-- Handrail Production MVP: Organization lifecycle, membership discovery & invitation helpers.
-- Additive to 002_handbook_v1_schema.sql + 003_backend_scale_rls_and_harness.sql + 004_production_identity_membership.sql.
-- Reuses canonical organizations + tenants schema; never creates a parallel tenant model.
BEGIN;

ALTER TABLE public.organization_invitations
  ADD COLUMN IF NOT EXISTS policy_version integer;

CREATE TABLE IF NOT EXISTS public.organization_lifecycle (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  lifecycle_status text NOT NULL DEFAULT 'active'
    CHECK (lifecycle_status IN ('provisioning', 'active', 'suspended', 'closing', 'closed')),
  idp_issuer text CHECK (idp_issuer IS NULL OR (idp_issuer LIKE 'https://%' AND length(idp_issuer) <= 2048)),
  legal_hold boolean NOT NULL DEFAULT false,
  closed_at timestamptz,
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, updated_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT
);

INSERT INTO public.organization_lifecycle (
  tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, updated_at
)
SELECT
  t.id,
  t.organization_id,
  CASE
    WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended'
    ELSE 'active'
  END,
  NULL,
  false,
  t.created_at
FROM public.tenants t
JOIN public.organizations o ON o.id = t.organization_id
ON CONFLICT (tenant_id) DO NOTHING;

-- Narrow SECURITY DEFINER helpers for cross-tenant identity discovery and invitation lookup
-- without granting direct SELECT on global identity_accounts PII to handrail_cp_runtime.

CREATE OR REPLACE FUNCTION public.handrail_get_identity_verified_email(
  p_identity_id uuid
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT i.email_normalized
  FROM public.identity_accounts AS i
  WHERE i.id = p_identity_id
    AND i.status = 'active'
    AND i.email_verified_at IS NOT NULL
    AND i.email_normalized IS NOT NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.handrail_disable_identity(
  p_identity_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_updated integer;
BEGIN
  UPDATE public.identity_accounts
  SET status = 'disabled', updated_at = clock_timestamp()
  WHERE id = p_identity_id AND status = 'active';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.handrail_list_identity_memberships(
  p_identity_id uuid
)
RETURNS TABLE (
  tenant_id uuid,
  organization_id uuid,
  organization_name text,
  region text,
  lifecycle_status text,
  user_id uuid,
  membership_status text,
  active_roles text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    m.tenant_id,
    t.organization_id,
    o.name AS organization_name,
    o.region,
    COALESCE(ol.lifecycle_status, CASE WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended' ELSE 'active' END) AS lifecycle_status,
    m.user_id,
    m.status AS membership_status,
    COALESCE(
      array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL),
      ARRAY[]::text[]
    ) AS active_roles
  FROM public.identity_accounts i
  JOIN public.identity_memberships m ON m.identity_id = i.id
  JOIN public.tenants t ON t.id = m.tenant_id
  JOIN public.organizations o ON o.id = t.organization_id
  LEFT JOIN public.organization_lifecycle ol ON ol.tenant_id = t.id
  JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
  LEFT JOIN public.user_role_bindings r
    ON r.tenant_id = m.tenant_id
   AND r.user_id = m.user_id
   AND r.revoked_at IS NULL
   AND (r.expires_at IS NULL OR r.expires_at > now())
  WHERE i.id = p_identity_id
    AND i.status = 'active'
    AND m.status = 'active'
    AND u.status = 'active'
  GROUP BY m.tenant_id, t.organization_id, o.name, o.region, ol.lifecycle_status, t.status, o.status, m.user_id, m.status
  ORDER BY o.name ASC, m.tenant_id ASC;
$$;

CREATE OR REPLACE FUNCTION public.handrail_lookup_invitation_by_hash(
  p_token_hash text
)
RETURNS TABLE (
  invitation_id uuid,
  tenant_id uuid,
  email_normalized text,
  role_keys_json jsonb,
  status text,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    inv.id AS invitation_id,
    inv.tenant_id,
    inv.email_normalized,
    inv.role_keys_json,
    inv.status,
    inv.expires_at
  FROM public.organization_invitations AS inv
  WHERE inv.token_hash = p_token_hash
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.handrail_get_identity_verified_email(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handrail_disable_identity(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handrail_list_identity_memberships(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handrail_lookup_invitation_by_hash(text) FROM PUBLIC;

ALTER TABLE public.organization_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_lifecycle FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.organization_lifecycle;
CREATE POLICY handrail_tenant_isolation ON public.organization_lifecycle
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.organization_lifecycle TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_get_identity_verified_email(uuid) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_disable_identity(uuid) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_list_identity_memberships(uuid) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_lookup_invitation_by_hash(text) TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
