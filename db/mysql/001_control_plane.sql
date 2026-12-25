-- Handrail v1 Control Plane Schema (MySQL 8.4 InnoDB)
-- Engine: mysql | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS organizations (
  id CHAR(36) NOT NULL,
  name VARCHAR(255) NOT NULL,
  region VARCHAR(255) NOT NULL,
  status VARCHAR(255) NOT NULL CHECK (status IN ('active', 'suspended')),
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tenants (
  id CHAR(36) NOT NULL,
  organization_id CHAR(36) NOT NULL,
  isolation_mode VARCHAR(255) NOT NULL,
  retention_days BIGINT NOT NULL,
  status VARCHAR(255) NOT NULL CHECK (status IN ('active', 'disabled')),
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (organization_id) REFERENCES organizations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS environments (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  name VARCHAR(255) NOT NULL,
  write_enabled TINYINT(1) NOT NULL,
  kill_switch_state TINYINT(1) NOT NULL,
  kill_switch_reason VARCHAR(255),
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  external_subject VARCHAR(255) NOT NULL,
  role VARCHAR(255) NOT NULL,
  status VARCHAR(255) NOT NULL CHECK (status IN ('active', 'disabled')),
  mfa_verified TINYINT(1) NOT NULL,
  password_hash VARCHAR(255),
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, external_subject),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS agent_clients (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  environment_id CHAR(36) NOT NULL,
  client_id VARCHAR(255) NOT NULL,
  key_id VARCHAR(255) NOT NULL,
  token_hash VARCHAR(255) NOT NULL,
  audience VARCHAR(255) NOT NULL,
  scopes_json JSON NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  revoked_at DATETIME(6),
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (key_id),
  UNIQUE (tenant_id, client_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS edge_gateways (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  environment_id CHAR(36) NOT NULL,
  edge_name VARCHAR(255) NOT NULL,
  bundle_version BIGINT NOT NULL,
  last_heartbeat_at DATETIME(6),
  status VARCHAR(255) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS db_connections (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  environment_id CHAR(36) NOT NULL,
  connection_name VARCHAR(255) NOT NULL,
  engine VARCHAR(255) NOT NULL CHECK (engine IN ('postgres', 'mysql', 'sqlite')),
  tls_mode VARCHAR(255) NOT NULL,
  allowed_schemas_json JSON NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, environment_id, connection_name),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS action_definitions (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  action_name VARCHAR(255) NOT NULL,
  version BIGINT NOT NULL,
  definition_json JSON NOT NULL,
  max_rows BIGINT NOT NULL,
  enabled TINYINT(1) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, action_name, version),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS policy_versions (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  environment_id CHAR(36) NOT NULL,
  version BIGINT NOT NULL,
  digest VARCHAR(255) NOT NULL,
  rules_json JSON NOT NULL,
  signature VARCHAR(255) NOT NULL,
  kid VARCHAR(255) NOT NULL,
  valid_until DATETIME(6) NOT NULL,
  published_by CHAR(36) NOT NULL,
  published_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, environment_id, version),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS signing_keys (
  kid VARCHAR(255) NOT NULL,
  public_key_pem TEXT NOT NULL,
  status VARCHAR(255) NOT NULL CHECK (status IN ('active', 'grace', 'retired')),
  not_after DATETIME(6),
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (kid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS change_proposals (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  environment_id CHAR(36) NOT NULL,
  agent_id CHAR(36) NOT NULL,
  action_name VARCHAR(255) NOT NULL,
  action_version BIGINT NOT NULL,
  policy_version_id CHAR(36) NOT NULL,
  policy_version BIGINT NOT NULL,
  policy_digest VARCHAR(255) NOT NULL,
  mode VARCHAR(255) NOT NULL CHECK (mode IN ('shadow', 'live')),
  status VARCHAR(255) NOT NULL,
  terminal_reason VARCHAR(255),
  decision_source VARCHAR(255),
  reconciliation_required TINYINT(1) NOT NULL,
  reconciliation_attempts BIGINT NOT NULL,
  parameters_json JSON NOT NULL,
  request_digest VARCHAR(255) NOT NULL,
  preview_digest VARCHAR(255),
  target_set_digest VARCHAR(255),
  idempotency_key_hash VARCHAR(255) NOT NULL,
  reason TEXT NOT NULL,
  revision BIGINT NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  undo_expires_at DATETIME(6),
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id),
  FOREIGN KEY (agent_id) REFERENCES agent_clients (id),
  FOREIGN KEY (policy_version_id) REFERENCES policy_versions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_proposals_tenant_status ON change_proposals (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS proposal_row_snapshots (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  row_count BIGINT NOT NULL,
  pk_set_digest VARCHAR(255) NOT NULL,
  redacted_diff_json JSON NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (proposal_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS approval_decisions (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  decision VARCHAR(255) NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reviewer_id CHAR(36) NOT NULL,
  exact_preview_digest VARCHAR(255) NOT NULL,
  policy_version BIGINT NOT NULL,
  artifact_json JSON,
  reason TEXT NOT NULL,
  consumed_at DATETIME(6),
  expires_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS execution_records (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  lease_id CHAR(36) NOT NULL,
  epoch BIGINT NOT NULL,
  status VARCHAR(255) NOT NULL,
  receipt_id VARCHAR(255),
  affected_row_count BIGINT NOT NULL,
  effect_digest VARCHAR(255),
  error_code VARCHAR(255),
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS compensation_records (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  status VARCHAR(255) NOT NULL CHECK (status IN ('UNDO_PENDING', 'UNDONE', 'UNDO_BLOCKED', 'FAILED')),
  changed_columns_json JSON NOT NULL,
  undo_digest VARCHAR(255),
  blocked_reason VARCHAR(255),
  actor_id CHAR(36) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS idempotency_records (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  agent_id CHAR(36) NOT NULL,
  action_scope VARCHAR(255) NOT NULL,
  key_hash VARCHAR(255) NOT NULL,
  request_fingerprint VARCHAR(255) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, agent_id, action_scope, key_hash),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_events (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  aggregate_id CHAR(36) NOT NULL,
  sequence BIGINT NOT NULL,
  event_type VARCHAR(255) NOT NULL,
  actor_id VARCHAR(255) NOT NULL,
  actor_role VARCHAR(255) NOT NULL,
  payload_json JSON NOT NULL,
  prev_hash VARCHAR(255),
  digest VARCHAR(255) NOT NULL,
  occurred_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, aggregate_id, sequence),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
DROP TRIGGER IF EXISTS audit_events_no_update;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_events is append-only';
DROP TRIGGER IF EXISTS audit_events_no_delete;
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_events is append-only';

CREATE TABLE IF NOT EXISTS audit_checkpoints (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  aggregate_id CHAR(36) NOT NULL,
  last_seq BIGINT NOT NULL,
  last_event_digest VARCHAR(255) NOT NULL,
  hmac VARCHAR(255) NOT NULL,
  storage_ref VARCHAR(255) NOT NULL,
  exported_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS outbox_events (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  environment_id CHAR(36) NOT NULL,
  proposal_id CHAR(36) NOT NULL,
  task_type VARCHAR(255) NOT NULL,
  delivery_state VARCHAR(255) NOT NULL CHECK (delivery_state IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_id CHAR(36),
  epoch BIGINT NOT NULL,
  lease_expires_at DATETIME(6),
  attempts BIGINT NOT NULL,
  next_attempt_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_outbox_claim ON outbox_events (environment_id, delivery_state, next_attempt_at);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  url VARCHAR(255) NOT NULL,
  secret_hash VARCHAR(255) NOT NULL,
  enabled TINYINT(1) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
