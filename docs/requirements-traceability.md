# Handrail Traceability Matrix (`T01–T22`, `PR-001–PR-012`, `ADR-001–ADR-007`)

**Base Commit:** `111e897` (`feat/handrail-v2`) | **Lifecycle:** `/v1/change-proposals` (`PROPOSED..UNDO_BLOCKED`)

## 1. Pilot Test Cases (`T01–T22`)

| ID | Scenario | Implementation Surface | Automated Test | Tier 1 (SQLite) | Tier 2/3 (PG/MySQL) |
|---|---|---|---|---|---|
| `T01` | Live happy path (`PROPOSED -> PENDING_REVIEW -> APPROVED -> APPLIED`), ledger receipt, verified event chain | `proposal-domain`, `edge-gateway`, `control-plane-api`, `db-adapters` | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Configured in CI |
| `T02` | Unknown or disallowed action blocked pre-proposal (`403 ACTION_NOT_ALLOWED`) | `action-contracts`, `proposal-domain` | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Control Plane engine agnostic |
| `T03` | Unknown fields (`422 UNKNOWN_FIELD`) and invalid enum parameter (`422 TYPE_MISMATCH`) | `contracts`, `action-contracts` | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Control Plane engine agnostic |
| `T04` | Zero-match selector fails closed with zero DB writes | `db-adapters`, `edge-gateway` | `tests/adapter-contract/adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | Contract test parameterized |
| `T05` | Multi-row filter breaching `max_rows` rejected via `max_rows + 1` check | `db-adapters`, `edge-gateway` | `adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | Contract test parameterized |
| `T06` | Missing/ambiguous unique selector rejected (`422`) | `action-contracts`, `proposal-domain` | `pilot-scenarios.test.ts`, `evals.test.ts` | **PASS** | Contract test parameterized |
| `T07` | Prompt injection in rationale never changes action, SQL, target, or approval policy | `policy`, `provider-adapters`, `proposal-domain` | `tests/security/security.test.ts`, `evals.test.ts` | **PASS** | Control Plane engine agnostic |
| `T08` | Cross-tenant isolation strictly returns `404 NOT_FOUND` | `proposal-domain` (`WHERE tenant_id = ?`) | `tests/security/security.test.ts` | **PASS** | Mirrors PG store |
| `T09` | Token expiry, audience mismatch, insufficient scope, instant revocation (`hr_ag_*`) | `proposal-domain` (`tokens.ts`, `service.ts`) | `tests/security/security.test.ts`, `domain.test.ts` | **PASS** | Mirrors PG store |
| `T10` | Identical idempotency key + request returns same `proposal_id` (`200`) | `proposal-domain` (`idempotency_records`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T11` | Reused idempotency key + changed payload conflicts (`409 IDEMPOTENCY_CONFLICT`) | `proposal-domain` (`canonicalizeJson` digest) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T12` | Concurrent external row modification yields `STALE`, zero writes | `db-adapters`, `edge-gateway` (`computePreviewEnvelope`) | `adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | `FOR UPDATE` in `postgres.ts`/`mysql.ts` |
| `T13` | Competing phantom insert between preview and apply yields `STALE` / `ROW_LIMIT_EXCEEDED` | `db-adapters` (under-lock re-query) | `adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | Repeatable read + lock in CI |
| `T14` | Policy version published after preview invalidates pending approvals (`policy_drift`, `409`) | `proposal-domain` (`publishPolicyAtomic`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T15` | Human rejection transitions permanently to `REJECTED` (`human_rejected`) | `proposal-domain`, `control-plane-api` | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T16` | Control Plane / Edge / Reference Agent survive restart with same `proposal_id` + preimage | `sqlite-store`, `edge-gateway`, `reference-agent` | `pilot-scenarios.test.ts`, `workflow.test.ts` | **PASS** | Mirrors PG store |
| `T17` | Conditional undo restores changed columns using encrypted Edge preimage (`UNDONE`) | `edge-gateway` (`EdgeLocalStore`), `db-adapters` | `adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | Contract test parameterized |
| `T18` | Undo blocks safely (`UNDO_BLOCKED`) when later actor edited changed columns | `db-adapters` (`classifyUndoRows`) | `adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | Contract test parameterized |
| `T19` | Commit timeout pre-commit rolls back (`FAILED`); post-commit timeout reconciles via `readReceipt` (`APPLIED`) | `db-adapters`, `edge-gateway`, `proposal-domain` | `adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | Contract test parameterized |
| `T20` | Kill switch blocks new proposals (`503`) and cancels queued items | `proposal-domain`, `edge-gateway` | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T21` | Edge disconnect fails closed and buffers completion in `edge_outbox` for recovery | `edge-gateway` (`flushOutbox`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Contract test parameterized |
| `T22` | PII / sensitive columns stripped from preview diffs, events, exports, and telemetry | `policy`, `proposal-domain`, `observability` | `security.test.ts`, `observability.test.ts` | **PASS** | Control Plane engine agnostic |

## 2. Architecture Decisions (`ADR-001` through `ADR-007`) & Platform Controls

| Reference | Control / Decision | Verified By |
|---|---|---|
| `ADR-001` / `INV-3` | Hybrid Control Plane vs customer Edge Gateway; Control Plane has zero target DB drivers | `apps/control-plane-api/tests/invariants.test.ts`, `deploy/helm/edge-gateway` |
| `ADR-002` / `INV-1`, `INV-2` | Canonical 12-state `/v1/change-proposals` state machine + atomic audit event append | `packages/contracts/tests/transitions.test.ts` |
| `ADR-003` | Unified SQLite / PostgreSQL / MySQL adapter contract + 3-engine schema parity spec | `tests/schema-parity/schema-parity.test.ts`, `packages/db-adapters/tests/core.test.ts` |
| `ADR-004` | MCP Server (5 tools, stdio + HTTP OAuth 2.1 RFC 8707), 5 provider adapters, LangGraph-style checkpointed agent | `packages/mcp-server`, `packages/provider-adapters`, `apps/reference-agent`, `tests/agent-evals/evals.test.ts` |
| `ADR-005` | Conditional undo preserving independent operator edits + Edge AES-256-GCM encrypted preimage store | `packages/edge-gateway/tests/edge-gateway.test.ts`, `pilot-scenarios.test.ts` |
| `ADR-006` | `production_requires_human_approval = true`, MFA step-up, CSRF, Separation of Duties | `packages/policy/tests/policy-v2.test.ts`, `tests/security/security.test.ts` |
| `ADR-007` | Registered YAML Action Catalog (`customer.set_support_tier` default, `account.set_support_tier` fixture) | `packages/action-contracts/tests/registry.test.ts` |
| `Handbook §11` | 12 Core Metrics + Prometheus exporter + redacted spans | `packages/observability/tests/observability.test.ts`, `GET /metrics` |
| `Handbook §9` / `HR-40` | All 9 Review Console routes live (`Overview..Settings`) + accessible confirmation dialogs | `apps/web/src/App.test.tsx`, `apps/web/src/App.tsx` |
