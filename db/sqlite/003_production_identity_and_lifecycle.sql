-- Handrail Production Identity, Membership, Invitations & Organization Lifecycle (SQLite STRICT)
-- Engine: sqlite | Parity companion for PG 004_production_identity_membership.sql + 005_organization_lifecycle_and_discovery.sql

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_tenant_id ON users (tenant_id, id);

CREATE TABLE IF NOT EXISTS identity_accounts (
  id TEXT NOT NULL,
  issuer TEXT NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 1024),
  email_normalized TEXT,
  email_verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (issuer, subject),
  CHECK (
    email_normalized IS NULL OR
    (email_normalized = lower(trim(email_normalized)) AND length(email_normalized) BETWEEN 3 AND 320)
  ),
  CHECK (email_verified_at IS NULL OR email_normalized IS NOT NULL)
) STRICT;

CREATE TABLE IF NOT EXISTS identity_memberships (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  identity_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, identity_id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (identity_id) REFERENCES identity_accounts (id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX IF NOT EXISTS idx_identity_memberships_identity
  ON identity_memberships (identity_id, status);

CREATE TABLE IF NOT EXISTS user_role_bindings (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role_key TEXT NOT NULL CHECK (role_key IN (
    'org_owner', 'security_admin', 'policy_admin', 'reviewer', 'auditor'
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
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_role_active
  ON user_role_bindings (tenant_id, user_id, role_key)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_role_bindings_user
  ON user_role_bindings (tenant_id, user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS organization_invitations (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  email_normalized TEXT NOT NULL
    CHECK (email_normalized = lower(trim(email_normalized)) AND length(email_normalized) BETWEEN 3 AND 320),
  role_keys_json TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  policy_version INTEGER,
  invited_by_user_id TEXT NOT NULL,
  accepted_by_user_id TEXT,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_by_user_id TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, invited_by_user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, accepted_by_user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_invitation_tenant_email
  ON organization_invitations (tenant_id, email_normalized)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_invitations_tenant_status_expiry
  ON organization_invitations (tenant_id, status, expires_at);

-- Additive 1:1 organization lifecycle state linked to canonical tenants + organizations (never a parallel tenant model).
CREATE TABLE IF NOT EXISTS organization_lifecycle (
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_status IN ('provisioning', 'active', 'suspended', 'closing', 'closed')),
  idp_issuer TEXT,
  legal_hold INTEGER NOT NULL DEFAULT 0 CHECK (legal_hold IN (0, 1)),
  closed_at TEXT,
  updated_by_user_id TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by_user_id) REFERENCES users (tenant_id, id) ON DELETE RESTRICT
) STRICT;

-- Backfill role bindings from existing human users
INSERT OR IGNORE INTO user_role_bindings (
  id, tenant_id, user_id, role_key, grant_source, grant_reason, granted_at
)
SELECT
  lower(hex(randomblob(16))), u.tenant_id, u.id, u.role, 'migration', 'Backfilled from legacy users.role', u.created_at
FROM users u
WHERE u.role IN ('org_owner', 'security_admin', 'policy_admin', 'reviewer', 'auditor');

-- Backfill organization lifecycle state from canonical tenants + organizations
INSERT OR IGNORE INTO organization_lifecycle (
  tenant_id, organization_id, lifecycle_status, idp_issuer, legal_hold, updated_at
)
SELECT
  t.id,
  t.organization_id,
  CASE
    WHEN t.status = 'disabled' OR o.status = 'suspended' THEN 'suspended'
    ELSE 'active'
  END,
  NULL,
  0,
  t.created_at
FROM tenants t
JOIN organizations o ON o.id = t.organization_id;
