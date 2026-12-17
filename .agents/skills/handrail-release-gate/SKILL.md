---
name: handrail-release-gate
description: Conduct a read-only Handrail release-readiness and claims audit against requirements R-01 through R-20. Use before a staging pilot, production approval or public product claim.
---

# Handrail release gate

1. Read AGENTS.md, docs/mvp-baseline.md, docs/final-development-integration-plan.md and docs/codex-operating-specification.md.
2. Inspect the current commit, branch, open PRs, CI runs and retained artifacts. Do not rely on prior conversation summaries.
3. Build a table for R-01 through R-20. Mark each PASS, FAIL, BLOCKED or NOT RUN.
4. A PASS requires direct evidence from the relevant test, CI run, retained artifact, staging event or customer acceptance record.
5. Distinguish local unit tests, disposable PostgreSQL integration, CI matrix qualification, live staging integration, customer pilot and production qualification.
6. Verify PostgreSQL 16 and 17 jobs, zero skips and the expected old-executor negative control.
7. Verify R-05/R-06 generated DB-backed property tests and R-07 mutation controls.
8. Verify R-08 full fault matrix, R-09 durable unknown-outcome holds, R-10 audit tamper, R-11 kill switch and the 50-iteration evidence.
9. Verify R-12/R-13/R-14 using the real reference agent, authenticated HTTP MCP, real test Slack workspace and disposable PostgreSQL. Mocks/direct backend calls are not live acceptance.
10. Verify KMS wrapping/rotation, database-role doctor tests, configurable approval threshold, proposal cancellation and authenticated operator Undo.
11. Verify runbooks, installation, backup/restore, support bundle, health/alerts, claims policy and the staging design-partner agreement.
12. Check that writes remain disabled by default and no customer production write has been performed without explicit authorization.
13. Audit all README, website, release-note and sales claims against evidence. Flag every statement that overstates implementation or qualification.
14. Return go/no-go with blockers, evidence links, owner decisions required and exact missing acceptance work.

Do not merge, release, enable production writes or declare production readiness. Those are human owner decisions.
