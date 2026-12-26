# Handrail — 7-Day Pilot Implementation Blueprint & Operating Specification

**Version:** 1.0 (Working Engineering Specification)  
**Baseline Commit:** `d253c149cecd8c1592e14eff25e265653abf783d867466d635b502db37b4b124` (`main`, post-merge CI run `51814667031` 8/8 green)  
**Sprint Window:** 26 December 2026 – 1 January 2027  
**Canonical Operation:** `customer.set_support_tier@1` (`ADR-008`)

---

## 1. Operating Mode Separation (Non-Negotiable)

| Track | Operating Boundary | Target System | Target Mutations |
|---|---|---|---|
| **30-Day Partner Pilot** | Server-locked `SHADOW` (`write_enabled = false`), Edge `HANDRAIL_EDGE_SHADOW_ONLY=true`, OIDC read-only `auditor` console | Partner-owned PostgreSQL 16 via dedicated `handrail_shadow_reader` role (`SELECT` on snapshot columns only) | **Zero (database-enforced + application-enforced)** |
| **7-Minute Product Demo** | Isolated `local-dev` profile (`compose.local-demo.yaml`) demonstrating proposal, approval, atomic write + receipt, readback, idempotency, stale/reconciliation, conditional undo, kill switch | Disposable synthetic PostgreSQL container | Synthetic fixture rows only |
| **Later Live Extension (`Gate G7`)** | Separate signed launch decision, IdP-verified MFA step-up (`amr`/`acr` + fresh `auth_time`), separation of duties, customer-reviewed target function/API | Customer-approved operation | **Explicitly out of scope for the 7-day shadow pilot** |

---

## 2. Pilot Controls Implemented on `feat/pilot-shadow-v1`

1. **Double-enforced Shadow Lock (`P-04`, `P-11`, `PILOT-SHADOW-001`):**
   - `ControlPlaneService` rejects `mode: "live"` with `403 FORBIDDEN` when `environment.write_enabled === false`, blocks `/approve`, `/apply`, `/undo`, and refuses signing non-`PREVIEW` outbox assignments in `edgeClaimWork()`.
   - `EdgeGateway` supports `shadowOnly: true` (`HANDRAIL_EDGE_SHADOW_ONLY=true`) and refuses `APPLY`/`UNDO` locally.
2. **Database-Enforced Read-Only PostgreSQL Role (`P-05`, `PILOT-SHADOW-002`):**
   - [001_handrail_shadow_reader.sql](../deploy/pilot/sql/001_handrail_shadow_reader.sql) grants column-scoped `SELECT (customer_id, support_tier, version, updated_at)` and enforces `default_transaction_read_only = on`.
   - Verified automatically against real PostgreSQL 16 in CI (`tests/pilot-shadow/postgres-readonly.test.ts`) and via operator CLI (`scripts/pilot/verify-readonly-grants.mjs`).
3. **Snapshot Data Minimization & `NO_OP` Disposition (`P-09`, `ADR-008`, `PILOT-SHADOW-003`, `PILOT-SHADOW-004`):**
   - `compileActionPlan()` reads only primary key, selector, explicit `target.concurrency_columns` (`version`, `updated_at`), `display_columns`, and `writable_columns`; unrelated PII (`email`, `phone`, `payment_reference`) is never fetched from partner databases.
   - `NO_OP` records `proposal.shadow_no_op_recorded` / `proposal.no_op_recorded` (`terminal_reason: "no_op"`) without entering `PENDING_REVIEW` or queueing `APPLY`.
4. **OIDC PKCE Read-Only Observer Access & Strict Production Startup (`P-03`, `PILOT-SHADOW-005`, `PILOT-SHADOW-006`):**
   - `apps/control-plane-api/src/oidc.ts` verifies Authorization Code + `S256` PKCE, `state`, `nonce`, JWKS signature (`RS256`/`ES256`/`EdDSA`), `iss`, `aud`/`azp`, `exp`, `iat`, `nbf`, and group membership, issuing bounded 30-minute read-only `auditor` sessions in production while keeping local login and all production approvals blocked.
   - `validateControlPlaneStartupConfig()` and `validateEdgeRuntimeConfig()` fail fast on missing PostgreSQL `DATABASE_URL`, SQLite fallback, HTTP CP URLs, or dev default secrets, and support `*_FILE` secret mounts.
   - Published OpenAPI 3.1 contract at [control-plane.v1.yaml](openapi/control-plane.v1.yaml).
5. **Shadow-First Observer Console (`P-12`, `P-23`, `PILOT-SHADOW-009`):**
   - Explicit `SHADOW-ONLY OBSERVER` header pill, `SHADOW EVALUATED (No Write)` and `NO-OP (Unchanged)` badges, `SHADOW-ONLY (ZERO WRITES)` environment cards, hidden write/approval controls for `auditor` / shadow proposals, OIDC sign-in button in Settings, mobile layout, and dialog focus return.
6. **Hardened Split Deployment (`P-22`, `PILOT-SHADOW-008`):**
   - Multi-stage non-root Node 24 + `pnpm@11.24.0 --frozen-lockfile` images (`Dockerfile.control-plane`, `Dockerfile.web`, `Dockerfile.edge`).
   - Separate `compose.local-demo.yaml`, `compose.pilot-control-plane.yaml`, and `compose.pilot-edge.yaml` (zero default secrets, zero published DB ports, zero inbound Edge ports, Caddy TLS template, and reproducible PostgreSQL backup/restore rehearsal script).

---

## 3. Release Gates (`G0`–`G7`) & Go/No-Go Matrix

| Gate | Requirement | Status |
|---|---|---|
| **G0 — Product Scope** | Single partner, single PG 16 target, `customer.set_support_tier@1`, `max_rows=1`, 30-day shadow-only | Locked in `ADR-008` |
| **G1 — Source & Contracts** | Clean SHA-256 branch off `d253c14`, OpenAPI 3.1, canonical action/state/NO_OP frozen | Complete |
| **G2 — Shadow Safety** | Server lock + Edge `shadowOnly` + PG 16 `SELECT`-only grant proof + PII non-collection | Verified in CI (`PILOT-SHADOW-001..004`) |
| **G3 — Identity & Console** | OIDC PKCE + JWKS read-only `auditor`, blocked prod approvals, shadow-first UI | Code verified; awaits partner IdP issuer/client config |
| **G4 — Deployment & Ops** | Node 24 frozen non-root images, split CP/Edge Compose, TLS proxy, PG backup/restore rehearsal | Verified in CI (`deploy-hardening`) |
| **G5 — Reliability & Evidence** | T01–T22, 22 offline eval fixtures, fault injection, runbooks `01`–`11`, OpenAPI parity | Verified in CI |
| **G6 — Partner Start** | Signed scope, partner DBA read-only grant verification, partner OIDC config, retention sign-off | **Pending partner inputs** |
| **G7 — Live Extension** | Verified IdP MFA step-up, SoD, customer-reviewed write function/API, separate signed launch | **Explicitly deferred (out of 7-day scope)** |

---

## 4. 30-Day Shadow Pilot Measurement Scorecard Template

Record observed facts separately from counterfactual projections:
- **Sample window & denominator:** Start date, end date, total proposals submitted, accepted, deduplicated (`T10`), conflicted (`T11`), denied (`POLICY_DENY`), `NO_OP`, stale/unavailable.
- **Policy adjudication:** Partner-reviewed counts of would-allow, would-deny, require-review, false-allow, false-deny (never label shadow findings as "prevented incidents").
- **Boundary proof:** Target DB write count (must equal `0`), read-only role re-audit date, zero secrets/PII in exported logs/audit.
- **Operational metrics:** Integration time (hours), weekly operator time (minutes), unresolved items count, measured backup restore RTO (seconds).
