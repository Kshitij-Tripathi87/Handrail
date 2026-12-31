#!/usr/bin/env sh
# =============================================================================
# Handrail Control Plane PostgreSQL Backup & Restore Rehearsal (PILOT-SHADOW-008)
# =============================================================================
# Measures actual restore duration against a disposable database without
# touching customer target data. POSIX sh compatible so it runs cleanly inside
# postgres:16-alpine (exact PG 16 pg_dump/pg_restore version match) or bash.
# =============================================================================
set -eu
umask 077

SOURCE_DB_URL="${SOURCE_DB_URL:?Set SOURCE_DB_URL to source Control Plane PostgreSQL DSN}"
RESTORE_DB_URL="${RESTORE_DB_URL:?Set RESTORE_DB_URL to empty disposable PostgreSQL DSN}"
BACKUP_FILE="${BACKUP_FILE:-/tmp/handrail-cp-backup-$(date -u +%Y%m%dT%H%M%SZ)-$$.dump}"

cleanup() {
  rm -f "$BACKUP_FILE"
}
trap cleanup EXIT INT TERM

echo "[1/4] Taking custom-format PostgreSQL dump of Control Plane state..."
START_DUMP=$(date +%s)
pg_dump --format=custom --no-owner --no-privileges --file="$BACKUP_FILE" "$SOURCE_DB_URL"
END_DUMP=$(date +%s)
echo "Dump completed in $((END_DUMP - START_DUMP))s -> $BACKUP_FILE"

echo "[2/4] Restoring backup into disposable verification database..."
START_RESTORE=$(date +%s)
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$RESTORE_DB_URL" "$BACKUP_FILE"
END_RESTORE=$(date +%s)
echo "Restore completed in $((END_RESTORE - START_RESTORE))s"

echo "[3/4] Comparing row counts across critical audit, identity, edge, billing, alerts, evidence, and worker tables..."
for tbl in tenants environments agent_clients policy_versions change_proposals audit_events identity_accounts identity_memberships user_role_bindings organization_invitations usage_ledger_events edge_credentials alert_rules alert_instances incidents checkpoint_outbox checkpoint_anchors tenant_integrations revoked_sessions worker_heartbeats; do
  SRC_CNT=$(psql "$SOURCE_DB_URL" -Atc "SELECT count(*) FROM $tbl;")
  DST_CNT=$(psql "$RESTORE_DB_URL" -Atc "SELECT count(*) FROM $tbl;")
  echo "  $tbl: source=$SRC_CNT restored=$DST_CNT"
  if [ "$SRC_CNT" != "$DST_CNT" ]; then
    echo "ERROR: Row count mismatch for $tbl!" >&2
    exit 1
  fi
done

echo "[4/4] Backup & restore rehearsal PASSED (measured RTO=$((END_RESTORE - START_RESTORE))s)."
