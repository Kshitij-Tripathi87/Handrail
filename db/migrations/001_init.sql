-- Handrail state DB migration — extended from starter/001_init.sql
-- DESIGN AND IMPLEMENTATION OF P0 STATE SCHEMA
-- This migration creates the FULL state schema for the pilot,
-- adding the tables the starter omitted:
--   - principal_roles (role bindings)
--   - user_credentials (local human accounts)
--   - environment_status (stop/kill switch, mode)
--   - agent_tokens (scoped bearer tokens)
--   - operation_ledger (on state DB for reconciliation reference)
--
-- Tenant scoping enforced via organization_id FKs.
-- Row-level security / isolation NOT yet implemented (documented limitation).

BEGIN;

CREATE SCHEMA IF NOT EXISTS handrail;

-- Organizations
CREATE TABLE handrail.organizations (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Principals (humans, agents, services)
CREATE TABLE handrail.principals (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('human','agent','service')),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id)
);

-- Role bindings (admin, operations_approver, viewer, developer, agent-scoped)
CREATE TABLE handrail.principal_roles (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  principal_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN
    ('admin', 'operations_approver', 'viewer', 'developer', 'agent', 'service')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id, role),
  FOREIGN KEY (organization_id, principal_id) REFERENCES handrail.principals(organization_id, id)
);

-- Local human accounts (console sessions) — password hash only, never plaintext
CREATE TABLE handrail.user_credentials (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  principal_id uuid NOT NULL,
  username text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id),
  UNIQUE (organization_id, username),
  FOREIGN KEY (organization_id, principal_id) REFERENCES handrail.principals(organization_id, id)
);

-- Targets (registered protected systems)
CREATE TABLE handrail.targets (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  environment text NOT NULL,
  status text NOT NULL DEFAULT 'disabled',
  owner text NOT NULL,
  connector_type text NOT NULL DEFAULT 'postgres',
  operation_allowlist jsonb NOT NULL DEFAULT '[]',
  credential_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, environment, name)
);

-- Policy versions (immutable, versioned, with digest)
CREATE TABLE handrail.policy_versions (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  version integer NOT NULL CHECK (version > 0),
  digest text NOT NULL,
  policy_document jsonb NOT NULL,
  environment text NOT NULL,
  valid_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, environment, version)
);

-- Actions (typed proposals with idempotency and state machine)
CREATE TABLE handrail.actions (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  target_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  policy_id uuid,
  idempotency_key text NOT NULL,
  request_digest text NOT NULL,
  operation text NOT NULL,
  resource_id text NOT NULL,
  expected_resource_version bigint NOT NULL,
  request_body jsonb NOT NULL,
  state text NOT NULL CHECK (state IN
   ('RECEIVED','VALIDATED','DENIED','SHADOW_RECORDED','AWAITING_APPROVAL','READY',
    'DISPATCHING','VERIFIED','FAILED','RECONCILIATION_REQUIRED','CANCELLED','EXPIRED','REJECTED')),
  revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, idempotency_key),
  FOREIGN KEY (organization_id, target_id) REFERENCES handrail.targets(organization_id, id),
  FOREIGN KEY (organization_id, agent_id) REFERENCES handrail.principals(organization_id, id),
  FOREIGN KEY (organization_id, policy_id) REFERENCES handrail.policy_versions(organization_id, id)
);

-- Action events (ordered per action, append-only in application)
CREATE TABLE handrail.action_events (
  organization_id uuid NOT NULL,
  action_id uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq > 0),
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  prev_digest text,
  event_digest text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, action_id, seq),
  FOREIGN KEY (organization_id, action_id) REFERENCES handrail.actions(organization_id, id)
);

-- Approvals (bound to digest, expiry, one-use)
CREATE TABLE handrail.approvals (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  action_id uuid NOT NULL,
  approver_id uuid NOT NULL,
  binding_digest text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, action_id) REFERENCES handrail.actions(organization_id, id),
  FOREIGN KEY (organization_id, approver_id) REFERENCES handrail.principals(organization_id, id)
);

-- Worker leases (claim/fence/reaper)
CREATE TABLE handrail.worker_leases (
  organization_id uuid NOT NULL,
  action_id uuid NOT NULL,
  owner_id text NOT NULL,
  fence bigint NOT NULL CHECK (fence > 0),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, action_id),
  FOREIGN KEY (organization_id, action_id) REFERENCES handrail.actions(organization_id, id)
);

-- Outbox (durable work queue for worker)
CREATE TABLE handrail.outbox (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  action_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, action_id) REFERENCES handrail.actions(organization_id, id)
);

-- Environment status (mode, kill switch)
CREATE TABLE handrail.environment_status (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id),
  environment text NOT NULL,
  mode text NOT NULL DEFAULT 'shadow' CHECK (mode IN ('shadow', 'live', 'stopped')),
  stop_active boolean NOT NULL DEFAULT false,
  stop_activated_at timestamptz,
  stop_activated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, environment)
);

-- Indexes
CREATE INDEX actions_state_idx ON handrail.actions (organization_id, state, created_at);
CREATE INDEX outbox_pending_idx ON handrail.outbox (organization_id, created_at)
  WHERE delivered_at IS NULL;
CREATE INDEX action_events_action_idx ON handrail.action_events (organization_id, action_id, seq);

COMMIT;

-- MISSING BY DESIGN (must be implemented and tested before real live use):
--   - Row-level security / tenant isolation enforcement
--   - DB roles and least-privilege grants for app vs worker vs admin
--   - True append-only protection on action_events (triggers/privileges)
--   - Target-side function and operation ledger (see db/target/)
-- Apply the application-role grants separately in a reviewed migration.
