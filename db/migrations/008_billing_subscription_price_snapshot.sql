-- Persist monthly active-human-seat price snapshots and billing webhook event ordering.
BEGIN;
ALTER TABLE public.tenant_subscriptions
  ADD COLUMN IF NOT EXISTS billing_currency char(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS seat_price_minor bigint CHECK (seat_price_minor IS NULL OR seat_price_minor >= 0),
  ADD COLUMN IF NOT EXISTS billing_interval text NOT NULL DEFAULT 'month' CHECK (billing_interval = 'month'),
  ADD COLUMN IF NOT EXISTS last_billing_event_at timestamptz;
COMMIT;
