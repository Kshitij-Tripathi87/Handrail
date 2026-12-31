-- 014_alert_signals_worker_health_and_tenant_fks.sql
-- SQLite STRICT parity for 016_alert_signals_worker_health_and_tenant_fks.sql:
--  1. Adds composite tenant-aware foreign keys on alert_instances and incidents.
--  2. Extends alert_rules.rule_type with evidence_chain_invalid, witness_stale_or_fork,
--     edge_credential_expiring, and approval_expiring.
--  3. Creates internal worker_heartbeats readiness table.

PRAGMA foreign_keys = OFF;

CREATE UNIQUE INDEX IF NOT EXISTS uq_change_proposals_tenant_id_id
  ON change_proposals (tenant_id, id);

-- Rebuild alert_rules with expanded rule_type CHECK constraint
CREATE TABLE IF NOT EXISTS alert_rules_v2 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  environment_id TEXT REFERENCES environments(id),
  name TEXT NOT NULL CHECK (length(name) >= 3 AND length(name) <= 120),
  rule_type TEXT NOT NULL CHECK (rule_type IN (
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

INSERT INTO alert_rules_v2 (
  id, tenant_id, environment_id, name, rule_type, severity, threshold, window_minutes,
  routing_channel, enabled, created_by_user_id, created_at, updated_at
)
SELECT
  id, tenant_id, environment_id, name, rule_type, severity, threshold, window_minutes,
  routing_channel, enabled, created_by_user_id, created_at, updated_at
FROM alert_rules;

DROP TABLE alert_rules;
ALTER TABLE alert_rules_v2 RENAME TO alert_rules;

CREATE INDEX IF NOT EXISTS idx_alert_rules_tenant
  ON alert_rules (tenant_id, enabled, created_at DESC);

-- Rebuild alert_instances with UNIQUE (tenant_id, id) and tenant-aware FK to change_proposals
CREATE TABLE IF NOT EXISTS alert_instances_v2 (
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
  UNIQUE (tenant_id, dedupe_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, linked_proposal_id) REFERENCES change_proposals (tenant_id, id)
) STRICT;

INSERT INTO alert_instances_v2 (
  id, tenant_id, environment_id, rule_id, dedupe_key, title, summary, severity, status,
  firing_count, first_triggered_at, last_triggered_at, acknowledged_by, acknowledged_at,
  silenced_until, resolved_at, linked_proposal_id, linked_incident_id, created_at, updated_at
)
SELECT
  id, tenant_id, environment_id, rule_id, dedupe_key, title, summary, severity, status,
  firing_count, first_triggered_at, last_triggered_at, acknowledged_by, acknowledged_at,
  silenced_until, resolved_at, linked_proposal_id, linked_incident_id, created_at, updated_at
FROM alert_instances;

DROP TABLE alert_instances;
ALTER TABLE alert_instances_v2 RENAME TO alert_instances;

CREATE INDEX IF NOT EXISTS idx_alert_instances_tenant_status
  ON alert_instances (tenant_id, status, last_triggered_at DESC);

-- Rebuild incidents with composite tenant-aware FKs to alert_instances and change_proposals
CREATE TABLE IF NOT EXISTS incidents_v2 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  environment_id TEXT REFERENCES environments(id),
  title TEXT NOT NULL CHECK (length(title) >= 3 AND length(title) <= 160),
  summary TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'sev2_high' CHECK (severity IN ('sev1_critical', 'sev2_high', 'sev3_medium', 'sev4_low')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'mitigated', 'resolved')),
  owner_user_id TEXT,
  linked_alert_id TEXT,
  linked_proposal_id TEXT,
  resolution_summary TEXT,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  FOREIGN KEY (tenant_id, linked_alert_id) REFERENCES alert_instances (tenant_id, id),
  FOREIGN KEY (tenant_id, linked_proposal_id) REFERENCES change_proposals (tenant_id, id)
) STRICT;

INSERT INTO incidents_v2 (
  id, tenant_id, environment_id, title, summary, severity, status, owner_user_id,
  linked_alert_id, linked_proposal_id, resolution_summary, created_by_user_id,
  created_at, updated_at, resolved_at
)
SELECT
  id, tenant_id, environment_id, title, summary, severity, status, owner_user_id,
  linked_alert_id, linked_proposal_id, resolution_summary, created_by_user_id,
  created_at, updated_at, resolved_at
FROM incidents;

DROP TABLE incidents;
ALTER TABLE incidents_v2 RENAME TO incidents;

CREATE INDEX IF NOT EXISTS idx_incidents_tenant_status
  ON incidents (tenant_id, status, created_at DESC);

-- Internal worker heartbeat & readiness ledger
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_name TEXT PRIMARY KEY,
  last_started_at TEXT,
  last_success_at TEXT,
  last_error_at TEXT,
  last_error_summary TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  updated_at TEXT NOT NULL
) STRICT;

PRAGMA foreign_keys = ON;
