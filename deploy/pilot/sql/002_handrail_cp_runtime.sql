-- =============================================================================
-- Handrail Control Plane — Restricted Runtime Database Role
-- =============================================================================
-- Run as the database bootstrap/owner account after migrations have created the
-- Control Plane schema. The running API MUST NOT use the bootstrap superuser.
-- Provision the runtime password out-of-band, then use: \password handrail_cp_runtime
-- =============================================================================

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_cp_runtime') THEN
    CREATE ROLE handrail_cp_runtime LOGIN;
  END IF;
END
$$;

ALTER ROLE handrail_cp_runtime
  WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

DO $$
DECLARE membership RECORD;
BEGIN
  FOR membership IN
    SELECT parent.rolname
      FROM pg_auth_members m
      JOIN pg_roles member_role ON member_role.oid = m.member
      JOIN pg_roles parent ON parent.oid = m.roleid
     WHERE member_role.rolname = 'handrail_cp_runtime'
  LOOP
    EXECUTE format('REVOKE %I FROM %I', membership.rolname, 'handrail_cp_runtime');
  END LOOP;
END
$$;

REVOKE ALL ON DATABASE handrail_control_plane FROM handrail_cp_runtime;
GRANT CONNECT ON DATABASE handrail_control_plane TO handrail_cp_runtime;
REVOKE ALL ON SCHEMA public FROM handrail_cp_runtime;
GRANT USAGE ON SCHEMA public TO handrail_cp_runtime;

-- The API performs ordinary row CRUD only. It cannot create schemas, tables,
-- roles or databases. Append-only audit triggers remain authoritative.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON ALL TABLES IN SCHEMA public TO handrail_cp_runtime;
GRANT USAGE, SELECT, UPDATE
  ON ALL SEQUENCES IN SCHEMA public TO handrail_cp_runtime;
GRANT EXECUTE
  ON ALL FUNCTIONS IN SCHEMA public TO handrail_cp_runtime;

-- Future objects created by the bootstrap/migration owner inherit the same
-- runtime grants. Keep migrations as a separate privileged deployment step.
ALTER DEFAULT PRIVILEGES FOR ROLE handrail_cp_bootstrap IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO handrail_cp_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE handrail_cp_bootstrap IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO handrail_cp_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE handrail_cp_bootstrap IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO handrail_cp_runtime;

SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole,
       rolcreatedb, rolreplication, rolbypassrls
  FROM pg_roles
 WHERE rolname = 'handrail_cp_runtime';
