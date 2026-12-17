# Handrail MVP baseline and evidence plan

Baseline date: 16 December 2026. This document defines the MVP scope and its
acceptance gates. Code being present does not close a gate; passing, recorded
evidence does. The two-week sequence below is a work plan, not a completion claim
or a delivery commitment.

## Product baseline

Handrail is a single-table PostgreSQL `UPDATE` gateway. An agent proposes a
bounded change, humans approve the exact preview in Slack, and Handrail applies
only if the matching rows and their data still agree with that preview. Human
undo restores only the columns Handrail changed and refuses the entire undo if
any of those values have since changed. Unrelated later edits are preserved.

The reference agent is a separate client of the gateway. Today the repository
exposes `describe_tables`, `read_rows`, `propose_update`, and `get_proposal` over
MCP. No reference agent or live agent-to-MCP-to-Slack-to-database acceptance run
is recorded. The gateway implementation alone is not the completed demo.

The current architecture uses a separate sidecar database for encrypted
snapshots, approvals, execution intents, and audit events. Target commits and
sidecar receipts are not one atomic transaction. Recovery must reconcile the
target transaction outcome and hold uncertain outcomes for operator review.

This baseline governs the MVP where it differs from the broader
[source specification](specification-source.txt) or the separately supplied
v0.2 master plan. The [checkpoint](checkpoint.md) is historical evidence, and the
[README](../README.md) describes current behavior. This document does not imply
that planned changes below are already implemented.

## Decision log

| ID | Decision | Current implementation and next action |
| --- | --- | --- |
| D-01 | Keep one-table, bounded, typed equality `UPDATE` proposals as the MVP boundary. | Retain the current allowlists, stable single-column primary key, indexed predicates, and configured row limit (current hard maximum: 25). Existing equality terms can already be combined with AND. Broader predicates require customer evidence. |
| D-02 | Default to two distinct authorized approvers. Allow a configurable threshold with one independent human approver as the minimum. | Two is currently enforced in configuration, repository transitions, executor checks, and Slack copy. Configuration of the threshold is planned; changing only one layer is insufficient. Four-eyes means the requester cannot approve their own proposal, including in one-approver mode. |
| D-03 | Conflict if the matching set changes after preview, including newly matching phantom rows. | Keep the existing predicate-set revalidation. The explicit phantom-row integration test is now present and passing. A conflict requires a new preview and approvals. |
| D-04 | Support PostgreSQL 16 and 17; qualify older versions separately. | The qualification run `49975726555` passed both matrix jobs with zero skips, including the old-executor regression check. `doctor` and server preflight now require 16 or later and the function. PostgreSQL 13/15 remain unqualified. |
| D-05 | Add agent cancellation for proposals that have not begun execution. | `cancel_proposal` is implemented over MCP. It verifies agent ownership, allows only pre-execution states, is idempotent after cancellation, and uses a row lock plus conditional update to race safely against approval and execution. Cancellation cannot undo a committed write. |
| D-06 | Keep undo human-only and add an operator CLI fallback. | Slack undo exists; the CLI fallback is planned. It must retain actor identity, expiry, conflict checks, and audit evidence. No agent undo tool. |
| D-07 | Retain the separate sidecar architecture for this qualification cycle. | Preserve intent-before-target-commit and reconciliation. Do not describe the two databases as atomic. Unknown outcomes must stop automatic replay; durable operator-hold behavior needs evidence. |
| D-08 | Defer named fix templates, `INSERT`/`DELETE`, SQLite/MySQL, a reviewer web console, and graduated autonomy. | Post-MVP. A scope change needs a customer-call reference, a reason, a decision-log entry, and an acceptance test. Autonomy also needs weeks of approval evidence. |
| D-09 | Keep production writes disabled; qualify a staging pilot first. | Keep `writes_enabled: false` until an explicitly authorized staging exercise, with the database kill switch also controlling execution. Customer data requires the KMS and rotation gates. |

## Evidence status on 17 December

- Local suite: **24 passed, 16 skipped** because disposable database DSNs were
  absent. The skips include the database-backed property and regression tests.
  This is unit coverage, not database qualification.
- `HANDRAIL_REQUIRE_INTEGRATION=1` converts missing DSNs into fixture errors.
  CI also checks the test report for zero skips and runs the old-executor
  negative control before restoring the fix and running the full suite. The
  workflow retains the reports for PostgreSQL 16 and 17. The qualified runs
  are linked below.
- The index fix is committed as `17903ae` on `fix/index-usable-predicates`;
  `9503445` added the first required-integration CI workflow. Branch merge is
  still pending review and merge authorization; G0 is evidenced below.
- G0 is evidenced by [workflow run 49975726555](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/49975726555)
  on commit `15f9e52`: the [PostgreSQL 16 job](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/49975726555/job/154044559546)
  and [PostgreSQL 17 job](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/49975726555/job/154044559245)
  both passed the full suite with the required integration DSNs, zero skipped
  tests, and a successful old-executor negative control. The retained artifacts
  contain the JUnit and regression reports. This closes the database-version and
  index-regression gates for the candidate commit.
- G1 database evidence is recorded by [workflow run 50028957611](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/50028957611)
  on commit `0aa76ad`: the [PostgreSQL 16 job](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/50028957611/job/154221409152)
  and [PostgreSQL 17 job](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/50028957611/job/154221409330)
  passed the 40-test suite with zero skipped tests. The run also passed the
  old-executor index negative control, the 200-case database-backed apply/Undo
  property test, and the source-restoring R-07 mutation runner. The retained
  artifacts include JUnit, regression, and mutation reports.
- Live Slack, HTTP MCP end to end, real crash recovery, KMS wrapping/rotation,
  customer discovery, and a design-partner agreement remain unverified.

For each gate, retain the commit SHA, server/runtime versions, command, exit
status, test counts (including skips), and artifact or CI-run link. Live demo
evidence should include scenario IDs, proposal IDs, sanitized state/audit
results, and expected versus actual outcomes. Exclude credentials, private
customer data, and secret-bearing configuration.

## Requirements-to-evidence table

IDs below are local to this baseline; they do not claim equivalence with IDs in
other planning documents. Existing test names are linked to their files. Planned
scenario names identify acceptance work, not files that already exist.

| ID | Requirement / gate | Existing evidence | Acceptance evidence still required |
| --- | --- | --- | --- |
| R-01 / G0 | Supported database qualification with zero skips. | [CI workflow](../.github/workflows/tests.yml); required-DSN fixture in [integration tests](../tests/integration/test_engine.py); [qualification run 49975726555](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/49975726555). | **Passed for PostgreSQL 16 and 17** on `15f9e52`; [16 job](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/49975726555/job/154044559546) and [17 job](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/49975726555/job/154044559245) reported success and the zero-skip step passed. |
| R-02 / G0 | Equality predicates can use the configured index. | `test_predicate_uses_the_index_not_a_sequential_scan` in [integration tests](../tests/integration/test_engine.py), including a NULL predicate case. | **Passed on PostgreSQL 16 and 17** with the fixed executor. The CI negative-control step restored `b1090bd`, observed the expected assertion containing `Seq Scan`, and restored the fixed executor before the full suite. |
| R-03 / G1 | Bounded updates cannot bypass identifiers, policy, row limits, or primary-key protection. | `test_proposal_rejects_unqualified_and_injected_identifiers`, `test_policy_fails_closed_and_applies_blast_radius_and_catalog_rules` in [core tests](../tests/unit/test_core.py); `test_primary_key_cannot_be_mutated_even_if_allowlisted` in [integration tests](../tests/integration/test_engine.py). | Retain passing unit and database runs; exercise rejection through the demo client as well. |
| R-04 / G1 | Preview does not mutate data; approved apply uses the previewed state. | `test_preview_apply_and_undo_are_database_backed`, `test_apply_conflicts_if_any_row_changes_during_approval`, `test_apply_conflicts_when_a_non_predicate_column_changes`, and `test_apply_conflicts_when_a_new_row_matches_after_preview` in [integration tests](../tests/integration/test_engine.py). | **Database evidence passed on PostgreSQL 16 and 17** in [workflow run 50028957611](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/50028957611). The live `DEMO-STALE` scenario remains required. |
| R-05 / G1 | Apply followed by undo restores the original database values when no relevant later edit occurs. | `test_apply_then_undo_restores_stored_values` in [property tests](../tests/integration/test_property_roundtrip.py) completes exactly 200 generated database-backed apply/Undo cases. Its strategies include enum, integer, bigint, boolean, numeric, timestamptz, UUID, text, NULLs, and multiple rows; per-type sampling counts and a replay seed are not retained. It compares persisted PostgreSQL values before preview, after apply, and after Undo. | **Passed on PostgreSQL 16 and 17** in [workflow run 50028957611](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/50028957611); the final property guard requires all 200 cases to reach apply and Undo. |
| R-06 / G1 | Undo is conditional and all-or-nothing while preserving unrelated edits. | `test_undo_conflict_is_all_or_nothing` and `test_undo_preserves_unrelated_edit` in [integration tests](../tests/integration/test_engine.py). | Include these invariants in generated cases and `DEMO-UNDO-CONFLICT`; a conflict changes no row. |
| R-07 / G1 | Tests detect deliberate removal of safety checks. | [Mutation runner](../scripts/mutation_check.py) runs the clean integration suite before and after the two controls and restores `handrail/pg/executor.py` after each mutation in `finally`. `MUT-STALE` removes apply's pre-state comparison and targets `test_apply_conflicts_when_a_non_predicate_column_changes`; `MUT-UNDO` removes Undo's post-state comparison and targets `test_undo_rejects_an_unexpected_restored_image`. | **Passed on PostgreSQL 16 and 17** in [workflow run 50028957611](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/50028957611). Both mutants were caught by their named assertions without setup errors, and the clean suite passed after restoration. R-02 remains a separate index mutation control. |
| R-08 / G2 | Intent precedes target commit; recovery resolves known outcomes without a second apply. | `test_reconciler_marks_aborted_target_transaction` in [integration tests](../tests/integration/test_engine.py) covers one aborted apply. | Add committed and aborted apply/undo recovery, duplicate recovery, connection loss, worker death, and sidecar outage at every checkpoint described below. Run **50 complete fault-matrix iterations** without a wrong receipt, double apply, or lost committed result. |
| R-09 / G2 | Unknown transaction outcomes require operator investigation and cannot replay automatically. | `UnknownTransactionOutcome` and reconciliation in [reconcile.py](../handrail/pg/reconcile.py); no dedicated persisted hold state is established by this test inventory. | Force unavailable transaction status; after restart prove the journal retains the unresolved intent, automatic execution is blocked, and an operator can identify the hold and follow its runbook. Define and test any durable state needed. |
| R-10 / G2 | Audit verification detects stored tampering. | `handrail verify-audit` is implemented in [CLI](../handrail/cli.py); no tamper test. | `AUDIT-TAMPER`: change one byte of a stored event/hash and require a nonzero CLI exit identifying failure; an untouched chain verifies. This is tamper evidence, not protection from a database owner rewriting a chain. |
| R-11 / G2 | Kill switch prevents subsequent writes. | CLI and executor write-gate implementation; no dedicated switch timing test. | `SWITCH-BLOCK`: after `kill-switch on` returns, the next write attempt is blocked and target rows are unchanged. Record concurrent/in-flight behavior and the journal result. |
| R-12 / G3 | An agent can read, propose, and poll over real MCP without database credentials or approval privileges. | `test_mcp_exposes_only_proposal_and_read_tools` and `test_http_agent_token_binds_configured_principal` in [security tests](../tests/unit/test_security_surface.py). | Build the reference client and run `DEMO-GOLDEN` over HTTP MCP with real Slack and disposable databases. Unit mocks or direct backend calls do not close this gate. |
| R-13 / G3 | A digest-bound preview receives the configured number of approvals (default two); every approver is authorized and distinct, and the requester cannot approve. | Repository/executor checks and `test_slack_action_token_binds_proposal_and_digest` in [security tests](../tests/unit/test_security_surface.py). | The golden path explicitly uses the default of two. Live `SLACK-FORGED`, `SLACK-REPLAY`, `SLACK-DOUBLE`, `SLACK-NONAPPROVER`, `DEMO-SELF`, and `SLACK-EXPIRED` scenarios record expected response text and unchanged target data. Once configurable, test thresholds of one and two at every enforcement layer. |
| R-14 / G3 | Expiry and conflict paths are visible and safe end to end. | `test_expired_proposal_cannot_apply` in [integration tests](../tests/integration/test_engine.py). | Live `DEMO-EXPIRED`, `DEMO-STALE`, `DEMO-UNDO-CONFLICT`, and `DEMO-KILL` produce the expected outcome and audit trail. |
| R-15 | Customer snapshots use KMS key wrapping and remain readable across rotation. | `test_snapshot_encryption_authenticates_proposal_context` and `test_sidecar_typed_snapshot_values_restore_without_precision_loss` in [security tests](../tests/unit/test_security_surface.py) cover local encryption/serialization only. | Implement KMS envelope wrapping, record key identifiers, rotate wrapping keys, write new snapshots, and read old snapshots in a recorded rotation drill. Complete before customer data. |
| R-16 | `doctor` rejects known role/grant misconfigurations. | Role audit and [doctor implementation](../handrail/cli.py); no seeded database qualification. | `DOCTOR-EXTRA-WRITE`, `DOCTOR-MISSING-GRANT`, and `DOCTOR-WRONG-ROLE` each fail with a specific diagnostic; the correct restricted setup passes. |
| R-17 | Cancellation cannot race execution or affect another agent's proposal. | `cancel_agent_proposal` in [repository](../handrail/store/repository.py), the `cancel_proposal` MCP tool in [server](../handrail/mcp/server.py), unit ownership/idempotency tests, and the PostgreSQL integration race test in [engine tests](../tests/integration/test_engine.py). | **Implementation and tests are present.** Qualify the cancellation path in the live reference-agent run and record approval-versus-cancellation outcomes. |
| R-18 | A human operator can request the same conflict-safe undo through CLI. | Missing CLI fallback. | Add authorized actor, expiry, audit, success, and conflict tests; no MCP undo exposure. |
| R-19 | A staging pilot can be installed and operated with accurate claims. | [README](../README.md), [permissions guide](database-permissions.md), and [Slack setup](slack-app-setup.md) are starting points. | Pilot install guide; conflict, unknown-outcome, kill-switch, restore, and key-rotation runbooks; claims-policy checklist linked to evidence. |
| R-20 / P0 | Customer need and a staging partner are demonstrated. | No discovery results or pilot agreement recorded in the repository. | Record **15 conversations**, explain why Bytebase/an admin panel/a script is inadequate, and obtain one design partner's staging agreement. Track the fraction of real fixes supported by current typed equality updates. |

## Execution order and acceptance

Start G0, G1, and G2 first, with P0 conversations running in parallel. Slack
workspace and KMS access can be arranged while engine evidence is collected;
their absence does not justify marking a gate passed.

### Week 1: prove the engine

1. Push the feature branch and obtain passing PostgreSQL 16 and 17 jobs with zero
   skips. Run the old-executor negative control described below. **Completed for
   `15f9e52` in workflow run `49975726555`.** Merge only when both the normal
   suite and negative control have retained evidence. A commit protects work; it
   does not claim verification.
2. Add the database-backed 200-case property test and the two R-07 mutation
   checks. **Completed on `0aa76ad` in workflow run `50028957611`** for
   PostgreSQL 16 and 17: all 200 generated cases reached apply and Undo, both
   named mutants failed on the intended safety assertion, and the executor
   source was restored before the final clean run.
3. Build fault injection around apply and undo: before intent, after durable
   intent but before target mutation, after mutation but before commit, during
   target commit/connection loss, after commit but before sidecar receipt, and
   after receipt but before notification. At each applicable boundary, exercise
   process death, target-connection loss, and sidecar unavailability. Include
   committed, aborted, and unavailable-status reconciliation outcomes. A complete
   iteration covers the documented matrix; require 50 consecutive iterations.
   Compare target values with intent/receipt/audit state after restart and prove
   unresolved outcomes stay held rather than replayed.
4. Add the audit-byte tamper and kill-switch acceptance tests. Retain a passing
   clean audit verification as the tamper test's control.

### Week 2: prove the complete flow

1. Build a small deterministic reference client that reads a seeded stuck
   subscription, proposes a typed fix through MCP, and polls for the terminal
   outcome with a bounded timeout. Separate operator setup/inspection from the
   agent client; only humans supply Slack approvals and request undo.
2. Run the demo scenarios below against a real test Slack workspace and real
   disposable databases. Record the database result as well as the MCP response.
3. Qualify forged tokens/digests, replayed delivery, double clicks, non-approvers,
   self-approval, and expiry. Capture the expected refusal text and prove there
   is no extra approval or write. A safe duplicate may be idempotently ignored;
   the expected response must match that contract.
4. Implement KMS wrapping and run the old-snapshot rotation drill. Add seeded
   `doctor` misconfiguration tests and complete the operator/pilot kit.

| Demo ID | Scenario | Required outcome |
| --- | --- | --- |
| DEMO-GOLDEN | Read a stuck subscription, propose, collect two independent Slack approvals, poll applied, request human undo. | Preview matches the selected row; approved update commits once; undo restores changed columns; receipt and audit agree. |
| DEMO-STALE | Customer edits a previewed row while approvals are pending. | Conflict, no gateway mutation; a fresh proposal is needed. |
| DEMO-SELF | Requester clicks approval. | Self-approval refused; no approval count increase and no write. |
| DEMO-EXPIRED | Approve/apply an expired proposal. | Expired/refused outcome; no write. |
| DEMO-UNDO-CONFLICT | Edit a column Handrail changed after apply, then request undo. | Whole undo refused; all rows retain their later values. |
| DEMO-KILL | Close the write gate before an approved proposal executes. | The attempt is blocked and target rows are unchanged. |

## G0 commands and negative control

Use disposable databases. Both DSNs are needed; a passing run with integration
skips does not qualify. The local equivalent of the CI suite in PowerShell is:

```powershell
$env:HANDRAIL_TEST_TARGET_DSN = "postgresql://postgres:dev@localhost:55432/hr_target"
$env:HANDRAIL_TEST_STORE_DSN = "postgresql://postgres:dev@localhost:55432/hr_store"
$env:HANDRAIL_REQUIRE_INTEGRATION = "1"
uv run pytest -q -rs
```

At this baseline there are 34 tests, so the expected result is **34 passed,
0 skipped**. Test counts will grow; zero skips remains the acceptance rule.
Record the database version and commit for each run.

Run the negative control only after committing the fix and with a clean executor
file. The `try/finally` restores the fixed source even if pytest fails:

```powershell
$oldExecutor = git show b1090bd:handrail/pg/executor.py
if ($LASTEXITCODE -ne 0) { throw "Could not read the baseline executor" }
$negativeExit = $null
try {
    $oldExecutor | Set-Content -Encoding utf8 handrail/pg/executor.py
    uv run pytest tests/integration -q -k index
    $negativeExit = $LASTEXITCODE
} finally {
    git restore --source=HEAD -- handrail/pg/executor.py
    if ($LASTEXITCODE -ne 0) { throw "Could not restore the fixed executor" }
}
if ($negativeExit -ne 1) { throw "Expected one failing index regression test" }
# Retain the output and confirm its assertion shows Seq Scan, not a setup error.
uv run pytest -q -rs
if ($LASTEXITCODE -ne 0) { throw "Restored suite did not pass" }
```

Before merge, inspect the negative run's assertion and plan. Exit code 1 alone
does not prove the index regression was detected. A missing DSN, import failure,
or unrelated SQL error is not the expected negative control.

## One-command verification and scope control

`make verify` is the planned acceptance entry point; it does **not exist yet**.
Implement its portable underlying runner as `uv run python scripts/verify.py`
so the same contract can run on PowerShell without Make. It must run unit and
database checks, property cases, mutation controls, the fault matrix, audit and
kill-switch checks, and require a current recorded live-demo/rotation/doctor
result for the candidate release. Missing DSNs or missing required evidence must
fail verification. A faster development subset can be separate and must report
which release gates it omits. Human Slack approvals cannot be simulated to make
the full acceptance gate green.

Customer discovery runs in parallel: record the actual fixes, current workaround,
reason to change, and equality-predicate fit. If fewer than one third of real
fixes fit current typed equality updates, evaluate wider predicates before the
pilot. Document which extra predicate capability is needed; multiple equality
terms joined with AND are already supported. No additional features enter the
MVP on a guess.

The MVP is done only when every MVP requirement R-01 through R-20 has its stated
acceptance evidence. This includes PostgreSQL 16/17 CI with zero skips; the
two-approval golden path and five failure paths live; the 200-case property
suite, deliberate mutations, and 50-iteration fault matrix; audit, switch,
roles, KMS, and rotation evidence; configurable approval thresholds; race-safe
proposal cancellation; the operator undo fallback; and a design partner's
staging agreement. Passing local unit tests alone does not authorize production
writes.
