-- Starter Handrail STATE database schema, PostgreSQL. DESIGN ONLY.
-- Not a target business function, not a full security model, not production ready.
-- Set access privileges, roles, retention and append-only protections separately.
BEGIN;
CREATE SCHEMA IF NOT EXISTS handrail;
CREATE TABLE handrail.organizations (
  id uuid PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE handrail.principals (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id), id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('human','agent','service')), name text NOT NULL,
  active boolean NOT NULL DEFAULT true, PRIMARY KEY (organization_id,id)
);
CREATE TABLE handrail.targets (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id), id uuid NOT NULL,
  name text NOT NULL, environment text NOT NULL, status text NOT NULL DEFAULT 'disabled',
  PRIMARY KEY (organization_id,id), UNIQUE (organization_id,environment,name)
);
CREATE TABLE handrail.policy_versions (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id), id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0), digest text NOT NULL,
  policy_document jsonb NOT NULL, valid_until timestamptz NOT NULL,
  PRIMARY KEY (organization_id,id), UNIQUE (organization_id,version)
);
CREATE TABLE handrail.actions (
  organization_id uuid NOT NULL REFERENCES handrail.organizations(id), id uuid NOT NULL,
  target_id uuid NOT NULL, agent_id uuid NOT NULL, policy_id uuid NOT NULL,
  idempotency_key text NOT NULL, request_digest text NOT NULL, operation text NOT NULL,
  resource_id text NOT NULL, expected_resource_version bigint NOT NULL,
  request_body jsonb NOT NULL, state text NOT NULL CHECK (state IN
   ('received','validated','denied','shadow_recorded','awaiting_approval','ready',
    'dispatching','verified','failed','reconciliation_required','cancelled','expired')),
  revision bigint NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (organization_id,id),
  UNIQUE (organization_id,idempotency_key),
  FOREIGN KEY (organization_id,target_id) REFERENCES handrail.targets(organization_id,id),
  FOREIGN KEY (organization_id,agent_id) REFERENCES handrail.principals(organization_id,id),
  FOREIGN KEY (organization_id,policy_id) REFERENCES handrail.policy_versions(organization_id,id)
);
CREATE TABLE handrail.action_events (
  organization_id uuid NOT NULL, action_id uuid NOT NULL, seq bigint NOT NULL CHECK (seq > 0),
  event_type text NOT NULL, payload jsonb NOT NULL, prev_digest text, event_digest text,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (organization_id,action_id,seq),
  FOREIGN KEY (organization_id,action_id) REFERENCES handrail.actions(organization_id,id)
);
CREATE TABLE handrail.approvals (
  organization_id uuid NOT NULL, id uuid NOT NULL, action_id uuid NOT NULL, approver_id uuid NOT NULL,
  binding_digest text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz,
  revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,id),
  FOREIGN KEY (organization_id,action_id) REFERENCES handrail.actions(organization_id,id),
  FOREIGN KEY (organization_id,approver_id) REFERENCES handrail.principals(organization_id,id)
);
CREATE TABLE handrail.worker_leases (
  organization_id uuid NOT NULL, action_id uuid NOT NULL, owner_id text NOT NULL,
  fence bigint NOT NULL CHECK(fence > 0), expires_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id,action_id),
  FOREIGN KEY (organization_id,action_id) REFERENCES handrail.actions(organization_id,id)
);
CREATE TABLE handrail.outbox (
  organization_id uuid NOT NULL, id uuid NOT NULL, action_id uuid NOT NULL,
  payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
  PRIMARY KEY (organization_id,id),
  FOREIGN KEY (organization_id,action_id) REFERENCES handrail.actions(organization_id,id)
);
CREATE INDEX actions_state_idx ON handrail.actions (organization_id,state,created_at);
CREATE INDEX outbox_pending_idx ON handrail.outbox (created_at) WHERE delivered_at IS NULL;
COMMIT;
-- Missing by design: tenant RLS, grants/roles, privileged access protections, event chain
-- anchoring, transition/approval atomicity, target-side ledger and target-side function.
-- Those controls must be implemented and tested before any live use.
