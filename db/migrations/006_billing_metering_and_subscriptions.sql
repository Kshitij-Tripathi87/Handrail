-- Handrail Production MVP: Usage ledger, quota reservations, subscriptions, invoices & webhook deduplication.
-- Additive to 002..005. Every tenant table enforces PostgreSQL FORCE ROW LEVEL SECURITY.
-- Commercial plan/subscription state NEVER grants execution authority or unlocks Gate G7 target writes.
BEGIN;

CREATE TABLE IF NOT EXISTS public.usage_ledger_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 256),
  event_type text NOT NULL,
  kind text NOT NULL DEFAULT 'usage' CHECK (kind IN ('usage', 'adjustment')),
  quantity numeric NOT NULL,
  unit text NOT NULL,
  event_time timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL,
  dimensions_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  schema_version integer NOT NULL DEFAULT 1,
  adjustment_reason text,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_tenant_type_time
  ON public.usage_ledger_events (tenant_id, event_type, event_time DESC);

CREATE TABLE IF NOT EXISTS public.quota_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  metric text NOT NULL,
  period_key text NOT NULL,
  reserved_quantity numeric NOT NULL CHECK (reserved_quantity > 0),
  settled_quantity numeric NOT NULL DEFAULT 0 CHECK (settled_quantity >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_quota_reservations_lookup
  ON public.quota_reservations (tenant_id, metric, period_key, status);

CREATE TABLE IF NOT EXISTS public.tenant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE RESTRICT,
  plan_code text NOT NULL,
  plan_version integer NOT NULL DEFAULT 1,
  state text NOT NULL CHECK (state IN ('trialing', 'active', 'past_due', 'grace_period', 'suspended', 'cancelled')),
  provider text NOT NULL DEFAULT 'none',
  provider_subscription_id text,
  grace_until timestamptz,
  current_period_start timestamptz NOT NULL,
  current_period_end timestamptz NOT NULL,
  read_only_enforced boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.billing_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  provider_invoice_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency char(3) NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void', 'refunded', 'disputed')),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_invoice_id)
);

CREATE TABLE IF NOT EXISTS public.billing_webhook_dedupe (
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id)
);

DO $$
DECLARE
  tbl text;
  billing_tables text[] := ARRAY[
    'usage_ledger_events',
    'quota_reservations',
    'tenant_subscriptions',
    'billing_invoices',
    'billing_webhook_dedupe'
  ];
BEGIN
  FOREACH tbl IN ARRAY billing_tables LOOP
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE
      ON public.usage_ledger_events, public.quota_reservations, public.tenant_subscriptions, public.billing_invoices, public.billing_webhook_dedupe
      TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
