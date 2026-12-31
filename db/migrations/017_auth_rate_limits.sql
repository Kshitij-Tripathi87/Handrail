-- 017_auth_rate_limits.sql
-- Durable multi-replica pre-tenant authentication rate-limit buckets.
-- Protects /auth/login, /auth/register, /auth/oidc/*, /v1/organizations, and /v1/invitations/accept
-- across horizontally scaled Control Plane replicas without depending on tenant foreign keys.

CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  bucket_key text PRIMARY KEY,
  tokens double precision NOT NULL,
  last_refill_ms bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated_at
  ON public.auth_rate_limits (updated_at);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.auth_rate_limits TO handrail_cp_runtime;
  END IF;
END
$$;
