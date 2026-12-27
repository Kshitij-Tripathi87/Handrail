-- SQLite parity: monthly active-seat price snapshot and webhook event ordering.
ALTER TABLE tenant_subscriptions ADD COLUMN billing_currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE tenant_subscriptions ADD COLUMN seat_price_minor INTEGER CHECK (seat_price_minor IS NULL OR seat_price_minor >= 0);
ALTER TABLE tenant_subscriptions ADD COLUMN billing_interval TEXT NOT NULL DEFAULT 'month' CHECK (billing_interval = 'month');
ALTER TABLE tenant_subscriptions ADD COLUMN last_billing_event_at TEXT;
