# Runbook — Checkpoint Service Observability, Degraded Modes & Incident Response (ADR-015, D2)

**Scope:** Account A (`@handrail/workers` `CheckpointOutboxPublisher`) and Account B (`@handrail/checkpoint-service`, SQS FIFO, KMS Ed25519, S3 Object Lock, Witness)  
**Safety boundary:** Partner environments remain shadow-only. Gate G7 remains disabled. A checkpoint outage NEVER authorizes target mutations or blind execution retries.

---

## 1. Golden Signals & Prometheus Metrics

| Metric / Endpoint | Plane | Alert Condition | Meaning |
| --- | --- | --- | --- |
| `GET /healthz` (`status`) | Account B | `status == "degraded"` for > 5 min | Incomplete batches (`SIGN_FAILED`, `ARCHIVE_FAILED`, `WITNESS_PENDING`) or `FORK_DETECTED` |
| `GET /healthz` (`forkDetectedBatches`) | Account B | `> 0` (CRITICAL P0 page) | Witness detected tree rollback, split-view fork, or consistency failure |
| `GET /healthz` (`witnessPendingBatches`) | Account B | `> 0` for > 10 min | S3 archive succeeded, witness unavailable; evidence is **archived-only, NOT anchored** |
| `handrail_checkpoint_outbox_dispatch_failed_total` | Account A | Sustained increase > 5 min | Account A -> Account B SQS FIFO cross-account delivery failing |
| `handrail_checkpoint_sign_failed_total` | Account B | `> 0` | AWS KMS `ED25519_SHA_512` (`MessageType: RAW`) signing failure or key policy mismatch |
| `handrail_checkpoint_archive_failed_total` | Account B | `> 0` | S3 Object Lock `COMPLIANCE` put or version-pinned readback verification failure |
| `handrail_checkpoint_witness_pending_total` | Account B | Sustained increase | Witness outage or latency; batch stays `WITNESS_PENDING` / `DEGRADED_UNWITNESSED` |
| `handrail_checkpoint_fork_detected_total` | Account B | `> 0` (CRITICAL P0 page) | Equivocation / rollback / consistency failure — halt promotions and trigger forensic investigation |
| `handrail_checkpoint_anchored_total` | Account A & B | Drops to 0 while proposals flow | End-to-end anchoring pipeline stalled |

---

## 2. Failure Stage Triage & Recovery Procedures

### A. Outbox Backlog Growing in Account A (`checkpoint_outbox.status = 'PENDING'`)
1. Confirm Account A workers are running and acquiring leader lock `"handrail:worker:checkpoint_publisher"`.
2. Inspect `last_error` in `checkpoint_outbox` (under tenant context — never export `commitment_nonce` to logs).
3. Verify cross-account IAM `sqs:SendMessage` policy to Account B's `.fifo` queue and VPC endpoint health.
4. Once connectivity returns, `CheckpointOutboxPublisher` re-claims pending rows using the exact same `headOutboxId` (`submissionId`) and `leafHash`; Account B deduplicates idempotently.

### B. KMS Signing Failures (`state = 'SIGN_FAILED'`)
1. Verify Account B KMS key state (`Enabled`), `KeySpec = ECC_NIST_EDWARDS25519`, `KeyUsage = SIGN_VERIFY`, and IAM `kms:Sign` / `kms:DescribeKey` / `kms:GetPublicKey` grants.
2. Confirm statement bytes remain `<= 4096` bytes (`ED25519_SHA_512` `MessageType: RAW`).
3. Run `resumeIncompleteBatches()` (or wait for worker tick). Recovery signs the **already-persisted** tree head without modifying `treeSize` or appending duplicate leaves.

### C. S3 Object Lock Failures or Lost PUT Responses (`state = 'ARCHIVE_FAILED'`)
1. Inspect `failure_reason` on `checkpoint_batches`.
2. Check whether S3 bucket versioning (`Enabled`), Object Lock (`Enabled`), and dedicated symmetric SSE-KMS key permissions are intact.
3. **Never** relax `ObjectLockMode` from `COMPLIANCE` to `GOVERNANCE` or shorten `RetainUntilDate`.
4. Retry via `resumeIncompleteBatches()`: `findExistingVerifiedArchive()` recovers any already-persisted content-addressed object version by pinned `VersionId` without creating conflicting objects or re-signing a conflicting STH.

### D. Witness Outage (`state = 'WITNESS_PENDING'`, Account A `DEGRADED_UNWITNESSED`)
1. Confirm the console and API disclose evidence honestly as **archived / witness pending — NOT fully anchored**.
2. Restore the Witness service / network path. Verify Witness durable storage (`witness_observed_heads`) was **not** restored to a stale snapshot (a stale witness snapshot will safely reject growth or require explicit consistency audit rather than silently accepting a rollback).
3. Run `resumeIncompleteBatches()` in ascending `treeSize` order; batches transition `WITNESS_PENDING -> WITNESSED -> ANCHORED` and reconcile back to Account A (`ACKNOWLEDGED`).

### E. Equivocation, Rollback, or Consistency Failure (`state = 'FORK_DETECTED'` — SEV-1 Security Incident)
1. **Do NOT delete or reset Account B `checkpoint_log_head`, S3 archive versions, or Witness state.**
2. Quarantine Account B writers immediately and preserve CloudTrail data events for Account B KMS and S3.
3. Compare Witness's last signed `WitnessReceiptV1` against S3 version-pinned archive records (`GetObject` by explicit `VersionId`) and Account B `checkpoint_batches`.
4. Engage Security Owner for key-compromise assessment per `checkpoint-key-lifecycle-and-rotation.md`.
