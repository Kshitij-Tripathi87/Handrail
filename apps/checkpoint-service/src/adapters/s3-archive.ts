import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  canonicalizeJson,
  CHECKPOINT_ARCHIVE_REF_PROTOCOL_V1,
  MIN_CONTRACTUAL_RETENTION_DAYS,
  type CheckpointArchivePayloadV1,
  type CheckpointArchiveRecordV1,
} from "@handrail/contracts";
import type { CheckpointArchive, CheckpointArchivePutInput } from "../interfaces.js";

/**
 * Minimal structural AWS S3 Object Lock client interface matching `@aws-sdk/client-s3`
 * version-specific WORM operations.
 */
export interface AwsS3ObjectLockClient {
  getBucketVersioning(input: { Bucket: string }): Promise<{ Status?: string }>;
  getObjectLockConfiguration(input: { Bucket: string }): Promise<{
    ObjectLockConfiguration?: { ObjectLockEnabled?: string };
  }>;
  putObject(input: {
    Bucket: string;
    Key: string;
    Body: Uint8Array;
    ContentType: string;
    ChecksumAlgorithm: "SHA256";
    ChecksumSHA256: string;
    ServerSideEncryption: "aws:kms";
    SSEKMSKeyId: string;
    ObjectLockMode: "COMPLIANCE";
    ObjectLockRetainUntilDate: Date;
  }): Promise<{
    VersionId?: string;
    ETag?: string;
    ChecksumSHA256?: string;
  }>;
  getObject(input: {
    Bucket: string;
    Key: string;
    VersionId: string;
  }): Promise<{
    Body?: Uint8Array;
    VersionId?: string;
    ETag?: string;
    ChecksumSHA256?: string;
  }>;
  getObjectRetention(input: {
    Bucket: string;
    Key: string;
    VersionId: string;
  }): Promise<{
    Retention?: {
      Mode?: string;
      RetainUntilDate?: Date | string;
    };
  }>;
  listObjectVersions?(input: {
    Bucket: string;
    Prefix: string;
  }): Promise<{
    Versions?: Array<{
      Key?: string;
      VersionId?: string;
      ETag?: string;
    }>;
  }>;
}

export interface AwsS3ObjectLockArchiveOptions {
  client: AwsS3ObjectLockClient;
  bucket: string;
  /** Dedicated symmetric SSE-KMS key ID/ARN — MUST NOT reuse Ed25519 signing key. */
  sseKmsKeyId: string;
  forbiddenSigningKeyIds?: readonly string[];
  minRetentionDays?: number;
  now?: () => Date;
}

export function buildContentAddressedArchiveObject(payload: CheckpointArchivePayloadV1): {
  objectKey: string;
  bodyBytes: Buffer;
  sha256Hex: string;
  sha256Base64: string;
} {
  const canonicalBody = canonicalizeJson(payload);
  const bodyBytes = Buffer.from(canonicalBody, "utf8");
  const digestBuf = createHash("sha256").update(bodyBytes).digest();
  const sha256Hex = digestBuf.toString("hex");
  const sha256Base64 = digestBuf.toString("base64");
  const paddedSize = String(payload.treeSize).padStart(12, "0");
  const objectKey = `checkpoints/${payload.logId}/tree-${paddedSize}-${payload.signedTreeHead.rootHash.slice(0, 16)}-${sha256Hex.slice(0, 16)}.json`;
  return { objectKey, bodyBytes, sha256Hex, sha256Base64 };
}

function computeRetainUntilDate(nowIso: string, retentionDays: number): Date {
  const baseMs = Date.parse(nowIso);
  if (!Number.isFinite(baseMs)) {
    throw new Error(`Invalid archive timestamp '${nowIso}'`);
  }
  return new Date(baseMs + retentionDays * 86_400_000);
}

/**
 * Production AWS S3 Object Lock COMPLIANCE-mode archive adapter (ADR-015, D2.4).
 *
 * Security invariants:
 *  - Requires Bucket Versioning = Enabled and ObjectLockEnabled = Enabled.
 *  - Requires ObjectLockMode = COMPLIANCE (GOVERNANCE mode rejected).
 *  - Enforces minimum contractual retention (>= 90 days by default).
 *  - Requires a dedicated symmetric SSE-KMS key distinct from the Ed25519 signing key.
 *  - NEVER equates a PutObject 200 OK with a verified immutable archive: immediately performs
 *    version-pinned GetObject(VersionId) + GetObjectRetention(VersionId) readback checks.
 */
export class AwsS3ObjectLockCheckpointArchive implements CheckpointArchive {
  readonly providerName = "aws_s3_object_lock" as const;
  readonly isTestDouble = false;

  private readonly client: AwsS3ObjectLockClient;
  private readonly bucket: string;
  private readonly sseKmsKeyId: string;
  private readonly minRetentionDays: number;
  private readonly now: () => Date;

  constructor(opts: AwsS3ObjectLockArchiveOptions) {
    if (!opts.bucket.trim()) {
      throw new Error("AwsS3ObjectLockCheckpointArchive requires a non-empty bucket");
    }
    if (!opts.sseKmsKeyId.trim()) {
      throw new Error("AwsS3ObjectLockCheckpointArchive requires a dedicated symmetric sseKmsKeyId");
    }
    const forbidden = new Set((opts.forbiddenSigningKeyIds ?? []).filter(Boolean));
    if (forbidden.has(opts.sseKmsKeyId.trim())) {
      throw new Error(
        `SSE-KMS key '${opts.sseKmsKeyId}' cannot reuse the asymmetric Ed25519 checkpoint signing key`
      );
    }
    this.client = opts.client;
    this.bucket = opts.bucket.trim();
    this.sseKmsKeyId = opts.sseKmsKeyId.trim();
    this.minRetentionDays = opts.minRetentionDays ?? MIN_CONTRACTUAL_RETENTION_DAYS;
    this.now = opts.now ?? (() => new Date());
  }

  async verifyBucketConfiguration(): Promise<void> {
    const versioning = await this.client.getBucketVersioning({ Bucket: this.bucket });
    if (versioning.Status !== "Enabled") {
      throw new Error(
        `S3 archive bucket '${this.bucket}' versioning status is '${String(versioning.Status)}', expected 'Enabled'`
      );
    }
    const lockCfg = await this.client.getObjectLockConfiguration({ Bucket: this.bucket });
    if (lockCfg.ObjectLockConfiguration?.ObjectLockEnabled !== "Enabled") {
      throw new Error(`S3 archive bucket '${this.bucket}' does not have Object Lock enabled`);
    }
  }

  private async readbackAndVerifyVersion(params: {
    objectKey: string;
    versionId: string;
    etag: string;
    expectedSha256Hex: string;
    expectedSha256Base64: string;
    minRetainUntilMs: number;
    retentionDays: number;
  }): Promise<CheckpointArchiveRecordV1> {
    const readback = await this.client.getObject({
      Bucket: this.bucket,
      Key: params.objectKey,
      VersionId: params.versionId,
    });
    if (!readback.Body || readback.Body.byteLength === 0) {
      throw new Error(`Version-pinned S3 readback returned empty body for version '${params.versionId}'`);
    }
    if (readback.VersionId && readback.VersionId !== params.versionId) {
      throw new Error(
        `S3 version substitution detected: expected VersionId '${params.versionId}', got '${readback.VersionId}'`
      );
    }
    const actualShaHex = createHash("sha256").update(readback.Body).digest("hex");
    if (!timingSafeEqual(Buffer.from(actualShaHex, "hex"), Buffer.from(params.expectedSha256Hex, "hex"))) {
      throw new Error(
        `S3 readback checksum mismatch for '${params.objectKey}' version '${params.versionId}'`
      );
    }

    const retentionRes = await this.client.getObjectRetention({
      Bucket: this.bucket,
      Key: params.objectKey,
      VersionId: params.versionId,
    });
    const retention = retentionRes.Retention;
    if (!retention || retention.Mode !== "COMPLIANCE") {
      throw new Error(
        `S3 Object Lock mode violation for version '${params.versionId}': expected 'COMPLIANCE', got '${String(retention?.Mode)}'`
      );
    }
    const retainUntilMs =
      retention.RetainUntilDate instanceof Date
        ? retention.RetainUntilDate.getTime()
        : retention.RetainUntilDate
          ? Date.parse(retention.RetainUntilDate)
          : Number.NaN;
    if (!Number.isFinite(retainUntilMs) || retainUntilMs < params.minRetainUntilMs) {
      throw new Error(
        `S3 Object Lock RetainUntilDate (${String(retention.RetainUntilDate)}) is shorter than contractual minimum (${new Date(params.minRetainUntilMs).toISOString()})`
      );
    }

    return {
      protocolVersion: CHECKPOINT_ARCHIVE_REF_PROTOCOL_V1,
      provider: "aws_s3_object_lock",
      bucket: this.bucket,
      objectKey: params.objectKey,
      versionId: params.versionId,
      etag: readback.ETag ?? params.etag,
      sha256Checksum: actualShaHex,
      sha256ChecksumBase64: params.expectedSha256Base64,
      objectLockMode: "COMPLIANCE",
      retainUntilDate: new Date(retainUntilMs).toISOString(),
      retentionDays: params.retentionDays,
      kmsEncryptionKeyId: this.sseKmsKeyId,
      verifiedAt: this.now().toISOString(),
      verifiedReadbackBytes: readback.Body.byteLength,
    };
  }

  async archiveAndVerify(input: CheckpointArchivePutInput): Promise<CheckpointArchiveRecordV1> {
    if (!Number.isInteger(input.retentionDays) || input.retentionDays < this.minRetentionDays) {
      throw new Error(
        `Contractual retentionDays (${input.retentionDays}) is below minimum (${this.minRetentionDays} days)`
      );
    }
    const { objectKey, bodyBytes, sha256Hex, sha256Base64 } = buildContentAddressedArchiveObject(input.payload);
    const retainUntil = computeRetainUntilDate(input.nowIso, input.retentionDays);

    const putRes = await this.client.putObject({
      Bucket: this.bucket,
      Key: objectKey,
      Body: bodyBytes,
      ContentType: "application/json",
      ChecksumAlgorithm: "SHA256",
      ChecksumSHA256: sha256Base64,
      ServerSideEncryption: "aws:kms",
      SSEKMSKeyId: this.sseKmsKeyId,
      ObjectLockMode: "COMPLIANCE",
      ObjectLockRetainUntilDate: retainUntil,
    });

    if (!putRes.VersionId || !putRes.VersionId.trim()) {
      throw new Error(`S3 PutObject did not return an immutable VersionId for '${objectKey}'`);
    }

    return this.readbackAndVerifyVersion({
      objectKey,
      versionId: putRes.VersionId,
      etag: putRes.ETag ?? `"${sha256Hex.slice(0, 32)}"`,
      expectedSha256Hex: sha256Hex,
      expectedSha256Base64: sha256Base64,
      minRetainUntilMs: retainUntil.getTime(),
      retentionDays: input.retentionDays,
    });
  }

  async findExistingVerifiedArchive(input: CheckpointArchivePutInput): Promise<CheckpointArchiveRecordV1 | null> {
    if (!this.client.listObjectVersions) return null;
    const { objectKey, sha256Hex, sha256Base64 } = buildContentAddressedArchiveObject(input.payload);
    const retainUntil = computeRetainUntilDate(input.nowIso, input.retentionDays);
    const listed = await this.client.listObjectVersions({ Bucket: this.bucket, Prefix: objectKey });
    const matches = (listed.Versions ?? []).filter((v) => v.Key === objectKey && v.VersionId);
    for (const version of matches) {
      try {
        return await this.readbackAndVerifyVersion({
          objectKey,
          versionId: version.VersionId!,
          etag: version.ETag ?? `"${sha256Hex.slice(0, 32)}"`,
          expectedSha256Hex: sha256Hex,
          expectedSha256Base64: sha256Base64,
          minRetainUntilMs: retainUntil.getTime() - 86_400_000, // allow recovery across retry clock skew within original retention window
          retentionDays: input.retentionDays,
        });
      } catch {
        // continue checking other immutable versions on this exact key
      }
    }
    return null;
  }

  async verifyExistingRecord(record: CheckpointArchiveRecordV1): Promise<{ ok: boolean; reason?: string }> {
    try {
      await this.readbackAndVerifyVersion({
        objectKey: record.objectKey,
        versionId: record.versionId,
        etag: record.etag,
        expectedSha256Hex: record.sha256Checksum,
        expectedSha256Base64: record.sha256ChecksumBase64,
        minRetainUntilMs: Date.parse(record.retainUntilDate),
        retentionDays: record.retentionDays,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }
}

// ---------------------------------------------------------------------------
// Deterministic Local S3 Object Lock Test Double (Versioned + COMPLIANCE WORM)
// ---------------------------------------------------------------------------

interface StoredVersion {
  versionId: string;
  key: string;
  body: Buffer;
  etag: string;
  sha256Base64: string;
  objectLockMode: "COMPLIANCE" | "GOVERNANCE";
  retainUntilDate: Date;
  sseKmsKeyId: string;
  isDeleteMarker: boolean;
}

export class LocalObjectLockCheckpointArchive implements CheckpointArchive {
  readonly providerName = "local_object_lock_double" as const;
  readonly isTestDouble = true;

  private readonly bucket: string;
  private readonly sseKmsKeyId: string;
  private readonly minRetentionDays: number;
  private readonly now: () => Date;
  private readonly versionsByKey = new Map<string, StoredVersion[]>();

  // Fault injection controls for D2.6 failure matrix
  public failNextPuts = 0;
  public loseNextPutResponseAfterWrite = false;
  public corruptNextReadback = false;
  public downgradeNextToGovernance = false;
  public shortenNextRetentionMs = 0;
  public substituteNextVersionId: string | null = null;

  constructor(opts: {
    bucket?: string;
    sseKmsKeyId?: string;
    minRetentionDays?: number;
    now?: () => Date;
  } = {}) {
    this.bucket = opts.bucket ?? "handrail-local-worm-archive";
    this.sseKmsKeyId = opts.sseKmsKeyId ?? "arn:aws:kms:ap-south-1:000000000000:key/local-sse-sym";
    this.minRetentionDays = opts.minRetentionDays ?? MIN_CONTRACTUAL_RETENTION_DAYS;
    this.now = opts.now ?? (() => new Date());
  }

  async verifyBucketConfiguration(): Promise<void> {
    // Local test double always simulates Versioning=Enabled + ObjectLock=Enabled
  }

  /** Simulates an attacker placing a delete marker or overwritten newer version on the mutable key. */
  injectDeleteMarkerOrNewerVersion(objectKey: string, body?: Buffer): string {
    const versions = this.versionsByKey.get(objectKey) ?? [];
    const versionId = `v-attack-${randomUUID()}`;
    versions.push({
      versionId,
      key: objectKey,
      body: body ?? Buffer.alloc(0),
      etag: `"attack"`,
      sha256Base64: createHash("sha256").update(body ?? Buffer.alloc(0)).digest("base64"),
      objectLockMode: "GOVERNANCE",
      retainUntilDate: this.now(),
      sseKmsKeyId: this.sseKmsKeyId,
      isDeleteMarker: body === undefined,
    });
    this.versionsByKey.set(objectKey, versions);
    return versionId;
  }

  /** Simulates S3 Object Lock COMPLIANCE deletion denial (even for privileged caller). */
  attemptDeleteVersion(objectKey: string, versionId: string): void {
    const v = (this.versionsByKey.get(objectKey) ?? []).find((item) => item.versionId === versionId);
    if (!v) throw new Error(`NoSuchVersion: ${versionId}`);
    if (v.objectLockMode === "COMPLIANCE" && v.retainUntilDate.getTime() > this.now().getTime()) {
      throw new Error(
        `AccessDenied: Object '${objectKey}' version '${versionId}' is protected by Object Lock COMPLIANCE retention until ${v.retainUntilDate.toISOString()}`
      );
    }
    const list = this.versionsByKey.get(objectKey) ?? [];
    this.versionsByKey.set(
      objectKey,
      list.filter((item) => item.versionId !== versionId)
    );
  }

  listStoredVersions(objectKey?: string): StoredVersion[] {
    if (objectKey) return [...(this.versionsByKey.get(objectKey) ?? [])];
    const all: StoredVersion[] = [];
    for (const list of this.versionsByKey.values()) {
      all.push(...list);
    }
    return all;
  }

  private getClientShim(): AwsS3ObjectLockClient {
    return {
      getBucketVersioning: async () => ({ Status: "Enabled" }),
      getObjectLockConfiguration: async () => ({ ObjectLockConfiguration: { ObjectLockEnabled: "Enabled" } }),
      putObject: async (input) => {
        if (this.failNextPuts > 0) {
          this.failNextPuts -= 1;
          throw new Error("Injected S3 PutObject failure");
        }
        const versionId = `v-${randomUUID()}`;
        const mode: "COMPLIANCE" | "GOVERNANCE" = this.downgradeNextToGovernance ? "GOVERNANCE" : input.ObjectLockMode;
        this.downgradeNextToGovernance = false;
        const retainUntilDate = new Date(
          input.ObjectLockRetainUntilDate.getTime() - this.shortenNextRetentionMs
        );
        this.shortenNextRetentionMs = 0;

        const stored: StoredVersion = {
          versionId,
          key: input.Key,
          body: Buffer.from(input.Body),
          etag: `"${createHash("sha256").update(input.Body).digest("hex").slice(0, 32)}"`,
          sha256Base64: input.ChecksumSHA256,
          objectLockMode: mode,
          retainUntilDate,
          sseKmsKeyId: input.SSEKMSKeyId,
          isDeleteMarker: false,
        };
        const list = this.versionsByKey.get(input.Key) ?? [];
        list.push(stored);
        this.versionsByKey.set(input.Key, list);

        if (this.loseNextPutResponseAfterWrite) {
          this.loseNextPutResponseAfterWrite = false;
          throw new Error("Injected lost HTTP response after S3 PutObject persisted");
        }

        return {
          VersionId: versionId,
          ETag: stored.etag,
          ChecksumSHA256: stored.sha256Base64,
        };
      },
      getObject: async (input) => {
        const found = (this.versionsByKey.get(input.Key) ?? []).find(
          (v) => v.versionId === input.VersionId && !v.isDeleteMarker
        );
        if (!found) {
          throw new Error(`NoSuchVersion: key='${input.Key}' versionId='${input.VersionId}'`);
        }
        let body = Buffer.from(found.body);
        if (this.corruptNextReadback) {
          this.corruptNextReadback = false;
          body = Buffer.concat([body, Buffer.from("CORRUPTED")]);
        }
        const returnedVersionId = this.substituteNextVersionId ?? found.versionId;
        this.substituteNextVersionId = null;
        return {
          Body: body,
          VersionId: returnedVersionId,
          ETag: found.etag,
          ChecksumSHA256: found.sha256Base64,
        };
      },
      getObjectRetention: async (input) => {
        const found = (this.versionsByKey.get(input.Key) ?? []).find((v) => v.versionId === input.VersionId);
        if (!found) {
          throw new Error(`NoSuchVersion: ${input.VersionId}`);
        }
        return {
          Retention: {
            Mode: found.objectLockMode,
            RetainUntilDate: found.retainUntilDate,
          },
        };
      },
      listObjectVersions: async (input) => {
        const matched = (this.versionsByKey.get(input.Prefix) ?? []).filter((v) => !v.isDeleteMarker);
        return {
          Versions: matched.map((v) => ({
            Key: v.key,
            VersionId: v.versionId,
            ETag: v.etag,
          })),
        };
      },
    };
  }

  private getInnerAdapter(): AwsS3ObjectLockCheckpointArchive {
    return new AwsS3ObjectLockCheckpointArchive({
      client: this.getClientShim(),
      bucket: this.bucket,
      sseKmsKeyId: this.sseKmsKeyId,
      minRetentionDays: this.minRetentionDays,
      now: this.now,
    });
  }

  async archiveAndVerify(input: CheckpointArchivePutInput): Promise<CheckpointArchiveRecordV1> {
    const rec = await this.getInnerAdapter().archiveAndVerify(input);
    return { ...rec, provider: "local_object_lock_double" };
  }

  async findExistingVerifiedArchive(input: CheckpointArchivePutInput): Promise<CheckpointArchiveRecordV1 | null> {
    const rec = await this.getInnerAdapter().findExistingVerifiedArchive(input);
    return rec ? { ...rec, provider: "local_object_lock_double" } : null;
  }

  async verifyExistingRecord(record: CheckpointArchiveRecordV1): Promise<{ ok: boolean; reason?: string }> {
    return this.getInnerAdapter().verifyExistingRecord(record);
  }
}
