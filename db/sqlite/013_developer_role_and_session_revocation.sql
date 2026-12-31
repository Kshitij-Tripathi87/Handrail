-- 013_developer_role_and_session_revocation.sql
-- SQLite parity migration: permits 'developer' human RBAC role in `user_role_bindings`
-- and adds durable server-side `revoked_sessions` storage for logout & rotation replay prevention.

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS user_role_bindings_v2 (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role_key TEXT NOT NULL CHECK (role_key IN (
    'org_owner', 'security_admin', 'policy_admin', 'reviewer', 'developer', 'auditor'
  )),
  granted_by_user_id TEXT,
  grant_source TEXT NOT NULL DEFAULT 'manual'
    CHECK (grant_source IN ('manual', 'invitation', 'migration', 'provisioning')),
  grant_reason TEXT,
  granted_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_by_user_id TEXT,
  revoked_at TEXT,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, granted_by_user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at IS NULL OR expires_at > granted_at),
  CHECK ((revoked_at IS NULL) = (revoked_by_user_id IS NULL))
) STRICT;

INSERT INTO user_role_bindings_v2 (
  id, tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason,
  granted_at, expires_at, revoked_by_user_id, revoked_at
)
SELECT
  id, tenant_id, user_id, role_key, granted_by_user_id, grant_source, grant_reason,
  granted_at, expires_at, revoked_by_user_id, revoked_at
FROM user_role_bindings;

DROP TABLE user_role_bindings;
ALTER TABLE user_role_bindings_v2 RENAME TO user_role_bindings;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_role_active
  ON user_role_bindings (tenant_id, user_id, role_key)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_role_bindings_user
  ON user_role_bindings (tenant_id, user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS revoked_sessions (
  session_id TEXT PRIMARY KEY,
  tenant_id TEXT NULL,
  user_id TEXT NULL,
  reason TEXT NOT NULL DEFAULT 'logout',
  revoked_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires_at
  ON revoked_sessions(expires_at);

CREATE TABLE IF NOT EXISTS local_dev_credentials (
  identity_id TEXT PRIMARY KEY,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (identity_id) REFERENCES identity_accounts (id) ON DELETE CASCADE
) STRICT;

PRAGMA foreign_keys = ON;
