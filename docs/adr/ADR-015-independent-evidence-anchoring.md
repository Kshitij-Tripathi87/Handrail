# ADR-015 — Independent Evidence Anchoring and Verifiable Checkpoints

**Status:** Accepted — D1 + D2 + D3 + D4 Local Baseline in `DPRC-1` (production qualification requires D5 real two-account AWS staging verification and full remote CI)  
**Date:** 2026-12-29  
**Decision owners:** Handrail architecture owner, Control Plane owner, Security owner  
**Applies to:** Audit event hashing (`handrail.audit-event.v2`), signing-key lifecycle, independent checkpoint anchoring (`handrail.checkpoint-leaf.v1`, `handrail.signed-tree-head.v1`, `handrail.checkpoint-archive.v1`, `handrail.witness-receipt.v1`), portable evidence exports (`handrail.evidence-bundle.v2`), and offline verification (`@handrail/verify`)  
**Companion ADR:** ADR-014 (Target Outcome Reconciliation) remains a separate, unratified draft and is not merged into this decision.  
**Safety boundary:** Partner environments remain shadow-only. Gate G7 remains disabled. Release status remains `NOT_QUALIFIED`.

---

## 1. Context

Handrail's core promise is that an AI agent should not be trusted merely because it claims an action completed: operators and auditors must be able to verify who authorized an operation, what was executed, what the target system confirmed, and whether the recorded evidence remained intact after export.

Inspection of the pre-ADR-015 evidence implementation identified concrete integrity gaps:

1. **Unbound event metadata (v1 digest gap):** `hashAuditEvent` hashed only `{ seq, eventType, payload, prevDigest, createdAt }`. It omitted `tenant_id`, `aggregate_id`, `id` (event ID), `actor_id`, `actor_role`, and protocol version. A privileged database operator could alter attribution or tenant/aggregate identity metadata without invalidating the v1 digest.
2. **Symmetric HMAC checkpoint verification contract:** `createCheckpoint` / `verifyCheckpoint` signed `${lastSeq}:${lastEventDigest}` with a shared HMAC secret (`--hmac-secret-file`). Distributing a shared secret to customers or third-party auditors grants forgery capability and is unsuitable for multi-tenant SaaS verification.
3. **Unanchored exports:** The portable browser evidence bundle verified post-export integrity via a SHA-256 manifest, while honestly reporting `checkpointStatus: "not_provided"`. It could not detect pre-export privileged database history rewrites or tail truncation.
4. **Incomplete signing-key lifecycle:** `signing_keys` lacked key purpose separation (`approval`, `policy`, `evidence_checkpoint`), `revoked` status, `not_before`, and `compromised_at` cutoff metadata.
5. **Canonicalization & export verification drift:** Timestamps needed strict UTC millisecond normalization before hashing, the hash formula was duplicated across four packages without shared golden vectors, and `exportAudit` recomputed chain hashes via `buildEventChain` rather than verifying stored event digests.

---

## 2. Decision

### 2.1 Versioned Audit Event Hashing (`handrail.audit-event.v2`)

Never silently mutate the v1 digest formula. Introduce an explicit `hash_version` column (`'v1' | 'v2'`) on `audit_events` (default `'v1'` for existing pre-migration rows; `'v2'` for all newly appended rows once the migration is applied).

For `hash_version = 'v2'`, the canonical digest is lowercase hex `SHA-256(UTF-8(canonicalizeJson(eventObject)))` over:

```json
{
  "protocol": "handrail.audit-event.v2",
  "tenantId": "<exact tenant_id>",
  "aggregateId": "<exact aggregate_id>",
  "eventId": "<exact event id>",
  "sequence": 1,
  "eventType": "proposal.created",
  "actorId": "<exact actor_id>",
  "actorRole": "<exact actor_role>",
  "payload": {},
  "previousDigest": null,
  "occurredAt": "2026-12-28T16:00:00.000Z"
}
```

Required invariants:
- **Canonicalization contract (Handrail deterministic JSON vs RFC 8785):** Object keys are sorted recursively by UTF-16 code units (`Array.prototype.sort()`), strings and numbers use ES2015+ `JSON.stringify` formatting, `undefined` object properties are omitted, and non-JSON-canonical values (`NaN`, `±Infinity`, `-0`, `bigint`, functions, symbols, and `undefined` array entries) are rejected before persistence and hashing. Handrail documents these exact semantics directly and does not claim formal RFC 8785 certification unless an independent RFC 8785 conformance suite is qualified.
- **Actor attribution:** `actorId` records the principal identifier and `actorRole` records the principal class/role (`agent`, `edge_gateway`, `reviewer`, `policy_admin`, `security_admin`, `org_owner`, `auditor`, `system`). Both are cryptographically bound into every v2 digest.
- `occurredAt` is normalized to exact UTC RFC 3339 millisecond precision (`YYYY-MM-DDTHH:mm:ss.sssZ`) before both hashing and persistence.
- `sequence === 1` requires `previousDigest === null`; `sequence > 1` requires non-empty `previousDigest` equal to the previous event's digest.
- Within any aggregate chain, protocol upgrades are strictly monotonic: `v1` events may be followed by `v2` events, while a `v2 → v1` downgrade is blocked at both database insert time (PG16 & SQLite `BEFORE INSERT` triggers) and verification time.
- Export integrity fail-closed rule: `GET /v1/audit/exports` verifies persisted event digests (never silently recomputing valid hashes from corrupted rows). A corrupt chain returns HTTP `409` unless `?forensic=true` is requested, which returns an explicit in-body `INVALID_FORENSIC_ONLY` JSON envelope.
- Shared golden test vectors (`packages/verify/fixtures/audit-event-v2-vectors.json`) — including Unicode/surrogate pairs, escaped strings, primitives, numeric forms, empty containers, and timestamp boundaries — pin identical byte-exact outputs across `@handrail/proposal-domain`, `@handrail/evidence`, `@handrail/verify`, and `apps/web`.

### 2.2 Asymmetric Key Lifecycle & Purpose Separation (NIST SP 800-57r5 / r6 draft)

Extend `signing_keys` with:
- `purpose IN ('approval', 'policy', 'evidence_checkpoint')` — signing keys are strictly purpose-bound; an `evidence_checkpoint` key cannot verify approvals, and an `approval` key cannot sign checkpoints.
- `status IN ('active', 'grace', 'retired', 'revoked')`.
- `not_before`, `not_after`, `revoked_at`, `compromised_at`, `revocation_reason`.
- Evidence checkpoint signing uses dedicated AWS KMS **`ECC_NIST_EDWARDS25519`** (`SIGN_VERIFY`, `ED25519_SHA_512`, `MessageType: RAW`) in the dedicated security account (`ap-south-1` candidate). Because AWS KMS asymmetric keys require manual rotation, historical public keys and validity windows are retained permanently for offline verification.
- Revoked keys fail closed by default. Signatures with timestamps at or after `compromised_at` are classified `KEY_UNTRUSTED`; signatures strictly predating `compromised_at` require explicit opt-in historical evaluation and surface a distinct warning.

### 2.3 Four-Zone Trust Architecture & Independent Anchoring (D2–D5 Frozen Contracts)

```mermaid
flowchart LR
    subgraph APP["AWS Account A — Application / Control Plane"]
        CP["Control Plane API\n(audit_events + evidence_heads\n+ checkpoint_outbox + checkpoint_anchors)"]
        W["Outbox Relay Worker\n(batch & coalesce by aggregate;\nno KMS sign key, no S3 admin)"]
        WEB["Console Web App\n(5-truths status + D3 bundle export)"]
    end

    subgraph SEC["AWS Account B — Evidence Security Domain"]
        Q["Durable Ingestion Queue\n(SQS FIFO interface + DB dedupe)"]
        SVC["Independent Checkpoint Service\n(apps/checkpoint-service;\nseparate durable DB; opaque leaves only)"]
        KMS["AWS KMS ECC_NIST_EDWARDS25519\n(SIGN_VERIFY, ED25519_SHA_512, RAW)\n+ separate symmetric SSE-KMS key"]
        S3["S3 Object Lock Bucket\n(Versioning + COMPLIANCE Mode\n+ version-pinned readback verify)"]
        WIT["Independent Witness Interface\n(consistency check + fork/rollback detection\n+ signed WitnessReceiptV1)"]
        PUB["Public Key History\n(checkpoint + witness SPKI keys)"]
    end

    subgraph AUD["Customer / Auditor (Air-Gapped)"]
        EXP["Portable Evidence Bundle v2\n(events + opening + STH + proofs + archive ref + witness receipt)"]
        CLI["@handrail/verify\n(node:crypto only; public keys only)"]
    end

    CP -->|"Atomic TX commit"| W
    W -->|"Opaque submissionId + leafHash + retentionDays"| Q
    Q -->|"Idempotent delivery"| SVC
    SVC -->|"Sign domain-separated STH (<= 4096 B, RAW)"| KMS
    SVC -->|"PutObject + GetObject(VersionId) + GetObjectRetention"| S3
    SVC -->|"STH + ConsistencyProof"| WIT
    WIT -->|"Signed WitnessReceiptV1"| SVC
    SVC -->|"AnchorReceipt (state=ANCHORED only after archive+witness)"| W
    PUB -.->|"Pinned trust store"| CLI
    WEB -->|"Download bundle"| EXP
    EXP --> CLI
```

#### Frozen D2.0 Protocol Contracts (`packages/contracts/src/checkpoint.ts`)

1. **Privacy-Preserving Leaf Commitment (`handrail.checkpoint-leaf.v1`):**
   Account A generates a cryptographically random 256-bit `nonce` (64 lowercase hex chars) inside the same database transaction as the `audit_events` row and computes the RFC 9162 domain-separated leaf commitment:
   ```text
   leafHash = SHA-256(0x00 || UTF-8(canonicalizeJson({
     protocol: "handrail.checkpoint-leaf.v1",
     tenantId,
     aggregateId,
     sequence,
     eventDigest,
     hashVersion,
     checkpointId,
     nonce
   })))
   ```
   - Account B (queue, Checkpoint Service DB, S3 archive, and Witness) receives and stores **only** `{ submissionId: checkpointId, leafHash, retentionDays }` — zero `tenantId`, `aggregateId`, `customerId`, `eventDigest`, approval metadata, or business payloads enter the externally inspectable transparency log.
   - Account A retains the private opening (`CheckpointLeafOpeningV1`) under tenant RLS and embeds it exclusively in the owning customer's D3 bundle so the offline verifier can reopen `leafHash` and bind it cryptographically to the tenant's audit chain.

2. **RFC 9162 Binary Merkle Tree & Proofs (`handrail.merkle-inclusion-proof.v1`, `handrail.merkle-consistency-proof.v1`):**
   - Leaf hashes use `0x00` domain separation; internal nodes use `SHA-256(0x01 || left || right)`; empty tree root is `SHA-256("")`.
   - Inclusion (`PATH`) and consistency (`SUBPROOF`) proofs implement RFC 9162 §2.1.3 and §2.1.4 verbatim and are validated across all boundary sizes (`0, 1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 64, 128, 256, 257`).
   - RFC 9162 is an Experimental RFC used strictly as Handrail's algorithmic reference; Handrail does not claim full Certificate Transparency protocol conformance.

3. **Signed Tree Head (`handrail.signed-tree-head.v1`):**
   - Signed fields: `{ protocolVersion, logId, treeSize, rootHash, issuedAt, keyId, keyArn?, signatureAlgorithm: "ED25519_SHA_512" }`.
   - Signing input bytes: `UTF-8("handrail.signed-tree-head.v1\n" + canonicalizeJson(unsignedSth))`, strictly enforced `<= 4096` bytes before calling AWS KMS.
   - AWS KMS contract: `KeySpec: ECC_NIST_EDWARDS25519`, `KeyUsage: SIGN_VERIFY`, `SigningAlgorithm: ED25519_SHA_512`, `MessageType: RAW` (never `DIGEST` / double-hashing). Dedicated `evidence_checkpoint` key only — never the approval key and never used for storage encryption.

4. **Version-Pinned Immutable Archive (`handrail.checkpoint-archive.v1` / `handrail.checkpoint-archive-ref.v1`):**
   - Content-addressed unique object key (`checkpoints/<logId>/tree-<paddedSize>-<rootPrefix>-<shaPrefix>.json`) with S3 Versioning, S3 Object Lock **`COMPLIANCE`** mode (GOVERNANCE rejected), SHA-256 checksum, contractual retention `>= 90` days (matching `shadow_pilot_v1`), and a dedicated symmetric SSE-KMS encryption key.
   - `PutObject` HTTP 200 is **never** equated with verified archival: the service immediately performs pinned `GetObject(Bucket, Key, VersionId)` + `GetObjectRetention(Bucket, Key, VersionId)` to verify byte-exact SHA-256 checksum, `Mode === "COMPLIANCE"`, and `RetainUntilDate >= expectedRetainUntilDate`, persisting the immutable `versionId`.

5. **Independent Witness Receipt (`handrail.witness-receipt.v1`):**
   - Witness maintains its own durable `(lastTreeSize, lastRootHash)` per `logId`, verifies STH signatures against pinned log public keys, verifies RFC 9162 consistency proofs on growth, rejects rollbacks (`treeSize < lastTreeSize`), rejects forks/equivocation (`treeSize === lastTreeSize && rootHash !== lastRootHash`), and signs `WitnessReceiptV1` with domain prefix `"handrail.witness-receipt.v1\n"`.
   - `trustDomain` (`independent_external` | `account_b_co_located` | `local_test_double`) is cryptographically bound inside the signed receipt so co-located or test witnesses are never misrepresented as independent external trust domains.

6. **Checkpoint Service Durable Lifecycle State Machine (`apps/checkpoint-service`):**
   ```text
   RECEIVED -> DEDUPLICATED -> APPENDED -> SIGNED -> ARCHIVED -> WITNESSED -> ANCHORED
   ```
   - Intermediate failure stages (`SIGN_FAILED`, `ARCHIVE_FAILED`, `WITNESS_PENDING`, `FORK_DETECTED`) are persisted explicitly in Account B's separate durable database (`SqliteCheckpointStateStore` / `PostgresCheckpointStateStore`; in-memory state forbidden in production).
   - A checkpoint is reported `ANCHORED` (`anchored: true`) **only** after both version-pinned S3 Object Lock readback and Witness consistency receipt verification succeed. An archived-but-unwitnessed checkpoint stays `WITNESS_PENDING` / `DEGRADED_UNWITNESSED` and resumes idempotently without re-appending leaves or re-signing conflicting STHs.

7. **D3 / D4 / D5 Forward Alignment:**
   - **D3:** Customer `EvidenceBundleV2` embeds `EvidenceAnchorProofV2` (`leafOpening`, `signedTreeHead`, `inclusionProof`, `consistencyProof`, `archiveRecord`, `witnessReceipt`) + public key history; `@handrail/verify` verifies offline using public keys only (zero shared secrets, zero network).
   - **D4:** Console displays five separate truths (`ConsoleEvidenceFiveTruths`: execution receipt, target readback, audit chain, external checkpoint anchor, witness freshness/consistency).
   - **D5:** Real two-account AWS `ap-south-1` staging with separate IAM boundaries, CloudTrail data events, version-specific Object Lock deletion-denial proof, and independent witness boundary qualification.

### 2.4 Offline Verifier & Console Truthfulness

`@handrail/verify` remains zero-dependency (`node:crypto` only) and classifies evidence honestly across:
`VERIFIED_AT_SUPPLIED_CHECKPOINT`, `LATEST_HEAD_CONFIRMED`, `ANCHOR_PENDING`, `UNANCHORED_TAIL`, `INVALID_SIGNATURE`, `CHAIN_MODIFIED`, `INCLUSION_FAILED`, `CONSISTENCY_FAILED`, `KEY_UNTRUSTED`.

Console views distinguish six separate dimensions:
1. Authorization (policy decision, approval binding, assurance level)
2. Target execution receipt
3. Target readback verification
4. Audit-chain integrity (`v2` metadata-bound vs `legacy v1`)
5. External checkpoint anchor status & unanchored tail count
6. Freshness (`VERIFIED_AT_SUPPLIED_CHECKPOINT` vs `LATEST_HEAD_CONFIRMED`)

---

## 3. Threat Model & Non-Guarantees

| Threat | Expected Protection | Explicit Boundary |
| --- | --- | --- |
| Privileged Control Plane DB modification of payload or metadata (`tenant_id`, `aggregate_id`, `id`, `actor_id`, `actor_role`) | Detected via `v2` digest + external checkpoint inclusion proof (`CHAIN_MODIFIED` / `INCLUSION_FAILED`). | Legacy `v1` events bind `{seq, eventType, payload, prevDigest, createdAt}` only and are flagged as `LEGACY_V1`. |
| Truncation or deletion of anchored history | Detected against a **latest trusted** tree head (`MISSING_ANCHOR` / `CHAIN_MODIFIED`). | Holding only an old checkpoint cannot prove no newer events were truncated after it; verifier always discloses freshness boundary. |
| Reordered, duplicated, or gapped sequences | Sequence continuity + `UNIQUE (tenant_id, aggregate_id, sequence)` + leaf index binding fail verification. | — |
| Tampered exported bundle | Manifest SHA-256 + chain + Ed25519 STH + Merkle inclusion detect edits. | — |
| Cross-tenant checkpoint replay / sibling leakage | Event metadata binding rejects cross-tenant replay; 256-bit random `nonce` inside `handrail.checkpoint-leaf.v1` prevents tenant/sibling correlation in the external log. | — |
| Log equivocation / split-view history | Witness enforces RFC 9162 consistency proofs across tree growth and rejects rollbacks or forked roots at identical tree sizes. | Full administrative separation requires an independent external witness trust domain qualified in D5 (co-located Account B witness protects only against Account A compromise and is explicitly labeled via `trustDomain`). |
| Checkpoint object deletion / retention shortening | S3 Object Lock `COMPLIANCE` mode blocks deletion/shortening even by Account B root user. | Must be qualified on live AWS staging (PR-D5), not mocked storage alone. |
| Signing-key compromise | Purpose separation + `revoked`/`compromised_at` metadata + incident runbook. | Pre-revocation forgeries require external STH comparison / incident review. |
| Compromised Edge or target adapter | **Not solved by checkpointing.** Requires signed approval artifacts, target receipts, and independent readback. | Checkpointing proves recorded evidence remained intact, not that an external target effect occurred. |

---

## 4. Phased Delivery Roadmap

- **PR-D1 (Local baseline `cb9dd65`):** `handrail.audit-event.v2` canonical hashing, golden vectors, PG16 (`010_`) + SQLite (`008_`) migrations for `hash_version` and `signing_keys` lifecycle, store/worker/export/verifier/web v2 verification, and `exportAudit` stored-digest verification fix.
- **PR-D2 (Local baseline `5f384b9`):** RFC 9162 Merkle engine, independent Checkpoint Service (`apps/checkpoint-service`), transactional checkpoint outbox + coalescing worker, AWS KMS Ed25519 signer adapter, S3 Object Lock storage adapter, SQS FIFO adapter, durable Witness interface, and operational runbooks.
- **PR-D3 (Local in `DPRC-1`):** Server-side `EvidenceBundleV2` export (`GET /v1/change-proposals/:id/evidence-bundle`), bounded batched `GET /v1/evidence/status`, signed `EvidenceTrustStoreV1` public-key bootstrap, and zero-dependency `@handrail/verify` CLI v2 public-key-only verification with freshness checks and exit codes `0/1/2/3/64`.
- **PR-D4 (Local in `DPRC-1`):** Operator console five-truths `EvidenceAssurancePanel`, degraded/unwitnessed/corrupt/fork/forensic states, `ExecutionInspector` & `EvidencePage` server export integration, and local browser Web Crypto v2 offline verifier.
- **PR-D5 (Pending):** Live AWS Account A + Account B (`ap-south-1`) staging qualification proving KMS `ED25519_SHA_512` offline verification, S3 Object Lock `COMPLIANCE` deletion denial, independent external witness trust domain, and anchor latency SLO measurement.
