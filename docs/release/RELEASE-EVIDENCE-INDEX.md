# Handrail Release Evidence Index

**Snapshot date:** 2026-12-31  
**Release verdict:** **NOT_QUALIFIED**  
**Pilot mode:** Shadow-only; zero customer target writes  
**Gate G7:** Disabled  
**Purpose:** Index the exact repository revisions, CI runs, local-only reconciled work, and open release gates for the Handrail Shadow Pilot MVP (PR-G) release candidate.

> A green CI run proves only that the exact tested commit passed the named automated checks. It does not imply a PR is merged, a production AWS deployment is live, a partner pilot is authorized, commercial billing is operational, or Gate G7 is enabled. Refresh this index whenever the candidate head moves or a gate changes state.

---

## 1. Current Release Baseline

| Item | Exact revision / status | Evidence |
| --- | --- | --- |
| `main` | `1f83128ed264242a842ccadbf6e5f90b9e6b0fab666e91bd1550871e89c168da` | PR #23 merge (approval verification and durable encrypted notification envelopes). |
| PR #24 — durable billing & atomic seat caps | Open, unmerged; head `2dd997bcb5c306c66f5759ba0782ac8373a4192b526822843e05bcf033c990d3` | CI run #246 (`52323561704`): **14/14 passed**. Do not merge individually. |
| PR #25 — authentication & sign-in | Open, unmerged; head `6cabb774b5efab5993d39d35ca992eec160177e0e0b1bdda80b4643cb04daa6e` | CI run #258 (`52326784773`): **14/14 passed** (diverged from PR #24; reconciled inside integrated candidate). |
| PR #26 — Overview truthfulness | Open, draft; head `c0658910147d5fc228d71e8aae50ab450b3832ae04bfc270fd25388e289d1359` | CI run #257 (`52325884194`): **14/14 passed**. Reconciled inside integrated candidate. |
| PR #27 — OpenAPI, ADR-014 & UX cleanup | Open, draft; head `3c2d66b4fd26ae018a15ed8f97d2566d3150b7bc7d4a15f578aa6b69b057f9fe` | CI run #259 (`52328728068`): **14/14 passed**. Reconciled inside integrated candidate. |
| Remote published candidate (`feat/dprc-1-integrated-candidate`) | `20d76a0b6c0f64d6b65f6ae9aeb6d0b3a52208715d4405c4df8a6c307b8cb808` (56 commits ahead of `main`, 0 behind) | GitHub Actions CI run `52691788934`: **14/14 jobs passed** (build/lint/typecheck, unit tests, integration, security, pilot-shadow/OpenAPI, PG16 FORCE RLS/concurrency, PG16/MySQL 8.4/SQLite adapters, chaos/fuzz, Chromium E2E, Python SDK E2E, 5-min load benchmark, hardened container/Trivy/Gitleaks/SBOM/backup-restore). |
| Local worktree commits ahead of `20d76a0` (unpushed) | `e37d87e` → `3b2bbc6` → `0aaf5e1` → `bdbbcb7` + PR-G pilot readiness commits | **Local verification only until pushed and qualified on GitHub Actions CI.** Contains: Stage 1 dual-theme design system & hybrid shell (`e37d87e`), minimal dashboards (`3b2bbc6`), auth/session revocation (`revoked_sessions`), least-privilege `developer` role & 25-permission matrix (`015_`/`013_`), OWASP API5 hardening, HTTP/proxy headers & cache hygiene (`0aaf5e1`), native dual-theme polish with deleted CSS bridge (`bdbbcb7`), and PR-G pilot readiness work (`10×5` multi-tenant harness, OpenAPI parity, Workers alert/notification/checkpoint runtime, Checkpoint/Witness entrypoints, migration runner, AWS Account A/B Terraform, runbooks, G6 packet). |

---

## 2. Reconciled Local Hardening Inventory (`20d76a0..HEAD`)

| Workstream | Delivered Artifacts & Verification Scope |
| --- | --- |
| **Auth, Session Revocation & RBAC (`0aaf5e1`)** | Durable server-side `revoked_sessions` table (`015_developer_role_and_session_revocation.sql` / SQLite `013_`), session rotation on tenant switch & step-up MFA (`/auth/oidc/step-up`), open-redirect sanitization, constant-time bcrypt login, auth rate limiting (`429` + `Retry-After`), dev-only `/auth/register` fail-closed in prod (`503`), canonical 25-permission matrix (`packages/contracts/src/permissions.ts`) + least-privilege `developer` role, Fetch Metadata CSRF guard, Helmet/Nginx/Caddy HTTP hardening, `scripts/clean-caches.mjs`, and `tests/security/auth-rbac-web-hardening.test.ts`. |
| **Console Dual-Theme Polish (`e37d87e`, `3b2bbc6`, `bdbbcb7`)** | 100% native dual-theme semantic tokens (`Graphite Dark` + `Kestrel Light`), 0 legacy color/hex literals in non-test TSX, 182-line CSS compatibility bridge deleted, verified at `1440×900` in Chromium (`0px` overflow, `42/42` web unit tests, `2/2` Chromium E2E). |
| **Retention Alignment (Verified)** | `shadow_pilot_v1` `evidence_retention_days` is verified at **`90` days** in both PostgreSQL (`db/migrations/009_durable_billing_and_seat_caps.sql`) and SQLite (`db/sqlite/007_durable_billing_and_seat_caps.sql`), exceeding the 30-day shadow pilot window. Formal matrix documented in `docs/security/DATA-CLASSIFICATION-AND-RETENTION.md`. |
| **PR-G Pilot Readiness (In Local Worktree)** | Migration `016_` (4 deterministic alert signals, composite tenant FKs on `change_proposals`/`alert_instances`/`incidents`, `worker_heartbeats`), `10×5` multi-tenant & RBAC qualification harness (`tests/security/multi-tenant-10x5.test.ts`), automated 101-route OpenAPI 3.1 parity check (`tests/security/openapi-contract-parity.test.ts`), Workers scheduled alert evaluator + notification drainer + checkpoint publisher + `/healthz`/`/readyz`/`/metrics`, standalone Checkpoint Service & Witness entrypoints with zero-dep AWS SigV4 KMS/S3/SQS clients, advisory-locked `scripts/db/migrate.ts` runner, split Compose overlays + hardened Dockerfiles, AWS `ap-south-1` Account A/B Terraform modules (`infra/aws/`), D5 live proof script (`scripts/d5/qualify-aws-evidence.mjs`), operator runbooks (`docs/runbooks/`), and G6 partner onboarding/acceptance kit (`docs/pilot/PARTNER-ONBOARDING-AND-G6-ACCEPTANCE.md`). |

---

## 3. Open Release Blockers & Deferred Commercial Scope

### Still Blocking Shadow-Only Design-Partner Pilot (G6)
1. **Remote 14-job CI on final PR-G SHA:** Push `feat/dprc-1-integrated-candidate` once authorized and verify all 14 GitHub Actions jobs pass on the exact commit (including PG16 `handrail_cp_runtime` `10×5` RLS suite, MySQL 8.4, container builds for API/Web/Edge/Workers/Checkpoint, Trivy, Gitleaks, SBOM, 5-min load test, and extended backup/restore).
2. **D5 Real AWS Account A / Account B Qualification (`ap-south-1`):** Provision and `terraform apply` Account A & Account B, then execute `scripts/d5/qualify-aws-evidence.mjs` proving real KMS `ED25519_SHA_512` (`RAW`) offline verification, real S3 Object Lock `COMPLIANCE` version-deletion denial, CloudTrail S3 object data events, Witness fork rejection, and a live RDS PITR restore drill.
3. **G6 Partner Acceptance:** Real OIDC IdP connection, DBA execution of `deploy/pilot/sql/001_handrail_shadow_reader.sql` + positive `HANDRAIL_REQUIRE_PG_READONLY=1` proof, outbound-only Edge deployment, unassisted 90-minute partner walkthrough, and written G6 sign-off.

### Deferred Until Post-Pilot Commercial SaaS Beta (P6)
- **R3 Agent-Run Checkpoint Recovery:** Versioned resumable multi-step checkpoints, atomic step/checkpoint commits, and duplicate-resume protection (bounded shadow proposals use safe fail-closed expiry during pilot).
- **Commercial Billing Operations:** Live Razorpay merchant settlement/refund/dispute tests, monthly seat-day proration, GST/tax invoicing, and scheduled automated billing reconciliation.
- **Enterprise Scale Add-Ons:** SAML/SCIM provisioning, tenant-managed BYOK, automated legal-hold workflows, broad SaaS connector catalogue, multi-AZ RDS + RDS Proxy, Witness migration to AWS Account C, and dedicated single-tenant deployments.
- **Gate G7 (Customer Target Writes):** Strictly disabled throughout PR-G and the 30-day shadow pilot; requires an independent signed launch decision after pilot completion.

---

## 4. Safety & Trust Boundaries (Non-Negotiable Invariants)

1. Partner environments remain shadow-only; zero customer target writes occur.
2. Account A Control Plane holds zero customer target DB credentials and zero network route to target databases.
3. Agent/model outputs are untrusted and cannot self-authorize or self-approve.
4. Policy evaluation is deterministic, Ed25519-signed, and fail-closed.
5. Uncertain post-dispatch outcomes enter reconciliation; workers never blindly retry target mutations.
6. Account B holds KMS signing keys and S3 Object Lock archives with zero access to Account A's database; Account A submits opaque leaf commitments only.
7. Commercial billing tiers and RBAC roles never authorize target writes; Gate G7 remains disabled.

---

## 5. Release Acceptance Checklist

- [ ] Final PR-G integrated candidate pushed to `feat/dprc-1-integrated-candidate` and **14/14** GitHub Actions CI jobs pass on exact SHA.
- [ ] `10×5` multi-tenant & RBAC harness passes on PostgreSQL 16 under `handrail_cp_runtime` (`NOBYPASSRLS`).
- [ ] 101-route OpenAPI 3.1 parity check passes with zero undocumented routes.
- [ ] Split deployment (`db-migrate`, `control-plane-api`, `workers`, `checkpoint-service`, `witness`, `edge-gateway`) survives mid-task restart drills with zero manual browser triggers.
- [ ] AWS Account A + Account B Terraform applied in `ap-south-1` and `scripts/d5/qualify-aws-evidence.mjs` passes against real KMS, S3 Object Lock, CloudTrail, and Witness.
- [ ] RDS PostgreSQL 16 backup/PITR restore rehearsal verified with matching row counts and valid v2 audit chains.
- [ ] G6 partner onboarding checklist signed and `HANDRAIL_REQUIRE_PG_READONLY=1` verified against partner's read-only PostgreSQL role.
- [ ] Gate G7 remains disabled (`false`).
