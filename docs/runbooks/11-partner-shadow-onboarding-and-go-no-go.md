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
- [ ] Partner DBA executed and audited [001_handrail_shadow_reader.sql](../../deploy/pilot/sql/001_handrail_shadow_reader.sql) (column-scoped `SELECT` only, `default_transaction_read_only = on`, zero parent-role memberships, no target ownership, and no effective write privileges). The script changes only Handrail's role and does not revoke privileges globally from `PUBLIC`.

## 2. Database-Enforced Read-Only Proof (`PILOT-SHADOW-002`)

Before starting the Edge Gateway against partner data, run the automated read-only verifier against the partner DSN issued to `handrail_shadow_reader`:

```bash
pnpm -r build
HANDRAIL_SHADOW_DB_URL="postgresql://handrail_shadow_reader:<secret>@partner-pg.internal:5432/crm?sslmode=verify-full" \
  node scripts/pilot/verify-readonly-grants.mjs
```

Expected exit code: `0`, with every non-mutating probe passing:
- `approved_snapshot_select`: succeeds (`customer_id, support_tier, version, updated_at` only).
- `pii_column_select_denied`: effective SELECT privileges for `email`, `phone`, and `payment_reference` are all false. The verifier never reads PII values.
- `effective_dml_privileges_denied`: effective table and column INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER privileges are all false. The verifier checks PostgreSQL privilege metadata and never executes a mutation against the partner target.
- `restricted_login_role_attributes`, `zero_role_memberships`, `zero_database_schema_object_ownership`, `no_database_or_public_schema_create`: all pass.
- `default_transaction_read_only_on`: `on`.
- `zero_write_table_grants`: no direct write grants.

If **any** probe fails, **STOP onboarding immediately** and escalate to the partner DBA.

## 3. Split Production Deployment

Deploy Control Plane and Edge Gateway as two independent stacks — never use `compose.local-demo.yaml` for partner data:

### 3.1 Control Plane Host (Zero Target DB Access)
1. Copy `deploy/pilot/.env.pilot-cp.example` to an untracked, `chmod 600` `.env.pilot-cp`. It contains paths only; place the bootstrap password, runtime DSN, cookie secret, CSRF secret, Edge token and Ed25519 keys in separate protected files referenced by those paths.
2. Provision an Ed25519 signing key pair. Ensure each secret file is owner-readable only and not in source control.
3. Confirm the Control Plane host has **no network route** and **no credentials** for the partner target database.
4. Initialize only the Control Plane database first:
   ```bash
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml config --quiet
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml up -d cp-postgres
   ```
   The initial PostgreSQL volume applies the schema migration and [002_handrail_cp_runtime.sql](../../deploy/pilot/sql/002_handrail_cp_runtime.sql), creating a non-superuser `handrail_cp_runtime` account with row CRUD but no role/database/schema creation privileges. Set its password interactively with `psql` (`\password handrail_cp_runtime`) and write a DSN using that role into the protected file referenced by `DATABASE_URL_HOST_PATH`. The API must never use `CP_POSTGRES_SUPERUSER`. For existing volumes, execute the role SQL manually as the database owner before proceeding.
5. Start the application services:
   ```bash
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml up --build -d
   curl --fail https://<HANDRAIL_PUBLIC_HOST>/health
   ```
6. Provision the partner environment row with `write_enabled = false` (`pilot-shadow`) and register one scoped agent token (`read`, `propose`, `action:customer.set_support_tier`).

### 3.2 Partner Private Network Edge Host (Outbound HTTPS Only)
1. Copy `deploy/pilot/.env.pilot-edge.example` to `chmod 600` `.env.pilot-edge`. Store the verified `handrail_shadow_reader` DSN and partner CA certificate in protected files referenced by `HANDRAIL_DB_URL_HOST_PATH` and `HANDRAIL_DB_CA_HOST_PATH`; never place the DSN/password in the environment file.
2. Confirm `HANDRAIL_EDGE_SHADOW_ONLY=true` (hardcoded in `compose.pilot-edge.yaml`), the CA matches the partner PostgreSQL server certificate, and zero inbound ports are opened. The production Edge refuses to start without the CA file or if the target engine is not PostgreSQL.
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

- Verify `/health`, internal-only monitoring access, Edge heartbeat freshness, and zero `APPLY`/`UNDO` outbox entries. The public web proxy returns 404 for `/metrics`.
- Confirm OIDC partner viewers see `SHADOW-ONLY OBSERVER` and `SHADOW EVALUATED (No Write)` with zero approval/undo buttons enabled.
- Re-verify `handrail_shadow_reader` grants weekly for privilege drift.
- At Day 25–30, export redacted audit evidence (`/v1/audit/exports?format=jsonl`), complete partner adjudication of false-allows / false-denies, delete retained pilot data per agreement if stopping, or initiate a **new** Gate G7 risk review for any live extension.
