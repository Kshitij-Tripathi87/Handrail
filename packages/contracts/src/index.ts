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

// ---------------------------------------------------------------------------
// Event & readback types (consumed by @handrail/evidence)
// ---------------------------------------------------------------------------

export const ActionEventSchema = z.object({
  organizationId: z.string().uuid(),
  actionId: z.string().uuid(),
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
