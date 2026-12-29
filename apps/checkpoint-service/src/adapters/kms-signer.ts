import { createPublicKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
  CHECKPOINT_KMS_KEY_SPEC,
  CHECKPOINT_KMS_MESSAGE_TYPE,
  CHECKPOINT_SIGNATURE_ALGORITHM,
  KMS_ED25519_MAX_RAW_MESSAGE_BYTES,
  normalizeAuditTimestamp,
  type SignedTreeHeadV1,
  type SigningKeyStatus,
  type UnsignedSignedTreeHeadV1,
} from "@handrail/contracts";
import { encodeSignedTreeHeadSigningBytes, verifySignedTreeHeadSignature } from "@handrail/evidence";
import type { CheckpointSigner, CheckpointSigningKeyDescriptor } from "../interfaces.js";

/**
 * Minimal structural AWS KMS client interface matching `@aws-sdk/client-kms`
 * Ed25519 operations (`DescribeKey`, `GetPublicKey`, `Sign`).
 * Dependency-injected so unit and contract tests never require AWS credentials.
 */
export interface AwsKmsEd25519Client {
  describeKey(input: { KeyId: string }): Promise<{
    KeyMetadata?: {
      KeyId?: string;
      Arn?: string;
      KeySpec?: string;
      KeyUsage?: string;
      KeyState?: string;
      SigningAlgorithms?: string[];
    };
  }>;
  getPublicKey(input: { KeyId: string }): Promise<{
    KeyId?: string;
    PublicKey?: Uint8Array;
    KeySpec?: string;
    KeyUsage?: string;
    SigningAlgorithms?: string[];
  }>;
  sign(input: {
    KeyId: string;
    Message: Uint8Array;
    MessageType: "RAW";
    SigningAlgorithm: "ED25519_SHA_512";
  }): Promise<{
    KeyId?: string;
    Signature?: Uint8Array;
    SigningAlgorithm?: string;
  }>;
}

export interface AwsKmsEd25519SignerOptions {
  client: AwsKmsEd25519Client;
  keyId: string;
  /** Optional explicit list of approval/policy key IDs/ARNs that MUST NOT be reused. */
  forbiddenKeyIds?: readonly string[];
  /** Historical rotated/retired public keys retained for offline verification. */
  historicalKeys?: readonly CheckpointSigningKeyDescriptor[];
  now?: () => Date;
}

function derSpkiToPem(der: Uint8Array): string {
  return createPublicKey({
    key: Buffer.from(der),
    format: "der",
    type: "spki",
  })
    .export({ type: "spki", format: "pem" })
    .toString();
}

/**
 * Production AWS KMS Ed25519 checkpoint signer adapter (ADR-015, D2.4).
 *
 * Enforces exact AWS KMS Ed25519 contract:
 *  - KeySpec: ECC_NIST_EDWARDS25519
 *  - KeyUsage: SIGN_VERIFY
 *  - SigningAlgorithm: ED25519_SHA_512
 *  - MessageType: RAW (no double-hashing / no DIGEST pre-hash confusion)
 *  - Message bytes <= 4,096 bytes
 *  - Dedicated evidence_checkpoint key purpose (rejects approval key reuse)
 *  - Self-verifies returned KMS signature against exported SPKI public key before returning
 */
export class AwsKmsEd25519CheckpointSigner implements CheckpointSigner {
  readonly providerName = "aws_kms_ed25519" as const;
  readonly isTestDouble = false;

  private readonly client: AwsKmsEd25519Client;
  private readonly keyId: string;
  private readonly forbiddenKeyIds: Set<string>;
  private readonly historicalKeys: CheckpointSigningKeyDescriptor[];
  private readonly now: () => Date;
  private cachedKey: CheckpointSigningKeyDescriptor | null = null;

  constructor(opts: AwsKmsEd25519SignerOptions) {
    if (!opts.keyId.trim()) {
      throw new Error("AwsKmsEd25519CheckpointSigner requires a non-empty keyId");
    }
    this.client = opts.client;
    this.keyId = opts.keyId.trim();
    this.forbiddenKeyIds = new Set((opts.forbiddenKeyIds ?? []).filter(Boolean));
    this.historicalKeys = [...(opts.historicalKeys ?? [])];
    this.now = opts.now ?? (() => new Date());
    if (this.forbiddenKeyIds.has(this.keyId)) {
      throw new Error(
        `Signing key '${this.keyId}' is forbidden for evidence_checkpoint signing (key purpose separation)`
      );
    }
  }

  async verifyKeyConfiguration(): Promise<CheckpointSigningKeyDescriptor> {
    const desc = await this.client.describeKey({ KeyId: this.keyId });
    const meta = desc.KeyMetadata;
    if (!meta) {
      throw new Error(`AWS KMS DescribeKey returned no metadata for key '${this.keyId}'`);
    }
    if (meta.Arn && this.forbiddenKeyIds.has(meta.Arn)) {
      throw new Error(`AWS KMS key ARN '${meta.Arn}' is forbidden for evidence_checkpoint signing`);
    }
    if (meta.KeyId && this.forbiddenKeyIds.has(meta.KeyId)) {
      throw new Error(`AWS KMS key ID '${meta.KeyId}' is forbidden for evidence_checkpoint signing`);
    }
    if (meta.KeyState && meta.KeyState !== "Enabled") {
      throw new Error(`AWS KMS key '${this.keyId}' is in state '${meta.KeyState}', expected 'Enabled'`);
    }
    if (meta.KeySpec !== CHECKPOINT_KMS_KEY_SPEC) {
      throw new Error(
        `AWS KMS key '${this.keyId}' has KeySpec '${String(meta.KeySpec)}', expected '${CHECKPOINT_KMS_KEY_SPEC}'`
      );
    }
    if (meta.KeyUsage !== "SIGN_VERIFY") {
      throw new Error(
        `AWS KMS key '${this.keyId}' has KeyUsage '${String(meta.KeyUsage)}', expected 'SIGN_VERIFY'`
      );
    }
    if (meta.SigningAlgorithms && !meta.SigningAlgorithms.includes(CHECKPOINT_SIGNATURE_ALGORITHM)) {
      throw new Error(
        `AWS KMS key '${this.keyId}' does not advertise '${CHECKPOINT_SIGNATURE_ALGORITHM}'`
      );
    }

    const pubRes = await this.client.getPublicKey({ KeyId: this.keyId });
    if (!pubRes.PublicKey || pubRes.PublicKey.byteLength === 0) {
      throw new Error(`AWS KMS GetPublicKey returned empty public key for '${this.keyId}'`);
    }
    if (pubRes.KeySpec && pubRes.KeySpec !== CHECKPOINT_KMS_KEY_SPEC) {
      throw new Error(
        `AWS KMS GetPublicKey KeySpec mismatch: '${pubRes.KeySpec}' !== '${CHECKPOINT_KMS_KEY_SPEC}'`
      );
    }

    const publicKeyPem = derSpkiToPem(pubRes.PublicKey);
    const descriptor: CheckpointSigningKeyDescriptor = {
      kid: meta.KeyId ?? this.keyId,
      ...(meta.Arn ? { keyArn: meta.Arn } : {}),
      publicKeyPem,
      purpose: "evidence_checkpoint",
      status: "active",
      notBefore: null,
      notAfter: null,
      revokedAt: null,
      compromisedAt: null,
      createdAt: this.now().toISOString(),
    };
    this.cachedKey = descriptor;
    return descriptor;
  }

  async signTreeHead(
    unsignedInput: Omit<UnsignedSignedTreeHeadV1, "keyId" | "keyArn" | "signatureAlgorithm">
  ): Promise<SignedTreeHeadV1> {
    const keyDesc = this.cachedKey ?? (await this.verifyKeyConfiguration());
    const unsigned: UnsignedSignedTreeHeadV1 = {
      protocolVersion: unsignedInput.protocolVersion,
      logId: unsignedInput.logId,
      treeSize: unsignedInput.treeSize,
      rootHash: unsignedInput.rootHash,
      issuedAt: normalizeAuditTimestamp(unsignedInput.issuedAt),
      keyId: keyDesc.kid,
      ...(keyDesc.keyArn ? { keyArn: keyDesc.keyArn } : {}),
      signatureAlgorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
    };

    const messageBytes = encodeSignedTreeHeadSigningBytes(unsigned);
    if (messageBytes.byteLength > KMS_ED25519_MAX_RAW_MESSAGE_BYTES) {
      throw new Error(
        `SignedTreeHead statement (${messageBytes.byteLength} bytes) exceeds KMS RAW limit (${KMS_ED25519_MAX_RAW_MESSAGE_BYTES} bytes)`
      );
    }

    const signed = await this.client.sign({
      KeyId: keyDesc.keyArn ?? keyDesc.kid,
      Message: messageBytes,
      MessageType: CHECKPOINT_KMS_MESSAGE_TYPE,
      SigningAlgorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
    });

    if (!signed.Signature || signed.Signature.byteLength !== 64) {
      throw new Error(
        `AWS KMS Sign returned invalid Ed25519 signature byte length: ${signed.Signature?.byteLength ?? 0}`
      );
    }
    if (signed.SigningAlgorithm && signed.SigningAlgorithm !== CHECKPOINT_SIGNATURE_ALGORITHM) {
      throw new Error(
        `AWS KMS Sign returned unexpected SigningAlgorithm '${signed.SigningAlgorithm}'`
      );
    }

    const sth: SignedTreeHeadV1 = {
      ...unsigned,
      signature: Buffer.from(signed.Signature).toString("base64"),
    };

    // Self-verify KMS signature locally before trusting or archiving it
    const verified = verifySignedTreeHeadSignature(sth, keyDesc.publicKeyPem);
    if (!verified.ok) {
      throw new Error(`AWS KMS Ed25519 signature failed local self-verification: ${verified.reason}`);
    }

    return sth;
  }

  async getPublicKeyHistory(): Promise<CheckpointSigningKeyDescriptor[]> {
    const active = this.cachedKey ?? (await this.verifyKeyConfiguration());
    const byKid = new Map<string, CheckpointSigningKeyDescriptor>();
    for (const h of this.historicalKeys) {
      byKid.set(h.kid, h);
    }
    byKid.set(active.kid, active);
    return [...byKid.values()];
  }
}

// ---------------------------------------------------------------------------
// Deterministic Local Ed25519 Test Double (Zero AWS Credentials)
// ---------------------------------------------------------------------------

interface LocalManagedKey {
  descriptor: CheckpointSigningKeyDescriptor;
  privateKeyPem: string;
}

export class LocalEd25519CheckpointSigner implements CheckpointSigner {
  readonly providerName = "local_ed25519_double" as const;
  readonly isTestDouble = true;

  private readonly keys = new Map<string, LocalManagedKey>();
  private activeKid: string;
  private failNextSigns = 0;
  private signFailureMessage = "Injected KMS signing outage";

  constructor(opts: { kid?: string; keyArn?: string; nowIso?: string } = {}) {
    const kid = opts.kid ?? "local-evcp-ed25519-k1";
    const nowIso = opts.nowIso ?? new Date().toISOString();
    this.activeKid = kid;
    this.addGeneratedKey(kid, "active", nowIso, opts.keyArn);
  }

  private addGeneratedKey(kid: string, status: SigningKeyStatus, createdAt: string, keyArn?: string): LocalManagedKey {
    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const entry: LocalManagedKey = {
      descriptor: {
        kid,
        ...(keyArn ? { keyArn } : {}),
        publicKeyPem: kp.publicKey,
        purpose: "evidence_checkpoint",
        status,
        notBefore: null,
        notAfter: null,
        revokedAt: null,
        compromisedAt: null,
        createdAt,
      },
      privateKeyPem: kp.privateKey,
    };
    this.keys.set(kid, entry);
    return entry;
  }

  injectSignFailures(count: number, message = "Injected KMS signing outage"): void {
    this.failNextSigns = count;
    this.signFailureMessage = message;
  }

  rotateKey(newKid: string, nowIso: string, newKeyArn?: string): CheckpointSigningKeyDescriptor {
    const prev = this.keys.get(this.activeKid);
    if (prev && prev.descriptor.status === "active") {
      prev.descriptor = { ...prev.descriptor, status: "retired" };
    }
    const created = this.addGeneratedKey(newKid, "active", nowIso, newKeyArn);
    this.activeKid = newKid;
    return created.descriptor;
  }

  revokeKey(kid: string, revokedAt: string, compromisedAt: string | null = revokedAt): void {
    const entry = this.keys.get(kid);
    if (!entry) throw new Error(`Unknown local checkpoint key '${kid}'`);
    entry.descriptor = {
      ...entry.descriptor,
      status: "revoked",
      revokedAt,
      compromisedAt,
    };
  }

  async verifyKeyConfiguration(): Promise<CheckpointSigningKeyDescriptor> {
    const active = this.keys.get(this.activeKid);
    if (!active || active.descriptor.status !== "active") {
      throw new Error(`Active checkpoint signing key '${this.activeKid}' is unavailable or revoked`);
    }
    return active.descriptor;
  }

  async signTreeHead(
    unsignedInput: Omit<UnsignedSignedTreeHeadV1, "keyId" | "keyArn" | "signatureAlgorithm">
  ): Promise<SignedTreeHeadV1> {
    if (this.failNextSigns > 0) {
      this.failNextSigns -= 1;
      throw new Error(this.signFailureMessage);
    }
    const active = this.keys.get(this.activeKid);
    if (!active || active.descriptor.status !== "active") {
      throw new Error(`Checkpoint signing key '${this.activeKid}' is not active`);
    }
    const unsigned: UnsignedSignedTreeHeadV1 = {
      protocolVersion: unsignedInput.protocolVersion,
      logId: unsignedInput.logId,
      treeSize: unsignedInput.treeSize,
      rootHash: unsignedInput.rootHash,
      issuedAt: normalizeAuditTimestamp(unsignedInput.issuedAt),
      keyId: active.descriptor.kid,
      ...(active.descriptor.keyArn ? { keyArn: active.descriptor.keyArn } : {}),
      signatureAlgorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
    };
    const msg = encodeSignedTreeHeadSigningBytes(unsigned);
    const sig = cryptoSign(null, msg, active.privateKeyPem);
    return {
      ...unsigned,
      signature: sig.toString("base64"),
    };
  }

  async getPublicKeyHistory(): Promise<CheckpointSigningKeyDescriptor[]> {
    return [...this.keys.values()].map((k) => ({ ...k.descriptor }));
  }
}
