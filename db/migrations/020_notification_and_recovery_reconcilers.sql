-- Handrail WP-R5 (Workstream E): Durable notification delivery_unknown & provider_message_id
-- tracking plus scheduled billing reconciliation backoff metadata under FORCE RLS.
-- Additive to 002..019. Commercial state NEVER grants RBAC roles or enables Gate G7 writes.
BEGIN;

-- 1. Notification envelopes: add provider_message_id and permit 'delivery_unknown'
--    (keeping ciphertext intact until confirmed terminal delivered/expired/failed).
ALTER TABLE public.notification_envelopes
  ADD COLUMN IF NOT EXISTS provider_message_id text;

DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'notification_envelopes'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
      AND pg_get_constraintdef(c.oid) NOT ILIKE '%ciphertext_base64%'
  LOOP
    EXECUTE format('ALTER TABLE public.notification_envelopes DROP CONSTRAINT %I', con_name);
  END LOOP;
END
$$;

ALTER TABLE public.notification_envelopes
  ADD CONSTRAINT notification_envelopes_status_check
  CHECK (status IN ('pending', 'sending', 'delivery_unknown', 'delivered', 'expired', 'failed'));

-- 2. Tenant subscriptions: bounded reconciliation retry metadata for scheduled workers.
ALTER TABLE public.tenant_subscriptions
  ADD COLUMN IF NOT EXISTS reconcile_next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconcile_failures integer NOT NULL DEFAULT 0 CHECK (reconcile_failures >= 0);

CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_reconcile_due
  ON public.tenant_subscriptions (tenant_id, reconciliation_status, reconcile_next_attempt_at)
  WHERE provider_subscription_id IS NOT NULL;

COMMIT;
