-- 019_agent_run_checkpoint_recovery.sql
-- WP-R3: Durable Agent-Run Leasing, Step Attempts, and Versioned Checkpoint Recovery
-- Strictly preserves FORCE ROW LEVEL SECURITY (app.tenant_id) and least-privilege grants.
BEGIN;

-- 1. Additive lease, fencing, version, and recovery metadata on agent_runs (C1)
ALTER TABLE public.agent_runs
  ADD COLUMN IF NOT EXISTS lease_owner_id text NULL,
  ADD COLUMN IF NOT EXISTS lease_token_hash text NULL,
  ADD COLUMN IF NOT EXISTS lease_epoch bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS recovery_state text NOT NULL DEFAULT 'none'
    CHECK (recovery_state IN ('none', 'recovering', 'operator_required', 'incompatible_checkpoint', 'cancelling_recovery')),
  ADD COLUMN IF NOT EXISTS runtime_version text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS checkpoint_schema_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_checkpoint_id uuid NULL,
  ADD COLUMN IF NOT EXISTS last_checkpoint_digest text NULL,
  ADD COLUMN IF NOT EXISTS recovery_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_recovery_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_recovery_error text NULL;

CREATE INDEX IF NOT EXISTS idx_agent_runs_recovery_lease
  ON public.agent_runs (tenant_id, status, lease_expires_at);

-- 2. Additive versioned resume envelope & hash-chain metadata on agent_checkpoints (C4)
ALTER TABLE public.agent_checkpoints
  ADD COLUMN IF NOT EXISTS checkpoint_schema_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS runtime_version text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS prev_checkpoint_digest text NULL,
  ADD COLUMN IF NOT EXISTS envelope_digest text NULL,
  ADD COLUMN IF NOT EXISTS current_node_id text NULL,
  ADD COLUMN IF NOT EXISTS next_node_id text NULL;

-- 3. Separate logical steps from step execution attempts (C3 + C6)
CREATE TABLE IF NOT EXISTS public.agent_step_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_index bigint NOT NULL CHECK (step_index >= 0),
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 256),
  lease_epoch bigint NOT NULL CHECK (lease_epoch >= 1),
  kind text NOT NULL CHECK (kind IN ('model', 'tool', 'proposal', 'checkpoint', 'system')),
  side_effect_capable boolean NOT NULL DEFAULT false,
  input_digest text NOT NULL CHECK (length(input_digest) BETWEEN 8 AND 128),
  input_redacted_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (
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
  provider text NULL,
  model text NULL,
  provider_request_key text NULL,
  budget_reservation_id uuid NULL,
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost_micros bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  external_proposal_id uuid NULL,
  external_operation_ref text NULL,
  recovery_disposition text NULL CHECK (
    recovery_disposition IS NULL OR
    recovery_disposition IN ('retry_safe', 'reconcile_external', 'operator_required', 'aborted')
  ),
  error_code text NULL,
  error_message text NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NULL,
  UNIQUE (tenant_id, run_id, step_index, attempt_number),
  UNIQUE (tenant_id, run_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, run_id) REFERENCES public.agent_runs (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_agent_step_attempts_run_step
  ON public.agent_step_attempts (tenant_id, run_id, step_index, attempt_number DESC);

CREATE INDEX IF NOT EXISTS idx_agent_step_attempts_status
  ON public.agent_step_attempts (tenant_id, run_id, status);

ALTER TABLE public.agent_step_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_step_attempts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS handrail_tenant_isolation ON public.agent_step_attempts;
CREATE POLICY handrail_tenant_isolation ON public.agent_step_attempts
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_step_attempts TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
