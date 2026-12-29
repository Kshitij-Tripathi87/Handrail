# Handrail Release Evidence Index

**Snapshot date:** 2026-12-29  
**Release verdict:** **NOT_QUALIFIED**  
**Pilot mode:** Shadow-only; zero customer target writes  
**Gate G7:** Disabled  
**Purpose:** Index the exact repository revisions and qualification evidence observed for the current productization release work.

> A green CI run means the tested commit passed the named automated checks. It does not mean a PR is merged, a production deployment is approved, a customer pilot is authorized, billing is commercially operational, or Gate G7 is enabled. All status entries below are a point-in-time snapshot and must be refreshed before a release decision.

## 1. Current release baseline

| Item | Exact revision / status | Evidence |
| --- | --- | --- |
| `main` | `1f83128ed264242a842ccadbf6e5f90b9e6b0fab666e91bd1550871e89c168da` | PR #23 merge (approval verification and durable encrypted notification envelopes). |
| PR #24 — durable billing and atomic seat caps | Open, unmerged; head `2dd997bcb5c306c66f5759ba0782ac8373a4192b526822843e05bcf033c990d3`; base `main`. | CI run #246, run ID `52323561704`: **14/14 jobs successful** on this exact head. [PR #24](https://github.com/Kshitij-Tripathi87/Handrail/pull/24). |
| PR #25 — authentication and sign-in | Open, unmerged; head `6cabb774b5efab5993d39d35ca992eec160177e0e0b1bdda80b4643cb04daa6e`; base PR #24 branch. | CI run #258, run ID `52326784773`: **14/14 jobs successful** on this exact head. Its branch compare against PR #24 is diverged (23 commits ahead, 1 behind); the stack still needs an explicit conflict/mergeability reconciliation before integration. [PR #25](https://github.com/Kshitij-Tripathi87/Handrail/pull/25). |
| PR #26 — Overview data truthfulness | Open, draft, unmerged; head `c0658910147d5fc228d71e8aae50ab450b3832ae04bfc270fd25388e289d1359`; base `main`. | CI run #257, run ID `52325884194`: **14/14 jobs successful** on this exact head. [PR #26](https://github.com/Kshitij-Tripathi87/Handrail/pull/26). |
| PR #27 — OpenAPI, ADR-014, release index, and UX cleanup | Open, draft, unmerged; head `3c2d66b4fd26ae018a15ed8f97d2566d3150b7bc7d4a15f578aa6b69b057f9fe`; base PR #24 branch. | CI run #259, run ID `52328728068`: **14/14 jobs successful** on this exact head (including the 5-minute load benchmark). [PR #27](https://github.com/Kshitij-Tripathi87/Handrail/pull/27). |
| Local `DPRC-1` integrated candidate (`feat/dprc-1-integrated-candidate`) | Local-only worktree combining `main` (`1f83128`) + PRs #24–#27 + Track 1 hardened evidence-v2 (`cb9dd65`) + Track 2 independent checkpoint service (`5f384b9`) + Track 3/4 server-side `EvidenceBundleV2` export, `EvidenceTrustStoreV1`, zero-dep `@handrail/verify` CLI v2, five-truths `EvidenceAssurancePanel`, and browser Web Crypto v2 (`56763de`) + DRR-1 R1/R2 Control Plane completion idempotency, late-receipt verification, bounded reaper (`012_`/`010_`), and Edge durable task journal + startup recovery. No remote branch pushed. | **Local verification only; not yet CI-qualified on GitHub or qualified on real AWS Account A / Account B staging.** Live PostgreSQL 16, MySQL 8.4, container/Trivy/Gitleaks/SBOM/backup-restore, Track 5 (D5 live two-account AWS staging), R3 agent-run checkpoint resume, `developer` role, and G6 partner acceptance remain outstanding before DPRC-1 qualification. |

## 2. CI qualification evidence

The three recorded GitHub Actions runs above each contain 14 jobs and completed with success.

The job set includes:

- Build, typecheck, and lint.
- Package unit tests.
- End-to-end integration.
- Security boundaries, including CSRF, MFA, and SSRF checks.
- Pilot shadow safety, OIDC PKCE, and OpenAPI contract checks.
- PostgreSQL 16 FORCE RLS and concurrency race qualification.
- SQLite, MySQL 8.4, and PostgreSQL 16 adapter/schema parity.
- Chaos faults, fuzzing, and multi-replica smoke tests.
- Chromium OIDC observer-console E2E.
- Python SDK live Control Plane E2E.
- Shadow API 5 RPS / 5-minute benchmark.
- Split Compose, hardened Node 24 runtime image, and PostgreSQL backup/restore rehearsal.

**Interpretation:** these are strong CI qualification results for the exact tested branch heads. PR #24, PR #25, and PR #26 remain separate open pull requests. No merge, production deploy, partner pilot start, or Gate G7 authorization is implied by the CI results.

## 3. PR-C change inventory

PR-C is being implemented on a branch based on PR #24's exact head, not directly on main. This preserves the intended dependency on the billing route/schema changes and avoids silently incorporating PR #25's divergent authentication stack.

| Work item | Change | Evidence / status |
| --- | --- | --- |
| OpenAPI parity | Add the eight registered paths missing from the PR #24 branch's OpenAPI 3.1 specification: local login, agent revoke, kill switch, billing checkout, billing reconcile, billing cancel, policy publish, and webhook subscription. | Implemented on PR-C branch; contract test extended to assert paths, methods, and CSRF security scheme. Pending CI. |
| Request schemas | Add OpenAPI schemas aligned to the code validators for local login, policy v2 ruleset, kill switch, webhook subscription, billing checkout, and billing cancellation. | Implemented on PR-C branch; pending CI. |
| Actions reconciliation UX | Refresh the selected proposal detail after operator reconciliation, not just the table list. | Implemented; focused regression test added; pending CI. |
| Approvals error handling | Surface proposal detail and audit-event loading failures instead of swallowing the errors and clearing the inspector silently. | Implemented; focused regression test added; pending CI. |
| Policy simulation safety | Reject invalid/non-object draft JSON and do not silently fall back to the active policy when the draft is malformed. | Implemented; focused regression test added; pending CI. |
| Billing copy | Correct Organization page copy to distinguish implemented provider-backed checkout/cancel/webhook/reconciliation routes from deferred seat-day proration and automated tax invoicing. | Implemented; pending CI. |
| README inventory | Update migration range through 009, including durable notification and billing/seat-cap migrations, and correct commercial capability wording. | Implemented; pending CI. |
| ADR-014 | Add a reconstructed draft documenting target receipt reconciliation after uncertain execution and the difference between Edge receipt-based recovery and operator attestation. | Added as draft; requires decision-owner review and ratification. |
| Release evidence index | Record exact revisions, CI runs, blockers, and the distinction between CI qualification and production release approval. | This document. |

### New PR-C regression coverage

The branch adds:
- OpenAPI route/method parity assertions for the eight omitted paths and a CSRF security-scheme assertion.
- Actions selected-detail refresh after reconciliation.
- Visible approval detail/event fetch errors.
- Invalid policy JSON preventing the simulation API call.

The Overview loading/Edge-inventory truthfulness regression suite is covered separately by PR #26 and should not be treated as part of PR-C.

## 4. Known deferred work and release blockers

### Commercial billing and subscription operations

PR #24 provides durable plans/subscription state, active seat caps, usage/quota accounting, checkout/cancel/reconciliation routes, webhook processing, and a Razorpay adapter boundary. The following remain separate requirements before commercial production launch:

- Live merchant credentials and a verified production payment-provider account.
- End-to-end settlement/refund/dispute testing against that production account.
- Monthly seat-day proration and auditable invoice-line calculations.
- Automated tax treatment and compliant customer invoices for the target markets.
- Scheduled provider reconciliation and alerting (the current route is operator-triggered).
- Production support, refund, chargeback, and billing-dispute runbooks.

The existence of checkout and reconciliation routes is not evidence that those deferred financial operations are complete.

### Evidence integrity and independent verification

Track 1 (`handrail.audit-event.v2`, key lifecycle, corrupt-chain fail-closed exports, `GET /v1/evidence/keys`), Track 2 (RFC 9162 Merkle engine, privacy-preserving leaf commitments, transactional outbox `011_`/`009_`, Account B `apps/checkpoint-service`, AWS KMS Ed25519 `RAW` adapter, version-pinned S3 Object Lock `COMPLIANCE` adapter, SQS FIFO adapter, Witness interface + SQLite durable Witness, and runbooks under `docs/runbooks/`), Track 3 (server-side `GET /v1/change-proposals/:id/evidence-bundle` producing `EvidenceBundleV2`, bounded batched `GET /v1/evidence/status`, `EvidenceTrustStoreV1` signed public-key bootstrap, zero-dependency `@handrail/verify` CLI v2 with deterministic exit codes `0/1/2/3/64` and freshness verification), and Track 4 (five-truths `EvidenceAssurancePanel`, `ExecutionInspector` & `EvidencePage` server export integration, browser Web Crypto v2 offline verifier) are implemented and verified locally with deterministic test doubles.

Still deferred before independent anchoring can be claimed in production:
- **D5:** Real two-account AWS `ap-south-1` staging qualification proving live KMS `ED25519_SHA_512` offline verification, live S3 Object Lock `COMPLIANCE` version-specific deletion denial, CloudTrail data events, IaC, and an independently administered Witness trust domain.

A local test-double pass does not establish live AWS KMS/S3/Witness security boundary enforcement or remote GitHub CI qualification.

### Authentication and branch integration

PR #25 has its own 14/14 successful CI run, but its head is on a branch that diverges from PR #24. It must not be merged into the release stack without:
- An explicit branch/base reconciliation.
- Review of changes to the CI workflow and authentication/session contracts.
- A fresh full CI run on the final integrated head.
- Confirmation that local development MFA assertions cannot be mistaken for fresh IdP MFA in production.

### Other identified roadmap work

- Dedicated `developer` human role, including an explicit least-privilege permission matrix.
- PR-F synthetic multi-tenant/multi-persona qualification harness (the audit plan calls for 10 organizations / 5 personas).
- PR-G deployment infrastructure, AWS `ap-south-1` IaC, production observability, alerting, SLOs, runbooks, and live provider configuration.
- G6 partner shadow-pilot prerequisites, written acceptance, and operational owner sign-offs.
- G7 is not a deferred toggle to be enabled by billing or role changes; it requires a separate signed decision and qualification.

## 5. Safety and deployment boundary

The release candidate remains constrained as follows:

1. Customer/partner environments stay shadow-only; proposal evaluation and preview must leave customer target rows unchanged.
2. The Control Plane must not hold customer target database credentials. Customer target connections remain inside the outbound-only Edge.
3. Agent/model output is untrusted and cannot authorize itself.
4. Policy is deterministic and fail-closed; stale target or policy state invalidates the operation.
5. An uncertain post-dispatch outcome enters reconciliation; do not blindly retry a target mutation.
6. The Control Plane's operator reconciliation endpoint records human attestation and must not be described as an independent target receipt query.
7. Billing, plan entitlements, and RBAC must never enable target writes.
8. Gate G7 remains disabled.

## 6. Release acceptance checklist

A release owner must not change the verdict from NOT_QUALIFIED until all applicable items are complete and recorded against the **same final integrated commit**.

- [ ] PR #24 reviewed and merged through the repository's protected process.
- [ ] PR #25 branch conflict/divergence reconciled, reviewed, and its complete tests rerun on the integrated head.
- [ ] PR-C contract, tests, docs, and UI fixes reviewed; all CI jobs pass on its final integrated head.
- [ ] PR #26 reviewed and merged or its Overview fixes intentionally integrated; do not leave parallel fixes unaccounted for.
- [ ] Full final-stack CI passes, including security, FORCE RLS/concurrency, all adapter engines, browser E2E, Python SDK, chaos/fuzz, load benchmark, and backup/restore rehearsal.
- [ ] Production identity/session configuration, key custody, tenant isolation, data retention, backups, restore procedure, observability, incident response, and rollback are verified in the actual deployment environment.
- [ ] Payment-provider production credentials and settlement/refund/dispute workflows are proven, with tax/invoice and monthly seat-day gaps either completed or explicitly excluded from the commercial offer.
- [ ] Evidence checkpoint anchoring and signed export requirements are completed or the product is explicitly sold with the current evidence limitations.
- [ ] G6 partner pilot prerequisites are signed and verified before any partner data is connected.
- [ ] G7 remains disabled unless and until a separate signed launch decision is approved.

## 7. Change control

Refresh this index whenever a release branch moves, a PR base/head changes, a required workflow is rerun, or a gate is approved. Every CI statement must name the exact commit SHA and workflow run ID. Do not copy a previous green status onto a later commit without rerunning the required jobs.
