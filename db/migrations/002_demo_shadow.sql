-- Disposable synthetic fixture only. Never apply to production.
BEGIN;
CREATE TABLE handrail.agent_tokens (
 organization_id uuid NOT NULL, principal_id uuid NOT NULL, token_digest text PRIMARY KEY,
 active boolean NOT NULL DEFAULT true,
 FOREIGN KEY (organization_id,principal_id) REFERENCES handrail.principals(organization_id,id)
);
INSERT INTO handrail.organizations(id,name) VALUES ('10000000-0000-4000-8000-000000000001','Synthetic demo');
INSERT INTO handrail.principals(organization_id,id,kind,name) VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','agent','Local demo agent');
INSERT INTO handrail.agent_tokens VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','67b2d4cd440031d18015eea32db72c1b93b1c5e329119ea56b52b8d65b589ffd',true);
INSERT INTO handrail.principal_roles(organization_id,principal_id,role) VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','agent');
INSERT INTO handrail.targets(organization_id,id,name,environment,status,owner,operation_allowlist,credential_ref) VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','demo-postgres','demo','shadow','synthetic','["account.set_support_tier"]','local-read-only');
INSERT INTO handrail.environment_status(organization_id,environment,mode) VALUES ('10000000-0000-4000-8000-000000000001','demo','shadow');
INSERT INTO handrail.policy_versions(organization_id,id,version,digest,policy_document,environment,valid_until) VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004',1,'9d570de9b214dcfda3251f01ad61d904212e558fc354a810cc23bc0281215e1a','{"schemaVersion":1,"policyId":"demo-support-tier-v1","environment":"demo","defaultDecision":"deny","validUntil":"2027-01-31T00:00:00Z","operations":{"account.set_support_tier":{"target":"demo-postgres","allowedResourceIds":["acct_demo_101","acct_demo_102"],"allowedFields":["support_tier"],"allowedTransitions":[{"from":"standard","to":"priority","decision":"require_approval","approverRole":"operations_approver","approvalTtlSeconds":900},{"from":"priority","to":"priority","decision":"no_op"}],"denyIf":[]}}}','demo','2027-01-31T00:00:00Z');
-- Local-only publicly documented fixture passwords, never customer credentials.
CREATE ROLE handrail_api LOGIN PASSWORD 'local_demo_state_api' NOSUPERUSER NOCREATEROLE NOCREATEDB;
CREATE ROLE handrail_worker LOGIN PASSWORD 'local_demo_state_worker' NOSUPERUSER NOCREATEROLE NOCREATEDB;
GRANT USAGE ON SCHEMA handrail TO handrail_api,handrail_worker;
GRANT SELECT ON handrail.organizations,handrail.principals,handrail.agent_tokens,handrail.targets,handrail.environment_status,handrail.policy_versions,handrail.actions,handrail.action_events TO handrail_api;
GRANT INSERT ON handrail.actions,handrail.action_events TO handrail_api;
GRANT SELECT ON handrail.organizations TO handrail_worker;
COMMIT;
