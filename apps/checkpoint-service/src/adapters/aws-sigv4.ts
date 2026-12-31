import { createHash, createHmac } from "node:crypto";

/**
 * Zero-dependency AWS Signature Version 4 (SigV4) request signer and credential resolver
 * built exclusively on Node 24 `node:crypto` + `fetch`.
 *
 * Credential resolution order:
 *   1. Explicit static credentials passed in options
 *   2. Environment variables (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`)
 *   3. ECS Task Role (`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` or `AWS_CONTAINER_CREDENTIALS_FULL_URI`)
 *   4. EC2 IMDSv2 (`http://169.254.169.254/latest/api/token`)
 */

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiresAtMs?: number;
}

export type AwsCredentialsProvider = () => Promise<AwsCredentials>;

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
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
      if (service === "s3") {
        return rfc3986Encode(decodeURIComponent(seg));
      }
      return rfc3986Encode(rfc3986Encode(decodeURIComponent(seg)));
    })
    .join("/");
}

function buildCanonicalQueryString(searchParams: URLSearchParams): string {
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of searchParams.entries()) {
    pairs.push([rfc3986Encode(k), rfc3986Encode(v)]);
  }
  pairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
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

  const normalizedHeaders = new Map<string, string>();
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const lk = k.trim().toLowerCase();
    if (!lk) continue;
    normalizedHeaders.set(lk, v.trim().replace(/\s+/g, " "));
  }
  normalizedHeaders.set("host", parsedUrl.host);
  normalizedHeaders.set("x-amz-date", amzDate);
  normalizedHeaders.set("x-amz-content-sha256", payloadHash);
  if (input.credentials.sessionToken) {
    normalizedHeaders.set("x-amz-security-token", input.credentials.sessionToken);
  }

  const sortedHeaderKeys = Array.from(normalizedHeaders.keys()).sort();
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

/**
 * Creates a cached AWS credentials provider suitable for ECS Fargate tasks, EC2 IMDSv2,
 * or static environment credentials.
 */
export function createDefaultAwsCredentialsProvider(options: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
} = {}): AwsCredentialsProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  let cached: AwsCredentials | null = null;

  return async (): Promise<AwsCredentials> => {
    const currentMs = now();
    if (cached && (!cached.expiresAtMs || cached.expiresAtMs - 60_000 > currentMs)) {
      return cached;
    }

    const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
    if (accessKeyId && secretAccessKey) {
      cached = {
        accessKeyId,
        secretAccessKey,
        sessionToken: env.AWS_SESSION_TOKEN?.trim() || undefined,
      };
      return cached;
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
      cached = {
        accessKeyId: data.AccessKeyId,
        secretAccessKey: data.SecretAccessKey,
        sessionToken: data.Token,
        expiresAtMs: data.Expiration ? Date.parse(data.Expiration) : currentMs + 300_000,
      };
      return cached;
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
    cached = {
      accessKeyId: data.AccessKeyId,
      secretAccessKey: data.SecretAccessKey,
      sessionToken: data.Token,
      expiresAtMs: data.Expiration ? Date.parse(data.Expiration) : currentMs + 300_000,
    };
    return cached;
  };
}
