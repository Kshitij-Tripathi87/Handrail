-- Handrail PR-D1 (ADR-015): Versioned audit-event hashing (handrail.audit-event.v2)
-- and signing-key purpose / revocation lifecycle metadata (SQLite STRICT).
-- Parity companion for db/migrations/010_evidence_v2_and_key_lifecycle.sql.
-- Numbered 008 to remain conflict-free with open PR #24 (007_durable_billing_and_seat_caps.sql).

ALTER TABLE audit_events
  ADD COLUMN hash_version TEXT NOT NULL DEFAULT 'v1'
  CHECK (hash_version IN ('v1', 'v2'));

ALTER TABLE evidence_heads
  ADD COLUMN last_hash_version TEXT NOT NULL DEFAULT 'v1'
  CHECK (last_hash_version IN ('v1', 'v2'));

CREATE TABLE signing_keys_v2 (
  kid TEXT NOT NULL,
  public_key_pem TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'approval' CHECK (purpose IN ('approval', 'policy', 'evidence_checkpoint')),
  status TEXT NOT NULL CHECK (status IN ('active', 'grace', 'retired', 'revoked')),
  not_before TEXT,
  not_after TEXT,
  revoked_at TEXT,
  compromised_at TEXT,
  revocation_reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (kid),
  CHECK (not_before IS NULL OR not_after IS NULL OR not_before <= not_after),
  CHECK (compromised_at IS NULL OR status = 'revoked')
) STRICT;

INSERT INTO signing_keys_v2 (
  kid, public_key_pem, purpose, status, not_before, not_after, revoked_at, compromised_at, revocation_reason, created_at
)
SELECT
  kid, public_key_pem, 'approval', status, NULL, not_after, NULL, NULL, NULL, created_at
FROM signing_keys;

DROP TABLE signing_keys;
ALTER TABLE signing_keys_v2 RENAME TO signing_keys;

CREATE INDEX IF NOT EXISTS idx_signing_keys_purpose_status
  ON signing_keys (purpose, status);

CREATE TRIGGER IF NOT EXISTS audit_events_no_v2_downgrade
BEFORE INSERT ON audit_events
WHEN NEW.hash_version = 'v1' AND (
  EXISTS (
    SELECT 1
    FROM evidence_heads
    WHERE tenant_id = NEW.tenant_id
      AND aggregate_id = NEW.aggregate_id
      AND last_hash_version = 'v2'
  )
  OR EXISTS (
    SELECT 1
    FROM audit_events
    WHERE tenant_id = NEW.tenant_id
      AND aggregate_id = NEW.aggregate_id
      AND hash_version = 'v2'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'audit_events hash_version downgrade from v2 to v1 is forbidden');
END;
