# Handrail — 7-Day Pilot Implementation Blueprint & Operating Specification

> This plan preserves the earlier pilot implementation baseline. See the [093372c release record](releases/093372c/release.md) and [current G6 intake](releases/093372c/g6-intake.md) for qualification status.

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

## 2. Pilot Controls Implemented on `feat/pilot-shadow-v1` (PR #9 candidate; not yet merged)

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
| **G4 — Deployment & Ops** | Node 24 frozen non-root images, split CP/Edge Compose, TLS proxy, PG backup/restore rehearsal | Base deployment checks passed in PR #9 CI; file-secret, digest-pinned images and Compose runtime rehearsal are in PR #11 and await CI |
| **G5 — Reliability & Evidence** | T01–T22, offline evals, fault injection, runbooks, browser E2E, scans/SBOM, load benchmark and runtime rehearsal | Core test suites/evals exist; Playwright, Trivy/Gitleaks, SBOM, load and runtime checks are in PR #11 and await CI |
| **G6 — Partner Start** | Signed scope, partner DBA read-only grant verification, partner OIDC config, retention sign-off | **Pending partner inputs** |
| **G7 — Live Extension** | Verified IdP MFA step-up, SoD, customer-reviewed write function/API, separate signed launch | **Explicitly deferred (out of 7-day scope)** |

---

## 4. 30-Day Shadow Pilot Measurement Scorecard Template

Record observed facts separately from counterfactual projections:
- **Sample window & denominator:** Start date, end date, total proposals submitted, accepted, deduplicated (`T10`), conflicted (`T11`), denied (`POLICY_DENY`), `NO_OP`, stale/unavailable.
- **Policy adjudication:** Partner-reviewed counts of would-allow, would-deny, require-review, false-allow, false-deny (never label shadow findings as "prevented incidents").
- **Boundary proof:** Target DB write count (must equal `0`), read-only role re-audit date, zero secrets/PII in exported logs/audit.
- **Operational metrics:** Integration time (hours), weekly operator time (minutes), unresolved items count, measured backup restore RTO (seconds).


---

## 5. Post-Implementation Security Audit & Release Qualification

The following corrections are being delivered as stacked pull requests. They do not expand the pilot scope and do not enable customer writes.

### 5.1 Security boundary corrections (PR #10)

- Production observer identity requires an explicit, non-empty IdP group allowlist. ID-token audience is exact; `kid`, JWK key type/algorithm, bounded token age, JWKS cache freshness and network timeouts are enforced.
- MFA inference is intentionally conservative; production approvals remain disabled. Gate G7 must be separately reviewed against the partner IdP's exact assurance policy.
- The PostgreSQL shadow-role script changes only the Handrail role, resets existing role attributes, removes parent memberships, and avoids modifying `PUBLIC` grants globally. DBA verification covers role attributes, membership/SET ROLE paths, ownership and effective CREATE/write privileges.
- The runtime verifier proves column-scoped reads, PII denial, DML/DDL denial and read-only transaction defaults. A separate DBA review is still required for object ownership and inherited privilege paths.
- Production Edge startup refuses missing shadow-only mode, non-PostgreSQL target engines or absent CA-backed TLS. PostgreSQL connections verify the CA and use bounded connection/statement/query timeouts.
- Shadow outbox claims filter disallowed task types in the database claim transaction. Kill switch and environment checks fail closed.
- Control Plane DB bootstrap and runtime identities are separated; Compose uses mounted secret files and separate data/application networks. Public web proxy metrics are disabled.

### 5.2 Release qualification (PR #11)

- All base container images are referenced by immutable manifest digests; GitHub Actions are pinned to full commit SHAs.
- Playwright launches real Chromium and exercises OIDC S256 PKCE login, read-only observer UI, hidden write controls, keyboard navigation and mobile viewport behavior against a running API/web build.
- A controlled load benchmark sends 5 shadow proposals per second for five minutes, records host sizing and p50/p95/p99 latency, and gates on zero failed/lost requests and p95 below 500 ms.
- Trivy scans source/configuration and the three release images; Gitleaks scans source; Syft emits CycloneDX SBOMs for API, web and Edge images. Reports are retained as CI artifacts.
- CI starts the disposable local-demo Compose stack, checks Control Plane/web readiness and synthetic PostgreSQL connectivity, and tears down volumes after the smoke.
- These checks must pass together on one exact commit. A passing test does not substitute for the separately captured seven-minute synthetic workflow demonstration.

### 5.3 Release state and remaining proof

PR #9 is the seven-day implementation candidate. PR #10 contains the additional security-boundary corrections and must be synchronized to the latest PR #9 head before final validation. PR #11 contains browser, supply-chain, SBOM, performance and runtime qualification; these are pending their new CI run.

Partner Gate G6 remains blocked on partner OIDC values/group claim, DBA-provisioned and verified read-only grants, and approved retention/hosting terms. Gate G7 remains disabled. No real partner database may be connected until G6 is signed off.
