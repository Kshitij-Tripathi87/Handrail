-- Handrail Edge Gateway Dynamic Enrollment & Credentials (SQLite STRICT)
-- Engine: sqlite | Parity companion for db/migrations/007_edge_credentials_and_enrollment.sql

CREATE TABLE IF NOT EXISTS edge_credentials (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  edge_id TEXT NOT NULL,
  edge_name TEXT NOT NULL,
  key_id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL,
  shadow_only INTEGER NOT NULL DEFAULT 1 CHECK (shadow_only IN (0, 1)),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, edge_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (environment_id) REFERENCES environments (id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_edge_credentials_tenant_env
  ON edge_credentials (tenant_id, environment_id, revoked_at);
