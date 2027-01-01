-- 015_auth_rate_limits.sql
-- Durable pre-tenant authentication rate-limit buckets for SQLite.

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  tokens REAL NOT NULL,
  last_refill_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated_at
  ON auth_rate_limits (updated_at);
