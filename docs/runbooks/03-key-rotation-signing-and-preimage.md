# Runbook 03 — Signing and Preimage Key Rotation

## Scope
Ed25519 policy/approval signing keys (`kid`) and Edge-local AES-256-GCM preimage encryption keys (`preimage_key_id`).

## Procedure
1. **Ed25519 rotation**: Register the new public key (`status = 'active'`) in `signing_keys`, retain the prior key in `'grace'` status until all pending `SignedApprovalArtifact` TTLs expire, then mark the old key `'retired'`.
2. **Preimage key rotation**: Add the new `key_id` -> 32-byte key entry to Edge Gateway's `preimageKeysById`, switch active `HANDRAIL_PREIMAGE_KEY_ID` to the new ID, and keep prior keys readable until the `undo_window` expires for existing `APPLIED` proposals.
3. Never delete an active decryption key before open undo windows lapse.
