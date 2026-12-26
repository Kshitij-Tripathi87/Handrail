-- Handrail Production MVP: global identity, tenant memberships and invitations.
-- Additive to 002_handbook_v1_schema.sql + 003_backend_scale_rls_and_harness.sql.
-- Human identity is global; authorization and membership remain tenant-scoped.
BEGIN;

-- The base users table is tenant-local. Give composite references a key so a
-- membership or role can never bind a user from a different tenant.
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_tenant_id ON public.users (tenant_id, id);

CREATE TABLE IF NOT EXISTS public.identity_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 1024),
  email_normalized text,
  email_verified_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_identity_accounts_issuer_subject UNIQUE (issuer, subject),
  CONSTRAINT ck_identity_email_normalized CHECK (
    email_normalized IS NULL OR
    (email_normalized = lower(btrim(email_normalized)) AND length(email_normalized) BETWEEN 3 AND 320)
  ),
  CONSTRAINT ck_identity_email_verification CHECK (
    email_verified_at IS NULL OR email_normalized IS NOT NULL
  )
);

-- A global identity can join multiple tenants. The user row remains the
-- tenant-local principal used by existing proposal and audit records.
CREATE TABLE IF NOT EXISTS public.identity_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  identity_id uuid NOT NULL REFERENCES public.identity_accounts(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, identity_id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_identity_memberships_identity
  ON public.identity_memberships (identity_id, status);

-- Only human roles from the current public RbacRole contract may be bound to
-- a human membership. Machine/system roles remain non-assignable to people.
CREATE TABLE IF NOT EXISTS public.user_role_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role_key text NOT NULL CHECK (role_key IN (
    'org_owner', 'security_admin', 'policy_admin', 'reviewer', 'auditor'
  )),
  granted_by_user_id uuid,
  grant_source text NOT NULL DEFAULT 'manual'
    CHECK (grant_source IN ('manual', 'invitation', 'migration', 'provisioning')),
  grant_reason text,
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_by_user_id uuid,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, granted_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at IS NULL OR expires_at > granted_at),
  CHECK ((revoked_at IS NULL) = (revoked_by_user_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_role_active
  ON public.user_role_bindings (tenant_id, user_id, role_key)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_role_bindings_user
  ON public.user_role_bindings (tenant_id, user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.organization_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  email_normalized text NOT NULL
    CHECK (email_normalized = lower(btrim(email_normalized)) AND length(email_normalized) BETWEEN 3 AND 320),
  role_keys_json jsonb NOT NULL
    CHECK (jsonb_typeof(role_keys_json) = 'array' AND jsonb_array_length(role_keys_json) BETWEEN 1 AND 5),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_user_id uuid NOT NULL,
  accepted_by_user_id uuid,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_by_user_id uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, invited_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, accepted_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_user_id) REFERENCES public.users(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'accepted' AND accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL)
    OR
    (status <> 'accepted' AND accepted_at IS NULL AND accepted_by_user_id IS NULL)
  ),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL)
    OR
    (status <> 'revoked' AND revoked_at IS NULL AND revoked_by_user_id IS NULL)
  ),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_invitation_tenant_email
  ON public.organization_invitations (tenant_id, email_normalized)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_invitations_tenant_status_expiry
  ON public.organization_invitations (tenant_id, status, expires_at);

-- Existing users.role is retained for compatibility during the expand phase.
-- New authorization code must read active role bindings; this backfill provides
-- a migration bridge without granting agent/edge/system roles to human users.
INSERT INTO public.user_role_bindings (
  tenant_id, user_id, role_key, grant_source, grant_reason, granted_at
)
SELECT
  u.tenant_id, u.id, u.role, 'migration', 'Backfilled from legacy users.role', u.created_at
FROM public.users u
WHERE u.role IN ('org_owner', 'security_admin', 'policy_admin', 'reviewer', 'auditor')
ON CONFLICT (tenant_id, user_id, role_key) WHERE revoked_at IS NULL DO NOTHING;

-- Identity records are global PII. Runtime code receives access only through
-- the two narrow functions below; direct table access is intentionally denied.
REVOKE ALL ON public.identity_accounts FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.handrail_upsert_identity(
  p_issuer text,
  p_subject text,
  p_email text,
  p_email_verified boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid;
  v_email text;
BEGIN
  IF p_issuer IS NULL OR length(p_issuer) NOT BETWEEN 1 AND 2048
     OR p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 1024 THEN
    RAISE EXCEPTION 'invalid identity issuer or subject' USING ERRCODE = '22023';
  END IF;

  v_email := CASE
    WHEN p_email_verified IS TRUE AND p_email IS NOT NULL
      THEN lower(btrim(p_email))
    ELSE NULL
  END;
  IF p_email_verified IS TRUE AND (v_email IS NULL OR length(v_email) NOT BETWEEN 3 AND 320) THEN
    RAISE EXCEPTION 'verified email is invalid' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.identity_accounts (
    issuer, subject, email_normalized, email_verified_at, created_at, updated_at
  ) VALUES (
    p_issuer, p_subject, v_email,
    CASE WHEN v_email IS NOT NULL THEN clock_timestamp() ELSE NULL END,
    clock_timestamp(), clock_timestamp()
  )
  ON CONFLICT (issuer, subject) DO UPDATE
    SET email_normalized = CASE
          WHEN EXCLUDED.email_verified_at IS NOT NULL THEN EXCLUDED.email_normalized
          ELSE public.identity_accounts.email_normalized
        END,
        email_verified_at = CASE
          WHEN EXCLUDED.email_verified_at IS NOT NULL THEN EXCLUDED.email_verified_at
          ELSE public.identity_accounts.email_verified_at
        END,
        updated_at = clock_timestamp()
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- Returns only an opaque ID for an active, exact issuer+subject pair. Membership
-- and role queries still run inside the caller's transaction-local tenant RLS.
CREATE OR REPLACE FUNCTION public.handrail_lookup_identity_id(
  p_issuer text,
  p_subject text
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT i.id
  FROM public.identity_accounts AS i
  WHERE i.issuer = p_issuer
    AND i.subject = p_subject
    AND i.status = 'active'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.handrail_upsert_identity(text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handrail_lookup_identity_id(text, text) FROM PUBLIC;

-- Tenant-scoped rows are isolated independently of application WHERE clauses.
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'identity_memberships',
    'user_role_bindings',
    'organization_invitations'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS handrail_tenant_isolation ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY handrail_tenant_isolation ON public.%I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl
    );
  END LOOP;
END
$$;

-- Explicit grants are required because this migration may run after the
-- runtime role bootstrap. It remains non-owner and NOBYPASSRLS.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON public.identity_memberships, public.user_role_bindings, public.organization_invitations
      TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_upsert_identity(text, text, text, boolean)
      TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_lookup_identity_id(text, text)
      TO handrail_cp_runtime;
    REVOKE ALL ON public.identity_accounts FROM handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
