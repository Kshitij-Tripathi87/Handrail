-- Handrail PR-D1 (ADR-015): Versioned audit-event hashing (handrail.audit-event.v2)
-- and signing-key purpose / revocation lifecycle metadata (PostgreSQL 16).
-- Numbered 010 to remain conflict-free with open PR #24 (009_durable_billing_and_seat_caps.sql).
-- Metadata-only ADD COLUMN on audit_events preserves the append-only BEFORE UPDATE/DELETE trigger.
BEGIN;

ALTER TABLE public.audit_events
  ADD COLUMN IF NOT EXISTS hash_version text NOT NULL DEFAULT 'v1'
  CHECK (hash_version IN ('v1', 'v2'));

ALTER TABLE public.evidence_heads
  ADD COLUMN IF NOT EXISTS last_hash_version text NOT NULL DEFAULT 'v1'
  CHECK (last_hash_version IN ('v1', 'v2'));

ALTER TABLE public.signing_keys
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'approval'
  CHECK (purpose IN ('approval', 'policy', 'evidence_checkpoint'));

ALTER TABLE public.signing_keys
  ADD COLUMN IF NOT EXISTS not_before timestamptz;

ALTER TABLE public.signing_keys
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

ALTER TABLE public.signing_keys
  ADD COLUMN IF NOT EXISTS compromised_at timestamptz;

ALTER TABLE public.signing_keys
  ADD COLUMN IF NOT EXISTS revocation_reason text;

DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'signing_keys'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
      AND pg_get_constraintdef(c.oid) NOT ILIKE '%compromised_at%'
  LOOP
    EXECUTE format('ALTER TABLE public.signing_keys DROP CONSTRAINT %I', con.conname);
  END LOOP;

  ALTER TABLE public.signing_keys
    ADD CONSTRAINT signing_keys_status_check
    CHECK (status IN ('active', 'grace', 'retired', 'revoked'));

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'signing_keys'
      AND c.conname = 'signing_keys_valid_window_check'
  ) THEN
    ALTER TABLE public.signing_keys
      ADD CONSTRAINT signing_keys_valid_window_check
      CHECK (not_before IS NULL OR not_after IS NULL OR not_before <= not_after);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'signing_keys'
      AND c.conname = 'signing_keys_compromised_revoked_check'
  ) THEN
    ALTER TABLE public.signing_keys
      ADD CONSTRAINT signing_keys_compromised_revoked_check
      CHECK (compromised_at IS NULL OR status = 'revoked');
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_signing_keys_purpose_status
  ON public.signing_keys (purpose, status);

CREATE OR REPLACE FUNCTION public.handrail_prevent_audit_hash_downgrade()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.hash_version = 'v1' AND (
    EXISTS (
      SELECT 1
      FROM public.evidence_heads
      WHERE tenant_id = NEW.tenant_id
        AND aggregate_id = NEW.aggregate_id
        AND last_hash_version = 'v2'
    )
    OR EXISTS (
      SELECT 1
      FROM public.audit_events
      WHERE tenant_id = NEW.tenant_id
        AND aggregate_id = NEW.aggregate_id
        AND hash_version = 'v2'
    )
  ) THEN
    RAISE EXCEPTION 'audit_events hash_version downgrade from v2 to v1 is forbidden'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_events_no_v2_downgrade ON public.audit_events;
CREATE TRIGGER audit_events_no_v2_downgrade
  BEFORE INSERT ON public.audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.handrail_prevent_audit_hash_downgrade();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.signing_keys TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
