import { z } from "zod";

/**
 * Handrail canonical contract — v1.
 * Single source of truth for proposal state machine, canonical JSON, errors,
 * agent runs, organizations, and shared event/readback types.
 */

export type ULID = string;
export type UUID = string;

export const SUPPORT_TIER_VALUES = ["standard", "priority", "critical"] as const;
export type SupportTier = (typeof SUPPORT_TIER_VALUES)[number];

export const AUDIT_EVENT_PROTOCOL_V2 = "handrail.audit-event.v2" as const;
export const AUDIT_EVENT_HASH_VERSIONS = ["v1", "v2"] as const;
export type AuditEventHashVersion = (typeof AUDIT_EVENT_HASH_VERSIONS)[number];

export const SIGNING_KEY_PURPOSES = ["approval", "policy", "evidence_checkpoint"] as const;
export type SigningKeyPurpose = (typeof SIGNING_KEY_PURPOSES)[number];

export const SIGNING_KEY_STATUSES = ["active", "grace", "retired", "revoked"] as const;
export type SigningKeyStatus = (typeof SIGNING_KEY_STATUSES)[number];

// ---------------------------------------------------------------------------
// Event & readback types (consumed by @handrail/evidence)
// ---------------------------------------------------------------------------

export const ActionEventSchema = z.object({
  organizationId: z.string().uuid(),
  actionId: z.string().uuid(),
  eventId: z.string().min(1).optional(),
  actorId: z.string().min(1).optional(),
  actorRole: z.string().min(1).optional(),
  hashVersion: z.enum(AUDIT_EVENT_HASH_VERSIONS).optional(),
  seq: z.number().int().positive(),
  eventType: z.string(),
  payload: z.record(z.any()),
  prevDigest: z.string().nullable().optional(),
  eventDigest: z.string().optional(),
  createdAt: z.string().datetime(),
});
export type ActionEvent = z.infer<typeof ActionEventSchema>;

export const ActionReadbackSchema = z.object({
  target: z.string(),
  resourceId: z.string(),
  observedVersion: z.number().int().nonnegative(),
  observedSupportTier: z.enum(SUPPORT_TIER_VALUES),
  walletStatus: z.string(),
  observedAt: z.string().datetime(),
  ledgerUuid: z.string().optional(),
});
export type ActionReadback = z.infer<typeof ActionReadbackSchema>;

/**
 * Normalizes a timestamp into exact UTC RFC 3339 millisecond precision
 * (`YYYY-MM-DDTHH:mm:ss.sssZ`) so PostgreSQL `timestamptz` and SQLite TEXT
 * round-trip to byte-identical strings for cryptographic event hashing.
 */
export function normalizeAuditTimestamp(timestamp: string): string {
  if (typeof timestamp !== "string" || timestamp.trim().length === 0) {
    throw new Error("Audit timestamp must be a non-empty ISO-8601 string");
  }
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid audit timestamp: ${timestamp}`);
  }
  return new Date(ms).toISOString();
}

/**
 * Validates that a value is safely representable in canonical JSON without
 * platform-dependent serialization drift (`NaN`, `±Infinity`, `-0`, `bigint`,
 * functions, symbols, or `undefined` array entries). Undefined object properties
 * are allowed because `canonicalizeJson` omits them deterministically.
 */
export function assertCanonicalAuditValue(value: unknown, path = "$"): void {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite number at ${path} cannot be canonically hashed`);
    }
    if (Object.is(value, -0)) {
      throw new Error(`Negative zero (-0) at ${path} cannot be canonically hashed`);
    }
    return;
  }
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new Error(`Unsupported canonical JSON type (${typeof value}) at ${path}`);
  }
  if (typeof value === "undefined") {
    throw new Error(`Undefined value at ${path} cannot be canonically hashed`);
  }
  if (typeof value === "object") {
    if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
      assertCanonicalAuditValue((value as { toJSON(): unknown }).toJSON(), path);
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === undefined) {
          throw new Error(`Undefined array entry at ${path}[${i}] cannot be canonically hashed`);
        }
        assertCanonicalAuditValue(value[i], `${path}[${i}]`);
      }
      return;
    }
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      const child = obj[key];
      if (child !== undefined) {
        assertCanonicalAuditValue(child, `${path}.${key}`);
      }
    }
  }
}

/**
 * Deterministic recursive canonical JSON serialization.
 * Sorts object keys at every depth and omits undefined object properties.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonicalizeJson((value as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`).join(",")}}`;
}

export * from "./errors.js";
export * from "./change-proposal.js";
export * from "./agent-run.js";
export * from "./organizations.js";
export * from "./permissions.js";
export * from "./checkpoint.js";
export * from "./console.js";
export * from "./integrations.js";
export * from "./alerts.js";
