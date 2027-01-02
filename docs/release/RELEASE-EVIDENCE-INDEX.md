# Handrail Release Evidence Index

**Snapshot date:** 2027-01-02  
**Release verdict:** **NOT_QUALIFIED**  
**Pilot mode:** Shadow-only; zero customer target writes  
**Gate G7:** Disabled (`HANDRAIL_ALLOW_PRODUCTION_APPROVALS=false`)  
**Purpose:** Index the exact `main` revisions, GitHub Actions 14/14 CI runs, security & restart-recovery workstreams, and remaining external release gates for the Handrail Shadow Pilot MVP.

> A green 14/14 CI run proves only that the exact tested commit passed the named automated checks. It does not imply a two-account AWS staging deployment is live, a partner pilot is authorized, commercial billing is live, or Gate G7 is enabled.

---

## 1. Qualified `main` Baseline & Merged Release History

`main` is branch-protected on GitHub (`14` required CI jobs, `strict: true`, `enforce_admins: true`, `allow_force_pushes: false`, `allow_deletions: false`, `required_conversation_resolution: true`) with Dependabot alerts, automated security updates, and Secret Scanning Push Protection enabled.

| PR | Workstream | Merged `main` Commit | Exact-Head CI Run | Result |
| --- | --- | --- | --- | --- |
| **PR #34** | Security Hardening Wave 1 (`S1`–`S6`: auth rate limits `017_`, monotonic session revocation watermarks, injectable CP clock, RBAC/CSRF/MFA hardening) | `36ff250` | [`53085829160`](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/53085829160) | **14/14 passed** |
| **PR #35** | Security Hardening Wave 2 (`S7`: per-org OIDC SSO `018_`, AES-256-GCM OIDC secret encryption, Creator/Initiator SoD, dual-approval quorum, Web Console Governance UI) | `c3e9b49` | [`53094759887`](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/53094759887) | **14/14 passed** |
| **PR #36** | **WP-R3** — Durable Agent-Run Leasing, Step Attempts & Atomic Checkpoint Recovery (`019_`/`017_`, 10-way PG16 lease race test #26, `POST /v1/agent-runs/:id/recover`) | `d4b53d9` | [`53100007725`](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/53100007725) | **14/14 passed** |
| **PR #38** | **WP-R4** — Independent Evidence Pipeline Crash-Safe Recovery (Account B CAS + `FOR UPDATE`, `WITNESSED` resume, `FORK_DETECTED` log freeze, Witness lost-response idempotency, Account A pre-enqueue dedupe & conflict freeze, PG16 test #27) | `eb9e6e8` | [`53113006405`](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/53113006405) | **14/14 passed** |
| **PR #39** | **WP-R5 + WP-R6** — Notification `delivery_unknown` + `provider_message_id` (`020_`/`018_`), scheduled `WorkersRuntime` billing reconciler, AI budget guard for ambiguous step attempts, `legal_hold` retention guard, `GET /v1/console/recovery` + `GET /v1/change-proposals/:id/recovery`, Swiss-minimal `RecoveryPage` (48/48 web tests, PG16 test #28) | `16784be` | [`53186284081`](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/53186284081) | **14/14 passed** |
| **PR #40** | **Phase B / D5 AWS Kit Hardening** — `HANDRAIL_OIDC_SECRET_ENCRYPTION_KEY` + explicit `HANDRAIL_ALLOW_PRODUCTION_APPROVALS=false` in Account A Terraform & Secrets Manager seeder, Account B `P0-CRITICAL-checkpoint-fork-detected` + Account A `worker-tick-errors` CloudWatch alarms, `scripts/aws/check-two-account-preflight.mjs` read-only validator, updated `002..020` runbook & release index | Pending merge | Pending PR #40 CI | Pending |

---

## 2. Reconciled Engineering Capabilities on `main`

| Domain | Verified Automated Coverage |
| --- | --- |
| **Identity, Auth & RBAC** | Per-org OIDC SSO (`org_oidc_providers` with AES-256-GCM secret encryption + SSRF checks), MFA step-up, monotonic session revocation (`revoked_sessions`), auth rate limits (`017_`), Creator/Initiator SoD, dual-approval quorum, 25-permission canonical RBAC matrix (`org_owner`, `security_admin`, `policy_admin`, `reviewer`, `developer`, `auditor`), `10×5` 50-identity multi-tenant isolation under PostgreSQL 16 `FORCE ROW LEVEL SECURITY` (`handrail_cp_runtime` `NOSUPERUSER NOBYPASSRLS`). |
| **Durable Restart Recovery (WP-R1 through WP-R6)** | Control Plane durable leases & idempotent completions (R1), Edge durable journal & completion outbox (R2), Agent-run leasing, step attempts & atomic checkpoint recovery (R3), Account A/B/Witness evidence pipeline CAS + `FORK_DETECTED` freeze + `WITNESSED` resume + outbox conflict quarantine (R4), Notification `delivery_unknown`/lookup reconciliation, scheduled billing reconciler with bounded backoff, AI budget reservation guard & `legal_hold` retention protection (R5), and redacted Operator Recovery API (`/v1/console/recovery`, `/v1/change-proposals/:id/recovery`) + minimal Web Console `Recovery` view with zero blind APPLY retry or force-complete buttons (R6). |
| **Evidence Assurance & Containers** | Offline zero-dependency `@handrail/verify` CLI + `EvidenceBundleV2` Five Truths (never masking a newer `FORK_DETECTED` behind an older `ANCHORED` prefix), 5 hardened Node 24 containers scanned with Trivy (no `--ignore-unfixed`), CycloneDX SBOMs, Gitleaks secret scan, 20-migration PG16 backup/restore rehearsal, Chromium OIDC E2E, Python SDK E2E, 5-minute 5 RPS load benchmark, and 100% OpenAPI 3.1 route parity. |

---

## 3. Remaining External Release Gates (Blocking Pilot Launch)

1. **Phase B — Real Two-Account AWS Staging & Gate D5 (`ap-south-1`):**
   - **Current local status:** Preflight verified only a single AWS CLI profile (`default`) and no local `terraform` binary — **two distinct AWS accounts (`handrail-acct-a` != `handrail-acct-b`) have NOT been provisioned or applied yet.**
   - **Required to clear Gate D5:** Provision two distinct AWS accounts with separate IAM administrators, pass `node scripts/aws/check-two-account-preflight.mjs`, run `scripts/aws/` bootstrap/ECR/secrets scripts, `terraform apply` Account A and Account B stacks, execute `pnpm run db:migrate` (`002..020`) + `--target=checkpoint`, execute live `node scripts/d5/qualify-aws-evidence.mjs` (`live_probes: PASS` + independent security sign-off on Account A separation and Witness ownership), and complete one live RDS PostgreSQL 16 PITR restore drill.
2. **Phase C — Design Partner #1 Onboarding & Gate G6:**
   - Configure partner OIDC + MFA, apply `deploy/pilot/sql/001_handrail_shadow_reader.sql` + positive `HANDRAIL_REQUIRE_PG_READONLY=1` verification against the partner's read-only database, enroll outbound-only customer Edge, complete the unassisted operator rehearsal, and collect signed G6 approval.

### Explicitly Gated Until Post-Pilot Commercial Beta
- **Gate G7 (Customer Target Writes):** Remains strictly disabled (`HANDRAIL_ALLOW_PRODUCTION_APPROVALS=false`, `write_enabled=false`) until completion of the 30-day shadow-only observation period and an independent signed G7 authorization.
- Live Razorpay production merchant settlement/proration/GST invoicing, SAML/SCIM, tenant-managed BYOK, and AWS Account C external Witness hosting.
