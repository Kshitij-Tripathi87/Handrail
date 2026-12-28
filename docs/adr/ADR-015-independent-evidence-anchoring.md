# ADR-015 — Independent Evidence Anchoring and Verifiable Checkpoints

**Status:** Accepted — Phase 0 Architecture Baseline (PR-D1 implemented; production qualification requires PR-D2..PR-D5 and live AWS staging verification)  
**Date:** 2026-12-28  
**Decision owners:** Handrail architecture owner, Control Plane owner, Security owner  
**Applies to:** Audit event hashing (`handrail.audit-event.v2`), signing-key lifecycle, independent checkpoint anchoring (`handrail.checkpoint.v1`), portable evidence exports, and offline verification (`@handrail/verify`)  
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

### 2.3 Four-Zone Trust Architecture & Independent Anchoring

```mermaid
flowchart LR
    subgraph APP["AWS Account A — Application / Control Plane"]
        CP["Control Plane API\n(audit_events + evidence_heads\n+ checkpoint_outbox)"]
        W["Outbox Relay Worker\n(no KMS sign key, no S3 write)"]
        WEB["Console Web App\n(read-only status + export)"]
    end

    subgraph SEC["AWS Account B — Evidence Security Account"]
        SVC["Independent Checkpoint Service\n(scoped digests/refs only;\nNO payloads or target creds)"]
        KMS["AWS KMS ECC_NIST_EDWARDS25519\n(purpose: evidence_checkpoint)"]
        S3["S3 Object Lock Bucket\n(Versioning + COMPLIANCE Mode)"]
        PUB["Public Key History\n(out-of-band distribution)"]
    end

    subgraph AUD["Customer / Auditor (Air-Gapped)"]
        EXP["Portable Evidence Bundle"]
        CLI["@handrail/verify\n(node:crypto only; public keys)"]
    end

    CP -->|"Atomic TX commit"| W
    W -->|"Scoped refs + digests only"| SVC
    SVC -->|"Sign canonical STH (< 4 KB)"| KMS
    SVC -->|"PutObject + HeadObject verify"| S3
    SVC -->|"Durable AnchorAck"| W
    PUB -.->|"Pinned trust store"| CLI
    WEB -->|"Download bundle"| EXP
    EXP --> CLI
```

Key architectural rules:
- **Account separation:** Control Plane principals have zero `kms:Sign`, `s3:PutObject`, `s3:DeleteObject`, `s3:PutObjectRetention`, or `s3:BypassGovernanceRetention` permissions on Account B.
- **Data minimization:** Checkpoint submissions transmit only scoped opaque references (`tenantRef`, `aggregateRef`), `sequence`, `eventDigest`, `eventProtocol`, and per-leaf 128-bit `leafSalt` commitment — never business payloads, PII, or target credentials.
- **Merkle transparency structure (RFC 9162 algorithmic reference):** Batched checkpoint leaves are coalesced per `(tenant_id, aggregate_id)` per 5-minute window (initial proposed target) into a global append-only SHA-256 Merkle tree using the `0x00` leaf / `0x01` interior domain separation and inclusion/consistency proof algorithms described in RFC 9162 as a reference (Handrail does not claim to be an RFC 9162 Certificate Transparency log). Per-leaf 128-bit `leafSalt` prevents cross-tenant correlation from revealed sibling hashes. Consistency proofs and an independent tree-head witness verify append-only growth and detect log equivocation.
- **Immutable storage:** S3 bucket versioning + Object Lock in **COMPLIANCE mode** (version-specific retention; unique/content-addressed object keys with pinned `VersionId` verification — never resolving evidence by reading a mutable `"latest"` key). Pilot/production retention is set by contract/legal review (minimum 90-day pilot retention for `shadow_pilot_v1`; separate 1-day retention bucket strictly for automated staging deletion-denial tests). The checkpoint service confirms `VersionId`, `ObjectLockMode=COMPLIANCE`, and `RetainUntilDate` before acknowledging the outbox row.
- **Failure isolation:** Checkpoint outages surface honestly as `ANCHOR_PENDING` / degraded and never modify execution authority or authorize blind target retries.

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
| Cross-tenant checkpoint replay / sibling leakage | Event metadata binding rejects cross-tenant replay; 128-bit `leafSalt` prevents sibling correlation. | — |
| Checkpoint object deletion / retention shortening | S3 Object Lock `COMPLIANCE` mode blocks deletion/shortening even by Account B root user. | Must be qualified on live AWS staging (PR-D5), not mocked storage alone. |
| Signing-key compromise | Purpose separation + `revoked`/`compromised_at` metadata + incident runbook. | Pre-revocation forgeries require external STH comparison / incident review. |
| Compromised Edge or target adapter | **Not solved by checkpointing.** Requires signed approval artifacts, target receipts, and independent readback. | Checkpointing proves recorded evidence remained intact, not that an external target effect occurred. |

---

## 4. Phased Delivery Roadmap

- **PR-D1 (Current):** `handrail.audit-event.v2` canonical hashing, golden vectors, PG16 (`010_`) + SQLite (`008_`) migrations for `hash_version` and `signing_keys` lifecycle, store/worker/export/verifier/web v2 verification, and `exportAudit` stored-digest verification fix.
- **PR-D2:** RFC 9162 Merkle engine, independent Checkpoint Service (`apps/checkpoint-service`), transactional checkpoint outbox + coalescing worker, AWS KMS Ed25519 signer adapter, and S3 Object Lock storage adapter.
- **PR-D3:** `@handrail/verify` public-key-only checkpoint/inclusion/consistency verification, server-side signed bundle v2 export endpoint, and key-history distribution endpoint.
- **PR-D4:** Console 5-dimension truthfulness UI, degraded-anchor disclosure, browser WebCrypto bundle v2 verification, and key rotation/compromise/recovery runbooks.
- **PR-D5:** Live AWS Account A + Account B (`ap-south-1`) staging qualification proving KMS `ED25519_SHA_512` offline verification, S3 Object Lock `COMPLIANCE` deletion denial, and anchor latency SLO measurement.
