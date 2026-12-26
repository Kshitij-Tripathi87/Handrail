-- Handrail v2 Backend Scale, FORCE RLS, Execution Attempts & Durable Agent Harness Migration (PostgreSQL 16)
-- Companion ADRs: ADR-009, ADR-010, ADR-011, ADR-012, ADR-013.

-- 1. Composite (tenant_id, id) unique indexes for tenant-aware foreign keys
CREATE UNIQUE INDEX IF NOT EXISTS uq_environments_tenant_id ON environments (tenant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_clients_tenant_id ON agent_clients (tenant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_change_proposals_tenant_id ON change_proposals (tenant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_outbox_events_tenant_id ON outbox_events (tenant_id, id);

-- 2. Extend outbox_events with lease_token fencing, priority, and DLQ metadata
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS lease_token text;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS priority bigint NOT NULL DEFAULT 0;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS dead_letter_reason text;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS last_error_code text;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS replayed_from_id uuid;
ALTER TABLE outbox_events ADD COLUMN IF NOT EXISTS available_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_outbox_claim_v2
  ON outbox_events (tenant_id, environment_id, delivery_state, priority DESC, next_attempt_at ASC, created_at ASC);

-- 3. Serialized per-aggregate evidence heads (Fixes D2 audit sequence race under READ COMMITTED)
CREATE TABLE IF NOT EXISTS evidence_heads (
  tenant_id uuid NOT NULL,
  aggregate_id uuid NOT NULL,
  last_sequence bigint NOT NULL,
  last_digest text,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, aggregate_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

-- Backfill heads for any pre-existing audit_events rows
INSERT INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
SELECT DISTINCT ON (tenant_id, aggregate_id)
  tenant_id, aggregate_id, sequence, digest, occurred_at
FROM audit_events
ORDER BY tenant_id, aggregate_id, sequence DESC
ON CONFLICT (tenant_id, aggregate_id) DO NOTHING;

-- 4. PostgreSQL distributed token-bucket rate limiting (Fixes D6)
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key text NOT NULL,
  tenant_id uuid NOT NULL,
  tokens double precision NOT NULL,
  last_refill_ms bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (bucket_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_tenant_updated ON rate_limit_buckets (tenant_id, updated_at);

-- 5. Per-tenant quotas and noisy-neighbor caps
CREATE TABLE IF NOT EXISTS tenant_quotas (
  tenant_id uuid NOT NULL,
  max_inflight_proposals bigint NOT NULL,
  max_pending_outbox bigint NOT NULL,
  max_concurrent_runs bigint NOT NULL,
  max_rpm bigint NOT NULL,
  max_burst bigint NOT NULL,
  max_daily_ai_cost_micros bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);

-- 6. Execution attempts & evidence verification separation (Machines #3 and #4, ADR-011)
CREATE TABLE IF NOT EXISTS execution_attempts (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  outbox_id uuid NOT NULL,
  edge_id text NOT NULL,
  lease_id uuid NOT NULL,
  lease_token text NOT NULL,
  lease_epoch bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'leased', 'acked', 'completed', 'failed', 'reconciliation_required', 'dead_letter')),
  verification_status text NOT NULL CHECK (verification_status IN ('attempted', 'executed', 'verified', 'failed', 'reconciliation_required')),
  target_receipt_digest text,
  error_code text,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (tenant_id, proposal_id) REFERENCES change_proposals (tenant_id, id),
  FOREIGN KEY (tenant_id, outbox_id) REFERENCES outbox_events (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_exec_attempts_proposal ON execution_attempts (tenant_id, proposal_id, lease_epoch DESC);

-- 7. Attenuated sub-agent delegation chains (Phase 3)
CREATE TABLE IF NOT EXISTS delegation_chains (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  root_agent_id uuid NOT NULL,
  parent_delegation_id uuid,
  delegate_name text NOT NULL,
  key_id text NOT NULL,
  token_hash text NOT NULL,
  depth bigint NOT NULL,
  max_depth bigint NOT NULL,
  scopes_json jsonb NOT NULL,
  allowed_actions_json jsonb NOT NULL,
  max_calls bigint NOT NULL,
  used_calls bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (key_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (tenant_id, environment_id) REFERENCES environments (tenant_id, id),
  FOREIGN KEY (tenant_id, root_agent_id) REFERENCES agent_clients (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_delegation_parent ON delegation_chains (tenant_id, parent_delegation_id);

-- 8. Durable multi-step agent runs, steps, checkpoints, and trajectories (Machine #2, ADR-011)
CREATE TABLE IF NOT EXISTS agent_runs (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  delegation_id uuid,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling', 'completed', 'failed', 'expired')),
  objective text NOT NULL,
  allowed_actions_json jsonb NOT NULL,
  limits_json jsonb NOT NULL,
  usage_json jsonb NOT NULL,
  current_step bigint NOT NULL,
  cancel_requested boolean NOT NULL DEFAULT false,
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (tenant_id, environment_id) REFERENCES environments (tenant_id, id),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES agent_clients (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_status ON agent_runs (tenant_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_steps (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_index bigint NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  input_redacted_json jsonb NOT NULL,
  output_redacted_json jsonb NOT NULL,
  proposal_id uuid,
  error_code text,
  duration_ms bigint NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, run_id, step_index),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_index bigint NOT NULL,
  state_digest text NOT NULL,
  snapshot_redacted_json jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, run_id, step_index),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS trajectory_records (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step_index bigint NOT NULL,
  record_type text NOT NULL,
  payload_redacted_json jsonb NOT NULL,
  digest text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES agent_runs (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_trajectory_run_step ON trajectory_records (tenant_id, run_id, step_index);

-- 9. Reserve-then-settle AI model budget accounting (ADR-013)
CREATE TABLE IF NOT EXISTS ai_budget_usage (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  run_id uuid,
  provider text NOT NULL,
  model text NOT NULL,
  task_class text NOT NULL,
  data_classification text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  reserved_cost_micros bigint NOT NULL,
  settled_cost_micros bigint NOT NULL,
  input_tokens bigint NOT NULL,
  output_tokens bigint NOT NULL,
  latency_ms bigint NOT NULL,
  created_at timestamptz NOT NULL,
  settled_at timestamptz,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id)
);
CREATE INDEX IF NOT EXISTS idx_ai_budget_tenant_created ON ai_budget_usage (tenant_id, created_at DESC);

-- 10. Database-enforced FORCE ROW LEVEL SECURITY across all 27 tenant-owned tables (ADR-010)
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'environments',
    'users',
    'agent_clients',
    'edge_gateways',
    'db_connections',
    'action_definitions',
    'policy_versions',
    'change_proposals',
    'proposal_row_snapshots',
    'approval_decisions',
    'execution_records',
    'compensation_records',
    'idempotency_records',
    'audit_events',
    'audit_checkpoints',
    'outbox_events',
    'webhook_subscriptions',
    'evidence_heads',
    'rate_limit_buckets',
    'tenant_quotas',
    'execution_attempts',
    'delegation_chains',
    'agent_runs',
    'agent_steps',
    'agent_checkpoints',
    'trajectory_records',
    'ai_budget_usage'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS handrail_tenant_isolation ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY handrail_tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl
    );
  END LOOP;
END
$$;

-- 11. Minimal SECURITY DEFINER pre-auth & worker discovery functions (ADR-010)
CREATE OR REPLACE FUNCTION handrail_lookup_agent_by_key_id(p_key_id text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  environment_id uuid,
  client_id text,
  key_id text,
  token_hash text,
  audience text,
  scopes_json jsonb,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT a.id, a.tenant_id, a.environment_id, a.client_id, a.key_id, a.token_hash,
         a.audience, a.scopes_json, a.expires_at, a.revoked_at, a.created_at
  FROM public.agent_clients a
  WHERE a.key_id = p_key_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION handrail_lookup_delegation_by_key_id(p_key_id text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  environment_id uuid,
  root_agent_id uuid,
  parent_delegation_id uuid,
  delegate_name text,
  key_id text,
  token_hash text,
  depth bigint,
  max_depth bigint,
  scopes_json jsonb,
  allowed_actions_json jsonb,
  max_calls bigint,
  used_calls bigint,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT d.id, d.tenant_id, d.environment_id, d.root_agent_id, d.parent_delegation_id,
         d.delegate_name, d.key_id, d.token_hash, d.depth, d.max_depth,
         d.scopes_json, d.allowed_actions_json, d.max_calls, d.used_calls,
         d.expires_at, d.revoked_at, d.created_at
  FROM public.delegation_chains d
  WHERE d.key_id = p_key_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION handrail_list_active_tenant_ids()
RETURNS TABLE (id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT t.id FROM public.tenants t WHERE t.status = 'active';
$$;

-- 12. Restrict function execution and grant runtime privileges if handrail_cp_runtime exists
REVOKE ALL ON FUNCTION handrail_lookup_agent_by_key_id(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION handrail_lookup_delegation_by_key_id(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION handrail_list_active_tenant_ids() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION handrail_lookup_agent_by_key_id(text) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION handrail_lookup_delegation_by_key_id(text) TO handrail_cp_runtime;
    GRANT EXECUTE ON FUNCTION handrail_list_active_tenant_ids() TO handrail_cp_runtime;
  END IF;
END
$$;
