-- Handrail PR-A (D-02): Durable encrypted notification envelopes under FORCE RLS.
-- Additive to 002..007. Persists AES-256-GCM encrypted invitation envelopes so
-- restarts and transient provider timeouts never lose or duplicate deliveries.
-- Raw plaintext tokens are never stored; ciphertext is wiped on terminal states.
BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_envelopes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('invitation')),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 4 AND 256),
  kid text NOT NULL CHECK (length(kid) BETWEEN 1 AND 64),
  iv_hex text NOT NULL CHECK (iv_hex ~ '^[0-9a-f]{24}$'),
  auth_tag_hex text NOT NULL CHECK (auth_tag_hex ~ '^[0-9a-f]{32}$'),
  ciphertext_base64 text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('pending', 'sending', 'delivered', 'expired', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  lease_id uuid,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  delivered_at timestamptz,
  last_error text,
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status NOT IN ('delivered', 'expired', 'failed') OR ciphertext_base64 = '')
);

CREATE INDEX IF NOT EXISTS idx_notification_envelopes_tenant_status
  ON public.notification_envelopes (tenant_id, status, next_attempt_at, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_notification_envelopes_tenant_created
  ON public.notification_envelopes (tenant_id, created_at DESC);

ALTER TABLE public.notification_envelopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_envelopes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.notification_envelopes;
CREATE POLICY handrail_tenant_isolation ON public.notification_envelopes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.notification_envelopes TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
