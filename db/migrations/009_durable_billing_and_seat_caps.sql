-- Handrail PR-B: Durable billing catalog, price snapshots, webhook inbox, audit trail,
-- reconciliation metadata, and atomic seat-cap support under PostgreSQL FORCE RLS.
-- Additive to 002..008. Commercial state NEVER grants RBAC roles or enables Gate G7 writes.
BEGIN;

CREATE TABLE IF NOT EXISTS public.billing_plans (
  plan_code text NOT NULL,
  plan_version integer NOT NULL CHECK (plan_version >= 1),
  display_name text NOT NULL,
  billing_interval text NOT NULL CHECK (billing_interval IN ('month', 'year')),
  currency char(3) NOT NULL CHECK (currency IN ('INR', 'USD')),
  base_amount_minor bigint NOT NULL CHECK (base_amount_minor >= 0),
  per_seat_amount_minor bigint NOT NULL CHECK (per_seat_amount_minor >= 0),
  monthly_proposal_quota integer NOT NULL CHECK (monthly_proposal_quota >= 0),
  max_active_edges integer NOT NULL CHECK (max_active_edges >= 0),
  max_active_seats integer NOT NULL CHECK (max_active_seats >= 1),
  evidence_retention_days integer NOT NULL CHECK (evidence_retention_days >= 1),
  provider_plan_id text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_code, plan_version)
);

INSERT INTO public.billing_plans (
  plan_code, plan_version, display_name, billing_interval, currency,
  base_amount_minor, per_seat_amount_minor, monthly_proposal_quota,
  max_active_edges, max_active_seats, evidence_retention_days, active
) VALUES
  ('shadow_pilot_v1', 1, 'Shadow Pilot (30-Day Controlled)', 'month', 'INR', 0, 0, 10000, 1, 10, 90, true),
  ('hosted_team_v1', 1, 'Hosted Control Plane — Team (Monthly)', 'month', 'INR', 499900, 99900, 100000, 5, 50, 90, true),
  ('hosted_team_annual_v1', 1, 'Hosted Control Plane — Team (Annual)', 'year', 'INR', 4999000, 999000, 100000, 5, 50, 90, true),
  ('hosted_enterprise_v1', 1, 'Hosted Control Plane — Enterprise', 'month', 'INR', 2499900, 199900, 1000000, 25, 500, 365, true)
ON CONFLICT (plan_code, plan_version) DO NOTHING;

ALTER TABLE public.tenant_subscriptions
  ADD COLUMN IF NOT EXISTS billing_interval text NOT NULL DEFAULT 'month' CHECK (billing_interval IN ('month', 'year')),
  ADD COLUMN IF NOT EXISTS currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD')),
  ADD COLUMN IF NOT EXISTS base_amount_minor bigint NOT NULL DEFAULT 0 CHECK (base_amount_minor >= 0),
  ADD COLUMN IF NOT EXISTS per_seat_amount_minor bigint NOT NULL DEFAULT 0 CHECK (per_seat_amount_minor >= 0),
  ADD COLUMN IF NOT EXISTS max_active_seats integer NOT NULL DEFAULT 10 CHECK (max_active_seats >= 1),
  ADD COLUMN IF NOT EXISTS monthly_proposal_quota integer NOT NULL DEFAULT 10000 CHECK (monthly_proposal_quota >= 0),
  ADD COLUMN IF NOT EXISTS disputed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_provider_event_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_reconciled_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconciliation_status text NOT NULL DEFAULT 'ok' CHECK (reconciliation_status IN ('ok', 'drift_detected', 'provider_error'));

CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_provider_sub
  ON public.tenant_subscriptions (provider, provider_subscription_id)
  WHERE provider_subscription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.billing_webhook_inbox (
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('processed', 'ignored_out_of_order', 'failed')),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  PRIMARY KEY (provider, provider_event_id)
);
CREATE INDEX IF NOT EXISTS idx_billing_webhook_inbox_tenant_time
  ON public.billing_webhook_inbox (tenant_id, received_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  provider text NOT NULL,
  provider_event_id text,
  from_state text,
  to_state text,
  plan_code text NOT NULL,
  plan_version integer NOT NULL DEFAULT 1,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_billing_audit_events_tenant_time
  ON public.billing_audit_events (tenant_id, recorded_at DESC);

CREATE OR REPLACE FUNCTION public.handrail_lookup_tenant_by_provider_subscription(
  p_provider text,
  p_provider_subscription_id text
)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.tenant_id
  FROM public.tenant_subscriptions AS s
  WHERE s.provider = p_provider
    AND s.provider_subscription_id = p_provider_subscription_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.handrail_lookup_tenant_by_provider_subscription(text, text) FROM PUBLIC;

DO $$
DECLARE
  tbl text;
  rls_tables text[] := ARRAY['billing_webhook_inbox', 'billing_audit_events'];
BEGIN
  FOREACH tbl IN ARRAY rls_tables LOOP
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
    GRANT SELECT ON public.billing_plans TO handrail_cp_runtime;
    GRANT SELECT, INSERT, UPDATE ON public.billing_webhook_inbox TO handrail_cp_runtime;
    GRANT SELECT, INSERT ON public.billing_audit_events TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION public.handrail_lookup_tenant_by_provider_subscription(text, text) TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
