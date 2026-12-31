import {
  ConsoleTimeRangeSchema,
  HandrailError,
  type ConsoleActivityBucket,
  type ConsoleActivityEvent,
  type ConsoleActivityResponse,
  type ConsoleAttentionItem,
  type ConsoleAttentionResponse,
  type ConsoleOverviewResponse,
  type ConsoleRecurringSignal,
  type ConsoleTimeRange,
} from "@handrail/contracts";
import { deriveConsoleEvidenceFiveTruths } from "./evidence-bundle.js";
import type {
  AuditEventRow,
  ControlPlaneStore,
  EdgeCredentialRow,
  EdgeGatewayRow,
  EnvironmentRow,
  ChangeProposalRow,
} from "./store.js";

const HEARTBEAT_FRESHNESS_MS = 5 * 60_000;
const APPROVAL_EXPIRY_SOON_MS = 15 * 60_000;
const AGENT_EXPIRY_SOON_MS = 7 * 24 * 60 * 60_000;
const MAX_EVIDENCE_SAMPLED_PROPOSALS = 100;

const EVENT_METADATA: Record<
  string,
  { label: string; outcome: ConsoleActivityEvent["outcome"] }
> = {
  "proposal.created": { label: "Proposal submitted", outcome: "info" },
  "proposal.shadow_preview_recorded": { label: "Shadow preview evaluated (no write)", outcome: "verified" },
  "proposal.shadow_no_op_recorded": { label: "Shadow no-op recorded", outcome: "info" },
  "proposal.no_op_recorded": { label: "No-op recorded", outcome: "info" },
  "proposal.policy_denied": { label: "Denied by deterministic policy", outcome: "blocked" },
  "proposal.preview_failed": { label: "Edge preview failed", outcome: "error" },
  "proposal.pending_review": { label: "Queued for human review", outcome: "warning" },
  "proposal.approved": { label: "Signed human approval recorded", outcome: "verified" },
  "proposal.rejected": { label: "Rejected by human reviewer", outcome: "blocked" },
  "proposal.cancelled": { label: "Proposal cancelled", outcome: "blocked" },
  "proposal.invalidated_policy_drift": { label: "Invalidated by policy drift", outcome: "warning" },
  "proposal.apply_queued": { label: "Approved execution queued", outcome: "info" },
  "proposal.applied": { label: "Applied & target receipt recorded", outcome: "verified" },
  "proposal.stale": { label: "Aborted as stale (0 target receipts)", outcome: "warning" },
  "proposal.reconciliation_required": { label: "Uncertain outcome — reconciliation required", outcome: "warning" },
  "proposal.operator_intervention_required": { label: "Reconciliation limit exhausted — operator intervention required", outcome: "error" },
  "proposal.reconciled_applied": { label: "Reconciled as applied", outcome: "verified" },
  "proposal.reconciled_by_operator": { label: "Resolved by operator reconciliation", outcome: "verified" },
  "proposal.failed": { label: "Execution failed", outcome: "error" },
  "proposal.undo_requested": { label: "Conditional undo requested", outcome: "warning" },
  "proposal.undone": { label: "Conditional undo verified", outcome: "verified" },
  "proposal.undo_blocked": { label: "Undo blocked (post-apply drift)", outcome: "error" },
  "proposal.undo_failed": { label: "Undo failed", outcome: "error" },
  "policy.published": { label: "Policy version published", outcome: "verified" },
  "environment.kill_switch_updated": { label: "Environment kill switch updated", outcome: "warning" },
  "edge.credential_enrolled": { label: "Edge Gateway enrolled", outcome: "verified" },
  "edge.credential_revoked": { label: "Edge credential revoked", outcome: "warning" },
  "agent.registered": { label: "Agent client registered", outcome: "verified" },
  "agent.revoked": { label: "Agent client revoked", outcome: "warning" },
  "organization.provisioned": { label: "Organization provisioned", outcome: "verified" },
  "organization.updated": { label: "Organization profile updated", outcome: "info" },
  "organization.member_roles_updated": { label: "Member roles updated", outcome: "info" },
  "organization.invitation_created": { label: "Member invitation created", outcome: "info" },
};

function parseTimeWindow(
  query: { range?: string; from?: string; to?: string },
  nowMs: number
): { range: ConsoleTimeRange; fromMs: number | null; toMs: number } {
  const parsedRange = query.range ? ConsoleTimeRangeSchema.safeParse(query.range) : { success: true as const, data: "24h" as const };
  if (!parsedRange.success) {
    throw new HandrailError("INVALID_REQUEST", "range must be one of: 24h, 7d, 30d, all");
  }
  const range = parsedRange.data;

  let toMs = nowMs;
  if (query.to) {
    const parsedTo = Date.parse(query.to);
    if (!Number.isFinite(parsedTo)) {
      throw new HandrailError("INVALID_REQUEST", "Invalid 'to' ISO-8601 timestamp");
    }
    toMs = parsedTo;
  }

  let fromMs: number | null = null;
  if (query.from) {
    const parsedFrom = Date.parse(query.from);
    if (!Number.isFinite(parsedFrom)) {
      throw new HandrailError("INVALID_REQUEST", "Invalid 'from' ISO-8601 timestamp");
    }
    fromMs = parsedFrom;
  } else if (range === "24h") {
    fromMs = toMs - 24 * 60 * 60_000;
  } else if (range === "7d") {
    fromMs = toMs - 7 * 24 * 60 * 60_000;
  } else if (range === "30d") {
    fromMs = toMs - 30 * 24 * 60 * 60_000;
  }

  if (fromMs !== null && fromMs > toMs) {
    throw new HandrailError("INVALID_REQUEST", "'from' timestamp must not be after 'to' timestamp");
  }

  return { range, fromMs, toMs };
}

function classifyEdgeState(params: {
  gateway?: EdgeGatewayRow;
  credential?: EdgeCredentialRow;
  activePolicyVersion: number | null;
  nowMs: number;
}): "connected" | "waiting_heartbeat" | "stale_heartbeat" | "stale_policy" | "revoked" | "expired" | "unknown" {
  const { gateway, credential, activePolicyVersion, nowMs } = params;
  if (credential?.revoked_at || gateway?.status === "revoked") return "revoked";
  if (credential && Date.parse(credential.expires_at) <= nowMs) return "expired";
  if (!gateway?.last_heartbeat_at) return credential ? "waiting_heartbeat" : "unknown";
  const lastMs = Date.parse(gateway.last_heartbeat_at);
  const age = nowMs - lastMs;
  if (!Number.isFinite(age) || age < 0 || gateway.status !== "connected") return "unknown";
  if (age > HEARTBEAT_FRESHNESS_MS) return "stale_heartbeat";
  if (typeof activePolicyVersion === "number" && activePolicyVersion > 0 && gateway.bundle_version < activePolicyVersion) {
    return "stale_policy";
  }
  return "connected";
}

function isFailedCategory(p: ChangeProposalRow): boolean {
  return (
    p.status === "FAILED" ||
    p.status === "STALE" ||
    p.status === "UNDO_BLOCKED" ||
    p.status === "EXPIRED" ||
    (p.status === "REJECTED" && p.terminal_reason !== "no_op")
  );
}

function formatBucketLabel(ms: number, range: ConsoleTimeRange): string {
  const d = new Date(ms);
  if (range === "24h") {
    return `${String(d.getUTCHours()).padStart(2, "0")}:00`;
  }
  return `${d.toISOString().slice(5, 10)}`;
}

function buildActivitySeries(params: {
  proposals: ChangeProposalRow[];
  verifiedProposalIds: Set<string>;
  range: ConsoleTimeRange;
  fromMs: number | null;
  toMs: number;
}): ConsoleActivityBucket[] {
  const { proposals, verifiedProposalIds, range, toMs } = params;
  let { fromMs } = params;

  let bucketCount: number;
  if (range === "24h") {
    bucketCount = 24;
  } else if (range === "7d") {
    bucketCount = 7;
  } else if (range === "30d") {
    bucketCount = 15;
  } else {
    bucketCount = 12;
  }

  if (fromMs === null) {
    const timestamps = proposals
      .map((p) => Date.parse(p.created_at))
      .filter((t) => Number.isFinite(t));
    const earliest = timestamps.length > 0 ? Math.min(...timestamps) : toMs - 24 * 60 * 60_000;
    const span = Math.max(60 * 60_000, toMs - earliest);
    fromMs = toMs - span;
  }

  const totalSpan = Math.max(bucketCount * 60_000, toMs - fromMs);
  const stepMs = totalSpan / bucketCount;

  const buckets: ConsoleActivityBucket[] = [];
  for (let i = 0; i < bucketCount; i += 1) {
    const start = Math.round(fromMs + i * stepMs);
    const end = i === bucketCount - 1 ? toMs : Math.round(fromMs + (i + 1) * stepMs);
    buckets.push({
      bucket_start: new Date(start).toISOString(),
      bucket_end: new Date(end).toISOString(),
      label: formatBucketLabel(start, range),
      proposed: 0,
      verified: 0,
      failed: 0,
    });
  }

  for (const p of proposals) {
    const ts = Date.parse(p.created_at);
    if (!Number.isFinite(ts)) continue;
    const rawIdx = Math.floor((ts - fromMs) / stepMs);
    const idx = Math.max(0, Math.min(bucketCount - 1, rawIdx));
    const bucket = buckets[idx];
    if (!bucket) continue;
    if (isFailedCategory(p)) {
      bucket.failed += 1;
    } else if (verifiedProposalIds.has(p.id)) {
      bucket.verified += 1;
    } else {
      bucket.proposed += 1;
    }
  }

  return buckets;
}

function mapAuditEvent(
  ev: AuditEventRow,
  proposalById: Map<string, ChangeProposalRow>,
  envNameById: Map<string, string>
): ConsoleActivityEvent {
  const meta = EVENT_METADATA[ev.event_type] ?? { label: ev.event_type, outcome: "info" as const };
  const proposal = proposalById.get(ev.aggregate_id);
  const payloadEnvId = typeof ev.payload?.environment_id === "string" ? ev.payload.environment_id : null;
  const environmentId = proposal?.environment_id ?? payloadEnvId;
  const environmentName = environmentId ? envNameById.get(environmentId) ?? null : null;

  let resourceType: ConsoleActivityEvent["resource_type"] = "other";
  let linkTo: string | null = null;
  if (proposal || ev.event_type.startsWith("proposal.")) {
    resourceType = "proposal";
    linkTo = `/actions?proposal=${encodeURIComponent(ev.aggregate_id)}`;
  } else if (ev.event_type.startsWith("edge.")) {
    resourceType = "edge";
    linkTo = environmentId ? `/systems?environment=${encodeURIComponent(environmentId)}` : "/systems";
  } else if (ev.event_type.startsWith("agent.")) {
    resourceType = "agent";
    linkTo = "/agents";
  } else if (ev.event_type.startsWith("policy.")) {
    resourceType = "policy";
    linkTo = "/policies";
  } else if (ev.event_type.startsWith("environment.")) {
    resourceType = "environment";
    linkTo = environmentId ? `/systems?environment=${encodeURIComponent(environmentId)}` : "/systems";
  } else if (ev.event_type.startsWith("organization.")) {
    resourceType = "organization";
    linkTo = "/organization";
  }

  return {
    id: ev.id,
    sequence: ev.sequence,
    event_type: ev.event_type,
    label: meta.label,
    actor_id: ev.actor_id,
    actor_role: ev.actor_role,
    aggregate_id: ev.aggregate_id,
    resource_type: resourceType,
    environment_id: environmentId,
    environment_name: environmentName,
    outcome: meta.outcome,
    occurred_at: ev.occurred_at,
    link_to: linkTo,
  };
}

async function resolveScopedEnvironments(
  store: ControlPlaneStore,
  tenantId: string,
  environmentId?: string
): Promise<{
  allEnvs: EnvironmentRow[];
  scopedEnvIds: Set<string> | null;
  envNameById: Map<string, string>;
  activePolicyVersionByEnv: Map<string, number | null>;
}> {
  const allEnvs = store.listEnvironments
    ? await store.listEnvironments(tenantId)
    : (
        await Promise.all(
          ["pilot-shadow", "staging", "production", "demo"].map((name) =>
            store.getEnvironmentByName(tenantId, name)
          )
        )
      ).filter((e): e is NonNullable<typeof e> => e !== null);
  const envNameById = new Map(allEnvs.map((e) => [e.id, e.name]));

  if (environmentId) {
    if (!envNameById.has(environmentId)) {
      throw new HandrailError("NOT_FOUND", `Environment '${environmentId}' not found`);
    }
  }

  const activePolicyVersionByEnv = new Map<string, number | null>();
  await Promise.all(
    allEnvs.map(async (env) => {
      const pol = await store.getActivePolicyVersion(tenantId, env.id);
      activePolicyVersionByEnv.set(env.id, pol?.version ?? null);
    })
  );

  return {
    allEnvs,
    scopedEnvIds: environmentId ? new Set([environmentId]) : null,
    envNameById,
    activePolicyVersionByEnv,
  };
}

export async function computeConsoleOverview(params: {
  store: ControlPlaneStore;
  tenantId: string;
  nowMs: number;
  range?: string;
  from?: string;
  to?: string;
  environmentId?: string;
}): Promise<ConsoleOverviewResponse> {
  const { store, tenantId, nowMs, environmentId } = params;
  const { range, fromMs, toMs } = parseTimeWindow(params, nowMs);
  const nowIso = new Date(nowMs).toISOString();

  const { allEnvs, scopedEnvIds, envNameById, activePolicyVersionByEnv } = await resolveScopedEnvironments(
    store,
    tenantId,
    environmentId
  );

  const [allProposals, allAgents, allGateways, allCredentials, deadLetters, allAuditEvents, maxTreeSize] =
    await Promise.all([
      store.listProposals(tenantId),
      store.listAgents(tenantId),
      store.listEdgeGateways ? store.listEdgeGateways(tenantId) : Promise.resolve([] as EdgeGatewayRow[]),
      store.listEdgeCredentials ? store.listEdgeCredentials(tenantId) : Promise.resolve([] as EdgeCredentialRow[]),
      store.listDeadLetterOutbox(tenantId, 100),
      store.getAllTenantAuditEvents(tenantId),
      store.getMaxAnchoredTreeSize ? store.getMaxAnchoredTreeSize(tenantId) : Promise.resolve(null),
    ]);

  const scopedEnvs = scopedEnvIds ? allEnvs.filter((e) => scopedEnvIds.has(e.id)) : allEnvs;
  const envProposals = scopedEnvIds
    ? allProposals.filter((p) => scopedEnvIds.has(p.environment_id))
    : allProposals;
  const windowProposals = envProposals.filter((p) => {
    const createdMs = Date.parse(p.created_at);
    if (!Number.isFinite(createdMs)) return true;
    if (fromMs !== null && createdMs < fromMs) return false;
    if (createdMs > toMs) return false;
    return true;
  });

  // Sort most recent first for bounded Five-Truths & readback inspection
  const sortedWindowProposals = [...windowProposals].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const sampledProposals = sortedWindowProposals.slice(0, MAX_EVIDENCE_SAMPLED_PROPOSALS);
  const sampledIds = sampledProposals.map((p) => p.id);

  const [anchors, checkpointOutbox] =
    sampledIds.length > 0
      ? await Promise.all([
          store.listCheckpointAnchorsForAggregates
            ? store.listCheckpointAnchorsForAggregates(tenantId, sampledIds)
            : Promise.resolve([]),
          store.listCheckpointOutboxForAggregates
            ? store.listCheckpointOutboxForAggregates(tenantId, sampledIds)
            : Promise.resolve([]),
        ])
      : [[], []];

  const eventsByAgg = new Map<string, AuditEventRow[]>();
  for (const ev of allAuditEvents) {
    const list = eventsByAgg.get(ev.aggregate_id) ?? [];
    list.push(ev);
    eventsByAgg.set(ev.aggregate_id, list);
  }
  const anchorsByAgg = new Map<string, typeof anchors>();
  for (const a of anchors) {
    const list = anchorsByAgg.get(a.aggregate_id) ?? [];
    list.push(a);
    anchorsByAgg.set(a.aggregate_id, list);
  }
  const outboxByAgg = new Map<string, typeof checkpointOutbox>();
  for (const o of checkpointOutbox) {
    const list = outboxByAgg.get(o.aggregate_id) ?? [];
    list.push(o);
    outboxByAgg.set(o.aggregate_id, list);
  }

  const verifiedProposalIds = new Set<string>();
  const brokenChainProposalIds = new Set<string>();
  const forkOrRollbackProposalIds = new Set<string>();
  let unanchoredProposalCount = 0;

  const evidenceSummary = {
    evaluated_proposals: sampledProposals.length,
    total_proposals_in_window: windowProposals.length,
    event_chain: { v2_valid: 0, v1_legacy_valid: 0, invalid: 0, unavailable: 0 },
    external_checkpoint: { anchored: 0, archived_unwitnessed: 0, pending: 0, not_submitted: 0, failed: 0 },
    witness_freshness: {
      consistent_independent: 0,
      consistent_non_independent: 0,
      older: 0,
      pending_or_unavailable: 0,
      fork_or_rollback: 0,
    },
  };

  let independentlyVerifiedCount = 0;
  let executedUnverifiedCount = 0;

  for (const proposal of sampledProposals) {
    const [executions, attempts, compensations] = await Promise.all([
      store.listExecutionRecords ? store.listExecutionRecords(tenantId, proposal.id) : Promise.resolve([]),
      store.listExecutionAttempts ? store.listExecutionAttempts(tenantId, proposal.id) : Promise.resolve([]),
      store.listCompensationRecords ? store.listCompensationRecords(tenantId, proposal.id) : Promise.resolve([]),
    ]);
    const derived = deriveConsoleEvidenceFiveTruths({
      proposal,
      executions,
      attempts,
      compensations,
      events: eventsByAgg.get(proposal.id) ?? [],
      anchors: anchorsByAgg.get(proposal.id) ?? [],
      outboxRows: outboxByAgg.get(proposal.id) ?? [],
      latestKnownTreeSize: maxTreeSize,
    });

    const ft = derived.fiveTruths;
    const isExecutedState = proposal.status === "APPLIED" || proposal.status === "UNDONE";
    if (isExecutedState && ft.target_readback.state === "VERIFIED") {
      independentlyVerifiedCount += 1;
      verifiedProposalIds.add(proposal.id);
    } else if (isExecutedState) {
      executedUnverifiedCount += 1;
    }

    // Event chain breakdown
    if (ft.event_chain.state === "V2_VALID" || ft.event_chain.state === "V1_TO_V2_VALID") {
      evidenceSummary.event_chain.v2_valid += 1;
    } else if (ft.event_chain.state === "V1_VALID_LEGACY") {
      evidenceSummary.event_chain.v1_legacy_valid += 1;
    } else if (ft.event_chain.state === "INVALID") {
      evidenceSummary.event_chain.invalid += 1;
      brokenChainProposalIds.add(proposal.id);
    } else {
      evidenceSummary.event_chain.unavailable += 1;
    }

    // External checkpoint breakdown
    if (ft.external_checkpoint.state === "ANCHORED") {
      evidenceSummary.external_checkpoint.anchored += 1;
      if (ft.external_checkpoint.unanchored_tail_events > 0) unanchoredProposalCount += 1;
    } else if (ft.external_checkpoint.state === "ARCHIVED") {
      evidenceSummary.external_checkpoint.archived_unwitnessed += 1;
      unanchoredProposalCount += 1;
    } else if (ft.external_checkpoint.state === "ANCHOR_PENDING" || ft.external_checkpoint.state === "SIGNED") {
      evidenceSummary.external_checkpoint.pending += 1;
      unanchoredProposalCount += 1;
    } else if (ft.external_checkpoint.state === "NOT_SUBMITTED") {
      evidenceSummary.external_checkpoint.not_submitted += 1;
      unanchoredProposalCount += 1;
    } else {
      evidenceSummary.external_checkpoint.failed += 1;
      unanchoredProposalCount += 1;
    }

    // Witness freshness breakdown
    if (ft.witness_freshness.state === "CONSISTENT_CURRENT") {
      if (ft.witness_freshness.trust_domain === "independent_external") {
        evidenceSummary.witness_freshness.consistent_independent += 1;
      } else {
        evidenceSummary.witness_freshness.consistent_non_independent += 1;
      }
    } else if (ft.witness_freshness.state === "CONSISTENT_BUT_OLDER") {
      evidenceSummary.witness_freshness.older += 1;
    } else if (ft.witness_freshness.state === "FORK_DETECTED" || ft.witness_freshness.state === "ROLLBACK_DETECTED") {
      evidenceSummary.witness_freshness.fork_or_rollback += 1;
      forkOrRollbackProposalIds.add(proposal.id);
    } else {
      evidenceSummary.witness_freshness.pending_or_unavailable += 1;
    }
  }

  // Authoritative KPIs over selected window
  const shadowEvaluated = windowProposals.filter((p) => p.mode === "shadow").length;
  const awaitingApproval = windowProposals.filter((p) => p.status === "PENDING_REVIEW").length;
  const dispatchedExecuting = windowProposals.filter(
    (p) => p.status === "APPROVED" || p.status === "APPLYING" || p.status === "UNDO_PENDING"
  ).length;
  const reconciliationRequired = windowProposals.filter((p) => p.reconciliation_required).length;
  const operatorInterventionRequired = windowProposals.filter((p) => Boolean(p.operator_intervention_required)).length;

  const failedCount = windowProposals.filter((p) => p.status === "FAILED").length;
  const staleCount = windowProposals.filter((p) => p.status === "STALE").length;
  const policyDeniedCount = windowProposals.filter(
    (p) => p.status === "REJECTED" && p.terminal_reason === "policy_denied"
  ).length;
  const humanRejectedCount = windowProposals.filter(
    (p) => p.status === "REJECTED" && p.terminal_reason !== "policy_denied" && p.terminal_reason !== "no_op"
  ).length;
  const expiredCount = windowProposals.filter((p) => p.status === "EXPIRED").length;
  const undoBlockedCount = windowProposals.filter((p) => p.status === "UNDO_BLOCKED").length;
  const failuresTotal =
    failedCount + staleCount + policyDeniedCount + humanRejectedCount + expiredCount + undoBlockedCount;

  // Agent health
  const scopedAgents = scopedEnvIds ? allAgents.filter((a) => scopedEnvIds.has(a.environment_id)) : allAgents;
  const agentHealth = { total: scopedAgents.length, active: 0, expiring_soon: 0, revoked: 0, expired: 0 };
  for (const agent of scopedAgents) {
    if (agent.revoked_at) {
      agentHealth.revoked += 1;
    } else {
      const expMs = Date.parse(agent.expires_at);
      if (Number.isFinite(expMs) && expMs <= nowMs) {
        agentHealth.expired += 1;
      } else {
        agentHealth.active += 1;
        if (Number.isFinite(expMs) && expMs - nowMs <= AGENT_EXPIRY_SOON_MS) {
          agentHealth.expiring_soon += 1;
        }
      }
    }
  }

  // Edge health
  const scopedGateways = scopedEnvIds ? allGateways.filter((g) => scopedEnvIds.has(g.environment_id)) : allGateways;
  const scopedCreds = scopedEnvIds ? allCredentials.filter((c) => scopedEnvIds.has(c.environment_id)) : allCredentials;
  const gatewayById = new Map(scopedGateways.map((g) => [g.id, g]));
  const credByEdgeId = new Map<string, EdgeCredentialRow>();
  for (const c of scopedCreds) {
    const existing = credByEdgeId.get(c.edge_id);
    if (!existing || (!c.revoked_at && existing.revoked_at) || c.created_at > existing.created_at) {
      credByEdgeId.set(c.edge_id, c);
    }
  }
  const allEdgeIds = new Set<string>([...gatewayById.keys(), ...credByEdgeId.keys()]);
  const edgeHealth = {
    total_gateways: scopedGateways.length,
    total_credentials: scopedCreds.length,
    connected: 0,
    waiting_heartbeat: 0,
    stale_heartbeat: 0,
    stale_policy: 0,
    revoked: 0,
    expired: 0,
    unknown: 0,
  };

  const attentionItems: ConsoleAttentionItem[] = [];

  for (const edgeId of allEdgeIds) {
    const gw = gatewayById.get(edgeId);
    const cred = credByEdgeId.get(edgeId);
    const envId = gw?.environment_id ?? cred?.environment_id ?? null;
    const envName = envId ? envNameById.get(envId) ?? null : null;
    const activePolicyVer = envId ? activePolicyVersionByEnv.get(envId) ?? null : null;
    const state = classifyEdgeState({ gateway: gw, credential: cred, activePolicyVersion: activePolicyVer, nowMs });
    edgeHealth[state] += 1;

    const edgeLabel = gw?.edge_name ?? cred?.edge_name ?? edgeId.slice(0, 10);
    if (state === "stale_heartbeat") {
      attentionItems.push({
        id: `edge-stale:${edgeId}`,
        kind: "edge_stale_heartbeat",
        severity: "warning",
        title: `Stale Edge heartbeat (${edgeLabel})`,
        detail: `Last heartbeat observed at ${gw?.last_heartbeat_at ?? "unknown"} in ${envName ?? "environment"}.`,
        resource_type: "edge",
        resource_id: edgeId,
        environment_id: envId,
        environment_name: envName,
        occurred_at: gw?.last_heartbeat_at ?? nowIso,
        link_to: envId ? `/systems?environment=${encodeURIComponent(envId)}` : "/systems",
      });
    } else if (state === "stale_policy") {
      attentionItems.push({
        id: `edge-policy:${edgeId}`,
        kind: "edge_policy_drift",
        severity: "warning",
        title: `Edge policy watermark behind (${edgeLabel})`,
        detail: `Edge is on bundle v${gw?.bundle_version ?? 0}, behind active policy v${activePolicyVer ?? "?"}.`,
        resource_type: "edge",
        resource_id: edgeId,
        environment_id: envId,
        environment_name: envName,
        occurred_at: gw?.last_heartbeat_at ?? nowIso,
        link_to: envId ? `/systems?environment=${encodeURIComponent(envId)}` : "/systems",
      });
    } else if (state === "revoked" || state === "expired") {
      attentionItems.push({
        id: `edge-cred:${edgeId}`,
        kind: "edge_credential_revoked_or_expired",
        severity: "warning",
        title: `Edge credential ${state} (${edgeLabel})`,
        detail: `Edge '${edgeLabel}' cannot authenticate or claim tasks until a replacement credential is enrolled.`,
        resource_type: "edge",
        resource_id: edgeId,
        environment_id: envId,
        environment_name: envName,
        occurred_at: cred?.revoked_at ?? cred?.expires_at ?? nowIso,
        link_to: envId ? `/systems?environment=${encodeURIComponent(envId)}` : "/systems",
      });
    }
  }

  // Attention items from environments (active kill switches)
  for (const env of scopedEnvs) {
    if (env.kill_switch_state) {
      attentionItems.push({
        id: `kill-switch:${env.id}`,
        kind: "kill_switch_active",
        severity: "critical",
        title: `Emergency kill switch active (${env.name})`,
        detail: env.kill_switch_reason || "Dispatch is halted for this environment.",
        resource_type: "environment",
        resource_id: env.id,
        environment_id: env.id,
        environment_name: env.name,
        occurred_at: env.updated_at,
        link_to: `/systems?environment=${encodeURIComponent(env.id)}`,
      });
    }
  }

  // Attention items from active proposals (check across all envProposals, not just 24h, for active operational risks)
  for (const p of envProposals) {
    const envName = envNameById.get(p.environment_id) ?? null;
    if (p.operator_intervention_required) {
      attentionItems.push({
        id: `op-intervention:${p.id}`,
        kind: "operator_intervention_required",
        severity: "critical",
        title: `Operator intervention required (${p.action_name})`,
        detail: `Reconciliation retries exhausted for proposal ${p.id.slice(0, 8)}; inspect target receipt before resolving.`,
        resource_type: "proposal",
        resource_id: p.id,
        environment_id: p.environment_id,
        environment_name: envName,
        occurred_at: p.updated_at,
        link_to: `/actions?proposal=${encodeURIComponent(p.id)}`,
      });
    } else if (p.reconciliation_required) {
      attentionItems.push({
        id: `reconcile:${p.id}`,
        kind: "reconciliation_required",
        severity: "critical",
        title: `Reconciliation required (${p.action_name})`,
        detail: `Execution outcome is uncertain for proposal ${p.id.slice(0, 8)}; verify target receipt ledger before resolving.`,
        resource_type: "proposal",
        resource_id: p.id,
        environment_id: p.environment_id,
        environment_name: envName,
        occurred_at: p.updated_at,
        link_to: `/actions?proposal=${encodeURIComponent(p.id)}`,
      });
    }

    if (p.status === "PENDING_REVIEW") {
      const expMs = Date.parse(p.expires_at);
      if (Number.isFinite(expMs) && expMs > nowMs && expMs - nowMs <= APPROVAL_EXPIRY_SOON_MS) {
        const minsLeft = Math.max(1, Math.ceil((expMs - nowMs) / 60_000));
        attentionItems.push({
          id: `approval-expiring:${p.id}`,
          kind: "approval_expiring_soon",
          severity: "warning",
          title: `Approval expiring in ${minsLeft}m (${p.action_name})`,
          detail: `Proposal ${p.id.slice(0, 8)} awaits human review and expires at ${p.expires_at}.`,
          resource_type: "proposal",
          resource_id: p.id,
          environment_id: p.environment_id,
          environment_name: envName,
          occurred_at: p.updated_at,
          link_to: `/approvals?proposal=${encodeURIComponent(p.id)}`,
        });
      }
    }

    if (p.status === "UNDO_BLOCKED") {
      attentionItems.push({
        id: `undo-blocked:${p.id}`,
        kind: "undo_blocked",
        severity: "warning",
        title: `Conditional undo blocked (${p.action_name})`,
        detail: `Target state changed after Handrail applied proposal ${p.id.slice(0, 8)}; manual review required.`,
        resource_type: "proposal",
        resource_id: p.id,
        environment_id: p.environment_id,
        environment_name: envName,
        occurred_at: p.updated_at,
        link_to: `/actions?proposal=${encodeURIComponent(p.id)}`,
      });
    }

    if (brokenChainProposalIds.has(p.id)) {
      attentionItems.push({
        id: `chain-broken:${p.id}`,
        kind: "evidence_integrity_broken",
        severity: "critical",
        title: `Event hash chain verification failed (${p.id.slice(0, 8)})`,
        detail: `Persisted audit chain for ${p.action_name} failed integrity verification.`,
        resource_type: "evidence",
        resource_id: p.id,
        environment_id: p.environment_id,
        environment_name: envName,
        occurred_at: p.updated_at,
        link_to: `/evidence?proposal=${encodeURIComponent(p.id)}`,
      });
    }

    if (forkOrRollbackProposalIds.has(p.id)) {
      attentionItems.push({
        id: `witness-fork:${p.id}`,
        kind: "witness_fork_or_rollback",
        severity: "critical",
        title: `Witness consistency alert (${p.id.slice(0, 8)})`,
        detail: `Witness reported rollback or fork condition on checkpoint proof.`,
        resource_type: "evidence",
        resource_id: p.id,
        environment_id: p.environment_id,
        environment_name: envName,
        occurred_at: p.updated_at,
        link_to: `/evidence?proposal=${encodeURIComponent(p.id)}`,
      });
    }
  }

  // Attention items from dead-letter outbox tasks
  const scopedDeadLetters = scopedEnvIds
    ? deadLetters.filter((d) => scopedEnvIds.has(d.environment_id))
    : deadLetters;
  for (const dl of scopedDeadLetters.slice(0, 10)) {
    const envName = envNameById.get(dl.environment_id) ?? null;
    attentionItems.push({
      id: `dlq:${dl.id}`,
      kind: "dead_letter_task",
      severity: "warning",
      title: `Dead-letter ${dl.task_type} task (${dl.proposal_id.slice(0, 8)})`,
      detail: dl.dead_letter_reason ?? dl.last_error_code ?? "Outbox delivery failed after retry budget.",
      resource_type: "outbox",
      resource_id: dl.id,
      environment_id: dl.environment_id,
      environment_name: envName,
      occurred_at: dl.created_at,
      link_to: `/systems?environment=${encodeURIComponent(dl.environment_id)}`,
    });
  }

  // Sort critical first, then most recent
  attentionItems.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    return b.occurred_at.localeCompare(a.occurred_at);
  });

  // Deterministic recurring control signals (only real signals from observed data)
  const recurringSignals: ConsoleRecurringSignal[] = [];
  if (policyDeniedCount > 0) {
    recurringSignals.push({
      id: "signal:policy_denials",
      category: "policy_denials",
      label: "Policy denials in window",
      count: policyDeniedCount,
      severity: policyDeniedCount >= 5 ? "warning" : "info",
      detail: `${policyDeniedCount} proposal(s) blocked deterministically by active policy rules.`,
      link_to: "/actions?outcome=policy_denied",
    });
  }
  if (reconciliationRequired > 0 || operatorInterventionRequired > 0) {
    const totalRecon = Math.max(reconciliationRequired, operatorInterventionRequired);
    recurringSignals.push({
      id: "signal:reconciliation",
      category: "reconciliation",
      label: "Uncertain / reconciliation outcomes",
      count: totalRecon,
      severity: "critical",
      detail: `${reconciliationRequired} reconciliation task(s) (${operatorInterventionRequired} requiring operator intervention).`,
      link_to: "/actions?outcome=reconciliation_required",
    });
  }
  const unhealthyEdges = edgeHealth.stale_heartbeat + edgeHealth.stale_policy + edgeHealth.revoked + edgeHealth.expired;
  if (unhealthyEdges > 0) {
    recurringSignals.push({
      id: "signal:edge_connectivity",
      category: "edge_connectivity",
      label: "Edge connectivity / policy drift",
      count: unhealthyEdges,
      severity: "warning",
      detail: `${edgeHealth.stale_heartbeat} stale heartbeat, ${edgeHealth.stale_policy} policy drift, ${edgeHealth.revoked + edgeHealth.expired} revoked/expired.`,
      link_to: "/systems",
    });
  }
  if (unanchoredProposalCount > 0 || evidenceSummary.event_chain.invalid > 0) {
    recurringSignals.push({
      id: "signal:evidence_freshness",
      category: "evidence_freshness",
      label: "Unanchored or degraded evidence",
      count: unanchoredProposalCount + evidenceSummary.event_chain.invalid,
      severity: evidenceSummary.event_chain.invalid > 0 ? "critical" : "info",
      detail: `${unanchoredProposalCount} proposal(s) without complete external checkpoint anchor; ${evidenceSummary.event_chain.invalid} broken chain(s).`,
      link_to: "/evidence",
    });
  }
  if (scopedDeadLetters.length > 0) {
    recurringSignals.push({
      id: "signal:dead_letter",
      category: "dead_letter",
      label: "Dead-letter outbox tasks",
      count: scopedDeadLetters.length,
      severity: "warning",
      detail: `${scopedDeadLetters.length} outbox task(s) exhausted retry budget and require inspection.`,
      link_to: "/systems",
    });
  }

  // Activity series (reconciled to windowProposals)
  const activitySeries = buildActivitySeries({
    proposals: windowProposals,
    verifiedProposalIds,
    range,
    fromMs,
    toMs,
  });

  // Recent activity (mapped from real audit_events)
  const proposalById = new Map(allProposals.map((p) => [p.id, p]));
  const mappedEvents = allAuditEvents
    .map((ev) => mapAuditEvent(ev, proposalById, envNameById))
    .filter((ev) => {
      if (scopedEnvIds && ev.environment_id && !scopedEnvIds.has(ev.environment_id)) return false;
      const ms = Date.parse(ev.occurred_at);
      if (Number.isFinite(ms)) {
        if (fromMs !== null && ms < fromMs) return false;
        if (ms > toMs) return false;
      }
      return true;
    })
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.sequence - a.sequence)
    .slice(0, 15);

  const shadowEnvCount = scopedEnvs.filter((e) => !e.write_enabled).length;
  const writeEnvCount = scopedEnvs.filter((e) => e.write_enabled).length;

  return {
    schema_version: 1,
    generated_at: nowIso,
    window: {
      range,
      from: fromMs !== null ? new Date(fromMs).toISOString() : null,
      to: new Date(toMs).toISOString(),
    },
    environment_id: environmentId ?? null,
    shadow_only_boundary: {
      g7_customer_writes_enabled: false,
      shadow_environments: shadowEnvCount,
      write_enabled_environments: writeEnvCount,
    },
    kpis: {
      proposals_observed: windowProposals.length,
      shadow_evaluated: shadowEvaluated,
      awaiting_approval: awaitingApproval,
      dispatched_executing: dispatchedExecuting,
      reconciliation_required: reconciliationRequired,
      operator_intervention_required: operatorInterventionRequired,
      independently_verified: independentlyVerifiedCount,
      executed_unverified: executedUnverifiedCount,
    },
    failures: {
      total: failuresTotal,
      failed: failedCount,
      stale: staleCount,
      policy_denied: policyDeniedCount,
      human_rejected: humanRejectedCount,
      expired: expiredCount,
      undo_blocked: undoBlockedCount,
    },
    activity_series: activitySeries,
    attention_items: attentionItems.slice(0, 25),
    agent_health: agentHealth,
    edge_health: edgeHealth,
    evidence_assurance: evidenceSummary,
    recurring_signals: recurringSignals,
    recent_activity: mappedEvents,
  };
}

export async function computeConsoleAttention(params: {
  store: ControlPlaneStore;
  tenantId: string;
  nowMs: number;
  environmentId?: string;
}): Promise<ConsoleAttentionResponse> {
  const overview = await computeConsoleOverview({
    store: params.store,
    tenantId: params.tenantId,
    nowMs: params.nowMs,
    range: "all",
    environmentId: params.environmentId,
  });
  const criticalCount = overview.attention_items.filter((i) => i.severity === "critical").length;
  const warningCount = overview.attention_items.filter((i) => i.severity === "warning").length;

  return {
    schema_version: 1,
    generated_at: overview.generated_at,
    environment_id: overview.environment_id,
    pending_approvals_count: overview.kpis.awaiting_approval,
    total_count: overview.attention_items.length,
    critical_count: criticalCount,
    warning_count: warningCount,
    items: overview.attention_items,
  };
}

export async function computeConsoleActivity(params: {
  store: ControlPlaneStore;
  tenantId: string;
  nowMs: number;
  environmentId?: string;
  from?: string;
  to?: string;
  eventType?: string;
  q?: string;
  cursor?: number;
  limit?: number;
}): Promise<ConsoleActivityResponse> {
  const { store, tenantId, nowMs, environmentId, eventType, q } = params;
  const { envNameById, scopedEnvIds } = await resolveScopedEnvironments(store, tenantId, environmentId);
  const fromMs = params.from ? Date.parse(params.from) : null;
  const toMs = params.to ? Date.parse(params.to) : null;
  if (params.from && !Number.isFinite(fromMs)) {
    throw new HandrailError("INVALID_REQUEST", "Invalid 'from' ISO-8601 timestamp");
  }
  if (params.to && !Number.isFinite(toMs)) {
    throw new HandrailError("INVALID_REQUEST", "Invalid 'to' ISO-8601 timestamp");
  }

  const [allProposals, allAuditEvents] = await Promise.all([
    store.listProposals(tenantId),
    store.getAllTenantAuditEvents(tenantId),
  ]);
  const proposalById = new Map(allProposals.map((p) => [p.id, p]));
  const queryLower = q?.trim().toLowerCase() ?? "";

  const filtered = allAuditEvents
    .map((ev) => mapAuditEvent(ev, proposalById, envNameById))
    .filter((ev) => {
      if (scopedEnvIds && ev.environment_id && !scopedEnvIds.has(ev.environment_id)) return false;
      if (eventType && ev.event_type !== eventType) return false;
      const ms = Date.parse(ev.occurred_at);
      if (Number.isFinite(ms)) {
        if (fromMs !== null && ms < fromMs) return false;
        if (toMs !== null && ms > toMs) return false;
      }
      if (queryLower) {
        const hay = [ev.event_type, ev.label, ev.actor_id, ev.actor_role, ev.aggregate_id, ev.environment_name ?? ""]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(queryLower)) return false;
      }
      return true;
    })
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.sequence - a.sequence);

  const offset = Math.max(0, params.cursor ?? 0);
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));
  const page = filtered.slice(offset, offset + limit);
  const nextCursor = offset + page.length < filtered.length ? offset + page.length : null;

  return {
    schema_version: 1,
    generated_at: new Date(nowMs).toISOString(),
    environment_id: environmentId ?? null,
    total_matching: filtered.length,
    events: page,
    next_cursor: nextCursor,
  };
}
