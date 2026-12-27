import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { HandrailError } from "@handrail/contracts";

const TOKEN_PREFIX = "hr_ag_";
const DELEGATION_PREFIX = "hr_del_";
const EDGE_PREFIX = "hr_edg_";

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateAgentToken(keyId?: string): {
  token: string;
  keyId: string;
  tokenHash: string;
} {
  const kid = keyId ?? randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${TOKEN_PREFIX}${kid}_${secret}`;
  return {
    token,
    keyId: kid,
    tokenHash: hashToken(token),
  };
}

export function generateDelegationToken(keyId?: string): {
  token: string;
  keyId: string;
  tokenHash: string;
} {
  const kid = keyId ?? randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${DELEGATION_PREFIX}${kid}_${secret}`;
  return {
    token,
    keyId: kid,
    tokenHash: hashToken(token),
  };
}

export function generateEdgeToken(keyId?: string): {
  token: string;
  keyId: string;
  tokenHash: string;
} {
  const kid = keyId ?? randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${EDGE_PREFIX}${kid}_${secret}`;
  return {
    token,
    keyId: kid,
    tokenHash: hashToken(token),
  };
}

export function parseEdgeToken(raw: string): { keyId: string; token: string } | null {
  if (!raw.startsWith(EDGE_PREFIX)) return null;
  const rest = raw.slice(EDGE_PREFIX.length);
  const sep = rest.indexOf("_");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const keyId = rest.slice(0, sep);
  if (!/^[a-zA-Z0-9-]+$/.test(keyId)) return null;
  return { keyId, token: raw };
}

export function parseAgentToken(raw: string): { keyId: string; token: string } | null {
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const rest = raw.slice(TOKEN_PREFIX.length);
  const sep = rest.indexOf("_");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const keyId = rest.slice(0, sep);
  if (!/^[a-zA-Z0-9-]+$/.test(keyId)) return null;
  return { keyId, token: raw };
}

export function parseDelegationToken(raw: string): { keyId: string; token: string } | null {
  if (!raw.startsWith(DELEGATION_PREFIX)) return null;
  const rest = raw.slice(DELEGATION_PREFIX.length);
  const sep = rest.indexOf("_");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const keyId = rest.slice(0, sep);
  if (!/^[a-zA-Z0-9-]+$/.test(keyId)) return null;
  return { keyId, token: raw };
}

export function verifyTokenHash(raw: string, expectedHashHex: string): boolean {
  const actual = Buffer.from(hashToken(raw), "hex");
  const expected = Buffer.from(expectedHashHex, "hex");
  if (actual.length === 0 || actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

const INSECURE_DEFAULTS = new Set([
  "dev-secret-change-in-prod",
  "dev-csrf-change-in-prod",
  "local-dev-cookie-secret-do-not-use-in-prod",
  "local-dev-csrf-secret-do-not-use-in-prod",
  "test-cookie-secret-do-not-use-in-prod",
  "test-csrf-secret-do-not-use-in-prod",
  "changeme",
  "secret",
]);

export function resolveSecretValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const filePath = env[`${key}_FILE`];
  if (filePath && filePath.trim().length > 0) {
    const raw = readFileSync(filePath.trim(), "utf8").trim();
    if (raw.length > 0) return raw;
  }
  const direct = env[key];
  return direct && direct.trim().length > 0 ? direct.trim() : undefined;
}

/**
 * INV-5: Production deployments fail fast at startup if required secrets or
 * durable PostgreSQL config are missing, use SQLite, or match dev defaults.
 */
export function assertProductionSecretsSafe(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV !== "production") return;
  if (env.HANDRAIL_CP_SQLITE_PATH && env.HANDRAIL_CP_SQLITE_PATH.trim().length > 0) {
    throw new Error("Startup aborted (INV-5): HANDRAIL_CP_SQLITE_PATH is forbidden in NODE_ENV=production; configure PostgreSQL DATABASE_URL");
  }
  const dbUrl = resolveSecretValue(env, "DATABASE_URL");
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) {
    throw new Error("Startup aborted (INV-5): PostgreSQL DATABASE_URL (or DATABASE_URL_FILE) is required in NODE_ENV=production");
  }
  if (/handrail_cp_dev_only|@localhost:5432\/handrail$/i.test(dbUrl)) {
    throw new Error("Startup aborted (INV-5): insecure development DATABASE_URL is forbidden in NODE_ENV=production");
  }
  const required = ["COOKIE_SECRET", "CSRF_SECRET", "HANDRAIL_SIGNING_PRIVATE_KEY", "HANDRAIL_SIGNING_PUBLIC_KEY"];
  for (const key of required) {
    const val = resolveSecretValue(env, key);
    if (!val || val.length < 32 || INSECURE_DEFAULTS.has(val) || /do-not-use-in-prod/i.test(val)) {
      throw new Error(`Startup aborted (INV-5): insecure or missing ${key} in NODE_ENV=production`);
    }
  }
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  consume(key: string, nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    const prev = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= this.maxRequests) {
      throw new HandrailError("RATE_LIMITED", "Rate limit exceeded; retry with backoff using the same Idempotency-Key");
    }
    prev.push(nowMs);
    this.buckets.set(key, prev);
  }
}

const PRIVATE_IP_RE =
  /^(127\.|10\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.|localhost$|::1$|fe80:|fc|fd)/i;

export function validateWebhookUrl(rawUrl: string, allowLoopback = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HandrailError("INVALID_REQUEST", "Invalid webhook URL");
  }

  if (parsed.protocol !== "https:" && !(allowLoopback && parsed.protocol === "http:")) {
    throw new HandrailError("INVALID_REQUEST", "Webhook destination must use HTTPS");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!allowLoopback && PRIVATE_IP_RE.test(host)) {
    throw new HandrailError("FORBIDDEN", `Webhook destination host '${host}' is blocked by SSRF policy`);
  }
  return parsed;
}
