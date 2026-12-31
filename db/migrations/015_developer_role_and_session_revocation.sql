-- 015_developer_role_and_session_revocation.sql
-- Adds the least-privilege 'developer' human RBAC role to PostgreSQL CHECK constraints
-- and creates durable server-side session revocation storage (`revoked_sessions`).

-- 1. Extend user_role_bindings.role_key CHECK constraint to permit 'developer'
ALTER TABLE public.user_role_bindings
  DROP CONSTRAINT IF EXISTS user_role_bindings_role_key_check;

ALTER TABLE public.user_role_bindings
  ADD CONSTRAINT user_role_bindings_role_key_check CHECK (
    role_key IN (
      'org_owner',
      'security_admin',
      'policy_admin',
      'reviewer',
      'developer',
      'auditor'
    )
  );

-- 2. Extend organization_invitations role_keys_json length check from 5 -> 6
ALTER TABLE public.organization_invitations
  DROP CONSTRAINT IF EXISTS organization_invitations_role_keys_json_check;

ALTER TABLE public.organization_invitations
  ADD CONSTRAINT organization_invitations_role_keys_json_check CHECK (
    jsonb_typeof(role_keys_json) = 'array'
    AND jsonb_array_length(role_keys_json) BETWEEN 1 AND 6
  );

-- 3. Durable server-side session revocation table (jti / session_id denylist until expiry)
-- Sessions span logout and tenant switches; only the Control Plane runtime role accesses this table.
CREATE TABLE IF NOT EXISTS public.revoked_sessions (
  session_id text PRIMARY KEY,
  tenant_id text NULL,
  user_id text NULL,
  reason text NOT NULL DEFAULT 'logout',
  revoked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires_at
  ON public.revoked_sessions (expires_at);

-- 4. Local development / demo password credential table (strictly unused in NODE_ENV=production)
CREATE TABLE IF NOT EXISTS public.local_dev_credentials (
  identity_id uuid PRIMARY KEY REFERENCES public.identity_accounts(id) ON DELETE CASCADE,
  email_normalized text NOT NULL UNIQUE CHECK (
    email_normalized = lower(btrim(email_normalized)) AND length(email_normalized) BETWEEN 3 AND 320
  ),
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, DELETE ON TABLE public.revoked_sessions TO handrail_cp_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.local_dev_credentials TO handrail_cp_runtime;
  END IF;
END
$$;
