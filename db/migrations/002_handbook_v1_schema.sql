-- Handrail v1 Control Plane Schema (PostgreSQL)
-- Engine: postgres | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS organizations (
  id uuid NOT NULL,
  name text NOT NULL,
  region text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS tenants (
  id uuid NOT NULL,
  organization_id uuid NOT NULL,
  isolation_mode text NOT NULL,
  retention_days bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (organization_id) REFERENCES organizations (id)
);

CREATE TABLE IF NOT EXISTS environments (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  name text NOT NULL,
  write_enabled boolean NOT NULL,
  kill_switch_state boolean NOT NULL,
  kill_switch_reason text,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE TABLE IF NOT EXISTS users (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  external_subject text NOT NULL,
  role text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'disabled')),
  mfa_verified boolean NOT NULL,
  password_hash text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, external_subject),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE TABLE IF NOT EXISTS agent_clients (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  client_id text NOT NULL,
  key_id text NOT NULL,
  token_hash text NOT NULL,
  audience text NOT NULL,
  scopes_json jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (key_id),
  UNIQUE (tenant_id, client_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
);

CREATE TABLE IF NOT EXISTS edge_gateways (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  edge_name text NOT NULL,
  bundle_version bigint NOT NULL,
  last_heartbeat_at timestamptz,
  status text NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
);

CREATE TABLE IF NOT EXISTS db_connections (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  connection_name text NOT NULL,
  engine text NOT NULL CHECK (engine IN ('postgres', 'mysql', 'sqlite')),
  tls_mode text NOT NULL,
  allowed_schemas_json jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, environment_id, connection_name),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
);

CREATE TABLE IF NOT EXISTS action_definitions (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  action_name text NOT NULL,
  version bigint NOT NULL,
  definition_json jsonb NOT NULL,
  max_rows bigint NOT NULL,
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, action_name, version),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE TABLE IF NOT EXISTS policy_versions (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  version bigint NOT NULL,
  digest text NOT NULL,
  rules_json jsonb NOT NULL,
  signature text NOT NULL,
  kid text NOT NULL,
  valid_until timestamptz NOT NULL,
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, environment_id, version),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id)
);

CREATE TABLE IF NOT EXISTS signing_keys (
  kid text NOT NULL,
  public_key_pem text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'grace', 'retired')),
  not_after timestamptz,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (kid)
);

CREATE TABLE IF NOT EXISTS change_proposals (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  action_name text NOT NULL,
  action_version bigint NOT NULL,
  policy_version_id uuid NOT NULL,
  policy_version bigint NOT NULL,
  policy_digest text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('shadow', 'live')),
  status text NOT NULL,
  terminal_reason text,
  decision_source text,
  reconciliation_required boolean NOT NULL,
  reconciliation_attempts bigint NOT NULL,
  parameters_json jsonb NOT NULL,
  request_digest text NOT NULL,
  preview_digest text,
  target_set_digest text,
  idempotency_key_hash text NOT NULL,
  reason text NOT NULL,
  revision bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  undo_expires_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id),
  FOREIGN KEY (agent_id) REFERENCES agent_clients (id),
  FOREIGN KEY (policy_version_id) REFERENCES policy_versions (id)
);
CREATE INDEX IF NOT EXISTS idx_proposals_tenant_status ON change_proposals (tenant_id, status, created_at);

CREATE TABLE IF NOT EXISTS proposal_row_snapshots (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  row_count bigint NOT NULL,
  pk_set_digest text NOT NULL,
  redacted_diff_json jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (proposal_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
);

CREATE TABLE IF NOT EXISTS approval_decisions (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reviewer_id uuid NOT NULL,
  exact_preview_digest text NOT NULL,
  policy_version bigint NOT NULL,
  artifact_json jsonb,
  reason text NOT NULL,
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
);

CREATE TABLE IF NOT EXISTS execution_records (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  lease_id uuid NOT NULL,
  epoch bigint NOT NULL,
  status text NOT NULL,
  receipt_id text,
  affected_row_count bigint NOT NULL,
  effect_digest text,
  error_code text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
);

CREATE TABLE IF NOT EXISTS compensation_records (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('UNDO_PENDING', 'UNDONE', 'UNDO_BLOCKED', 'FAILED')),
  changed_columns_json jsonb NOT NULL,
  undo_digest text,
  blocked_reason text,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
);

CREATE TABLE IF NOT EXISTS idempotency_records (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  action_scope text NOT NULL,
  key_hash text NOT NULL,
  request_fingerprint text NOT NULL,
  proposal_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, agent_id, action_scope, key_hash),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  aggregate_id uuid NOT NULL,
  sequence bigint NOT NULL,
  event_type text NOT NULL,
  actor_id text NOT NULL,
  actor_role text NOT NULL,
  payload_json jsonb NOT NULL,
  prev_hash text,
  digest text NOT NULL,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, aggregate_id, sequence),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);
CREATE OR REPLACE FUNCTION handrail_prevent_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END; $$;
DROP TRIGGER IF EXISTS audit_events_no_update ON audit_events;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION handrail_prevent_mutation();

CREATE TABLE IF NOT EXISTS audit_checkpoints (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  aggregate_id uuid NOT NULL,
  last_seq bigint NOT NULL,
  last_event_digest text NOT NULL,
  hmac text NOT NULL,
  storage_ref text NOT NULL,
  exported_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  task_type text NOT NULL,
  delivery_state text NOT NULL CHECK (delivery_state IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_id uuid,
  epoch bigint NOT NULL,
  lease_expires_at timestamptz,
  attempts bigint NOT NULL,
  next_attempt_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id)
);
CREATE INDEX IF NOT EXISTS idx_outbox_claim ON outbox_events (environment_id, delivery_state, next_attempt_at);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  url text NOT NULL,
  secret_hash text NOT NULL,
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);
