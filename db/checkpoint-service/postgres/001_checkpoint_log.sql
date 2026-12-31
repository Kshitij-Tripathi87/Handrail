-- Handrail Account B — Independent Checkpoint Service Schema (PostgreSQL 16).
-- Deployed in Account B (Evidence Security Domain), completely isolated from Account A.
-- Stores ONLY opaque leaf commitments, Merkle log sequence state, signed tree heads,
-- version-pinned archive refs, and witness receipts — ZERO tenant IDs or payloads.
BEGIN;

CREATE TABLE IF NOT EXISTS public.checkpoint_log_head (
  log_id text PRIMARY KEY,
  tree_size bigint NOT NULL CHECK (tree_size >= 0),
  root_hash text NOT NULL CHECK (root_hash ~ '^[0-9a-f]{64}$'),
  last_batch_id uuid,
  updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public.checkpoint_batches (
  batch_id uuid PRIMARY KEY,
  log_id text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'RECEIVED', 'DEDUPLICATED', 'APPENDED', 'SIGNED', 'ARCHIVED',
    'WITNESSED', 'ANCHORED', 'SIGN_FAILED', 'ARCHIVE_FAILED',
    'WITNESS_PENDING', 'FORK_DETECTED'
  )),
  previous_tree_size bigint NOT NULL CHECK (previous_tree_size >= 0),
  previous_root_hash text CHECK (previous_root_hash IS NULL OR previous_root_hash ~ '^[0-9a-f]{64}$'),
  tree_size bigint NOT NULL CHECK (tree_size >= 1),
  root_hash text NOT NULL CHECK (root_hash ~ '^[0-9a-f]{64}$'),
  retention_days integer NOT NULL CHECK (retention_days >= 1),
  sth_json jsonb,
  consistency_proof_json jsonb,
  archive_record_json jsonb,
  witness_receipt_json jsonb,
  failure_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  anchored_at timestamptz,
  UNIQUE (log_id, tree_size),
  CONSTRAINT checkpoint_batches_anchored_complete CHECK (
    state <> 'ANCHORED' OR (
      sth_json IS NOT NULL
      AND archive_record_json IS NOT NULL
      AND witness_receipt_json IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_batches_state
  ON public.checkpoint_batches (log_id, state, tree_size ASC);

CREATE TABLE IF NOT EXISTS public.checkpoint_leaves (
  log_id text NOT NULL,
  leaf_index bigint NOT NULL CHECK (leaf_index >= 0),
  batch_id uuid NOT NULL REFERENCES public.checkpoint_batches(batch_id),
  submission_id uuid NOT NULL,
  leaf_hash text NOT NULL CHECK (leaf_hash ~ '^[0-9a-f]{64}$'),
  appended_at timestamptz NOT NULL,
  PRIMARY KEY (log_id, leaf_index),
  UNIQUE (log_id, submission_id)
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_leaves_batch
  ON public.checkpoint_leaves (batch_id, leaf_index ASC);

CREATE TABLE IF NOT EXISTS public.checkpoint_signing_keys (
  kid text PRIMARY KEY,
  key_arn text,
  public_key_pem text NOT NULL,
  purpose text NOT NULL CHECK (purpose = 'evidence_checkpoint'),
  status text NOT NULL CHECK (status IN ('active', 'grace', 'retired', 'revoked')),
  not_before timestamptz,
  not_after timestamptz,
  revoked_at timestamptz,
  compromised_at timestamptz,
  created_at timestamptz NOT NULL
);

COMMIT;
