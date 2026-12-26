# Runbook 13 — Production identity and membership migration

**Applies to:** normalized PostgreSQL Control Plane schema  
**Migration:** `db/migrations/004_production_identity_membership.sql`  
**Prerequisites:** base schema `002_handbook_v1_schema.sql`, backend/tenant RLS migration `003_backend_scale_rls_and_harness.sql`, restricted runtime role `handrail_cp_runtime`.

## What this migration changes

- Adds global OIDC `identity_accounts`, uniquely keyed by exact issuer + subject.
- Adds tenant-scoped `identity_memberships` linking an identity to the existing tenant-local `users` principal.
- Adds tenant-scoped human `user_role_bindings` and backfills the currently supported human roles from `users.role`.
- Adds tenant-scoped `organization_invitations` with hashed tokens and expiry.
- Enables and forces RLS on all three new tenant tables.
- Restricts direct runtime SQL access to global identity PII; only narrow upsert and exact-lookup functions are executable by the runtime role.

This migration does not create or deliver invitation emails, change OIDC callback behavior, change authorization decisions in the API, or enable multi-tenant UI. Those integrations must be deployed in a coordinated application release. Existing login remains on its current path until that release is enabled.

## Preflight

1. Identify the exact application and database release SHA.
2. Confirm the target DB is PostgreSQL 16 and the current database name.
3. Verify connection is made using the migration owner/bootstrap identity, never `handrail_cp_runtime`.
4. Confirm `handrail_cp_runtime` exists, is `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, and is not a member of a privileged role.
5. Confirm the current migration sequence 002 + 003 is present.
6. Take an encrypted backup and record its identifier. Confirm restore point and owner.
7. Review the list of legacy `users.role` values. Only `org_owner`, `security_admin`, `policy_admin`, `reviewer`, and `auditor` are backfilled; machine/system role strings are deliberately excluded.

## Apply to an existing database

Run from the checked-out release directory, with a privileged migration connection supplied out-of-band:

```bash
psql "$HANDRAIL_MIGRATION_DATABASE_URL" \
  -v ON_ERROR_STOP=1 \
  -f db/migrations/004_production_identity_membership.sql
```

Do not place the URL or password in shell history, command-line arguments visible to other users, logs or CI output. Use the organization's approved secret injection mechanism.

## Verify after migration

Run these queries as the migration owner and retain output with the release record:

```sql
SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'identity_memberships',
    'user_role_bindings',
    'organization_invitations'
  )
ORDER BY c.relname;

SELECT
  has_table_privilege('handrail_cp_runtime', 'public.identity_accounts', 'SELECT') AS runtime_can_read_identity_table,
  has_function_privilege(
    'handrail_cp_runtime',
    'public.handrail_lookup_identity_id(text,text)',
    'EXECUTE'
  ) AS runtime_can_lookup_identity,
  has_function_privilege(
    'handrail_cp_runtime',
    'public.handrail_upsert_identity(text,text,text,boolean)',
    'EXECUTE'
  ) AS runtime_can_upsert_identity;
```

Expected:
- Three tenant-owned tables report `relrowsecurity = true` and `relforcerowsecurity = true`.
- `runtime_can_read_identity_table = false`.
- Both narrow function privileges are true.

The CI PostgreSQL 16 qualification test also verifies verified-email behavior, identity lookup, same-person multi-tenant membership, local-role rows, invitation persistence, cross-tenant read/write denial and runtime role restrictions. Do not treat this SQL verification alone as proof that the application auth flow has been integrated.

## Rollback / recovery

The migration is additive and intentionally does not drop or rewrite existing users. Do not run a destructive reverse migration automatically. If application deployment must be rolled back:
- Roll back the application image to a version that does not read the new tables.
- Leave the additive tables and functions in place.
- Revoke the new function privileges only if the security owner directs it and the application has stopped calling them.
- Preserve audit-relevant invitation and identity records under the agreed retention policy.
- Restore the database only for demonstrated corruption, after assessing the target and audit effects.

## Known implementation boundary

This schema foundation is not yet a complete multi-organization login and invitation experience. OIDC callback integration, tenant selection, invitation email delivery, membership acceptance, membership revocation/session invalidation, role-binding authorization and browser flows are follow-on application work. Until those are implemented and tested, do not advertise self-service organization membership as available.
