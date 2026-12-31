# Handrail Release Evidence Index

**Snapshot date:** 2026-12-31  
**Release verdict:** **NOT_QUALIFIED**  
**Pilot mode:** Shadow-only; zero customer target writes  
**Gate G7:** Disabled  
**Purpose:** Index the exact repository revisions, CI runs, repository governance controls, and open release gates for the Handrail Shadow Pilot MVP release candidate.

> A green CI run proves only that the exact tested commit passed the named automated checks. It does not imply a production AWS deployment is live, a partner pilot is authorized, commercial billing is operational, or Gate G7 is enabled. Refresh this index whenever the candidate head moves or a gate changes state.

---

## 1. Current Release Baseline

| Item | Exact revision / status | Evidence |
| --- | --- | --- |
| `main` | `1f83128ed264242a842ccadbf6e5f90b9e6b0fab666e91bd1550871e89c168da` (**Protected**) | Branch protection enabled live on GitHub (`14` required CI checks, `strict: true`, `enforce_admins: true`, `allow_force_pushes: false`, `allow_deletions: false`, `required_conversation_resolution: true`) plus Dependabot alerts, automated security updates, and Secret Scanning Push Protection. |
| PR #24 — durable billing & atomic seat caps | Open, superseded by integrated candidate | CI run #246 (`52323561704`): **14/14 passed**. Do not merge individually. |
| PR #25 — authentication & sign-in | Open, superseded by integrated candidate | CI run #258 (`52326784773`): **14/14 passed**. Reconciled inside integrated candidate. |
| PR #26 — Overview truthfulness | Open (draft), superseded by integrated candidate | CI run #257 (`52325884194`): **14/14 passed**. Reconciled inside integrated candidate. |
| PR #27 — OpenAPI, ADR-014 & UX cleanup | Open (draft), superseded by integrated candidate | CI run #259 (`52328728068`): **14/14 passed**. Reconciled inside integrated candidate. |
| PR #28 — Day 1 CI qualification, demo truthfulness & D5 staging proofs | **Merged into `feat/dprc-1-integrated-candidate`** (`717a24f` -> merge `fec66be`) | Exact-head CI run **`52919911284`**: **14/14 passed** (including PG16 `handrail_cp_runtime` `10×5` RLS, MySQL 8.4, Chromium OIDC E2E, Python SDK, 5-min load benchmark, Gitleaks, Trivy `misconfig` on all 10 `infra/aws/` Terraform files, all 5 hardened Node 24 containers without `--ignore-unfixed`, 5 CycloneDX SBOMs, `compose.pilot-evidence.yaml`, and 20-table PG16 backup/restore). |
| Local Windows Qualification (`717a24f`) | Verified independently on Windows 11 + Node 24 + Playwright Chromium | `21/21` builds, `2/2` local headless Chromium E2E (`console.browser.test.ts`), `4/4` D5 proof unit tests (`scripts/d5/proofs.test.mjs`), expanded synthetic demo smoke rehearsal (`VALID_UNANCHORED` + tampered rejection + all 6 scenarios). |
| Phase B AWS Staging Bootstrap Kit (HEAD on `feat/dprc-1-integrated-candidate`) | Added on top of `fec66be` for consolidated Release PR to `main` | `scripts/aws/{bootstrap-state-and-ecr,seed-secrets-manager,build-and-push-images}.sh`, `infra/aws/environments/*/terraform.tfvars.example`, `docs/deployment/AWS-STAGING-BOOTSTRAP-AND-D5-RUNBOOK.md`, and `scripts/d5/proofs.mjs` non-STS `AWS_SESSION_TOKEN` hygiene fix. |

---

## 2. Reconciled Engineering Inventory (`main..feat/dprc-1-integrated-candidate`)

| Workstream | Delivered Artifacts & Verification Scope |
| --- | --- |
| **Auth, Session Revocation & RBAC** | Durable `revoked_sessions` (`015_`/`013_`), session rotation on tenant switch & step-up MFA (`/auth/oidc/step-up`), open-redirect sanitization, constant-time bcrypt login, auth rate limiting (`429` + `Retry-After`), dev-only `/auth/register` fail-closed in prod (`503`), canonical 25-permission matrix + least-privilege `developer` role, Fetch Metadata CSRF guard, Helmet/Nginx/Caddy HTTP hardening. |
| **Console Dual-Theme Polish** | 100% native semantic dual-theme tokens (`Graphite Dark` + `Kestrel Light`), zero legacy hex literals, CSS compatibility bridge deleted, verified in Chromium E2E (remote CI + local Windows). |
| **PR-G Pilot Readiness & Hardening** | Migration `016_` (4 new deterministic alert signals -> 11 total, composite tenant FKs, `worker_heartbeats`), `10×5` 50-identity multi-tenant & PG16 `NOBYPASSRLS` harness, 101-route OpenAPI 3.1 parity check, standalone Workers runtime (`/healthz`/`/readyz`/`/metrics`), standalone Checkpoint Service & Independent Witness with zero-dep AWS SigV4 KMS/S3/SQS clients verified byte-for-byte against official AWS IAM & S3 reference vectors, advisory-locked `scripts/db/migrate.ts`, split Compose + 5 hardened containers, AWS `ap-south-1` Account A/B Terraform (`infra/aws/`), D5 staging proof harness (`scripts/d5/`), AWS staging bootstrap kit (`scripts/aws/` + `docs/deployment/AWS-STAGING-BOOTSTRAP-AND-D5-RUNBOOK.md`), 4 operator runbooks (`docs/runbooks/`), and G6 partner onboarding/acceptance kit (`docs/pilot/PARTNER-ONBOARDING-AND-G6-ACCEPTANCE.md`). |

---

## 3. Remaining External Release Gates (Blocking Pilot Launch)

1. **Consolidated Release PR (`feat/dprc-1-integrated-candidate` → `main`):** Must pass **14/14** GitHub Actions CI checks on its exact HEAD before merging into protected `main` (then close superseded PRs `#24`–`#27`).
2. **Phase B — Real Two-Account AWS Staging & Gate D5 (`ap-south-1`):** Provision AWS Account A and Account B credentials, run `scripts/aws/` bootstrap/ECR/secrets scripts, `terraform apply` both stacks, run `pnpm run db:migrate`, execute live `node scripts/d5/qualify-aws-evidence.mjs` (`live_probes: PASS` + independent security sign-off on Account A separation & Witness ownership), and complete one live RDS PITR restore drill.
3. **Phase C — Design Partner #1 Onboarding & Gate G6:** Connect partner OIDC + MFA, execute `deploy/pilot/sql/001_handrail_shadow_reader.sql` + positive `HANDRAIL_REQUIRE_PG_READONLY=1` proof against the real read-only target DB, deploy customer outbound Edge, complete the 90-minute unassisted rehearsal, and collect signed G6 approval.

### Deferred Until Post-Pilot Commercial SaaS Beta
- **R3 Agent-Run Checkpoint Recovery**, live Razorpay merchant settlement/proration/GST invoicing, SAML/SCIM, tenant-managed BYOK, automated legal hold, broad SaaS connector catalogue, Witness in AWS Account C, and **Gate G7 (Customer Target Writes)** — Gate G7 remains strictly disabled until an independent signed post-pilot authorization.
