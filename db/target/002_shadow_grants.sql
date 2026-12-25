-- Local synthetic reader only: no target write or execution authority.
BEGIN;
CREATE ROLE handrail_reader LOGIN PASSWORD 'local_demo_target_reader' NOSUPERUSER NOCREATEROLE NOCREATEDB;
REVOKE ALL ON SCHEMA handrail FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA handrail FROM PUBLIC;
GRANT USAGE ON SCHEMA handrail TO handrail_reader;
GRANT SELECT ON handrail.account TO handrail_reader;
COMMIT;
