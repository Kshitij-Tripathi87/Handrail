import { canonicalizeJson } from "@handrail/contracts";
import type { ProposalDetailResponse, ProposalEventRow } from "../api";

export interface PortableEvidenceBundle {
  proposal: {
    id: string;
    action: string;
    environment: string;
    mode: "shadow" | "live";
    status: string;
    request_digest: string;
    preview_digest: string | null;
    policy_version: number;
  };
  approval: {
    id: string;
    decision: "approved" | "rejected";
    reviewer_id: string;
    exact_preview_digest: string | null;
    reason: string;
  } | null;
  execution_receipts: NonNullable<ProposalDetailResponse["executions"]>;
  verification: NonNullable<ProposalDetailResponse["attempts"]>;
  events: ProposalEventRow[];
  manifest: {
    version: 1;
    proposal_id: string;
    sha256: string;
  };
}

export interface BrowserVerificationReport {
  ok: boolean;
  proposalId: string | null;
  manifestStatus: "valid" | "invalid" | "missing";
  eventCount: number;
  sequenceContiguous: boolean;
  chainValid: boolean;
  brokenAtSequence: number | null;
  checkpointStatus: "not_provided";
  unanchoredEvents: number;
  limitations: string[];
  error?: string;
}

async function sha256HexBrowser(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalizeJson(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Constructs a portable per-proposal evidence bundle matching @handrail/verify's
 * manifest contract (version 1, canonical SHA-256 over bundle contents).
 */
export async function buildPortableEvidenceBundle(
  detail: ProposalDetailResponse,
  eventsData: { events: ProposalEventRow[]; chain_valid: { valid: boolean; brokenAt?: number } } | null
): Promise<PortableEvidenceBundle> {
  const { proposal, approval, executions = [], attempts = [], environment } = detail;
  const eventList = Array.isArray(eventsData?.events) ? eventsData.events : [];
  const events = eventList.filter((event) => event.aggregate_id === proposal.id);
  if (!eventsData?.chain_valid?.valid || events.length !== eventList.length || events.length === 0) {
    throw new Error("The selected proposal does not have a complete verified audit event chain.");
  }

  const contents = {
    proposal: {
      id: proposal.id,
      action: `${proposal.action_name}@${proposal.action_version}`,
      environment: environment?.name ?? proposal.environment_id,
      mode: proposal.mode,
      status: proposal.status,
      request_digest: proposal.request_digest,
      preview_digest: proposal.preview_digest,
      policy_version: proposal.policy_version,
    },
    approval: approval
      ? {
          id: approval.id,
          decision: approval.decision,
          reviewer_id: approval.reviewer_id,
          exact_preview_digest: approval.exact_preview_digest ?? proposal.preview_digest,
          reason: approval.reason,
        }
      : null,
    execution_receipts: executions,
    verification: attempts,
    events,
  };

  const sha256 = await sha256HexBrowser(contents);
  return {
    ...contents,
    manifest: {
      version: 1,
      proposal_id: proposal.id,
      sha256,
    },
  };
}

export function triggerJsonDownload(filename: string, data: unknown): void {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  const type = filename.endsWith(".csv")
    ? "text/csv;charset=utf-8"
    : filename.endsWith(".jsonl")
    ? "application/x-ndjson;charset=utf-8"
    : "application/json;charset=utf-8";
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Verifies a portable JSON evidence bundle in-browser using the exact same
 * canonical SHA-256 manifest and event-chain formula as @handrail/verify.
 * Always reports missing external checkpoints honestly.
 */
export async function verifyEvidenceBundleInBrowser(rawText: string): Promise<BrowserVerificationReport> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      proposalId: null,
      manifestStatus: "invalid",
      eventCount: 0,
      sequenceContiguous: false,
      chainValid: false,
      brokenAtSequence: null,
      checkpointStatus: "not_provided",
      unanchoredEvents: 0,
      limitations: [],
      error: "File is not valid JSON.",
    };
  }

  const rawEvents = Array.isArray(parsed.events) ? (parsed.events as ProposalEventRow[]) : [];
  if (rawEvents.length === 0) {
    return {
      ok: false,
      proposalId: null,
      manifestStatus: "invalid",
      eventCount: 0,
      sequenceContiguous: false,
      chainValid: false,
      brokenAtSequence: null,
      checkpointStatus: "not_provided",
      unanchoredEvents: 0,
      limitations: [],
      error: "Bundle contains no audit events.",
    };
  }

  const { manifest, ...contents } = parsed;
  let manifestStatus: "valid" | "invalid" | "missing" = "missing";
  let proposalId: string | null = rawEvents[0]?.aggregate_id ?? null;

  if (manifest && typeof manifest === "object") {
    const m = manifest as { version?: unknown; proposal_id?: unknown; sha256?: unknown };
    proposalId = typeof m.proposal_id === "string" ? m.proposal_id : proposalId;
    const computed = await sha256HexBrowser(contents);
    const matchesProposal =
      typeof m.proposal_id === "string" && rawEvents.every((ev) => ev.aggregate_id === m.proposal_id);
    manifestStatus = m.version === 1 && matchesProposal && m.sha256 === computed ? "valid" : "invalid";
  }

  const sorted = [...rawEvents].sort((a, b) => a.sequence - b.sequence);
  let expectedSeq = 1;
  let prevDigest: string | null = null;
  let sequenceContiguous = true;
  let chainValid = true;
  let brokenAtSequence: number | null = null;

  for (const ev of sorted) {
    if (ev.sequence !== expectedSeq) {
      sequenceContiguous = false;
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }
    if ((ev.prev_hash ?? null) !== prevDigest) {
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }
    const computed = await sha256HexBrowser({
      seq: ev.sequence,
      eventType: ev.event_type,
      payload: ev.payload,
      prevDigest,
      createdAt: ev.occurred_at,
    });
    if (ev.digest !== computed) {
      chainValid = false;
      brokenAtSequence = brokenAtSequence ?? ev.sequence;
    }
    prevDigest = computed;
    expectedSeq = ev.sequence + 1;
  }

  const ok = chainValid && sequenceContiguous && manifestStatus !== "invalid";

  return {
    ok,
    proposalId,
    manifestStatus,
    eventCount: sorted.length,
    sequenceContiguous,
    chainValid,
    brokenAtSequence,
    checkpointStatus: "not_provided",
    unanchoredEvents: sorted.length,
    limitations: [
      "Manifest and hash-chain checks verify that the supplied file has not been altered since export.",
      `${sorted.length} event(s) are outside an external checkpoint anchor (unanchored tail). Supply an independently stored HMAC/WORM checkpoint to the offline CLI to detect privileged database tail rewrites.`,
    ],
  };
}
