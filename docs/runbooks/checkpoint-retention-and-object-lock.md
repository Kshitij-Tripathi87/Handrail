# Runbook — S3 Object Lock COMPLIANCE Retention, Version Pinning & Immutability Guardrails (ADR-015, D2/D5)

**Applies to:** Account B S3 Object Lock Evidence Archive (`AwsS3ObjectLockCheckpointArchive`)  
**Irreversibility warning:** S3 Object Lock **COMPLIANCE** mode prevents ANY principal — **including the AWS Account B root user** — from deleting a protected object version or shortening its `RetainUntilDate` before expiry. Configuration errors cannot be undone by shortening retention.

---

## 1. Mandatory Bucket & Object Configuration

| Control | Required Production / Pilot Value | Verification Method |
| --- | --- | --- |
| Account ownership | AWS Account B (separate security account from Account A Control Plane) | IAM / AWS Organizations SCP audit |
| Bucket Versioning | `Status = Enabled` (permanent; cannot be suspended once Object Lock is active) | `GetBucketVersioning` at startup |
| Object Lock | `ObjectLockEnabled = Enabled` (set at bucket creation) | `GetObjectLockConfiguration` at startup |
| Object Lock Mode | `COMPLIANCE` (`GOVERNANCE` rejected in application code) | Version-pinned `GetObjectRetention(Bucket, Key, VersionId)` |
| Minimum retention (`shadow_pilot_v1`) | `>= 90 days` (covers 30-day pilot + 60-day review/export window) | Enforced in billing plan (`009_` / `007_`), outbox claim, and `AwsS3ObjectLockCheckpointArchive` |
| Encryption at rest | `ServerSideEncryption = aws:kms` using dedicated symmetric SSE-KMS key | Constructor enforces `sseKmsKeyId !== signingKeyId` |
| Object key format | Content-addressed unique key `checkpoints/<logId>/tree-<12-digit-size>-<root16>-<sha16>.json` | `buildContentAddressedArchiveObject()` |
| Readback integrity | Exact pinned `VersionId` `GetObject` SHA-256 byte check + `GetObjectRetention` check | Executed on every `archiveAndVerify()` and `verifyExistingRecord()` |

---

## 2. Why Version Pinning Is Mandatory (Delete Marker & Mutable-Pointer Defense)

In Amazon S3, Object Lock protects an individual `(Key, VersionId)` pair — it does **not** prevent a caller with `s3:PutObject` or `s3:DeleteObject` permissions from creating a newer object version or a delete marker under the same `Key`.

Therefore:
1. Account B's `checkpoint-service` IAM role has **zero** `s3:DeleteObject`, `s3:DeleteObjectVersion`, `s3:PutObjectLegalHold`, or `s3:BypassGovernanceRetention` permissions.
2. Handrail **never** reads or verifies an archive record via unversioned `GetObject(Bucket, Key)`.
3. Every `CheckpointArchiveRecordV1` persists the exact `versionId`, `sha256Checksum`, `objectLockMode: "COMPLIANCE"`, and `retainUntilDate`, and all subsequent verification reads pass `VersionId` explicitly.

---

## 3. Staging Deletion-Denial Qualification (D5 Prerequisite)

To prevent locking disposable test objects in a production 90-day bucket:
1. Provision a **separate dedicated staging test bucket** with Object Lock enabled and `minRetentionDays = 1` (strictly for automated D5 staging qualification — never used for customer pilot data).
2. Write a real checkpoint object in `COMPLIANCE` mode (`RetainUntilDate = now + 24h`), confirm pinned `GetObject(VersionId)` + `GetObjectRetention(VersionId)`, and assert that an explicit `DeleteObject(Bucket, Key, VersionId)` attempt fails with HTTP `403 AccessDenied`.
3. For cross-account Object Lock replication in D5, verify BOTH source and destination buckets have Object Lock enabled and the replication role holds `s3:GetObjectVersionForReplication`, `s3:ReplicateObject`, `s3:GetObjectRetention`, and `s3:PutObjectRetention`.

---

## 4. Retention Audit Before Enabling a Pilot Tenant

Before onboarding any design-partner tenant:
- Confirm `billing_plans.evidence_retention_days >= 90` for `shadow_pilot_v1` (or higher contractual term).
- Confirm `MIN_CONTRACTUAL_RETENTION_DAYS` matches the signed partner agreement before writing the first COMPLIANCE-locked object (retention may be extended later, never shortened).
- Confirm CloudTrail S3 Data Events (`PutObject`, `GetObject`, `DeleteObject`, `PutObjectRetention`) are enabled on the Account B archive bucket and shipped to immutable security logs.
