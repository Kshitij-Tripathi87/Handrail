import {
  HandrailError,
  type ConsoleRecoverySummaryResponse,
  type ProposalRecoveryDetailResponse,
  type RecoveryAgentRunItem,
  type RecoveryBillingStatus,
  type RecoveryCheckpointItem,
  type RecoveryDeadLetterItem,
  type RecoveryNotificationItem,
  type RecoveryProposalItem,
} from "@handrail/contracts";
import { deriveConsoleEvidenceFiveTruths } from "./evidence-bundle.js";
import type { ControlPlaneStore } from "./store.js";

const QUARANTINED_RUN_STATES = new Set(["operator_required", "incompatible_checkpoint"]);
const RECOVERING_RUN_STATES = new Set(["recoverable", "recovering"]);
const DEGRADED_CHECKPOINT_STATES = new Set([
  "SIGN_FAILED",
  "ARCHIVE_FAILED",
  "WITNESS_PENDING",
  "FORK_DETECTED",
]);

function isReplaySafeTaskType(taskType: string): boolean {
  // APPLY tasks must NEVER be blindly replayed from DLQ without receipt verification!
  return taskType !== "APPLY";
}

export async function computeConsoleRecoverySummary(params: {
  store: ControlPlaneStore;
  tenantId: string;
  nowMs: number;
  environmentId?: string;
  g7CustomerWritesEnabled?: boolean;
}): Promise<ConsoleRecoverySummaryResponse> {
  const { store, tenantId, nowMs, environmentId } = params;
  const nowIso = new Date(nowMs).toISOString();

  const allEnvs = store.listEnvironments ? await store.listEnvironments(tenantId) : [];
  const envNameById = new Map(allEnvs.map((e) => [e.id, e.name]));
  if (environmentId && !envNameById.has(environmentId)) {
    throw new HandrailError("NOT_FOUND", `Environment '${environmentId}' not found`);
  }

  const [
    allProposals,
    allRuns,
    deadLetters,
    anchors,
    notifications,
    subscription,
  ] = await Promise.all([
    store.listProposals(tenantId),
    store.listAgentRuns(tenantId),
    store.listDeadLetterOutbox(tenantId, 100),
    store.listCheckpointAnchors ? store.listCheckpointAnchors(tenantId) : Promise.resolve([]),
    store.listNotificationEnvelopes(tenantId, 100).catch(() => []),
    store.hasDurableBillingStorage?.() && store.getOrCreateTenantSubscription
      ? store.getOrCreateTenantSubscription(tenantId, "shadow_pilot_v1", nowIso).catch(() => null)
      : Promise.resolve(null),
  ]);

  const scopedProposals = environmentId
    ? allProposals.filter((p) => p.environment_id === environmentId)
    : allProposals;

  // 1. Proposals needing reconciliation / operator intervention
  const recoveryProposalsRaw = scopedProposals
    .filter((p) => p.reconciliation_required || Boolean(p.operator_intervention_required))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const proposals: RecoveryProposalItem[] = [];
  for (const p of recoveryProposalsRaw.slice(0, 50)) {
    const [executions, attempts] = await Promise.all([
      store.listExecutionRecords ? store.listExecutionRecords(tenantId, p.id) : Promise.resolve([]),
      store.listExecutionAttempts ? store.listExecutionAttempts(tenantId, p.id) : Promise.resolve([]),
    ]);
    const latestExec = executions[executions.length - 1] ?? null;
    const latestAttempt = attempts[attempts.length - 1] ?? null;
    const targetWritePossible =
      p.mode !== "shadow" &&
      (p.status === "APPLYING" ||
        p.reconciliation_required ||
        executions.length > 0 ||
        attempts.some((a) => a.stage === "apply" || a.status === "completed" || a.status === "reconciliation_required"));
    const receiptStatus: RecoveryProposalItem["receipt_status"] = latestExec?.receipt_id
      ? "recorded"
      : p.reconciliation_required
        ? "uncertain"
        : "none";
    proposals.push({
      proposal_id: p.id,
      action_name: p.action_name,
      environment_id: p.environment_id,
      environment_name: envNameById.get(p.environment_id) ?? null,
      status: p.status,
      mode: p.mode,
      reconciliation_required: Boolean(p.reconciliation_required),
      operator_intervention_required: Boolean(p.operator_intervention_required),
      reconciliation_attempts: p.reconciliation_attempts ?? 0,
      target_write_possible: targetWritePossible,
      receipt_status: receiptStatus,
      readback_status: latestAttempt?.verification_status ?? "none",
      updated_at: p.updated_at,
      link_to: `/actions?proposal=${encodeURIComponent(p.id)}`,
    });
  }

  // 2. Quarantined / recovering agent runs (strictly zero lease tokens exposed)
  const scopedRuns = environmentId
    ? allRuns.filter((r) => r.environment_id === environmentId)
    : allRuns;
  const recoveryRunsRaw = scopedRuns
    .filter((r) => {
      const state = r.recovery_state ?? "none";
      return QUARANTINED_RUN_STATES.has(state) || RECOVERING_RUN_STATES.has(state);
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const agentRuns: RecoveryAgentRunItem[] = [];
  let quarantinedRunsCount = 0;
  let recoveringRunsCount = 0;
  for (const run of recoveryRunsRaw) {
    const recState = run.recovery_state ?? "none";
    if (QUARANTINED_RUN_STATES.has(recState)) quarantinedRunsCount += 1;
    else if (RECOVERING_RUN_STATES.has(recState)) recoveringRunsCount += 1;

    if (agentRuns.length < 50) {
      const runAttempts = store.listAgentStepAttempts
        ? await store.listAgentStepAttempts(tenantId, run.id)
        : [];
      const ambiguousCount = runAttempts.filter(
        (a) =>
          a.status === "provider_call_started" ||
          a.status === "provider_call_unknown" ||
          a.recovery_disposition === "operator_required"
      ).length;
      agentRuns.push({
        run_id: run.id,
        agent_id: run.agent_id,
        environment_id: run.environment_id,
        environment_name: envNameById.get(run.environment_id) ?? null,
        status: run.status,
        recovery_state: recState,
        current_step: run.current_step,
        lease_epoch: run.lease_epoch ?? 0,
        recovery_count: run.recovery_attempts ?? 0,
        ambiguous_attempts: ambiguousCount,
        last_error: run.last_error ?? null,
        updated_at: run.updated_at,
      });
    }
  }

  // 3. Degraded / forked / unanchored evidence checkpoints & frozen outbox items
  const proposalEnvById = new Map(allProposals.map((p) => [p.id, p.environment_id]));
  const scopedAnchors = environmentId
    ? anchors.filter((a) => proposalEnvById.get(a.aggregate_id) === environmentId)
    : anchors;
  const evidenceCheckpoints: RecoveryCheckpointItem[] = [];
  let degradedCheckpointsCount = 0;
  let forkCheckpointsCount = 0;

  for (const a of scopedAnchors) {
    if (a.state === "FORK_DETECTED") {
      forkCheckpointsCount += 1;
    } else if (!a.anchored || DEGRADED_CHECKPOINT_STATES.has(a.state)) {
      degradedCheckpointsCount += 1;
    } else {
      continue;
    }
    if (evidenceCheckpoints.length < 50) {
      evidenceCheckpoints.push({
        aggregate_id: a.aggregate_id,
        checkpoint_id: a.checkpoint_id,
        state: a.state,
        anchored: a.anchored,
        failure_reason: a.failure_reason ?? null,
        updated_at: a.updated_at,
        link_to: `/evidence?proposal=${encodeURIComponent(a.aggregate_id)}`,
      });
    }
  }

  // Also check frozen (FAILED) checkpoint_outbox rows whose aggregate has no anchor yet
  if (store.listCheckpointOutboxForAggregates && scopedProposals.length > 0) {
    const outboxRows = await store.listCheckpointOutboxForAggregates(
      tenantId,
      scopedProposals.slice(0, 100).map((p) => p.id)
    );
    const seenCheckpointIds = new Set(evidenceCheckpoints.map((c) => c.checkpoint_id));
    for (const row of outboxRows) {
      if (row.status === "FAILED" && !seenCheckpointIds.has(row.id)) {
        forkCheckpointsCount += 1;
        seenCheckpointIds.add(row.id);
        if (evidenceCheckpoints.length < 50) {
          evidenceCheckpoints.push({
            aggregate_id: row.aggregate_id,
            checkpoint_id: row.id,
            state: "OUTBOX_FROZEN",
            anchored: false,
            failure_reason: row.last_error ?? "Conflicting Account B checkpoint response froze outbox item",
            updated_at: row.updated_at,
            link_to: `/evidence?proposal=${encodeURIComponent(row.aggregate_id)}`,
          });
        }
      } else if (row.status === "DEGRADED_UNWITNESSED" && !seenCheckpointIds.has(row.id)) {
        degradedCheckpointsCount += 1;
      }
    }
  }

  // 4. Dead-letter outbox tasks
  const scopedDeadLetters = environmentId
    ? deadLetters.filter((d) => d.environment_id === environmentId)
    : deadLetters;
  const deadLetterItems: RecoveryDeadLetterItem[] = scopedDeadLetters.slice(0, 50).map((d) => ({
    id: d.id,
    proposal_id: d.proposal_id,
    task_type: d.task_type,
    environment_id: d.environment_id,
    environment_name: envNameById.get(d.environment_id) ?? null,
    attempts: d.attempts,
    dead_letter_reason: d.dead_letter_reason ?? d.last_error_code ?? null,
    replay_safe: isReplaySafeTaskType(d.task_type),
    created_at: d.created_at,
  }));

  // 5. Ambiguous / failed notification envelopes (strictly redacted — ZERO ciphertext/email/tokens!)
  const problemNotifications = notifications.filter(
    (n) => n.status === "delivery_unknown" || n.status === "failed"
  );
  const deliveryUnknownCount = notifications.filter((n) => n.status === "delivery_unknown").length;
  const notificationItems: RecoveryNotificationItem[] = problemNotifications.slice(0, 25).map((n) => ({
    id: n.id,
    kind: n.kind,
    status: n.status,
    attempts: n.attempts,
    max_attempts: n.maxAttempts,
    provider_message_id: n.providerMessageId ?? null,
    last_error: n.lastError ?? null,
    expires_at: n.expiresAt,
    created_at: n.createdAt,
  }));

  // 6. Billing reconciliation health (never authorizes target writes)
  let billing: RecoveryBillingStatus | null = null;
  let billingIssues = 0;
  if (subscription) {
    billing = {
      state: subscription.state,
      plan_code: subscription.plan_code,
      reconciliation_status: subscription.reconciliation_status,
      last_reconciled_at: subscription.last_reconciled_at,
      reconcile_failures: subscription.reconcile_failures ?? 0,
      read_only_enforced: subscription.read_only_enforced,
      target_writes_authorized: false,
    };
    if (subscription.reconciliation_status !== "ok") {
      billingIssues = 1;
    }
  }

  return {
    schema_version: 1,
    generated_at: nowIso,
    environment_id: environmentId ?? null,
    g7_customer_writes_enabled: Boolean(params.g7CustomerWritesEnabled),
    counts: {
      proposals_needing_reconciliation: recoveryProposalsRaw.filter((p) => p.reconciliation_required).length,
      proposals_operator_intervention: recoveryProposalsRaw.filter((p) => Boolean(p.operator_intervention_required))
        .length,
      agent_runs_quarantined: quarantinedRunsCount,
      agent_runs_recovering: recoveringRunsCount,
      checkpoints_unanchored_or_degraded: degradedCheckpointsCount,
      checkpoints_fork_detected: forkCheckpointsCount,
      dead_letter_tasks: scopedDeadLetters.length,
      notifications_delivery_unknown: deliveryUnknownCount,
      billing_reconciliation_issues: billingIssues,
    },
    proposals,
    agent_runs: agentRuns,
    evidence_checkpoints: evidenceCheckpoints,
    dead_letters: deadLetterItems,
    notifications: notificationItems,
    billing,
  };
}

export async function computeProposalRecoveryDetail(params: {
  store: ControlPlaneStore;
  tenantId: string;
  proposalId: string;
  nowMs: number;
}): Promise<ProposalRecoveryDetailResponse> {
  const { store, tenantId, proposalId, nowMs } = params;
  const proposal = await store.getProposal(tenantId, proposalId);
  if (!proposal) {
    throw new HandrailError("NOT_FOUND", "Proposal not found");
  }

  const [env, executions, attempts, compensations, events, anchors, outboxRows, deadLetters, maxTreeSize] =
    await Promise.all([
      store.getEnvironmentById(tenantId, proposal.environment_id),
      store.listExecutionRecords ? store.listExecutionRecords(tenantId, proposalId) : Promise.resolve([]),
      store.listExecutionAttempts ? store.listExecutionAttempts(tenantId, proposalId) : Promise.resolve([]),
      store.listCompensationRecords ? store.listCompensationRecords(tenantId, proposalId) : Promise.resolve([]),
      store.getAuditEvents(tenantId, proposalId),
      store.listCheckpointAnchors ? store.listCheckpointAnchors(tenantId, proposalId) : Promise.resolve([]),
      store.listCheckpointOutboxForAggregates
        ? store.listCheckpointOutboxForAggregates(tenantId, [proposalId])
        : Promise.resolve([]),
      store.listDeadLetterOutbox(tenantId, 100),
      store.getMaxAnchoredTreeSize ? store.getMaxAnchoredTreeSize(tenantId) : Promise.resolve(null),
    ]);

  const derived = deriveConsoleEvidenceFiveTruths({
    proposal,
    executions,
    attempts,
    compensations,
    events,
    anchors,
    outboxRows,
    latestKnownTreeSize: maxTreeSize,
  });

  const targetWritePossible =
    proposal.mode !== "shadow" &&
    (proposal.status === "APPLYING" ||
      proposal.reconciliation_required ||
      executions.length > 0 ||
      attempts.some((a) => a.stage === "apply" || a.status === "completed" || a.status === "reconciliation_required"));

  const matchingDeadLetters: RecoveryDeadLetterItem[] = deadLetters
    .filter((d) => d.proposal_id === proposalId)
    .map((d) => ({
      id: d.id,
      proposal_id: d.proposal_id,
      task_type: d.task_type,
      environment_id: d.environment_id,
      environment_name: env?.name ?? null,
      attempts: d.attempts,
      dead_letter_reason: d.dead_letter_reason ?? d.last_error_code ?? null,
      replay_safe: isReplaySafeTaskType(d.task_type),
      created_at: d.created_at,
    }));

  // Operator actions NEVER include blind "retry_apply" or "force_complete"
  const allowedOperatorActions: Array<"reconcile"> =
    proposal.reconciliation_required || proposal.operator_intervention_required ? ["reconcile"] : [];

  return {
    schema_version: 1,
    generated_at: new Date(nowMs).toISOString(),
    proposal_id: proposal.id,
    action_name: proposal.action_name,
    environment_id: proposal.environment_id,
    environment_name: env?.name ?? null,
    status: proposal.status,
    mode: proposal.mode,
    reconciliation_required: Boolean(proposal.reconciliation_required),
    operator_intervention_required: Boolean(proposal.operator_intervention_required),
    reconciliation_attempts: proposal.reconciliation_attempts ?? 0,
    target_write_possible: targetWritePossible,
    allowed_operator_actions: allowedOperatorActions,
    attempts: attempts.map((a, idx) => ({
      id: a.id,
      attempt_number: a.lease_epoch > 0 ? a.lease_epoch : idx + 1,
      execution_kind: a.stage ?? a.status,
      verification_status: a.verification_status,
      error_code: a.error_code ?? null,
      started_at: a.started_at,
      finished_at: a.finished_at ?? null,
    })),
    executions: executions.map((e) => ({
      id: e.id,
      status: e.status,
      receipt_id: e.receipt_id ?? null,
      affected_row_count: e.affected_row_count,
      created_at: e.created_at,
    })),
    dead_letter_tasks: matchingDeadLetters,
    checkpoint_status: {
      anchor_state: derived.fiveTruths.external_checkpoint.state,
      anchored_through_sequence: derived.anchoredThroughSequence,
      unanchored_tail_events: derived.unanchoredTailEvents,
      witness_state: derived.fiveTruths.witness_freshness.state,
    },
  };
}
