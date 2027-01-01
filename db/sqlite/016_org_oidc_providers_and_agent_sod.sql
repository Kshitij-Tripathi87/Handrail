-- 016_org_oidc_providers_and_agent_sod.sql
-- Security Hardening Wave 2 (S7) for SQLite:
-- 1. Per-organization OIDC IdP bindings with strict 1:1 issuer->tenant uniqueness.
-- 2. Human-to-agent Separation of Duties (agent_clients.created_by_user_id, change_proposals.initiator_user_id).

CREATE TABLE IF NOT EXISTS org_oidc_providers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE RESTRICT,
  org_slug TEXT NOT NULL UNIQUE,
  issuer TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  client_secret_enc TEXT NULL,
  authorization_endpoint TEXT NULL,
  token_endpoint TEXT NULL,
  jwks_uri TEXT NULL,
  scopes TEXT NOT NULL DEFAULT 'openid profile email',
  role_claim TEXT NOT NULL DEFAULT 'groups',
  allowed_mfa_acr_values_json TEXT NOT NULL DEFAULT '[]',
  verified_email_domains_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_by_user_id TEXT NULL,
  updated_by_user_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

ALTER TABLE agent_clients ADD COLUMN created_by_user_id TEXT NULL;
ALTER TABLE change_proposals ADD COLUMN initiator_user_id TEXT NULL;
