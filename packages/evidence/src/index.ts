/**
 * Handrail evidence package — canonical events, receipt export, integrity verifier.
 *
 * IMPORTANT: A locally controlled hash chain does not prevent privileged rewriting
 * or truncation of the unanchored tail. State this limitation honestly wherever
 * evidence is displayed. Independent checkpoint storage and access controls are
 * required for meaningful tamper detection.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { canonicalizeJson, type ActionEvent, type ActionReadback } from "@handrail/contracts";

// ---------------------------------------------------------------------------
// Digest computation
// ---------------------------------------------------------------------------

/** SHA-256 of a JSON-serializable value. Deterministic recursive key order. */
export function computeDigest(value: unknown): string {
  const normalized = canonicalizeJson(value);
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

/** HMAC-SHA256 for checkpoint signing (requires a shared or stored key). */
export function computeHmac(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Event chain
// ---------------------------------------------------------------------------

export interface ChainLink {
  seq: number;
  eventType: string;
  eventDigest: string;
  prevDigest: string | null;
  /** RFC 3339 UTC */
  createdAt: string;
}

/**
 * Build a chain from ordered action events.
 * Each event's digest includes the previous digest → tampering breaks the chain.
 */
export function buildEventChain(events: ActionEvent[]): ChainLink[] {
  let prevDigest: string | null = null;
  return events.map((event) => {
    const eventContent = {
      seq: event.seq,
      eventType: event.eventType,
      payload: event.payload,
      prevDigest,
      createdAt: event.createdAt,
    };
    const eventDigest = computeDigest(eventContent);
    const link: ChainLink = {
      seq: event.seq,
      eventType: event.eventType,
      eventDigest,
      prevDigest,
      createdAt: event.createdAt,
    };
    prevDigest = eventDigest;
    return link;
  });
}

/** Verify chain integrity by re-hashing events in order. */
export function verifyEventChain(events: ActionEvent[]): { valid: boolean; brokenAt?: number } {
  let prevDigest: string | null = null;
  for (const event of events) {
    if (event.prevDigest !== undefined && event.prevDigest !== prevDigest) {
      return { valid: false, brokenAt: event.seq };
    }
    const eventContent = {
      seq: event.seq,
      eventType: event.eventType,
      payload: event.payload,
      prevDigest,
      createdAt: event.createdAt,
    };
    const computedDigest = computeDigest(eventContent);
    if (!event.eventDigest || event.eventDigest !== computedDigest) {
      return { valid: false, brokenAt: event.seq };
    }
    prevDigest = computedDigest;
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// Checkpoint export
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

/** Create a checkpoint from a verified chain. Requires operator-controlled secret. */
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
 * Verify a checkpoint against a chain.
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
