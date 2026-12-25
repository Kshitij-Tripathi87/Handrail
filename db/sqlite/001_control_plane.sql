-- Handrail v1 Control Plane Schema (SQLite STRICT)
-- Engine: sqlite | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  region TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (id)
) STRICT;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  isolation_mode TEXT NOT NULL,
  retention_days INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (organization_id) REFERENCES organizations (id)
) STRICT;

CREATE TABLE IF NOT EXISTS environments (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  write_enabled INTEGER NOT NULL,
  kill_switch_state INTEGER NOT NULL,
  kill_switch_reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;

CREATE TABLE IF NOT EXISTS users (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  external_subject TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  mfa_verified INTEGER NOT NULL,
  password_hash TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, external_subject),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;

CREATE TABLE IF NOT EXISTS agent_clients (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  audience TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (key_id),
  UNIQUE (tenant_id, client_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) STRICT;

CREATE TABLE IF NOT EXISTS edge_gateways (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  edge_name TEXT NOT NULL,
  bundle_version INTEGER NOT NULL,
  last_heartbeat_at TEXT,
  status TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) STRICT;

CREATE TABLE IF NOT EXISTS db_connections (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  connection_name TEXT NOT NULL,
  engine TEXT NOT NULL CHECK (engine IN ('postgres', 'mysql', 'sqlite')),
  tls_mode TEXT NOT NULL,
  allowed_schemas_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, environment_id, connection_name),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) STRICT;

CREATE TABLE IF NOT EXISTS action_definitions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  action_name TEXT NOT NULL,
  version INTEGER NOT NULL,
  definition_json TEXT NOT NULL,
  max_rows INTEGER NOT NULL,
  enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, action_name, version),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;

CREATE TABLE IF NOT EXISTS policy_versions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  digest TEXT NOT NULL,
  rules_json TEXT NOT NULL,
  signature TEXT NOT NULL,
  kid TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, environment_id, version),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
) STRICT;

CREATE TABLE IF NOT EXISTS signing_keys (
  kid TEXT NOT NULL,
  public_key_pem TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'grace', 'retired')),
  not_after TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (kid)
) STRICT;

CREATE TABLE IF NOT EXISTS change_proposals (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  action_name TEXT NOT NULL,
  action_version INTEGER NOT NULL,
  policy_version_id TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  policy_digest TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('shadow', 'live')),
  status TEXT NOT NULL,
  terminal_reason TEXT,
  decision_source TEXT,
  reconciliation_required INTEGER NOT NULL,
  reconciliation_attempts INTEGER NOT NULL,
  parameters_json TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  preview_digest TEXT,
  target_set_digest TEXT,
  idempotency_key_hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  revision INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  undo_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id),
  FOREIGN KEY (agent_id) REFERENCES agent_clients (id),
  FOREIGN KEY (policy_version_id) REFERENCES policy_versions (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_proposals_tenant_status ON change_proposals (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS proposal_row_snapshots (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  pk_set_digest TEXT NOT NULL,
  redacted_diff_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (proposal_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) STRICT;

CREATE TABLE IF NOT EXISTS approval_decisions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reviewer_id TEXT NOT NULL,
  exact_preview_digest TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  artifact_json TEXT,
  reason TEXT NOT NULL,
  consumed_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) STRICT;

CREATE TABLE IF NOT EXISTS execution_records (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  status TEXT NOT NULL,
  receipt_id TEXT,
  affected_row_count INTEGER NOT NULL,
  effect_digest TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) STRICT;

CREATE TABLE IF NOT EXISTS compensation_records (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('UNDO_PENDING', 'UNDONE', 'UNDO_BLOCKED', 'FAILED')),
  changed_columns_json TEXT NOT NULL,
  undo_digest TEXT,
  blocked_reason TEXT,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) STRICT;

CREATE TABLE IF NOT EXISTS idempotency_records (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  action_scope TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, agent_id, action_scope, key_hash),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) STRICT;

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  prev_hash TEXT,
  digest TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, aggregate_id, sequence),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;
CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_events_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;

CREATE TABLE IF NOT EXISTS audit_checkpoints (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  last_event_digest TEXT NOT NULL,
  hmac TEXT NOT NULL,
  storage_ref TEXT NOT NULL,
  exported_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;

CREATE TABLE IF NOT EXISTS outbox_events (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  task_type TEXT NOT NULL,
  delivery_state TEXT NOT NULL CHECK (delivery_state IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_id TEXT,
  epoch INTEGER NOT NULL,
  lease_expires_at TEXT,
  attempts INTEGER NOT NULL,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_outbox_claim ON outbox_events (environment_id, delivery_state, next_attempt_at);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  url TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;
