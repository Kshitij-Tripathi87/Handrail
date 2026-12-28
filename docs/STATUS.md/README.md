# Handrail — Verified Implementation & Release Readiness

> Current candidate status and exact-SHA evidence: [093372c release record](../releases/093372c/release.md). This page records the earlier pilot branch qualification.

**Main baseline:** `d253c149cecd8c1592e14eff25e265653abf783d867466d635b502db37b4b124` (PR #7/#8 merged; post-merge CI run `51814667031`, 8/8).  
**Pilot feature branch:** `feat/pilot-shadow-v1`, PR [#9](https://github.com/Kshitij-Tripathi87/Handrail/pull/9), head `ded1c5bed020dfa94bedb394ec04384fedfd0380f4d434e26733e2aec6c6a6bb`.  
**Security branch:** `feat/security-boundary-corrections`, PR [#10](https://github.com/Kshitij-Tripathi87/Handrail/pull/10), currently requires synchronization with the latest PR #9 base.  
**Release qualification branch:** `feat/release-qualification`, stacked on PR #10; its CI run is pending.  
**Canonical operation:** `customer.set_support_tier@1` (`ADR-008`).  
**Runtime:** 18 pnpm workspaces, Node 24, pnpm 11.24.0, frozen lockfile.

---

## 1. Scope and immutable operating boundary

- **30-day partner pilot:** shadow-only, single tenant/environment/Edge, PostgreSQL 16, column-scoped read-only target role. Zero partner target mutations.
- **Seven-minute demo:** disposable synthetic target data, local-dev only. It is not evidence of safe customer writes.
- **Gate G7:** production customer writes remain disabled. A later live extension requires separate approval, verified IdP step-up, separation of duties, and customer-reviewed target operation.

---

## 2. Pilot implementation — PR #9

PR #9 contains the seven-day feature implementation: ADR-008, server and Edge shadow controls, `NO_OP` disposition, snapshot minimization, PostgreSQL read-only grants and verifier, OIDC observer login, OpenAPI 3.1, observer console updates, split Node 24 deployment, and backup/restore automation.

**Last verified evidence:** the PR #9 branch CI run `51826938649` completed 10/10 jobs successfully on the reported branch head. The PR remains open and unmerged. The browser suite in that CI is still Vitest/jsdom rather than real Chromium.

---

## 3. Security corrections — PR #10

PR #10 adds the security changes identified in the post-implementation audit:

- Production OIDC requires an explicit observer-group allowlist; token audience must exactly match the client ID; signing key ID and compatible JWK type/algorithm are required; token age and network request timeouts are bounded.
- MFA inference is conservative. `allowProductionApprovals` remains false.
- PostgreSQL shadow-role SQL applies safe attributes to existing and new roles, removes parent-role memberships, and does not globally revoke privileges from `PUBLIC`.
- The read-only verifier checks role attributes, membership/SET ROLE paths, object ownership, database/schema CREATE rights, PII reads, DML/DDL denial and transaction read-only mode.
- Edge production startup requires shadow-only mode, PostgreSQL target and verified CA-backed TLS.
- SQLite and PostgreSQL task claims filter prohibited tasks atomically, respect the kill switch and fail closed on missing environments.
- Control Plane runtime database identity is separated from bootstrap superuser; Compose secrets are mounted as files; metrics are not publicly proxied; CSP is enabled.

**Status:** PR #10 is open. Its base branch advanced after the PR was created, so GitHub currently reports it as not mergeable. Rebase/synchronize it with the latest PR #9 head and rerun the complete suite before review. Do not treat earlier partial or pre-fix CI runs as evidence for the latest source.

---

## 4. Release qualification — PR #11 branch

The `feat/release-qualification` branch adds:

- Immutable SHA-256 image digests for Node, PostgreSQL, MySQL, Caddy and NGINX base images.
- GitHub Actions pinned to full commit SHAs.
- Real Chromium OIDC observer-flow test with keyboard navigation, observer permissions and mobile-width overflow check.
- Five requests/second for five minutes with recorded p50/p95/p99, failures, runtime and host sizing; acceptance target p95 below 500 ms.
- Trivy source/config/image scanning, Gitleaks secret scanning and CycloneDX SBOM generation for all three release images.
- A disposable local-demo Compose runtime smoke check for Control Plane, web and synthetic databases.
- Browser, benchmark, scan and SBOM artifacts uploaded from CI.

**Status:** these are source changes awaiting CI verification. The branch is not yet a release candidate. A scanner pass, Chromium pass, benchmark pass and Compose runtime pass must all be observed on the same exact candidate commit.

---

## 5. Release gates and remaining external blockers

| Gate | Status |
|---|---|
| G0 — Scope | Locked to one partner / one PostgreSQL target / one action / shadow-only |
| G1 — Contracts | ADR-008 and OpenAPI contract present; PR #9 remains unmerged |
| G2 — Shadow safety | Core PR #9 tests passed; PR #10 adds stronger claim and role verification, awaiting final CI |
| G3 — Observer identity | OIDC observer implementation present; partner group allowlist and issuer configuration still external |
| G4 — Deployment | Split deployment present; secret-file, image-digest and runtime changes await PR #11 CI |
| G5 — Reliability and evidence | Core suites/evals exist; browser, scanners, SBOM, load and runtime qualification await PR #11 CI |
| G6 — Partner start | **Blocked on partner OIDC issuer/client/groups, DBA-approved schema and verified read-only grants, retention and hosting agreement** |
| G7 — Live extension | **Disabled and deferred** |

### Explicit remaining work

1. Synchronize PR #10 with the latest PR #9 branch head; verify all 10 core jobs on the resulting commit.
2. Run PR #11 browser, load, security/SBOM, image build, Compose runtime and existing regression jobs; fix failures rather than suppressing them.
3. Record an actual seven-minute synthetic execution demonstration with action ID, receipt, independent readback, idempotency, stale/reconciliation and evidence export. The Compose health smoke alone is not that demonstration.
4. Complete the partner-specific Gate G6 checklist and signed agreement before connecting real partner data.
5. Keep all production approval and customer-write flags disabled; no work in this release train enables Gate G7.
