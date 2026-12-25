-- Day 3 synthetic identity fixture. Owner-only provisioning; no customer credentials.
BEGIN;
ALTER TABLE handrail.agent_tokens ADD COLUMN expires_at timestamptz NOT NULL DEFAULT '2027-01-31T00:00:00Z';
ALTER TABLE handrail.agent_tokens ADD CONSTRAINT agent_digest_format CHECK (token_digest ~ '^[0-9a-f]{64}$');
ALTER TABLE handrail.agent_tokens ADD UNIQUE (token_digest,organization_id);
CREATE TABLE handrail.agent_scopes (
 token_digest text NOT NULL,
 organization_id uuid NOT NULL, target_id uuid NOT NULL, environment text NOT NULL, operation text NOT NULL,
 PRIMARY KEY (token_digest,target_id,operation),
 FOREIGN KEY (token_digest,organization_id) REFERENCES handrail.agent_tokens(token_digest,organization_id) ON DELETE CASCADE,
 FOREIGN KEY (organization_id,target_id) REFERENCES handrail.targets(organization_id,id)
);
INSERT INTO handrail.agent_scopes VALUES
('67b2d4cd440031d18015eea32db72c1b93b1c5e329119ea56b52b8d65b589ffd','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','demo','account.set_support_tier');
CREATE TABLE handrail.human_sessions (
 session_digest text PRIMARY KEY CHECK (session_digest ~ '^[0-9a-f]{64}$'),
 csrf_digest text NOT NULL CHECK (csrf_digest ~ '^[0-9a-f]{64}$'),
 organization_id uuid NOT NULL, principal_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 FOREIGN KEY (organization_id,principal_id) REFERENCES handrail.principals(organization_id,id)
);
CREATE TABLE handrail.auth_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid, principal_id uuid, kind text NOT NULL,
 outcome text NOT NULL CHECK (outcome IN ('allowed','denied','disabled')),
 created_at timestamptz NOT NULL DEFAULT now()
);
-- Synthetic identities with independently controlled passwords. Never redistribute to customers.
INSERT INTO handrail.principals(organization_id,id,kind,name) VALUES
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011','human','Demo administrator'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000012','human','Demo approver'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000013','human','Demo viewer'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000014','human','Demo developer'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000015','service','Idle worker');
INSERT INTO handrail.principal_roles(organization_id,principal_id,role) VALUES
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011','admin'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000012','operations_approver'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000013','viewer'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000014','developer'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000015','service');
INSERT INTO handrail.user_credentials(organization_id,principal_id,username,password_hash) VALUES
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011','admin','$2a$12$9yIaINvLgD6BQEjCSmY6ouv53jjdOnwwRmWm0iYdekBAmCRzzpJJG'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000012','approver','$2a$12$9z5DCE26HF7//z5a9ikaYuRpd50omvnSFovHTdyp6CwcRX4pSklqy'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000013','viewer','$2a$12$XHGTtD0QG2jEy7srdyVLoeZTXprJxe0ANGiCKNGdlHJgCw/FYk7g2'),
('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000014','developer','$2a$12$TyvnfpC/vBJlkhOAgZzRFuS3vP7bZNDpmgWN0X/PGH2ZC6H3uZB2e');
GRANT SELECT ON handrail.principal_roles,handrail.agent_scopes,handrail.user_credentials,handrail.human_sessions TO handrail_api;
GRANT INSERT ON handrail.human_sessions,handrail.auth_events TO handrail_api;
GRANT UPDATE(revoked_at) ON handrail.human_sessions TO handrail_api;
REVOKE ALL ON handrail.organizations FROM handrail_worker;
-- Defense in depth: app must begin a transaction and set context from authenticated identity.
-- The API DB role is trusted middleware, not an agent credential; custom session settings
-- are NOT a security barrier against compromise of that DB role.
ALTER TABLE handrail.actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE handrail.action_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY actions_read ON handrail.actions FOR SELECT TO handrail_api USING (
 organization_id::text=current_setting('handrail.org',true) AND
 (agent_id::text=current_setting('handrail.actor',true) OR current_setting('handrail.human_read',true)='yes')
);
CREATE POLICY actions_insert ON handrail.actions FOR INSERT TO handrail_api WITH CHECK (
 organization_id::text=current_setting('handrail.org',true) AND
 agent_id::text=current_setting('handrail.actor',true) AND
 current_setting('handrail.human_read',true)='no' AND state IN ('DENIED','SHADOW_RECORDED')
);
CREATE POLICY events_read ON handrail.action_events FOR SELECT TO handrail_api USING (
 EXISTS (SELECT 1 FROM handrail.actions a WHERE a.organization_id=action_events.organization_id AND a.id=action_events.action_id)
);
CREATE POLICY events_insert ON handrail.action_events FOR INSERT TO handrail_api WITH CHECK (
 current_setting('handrail.human_read',true)='no' AND
 EXISTS (SELECT 1 FROM handrail.actions a WHERE a.organization_id=action_events.organization_id AND a.id=action_events.action_id)
 AND event_type IN ('action.denied','action.shadow_recorded')
);
COMMIT;
