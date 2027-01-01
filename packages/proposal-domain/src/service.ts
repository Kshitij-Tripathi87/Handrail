import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  AcceptInvitationRequestSchema,
  AcknowledgeAlertRequestSchema,
  AddIncidentNoteRequestSchema,
  AgentRunLimitsSchema,
  ApprovalArtifactSchema,
  ApproveProposalRequestSchema,
  assertNoSecretsInCheckpointPayload,
  assertValidAgentRunTransition,
  assertValidTransition,
  canonicalizeJson,
  ClaimAgentRunLeaseRequestSchema,
  CommitAgentStepCheckpointRequestSchema,
  CreateAgentRunRequestSchema,
  CreateAlertRuleRequestSchema,
  CreateChangeProposalRequestSchema,
  CreateDelegationRequestSchema,
  CreateEnvironmentRequestSchema,
  CreateIncidentRequestSchema,
  CreateIntegrationRequestSchema,
  CreateInvitationRequestSchema,
  CreateOrganizationRequestSchema,
  DisconnectIntegrationRequestSchema,
  EdgeTaskAckRequestSchema,
  EnrollEdgeRequestSchema,
  getIntegrationManifest,
  HandrailError,
  hasHumanPermission,
  HeartbeatAgentRunLeaseRequestSchema,
  HumanRbacRole,
  INTEGRATION_MANIFEST_CATALOG,
  ReconcileProposalRequestSchema,
  RecordAgentStepAttemptOutcomeRequestSchema,
  RegisterAgentRequestSchema,
  RejectProposalRequestSchema,
  ReleaseAgentRunLeaseRequestSchema,
  ResolveAgentRunRecoveryRequestSchema,
  ResolveAlertRequestSchema,
  RevokeEdgeRequestSchema,
  RevokeInvitationRequestSchema,
  RevokeMemberRoleRequestSchema,
  SetMemberRolesRequestSchema,
  SilenceAlertRequestSchema,
  SimulatePolicyRequestSchema,
  StartAgentStepAttemptRequestSchema,
  TransitionOrganizationLifecycleRequestSchema,
  UndoProposalRequestSchema,
  UpdateAlertRuleRequestSchema,
  UpdateIncidentRequestSchema,
  UpdateMemberStatusRequestSchema,
  UpdateOrganizationRequestSchema,
  UpsertOrgOidcProviderRequestSchema,
  type AgentRunState,
  type AgentRunTrigger,
  type AgentRunUsage,
  type EdgeTaskAssignment,
  type EvidenceBundleV2,
  type HumanPermission,
  type ProposalEvidenceStatusSummary,
  type ProposalState,
  type RbacRole,
  type SignedApprovalArtifact,
  type TrustedWitnessKeyEntryV1,
} from "@handrail/contracts";
import { buildServerEvidenceBundleV2, deriveConsoleEvidenceFiveTruths } from "./evidence-bundle.js";
import { computeConsoleActivity, computeConsoleAttention, computeConsoleOverview } from "./console-overview.js";
import { computeConsoleRecoverySummary, computeProposalRecoveryDetail } from "./console-recovery.js";
import {
  assertNonSecretIntegrationField,
  evaluateIntegrationHealth,
  formatIntegrationRecord,
} from "./integrations.js";
import {
  buildAlertsOverview,
  evaluateTenantAlertRules,
  formatAlertRule,
  formatIncident,
} from "./alerts.js";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  verifyEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { verifyEventChainDetailed } from "@handrail/evidence";
import { evaluateProposalPolicy, PolicyRuleSetV2Schema, redactDiffRows, type PolicyRuleSetV2 } from "@handrail/policy";
import type { EdgeWorkCompletionPayload } from "@handrail/edge-gateway-core";
import {
  computeEdgeCompletionDigest,
  deriveAgentStepIdempotencyKey,
  hashAgentCheckpointSnapshot,
  hashAgentLeaseToken,
  type AgentCheckpointRow,
  type AgentRunRow,
  type AgentStepAttemptRow,
  type AgentStepRow,
  type ApprovalDecisionRow,
  type ChangeProposalRow,
  type ControlPlaneStore,
  type DelegationChainRow,
  type EdgeCompletionIdempotencyRow,
  type OrgOidcProviderRow,
  type OutboxEventRow,
  type PolicyVersionRow,
  type TrajectoryRecordRow,
} from "./store.js";
import {
  encryptSecretEnvelope,
  generateAgentToken,
  generateDelegationToken,
  generateEdgeToken,
  hashToken,
  isBlockedSsrfHost,
  parseAgentToken,
  parseDelegationToken,
  parseEdgeToken,
  validateWebhookUrl,
  verifyTokenHash,
} from "./tokens.js";

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
}

/** Deterministic RFC-4122 sentinel UUIDs for non-human actors written to UUID columns in PostgreSQL. */
const POLICY_AUTO_APPROVER_UUID = "00000000-0000-4000-8000-000000000001";
const EDGE_SYSTEM_ACTOR_UUID = "00000000-0000-4000-8000-000000000002";

export interface ControlPlaneConfig {
  signingKid: string;
  signingPrivateKeyPem: string;
  signingPublicKeyPem: string;
  expectedAudience?: string;
  proposalTtlSeconds?: number;
  undoWindowSeconds?: number;
  bundleTtlSeconds?: number;
  allowLoopbackWebhooks?: boolean;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  maxDelegationDepth?: number;
  onOutboxEnqueued?: (tenantId: string, environmentId: string) => void;
  /** Optional read-only provider for locally persisted witness public keys (D3; never calls remote AWS on GET). */
  witnessKeysProvider?: () => Promise<TrustedWitnessKeyEntryV1[]> | TrustedWitnessKeyEntryV1[];
  /** Optional out-of-band pinned trust store root fingerprint & version metadata. */
  trustRootFingerprintSha256?: string | null;
  trustStoreVersion?: number | null;
}

export interface AuthenticatedAgent {
  id: string;
  tenantId: string;
  environmentId: string;
  clientId: string;
  scopes: string[];
  expiresAt?: string;
  delegationId?: string;
  delegationDepth?: number;
  delegationMaxDepth?: number;
  allowedActions?: string[];
}

export interface AuthenticatedHuman {
  id: string;
  tenantId: string;
  /** Primary role retained for legacy audit/UI contracts. */
  role: RbacRole;
  /** Current tenant-local role bindings. When present, authorization checks use the full set. */
  roles?: RbacRole[];
  mfaVerified: boolean;
}

export function hasAuthenticatedHumanRole(human: AuthenticatedHuman, ...allowed: RbacRole[]): boolean {
  return allowed.some((role) => human.roles?.includes(role) ?? human.role === role);
}

export function hasAuthenticatedHumanPermission(human: AuthenticatedHuman, permission: HumanPermission): boolean {
  return hasHumanPermission(human.roles ?? [human.role], permission);
}

export class ControlPlaneService {
  private signingKid: string;
  private signingPrivateKeyPem: string;
  private signingPublicKeyPem: string;

  constructor(
    private readonly store: ControlPlaneStore,
    private readonly config: ControlPlaneConfig,
    private readonly now: () => Date = () => new Date()
  ) {
    this.signingKid = config.signingKid;
    this.signingPrivateKeyPem = config.signingPrivateKeyPem;
    this.signingPublicKeyPem = config.signingPublicKeyPem;
  }

  async ensureSigningKeyRegistered(): Promise<void> {
    await this.store.upsertSigningKey({
      kid: this.signingKid,
      public_key_pem: this.signingPublicKeyPem,
      purpose: "approval",
      status: "active",
      not_before: null,
      not_after: null,
      revoked_at: null,
      compromised_at: null,
      revocation_reason: null,
      created_at: this.now().toISOString(),
    });
  }

  async rotateSigningKey(params: {
    newKid: string;
    newPrivateKeyPem: string;
    newPublicKeyPem: string;
    graceSeconds?: number;
  }): Promise<{ previousKid: string; activeKid: string }> {
    const previousKid = this.signingKid;
    const now = this.now();
    const notAfter = new Date(now.getTime() + (params.graceSeconds ?? 3600) * 1000).toISOString();
    await this.store.upsertSigningKey({
      kid: previousKid,
      public_key_pem: this.signingPublicKeyPem,
      purpose: "approval",
      status: "grace",
      not_before: null,
      not_after: notAfter,
      revoked_at: null,
      compromised_at: null,
      revocation_reason: null,
      created_at: now.toISOString(),
    });
    this.signingKid = params.newKid;
    this.signingPrivateKeyPem = params.newPrivateKeyPem;
    this.signingPublicKeyPem = params.newPublicKeyPem;
    await this.store.upsertSigningKey({
      kid: this.signingKid,
      public_key_pem: this.signingPublicKeyPem,
      purpose: "approval",
      status: "active",
      not_before: null,
      not_after: null,
      revoked_at: null,
      compromised_at: null,
      revocation_reason: null,
      created_at: now.toISOString(),
    });
    return { previousKid, activeKid: this.signingKid };
  }

  private emitOutboxWakeup(tenantId: string, environmentId: string): void {
    try {
      this.config.onOutboxEnqueued?.(tenantId, environmentId);
    } catch {
      // Wakeup is strictly a latency hint; authoritative work lives in outbox_events.
    }
  }

  async authenticateAgentToken(rawToken: string, requiredScope: string): Promise<AuthenticatedAgent> {
    const parsedAgent = parseAgentToken(rawToken);
    if (parsedAgent) {
      const agent = await this.store.findAgentByKeyId(parsedAgent.keyId);
      if (!agent || !verifyTokenHash(parsedAgent.token, agent.token_hash)) {
        throw new HandrailError("UNAUTHENTICATED", "Invalid agent token");
      }
      if (agent.revoked_at !== null) {
        throw new HandrailError("UNAUTHENTICATED", "Agent token has been revoked");
      }
      if (this.now() >= new Date(agent.expires_at)) {
        throw new HandrailError("UNAUTHENTICATED", "Agent token has expired");
      }
      if (this.config.expectedAudience && agent.audience !== this.config.expectedAudience) {
        throw new HandrailError("UNAUTHENTICATED", "Agent token audience mismatch");
      }
      if (!agent.scopes.includes(requiredScope)) {
        throw new HandrailError("FORBIDDEN", `Agent token lacks required scope '${requiredScope}'`);
      }
      await this.assertOrganizationActiveForOperations(agent.tenant_id, "authenticate agent credentials");
      return {
        id: agent.id,
        tenantId: agent.tenant_id,
        environmentId: agent.environment_id,
        clientId: agent.client_id,
        scopes: agent.scopes,
        expiresAt: agent.expires_at,
        delegationDepth: 0,
        delegationMaxDepth: this.config.maxDelegationDepth ?? 3,
      };
    }

    const parsedDel = parseDelegationToken(rawToken);
    if (!parsedDel) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid agent token format");
    }
    const del = await this.store.findDelegationByKeyId(parsedDel.keyId);
    if (!del || !verifyTokenHash(parsedDel.token, del.token_hash)) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid delegation token");
    }
    if (del.revoked_at !== null) {
      throw new HandrailError("UNAUTHENTICATED", "Delegation token has been revoked");
    }
    if (this.now() >= new Date(del.expires_at)) {
      throw new HandrailError("UNAUTHENTICATED", "Delegation token has expired");
    }
    const rootAgent = await this.store.getAgentById(del.tenant_id, del.root_agent_id);
    if (!rootAgent || rootAgent.revoked_at !== null || this.now() >= new Date(rootAgent.expires_at)) {
      throw new HandrailError("UNAUTHENTICATED", "Root agent for delegation has been revoked or expired");
    }
    if (this.config.expectedAudience && rootAgent.audience !== this.config.expectedAudience) {
      throw new HandrailError("UNAUTHENTICATED", "Agent token audience mismatch");
    }
    if (!del.scopes.includes(requiredScope) || !rootAgent.scopes.includes(requiredScope)) {
      throw new HandrailError("FORBIDDEN", `Delegation token lacks required scope '${requiredScope}'`);
    }
    await this.assertOrganizationActiveForOperations(del.tenant_id, "authenticate delegated agent credentials");
    const callCheck = await this.store.incrementDelegationCall(del.tenant_id, del.id);
    if (!callCheck.ok) {
      throw new HandrailError("FORBIDDEN", `Delegation call budget exhausted (${callCheck.maxCalls} max calls)`);
    }
    return {
      id: rootAgent.id,
      tenantId: del.tenant_id,
      environmentId: del.environment_id,
      clientId: `${rootAgent.client_id}::${del.delegate_name}`,
      scopes: del.scopes,
      expiresAt: del.expires_at,
      delegationId: del.id,
      delegationDepth: del.depth,
      delegationMaxDepth: del.max_depth,
      allowedActions: del.allowed_actions.length > 0 ? del.allowed_actions : undefined,
    };
  }

  private async buildActionRegistry(tenantId: string): Promise<ActionRegistry> {
    const rows = await this.store.listActionDefinitions(tenantId);
    const registry = new ActionRegistry();
    for (const r of rows) {
      registry.register(r.definition);
    }
    return registry;
  }

  async listAllowedActions(agent: AuthenticatedAgent, environmentName: string) {
    const env = await this.store.getEnvironmentByName(agent.tenantId, environmentName);
    if (!env || env.id !== agent.environmentId) {
      throw new HandrailError("FORBIDDEN", `Agent is not scoped to environment '${environmentName}'`);
    }
    const registry = await this.buildActionRegistry(agent.tenantId);
    const allowedActionNames = agent.scopes
      .filter((s) => s.startsWith("action:"))
      .map((s) => s.slice("action:".length));
    const allNames = (await this.store.listActionDefinitions(agent.tenantId)).map((d) => d.action_name);
    let effectiveAllowed = allowedActionNames.length > 0 ? allowedActionNames : allNames;
    if (agent.allowedActions && agent.allowedActions.length > 0) {
      const delSet = new Set(agent.allowedActions);
      effectiveAllowed = effectiveAllowed.filter((name) => delSet.has(name));
    }
    const defs = registry.listAllowed(effectiveAllowed, environmentName);
    return defs.map((def) => ({
      action: def.action,
      version: def.version,
      inputSchema: registry.toMcpJsonSchema(def),
    }));
  }

  private async enforceRateLimitAndQuotas(agent: AuthenticatedAgent, nowMs: number): Promise<void> {
    const quota = await this.store.getTenantQuota(agent.tenantId);
    const defaultCap = this.config.rateLimitMax ?? 100;
    const defaultWindowMs = this.config.rateLimitWindowMs ?? 60_000;
    const capacity = quota ? quota.max_burst : defaultCap;
    const refillPerSecond = quota
      ? quota.max_rpm / 60
      : defaultCap / Math.max(1, defaultWindowMs / 1000);

    const decision = await this.store.consumeRateLimit({
      tenantId: agent.tenantId,
      bucketKey: `${agent.tenantId}:${agent.delegationId ?? agent.id}`,
      capacity,
      refillPerSecond,
      cost: 1,
      nowMs,
    });
    if (!decision.allowed) {
      throw new HandrailError("RATE_LIMITED", "Rate limit exceeded for principal", {
        retry_after_ms: decision.retryAfterMs,
      });
    }

    if (quota) {
      const active = await this.store.countTenantActiveWork(agent.tenantId);
      if (active.inflightProposals >= quota.max_inflight_proposals) {
        throw new HandrailError("RATE_LIMITED", "Tenant in-flight proposal quota exceeded", {
          retry_after_ms: 1000,
          inflight_proposals: active.inflightProposals,
          max_inflight_proposals: quota.max_inflight_proposals,
        });
      }
      if (active.pendingOutbox >= quota.max_pending_outbox) {
        throw new HandrailError("RATE_LIMITED", "Tenant pending outbox quota exceeded", {
          retry_after_ms: 1000,
          pending_outbox: active.pendingOutbox,
          max_pending_outbox: quota.max_pending_outbox,
        });
      }
    }
  }

  async createChangeProposal(
    agent: AuthenticatedAgent,
    idempotencyKey: string,
    rawBody: unknown
  ): Promise<{ duplicate: boolean; proposal: ChangeProposalRow }> {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new HandrailError("INVALID_REQUEST", "Idempotency-Key header is required");
    }

    const now = this.now();
    await this.assertOrganizationActiveForOperations(agent.tenantId, "submit proposals");
    await this.enforceRateLimitAndQuotas(agent, now.getTime());

    const parsed = CreateChangeProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const hasUnknown = parsed.error.issues.some((i) => i.code === "unrecognized_keys");
      if (hasUnknown) {
        throw new HandrailError("UNKNOWN_FIELD", "Unexpected field in proposal request", parsed.error.issues);
      }
      throw new HandrailError("INVALID_REQUEST", "Proposal request validation failed", parsed.error.issues);
    }
    const req = parsed.data;

    const scopedActions = agent.scopes
      .filter((s) => s.startsWith("action:"))
      .map((s) => s.slice("action:".length));
    if (scopedActions.length > 0 && !scopedActions.includes(req.action_name)) {
      throw new HandrailError(
        "ACTION_NOT_ALLOWED",
        `Agent token scopes do not allow action '${req.action_name}'`
      );
    }

    if (agent.allowedActions && !agent.allowedActions.includes(req.action_name)) {
      throw new HandrailError(
        "ACTION_NOT_ALLOWED",
        `Delegation does not allow action '${req.action_name}'`
      );
    }

    const env = await this.store.getEnvironmentByName(agent.tenantId, req.environment);
    if (!env || env.id !== agent.environmentId) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Environment '${req.environment}' is not accessible to this agent`);
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active");
    }
    if (!env.write_enabled && req.mode === "live") {
      throw new HandrailError(
        "FORBIDDEN",
        `Environment '${env.name}' is locked to shadow-only mode; live execution cannot be requested`
      );
    }

    const registry = await this.buildActionRegistry(agent.tenantId);
    const actionDef = registry.get(req.action_name, req.action_version);
    if (!actionDef.limits.allowed_environments.includes(req.environment)) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Action '${actionDef.action}' not permitted in '${req.environment}'`);
    }
    registry.validateParameters(actionDef, req.parameters);

    const policy = await this.store.getActivePolicyVersion(agent.tenantId, env.id);
    if (!policy || now >= new Date(policy.valid_until)) {
      throw new HandrailError("POLICY_UNAVAILABLE", "No active unexpired policy for environment");
    }

    const requestDigest = sha256Hex({
      action_name: actionDef.action,
      action_version: actionDef.version,
      environment: req.environment,
      parameters: req.parameters,
      mode: req.mode,
    });
    const keyHash = hashToken(idempotencyKey);
    const actionScope = `${actionDef.action}@${actionDef.version}:${req.environment}`;

    const existing = await this.store.findIdempotency(agent.tenantId, agent.id, actionScope, keyHash);
    if (existing) {
      if (existing.request_fingerprint !== requestDigest) {
        throw new HandrailError("IDEMPOTENCY_CONFLICT", "Idempotency key already used with different request payload");
      }
      const existingProposal = await this.store.getProposal(agent.tenantId, existing.proposal_id);
      if (!existingProposal) {
        throw new HandrailError("INTERNAL_ERROR", "Idempotency record references missing proposal");
      }
      return { duplicate: true, proposal: existingProposal };
    }

    assertValidTransition({
      from: null,
      trigger: "PROPOSE",
      to: "PROPOSED",
      actorRole: "agent",
      actorId: agent.id,
    });

    const proposalId = randomUUID();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + (this.config.proposalTtlSeconds ?? 900) * 1000).toISOString();

    const proposal: ChangeProposalRow = {
      id: proposalId,
      tenant_id: agent.tenantId,
      environment_id: env.id,
      agent_id: agent.id,
      initiator_user_id: req.initiator_user_id ?? null,
      action_name: actionDef.action,
      action_version: actionDef.version,
      policy_version_id: policy.id,
      policy_version: policy.version,
      policy_digest: policy.digest,
      mode: req.mode,
      status: "PROPOSED",
      terminal_reason: null,
      decision_source: null,
      reconciliation_required: false,
      reconciliation_attempts: 0,
      parameters: req.parameters,
      request_digest: requestDigest,
      preview_digest: null,
      target_set_digest: null,
      idempotency_key_hash: keyHash,
      reason: req.reason,
      revision: 0,
      expires_at: expiresAt,
      undo_expires_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const createRes = await this.store.createProposalAtomic({
      proposal,
      idempotencyId: randomUUID(),
      actionScope,
      initialEvent: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.created",
        actor_id: agent.id,
        actor_role: "agent",
        payload: {
          action_name: actionDef.action,
          action_version: actionDef.version,
          mode: req.mode,
          request_digest: requestDigest,
          ...(agent.delegationId ? { delegation_id: agent.delegationId } : {}),
        },
        occurred_at: nowIso,
      },
      outboxTask: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        environment_id: env.id,
        proposal_id: proposalId,
        task_type: "PREVIEW",
        next_attempt_at: nowIso,
        created_at: nowIso,
      },
    });

    if (!createRes.created) {
      // D1 concurrency race resolution: a sibling request won the atomic idempotency unique index.
      if (createRes.existingFingerprint && createRes.existingFingerprint !== requestDigest) {
        throw new HandrailError("IDEMPOTENCY_CONFLICT", "Idempotency key already used with different request payload");
      }
      if (!createRes.existingProposalId) {
        throw new HandrailError("STATE_CONFLICT", "Concurrent idempotency conflict");
      }
      const winner = await this.store.getProposal(agent.tenantId, createRes.existingProposalId);
      if (!winner) {
        throw new HandrailError("INTERNAL_ERROR", "Idempotency record references missing proposal");
      }
      return { duplicate: true, proposal: winner };
    }

    this.emitOutboxWakeup(agent.tenantId, env.id);
    return { duplicate: false, proposal };
  }

  async getProposalDetails(
    tenantId: string,
    proposalId: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const proposal = await this.store.getProposal(tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    if (
      agentScope &&
      (proposal.agent_id !== agentScope.agentId || proposal.environment_id !== agentScope.environmentId)
    ) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    const [snapshot, approval, executions, attempts, compensations, environment, events, anchors, outboxRows, maxTreeSize] =
      await Promise.all([
        this.store.getSnapshot(tenantId, proposalId),
        this.store.getLatestApproval(tenantId, proposalId),
        this.store.listExecutionRecords ? this.store.listExecutionRecords(tenantId, proposalId) : Promise.resolve([]),
        this.store.listExecutionAttempts ? this.store.listExecutionAttempts(tenantId, proposalId) : Promise.resolve([]),
        this.store.listCompensationRecords ? this.store.listCompensationRecords(tenantId, proposalId) : Promise.resolve([]),
        this.store.getEnvironmentById(tenantId, proposal.environment_id),
        this.store.getAuditEvents(tenantId, proposalId),
        this.store.listCheckpointAnchors ? this.store.listCheckpointAnchors(tenantId, proposalId) : Promise.resolve([]),
        this.store.listCheckpointOutboxForAggregates
          ? this.store.listCheckpointOutboxForAggregates(tenantId, [proposalId])
          : Promise.resolve([]),
        this.store.getMaxAnchoredTreeSize ? this.store.getMaxAnchoredTreeSize(tenantId) : Promise.resolve(null),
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
    return {
      proposal,
      snapshot,
      approval: approval ? { ...approval, artifact_json: undefined } : null,
      executions,
      attempts,
      compensations,
      environment: environment
        ? {
            id: environment.id,
            name: environment.name,
            write_enabled: environment.write_enabled,
            kill_switch_state: environment.kill_switch_state,
          }
        : null,
      evidence_assurance: derived.fiveTruths,
    };
  }

  async listProposals(tenantId: string, status?: ProposalState) {
    return this.store.listProposals(tenantId, status);
  }

  async getProposalEvents(
    tenantId: string,
    proposalId: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const proposal = await this.store.getProposal(tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    if (
      agentScope &&
      (proposal.agent_id !== agentScope.agentId || proposal.environment_id !== agentScope.environmentId)
    ) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    const rows = await this.store.getAuditEvents(tenantId, proposalId);
    const mapped = rows.map((r) => ({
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
    const verified = verifyEventChainDetailed(mapped);
    return {
      proposal_id: proposalId,
      events: rows,
      chain_valid: verified.valid ? { valid: true } : { valid: false, brokenAt: verified.brokenAt },
      protocol_summary: {
        hash_versions: verified.hashVersions,
        v2_count: verified.v2Count,
        legacy_v1_count: verified.legacyV1Count,
      },
      next_cursor: null as number | null,
    };
  }

  async getProposalEventsPage(
    tenantId: string,
    proposalId: string,
    cursor?: number,
    limit?: number,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const proposal = await this.store.getProposal(tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    if (
      agentScope &&
      (proposal.agent_id !== agentScope.agentId || proposal.environment_id !== agentScope.environmentId)
    ) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    const full = await this.store.getAuditEvents(tenantId, proposalId);
    const mapped = full.map((r) => ({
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
    const verified = verifyEventChainDetailed(mapped);
    const page = await this.store.getAuditEventsPage(tenantId, proposalId, cursor, limit);
    return {
      proposal_id: proposalId,
      events: page.events,
      chain_valid: verified.valid ? { valid: true } : { valid: false, brokenAt: verified.brokenAt },
      protocol_summary: {
        hash_versions: verified.hashVersions,
        v2_count: verified.v2Count,
        legacy_v1_count: verified.legacyV1Count,
      },
      next_cursor: page.nextCursor,
    };
  }

  private signApprovalArtifact(params: {
    proposal: ChangeProposalRow;
    reviewerId: string;
    now: Date;
    expiresAt: string;
  }): SignedApprovalArtifact {
    const unsigned = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: params.proposal.id,
      tenant_id: params.proposal.tenant_id,
      environment_id: params.proposal.environment_id,
      action_name: params.proposal.action_name,
      action_version: params.proposal.action_version,
      policy_version: params.proposal.policy_version,
      proposal_digest: params.proposal.request_digest,
      preview_digest: params.proposal.preview_digest ?? "",
      target_set_digest: params.proposal.target_set_digest ?? "",
      reviewer_subject_id: params.reviewerId,
      approved_at: params.now.toISOString(),
      expires_at: params.expiresAt,
      nonce: randomBytes(16).toString("base64url"),
      kid: this.signingKid,
    };
    return {
      ...unsigned,
      signature: signEnvelope<SignedApprovalArtifact>(unsigned, this.signingPrivateKeyPem),
    };
  }

  private satisfiesRequiredApproverRole(roles: readonly string[], requiredRole: string): boolean {
    const normalized = requiredRole.trim();
    if (normalized === "reviewer") {
      return hasHumanPermission(roles, "proposals.review");
    }
    if (normalized === "security_admin") {
      return roles.includes("security_admin") || roles.includes("org_owner");
    }
    if (normalized === "org_owner") {
      return roles.includes("org_owner");
    }
    if (normalized === "policy_admin") {
      return roles.includes("policy_admin") || roles.includes("org_owner");
    }
    return false;
  }

  private async stampUserSessionRevocationWatermark(
    tenantId: string,
    userId: string,
    reason: string,
    nowIso: string
  ): Promise<void> {
    if (!this.store.revokeUserSessions) return;
    const nowMs = Date.parse(nowIso);
    const expiresAtIso = new Date((Number.isFinite(nowMs) ? nowMs : this.now().getTime()) + 30 * 60 * 1000).toISOString();
    await this.store.revokeUserSessions({
      tenantId,
      userId,
      reason,
      revokedAtIso: nowIso,
      expiresAtIso,
    });
  }

  async approveProposal(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "proposals.review", "approve proposals", { requireFreshMfa: true });

    const parsed = ApproveProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid approve payload", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    await this.assertOrganizationActiveForOperations(human.tenantId, "approve proposals");

    const env = await this.store.getEnvironmentById(human.tenantId, proposal.environment_id);
    if (!env || !env.write_enabled) {
      throw new HandrailError("FORBIDDEN", "Environment is locked to shadow-only mode; approvals are disabled");
    }
    const activePolicy = await this.store.getActivePolicyVersion(human.tenantId, proposal.environment_id);
    const matchedRule = activePolicy?.rules.rules.find((r) => r.action === proposal.action_name);
    const requiredApproverRole = matchedRule?.approver_role ?? "reviewer";
    const enforceCreatorSod = matchedRule?.enforce_creator_sod ?? false;
    const minApprovals = matchedRule?.min_approvals ?? 1;
    const humanRoles = human.roles && human.roles.length > 0 ? human.roles : [human.role];
    if (!this.satisfiesRequiredApproverRole(humanRoles, requiredApproverRole)) {
      throw new HandrailError(
        "FORBIDDEN",
        `Policy requires '${requiredApproverRole}' role to approve '${proposal.action_name}'`
      );
    }

    // Human-to-Agent Separation of Duties (Wave 2 — S7):
    // 1. A human who initiated a proposal (e.g. via MCP/OAuth delegation) can NEVER approve it.
    if (proposal.initiator_user_id && proposal.initiator_user_id === human.id) {
      throw new HandrailError(
        "SEPARATION_OF_DUTIES",
        "Initiator cannot approve their own proposed action (separation of duties)"
      );
    }
    // 2. When policy enables enforce_creator_sod, the human who provisioned the agent token cannot approve its mutations.
    if (enforceCreatorSod) {
      const agentRow = await this.store.getAgentById(human.tenantId, proposal.agent_id);
      if (agentRow?.created_by_user_id && agentRow.created_by_user_id === human.id) {
        throw new HandrailError(
          "SEPARATION_OF_DUTIES",
          "Policy enforces creator separation of duties; agent creator cannot approve this agent's proposal"
        );
      }
    }

    const now = this.now();
    const priorApprovals = this.store.listApprovals
      ? await this.store.listApprovals(human.tenantId, proposalId)
      : [];
    const validPriorApprovals = priorApprovals.filter(
      (a) =>
        a.decision === "approved" &&
        a.consumed_at === null &&
        a.exact_preview_digest === parsed.data.preview_digest &&
        a.policy_version === parsed.data.policy_version &&
        Date.parse(a.expires_at) > now.getTime()
    );
    if (validPriorApprovals.some((a) => a.reviewer_id === human.id)) {
      throw new HandrailError(
        "SEPARATION_OF_DUTIES",
        "Reviewer has already approved this proposal; a distinct additional approver is required"
      );
    }
    const distinctPriorReviewers = new Set(validPriorApprovals.map((a) => a.reviewer_id));
    const approvalsCollected = distinctPriorReviewers.size + 1;
    const nextStatus: "APPROVED" | "PENDING_REVIEW" =
      approvalsCollected >= minApprovals ? "APPROVED" : "PENDING_REVIEW";

    assertValidTransition({
      from: proposal.status,
      trigger: "APPROVE",
      to: nextStatus,
      actorRole: "reviewer",
      actorId: human.id,
      requesterId: proposal.agent_id,
      mode: proposal.mode,
      environment: env?.name,
      expiresAt: new Date(proposal.expires_at),
      now,
      killSwitchActive: env?.kill_switch_state,
      digestMatch: proposal.preview_digest === parsed.data.preview_digest,
      policyVersionMatch:
        activePolicy?.version === proposal.policy_version &&
        parsed.data.policy_version === proposal.policy_version,
    });

    const artifact = this.signApprovalArtifact({
      proposal,
      reviewerId: human.id,
      now,
      expiresAt: proposal.expires_at,
    });

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus,
      decisionSource: "human",
      updatedAt: nowIso,
      approval: {
        id: artifact.artifact_id,
        tenant_id: human.tenantId,
        proposal_id: proposalId,
        decision: "approved",
        reviewer_id: human.id,
        exact_preview_digest: parsed.data.preview_digest,
        policy_version: parsed.data.policy_version,
        artifact_json: artifact as unknown as Record<string, unknown>,
        reason: parsed.data.reason,
        consumed_at: null,
        expires_at: proposal.expires_at,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: nextStatus === "APPROVED" ? "proposal.approved" : "proposal.approval_recorded",
        actor_id: human.id,
        actor_role: human.role,
        payload: {
          artifact_id: artifact.artifact_id,
          preview_digest: parsed.data.preview_digest,
          policy_version: parsed.data.policy_version,
          required_approver_role: requiredApproverRole,
          approvals_collected: approvalsCollected,
          approvals_required: minApprovals,
        },
        occurred_at: nowIso,
      },
    });
    if (!ok) {
      throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    }
    return {
      proposal_id: proposalId,
      status: nextStatus,
      artifact_id: artifact.artifact_id,
      approvals_collected: approvalsCollected,
      approvals_required: minApprovals,
    };
  }

  async rejectProposal(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "proposals.review", "reject proposals");
    const parsed = RejectProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Rejection reason is required", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");
    await this.assertOrganizationActiveForOperations(human.tenantId, "reject proposals");

    const now = this.now();
    assertValidTransition({
      from: proposal.status,
      trigger: "REJECT",
      to: "REJECTED",
      actorRole: "reviewer",
      actorId: human.id,
      terminalReason: "human_rejected",
      expiresAt: new Date(proposal.expires_at),
      now,
    });

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "REJECTED",
      terminalReason: "human_rejected",
      decisionSource: "human",
      updatedAt: nowIso,
      approval: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        proposal_id: proposalId,
        decision: "rejected",
        reviewer_id: human.id,
        exact_preview_digest: proposal.preview_digest ?? "",
        policy_version: proposal.policy_version,
        artifact_json: null,
        reason: parsed.data.reason,
        consumed_at: nowIso,
        expires_at: proposal.expires_at,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.rejected",
        actor_id: human.id,
        actor_role: human.role,
        payload: { reason: parsed.data.reason, terminal_reason: "human_rejected" },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    return { proposal_id: proposalId, status: "REJECTED" as const, terminal_reason: "human_rejected" as const };
  }

  async cancelProposal(
    actor: { tenantId: string; id: string; role: "agent" | "security_admin"; environmentId?: string },
    proposalId: string
  ) {
    const proposal = await this.store.getProposal(actor.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");
    if (actor.role === "agent") {
      if (
        proposal.agent_id !== actor.id ||
        (actor.environmentId && proposal.environment_id !== actor.environmentId)
      ) {
        throw new HandrailError("FORBIDDEN", "Agent can only cancel its own proposals in its bound environment");
      }
    }

    const terminalReason = actor.role === "agent" ? "requester_cancelled" : "admin_cancelled";
    assertValidTransition({
      from: proposal.status,
      trigger: "CANCEL",
      to: "REJECTED",
      actorRole: actor.role,
      actorId: actor.id,
      terminalReason,
    });

    const nowIso = this.now().toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: actor.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "REJECTED",
      terminalReason,
      decisionSource: actor.role === "security_admin" ? "human" : "policy",
      updatedAt: nowIso,
      event: {
        id: randomUUID(),
        tenant_id: actor.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.cancelled",
        actor_id: actor.id,
        actor_role: actor.role,
        payload: { terminal_reason: terminalReason },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    return { proposal_id: proposalId, status: "REJECTED" as const, terminal_reason: terminalReason };
  }

  async requestApply(agent: AuthenticatedAgent, proposalId: string) {
    const proposal = await this.store.getProposal(agent.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");
    if (proposal.agent_id !== agent.id || proposal.environment_id !== agent.environmentId) {
      throw new HandrailError("FORBIDDEN", "Agent can only apply its own proposals in its bound environment");
    }
    await this.assertOrganizationActiveForOperations(agent.tenantId, "dispatch execution");

    const env = await this.store.getEnvironmentById(agent.tenantId, proposal.environment_id);
    if (!env || !env.write_enabled) {
      throw new HandrailError("FORBIDDEN", "Environment is locked to shadow-only mode; apply is disabled");
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active");
    }

    if (proposal.status === "APPLYING" || proposal.status === "APPLIED") {
      return { proposal_id: proposalId, status: proposal.status };
    }

    const now = this.now();
    assertValidTransition({
      from: proposal.status,
      trigger: "DISPATCH_APPLY",
      to: "APPLYING",
      actorRole: "system",
      actorId: agent.id,
      mode: proposal.mode,
      expiresAt: new Date(proposal.expires_at),
      now,
    });

    const activePolicy = await this.store.getActivePolicyVersion(agent.tenantId, proposal.environment_id);
    if (
      !activePolicy ||
      activePolicy.version !== proposal.policy_version ||
      activePolicy.digest !== proposal.policy_digest
    ) {
      await this.store.transitionProposalAtomic({
        tenantId: agent.tenantId,
        proposalId,
        expectedRevision: proposal.revision,
        nextStatus: "REJECTED",
        terminalReason: "policy_drift",
        decisionSource: "policy",
        updatedAt: now.toISOString(),
        event: {
          id: randomUUID(),
          tenant_id: agent.tenantId,
          aggregate_id: proposalId,
          event_type: "proposal.invalidated_policy_drift",
          actor_id: "system",
          actor_role: "system",
          payload: {
            expected_policy: proposal.policy_version,
            active_policy: activePolicy?.version ?? null,
            digest_match: activePolicy ? activePolicy.digest === proposal.policy_digest : false,
          },
          occurred_at: now.toISOString(),
        },
      });
      throw new HandrailError("DIGEST_MISMATCH", "Policy version changed after approval; re-propose required");
    }

    const nowIso = now.toISOString();
    const rejectDispatch = async (
      code: "FORBIDDEN" | "DIGEST_MISMATCH" | "PROPOSAL_EXPIRED" | "SEPARATION_OF_DUTIES",
      reason: string,
      details: Record<string, unknown> = {}
    ): Promise<never> => {
      await this.store.appendAuditEvent?.({
        id: randomUUID(),
        tenant_id: agent.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.apply_rejected",
        actor_id: agent.id,
        actor_role: "agent",
        payload: {
          error_code: code,
          reason,
          ...details,
        },
        occurred_at: nowIso,
      });
      throw new HandrailError(code, reason);
    };

    const allApprovals = this.store.listApprovals
      ? await this.store.listApprovals(agent.tenantId, proposalId)
      : [];
    const latestApproval = allApprovals[0] ?? (await this.store.getLatestApproval(agent.tenantId, proposalId));
    const candidateApprovals: ApprovalDecisionRow[] =
      allApprovals.length > 0
        ? allApprovals.filter(
            (a) =>
              a.tenant_id === agent.tenantId &&
              a.proposal_id === proposalId &&
              a.decision === "approved" &&
              a.consumed_at === null
          )
        : latestApproval &&
            latestApproval.tenant_id === agent.tenantId &&
            latestApproval.proposal_id === proposalId &&
            latestApproval.decision === "approved" &&
            latestApproval.consumed_at === null
          ? [latestApproval]
          : [];

    if (candidateApprovals.length === 0) {
      return rejectDispatch("FORBIDDEN", "No unconsumed approval artifact for proposal", {
        approval_id: latestApproval?.id ?? null,
      });
    }

    const matchedRule = activePolicy.rules.rules.find((r) => r.action === proposal.action_name);
    const requiredApproverRole = matchedRule?.approver_role ?? "reviewer";
    const enforceCreatorSod = matchedRule?.enforce_creator_sod ?? false;
    const minApprovals = matchedRule?.min_approvals ?? 1;
    const agentRow = enforceCreatorSod
      ? await this.store.getAgentById(agent.tenantId, proposal.agent_id)
      : null;

    if (!proposal.preview_digest || !proposal.target_set_digest) {
      return rejectDispatch("DIGEST_MISMATCH", "Proposal is missing preview or target-set digest", {
        approval_id: candidateApprovals[0]!.id,
      });
    }

    const snapshot = await this.store.getSnapshot(agent.tenantId, proposalId);
    if (!snapshot || snapshot.tenant_id !== agent.tenantId || snapshot.proposal_id !== proposalId) {
      return rejectDispatch("DIGEST_MISMATCH", "Proposal snapshot is missing before dispatch", {
        approval_id: candidateApprovals[0]!.id,
      });
    }
    if (snapshot.pk_set_digest !== proposal.target_set_digest) {
      return rejectDispatch("DIGEST_MISMATCH", "Proposal snapshot digest mismatch before dispatch", {
        approval_id: candidateApprovals[0]!.id,
      });
    }

    const keyRows = await this.store.getSigningKeys(true);
    const verifiedReviewerIds = new Set<string>();
    const verifiedApprovalIds: string[] = [];
    let primaryApproval: ApprovalDecisionRow | null = null;
    let primaryArtifactKid: string | null = null;

    for (const approval of candidateApprovals) {
      if (!approval.reviewer_id || approval.reviewer_id === proposal.agent_id) {
        return rejectDispatch("SEPARATION_OF_DUTIES", "Approval violates separation of duties", {
          approval_id: approval.id,
        });
      }
      if (proposal.initiator_user_id && approval.reviewer_id === proposal.initiator_user_id) {
        return rejectDispatch("SEPARATION_OF_DUTIES", "Initiator cannot approve their own proposed action", {
          approval_id: approval.id,
          reviewer_id: approval.reviewer_id,
        });
      }
      if (enforceCreatorSod && agentRow?.created_by_user_id && approval.reviewer_id === agentRow.created_by_user_id) {
        return rejectDispatch(
          "SEPARATION_OF_DUTIES",
          "Policy enforces creator separation of duties; agent creator cannot approve this agent's proposal",
          {
            approval_id: approval.id,
            reviewer_id: approval.reviewer_id,
          }
        );
      }

      // Re-verify live reviewer status and policy-required approver_role before dispatching APPLY
      // so a suspended/revoked or demoted reviewer's in-flight approvals cannot execute.
      const liveMember = this.store.getMemberById
        ? await this.store.getMemberById(agent.tenantId, approval.reviewer_id, nowIso)
        : null;
      if (liveMember) {
        if (liveMember.membership_status !== "active" || liveMember.user_status !== "active") {
          return rejectDispatch("FORBIDDEN", "Approving reviewer account is inactive or revoked", {
            approval_id: approval.id,
            reviewer_id: approval.reviewer_id,
          });
        }
        let liveRoles: string[] = liveMember.roles;
        if (liveRoles.length === 0 && liveMember.membership_id === null) {
          const legacyUser = await this.store.getUserById(agent.tenantId, approval.reviewer_id);
          if (legacyUser && legacyUser.status === "active") {
            const historicalBindings = this.store.listMemberRoles
              ? await this.store.listMemberRoles(agent.tenantId, approval.reviewer_id)
              : [];
            if (historicalBindings.length === 0) {
              liveRoles = [legacyUser.role];
            }
          }
        }
        if (!this.satisfiesRequiredApproverRole(liveRoles, requiredApproverRole)) {
          return rejectDispatch(
            "FORBIDDEN",
            `Approving reviewer no longer holds required '${requiredApproverRole}' role`,
            {
              approval_id: approval.id,
              reviewer_id: approval.reviewer_id,
              required_approver_role: requiredApproverRole,
            }
          );
        }
      } else {
        const liveUser = await this.store.getUserById(agent.tenantId, approval.reviewer_id);
        if (!liveUser || liveUser.status !== "active") {
          return rejectDispatch("FORBIDDEN", "Approving reviewer account is inactive or revoked", {
            approval_id: approval.id,
            reviewer_id: approval.reviewer_id,
          });
        }
        if (!this.satisfiesRequiredApproverRole([liveUser.role], requiredApproverRole)) {
          return rejectDispatch(
            "FORBIDDEN",
            `Approving reviewer no longer holds required '${requiredApproverRole}' role`,
            {
              approval_id: approval.id,
              reviewer_id: approval.reviewer_id,
              required_approver_role: requiredApproverRole,
            }
          );
        }
      }

      const approvalExpiresAtMs = Date.parse(approval.expires_at);
      if (!Number.isFinite(approvalExpiresAtMs) || now.getTime() >= approvalExpiresAtMs) {
        return rejectDispatch("PROPOSAL_EXPIRED", "Approval decision has expired", {
          approval_id: approval.id,
          expires_at: approval.expires_at,
        });
      }

      if (approval.exact_preview_digest !== proposal.preview_digest) {
        return rejectDispatch("DIGEST_MISMATCH", "Approval preview digest does not match proposal", {
          approval_id: approval.id,
        });
      }
      if (approval.policy_version !== proposal.policy_version) {
        return rejectDispatch("DIGEST_MISMATCH", "Approval policy version does not match proposal", {
          approval_id: approval.id,
        });
      }

      const parsedArtifact = ApprovalArtifactSchema.safeParse(approval.artifact_json);
      if (!parsedArtifact.success) {
        return rejectDispatch("FORBIDDEN", "Approval artifact is missing or malformed", {
          approval_id: approval.id,
        });
      }
      const artifact = parsedArtifact.data;

      const artifactExpiresAtMs = Date.parse(artifact.expires_at);
      const artifactApprovedAtMs = Date.parse(artifact.approved_at);
      if (!Number.isFinite(artifactExpiresAtMs) || now.getTime() >= artifactExpiresAtMs) {
        return rejectDispatch("PROPOSAL_EXPIRED", "Approval artifact has expired", {
          approval_id: approval.id,
          kid: artifact.kid,
          expires_at: artifact.expires_at,
        });
      }
      if (
        !Number.isFinite(artifactApprovedAtMs) ||
        artifactApprovedAtMs >= artifactExpiresAtMs ||
        artifactApprovedAtMs > now.getTime() + 60_000
      ) {
        return rejectDispatch("FORBIDDEN", "Approval artifact timestamps are invalid", {
          approval_id: approval.id,
          kid: artifact.kid,
        });
      }
      if (artifact.reviewer_subject_id === proposal.agent_id) {
        return rejectDispatch("SEPARATION_OF_DUTIES", "Approval artifact violates separation of duties", {
          approval_id: approval.id,
          kid: artifact.kid,
        });
      }
      if (
        artifact.artifact_id !== approval.id ||
        artifact.proposal_id !== proposal.id ||
        artifact.tenant_id !== agent.tenantId ||
        artifact.environment_id !== proposal.environment_id ||
        artifact.action_name !== proposal.action_name ||
        artifact.action_version !== proposal.action_version ||
        artifact.policy_version !== proposal.policy_version ||
        artifact.proposal_digest !== proposal.request_digest ||
        artifact.preview_digest !== proposal.preview_digest ||
        artifact.target_set_digest !== proposal.target_set_digest ||
        artifact.reviewer_subject_id !== approval.reviewer_id ||
        artifactExpiresAtMs !== approvalExpiresAtMs
      ) {
        return rejectDispatch("DIGEST_MISMATCH", "Approval artifact binding mismatch", {
          approval_id: approval.id,
          kid: artifact.kid,
        });
      }

      const signingKey = keyRows.find((k) => k.kid === artifact.kid);
      if (!signingKey) {
        return rejectDispatch("FORBIDDEN", "Approval artifact references unknown signing key", {
          approval_id: approval.id,
          kid: artifact.kid,
        });
      }
      if (signingKey.purpose && signingKey.purpose !== "approval") {
        return rejectDispatch("FORBIDDEN", "Approval artifact signing key has wrong purpose", {
          approval_id: approval.id,
          kid: artifact.kid,
          key_purpose: signingKey.purpose,
        });
      }
      if (signingKey.status !== "active" && signingKey.status !== "grace") {
        return rejectDispatch("FORBIDDEN", "Approval artifact signing key is not active for dispatch", {
          approval_id: approval.id,
          kid: artifact.kid,
          key_status: signingKey.status,
        });
      }
      if (signingKey.not_before) {
        const notBeforeMs = Date.parse(signingKey.not_before);
        if (!Number.isFinite(notBeforeMs) || artifactApprovedAtMs < notBeforeMs) {
          return rejectDispatch("FORBIDDEN", "Approval artifact signing key is not yet valid (before not_before)", {
            approval_id: approval.id,
            kid: artifact.kid,
          });
        }
      }
      if (signingKey.not_after !== null) {
        const notAfterMs = Date.parse(signingKey.not_after);
        if (!Number.isFinite(notAfterMs) || now.getTime() > notAfterMs || artifactApprovedAtMs > notAfterMs) {
          return rejectDispatch("FORBIDDEN", "Approval artifact signing key is past not_after", {
            approval_id: approval.id,
            kid: artifact.kid,
          });
        }
      }
      if (!verifyEnvelope(artifact, { [signingKey.kid]: signingKey.public_key_pem })) {
        return rejectDispatch("FORBIDDEN", "Approval artifact signature verification failed", {
          approval_id: approval.id,
          kid: artifact.kid,
        });
      }

      verifiedReviewerIds.add(approval.reviewer_id);
      verifiedApprovalIds.push(approval.id);
      if (!primaryApproval) {
        primaryApproval = approval;
        primaryArtifactKid = artifact.kid;
      }
    }

    if (verifiedReviewerIds.size < minApprovals || !primaryApproval) {
      return rejectDispatch(
        "FORBIDDEN",
        `Policy requires ${minApprovals} distinct active approvers; only ${verifiedReviewerIds.size} valid approval(s) present`,
        {
          approvals_verified: verifiedReviewerIds.size,
          approvals_required: minApprovals,
        }
      );
    }
    const approval = primaryApproval;

    const ok = await this.store.transitionProposalAtomic({
      tenantId: agent.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "APPLYING",
      updatedAt: nowIso,
      consumeApprovalProposalId: proposalId,
      consumeApprovalId: approval.id,
      consumeApprovalIds: verifiedApprovalIds,
      outboxTask: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        environment_id: proposal.environment_id,
        proposal_id: proposalId,
        task_type: "APPLY",
        next_attempt_at: nowIso,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.apply_queued",
        actor_id: agent.id,
        actor_role: "agent",
        payload: {
          approval_id: approval.id,
          approval_ids: verifiedApprovalIds,
          kid: primaryArtifactKid,
          approvals_verified: verifiedReviewerIds.size,
        },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    this.emitOutboxWakeup(agent.tenantId, proposal.environment_id);
    return { proposal_id: proposalId, status: "APPLYING" as const };
  }

  async requestUndo(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "proposals.review", "request undo");
    const parsed = UndoProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Undo reason is required", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");
    await this.assertOrganizationActiveForOperations(human.tenantId, "request undo");

    const env = await this.store.getEnvironmentById(human.tenantId, proposal.environment_id);
    if (!env || !env.write_enabled) {
      throw new HandrailError("FORBIDDEN", "Environment is locked to shadow-only mode; undo is disabled");
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active");
    }

    const registry = await this.buildActionRegistry(human.tenantId);
    const def = registry.get(proposal.action_name, proposal.action_version);
    if (def.undo.mode === "none") {
      throw new HandrailError("UNDO_NOT_ALLOWED", `Undo is disabled for action '${def.action}'`);
    }

    const now = this.now();
    assertValidTransition({
      from: proposal.status,
      trigger: "REQUEST_UNDO",
      to: "UNDO_PENDING",
      actorRole: "reviewer",
      actorId: human.id,
      expiresAt: proposal.undo_expires_at ? new Date(proposal.undo_expires_at) : undefined,
      now,
    });

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "UNDO_PENDING",
      updatedAt: nowIso,
      compensation: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        proposal_id: proposalId,
        status: "UNDO_PENDING",
        changed_columns: Object.keys(def.writable_columns),
        undo_digest: null,
        blocked_reason: null,
        actor_id: human.id,
        created_at: nowIso,
      },
      outboxTask: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        environment_id: proposal.environment_id,
        proposal_id: proposalId,
        task_type: "UNDO",
        next_attempt_at: nowIso,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.undo_requested",
        actor_id: human.id,
        actor_role: human.role,
        payload: { reason: parsed.data.reason },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    this.emitOutboxWakeup(human.tenantId, proposal.environment_id);
    return { proposal_id: proposalId, status: "UNDO_PENDING" as const };
  }

  async reconcileProposal(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "proposals.reconcile", "resolve reconciliation");
    const parsed = ReconcileProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid reconciliation payload", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");
    await this.assertOrganizationActiveForOperations(human.tenantId, "reconcile proposals");

    assertValidTransition({
      from: proposal.status,
      trigger: "RECONCILE_RESOLVE",
      to: parsed.data.resolution,
      actorRole: "security_admin",
      actorId: human.id,
      reconciliationRequired: proposal.reconciliation_required,
    });

    const nowIso = this.now().toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: parsed.data.resolution,
      reconciliationRequired: false,
      updatedAt: nowIso,
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.reconciled_by_operator",
        actor_id: human.id,
        actor_role: human.role,
        payload: {
          resolution: parsed.data.resolution,
          attestation: parsed.data.attestation,
          receipt_id: parsed.data.receipt_id ?? null,
        },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    return { proposal_id: proposalId, status: parsed.data.resolution };
  }

  async publishPolicy(human: AuthenticatedHuman, environmentId: string, rawRules: unknown) {
    this.assertHumanPermissionForAction(human, "policies.publish", "publish policies");
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");

    const parsed = PolicyRuleSetV2Schema.safeParse(rawRules);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid policy ruleset", parsed.error.issues);
    }

    const current = await this.store.getActivePolicyVersion(human.tenantId, environmentId);
    const nextVersion = current ? current.version + 1 : parsed.data.version;
    const rulesWithVer: PolicyRuleSetV2 = { ...parsed.data, version: nextVersion };
    const digest = sha256Hex(rulesWithVer);
    const nowIso = this.now().toISOString();

    const unsignedRow = {
      id: randomUUID(),
      tenant_id: human.tenantId,
      environment_id: environmentId,
      version: nextVersion,
      digest,
      rules: rulesWithVer,
      kid: this.signingKid,
      valid_until: rulesWithVer.valid_until,
      published_by: human.id,
      published_at: nowIso,
    };

    const policyRow: PolicyVersionRow = {
      ...unsignedRow,
      signature: signEnvelope(unsignedRow, this.signingPrivateKeyPem),
    };

    const { invalidatedProposalIds } = await this.store.publishPolicyAtomic({
      policy: policyRow,
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });

    return { policy: policyRow, invalidated_proposal_ids: invalidatedProposalIds };
  }

  async setKillSwitch(human: AuthenticatedHuman, environmentId: string, active: boolean, reason: string) {
    this.assertHumanPermissionForAction(human, "environments.manage", "toggle kill switch");
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");

    const cancelled = await this.store.setKillSwitchAtomic({
      tenantId: human.tenantId,
      environmentId,
      active,
      reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    return { environment_id: environmentId, kill_switch_active: active, cancelled_proposal_ids: cancelled };
  }

  async revokeAgent(human: AuthenticatedHuman, agentId: string) {
    this.assertHumanPermissionForAction(human, "agents.manage", "revoke agent tokens");
    const nowIso = this.now().toISOString();
    const ok = await this.store.revokeAgent(human.tenantId, agentId, nowIso);
    if (!ok) throw new HandrailError("NOT_FOUND", "Agent not found");
    const revokedDelegations = await this.store.revokeDelegationsByRootAgent(human.tenantId, agentId, nowIso);
    return { revoked: true, agent_id: agentId, revoked_delegation_ids: revokedDelegations };
  }

  async listDeadLetterOutbox(human: AuthenticatedHuman, limit = 100) {
    this.assertHumanPermissionForAction(human, "outbox.read", "inspect dead-letter outbox tasks");
    return this.store.listDeadLetterOutbox(human.tenantId, limit);
  }

  async replayDeadLetterOutbox(human: AuthenticatedHuman, outboxId: string, reason: string) {
    this.assertHumanPermissionForAction(human, "outbox.replay", "replay dead-letter outbox tasks");
    if (!reason || reason.trim().length < 3) {
      throw new HandrailError("INVALID_REQUEST", "Operator reason is required to replay a dead-letter outbox task");
    }
    const replayed = await this.store.replayDeadLetterOutbox({
      tenantId: human.tenantId,
      outboxId,
      actorId: human.id,
      actorRole: human.role,
      reason: reason.trim(),
      nowIso: this.now().toISOString(),
    });
    if (!replayed) {
      throw new HandrailError("NOT_FOUND", "Dead-letter outbox task not found");
    }
    this.emitOutboxWakeup(replayed.tenant_id, replayed.environment_id);
    return { replayed_task: replayed };
  }

  // ---------------------------------------------------------------------------
  // Durable Multi-Step Agent Runs (Machine #2 — ADR-011)
  // ---------------------------------------------------------------------------

  async createAgentRun(agent: AuthenticatedAgent, rawBody: unknown): Promise<AgentRunRow> {
    const parsed = CreateAgentRunRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid agent run request", parsed.error.issues);
    }
    const env = await this.store.getEnvironmentByName(agent.tenantId, parsed.data.environment);
    if (!env || env.id !== agent.environmentId) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Environment '${parsed.data.environment}' is not accessible to this agent`);
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active");
    }

    const limits = AgentRunLimitsSchema.parse(parsed.data.limits ?? {});
    const active = await this.store.countTenantActiveWork(agent.tenantId);
    const quota = await this.store.getTenantQuota(agent.tenantId);
    const maxConcurrent = Math.min(
      limits.max_concurrent_runs_per_tenant,
      quota?.max_concurrent_runs ?? limits.max_concurrent_runs_per_tenant
    );
    if (active.activeRuns >= maxConcurrent) {
      throw new HandrailError("RATE_LIMITED", "Tenant concurrent agent runs limit exceeded", {
        retry_after_ms: 1000,
        active_runs: active.activeRuns,
        max_concurrent_runs: maxConcurrent,
      });
    }

    let allowedActions = parsed.data.allowed_actions ?? [];
    if (agent.allowedActions && agent.allowedActions.length > 0) {
      const delSet = new Set(agent.allowedActions);
      allowedActions =
        allowedActions.length > 0
          ? allowedActions.filter((a) => delSet.has(a))
          : [...agent.allowedActions];
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const run: AgentRunRow = {
      id: randomUUID(),
      tenant_id: agent.tenantId,
      environment_id: env.id,
      agent_id: agent.id,
      delegation_id: agent.delegationId ?? null,
      status: "queued",
      objective: parsed.data.objective,
      allowed_actions: allowedActions,
      limits,
      usage: {
        steps: 0,
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        tool_calls: 0,
        proposals_created: 0,
        wall_clock_ms: 0,
      },
      current_step: 0,
      cancel_requested: false,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      expires_at: new Date(now.getTime() + limits.max_wall_clock_ms).toISOString(),
    };

    await this.store.createAgentRun(run);
    return run;
  }

  private redactAgentRun(run: AgentRunRow): Omit<AgentRunRow, "lease_token_hash"> {
    const { lease_token_hash: _hidden, ...publicRun } = run;
    return publicRun;
  }

  async getAgentRunDetails(
    tenantId: string,
    runId: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    if (agentScope && (run.agent_id !== agentScope.agentId || run.environment_id !== agentScope.environmentId)) {
      throw new HandrailError("NOT_FOUND", "Agent run not found");
    }
    const [steps, latestCheckpoint, trajectory, attempts] = await Promise.all([
      this.store.listAgentSteps(tenantId, runId),
      this.store.getLatestAgentCheckpoint(tenantId, runId),
      this.store.listTrajectoryRecords(tenantId, runId),
      this.store.listAgentStepAttempts ? this.store.listAgentStepAttempts(tenantId, runId) : Promise.resolve([]),
    ]);
    return {
      run: this.redactAgentRun(run),
      steps,
      attempts,
      latest_checkpoint: latestCheckpoint,
      trajectory,
    };
  }

  async listAgentRuns(
    tenantId: string,
    limit = 50,
    agentScope?: { agentId: string; environmentId: string }
  ): Promise<Array<Omit<AgentRunRow, "lease_token_hash">>> {
    const rows = await this.store.listAgentRuns(tenantId, limit);
    const filtered = !agentScope
      ? rows
      : rows.filter((r) => r.agent_id === agentScope.agentId && r.environment_id === agentScope.environmentId);
    return filtered.map((r) => this.redactAgentRun(r));
  }

  async transitionAgentRun(
    tenantId: string,
    runId: string,
    trigger: AgentRunTrigger,
    nextStatus: AgentRunState,
    opts?: {
      currentStep?: number;
      usage?: AgentRunUsage;
      cancelRequested?: boolean;
      lastError?: string | null;
      agentScope?: { agentId: string; environmentId: string };
    }
  ): Promise<AgentRunRow> {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    if (
      opts?.agentScope &&
      (run.agent_id !== opts.agentScope.agentId || run.environment_id !== opts.agentScope.environmentId)
    ) {
      throw new HandrailError("NOT_FOUND", "Agent run not found");
    }
    assertValidAgentRunTransition(run.status, trigger, nextStatus);
    const updatedAt = this.now().toISOString();
    await this.store.updateAgentRun({
      tenantId,
      runId,
      status: nextStatus,
      currentStep: opts?.currentStep,
      usage: opts?.usage,
      cancelRequested: opts?.cancelRequested,
      lastError: opts?.lastError,
      updatedAt,
    });
    const refreshed = await this.store.getAgentRun(tenantId, runId);
    if (!refreshed) throw new HandrailError("NOT_FOUND", "Agent run not found");
    return refreshed;
  }

  async pauseAgentRun(
    tenantId: string,
    runId: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    return this.transitionAgentRun(tenantId, runId, "PAUSE", "paused", { agentScope });
  }

  async resumeAgentRun(
    tenantId: string,
    runId: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    if (agentScope && (run.agent_id !== agentScope.agentId || run.environment_id !== agentScope.environmentId)) {
      throw new HandrailError("NOT_FOUND", "Agent run not found");
    }
    if (this.now() >= new Date(run.expires_at)) {
      await this.transitionAgentRun(tenantId, runId, "EXPIRE", "expired", {
        lastError: "Agent run wall-clock deadline expired before resume",
      });
      throw new HandrailError("PROPOSAL_EXPIRED", "Agent run has expired");
    }
    if (run.recovery_state === "operator_required" || run.recovery_state === "incompatible_checkpoint") {
      throw new HandrailError(
        "STATE_CONFLICT",
        `Agent run requires operator recovery resolution (${run.recovery_state}) before resuming`
      );
    }
    return this.transitionAgentRun(tenantId, runId, "RESUME", "running");
  }

  async cancelAgentRun(
    tenantId: string,
    runId: string,
    reason?: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    if (agentScope && (run.agent_id !== agentScope.agentId || run.environment_id !== agentScope.environmentId)) {
      throw new HandrailError("NOT_FOUND", "Agent run not found");
    }
    if (run.status === "cancelling") {
      return this.transitionAgentRun(tenantId, runId, "FINISH_CANCEL", "failed", {
        cancelRequested: true,
        lastError: reason ?? run.last_error ?? "Cancelled",
      });
    }
    return this.transitionAgentRun(tenantId, runId, "REQUEST_CANCEL", "cancelling", {
      cancelRequested: true,
      lastError: reason ?? "Cancellation requested",
    });
  }

  // ---------------------------------------------------------------------------
  // WP-R3: Durable Agent-Run Lease, Step Attempts & Checkpoint Recovery
  // ---------------------------------------------------------------------------

  private async assertAgentRunAccessible(agent: AuthenticatedAgent, runId: string): Promise<AgentRunRow> {
    await this.assertOrganizationActiveForOperations(agent.tenantId, "operate agent runs");
    const run = await this.store.getAgentRun(agent.tenantId, runId);
    if (!run || run.agent_id !== agent.id || run.environment_id !== agent.environmentId) {
      throw new HandrailError("NOT_FOUND", "Agent run not found");
    }
    const env = await this.store.getEnvironmentById(agent.tenantId, run.environment_id);
    if (env?.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active");
    }
    return run;
  }

  async claimAgentRunLease(agent: AuthenticatedAgent, runId: string, rawBody: unknown) {
    const parsed = ClaimAgentRunLeaseRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid agent-run lease claim request", parsed.error.issues);
    }
    await this.assertAgentRunAccessible(agent, runId);
    if (!this.store.claimAgentRunLeaseAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run lease storage is unavailable");
    }
    const now = this.now();
    const nowIso = now.toISOString();
    const leaseExpiresAtIso = new Date(now.getTime() + parsed.data.lease_ttl_ms).toISOString();
    const rawLeaseToken = `hr_rl_${randomBytes(24).toString("hex")}`;
    const leaseTokenHash = hashAgentLeaseToken(rawLeaseToken);

    const res = await this.store.claimAgentRunLeaseAtomic({
      tenantId: agent.tenantId,
      runId,
      workerId: parsed.data.worker_id,
      leaseTokenHash,
      leaseExpiresAtIso,
      runtimeVersion: parsed.data.runtime_version,
      supportedSchemaVersions: parsed.data.supported_checkpoint_schema_versions,
      nowIso,
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return {
      run: this.redactAgentRun(res.run),
      lease_token: rawLeaseToken,
      lease_epoch: res.leaseEpoch,
      lease_expires_at: leaseExpiresAtIso,
      recovered: res.recovered,
      checkpoint: res.checkpoint,
    };
  }

  async heartbeatAgentRunLease(agent: AuthenticatedAgent, runId: string, rawBody: unknown) {
    const parsed = HeartbeatAgentRunLeaseRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid agent-run heartbeat request", parsed.error.issues);
    }
    await this.assertAgentRunAccessible(agent, runId);
    if (!this.store.heartbeatAgentRunLeaseAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run lease storage is unavailable");
    }
    const now = this.now();
    const nowIso = now.toISOString();
    const leaseExpiresAtIso = new Date(now.getTime() + parsed.data.lease_ttl_ms).toISOString();
    const res = await this.store.heartbeatAgentRunLeaseAtomic({
      tenantId: agent.tenantId,
      runId,
      workerId: parsed.data.worker_id,
      leaseEpoch: parsed.data.lease_epoch,
      leaseTokenHash: hashAgentLeaseToken(parsed.data.lease_token),
      leaseExpiresAtIso,
      nowIso,
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return {
      run: this.redactAgentRun(res.run),
      lease_epoch: res.run.lease_epoch ?? parsed.data.lease_epoch,
      lease_expires_at: leaseExpiresAtIso,
    };
  }

  async releaseAgentRunLease(agent: AuthenticatedAgent, runId: string, rawBody: unknown) {
    const parsed = ReleaseAgentRunLeaseRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid agent-run lease release request", parsed.error.issues);
    }
    await this.assertAgentRunAccessible(agent, runId);
    if (!this.store.releaseAgentRunLeaseAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run lease storage is unavailable");
    }
    const res = await this.store.releaseAgentRunLeaseAtomic({
      tenantId: agent.tenantId,
      runId,
      workerId: parsed.data.worker_id,
      leaseEpoch: parsed.data.lease_epoch,
      leaseTokenHash: hashAgentLeaseToken(parsed.data.lease_token),
      nextStatus: parsed.data.next_status,
      reason: parsed.data.reason,
      nowIso: this.now().toISOString(),
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return { run: this.redactAgentRun(res.run) };
  }

  async startAgentStepAttempt(agent: AuthenticatedAgent, runId: string, rawBody: unknown) {
    const parsed = StartAgentStepAttemptRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid step attempt payload", parsed.error.issues);
    }
    assertNoSecretsInCheckpointPayload(parsed.data.input_redacted, "$.input_redacted");
    await this.assertAgentRunAccessible(agent, runId);
    if (!this.store.startAgentStepAttemptAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run step attempt storage is unavailable");
    }

    const d = parsed.data;
    const nowIso = this.now().toISOString();
    const inputDigest = hashAgentCheckpointSnapshot(d.input_redacted);
    const idempotencyKey =
      d.idempotency_key ??
      deriveAgentStepIdempotencyKey({
        tenantId: agent.tenantId,
        runId,
        stepIndex: d.step_index,
        logicalActionName: d.logical_action_name,
        inputDigest,
      });

    const initialStatus: AgentStepAttemptRow["status"] =
      d.kind === "model" ? "provider_call_started" : "started";
    const res = await this.store.startAgentStepAttemptAtomic({
      tenantId: agent.tenantId,
      runId,
      workerId: d.worker_id,
      leaseEpoch: d.lease_epoch,
      leaseTokenHash: hashAgentLeaseToken(d.lease_token),
      attempt: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        run_id: runId,
        step_index: d.step_index,
        idempotency_key: idempotencyKey,
        lease_epoch: d.lease_epoch,
        kind: d.kind,
        side_effect_capable: d.side_effect_capable || d.kind === "proposal",
        input_digest: inputDigest,
        input_redacted: d.input_redacted,
        status: initialStatus,
        provider: d.provider ?? null,
        model: d.model ?? null,
        provider_request_key: d.provider_request_key ?? null,
        budget_reservation_id: d.budget_reservation_id ?? null,
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        external_proposal_id: null,
        external_operation_ref: null,
        recovery_disposition: null,
        error_code: null,
        error_message: null,
        started_at: nowIso,
        finished_at: null,
      },
      nowIso,
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return { attempt: res.attempt, idempotent: res.idempotent };
  }

  async recordAgentStepAttemptOutcome(
    agent: AuthenticatedAgent,
    runId: string,
    attemptId: string,
    rawBody: unknown
  ) {
    const parsed = RecordAgentStepAttemptOutcomeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid step attempt outcome payload", parsed.error.issues);
    }
    await this.assertAgentRunAccessible(agent, runId);
    if (!this.store.updateAgentStepAttemptAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run step attempt storage is unavailable");
    }
    const d = parsed.data;
    const res = await this.store.updateAgentStepAttemptAtomic({
      tenantId: agent.tenantId,
      runId,
      attemptId,
      workerId: d.worker_id,
      leaseEpoch: d.lease_epoch,
      leaseTokenHash: hashAgentLeaseToken(d.lease_token),
      status: d.status,
      inputTokens: d.input_tokens,
      outputTokens: d.output_tokens,
      costMicros: d.cost_micros,
      externalProposalId: d.external_proposal_id,
      externalOperationRef: d.external_operation_ref,
      recoveryDisposition: d.recovery_disposition ?? null,
      errorCode: d.error_code,
      errorMessage: d.error_message,
      nowIso: this.now().toISOString(),
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return { attempt: res.attempt };
  }

  async commitAgentStepCheckpoint(agent: AuthenticatedAgent, runId: string, rawBody: unknown) {
    const parsed = CommitAgentStepCheckpointRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid checkpoint commit payload", parsed.error.issues);
    }
    const d = parsed.data;
    assertNoSecretsInCheckpointPayload(d.input_redacted, "$.input_redacted");
    assertNoSecretsInCheckpointPayload(d.output_redacted, "$.output_redacted");
    assertNoSecretsInCheckpointPayload(d.state_redacted, "$.state_redacted");

    await this.assertAgentRunAccessible(agent, runId);
    if (!this.store.commitAgentStepCheckpointAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run checkpoint storage is unavailable");
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const leaseExpiresAtIso = new Date(now.getTime() + d.lease_ttl_ms).toISOString();
    const stepId = d.step_id ?? randomUUID();

    // Canonical state snapshot + versioned resume envelope digest (WP-R3 §C4)
    const snapshotPayload: Record<string, unknown> = {
      schema_version: d.checkpoint_schema_version,
      runtime_version: d.runtime_version,
      current_node_id: d.current_node_id,
      next_node_id: d.next_node_id,
      waiting_proposal_ids: d.waiting_proposal_ids,
      policy_versions: d.policy_versions,
      state: d.state_redacted,
    };
    const stateDigest = hashAgentCheckpointSnapshot(snapshotPayload);
    const envelopeDigest = hashAgentCheckpointSnapshot({
      protocol: "handrail.agent-checkpoint-envelope.v1",
      tenant_id: agent.tenantId,
      run_id: runId,
      agent_id: agent.id,
      environment_id: agent.environmentId,
      step_index: d.step_index,
      prev_checkpoint_digest: d.expected_prev_checkpoint_digest,
      state_digest: stateDigest,
      recorded_at: nowIso,
    });

    const stepRow: AgentStepRow = {
      id: stepId,
      tenant_id: agent.tenantId,
      run_id: runId,
      step_index: d.step_index,
      kind: d.kind,
      status: d.step_status,
      input_redacted: d.input_redacted,
      output_redacted: d.output_redacted,
      proposal_id: d.proposal_id ?? null,
      error_code: d.error_code ?? null,
      duration_ms: d.duration_ms,
      created_at: nowIso,
    };

    const checkpointRow: AgentCheckpointRow = {
      id: randomUUID(),
      tenant_id: agent.tenantId,
      run_id: runId,
      step_index: d.step_index,
      state_digest: stateDigest,
      snapshot_redacted: snapshotPayload,
      checkpoint_schema_version: d.checkpoint_schema_version,
      runtime_version: d.runtime_version,
      prev_checkpoint_digest: d.expected_prev_checkpoint_digest,
      envelope_digest: envelopeDigest,
      current_node_id: d.current_node_id,
      next_node_id: d.next_node_id,
      created_at: nowIso,
    };

    const trajectoryPayload: Record<string, unknown> = {
      step_id: stepId,
      kind: d.kind,
      status: d.step_status,
      current_node_id: d.current_node_id,
      next_node_id: d.next_node_id,
      proposal_id: d.proposal_id ?? null,
      state_digest: stateDigest,
      usage_delta: d.usage_delta,
    };
    const trajectoryRow: TrajectoryRecordRow = {
      id: randomUUID(),
      tenant_id: agent.tenantId,
      run_id: runId,
      step_index: d.step_index,
      record_type: d.trajectory_record_type,
      payload_redacted: trajectoryPayload,
      digest: hashAgentCheckpointSnapshot(trajectoryPayload),
      created_at: nowIso,
    };

    const res = await this.store.commitAgentStepCheckpointAtomic({
      tenantId: agent.tenantId,
      runId,
      workerId: d.worker_id,
      leaseEpoch: d.lease_epoch,
      leaseTokenHash: hashAgentLeaseToken(d.lease_token),
      expectedPrevCheckpointDigest: d.expected_prev_checkpoint_digest,
      step: stepRow,
      attemptId: d.attempt_id ?? null,
      checkpoint: checkpointRow,
      trajectory: trajectoryRow,
      usageDelta: d.usage_delta,
      nextStatus: d.next_status,
      leaseExpiresAtIso,
      nowIso,
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return {
      idempotent: res.idempotent,
      run: this.redactAgentRun(res.run),
      step: res.step,
      checkpoint: res.checkpoint,
    };
  }

  async resolveAgentRunRecovery(human: AuthenticatedHuman, runId: string, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "agent_runs.manage", "resolve agent-run recovery state", {
      requireFreshMfa: true,
    });
    const parsed = ResolveAgentRunRecoveryRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid recovery resolution payload", parsed.error.issues);
    }
    if (!this.store.resolveAgentRunRecoveryAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent-run recovery storage is unavailable");
    }
    const res = await this.store.resolveAgentRunRecoveryAtomic({
      tenantId: human.tenantId,
      runId,
      actorId: human.id,
      actorRole: human.role,
      resolution: parsed.data.resolution,
      reason: parsed.data.reason,
      clearAttemptIds: parsed.data.clear_attempt_ids,
      nowIso: this.now().toISOString(),
    });
    if (!res.ok) {
      throw new HandrailError(res.errorCode, res.errorMessage);
    }
    return { run: this.redactAgentRun(res.run) };
  }

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations (Phase 3)
  // ---------------------------------------------------------------------------

  async createDelegation(
    agent: AuthenticatedAgent,
    rawBody: unknown
  ): Promise<{ delegation: Omit<DelegationChainRow, "token_hash">; token: string }> {
    const parsed = CreateDelegationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid delegation request", parsed.error.issues);
    }

    const parentDepth = agent.delegationDepth ?? 0;
    const maxDepth = agent.delegationMaxDepth ?? this.config.maxDelegationDepth ?? 3;
    const nextDepth = parentDepth + 1;
    if (nextDepth > maxDepth) {
      throw new HandrailError("FORBIDDEN", `Delegation depth ${nextDepth} exceeds maximum allowed depth (${maxDepth})`);
    }

    // Strict attenuation: child scopes must be a subset of parent scopes (never escalate!)
    const parentScopes = new Set(agent.scopes);
    for (const scope of parsed.data.scopes) {
      if (!parentScopes.has(scope)) {
        throw new HandrailError("FORBIDDEN", `Cannot delegate scope '${scope}' not held by caller`);
      }
    }

    if (parsed.data.environment) {
      const env = await this.store.getEnvironmentByName(agent.tenantId, parsed.data.environment);
      if (!env || env.id !== agent.environmentId) {
        throw new HandrailError("FORBIDDEN", "Cannot delegate across environment boundaries");
      }
    }

    let allowedActions = parsed.data.allowed_actions ?? [];
    if (agent.allowedActions && agent.allowedActions.length > 0) {
      const parentActions = new Set(agent.allowedActions);
      if (allowedActions.length === 0) {
        allowedActions = [...agent.allowedActions];
      } else {
        for (const action of allowedActions) {
          if (!parentActions.has(action)) {
            throw new HandrailError("FORBIDDEN", `Cannot delegate action '${action}' outside caller's allowed actions`);
          }
        }
      }
    }

    const now = this.now();
    const requestedExpiry = new Date(now.getTime() + parsed.data.ttl_seconds * 1000);
    const parentExpiry = agent.expiresAt ? new Date(agent.expiresAt) : null;
    if (parentExpiry && requestedExpiry > parentExpiry) {
      throw new HandrailError("FORBIDDEN", "Delegation TTL cannot exceed parent credential expiry");
    }

    const generated = generateDelegationToken();
    const row: DelegationChainRow = {
      id: randomUUID(),
      tenant_id: agent.tenantId,
      environment_id: agent.environmentId,
      root_agent_id: agent.id,
      parent_delegation_id: agent.delegationId ?? null,
      delegate_name: parsed.data.delegate_name,
      key_id: generated.keyId,
      token_hash: generated.tokenHash,
      depth: nextDepth,
      max_depth: maxDepth,
      scopes: parsed.data.scopes,
      allowed_actions: allowedActions,
      max_calls: parsed.data.max_calls,
      used_calls: 0,
      expires_at: requestedExpiry.toISOString(),
      revoked_at: null,
      created_at: now.toISOString(),
    };

    await this.store.createDelegation(row);
    const { token_hash: _omitted, ...safeRow } = row;
    void _omitted;
    return { delegation: safeRow, token: generated.token };
  }

  async listDelegations(
    tenantId: string,
    agentScope?: { agentId: string; environmentId: string }
  ) {
    const rows = await this.store.listDelegations(tenantId);
    const filtered = agentScope
      ? rows.filter(
          (r) => r.root_agent_id === agentScope.agentId && r.environment_id === agentScope.environmentId
        )
      : rows;
    return filtered.map(({ token_hash: _omitted, ...safe }) => {
      void _omitted;
      return safe;
    });
  }

  async revokeDelegation(
    tenantId: string,
    delegationId: string,
    callerAgent?: AuthenticatedAgent
  ) {
    if (callerAgent) {
      const all = await this.store.listDelegations(tenantId);
      const target = all.find((d) => d.id === delegationId);
      if (!target || target.root_agent_id !== callerAgent.id || target.environment_id !== callerAgent.environmentId) {
        throw new HandrailError("NOT_FOUND", "Delegation not found or already revoked");
      }
      if (callerAgent.delegationId) {
        // Sub-agents may only revoke themselves or their strict descendants, never parent/sibling delegations.
        const byId = new Map(all.map((d) => [d.id, d]));
        let cursor: DelegationChainRow | undefined = target;
        let isSelfOrDescendant = false;
        while (cursor) {
          if (cursor.id === callerAgent.delegationId) {
            isSelfOrDescendant = true;
            break;
          }
          cursor = cursor.parent_delegation_id ? byId.get(cursor.parent_delegation_id) : undefined;
        }
        if (!isSelfOrDescendant) {
          throw new HandrailError("FORBIDDEN", "Delegated agent cannot revoke parent or sibling delegations");
        }
      }
    }
    const revokedIds = await this.store.revokeDelegationCascade(
      tenantId,
      delegationId,
      this.now().toISOString()
    );
    if (revokedIds.length === 0) {
      throw new HandrailError("NOT_FOUND", "Delegation not found or already revoked");
    }
    return { revoked: true, revoked_delegation_ids: revokedIds };
  }

  async exportAudit(human: AuthenticatedHuman, format: "jsonl" | "csv" = "jsonl") {
    if (!hasAuthenticatedHumanRole(human, "auditor", "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Audit export requires auditor, security_admin, or org_owner");
    }
    const events = await this.store.getAllTenantAuditEvents(human.tenantId);

    const byAgg = new Map<string, typeof events>();
    for (const ev of events) {
      const list = byAgg.get(ev.aggregate_id) ?? [];
      list.push(ev);
      byAgg.set(ev.aggregate_id, list);
    }

    const protocols = new Set<"v1" | "v2">();
    const brokenAggregates: string[] = [];
    let totalLegacyV1 = 0;

    const chainSummary = [...byAgg.entries()].map(([aggregateId, evs]) => {
      const sorted = [...evs].sort((a, b) => a.sequence - b.sequence);
      const mapped = sorted.map((r) => ({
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
      const verified = verifyEventChainDetailed(mapped);
      for (const hv of verified.hashVersions) {
        protocols.add(hv);
      }
      totalLegacyV1 += verified.legacyV1Count;
      if (!verified.valid) {
        brokenAggregates.push(aggregateId);
      }
      const lastEv = sorted[sorted.length - 1];
      return {
        aggregate_id: aggregateId,
        count: sorted.length,
        last_seq: lastEv?.sequence ?? 0,
        last_digest: lastEv?.digest ?? null,
        chain_valid: verified.valid,
        broken_at: verified.brokenAt ?? null,
        hash_versions: verified.hashVersions,
        v2_count: verified.v2Count,
        legacy_v1_count: verified.legacyV1Count,
      };
    });

    const limitations: string[] = [
      "Export reflects Control Plane state; independent externally signed checkpoints (ADR-015) are required to detect privileged database rewrites.",
    ];
    if (totalLegacyV1 > 0) {
      limitations.push(
        `${totalLegacyV1} legacy v1 event(s) in this export do not cryptographically bind tenant_id, aggregate_id, event id, or actor metadata.`
      );
    }
    if (brokenAggregates.length > 0) {
      limitations.push(
        `CRITICAL: ${brokenAggregates.length} aggregate chain(s) failed stored-digest verification during export.`
      );
    }

    if (format === "csv") {
      const header =
        "id,tenant_id,aggregate_id,sequence,hash_version,event_type,actor_id,actor_role,digest,prev_hash,occurred_at";
      const lines = events.map((e) =>
        [
          e.id,
          e.tenant_id,
          e.aggregate_id,
          e.sequence,
          e.hash_version,
          e.event_type,
          e.actor_id,
          e.actor_role,
          e.digest,
          e.prev_hash ?? "",
          e.occurred_at,
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(",")
      );
      const body = [header, ...lines].join("\n");
      return {
        contentType: "text/csv",
        body,
        events,
        chainSummary,
        chain_verified: brokenAggregates.length === 0,
        broken_aggregates: brokenAggregates,
        protocols: [...protocols],
        export_sha256: createHash("sha256").update(body, "utf8").digest("hex"),
        limitations,
      };
    }

    const body = events.map((e) => JSON.stringify(e)).join("\n");
    return {
      contentType: "application/x-ndjson",
      body,
      events,
      chainSummary,
      chain_verified: brokenAggregates.length === 0,
      broken_aggregates: brokenAggregates,
      protocols: [...protocols],
      export_sha256: createHash("sha256").update(body, "utf8").digest("hex"),
      limitations,
    };
  }

  async listEvidenceKeyHistory(human: AuthenticatedHuman) {
    if (!hasAuthenticatedHumanRole(human, "auditor", "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Evidence key history requires auditor, security_admin, or org_owner");
    }
    const rows = await this.store.getSigningKeys(true);
    return {
      keys: rows.map((k) => ({
        kid: k.kid,
        public_key_pem: k.public_key_pem,
        purpose: k.purpose ?? "approval",
        status: k.status,
        not_before: k.not_before ?? null,
        not_after: k.not_after,
        revoked_at: k.revoked_at ?? null,
        compromised_at: k.compromised_at ?? null,
        revocation_reason: k.revocation_reason ?? null,
        created_at: k.created_at,
      })),
      limitations: [
        "Key history reflects Control Plane database state and is not an independent trust root (ADR-015, D3.4). Auditors must pin an independently signed EvidenceTrustStoreV1 and root fingerprint out-of-band before offline verification.",
      ],
    };
  }

  /**
   * Server-side deterministic EvidenceBundleV2 export (ADR-015, D3.1/D3.2).
   * - Tenant-scoped from authenticated human session; non-disclosing 404 on cross-tenant IDs.
   * - Standard export requires auditor, security_admin, or org_owner; fails closed (409) if stored chain is corrupt.
   * - Forensic export (?forensic=true) requires elevated security_admin or org_owner and marks bundle INVALID_FORENSIC_ONLY.
   * - Uses persisted D1/D2 records only; performs ZERO remote AWS KMS/S3 calls.
   */
  async exportProposalEvidenceBundle(
    human: AuthenticatedHuman,
    proposalId: string,
    options: { forensic?: boolean } = {}
  ): Promise<{ bundle: EvidenceBundleV2; forensic: boolean; chain_verified: boolean }> {
    if (!hasAuthenticatedHumanRole(human, "auditor", "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Evidence bundle export requires auditor, security_admin, or org_owner");
    }
    const forensic = Boolean(options.forensic);
    if (forensic && !hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError(
        "FORBIDDEN",
        "Forensic evidence export requires security_admin or org_owner"
      );
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }

    const [environment, approval, executions, attempts, compensations, events, anchors, outboxRows, signingKeys, maxTreeSize, witnessKeys] =
      await Promise.all([
        this.store.getEnvironmentById(human.tenantId, proposal.environment_id),
        this.store.getLatestApproval(human.tenantId, proposalId),
        this.store.listExecutionRecords ? this.store.listExecutionRecords(human.tenantId, proposalId) : Promise.resolve([]),
        this.store.listExecutionAttempts ? this.store.listExecutionAttempts(human.tenantId, proposalId) : Promise.resolve([]),
        this.store.listCompensationRecords ? this.store.listCompensationRecords(human.tenantId, proposalId) : Promise.resolve([]),
        this.store.getAuditEvents(human.tenantId, proposalId),
        this.store.listCheckpointAnchors ? this.store.listCheckpointAnchors(human.tenantId, proposalId) : Promise.resolve([]),
        this.store.listCheckpointOutboxForAggregates
          ? this.store.listCheckpointOutboxForAggregates(human.tenantId, [proposalId])
          : Promise.resolve([]),
        this.store.getSigningKeys(true),
        this.store.getMaxAnchoredTreeSize ? this.store.getMaxAnchoredTreeSize(human.tenantId) : Promise.resolve(null),
        this.config.witnessKeysProvider ? Promise.resolve(this.config.witnessKeysProvider()) : Promise.resolve([]),
      ]);

    const built = buildServerEvidenceBundleV2({
      proposal,
      environment,
      approval,
      executions,
      attempts,
      compensations,
      events,
      anchors,
      outboxRows,
      signingKeys,
      witnessKeys,
      latestKnownTreeSize: maxTreeSize,
      trustRootFingerprintSha256: this.config.trustRootFingerprintSha256 ?? null,
      trustStoreVersion: this.config.trustStoreVersion ?? null,
      forensic,
      exportedAtIso: this.now().toISOString(),
    });

    if (!built.chainVerified && !forensic) {
      throw new HandrailError(
        "STATE_CONFLICT",
        `Evidence bundle export blocked: stored audit event chain failed verification at sequence #${
          built.bundle.event_chain.broken_at_sequence ?? "?"
        }. Use ?forensic=true as security_admin/org_owner to download an explicitly marked INVALID_FORENSIC_ONLY export.`
      );
    }

    return {
      bundle: built.bundle,
      forensic: forensic && !built.chainVerified,
      chain_verified: built.chainVerified,
    };
  }

  /**
   * Bounded batched five-truths evidence assurance status lookup (D4.6).
   * Avoids N+1 queries and omits non-tenant IDs without disclosing cross-tenant existence.
   */
  async getEvidenceStatusBatch(
    human: AuthenticatedHuman,
    proposalIds: string[]
  ): Promise<{ statuses: Record<string, ProposalEvidenceStatusSummary> }> {
    const uniqueIds = Array.from(new Set(proposalIds.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length === 0 || uniqueIds.length > 50) {
      throw new HandrailError("INVALID_REQUEST", "proposal_ids must contain between 1 and 50 identifiers");
    }
    for (const id of uniqueIds) {
      if (id.length > 128 || !/^[A-Za-z0-9_-]+$/.test(id)) {
        throw new HandrailError("INVALID_REQUEST", `Invalid proposal identifier '${id}'`);
      }
    }

    const [allTenantProposals, allTenantEvents, anchors, outboxRows, maxTreeSize] = await Promise.all([
      this.store.listProposals(human.tenantId),
      this.store.getAllTenantAuditEvents(human.tenantId),
      this.store.listCheckpointAnchorsForAggregates
        ? this.store.listCheckpointAnchorsForAggregates(human.tenantId, uniqueIds)
        : Promise.resolve([]),
      this.store.listCheckpointOutboxForAggregates
        ? this.store.listCheckpointOutboxForAggregates(human.tenantId, uniqueIds)
        : Promise.resolve([]),
      this.store.getMaxAnchoredTreeSize ? this.store.getMaxAnchoredTreeSize(human.tenantId) : Promise.resolve(null),
    ]);

    const wantedSet = new Set(uniqueIds);
    const matchingProposals = allTenantProposals.filter((p) => wantedSet.has(p.id));

    const eventsByAgg = new Map<string, typeof allTenantEvents>();
    for (const ev of allTenantEvents) {
      if (!wantedSet.has(ev.aggregate_id)) continue;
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

    const outboxByAgg = new Map<string, typeof outboxRows>();
    for (const o of outboxRows) {
      const list = outboxByAgg.get(o.aggregate_id) ?? [];
      list.push(o);
      outboxByAgg.set(o.aggregate_id, list);
    }

    const statuses: Record<string, ProposalEvidenceStatusSummary> = {};
    for (const proposal of matchingProposals) {
      const [executions, attempts, compensations] = await Promise.all([
        this.store.listExecutionRecords ? this.store.listExecutionRecords(human.tenantId, proposal.id) : Promise.resolve([]),
        this.store.listExecutionAttempts ? this.store.listExecutionAttempts(human.tenantId, proposal.id) : Promise.resolve([]),
        this.store.listCompensationRecords ? this.store.listCompensationRecords(human.tenantId, proposal.id) : Promise.resolve([]),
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
      statuses[proposal.id] = {
        proposal_id: proposal.id,
        anchor_status: derived.anchorStatus,
        anchored_through_sequence: derived.anchoredThroughSequence,
        unanchored_tail_events: derived.unanchoredTailEvents,
        five_truths: derived.fiveTruths,
      };
    }

    return { statuses };
  }

  async registerWebhook(human: AuthenticatedHuman, url: string, secret: string) {
    if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin")) {
      throw new HandrailError("FORBIDDEN", "Webhook registration requires admin privilege");
    }
    const validated = validateWebhookUrl(url, Boolean(this.config.allowLoopbackWebhooks));
    const id = randomUUID();
    await this.store.insertWebhookSubscription({
      id,
      tenantId: human.tenantId,
      url: validated.toString(),
      secretHash: hashToken(secret),
      nowIso: this.now().toISOString(),
    });
    return { id, url: validated.toString() };
  }

  // ---------------------------------------------------------------------------
  // Edge Gateway Wire Protocol Handlers
  // ---------------------------------------------------------------------------

  async edgeGetKeys(): Promise<Record<string, string>> {
    const rows = await this.store.getSigningKeys(false);
    const out: Record<string, string> = {};
    for (const r of rows) {
      if (r.purpose === "evidence_checkpoint") continue;
      out[r.kid] = r.public_key_pem;
    }
    return out;
  }

  async assertEdgeOrganizationActive(tenantId: string, operationLabel = "stream Edge work"): Promise<void> {
    await this.assertOrganizationActiveForOperations(tenantId, operationLabel);
  }

  async edgeFetchBundle(tenantId: string, environmentId: string): Promise<SignedPolicyBundle> {
    await this.assertOrganizationActiveForOperations(tenantId, "fetch Edge policy bundles");
    const env = await this.store.getEnvironmentById(tenantId, environmentId);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");
    const policy = await this.store.getActivePolicyVersion(tenantId, environmentId);
    const defs = await this.store.listActionDefinitions(tenantId);
    const agents = await this.store.listAgents(tenantId);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + (this.config.bundleTtlSeconds ?? 3600) * 1000).toISOString();

    const unsigned = {
      schema_version: 1 as const,
      tenant_id: tenantId,
      environment_id: environmentId,
      bundle_version: policy?.version ?? 1,
      issued_at: now.toISOString(),
      expires_at: expiresAt,
      kill_switch_active: env.kill_switch_state,
      revoked_agent_ids: agents.filter((a) => a.revoked_at !== null).map((a) => a.id),
      action_definitions: defs.map((d) => d.definition),
      policy_versions: policy ? [policy.rules as unknown as Record<string, unknown>] : [],
      kid: this.signingKid,
    };

    return {
      ...unsigned,
      signature: signEnvelope<SignedPolicyBundle>(unsigned, this.signingPrivateKeyPem),
    };
  }

  async edgeHeartbeat(payload: {
    edge_id: string;
    tenant_id: string;
    environment_id: string;
    bundle_version: number;
  }) {
    const env = await this.store.getEnvironmentById(payload.tenant_id, payload.environment_id);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");
    const nowIso = this.now().toISOString();
    await this.store.updateEdgeHeartbeat({
      edgeId: payload.edge_id,
      tenantId: payload.tenant_id,
      environmentId: payload.environment_id,
      bundleVersion: payload.bundle_version,
      nowIso,
    });
    const policy = await this.store.getActivePolicyVersion(payload.tenant_id, payload.environment_id);
    const agents = await this.store.listAgents(payload.tenant_id);
    return {
      kill_switch_active: env.kill_switch_state,
      latest_bundle_version: policy?.version ?? 1,
      revoked_agent_ids: agents.filter((a) => a.revoked_at !== null).map((a) => a.id),
      server_time: nowIso,
    };
  }

  async edgeClaimWork(
    tenantId: string,
    environmentId: string,
    edgeId: string,
    leaseTtlMs = 30_000,
    shadowOnly = false
  ): Promise<EdgeTaskAssignment | null> {
    if (!edgeId) throw new HandrailError("INVALID_REQUEST", "Edge identity is required to claim work");
    await this.assertOrganizationActiveForOperations(tenantId, "claim Edge work");
    const env = await this.store.getEnvironmentById(tenantId, environmentId);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Edge environment does not exist");
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active; no new Edge work may be claimed");
    }
    const boundedLeaseTtlMs = Math.min(300_000, Math.max(5_000, Number.isFinite(leaseTtlMs) ? leaseTtlMs : 30_000));
    const now = this.now();
    const leaseId = randomUUID();
    const leaseToken = randomBytes(16).toString("base64url");
    const claimed = await this.store.claimOutboxWork({
      tenantId,
      environmentId,
      edgeId,
      leaseId,
      leaseToken,
      leaseExpiresAtIso: new Date(now.getTime() + boundedLeaseTtlMs).toISOString(),
      nowIso: now.toISOString(),
      shadowOnly,
    });
    if (!claimed) return null;

    const { outbox, proposal, approval } = claimed;
    if ((!env.write_enabled || shadowOnly) && outbox.task_type !== "PREVIEW") {
      throw new HandrailError(
        "FORBIDDEN",
        `Environment '${env.name}' or Edge credential is locked to shadow-only mode; '${outbox.task_type}' dispatch is forbidden`
      );
    }
    const unsigned = {
      schema_version: 1 as const,
      edge_id: edgeId,
      message_id: randomUUID(),
      nonce: randomBytes(16).toString("base64url"),
      lease_id: leaseId,
      lease_token: leaseToken,
      epoch: outbox.epoch,
      task_type: outbox.task_type,
      expires_at: outbox.lease_expires_at ?? new Date(now.getTime() + boundedLeaseTtlMs).toISOString(),
      proposal: {
        proposal_id: proposal.id,
        agent_id: proposal.agent_id,
        revision: proposal.revision,
        tenant_id: proposal.tenant_id,
        environment_id: proposal.environment_id,
        action: proposal.action_name,
        action_version: proposal.action_version,
        parameters: proposal.parameters,
        request_digest: proposal.request_digest,
        policy_version: proposal.policy_version,
        policy_digest: proposal.policy_digest,
        ...(proposal.target_set_digest ? { target_set_digest: proposal.target_set_digest } : {}),
        ...(proposal.preview_digest ? { preview_digest: proposal.preview_digest } : {}),
        ...(outbox.task_type === "APPLY" && approval?.artifact_json
          ? { approval_artifact: approval.artifact_json as unknown as SignedApprovalArtifact }
          : {}),
      },
      kid: this.signingKid,
    };

    return {
      ...unsigned,
      signature: signEnvelope<EdgeTaskAssignment>(unsigned, this.signingPrivateKeyPem),
    };
  }

  async edgeAckTask(
    tenantId: string,
    leaseId: string,
    rawBody: unknown,
    edgeContext?: { edgeId: string; environmentId: string }
  ) {
    const parsed = EdgeTaskAckRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid task ack payload", parsed.error.issues);
    }
    if (edgeContext) {
      const outbox = await this.store.getOutboxByLease(tenantId, leaseId);
      if (
        !outbox ||
        outbox.delivery_state !== "leased" ||
        outbox.environment_id !== edgeContext.environmentId
      ) {
        throw new HandrailError("FORBIDDEN", "Edge cannot acknowledge a lease outside its bound environment");
      }
    }
    const now = this.now();
    const ttlMs = Math.min(300_000, Math.max(5_000, parsed.data.lease_ttl_ms ?? 30_000));
    const res = await this.store.heartbeatOutboxLease({
      tenantId,
      leaseId,
      leaseToken: parsed.data.lease_token,
      epoch: parsed.data.epoch,
      stage: parsed.data.stage,
      leaseExpiresAtIso: new Date(now.getTime() + ttlMs).toISOString(),
      nowIso: now.toISOString(),
    });
    if (!res.ok) {
      throw new HandrailError("STATE_CONFLICT", res.reason ?? "Lease heartbeat rejected by fencing check");
    }
    return {
      lease_id: leaseId,
      epoch: parsed.data.epoch,
      stage: parsed.data.stage,
      lease_expires_at: res.leaseExpiresAt,
    };
  }

  async edgeCompleteWork(
    tenantId: string,
    payload: EdgeWorkCompletionPayload,
    edgeContext?: { edgeId: string; environmentId: string; shadowOnly?: boolean }
  ): Promise<{ proposal_id: string; status?: string; idempotent_replay?: boolean; late_receipt_accepted?: boolean }> {
    const outbox: OutboxEventRow | null = await this.store.getOutboxByLease(tenantId, payload.lease_id);
    if (!outbox) {
      throw new HandrailError("NOT_FOUND", "Unknown lease_id");
    }
    if (outbox.proposal_id !== payload.proposal_id || outbox.task_type !== payload.task_type) {
      throw new HandrailError("FORBIDDEN", "Completion payload does not match leased proposal_id or task_type");
    }
    if (edgeContext) {
      if (outbox.environment_id !== edgeContext.environmentId) {
        throw new HandrailError("FORBIDDEN", "Edge cannot complete a lease belonging to another environment");
      }
      if (edgeContext.shadowOnly && payload.task_type !== "PREVIEW") {
        throw new HandrailError("FORBIDDEN", "Shadow-only Edge credential cannot complete mutation tasks");
      }
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const completionDigest = computeEdgeCompletionDigest({
      tenantId,
      environmentId: outbox.environment_id,
      outboxId: outbox.id,
      leaseId: payload.lease_id,
      epoch: payload.epoch,
      proposalId: payload.proposal_id,
      taskType: payload.task_type,
      outcome: payload.outcome,
      errorCode: payload.error_code ?? null,
      policyDecision: payload.policy_decision ?? null,
      rowCount: payload.row_count ?? null,
      previewDigest: payload.preview_digest ?? null,
      targetSetDigest: payload.target_set_digest ?? null,
      receipt: payload.receipt ?? null,
    });

    // R1: Atomic completion idempotency check BEFORE rejecting completed/dead_letter leases.
    // Same (tenant, outbox, epoch) + same digest => deterministic idempotent replay (zero duplicate effects/audit).
    // Same (tenant, outbox, epoch) + different digest => fail closed 409 IDEMPOTENCY_CONFLICT + security audit.
    const existingIdem = await this.store.getEdgeCompletionIdempotency?.(tenantId, outbox.id, payload.epoch);
    if (existingIdem) {
      if (existingIdem.completion_digest === completionDigest) {
        return {
          ...(existingIdem.response as { proposal_id: string; status?: string }),
          idempotent_replay: true,
        };
      }
      await this.store.appendAuditEvent?.({
        id: randomUUID(),
        tenant_id: tenantId,
        aggregate_id: payload.proposal_id,
        event_type: "edge.completion_idempotency_conflict",
        actor_id: edgeContext?.edgeId ?? "edge_gateway",
        actor_role: "edge_gateway",
        payload: {
          outbox_id: outbox.id,
          lease_id: payload.lease_id,
          epoch: payload.epoch,
          expected_digest: existingIdem.completion_digest,
          received_digest: completionDigest,
        },
        occurred_at: nowIso,
      });
      throw new HandrailError(
        "IDEMPOTENCY_CONFLICT",
        `Conflicting Edge completion payload for already accepted lease '${payload.lease_id}' epoch ${payload.epoch}`
      );
    }

    const proposal = await this.store.getProposal(tenantId, payload.proposal_id);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    // R1: Narrow, strictly validated late receipt-bearing completion acceptance BEFORE rejecting dead_letter rows.
    let isLateReceiptRecovery = false;
    if (outbox.delivery_state === "dead_letter") {
      const eligibleLateReceipt =
        payload.task_type !== "PREVIEW" &&
        Boolean(payload.receipt) &&
        (payload.outcome === "APPLIED" || payload.outcome === "UNDONE");
      if (!eligibleLateReceipt || !payload.receipt) {
        throw new HandrailError("STATE_CONFLICT", `Lease '${payload.lease_id}' is not actively leased`);
      }

      // 1. Verify exact historical execution_attempts binding (tenant, outbox, lease_id, token, epoch, edge_id)
      const histAttempt = await this.store.getExecutionAttemptByLease?.(tenantId, payload.lease_id);
      if (histAttempt) {
        const edgeMatches = !edgeContext || histAttempt.edge_id === edgeContext.edgeId;
        const tokenMatches = Boolean(payload.lease_token && payload.lease_token === histAttempt.lease_token);
        if (
          histAttempt.proposal_id !== proposal.id ||
          histAttempt.outbox_id !== outbox.id ||
          histAttempt.lease_epoch !== payload.epoch ||
          !tokenMatches ||
          !edgeMatches
        ) {
          throw new HandrailError(
            "STATE_CONFLICT",
            "Late receipt completion failed historical execution_attempt binding verification"
          );
        }
      } else if (outbox.lease_token && payload.lease_token !== outbox.lease_token) {
        throw new HandrailError("STATE_CONFLICT", "Late receipt completion failed lease_token verification");
      }

      // 2. Verify target receipt binds to exact proposal, operation kind, and request_digest
      const expectedReceiptKind = payload.outcome === "UNDONE" ? "undo" : "apply";
      if (
        payload.receipt.proposalId !== proposal.id ||
        payload.receipt.requestDigest !== proposal.request_digest ||
        payload.receipt.kind !== expectedReceiptKind ||
        !payload.receipt.receiptId ||
        !payload.receipt.effectDigest
      ) {
        await this.store.appendAuditEvent?.({
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: proposal.id,
          event_type: "edge.late_receipt_binding_rejected",
          actor_id: edgeContext?.edgeId ?? "edge_gateway",
          actor_role: "edge_gateway",
          payload: {
            outbox_id: outbox.id,
            lease_id: payload.lease_id,
            epoch: payload.epoch,
            receipt_id: payload.receipt.receiptId,
          },
          occurred_at: nowIso,
        });
        throw new HandrailError(
          "DIGEST_MISMATCH",
          "Late target receipt does not match proposal logical operation key or request digest"
        );
      }

      // 3. Check proposal state compatibility: converge identically if same receipt already applied;
      // reject and audit conflicts instead of silently overwriting terminal decisions.
      if (payload.outcome === "APPLIED") {
        if (proposal.status === "APPLIED") {
          const existingExecs = (await this.store.listExecutionRecords?.(tenantId, proposal.id)) ?? [];
          const matchingExec = existingExecs.find(
            (e) => e.receipt_id === payload.receipt!.receiptId && e.effect_digest === payload.receipt!.effectDigest
          );
          if (matchingExec) {
            const response = { proposal_id: proposal.id, status: "APPLIED" };
            await this.store.saveEdgeCompletionIdempotency?.({
              tenant_id: tenantId,
              outbox_id: outbox.id,
              lease_id: payload.lease_id,
              lease_epoch: payload.epoch,
              proposal_id: proposal.id,
              task_type: payload.task_type,
              completion_digest: completionDigest,
              response,
              accepted_at: nowIso,
            });
            return { ...response, idempotent_replay: true };
          }
          await this.store.appendAuditEvent?.({
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "edge.late_receipt_conflict",
            actor_id: edgeContext?.edgeId ?? "edge_gateway",
            actor_role: "edge_gateway",
            payload: {
              outbox_id: outbox.id,
              lease_id: payload.lease_id,
              receipt_id: payload.receipt.receiptId,
              current_status: proposal.status,
            },
            occurred_at: nowIso,
          });
          throw new HandrailError("STATE_CONFLICT", "Conflicting late receipt for already APPLIED proposal");
        }
        if (proposal.status !== "APPLYING") {
          await this.store.appendAuditEvent?.({
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "edge.late_receipt_conflict",
            actor_id: edgeContext?.edgeId ?? "edge_gateway",
            actor_role: "edge_gateway",
            payload: {
              outbox_id: outbox.id,
              lease_id: payload.lease_id,
              receipt_id: payload.receipt.receiptId,
              current_status: proposal.status,
            },
            occurred_at: nowIso,
          });
          throw new HandrailError(
            "STATE_CONFLICT",
            `Late APPLY receipt cannot overwrite proposal in '${proposal.status}' state; operator reconciliation required`
          );
        }
      } else {
        // payload.outcome === "UNDONE"
        if (proposal.status === "UNDONE") {
          const existingComps = (await this.store.listCompensationRecords?.(tenantId, proposal.id)) ?? [];
          const matchingComp = existingComps.find((c) => c.undo_digest === payload.receipt!.effectDigest);
          if (matchingComp) {
            const response = { proposal_id: proposal.id, status: "UNDONE" };
            await this.store.saveEdgeCompletionIdempotency?.({
              tenant_id: tenantId,
              outbox_id: outbox.id,
              lease_id: payload.lease_id,
              lease_epoch: payload.epoch,
              proposal_id: proposal.id,
              task_type: payload.task_type,
              completion_digest: completionDigest,
              response,
              accepted_at: nowIso,
            });
            return { ...response, idempotent_replay: true };
          }
          throw new HandrailError("STATE_CONFLICT", "Conflicting late undo receipt for already UNDONE proposal");
        }
        if (proposal.status !== "UNDO_PENDING") {
          throw new HandrailError(
            "STATE_CONFLICT",
            `Late UNDO receipt cannot overwrite proposal in '${proposal.status}' state; operator reconciliation required`
          );
        }
      }

      isLateReceiptRecovery = true;
    } else if (outbox.delivery_state !== "leased") {
      throw new HandrailError("STATE_CONFLICT", `Lease '${payload.lease_id}' is not actively leased`);
    } else {
      // Active lease fencing: reject missing or mismatched lease_token/epoch
      const tokenMismatch = Boolean(outbox.lease_token && payload.lease_token !== outbox.lease_token);
      if (payload.epoch < outbox.epoch || tokenMismatch) {
        throw new HandrailError("STATE_CONFLICT", "Stale lease epoch or token rejected by fencing check");
      }
    }

    const makeIdem = (response: Record<string, unknown>): EdgeCompletionIdempotencyRow => ({
      tenant_id: tenantId,
      outbox_id: outbox.id,
      lease_id: payload.lease_id,
      lease_epoch: payload.epoch,
      proposal_id: proposal.id,
      task_type: payload.task_type,
      completion_digest: completionDigest,
      response,
      accepted_at: nowIso,
    });

    const finalizeTransition = async (
      transitionInput: Parameters<ControlPlaneStore["transitionProposalAtomic"]>[0],
      response: { proposal_id: string; status?: string }
    ): Promise<{ proposal_id: string; status?: string; idempotent_replay?: boolean; late_receipt_accepted?: boolean }> => {
      try {
        const applied = await this.store.transitionProposalAtomic({
          ...transitionInput,
          completionIdempotency: makeIdem(response),
          ...(isLateReceiptRecovery ? { supersedePendingReconcile: true } : {}),
        });
        if (!applied) {
          const raced = await this.store.getEdgeCompletionIdempotency?.(tenantId, outbox.id, payload.epoch);
          if (raced) {
            if (raced.completion_digest === completionDigest) {
              return { ...(raced.response as { proposal_id: string; status?: string }), idempotent_replay: true };
            }
            throw new HandrailError(
              "IDEMPOTENCY_CONFLICT",
              `Conflicting concurrent completion for lease '${payload.lease_id}' epoch ${payload.epoch}`
            );
          }
          throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently during completion");
        }
      } catch (err) {
        if (err instanceof HandrailError) throw err;
        // Handle unique constraint race on edge_completion_idempotency
        const raced = await this.store.getEdgeCompletionIdempotency?.(tenantId, outbox.id, payload.epoch);
        if (raced) {
          if (raced.completion_digest === completionDigest) {
            return { ...(raced.response as { proposal_id: string; status?: string }), idempotent_replay: true };
          }
          throw new HandrailError(
            "IDEMPOTENCY_CONFLICT",
            `Conflicting concurrent completion for lease '${payload.lease_id}' epoch ${payload.epoch}`
          );
        }
        throw err;
      }
      return { ...response, ...(isLateReceiptRecovery ? { late_receipt_accepted: true } : {}) };
    };

    if (payload.task_type === "PREVIEW") {
      if (proposal.status !== "PROPOSED") {
        return { proposal_id: proposal.id, status: proposal.status };
      }

      if (payload.outcome === "PREVIEW_DENIED") {
        const isPolicyDeny = payload.error_code === "POLICY_DENY" || payload.error_code === "ACTION_NOT_ALLOWED";
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: isPolicyDeny ? "REJECTED" : "FAILED",
            ...(isPolicyDeny ? { terminalReason: "policy_denied" as const, decisionSource: "policy" as const } : {}),
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: "completed",
              verificationStatus: "verified",
              errorCode: payload.error_code ?? null,
              stage: "terminal",
              finishedAt: nowIso,
            },
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: isPolicyDeny ? "proposal.policy_denied" : "proposal.preview_failed",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: { error_code: payload.error_code ?? null, message: payload.message ?? "" },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: isPolicyDeny ? "REJECTED" : "FAILED" }
        );
      }

      if (payload.outcome === "FAILED") {
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "FAILED",
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: "failed",
              verificationStatus: "failed",
              errorCode: payload.error_code ?? "INTERNAL_ERROR",
              stage: "terminal",
              finishedAt: nowIso,
            },
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: "proposal.preview_failed",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: { error_code: payload.error_code ?? "INTERNAL_ERROR", message: payload.message ?? "" },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "FAILED" }
        );
      }

      // PREVIEW_OK -> evaluate policy rules deterministically
      const env = await this.store.getEnvironmentById(tenantId, proposal.environment_id);
      const policy = await this.store.getActivePolicyVersion(tenantId, proposal.environment_id);
      const registry = await this.buildActionRegistry(tenantId);
      const actionDef = registry.get(proposal.action_name, proposal.action_version);
      const writableUpdates: Record<string, unknown> = {};
      for (const col of Object.keys(actionDef.writable_columns)) {
        if (col in proposal.parameters) {
          writableUpdates[col] = proposal.parameters[col];
        }
      }
      const policyEval = evaluateProposalPolicy({
        actionDef,
        policy: policy ? policy.rules : null,
        policyDigest: proposal.policy_digest,
        environment: env?.name ?? "staging",
        trustedActor: { id: proposal.agent_id, role: "agent", active: true },
        killSwitchActive: Boolean(env?.kill_switch_state),
        rowCount: payload.row_count ?? 0,
        beforeRows: (payload.redacted_diff ?? []).map((d) => d.before),
        proposedUpdates: writableUpdates,
        now,
      });

      const snapshot = {
        id: randomUUID(),
        tenant_id: tenantId,
        proposal_id: proposal.id,
        row_count: payload.row_count ?? 0,
        pk_set_digest: payload.target_set_digest ?? "",
        redacted_diff: payload.redacted_diff ?? [],
        created_at: nowIso,
      };

      // Control Plane deterministic policy evaluation is authoritative:
      // Edge may only narrow (DENY / NO_OP / REQUIRE_APPROVAL), never escalate to ALLOW.
      const effectiveDecision: "ALLOW" | "REQUIRE_APPROVAL" | "DENY" | "NO_OP" =
        policyEval.decision === "DENY" || payload.policy_decision === "DENY"
          ? "DENY"
          : policyEval.decision === "NO_OP" || payload.policy_decision === "NO_OP"
          ? "NO_OP"
          : policyEval.decision === "REQUIRE_APPROVAL" || payload.policy_decision === "REQUIRE_APPROVAL"
          ? "REQUIRE_APPROVAL"
          : "ALLOW";
      const previewAttemptOk = {
        leaseId: payload.lease_id,
        status: "completed" as const,
        verificationStatus: "verified" as const,
        finishedAt: nowIso,
      };

      // Shadow proposals (or shadow-only environments) stay in PROPOSED with redacted snapshot recorded
      if (proposal.mode === "shadow" || !env?.write_enabled) {
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "PROPOSED",
            decisionSource: "policy",
            previewDigest: payload.preview_digest ?? null,
            targetSetDigest: payload.target_set_digest ?? null,
            updatedAt: nowIso,
            snapshot,
            completeLeaseId: payload.lease_id,
            attemptUpdate: previewAttemptOk,
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type:
                effectiveDecision === "NO_OP"
                  ? "proposal.shadow_no_op_recorded"
                  : "proposal.shadow_preview_recorded",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: {
                preview_digest: payload.preview_digest ?? null,
                policy_decision: effectiveDecision,
                no_op: effectiveDecision === "NO_OP",
                mode: "shadow",
              },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "PROPOSED" }
        );
      }

      if (effectiveDecision === "NO_OP") {
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "REJECTED",
            terminalReason: "no_op",
            decisionSource: "policy",
            previewDigest: payload.preview_digest ?? null,
            targetSetDigest: payload.target_set_digest ?? null,
            updatedAt: nowIso,
            snapshot,
            completeLeaseId: payload.lease_id,
            attemptUpdate: previewAttemptOk,
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: "proposal.no_op_recorded",
              actor_id: "system",
              actor_role: "system",
              payload: {
                reason: policyEval.reason,
                policy_decision: "NO_OP",
                terminal_reason: "no_op",
              },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "REJECTED" }
        );
      }

      if (effectiveDecision === "DENY") {
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "REJECTED",
            terminalReason: policyEval.terminalReason ?? "policy_denied",
            decisionSource: "policy",
            previewDigest: payload.preview_digest ?? null,
            targetSetDigest: payload.target_set_digest ?? null,
            updatedAt: nowIso,
            snapshot,
            completeLeaseId: payload.lease_id,
            attemptUpdate: previewAttemptOk,
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: "proposal.policy_denied",
              actor_id: "system",
              actor_role: "system",
              payload: { reason: policyEval.reason, rule_id: policyEval.ruleId },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "REJECTED" }
        );
      }

      if (effectiveDecision === "ALLOW") {
        const updatedProposal: ChangeProposalRow = {
          ...proposal,
          preview_digest: payload.preview_digest ?? null,
          target_set_digest: payload.target_set_digest ?? null,
        };
        const autoArtifact = this.signApprovalArtifact({
          proposal: updatedProposal,
          reviewerId: POLICY_AUTO_APPROVER_UUID,
          now,
          expiresAt: proposal.expires_at,
        });
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "APPROVED",
            decisionSource: "auto_non_production",
            previewDigest: payload.preview_digest ?? null,
            targetSetDigest: payload.target_set_digest ?? null,
            updatedAt: nowIso,
            snapshot,
            approval: {
              id: autoArtifact.artifact_id,
              tenant_id: tenantId,
              proposal_id: proposal.id,
              decision: "approved",
              reviewer_id: POLICY_AUTO_APPROVER_UUID,
              exact_preview_digest: payload.preview_digest ?? "",
              policy_version: proposal.policy_version,
              artifact_json: autoArtifact as unknown as Record<string, unknown>,
              reason: policyEval.reason,
              consumed_at: null,
              expires_at: proposal.expires_at,
              created_at: nowIso,
            },
            completeLeaseId: payload.lease_id,
            attemptUpdate: previewAttemptOk,
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: "proposal.auto_approved_non_prod",
              actor_id: "system",
              actor_role: "system",
              payload: { artifact_id: autoArtifact.artifact_id },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "APPROVED" }
        );
      }

      // REQUIRE_APPROVAL -> PENDING_REVIEW
      return finalizeTransition(
        {
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "PENDING_REVIEW",
          previewDigest: payload.preview_digest ?? null,
          targetSetDigest: payload.target_set_digest ?? null,
          updatedAt: nowIso,
          snapshot,
          completeLeaseId: payload.lease_id,
          attemptUpdate: previewAttemptOk,
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.pending_review",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: { preview_digest: payload.preview_digest ?? null, rule_id: policyEval.ruleId },
            occurred_at: nowIso,
          },
        },
        { proposal_id: proposal.id, status: "PENDING_REVIEW" }
      );
    }

    if (payload.task_type === "APPLY" || payload.task_type === "RECONCILE") {
      if (payload.task_type === "RECONCILE" && proposal.status === "UNDO_PENDING") {
        const nextStatus = payload.outcome === "UNDONE" && payload.receipt ? "UNDONE" : "FAILED";
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus,
            reconciliationRequired: false,
            operatorInterventionRequired: false,
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: nextStatus === "UNDONE" ? "completed" : "failed",
              verificationStatus: nextStatus === "UNDONE" ? "verified" : "failed",
              targetReceiptDigest: payload.receipt?.effectDigest ?? null,
              errorCode: nextStatus === "UNDONE" ? null : payload.error_code ?? "INTERNAL_ERROR",
              stage: "terminal",
              finishedAt: nowIso,
            },
            compensation: {
              id: randomUUID(),
              tenant_id: tenantId,
              proposal_id: proposal.id,
              status: nextStatus,
              changed_columns: [],
              undo_digest: payload.receipt?.effectDigest ?? null,
              blocked_reason: nextStatus === "FAILED" ? payload.message ?? "Reconciliation confirmed no undo receipt" : null,
              actor_id: EDGE_SYSTEM_ACTOR_UUID,
              created_at: nowIso,
            },
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: nextStatus === "UNDONE" ? "proposal.reconciled_undone" : "proposal.reconciled_undo_failed",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: {
                receipt_id: payload.receipt?.receiptId ?? null,
                late_receipt_recovery: isLateReceiptRecovery,
                message: payload.message ?? "",
              },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: nextStatus }
        );
      }
      if (proposal.status !== "APPLYING") {
        return { proposal_id: proposal.id, status: proposal.status };
      }
      if (payload.outcome === "APPLIED" && payload.receipt) {
        const undoExpiresAt = new Date(
          now.getTime() + (this.config.undoWindowSeconds ?? 86_400) * 1000
        ).toISOString();
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "APPLIED",
            reconciliationRequired: false,
            operatorInterventionRequired: false,
            undoExpiresAt,
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: "completed",
              verificationStatus: "verified",
              targetReceiptDigest: payload.receipt.effectDigest,
              stage: "terminal",
              finishedAt: nowIso,
            },
            execution: {
              id: randomUUID(),
              tenant_id: tenantId,
              proposal_id: proposal.id,
              lease_id: payload.lease_id,
              epoch: payload.epoch,
              status: "APPLIED",
              receipt_id: payload.receipt.receiptId,
              affected_row_count: payload.receipt.affectedCount,
              effect_digest: payload.receipt.effectDigest,
              error_code: null,
              created_at: nowIso,
            },
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type:
                payload.task_type === "RECONCILE" || isLateReceiptRecovery
                  ? "proposal.reconciled_applied"
                  : "proposal.applied",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: {
                receipt_id: payload.receipt.receiptId,
                effect_digest: payload.receipt.effectDigest,
                affected_count: payload.receipt.affectedCount,
                late_receipt_recovery: isLateReceiptRecovery,
              },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "APPLIED" }
        );
      } else if (payload.outcome === "STALE") {
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "STALE",
            reconciliationRequired: false,
            operatorInterventionRequired: false,
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: "failed",
              verificationStatus: "failed",
              errorCode: "STALE",
              stage: "terminal",
              finishedAt: nowIso,
            },
            execution: {
              id: randomUUID(),
              tenant_id: tenantId,
              proposal_id: proposal.id,
              lease_id: payload.lease_id,
              epoch: payload.epoch,
              status: "STALE",
              receipt_id: null,
              affected_row_count: 0,
              effect_digest: null,
              error_code: "STALE",
              created_at: nowIso,
            },
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: "proposal.stale",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: { message: payload.message ?? "Row or target set changed since preview" },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "STALE" }
        );
      } else if (payload.outcome === "RECONCILIATION_REQUIRED") {
        const nextAttempts = proposal.reconciliation_attempts + 1;
        const maxReconcileAttempts = 5;
        const exceededMax = nextAttempts > maxReconcileAttempts;
        const result = await finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "APPLYING",
            reconciliationRequired: true,
            reconciliationAttempts: exceededMax ? proposal.reconciliation_attempts : nextAttempts,
            operatorInterventionRequired: exceededMax,
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: "reconciliation_required",
              verificationStatus: "reconciliation_required",
              errorCode: payload.error_code ?? "INTERNAL_ERROR",
              stage: exceededMax ? "operator_required" : "reconciliation_required",
              finishedAt: nowIso,
            },
            ...(exceededMax
              ? {}
              : {
                  outboxTask: {
                    id: randomUUID(),
                    tenant_id: tenantId,
                    environment_id: proposal.environment_id,
                    proposal_id: proposal.id,
                    task_type: "RECONCILE" as const,
                    next_attempt_at: nowIso,
                    created_at: nowIso,
                  },
                }),
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: exceededMax
                ? "proposal.operator_intervention_required"
                : "proposal.reconciliation_required",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: {
                attempt: nextAttempts,
                max_reconciliation_attempts: maxReconcileAttempts,
                error_code: payload.error_code ?? "INTERNAL_ERROR",
                message: payload.message ?? "Ambiguous post-commit outcome requires target receipt reconciliation",
              },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "APPLYING" }
        );
        if (!exceededMax && !result.idempotent_replay) {
          this.emitOutboxWakeup(tenantId, proposal.environment_id);
        }
        return result;
      } else {
        return finalizeTransition(
          {
            tenantId,
            proposalId: proposal.id,
            expectedRevision: proposal.revision,
            nextStatus: "FAILED",
            reconciliationRequired: false,
            operatorInterventionRequired: false,
            updatedAt: nowIso,
            completeLeaseId: payload.lease_id,
            attemptUpdate: {
              leaseId: payload.lease_id,
              status: "failed",
              verificationStatus: "failed",
              errorCode: payload.error_code ?? "INTERNAL_ERROR",
              stage: "terminal",
              finishedAt: nowIso,
            },
            execution: {
              id: randomUUID(),
              tenant_id: tenantId,
              proposal_id: proposal.id,
              lease_id: payload.lease_id,
              epoch: payload.epoch,
              status: "FAILED",
              receipt_id: null,
              affected_row_count: 0,
              effect_digest: null,
              error_code: payload.error_code ?? "INTERNAL_ERROR",
              created_at: nowIso,
            },
            event: {
              id: randomUUID(),
              tenant_id: tenantId,
              aggregate_id: proposal.id,
              event_type: "proposal.failed",
              actor_id: "edge_gateway",
              actor_role: "edge_gateway",
              payload: { error_code: payload.error_code ?? "INTERNAL_ERROR", message: payload.message ?? "" },
              occurred_at: nowIso,
            },
          },
          { proposal_id: proposal.id, status: "FAILED" }
        );
      }
    }

    if (payload.task_type === "UNDO") {
      if (proposal.status !== "UNDO_PENDING") {
        return { proposal_id: proposal.id, status: proposal.status };
      }
      const nextStatus =
        payload.outcome === "UNDONE"
          ? "UNDONE"
          : payload.outcome === "UNDO_BLOCKED"
          ? "UNDO_BLOCKED"
          : "FAILED";

      return finalizeTransition(
        {
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus,
          reconciliationRequired: false,
          operatorInterventionRequired: false,
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: nextStatus === "UNDONE" ? "completed" : "failed",
            verificationStatus: nextStatus === "UNDONE" ? "verified" : "failed",
            targetReceiptDigest: payload.receipt?.effectDigest ?? null,
            errorCode: nextStatus === "UNDO_BLOCKED" ? "UNDO_BLOCKED" : payload.error_code ?? null,
            stage: "terminal",
            finishedAt: nowIso,
          },
          compensation: {
            id: randomUUID(),
            tenant_id: tenantId,
            proposal_id: proposal.id,
            status: nextStatus,
            changed_columns: [],
            undo_digest: payload.receipt?.effectDigest ?? null,
            blocked_reason: payload.outcome === "UNDO_BLOCKED" ? payload.message ?? "Later edit detected" : null,
            actor_id: EDGE_SYSTEM_ACTOR_UUID,
            created_at: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type:
              nextStatus === "UNDONE"
                ? isLateReceiptRecovery
                  ? "proposal.reconciled_undone"
                  : "proposal.undone"
                : nextStatus === "UNDO_BLOCKED"
                ? "proposal.undo_blocked"
                : "proposal.undo_failed",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: {
              message: payload.message ?? "",
              receipt_id: payload.receipt?.receiptId ?? null,
              late_receipt_recovery: isLateReceiptRecovery,
            },
            occurred_at: nowIso,
          },
        },
        { proposal_id: proposal.id, status: nextStatus }
      );
    }

    return { proposal_id: proposal.id };
  }

  async sweep(tenantId: string) {
    return this.store.sweepExpiredAndStale({
      tenantId,
      nowIso: this.now().toISOString(),
      reconcileRetryDelayMs: 5000,
    });
  }

  // ---------------------------------------------------------------------------
  // Identity Discovery, Organization Lifecycle, Invitations & Member/Role Admin
  // ---------------------------------------------------------------------------
  private async assertOrganizationActiveForOperations(tenantId: string, operationLabel: string): Promise<void> {
    if (!this.store.getOrganizationProfile) return;
    const profile = await this.store.getOrganizationProfile(tenantId);
    if (!profile) return;
    if (
      profile.lifecycle_status === "suspended" ||
      profile.lifecycle_status === "closing" ||
      profile.lifecycle_status === "closed"
    ) {
      throw new HandrailError(
        "STATE_CONFLICT",
        `Organization is '${profile.lifecycle_status}'; cannot ${operationLabel}`
      );
    }
  }

  private async assertTenantOrgMatch(human: AuthenticatedHuman, orgOrTenantId: string) {
    if (!this.store.getOrganizationProfile) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Organization storage is unavailable");
    }
    const profile = await this.store.getOrganizationProfile(human.tenantId);
    if (!profile || (orgOrTenantId !== profile.tenant_id && orgOrTenantId !== profile.organization_id)) {
      // Cross-tenant probing returns 404 NOT_FOUND with zero existence leak (Master Plan §16).
      throw new HandrailError("NOT_FOUND", "Organization not found");
    }
    return profile;
  }

  private assertOrgAdminWithFreshMfa(human: AuthenticatedHuman, actionLabel: string): void {
    this.assertHumanPermissionForAction(human, "org.manage_members", actionLabel, { requireFreshMfa: true });
  }

  private assertHumanPermissionForAction(
    human: AuthenticatedHuman,
    permission: HumanPermission,
    actionLabel: string,
    options: { requireFreshMfa?: boolean } = {}
  ): void {
    if (!hasAuthenticatedHumanPermission(human, permission)) {
      throw new HandrailError(
        "FORBIDDEN",
        `Insufficient permissions (${permission}) to ${actionLabel}`
      );
    }
    if (options.requireFreshMfa && !human.mfaVerified) {
      throw new HandrailError("FORBIDDEN", `Fresh MFA verification is required to ${actionLabel}`);
    }
  }

  async listIdentityOrganizations(identityId: string) {
    if (!this.store.listIdentityOrganizations) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Identity discovery storage is unavailable");
    }
    return this.store.listIdentityOrganizations(identityId, this.now().toISOString());
  }

  async recordOrganizationSwitch(human: AuthenticatedHuman, previousTenantId?: string): Promise<void> {
    if (!this.store.appendTenantAuditEvent) return;
    await this.store.appendTenantAuditEvent({
      id: randomUUID(),
      tenant_id: human.tenantId,
      aggregate_id: human.tenantId,
      event_type: "identity.organization_switched",
      actor_id: human.id,
      actor_role: human.role,
      payload: {
        previous_tenant_id: previousTenantId ?? null,
        active_tenant_id: human.tenantId,
        resolved_roles: human.roles ?? [human.role],
      },
      occurred_at: this.now().toISOString(),
    });
  }

  async getOrganization(human: AuthenticatedHuman, orgOrTenantId: string) {
    return this.assertTenantOrgMatch(human, orgOrTenantId);
  }

  async updateOrganization(human: AuthenticatedHuman, orgOrTenantId: string, rawBody: unknown) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "update organization settings");
    const parsed = UpdateOrganizationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid organization update");
    }
    if (!this.store.updateOrganizationProfile) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Organization storage is unavailable");
    }
    const updated = await this.store.updateOrganizationProfile({
      tenantId: human.tenantId,
      name: parsed.data.name,
      region: parsed.data.region,
      retentionDays: parsed.data.retention_days,
      idpIssuer: parsed.data.idp_issuer,
      legalHold: parsed.data.legal_hold,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    if (!updated) throw new HandrailError("NOT_FOUND", "Organization not found");
    return updated;
  }

  async transitionOrganizationLifecycle(human: AuthenticatedHuman, orgOrTenantId: string, rawBody: unknown) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "transition organization lifecycle");
    const parsed = TransitionOrganizationLifecycleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid lifecycle transition");
    }
    if (!this.store.transitionOrganizationLifecycleAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Organization lifecycle storage is unavailable");
    }
    return this.store.transitionOrganizationLifecycleAtomic({
      tenantId: human.tenantId,
      nextStatus: parsed.data.next_status,
      reason: parsed.data.reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
  }

  async createInvitation(human: AuthenticatedHuman, orgOrTenantId: string, rawBody: unknown) {
    const profile = await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "invite organization members");
    if (profile.lifecycle_status === "suspended" || profile.lifecycle_status === "closing" || profile.lifecycle_status === "closed") {
      throw new HandrailError("STATE_CONFLICT", `Cannot create invitations while organization is '${profile.lifecycle_status}'`);
    }
    const parsed = CreateInvitationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid invitation request");
    }
    const ownerOnlyInviteRoles: HumanRbacRole[] = ["org_owner", "security_admin", "policy_admin"];
    const restrictedInviteRole = parsed.data.roles.find((r) => ownerOnlyInviteRoles.includes(r));
    if (restrictedInviteRole && !hasAuthenticatedHumanPermission(human, "org.manage_ownership")) {
      throw new HandrailError(
        "FORBIDDEN",
        `Only an org_owner may invite members with the privileged '${restrictedInviteRole}' role`
      );
    }

    // Rate-limit invitation issuance per tenant to prevent abuse/enumeration (Master Plan §5)
    const rl = await this.store.consumeRateLimit({
      tenantId: human.tenantId,
      bucketKey: `invite:${human.tenantId}`,
      capacity: 20,
      refillPerSecond: 20 / 3600,
      cost: 1,
      nowMs: this.now().getTime(),
    });
    if (!rl.allowed) {
      throw new HandrailError("RATE_LIMITED", "Invitation rate limit exceeded", { retry_after_ms: rl.retryAfterMs });
    }

    if (!this.store.createInvitationAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Invitation storage is unavailable");
    }

    // 256-bit cryptographic random token; only SHA-256 digest is persisted.
    const rawToken = `hr_inv_${randomBytes(32).toString("hex")}`;
    const tokenHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
    const nowDate = this.now();
    const expiresAtIso = new Date(nowDate.getTime() + parsed.data.ttl_hours * 3600 * 1000).toISOString();

    const invitation = await this.store.createInvitationAtomic({
      id: randomUUID(),
      tenantId: human.tenantId,
      emailNormalized: parsed.data.email.trim().toLowerCase(),
      roles: parsed.data.roles,
      tokenHash,
      policyVersion: parsed.data.policy_version ?? null,
      invitedByUserId: human.id,
      actorRole: human.role,
      expiresAtIso,
      nowIso: nowDate.toISOString(),
    });

    // Generic response does not disclose whether the invited email already has an identity account.
    return {
      invitation,
      delivery_token: rawToken,
      notice: "Invitation issued. Deliver the one-time token over an encrypted channel; it cannot be retrieved again.",
    };
  }

  async listInvitations(human: AuthenticatedHuman, orgOrTenantId: string, cursor?: string, limit?: number) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertHumanPermissionForAction(human, "audit.export", "list organization invitations");
    if (!this.store.listInvitations) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Invitation storage is unavailable");
    }
    return this.store.listInvitations(human.tenantId, cursor, limit, this.now().toISOString());
  }

  async acceptInvitation(
    identity: { identityId: string; subject: string; verifiedEmail?: string | null },
    rawBody: unknown
  ) {
    const parsed = AcceptInvitationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid invitation token");
    }
    if (!this.store.acceptInvitationAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Invitation acceptance storage is unavailable");
    }
    const verifiedEmail =
      identity.verifiedEmail ??
      (this.store.getIdentityVerifiedEmail ? await this.store.getIdentityVerifiedEmail(identity.identityId) : null);
    if (!verifiedEmail) {
      throw new HandrailError("FORBIDDEN", "A verified identity email is required to accept an organization invitation");
    }
    const tokenHash = createHash("sha256").update(parsed.data.token.trim(), "utf8").digest("hex");
    return this.store.acceptInvitationAtomic({
      tokenHash,
      identityId: identity.identityId,
      identitySubject: identity.subject,
      verifiedEmailNormalized: verifiedEmail.trim().toLowerCase(),
      nowIso: this.now().toISOString(),
    });
  }

  async revokeInvitation(human: AuthenticatedHuman, orgOrTenantId: string, invitationId: string, rawBody: unknown) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "revoke organization invitations");
    const parsed = RevokeInvitationRequestSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid revoke request");
    }
    if (!this.store.revokeInvitationAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Invitation storage is unavailable");
    }
    const revoked = await this.store.revokeInvitationAtomic({
      tenantId: human.tenantId,
      invitationId,
      actorId: human.id,
      actorRole: human.role,
      reason: parsed.data.reason,
      nowIso: this.now().toISOString(),
    });
    if (!revoked) throw new HandrailError("NOT_FOUND", "Invitation not found");
    return { invitation: revoked };
  }

  async listMembers(human: AuthenticatedHuman, orgOrTenantId: string, cursor?: string, limit?: number) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    if (!this.store.listMembers) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Member storage is unavailable");
    }
    return this.store.listMembers(human.tenantId, cursor, limit, this.now().toISOString());
  }

  async updateMemberStatus(human: AuthenticatedHuman, orgOrTenantId: string, memberId: string, rawBody: unknown) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "update member status");
    const parsed = UpdateMemberStatusRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid member status update");
    }
    if (!this.store.updateMemberStatusAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Member storage is unavailable");
    }
    const ownerOnlyRoles: HumanRbacRole[] = ["org_owner", "security_admin", "policy_admin"];
    if (this.store.getMemberById) {
      const target = await this.store.getMemberById(human.tenantId, memberId, this.now().toISOString());
      if (!target) throw new HandrailError("NOT_FOUND", "Organization member not found");
      const protectedRole = target.roles.find((r) => ownerOnlyRoles.includes(r));
      if (protectedRole && !hasAuthenticatedHumanPermission(human, "org.manage_ownership")) {
        throw new HandrailError(
          "FORBIDDEN",
          `Only an org_owner can suspend, revoke, or reactivate a member holding '${protectedRole}'`
        );
      }
    }
    const nowIso = this.now().toISOString();
    const member = await this.store.updateMemberStatusAtomic({
      tenantId: human.tenantId,
      memberId,
      status: parsed.data.status,
      reason: parsed.data.reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });
    if (parsed.data.status !== "active") {
      await this.stampUserSessionRevocationWatermark(
        human.tenantId,
        member.user_id,
        `member_${parsed.data.status}`,
        nowIso
      );
    }
    return { member };
  }

  async listMemberRoles(human: AuthenticatedHuman, orgOrTenantId: string, memberId: string) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    if (!this.store.getMemberById || !this.store.listMemberRoles) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Role storage is unavailable");
    }
    const member = await this.store.getMemberById(human.tenantId, memberId, this.now().toISOString());
    if (!member) throw new HandrailError("NOT_FOUND", "Organization member not found");
    const bindings = await this.store.listMemberRoles(human.tenantId, member.user_id);
    return { member, bindings };
  }

  async setMemberRoles(human: AuthenticatedHuman, orgOrTenantId: string, memberId: string, rawBody: unknown) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "manage member roles");
    const parsed = SetMemberRolesRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid role assignment");
    }
    if (!this.store.getMemberById || !this.store.replaceMemberRolesAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Role storage is unavailable");
    }
    const nowIso = this.now().toISOString();
    const target = await this.store.getMemberById(human.tenantId, memberId, nowIso);
    if (!target) throw new HandrailError("NOT_FOUND", "Organization member not found");

    // Block self-privilege escalation: no administrator may unilaterally grant themselves new roles.
    const selfAddedRole =
      target.user_id === human.id ? parsed.data.roles.find((r) => !target.roles.includes(r)) : undefined;
    if (selfAddedRole) {
      throw new HandrailError(
        "FORBIDDEN",
        `Self-privilege escalation is forbidden; another authorized administrator must grant '${selfAddedRole}'`
      );
    }

    // Separation-of-duties boundary: only org_owner can grant or remove org_owner, security_admin, or policy_admin.
    const ownerOnlyRoles: HumanRbacRole[] = ["org_owner", "security_admin", "policy_admin"];
    const restrictedRole =
      parsed.data.roles.find((r) => ownerOnlyRoles.includes(r)) ??
      target.roles.find((r) => ownerOnlyRoles.includes(r));
    if (restrictedRole && !hasAuthenticatedHumanPermission(human, "org.manage_ownership")) {
      throw new HandrailError(
        "FORBIDDEN",
        `Only an org_owner can grant or remove the privileged '${restrictedRole}' role`
      );
    }

    const res = await this.store.replaceMemberRolesAtomic({
      tenantId: human.tenantId,
      userId: target.user_id,
      roles: parsed.data.roles,
      reason: parsed.data.reason,
      expiresAt: parsed.data.expires_at ?? null,
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });
    const removedAnyRole = target.roles.some((r) => !parsed.data.roles.includes(r));
    if (removedAnyRole) {
      await this.stampUserSessionRevocationWatermark(human.tenantId, target.user_id, "member_roles_reduced", nowIso);
    }
    return res;
  }

  async revokeMemberRole(
    human: AuthenticatedHuman,
    orgOrTenantId: string,
    memberId: string,
    rawRoleKey: string,
    rawBody: unknown
  ) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertOrgAdminWithFreshMfa(human, "revoke member roles");
    const parsedRole = HumanRbacRole.safeParse(rawRoleKey);
    if (!parsedRole.success) {
      throw new HandrailError("INVALID_REQUEST", `Role '${rawRoleKey}' is not a valid human role`);
    }
    const ownerOnlyRoles: HumanRbacRole[] = ["org_owner", "security_admin", "policy_admin"];
    if (ownerOnlyRoles.includes(parsedRole.data) && !hasAuthenticatedHumanPermission(human, "org.manage_ownership")) {
      throw new HandrailError(
        "FORBIDDEN",
        `Only an org_owner can revoke the privileged '${parsedRole.data}' role`
      );
    }
    const parsedBody = RevokeMemberRoleRequestSchema.safeParse(rawBody ?? {});
    if (!parsedBody.success) {
      throw new HandrailError("INVALID_REQUEST", parsedBody.error.issues[0]?.message ?? "Invalid revoke body");
    }
    if (!this.store.getMemberById || !this.store.revokeMemberRoleAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Role storage is unavailable");
    }
    const nowIso = this.now().toISOString();
    const target = await this.store.getMemberById(human.tenantId, memberId, nowIso);
    if (!target) throw new HandrailError("NOT_FOUND", "Organization member not found");

    const res = await this.store.revokeMemberRoleAtomic({
      tenantId: human.tenantId,
      userId: target.user_id,
      roleKey: parsedRole.data,
      reason: parsedBody.data.reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });
    if (res.revoked) {
      await this.stampUserSessionRevocationWatermark(
        human.tenantId,
        target.user_id,
        `role_revoked:${parsedRole.data}`,
        nowIso
      );
    }
    return res;
  }

  async listOrganizationAudit(human: AuthenticatedHuman, orgOrTenantId: string, cursor?: number, limit?: number) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertHumanPermissionForAction(human, "audit.export", "view organization audit trail");
    if (!this.store.listOrganizationAuditPage) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Audit storage is unavailable");
    }
    return this.store.listOrganizationAuditPage(human.tenantId, cursor, limit);
  }

  private assertSafeOidcEndpointUrl(rawUrl: string, label: string, allowHttpForTests: boolean): string {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new HandrailError("INVALID_REQUEST", `Invalid OIDC ${label} URL`);
    }
    const isProd = process.env.NODE_ENV === "production";
    const allowHttp = !isProd && allowHttpForTests;
    if ((parsed.protocol !== "https:" && !allowHttp) || parsed.username || parsed.password || parsed.hash) {
      throw new HandrailError("INVALID_REQUEST", `OIDC ${label} must be a clean HTTPS URL without credentials`);
    }
    if (label === "issuer" && parsed.search) {
      throw new HandrailError("INVALID_REQUEST", "OIDC issuer URL must not contain query parameters");
    }
    if (!allowHttp && isBlockedSsrfHost(parsed.hostname)) {
      throw new HandrailError("FORBIDDEN", `OIDC ${label} host is blocked by SSRF policy`);
    }
    return rawUrl.trim();
  }

  private formatOrgOidcProviderPublic(row: OrgOidcProviderRow) {
    return {
      id: row.id,
      tenant_id: row.tenant_id,
      org_slug: row.org_slug,
      issuer: row.issuer,
      client_id: row.client_id,
      client_secret_configured: Boolean(row.client_secret_enc),
      authorization_endpoint: row.authorization_endpoint,
      token_endpoint: row.token_endpoint,
      jwks_uri: row.jwks_uri,
      scopes: row.scopes,
      role_claim: row.role_claim,
      allowed_mfa_acr_values: row.allowed_mfa_acr_values,
      verified_email_domains: row.verified_email_domains,
      enabled: row.enabled,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  async getOrgOidcProvider(human: AuthenticatedHuman, orgOrTenantId: string) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertHumanPermissionForAction(human, "org.read", "inspect organization OIDC provider");
    if (!this.store.getOrgOidcProvider) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Per-organization OIDC provider storage is unavailable");
    }
    const row = await this.store.getOrgOidcProvider(human.tenantId);
    return { provider: row ? this.formatOrgOidcProviderPublic(row) : null };
  }

  async upsertOrgOidcProvider(
    human: AuthenticatedHuman,
    orgOrTenantId: string,
    rawBody: unknown,
    options: { encryptionKey?: string; allowHttpForTests?: boolean } = {}
  ) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertHumanPermissionForAction(human, "org.manage_ownership", "configure organization OIDC identity provider", {
      requireFreshMfa: true,
    });
    await this.assertOrganizationActiveForOperations(human.tenantId, "configure organization OIDC identity provider");
    const parsed = UpsertOrgOidcProviderRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid OIDC provider configuration");
    }
    if (!this.store.upsertOrgOidcProviderAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Per-organization OIDC provider storage is unavailable");
    }
    const allowHttp = Boolean(options.allowHttpForTests);
    const d = parsed.data;
    const issuer = this.assertSafeOidcEndpointUrl(d.issuer, "issuer", allowHttp);
    const authorizationEndpoint = d.authorization_endpoint
      ? this.assertSafeOidcEndpointUrl(d.authorization_endpoint, "authorization_endpoint", allowHttp)
      : null;
    const tokenEndpoint = d.token_endpoint
      ? this.assertSafeOidcEndpointUrl(d.token_endpoint, "token_endpoint", allowHttp)
      : null;
    const jwksUri = d.jwks_uri
      ? this.assertSafeOidcEndpointUrl(d.jwks_uri, "jwks_uri", allowHttp)
      : null;

    const clientSecretEnc =
      typeof d.client_secret === "string" && d.client_secret.length > 0
        ? encryptSecretEnvelope(d.client_secret, options.encryptionKey)
        : null;

    const saved = await this.store.upsertOrgOidcProviderAtomic({
      provider: {
        tenant_id: human.tenantId,
        org_slug: d.org_slug,
        issuer,
        client_id: d.client_id,
        client_secret_enc: clientSecretEnc,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        jwks_uri: jwksUri,
        scopes: d.scopes,
        role_claim: d.role_claim,
        allowed_mfa_acr_values: d.allowed_mfa_acr_values,
        verified_email_domains: [...new Set(d.verified_email_domains)],
        enabled: d.enabled,
        created_by_user_id: human.id,
        updated_by_user_id: human.id,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    return { provider: this.formatOrgOidcProviderPublic(saved) };
  }

  async deleteOrgOidcProvider(human: AuthenticatedHuman, orgOrTenantId: string) {
    await this.assertTenantOrgMatch(human, orgOrTenantId);
    this.assertHumanPermissionForAction(human, "org.manage_ownership", "remove organization OIDC identity provider", {
      requireFreshMfa: true,
    });
    if (!this.store.deleteOrgOidcProviderAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Per-organization OIDC provider storage is unavailable");
    }
    const removed = await this.store.deleteOrgOidcProviderAtomic({
      tenantId: human.tenantId,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    if (!removed) {
      throw new HandrailError("NOT_FOUND", "Organization OIDC provider not configured");
    }
    return { removed: true };
  }

  // ---------------------------------------------------------------------------
  // Hosted Organization Provisioning, Environments, Edges, Agents & Policy Sim
  // ---------------------------------------------------------------------------
  async provisionOrganization(
    creator: {
      identityId?: string | null;
      subject: string;
      mfaVerified: boolean;
    },
    rawBody: unknown
  ) {
    const parsed = CreateOrganizationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid organization payload");
    }
    if (!this.store.provisionOrganizationAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Organization provisioning storage is unavailable");
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const organizationId = randomUUID();
    const tenantId = randomUUID();
    const creatorUserId = randomUUID();
    const envId = randomUUID();

    const registry = new ActionRegistry();
    const parsedAction = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    const allowedEnvs = Array.from(new Set([...parsedAction.limits.allowed_environments, "pilot-shadow"]));
    const defaultActionDef = {
      ...parsedAction,
      limits: {
        ...parsedAction.limits,
        allowed_environments: allowedEnvs,
      },
    };

    const validUntil = new Date(now.getTime() + 90 * 86_400_000).toISOString();
    const defaultRules: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: `pol-${tenantId.slice(0, 8)}-pilot-shadow`,
      version: 1,
      environment: "pilot-shadow",
      valid_until: validUntil,
      default_decision: "deny",
      rules: [
        {
          action: defaultActionDef.action,
          allowed_environments: ["pilot-shadow"],
          max_rows_override: 1,
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
        },
      ],
    };
    const policyId = randomUUID();
    const policyDigest = sha256Hex(defaultRules);
    const unsignedPolicy = {
      id: policyId,
      tenant_id: tenantId,
      environment_id: envId,
      version: 1,
      digest: policyDigest,
      rules: defaultRules,
      kid: this.signingKid,
      valid_until: validUntil,
      published_by: creatorUserId,
      published_at: nowIso,
    };

    const defaultPolicy: PolicyVersionRow = {
      ...unsignedPolicy,
      signature: signEnvelope(unsignedPolicy, this.signingPrivateKeyPem),
    };

    return this.store.provisionOrganizationAtomic({
      organizationId,
      tenantId,
      name: parsed.data.name,
      region: parsed.data.region,
      retentionDays: parsed.data.retention_days,
      idpIssuer: parsed.data.idp_issuer ?? null,
      creatorIdentityId: creator.identityId ?? null,
      creatorSubject: creator.subject,
      creatorUserId,
      creatorMfaVerified: creator.mfaVerified,
      defaultEnv: {
        id: envId,
        tenant_id: tenantId,
        name: "pilot-shadow",
        write_enabled: false,
        kill_switch_state: false,
        kill_switch_reason: null,
        updated_at: nowIso,
      },
      defaultAction: {
        id: randomUUID(),
        tenant_id: tenantId,
        action_name: defaultActionDef.action,
        version: defaultActionDef.version,
        definition: defaultActionDef,
        max_rows: defaultActionDef.limits.max_rows,
        enabled: true,
        created_at: nowIso,
      },
      defaultPolicy,
      nowIso,
    });
  }

  async listEnvironmentsWithEdges(tenantId: string) {
    const envRows = this.store.listEnvironments
      ? await this.store.listEnvironments(tenantId)
      : (
          await Promise.all(
            ["pilot-shadow", "staging", "production", "demo"].map((name) =>
              this.store.getEnvironmentByName(tenantId, name)
            )
          )
        ).filter((e): e is NonNullable<typeof e> => e !== null);

    const edges = this.store.listEdgeGateways ? await this.store.listEdgeGateways(tenantId) : [];

    const environments = await Promise.all(
      envRows.map(async (env) => {
        const policy = await this.store.getActivePolicyVersion(tenantId, env.id);
        const connectedEdges = edges.filter((e) => e.environment_id === env.id);
        return {
          id: env.id,
          name: env.name,
          mode: env.write_enabled ? ("write_enabled" as const) : ("shadow_only" as const),
          write_enabled: env.write_enabled,
          kill_switch_state: env.kill_switch_state,
          kill_switch_reason: env.kill_switch_reason,
          active_policy_version: policy?.version ?? null,
          active_policy_digest: policy?.digest ?? null,
          active_policy_rules: policy?.rules ?? null,
          edges: connectedEdges,
          updated_at: env.updated_at,
        };
      })
    );

    return { environments, edges };
  }

  async createEnvironment(
    human: AuthenticatedHuman,
    rawBody: unknown,
    options: { allowWriteEnabled: boolean }
  ) {
    this.assertOrgAdminWithFreshMfa(human, "create environments");
    await this.assertOrganizationActiveForOperations(human.tenantId, "create environments");
    const parsed = CreateEnvironmentRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid environment request");
    }
    if (parsed.data.write_enabled && !options.allowWriteEnabled) {
      throw new HandrailError(
        "FORBIDDEN",
        "Write-enabled environments cannot be provisioned while Gate G7 is disabled; create a shadow-only environment"
      );
    }
    if (!this.store.createEnvironmentAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Environment creation storage is unavailable");
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const envId = randomUUID();
    const envName = parsed.data.name;

    // Ensure default canonical action allows this environment
    const existingAction = await this.store.getActionDefinition(human.tenantId, "customer.set_support_tier", 1);
    if (existingAction && !existingAction.definition.limits.allowed_environments.includes(envName)) {
      await this.store.upsertActionDefinition({
        ...existingAction,
        definition: {
          ...existingAction.definition,
          limits: {
            ...existingAction.definition.limits,
            allowed_environments: [...existingAction.definition.limits.allowed_environments, envName],
          },
        },
      });
    }

    const validUntil = new Date(now.getTime() + 90 * 86_400_000).toISOString();
    const rules: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: `pol-${human.tenantId.slice(0, 8)}-${envName}`,
      version: 1,
      environment: envName,
      valid_until: validUntil,
      default_decision: "deny",
      rules: [
        {
          action: "customer.set_support_tier",
          allowed_environments: [envName],
          max_rows_override: 1,
          decision: "require_approval",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
        },
      ],
    };
    const policyId = randomUUID();
    const policyDigest = sha256Hex(rules);
    const unsignedPolicy = {
      id: policyId,
      tenant_id: human.tenantId,
      environment_id: envId,
      version: 1,
      digest: policyDigest,
      rules,
      kid: this.signingKid,
      valid_until: validUntil,
      published_by: human.id,
      published_at: nowIso,
    };

    const environment = await this.store.createEnvironmentAtomic({
      environment: {
        id: envId,
        tenant_id: human.tenantId,
        name: envName,
        write_enabled: Boolean(parsed.data.write_enabled && options.allowWriteEnabled),
        kill_switch_state: false,
        kill_switch_reason: null,
        updated_at: nowIso,
      },
      initialPolicy: {
        ...unsignedPolicy,
        signature: signEnvelope(unsignedPolicy, this.signingPrivateKeyPem),
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });

    return { environment, initial_policy_version: 1 };
  }

  async registerAgent(human: AuthenticatedHuman, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "agents.manage", "register agent identities", { requireFreshMfa: true });
    await this.assertOrganizationActiveForOperations(human.tenantId, "register agent identities");
    const parsed = RegisterAgentRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid agent registration");
    }
    const env = await this.store.getEnvironmentById(human.tenantId, parsed.data.environment_id);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Target environment not found in this organization");
    }
    if (!this.store.registerAgentClientAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Agent registration storage is unavailable");
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + parsed.data.ttl_days * 86_400_000).toISOString();
    const generated = generateAgentToken();

    // Shadow-only environments never receive 'apply' scope by default if not write-enabled.
    const effectiveScopes = env.write_enabled
      ? parsed.data.scopes
      : parsed.data.scopes.filter((s) => s !== "apply");
    const scopes = effectiveScopes.length > 0 ? effectiveScopes : ["propose", "read"];

    const agent = await this.store.registerAgentClientAtomic({
      agent: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        environment_id: env.id,
        client_id: parsed.data.client_id,
        key_id: generated.keyId,
        token_hash: generated.tokenHash,
        audience: this.config.expectedAudience ?? "handrail-api",
        scopes,
        expires_at: expiresAt,
        revoked_at: null,
        created_by_user_id: human.id,
        created_at: nowIso,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });

    return {
      agent: {
        id: agent.id,
        client_id: agent.client_id,
        key_id: agent.key_id,
        environment_id: agent.environment_id,
        environment_name: env.name,
        scopes: agent.scopes,
        expires_at: agent.expires_at,
        revoked_at: agent.revoked_at,
      },
      token: generated.token,
      notice: "Copy this bearer token now. Handrail stores only a SHA-256 hash and will not show it again.",
    };
  }

  async listPolicyVersions(human: AuthenticatedHuman, environmentId: string) {
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Environment not found");
    }
    const rows = await this.store.listPolicyVersions(human.tenantId, env.id);
    return {
      environment_id: env.id,
      environment_name: env.name,
      write_enabled: env.write_enabled,
      active_version: rows[0]?.version ?? null,
      versions: rows.map((r) => ({
        id: r.id,
        environment_id: r.environment_id,
        version: r.version,
        digest: r.digest,
        kid: r.kid,
        valid_until: r.valid_until,
        published_by: r.published_by,
        published_at: r.published_at,
        rules: r.rules,
      })),
    };
  }

  async simulatePolicy(human: AuthenticatedHuman, environmentId: string, rawBody: unknown) {
    const parsed = SimulatePolicyRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid simulation input");
    }
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Environment not found");
    }

    const actionRow = await this.store.getActionDefinition(
      human.tenantId,
      parsed.data.action_name,
      parsed.data.action_version
    );
    if (!actionRow) {
      return {
        simulated: true,
        environment: env.name,
        environment_mode: env.write_enabled ? "write_enabled" : "shadow_only",
        effective_mode: env.write_enabled ? parsed.data.mode : "shadow",
        decision: "DENY" as const,
        rule_id: "action_not_registered",
        reason: `Action '${parsed.data.action_name}@${parsed.data.action_version}' is not registered in this organization`,
        redacted_diff: [],
      };
    }

    let ruleset: PolicyRuleSetV2 | null;
    let policyDigest: string | null;
    if (parsed.data.draft_rules) {
      const checked = PolicyRuleSetV2Schema.safeParse(parsed.data.draft_rules);
      if (!checked.success) {
        throw new HandrailError("INVALID_REQUEST", checked.error.issues[0]?.message ?? "Draft policy ruleset is invalid");
      }
      ruleset = checked.data;
      policyDigest = sha256Hex(checked.data);
    } else {
      const active = await this.store.getActivePolicyVersion(human.tenantId, env.id);
      ruleset = active?.rules ?? null;
      policyDigest = active?.digest ?? null;
    }

    if (!env.write_enabled && parsed.data.mode === "live") {
      return {
        simulated: true,
        environment: env.name,
        environment_mode: "shadow_only",
        effective_mode: "shadow",
        decision: "DENY" as const,
        rule_id: "shadow_only_lock",
        reason: `Environment '${env.name}' is locked to shadow-only mode; live execution requests are rejected server-side`,
        policy_version: ruleset?.version ?? null,
        policy_digest: policyDigest,
        redacted_diff: [],
      };
    }

    const beforeRows = parsed.data.row_count > 0 ? [parsed.data.before_row] : [];
    const outcome = evaluateProposalPolicy({
      actionDef: actionRow.definition,
      policy: ruleset,
      policyDigest,
      environment: env.name,
      trustedActor: { id: human.id, role: human.role, active: true },
      killSwitchActive: env.kill_switch_state,
      rowCount: parsed.data.row_count,
      beforeRows,
      proposedUpdates: parsed.data.proposed_updates,
      now: this.now(),
    });

    const redactedDiff =
      beforeRows.length > 0
        ? redactDiffRows(beforeRows, parsed.data.proposed_updates, actionRow.definition.sensitivity)
        : [];

    return {
      simulated: true,
      environment: env.name,
      environment_mode: env.write_enabled ? "write_enabled" : "shadow_only",
      effective_mode: env.write_enabled ? parsed.data.mode : "shadow",
      decision: outcome.decision,
      rule_id: outcome.ruleId,
      reason: outcome.reason,
      error_code: outcome.errorCode ?? null,
      approver_role: outcome.approverRole ?? null,
      approval_ttl_seconds: outcome.approvalTtlSeconds ?? null,
      policy_version: outcome.policyVersion ?? null,
      policy_digest: outcome.policyDigest ?? null,
      redacted_diff: redactedDiff,
    };
  }

  async enrollEdge(human: AuthenticatedHuman, environmentId: string, rawBody: unknown) {
    this.assertOrgAdminWithFreshMfa(human, "enroll Edge Gateways");
    await this.assertOrganizationActiveForOperations(human.tenantId, "enroll Edge Gateways");
    const parsed = EnrollEdgeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid Edge enrollment payload");
    }
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Environment not found in this organization");
    }
    if (!this.store.enrollEdgeCredentialAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Edge enrollment storage is unavailable");
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + parsed.data.ttl_days * 86_400_000).toISOString();
    const generated = generateEdgeToken();
    const edgeId = randomUUID();
    // Shadow-only environments ALWAYS enforce shadow_only=true on enrolled Edge credentials.
    const effectiveShadowOnly = !env.write_enabled ? true : parsed.data.shadow_only;

    const cred = await this.store.enrollEdgeCredentialAtomic({
      credential: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        environment_id: env.id,
        edge_id: edgeId,
        edge_name: parsed.data.edge_name,
        key_id: generated.keyId,
        token_hash: generated.tokenHash,
        shadow_only: effectiveShadowOnly,
        expires_at: expiresAt,
        revoked_at: null,
        created_by_user_id: human.id,
        created_at: nowIso,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });

    return {
      edge: {
        id: cred.id,
        edge_id: cred.edge_id,
        edge_name: cred.edge_name,
        key_id: cred.key_id,
        environment_id: cred.environment_id,
        environment_name: env.name,
        shadow_only: cred.shadow_only,
        expires_at: cred.expires_at,
        revoked_at: cred.revoked_at,
        created_at: cred.created_at,
      },
      token: generated.token,
      enrollment_env: {
        HANDRAIL_TENANT_ID: human.tenantId,
        HANDRAIL_ENVIRONMENT_ID: env.id,
        HANDRAIL_ENVIRONMENT_NAME: env.name,
        HANDRAIL_EDGE_ID: cred.edge_id,
        HANDRAIL_EDGE_SHADOW_ONLY: String(cred.shadow_only),
      },
      notice: "Store this Edge bearer token in your Edge secret file now. Handrail stores only its SHA-256 hash.",
    };
  }

  async authenticateEdgeToken(rawToken: string): Promise<{
    edgeId: string;
    tenantId: string;
    environmentId: string;
    shadowOnly: boolean;
  } | null> {
    const parsed = parseEdgeToken(rawToken);
    if (!parsed || !this.store.findEdgeCredentialByKeyId) return null;
    const cred = await this.store.findEdgeCredentialByKeyId(parsed.keyId);
    if (!cred) return null;
    if (!verifyTokenHash(parsed.token, cred.token_hash)) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid Edge credential");
    }
    if (cred.revoked_at) {
      throw new HandrailError("UNAUTHENTICATED", "Edge credential has been revoked");
    }
    if (this.now() >= new Date(cred.expires_at)) {
      throw new HandrailError("UNAUTHENTICATED", "Edge credential has expired");
    }
    return {
      edgeId: cred.edge_id,
      tenantId: cred.tenant_id,
      environmentId: cred.environment_id,
      shadowOnly: cred.shadow_only,
    };
  }

  async listEdges(human: AuthenticatedHuman) {
    const [gateways, credentials] = await Promise.all([
      this.store.listEdgeGateways ? this.store.listEdgeGateways(human.tenantId) : Promise.resolve([]),
      this.store.listEdgeCredentials ? this.store.listEdgeCredentials(human.tenantId) : Promise.resolve([]),
    ]);
    return {
      gateways,
      credentials: credentials.map((c) => ({
        id: c.id,
        edge_id: c.edge_id,
        edge_name: c.edge_name,
        key_id: c.key_id,
        environment_id: c.environment_id,
        shadow_only: c.shadow_only,
        expires_at: c.expires_at,
        revoked_at: c.revoked_at,
        created_at: c.created_at,
      })),
    };
  }

  async revokeEdge(human: AuthenticatedHuman, credentialId: string, rawBody: unknown) {
    this.assertOrgAdminWithFreshMfa(human, "revoke Edge Gateways");
    const parsed = RevokeEdgeRequestSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid revoke reason");
    }
    if (!this.store.revokeEdgeCredentialAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Edge credential revocation storage is unavailable");
    }
    const revoked = await this.store.revokeEdgeCredentialAtomic({
      tenantId: human.tenantId,
      credentialId,
      actorId: human.id,
      actorRole: human.role,
      reason: parsed.data.reason,
      nowIso: this.now().toISOString(),
    });
    if (!revoked) throw new HandrailError("NOT_FOUND", "Enrolled Edge credential not found");
    return {
      revoked: true,
      edge_id: revoked.edge_id,
      credential_id: revoked.id,
      revoked_at: revoked.revoked_at,
    };
  }

  async getConsoleOverview(
    human: AuthenticatedHuman,
    query: { range?: string; from?: string; to?: string; environmentId?: string }
  ) {
    return computeConsoleOverview({
      store: this.store,
      tenantId: human.tenantId,
      nowMs: this.now().getTime(),
      ...query,
    });
  }

  async getConsoleAttention(
    human: AuthenticatedHuman,
    query: { environmentId?: string }
  ) {
    return computeConsoleAttention({
      store: this.store,
      tenantId: human.tenantId,
      nowMs: this.now().getTime(),
      ...query,
    });
  }

  async getConsoleRecoverySummary(
    human: AuthenticatedHuman,
    query: { environmentId?: string; g7CustomerWritesEnabled?: boolean }
  ) {
    return computeConsoleRecoverySummary({
      store: this.store,
      tenantId: human.tenantId,
      nowMs: this.now().getTime(),
      ...query,
    });
  }

  async getProposalRecoveryDetail(human: AuthenticatedHuman, proposalId: string) {
    return computeProposalRecoveryDetail({
      store: this.store,
      tenantId: human.tenantId,
      proposalId,
      nowMs: this.now().getTime(),
    });
  }

  async listActivity(
    human: AuthenticatedHuman,
    query: {
      environmentId?: string;
      from?: string;
      to?: string;
      eventType?: string;
      q?: string;
      cursor?: number;
      limit?: number;
    }
  ) {
    return computeConsoleActivity({
      store: this.store,
      tenantId: human.tenantId,
      nowMs: this.now().getTime(),
      ...query,
    });
  }

  // ---------------------------------------------------------------------------
  // Integration Manifest & Connector Health Registry (Slice 4)
  // ---------------------------------------------------------------------------
  private async getEnvNameMap(tenantId: string): Promise<Map<string, string>> {
    const envs = this.store.listEnvironments ? await this.store.listEnvironments(tenantId) : [];
    return new Map(envs.map((e) => [e.id, e.name]));
  }

  async listIntegrations(human: AuthenticatedHuman, options: { environmentId?: string } = {}) {
    const envMap = await this.getEnvNameMap(human.tenantId);
    if (options.environmentId && !envMap.has(options.environmentId)) {
      const env = await this.store.getEnvironmentById(human.tenantId, options.environmentId);
      if (!env) {
        throw new HandrailError("NOT_FOUND", "Environment not found in this organization");
      }
      envMap.set(env.id, env.name);
    }
    const rows = this.store.listIntegrations
      ? await this.store.listIntegrations(human.tenantId, options.environmentId)
      : [];
    return {
      integrations: rows.map((r) => formatIntegrationRecord(r, envMap)),
      catalog: INTEGRATION_MANIFEST_CATALOG,
      shadow_only_beta: true,
      target_writes_authorized: false,
    };
  }

  async getIntegration(human: AuthenticatedHuman, integrationId: string) {
    if (!this.store.getIntegrationById) {
      throw new HandrailError("NOT_FOUND", "Integration not found");
    }
    const row = await this.store.getIntegrationById(human.tenantId, integrationId);
    if (!row) {
      throw new HandrailError("NOT_FOUND", "Integration not found");
    }
    const envMap = await this.getEnvNameMap(human.tenantId);
    return {
      integration: formatIntegrationRecord(row, envMap),
      manifest: getIntegrationManifest(row.connector_id),
    };
  }

  async createIntegration(human: AuthenticatedHuman, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "integrations.manage", "register integrations", { requireFreshMfa: true });
    await this.assertOrganizationActiveForOperations(human.tenantId, "register integrations");
    const parsed = CreateIntegrationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid integration payload");
    }
    assertNonSecretIntegrationField("display_name", parsed.data.display_name);
    assertNonSecretIntegrationField("secret_ref", parsed.data.secret_ref);

    const env = await this.store.getEnvironmentById(human.tenantId, parsed.data.environment_id);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Target environment not found in this organization");
    }
    if (!this.store.createIntegrationAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Integration registry storage is unavailable");
    }

    const manifest = getIntegrationManifest(parsed.data.connector_id);
    const nowIso = this.now().toISOString();
    const secretRef = parsed.data.secret_ref && parsed.data.secret_ref.trim().length > 0
      ? parsed.data.secret_ref.trim()
      : null;

    const scopes =
      parsed.data.scopes && parsed.data.scopes.length > 0
        ? parsed.data.scopes
        : [...manifest.default_scopes];

    const saved = await this.store.createIntegrationAtomic({
      integration: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        environment_id: env.id,
        connector_id: manifest.connector_id,
        category: manifest.category,
        display_name: parsed.data.display_name,
        version: manifest.version,
        auth_type: manifest.auth_type,
        scopes,
        supported_operations: [...manifest.supported_operations],
        capabilities: {
          read: manifest.capabilities.read,
          preview: manifest.capabilities.preview,
          verify: manifest.capabilities.verify,
          mutate: false,
        },
        secret_ref: secretRef,
        data_classification: parsed.data.data_classification,
        region_handling: parsed.data.region_handling,
        health_status: "unverified",
        last_health_check_at: null,
        last_health_detail: null,
        disconnected_at: null,
        created_by_user_id: human.id,
        created_at: nowIso,
        updated_at: nowIso,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });

    const envMap = new Map<string, string>([[env.id, env.name]]);
    return {
      integration: formatIntegrationRecord(saved, envMap),
      manifest,
      notice:
        "Integration registered in 'unverified' state. Run an explicit health check to verify Edge/agent connectivity before relying on this connector.",
    };
  }

  async testIntegrationHealth(human: AuthenticatedHuman, integrationId: string) {
    this.assertHumanPermissionForAction(human, "integrations.manage", "run integration health checks");
    if (!this.store.getIntegrationById || !this.store.recordIntegrationHealthCheckAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Integration registry storage is unavailable");
    }
    const existing = await this.store.getIntegrationById(human.tenantId, integrationId);
    if (!existing) {
      throw new HandrailError("NOT_FOUND", "Integration not found");
    }

    const nowMs = this.now().getTime();
    const checkedAtIso = new Date(nowMs).toISOString();
    const evaluation = await evaluateIntegrationHealth({
      store: this.store,
      tenantId: human.tenantId,
      integration: existing,
      nowMs,
    });

    const updated =
      existing.disconnected_at !== null
        ? existing
        : await this.store.recordIntegrationHealthCheckAtomic({
            tenantId: human.tenantId,
            integrationId: existing.id,
            healthStatus: evaluation.status,
            detail: evaluation.detail,
            checkedAtIso,
            actorId: human.id,
            actorRole: human.role,
          });
    if (!updated) {
      throw new HandrailError("NOT_FOUND", "Integration not found");
    }

    const envMap = await this.getEnvNameMap(human.tenantId);
    return {
      integration: formatIntegrationRecord(updated, envMap),
      health_status: evaluation.status,
      detail: evaluation.detail,
      checked_at: checkedAtIso,
      checks: evaluation.checks,
    };
  }

  async disconnectIntegration(human: AuthenticatedHuman, integrationId: string, rawBody: unknown) {
    this.assertHumanPermissionForAction(human, "integrations.manage", "disconnect integrations", { requireFreshMfa: true });
    const parsed = DisconnectIntegrationRequestSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid disconnect payload");
    }
    if (!this.store.disconnectIntegrationAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Integration registry storage is unavailable");
    }
    const updated = await this.store.disconnectIntegrationAtomic({
      tenantId: human.tenantId,
      integrationId,
      reason: parsed.data.reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    if (!updated) {
      throw new HandrailError("NOT_FOUND", "Integration not found");
    }
    const envMap = await this.getEnvNameMap(human.tenantId);
    return {
      disconnected: true,
      integration: formatIntegrationRecord(updated, envMap),
    };
  }

  // ---------------------------------------------------------------------------
  // Deterministic Alerts & Auditable Incidents (Slice 6)
  // ---------------------------------------------------------------------------
  private assertOperationalResponder(human: AuthenticatedHuman, actionLabel: string): void {
    this.assertHumanPermissionForAction(human, "alerts.respond", actionLabel);
  }

  async getAlertsOverview(human: AuthenticatedHuman, options: { environmentId?: string } = {}) {
    const envMap = await this.getEnvNameMap(human.tenantId);
    if (options.environmentId && !envMap.has(options.environmentId)) {
      const env = await this.store.getEnvironmentById(human.tenantId, options.environmentId);
      if (!env) throw new HandrailError("NOT_FOUND", "Environment not found in this organization");
      envMap.set(env.id, env.name);
    }
    const [rules, alerts] = await Promise.all([
      this.store.listAlertRules ? this.store.listAlertRules(human.tenantId, options.environmentId) : Promise.resolve([]),
      this.store.listAlertInstances
        ? this.store.listAlertInstances(human.tenantId, options.environmentId)
        : Promise.resolve([]),
    ]);
    return buildAlertsOverview({
      rules,
      alerts,
      envMap,
      nowMs: this.now().getTime(),
    });
  }

  async createAlertRule(human: AuthenticatedHuman, rawBody: unknown) {
    this.assertOrgAdminWithFreshMfa(human, "create alert rules");
    await this.assertOrganizationActiveForOperations(human.tenantId, "create alert rules");
    const parsed = CreateAlertRuleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid alert rule payload");
    }
    if (parsed.data.environment_id) {
      const env = await this.store.getEnvironmentById(human.tenantId, parsed.data.environment_id);
      if (!env) throw new HandrailError("NOT_FOUND", "Target environment not found in this organization");
    }
    if (!this.store.createAlertRuleAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert rules storage is unavailable");
    }
    const nowIso = this.now().toISOString();
    const saved = await this.store.createAlertRuleAtomic({
      rule: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        environment_id: parsed.data.environment_id ?? null,
        name: parsed.data.name,
        rule_type: parsed.data.rule_type,
        severity: parsed.data.severity,
        threshold: parsed.data.threshold,
        window_minutes: parsed.data.window_minutes,
        routing_channel: parsed.data.routing_channel,
        enabled: parsed.data.enabled,
        created_by_user_id: human.id,
        created_at: nowIso,
        updated_at: nowIso,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });
    const envMap = await this.getEnvNameMap(human.tenantId);
    return { rule: formatAlertRule(saved, envMap) };
  }

  async updateAlertRule(human: AuthenticatedHuman, ruleId: string, rawBody: unknown) {
    this.assertOrgAdminWithFreshMfa(human, "update alert rules");
    const parsed = UpdateAlertRuleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid alert rule update");
    }
    if (!this.store.updateAlertRuleAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert rules storage is unavailable");
    }
    const { expected_updated_at, ...rulePatch } = parsed.data;
    const updated = await this.store.updateAlertRuleAtomic({
      tenantId: human.tenantId,
      ruleId,
      patch: rulePatch,
      ...(expected_updated_at ? { expectedUpdatedAt: expected_updated_at } : {}),
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    if (!updated) throw new HandrailError("NOT_FOUND", "Alert rule not found");
    const envMap = await this.getEnvNameMap(human.tenantId);
    return { rule: formatAlertRule(updated, envMap) };
  }

  async evaluateAlertRules(human: AuthenticatedHuman, options: { environmentId?: string } = {}) {
    this.assertHumanPermissionForAction(human, "alerts.respond", "evaluate alert rules");
    if (options.environmentId) {
      const env = await this.store.getEnvironmentById(human.tenantId, options.environmentId);
      if (!env) throw new HandrailError("NOT_FOUND", "Environment not found in this organization");
    }
    const evalResult = await evaluateTenantAlertRules({
      store: this.store,
      tenantId: human.tenantId,
      nowMs: this.now().getTime(),
      environmentId: options.environmentId,
    });
    const overview = await this.getAlertsOverview(human, options);
    return { evaluation: evalResult, ...overview };
  }

  async acknowledgeAlert(human: AuthenticatedHuman, alertId: string, rawBody: unknown) {
    this.assertOperationalResponder(human, "acknowledge alerts");
    const parsed = AcknowledgeAlertRequestSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid acknowledgement payload");
    }
    if (!this.store.transitionAlertInstanceAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert storage is unavailable");
    }
    const updated = await this.store.transitionAlertInstanceAtomic({
      tenantId: human.tenantId,
      alertId,
      action: "ack",
      reason: parsed.data.reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    if (!updated) throw new HandrailError("NOT_FOUND", "Alert not found");
    return { alert: updated };
  }

  async silenceAlert(human: AuthenticatedHuman, alertId: string, rawBody: unknown) {
    this.assertOrgAdminWithFreshMfa(human, "silence alerts");
    const parsed = SilenceAlertRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid silence request");
    }
    if (!this.store.transitionAlertInstanceAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert storage is unavailable");
    }
    const nowMs = this.now().getTime();
    const silencedUntilIso = new Date(nowMs + parsed.data.duration_minutes * 60_000).toISOString();
    const updated = await this.store.transitionAlertInstanceAtomic({
      tenantId: human.tenantId,
      alertId,
      action: "silence",
      reason: parsed.data.reason,
      actorId: human.id,
      actorRole: human.role,
      silencedUntilIso,
      nowIso: new Date(nowMs).toISOString(),
    });
    if (!updated) throw new HandrailError("NOT_FOUND", "Alert not found");
    return { alert: updated };
  }

  async resolveAlert(human: AuthenticatedHuman, alertId: string, rawBody: unknown) {
    this.assertOperationalResponder(human, "resolve alerts");
    const parsed = ResolveAlertRequestSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid resolve payload");
    }
    if (!this.store.transitionAlertInstanceAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Alert storage is unavailable");
    }
    const updated = await this.store.transitionAlertInstanceAtomic({
      tenantId: human.tenantId,
      alertId,
      action: "resolve",
      reason: parsed.data.reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    if (!updated) throw new HandrailError("NOT_FOUND", "Alert not found");
    return { alert: updated };
  }

  async listIncidents(human: AuthenticatedHuman, options: { environmentId?: string } = {}) {
    const envMap = await this.getEnvNameMap(human.tenantId);
    if (options.environmentId && !envMap.has(options.environmentId)) {
      const env = await this.store.getEnvironmentById(human.tenantId, options.environmentId);
      if (!env) throw new HandrailError("NOT_FOUND", "Environment not found in this organization");
      envMap.set(env.id, env.name);
    }
    const rows = this.store.listIncidents
      ? await this.store.listIncidents(human.tenantId, options.environmentId)
      : [];
    const incidents = rows.map((r) => formatIncident(r, envMap));
    return {
      incidents,
      summary: {
        open_count: incidents.filter((i) => i.status === "open").length,
        investigating_count: incidents.filter((i) => i.status === "investigating").length,
        mitigated_count: incidents.filter((i) => i.status === "mitigated").length,
        resolved_count: incidents.filter((i) => i.status === "resolved").length,
      },
    };
  }

  async getIncident(human: AuthenticatedHuman, incidentId: string) {
    if (!this.store.getIncidentById) {
      throw new HandrailError("NOT_FOUND", "Incident not found");
    }
    const row = await this.store.getIncidentById(human.tenantId, incidentId);
    if (!row) throw new HandrailError("NOT_FOUND", "Incident not found");
    const [notes, envMap] = await Promise.all([
      this.store.listIncidentNotes ? this.store.listIncidentNotes(human.tenantId, incidentId) : Promise.resolve([]),
      this.getEnvNameMap(human.tenantId),
    ]);
    return { incident: formatIncident(row, envMap), notes };
  }

  async createIncident(human: AuthenticatedHuman, rawBody: unknown) {
    this.assertOperationalResponder(human, "declare incidents");
    await this.assertOrganizationActiveForOperations(human.tenantId, "declare incidents");
    const parsed = CreateIncidentRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid incident payload");
    }
    let environmentId = parsed.data.environment_id ?? null;
    let linkedProposalId = parsed.data.linked_proposal_id ?? null;

    if (parsed.data.linked_alert_id) {
      const alert = this.store.getAlertInstanceById
        ? await this.store.getAlertInstanceById(human.tenantId, parsed.data.linked_alert_id)
        : null;
      if (!alert) throw new HandrailError("NOT_FOUND", "Linked alert not found in this organization");
      environmentId = environmentId ?? alert.environment_id;
      linkedProposalId = linkedProposalId ?? alert.linked_proposal_id;
    }
    if (environmentId) {
      const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
      if (!env) throw new HandrailError("NOT_FOUND", "Target environment not found in this organization");
    }
    if (linkedProposalId) {
      const prop = await this.store.getProposal(human.tenantId, linkedProposalId);
      if (!prop) throw new HandrailError("NOT_FOUND", "Linked proposal not found in this organization");
    }
    if (!this.store.createIncidentAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Incident storage is unavailable");
    }

    const nowIso = this.now().toISOString();
    const incidentId = randomUUID();
    const saved = await this.store.createIncidentAtomic({
      incident: {
        id: incidentId,
        tenant_id: human.tenantId,
        environment_id: environmentId,
        title: parsed.data.title,
        summary: parsed.data.summary,
        severity: parsed.data.severity,
        status: "open",
        owner_user_id: human.id,
        linked_alert_id: parsed.data.linked_alert_id ?? null,
        linked_proposal_id: linkedProposalId,
        resolution_summary: null,
        created_by_user_id: human.id,
        created_at: nowIso,
        updated_at: nowIso,
        resolved_at: null,
      },
      initialNote: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        incident_id: incidentId,
        actor_id: human.id,
        actor_role: human.role,
        kind: "status_change",
        body: `Incident declared (${parsed.data.severity}): ${parsed.data.summary}`,
        created_at: nowIso,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });
    const envMap = await this.getEnvNameMap(human.tenantId);
    return { incident: formatIncident(saved, envMap) };
  }

  async updateIncident(human: AuthenticatedHuman, incidentId: string, rawBody: unknown) {
    this.assertOperationalResponder(human, "update incidents");
    const parsed = UpdateIncidentRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid incident update");
    }
    if (!this.store.updateIncidentAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Incident storage is unavailable");
    }
    const nowIso = this.now().toISOString();
    const noteKind =
      parsed.data.status === "resolved"
        ? "resolution"
        : parsed.data.status === "mitigated"
          ? "mitigation"
          : "status_change";
    const updated = await this.store.updateIncidentAtomic({
      tenantId: human.tenantId,
      incidentId,
      patch: {
        status: parsed.data.status,
        severity: parsed.data.severity,
        owner_user_id: parsed.data.owner_user_id,
        resolution_summary: parsed.data.resolution_summary,
      },
      ...(parsed.data.expected_updated_at ? { expectedUpdatedAt: parsed.data.expected_updated_at } : {}),
      note: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        incident_id: incidentId,
        actor_id: human.id,
        actor_role: human.role,
        kind: noteKind,
        body: parsed.data.status
          ? `Status -> ${parsed.data.status}: ${parsed.data.reason}${
              parsed.data.resolution_summary ? ` — ${parsed.data.resolution_summary}` : ""
            }`
          : parsed.data.reason,
        created_at: nowIso,
      },
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });
    if (!updated) throw new HandrailError("NOT_FOUND", "Incident not found");
    const envMap = await this.getEnvNameMap(human.tenantId);
    return { incident: formatIncident(updated, envMap) };
  }

  async addIncidentNote(human: AuthenticatedHuman, incidentId: string, rawBody: unknown) {
    this.assertOperationalResponder(human, "add incident timeline notes");
    const parsed = AddIncidentNoteRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid incident note");
    }
    if (!this.store.addIncidentNoteAtomic) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Incident storage is unavailable");
    }
    const saved = await this.store.addIncidentNoteAtomic({
      note: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        incident_id: incidentId,
        actor_id: human.id,
        actor_role: human.role,
        kind: parsed.data.kind,
        body: parsed.data.body,
        created_at: this.now().toISOString(),
      },
      actorId: human.id,
      actorRole: human.role,
    });
    if (!saved) throw new HandrailError("NOT_FOUND", "Incident not found");
    return { note: saved };
  }
}
