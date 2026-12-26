# SOURCE PART 005

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `deploy/pilot/.env.pilot-edge.example`

- Blob SHA: `94ae8ab4fb2b065ed3e00b0edde8ad784bc6cee074f5e49fec3599ab049a549f`
- Characters: 633

```text
# Handrail Partner Pilot — Customer Edge Host Environment Template
# Store the three referenced files in the partner secret manager / protected host path.
HANDRAIL_CONTROL_PLANE_URL=https://handrail-pilot.partner.example
HANDRAIL_EDGE_TOKEN_HOST_PATH=./secrets/edge_token
HANDRAIL_DB_URL_HOST_PATH=./secrets/partner_target_db_url
HANDRAIL_DB_CA_HOST_PATH=./secrets/partner_pg_ca.pem
HANDRAIL_EDGE_ID=00000000-0000-4000-8000-000000000003
HANDRAIL_TENANT_ID=00000000-0000-4000-8000-000000000001
HANDRAIL_ENVIRONMENT_ID=00000000-0000-4000-8000-000000000002
HANDRAIL_ENVIRONMENT_NAME=pilot-shadow
HANDRAIL_DB_CONNECTION_NAME=crm_primary
```


## FILE: `deploy/pilot/sql/001_handrail_shadow_reader.sql`

- Blob SHA: `6528f2e671a44fbe2bc0e365fb07bd2765c14125964d6eb4f6c40469485aacd8`
- Characters: 3171

```sql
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
```


## FILE: `deploy/pilot/sql/002_handrail_cp_runtime.sql`

- Blob SHA: `02b9f2e4010d34bb96c910c967e46f0e308d097d069ae2ad33cb611815015a28`
- Characters: 2643

```sql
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
```


## FILE: `docs/adr/ADR-001.md`

- Blob SHA: `605b540c80dabf58d0329356244dbc5d8f091c5898f255b4f71c3fa10c38a27e`
- Characters: 1145

```markdown
# ADR-001: Hybrid Control Plane and Customer-Side Edge Execution Gateway

- **Status:** Accepted (25 December 2026)
- **Context:** Day 0 architecture placed `TARGET_DATABASE_URL` inside both `apps/api` and `apps/worker` on a single host. The Implementation Handbook v1.0 requires a hybrid architecture where customer DB credentials and unredacted undo preimages never leave the customer boundary.
- **Decision:** Separate Handrail into two planes:
  1. `apps/control-plane-api`: manages tenants, identities, action/policy definitions, redacted diffs, human approvals, and append-only audit indexing. Never holds `TARGET_DATABASE_URL` or imports target DB drivers.
  2. `apps/edge-gateway`: runs inside the customer boundary (`local-dev` loopback or `pilot-hybrid` outbound HTTPS/mTLS), compiles actions locally from Ed25519-signed policy bundles, executes short transactions, stores AES-256-GCM preimages locally, and syncs redacted receipts.
- **Consequences:** Inbound firewall openings to customer DBs are eliminated; control-plane compromise cannot directly mutate target databases; requires an explicit signed wire protocol between planes.
```


## FILE: `docs/adr/ADR-002.md`

- Blob SHA: `3cc0296bd1643744b77138f01688da6121282f65059062ccac3bba423a6f34e5`
- Characters: 1013

```markdown
# ADR-002: Cutover to Canonical `/v1/change-proposals` API and 12-State Lifecycle

- **Status:** Accepted (25 December 2026)
- **Context:** The starter repo used `/v1/actions` with states `RECEIVED..VERIFIED`, whereas Handbook v1.0 (§6.1, §7.3, §7.6) and Pilot Scenarios `T01–T22` require `/v1/change-proposals`, `STALE`, `UNDO_PENDING`, `UNDONE`, `UNDO_BLOCKED`, and a canonical error model.
- **Decision:** Perform a clean cutover (no dual parallel `/v1/actions` API) to `/v1/change-proposals` and the 12-state machine (`PROPOSED`, `PENDING_REVIEW`, `APPROVED`, `APPLYING`, `APPLIED`, `STALE`, `FAILED`, `REJECTED`, `EXPIRED`, `UNDO_PENDING`, `UNDONE`, `UNDO_BLOCKED`), with a mandatory `terminal_reason` taxonomy on `REJECTED` and a `reconciliation_required` flag on unresolved `APPLYING`/`UNDO_PENDING` records.
- **Consequences:** Eliminates dual-state-machine matrix bloat; updates `packages/contracts`, `packages/sdk`, `apps/control-plane-api`, `apps/review-console`, and DB schemas atomically in Step C4.
```


## FILE: `docs/adr/ADR-003.md`

- Blob SHA: `2aeae264e634407943cdeac832e49bf0b7778c7da4e943334e91caa5446e84c1`
- Characters: 966

```markdown
# ADR-003: Multi-Engine Database Scope (SQLite, PostgreSQL, MySQL/MariaDB)

- **Status:** Accepted (25 December 2026)
- **Context:** Day 0 targeted PostgreSQL only (`adapters/postgres`). Handbook v1.0 scopes initial supported engines to PostgreSQL, MySQL/MariaDB, and SQLite (local/dev/test), while deferring SQL Server, Oracle, and document databases.
- **Decision:** Introduce `@handrail/db-adapters` (`core`, `sqlite` via built-in `node:sqlite`, `postgres` via `pg`, `mysql` via `mysql2/promise`) sharing one adapter contract suite (`T04`, `T05`, `T12`, `T13`, `T17`, `T18`), backed by a three-tier evidence model (Tier 1 SQLite local, Tier 2 WSL2 PG/MySQL, Tier 3 pinned CI containers).
- **Consequences:** Full `T01–T22` verification runs immediately on Windows via `node:sqlite` (`3.54.0`) without Docker, while row-level locking (`SELECT ... FOR UPDATE`) is honestly verified only against real PostgreSQL and MySQL instances (never extrapolated from SQLite).
```


## FILE: `docs/adr/ADR-004.md`

- Blob SHA: `210eafe787f7943e5037a210ad36480bfd44d6f9382811703734825ce674ffa1`
- Characters: 880

```markdown
# ADR-004: Decoupled MCP, Provider Adapters, and LangGraph Reference Agent

- **Status:** Accepted (25 December 2026)
- **Context:** Day 0 excluded MCP and model adapters from P0. Handbook v1.0 and Pilot Day 3 require MCP (stdio + HTTP OAuth 2.1), REST, LangGraph pause/resume, and real-model testing across at least two model families (OpenAI, Anthropic, Gemini, Ollama, vLLM).
- **Decision:** Keep authorization, policy evaluation, and execution 100% deterministic and model-free (`packages/policy`, `apps/control-plane-api`, `apps/edge-gateway`). Deliver `packages/mcp-server` (strictly 5 Handbook §7.4 tools), `packages/provider-adapters`, `apps/reference-agent`, and `tests/agent-evals` as decoupled integration packages.
- **Consequences:** No LLM or model API key is ever required to operate Handrail's safety boundary; model rationale remains untrusted display text only.
```


## FILE: `docs/adr/ADR-005.md`

- Blob SHA: `7ed55d8536f84b6dd662ab877c311fac7879837ec635d11ea05c74edf685a75c`
- Characters: 839

```markdown
# ADR-005: Conditional Undo via Encrypted Edge Preimages

- **Status:** Accepted (25 December 2026)
- **Context:** Day 0 modeled compensation only as a fresh reverse proposal. Handbook v1.0 §6.5 and Pilot `T17–T18` require conditional undo that restores only Handrail-changed columns and blocks (`UNDO_BLOCKED`) if any later actor modified those columns.
- **Decision:** Store full before/applied column preimages exclusively at the Edge Gateway (`edge_preimages`), encrypted with AES-256-GCM (`key_id` + AAD `${tenant_id}:${proposal_id}:${action_version}`), and implement `POST /v1/change-proposals/:id/undo` + `request_undo` MCP tool.
- **Consequences:** Raw preimage PII stays inside the customer VPC; later operator edits are never overwritten; non-transactional external connectors remain explicitly non-undoable (`undo.mode: none`).
```


## FILE: `docs/adr/ADR-006.md`

- Blob SHA: `d5ae1ae627b6d27d49f421e70f679dca6b0994608134bd4582ec81330d4aa6c4`
- Characters: 714

```markdown
# ADR-006: Mandatory Human Approval for Production Writes

- **Status:** Accepted (25 December 2026)
- **Context:** Initial requirements contained a conflict between all-human approval and automated policy `allow` transitions.
- **Decision:** Set `production_requires_human_approval = true` for all production writes during the pilot and as default posture. Policy `allow` auto-approval is restricted to non-production environments (or post-pilot explicit opt-in with strict row/column caps and kill switch).
- **Consequences:** Every production mutation is cryptographically bound to an authenticated human reviewer (`reviewer_id !== agent_id`), preview digest, target-set digest, policy version, and expiry TTL.
```


## FILE: `docs/adr/ADR-007.md`

- Blob SHA: `f13759c85d9d585c7c85de39df29f3af108f4e06c49208ae20e4bb771c48f132`
- Characters: 813

```markdown
# ADR-007: Action Registry v1 and `customer.set_support_tier`

- **Status:** Accepted (25 December 2026)
- **Context:** Starter code hardcoded `account.set_support_tier` across `contracts`, `adapters/postgres`, and `worker`, while Handbook §7.5 specifies `customer.set_support_tier` and YAML/JSON-driven registered actions.
- **Decision:** Implement `packages/action-contracts` (`ActionRegistry` v1) compiling strict Zod validators, MCP JSON Schemas, redaction configs, row limits, and undo policies from signed registry definitions. Ship `customer.set_support_tier` (v1) as the default pilot contract while preserving `account.set_support_tier` as a registered test fixture.
- **Consequences:** Adding or tightening an operation no longer requires hardcoding validation across API, SDK, worker, and DB adapters.
```


## FILE: `docs/adr/ADR-008.md`

- Blob SHA: `aa65c4fbe05a77c98677c4ed051ba917d7f955734d73bd69935482667472a4f5`
- Characters: 3652

```markdown
# ADR-008: Shadow-Only Partner Pilot Boundary, Canonical `customer.set_support_tier@1`, `NO_OP` Disposition, and Snapshot Minimization

- **Status:** Accepted (26 December 2026)
- **Baseline:** `origin/main` commit `d253c149cecd8c1592e14eff25e265653abf783d867466d635b502db37b4b124` (PR #7 and PR #8 merged; post-merge CI run `51814667031` 8/8 passing)
- **Context:**
  1. The 30-day design-partner pilot must be strictly **shadow-only** with zero customer-target mutations, while the 7-minute synthetic demo exercises real mutations against disposable fixtures. Currently `environments.write_enabled` is stored in the Control Plane database but not enforced as an un-overridable lock on proposal submission, approval, dispatch, or Edge task execution.
  2. `Handrail_PRD.md` references `account.set_support_tier`, whereas the implemented Action Registry (`ADR-007`) defaults to `customer.set_support_tier@1`.
  3. The deterministic policy engine (`@handrail/policy`) returns `NO_OP` when target rows already match the proposed update, but `ControlPlaneService.edgeCompleteWork()` previously routed `NO_OP` into `PENDING_REVIEW`.
  4. `compileActionPlan()` previously added `sensitivity.redact_columns` (`email`, `phone`, `payment_reference`) to the target SQL `SELECT` read set merely to hash and redact them, over-collecting sensitive PII during partner shadow previews.
- **Decision:**
  1. **Enforced Shadow-Only Environment Lock:** When `environment.write_enabled === false`, the Control Plane rejects any caller requesting `mode: "live"` (`403 FORBIDDEN`), never queues or claims `APPLY` or `UNDO` tasks for that environment, and blocks human approval/apply/undo routes. As defence in depth, the Edge Gateway supports `shadowOnly: true` (`HANDRAIL_EDGE_SHADOW_ONLY=true`) and refuses `APPLY`/`UNDO` locally, backed by a PostgreSQL `SELECT`-only target role (`handrail_shadow_reader`).
  2. **Canonical Action Naming:** Freeze `customer.set_support_tier@1` as the single canonical pilot action name across API, SDK, OpenAPI, MCP, docs, and runbooks. Keep `account.set_support_tier@1` strictly as a legacy/synthetic fixture.
  3. **`NO_OP` Disposition Without a 13th Lifecycle State:** Retain the 12-state proposal machine (`PROPOSED..UNDO_BLOCKED`). When `evaluateProposalPolicy()` returns `NO_OP`, record `proposal.no_op_recorded` (and for shadow proposals `proposal.shadow_preview_recorded` with `policy_decision: "NO_OP"`), leave no `APPLY` outbox task, and transition non-shadow `NO_OP` proposals directly to terminal `REJECTED` (`decision_source: "policy"`, `terminal_reason: "no_op"`) — or stay in `PROPOSED` with `policy_decision: "NO_OP"` in shadow mode — without entering `PENDING_REVIEW` or `APPLYING`.
  4. **Explicit Snapshot/Concurrency Columns & PII Minimization:** Add `target.concurrency_columns` (e.g., `["version", "updated_at"]`) to `ActionDefinitionSchema` and stop automatically adding `sensitivity.redact_columns` to `CompiledPlan.readColumns`. Redaction remains enforced on all outputs/events/exports/metrics, while collection minimization prevents unnecessary PII from being read from customer databases.
- **Consequences:**
  - A customer agent cannot escalate a shadow-only partner environment to live execution, and the Edge Gateway cannot mutate partner data even under Control Plane compromise.
  - Partner shadow previews fetch only primary key, selector, explicit concurrency columns, display columns, and target writable columns.
  - Any future customer live write requires a separate signed release gate (`Gate G7`), IdP-verified MFA step-up, separation of duties, and a customer-reviewed write operation/function.
```


## FILE: `docs/adr/ADR-009.md`

- Blob SHA: `8d049d52bf212e4adacc8e362a5963b123d924129a9eb899608bb4d774662e39`
- Characters: 2172

```markdown
# ADR-009: PostgreSQL 16 Authoritative Coordination, `SKIP LOCKED` Scope, and Lock-Ordering Contract

- **Status:** Accepted (26 December 2026)
- **Baseline:** `origin/main` commit `7827f82` (PR #9, PR #10, and PR #11 merged)
- **Context:**
  Multi-replica stateless Fastify Control Plane APIs and active-active Edge workers require atomic state transitions, idempotency deduplication, work claiming, lease fencing, rate limiting, and audit serialization without introducing Redis, Kafka, or Kubernetes sprawl before a measured bottleneck justifies additional infrastructure.
- **Decision:**
  1. **Single Coordination Store:** PostgreSQL 16 (with PgBouncer transaction-pooling compatibility) coordinates proposal transitions, 2-layer idempotency (`23505` handled atomically inside `createProposalAtomic`), outbox work queues, distributed token-bucket rate limits, tenant quotas, advisory leader locks (`pg_try_advisory_lock`), and wakeup hints (`LISTEN`/`NOTIFY`).
  2. **Strict `SKIP LOCKED` Scope:** `FOR UPDATE SKIP LOCKED` is used exclusively for queue-like work claiming (`outbox_events`, reaper sweeps). It is never used for general queries or to establish proposal validity, policy approval, or kill-switch state.
  3. **Five-Tier Lock-Ordering Contract (Anti-Deadlock Invariant):** Every PostgreSQL transaction acquires row locks strictly in this order and never holds a transaction open across external HTTP, model, target DB, or human waits:
     1. `tenant_quotas` / `rate_limit_buckets`
     2. `environments`
     3. `change_proposals` / `agent_runs`
     4. `execution_attempts` / `outbox_events`
     5. `evidence_heads` -> `audit_events`
  4. **Wakeup Hints Are Non-Authoritative:** `LISTEN handrail_outbox` / `NOTIFY` wakes long-polling Edge workers immediately (`<100 ms`), while authoritative claim semantics always run through `claimOutboxWork()` inside PostgreSQL.
- **Consequences:**
  - Eliminates thundering-herd `23505` `500`s (`D1`), concurrent audit sequence races (`D2`), uncoordinated sweeps (`D4`), and cross-replica rate-limit drift (`D6`).
  - Zero extra brokers or caches to operate during the pilot and initial multi-user qualification.
```


## FILE: `docs/adr/ADR-010.md`

- Blob SHA: `9243fb4a9530ffa104595db1ce48b3119e21aabeece50340a79e3ac7b9cffa6b`
- Characters: 1980

```markdown
# ADR-010: Database-Enforced `FORCE ROW LEVEL SECURITY` with `handrail_cp_runtime`

- **Status:** Accepted (26 December 2026)
- **Baseline:** `origin/main` commit `7827f82` (building on `deploy/pilot/sql/002_handrail_cp_runtime.sql`)
- **Context:**
  PR #10 provisioned the restricted `handrail_cp_runtime` role (`NOSUPERUSER NOBYPASSRLS`), but tenant isolation still relied solely on application `WHERE tenant_id = $1` predicates. A missed predicate or pooled connection context bleed could expose cross-tenant rows.
- **Decision:**
  1. **Mandatory `ENABLE` + `FORCE ROW LEVEL SECURITY`:** Enable and force RLS on every tenant-owned table using:
     `USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)`
     `WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)`.
  2. **Transaction-Local Tenant Context (PgBouncer-Safe):** Every tenant query and mutation runs inside `runInTenantTx(tenantId, ...)` executing `SELECT set_config('app.tenant_id', $1, true)` (`is_local = true`). Setting context with session scope is forbidden so pooled connections can never leak tenant context across requests.
  3. **Minimal Pre-Auth Lookup Function:** Provide a tightly scoped `SECURITY DEFINER` function `handrail_lookup_agent_by_key_id(text)` (with locked `search_path = public, pg_catalog`) returning only the metadata required to authenticate a bearer token and derive `tenant_id` without exposing table-wide reads to `handrail_cp_runtime`.
  4. **Composite Tenant Constraints:** Enforce composite `(tenant_id, id)` unique indexes and tenant-aware foreign keys on new harness/execution tables so cross-tenant references fail at the database constraint layer.
- **Consequences:**
  - Raw `SELECT` or cross-tenant writes under `handrail_cp_runtime` without matching `SET LOCAL app.tenant_id` return zero rows or fail policy checks.
  - Cross-tenant API lookups continue returning `404 NOT_FOUND` (never `403`, zero existence leakage).
```


## FILE: `docs/adr/ADR-011.md`

- Blob SHA: `23d793dd05c13a49bc75543e111b54dad4065408dc13fa70da887213d7bc00b6`
- Characters: 2182

```markdown
# ADR-011: Four Independent State Machines for Governance, Agent Runs, Execution Attempts, and Evidence Verification

- **Status:** Accepted (26 December 2026)
- **Baseline:** `origin/main` commit `7827f82`
- **Context:**
  Collapsing agent reasoning, proposal governance, Edge task leasing, and target evidence verification into one monolithic status field creates false completion signals (e.g., marking an agent run completed when a proposal is only submitted, or treating an Edge task acknowledgment as verified target execution).
- **Decision:**
  Maintain four strictly separate authoritative state machines:
  1. **Change Proposals (`change_proposals`):** Preserve the canonical 12-state governance machine (`PROPOSED`, `PENDING_REVIEW`, `APPROVED`, `APPLYING`, `APPLIED`, `STALE`, `FAILED`, `REJECTED`, `EXPIRED`, `UNDO_PENDING`, `UNDONE`, `UNDO_BLOCKED`). `SHADOW` remains a mode and `NO_OP` a policy disposition.
  2. **Agent Runs (`agent_runs`):** Independent durable orchestration lifecycle (`queued`, `running`, `waiting_approval`, `paused`, `cancelling`, `completed`, `failed`, `expired`) persisted with `agent_steps`, redacted `agent_checkpoints`, and `trajectory_records`. Ten external hard limits are enforced outside the model.
  3. **Execution Attempts / Edge Tasks (`outbox_events` + `execution_attempts`):** Independent leasing and delivery lifecycle (`pending`/`ready`, `leased`, `acked`, `completed`, `failed`, `reconciliation_required`, `dead_letter`) guarded by random `lease_token`, monotonic `lease_epoch`, heartbeats, and DLQ operator replay.
  4. **Evidence Verification (`execution_attempts.verification_status` + `target_receipts` / `evidence_heads`):** Independent verification states (`attempted`, `executed`, `verified`, `failed`, `reconciliation_required`). HTTP `200`, Edge ack, or agent prose never promotes an attempt to `verified` without receipt and postcondition confirmation.
- **Consequences:**
  - Cancelling an `agent_run` after target dispatch transitions cleanly to reconciliation rather than reporting a false clean cancel.
  - Stale Edge workers with superseded `lease_token`/`lease_epoch` cannot finalize or corrupt proposal state.
```


## FILE: `docs/adr/ADR-012.md`

- Blob SHA: `a7277dda6f8bc741c70ed8200bf2b7b3f06bd4d41664d3923a4ae1fcf3e994a5`
- Characters: 1932

```markdown
# ADR-012: Serialized Evidence Heads, Key History, Offline Verifier CLI (`@handrail/verify`), and Black-Box Probe Receipts

- **Status:** Accepted (26 December 2026)
- **Baseline:** `origin/main` commit `7827f82`
- **Context:**
  Locking `ORDER BY sequence DESC LIMIT 1 FOR UPDATE` on `audit_events` races under PostgreSQL `READ COMMITTED` when concurrent writes insert into the same aggregate stream. In addition, evidence integrity claims must be independently verifiable offline without trusting the running Control Plane or database.
- **Decision:**
  1. **Serialized Per-Aggregate Head (`evidence_heads`):** Every audit append locks the aggregate's row in `evidence_heads (tenant_id, aggregate_id)` `FOR UPDATE`, allocates `last_sequence + 1`, links `prev_hash = last_digest`, appends to append-only `audit_events`, and updates `evidence_heads` in the same transaction.
  2. **Key History & Rotation:** Signing key rotation moves prior keys to `grace` / `retired` status in `signing_keys` rather than deleting them, so historical receipts and audit bundles remain verifiable across rotations.
  3. **Standalone Offline Verifier (`@handrail/verify`):** A zero-network, zero-DB CLI verifies canonical JSON digests, Ed25519 signatures against key history, sequence continuity `1..N`, `prev_hash` linkage, proposal/approval/receipt/verification linkage, and checkpoint HMACs — explicitly distinguishing verified anchored prefixes from unanchored tails.
  4. **Independent Black-Box Probe Receipts:** Two-host failover and multi-tenant isolation qualification runs execute an out-of-process probe with zero shared DB credentials or internal imports, emitting Ed25519-signed receipts referencing observed HTTPS results and exported audit evidence.
- **Consequences:**
  - Zero audit sequence gaps or hash forks under 100-way concurrency.
  - External reviewers and CI gates can independently audit every stress/chaos export offline.
```


## FILE: `docs/adr/ADR-013.md`

- Blob SHA: `167a05f1521ffea233627f690125b257b5fc8dc19ca05b9c2688aabb2f025dc8`
- Characters: 2286

```markdown
# ADR-013: Policy-Driven Data-Residency-Safe Model Gateway, Reserve-Then-Settle Budgets, and Tool-Call Firewall

- **Status:** Accepted (26 December 2026)
- **Baseline:** `origin/main` commit `7827f82`
- **Context:**
  The model layer is an untrusted planner that proposes and explains actions; it is never the control plane. Naive provider failover can accidentally route regulated/private tenant data to weaker-residency or non-zero-retention endpoints, concurrent requests can overspend tenant AI budgets, and prompt/Unicode injection can attempt to smuggle authority arguments into tool calls.
- **Decision:**
  1. **Residency-Safe Provider Capability Registry & Router:** Every provider adapter (OpenAI, Anthropic, Gemini, Ollama, vLLM) declares explicit capabilities (`supportsStrictJsonSchema`, `supportsToolCalling`, `supportsStreaming`, `zeroDataRetention`, `residencyRegions`, `dataClassifications`). Failover candidates must be in the tenant allowlist and satisfy equal-or-stronger residency and retention guarantees; otherwise the router fails closed.
  2. **Reserve-Then-Settle Budget Accounting (`ai_budget_usage`):** Before invoking any upstream model, the router atomically reserves worst-case estimated token/cost budget in PostgreSQL/SQLite; upon completion or billed timeout, it settles actual usage and releases unused reservation. Exhausted budgets fail closed with `429 RATE_LIMITED`.
  3. **Strict Tool-Call Firewall & NFKC Homoglyph Guard:** Every model-proposed tool invocation is normalized via Unicode NFKC, checked against short-lived step capabilities, and stripped/rejected immediately on forbidden tools (`runSql`, `approve`, `shell`, `http`, credential reads) or injected authority keys (including homoglyph lookalikes) with zero repair retries on security violations. Non-security schema syntax defects allow at most `2` bounded repair attempts.
  4. **End-to-End Prompt/Response/Trace PII & Secret Redaction:** Prompts, completions, tool arguments, and trajectory records are scrubbed before persistence, logging, or cassette export.
- **Consequences:**
  - Deterministic authorization and policy enforcement remain 100% model-free.
  - Tenant privacy boundaries and spend caps hold under provider outages, concurrency bursts, and adversarial prompts.
```


## FILE: `docs/adr/ADR-014.md`

- Blob SHA: `ece5ec1c1fab6357ba9bbabdd0e0cb05fbbf55739d2b10317353629f74246af3`
- Characters: 4074

```markdown
# ADR-014: Global OIDC Identity with Tenant-Scoped Membership and Role Bindings

- **Status:** Proposed for production MVP
- **Date:** 26 December 2026
- **Baseline:** `main` after PR #12 and PR #13 merge, commit `e68ae637ee7173e87e02e93cd5a706838ddb9b975bd96f30c9d510ecbb19f770`
- **Depends on:** ADR-010 (PostgreSQL FORCE RLS), ADR-011 (independent execution/evidence state machines), ADR-013 (model is not authority)

## Context

The current Control Plane schema has a tenant-local `users` table with an external subject and one legacy role column. The current OIDC configuration has a fixed tenant ID and maps users into an observer-first role. This is adequate for a bounded single-tenant pilot but is not the complete identity lifecycle for a commercial organization with multiple users and a person who can belong to multiple customer organizations.

The repository also contains `db/migrations/003_identity_authorization.sql`, which targets a separate legacy `handrail.*` schema and seeds synthetic demonstration principals. It is not the active normalized Control Plane schema and must not be used as the production SaaS identity model.

## Decision

1. Keep `users` as the tenant-local authorization principal for compatibility with proposal, approval and audit records.
2. Add a global `identity_accounts` table keyed by exact OIDC issuer + subject. Email is stored only when the verified IdP claim is true; it is normalized and never used as the primary identity key.
3. Add tenant-scoped `identity_memberships` to bind one global identity to one tenant-local user. A user can belong to multiple tenants only through distinct membership rows. Enforce composite `(tenant_id, user_id)` foreign keys and `UNIQUE (tenant_id, identity_id)`.
4. Add `user_role_bindings` for multiple human roles, with role keys restricted to the existing human roles: `org_owner`, `security_admin`, `policy_admin`, `reviewer`, `auditor`. The legacy `users.role` is retained and backfilled during the expand phase; application authorization must be migrated to role bindings before removing or deprecating the old field.
5. Add `organization_invitations` with a single-use SHA-256 token hash, normalized email, role list, inviter, expiry, acceptance and revocation metadata. The raw invite token is delivered once and never persisted.
6. Enable and FORCE RLS on all new tenant-scoped tables. Policies require the existing transaction-local `app.tenant_id`. New queries must use the existing `runInTenantTx(tenantId, ...)` path.
7. Keep global identity PII inaccessible to ordinary runtime SQL. The runtime role receives only two narrow `SECURITY DEFINER` functions: upsert a verified issuer/subject identity and look up the opaque identity ID for an exact issuer/subject pair. Their search path is fixed and PUBLIC execution is revoked. Membership and role resolution remain under tenant RLS.
8. Do not trust an email address alone to auto-link identities. Only an exact configured OIDC issuer + subject can link; account linking by email needs an explicit verified workflow.
9. Do not grant machine/system RBAC roles to human membership records. Agent and Edge identities continue to use their existing scoped credential and delegation mechanisms.
10. Do not allow subscription or plan entitlement to elevate roles or enable target writes. Environment authorization and Gate G7 remain separate.

## Consequences

- A verified identity can be linked to tenant-specific principals without turning organization membership into a global database lookup.
- A cross-tenant identity cannot read another tenant's membership or role rows because every membership query is RLS-scoped.
- Existing proposal records and human actor IDs remain stable.
- The migration is additive. Application callback/session and invitation routes still need to be integrated and tested in follow-on implementation work.
- This ADR does not itself provide self-service signup, password auth, membership discovery, invitation delivery, SSO configuration UI or a production-ready multi-organization login experience.
```


## FILE: `docs/architecture/agents-01.mmd`

- Blob SHA: `0d9c99f24caaed7d90c3905f79dd3d3e20464d61a304bbedf77468b3ef282060`
- Characters: 713

```mermaid
flowchart TD
    subgraph Outside[Customer agent environment]
      A[Customer agent or app]
    end
    subgraph Control[Customer-hosted Handrail]
      B[API and identity]
      C[Policy evaluator and proposal service]
      D[(State DB and outbox)]
      E[Execution worker]
      F[Verification and reconciliation]
      G[Evidence and export]
    end
    subgraph Target[Protected application]
      H[Scoped target operation]
      I[(Business state and operation ledger)]
    end
    J[Human web console] --> B
    A -->|Scoped SDK or REST| B
    B --> C
    C --> D
    D -->|Claim READY work| E
    E --> H
    H --> I
    E --> F
    F -->|Readback| I
    F --> D
    D --> G
```
