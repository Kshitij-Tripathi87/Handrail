-- Handrail Synthetic Pilot Target Fixture (MySQL 8.4 InnoDB)
-- Engine: mysql | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS customers (
  customer_id VARCHAR(255) NOT NULL,
  account_name VARCHAR(255) NOT NULL,
  support_tier VARCHAR(255) NOT NULL CHECK (support_tier IN ('standard', 'priority')),
  email VARCHAR(255) NOT NULL,
  phone VARCHAR(255) NOT NULL,
  payment_reference VARCHAR(255) NOT NULL,
  version BIGINT NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (customer_id),
  INDEX idx_customers_support_tier (support_tier)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS handrail_execution_receipt (
  receipt_id CHAR(36) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  kind VARCHAR(255) NOT NULL CHECK (kind IN ('apply', 'undo')),
  request_digest VARCHAR(255) NOT NULL,
  target_set_digest VARCHAR(255) NOT NULL,
  affected_count BIGINT NOT NULL,
  effect_digest VARCHAR(255) NOT NULL,
  lease_id CHAR(36) NOT NULL,
  epoch BIGINT NOT NULL,
  action_version BIGINT NOT NULL,
  policy_version BIGINT NOT NULL,
  applied_values_json JSON NOT NULL,
  executed_at DATETIME(6) NOT NULL,
  PRIMARY KEY (receipt_id),
  UNIQUE (proposal_id, kind, request_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
