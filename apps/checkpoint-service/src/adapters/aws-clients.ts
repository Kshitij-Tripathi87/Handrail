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
  maxRetries?: number;
  baseRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const DEFAULT_SLEEP = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const EXPIRED_TOKEN_PATTERN = /(ExpiredToken|ExpiredTokenException|RequestExpired)/i;
const TRANSIENT_AWS_ERROR_PATTERN =
  /(ThrottlingException|Throttling|SlowDown|RequestLimitExceeded|ServiceUnavailable|InternalFailure)/i;

function unescapeXml(val: string): string {
  return val
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}>([^<]*)</${tag}>`, "i");
  const match = re.exec(xml);
  return match ? unescapeXml(match[1].trim()) : undefined;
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

interface SignedAwsFetchInput {
  method: "GET" | "PUT" | "POST" | "DELETE";
  url: string;
  region: string;
  service: "kms" | "s3" | "sqs";
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  credentialsProvider: AwsCredentialsProvider;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  maxRetries: number;
  baseRetryDelayMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
}

/**
 * Executes a SigV4-signed AWS HTTP call with bounded exponential backoff retry,
 * fresh timestamp re-signing on every attempt, and automatic credential invalidation
 * when AWS reports an expired session token.
 */
async function executeAwsHttpWithRetry(input: SignedAwsFetchInput): Promise<{
  status: number;
  ok: boolean;
  headers: Headers;
  bytes: Uint8Array;
  text: () => string;
}> {
  let forceRefresh = false;
  let lastError: unknown;

  for (let attempt = 0; attempt <= input.maxRetries; attempt += 1) {
    const credentials = await input.credentialsProvider({ forceRefresh });
    forceRefresh = false;

    const signedHeaders = signAwsV4Request({
      method: input.method,
      url: input.url,
      region: input.region,
      service: input.service,
      headers: input.headers,
      body: input.body,
      credentials,
      now: input.now(),
    });

    const fetchBody =
      input.body === undefined
        ? undefined
        : typeof input.body === "string"
          ? input.body
          : Buffer.from(input.body);

    try {
      const res = await input.fetchImpl(input.url, {
        method: input.method,
        headers: signedHeaders,
        body: fetchBody,
        signal: AbortSignal.timeout(input.timeoutMs),
      });
      const bytes = new Uint8Array(await res.arrayBuffer());
      const decodeText = () => Buffer.from(bytes).toString("utf8");

      if (res.ok) {
        return { status: res.status, ok: true, headers: res.headers, bytes, text: decodeText };
      }

      const bodyPreview = decodeText().slice(0, 512);
      const isLastAttempt = attempt >= input.maxRetries;

      if ((res.status === 400 || res.status === 403) && EXPIRED_TOKEN_PATTERN.test(bodyPreview) && !isLastAttempt) {
        forceRefresh = true;
        await input.sleep(Math.min(1_000, input.baseRetryDelayMs));
        continue;
      }

      if (
        (RETRYABLE_HTTP_STATUSES.has(res.status) || TRANSIENT_AWS_ERROR_PATTERN.test(bodyPreview)) &&
        !isLastAttempt
      ) {
        const delayMs = Math.min(5_000, input.baseRetryDelayMs * 2 ** attempt);
        await input.sleep(delayMs);
        continue;
      }

      return { status: res.status, ok: false, headers: res.headers, bytes, text: decodeText };
    } catch (err) {
      lastError = err;
      if (attempt >= input.maxRetries) {
        throw err;
      }
      const delayMs = Math.min(5_000, input.baseRetryDelayMs * 2 ** attempt);
      await input.sleep(delayMs);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "AWS HTTP request failed"));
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
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  constructor(opts: BaseAwsHttpClientOptions) {
    if (!opts.region.trim()) throw new Error("HttpAwsKmsEd25519Client requires a non-empty AWS region");
    this.region = opts.region.trim();
    this.endpoint = (opts.endpoint ?? `https://kms.${this.region}.amazonaws.com`).replace(/\/+$/, "");
    this.credentialsProvider = opts.credentialsProvider ?? createDefaultAwsCredentialsProvider();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseRetryDelayMs = opts.baseRetryDelayMs ?? 150;
    this.sleep = opts.sleep ?? DEFAULT_SLEEP;
    this.now = opts.now ?? (() => new Date());
  }

  private async rpc<T>(action: string, payload: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify(payload);
    const url = `${this.endpoint}/`;
    const res = await executeAwsHttpWithRetry({
      method: "POST",
      url,
      region: this.region,
      service: "kms",
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": `TrentService.${action}`,
      },
      body,
      credentialsProvider: this.credentialsProvider,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      baseRetryDelayMs: this.baseRetryDelayMs,
      sleep: this.sleep,
      now: this.now,
    });
    const text = res.text();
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
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  constructor(opts: HttpAwsS3ClientOptions) {
    if (!opts.region.trim()) throw new Error("HttpAwsS3ObjectLockClient requires a non-empty AWS region");
    this.region = opts.region.trim();
    this.endpoint = opts.endpoint?.replace(/\/+$/, "");
    this.forcePathStyle = opts.forcePathStyle ?? Boolean(opts.endpoint);
    this.credentialsProvider = opts.credentialsProvider ?? createDefaultAwsCredentialsProvider();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseRetryDelayMs = opts.baseRetryDelayMs ?? 150;
    this.sleep = opts.sleep ?? DEFAULT_SLEEP;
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
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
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
  }) {
    const url = this.buildUrl(input.bucket, input.key, input.query);
    return executeAwsHttpWithRetry({
      method: input.method,
      url,
      region: this.region,
      service: "s3",
      headers: input.headers,
      body: input.body,
      credentialsProvider: this.credentialsProvider,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      baseRetryDelayMs: this.baseRetryDelayMs,
      sleep: this.sleep,
      now: this.now,
    });
  }

  async getBucketVersioning(input: { Bucket: string }): Promise<{ Status?: string }> {
    const res = await this.request({
      method: "GET",
      bucket: input.Bucket,
      query: { versioning: "" },
    });
    const xml = res.text();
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
    const xml = res.text();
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
      throw new Error(`AWS S3 PutObject failed (HTTP ${res.status}): ${res.text().slice(0, 300)}`);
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
      throw new Error(`AWS S3 GetObject(VersionId) failed (HTTP ${res.status}): ${res.text().slice(0, 300)}`);
    }
    return {
      Body: res.bytes,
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
    const xml = res.text();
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
    const xml = res.text();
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
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  constructor(opts: BaseAwsHttpClientOptions) {
    if (!opts.region.trim()) throw new Error("HttpAwsSqsFifoClient requires a non-empty AWS region");
    this.region = opts.region.trim();
    this.endpoint = opts.endpoint?.replace(/\/+$/, "");
    this.credentialsProvider = opts.credentialsProvider ?? createDefaultAwsCredentialsProvider();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseRetryDelayMs = opts.baseRetryDelayMs ?? 150;
    this.sleep = opts.sleep ?? DEFAULT_SLEEP;
    this.now = opts.now ?? (() => new Date());
  }

  private async rpc<T>(action: string, payload: Record<string, unknown>, queueUrl: string): Promise<T> {
    const targetEndpoint = this.endpoint ?? new URL(queueUrl).origin;
    const url = `${targetEndpoint}/`;
    const body = JSON.stringify(payload);
    const res = await executeAwsHttpWithRetry({
      method: "POST",
      url,
      region: this.region,
      service: "sqs",
      headers: {
        "content-type": "application/x-amz-json-1.0",
        "x-amz-target": `AmazonSQS.${action}`,
      },
      body,
      credentialsProvider: this.credentialsProvider,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      baseRetryDelayMs: this.baseRetryDelayMs,
      sleep: this.sleep,
      now: this.now,
    });
    const text = res.text();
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
