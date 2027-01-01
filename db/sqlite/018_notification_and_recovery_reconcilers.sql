-- Handrail WP-R5 (Workstream E): SQLite STRICT parity companion for
-- db/migrations/020_notification_and_recovery_reconcilers.sql.
-- Adds provider_message_id + delivery_unknown status on notification_envelopes
-- and bounded reconciliation retry columns on tenant_subscriptions.

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS notification_envelopes_v2 (
  id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('invitation')),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 4 AND 256),
  kid TEXT NOT NULL CHECK (length(kid) BETWEEN 1 AND 64),
  iv_hex TEXT NOT NULL CHECK (length(iv_hex) = 24),
  auth_tag_hex TEXT NOT NULL CHECK (length(auth_tag_hex) = 32),
  ciphertext_base64 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'delivery_unknown', 'delivered', 'expired', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  lease_id TEXT,
  lease_expires_at TEXT,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  delivered_at TEXT,
  provider_message_id TEXT,
  last_error TEXT,
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status NOT IN ('delivered', 'expired', 'failed') OR ciphertext_base64 = ''),
  FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT
) STRICT;

INSERT INTO notification_envelopes_v2 (
  id, tenant_id, kind, idempotency_key, kid, iv_hex, auth_tag_hex, ciphertext_base64,
  status, attempts, max_attempts, lease_id, lease_expires_at, next_attempt_at,
  created_at, expires_at, delivered_at, provider_message_id, last_error
)
SELECT
  id, tenant_id, kind, idempotency_key, kid, iv_hex, auth_tag_hex, ciphertext_base64,
  status, attempts, max_attempts, lease_id, lease_expires_at, next_attempt_at,
  created_at, expires_at, delivered_at, NULL, last_error
FROM notification_envelopes;

DROP TABLE notification_envelopes;
ALTER TABLE notification_envelopes_v2 RENAME TO notification_envelopes;

CREATE INDEX IF NOT EXISTS idx_notification_envelopes_tenant_status
  ON notification_envelopes (tenant_id, status, next_attempt_at, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_notification_envelopes_tenant_created
  ON notification_envelopes (tenant_id, created_at DESC);

ALTER TABLE tenant_subscriptions ADD COLUMN reconcile_next_attempt_at TEXT;
ALTER TABLE tenant_subscriptions ADD COLUMN reconcile_failures INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_reconcile_due
  ON tenant_subscriptions (tenant_id, reconciliation_status, reconcile_next_attempt_at);

PRAGMA foreign_keys = ON;
