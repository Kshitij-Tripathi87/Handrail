# Runbook 07 — Conditional Undo and Blocked Recovery (`T17`/`T18`)

## Trigger
Operator invokes conditional undo on an `APPLIED` change, resulting in `UNDONE` or `UNDO_BLOCKED`.

## Procedure
1. **If `UNDONE`**: Verify compensation receipt exists (`kind = 'undo'`) and customer target columns were restored cleanly while columns outside `writable_columns` remain untouched.
2. **If `UNDO_BLOCKED`**: Do **not** force overwrite. An external operator or system edited the changed column(s) after `APPLIED`. Handrail aborted undo with zero writes to prevent data loss.
3. Coordinate with the application owner to inspect current target row state and submit a fresh forward-correction proposal if needed.
4. Past `undo_expires_at` (`410 PROPOSAL_EXPIRED`), preimages are purged and correction must go through a new proposal.
