---
name: handrail-postgres-qualification
description: Qualify Handrail database behavior against disposable PostgreSQL 16 and 17 target and sidecar databases. Use for executor, preview, Undo, index, transaction, reconciliation and fault-injection work.
---

# Handrail PostgreSQL qualification

1. Read AGENTS.md, docs/mvp-baseline.md and docs/codex-operating-specification.md.
2. Confirm the target and sidecar DSNs point to disposable databases. Abort if host, database or environment is ambiguous or appears customer/production-owned.
3. Record PostgreSQL server versions, commit SHA, test command and environment manifest without recording credentials.
4. Set both required DSNs and HANDRAIL_REQUIRE_INTEGRATION=1. Missing DSNs must cause failure, not skips.
5. Run the focused integration test first, then the complete integration suite.
6. For query-plan requirements, record EXPLAIN output and verify the expected index is used. Run the documented old-executor negative control and confirm it fails for the intended Seq Scan assertion, then restore the fixed source and rerun the clean suite.
7. For preview/apply, compare persisted target rows before preview, after preview and after apply. Preview must not mutate the target.
8. For membership conflicts, insert/delete/change matching rows between preview and apply, including a newly matching phantom row. Apply must refuse stale state.
9. For Undo, compare actual stored values. Verify changed columns restore, unrelated later edits remain, and a relevant later edit causes the entire Undo to refuse.
10. Run at least 200 generated DB-backed property cases over supported types, NULLs, multiple rows and value boundaries when qualifying R-05/R-06.
11. Verify MUT-STALE and MUT-UNDO fail their intended safety assertions, not setup/import errors. Restore all source files and rerun the clean suite.
12. For recovery, inject the full apply/Undo failure matrix at each documented checkpoint. Cover process death, target connection loss, sidecar outage, worker restart and committed/aborted/unavailable transaction status.
13. Require 50 complete fault-matrix iterations. Compare target state, durable intent, proposal state, receipt, audit and outbox after restart.
14. Verify unknown transaction outcomes persist as operator holds and cannot auto-replay after restart.
15. Verify zero skips and retain JUnit/report artifacts for PostgreSQL 16 and 17.
16. Report every result as PASS, FAIL, BLOCKED or NOT RUN, with exact evidence. Do not treat local unit tests as PostgreSQL qualification.

Do not run destructive experiments against customer databases. Do not turn an unavailable database into a passing skip.
