# Runbook 10 — Audit Export and Checkpoint Verification (`T22`)

## Procedure
1. Authenticate as `auditor`, `security_admin`, or `org_owner` and download `/v1/audit/exports?format=jsonl` (or `csv`) from `/evidence`.
2. Verify response contents contain zero suppressed PII columns (`email`, `phone`, `payment_reference`) or secrets.
3. Run `@handrail/evidence` `verifyEventChain()` across each `aggregate_id` sequence and verify `verifyCheckpoint(chain, checkpoint, checkpointSecret)` against externally stored checkpoint anchors.
4. **Honest scope disclosure**: locally controlled hash chains detect retroactive modification within archived records, but do not prevent privileged rewriting of an unanchored tail unless checkpoints are mirrored to independent append-only/WORM storage.
