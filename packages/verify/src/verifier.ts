import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify } from "node:crypto";

/**
 * Standalone Zero-Network, Zero-DB Offline Evidence Verifier (ADR-012, ADR-015).
 * Imports ONLY Node built-ins (`node:crypto`) so auditors can verify Handrail exports
 * completely air-gapped without trusting the Control Plane or database.
 */

export const AUDIT_EVENT_PROTOCOL_V2_OFFLINE = "handrail.audit-event.v2" as const;
export type OfflineAuditEventHashVersion = "v1" | "v2";
export type OfflineSigningKeyPurpose = "approval" | "policy" | "evidence_checkpoint";

export function canonicalizeJsonOffline(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonicalizeJsonOffline((value as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(value)) return `[${value.map(canonicalizeJsonOffline).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalizeJsonOffline(obj[k])}`)
    .join(",")}}`;
}

export function sha256Offline(value: unknown): string {
  return createHash("sha256").update(canonicalizeJsonOffline(value), "utf8").digest("hex");
}

export function normalizeAuditTimestampOffline(timestamp: string): string {
  if (typeof timestamp !== "string" || timestamp.trim().length === 0) {
    throw new Error("Audit timestamp must be a non-empty ISO-8601 string");
  }
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid audit timestamp: ${timestamp}`);
  }
  return new Date(ms).toISOString();
}

export function assertCanonicalAuditValueOffline(value: unknown, path = "$"): void {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite number at ${path}`);
    }
    if (Object.is(value, -0)) {
      throw new Error(`Negative zero (-0) at ${path}`);
    }
    return;
  }
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol" || typeof value === "undefined") {
    throw new Error(`Unsupported canonical value type (${typeof value}) at ${path}`);
  }
  if (typeof value === "object") {
    if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
      assertCanonicalAuditValueOffline((value as { toJSON(): unknown }).toJSON(), path);
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === undefined) {
          throw new Error(`Undefined array entry at ${path}[${i}]`);
        }
        assertCanonicalAuditValueOffline(value[i], `${path}[${i}]`);
      }
      return;
    }
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      if (obj[key] !== undefined) {
        assertCanonicalAuditValueOffline(obj[key], `${path}.${key}`);
      }
    }
  }
}

export function computeAuditEventDigestV2Offline(input: {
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
}): string {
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
    throw new Error(`Invalid sequence ${input.sequence}`);
  }
  if (input.sequence === 1 && input.previousDigest !== null) {
    throw new Error("Genesis event (sequence 1) must have null previousDigest");
  }
  if (input.sequence > 1 && !input.previousDigest) {
    throw new Error(`Chained event (sequence ${input.sequence}) requires non-empty previousDigest`);
  }
  const occurredAt = normalizeAuditTimestampOffline(input.occurredAt);
  assertCanonicalAuditValueOffline(input.payload, "$.payload");
  return sha256Offline({
    protocol: AUDIT_EVENT_PROTOCOL_V2_OFFLINE,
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

export interface KeyHistoryEntry {
  kid: string;
  public_key_pem: string;
  purpose?: OfflineSigningKeyPurpose;
  status?: "active" | "grace" | "retired" | "revoked";
  not_before?: string | null;
  not_after?: string | null;
  revoked_at?: string | null;
  compromised_at?: string | null;
  revocation_reason?: string | null;
}

export interface ExportedAuditEvent {
  id?: string;
  tenant_id?: string;
  aggregate_id: string;
  sequence: number;
  hash_version?: OfflineAuditEventHashVersion;
  event_type: string;
  actor_id?: string;
  actor_role?: string;
  payload: Record<string, unknown>;
  prev_hash: string | null;
  digest: string;
  occurred_at: string;
}

export interface CheckpointAnchorInput {
  aggregate_id?: string;
  lastSeq: number;
  lastEventDigest: string;
  hmac: string;
  exportedAt?: string;
  storageRef?: string;
}

export interface SignedEnvelopeInput extends Record<string, unknown> {
  kid: string;
  signature: string;
  approved_at?: string;
  published_at?: string;
  executed_at?: string;
  issued_at?: string;
}

export interface EvidenceBundleInput {
  proposal?: {
    id?: string;
    tenant_id?: string;
    [key: string]: unknown;
  };
  events: ExportedAuditEvent[];
  manifest?: { version: number; proposal_id: string; sha256: string };
  signed_envelopes?: Array<{ label: string; envelope: SignedEnvelopeInput; expected_purpose?: OfflineSigningKeyPurpose }>;
  linkage?: Array<{
    proposal_id: string;
    request_digest: string;
    approval_artifact?: {
      proposal_id: string;
      proposal_digest: string;
      preview_digest?: string;
      policy_version?: number;
      kid: string;
      signature: string;
    };
    target_receipt?: {
      proposalId: string;
      requestDigest: string;
      effectDigest: string;
    };
  }>;
}

export interface AggregateVerificationReport {
  aggregate_id: string;
  event_count: number;
  sequence_contiguous: boolean;
  chain_valid: boolean;
  broken_at_sequence: number | null;
  failure_reason?: string;
  hash_versions: OfflineAuditEventHashVersion[];
  v2_events: number;
  legacy_v1_events: number;
  last_sequence: number;
  last_digest: string | null;
  checkpoint_status: "not_provided" | "verified" | "unverified_tail" | "modified" | "invalid_signature" | "missing_anchor";
  anchored_events: number;
  unanchored_tail_events: number;
}

export interface OfflineVerificationResult {
  ok: boolean;
  manifest_status?: "valid" | "invalid";
  aggregates: AggregateVerificationReport[];
  envelopes_checked: number;
  envelopes_failed: Array<{ label: string; reason: string }>;
  linkage_checked: number;
  linkage_failed: Array<{ proposal_id: string; reason: string }>;
  limitations: string[];
}

export function verifySignedEnvelopeWithKeyHistory(
  envelope: SignedEnvelopeInput,
  keys: KeyHistoryEntry[],
  options?: {
    expectedPurpose?: OfflineSigningKeyPurpose;
    allowPreCompromiseHistorical?: boolean;
  }
): { ok: boolean; reason?: string; warning?: string } {
  const keyEntry = keys.find((k) => k.kid === envelope.kid);
  if (!keyEntry) {
    return { ok: false, reason: `Unknown signing key id '${envelope.kid}'` };
  }
  if (options?.expectedPurpose && keyEntry.purpose && keyEntry.purpose !== options.expectedPurpose) {
    return {
      ok: false,
      reason: `Signing key '${envelope.kid}' has purpose '${keyEntry.purpose}', expected '${options.expectedPurpose}'`,
    };
  }
  const signedAt = envelope.approved_at ?? envelope.published_at ?? envelope.executed_at ?? envelope.issued_at;
  let preCompromiseWarning: string | undefined;

  if (keyEntry.status === "revoked") {
    if (!options?.allowPreCompromiseHistorical || !keyEntry.compromised_at) {
      return { ok: false, reason: `Signing key '${envelope.kid}' is revoked` };
    }
    const compMs = Date.parse(keyEntry.compromised_at);
    if (!Number.isFinite(compMs)) {
      return { ok: false, reason: `Signing key '${envelope.kid}' has invalid compromised_at timestamp` };
    }
    if (!signedAt) {
      return { ok: false, reason: `Revoked key '${envelope.kid}' requires envelope timestamp for pre-compromise check` };
    }
    const signedAtMs = Date.parse(signedAt);
    if (!Number.isFinite(signedAtMs) || signedAtMs >= compMs) {
      return {
        ok: false,
        reason: `Envelope timestamp '${signedAt}' is at or after key compromise timestamp ${keyEntry.compromised_at}`,
      };
    }
    preCompromiseWarning = `KEY_REVOKED_POST_SIGNING: key '${envelope.kid}' was revoked with compromised_at=${keyEntry.compromised_at}; verify signing time via external checkpoint.`;
  }

  if (keyEntry.not_before) {
    const notBeforeMs = Date.parse(keyEntry.not_before);
    if (!Number.isFinite(notBeforeMs)) {
      return { ok: false, reason: `Signing key '${envelope.kid}' has invalid not_before timestamp` };
    }
    if (!signedAt) {
      return { ok: false, reason: `Envelope signed with bounded key '${envelope.kid}' is missing a timestamp` };
    }
    const signedAtMs = Date.parse(signedAt);
    if (!Number.isFinite(signedAtMs) || signedAtMs < notBeforeMs) {
      return {
        ok: false,
        reason: `Envelope timestamp '${signedAt}' is invalid or before key not_before ${keyEntry.not_before}`,
      };
    }
  }

  if (keyEntry.not_after) {
    const notAfterMs = Date.parse(keyEntry.not_after);
    if (!Number.isFinite(notAfterMs)) {
      return { ok: false, reason: `Signing key '${envelope.kid}' has invalid not_after timestamp` };
    }
    if (!signedAt) {
      return { ok: false, reason: `Envelope signed with bounded key '${envelope.kid}' is missing a timestamp` };
    }
    const signedAtMs = Date.parse(signedAt);
    if (!Number.isFinite(signedAtMs) || signedAtMs > notAfterMs) {
      return {
        ok: false,
        reason: `Envelope timestamp '${signedAt}' is invalid or past key not_after ${keyEntry.not_after}`,
      };
    }
  }

  const { signature, ...rest } = envelope;
  try {
    const pub = createPublicKey(keyEntry.public_key_pem);
    const valid = cryptoVerify(
      null,
      Buffer.from(canonicalizeJsonOffline(rest), "utf8"),
      pub,
      Buffer.from(signature, "base64url")
    );
    if (!valid) {
      return { ok: false, reason: "Ed25519 signature verification failed" };
    }
    return preCompromiseWarning ? { ok: true, warning: preCompromiseWarning } : { ok: true };
  } catch (err) {
    return { ok: false, reason: `Signature check error: ${(err as Error).message}` };
  }
}

export function verifyOfflineBundle(params: {
  bundle: EvidenceBundleInput;
  keys?: KeyHistoryEntry[];
  checkpoints?: CheckpointAnchorInput[];
  checkpointHmacSecret?: string;
}): OfflineVerificationResult {
  const keys = params.keys ?? [];
  const { manifest, ...contents } = params.bundle;
  const declaredProposalTenantId =
    typeof params.bundle.proposal?.tenant_id === "string" && params.bundle.proposal.tenant_id.length > 0
      ? params.bundle.proposal.tenant_id
      : null;

  const manifestOk =
    manifest === undefined ||
    (manifest?.version === 1 &&
      typeof manifest.proposal_id === "string" &&
      params.bundle.events.length > 0 &&
      params.bundle.events.every((event) => event.aggregate_id === manifest.proposal_id) &&
      sha256Offline(contents) === manifest.sha256);

  const byAgg = new Map<string, ExportedAuditEvent[]>();
  for (const ev of params.bundle.events) {
    const list = byAgg.get(ev.aggregate_id) ?? [];
    list.push(ev);
    byAgg.set(ev.aggregate_id, list);
  }

  const aggregates: AggregateVerificationReport[] = [];
  let allChainsOk = manifestOk;
  let totalLegacyV1Events = 0;

  for (const [aggId, rawEvents] of byAgg.entries()) {
    const events = [...rawEvents].sort((a, b) => a.sequence - b.sequence);
    let expectedSeq = 1;
    let prevDigest: string | null = null;
    let sequenceContiguous = true;
    let chainValid = true;
    let brokenAt: number | null = null;
    let failureReason: string | undefined;
    let seenV2 = false;
    let expectedTenantId: string | null = declaredProposalTenantId;
    let v2Events = 0;
    let legacyV1Events = 0;
    const seenVersions = new Set<OfflineAuditEventHashVersion>();

    const markBroken = (seq: number, reason: string) => {
      chainValid = false;
      if (brokenAt === null) {
        brokenAt = seq;
        failureReason = reason;
      }
    };

    for (const ev of events) {
      const version: OfflineAuditEventHashVersion = ev.hash_version ?? "v1";
      if (version !== "v1" && version !== "v2") {
        markBroken(ev.sequence, `Unsupported hash_version '${String(ev.hash_version)}'`);
        continue;
      }
      seenVersions.add(version);

      if (ev.sequence !== expectedSeq) {
        sequenceContiguous = false;
        markBroken(ev.sequence, `Expected sequence ${expectedSeq} but observed ${ev.sequence}`);
      }
      if ((ev.prev_hash ?? null) !== prevDigest) {
        markBroken(ev.sequence, `Previous hash mismatch at sequence ${ev.sequence}`);
      }
      if (seenV2 && version === "v1") {
        markBroken(ev.sequence, `Forbidden protocol downgrade from v2 to v1 at sequence ${ev.sequence}`);
      }

      let computed: string | null = null;
      if (version === "v2") {
        seenV2 = true;
        v2Events += 1;
        if (!ev.id || !ev.tenant_id || !ev.aggregate_id || !ev.actor_id || !ev.actor_role) {
          markBroken(
            ev.sequence,
            `v2 event at sequence ${ev.sequence} is missing required metadata (id, tenant_id, aggregate_id, actor_id, actor_role)`
          );
        } else if (expectedTenantId !== null && ev.tenant_id !== expectedTenantId) {
          markBroken(
            ev.sequence,
            `Cross-tenant event mismatch at sequence ${ev.sequence} (expected tenant '${expectedTenantId}', observed '${ev.tenant_id}')`
          );
        } else {
          expectedTenantId = ev.tenant_id;
          try {
            computed = computeAuditEventDigestV2Offline({
              tenantId: ev.tenant_id,
              aggregateId: ev.aggregate_id,
              eventId: ev.id,
              sequence: ev.sequence,
              eventType: ev.event_type,
              actorId: ev.actor_id,
              actorRole: ev.actor_role,
              payload: ev.payload,
              previousDigest: prevDigest,
              occurredAt: ev.occurred_at,
            });
          } catch (err) {
            markBroken(ev.sequence, (err as Error).message);
          }
        }
      } else {
        legacyV1Events += 1;
        totalLegacyV1Events += 1;
        computed = sha256Offline({
          seq: ev.sequence,
          eventType: ev.event_type,
          payload: ev.payload,
          prevDigest,
          createdAt: ev.occurred_at,
        });
      }

      if (!computed || ev.digest !== computed) {
        markBroken(ev.sequence, `Event digest mismatch at sequence ${ev.sequence}`);
      }
      prevDigest = computed ?? ev.digest;
      expectedSeq = ev.sequence + 1;
    }

    const lastEv = events[events.length - 1];
    let checkpointStatus: AggregateVerificationReport["checkpoint_status"] = "not_provided";
    let anchoredEvents = 0;
    let unanchoredTailEvents = events.length;

    const cp = params.checkpoints?.find((c) => !c.aggregate_id || c.aggregate_id === aggId);
    if (cp && !params.checkpointHmacSecret) {
      checkpointStatus = "invalid_signature";
      allChainsOk = false;
    } else if (cp && params.checkpointHmacSecret) {
      const expectedHmac = createHmac("sha256", params.checkpointHmacSecret)
        .update(`${cp.lastSeq}:${cp.lastEventDigest}`, "utf8")
        .digest("hex");
      const a = Buffer.from(cp.hmac, "hex");
      const b = Buffer.from(expectedHmac, "hex");
      if (a.length === 0 || a.length !== b.length || !timingSafeEqual(a, b)) {
        checkpointStatus = "invalid_signature";
        allChainsOk = false;
      } else {
        const anchorEv = events.find((e) => e.sequence === cp.lastSeq);
        if (!anchorEv) {
          checkpointStatus = "missing_anchor";
          allChainsOk = false;
        } else if (anchorEv.digest !== cp.lastEventDigest) {
          checkpointStatus = "modified";
          allChainsOk = false;
        } else {
          anchoredEvents = events.filter((e) => e.sequence <= cp.lastSeq).length;
          unanchoredTailEvents = events.filter((e) => e.sequence > cp.lastSeq).length;
          checkpointStatus = unanchoredTailEvents > 0 ? "unverified_tail" : "verified";
        }
      }
    }

    if (!chainValid || !sequenceContiguous) {
      allChainsOk = false;
    }

    aggregates.push({
      aggregate_id: aggId,
      event_count: events.length,
      sequence_contiguous: sequenceContiguous,
      chain_valid: chainValid,
      broken_at_sequence: brokenAt,
      ...(failureReason ? { failure_reason: failureReason } : {}),
      hash_versions: [...seenVersions],
      v2_events: v2Events,
      legacy_v1_events: legacyV1Events,
      last_sequence: lastEv?.sequence ?? 0,
      last_digest: lastEv?.digest ?? null,
      checkpoint_status: checkpointStatus,
      anchored_events: anchoredEvents,
      unanchored_tail_events: unanchoredTailEvents,
    });
  }

  for (const cp of params.checkpoints ?? []) {
    if (!params.checkpointHmacSecret) {
      allChainsOk = false;
    }
    if (cp.aggregate_id && !byAgg.has(cp.aggregate_id)) {
      allChainsOk = false;
      aggregates.push({
        aggregate_id: cp.aggregate_id,
        event_count: 0,
        sequence_contiguous: false,
        chain_valid: false,
        broken_at_sequence: null,
        hash_versions: [],
        v2_events: 0,
        legacy_v1_events: 0,
        last_sequence: 0,
        last_digest: null,
        checkpoint_status: "missing_anchor",
        anchored_events: 0,
        unanchored_tail_events: 0,
      });
    }
  }

  const envelopesFailed: Array<{ label: string; reason: string }> = [];
  const envelopes = params.bundle.signed_envelopes ?? [];
  for (const item of envelopes) {
    const res = verifySignedEnvelopeWithKeyHistory(item.envelope, keys, {
      expectedPurpose: item.expected_purpose,
    });
    if (!res.ok) {
      envelopesFailed.push({ label: item.label, reason: res.reason ?? "Signature verification failed" });
    }
  }

  const linkageFailed: Array<{ proposal_id: string; reason: string }> = [];
  const links = params.bundle.linkage ?? [];
  for (const link of links) {
    if (link.approval_artifact) {
      if (link.approval_artifact.proposal_id !== link.proposal_id) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Approval artifact proposal_id mismatch" });
        continue;
      }
      if (link.approval_artifact.proposal_digest !== link.request_digest) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Approval artifact request_digest mismatch" });
        continue;
      }
      if (keys.length === 0) {
        linkageFailed.push({
          proposal_id: link.proposal_id,
          reason: "Approval artifact signature cannot be verified without trusted signing keys",
        });
        continue;
      }
      const sigRes = verifySignedEnvelopeWithKeyHistory(
        link.approval_artifact as unknown as SignedEnvelopeInput,
        keys,
        { expectedPurpose: "approval" }
      );
      if (!sigRes.ok) {
        linkageFailed.push({
          proposal_id: link.proposal_id,
          reason: `Approval signature invalid: ${sigRes.reason}`,
        });
        continue;
      }
    }
    if (link.target_receipt) {
      if (link.target_receipt.proposalId !== link.proposal_id) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Target receipt proposalId mismatch" });
      } else if (link.target_receipt.requestDigest !== link.request_digest) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Target receipt requestDigest mismatch" });
      }
    }
  }

  const totalUnanchored = aggregates.reduce((acc, a) => acc + a.unanchored_tail_events, 0);
  const limitations: string[] = [
    "Offline verification proves internal cryptographic consistency and signed envelope authenticity within supplied keys and checkpoints.",
  ];
  if (totalLegacyV1Events > 0) {
    limitations.push(
      `${totalLegacyV1Events} legacy v1 event(s) do not cryptographically bind tenant_id, aggregate_id, event id, or actor attribution (superseded by handrail.audit-event.v2 per ADR-015).`
    );
  }
  if (totalUnanchored > 0) {
    limitations.push(
      `${totalUnanchored} event(s) are outside an external checkpoint anchor (unanchored tail); independent externally signed checkpoints (ADR-015) are required to detect privileged history rewrites.`
    );
  }

  return {
    ok: allChainsOk && envelopesFailed.length === 0 && linkageFailed.length === 0,
    ...(manifest !== undefined ? { manifest_status: manifestOk ? "valid" : "invalid" } : {}),
    aggregates,
    envelopes_checked: envelopes.length,
    envelopes_failed: envelopesFailed,
    linkage_checked: links.length,
    linkage_failed: linkageFailed,
    limitations,
  };
}

export function verifySignedProbeReceipt(
  receipt: Record<string, unknown>,
  trustedKeys?: KeyHistoryEntry[]
): { ok: boolean; reason?: string; self_signed_untrusted?: boolean; warning?: string } {
  const pubPem = typeof receipt.public_key_pem === "string" ? receipt.public_key_pem : null;
  const sig = typeof receipt.signature === "string" ? receipt.signature : null;
  const kid = typeof receipt.kid === "string" ? receipt.kid : null;
  if (!sig || !kid || (!pubPem && (!trustedKeys || trustedKeys.length === 0))) {
    return { ok: false, reason: "Probe receipt missing kid, public_key_pem, or signature" };
  }
  const { signature: _s, ...unsigned } = receipt;
  void _s;
  const { receipt_digest, kid: _k, public_key_pem: _p, ...core } = unsigned;
  void _k;
  void _p;
  if (sha256Offline(core) !== receipt_digest) {
    return { ok: false, reason: "Probe receipt_digest does not match canonical body" };
  }
  if (trustedKeys && trustedKeys.length > 0) {
    return verifySignedEnvelopeWithKeyHistory(receipt as SignedEnvelopeInput, trustedKeys);
  }
  const res = verifySignedEnvelopeWithKeyHistory(
    receipt as SignedEnvelopeInput,
    [{ kid, public_key_pem: pubPem!, status: "active" }]
  );
  if (!res.ok) return res;
  return {
    ok: true,
    self_signed_untrusted: true,
    warning: "Verified against embedded self-supplied public key only; supply trustedKeys to authenticate producer identity.",
  };
}
