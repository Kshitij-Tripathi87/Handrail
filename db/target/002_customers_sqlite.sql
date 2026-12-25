-- Handrail Synthetic Pilot Target Fixture (SQLite STRICT)
-- Engine: sqlite | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS customers (
  customer_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  support_tier TEXT NOT NULL CHECK (support_tier IN ('standard', 'priority')),
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  payment_reference TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (customer_id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_customers_support_tier ON customers (support_tier);

CREATE TABLE IF NOT EXISTS handrail_execution_receipt (
  receipt_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('apply', 'undo')),
  request_digest TEXT NOT NULL,
  target_set_digest TEXT NOT NULL,
  affected_count INTEGER NOT NULL,
  effect_digest TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  action_version INTEGER NOT NULL,
  policy_version INTEGER NOT NULL,
  applied_values_json TEXT NOT NULL,
  executed_at TEXT NOT NULL,
  PRIMARY KEY (receipt_id),
  UNIQUE (proposal_id, kind, request_digest)
) STRICT;
