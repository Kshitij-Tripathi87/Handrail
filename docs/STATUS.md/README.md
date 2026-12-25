# Handrail — Verified Implementation & Pilot Readiness Status

**Baseline (`main`):** `d253c149cecd8c1592e14eff25e265653abf783d867466d635b502db37b4b124` (PR #7 and PR #8 merged; post-merge CI run `51814667031` 8/8 green)  
**Active Branch:** `feat/pilot-shadow-v1` (7-Day Shadow Pilot Hardening Sprint, 26 Dec 2026 – 1 Jan 2027)  
**Canonical Operation:** `customer.set_support_tier@1` (`ADR-008`)  
**Workspace:** 18 pnpm packages, Node 24, pnpm 11.24.0 (`--frozen-lockfile`)

---

## 1. Completed & Verified in This Sprint (`feat/pilot-shadow-v1`)

- [x] **Day 1 — Scope Freeze & ADR-008:** Created clean SHA-256 branch `feat/pilot-shadow-v1` off `d253c14`, documented [ADR-008](../adr/ADR-008.md) freezing `customer.set_support_tier@1`, enforced `SHADOW` mode, `NO_OP` disposition (`terminal_reason: "no_op"`), and explicit snapshot/concurrency columns.
- [x] **Day 2 — Shadow-Only Lock, PII Minimization & PG Read-Only Boundary:**
  - Enforced `environment.write_enabled` across `createChangeProposal`, `approveProposal`, `requestApply`, `requestUndo`, and `edgeClaimWork` (`packages/proposal-domain/src/service.ts`).
  - Added local `shadowOnly` guard (`HANDRAIL_EDGE_SHADOW_ONLY=true`) in `EdgeGateway` (`packages/edge-gateway/src/gateway.ts`, `apps/edge-gateway/src/index.ts`).
  - Removed `sensitivity.redact_columns` from `compileActionPlan()` SQL `readColumns` and added explicit `target.concurrency_columns: [version, updated_at]` (`packages/action-contracts`, `packages/db-adapters`).
  - Added `deploy/pilot/sql/001_handrail_shadow_reader.sql`, `verifyReadOnlyPostgresRole()` in `@handrail/db-adapters`, CLI `scripts/pilot/verify-readonly-grants.mjs`, and real PG 16 CI test `tests/pilot-shadow/postgres-readonly.test.ts`.
- [x] **Day 3 — OIDC PKCE Viewer Auth, Strict Prod Startup & OpenAPI 3.1:**
  - Implemented dependency-free OIDC Authorization Code + `S256` PKCE + JWKS (`RS256`/`ES256`/`EdDSA`) verification in `apps/control-plane-api/src/oidc.ts` and `/auth/config`, `/auth/oidc/start`, `/auth/oidc/callback` routes.
  - Enabled read-only `auditor` OIDC sessions in `NODE_ENV=production` while keeping local password login and all production approvals/writes fail-closed (`503 POLICY_UNAVAILABLE`).
  - Enforced strict production startup checks (`DATABASE_URL` required, SQLite forbidden, dev secrets forbidden, `*_FILE` secret mounts) via `validateControlPlaneStartupConfig()` and `validateEdgeRuntimeConfig()`.
  - Published [docs/openapi/control-plane.v1.yaml](../openapi/control-plane.v1.yaml) with automated canonical error parity test.
- [x] **Day 4 — Shadow-First Observer Console:**
  - Added `SHADOW-ONLY OBSERVER` header badge, `SHADOW EVALUATED (No Write)` and `NO-OP (Unchanged)` badges, `SHADOW-ONLY (ZERO WRITES)` environment badges, OIDC SSO button in Settings, hidden approval/undo controls for `auditor`/shadow proposals, responsive layout, last-refresh UTC display, and confirmation dialog focus return (`apps/web/src/App.tsx`).
- [x] **Day 5 — Hardened Split Deployment & Containers:**
  - Upgraded Dockerfiles to multi-stage non-root `node:24-alpine` + `pnpm@11.24.0 --frozen-lockfile` (`Dockerfile.control-plane`, `Dockerfile.web`, `Dockerfile.edge`, `nginx.web.conf`).
  - Split Compose into `compose.local-demo.yaml`, `compose.pilot-control-plane.yaml` (TLS Caddy proxy, zero target DB access, zero default secrets), and `compose.pilot-edge.yaml` (outbound HTTPS only, `HANDRAIL_EDGE_SHADOW_ONLY=true`, zero inbound ports).
  - Added `.env.pilot-cp.example`, `.env.pilot-edge.example`, and `scripts/pilot/backup-restore-rehearsal.sh`.
- [x] **Day 6–7 — Tests, CI & Runbooks:**
  - Added `PILOT-SHADOW-001`–`009` suites (`tests/pilot-shadow/pilot-shadow.test.ts`, `postgres-readonly.test.ts`, `apps/web/src/App.test.tsx`, `apps/control-plane-api/tests/invariants.test.ts`, `apps/edge-gateway/tests/smoke.test.ts`).
  - Extended `.github/workflows/ci.yml` to 10 jobs including real PG 16 `handrail_shadow_reader` proof, `pilot-shadow` suite, split Compose validation, 3 Node 24 container builds, and real PG `pg_dump`/`pg_restore` rehearsal.
  - Added [Runbook 11](../runbooks/11-partner-shadow-onboarding-and-go-no-go.md) and [PILOT_IMPLEMENTATION_PLAN.md](../PILOT_IMPLEMENTATION_PLAN.md).

---

## 2. Explicit Limits & Pending External Inputs (Honesty Register)

| Item | Status | Impact |
|---|---|---|
| Partner OIDC Issuer / Client ID / Group Claim | Pending partner input | Blocks Gate G6 partner connection; code verified against RS256 JWKS test fixture |
| Partner PostgreSQL 16 target table & DBA read-only role | Pending partner input | Blocks Gate G6 partner connection; grant template verified against PG 16 in CI |
| Standalone Playwright headless browser binary | Deferred (jsdom + RTL tests active) | Console routes, shadow badges, modal focus, and hidden controls verified in Vitest/jsdom; real Chromium E2E remains optional |
| Local Windows Docker/PG/MySQL binaries | Absent on dev host | Local verification runs Tier 1 SQLite (`node:sqlite` 3.54.0); Tier 3 GitHub Actions CI proves PG 16, MySQL 8.4, Docker builds, and PG backup/restore |
| Production live writes (`Gate G7`) | Explicitly out of scope | Blocked by server config (`allowProductionApprovals: false`, `write_enabled = false`) until separate customer launch decision + IdP MFA step-up |
