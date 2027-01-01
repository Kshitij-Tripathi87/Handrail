-- 017_agent_run_checkpoint_recovery.sql
-- WP-R3: Durable Agent-Run Leasing, Step Attempts, and Versioned Checkpoint Recovery (SQLite parity)

ALTER TABLE agent_runs ADD COLUMN lease_owner_id TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN lease_token_hash TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN lease_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_runs ADD COLUMN lease_expires_at TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN last_heartbeat_at TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN recovery_state TEXT NOT NULL DEFAULT 'none'
  CHECK (recovery_state IN ('none', 'recovering', 'operator_required', 'incompatible_checkpoint', 'cancelling_recovery'));
ALTER TABLE agent_runs ADD COLUMN runtime_version TEXT NOT NULL DEFAULT '1.0.0';
ALTER TABLE agent_runs ADD COLUMN checkpoint_schema_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agent_runs ADD COLUMN last_checkpoint_id TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN last_checkpoint_digest TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN recovery_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_runs ADD COLUMN next_recovery_at TEXT NULL;
ALTER TABLE agent_runs ADD COLUMN last_recovery_error TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_runs_recovery_lease
  ON agent_runs (tenant_id, status, lease_expires_at);

ALTER TABLE agent_checkpoints ADD COLUMN checkpoint_schema_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agent_checkpoints ADD COLUMN runtime_version TEXT NOT NULL DEFAULT '1.0.0';
ALTER TABLE agent_checkpoints ADD COLUMN prev_checkpoint_digest TEXT NULL;
ALTER TABLE agent_checkpoints ADD COLUMN envelope_digest TEXT NULL;
ALTER TABLE agent_checkpoints ADD COLUMN current_node_id TEXT NULL;
ALTER TABLE agent_checkpoints ADD COLUMN next_node_id TEXT NULL;

CREATE TABLE IF NOT EXISTS agent_step_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 256),
  lease_epoch INTEGER NOT NULL CHECK (lease_epoch >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('model', 'tool', 'proposal', 'checkpoint', 'system')),
  side_effect_capable INTEGER NOT NULL DEFAULT 0 CHECK (side_effect_capable IN (0, 1)),
  input_digest TEXT NOT NULL CHECK (length(input_digest) BETWEEN 8 AND 128),
  input_redacted_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (
    status IN (
      'started',
      'provider_call_started',
      'response_received',
      'committed',
      'failed',
      'provider_call_unknown',
      'unknown'
    )
  ),
  provider TEXT NULL,
  model TEXT NULL,
  provider_request_key TEXT NULL,
  budget_reservation_id TEXT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost_micros INTEGER NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  external_proposal_id TEXT NULL,
  external_operation_ref TEXT NULL,
  recovery_disposition TEXT NULL CHECK (
    recovery_disposition IS NULL OR
    recovery_disposition IN ('retry_safe', 'reconcile_external', 'operator_required', 'aborted')
  ),
  error_code TEXT NULL,
  error_message TEXT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NULL,
  UNIQUE (tenant_id, run_id, step_index, attempt_number),
  UNIQUE (tenant_id, run_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (run_id) REFERENCES agent_runs (id)
);

CREATE INDEX IF NOT EXISTS idx_agent_step_attempts_run_step
  ON agent_step_attempts (tenant_id, run_id, step_index, attempt_number DESC);

CREATE INDEX IF NOT EXISTS idx_agent_step_attempts_status
  ON agent_step_attempts (tenant_id, run_id, status);
