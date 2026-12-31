# Handrail Data Classification, Custody & Retention Policy

**Effective baseline:** Shadow Pilot MVP (PR-G)  
**Scope:** Account A (Control Plane), Account B (Independent Evidence), and Customer Edge Gateway  
**Status:** Mandatory pre-ingestion contract for Gate G6 partner sign-off

---

## 1. Custody Boundaries

| Trust Domain | Data Permitted | Data Strictly Forbidden |
| :--- | :--- | :--- |
| **Customer Edge Gateway** | Target DB credentials (secret file/KMS), partner PostgreSQL CA cert, bounded read-only preview queries, durable local SQLite task journal, scoped Edge token | Other tenants' data, Control Plane DB credentials, Account B signing keys |
| **AWS Account A — Control Plane** | Tenant metadata, OIDC subject/role bindings, hashed agent/Edge tokens, redacted change proposals & previews, v2 audit events, `checkpoint_outbox` nonces/openings, `checkpoint_anchors`, alerts, incidents, billing ledger | Customer target DB passwords/DSNs, suppressed PII target columns, Account B KMS signing keys, S3 Object Lock archive write/delete credentials |
| **AWS Account B — Evidence Domain** | Opaque leaf commitments (`submissionId`, `leafHash`, `retentionDays`, `submittedAt`), RFC 9162 Merkle tree nodes, Signed Tree Heads, version-pinned S3 Object Lock archive payloads, Witness receipts, public signing keys | Raw tenant IDs, customer IDs, aggregate IDs, actor identities, proposal parameters, target rows, Control Plane DB credentials |

---

## 2. Formal Data Classification & Retention Matrix

| Data Asset | Classification | Encryption & Custody | Pilot Retention | Purge / Immutability Rule |
| :--- | :--- | :--- | :--- | :--- |
| **Customer Target DB Credentials** | Restricted Secret | Customer-side secret file / Kubernetes Secret / customer KMS only | Customer-managed rotation (recommended ≤ 90d) | Never leaves customer Edge; rejected by Control Plane API (`secret_ref` pointers only). |
| **Control Plane Runtime Secrets** (`COOKIE_SECRET`, `CSRF_SECRET`, `DATABASE_URL`, notification key, policy signing key) | Restricted Secret | AWS Secrets Manager + KMS envelope encryption; injected into ECS task memory only | Rotated per key-lifecycle runbook (≤ 90d) | Never committed to Git, logs, Terraform state outputs, or browser storage. |
| **Local Dev Passwords** (`local_dev_credentials`) | Confidential (Non-Prod Only) | Adaptive `bcryptjs` hash (cost 10+); disabled (`503`) in `NODE_ENV=production` | Dev/demo ephemeral only | Strictly unused in production; OIDC PKCE is the sole production human auth mechanism. |
| **Session Cookies & Revocation Denylist** (`revoked_sessions`) | Confidential | `HttpOnly`, `Secure`, `SameSite=Lax`, HMAC-signed; `jti` persisted in `revoked_sessions` on logout/switch | Session TTL ≤ 8h; `revoked_sessions` purged after `expires_at` + 24h | Automatic purge by `WorkersRuntime.runRetentionOnce()`. |
| **Scoped Agent & Edge Tokens** | Restricted Secret | Shown once at issuance; SHA-256 hashed at rest (`agent_clients`, `edge_credentials`) | Configurable 1–90d (pilot default: Edge 1–30d, Agent 30d) | Immediately invalid upon revocation (`revoked_at`) or expiry. |
| **Target Row Previews & Redacted Diffs** (`proposal_row_snapshots`) | Customer Confidential (Redacted) | RDS KMS encryption + `FORCE RLS`; allowlisted non-PII columns only (`email`/PII suppressed by action contract) | **90 days** (`shadow_pilot_v1.evidence_retention_days = 90`) | Exceeds 30-day shadow pilot observation window; configurable per org `retention_days`. |
| **Agent Prompts / Reasoning Text** (`change_proposals.reason`) | Customer Confidential | RDS KMS encryption + `FORCE RLS`; bounded length, validated schema | **90 days** (aligned with proposal lifecycle) | Minimize prompt storage; no arbitrary raw LLM transcripts persisted. |
| **Canonical Audit Events** (`audit_events` v2) | Tamper-Evident Evidence | RDS KMS encryption + `FORCE RLS`; append-only DB grants (`UPDATE`/`DELETE`/`TRUNCATE` revoked from `handrail_cp_runtime`) | **90 days** minimum (pilot); configurable 90–3650d | Never mutated in place; integrity checked continuously by `WorkersRuntime.runEvidenceVerifierOnce()`. |
| **Exported `EvidenceBundleV2`** | Customer Verifiable Evidence | Server-assembled JSON with SHA-256 manifest, v2 hash chain, Merkle inclusion proof, STH, Witness receipt | Customer-controlled after download | Excludes credentials, bearer tokens, and suppressed PII columns. |
| **Account B Immutable Archive** (S3 Object Lock) | WORM Assurance Artifact | Dedicated symmetric SSE-KMS key (distinct from Ed25519 signing key); Bucket Versioning + Object Lock **`COMPLIANCE`** mode; exact `VersionId` pinned | **≥ 90 days** (`MIN_CONTRACTUAL_RETENTION_DAYS = 90`, aligned with `shadow_pilot_v1`) | Cannot be deleted or shortened even by AWS root during `COMPLIANCE` window; CloudTrail logs all S3 object data events. |
| **RDS PostgreSQL Backups & PITR** | Infrastructure Backup | AWS RDS KMS encryption, automated daily snapshots + WAL archiving | **35 days** automated PITR (max RDS retention) | Tested via `scripts/pilot/backup-restore-rehearsal.sh` prior to partner ingestion; separate from WORM evidence archive. |
| **Application & Proxy Logs** | Internal Operational | CloudWatch Logs (KMS encrypted); Fastify redacts `authorization` & `cookie` headers | **30 days** hot operational retention | Zero bearer tokens, passwords, connection strings, or raw PII emitted to stdout/logs. |
| **Rate-Limit & Operational Buckets** | Ephemeral Operational | RDS PG16 (`rate_limit_buckets`, `worker_heartbeats`) | **1–24 hours** rolling window | Purged automatically by `WorkersRuntime.runRetentionOnce()`. |

---

## 3. Reconciliation of Pilot Retention Numbers

- **Contractual plan seed (`shadow_pilot_v1`):** `evidence_retention_days = 90` in both `db/migrations/009_durable_billing_and_seat_caps.sql` and `db/sqlite/007_durable_billing_and_seat_caps.sql`.
- **Account B WORM floor (`MIN_CONTRACTUAL_RETENTION_DAYS`):** `90` days in `@handrail/contracts` and `AwsS3ObjectLockCheckpointArchive`.
- **Pilot observation period:** `30` days. Every operational preview, audit chain, and WORM checkpoint archive outlives the pilot by `3×` (`90` days), eliminating the earlier `14`-day contradiction before partner data ingestion.

---

## 4. Redaction & Deletion Posture

- **Pre-ingestion redaction:** Action contracts (`packages/action-contracts`) explicitly allowlist readable target columns and mark sensitive columns (`email`, etc.) as suppressed/redacted before Edge returns preview snapshots to Account A.
- **Tenant suspension / closure:** Transitioning an organization to `closing` revokes active agents/Edges and cancels pending proposals while preserving immutable audit events and WORM S3 Object Lock archives until contractual retention expires.
- **Legal hold:** Organization profile flag (`organizations.legal_hold`) is stored and audited; automated S3 Object Lock `LegalHold` propagation and tenant-controlled BYOK crypto-shredding are scheduled for post-pilot P6 (commercial SaaS beta).
