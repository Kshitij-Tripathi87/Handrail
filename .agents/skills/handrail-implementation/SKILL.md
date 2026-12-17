---
name: handrail-implementation
description: Implement a bounded Handrail requirement from the MVP baseline through tests, documentation and evidence. Use for feature work or bug fixes in the Handrail repository.
---

# Handrail implementation workflow

1. Read AGENTS.md, docs/mvp-baseline.md, docs/final-development-integration-plan.md and docs/codex-operating-specification.md.
2. Inspect branch, HEAD, working tree and relevant PR/CI state. Preserve all user changes.
3. Identify the requirement IDs, current implementation, call graph, state transitions and existing tests.
4. Write a work-package contract: desired behavior, non-goals, affected files, security impact, migration/rollback, positive and negative acceptance tests.
5. Establish a baseline and write a focused failing regression test when possible.
6. Implement only the bounded requirement. Preserve the PostgreSQL-only, single-table, typed equality UPDATE MVP boundary.
7. Keep agent permissions separate from human approval, worker execution and human-only Undo.
8. Run focused tests, real disposable PostgreSQL integration tests, static checks and the relevant wider suite.
9. Inspect pass/fail/skip counts and actual database state. Required integration qualification has zero skips.
10. Review the diff for privilege expansion, races, retries, replay, stale state, secret exposure, incomplete migrations and unrelated changes.
11. Update docs, migration notes and the requirement/evidence status.
12. Report files changed, commands, exact results, DB versions, CI links, commit, PR and unresolved gaps.

Do not use mocks as evidence for a live Slack/MCP/PostgreSQL acceptance run. Do not weaken tests to make a task green. Do not merge or enable production writes without explicit owner approval.
