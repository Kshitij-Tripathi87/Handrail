# Handrail v0.1

See [the MVP baseline and evidence plan](docs/mvp-baseline.md) for the scope,
acceptance criteria, and remaining evidence. The [checkpoint status](docs/checkpoint.md)
records earlier verification and differences from the planning documents.

Handrail creates bounded PostgreSQL `UPDATE` proposals for operational agents. It resolves and previews the exact affected rows, stores encrypted snapshots in a separate sidecar PostgreSQL database, obtains two approvals from distinct configured Slack users, then locks and revalidates the frozen rows before applying. A human can request a conditional, all-or-nothing undo from Slack.

The agent can propose, read, poll, and cancel its own eligible proposals within the allowlists. It has no approval, commit, or undo MCP tool. The database write gate starts disabled. `writes_enabled` in configuration and the sidecar kill switch must both permit execution.

## Current boundary

The implemented target is one PostgreSQL table per proposal, with one-column primary keys and equality predicates that include at least one leading column from a valid, non-partial B-tree index. The supported column types are text, varchar, integer, bigint, boolean, numeric, timestamptz, UUID, and enum. JSON/arrays, composite keys, inserts, deletes, arbitrary SQL, RLS, cascading foreign keys, partitioned tables, and unapproved triggers are rejected. Every proposal is human-reviewed. Apply checks the full row image and predicate result under SERIALIZABLE isolation. Undo checks every changed column and never overwrites a later edit.

The sidecar is a separate database as requested in the implementation plan. PostgreSQL target commits and sidecar receipts cannot be one atomic transaction across databases. Handrail stores the target transaction ID durably before commit and consults `pg_xact_status` after a crash. If PostgreSQL no longer knows the transaction outcome, Handrail blocks the proposal for operator investigation. The audit chain is tamper-evident and can still be changed by a privileged database owner.

## Local setup

1. Install Python 3.12, `uv`, and PostgreSQL 16 or later. `pg_xact_status(xid8)` is required for recovery.
   For the included local Docker Compose databases, set `HANDRAIL_DEV_TARGET_PASSWORD` and `HANDRAIL_DEV_STORE_PASSWORD` in your shell or an untracked `.env` file before starting the services.
2. Run `uv sync --extra dev`.
3. Run `uv run handrail init` and edit `handrail.yaml`. Add target and sidecar runtime connections, separate sidecar migration/operator connections, Slack app settings, at least two Slack user IDs, an agent token, and table/column allowlists.
4. Set the environment variables named in the configuration. `HANDRAIL_ENCRYPTION_KEY` is a base64-encoded AES key of 16, 24, or 32 bytes. `HANDRAIL_APPROVAL_SIGNING_KEY` must be an independent random secret.
5. Create the target reader/writer roles and grant membership to the target login. The login should be `NOINHERIT`, with no owner, superuser, `BYPASSRLS`, role-administration, database-creation, or schema-creation privileges.
6. Run `uv run handrail --config handrail.yaml migrate` using a sidecar migration-owner account. Use a separate restricted runtime account for normal operation. Run `uv run handrail --config handrail.yaml permissions`, apply the generated target grants as target DBA and sidecar grants as sidecar DBA, then run `doctor` before serving.
7. Run `uv run handrail --config handrail.yaml status`, then connect a staging MCP client and Slack workspace.
8. The first server run keeps writes disabled. Set `writes_enabled: true` only for a staging pilot, then use `handrail kill-switch off` to open the database gate. `handrail kill-switch on` closes it and waits for in-flight writes to finish.

For local PostgreSQL without TLS, set `database.require_tls: false` in a local-only configuration. Deployments should keep TLS certificate verification enabled.

## Database grants

`handrail permissions` prints the target-table grants derived from the configuration. The target login should be a non-inheriting runtime role that can `SET ROLE` to the configured reader and writer roles. The writer role needs SELECT on the allowlisted table for full-row conflict checking and UPDATE only on the configured writable columns. It receives no DELETE, DDL, trigger, or ownership privilege.

The migration account owns sidecar metadata. The runtime sidecar account should receive only the table privileges Handrail needs. In particular, the runtime account can append audit events but cannot update or delete them. Do not run the application with the migration-owner credentials.

## Run

`uv run handrail --config handrail.yaml serve --transport http` starts the private Streamable HTTP MCP endpoint, Slack Socket Mode, and the background worker in one process. Bind it to a private interface, add the internal DNS name to `mcp.allowed_hosts`, and terminate TLS at a trusted ingress or service mesh. The HTTP endpoint requires a per-agent bearer token. For a developer workstation, use `serve --transport stdio` and set `HANDRAIL_AGENT_NAME` to one configured agent. Stdio is a local development mode.

MCP tools are `describe_tables`, `read_rows`, `propose_update`, `get_proposal`, and `cancel_proposal`. Cancellation is limited to the proposing agent's pre-execution states and is race-safe against approval and worker execution. Approvals and undo are interactive Slack actions bound to a signed proposal digest and checked against the workspace and configured user IDs. Two different approvers are required for apply.

Useful operator commands:

```text
handrail init
handrail --config handrail.yaml migrate
handrail --config handrail.yaml doctor
handrail --config handrail.yaml status
handrail --config handrail.yaml verify-audit
handrail --config handrail.yaml kill-switch on
handrail --config handrail.yaml kill-switch off
```

## Checks

Run unit and adapter checks with `uv run pytest`. The real PostgreSQL integration suite requires disposable target and sidecar databases through `HANDRAIL_TEST_TARGET_DSN` and `HANDRAIL_TEST_STORE_DSN`. Set `HANDRAIL_REQUIRE_INTEGRATION=1` in CI to fail when either DSN is missing. The GitHub Actions workflow tests PostgreSQL 16 and 17, and both jobs passed with zero skipped tests on the qualification run recorded in the MVP evidence plan. `doctor` and server preflight require PostgreSQL 16 or later and the `pg_xact_status(xid8)` function. The suite exercises preview rollback, locked apply, stale-row conflicts, all-or-nothing undo, and primary-key protections. Do not enable a production write pilot until that suite and the pilot gates in `docs/` are complete.

## Known gaps before a customer pilot

- The included encryption provider uses one locally configured AES key. It is suitable for local development; a customer pilot needs a KMS-backed key-wrapping provider and a tested rotation procedure.
- Real Slack Socket Mode and callback behavior needs qualification in a dedicated Slack test workspace.
- Database permissions must be reviewed against the actual PostgreSQL hosting service and configured role membership.
- Automated recovery cannot infer an outcome if transaction status has aged out. This requires an operational hold and manual database review.
- The external sidecar decision leaves a crash-recovery window and is weaker than writing the execution receipt in the target transaction. This follows the requested sidecar plan.
