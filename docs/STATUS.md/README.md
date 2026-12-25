# Handrail current status

**Phase:** Day 1 implementation — foundations and scaffold

## Completed

- [x] Repository structure created with pnpm workspaces
- [x] Git initialized and Day 0 documentation committed
- [x] `@handrail/contracts` — canonical types, state machine, Zod schemas
- [x] `@handrail/policy` — YAML schema, deterministic evaluator, digest functions
- [x] `@handrail/sdk` — TypeScript client with idempotency, polling, receipt
- [x] `@handrail/evidence` — hash chain, checkpoint, receipt builder
- [x] `@handrail/api` — Fastify server (proposal, approval, cancel, receipt, admin stop/resume, console auth)
- [x] `@handrail/worker` — lease/claim loop, dispatch, readback, reconciliation
- [x] `@handrail/adapters-postgres` — typed adapter interface
- [x] `@handrail/demo-agent` — scripted seven-minute demo sequence
- [x] `@handrail/web` — React/Vite console skeleton (Overview, Approvals, placeholders)
- [x] `db/migrations/001_init.sql` — extended state schema (principals, roles, credentials, approvals, outbox, environment_status)
- [x] `db/target/001_target.sql` — synthetic target (account table, operation_ledger, reviewed set_support_tier function)
- [x] `deploy/compose/compose.yaml` — Docker Compose (state DB, target DB, API, worker)
- [x] `docs/threat-model/threat-model.md` — Day 1 threat catalogue (T1–T10)
- [x] `.github/workflows/ci.yml` — GitHub Actions CI

## In progress

- [ ] `pnpm install` to verify dependencies resolve
- [ ] TypeScript type-check across all packages
- [ ] Day 1 unit tests (policy evaluator rules, schema validation)
- [ ] Docker Desktop installation verification
- [ ] Docker Compose boot test

## Next (Day 2)

- Docker Compose boot with real PostgreSQL containers
- State DB + target DB seeded with synthetic rows
- `docker compose up` verification: all services healthy
- Migration framework (db-migrate or custom SQL runner)

## Blocker

- Docker Desktop not installed — verify `docker info` works before Day 2 boot test
- No PostgreSQL available locally; Docker is required for the pilot

## Handoff notes

- The contracts package (`packages/contracts/src/index.ts`) is the canonical source of truth
  for state names, action states, policy results and error codes. Keep it in sync with
  the API, DB migrations, SDK and UI.
- All packages use `composite: true` tsconfig for proper monorepo reference
- The API entry point (`apps/api/src/index.ts`) is functional but needs real DB
  connection to boot. It does NOT have migrations applied yet.
- The web console is a visual skeleton; full UI implementation follows the 21-day schedule.
- The `db/target/001_target.sql` function enforces business invariants atomically.
  The policy evaluator is the gate; the function is the enforcement double-check.
- Threat model has 10 threats mapped to HR-35 verification cases. Review with security
  owner before Day 7 shadow walkthrough.
- Known discrepancies from CONTEXT.md already tracked:
  - starter SQL replaced with extended implementation
  - no-op disposition modeled in policy evaluator
  - RECONCILIATION_REQUIRED and reconciliation paths implemented
  - EXECUTED_UNVERIFIED not exposed as a state (internal event only)
