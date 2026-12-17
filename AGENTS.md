# Handrail — repository instructions for Codex

## Product and source of truth

Handrail is a controlled PostgreSQL UPDATE gateway for AI-proposed operational corrections. The agent investigates and proposes; Handrail validates and executes; a human authorizes and controls Undo.

Read these before non-trivial work:
1. docs/mvp-baseline.md — authoritative product scope, decisions and R-01 to R-20.
2. docs/final-development-integration-plan.md — implementation phases and component contracts.
3. docs/codex-operating-specification.md — how Codex must work, use tools/connectors, delegate and verify.
4. README.md — current behavior; confirm against code.

If docs conflict, docs/mvp-baseline.md wins for the MVP. Older v0.2/v1 material does not override it. Do not silently expand scope.

## Non-negotiable product rules

- PostgreSQL 16/17 qualification target.
- One table per proposal; bounded typed equality UPDATE; maximum 25 rows.
- Explicit read, predicate and write permissions.
- Agent tools: describe, read, propose, poll; cancellation only after implemented and tested.
- No agent database credentials, arbitrary SQL, approval, commit or Undo tools.
- Two distinct human approvers by default; requester cannot self-approve.
- Preview is read-only and bound to an immutable digest/version.
- Revalidate the matching set and relevant values before applying.
- Undo is human-only, conditional and all-or-nothing; preserve unrelated edits.
- Target DB and sidecar DB are separate; do not call their commits atomic.
- Unknown transaction outcomes must be held for operator investigation; never auto-replay.
- Writes remain disabled by default; config and database kill switch both gate writes.
- No fake agent activity, canned acceptance run or unsupported production-readiness claim.

## Required working method

1. Inspect git status, branch, HEAD and user changes before editing. Never discard user work.
2. Read the exact implementation and tests related to the requirement.
3. State requirement IDs, expected behavior, non-goals and tests before a multi-file/high-risk change.
4. Establish a reproduction or failing regression test.
5. Implement the smallest complete vertical slice.
6. Run focused tests, then relevant integration and full checks.
7. Inspect exact test counts and skipped tests. Required database CI must have zero skips.
8. For SQL/transaction behavior, use disposable real PostgreSQL 16/17 databases. SQLite or mocks are not qualification evidence.
9. Do not weaken assertions, add skips, invent results or hide a failure.
10. Review the diff for permissions, races, retries, secrets, migration/rollback and unrelated changes.
11. Update docs and evidence status.
12. Report exact commands, results, commit, PR and outstanding work.

## High-risk areas

Changes to policy, MCP auth, Slack approvals, executor, transaction recovery, Undo, encryption, kill switch, audit or database grants require independent read-only security and test review. Keep one implementation owner per file set. Parallel subagents should primarily inspect, test or review; do not let multiple agents edit critical files concurrently.

Never connect tests to customer production data. Never print or commit secrets. Never enable production writes, merge, release, force-push or change product policy without explicit owner authorization.

## Repository commands and test rules

Inspect pyproject.toml and the development plan for the current canonical commands. Use uv and pytest as configured by the repository. For database tests, both target and sidecar DSNs must point to disposable databases and HANDRAIL_REQUIRE_INTEGRATION=1 must make missing DSNs fail.

Do not report a database test suite as qualified when integration tests were skipped. Keep PostgreSQL version, commit SHA, pass/fail/skip counts and workflow artifacts.

## Reporting states

Distinguish INVESTIGATED, PLANNED, IMPLEMENTED, UNIT TESTED, INTEGRATION TESTED, CI QUALIFIED, STAGING QUALIFIED, CUSTOMER PILOT QUALIFIED, PRODUCTION QUALIFIED and BLOCKED. Do not report a stronger status than the evidence supports.

For the complete operating procedure, use docs/codex-operating-specification.md.
