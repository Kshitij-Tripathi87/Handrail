# Handrail release record — 093372c

Candidate: `093372c574a4ce5412f45ab4838f61290c68ed9af46695b21b60e908171b83a8` on `feat/hosted-control-plane-mvp`. [Product PR #18](https://github.com/Kshitij-Tripathi87/Handrail/pull/18) · [Exact-SHA CI run 52227985464](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/52227985464) · [Canonical candidate OpenAPI](https://github.com/Kshitij-Tripathi87/Handrail/blob/093372c574a4ce5412f45ab4838f61290c68ed9af46695b21b60e908171b83a8/packages/contracts/openapi/control-plane.v1.yaml)

This appendix supersedes earlier branch status and contract locations for this candidate. The older specifications describe design history. Their production claims and gates still require their own evidence.

| Decision | State | Basis |
| --- | --- | --- |
| Synthetic demo | Qualified on this candidate | All 15 CI jobs and the presentation-paced four-persona Chromium rehearsal passed |
| Partner shadow pilot | G6 blocked | Actual partner identity, read-only access and sign-offs pending |
| Commercial SaaS | Incomplete | Durable subscriptions, monthly seat accounting, atomic entitlements, payments and hosted operations remain open |
| Customer-target writes | G7 disabled | Separate signed decision and customer-reviewed operation required |

## Local candidate evidence

- Clean SHA-256 checkout. Frozen pnpm install and workspace build passed using Node 26.13.0 and pnpm 11.24.0. The GitHub job configuration pins Node 24.
- Standalone synthetic smoke passed. Normal approval `b8198f11-86da-4163-90ca-8daa8e0a0ad0` reached APPLIED with one ledger receipt. Stale version `08997496-c91e-41bd-ad2b-2f48ea19ff93` reached STALE with zero receipts. Lost acknowledgement `78d7b493-1e71-4f73-a901-78bc6e2ba096` produced one receipt and reconciled to APPLIED.
- The four-persona Chromium automation completed all seven checkpoints in 4.28 seconds without presentation pauses. A second run with scripted presentation pauses completed in **6:30.02**. The rehearsals used the running product and a disposable local SQLite target.
- The verifier checks the bundle's manifest and audit chain. No independent checkpoint was supplied. The control-plane export includes execution receipt references and effect digests, and the synthetic smoke independently checks target ledger receipt counts.
- Active-seat counting covers currently active tenant human memberships. Monthly seat-day accounting, durable subscription state, atomic seat-limit enforcement, and payment integration are separate commercial work.

## Exact-SHA CI evidence

All 15 jobs passed in run 52227985464. The GitHub jobs API reported the candidate SHA for all 15 jobs. Coverage includes the Node 24 build, type checks and lint, package tests, SQLite/PostgreSQL/MySQL adapter contracts, PostgreSQL 16 role isolation and concurrency, integration, security, offline evals, shadow safety and OpenAPI, Chromium OIDC, chaos/fuzz and stress, split Compose plus scans and backup/restore, the Python SDK, and the load benchmark.

The five-minute benchmark accepted 1,500 of 1,500 shadow proposals at 5 requests per second with zero failures. Latency was 18.17 ms at p95 and 72.28 ms at p99. This measurement used an isolated Linux x64 CI runner with Node 24.24.0 and four CPUs. No customer traffic or customer environment was measured.

## Presentation-paced browser walkthrough

| Elapsed | Checkpoint |
| --- | --- |
| 0:45 | Founder created a new organization in shadow mode |
| 1:40 | Owner switched tenant context and submitted a shadow proposal. The observed target row stayed unchanged. |
| 2:35 | Reviewer approved the synthetic write. Readback verified the tier change and one receipt. |
| 3:30 | Reviewer approved against the prior preview. The target version guard returned STALE and zero receipts. |
| 4:25 | Reviewer observed a lost acknowledgement, reconciliation, verified readback, and one receipt. |
| 5:20 | Auditor downloaded the reconciled proposal evidence. |
| 6:30 | Offline CLI accepted the original and rejected the altered bundle. |

The reconciliation evidence belongs to synthetic proposal `7b6905df-e161-4463-8f1d-dcb796df769c`. The elapsed times include pauses for narration. A human presenter run remains unrecorded. The timing and offline verifier reports are retained alongside the release record.

## Qualification still requiring external evidence

| Item | State |
| --- | --- |
| Independent evidence checkpoint for this demo | NOT RUN |
| Human presenter rehearsal | NOT RUN |
| Local Windows Docker Compose and PostgreSQL restore | NOT RUN |
| Partner IdP observer login and out-of-group denial | NOT RUN |
| Actual partner role, network/TLS and independent write-path checks | NOT RUN |
| Hosting, retention, data-processing and signed pilot scope | Pending |
| Partner scorecard and acceptance | NOT RUN |
| Production payments and customer writes | NOT RUN |

The [G6 runbook](https://github.com/Kshitij-Tripathi87/Handrail/blob/main/docs/runbooks/11-partner-shadow-onboarding-and-go-no-go.md) governs partner preflight. The [requirements baseline](https://github.com/Kshitij-Tripathi87/Handrail/blob/main/docs/requirements-traceability.md) maps the historical test cases. Current evidence and accepted scope are recorded in the candidate-specific matrix that accompanies this record.
