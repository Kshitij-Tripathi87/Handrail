-- Handrail Account B — Independent Checkpoint Service Schema (SQLite STRICT).
-- Completely isolated from Account A Control Plane database.
-- Stores ONLY opaque leaf commitments, Merkle sequence state, signed tree heads,
-- version-pinned archive refs, and witness receipts — ZERO tenant IDs or payloads.

CREATE TABLE IF NOT EXISTS checkpoint_log_head (
  log_id TEXT NOT NULL PRIMARY KEY,
  tree_size INTEGER NOT NULL CHECK (tree_size >= 0),
  root_hash TEXT NOT NULL CHECK (length(root_hash) = 64),
  last_batch_id TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS checkpoint_batches (
  batch_id TEXT NOT NULL PRIMARY KEY,
  log_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'RECEIVED', 'DEDUPLICATED', 'APPENDED', 'SIGNED', 'ARCHIVED',
    'WITNESSED', 'ANCHORED', 'SIGN_FAILED', 'ARCHIVE_FAILED',
    'WITNESS_PENDING', 'FORK_DETECTED'
  )),
  previous_tree_size INTEGER NOT NULL CHECK (previous_tree_size >= 0),
  previous_root_hash TEXT CHECK (previous_root_hash IS NULL OR length(previous_root_hash) = 64),
  tree_size INTEGER NOT NULL CHECK (tree_size >= 1),
  root_hash TEXT NOT NULL CHECK (length(root_hash) = 64),
  retention_days INTEGER NOT NULL CHECK (retention_days >= 1),
  sth_json TEXT,
  consistency_proof_json TEXT,
  archive_record_json TEXT,
  witness_receipt_json TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  anchored_at TEXT,
  UNIQUE (log_id, tree_size),
  CHECK (
    state != 'ANCHORED' OR (
      sth_json IS NOT NULL
      AND archive_record_json IS NOT NULL
      AND witness_receipt_json IS NOT NULL
    )
  )
) STRICT;

CREATE INDEX IF NOT EXISTS idx_checkpoint_batches_state
  ON checkpoint_batches (log_id, state, tree_size ASC);

CREATE TABLE IF NOT EXISTS checkpoint_leaves (
  log_id TEXT NOT NULL,
  leaf_index INTEGER NOT NULL CHECK (leaf_index >= 0),
  batch_id TEXT NOT NULL REFERENCES checkpoint_batches(batch_id),
  submission_id TEXT NOT NULL,
  leaf_hash TEXT NOT NULL CHECK (length(leaf_hash) = 64),
  appended_at TEXT NOT NULL,
  PRIMARY KEY (log_id, leaf_index),
  UNIQUE (log_id, submission_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_checkpoint_leaves_batch
  ON checkpoint_leaves (batch_id, leaf_index ASC);

CREATE TABLE IF NOT EXISTS checkpoint_signing_keys (
  kid TEXT NOT NULL PRIMARY KEY,
  key_arn TEXT,
  public_key_pem TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose = 'evidence_checkpoint'),
  status TEXT NOT NULL CHECK (status IN ('active', 'grace', 'retired', 'revoked')),
  not_before TEXT,
  not_after TEXT,
  revoked_at TEXT,
  compromised_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
