-- Handrail PR-D2 (ADR-015): Transactional checkpoint outbox and tenant-scoped
-- checkpoint anchor index (SQLite STRICT).
-- Parity companion for db/migrations/011_checkpoint_outbox_and_anchors.sql.

CREATE TABLE IF NOT EXISTS checkpoint_outbox (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  aggregate_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  event_id TEXT NOT NULL,
  event_digest TEXT NOT NULL CHECK (length(event_digest) = 64),
  hash_version TEXT NOT NULL CHECK (hash_version IN ('v1', 'v2')),
  commitment_nonce TEXT NOT NULL CHECK (length(commitment_nonce) = 64),
  leaf_hash TEXT NOT NULL CHECK (length(leaf_hash) = 64),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'DISPATCHED', 'ACKNOWLEDGED', 'DEGRADED_UNWITNESSED', 'FAILED')),
  coalesced_into_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  dispatched_at TEXT,
  acknowledged_at TEXT,
  UNIQUE (tenant_id, aggregate_id, sequence),
  UNIQUE (leaf_hash)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_checkpoint_outbox_dispatch
  ON checkpoint_outbox (tenant_id, status, next_attempt_at, aggregate_id, sequence);

CREATE TABLE IF NOT EXISTS checkpoint_anchors (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  aggregate_id TEXT NOT NULL,
  covered_from_sequence INTEGER NOT NULL CHECK (covered_from_sequence >= 1),
  covered_to_sequence INTEGER NOT NULL CHECK (covered_to_sequence >= covered_from_sequence),
  checkpoint_id TEXT NOT NULL REFERENCES checkpoint_outbox(id),
  batch_id TEXT NOT NULL,
  log_id TEXT NOT NULL,
  leaf_index INTEGER NOT NULL CHECK (leaf_index >= 0),
  leaf_hash TEXT NOT NULL CHECK (length(leaf_hash) = 64),
  tree_size INTEGER NOT NULL CHECK (tree_size >= 1),
  root_hash TEXT NOT NULL CHECK (length(root_hash) = 64),
  state TEXT NOT NULL CHECK (state IN (
    'RECEIVED', 'DEDUPLICATED', 'APPENDED', 'SIGNED', 'ARCHIVED',
    'WITNESSED', 'ANCHORED', 'SIGN_FAILED', 'ARCHIVE_FAILED',
    'WITNESS_PENDING', 'FORK_DETECTED'
  )),
  anchored INTEGER NOT NULL DEFAULT 0 CHECK (anchored IN (0, 1)),
  leaf_opening_json TEXT NOT NULL,
  sth_json TEXT,
  inclusion_proof_json TEXT,
  consistency_proof_json TEXT,
  archive_record_json TEXT,
  witness_receipt_json TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  anchored_at TEXT,
  UNIQUE (tenant_id, checkpoint_id),
  CHECK (
    anchored = 0 OR (
      state = 'ANCHORED'
      AND sth_json IS NOT NULL
      AND inclusion_proof_json IS NOT NULL
      AND archive_record_json IS NOT NULL
      AND witness_receipt_json IS NOT NULL
    )
  )
) STRICT;

CREATE INDEX IF NOT EXISTS idx_checkpoint_anchors_tenant_agg
  ON checkpoint_anchors (tenant_id, aggregate_id, covered_to_sequence DESC);
