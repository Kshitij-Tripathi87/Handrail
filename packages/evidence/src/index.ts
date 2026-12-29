/**
 * Handrail evidence package — canonical events (v1 legacy + v2 metadata-bound),
 * receipt export, integrity verifier (ADR-015).
 *
 * IMPORTANT: A locally controlled hash chain does not prevent privileged rewriting
 * or truncation of the unanchored tail. State this limitation honestly wherever
 * evidence is displayed. Independent checkpoint storage and access controls are
 * required for meaningful tamper detection.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  assertCanonicalAuditValue,
  AUDIT_EVENT_PROTOCOL_V2,
  canonicalizeJson,
  normalizeAuditTimestamp,
  type ActionEvent,
  type ActionReadback,
  type AuditEventHashVersion,
} from "@handrail/contracts";

// ---------------------------------------------------------------------------
// Digest computation
// ---------------------------------------------------------------------------

/** SHA-256 of a JSON-serializable value. Deterministic recursive key order. */
export function computeDigest(value: unknown): string {
  const normalized = canonicalizeJson(value);
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

/** HMAC-SHA256 for legacy internal checkpoint signing (deprecated for customer verification per ADR-015). */
export function computeHmac(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

export interface AuditEventV1DigestInput {
  seq: number;
  eventType: string;
  payload: Record<string, unknown>;
  prevDigest: string | null;
  createdAt: string;
}

export interface AuditEventV2DigestInput {
  tenantId: string;
  aggregateId: string;
  eventId: string;
  sequence: number;
  eventType: string;
  actorId: string;
  actorRole: string;
  payload: Record<string, unknown>;
  previousDigest: string | null;
  occurredAt: string;
}

/** Legacy v1 event digest preserved strictly for pre-ADR-015 rows and exports. */
export function computeAuditEventDigestV1(input: AuditEventV1DigestInput): string {
  return computeDigest({
    seq: input.seq,
    eventType: input.eventType,
    payload: input.payload,
    prevDigest: input.prevDigest,
    createdAt: input.createdAt,
  });
}

/**
 * Canonical v2 event digest (ADR-015, `handrail.audit-event.v2`).
 * Cryptographically binds protocol version, tenantId, aggregateId, eventId,
 * actorId, actorRole, sequence, previousDigest, payload, and UTC ms timestamp.
 */
export function computeAuditEventDigestV2(input: AuditEventV2DigestInput): string {
  if (
    !input.tenantId ||
    !input.aggregateId ||
    !input.eventId ||
    !input.eventType ||
    !input.actorId ||
    !input.actorRole
  ) {
    throw new Error(
      "handrail.audit-event.v2 requires non-empty tenantId, aggregateId, eventId, eventType, actorId, and actorRole"
    );
  }
  if (!Number.isInteger(input.sequence) || input.sequence < 1) {
    throw new Error(`Invalid audit event sequence: ${input.sequence}`);
  }
  if (input.sequence === 1 && input.previousDigest !== null) {
    throw new Error("Genesis audit event (sequence 1) must have null previousDigest");
  }
  if (input.sequence > 1 && !input.previousDigest) {
    throw new Error(`Chained audit event (sequence ${input.sequence}) requires non-empty previousDigest`);
  }
  const occurredAt = normalizeAuditTimestamp(input.occurredAt);
  assertCanonicalAuditValue(input.payload, "$.payload");
  return computeDigest({
    protocol: AUDIT_EVENT_PROTOCOL_V2,
    tenantId: input.tenantId,
    aggregateId: input.aggregateId,
    eventId: input.eventId,
    sequence: input.sequence,
    eventType: input.eventType,
    actorId: input.actorId,
    actorRole: input.actorRole,
    payload: input.payload,
    previousDigest: input.previousDigest,
    occurredAt,
  });
}

// ---------------------------------------------------------------------------
// Event chain
// ---------------------------------------------------------------------------

export interface ChainLink {
  seq: number;
  eventType: string;
  eventDigest: string;
  prevDigest: string | null;
  hashVersion?: AuditEventHashVersion;
  /** RFC 3339 UTC */
  createdAt: string;
}

export interface DetailedChainVerificationResult {
  valid: boolean;
  brokenAt?: number;
  reason?: string;
  hashVersions: AuditEventHashVersion[];
  legacyV1Count: number;
  v2Count: number;
}

/**
 * Build a chain from ordered action events.
 * Supports legacy v1 events (when `hashVersion` is omitted or `'v1'`) and
 * metadata-bound v2 events (`hashVersion === 'v2'`). Rejects v2 -> v1 downgrades.
 */
export function buildEventChain(events: ActionEvent[]): ChainLink[] {
  let prevDigest: string | null = null;
  let seenV2 = false;
  return events.map((event) => {
    const version: AuditEventHashVersion = event.hashVersion ?? "v1";
    if (seenV2 && version === "v1") {
      throw new Error(`Protocol downgrade from v2 to v1 is forbidden (seq ${event.seq})`);
    }
    if (version === "v2") {
      seenV2 = true;
    }
    const eventDigest =
      version === "v2"
        ? computeAuditEventDigestV2({
            tenantId: event.organizationId,
            aggregateId: event.actionId,
            eventId: event.eventId ?? "",
            sequence: event.seq,
            eventType: event.eventType,
            actorId: event.actorId ?? "",
            actorRole: event.actorRole ?? "",
            payload: event.payload,
            previousDigest: prevDigest,
            occurredAt: event.createdAt,
          })
        : computeAuditEventDigestV1({
            seq: event.seq,
            eventType: event.eventType,
            payload: event.payload,
            prevDigest,
            createdAt: event.createdAt,
          });
    const link: ChainLink = {
      seq: event.seq,
      eventType: event.eventType,
      eventDigest,
      prevDigest,
      ...(event.hashVersion ? { hashVersion: version } : {}),
      createdAt: event.createdAt,
    };
    prevDigest = eventDigest;
    return link;
  });
}

/**
 * Verify chain integrity with full ADR-015 v1/v2 protocol checks:
 * - Contiguous 1-based sequence numbers and `prevDigest` continuity
 * - Monotonic protocol upgrades only (rejects v2 -> v1 downgrades)
 * - Full metadata binding (`organizationId`, `actionId`, `eventId`, `actorId`, `actorRole`) for v2 events
 * - Consistent tenant/aggregate identity across all v2 events in the chain
 */
export function verifyEventChainDetailed(events: ActionEvent[]): DetailedChainVerificationResult {
  let prevDigest: string | null = null;
  let expectedSeq = 1;
  let seenV2 = false;
  let expectedTenantId: string | null = null;
  let expectedAggregateId: string | null = null;
  let legacyV1Count = 0;
  let v2Count = 0;
  const seenVersions = new Set<AuditEventHashVersion>();

  for (const event of events) {
    const version: AuditEventHashVersion = event.hashVersion ?? "v1";
    seenVersions.add(version);

    if (event.seq !== expectedSeq) {
      return {
        valid: false,
        brokenAt: event.seq,
        reason: `Expected sequence ${expectedSeq} but observed ${event.seq}`,
        hashVersions: [...seenVersions],
        legacyV1Count,
        v2Count,
      };
    }

    if (event.prevDigest !== undefined && (event.prevDigest ?? null) !== prevDigest) {
      return {
        valid: false,
        brokenAt: event.seq,
        reason: `Previous digest mismatch at sequence ${event.seq}`,
        hashVersions: [...seenVersions],
        legacyV1Count,
        v2Count,
      };
    }

    if (seenV2 && version === "v1") {
      return {
        valid: false,
        brokenAt: event.seq,
        reason: `Forbidden protocol downgrade from v2 to v1 at sequence ${event.seq}`,
        hashVersions: [...seenVersions],
        legacyV1Count,
        v2Count,
      };
    }

    let computedDigest: string;
    if (version === "v2") {
      seenV2 = true;
      v2Count += 1;
      if (
        !event.organizationId ||
        !event.actionId ||
        !event.eventId ||
        !event.actorId ||
        !event.actorRole
      ) {
        return {
          valid: false,
          brokenAt: event.seq,
          reason: `v2 event at sequence ${event.seq} is missing required identity metadata`,
          hashVersions: [...seenVersions],
          legacyV1Count,
          v2Count,
        };
      }
      if (expectedTenantId !== null && event.organizationId !== expectedTenantId) {
        return {
          valid: false,
          brokenAt: event.seq,
          reason: `Cross-tenant event splice detected at sequence ${event.seq}`,
          hashVersions: [...seenVersions],
          legacyV1Count,
          v2Count,
        };
      }
      if (expectedAggregateId !== null && event.actionId !== expectedAggregateId) {
        return {
          valid: false,
          brokenAt: event.seq,
          reason: `Cross-aggregate event splice detected at sequence ${event.seq}`,
          hashVersions: [...seenVersions],
          legacyV1Count,
          v2Count,
        };
      }
      expectedTenantId = event.organizationId;
      expectedAggregateId = event.actionId;
      try {
        computedDigest = computeAuditEventDigestV2({
          tenantId: event.organizationId,
          aggregateId: event.actionId,
          eventId: event.eventId,
          sequence: event.seq,
          eventType: event.eventType,
          actorId: event.actorId,
          actorRole: event.actorRole,
          payload: event.payload,
          previousDigest: prevDigest,
          occurredAt: event.createdAt,
        });
      } catch (err) {
        return {
          valid: false,
          brokenAt: event.seq,
          reason: (err as Error).message,
          hashVersions: [...seenVersions],
          legacyV1Count,
          v2Count,
        };
      }
    } else {
      legacyV1Count += 1;
      computedDigest = computeAuditEventDigestV1({
        seq: event.seq,
        eventType: event.eventType,
        payload: event.payload,
        prevDigest,
        createdAt: event.createdAt,
      });
    }

    if (!event.eventDigest || event.eventDigest !== computedDigest) {
      return {
        valid: false,
        brokenAt: event.seq,
        reason: `Event digest mismatch at sequence ${event.seq}`,
        hashVersions: [...seenVersions],
        legacyV1Count,
        v2Count,
      };
    }

    prevDigest = computedDigest;
    expectedSeq = event.seq + 1;
  }

  return {
    valid: true,
    hashVersions: [...seenVersions],
    legacyV1Count,
    v2Count,
  };
}

/** Verify chain integrity by re-hashing events in order (compact contract). */
export function verifyEventChain(events: ActionEvent[]): { valid: boolean; brokenAt?: number } {
  const res = verifyEventChainDetailed(events);
  return res.valid ? { valid: true } : { valid: false, brokenAt: res.brokenAt };
}

// ---------------------------------------------------------------------------
// Checkpoint export (legacy HMAC helper; superseded for customers by ADR-015 Ed25519 checkpoints)
// ---------------------------------------------------------------------------

export interface CheckpointAnchor {
  /** Last event sequence number anchored by this checkpoint */
  lastSeq: number;
  /** Digest of the last anchored event */
  lastEventDigest: string;
  /** HMAC over lastSeq + lastEventDigest using a secret held by the operator */
  hmac: string;
  /** When this checkpoint was exported */
  exportedAt: string;
  /** Operator-controlled storage reference */
  storageRef: string;
}

/** Create a legacy HMAC checkpoint from a verified chain. Requires operator-controlled secret. */
export function createCheckpoint(
  chain: ChainLink[],
  lastSeq: number,
  secret: string,
  storageRef: string
): CheckpointAnchor | null {
  const anchor = chain.find((l) => l.seq === lastSeq);
  if (!anchor) return null;
  const hmacInput = `${lastSeq}:${anchor.eventDigest}`;
  return {
    lastSeq,
    lastEventDigest: anchor.eventDigest,
    hmac: computeHmac(hmacInput, secret),
    exportedAt: new Date().toISOString(),
    storageRef,
  };
}

/**
 * Verify a legacy HMAC checkpoint against a chain.
 * Detects modifications within the anchored range.
 * Reports 'unverified_tail' if the chain extends beyond the checkpoint.
 */
export function verifyCheckpoint(
  chain: ChainLink[],
  checkpoint: CheckpointAnchor,
  secret: string
): { status: "verified" | "modified" | "invalid_signature" | "missing_anchor" | "unverified_tail"; note?: string } {
  const expectedHmacInput = `${checkpoint.lastSeq}:${checkpoint.lastEventDigest}`;
  const expectedHmac = computeHmac(expectedHmacInput, secret);
  const actualBuf = Buffer.from(checkpoint.hmac, "hex");
  const expectedBuf = Buffer.from(expectedHmac, "hex");
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return { status: "invalid_signature", note: "Checkpoint HMAC signature failed verification" };
  }
  const anchor = chain.find((l) => l.seq === checkpoint.lastSeq);
  if (!anchor) {
    return { status: "missing_anchor", note: `Event seq ${checkpoint.lastSeq} not found in chain` };
  }
  if (anchor.eventDigest !== checkpoint.lastEventDigest) {
    return { status: "modified", note: "Digest mismatch — chain has been altered after checkpoint" };
  }
  const tailSeqs = chain.filter((l) => l.seq > checkpoint.lastSeq);
  if (tailSeqs.length > 0) {
    return {
      status: "unverified_tail",
      note: `${tailSeqs.length} event(s) after checkpoint; tail integrity not anchored by this checkpoint`,
    };
  }
  return { status: "verified" };
}

// ---------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------

export interface EvidenceReceipt {
  schemaVersion: "1";
  actionId: string;
  requestDigest: string;
  state: string;
  organizationId: string;
  events: ChainLink[];
  checkpointAnchor?: CheckpointAnchor;
  readback?: ActionReadback;
  policyVersion?: number;
  policyDigest?: string;
  redactedFields: string[];
  limitations: string[];
  verifiedAt: string;
}

/**
 * Build a scoped receipt with redaction and known limitations.
 * Never include raw credentials, approval tokens or unredacted secrets.
 */
export function buildReceipt(params: {
  actionId: string;
  requestDigest: string;
  state: string;
  organizationId: string;
  events: ActionEvent[];
  readback?: ActionReadback;
  policyVersion?: number;
  policyDigest?: string;
  checkpointAnchor?: CheckpointAnchor;
  redactedFields?: string[];
}): EvidenceReceipt {
  const chain = buildEventChain(params.events);
  const limitations: string[] = [
    "Local hash chain does not prevent privileged rewriting or unanchored tail truncation without independent storage.",
    "Evidence chain integrity requires operator-controlled checkpoint storage.",
  ];
  if (params.checkpointAnchor) {
    const cp = params.checkpointAnchor;
    limitations.push(
      `Checkpoint at seq ${cp.lastSeq}: anchored events are integrity-checkable; subsequent events are an unverified tail.`
    );
  }
  return {
    schemaVersion: "1",
    actionId: params.actionId,
    requestDigest: params.requestDigest,
    state: params.state,
    organizationId: params.organizationId,
    events: chain,
    checkpointAnchor: params.checkpointAnchor,
    readback: params.readback,
    policyVersion: params.policyVersion,
    policyDigest: params.policyDigest,
    redactedFields: params.redactedFields ?? [],
    limitations,
    verifiedAt: new Date().toISOString(),
  };
}

export * from "./merkle.js";
