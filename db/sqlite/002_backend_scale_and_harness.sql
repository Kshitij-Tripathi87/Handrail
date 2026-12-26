-- Handrail v2 Backend Scale, Execution Attempts & Durable Agent Harness Schema (SQLite STRICT)
-- Engine: sqlite | Parity companion for db/migrations/003_backend_scale_rls_and_harness.sql

ALTER TABLE outbox_events ADD COLUMN lease_token TEXT;
ALTER TABLE outbox_events ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox_events ADD COLUMN dead_letter_reason TEXT;
ALTER TABLE outbox_events ADD COLUMN last_error_code TEXT;
ALTER TABLE outbox_events ADD COLUMN replayed_from_id TEXT;
ALTER TABLE outbox_events ADD COLUMN available_at TEXT;

CREATE INDEX IF NOT EXISTS idx_outbox_claim_v2
  ON outbox_events (tenant_id, environment_id, delivery_state, priority DESC, next_attempt_at ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS evidence_heads (
  tenant_id TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  last_sequence INTEGER NOT NULL,
  last_digest TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, aggregate_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  tokens REAL NOT NULL,
  last_refill_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bucket_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_rate_limit_tenant_updated ON rate_limit_buckets (tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS tenant_quotas (
  tenant_id TEXT NOT NULL,
  max_inflight_proposals INTEGER NOT NULL,
  max_pending_outbox INTEGER NOT NULL,
  max_concurrent_runs INTEGER NOT NULL,
  max_rpm INTEGER NOT NULL,
  max_burst INTEGER NOT NULL,
  max_daily_ai_cost_micros INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;

CREATE TABLE IF NOT EXISTS execution_attempts (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  outbox_id TEXT NOT NULL,
  edge_id TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'leased', 'acked', 'completed', 'failed', 'reconciliation_required', 'dead_letter')),
  verification_status TEXT NOT NULL CHECK (verification_status IN ('attempted', 'executed', 'verified', 'failed', 'reconciliation_required')),
  target_receipt_digest TEXT,
  error_code TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (proposal_id) REFERENCES change_proposals (id),
  FOREIGN KEY (outbox_id) REFERENCES outbox_events (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_exec_attempts_proposal ON execution_attempts (tenant_id, proposal_id, lease_epoch DESC);

CREATE TABLE IF NOT EXISTS delegation_chains (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  root_agent_id TEXT NOT NULL,
  parent_delegation_id TEXT,
  delegate_name TEXT NOT NULL,
  key_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  depth INTEGER NOT NULL,
  max_depth INTEGER NOT NULL,
  scopes_json TEXT NOT NULL,
  allowed_actions_json TEXT NOT NULL,
  max_calls INTEGER NOT NULL,
  used_calls INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (key_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id),
  FOREIGN KEY (root_agent_id) REFERENCES agent_clients (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_delegation_parent ON delegation_chains (tenant_id, parent_delegation_id);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  delegation_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling', 'completed', 'failed', 'expired')),
  objective TEXT NOT NULL,
  allowed_actions_json TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  usage_json TEXT NOT NULL,
  current_step INTEGER NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (environment_id) REFERENCES environments (id),
  FOREIGN KEY (agent_id) REFERENCES agent_clients (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_status ON agent_runs (tenant_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_steps (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  input_redacted_json TEXT NOT NULL,
  output_redacted_json TEXT NOT NULL,
  proposal_id TEXT,
  error_code TEXT,
  duration_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, run_id, step_index),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (run_id) REFERENCES agent_runs (id)
) STRICT;

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  state_digest TEXT NOT NULL,
  snapshot_redacted_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, run_id, step_index),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (run_id) REFERENCES agent_runs (id)
) STRICT;

CREATE TABLE IF NOT EXISTS trajectory_records (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  record_type TEXT NOT NULL,
  payload_redacted_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (run_id) REFERENCES agent_runs (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_trajectory_run_step ON trajectory_records (tenant_id, run_id, step_index);

CREATE TABLE IF NOT EXISTS ai_budget_usage (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  run_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  task_class TEXT NOT NULL,
  data_classification TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  reserved_cost_micros INTEGER NOT NULL,
  settled_cost_micros INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  settled_at TEXT,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_ai_budget_tenant_created ON ai_budget_usage (tenant_id, created_at DESC);
