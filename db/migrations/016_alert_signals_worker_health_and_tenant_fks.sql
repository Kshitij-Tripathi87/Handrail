-- 016_alert_signals_worker_health_and_tenant_fks.sql
-- PR-G Pilot Readiness (PostgreSQL 16):
--  1. Adds composite tenant-aware foreign keys on alert_instances and incidents so cross-tenant
--     links are impossible at the schema layer as well as under FORCE RLS.
--  2. Extends alert_rules.rule_type with evidence_chain_invalid, witness_stale_or_fork,
--     edge_credential_expiring, and approval_expiring deterministic signals.
--  3. Creates internal worker_heartbeats table for leader-locked runtime readiness & alerting.

BEGIN;

-- 1. Composite (tenant_id, id) uniqueness & cross-tenant FK hardening
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'change_proposals_tenant_id_id_key'
  ) THEN
    ALTER TABLE public.change_proposals
      ADD CONSTRAINT change_proposals_tenant_id_id_key UNIQUE (tenant_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'alert_instances_tenant_id_id_key'
  ) THEN
    ALTER TABLE public.alert_instances
      ADD CONSTRAINT alert_instances_tenant_id_id_key UNIQUE (tenant_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'alert_instances_linked_proposal_tenant_fk'
  ) THEN
    ALTER TABLE public.alert_instances
      ADD CONSTRAINT alert_instances_linked_proposal_tenant_fk
      FOREIGN KEY (tenant_id, linked_proposal_id)
      REFERENCES public.change_proposals (tenant_id, id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'incidents_linked_alert_id_fkey'
  ) THEN
    ALTER TABLE public.incidents
      DROP CONSTRAINT incidents_linked_alert_id_fkey;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'incidents_linked_alert_tenant_fk'
  ) THEN
    ALTER TABLE public.incidents
      ADD CONSTRAINT incidents_linked_alert_tenant_fk
      FOREIGN KEY (tenant_id, linked_alert_id)
      REFERENCES public.alert_instances (tenant_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'incidents_linked_proposal_tenant_fk'
  ) THEN
    ALTER TABLE public.incidents
      ADD CONSTRAINT incidents_linked_proposal_tenant_fk
      FOREIGN KEY (tenant_id, linked_proposal_id)
      REFERENCES public.change_proposals (tenant_id, id);
  END IF;
END
$$;

-- 2. Extend deterministic alert rules CHECK constraint
ALTER TABLE public.alert_rules
  DROP CONSTRAINT IF EXISTS alert_rules_rule_type_check;

ALTER TABLE public.alert_rules
  ADD CONSTRAINT alert_rules_rule_type_check CHECK (rule_type IN (
    'edge_offline',
    'dlq_non_empty',
    'reconciliation_required',
    'approval_sla_breach',
    'approval_expiring',
    'edge_credential_expiring',
    'policy_denial_spike',
    'evidence_chain_invalid',
    'checkpoint_unanchored_backlog',
    'witness_stale_or_fork',
    'kill_switch_engaged'
  ));

-- 3. Internal control-plane worker heartbeat & readiness ledger (zero tenant PII)
CREATE TABLE IF NOT EXISTS public.worker_heartbeats (
  worker_name text PRIMARY KEY,
  last_started_at timestamptz,
  last_success_at timestamptz,
  last_error_at timestamptz,
  last_error_summary text,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public.worker_heartbeats TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
