# Runbook — PostgreSQL 16 Backup, Restore & Disaster Recovery

**Scope:** Account A Control Plane RDS PostgreSQL 16 (`handrail_control_plane`) and Account B Checkpoint/Witness RDS instances
**Targets:** RPO <= 5 minutes (RDS Point-in-Time Recovery / automated WAL archiving), RTO <= 30 minutes

## 1. Automated Backup & Rehearsal Verification

- Production RDS PostgreSQL 16 runs Multi-AZ with `backup_retention_period = 35` days, KMS encryption, and deletion protection enabled.
- Every release candidate qualifies logical dump + restore parity via `scripts/pilot/backup-restore-rehearsal.sh` across all 20 critical tables (`tenants`, `environments`, `agent_clients`, `policy_versions`, `change_proposals`, `audit_events`, `identity_accounts`, `identity_memberships`, `user_role_bindings`, `organization_invitations`, `usage_ledger_events`, `edge_credentials`, `alert_rules`, `alert_instances`, `incidents`, `checkpoint_outbox`, `checkpoint_anchors`, `tenant_integrations`, `revoked_sessions`, `worker_heartbeats`).

## 2. Executing Point-in-Time Recovery (PITR)

1. Put Account A `control-plane-api` and `control-plane-workers` desired count to `0` (or enable maintenance mode) so no new writes split across old and restored databases.
2. Restore RDS PostgreSQL 16 to the target timestamp into a new encrypted Multi-AZ DB instance in the same private data subnets and parameter group (`rds.force_ssl = 1`).
3. Verify schema integrity and least-privilege runtime role boundaries on the restored instance:
   - Run `pnpm run db:migrate` (verifies `schema_migrations` SHA-256 parity with zero drift AND confirms `handrail_cp_runtime` has `rolsuper=false, rolbypassrls=false`).
   - Run `SELECT count(*) FROM audit_events;` and verify `audit_events` immutability triggers (`audit_events_no_update_delete`) are active.
4. Update the `DATABASE_URL` secret in AWS Secrets Manager to point to the restored endpoint (using `handrail_cp_runtime`, NEVER the bootstrap superuser).
5. Restart `control-plane-workers` first and verify `evidence_verifier` reports `0` broken audit chains and `checkpoint_publisher` reconciles cleanly against Account B.
6. Restart `control-plane-api`, verify `/health` + login + evidence export, and verify offline proof bundle with `@handrail/verify`.

## 3. Account B Recovery Rules

- Never restore Account B's `checkpoint_log_head` to a tree size smaller than the Independent Witness's observed head — the Witness will correctly reject rollback with `409 WITNESS_ROLLBACK_DETECTED`.
- If Account B's RDS requires recovery, reconstruct any tail batches strictly from the immutable S3 Object Lock `COMPLIANCE` archive versions before resuming submissions.
