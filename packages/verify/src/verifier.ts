import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify } from "node:crypto";

/**
 * Standalone Zero-Network, Zero-DB Offline Evidence Verifier (ADR-012, Plan Phase 5).
 * Imports ONLY Node built-ins (`node:crypto`) so auditors can verify Handrail exports
 * completely air-gapped without trusting the Control Plane or database.
 */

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

export interface KeyHistoryEntry {
  kid: string;
  public_key_pem: string;
  status?: "active" | "grace" | "retired" | "revoked";
  not_after?: string | null;
}

export interface ExportedAuditEvent {
  id?: string;
  tenant_id?: string;
  aggregate_id: string;
  sequence: number;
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
  events: ExportedAuditEvent[];
  manifest?: { version: number; proposal_id: string; sha256: string };
  signed_envelopes?: Array<{ label: string; envelope: SignedEnvelopeInput }>;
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
  keys: KeyHistoryEntry[]
): { ok: boolean; reason?: string } {
  const keyEntry = keys.find((k) => k.kid === envelope.kid);
  if (!keyEntry) {
    return { ok: false, reason: `Unknown signing key id '${envelope.kid}'` };
  }
  if (keyEntry.status === "revoked") {
    return { ok: false, reason: `Signing key '${envelope.kid}' is revoked` };
  }
  const signedAt = envelope.approved_at ?? envelope.published_at ?? envelope.executed_at ?? envelope.issued_at;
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
      return { ok: false, reason: `Envelope timestamp '${signedAt}' is invalid or past key not_after ${keyEntry.not_after}` };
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
    return valid ? { ok: true } : { ok: false, reason: "Ed25519 signature verification failed" };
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
  const manifestOk = manifest === undefined || (
    manifest?.version === 1 &&
    typeof manifest.proposal_id === "string" &&
    params.bundle.events.length > 0 &&
    params.bundle.events.every((event) => event.aggregate_id === manifest.proposal_id) &&
    sha256Offline(contents) === manifest.sha256
  );
  const byAgg = new Map<string, ExportedAuditEvent[]>();
  for (const ev of params.bundle.events) {
    const list = byAgg.get(ev.aggregate_id) ?? [];
    list.push(ev);
    byAgg.set(ev.aggregate_id, list);
  }

  const aggregates: AggregateVerificationReport[] = [];
  let allChainsOk = manifestOk;

  for (const [aggId, rawEvents] of byAgg.entries()) {
    const events = [...rawEvents].sort((a, b) => a.sequence - b.sequence);
    let expectedSeq = 1;
    let prevDigest: string | null = null;
    let sequenceContiguous = true;
    let chainValid = true;
    let brokenAt: number | null = null;

    for (const ev of events) {
      if (ev.sequence !== expectedSeq) {
        sequenceContiguous = false;
        chainValid = false;
        brokenAt = brokenAt ?? ev.sequence;
      }
      if ((ev.prev_hash ?? null) !== prevDigest) {
        chainValid = false;
        brokenAt = brokenAt ?? ev.sequence;
      }
      const computed = sha256Offline({
        seq: ev.sequence,
        eventType: ev.event_type,
        payload: ev.payload,
        prevDigest,
        createdAt: ev.occurred_at,
      });
      if (ev.digest !== computed) {
        chainValid = false;
        brokenAt = brokenAt ?? ev.sequence;
      }
      prevDigest = computed;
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
    const res = verifySignedEnvelopeWithKeyHistory(item.envelope, keys);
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
        keys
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
  if (totalUnanchored > 0) {
    limitations.push(
      `${totalUnanchored} event(s) are outside an external HMAC checkpoint anchor (unanchored tail); independent checkpoint storage is required to detect privileged history rewrites.`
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
