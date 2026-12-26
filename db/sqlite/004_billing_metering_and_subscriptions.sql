-- Handrail Billing Metering, Quota Reservations, Subscriptions & Webhook Dedupe (SQLite STRICT)
-- Engine: sqlite | Parity companion for db/migrations/006_billing_metering_and_subscriptions.sql

CREATE TABLE IF NOT EXISTS usage_ledger_events (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'usage' CHECK (kind IN ('usage', 'adjustment')),
  quantity REAL NOT NULL,
  unit TEXT NOT NULL,
  event_time TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  source TEXT NOT NULL,
  dimensions_json TEXT NOT NULL DEFAULT '{}',
  schema_version INTEGER NOT NULL DEFAULT 1,
  adjustment_reason TEXT,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS quota_reservations (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  period_key TEXT NOT NULL,
  reserved_quantity REAL NOT NULL CHECK (reserved_quantity > 0),
  settled_quantity REAL NOT NULL DEFAULT 0 CHECK (settled_quantity >= 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  created_at TEXT NOT NULL,
  settled_at TEXT,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS tenant_subscriptions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL UNIQUE,
  plan_code TEXT NOT NULL,
  plan_version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('trialing', 'active', 'past_due', 'grace_period', 'suspended', 'cancelled')),
  provider TEXT NOT NULL DEFAULT 'none',
  provider_subscription_id TEXT,
  grace_until TEXT,
  current_period_start TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  read_only_enforced INTEGER NOT NULL DEFAULT 0 CHECK (read_only_enforced IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS billing_webhook_dedupe (
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_event_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;
