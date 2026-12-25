-- =============================================================================
-- Handrail 30-Day Shadow Pilot — Least-Privilege PostgreSQL Read-Only Role
-- =============================================================================
-- DBA MUST review database name, schema name, table name, PUBLIC grants, and
-- inherited role memberships before running against any partner environment.
-- This template grants SELECT ONLY on the approved snapshot/concurrency columns
-- for customer.set_support_tier@1 (zero PII columns, zero DML/DDL privileges).
-- =============================================================================

-- 1. Create dedicated login role (replace placeholder password out-of-band)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_shadow_reader') THEN
    CREATE ROLE handrail_shadow_reader
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS
      PASSWORD 'REPLACE_WITH_OUT_OF_BAND_SECRET';
  END IF;
END
$$;

-- 2. Restrict database and schema permissions
REVOKE ALL ON DATABASE crm FROM PUBLIC;
GRANT CONNECT ON DATABASE crm TO handrail_shadow_reader;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO handrail_shadow_reader;

-- 3. Grant column-scoped SELECT ONLY on approved snapshot + concurrency fields
--    Deliberately excludes email, phone, payment_reference, and account_name.
REVOKE ALL ON TABLE public.customers FROM handrail_shadow_reader;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.customers FROM handrail_shadow_reader;
GRANT SELECT (customer_id, support_tier, version, updated_at)
  ON TABLE public.customers TO handrail_shadow_reader;

-- 4. Force every transaction opened by this role into read-only mode
ALTER ROLE handrail_shadow_reader IN DATABASE crm
  SET default_transaction_read_only = on;

-- 5. Operator audit check (must return ZERO write grants and NO superuser/inherit)
SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls
  FROM pg_roles
 WHERE rolname = 'handrail_shadow_reader';

SELECT grantee, table_schema, table_name, privilege_type
  FROM information_schema.role_table_grants
 WHERE grantee = 'handrail_shadow_reader';

SELECT grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE grantee = 'handrail_shadow_reader'
 ORDER BY column_name;
