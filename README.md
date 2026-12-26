# Handrail — Controlled Execution Layer for AI Agents

**Status:** Implemented monorepo (18 pnpm workspaces, Node 24, pnpm 11.24.0) targeting a **single-tenant, 30-day shadow-only PostgreSQL 16 partner pilot** (`zero customer-target mutations`) plus an isolated **7-minute synthetic live demonstration**.

> **Operating Boundary:** Handrail separates **30-day partner shadow observation** (database-enforced `SELECT`-only PostgreSQL role, server-locked `SHADOW` mode, OIDC read-only `auditor` console) from the **7-minute synthetic demo** (disposable local fixtures in `compose.local-demo.yaml`). Production live customer writes require a separate signed launch gate (`Gate G7`), IdP-verified MFA step-up, separation of duties, and a customer-reviewed write operation/function.

## Quick Verification (Local)

```bash
corepack enable
corepack prepare pnpm@11.24.0 --activate
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r typecheck
pnpm -r lint
pnpm -r test
```

## Architecture & Repository Map

| Path | Responsibility |
| --- | --- |
| `apps/control-plane-api/` | Fastify Control Plane REST API (`/v1/change-proposals`, `/edge/v1/*`, `/auth/oidc/*`), zero target DB access (`INV-3`), strict production startup (`INV-5`) |
| `apps/edge-gateway/` | Outbound-only customer Edge Gateway runtime (`HANDRAIL_EDGE_SHADOW_ONLY=true` for partner pilots) |
| `apps/web/` | React 18 / Vite 5 operator console (9 routes, `SHADOW-ONLY OBSERVER` mode, OIDC sign-in, accessible confirmation dialogs) |
| `apps/reference-agent/` | Deterministic checkpointed workflow runner (`SQLite` checkpointer, stable idempotency across restart) |
| `packages/contracts/` | Canonical 12-state proposal lifecycle (`PROPOSED..UNDO_BLOCKED`), strict Zod schemas, `canonicalizeJson`, guarded transition table |
| `packages/action-contracts/` | YAML/JSON Action Registry v1 (`customer.set_support_tier@1`, explicit `concurrency_columns`), Ed25519 envelope signing |
| `packages/policy/` | Pure deterministic policy evaluator (`ALLOW`, `REQUIRE_APPROVAL`, `DENY`, `NO_OP`) and field redaction |
| `packages/db-adapters/` | Parameterized SQLite, PostgreSQL 16, and MySQL 8.4 adapters (`compileActionPlan` excludes unrelated PII, `verifyReadOnlyPostgresRole`) |
| `packages/edge-gateway/` | Edge assignment verifier, policy bundle watermark, AES-256-GCM encrypted preimage store, local outbox, persisted revocations |
| `packages/proposal-domain/` | Proposal service, atomic SQLite/PostgreSQL stores, shadow-only environment enforcement, `hr_ag_*` scoped tokens |
| `packages/mcp-server/` | 5-tool MCP server (stdio + HTTP OAuth 2.1 RFC 8707 principal binding) |
| `packages/provider-adapters/` | Untrusted model output normalizers for OpenAI, Anthropic, Gemini, Ollama, and vLLM |
| `packages/sdk/` | TypeScript SDK (`proposeChange`, `getChangeStatus`, `applyChange`, `requestUndo`, `listAllowedActions`, `exportAudit`) |
| `packages/evidence/`, `packages/observability/` | Hash-chained audit receipts, HMAC checkpoints, 12 core Prometheus metrics |
| `deploy/compose/` | Node 24 multi-stage non-root Dockerfiles and split Compose manifests (`compose.local-demo.yaml`, `compose.pilot-control-plane.yaml`, `compose.pilot-edge.yaml`) |
| `deploy/pilot/sql/` | DBA-reviewed PostgreSQL least-privilege read-only role template (`001_handrail_shadow_reader.sql`) |
| `scripts/pilot/` | Read-only PostgreSQL grant verifier (`verify-readonly-grants.mjs`) and Control Plane backup/restore rehearsal (`backup-restore-rehearsal.sh`) |
| `tests/` | Schema parity, multi-engine adapter contracts (`T04/05/12/13/17/18/19`), integration (`T01–T21`), security (`T07–T09/T22`), 22 offline agent evals, and `PILOT-SHADOW-001`–`009` |

## Key Documentation

- [Pilot Implementation Blueprint](docs/PILOT_IMPLEMENTATION_PLAN.md) — 7-day execution specification, `G0`–`G7` release gates, and 30-day partner scorecard
- [Current Status](docs/STATUS.md/README.md) — verified build/CI evidence and honest limits register
- [Requirements Traceability](docs/requirements-traceability.md) — `HR-01`–`HR-42`, `T01`–`T22`, `PILOT-SHADOW-001`–`009`, and `ADR-001`–`ADR-008`
- [OpenAPI 3.1 Contract](docs/openapi/control-plane.v1.yaml) — `/v1/change-proposals`, OIDC auth, and `/edge/v1/*` endpoints
- [ADR-008](docs/adr/ADR-008.md) — Shadow-only lock, `customer.set_support_tier@1`, `NO_OP` disposition, and PII minimization
- [Runbook 11](docs/runbooks/11-partner-shadow-onboarding-and-go-no-go.md) — partner onboarding and shadow operations
- [Runbook 12](docs/runbooks/12-release-qualification-and-evidence.md) — security controls, browser/scanner/SBOM/load qualification and release evidence
- [Governance Contract (`AGENTS.md`)](AGENTS.md) & [Project Context (`CONTEXT.md`)](CONTEXT.md)
