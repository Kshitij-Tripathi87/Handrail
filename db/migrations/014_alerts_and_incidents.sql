-- Handrail Slice 6: Durable Deterministic Alert Rules, Deduplicated Alert Instances,
-- and Auditable Incident Management (PostgreSQL 16 + FORCE RLS).
BEGIN;

CREATE TABLE IF NOT EXISTS public.alert_rules (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  environment_id uuid REFERENCES public.environments(id),
  name text NOT NULL CHECK (length(name) >= 3 AND length(name) <= 120),
  rule_type text NOT NULL CHECK (rule_type IN (
    'edge_offline',
    'dlq_non_empty',
    'reconciliation_required',
    'approval_sla_breach',
    'policy_denial_spike',
    'checkpoint_unanchored_backlog',
    'kill_switch_engaged'
  )),
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'warning', 'info')),
  threshold integer NOT NULL DEFAULT 1 CHECK (threshold >= 1),
  window_minutes integer NOT NULL DEFAULT 15 CHECK (window_minutes >= 1),
  routing_channel text NOT NULL DEFAULT 'console_inbox',
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_rules_tenant
  ON public.alert_rules (tenant_id, enabled, created_at DESC);

CREATE TABLE IF NOT EXISTS public.alert_instances (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  environment_id uuid REFERENCES public.environments(id),
  rule_id uuid REFERENCES public.alert_rules(id),
  dedupe_key text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
  status text NOT NULL DEFAULT 'firing' CHECK (status IN ('firing', 'acknowledged', 'silenced', 'resolved')),
  firing_count integer NOT NULL DEFAULT 1 CHECK (firing_count >= 1),
  first_triggered_at timestamptz NOT NULL,
  last_triggered_at timestamptz NOT NULL,
  acknowledged_by text,
  acknowledged_at timestamptz,
  silenced_until timestamptz,
  resolved_at timestamptz,
  linked_proposal_id uuid,
  linked_incident_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (tenant_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_alert_instances_tenant_status
  ON public.alert_instances (tenant_id, status, last_triggered_at DESC);

CREATE TABLE IF NOT EXISTS public.incidents (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  environment_id uuid REFERENCES public.environments(id),
  title text NOT NULL CHECK (length(title) >= 3 AND length(title) <= 160),
  summary text NOT NULL,
  severity text NOT NULL DEFAULT 'sev2_high' CHECK (severity IN ('sev1_critical', 'sev2_high', 'sev3_medium', 'sev4_low')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'mitigated', 'resolved')),
  owner_user_id uuid,
  linked_alert_id uuid REFERENCES public.alert_instances(id),
  linked_proposal_id uuid,
  resolution_summary text,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_incidents_tenant_status
  ON public.incidents (tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.incident_timeline_notes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  incident_id uuid NOT NULL REFERENCES public.incidents(id),
  actor_id text NOT NULL,
  actor_role text NOT NULL,
  kind text NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment', 'status_change', 'mitigation', 'resolution')),
  body text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_incident_notes_incident
  ON public.incident_timeline_notes (tenant_id, incident_id, created_at ASC);

ALTER TABLE public.alert_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.alert_rules;
CREATE POLICY handrail_tenant_isolation ON public.alert_rules
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.alert_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_instances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.alert_instances;
CREATE POLICY handrail_tenant_isolation ON public.alert_instances
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.incidents;
CREATE POLICY handrail_tenant_isolation ON public.incidents
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.incident_timeline_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_timeline_notes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS handrail_tenant_isolation ON public.incident_timeline_notes;
CREATE POLICY handrail_tenant_isolation ON public.incident_timeline_notes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    GRANT SELECT, INSERT, UPDATE ON public.alert_rules TO handrail_cp_runtime;
    GRANT SELECT, INSERT, UPDATE ON public.alert_instances TO handrail_cp_runtime;
    GRANT SELECT, INSERT, UPDATE ON public.incidents TO handrail_cp_runtime;
    GRANT SELECT, INSERT ON public.incident_timeline_notes TO handrail_cp_runtime;
  END IF;
END
$$;

COMMIT;
