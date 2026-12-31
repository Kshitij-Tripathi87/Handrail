-- Handrail DRR-1 / R1: Durable Control Plane restart recovery, completion idempotency,
-- late receipt-bearing completion verification, and bounded reaper reconciliation.
--
-- Safety invariants:
--  1. edge_completion_idempotency enforces atomic per-(tenant_id, outbox_id, lease_epoch)
--     idempotency so lost HTTP responses after commit replay deterministically without
--     duplicating proposal transitions, execution records, or audit events, while conflicting
--     payloads under the same key fail closed with 409 IDEMPOTENCY_CONFLICT.
--  2. Additive recovery columns default conservatively (fail-closed) and never alter
--     environment write_enabled, shadow-only boundaries, RBAC, or Gate G7.
--  3. FORCE ROW LEVEL SECURITY applies to edge_completion_idempotency.
BEGIN;

CREATE TABLE IF NOT EXISTS public.edge_completion_idempotency (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  outbox_id uuid NOT NULL REFERENCES public.outbox_events(id),
  lease_id uuid NOT NULL,
  lease_epoch integer NOT NULL CHECK (lease_epoch >= 1),
  proposal_id uuid NOT NULL REFERENCES public.change_proposals(id),
  task_type text NOT NULL CHECK (task_type IN ('PREVIEW', 'APPLY', 'UNDO', 'RECONCILE')),
  completion_digest text NOT NULL CHECK (completion_digest ~ '^[0-9a-f]{64}$'),
  response_json jsonb NOT NULL,
  accepted_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, outbox_id, lease_epoch),
  UNIQUE (tenant_id, lease_id, lease_epoch)
);

CREATE INDEX IF NOT EXISTS idx_edge_completion_idem_proposal
  ON public.edge_completion_idempotency (tenant_id, proposal_id, accepted_at DESC);

ALTER TABLE public.outbox_events
  ADD COLUMN IF NOT EXISTS recovery_disposition text
    CHECK (recovery_disposition IS NULL OR recovery_disposition IN (
      'resume_safe', 'receipt_lookup_required', 'readback_required', 'operator_required', 'terminal'
    )),
  ADD COLUMN IF NOT EXISTS reconciliation_generation integer NOT NULL DEFAULT 0 CHECK (reconciliation_generation >= 0),
  ADD COLUMN IF NOT EXISTS last_recovery_at timestamptz;

ALTER TABLE public.execution_attempts
  ADD COLUMN IF NOT EXISTS stage text,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;

ALTER TABLE public.change_proposals
  ADD COLUMN IF NOT EXISTS operator_intervention_required boolean NOT NULL DEFAULT false;

ALTER TABLE public.edge_completion_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.edge_completion_idempotency FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.edge_completion_idempotency;
CREATE POLICY handrail_tenant_isolation ON public.edge_completion_idempotency
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT ON public.edge_completion_idempotency TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
