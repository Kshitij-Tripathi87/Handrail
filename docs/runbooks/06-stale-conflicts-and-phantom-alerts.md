# Runbook 06 — Stale Conflicts and Phantom Alerts (`T12`/`T13`)

## Trigger
Proposal transitions to `STALE` or `ROW_LIMIT_EXCEEDED` at apply time, indicating another actor or job modified/inserted target rows after `PREVIEW`.

## Procedure
1. Verify `handrail_execution_receipt` contains ZERO rows for the `STALE` `proposal_id`.
2. Inspect the redacted event history (`GET /v1/change-proposals/:id/events`) to confirm the operation aborted safely without partial mutation.
3. `STALE` is terminal: instruct the submitting agent/operator to create a fresh proposal so a new preview diff and fresh reviewer sign-off reflect current DB state.
