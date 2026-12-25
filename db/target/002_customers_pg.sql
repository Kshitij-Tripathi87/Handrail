-- Handrail Synthetic Pilot Target Fixture (PostgreSQL)
-- Engine: postgres | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS customers (
  customer_id text NOT NULL,
  account_name text NOT NULL,
  support_tier text NOT NULL CHECK (support_tier IN ('standard', 'priority')),
  email text NOT NULL,
  phone text NOT NULL,
  payment_reference text NOT NULL,
  version bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (customer_id)
);
CREATE INDEX IF NOT EXISTS idx_customers_support_tier ON customers (support_tier);

CREATE TABLE IF NOT EXISTS handrail_execution_receipt (
  receipt_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('apply', 'undo')),
  request_digest text NOT NULL,
  target_set_digest text NOT NULL,
  affected_count bigint NOT NULL,
  effect_digest text NOT NULL,
  lease_id uuid NOT NULL,
  epoch bigint NOT NULL,
  action_version bigint NOT NULL,
  policy_version bigint NOT NULL,
  applied_values_json jsonb NOT NULL,
  executed_at timestamptz NOT NULL,
  PRIMARY KEY (receipt_id),
  UNIQUE (proposal_id, kind, request_digest)
);
