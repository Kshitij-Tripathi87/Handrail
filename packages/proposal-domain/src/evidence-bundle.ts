import { createHash, randomUUID } from "node:crypto";
import {
  canonicalizeJson,
  CHECKPOINT_SIGNATURE_ALGORITHM,
  EVIDENCE_BUNDLE_PROTOCOL_V2,
  EVIDENCE_CANONICALIZATION_V1,
  EvidenceBundleV2Schema,
  normalizeAuditTimestamp,
  type ConsoleEvidenceFiveTruths,
  type EvidenceAnchorProofV2,
  type EvidenceBundleV2,
  type ExternalCheckpointTruthState,
  type TrustedPublicKeyEntryV1,
  type TrustedWitnessKeyEntryV1,
} from "@handrail/contracts";
import { verifyEventChainDetailed } from "@handrail/evidence";
import type {
  ApprovalDecisionRow,
  AuditEventRow,
  ChangeProposalRow,
  CheckpointAnchorRow,
  CheckpointOutboxRow,
  CompensationRecordRow,
  EnvironmentRow,
  ExecutionAttemptRow,
  ExecutionRecordRow,
  SigningKeyRow,
} from "./store.js";

export interface FiveTruthsInput {
  proposal: ChangeProposalRow;
  executions: ExecutionRecordRow[];
  attempts: ExecutionAttemptRow[];
  compensations: CompensationRecordRow[];
  events: AuditEventRow[];
  anchors: CheckpointAnchorRow[];
  outboxRows: CheckpointOutboxRow[];
  latestKnownTreeSize?: number | null;
}

export interface FiveTruthsDerivationResult {
  fiveTruths: ConsoleEvidenceFiveTruths;
  chainVerification: ReturnType<typeof verifyEventChainDetailed>;
  latestAnchor: CheckpointAnchorRow | null;
  anchorStatus: ExternalCheckpointTruthState;
  anchoredThroughSequence: number;
  unanchoredTailEvents: number;
}

function mapEventsForVerification(events: AuditEventRow[]) {
  return [...events]
    .sort((a, b) => a.sequence - b.sequence)
    .map((r) => ({
      organizationId: r.tenant_id,
      actionId: r.aggregate_id,
      eventId: r.id,
      actorId: r.actor_id,
      actorRole: r.actor_role,
      hashVersion: r.hash_version,
      seq: r.sequence,
      eventType: r.event_type,
      payload: r.payload,
      prevDigest: r.prev_hash,
      eventDigest: r.digest,
      createdAt: r.occurred_at,
    }));
}

/**
 * Authoritatively derives Handrail's five separate evidence truths (ADR-015, D4).
 * Never compresses distinct trust dimensions into a single boolean or infers
 * readback/checkpoint success from proposal status alone.
 */
export function deriveConsoleEvidenceFiveTruths(input: FiveTruthsInput): FiveTruthsDerivationResult {
  const { proposal, executions, attempts, compensations, events, anchors, outboxRows } = input;
  const sortedEvents = [...events].sort((a, b) => a.sequence - b.sequence);
  const chainVerification = verifyEventChainDetailed(mapEventsForVerification(sortedEvents));
  const lastEvent = sortedEvents[sortedEvents.length - 1] ?? null;
  const lastSequence = lastEvent?.sequence ?? 0;

  const latestExec = executions[executions.length - 1] ?? null;
  const latestAttempt = attempts[attempts.length - 1] ?? null;
  const latestComp = compensations[compensations.length - 1] ?? null;
  const isShadow = proposal.mode === "shadow";
  const isNoOp = proposal.status === "REJECTED" && proposal.terminal_reason === "no_op";
  const isDenied = proposal.status === "REJECTED" && proposal.terminal_reason === "policy_denied";
  const isHumanRejected = proposal.status === "REJECTED" && proposal.terminal_reason === "human_rejected";

  // -------------------------------------------------------------------------
  // Truth 1 — Execution outcome
  // -------------------------------------------------------------------------
  let executionOutcome: ConsoleEvidenceFiveTruths["execution_outcome"];
  if (proposal.status === "UNDONE" || latestComp?.status === "UNDONE") {
    executionOutcome = {
      state: "COMPENSATED",
      label: "Compensated (undo applied)",
      proves: "A compensating undo operation was executed and recorded for this proposal.",
      does_not_prove: "Does not erase prior execution history or substitute for independent readback.",
      updated_at: latestComp?.created_at ?? proposal.updated_at,
      reference_id: latestComp?.id ?? latestExec?.receipt_id ?? null,
      effect_digest: latestComp?.undo_digest ?? latestExec?.effect_digest ?? null,
      affected_row_count: latestExec?.affected_row_count ?? null,
      warning: null,
    };
  } else if (proposal.status === "UNDO_BLOCKED" || latestComp?.status === "UNDO_BLOCKED") {
    executionOutcome = {
      state: "COMPENSATION_BLOCKED",
      label: "Compensation blocked",
      proves: "Compensating undo was refused because target state drifted after initial execution.",
      does_not_prove: "Does not revert target state; manual operator review is required.",
      updated_at: latestComp?.created_at ?? proposal.updated_at,
      reference_id: latestComp?.id ?? latestExec?.receipt_id ?? null,
      effect_digest: latestExec?.effect_digest ?? null,
      affected_row_count: latestExec?.affected_row_count ?? null,
      warning: latestComp?.blocked_reason ?? "Target record changed after Handrail applied; undo blocked.",
    };
  } else if (proposal.reconciliation_required || latestAttempt?.verification_status === "reconciliation_required") {
    executionOutcome = {
      state: "EXECUTION_UNCERTAIN",
      label: "Execution uncertain — reconciliation required",
      proves: "An apply attempt was dispatched and ended without a confirmed receipt acknowledgement.",
      does_not_prove: "Does not prove whether the target committed or aborted; do not blindly retry.",
      updated_at: latestAttempt?.finished_at ?? latestExec?.created_at ?? proposal.updated_at,
      reference_id: latestExec?.receipt_id ?? latestAttempt?.id ?? null,
      effect_digest: latestExec?.effect_digest ?? null,
      affected_row_count: latestExec?.affected_row_count ?? null,
      warning: "Target outcome is uncertain. Inspect the target receipt ledger and run reconciliation.",
    };
  } else if (proposal.status === "FAILED" || (latestExec && latestExec.status === "failed")) {
    executionOutcome = {
      state: "EXECUTION_FAILED",
      label: "Execution failed",
      proves: "The Edge reported an execution error without recording a committed target receipt.",
      does_not_prove: "Does not establish external state if failure happened after partial network transmission.",
      updated_at: latestExec?.created_at ?? proposal.updated_at,
      reference_id: latestExec?.id ?? null,
      effect_digest: null,
      affected_row_count: latestExec?.affected_row_count ?? 0,
      warning: latestExec?.error_code ? `Edge reported error code: ${latestExec.error_code}` : "Execution failed.",
    };
  } else if (latestExec && (latestExec.receipt_id || latestExec.status === "applied")) {
    executionOutcome = {
      state: "EXECUTED_RECEIPT_RECORDED",
      label: "Target receipt recorded",
      proves: `Target adapter recorded receipt ${latestExec.receipt_id ?? latestExec.id} (${latestExec.affected_row_count} row(s)).`,
      does_not_prove: "A target receipt alone does not prove the business postcondition currently holds without independent readback.",
      updated_at: latestExec.created_at,
      reference_id: latestExec.receipt_id ?? latestExec.id,
      effect_digest: latestExec.effect_digest ?? null,
      affected_row_count: latestExec.affected_row_count,
      warning: null,
    };
  } else if (proposal.status === "APPLYING") {
    executionOutcome = {
      state: "DISPATCHED",
      label: "Dispatched to Edge Gateway",
      proves: "An approved apply task was queued for customer Edge execution.",
      does_not_prove: "Does not prove the target system has been modified or acknowledged.",
      updated_at: latestAttempt?.started_at ?? proposal.updated_at,
      reference_id: latestAttempt?.id ?? null,
      effect_digest: null,
      affected_row_count: null,
      warning: "Awaiting Edge execution receipt.",
    };
  } else {
    executionOutcome = {
      state: "NOT_ATTEMPTED",
      label: isShadow
        ? "Not attempted (shadow-only — zero writes)"
        : proposal.status === "STALE"
          ? "Not attempted (aborted as stale — 0 receipts)"
          : isNoOp
            ? "Not attempted (no-op)"
            : isDenied
              ? "Not attempted (blocked by policy)"
              : "Not attempted",
      proves: isShadow
        ? "Proposal ran strictly in shadow observation mode; zero customer-target writes were requested."
        : "No target write receipt was committed for this proposal.",
      does_not_prove: "Does not prove target state was unchanged by external non-Handrail actors.",
      updated_at: proposal.updated_at,
      reference_id: null,
      effect_digest: null,
      affected_row_count: 0,
      warning: null,
    };
  }

  // -------------------------------------------------------------------------
  // Truth 2 — Independent target readback
  // -------------------------------------------------------------------------
  const hasExecutedWrite =
    Boolean(latestExec) ||
    proposal.status === "APPLIED" ||
    proposal.status === "UNDONE" ||
    proposal.status === "UNDO_PENDING" ||
    proposal.status === "UNDO_BLOCKED";
  let targetReadback: ConsoleEvidenceFiveTruths["target_readback"];
  if (isShadow || isNoOp || isDenied || isHumanRejected || proposal.status === "STALE") {
    targetReadback = {
      state: "NOT_REQUIRED",
      label: isShadow ? "No target writes; read-only preview only" : "Not required (zero writes)",
      proves: isShadow
        ? "Read-only shadow preview inspected target state without mutating rows."
        : "No target write occurred, so post-write readback verification is not applicable.",
      does_not_prove: isShadow
        ? "A shadow preview is not an execution receipt and does not guarantee live apply would succeed."
        : "Does not certify subsequent out-of-band target changes.",
      updated_at: proposal.updated_at,
      reference_id: null,
      verification_status: null,
      warning: null,
    };
  } else if (hasExecutedWrite && latestAttempt?.verification_status === "verified") {
    targetReadback = {
      state: "VERIFIED",
      label: "Independent readback verified",
      proves: "A separate post-write target readback confirmed the expected postcondition.",
      does_not_prove: "Does not prevent later external edits or prove external evidence checkpointing.",
      updated_at: latestAttempt.finished_at ?? latestAttempt.started_at,
      reference_id: latestAttempt.id,
      verification_status: latestAttempt.verification_status,
      warning: null,
    };
  } else if (
    latestAttempt?.verification_status === "failed" &&
    latestAttempt.error_code?.toUpperCase().includes("UNAVAILABLE")
  ) {
    targetReadback = {
      state: "UNAVAILABLE",
      label: "Independent readback unavailable",
      proves: "Readback could not complete due to target or Edge unavailability.",
      does_not_prove: "Execution cannot be treated as verified while readback is unavailable.",
      updated_at: latestAttempt.finished_at ?? latestAttempt.started_at,
      reference_id: latestAttempt.id,
      verification_status: latestAttempt.verification_status,
      warning: `Readback unavailable (${latestAttempt.error_code}) — outcome is unverified.`,
    };
  } else if (latestAttempt?.verification_status === "failed") {
    targetReadback = {
      state: "MISMATCH",
      label: "Readback postcondition mismatch",
      proves: "Independent readback observed target state diverging from the expected postcondition.",
      does_not_prove: "Does not confirm the intended business outcome succeeded.",
      updated_at: latestAttempt.finished_at ?? latestAttempt.started_at,
      reference_id: latestAttempt.id,
      verification_status: latestAttempt.verification_status,
      warning: latestAttempt.error_code
        ? `Readback mismatch (${latestAttempt.error_code}). Investigate target state immediately.`
        : "Independent readback did not match expected postcondition.",
    };
  } else if (
    proposal.reconciliation_required ||
    proposal.status === "APPLYING" ||
    latestAttempt?.verification_status === "reconciliation_required" ||
    latestAttempt?.verification_status === "attempted"
  ) {
    targetReadback = {
      state: "PENDING",
      label: "Readback pending",
      proves: "Execution is in progress or awaiting reconciliation readback.",
      does_not_prove: "Does not prove the target postcondition was achieved.",
      updated_at: latestAttempt?.started_at ?? proposal.updated_at,
      reference_id: latestAttempt?.id ?? null,
      verification_status: latestAttempt?.verification_status ?? "pending",
      warning: "Independent postcondition readback has not completed yet.",
    };
  } else {
    targetReadback = {
      state: "NOT_RUN",
      label: "Independent readback not run",
      proves: "No post-write independent readback attempt has been recorded.",
      does_not_prove: "Target postcondition is unverified.",
      updated_at: latestAttempt?.started_at ?? null,
      reference_id: latestAttempt?.id ?? null,
      verification_status: latestAttempt?.verification_status ?? null,
      warning: latestExec ? "Execution receipt recorded without an independent readback verification." : null,
    };
  }

  // -------------------------------------------------------------------------
  // Truth 3 — Event-chain integrity
  // -------------------------------------------------------------------------
  let eventChain: ConsoleEvidenceFiveTruths["event_chain"];
  if (sortedEvents.length === 0) {
    eventChain = {
      state: "NOT_AVAILABLE",
      label: "No audit events recorded",
      proves: "No audit event records were found for this aggregate.",
      does_not_prove: "Does not confirm an intact audit trail.",
      updated_at: null,
      reference_id: null,
      event_count: 0,
      v2_events: 0,
      legacy_v1_events: 0,
      broken_at_sequence: null,
      warning: "Audit timeline is empty.",
    };
  } else if (!chainVerification.valid) {
    eventChain = {
      state: "INVALID",
      label: `Audit chain corrupted at sequence #${chainVerification.brokenAt ?? "?"}`,
      proves: "Stored event digests failed verification against their declared hash protocol.",
      does_not_prove: "This chain MUST NOT be treated as valid evidence; standard export is blocked (409).",
      updated_at: lastEvent?.occurred_at ?? null,
      reference_id: lastEvent ? `seq:${lastEvent.sequence}` : null,
      event_count: sortedEvents.length,
      v2_events: chainVerification.v2Count,
      legacy_v1_events: chainVerification.legacyV1Count,
      broken_at_sequence: chainVerification.brokenAt ?? null,
      warning: chainVerification.reason ?? "Stored audit event chain failed integrity verification.",
    };
  } else if (chainVerification.legacyV1Count === 0 && chainVerification.v2Count > 0) {
    eventChain = {
      state: "V2_VALID",
      label: `Valid v2 chain (${sortedEvents.length} event${sortedEvents.length === 1 ? "" : "s"})`,
      proves: "Every event cryptographically binds tenant, aggregate, event ID, actor identity/role, payload, sequence, timestamp, and previous digest.",
      does_not_prove: "A local hash chain alone cannot detect a privileged database rewrite of an unanchored tail.",
      updated_at: lastEvent?.occurred_at ?? null,
      reference_id: lastEvent ? `seq:${lastEvent.sequence}` : null,
      event_count: sortedEvents.length,
      v2_events: chainVerification.v2Count,
      legacy_v1_events: 0,
      broken_at_sequence: null,
      warning: null,
    };
  } else if (chainVerification.legacyV1Count > 0 && chainVerification.v2Count > 0) {
    eventChain = {
      state: "V1_TO_V2_VALID",
      label: `Valid v1→v2 chain (${chainVerification.legacyV1Count} legacy v1, ${chainVerification.v2Count} v2)`,
      proves: "Monotonic v1-to-v2 upgrade chain is internally consistent with no v2→v1 downgrade.",
      does_not_prove: "Legacy v1 prefix events do not cryptographically bind tenant_id, aggregate_id, event id, or actor attribution.",
      updated_at: lastEvent?.occurred_at ?? null,
      reference_id: lastEvent ? `seq:${lastEvent.sequence}` : null,
      event_count: sortedEvents.length,
      v2_events: chainVerification.v2Count,
      legacy_v1_events: chainVerification.legacyV1Count,
      broken_at_sequence: null,
      warning: `${chainVerification.legacyV1Count} legacy v1 event(s) have narrower metadata binding than v2.`,
    };
  } else {
    eventChain = {
      state: "V1_VALID_LEGACY",
      label: `Valid legacy v1 chain (${sortedEvents.length} event${sortedEvents.length === 1 ? "" : "s"})`,
      proves: "Legacy v1 sequence, payload, and prevDigest links match stored digests.",
      does_not_prove: "Legacy v1 digests do not bind tenant_id, aggregate_id, event id, or actor attribution, nor prevent privileged DB rewrites.",
      updated_at: lastEvent?.occurred_at ?? null,
      reference_id: lastEvent ? `seq:${lastEvent.sequence}` : null,
      event_count: sortedEvents.length,
      v2_events: 0,
      legacy_v1_events: chainVerification.legacyV1Count,
      broken_at_sequence: null,
      warning: "Legacy v1 protocol does not cryptographically bind tenant or actor metadata.",
    };
  }

  // -------------------------------------------------------------------------
  // Truth 4 — External checkpoint / anchor
  // -------------------------------------------------------------------------
  const sortedAnchors = [...anchors].sort((a, b) => b.covered_to_sequence - a.covered_to_sequence);
  const forkAnchor = sortedAnchors.find((a) => a.state === "FORK_DETECTED") ?? null;
  const latestFullyAnchored =
    sortedAnchors.find(
      (a) =>
        a.anchored &&
        a.state === "ANCHORED" &&
        a.signed_tree_head !== null &&
        a.inclusion_proof !== null &&
        a.archive_record !== null &&
        a.witness_receipt !== null
    ) ?? null;
  const latestAnchor = forkAnchor ?? latestFullyAnchored ?? sortedAnchors[0] ?? null;
  const hasPendingOutbox = outboxRows.some((o) => o.status !== "ACKNOWLEDGED");
  const anchoredThroughSequence =
    !forkAnchor && latestFullyAnchored ? Math.min(latestFullyAnchored.covered_to_sequence, lastSequence) : 0;
  const unanchoredTailEvents = Math.max(0, lastSequence - anchoredThroughSequence);

  let anchorStatus: ExternalCheckpointTruthState;
  let externalCheckpoint: ConsoleEvidenceFiveTruths["external_checkpoint"];

  if (!chainVerification.valid || forkAnchor !== null) {
    anchorStatus = "INVALID";
    externalCheckpoint = {
      state: "INVALID",
      label: forkAnchor ? "Checkpoint fork/equivocation detected" : "Invalid (corrupt chain)",
      proves: "Anchor integrity cannot be trusted due to chain corruption or fork detection.",
      does_not_prove: "Evidence is NOT validly anchored.",
      updated_at: (forkAnchor ?? latestAnchor)?.updated_at ?? lastEvent?.occurred_at ?? null,
      reference_id: (forkAnchor ?? latestAnchor)?.checkpoint_id ?? null,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: (forkAnchor ?? latestAnchor)?.archive_record?.versionId ?? null,
      retain_until_date: (forkAnchor ?? latestAnchor)?.archive_record?.retainUntilDate ?? null,
      warning: (forkAnchor ?? latestAnchor)?.failure_reason ?? "Chain corruption invalidates checkpoint anchoring.",
    };
  } else if (latestFullyAnchored) {
    anchorStatus = "ANCHORED";
    externalCheckpoint = {
      state: "ANCHORED",
      label:
        unanchoredTailEvents > 0
          ? `Anchored through seq #${anchoredThroughSequence} (${unanchoredTailEvents} unanchored tail)`
          : `Anchored through seq #${anchoredThroughSequence}`,
      proves: `Event prefix through sequence #${anchoredThroughSequence} has a signed Ed25519 tree head, Merkle inclusion proof, version-pinned COMPLIANCE archive (${latestFullyAnchored.archive_record!.versionId}), and witness receipt.`,
      does_not_prove:
        unanchoredTailEvents > 0
          ? `${unanchoredTailEvents} newer event(s) after sequence #${anchoredThroughSequence} are NOT yet externally anchored; offline verification still requires an independently trusted key root.`
          : "Offline verification still requires an independently bootstrapped trust store; checkpointing proves recorded history integrity, not target business effects.",
      updated_at: latestFullyAnchored.anchored_at ?? latestFullyAnchored.updated_at,
      reference_id: latestFullyAnchored.checkpoint_id,
      anchored_through_sequence: anchoredThroughSequence,
      unanchored_tail_events: unanchoredTailEvents,
      archive_version_id: latestFullyAnchored.archive_record!.versionId,
      retain_until_date: latestFullyAnchored.archive_record!.retainUntilDate,
      warning:
        unanchoredTailEvents > 0
          ? `${unanchoredTailEvents} newer event(s) remain outside the latest external checkpoint anchor.`
          : null,
    };
  } else if (latestAnchor?.archive_record) {
    // Archive-only or witness-pending MUST NEVER be promoted to ANCHORED
    anchorStatus = "ARCHIVED";
    externalCheckpoint = {
      state: "ARCHIVED",
      label: "Archived (unwitnessed — not yet anchored)",
      proves: `Signed tree head was archived at version ${latestAnchor.archive_record.versionId} with COMPLIANCE retention until ${latestAnchor.archive_record.retainUntilDate}.`,
      does_not_prove: "Not yet fully ANCHORED because required witness acknowledgement is missing.",
      updated_at: latestAnchor.updated_at,
      reference_id: latestAnchor.checkpoint_id,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: latestAnchor.archive_record.versionId,
      retain_until_date: latestAnchor.archive_record.retainUntilDate,
      warning: latestAnchor.failure_reason ?? "Archived in WORM storage, awaiting witness receipt before ANCHORED.",
    };
  } else if (latestAnchor?.state === "ARCHIVE_FAILED") {
    anchorStatus = "ARCHIVE_FAILED";
    externalCheckpoint = {
      state: "ARCHIVE_FAILED",
      label: "Immutable archive failed",
      proves: "Signed tree head could not be durably archived and read back from Object Lock storage.",
      does_not_prove: "Events are NOT externally anchored.",
      updated_at: latestAnchor.updated_at,
      reference_id: latestAnchor.checkpoint_id,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: null,
      retain_until_date: null,
      warning: latestAnchor.failure_reason ?? "S3 Object Lock archival failed; retry pending.",
    };
  } else if (latestAnchor?.state === "SIGNED") {
    anchorStatus = "SIGNED";
    externalCheckpoint = {
      state: "SIGNED",
      label: "Signed only (not archived or anchored)",
      proves: "A signed tree head exists in Account B state.",
      does_not_prove: "Not yet durably archived in Object Lock or witnessed; NOT anchored.",
      updated_at: latestAnchor.updated_at,
      reference_id: latestAnchor.checkpoint_id,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: null,
      retain_until_date: null,
      warning: "Checkpoint is signed only; archival and witness confirmation are still incomplete.",
    };
  } else if (latestAnchor?.state === "SIGN_FAILED") {
    anchorStatus = "SIGN_FAILED";
    externalCheckpoint = {
      state: "SIGN_FAILED",
      label: "Checkpoint signing failed",
      proves: "Merkle leaves were persisted in Account B, but KMS Ed25519 signing failed.",
      does_not_prove: "Events are NOT externally anchored.",
      updated_at: latestAnchor.updated_at,
      reference_id: latestAnchor.checkpoint_id,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: null,
      retain_until_date: null,
      warning: latestAnchor.failure_reason ?? "Checkpoint signing failed; retry pending.",
    };
  } else if (hasPendingOutbox || latestAnchor !== null) {
    anchorStatus = "ANCHOR_PENDING";
    externalCheckpoint = {
      state: "ANCHOR_PENDING",
      label: `Anchor pending (${lastSequence} unanchored event${lastSequence === 1 ? "" : "s"})`,
      proves: "Event commitments are queued durably in the transactional checkpoint outbox for Account B anchoring.",
      does_not_prove: "Not yet externally signed, archived, or witnessed.",
      updated_at: outboxRows[outboxRows.length - 1]?.updated_at ?? lastEvent?.occurred_at ?? null,
      reference_id: outboxRows[outboxRows.length - 1]?.id ?? null,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: null,
      retain_until_date: null,
      warning: "External checkpoint anchoring is pending; bundle is valid-unanchored until Account B completes.",
    };
  } else {
    anchorStatus = "NOT_SUBMITTED";
    externalCheckpoint = {
      state: "NOT_SUBMITTED",
      label: `Not submitted (${lastSequence} unanchored event${lastSequence === 1 ? "" : "s"})`,
      proves: "No external checkpoint submission exists for this proposal yet.",
      does_not_prove: "Cannot detect privileged database tail rewrites without an external checkpoint.",
      updated_at: lastEvent?.occurred_at ?? null,
      reference_id: null,
      anchored_through_sequence: 0,
      unanchored_tail_events: lastSequence,
      archive_version_id: null,
      retain_until_date: null,
      warning: "Events have not been submitted for external checkpoint anchoring.",
    };
  }

  // -------------------------------------------------------------------------
  // Truth 5 — Witness freshness and consistency
  // -------------------------------------------------------------------------
  const witnessReceipt = forkAnchor
    ? forkAnchor.witness_receipt
    : (latestFullyAnchored?.witness_receipt ?? latestAnchor?.witness_receipt ?? null);
  const latestKnownTreeSize = input.latestKnownTreeSize ?? null;
  let witnessFreshness: ConsoleEvidenceFiveTruths["witness_freshness"];

  if (forkAnchor !== null) {
    const isRollback = Boolean(forkAnchor.failure_reason?.toUpperCase().includes("ROLLBACK"));
    witnessFreshness = {
      state: isRollback ? "ROLLBACK_DETECTED" : "FORK_DETECTED",
      label: isRollback ? "Witness detected log rollback" : "Witness detected equivocation / fork",
      proves: "Witness rejected a non-monotonic or conflicting tree head.",
      does_not_prove: "Log consistency is broken; treat affected history as security-incident evidence.",
      updated_at: forkAnchor.updated_at,
      reference_id: forkAnchor.checkpoint_id,
      trust_domain: witnessReceipt?.trustDomain ?? null,
      witnessed_tree_size: witnessReceipt?.treeSize ?? null,
      latest_known_tree_size: latestKnownTreeSize,
      warning: forkAnchor.failure_reason ?? "Witness rejected conflicting tree head.",
    };
  } else if (witnessReceipt) {
    if (witnessReceipt.trustDomain === "local_test_double") {
      witnessFreshness = {
        state: "TRUST_DOMAIN_UNVERIFIED",
        label: `Witnessed by local test double (tree size ${witnessReceipt.treeSize})`,
        proves: "Append-only consistency was checked by a deterministic local test double witness.",
        does_not_prove:
          "A local test double is NOT an independently administered production witness trust domain (requires D5 AWS qualification).",
        updated_at: witnessReceipt.witnessedAt,
        reference_id: witnessReceipt.witnessId,
        trust_domain: witnessReceipt.trustDomain,
        witnessed_tree_size: witnessReceipt.treeSize,
        latest_known_tree_size: latestKnownTreeSize,
        warning: "Witness trust domain is local_test_double (unverified for production independence).",
      };
    } else if (latestKnownTreeSize !== null && witnessReceipt.treeSize < latestKnownTreeSize) {
      witnessFreshness = {
        state: "CONSISTENT_BUT_OLDER",
        label: `Consistent at tree size ${witnessReceipt.treeSize} (older than latest ${latestKnownTreeSize})`,
        proves: `Witness '${witnessReceipt.witnessId}' verified append-only consistency at tree size ${witnessReceipt.treeSize}.`,
        does_not_prove:
          "This checkpoint is older than the latest known tree head; verify consistency up to the latest head to rule out tail truncation.",
        updated_at: witnessReceipt.witnessedAt,
        reference_id: witnessReceipt.witnessId,
        trust_domain: witnessReceipt.trustDomain,
        witnessed_tree_size: witnessReceipt.treeSize,
        latest_known_tree_size: latestKnownTreeSize,
        warning:
          witnessReceipt.trustDomain === "account_b_co_located"
            ? "Older checkpoint AND co-located Account B witness (protects against Account A only)."
            : `Checkpoint tree size (${witnessReceipt.treeSize}) is older than latest observed tree size (${latestKnownTreeSize}).`,
      };
    } else {
      witnessFreshness = {
        state: "CONSISTENT_CURRENT",
        label: `Witnessed consistent (tree size ${witnessReceipt.treeSize})`,
        proves: `Witness '${witnessReceipt.witnessId}' verified append-only consistency at tree size ${witnessReceipt.treeSize}.`,
        does_not_prove:
          "Offline verifiers must still compare against a separately supplied latest witness tree head to prove real-time freshness.",
        updated_at: witnessReceipt.witnessedAt,
        reference_id: witnessReceipt.witnessId,
        trust_domain: witnessReceipt.trustDomain,
        witnessed_tree_size: witnessReceipt.treeSize,
        latest_known_tree_size: latestKnownTreeSize ?? witnessReceipt.treeSize,
        warning:
          witnessReceipt.trustDomain === "account_b_co_located"
            ? "Witness is co-located inside Account B (protects against Account A compromise only; independent external witness required for stronger separation)."
            : null,
      };
    }
  } else if (latestAnchor?.state === "WITNESS_PENDING" || hasPendingOutbox) {
    witnessFreshness = {
      state: "WITNESS_PENDING",
      label: "Witness confirmation pending",
      proves: "No witness receipt has been persisted for this checkpoint yet.",
      does_not_prove: "Cannot rule out split-view history or rollback until an independent witness signs.",
      updated_at: latestAnchor?.updated_at ?? null,
      reference_id: latestAnchor?.checkpoint_id ?? null,
      trust_domain: null,
      witnessed_tree_size: null,
      latest_known_tree_size: latestKnownTreeSize,
      warning: latestAnchor?.failure_reason ?? "Witness acknowledgement is pending.",
    };
  } else {
    witnessFreshness = {
      state: "WITNESS_UNAVAILABLE",
      label: "No witness receipt available",
      proves: "No witness receipt exists for this proposal.",
      does_not_prove: "Freshness and split-view resistance are unproven.",
      updated_at: null,
      reference_id: null,
      trust_domain: null,
      witnessed_tree_size: null,
      latest_known_tree_size: latestKnownTreeSize,
      warning: "No witness confirmation recorded.",
    };
  }

  return {
    fiveTruths: {
      execution_outcome: executionOutcome,
      target_readback: targetReadback,
      event_chain: eventChain,
      external_checkpoint: externalCheckpoint,
      witness_freshness: witnessFreshness,
    },
    chainVerification,
    latestAnchor,
    anchorStatus,
    anchoredThroughSequence,
    unanchoredTailEvents,
  };
}

export interface BuildServerEvidenceBundleInput {
  proposal: ChangeProposalRow;
  environment: EnvironmentRow | null;
  approval: ApprovalDecisionRow | null;
  executions: ExecutionRecordRow[];
  attempts: ExecutionAttemptRow[];
  compensations: CompensationRecordRow[];
  events: AuditEventRow[];
  anchors: CheckpointAnchorRow[];
  outboxRows: CheckpointOutboxRow[];
  signingKeys: SigningKeyRow[];
  witnessKeys?: TrustedWitnessKeyEntryV1[];
  latestKnownTreeSize?: number | null;
  trustRootFingerprintSha256?: string | null;
  trustStoreVersion?: number | null;
  forensic: boolean;
  exportedAtIso: string;
}

/**
 * Builds a deterministic, redacted server-side `EvidenceBundleV2` using persisted D1/D2 records.
 * Performs ZERO remote AWS KMS/S3 calls and NEVER fabricates missing checkpoints.
 */
export function buildServerEvidenceBundleV2(input: BuildServerEvidenceBundleInput): {
  bundle: EvidenceBundleV2;
  chainVerified: boolean;
} {
  const derived = deriveConsoleEvidenceFiveTruths({
    proposal: input.proposal,
    executions: input.executions,
    attempts: input.attempts,
    compensations: input.compensations,
    events: input.events,
    anchors: input.anchors,
    outboxRows: input.outboxRows,
    latestKnownTreeSize: input.latestKnownTreeSize,
  });

  const sortedEvents = [...input.events].sort((a, b) => a.sequence - b.sequence);
  const lastEvent = sortedEvents[sortedEvents.length - 1] ?? null;
  const anchorRow = derived.latestAnchor;
  const anchorProof: EvidenceAnchorProofV2 | null =
    anchorRow &&
    anchorRow.signed_tree_head &&
    anchorRow.inclusion_proof &&
    anchorRow.archive_record
      ? {
          leafOpening: anchorRow.leaf_opening,
          signedTreeHead: anchorRow.signed_tree_head,
          inclusionProof: anchorRow.inclusion_proof,
          consistencyProof: anchorRow.consistency_proof,
          archiveRecord: anchorRow.archive_record,
          witnessReceipt: anchorRow.witness_receipt,
        }
      : null;

  const checkpointKeys: TrustedPublicKeyEntryV1[] = input.signingKeys
    .filter((k) => (k.purpose ?? "approval") === "evidence_checkpoint")
    .map((k) => ({
      kid: k.kid,
      public_key_pem: k.public_key_pem,
      purpose: "evidence_checkpoint",
      algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
      status: k.status,
      not_before: k.not_before ?? null,
      not_after: k.not_after ?? null,
      revoked_at: k.revoked_at ?? null,
      compromised_at: k.compromised_at ?? null,
      revocation_reason: k.revocation_reason ?? null,
    }));

  const witnessKeys: TrustedWitnessKeyEntryV1[] = [...(input.witnessKeys ?? [])];

  const limitations: string[] = [
    "Offline verification proves internal bundle integrity and cryptographic consistency against a separately bootstrapped public-key trust store.",
    "Key histories embedded inside this bundle are informational only; auditors MUST supply an independently verified trust store (--trust-store) and root fingerprint out-of-band.",
    "Target execution receipts recorded in this bundle are Control-Plane-recorded source records unless separately signed by the target system.",
  ];
  if (input.forensic && !derived.chainVerification.valid) {
    limitations.unshift(
      "CRITICAL FORENSIC EXPORT ONLY: Stored audit event chain failed integrity verification. This bundle MUST NEVER be accepted as valid verified evidence."
    );
  }
  if (derived.chainVerification.legacyV1Count > 0) {
    limitations.push(
      `${derived.chainVerification.legacyV1Count} legacy v1 event(s) do not cryptographically bind tenant_id, aggregate_id, event id, or actor attribution.`
    );
  }
  if (derived.unanchoredTailEvents > 0) {
    limitations.push(
      `${derived.unanchoredTailEvents} event(s) remain outside an external verified checkpoint anchor (unanchored tail).`
    );
  }
  if (anchorProof) {
    limitations.push(
      "Archive Object Lock metadata reflects Account B's verified readback claim at archival time; offline verification does not contact AWS S3 live."
    );
    limitations.push(
      "Freshness against the latest log history requires comparing against an independently supplied latest witnessed tree head (--latest-tree-head)."
    );
  }

  const unsignedBundle = {
    schema_version: 2 as const,
    export: {
      export_id: randomUUID(),
      exported_at: normalizeAuditTimestamp(input.exportedAtIso),
      protocol_version: EVIDENCE_BUNDLE_PROTOCOL_V2,
      producer: "Handrail" as const,
      integrity_mode:
        !derived.chainVerification.valid && input.forensic
          ? ("INVALID_FORENSIC_ONLY" as const)
          : ("STANDARD" as const),
    },
    proposal: {
      id: input.proposal.id,
      tenant_id: input.proposal.tenant_id,
      action: `${input.proposal.action_name}@${input.proposal.action_version}`,
      action_name: input.proposal.action_name,
      action_version: input.proposal.action_version,
      environment_id: input.proposal.environment_id,
      environment: input.environment?.name ?? input.proposal.environment_id,
      mode: input.proposal.mode,
      status: input.proposal.status,
      terminal_reason: input.proposal.terminal_reason,
      decision_source: input.proposal.decision_source,
      reconciliation_required: input.proposal.reconciliation_required,
      parameters: input.proposal.parameters,
      request_digest: input.proposal.request_digest,
      preview_digest: input.proposal.preview_digest,
      target_set_digest: input.proposal.target_set_digest,
      policy_version: input.proposal.policy_version,
      policy_digest: input.proposal.policy_digest,
      expires_at: normalizeAuditTimestamp(input.proposal.expires_at),
      created_at: normalizeAuditTimestamp(input.proposal.created_at),
      updated_at: normalizeAuditTimestamp(input.proposal.updated_at),
    },
    approval: input.approval
      ? {
          id: input.approval.id,
          decision: input.approval.decision,
          reviewer_id: input.approval.reviewer_id,
          exact_preview_digest: input.approval.exact_preview_digest ?? input.proposal.preview_digest,
          policy_version: input.approval.policy_version ?? input.proposal.policy_version,
          reason: input.approval.reason,
          approved_at: normalizeAuditTimestamp(input.approval.created_at),
          artifact: input.approval.artifact_json
            ? (input.approval.artifact_json as unknown as Record<string, unknown>)
            : null,
        }
      : null,
    execution: {
      source_authenticity: "control_plane_recorded_source_record" as const,
      receipts: input.executions.map((ex) => ({
        id: ex.id,
        lease_id: ex.lease_id,
        epoch: ex.epoch,
        status: ex.status,
        receipt_id: ex.receipt_id,
        affected_row_count: ex.affected_row_count,
        effect_digest: ex.effect_digest,
        error_code: ex.error_code,
        created_at: normalizeAuditTimestamp(ex.created_at),
      })),
    },
    readback: {
      attempts: input.attempts.map((att) => ({
        id: att.id,
        edge_id: att.edge_id,
        lease_id: att.lease_id,
        lease_epoch: att.lease_epoch,
        status: att.status,
        verification_status: att.verification_status,
        target_receipt_digest: att.target_receipt_digest,
        error_code: att.error_code,
        started_at: normalizeAuditTimestamp(att.started_at),
        finished_at: att.finished_at ? normalizeAuditTimestamp(att.finished_at) : null,
      })),
      compensations: input.compensations.map((c) => ({
        id: c.id,
        status: c.status,
        changed_columns: c.changed_columns,
        undo_digest: c.undo_digest,
        blocked_reason: c.blocked_reason,
        actor_id: c.actor_id,
        created_at: normalizeAuditTimestamp(c.created_at),
      })),
    },
    events: sortedEvents.map((e) => ({
      id: e.id,
      tenant_id: e.tenant_id,
      aggregate_id: e.aggregate_id,
      sequence: e.sequence,
      hash_version: e.hash_version,
      event_type: e.event_type,
      actor_id: e.actor_id,
      actor_role: e.actor_role,
      payload: e.payload,
      prev_hash: e.prev_hash,
      digest: e.digest,
      occurred_at: normalizeAuditTimestamp(e.occurred_at),
    })),
    event_chain: {
      protocols: derived.chainVerification.hashVersions,
      event_count: sortedEvents.length,
      v2_events: derived.chainVerification.v2Count,
      legacy_v1_events: derived.chainVerification.legacyV1Count,
      last_sequence: lastEvent?.sequence ?? 0,
      last_digest: lastEvent?.digest ?? null,
      chain_valid: derived.chainVerification.valid,
      broken_at_sequence: derived.chainVerification.brokenAt ?? null,
      failure_reason: derived.chainVerification.reason ?? null,
    },
    anchor_status: derived.anchorStatus,
    anchored_through_sequence: derived.anchoredThroughSequence,
    unanchored_tail_events: derived.unanchoredTailEvents,
    anchor: anchorProof,
    five_truths: derived.fiveTruths,
    checkpoint_key_history: checkpointKeys,
    witness_key_history: witnessKeys,
    trust: {
      bootstrap_required: true as const,
      root_fingerprint_sha256: input.trustRootFingerprintSha256 ?? null,
      trust_store_version: input.trustStoreVersion ?? null,
      note: "Supply an independently obtained EvidenceTrustStoreV1 (--trust-store) and pin its root_fingerprint_sha256 out-of-band; embedded bundle keys are never implicitly trusted.",
    },
    limitations,
  };

  const manifestDigest = createHash("sha256").update(canonicalizeJson(unsignedBundle), "utf8").digest("hex");
  const bundle: EvidenceBundleV2 = EvidenceBundleV2Schema.parse({
    ...unsignedBundle,
    manifest: {
      algorithm: "SHA-256",
      canonicalization: EVIDENCE_CANONICALIZATION_V1,
      digest: manifestDigest,
    },
  });

  return { bundle, chainVerified: derived.chainVerification.valid };
}
