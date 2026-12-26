# Runbook 11: Partner 30-Day Shadow Onboarding, Read-Only Verification & Go/No-Go

**Applies to:** Single-tenant 30-day shadow-only PostgreSQL 16 partner pilot (`ADR-008`).  
**Hard boundary:** Zero customer-target mutations are permitted during the 30-day shadow pilot. Any live write requires a separate Gate G7 launch approval.

---

## 1. Pre-Connection Partner Checklist (Gate G6)

Do **not** connect any partner database until every box below is verified and signed by the named owners:

- [ ] Named owners recorded: Business Owner, Target DBA, Security Owner, Agent Owner, Handrail Operator.
- [ ] Scope locked: one PostgreSQL 16 database, one schema/table (`customers` or approved equivalent), one action (`customer.set_support_tier@1`), `max_rows = 1`, 30-day shadow window.
- [ ] Data retention confirmed (default: 14 days for Control Plane event/snapshot detail) and deletion owner named.
- [ ] Partner OIDC issuer (`https://...`), `client_id`, exact redirect URI (`/auth/oidc/callback`), and `HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS` supplied.
- [ ] Partner DBA executed and audited [001_handrail_shadow_reader.sql](../../deploy/pilot/sql/001_handrail_shadow_reader.sql) (column-scoped `SELECT` only, `default_transaction_read_only = on`, zero inherited writer roles, zero `PUBLIC` write grants).

## 2. Database-Enforced Read-Only Proof (`PILOT-SHADOW-002`)

Before starting the Edge Gateway against partner data, run the automated read-only verifier against the partner DSN issued to `handrail_shadow_reader`:

```bash
pnpm -r build
HANDRAIL_SHADOW_DB_URL="postgresql://handrail_shadow_reader:<secret>@partner-pg.internal:5432/crm?sslmode=verify-full" \
  node scripts/pilot/verify-readonly-grants.mjs
```

Expected exit code: `0`, with every probe passing:
- `approved_snapshot_select`: succeeds (`customer_id, support_tier, version, updated_at` only).
- `deny_pii_email_select`, `deny_pii_phone_select`, `deny_pii_payment_ref_select`: all blocked with PostgreSQL `42501`.
- `deny_insert`, `deny_update`, `deny_delete`, `deny_truncate`, `deny_ddl_create`: all blocked with PostgreSQL `42501` or `25006`.
- `default_transaction_read_only_on`: `on`.
- `zero_write_table_grants`: `0` write grants in `information_schema.role_table_grants`.

If **any** probe fails, **STOP onboarding immediately** and escalate to the partner DBA.

## 3. Split Production Deployment

Deploy Control Plane and Edge Gateway as two independent stacks — never use `compose.local-demo.yaml` for partner data:

### 3.1 Control Plane Host (Zero Target DB Access)
1. Copy `deploy/pilot/.env.pilot-cp.example` to an untracked, `chmod 600` `.env.pilot-cp` populated from your secret manager.
2. Provision an Ed25519 signing key pair and mount paths into `HANDRAIL_SIGNING_PRIVATE_KEY_HOST_PATH` / `HANDRAIL_SIGNING_PUBLIC_KEY_HOST_PATH`.
3. Confirm the Control Plane host has **no network route** and **no credentials** for the partner target database.
4. Validate and start:
   ```bash
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml config --quiet
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml up --build -d
   curl --fail https://<HANDRAIL_PUBLIC_HOST>/health
   ```
5. Provision the partner environment row with `write_enabled = false` (`pilot-shadow`) and register one scoped agent token (`read`, `propose`, `action:customer.set_support_tier`).

### 3.2 Partner Private Network Edge Host (Outbound HTTPS Only)
1. Copy `deploy/pilot/.env.pilot-edge.example` to `chmod 600` `.env.pilot-edge` using the verified `handrail_shadow_reader` DSN.
2. Confirm `HANDRAIL_EDGE_SHADOW_ONLY=true` (hardcoded in `compose.pilot-edge.yaml`) and zero inbound ports are opened.
3. Validate and start:
   ```bash
   docker compose --env-file .env.pilot-edge -f deploy/compose/compose.pilot-edge.yaml config --quiet
   docker compose --env-file .env.pilot-edge -f deploy/compose/compose.pilot-edge.yaml up --build -d
   ```

## 4. Control Plane Backup & Restore Rehearsal (`PILOT-SHADOW-008`)

Run before onboarding and prior to any schema upgrade:

```bash
SOURCE_DB_URL="$DATABASE_URL" \
RESTORE_DB_URL="postgresql://handrail_cp_prod:<secret>@pg-restore.internal:5432/handrail_cp_verify" \
  bash scripts/pilot/backup-restore-rehearsal.sh
```

Record the measured restore RTO in the pilot release evidence pack. Do **not** restore Control Plane backups over partner target data.

## 5. Daily Shadow Operations & Exit Criteria

- Verify `/health`, `/metrics`, Edge heartbeat freshness, and zero `APPLY`/`UNDO` outbox entries.
- Confirm OIDC partner viewers see `SHADOW-ONLY OBSERVER` and `SHADOW EVALUATED (No Write)` with zero approval/undo buttons enabled.
- Re-verify `handrail_shadow_reader` grants weekly for privilege drift.
- At Day 25–30, export redacted audit evidence (`/v1/audit/exports?format=jsonl`), complete partner adjudication of false-allows / false-denies, delete retained pilot data per agreement if stopping, or initiate a **new** Gate G7 risk review for any live extension.
