-- Handrail PR-A (D-02): Durable encrypted notification envelopes (SQLite STRICT)
-- Engine: sqlite | Parity companion for db/migrations/008_durable_notification_envelopes.sql

CREATE TABLE IF NOT EXISTS notification_envelopes (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('invitation')),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 4 AND 256),
  kid TEXT NOT NULL CHECK (length(kid) BETWEEN 1 AND 64),
  iv_hex TEXT NOT NULL CHECK (length(iv_hex) = 24),
  auth_tag_hex TEXT NOT NULL CHECK (length(auth_tag_hex) = 32),
  ciphertext_base64 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'delivered', 'expired', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  lease_id TEXT,
  lease_expires_at TEXT,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  delivered_at TEXT,
  last_error TEXT,
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status NOT IN ('delivered', 'expired', 'failed') OR ciphertext_base64 = ''),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_notification_envelopes_tenant_status
  ON notification_envelopes (tenant_id, status, next_attempt_at, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_notification_envelopes_tenant_created
  ON notification_envelopes (tenant_id, created_at DESC);
