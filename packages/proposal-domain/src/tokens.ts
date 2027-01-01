import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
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

export function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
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

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
    (a === 169 && b === 254) || // Link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // Benchmarking
    a >= 224 // Multicast / reserved
  );
}

export function isBlockedSsrfHost(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    return true;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return isPrivateIpv4(host);
  }
  // IPv6 loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), NAT64 (64:ff9b::/96)
  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:0" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  if (/^(fc|fd|fe[89ab]|ff)/i.test(host) || host.startsWith("64:ff9b:")) {
    return true;
  }
  // IPv4-mapped IPv6 (both dotted ::ffff:127.0.0.1 and WHATWG hex ::ffff:7f00:1 / ::ffff:a9fe:a9fe)
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
  if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateIpv4(ipv4);
  }
  return false;
}

export function validateWebhookUrl(rawUrl: string, allowLoopback = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HandrailError("INVALID_REQUEST", "Invalid webhook URL");
  }

  if (parsed.username || parsed.password) {
    throw new HandrailError("INVALID_REQUEST", "Webhook URL must not embed credentials");
  }

  if (parsed.protocol !== "https:" && !(allowLoopback && parsed.protocol === "http:")) {
    throw new HandrailError("INVALID_REQUEST", "Webhook destination must use HTTPS");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!allowLoopback && isBlockedSsrfHost(host)) {
    throw new HandrailError("FORBIDDEN", `Webhook destination host '${host}' is blocked by SSRF policy`);
  }
  return parsed;
}

const SECRET_ENVELOPE_PREFIX = "enc_v1:";

/**
 * Authenticated AES-256-GCM encryption for stored per-organization secrets (e.g. OIDC client secrets).
 * Fails closed in NODE_ENV=production if key material is missing or under 32 chars.
 */
export function encryptSecretEnvelope(plaintext: string, rawKey: string | undefined): string {
  const keyText = rawKey?.trim() ?? "";
  if (keyText.length < 32 || INSECURE_DEFAULTS.has(keyText)) {
    if (process.env.NODE_ENV === "production") {
      throw new HandrailError(
        "POLICY_UNAVAILABLE",
        "HANDRAIL_OIDC_SECRET_ENCRYPTION_KEY (>=32 chars) is required in production to persist encrypted OIDC client secrets"
      );
    }
  }
  const effectiveKeyText =
    keyText.length >= 32
      ? keyText
      : "handrail-local-dev-only-oidc-secret-encryption-key-not-for-prod";
  const key = createHash("sha256").update(effectiveKeyText, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SECRET_ENVELOPE_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptSecretEnvelope(envelope: string, rawKey: string | undefined): string {
  if (!envelope.startsWith(SECRET_ENVELOPE_PREFIX)) {
    throw new HandrailError("INTERNAL_ERROR", "Malformed encrypted secret envelope");
  }
  const keyText = rawKey?.trim() ?? "";
  if (keyText.length < 32 && process.env.NODE_ENV === "production") {
    throw new HandrailError(
      "POLICY_UNAVAILABLE",
      "HANDRAIL_OIDC_SECRET_ENCRYPTION_KEY is required in production to decrypt OIDC client secrets"
    );
  }
  const effectiveKeyText =
    keyText.length >= 32
      ? keyText
      : "handrail-local-dev-only-oidc-secret-encryption-key-not-for-prod";
  const parts = envelope.slice(SECRET_ENVELOPE_PREFIX.length).split(".");
  if (parts.length !== 3) {
    throw new HandrailError("INTERNAL_ERROR", "Malformed encrypted secret envelope parts");
  }
  const [ivB64, tagB64, ctB64] = parts;
  const key = createHash("sha256").update(effectiveKeyText, "utf8").digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
}
