-- =============================================================================
-- Handrail Control Plane — Restricted Runtime Database Role
-- =============================================================================
-- Run as the database bootstrap/owner account AFTER all migrations (002..007)
-- have created the Control Plane schema. The running API MUST NOT use the
-- bootstrap superuser.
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

DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM handrail_cp_runtime', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO handrail_cp_runtime', current_database());
END
$$;

REVOKE ALL ON SCHEMA public FROM handrail_cp_runtime;
GRANT USAGE ON SCHEMA public TO handrail_cp_runtime;

-- The API performs ordinary row CRUD only. It cannot create schemas, tables,
-- roles or databases. Append-only audit triggers and explicit table revokes
-- keep sensitive tables protected.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON ALL TABLES IN SCHEMA public TO handrail_cp_runtime;
GRANT USAGE, SELECT, UPDATE
  ON ALL SEQUENCES IN SCHEMA public TO handrail_cp_runtime;
GRANT EXECUTE
  ON ALL FUNCTIONS IN SCHEMA public TO handrail_cp_runtime;

-- Preserve least-privilege boundaries from migrations 002..007:
-- 1. Global federated identity PII (identity_accounts) is NEVER directly
--    selectable/mutable by the ordinary runtime role; access goes strictly
--    through SECURITY DEFINER narrow lookup functions.
-- 2. Audit events are strictly append-only (no UPDATE, DELETE, or TRUNCATE).
DO $$
BEGIN
  IF to_regclass('public.identity_accounts') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.identity_accounts FROM handrail_cp_runtime;
  END IF;
  IF to_regclass('public.audit_events') IS NOT NULL THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_events FROM handrail_cp_runtime;
  END IF;
END
$$;

-- Future objects created by the current migration owner inherit runtime grants.
-- Keep migrations as a separate privileged deployment step.
DO $$
BEGIN
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO handrail_cp_runtime',
    current_user
  );
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO handrail_cp_runtime',
    current_user
  );
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO handrail_cp_runtime',
    current_user
  );
END
$$;

SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole,
       rolcreatedb, rolreplication, rolbypassrls
  FROM pg_roles
 WHERE rolname = 'handrail_cp_runtime';
