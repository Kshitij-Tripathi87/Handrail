# PostgreSQL role setup

Handrail expects a target login with no direct table privileges and `NOINHERIT`. Grant it membership in the configured `handrail_reader` and `handrail_writer` roles so the application can use `SET LOCAL ROLE`. Do not make either role an owner, superuser, or `BYPASSRLS` role.

The application uses the reader role for `read_rows` and catalog display. It uses the writer role for rollback-only preview, apply, and undo. The writer needs SELECT on every supported column because conflict checks hash full rows. UPDATE is granted only on configured writable columns.

For each configured table, `handrail permissions` prints SQL similar to:

```sql
GRANT USAGE ON SCHEMA public TO handrail_reader;
GRANT SELECT ON TABLE public.subscriptions TO handrail_reader;
GRANT USAGE ON SCHEMA public TO handrail_writer;
GRANT SELECT ON TABLE public.subscriptions TO handrail_writer;
GRANT UPDATE (status, seat_limit, trial_ends_at)
  ON TABLE public.subscriptions TO handrail_writer;
GRANT handrail_reader, handrail_writer TO handrail_runtime;
ALTER ROLE handrail_runtime NOINHERIT;
```

Review generated SQL before applying it. Keep the migration owner and sidecar runtime login separate. The target login must not own target tables, change grants, create functions, or alter schema objects.

The CLI also prints column-scoped sidecar grants. Apply them as the migration owner. They create a separate `handrail_sidecar_runtime` role and grant that role to the configured application login, which avoids granting membership or broad sidecar access to the target database login. Use a separate `STORE_MIGRATION_DSN` for numbered migrations and `STORE_ADMIN_DSN` for the write-gate command. Normal service reads and execution use `STORE_DSN` with the restricted runtime role.
