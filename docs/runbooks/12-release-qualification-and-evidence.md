# Runbook 12: Security Boundary, Release Qualification & Evidence

**Applies to:** PR #9–#11 candidate branches and the 30-day shadow-only partner pilot.  
**Hard boundary:** this runbook does not authorize partner database connection or customer writes. Gate G6 remains partner-specific; Gate G7 remains disabled.

---

## 1. Candidate identity and merge order

Record the exact candidate commit SHA, branch, parent PR, CI run ID and image digests. The intended stack is:

1. PR #9 — seven-day shadow-only pilot implementation.
2. PR #10 — security boundary corrections, based on PR #9.
3. PR #11 — browser, supply-chain, SBOM, load and runtime qualification, based on PR #10.

Do not merge a child PR against a stale parent branch. Synchronize the base, resolve conflicts, and rerun every required job on the resulting exact head commit. Never use an older green run as evidence for a later source SHA.

## 2. Production OIDC observer preflight

Before a partner IdP is configured:

- Set HTTPS issuer, client ID and exact callback URI.
- Set at least one exact approved observer group in `HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS`. Production startup must fail if it is missing or empty.
- Confirm the IdP ID token has one exact audience matching the configured client ID, a signing `kid`, compatible JWK and fresh `iat`.
- Confirm group claim path and values match the IdP's signed token, not an untrusted user-editable profile field.
- Keep `allowProductionApprovals=false`; observers receive only `auditor`.
- Verify local password login remains disabled in production and that approval/apply/undo remain blocked.

**MFA reminder:** the current observer path does not grant approval authority. The conservative claims check is not a substitute for a Gate G7 assurance policy. Gate G7 must define exact acceptable `acr`/ `amr` values with the partner IdP, freshness, step-up reauthentication and separation-of-duties requirements before any privileged session is allowed.

## 3. PostgreSQL shadow-reader DBA verification

1. Have the partner DBA review `deploy/pilot/sql/001_handrail_shadow_reader.sql` against the actual database, schema and table names.
2. Provision the role password out-of-band. Do not put it in SQL, source control, chat logs or the Compose environment file.
3. Confirm the role has no superuser, create-role, create-database, replication, bypass-RLS or inherit privilege; no parent membership or `SET ROLE` path; no database/schema/object ownership; and no effective table or column write privileges.
4. Confirm only the approved snapshot columns are readable and that PII columns fail with PostgreSQL permission denial.
5. Run the verifier with the partner-issued DSN:

   ```bash
   pnpm -r build
   HANDRAIL_SHADOW_DB_URL="postgresql://handrail_shadow_reader:<secret>@partner-pg.internal:5432/crm?sslmode=verify-full" \
     node scripts/pilot/verify-readonly-grants.mjs
   ```

6. Attach the verifier output and DBA privilege audit to the partner's Gate G6 evidence.

The SQL template deliberately does not revoke global grants from `PUBLIC`. If an existing global grant permits access that is not approved for Handrail, the partner DBA must resolve that database-wide privilege issue under the partner's change control; do not silently widen this script's scope.

## 4. Control Plane database bootstrap and runtime identity

- Initialize the Control Plane database with the dedicated bootstrap account `handrail_cp_bootstrap`.
- Run schema migrations and `deploy/pilot/sql/002_handrail_cp_runtime.sql` as the bootstrap/database owner.
- Provision the `handrail_cp_runtime` password interactively/out-of-band and create the DSN in the protected file referenced by `DATABASE_URL_HOST_PATH`.
- Verify the application DSN uses `handrail_cp_runtime`, never the bootstrap superuser.
- The runtime role must not be able to create roles, databases or schemas. Do not run migrations as the runtime account.
- For an existing database volume, execute the runtime-role script as the database owner before starting the API; `docker-entrypoint-initdb.d` runs only for a new data directory.

## 5. Edge target TLS, shadow mode and network boundary

- The production partner Edge refuses to start unless `HANDRAIL_EDGE_SHADOW_ONLY=true`, target engine is PostgreSQL and an absolute `HANDRAIL_DB_CA_FILE` is configured.
- The Edge PostgreSQL client verifies the configured CA and hostname; do not use `sslmode=disable` or caller-supplied SSL override parameters.
- Store `HANDRAIL_DB_URL` and CA in separate protected secret files and mount them through Compose secrets.
- The host firewall must restrict Edge egress to the approved Control Plane HTTPS endpoint and the partner PostgreSQL host/port. No inbound Edge port should be exposed.
- Confirm the Control Plane has no target DB credential and no network route to the partner target.
- Keep the environment `write_enabled=false`. A missing environment or active kill switch must fail closed. Only `PREVIEW` tasks may be claimed in shadow mode.

## 6. Required CI qualification

All items below must be verified on the exact same candidate SHA:

| Check | Evidence required |
|---|---|
| Build, typecheck, lint and package tests | Green CI job for exact SHA |
| PostgreSQL 16, SQLite and MySQL adapter contracts | Green engine jobs; no skipped PG proof |
| Shadow, OIDC, CSRF, SSRF and agent evaluation suites | Green security/pilot/evaluation jobs |
| Chromium browser flow | Real Playwright Chromium test passes OIDC login, observer-only controls, keyboard path and narrow viewport |
| Source/config/image scan | Trivy scan report; no unapproved HIGH/CRITICAL findings |
| Secret scan | Gitleaks report; no live credential findings |
| SBOM | CycloneDX JSON for Control Plane API, web and Edge images |
| Image integrity | Docker base images pinned by immutable SHA-256 digest; release images recorded by digest |
| Action integrity | GitHub Actions pinned to full commit SHA, not mutable major tags |
| Load benchmark | Five proposals/sec for five minutes; zero failures/loss; measured p95 below 500 ms; host/runtime/dataset recorded |
| Local Compose runtime | Control Plane and web healthy; synthetic CP/target PostgreSQL reachable; volumes torn down after the run |
| Backup/restore | PostgreSQL restore report with measured RTO |

If a scan reports a finding, review the exact package/layer and exploitability, update or remove the vulnerable component, or create a narrowly scoped risk acceptance with owner and expiry. Do not blanket-ignore HIGH/CRITICAL findings or suppress the scan.

## 7. Benchmark methodology and interpretation

The automated test exercises the Control Plane HTTP proposal path, deterministic policy check and Control Plane persistence using the local integration harness. It records request count, accepted count, errors, elapsed time, p50/p95/p99/max latency, Node version, OS/architecture, CPU count and memory.

The p95 target is a qualification target for this test environment, not a customer SLA. Report the actual runner hardware and results. A green local benchmark does not prove latency to a partner's PostgreSQL network.

## 8. Synthetic demo remains a separate proof

The Compose runtime smoke confirms the containers, web proxy, API health and synthetic databases start correctly. It does **not** prove the full seven-minute demo.

Separately record the synthetic workflow end-to-end:

1. Seed checksum and initial target row/version.
2. Proposal ID and idempotency key.
3. Shadow/preview details, policy version and preview digest.
4. Synthetic approval in local-dev only.
5. Target transaction, unique receipt and commit.
6. Independent target readback and postcondition.
7. Duplicate delivery attempt with no duplicate side effect.
8. Stale/concurrent update and reconciliation decision.
9. Conditional undo behavior and audit evidence export.

No partner/customer row may be used in this demo.

## 9. Go / No-Go

**No-Go** if OIDC group allowlist is absent, role audit or DML denial fails, target TLS is unverified, shadow claim filtering is unproven, an image is unpinned, required scanner/browser/load job is red, or a severity-1 incident/unexplained target mutation exists.

**Conditional Go for shadow only** may be considered only after all technical release checks pass and Gate G6 partner inputs are signed off. Any unresolved exception must name an owner, compensating control, expiry and customer acceptance.

**Gate G7 remains disabled.** This runbook never authorizes production approvals, APPLY/UNDO or other customer-target writes.
