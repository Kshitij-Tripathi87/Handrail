import { createHash } from "node:crypto";
import {
  createDefaultAwsCredentialsProvider,
  signAwsV4Request,
  type AwsCredentialsProvider,
} from "./aws-sigv4.js";
import type { AwsKmsEd25519Client } from "./kms-signer.js";
import type { AwsS3ObjectLockClient } from "./s3-archive.js";
import type { AwsSqsFifoClient } from "./queue.js";

export interface BaseAwsHttpClientOptions {
  region: string;
  /** Optional custom endpoint override (PrivateLink VPC endpoint or local stub). */
  endpoint?: string;
  credentialsProvider?: AwsCredentialsProvider;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}>([^<]*)</${tag}>`, "i");
  const match = re.exec(xml);
  return match ? match[1].trim() : undefined;
}

function extractXmlBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "gi");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push(m[1]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Production Zero-Dep AWS KMS Ed25519 HTTP Client (JSON 1.1 + SigV4)
// ---------------------------------------------------------------------------

export class HttpAwsKmsEd25519Client implements AwsKmsEd25519Client {
  private readonly region: string;
  private readonly endpoint: string;
  private readonly credentialsProvider: AwsCredentialsProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(opts: BaseAwsHttpClientOptions) {
    if (!opts.region.trim()) throw new Error("HttpAwsKmsEd25519Client requires a non-empty AWS region");
    this.region = opts.region.trim();
    this.endpoint = (opts.endpoint ?? `https://kms.${this.region}.amazonaws.com`).replace(/\/+$/, "");
    this.credentialsProvider = opts.credentialsProvider ?? createDefaultAwsCredentialsProvider();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.now = opts.now ?? (() => new Date());
  }

  private async rpc<T>(action: string, payload: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify(payload);
    const url = `${this.endpoint}/`;
    const credentials = await this.credentialsProvider();
    const headers = signAwsV4Request({
      method: "POST",
      url,
      region: this.region,
      service: "kms",
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": `TrentService.${action}`,
      },
      body,
      credentials,
      now: this.now(),
    });
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`AWS KMS ${action} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
    return JSON.parse(text) as T;
  }

  async describeKey(input: { KeyId: string }) {
    return this.rpc<{
      KeyMetadata?: {
        KeyId?: string;
        Arn?: string;
        KeySpec?: string;
        KeyUsage?: string;
        KeyState?: string;
        SigningAlgorithms?: string[];
      };
    }>("DescribeKey", { KeyId: input.KeyId });
  }

  async getPublicKey(input: { KeyId: string }) {
    const raw = await this.rpc<{
      KeyId?: string;
      PublicKey?: string;
      KeySpec?: string;
      KeyUsage?: string;
      SigningAlgorithms?: string[];
    }>("GetPublicKey", { KeyId: input.KeyId });
    return {
      ...raw,
      PublicKey: raw.PublicKey ? new Uint8Array(Buffer.from(raw.PublicKey, "base64")) : undefined,
    };
  }

  async sign(input: {
    KeyId: string;
    Message: Uint8Array;
    MessageType: "RAW";
    SigningAlgorithm: "ED25519_SHA_512";
  }) {
    const raw = await this.rpc<{
      KeyId?: string;
      Signature?: string;
      SigningAlgorithm?: string;
    }>("Sign", {
      KeyId: input.KeyId,
      Message: Buffer.from(input.Message).toString("base64"),
      MessageType: input.MessageType,
      SigningAlgorithm: input.SigningAlgorithm,
    });
    return {
      ...raw,
      Signature: raw.Signature ? new Uint8Array(Buffer.from(raw.Signature, "base64")) : undefined,
    };
  }
}

// ---------------------------------------------------------------------------
// Production Zero-Dep AWS S3 Object Lock HTTP Client (REST XML + SigV4)
// ---------------------------------------------------------------------------

export interface HttpAwsS3ClientOptions extends BaseAwsHttpClientOptions {
  /** Force path-style URLs (`${endpoint}/${bucket}/${key}`) for VPC/local endpoints. */
  forcePathStyle?: boolean;
}

export class HttpAwsS3ObjectLockClient implements AwsS3ObjectLockClient {
  private readonly region: string;
  private readonly endpoint?: string;
  private readonly forcePathStyle: boolean;
  private readonly credentialsProvider: AwsCredentialsProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(opts: HttpAwsS3ClientOptions) {
    if (!opts.region.trim()) throw new Error("HttpAwsS3ObjectLockClient requires a non-empty AWS region");
    this.region = opts.region.trim();
    this.endpoint = opts.endpoint?.replace(/\/+$/, "");
    this.forcePathStyle = opts.forcePathStyle ?? Boolean(opts.endpoint);
    this.credentialsProvider = opts.credentialsProvider ?? createDefaultAwsCredentialsProvider();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.now = opts.now ?? (() => new Date());
  }

  private buildUrl(bucket: string, key?: string, query?: Record<string, string>): string {
    const encodedKey = key
      ? key
          .split("/")
          .map((seg) => encodeURIComponent(seg))
          .join("/")
      : "";
    const base =
      this.forcePathStyle && this.endpoint
        ? `${this.endpoint}/${encodeURIComponent(bucket)}${encodedKey ? `/${encodedKey}` : ""}`
        : `https://${bucket}.s3.${this.region}.amazonaws.com/${encodedKey}`;
    if (!query || Object.keys(query).length === 0) return base;
    const qs = Object.entries(query)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => (v === "" ? encodeURIComponent(k) : `${encodeURIComponent(k)}=${encodeURIComponent(v)}`))
      .join("&");
    return `${base}?${qs}`;
  }

  private async request(input: {
    method: "GET" | "PUT";
    bucket: string;
    key?: string;
    query?: Record<string, string>;
    headers?: Record<string, string>;
    body?: Uint8Array;
  }): Promise<Response> {
    const url = this.buildUrl(input.bucket, input.key, input.query);
    const credentials = await this.credentialsProvider();
    const signedHeaders = signAwsV4Request({
      method: input.method,
      url,
      region: this.region,
      service: "s3",
      headers: input.headers,
      body: input.body,
      credentials,
      now: this.now(),
    });
    return this.fetchImpl(url, {
      method: input.method,
      headers: signedHeaders,
      body: input.body ? Buffer.from(input.body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  async getBucketVersioning(input: { Bucket: string }): Promise<{ Status?: string }> {
    const res = await this.request({
      method: "GET",
      bucket: input.Bucket,
      query: { versioning: "" },
    });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`AWS S3 GetBucketVersioning failed (HTTP ${res.status}): ${xml.slice(0, 300)}`);
    }
    return { Status: extractXmlTag(xml, "Status") };
  }

  async getObjectLockConfiguration(input: { Bucket: string }): Promise<{
    ObjectLockConfiguration?: { ObjectLockEnabled?: string };
  }> {
    const res = await this.request({
      method: "GET",
      bucket: input.Bucket,
      query: { "object-lock": "" },
    });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`AWS S3 GetObjectLockConfiguration failed (HTTP ${res.status}): ${xml.slice(0, 300)}`);
    }
    const enabled = extractXmlTag(xml, "ObjectLockEnabled");
    return { ObjectLockConfiguration: { ObjectLockEnabled: enabled } };
  }

  async putObject(input: {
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
  }) {
    const contentMd5 = createHash("md5").update(input.Body).digest("base64");
    const res = await this.request({
      method: "PUT",
      bucket: input.Bucket,
      key: input.Key,
      headers: {
        "content-type": input.ContentType,
        "content-md5": contentMd5,
        "x-amz-checksum-algorithm": input.ChecksumAlgorithm,
        "x-amz-checksum-sha256": input.ChecksumSHA256,
        "x-amz-server-side-encryption": input.ServerSideEncryption,
        "x-amz-server-side-encryption-aws-kms-key-id": input.SSEKMSKeyId,
        "x-amz-object-lock-mode": input.ObjectLockMode,
        "x-amz-object-lock-retain-until-date": input.ObjectLockRetainUntilDate.toISOString(),
      },
      body: input.Body,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`AWS S3 PutObject failed (HTTP ${res.status}): ${body.slice(0, 300)}`);
    }
    return {
      VersionId: res.headers.get("x-amz-version-id") ?? undefined,
      ETag: res.headers.get("etag") ?? undefined,
      ChecksumSHA256: res.headers.get("x-amz-checksum-sha256") ?? undefined,
    };
  }

  async getObject(input: { Bucket: string; Key: string; VersionId: string }) {
    const res = await this.request({
      method: "GET",
      bucket: input.Bucket,
      key: input.Key,
      query: { versionId: input.VersionId },
      headers: { "x-amz-checksum-mode": "ENABLED" },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`AWS S3 GetObject(VersionId) failed (HTTP ${res.status}): ${body.slice(0, 300)}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    return {
      Body: buf,
      VersionId: res.headers.get("x-amz-version-id") ?? undefined,
      ETag: res.headers.get("etag") ?? undefined,
      ChecksumSHA256: res.headers.get("x-amz-checksum-sha256") ?? undefined,
    };
  }

  async getObjectRetention(input: { Bucket: string; Key: string; VersionId: string }) {
    const res = await this.request({
      method: "GET",
      bucket: input.Bucket,
      key: input.Key,
      query: { retention: "", versionId: input.VersionId },
    });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`AWS S3 GetObjectRetention failed (HTTP ${res.status}): ${xml.slice(0, 300)}`);
    }
    const mode = extractXmlTag(xml, "Mode");
    const retainUntil = extractXmlTag(xml, "RetainUntilDate");
    return {
      Retention: {
        Mode: mode,
        RetainUntilDate: retainUntil,
      },
    };
  }

  async listObjectVersions(input: { Bucket: string; Prefix: string }) {
    const res = await this.request({
      method: "GET",
      bucket: input.Bucket,
      query: { versions: "", prefix: input.Prefix },
    });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`AWS S3 ListObjectVersions failed (HTTP ${res.status}): ${xml.slice(0, 300)}`);
    }
    const versions = extractXmlBlocks(xml, "Version").map((block) => ({
      Key: extractXmlTag(block, "Key"),
      VersionId: extractXmlTag(block, "VersionId"),
      ETag: extractXmlTag(block, "ETag"),
    }));
    return { Versions: versions };
  }
}

// ---------------------------------------------------------------------------
// Production Zero-Dep AWS SQS FIFO HTTP Client (JSON 1.0 + SigV4)
// ---------------------------------------------------------------------------

export class HttpAwsSqsFifoClient implements AwsSqsFifoClient {
  private readonly region: string;
  private readonly endpoint?: string;
  private readonly credentialsProvider: AwsCredentialsProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(opts: BaseAwsHttpClientOptions) {
    if (!opts.region.trim()) throw new Error("HttpAwsSqsFifoClient requires a non-empty AWS region");
    this.region = opts.region.trim();
    this.endpoint = opts.endpoint?.replace(/\/+$/, "");
    this.credentialsProvider = opts.credentialsProvider ?? createDefaultAwsCredentialsProvider();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.now = opts.now ?? (() => new Date());
  }

  private async rpc<T>(action: string, payload: Record<string, unknown>, queueUrl: string): Promise<T> {
    const targetEndpoint = this.endpoint ?? new URL(queueUrl).origin;
    const url = `${targetEndpoint}/`;
    const body = JSON.stringify(payload);
    const credentials = await this.credentialsProvider();
    const headers = signAwsV4Request({
      method: "POST",
      url,
      region: this.region,
      service: "sqs",
      headers: {
        "content-type": "application/x-amz-json-1.0",
        "x-amz-target": `AmazonSQS.${action}`,
      },
      body,
      credentials,
      now: this.now(),
    });
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`AWS SQS ${action} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  async sendMessage(input: {
    QueueUrl: string;
    MessageBody: string;
    MessageGroupId: string;
    MessageDeduplicationId: string;
  }) {
    return this.rpc<{ MessageId?: string }>("SendMessage", input, input.QueueUrl);
  }

  async receiveMessage(input: {
    QueueUrl: string;
    MaxNumberOfMessages: number;
    VisibilityTimeout?: number;
    AttributeNames?: string[];
  }) {
    return this.rpc<{
      Messages?: Array<{
        MessageId?: string;
        ReceiptHandle?: string;
        Body?: string;
        Attributes?: Record<string, string>;
      }>;
    }>("ReceiveMessage", input, input.QueueUrl);
  }

  async deleteMessage(input: { QueueUrl: string; ReceiptHandle: string }) {
    return this.rpc<Record<string, unknown>>("DeleteMessage", input, input.QueueUrl);
  }
}
