-- Handrail PR-D2 (ADR-015): Transactional checkpoint outbox and tenant-scoped
-- checkpoint anchor index (PostgreSQL 16, Account A Control Plane).
--
-- Security boundaries:
--  1. checkpoint_outbox commits atomically inside the same transaction as audit_events.
--  2. commitment_nonce (256-bit) and leaf_opening_json remain strictly inside Account A
--     under FORCE ROW LEVEL SECURITY; Account B receives only opaque (checkpoint_id, leaf_hash).
--  3. checkpoint_anchors enforces a database-level invariant that anchored=true requires
--     state='ANCHORED', signed tree head, inclusion proof, version-pinned archive record,
--     and verified witness receipt.
BEGIN;

CREATE TABLE IF NOT EXISTS public.checkpoint_outbox (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  aggregate_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 1),
  event_id uuid NOT NULL,
  event_digest text NOT NULL CHECK (event_digest ~ '^[0-9a-f]{64}$'),
  hash_version text NOT NULL CHECK (hash_version IN ('v1', 'v2')),
  commitment_nonce text NOT NULL CHECK (commitment_nonce ~ '^[0-9a-f]{64}$'),
  leaf_hash text NOT NULL CHECK (leaf_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'DISPATCHED', 'ACKNOWLEDGED', 'DEGRADED_UNWITNESSED', 'FAILED')),
  coalesced_into_id uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  dispatched_at timestamptz,
  acknowledged_at timestamptz,
  UNIQUE (tenant_id, aggregate_id, sequence),
  UNIQUE (leaf_hash)
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_outbox_dispatch
  ON public.checkpoint_outbox (tenant_id, status, next_attempt_at, aggregate_id, sequence);

CREATE TABLE IF NOT EXISTS public.checkpoint_anchors (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  aggregate_id uuid NOT NULL,
  covered_from_sequence bigint NOT NULL CHECK (covered_from_sequence >= 1),
  covered_to_sequence bigint NOT NULL CHECK (covered_to_sequence >= covered_from_sequence),
  checkpoint_id uuid NOT NULL REFERENCES public.checkpoint_outbox(id),
  batch_id uuid NOT NULL,
  log_id text NOT NULL,
  leaf_index bigint NOT NULL CHECK (leaf_index >= 0),
  leaf_hash text NOT NULL CHECK (leaf_hash ~ '^[0-9a-f]{64}$'),
  tree_size bigint NOT NULL CHECK (tree_size >= 1),
  root_hash text NOT NULL CHECK (root_hash ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN (
    'RECEIVED', 'DEDUPLICATED', 'APPENDED', 'SIGNED', 'ARCHIVED',
    'WITNESSED', 'ANCHORED', 'SIGN_FAILED', 'ARCHIVE_FAILED',
    'WITNESS_PENDING', 'FORK_DETECTED'
  )),
  anchored boolean NOT NULL DEFAULT false,
  leaf_opening_json jsonb NOT NULL,
  sth_json jsonb,
  inclusion_proof_json jsonb,
  consistency_proof_json jsonb,
  archive_record_json jsonb,
  witness_receipt_json jsonb,
  failure_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  anchored_at timestamptz,
  UNIQUE (tenant_id, checkpoint_id),
  CONSTRAINT checkpoint_anchors_anchored_invariant CHECK (
    anchored = false OR (
      state = 'ANCHORED'
      AND sth_json IS NOT NULL
      AND inclusion_proof_json IS NOT NULL
      AND archive_record_json IS NOT NULL
      AND witness_receipt_json IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_anchors_tenant_agg
  ON public.checkpoint_anchors (tenant_id, aggregate_id, covered_to_sequence DESC);

DO $$
DECLARE
  tbl text;
  rls_tables text[] := ARRAY['checkpoint_outbox', 'checkpoint_anchors'];
BEGIN
  FOREACH tbl IN ARRAY rls_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS handrail_tenant_isolation ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY handrail_tenant_isolation ON public.%I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl
    );
  END LOOP;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.checkpoint_outbox TO handrail_cp_runtime;
    GRANT SELECT, INSERT, UPDATE ON public.checkpoint_anchors TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
