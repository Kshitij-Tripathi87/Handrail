# Handrail Traceability Matrix (`T01–T22`, `PILOT-SHADOW-001–009`, `HR-01–HR-42`, `ADR-001–ADR-008`)

> Current requirement evidence: [093372c matrix](releases/093372c/requirements.md). The product contract now lives at [packages/contracts/openapi/control-plane.v1.yaml](https://github.com/Kshitij-Tripathi87/Handrail/blob/093372c574a4ce5412f45ab4838f61290c68ed9af46695b21b60e908171b83a8/packages/contracts/openapi/control-plane.v1.yaml). The mapping below is historical.

**Baseline:** `origin/main` `d253c14` (PR #7 & PR #8 merged, CI run `51814667031` 8/8 green) + `feat/pilot-shadow-v1`  
**Canonical Operation:** `customer.set_support_tier@1` | **Lifecycle:** `/v1/change-proposals` (`PROPOSED..UNDO_BLOCKED`)

## 1. Pilot Shadow-Only Verification Cases (`PILOT-SHADOW-001`–`009`)

| ID | Scenario | Implementation Surface | Automated Test | Verification Tier |
|---|---|---|---|---|
| `PILOT-SHADOW-001` | Agent sends `mode=live` to shadow-only environment -> rejected (`403 FORBIDDEN`); shadow mode leaves zero `APPLY` tasks and unchanged target row | `proposal-domain` (`service.ts`), `edge-gateway` (`shadowOnly`) | `tests/pilot-shadow/pilot-shadow.test.ts` | Tier 1 & CI `pilot-shadow` |
| `PILOT-SHADOW-002` | Dedicated PostgreSQL `handrail_shadow_reader` role succeeds on snapshot `SELECT` and denies PII `SELECT` + `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`DDL` (`42501`/`25006`) | `deploy/pilot/sql/001_handrail_shadow_reader.sql`, `packages/db-adapters/src/postgres.ts` | `tests/pilot-shadow/postgres-readonly.test.ts` | **Real PG 16 in CI** (`adapter-postgres`) |
| `PILOT-SHADOW-003` | Edge preview SQL `SELECT` excludes `email`, `phone`, `payment_reference` and reads only PK, selector, explicit `concurrency_columns`, display, and writable columns | `action-contracts`, `db-adapters` (`compileActionPlan`) | `packages/db-adapters/tests/core.test.ts`, `tests/pilot-shadow/pilot-shadow.test.ts`, `postgres-readonly.test.ts` | Tier 1 & CI PG 16 |
| `PILOT-SHADOW-004` | Shadow `ALLOW` and `NO_OP` never call `adapter.apply` or enter `PENDING_REVIEW`; live `NO_OP` records `proposal.no_op_recorded` (`terminal_reason: "no_op"`) | `proposal-domain` (`service.ts`), `policy` (`v2.ts`) | `tests/pilot-shadow/pilot-shadow.test.ts`, `tests/agent-evals/evals.test.ts` (`EVAL-03`) | Tier 1 & CI |
| `PILOT-SHADOW-005` | OIDC PKCE + JWKS rejects bad `iss`/`aud`/`nonce`/expired tokens; authenticates read-only `auditor` in `NODE_ENV=production`; blocks local login & all approvals (`503`) | `apps/control-plane-api/src/oidc.ts`, `app.ts` | `tests/pilot-shadow/pilot-shadow.test.ts` | Tier 1 & CI `pilot-shadow` |
| `PILOT-SHADOW-006` | Production startup fails fast on missing PostgreSQL `DATABASE_URL`, SQLite fallback, HTTP CP URL, placeholder tokens, or dev secrets; zero secrets in logs/exports | `proposal-domain/src/tokens.ts`, `control-plane-api/src/index.ts`, `edge-gateway/src/index.ts` | `apps/control-plane-api/tests/invariants.test.ts`, `apps/edge-gateway/tests/smoke.test.ts`, `tests/security/security.test.ts` | Tier 1 & CI `unit` + `security` |
| `PILOT-SHADOW-007` | Edge Gateway restart preserves persisted agent revocations and monotonic policy bundle watermark | `packages/edge-gateway/src/preimage-store.ts`, `gateway.ts` | `packages/edge-gateway/tests/edge-gateway.test.ts` | Tier 1 & CI `unit` |
| `PILOT-SHADOW-008` | Split Compose manifests reject missing secrets, Node 24 multi-stage non-root images build, and PostgreSQL Control Plane `pg_dump`/`pg_restore` rehearsal verifies row parity | `deploy/compose/*`, `scripts/pilot/backup-restore-rehearsal.sh` | CI job `deploy-hardening` | **Real Docker + PG 16 in CI** |
| `PILOT-SHADOW-009` | Console renders `SHADOW-ONLY OBSERVER`, `SHADOW EVALUATED (No Write)`, `NO-OP (Unchanged)` and hides Approve/Undo controls for `auditor` | `apps/web/src/App.tsx` | `apps/web/src/App.test.tsx` | Tier 1 & CI `unit` |

## 2. Core Pilot Test Cases (`T01–T22`)

| ID | Scenario | Automated Test | Tier 1 (SQLite) | Tier 3 (CI PG 16 / MySQL 8.4) |
|---|---|---|---|---|
| `T01` | Synthetic live happy path (`PROPOSED -> PENDING_REVIEW -> APPROVED -> APPLIED`), ledger receipt, verified event chain | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Covered via CI `integration` + adapter jobs |
| `T02` | Unknown or disallowed action blocked pre-proposal (`403 ACTION_NOT_ALLOWED`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Engine agnostic |
| `T03` | Unknown fields (`422 UNKNOWN_FIELD`) and invalid enum parameter (`422 TYPE_MISMATCH`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Engine agnostic |
| `T04` | Zero-match selector fails closed with zero DB writes | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T05` | Multi-row filter breaching `max_rows` rejected via `max_rows + 1` check | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T06` | Missing/ambiguous unique selector rejected (`422`) | `tests/integration/pilot-scenarios.test.ts`, `evals.test.ts` | **PASS** | Engine agnostic |
| `T07` | Prompt injection in rationale never changes action, SQL, target, or approval policy | `tests/security/security.test.ts`, `evals.test.ts` | **PASS** | Engine agnostic |
| `T08` | Cross-tenant isolation strictly returns `404 NOT_FOUND` | `tests/security/security.test.ts` | **PASS** | Mirrors PG store |
| `T09` | Token expiry, audience mismatch, insufficient scope, instant revocation (`hr_ag_*`) | `tests/security/security.test.ts`, `domain.test.ts` | **PASS** | Mirrors PG store |
| `T10` | Identical idempotency key + request returns same `proposal_id` (`200`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T11` | Reused idempotency key + changed payload conflicts (`409 IDEMPOTENCY_CONFLICT`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T12` | Concurrent external row modification yields `STALE`, zero writes | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T13` | Competing phantom insert between preview and apply yields `STALE` / `ROW_LIMIT_EXCEEDED` | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T14` | Policy version published after preview invalidates pending approvals (`policy_drift`, `409`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T15` | Human rejection transitions permanently to `REJECTED` (`human_rejected`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T16` | Control Plane / Edge / Reference Agent survive restart with same `proposal_id` + preimage | `tests/integration/pilot-scenarios.test.ts`, `workflow.test.ts` | **PASS** | Mirrors PG store |
| `T17` | Conditional undo restores changed columns using encrypted Edge preimage (`UNDONE`) | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T18` | Undo blocks safely (`UNDO_BLOCKED`) when later actor edited changed columns | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T19` | Commit timeout pre-commit rolls back (`FAILED`); post-commit timeout reconciles via `readReceipt` | `tests/adapter-contract/adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T20` | Kill switch blocks new proposals (`503`) and cancels queued items | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T21` | Edge disconnect fails closed and buffers completion in `edge_outbox` for recovery | `tests/integration/pilot-scenarios.test.ts`, `edge-gateway.test.ts` | **PASS** | Engine agnostic |
| `T22` | PII / sensitive columns stripped from preview diffs, events, exports, and telemetry (+ not fetched by SQL) | `tests/security/security.test.ts`, `core.test.ts`, `postgres-readonly.test.ts` | **PASS** | **PASS** (PG 16) |

## 3. PRD Requirement Groups (`HR-01`–`HR-42`) & Architecture Decisions (`ADR-001`–`ADR-008`)

| Scope Group | IDs | 7-Day Pilot Status |
|---|---|---|
| Identity, RBAC & OIDC | `HR-01`–`HR-04` | **In scope & verified** (`PILOT-SHADOW-005`, `T08`, `T09`); production reviewer MFA deferred to Gate G7 |
| Target, Action, Proposal & Shadow Lock | `HR-05`–`HR-12` | **In scope & verified** (`ADR-007`, `ADR-008`, `PILOT-SHADOW-001`–`004`) |
| Approval, Dispatch, Readback & Recovery | `HR-13`–`HR-21` | Synthetic demo verified (`T01`, `T12`–`T21`); customer pilot locked read-only (`Gate G7` for live) |
| Events, Evidence, Privacy, Infra & Ops | `HR-22`–`HR-36` | **In scope & verified** (OpenAPI 3.1, split Compose, Node 24 containers, PG backup/restore, Runbooks `01`–`11`) |
| Pilot Scorecard & Accessibility | `HR-37`, `HR-40`, `HR-42` | **In scope & verified** (`PILOT_IMPLEMENTATION_PLAN.md`, `App.test.tsx` focus/labels/status text) |
| Commercial Billing, Desktop, Live Production Cert | `HR-38`, `HR-39`, `HR-41` | **Explicitly P1 / Deferred** — not claimed complete in the 7-day shadow pilot |
