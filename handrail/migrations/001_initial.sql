CREATE TABLE proposals (
    id uuid PRIMARY KEY,
    version integer NOT NULL DEFAULT 1,
    state text NOT NULL CHECK (state IN (
        'proposed','previewed','awaiting_approval','approved','rejected','executing',
        'applied','conflicted','failed','expired','undo_requested','undone','undo_conflicted','cancelled'
    )),
    agent_id text NOT NULL,
    requester text NOT NULL,
    idempotency_key text NOT NULL,
    target_schema text NOT NULL,
    target_table text NOT NULL,
    set_values jsonb NOT NULL,
    where_eq jsonb NOT NULL,
    reason text NOT NULL,
    ticket_ref text,
    schema_fp text NOT NULL,
    policy_version text NOT NULL,
    diff_digest text NOT NULL,
    request_digest text NOT NULL,
    expires_at timestamptz NOT NULL,
    slack_channel_id text,
    slack_message_ts text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (agent_id, idempotency_key)
);

CREATE TABLE proposal_rows (
    proposal_id uuid NOT NULL REFERENCES proposals(id),
    row_number integer NOT NULL,
    row_hash bytea NOT NULL,
    snapshot_nonce bytea NOT NULL,
    snapshot_ciphertext bytea NOT NULL,
    snapshot_key_id text NOT NULL,
    PRIMARY KEY (proposal_id, row_number)
);

CREATE TABLE approvals (
    id bigserial PRIMARY KEY,
    proposal_id uuid NOT NULL REFERENCES proposals(id),
    approver_id text NOT NULL,
    approval_kind text NOT NULL DEFAULT 'apply' CHECK (approval_kind IN ('apply', 'undo')),
    diff_digest text NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approved', 'rejected', 'undo_requested')),
    platform text NOT NULL,
    platform_action_id text NOT NULL UNIQUE,
    decided_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (proposal_id, approver_id, approval_kind)
);

CREATE TABLE events (
    seq bigserial PRIMARY KEY,
    proposal_id uuid NOT NULL REFERENCES proposals(id),
    kind text NOT NULL,
    payload jsonb NOT NULL,
    prev_hash bytea,
    hash bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE executions (
    proposal_id uuid NOT NULL REFERENCES proposals(id),
    kind text NOT NULL CHECK (kind IN ('apply', 'undo')),
    xid8 text NOT NULL,
    status text NOT NULL CHECK (status IN ('intent', 'committed', 'aborted')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (proposal_id, kind)
);

CREATE TABLE outbox (
    id bigserial PRIMARY KEY,
    proposal_id uuid NOT NULL REFERENCES proposals(id),
    kind text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    attempts integer NOT NULL DEFAULT 0,
    available_at timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz,
    delivered_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_pending_idx ON outbox(available_at,id) WHERE delivered_at IS NULL;
CREATE UNIQUE INDEX outbox_proposal_kind_idx ON outbox(proposal_id,kind);

CREATE TABLE kill_switch (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    changed_by text,
    changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO kill_switch(singleton, enabled) VALUES (true, false);

REVOKE UPDATE, DELETE ON events FROM PUBLIC;
