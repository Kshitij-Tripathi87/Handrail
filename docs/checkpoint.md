# Checkpoint: 15 December 2026

For the current scope and acceptance criteria, use the
[MVP baseline and evidence plan](mvp-baseline.md). The verification counts below
are historical; the index regression added on 16 December brings the integration
test count to ten. A local run on 16 December reported **24 passed, 10 skipped**.

This checkpoint preserves the current PostgreSQL implementation for future work.
The package and README identify this implementation as v0.1.0. It is not yet
qualified for a customer production-write pilot.

## Implemented in this workspace

- Bounded, single-table PostgreSQL UPDATE proposals with policy and catalog checks.
- Row previews, stale-state checks, approval-gated apply, and conditional undo.
- Encrypted snapshots and audit records in a separate PostgreSQL sidecar database.
- Background execution, transaction-outcome reconciliation, and a write kill switch.
- MCP tools for read/proposal/status, with bearer authentication over HTTP and a
  stdio development mode. Agent tools do not expose human approval or undo.
- Slack Socket Mode approval handling requiring two distinct configured approvers.
- Configuration examples, database migrations, operator CLI, and Docker setup.

## Verification at this checkpoint

Checks were run from the workspace's Python 3.12 virtual environment:

- `python -m pytest -q -rs`: **24 passed, 9 skipped**.
- `ruff check handrail tests`: **passed**.
- `mypy`: **passed**, no issues found in 29 source files.

All nine skipped tests are PostgreSQL integration tests. They require disposable
target and sidecar databases via `HANDRAIL_TEST_TARGET_DSN` and
`HANDRAIL_TEST_STORE_DSN`. Database-backed execution, live Slack behavior, and a
customer deployment have not been verified by these checks.

## Reference documents and scope differences

`docs/specification-source.txt` is a proposed v1 design baseline, not a completion
report. The separately supplied master plan describes a v0.2 demo with named
actions, SQLite/PostgreSQL/MySQL support, a target-database journal, and a reviewer
web console. The current implementation instead supports PostgreSQL only, typed
table/predicate proposals, an external sidecar database, and Slack approvals.
Reconcile these scope and architecture decisions before using the master plan's
requirement statuses as an implementation checklist.

The master plan's market sizes, pricing, effort estimates, and customer demand
thresholds are hypotheses. No customer-validation or pilot results are recorded
in this workspace. Its P0 customer-validation gate is not demonstrated here.

## Work remaining before a customer pilot

- Run the database integration suite against disposable PostgreSQL databases.
- Qualify Slack approvals and undo in a dedicated test workspace.
- Add KMS-backed key wrapping and verify key rotation.
- Review least-privilege grants on the intended PostgreSQL hosting service.
- Exercise crash recovery and document operator handling of unknown transaction
  outcomes, including transaction status that has aged out.
- Reconcile the design baselines and record product decisions and pilot gates.

Local environment files, runtime configuration, private keys, virtualenvs,
dependency folders, and caches are excluded from version control. Example YAML
contains environment-variable names and placeholder IDs, not deployed secrets.
