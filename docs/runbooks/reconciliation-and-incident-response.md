# Runbook — Uncertain Execution Reconciliation, Evidence Tamper & Incident Response

**Scope:** Proposals in `RECONCILIATION_REQUIRED`, `evidence_chain_invalid`, and `witness_stale_or_fork` alerts

## 1. Handling `RECONCILIATION_REQUIRED` Proposals

Handrail **never blindly retries a target mutation** after a lost receipt or Edge restart.

1. Open **Operations -> Proposals & Executions** and filter for `RECONCILIATION_REQUIRED`.
2. Inspect the proposal's execution timeline:
   - Review the **Edge Receipt** (if received), **Independent Target Readback** result, and **Five Truths** panel.
   - In Shadow Pilot mode (Gate G7 disabled), confirm `target_writes_authorized = false` and `mode = shadow` — verify zero target mutation occurred.
3. Verify the customer target record state out-of-band (or via readback query on the customer's read-only database view).
4. As `reviewer`, `security_admin`, or `org_owner` (fresh MFA required), resolve the proposal via **Reconcile** (`POST /v1/change-proposals/:id/reconcile`) with an explicit verified outcome and mandatory audit reason.

## 2. Handling `evidence_chain_invalid` or `witness_stale_or_fork` (SEV-1 CRITICAL)

Treat ANY `evidence_chain_invalid` or `FORK_DETECTED` alert as a **SEV-1 Security Incident**:

1. **Freeze:** Immediately activate environment kill switches (`POST /v1/environments/:envId/kill-switch`) and declare a SEV-1 Incident (`POST /v1/incidents`).
2. **Preserve Forensic State:** Do NOT overwrite or delete rows. As `security_admin` or `org_owner`, download the explicit forensic bundle (`GET /v1/change-proposals/:id/evidence-bundle?forensic=true` or `GET /v1/audit/exports?forensic=true`) — standard exports fail closed (`409 STATE_CONFLICT`) by design.
3. **Compare Against Independent Trust Boundaries:**
   - Query Account B's immutable S3 Object Lock `COMPLIANCE` archive by pinned `VersionId`.
   - Query the Independent Witness (`GET /v1/witness/logs/:logId/latest`) and compare `treeSize` and `rootHash`.
   - Inspect CloudTrail S3 Object data events and RDS audit logs for unauthorized database or IAM activity.
4. **Offline Verification:** Run `npx @handrail/verify --bundle <bundle.json> --trust-store <out-of-band-trust-store.json>` to confirm exact divergence point (`brokenAt` sequence or Merkle inclusion mismatch).
5. **Key Compromise Response (if signing key exposure is suspected):** Immediately revoke/mark compromised the affected KMS key following ADR-015, issue a new Ed25519 key in Account B, update the pinned customer `EvidenceTrustStoreV1`, and notify the design partner within SLA.
