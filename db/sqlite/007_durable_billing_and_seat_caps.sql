-- Handrail PR-B: Durable billing catalog, price snapshots, invoices, webhook inbox,
-- audit trail, reconciliation metadata, and atomic seat-cap support (SQLite STRICT)
-- Engine: sqlite | Parity companion for db/migrations/009_durable_billing_and_seat_caps.sql

CREATE TABLE IF NOT EXISTS billing_plans (
  plan_code TEXT NOT NULL,
  plan_version INTEGER NOT NULL CHECK (plan_version >= 1),
  display_name TEXT NOT NULL,
  billing_interval TEXT NOT NULL CHECK (billing_interval IN ('month', 'year')),
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
  base_amount_minor INTEGER NOT NULL CHECK (base_amount_minor >= 0),
  per_seat_amount_minor INTEGER NOT NULL CHECK (per_seat_amount_minor >= 0),
  monthly_proposal_quota INTEGER NOT NULL CHECK (monthly_proposal_quota >= 0),
  max_active_edges INTEGER NOT NULL CHECK (max_active_edges >= 0),
  max_active_seats INTEGER NOT NULL CHECK (max_active_seats >= 1),
  evidence_retention_days INTEGER NOT NULL CHECK (evidence_retention_days >= 1),
  provider_plan_id TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (plan_code, plan_version)
) STRICT;

INSERT OR IGNORE INTO billing_plans (
  plan_code, plan_version, display_name, billing_interval, currency,
  base_amount_minor, per_seat_amount_minor, monthly_proposal_quota,
  max_active_edges, max_active_seats, evidence_retention_days, active, created_at
) VALUES
  ('shadow_pilot_v1', 1, 'Shadow Pilot (30-Day Controlled)', 'month', 'INR', 0, 0, 10000, 1, 10, 14, 1, '2026-12-28T00:00:00.000Z'),
  ('hosted_team_v1', 1, 'Hosted Control Plane — Team (Monthly)', 'month', 'INR', 499900, 99900, 100000, 5, 50, 90, 1, '2026-12-28T00:00:00.000Z'),
  ('hosted_team_annual_v1', 1, 'Hosted Control Plane — Team (Annual)', 'year', 'INR', 4999000, 999000, 100000, 5, 50, 90, 1, '2026-12-28T00:00:00.000Z'),
  ('hosted_enterprise_v1', 1, 'Hosted Control Plane — Enterprise', 'month', 'INR', 2499900, 199900, 1000000, 25, 500, 365, 1, '2026-12-28T00:00:00.000Z');

ALTER TABLE tenant_subscriptions ADD COLUMN billing_interval TEXT NOT NULL DEFAULT 'month' CHECK (billing_interval IN ('month', 'year'));
ALTER TABLE tenant_subscriptions ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD'));
ALTER TABLE tenant_subscriptions ADD COLUMN base_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (base_amount_minor >= 0);
ALTER TABLE tenant_subscriptions ADD COLUMN per_seat_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (per_seat_amount_minor >= 0);
ALTER TABLE tenant_subscriptions ADD COLUMN max_active_seats INTEGER NOT NULL DEFAULT 10 CHECK (max_active_seats >= 1);
ALTER TABLE tenant_subscriptions ADD COLUMN monthly_proposal_quota INTEGER NOT NULL DEFAULT 10000 CHECK (monthly_proposal_quota >= 0);
ALTER TABLE tenant_subscriptions ADD COLUMN disputed INTEGER NOT NULL DEFAULT 0 CHECK (disputed IN (0, 1));
ALTER TABLE tenant_subscriptions ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1));
ALTER TABLE tenant_subscriptions ADD COLUMN cancelled_at TEXT;
ALTER TABLE tenant_subscriptions ADD COLUMN last_provider_event_at TEXT;
ALTER TABLE tenant_subscriptions ADD COLUMN last_reconciled_at TEXT;
ALTER TABLE tenant_subscriptions ADD COLUMN reconciliation_status TEXT NOT NULL DEFAULT 'ok' CHECK (reconciliation_status IN ('ok', 'drift_detected', 'provider_error'));

CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_provider_sub
  ON tenant_subscriptions (provider, provider_subscription_id);

CREATE TABLE IF NOT EXISTS billing_invoices (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_invoice_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void', 'refunded', 'disputed')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (provider, provider_invoice_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS billing_webhook_inbox (
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processed', 'ignored_out_of_order', 'failed')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT,
  PRIMARY KEY (provider, provider_event_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_billing_webhook_inbox_tenant_time
  ON billing_webhook_inbox (tenant_id, received_at DESC);

CREATE TABLE IF NOT EXISTS billing_audit_events (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_event_id TEXT,
  from_state TEXT,
  to_state TEXT,
  plan_code TEXT NOT NULL,
  plan_version INTEGER NOT NULL DEFAULT 1,
  details_json TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_billing_audit_events_tenant_time
  ON billing_audit_events (tenant_id, recorded_at DESC);
