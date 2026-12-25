-- Synthetic target DB schema — DISPOSABLE DEMO TARGET ONLY
-- NOT the customer's production database. Never reuse on real data.
--
-- Create:
--   account table with version + support_tier (P0 wedge resource)
--   operation_ledger with unique action_id + request_digest
--   account.set_support_tier() reviewed function enforcing:
--       - version precondition (atomic conditional update)
--       - business invariant (only allowlisted transitions)
--       - idempotency via action_id
--       - atomic commit with ledger entry
-- Seeded synthetic rows (acct_demo_101/102/103).

BEGIN;

CREATE SCHEMA IF NOT EXISTS handrail;

-- Synthetic demo account
CREATE TABLE handrail.account (
  account_id text PRIMARY KEY,
  account_name text NOT NULL,
  support_tier text NOT NULL CHECK (support_tier IN ('standard', 'priority', 'critical')),
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Operation ledger — durable record of every controlled write to this target
CREATE TABLE handrail.operation_ledger (
  id uuid PRIMARY KEY,
  action_id text NOT NULL,
  operation text NOT NULL,
  resource_id text NOT NULL,
  arguments jsonb NOT NULL,
  request_digest text NOT NULL,
  result text NOT NULL CHECK (result IN ('success', 'no-effect', 'conflict', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (action_id, request_digest)
);

-- Seed rows (synthetic demo data only)
INSERT INTO handrail.account (account_id, account_name, support_tier, version) VALUES
  ('acct_demo_101', 'Synthetic Account 101', 'standard', 1),
  ('acct_demo_102', 'Synthetic Account 102', 'priority', 3),
  ('acct_demo_103', 'Synthetic Account 103', 'critical', 5);

-- Index for conflict detection
CREATE INDEX operation_ledger_action_idx ON handrail.operation_ledger (action_id);

-- Allowlist order: standard -> priority requires approval; standard -> standard is no-op
-- Denied transitions: priority -> critical (not in P0 allowlist), etc.
-- The policy evaluator (packages/policy) is the authority; this function
-- double-checks the invariant atomically inside the transaction.
CREATE OR REPLACE FUNCTION handrail.set_support_tier(
  p_action_id uuid,
  p_request_digest text,
  p_resource_id text,
  p_expected_version bigint,
  p_support_tier text,
  p_agent_id text
) RETURNS TABLE (success boolean, result_version bigint, ledger_id uuid) LANGUAGE plpgsql AS $$
DECLARE
  current_tier text;
  current_version bigint;
  ledger_result uuid;
  existing_action uuid;
  existing_digest text;
BEGIN
  -- Idempotency: if this action already wrote, return stored result
  SELECT id, request_digest INTO existing_action, existing_digest
    FROM handrail.operation_ledger WHERE action_id = p_action_id::text;
  IF existing_action IS NOT NULL THEN
    IF existing_digest = p_request_digest THEN
      -- Same content: return stored result (no duplicate effect)
      SELECT result_version INTO result_version FROM handrail.account WHERE account_id = p_resource_id;
      RETURN QUERY SELECT true, result_version, ledger_id;
    ELSE
      -- Same action ID, different content: conflict
      RETURN QUERY SELECT false, NULL::bigint, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  -- Lock the row
  SELECT support_tier, version INTO current_tier, current_version
    FROM handrail.account WHERE account_id = p_resource_id FOR UPDATE;

  IF current_tier IS NULL THEN
    RETURN QUERY SELECT false, NULL::bigint, NULL::uuid;
    RETURN;
  END IF;

  -- Version precondition (atomic)
  IF current_version != p_expected_version THEN
    RETURN QUERY SELECT false, NULL::bigint, NULL::uuid;
    RETURN;
  END IF;

  -- No-op: unchanged tier — no mutation, no ledger entry
  IF current_tier = p_support_tier THEN
    RETURN QUERY SELECT true, current_version, NULL::uuid;
    RETURN;
  END IF;

  -- Business invariant: only allowlisted transitions pass
  IF NOT (current_tier = 'standard' AND p_support_tier = 'priority') THEN
    RETURN QUERY SELECT false, NULL::bigint, NULL::uuid;
    RETURN;
  END IF;

  -- Atomic business update + ledger entry
  ledger_result := gen_random_uuid();
  INSERT INTO handrail.operation_ledger (id, action_id, operation, resource_id, arguments, request_digest, result)
    VALUES (ledger_result, p_action_id::text, 'account.set_support_tier', p_resource_id,
            jsonb_build_object('support_tier', p_support_tier), p_request_digest, 'success');

  UPDATE handrail.account
    SET support_tier = p_support_tier, version = version + 1, updated_at = now()
    WHERE account_id = p_resource_id AND version = p_expected_version;

  SELECT version INTO result_version FROM handrail.account WHERE account_id = p_resource_id;
  RETURN QUERY SELECT true, result_version, ledger_result;
END;
$$;

COMMIT;
