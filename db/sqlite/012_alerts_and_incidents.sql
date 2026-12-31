-- Handrail Slice 6: Durable Deterministic Alert Rules, Deduplicated Alert Instances,
-- and Auditable Incident Management (SQLite STRICT parity for 014_alerts_and_incidents.sql).

CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  environment_id TEXT REFERENCES environments(id),
  name TEXT NOT NULL CHECK (length(name) >= 3 AND length(name) <= 120),
  rule_type TEXT NOT NULL CHECK (rule_type IN (
    'edge_offline',
    'dlq_non_empty',
    'reconciliation_required',
    'approval_sla_breach',
    'policy_denial_spike',
    'checkpoint_unanchored_backlog',
    'kill_switch_engaged'
  )),
  severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'warning', 'info')),
  threshold INTEGER NOT NULL DEFAULT 1 CHECK (threshold >= 1),
  window_minutes INTEGER NOT NULL DEFAULT 15 CHECK (window_minutes >= 1),
  routing_channel TEXT NOT NULL DEFAULT 'console_inbox',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_alert_rules_tenant
  ON alert_rules (tenant_id, enabled, created_at DESC);

CREATE TABLE IF NOT EXISTS alert_instances (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  environment_id TEXT REFERENCES environments(id),
  rule_id TEXT REFERENCES alert_rules(id),
  dedupe_key TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
  status TEXT NOT NULL DEFAULT 'firing' CHECK (status IN ('firing', 'acknowledged', 'silenced', 'resolved')),
  firing_count INTEGER NOT NULL DEFAULT 1 CHECK (firing_count >= 1),
  first_triggered_at TEXT NOT NULL,
  last_triggered_at TEXT NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at TEXT,
  silenced_until TEXT,
  resolved_at TEXT,
  linked_proposal_id TEXT,
  linked_incident_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, dedupe_key)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_alert_instances_tenant_status
  ON alert_instances (tenant_id, status, last_triggered_at DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  environment_id TEXT REFERENCES environments(id),
  title TEXT NOT NULL CHECK (length(title) >= 3 AND length(title) <= 160),
  summary TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'sev2_high' CHECK (severity IN ('sev1_critical', 'sev2_high', 'sev3_medium', 'sev4_low')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'mitigated', 'resolved')),
  owner_user_id TEXT,
  linked_alert_id TEXT REFERENCES alert_instances(id),
  linked_proposal_id TEXT,
  resolution_summary TEXT,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_incidents_tenant_status
  ON incidents (tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS incident_timeline_notes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  incident_id TEXT NOT NULL REFERENCES incidents(id),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment', 'status_change', 'mitigation', 'resolution')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_incident_notes_incident
  ON incident_timeline_notes (tenant_id, incident_id, created_at ASC);
