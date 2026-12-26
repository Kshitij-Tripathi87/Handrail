-- =============================================================================
-- Handrail 30-Day Shadow Pilot — Least-Privilege PostgreSQL Read-Only Role
-- =============================================================================
-- DBA REVIEW REQUIRED. Confirm database/schema/table identifiers and audit
-- existing PUBLIC grants before execution. This script modifies only the
-- Handrail role; it deliberately does not revoke privileges from PUBLIC.
--
-- Provision the password out-of-band after this script, for example with the
-- interactive psql command:  \password handrail_shadow_reader
-- Never commit or paste the partner password into this file.
-- =============================================================================

\set ON_ERROR_STOP on

-- 1. Create the role if absent, then force safe attributes on NEW and EXISTING roles.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_shadow_reader') THEN
    CREATE ROLE handrail_shadow_reader LOGIN;
  END IF;
END
$$;

ALTER ROLE handrail_shadow_reader
  WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

-- 2. Remove every parent-role membership from this login.
--    NOINHERIT alone is insufficient because SET ROLE may otherwise be possible.
DO $$
DECLARE membership RECORD;
BEGIN
  FOR membership IN
    SELECT parent.rolname
      FROM pg_auth_members m
      JOIN pg_roles member_role ON member_role.oid = m.member
      JOIN pg_roles parent ON parent.oid = m.roleid
     WHERE member_role.rolname = 'handrail_shadow_reader'
  LOOP
    EXECUTE format('REVOKE %I FROM %I', membership.rolname, 'handrail_shadow_reader');
  END LOOP;
END
$$;

-- 3. Restrict only this Handrail role's database/schema/table privileges.
REVOKE ALL ON DATABASE crm FROM handrail_shadow_reader;
GRANT CONNECT ON DATABASE crm TO handrail_shadow_reader;

REVOKE ALL ON SCHEMA public FROM handrail_shadow_reader;
GRANT USAGE ON SCHEMA public TO handrail_shadow_reader;

REVOKE ALL ON TABLE public.customers FROM handrail_shadow_reader;
GRANT SELECT (customer_id, support_tier, version, updated_at)
  ON TABLE public.customers TO handrail_shadow_reader;

-- 4. Force transactions opened by this role into read-only mode.
ALTER ROLE handrail_shadow_reader IN DATABASE crm
  SET default_transaction_read_only = on;

-- 5. DBA verification queries. All role flags should be false except rolcanlogin.
SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
       rolreplication, rolbypassrls
  FROM pg_roles
 WHERE rolname = 'handrail_shadow_reader';

SELECT parent.rolname AS parent_role, m.inherit_option, m.set_option
  FROM pg_auth_members m
  JOIN pg_roles member_role ON member_role.oid = m.member
  JOIN pg_roles parent ON parent.oid = m.roleid
 WHERE member_role.rolname = 'handrail_shadow_reader';

SELECT grantee, table_schema, table_name, privilege_type
  FROM information_schema.role_table_grants
 WHERE grantee = 'handrail_shadow_reader';

SELECT grantee, table_schema, table_name, column_name, privilege_type
  FROM information_schema.column_privileges
 WHERE grantee = 'handrail_shadow_reader'
 ORDER BY column_name;
