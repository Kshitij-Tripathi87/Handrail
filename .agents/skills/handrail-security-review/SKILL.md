---
name: handrail-security-review
description: Perform a read-only security and trust-boundary review of Handrail code, changes or pull requests. Use for MCP auth, approvals, PostgreSQL execution, Undo, encryption, recovery, CLI identity and deployment controls.
---

# Handrail security review

1. Read AGENTS.md, docs/mvp-baseline.md and docs/codex-operating-specification.md.
2. Keep the review read-only. Do not fix files while reviewing.
3. Identify the exact changed files, data flows, actors, trust boundaries and state transitions.
4. Treat all agent input, database text, Slack callbacks, connector payloads and persisted state as untrusted until validated.
5. Trace authorization to the server-side enforcement and persistence transition. UI/prompt checks do not count as security controls.
6. Check agent principal binding, token handling, table/column allowlists, requester identity, approver authorization, independent approvers, digest binding, expiry, replay and duplicate delivery.
7. Check that agents cannot access target DB credentials, approval, commit, raw SQL or Undo tools.
8. For SQL paths, inspect identifier handling, parameterization, row bounds, primary-key protection, index predicates, locking, isolation, phantom membership, triggers and foreign-key effects.
9. For apply/Undo, inspect race conditions, all-or-nothing semantics, idempotency and later-edit preservation.
10. For recovery, inspect intent ordering, transaction-status reconciliation, worker death, connection loss, sidecar outage, outbox retries and unknown outcomes. Unknown outcomes must never auto-replay.
11. Inspect KMS/encryption context, key IDs, rotation, failure behavior, secret/log leakage and database role privilege separation.
12. Check kill-switch behavior and audit-chain limitations. Do not call a hash chain immutable against a privileged DB owner.
13. Return only actionable findings with severity, file/symbol/line, concrete exploit/failure sequence, impact, required fix and regression test.
14. Separate verified findings from hypotheses. If no finding is found, list important areas that were not tested.

Never claim security approval from a prompt review alone. High-risk changes require executable tests and a separate human review.
