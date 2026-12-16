"""Small envelope-encryption helper for sidecar proposal snapshots."""

from __future__ import annotations

import base64
import os
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


@dataclass(frozen=True)
class EncryptedValue:
    nonce: str
    ciphertext: str
    key_id: str


class LocalKeyProvider:
    """Development key provider. Replace with KMS-backed wrapping before customer pilots."""

    def __init__(self, key: bytes, key_id: str = "local-dev") -> None:
        if len(key) not in (16, 24, 32):
            raise ValueError("AES-GCM key must be 16, 24, or 32 bytes")
        self._key = key
        self.key_id = key_id

    @classmethod
    def from_env(cls, name: str = "HANDRAIL_ENCRYPTION_KEY") -> LocalKeyProvider:
        encoded = os.environ.get(name)
        if not encoded:
            raise RuntimeError(f"required environment variable {name} is not set")
        try:
            key = base64.b64decode(encoded, validate=True)
        except ValueError as exc:
            raise ValueError(f"{name} must contain a base64-encoded AES key") from exc
        return cls(key)

    def encrypt(self, plaintext: bytes, *, aad: bytes) -> EncryptedValue:
        nonce = os.urandom(12)
        ciphertext = AESGCM(self._key).encrypt(nonce, plaintext, aad)
        return EncryptedValue(
            base64.b64encode(nonce).decode("ascii"),
            base64.b64encode(ciphertext).decode("ascii"),
            self.key_id,
        )

    def decrypt(self, value: EncryptedValue, *, aad: bytes) -> bytes:
        if value.key_id != self.key_id:
            raise ValueError("snapshot key id is unavailable")
        return AESGCM(self._key).decrypt(
            base64.b64decode(value.nonce), base64.b64decode(value.ciphertext), aad
        )
