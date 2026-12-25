# Handrail Engineering Status — Gates G0 through G4 (Cutover Complete)

**Updated:** 25 December 2026 | **Branch:** `feat/handrail-v2` (base commit `111e897`, cutover verified in working tree)

## 1. Post-Cutover Verification Summary (`Step C4`)

Legacy `/v1/actions` monolith (`apps/api`), legacy worker (`apps/worker`), `adapters/postgres`, and legacy compose Dockerfiles have been retired and replaced by the separated hybrid architecture (`apps/control-plane-api`, `apps/edge-gateway`, `packages/proposal-domain`, `packages/db-adapters`, `packages/edge-gateway`, `apps/web`).

| Check | Command | Measured Outcome | Scope & Notes |
|---|---|---|---|
| Build | `pnpm -r build` | **PASS** (18/18 workspace projects) | Zero legacy `/v1/actions` apps remain; includes Vite production bundle of Review Console (`apps/web`) |
| Typecheck | `pnpm -r typecheck` | **PASS** (18/18 workspace projects) | Strict TypeScript across all packages, apps, examples, and tests |
| Lint | `pnpm -r lint` | **PASS** (0 errors) | ESLint v10 flat config; enforces `clock` discipline in `tests/` |
| Unit Tests | `pnpm -r --filter '!@handrail/tests' test` | **PASS** (40/40 tests across 15 packages) | `contracts` (8), `action-contracts` (3), `policy` (4), `evidence` (3), `sdk` (2), `db-adapters` (3), `edge-gateway-core` (2), `edge-gateway` app (1), `proposal-domain` (3), `control-plane-api` (1), `mcp-server` (2), `provider-adapters` (2), `reference-agent` (2), `observability` (2), `web` (2) |
| Integration, Security & Evals | `pnpm --filter @handrail/tests test` | **PASS** (25/25 tests across 5 suites) | `schema-parity` (2), `adapter-contract` (6), `integration` (`T01–T06`, `T10–T21`, 10 tests), `security` (`T07–T09`, `T22`, CSRF/MFA/SSRF, 5 tests), `agent-evals` (2 tests running 22 fixtures across 2 offline simulated model families = 44 evaluations, 0 false allows) |

## 2. Three-Tier Database Evidence Matrix

| Layer | Tier 1: SQLite (Windows host) | Tier 2: WSL2 Local (`scripts/dev/wsl-engines.sh`) | Tier 3: CI Services (`.github/workflows/ci.yml`) |
|---|---|---|---|
| Engine probed | **SQLite `3.54.0`** (`writeRollbackOk: true`) | Configured; `unverified_locally (docker/psql/mysql absent in Windows sandbox)` | Configured (`postgres:16-alpine`, `mysql:8.4`) |
| Schema parity (`tests/schema-parity`) | **PASS** (2/2, `STRICT` + append-only triggers) | Unverified locally | Automated job configured |
| Adapter contract (`T04`, `T05`, `T12`, `T13`, `T17`, `T18`, `T19`) | **PASS** (6/6; structural `BEGIN IMMEDIATE`) | Unverified locally (`FOR UPDATE` lock wait parity requires PG/MySQL) | `adapter-postgres` & `adapter-mysql` jobs configured |
| Full E2E (`T01–T22`) | **PASS** (all HTTP <-> Control Plane <-> Edge <-> SQLite target tests green) | Mirrors Control Plane `PostgresControlPlaneStore` | `integration` & `security` CI jobs configured |

## 3. Pilot Gate Readiness (`G0 -> G4`)

- **G0–G3**: Verified green locally on Tier 1 (`SQLite 3.54.0`) + offline mock model families (`OpenAI` & `Anthropic` response envelopes normalized via `@handrail/provider-adapters`).
- **G4**: Review Console (`9/9` live routes, accessible dialogs), `@handrail/observability` (12 core metrics + attribute redaction), Compose (`local-dev` & `pilot-hybrid`), Helm chart (`deploy/helm/edge-gateway`), and 10 operational runbooks (`docs/runbooks/`) complete. External customer deployment still awaits the 3 customer pilot inputs noted in `implementation_plan.md` (target customer DB engine/table, console hosting preference, and customer OIDC issuer/commercial contract terms).
