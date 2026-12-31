import { createHash, createHmac } from "node:crypto";

/**
 * Zero-dependency AWS Signature Version 4 (SigV4) request signer and credential resolver
 * built exclusively on Node 24 `node:crypto` + `fetch`.
 *
 * Security & correctness invariants:
 *   - Strict ASCII/UTF-8 byte-order sorting for canonical query parameters and signed headers
 *     (never locale-dependent `localeCompare`).
 *   - Exact AWS SigV4 URI canonicalization: single RFC 3986 encoding for S3, double encoding
 *     for non-S3 services, safe fallback on literal `%`.
 *   - Includes `x-amz-content-sha256` automatically for S3 (and optionally for any service).
 *   - Coalesces concurrent ECS/IMDSv2 credential refreshes into a single in-flight request
 *     and supports explicit `forceRefresh` invalidation on `ExpiredTokenException`.
 */

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiresAtMs?: number;
}

export type AwsCredentialsProvider = (options?: { forceRefresh?: boolean }) => Promise<AwsCredentials>;

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 10).replace(/-/g, "");
  const timeStamp = iso.slice(11, 19).replace(/:/g, "");
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

function buildCanonicalUri(pathname: string, service: string): string {
  if (!pathname || pathname === "/") return "/";
  const segments = pathname.split("/");
  // S3 uses single URI-encoding of path segments; other AWS services double-encode segments.
  return segments
    .map((seg) => {
      const decoded = safeDecodeSegment(seg);
      if (service === "s3") {
        return rfc3986Encode(decoded);
      }
      return rfc3986Encode(rfc3986Encode(decoded));
    })
    .join("/");
}

function buildCanonicalQueryString(searchParams: URLSearchParams): string {
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of searchParams.entries()) {
    pairs.push([rfc3986Encode(k), rfc3986Encode(v)]);
  }
  pairs.sort((a, b) => {
    const keyCmp = compareAscii(a[0], b[0]);
    return keyCmp !== 0 ? keyCmp : compareAscii(a[1], b[1]);
  });
  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

export interface SignAwsV4Input {
  method: string;
  url: string;
  region: string;
  service: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  credentials: AwsCredentials;
  now?: Date;
  /** Defaults to `true` for S3 (required by AWS S3) and `false` for other services (matches AWS SDKs). */
  includeContentSha256Header?: boolean;
}

export function signAwsV4Request(input: SignAwsV4Input): Record<string, string> {
  const parsedUrl = new URL(input.url);
  const method = input.method.toUpperCase();
  const now = input.now ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const payloadBytes =
    input.body === undefined
      ? Buffer.alloc(0)
      : typeof input.body === "string"
        ? Buffer.from(input.body, "utf8")
        : Buffer.from(input.body);
  const payloadHash = sha256Hex(payloadBytes);
  const includeContentSha256 = input.includeContentSha256Header ?? input.service === "s3";

  const normalizedHeaders = new Map<string, string>();
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const lk = k.trim().toLowerCase();
    if (!lk) continue;
    normalizedHeaders.set(lk, v.trim().replace(/\s+/g, " "));
  }
  normalizedHeaders.set("host", parsedUrl.host);
  normalizedHeaders.set("x-amz-date", amzDate);
  if (includeContentSha256) {
    normalizedHeaders.set("x-amz-content-sha256", payloadHash);
  }
  if (input.credentials.sessionToken) {
    normalizedHeaders.set("x-amz-security-token", input.credentials.sessionToken);
  }

  const sortedHeaderKeys = Array.from(normalizedHeaders.keys()).sort(compareAscii);
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${normalizedHeaders.get(k)}\n`).join("");
  const signedHeaders = sortedHeaderKeys.join(";");

  const canonicalRequest = [
    method,
    buildCanonicalUri(parsedUrl.pathname, input.service),
    buildCanonicalQueryString(parsedUrl.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmacSha256(`AWS4${input.credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const out: Record<string, string> = {};
  for (const [k, v] of normalizedHeaders.entries()) {
    if (k === "host") continue; // fetch sets Host automatically from URL
    out[k] = v;
  }
  out["authorization"] =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

function parseExpirationMs(raw: string | undefined, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

/**
 * Creates a cached AWS credentials provider suitable for ECS Fargate tasks, EC2 IMDSv2,
 * or static environment credentials. Coalesces concurrent refreshes into one in-flight call.
 */
export function createDefaultAwsCredentialsProvider(options: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  refreshBufferMs?: number;
} = {}): AwsCredentialsProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const refreshBufferMs = options.refreshBufferMs ?? 60_000;
  let cached: AwsCredentials | null = null;
  let inflightRefresh: Promise<AwsCredentials> | null = null;

  const loadFreshCredentials = async (): Promise<AwsCredentials> => {
    const currentMs = now();
    const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
    if (accessKeyId && secretAccessKey) {
      return {
        accessKeyId,
        secretAccessKey,
        sessionToken: env.AWS_SESSION_TOKEN?.trim() || undefined,
      };
    }

    const relUri = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI?.trim();
    const fullUri = env.AWS_CONTAINER_CREDENTIALS_FULL_URI?.trim();
    if (relUri || fullUri) {
      const targetUrl = relUri ? `http://169.254.170.2${relUri}` : fullUri!;
      const headers: Record<string, string> = {};
      if (env.AWS_CONTAINER_AUTHORIZATION_TOKEN?.trim()) {
        headers.authorization = env.AWS_CONTAINER_AUTHORIZATION_TOKEN.trim();
      }
      const res = await fetchImpl(targetUrl, { headers, signal: AbortSignal.timeout(5_000) });
      if (!res.ok) {
        throw new Error(`ECS container credentials request failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        AccessKeyId?: string;
        SecretAccessKey?: string;
        Token?: string;
        Expiration?: string;
      };
      if (!data.AccessKeyId || !data.SecretAccessKey) {
        throw new Error("ECS container credentials payload missing AccessKeyId or SecretAccessKey");
      }
      return {
        accessKeyId: data.AccessKeyId,
        secretAccessKey: data.SecretAccessKey,
        sessionToken: data.Token,
        expiresAtMs: parseExpirationMs(data.Expiration, currentMs + 300_000),
      };
    }

    // Fallback: EC2 IMDSv2
    const tokenRes = await fetchImpl("http://169.254.169.254/latest/api/token", {
      method: "PUT",
      headers: { "x-aws-ec2-metadata-token-ttl-seconds": "21600" },
      signal: AbortSignal.timeout(2_000),
    });
    if (!tokenRes.ok) {
      throw new Error("AWS credentials not found in environment, ECS container endpoint, or EC2 IMDSv2");
    }
    const imdsToken = (await tokenRes.text()).trim();
    const roleRes = await fetchImpl("http://169.254.169.254/latest/meta-data/iam/security-credentials/", {
      headers: { "x-aws-ec2-metadata-token": imdsToken },
      signal: AbortSignal.timeout(2_000),
    });
    if (!roleRes.ok) {
      throw new Error(`EC2 IMDSv2 role lookup failed (HTTP ${roleRes.status})`);
    }
    const roleName = (await roleRes.text()).trim().split(/\r?\n/)[0]?.trim();
    if (!roleName) {
      throw new Error("EC2 IMDSv2 returned no IAM instance profile role");
    }
    const credsRes = await fetchImpl(
      `http://169.254.169.254/latest/meta-data/iam/security-credentials/${encodeURIComponent(roleName)}`,
      {
        headers: { "x-aws-ec2-metadata-token": imdsToken },
        signal: AbortSignal.timeout(2_000),
      }
    );
    if (!credsRes.ok) {
      throw new Error(`EC2 IMDSv2 credentials lookup failed (HTTP ${credsRes.status})`);
    }
    const data = (await credsRes.json()) as {
      AccessKeyId?: string;
      SecretAccessKey?: string;
      Token?: string;
      Expiration?: string;
    };
    if (!data.AccessKeyId || !data.SecretAccessKey) {
      throw new Error("EC2 IMDSv2 credentials payload missing AccessKeyId or SecretAccessKey");
    }
    return {
      accessKeyId: data.AccessKeyId,
      secretAccessKey: data.SecretAccessKey,
      sessionToken: data.Token,
      expiresAtMs: parseExpirationMs(data.Expiration, currentMs + 300_000),
    };
  };

  return async (reqOpts?: { forceRefresh?: boolean }): Promise<AwsCredentials> => {
    const force = Boolean(reqOpts?.forceRefresh);
    const currentMs = now();
    if (!force && cached && (!cached.expiresAtMs || cached.expiresAtMs - refreshBufferMs > currentMs)) {
      return cached;
    }
    if (force) {
      cached = null;
    }
    if (!inflightRefresh) {
      inflightRefresh = loadFreshCredentials()
        .then((fresh) => {
          cached = fresh;
          return fresh;
        })
        .finally(() => {
          inflightRefresh = null;
        });
    }
    return inflightRefresh;
  };
}
