-- Handrail DRR-1 / R1: Durable Control Plane restart recovery, completion idempotency,
-- late receipt-bearing completion verification, and bounded reaper reconciliation (SQLite STRICT).
-- Parity companion for db/migrations/012_durable_restart_recovery.sql.

CREATE TABLE IF NOT EXISTS edge_completion_idempotency (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  outbox_id TEXT NOT NULL REFERENCES outbox_events(id),
  lease_id TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL CHECK (lease_epoch >= 1),
  proposal_id TEXT NOT NULL REFERENCES change_proposals(id),
  task_type TEXT NOT NULL CHECK (task_type IN ('PREVIEW', 'APPLY', 'UNDO', 'RECONCILE')),
  completion_digest TEXT NOT NULL CHECK (length(completion_digest) = 64),
  response_json TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, outbox_id, lease_epoch),
  UNIQUE (tenant_id, lease_id, lease_epoch)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_edge_completion_idem_proposal
  ON edge_completion_idempotency (tenant_id, proposal_id, accepted_at DESC);

ALTER TABLE outbox_events ADD COLUMN recovery_disposition TEXT
  CHECK (recovery_disposition IS NULL OR recovery_disposition IN (
    'resume_safe', 'receipt_lookup_required', 'readback_required', 'operator_required', 'terminal'
  ));
ALTER TABLE outbox_events ADD COLUMN reconciliation_generation INTEGER NOT NULL DEFAULT 0 CHECK (reconciliation_generation >= 0);
ALTER TABLE outbox_events ADD COLUMN last_recovery_at TEXT;

ALTER TABLE execution_attempts ADD COLUMN stage TEXT;
ALTER TABLE execution_attempts ADD COLUMN last_heartbeat_at TEXT;

ALTER TABLE change_proposals ADD COLUMN operator_intervention_required INTEGER NOT NULL DEFAULT 0 CHECK (operator_intervention_required IN (0, 1));
