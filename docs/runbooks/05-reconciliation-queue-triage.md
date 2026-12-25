# Runbook 05 — Reconciliation Queue Triage (`T19`)

## Trigger
Proposal remains in `APPLYING` (or `UNDO_PENDING`) with `reconciliation_required: true` and `handrail_reconciliation_required_total` increments.

## Procedure
1. **Never blindly replay the write.** Check automatic Edge `RECONCILE` attempts first (Edge calls `readReceipt` on the customer target DB).
2. If the Edge host crashed or receipt table was inaccessible, have an authorized DB owner query `handrail_execution_receipt` for `proposal_id` and `request_digest` on the target DB.
3. Once verified on target DB, resolve in Review Console (`/actions`) or via `POST /v1/change-proposals/:id/reconcile` (`security_admin` / `org_owner`) with `resolution: "APPLIED"` (if receipt exists) or `"FAILED"` (if absent) and written `attestation`.
