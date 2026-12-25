-- Worker does not need target reads or writes during Day 3.
BEGIN;
CREATE ROLE handrail_target_worker LOGIN PASSWORD 'local_demo_target_worker' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT;
REVOKE ALL ON SCHEMA handrail FROM handrail_target_worker;
COMMIT;
