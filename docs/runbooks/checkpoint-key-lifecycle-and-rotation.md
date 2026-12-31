# Runbook — Checkpoint & Witness Ed25519 Key Lifecycle, Manual Rotation & Compromise Response (ADR-015, D2)

**Baseline guidance:** NIST SP 800-57 Part 1 Rev 5 (and Rev 6 draft) + AWS KMS asymmetric key operations (`ECC_NIST_EDWARDS25519`).  
**Important AWS KMS constraint:** AWS KMS asymmetric signing keys (`ECC_NIST_EDWARDS25519`) **do not** support automatic AWS-managed key rotation. Rotation MUST follow the manual key replacement and historical public-key preservation procedure below.

---

## 1. Strict Purpose Separation Matrix

| Key Purpose | Account / Owner | Key Spec & Algorithm | Allowed Callers | Strictly Forbidden Reuse |
| --- | --- | --- | --- | --- |
| `evidence_checkpoint` | Account B (Security) | AWS KMS `ECC_NIST_EDWARDS25519`, `SIGN_VERIFY`, `ED25519_SHA_512`, `MessageType: RAW` | Account B `checkpoint-service` only | Never used for approval signing, policy signing, or S3 SSE-KMS encryption |
| S3 Archive SSE-KMS | Account B (Security) | AWS KMS `SYMMETRIC_DEFAULT`, `ENCRYPT_DECRYPT` | Account B `checkpoint-service` (encrypt/readback) + auditor read role | Never used for Ed25519 signing |
| Witness Signing Key | Independent Witness Trust Domain (D5; Account B co-located only if explicitly disclosed via `trustDomain`) | Ed25519 (`ED25519_SHA_512`, `RAW`) | Witness service only | Never shared with Account A Control Plane or Account B `checkpoint-service` |
| `approval` / `policy` | Account A (Control Plane) | Ed25519 | Account A Control Plane only | Never permitted on `evidence_checkpoint` or Witness |

---

## 2. Planned Manual Rotation Procedure (Zero Verification Disruption)

1. **Provision replacement KMS key in Account B:**
   - Create new asymmetric KMS key with `KeySpec=ECC_NIST_EDWARDS25519`, `KeyUsage=SIGN_VERIFY`, alias `alias/handrail-evidence-checkpoint-<YYYYMMDD>`.
   - Apply narrow key policy granting `kms:Sign`, `kms:DescribeKey`, `kms:GetPublicKey` strictly to Account B's `checkpoint-service` execution role (zero permissions for Account A principals).
2. **Export & distribute public key BEFORE activating signing:**
   - Call `kms:GetPublicKey` to obtain the DER SPKI public key, convert to PEM, and verify its SHA-256 fingerprint.
   - Register the new public key (`purpose: 'evidence_checkpoint'`, `status: 'active'`, `not_before`, `not_after`) in:
     1. Witness pinned trust store (`trustedLogKeys`).
     2. Account B `checkpoint_signing_keys` table (`/v1/keys`).
     3. Account A `signing_keys` read-only public key history (`GET /v1/evidence/keys`).
     4. Out-of-band customer trust-store distribution bundle.
3. **Cut over active signer in Account B:**
   - Deploy `checkpoint-service` configured with the new `KeyId` / `KeyArn`, retaining the prior key in `historicalKeys` with `status: 'retired'`.
   - Verify startup `verifyKeyConfiguration()` succeeds and the next batch emits a valid `SignedTreeHeadV1` signed by the new key AND a valid RFC 9162 consistency proof linking the last STH signed by the retired key to the first STH signed by the new key.
4. **Retire old KMS key (NEVER delete historical public keys):**
   - Disable `kms:Sign` on the retired KMS key in Account B once in-flight batches complete.
   - Permanently retain the retired public key PEM and validity metadata so air-gapped `@handrail/verify` continues verifying all historical evidence bundles signed during its validity window.

---

## 3. Emergency Compromise & Revocation Procedure

1. **Immediate containment (< 15 min):**
   - Disable the compromised KMS key in Account B (`aws kms disable-key`).
   - Pause Account B checkpoint signing until replacement key provisioning completes.
2. **Record cryptographic cutoff:**
   - Determine earliest suspected compromise timestamp (`compromised_at`) from Account B CloudTrail KMS logs.
   - Mark the key `status = 'revoked'`, `revoked_at = <now>`, `compromised_at = <cutoff>` in Account B `checkpoint_signing_keys`, Witness trust store, and Account A `signing_keys`.
3. **Expected offline verifier behavior (`@handrail/verify`):**
   - By default, all STHs/envelopes signed by a revoked key **fail closed** (`KEY_UNTRUSTED`).
   - Any signature with timestamp `>= compromised_at` fails unconditionally even with historical opt-in.
   - Signatures strictly predating `compromised_at` are accepted **only** when an auditor explicitly passes pre-compromise historical opt-in and always emit a revocation warning.
4. **Re-anchoring & customer notification:**
   - Provision a fresh Ed25519 key (Section 2), verify consistency from the last Witness-confirmed pre-compromise tree head, publish updated public key history out-of-band, and notify affected design-partner security contacts.
