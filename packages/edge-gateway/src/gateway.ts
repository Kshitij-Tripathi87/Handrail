import {
  HandrailError,
  type CanonicalErrorCode,
  type EdgeTaskAckRequest,
  type EdgeTaskAssignment,
  type EdgeTaskType,
} from "@handrail/contracts";
import {
  ActionRegistry,
  SignedPolicyBundleSchema,
  verifyEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import {
  compileActionPlan,
  sha256Canonical,
  type DatabaseAdapter,
  type FaultInjector,
  type LeaseContext,
  type ReceiptRecord,
} from "@handrail/db-adapters";
import {
  evaluateProposalPolicy,
  PolicyRuleSetV2Schema,
  redactDiffRows,
  type PolicyRuleSetV2,
} from "@handrail/policy";
import {
  EdgeLocalStore,
  type EdgeEffectState,
  type EdgeTaskJournalRow,
} from "./preimage-store.js";
import { CircuitBreaker, Semaphore } from "./resilience.js";

export interface EdgeStartupRecoveryReport {
  flushedOutbox: number;
  recoveredFromReceipt: number;
  flaggedForReconciliation: number;
  supersededExpired: number;
  unresolvedCount: number;
}

export interface EdgeWorkCompletionPayload {
  lease_id: string;
  lease_token?: string;
  epoch: number;
  proposal_id: string;
  task_type: EdgeTaskType;
  outcome:
    | "PREVIEW_OK"
    | "PREVIEW_DENIED"
    | "APPLIED"
    | "STALE"
    | "UNDONE"
    | "UNDO_BLOCKED"
    | "RECONCILIATION_REQUIRED"
    | "FAILED";
  row_count?: number;
  target_set_digest?: string;
  preview_digest?: string;
  policy_decision?: "ALLOW" | "REQUIRE_APPROVAL" | "DENY" | "NO_OP";
  redacted_diff?: Array<{
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    redacted_columns: string[];
  }>;
  receipt?: ReceiptRecord;
  error_code?: CanonicalErrorCode;
  message?: string;
}

export interface EdgeControlPlaneClient {
  getKeys(): Promise<Record<string, string>>;
  fetchCurrentBundle(): Promise<SignedPolicyBundle>;
  heartbeat(payload: {
    edge_id: string;
    tenant_id: string;
    environment_id: string;
    bundle_version: number;
    local_kill_switch: boolean;
    pending_outbox_count: number;
    sent_at: string;
  }): Promise<{
    kill_switch_active: boolean;
    latest_bundle_version: number;
    revoked_agent_ids: string[];
    server_time: string;
  }>;
  claimWork(req: { edge_id: string; lease_ttl_ms: number; wait_ms?: number }): Promise<EdgeTaskAssignment | null>;
  ackTask?(leaseId: string, body: EdgeTaskAckRequest): Promise<{ lease_expires_at?: string }>;
  completeWork(payload: EdgeWorkCompletionPayload): Promise<void>;
}

export interface EdgeGatewayConfig {
  edgeId: string;
  tenantId: string;
  environmentId: string;
  environmentName: string;
  /** When true, Edge refuses APPLY and UNDO locally regardless of Control Plane payload. */
  shadowOnly?: boolean;
  policyBundleMaxAgeSeconds?: number;
  undoWindowSeconds?: number;
  maxTargetConcurrency?: number;
  leaseHeartbeatIntervalMs?: number;
  preimageKeyId: string;
  preimageKeysById: Record<string, Buffer>;
}

export class EdgeGateway {
  private readonly config: EdgeGatewayConfig;
  private readonly client: EdgeControlPlaneClient;
  private readonly adapters: Record<string, DatabaseAdapter>;
  private readonly localStore: EdgeLocalStore;
  private readonly now: () => Date;
  private readonly faultInjector?: FaultInjector;
  private readonly targetSemaphores = new Map<string, Semaphore>();
  private readonly targetBreakers = new Map<string, CircuitBreaker>();

  private publicKeysByKid: Record<string, string> = {};
  private cachedBundle: SignedPolicyBundle | null = null;
  private bundleFetchedAt: Date | null = null;
  private localRegistry = new ActionRegistry();
  private localKillSwitch = false;
  private readonly revokedAgentIds = new Set<string>();
  private startupRecoveryCompleted = false;

  constructor(params: {
    config: EdgeGatewayConfig;
    client: EdgeControlPlaneClient;
    adapters: Record<string, DatabaseAdapter>;
    localStore: EdgeLocalStore;
    now?: () => Date;
    faultInjector?: FaultInjector;
  }) {
    this.config = params.config;
    this.client = params.client;
    this.adapters = params.adapters;
    this.localStore = params.localStore;
    for (const agentId of this.localStore.listRevokedAgentIds()) {
      this.revokedAgentIds.add(agentId);
    }
    this.now = params.now ?? (() => new Date());
    this.faultInjector = params.faultInjector;
    const maxPerTarget = Math.max(1, params.config.maxTargetConcurrency ?? 4);
    for (const connName of Object.keys(params.adapters)) {
      this.targetSemaphores.set(connName, new Semaphore(maxPerTarget));
      this.targetBreakers.set(
        connName,
        new CircuitBreaker({ name: `target:${connName}`, failureThreshold: 5, resetTimeoutMs: 15_000, now: this.now })
      );
    }
  }

  private getTargetSemaphore(connection: string): Semaphore {
    let sem = this.targetSemaphores.get(connection);
    if (!sem) {
      sem = new Semaphore(Math.max(1, this.config.maxTargetConcurrency ?? 4));
      this.targetSemaphores.set(connection, sem);
    }
    return sem;
  }

  private getTargetBreaker(connection: string): CircuitBreaker {
    let brk = this.targetBreakers.get(connection);
    if (!brk) {
      brk = new CircuitBreaker({
        name: `target:${connection}`,
        failureThreshold: 5,
        resetTimeoutMs: 15_000,
        now: this.now,
      });
      this.targetBreakers.set(connection, brk);
    }
    return brk;
  }

  setLocalKillSwitch(active: boolean): void {
    this.localKillSwitch = active;
  }

  async refreshBundle(): Promise<SignedPolicyBundle> {
    this.publicKeysByKid = await this.client.getKeys();
    const rawBundle = await this.client.fetchCurrentBundle();
    const parsed = SignedPolicyBundleSchema.parse(rawBundle);

    if (!verifyEnvelope(parsed, this.publicKeysByKid)) {
      throw new HandrailError("UNAUTHENTICATED", "Signed policy bundle failed Ed25519 signature verification");
    }
    if (parsed.tenant_id !== this.config.tenantId || parsed.environment_id !== this.config.environmentId) {
      throw new HandrailError("FORBIDDEN", "Policy bundle tenant/environment mismatch");
    }
    if (this.now() >= new Date(parsed.expires_at)) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Fetched policy bundle is already expired");
    }

    const reg = new ActionRegistry();
    for (const def of parsed.action_definitions) {
      reg.register(def);
    }

    // Persist the highest accepted signed policy version watermark hashed strictly over
    // immutable policy content (excluding volatile issued_at / expires_at / revocation list / signature)
    // so routine periodic bundle refreshes at the same bundle_version succeed while conflicting
    // policy mutations at an already-accepted version are rejected.
    const immutableContentDigest = sha256Canonical({
      schema_version: parsed.schema_version,
      tenant_id: parsed.tenant_id,
      environment_id: parsed.environment_id,
      bundle_version: parsed.bundle_version,
      action_definitions: parsed.action_definitions,
      policy_versions: parsed.policy_versions,
    });
    this.localStore.acceptBundleWatermark(parsed.bundle_version, immutableContentDigest);

    const nowIso = this.now().toISOString();
    this.localStore.purgeExpiredPreimages(nowIso);
    for (const agentId of parsed.revoked_agent_ids) {
      this.localStore.persistAgentRevocation(agentId, nowIso);
      this.revokedAgentIds.add(agentId);
    }
    this.cachedBundle = parsed;
    this.bundleFetchedAt = this.now();
    this.localRegistry = reg;
    return parsed;
  }

  private async ensureFreshBundle(): Promise<SignedPolicyBundle> {
    await this.faultInjector?.check("bundle_stale");
    if (!this.cachedBundle || !this.bundleFetchedAt) {
      throw new HandrailError("POLICY_UNAVAILABLE", "No verified policy bundle cached on edge");
    }
    const maxAgeMs = (this.config.policyBundleMaxAgeSeconds ?? 300) * 1000;
    const ageMs = this.now().getTime() - this.bundleFetchedAt.getTime();
    if (ageMs > maxAgeMs || this.now() >= new Date(this.cachedBundle.expires_at)) {
      throw new HandrailError("POLICY_UNAVAILABLE", "Cached policy bundle exceeded max age or expired (fail closed)");
    }
    return this.cachedBundle;
  }

  isStartupRecoveryCompleted(): boolean {
    return this.startupRecoveryCompleted;
  }

  getLocalRecoveryMetrics(): {
    pendingOutboxCount: number;
    quarantinedOutboxCount: number;
    unresolvedJournalCount: number;
    recoveryCompleted: boolean;
  } {
    const allOutbox = this.localStore.listOutbox({ includeQuarantined: true });
    return {
      pendingOutboxCount: allOutbox.filter((o) => !o.quarantined).length,
      quarantinedOutboxCount: allOutbox.filter((o) => o.quarantined).length,
      unresolvedJournalCount: this.localStore.listIncompleteJournals().length,
      recoveryCompleted: this.startupRecoveryCompleted,
    };
  }

  async verifyAssignment(assignment: EdgeTaskAssignment): Promise<SignedPolicyBundle> {
    const bundle = await this.ensureFreshBundle();

    if (this.localKillSwitch || bundle.kill_switch_active) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active on edge or policy bundle");
    }
    if (!verifyEnvelope(assignment, this.publicKeysByKid)) {
      throw new HandrailError("UNAUTHENTICATED", "Task assignment failed Ed25519 verification");
    }
    if (assignment.edge_id !== this.config.edgeId) {
      throw new HandrailError("FORBIDDEN", "Assignment is bound to a different Edge Gateway");
    }
    if (
      assignment.proposal.tenant_id !== this.config.tenantId ||
      assignment.proposal.environment_id !== this.config.environmentId
    ) {
      throw new HandrailError("FORBIDDEN", "Assignment tenant/environment mismatch");
    }
    if (bundle.revoked_agent_ids.includes(assignment.proposal.agent_id) || this.revokedAgentIds.has(assignment.proposal.agent_id)) {
      throw new HandrailError("FORBIDDEN", "Assignment requester agent has been revoked");
    }
    const now = this.now();
    if (now >= new Date(assignment.expires_at)) {
      throw new HandrailError("PROPOSAL_EXPIRED", "Assignment lease expired before execution");
    }
    const assignmentDigest = sha256Canonical(assignment);
    this.localStore.acceptAssignmentAtomic({
      leaseId: assignment.lease_id,
      tenantId: assignment.proposal.tenant_id,
      environmentId: assignment.proposal.environment_id,
      edgeId: assignment.edge_id,
      proposalId: assignment.proposal.proposal_id,
      taskType: assignment.task_type,
      epoch: assignment.epoch,
      nonce: assignment.nonce,
      assignmentDigest,
      assignmentJson: JSON.stringify(assignment),
      requestDigest: assignment.proposal.request_digest,
      actionName: assignment.proposal.action,
      actionVersion: assignment.proposal.action_version,
      policyVersion: assignment.proposal.policy_version,
      leaseToken: assignment.lease_token ?? null,
      expiresAt: assignment.expires_at,
      nowIso: now.toISOString(),
    });
    return bundle;
  }

  /**
   * Startup receipt-first recovery bootstrap (DRR-1 / R2).
   * MUST run after `refreshBundle()` and BEFORE worker claim loops start.
   *
   * Safety invariant: NEVER blindly calls `adapter.apply()` or `adapter.undo()` during recovery.
   * Always flushes already-queued completions first, then inspects durable target receipts
   * for interrupted mutation journals and reconstructs exact completion or RECONCILIATION_REQUIRED.
   */
  async recoverOnStartup(): Promise<EdgeStartupRecoveryReport> {
    await this.ensureFreshBundle();
    const now = this.now();
    const nowIso = now.toISOString();

    let flushedOutbox = await this.flushOutbox();
    let recoveredFromReceipt = 0;
    let flaggedForReconciliation = 0;
    let supersededExpired = 0;

    const incomplete: EdgeTaskJournalRow[] = this.localStore.listIncompleteJournals();
    for (const j of incomplete) {
      const isMutation = j.task_type === "APPLY" || j.task_type === "UNDO";
      if (!isMutation) {
        // Read-only PREVIEW or RECONCILE interrupted before completion:
        // mark superseded if expired so Control Plane reaper can safely requeue read-only work.
        this.localStore.markJournalStage(j.lease_id, {
          stage: "delivered",
          effectState: "not_started",
          lastError: "interrupted_readonly_superseded_on_restart",
          updatedAt: nowIso,
        });
        supersededExpired += 1;
        continue;
      }

      // Shadow-only Edge must never attempt mutation recovery or emit APPLY/UNDO receipts
      if (this.config.shadowOnly) {
        this.localStore.markJournalStage(j.lease_id, {
          stage: "quarantined",
          effectState: "unknown",
          lastError: "shadow_only_edge_refused_mutation_recovery",
          updatedAt: nowIso,
        });
        continue;
      }

      // Receipt-first reconciliation for interrupted APPLY or UNDO (NEVER calls apply() or undo()!)
      let receipt: ReceiptRecord | null = null;
      let targetReadError: string | null = null;
      try {
        const actionDef = this.localRegistry.get(j.action_name, j.action_version);
        const adapter = this.adapters[actionDef.connection];
        if (!adapter) {
          throw new HandrailError("EDGE_UNAVAILABLE", `No database adapter configured for '${actionDef.connection}'`);
        }
        const kind = j.task_type === "UNDO" ? "undo" : "apply";
        receipt = await this.getTargetSemaphore(actionDef.connection).run(() =>
          this.getTargetBreaker(actionDef.connection).execute(() =>
            adapter.readReceipt(j.proposal_id, kind, j.request_digest, this.faultInjector)
          )
        );
      } catch (err) {
        targetReadError = (err as Error).message;
      }

      const outboxId = `${j.lease_id}:${j.epoch}`;
      if (receipt) {
        const completion: EdgeWorkCompletionPayload = {
          lease_id: j.lease_id,
          ...(j.lease_token ? { lease_token: j.lease_token } : {}),
          epoch: j.epoch,
          proposal_id: j.proposal_id,
          task_type: j.task_type,
          outcome: j.task_type === "UNDO" ? "UNDONE" : "APPLIED",
          receipt,
        };
        this.localStore.recordCompletionOutboxAtomic({
          outboxId,
          proposalId: j.proposal_id,
          leaseId: j.lease_id,
          epoch: j.epoch,
          payloadJson: JSON.stringify(completion),
          effectState: "committed",
          receiptId: receipt.receiptId,
          receiptDigest: receipt.effectDigest,
          nowIso,
        });
        recoveredFromReceipt += 1;
      } else {
        // No durable receipt observed (or target unavailable): NEVER guess FAILED or re-run mutation!
        const completion: EdgeWorkCompletionPayload = {
          lease_id: j.lease_id,
          ...(j.lease_token ? { lease_token: j.lease_token } : {}),
          epoch: j.epoch,
          proposal_id: j.proposal_id,
          task_type: j.task_type,
          outcome: "RECONCILIATION_REQUIRED",
          error_code: targetReadError ? "EDGE_UNAVAILABLE" : "INTERNAL_ERROR",
          message:
            targetReadError
              ? `Startup recovery target read unavailable: ${targetReadError}`
              : "Edge restarted after accepting/starting mutation with no observed receipt; Control Plane reconciliation required",
        };
        this.localStore.recordCompletionOutboxAtomic({
          outboxId,
          proposalId: j.proposal_id,
          leaseId: j.lease_id,
          epoch: j.epoch,
          payloadJson: JSON.stringify(completion),
          effectState: "commit_unknown",
          lastError: completion.message ?? null,
          nowIso,
        });
        flaggedForReconciliation += 1;
      }
    }

    flushedOutbox += await this.flushOutbox();
    this.startupRecoveryCompleted = true;

    return {
      flushedOutbox,
      recoveredFromReceipt,
      flaggedForReconciliation,
      supersededExpired,
      unresolvedCount: this.localStore.listIncompleteJournals().length,
    };
  }

  async flushOutbox(opts: { respectBackoff?: boolean } = {}): Promise<number> {
    const now = this.now();
    const nowIso = now.toISOString();
    let flushed = 0;
    const items = opts.respectBackoff ? this.localStore.listOutbox({ dueAtIso: nowIso }) : this.localStore.listOutbox();

    for (const item of items) {
      let payload: EdgeWorkCompletionPayload;
      try {
        payload = JSON.parse(item.payload_json) as EdgeWorkCompletionPayload;
      } catch (parseErr) {
        this.localStore.quarantineOutboxAtomic(
          item.id,
          item.lease_id,
          `Corrupt local outbox JSON: ${(parseErr as Error).message}`,
          nowIso
        );
        continue;
      }

      try {
        await this.faultInjector?.check("control_plane_unreachable");
        await this.client.completeWork(payload);
        this.localStore.markOutboxDeliveredAtomic(item.id, payload.lease_id, nowIso);
        flushed += 1;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const code = err instanceof HandrailError ? err.code : null;
        const hasAuthoritativeReceipt = Boolean(payload.receipt);

        // Auth/credential errors (401/403): NEVER silently drop evidence; retry with persisted backoff.
        const isAuthError =
          code === "UNAUTHENTICATED" ||
          code === "FORBIDDEN" ||
          /\bHTTP (401|403)\b/.test(errMsg);
        if (isAuthError) {
          const backoffMs = Math.min(30_000, 500 * 2 ** Math.min(6, item.attempts));
          this.localStore.scheduleOutboxRetry(item.id, new Date(now.getTime() + backoffMs).toISOString(), errMsg);
          continue;
        }

        // Idempotency conflict or conflicting receipt on 409: quarantine forensic record; never delete!
        const isIdempotencyConflict = code === "IDEMPOTENCY_CONFLICT" || code === "DIGEST_MISMATCH";
        const isStateConflict = code === "STATE_CONFLICT" || /\bHTTP 409\b/.test(errMsg);
        if (isIdempotencyConflict || (isStateConflict && hasAuthoritativeReceipt)) {
          this.localStore.quarantineOutboxAtomic(item.id, payload.lease_id, errMsg, nowIso);
          continue;
        }

        // Permanent rejection on non-receipt stale/superseded task (e.g. expired PREVIEW or stale RECONCILIATION_REQUIRED):
        const isNonReceiptPermanent =
          !hasAuthoritativeReceipt &&
          (isStateConflict ||
            code === "NOT_FOUND" ||
            code === "INVALID_REQUEST" ||
            /\bHTTP (400|404)\b/.test(errMsg));
        if (isNonReceiptPermanent) {
          this.localStore.markOutboxDeliveredAtomic(item.id, payload.lease_id, nowIso);
          continue;
        }

        // Transient failure or unknown 404 on receipt-bearing completion: retain with persisted exponential backoff.
        const backoffMs = Math.min(30_000, 500 * 2 ** Math.min(6, item.attempts));
        this.localStore.scheduleOutboxRetry(item.id, new Date(now.getTime() + backoffMs).toISOString(), errMsg);
      }
    }
    return flushed;
  }

  async sendHeartbeat(): Promise<void> {
    const bundle = await this.ensureFreshBundle();
    const nowIso = this.now().toISOString();
    this.localStore.purgeExpiredPreimages(nowIso);
    const hb = await this.client.heartbeat({
      edge_id: this.config.edgeId,
      tenant_id: this.config.tenantId,
      environment_id: this.config.environmentId,
      bundle_version: bundle.bundle_version,
      local_kill_switch: this.localKillSwitch,
      pending_outbox_count: this.localStore.listOutbox().length,
      sent_at: nowIso,
    });
    this.localKillSwitch = Boolean(hb.kill_switch_active);
    for (const agentId of hb.revoked_agent_ids) {
      this.localStore.persistAgentRevocation(agentId, nowIso);
      this.revokedAgentIds.add(agentId);
    }
  }

  async claimNextWork(opts: { leaseTtlMs?: number; waitMs?: number } = {}): Promise<EdgeTaskAssignment | null> {
    await this.ensureFreshBundle();
    return this.client.claimWork({
      edge_id: this.config.edgeId,
      lease_ttl_ms: opts.leaseTtlMs ?? 30_000,
      ...(opts.waitMs !== undefined ? { wait_ms: opts.waitMs } : {}),
    });
  }

  async pollOnce(): Promise<boolean> {
    await this.flushOutbox();
    await this.faultInjector?.check("control_plane_unreachable");
    await this.sendHeartbeat();

    const assignment = await this.claimNextWork({ leaseTtlMs: 30_000 });
    if (!assignment) return false;

    await this.executeAssignment(assignment);
    return true;
  }

  async executeAssignment(assignment: EdgeTaskAssignment): Promise<EdgeWorkCompletionPayload> {
    const now = this.now();
    let completion: EdgeWorkCompletionPayload;
    let applyDispatched = false;

    // Periodic lease heartbeat renewal while executing long-running preview/apply/undo work
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    if (this.client.ackTask && assignment.lease_token) {
      const intervalMs = Math.max(500, this.config.leaseHeartbeatIntervalMs ?? 10_000);
      const ackFn = this.client.ackTask.bind(this.client);
      const token = assignment.lease_token;
      heartbeatTimer = setInterval(() => {
        void ackFn(assignment.lease_id, {
          lease_token: token,
          epoch: assignment.epoch,
          stage: "executing",
          lease_ttl_ms: 30_000,
        }).catch(() => undefined);
      }, intervalMs);
      heartbeatTimer.unref?.();
    }

    try {
      const bundle = await this.verifyAssignment(assignment);
      if (this.config.shadowOnly && assignment.task_type !== "PREVIEW") {
        throw new HandrailError(
          "FORBIDDEN",
          `Edge Gateway is locked to shadow-only mode; task type '${assignment.task_type}' is forbidden`
        );
      }
      // Edge ALWAYS compiles SQL locally from its verified ActionRegistry (never trusts CP SQL)
      const actionDef = this.localRegistry.get(assignment.proposal.action, assignment.proposal.action_version);
      const plan = compileActionPlan(actionDef, assignment.proposal.parameters, this.localRegistry);
      const adapter = this.adapters[actionDef.connection];
      if (!adapter) {
        throw new HandrailError("EDGE_UNAVAILABLE", `No database adapter configured for '${actionDef.connection}'`);
      }

      const targetSem = this.getTargetSemaphore(actionDef.connection);
      const targetBreaker = this.getTargetBreaker(actionDef.connection);
      const runTarget = <T>(fn: () => Promise<T>): Promise<T> =>
        targetSem.run(() => targetBreaker.execute(fn));

      const lease: LeaseContext = {
        proposalId: assignment.proposal.proposal_id,
        requestDigest: assignment.proposal.request_digest,
        actionVersion: assignment.proposal.action_version,
        policyVersion: assignment.proposal.policy_version,
        leaseId: assignment.lease_id,
        epoch: assignment.epoch,
        executedAtIso: now.toISOString(),
      };

      if (assignment.task_type === "PREVIEW") {
        const preview = await runTarget(() => adapter.preview(plan));
        if (preview.status === "ZERO_MATCH") {
          completion = {
            lease_id: assignment.lease_id,
            epoch: assignment.epoch,
            proposal_id: lease.proposalId,
            task_type: "PREVIEW",
            outcome: "PREVIEW_DENIED",
            row_count: 0,
            error_code: "ZERO_MATCH",
            message: "Target selector matched zero rows",
          };
        } else if (preview.status === "ROW_LIMIT_EXCEEDED") {
          completion = {
            lease_id: assignment.lease_id,
            epoch: assignment.epoch,
            proposal_id: lease.proposalId,
            task_type: "PREVIEW",
            outcome: "PREVIEW_DENIED",
            row_count: preview.observedCount,
            error_code: "ROW_LIMIT_EXCEEDED",
            message: `Matched row count (${preview.observedCount}) exceeds max_rows (${plan.maxRows})`,
          };
        } else {
          const policyRuleDoc = (bundle.policy_versions[0] ?? null) as PolicyRuleSetV2 | null;
          const parsedPolicy = policyRuleDoc ? PolicyRuleSetV2Schema.parse(policyRuleDoc) : null;
          const policyEval = evaluateProposalPolicy({
            actionDef,
            policy: parsedPolicy,
            policyDigest: assignment.proposal.policy_digest,
            environment: this.config.environmentName,
            trustedActor: { id: assignment.proposal.agent_id, role: "agent", active: true },
            killSwitchActive: this.localKillSwitch || bundle.kill_switch_active,
            rowCount: preview.snapshot.rowCount,
            beforeRows: preview.snapshot.rows.map((r) => r.values),
            proposedUpdates: plan.updateValues,
            now,
          });

          const { redactedDiff, previewDigest } = computePreviewEnvelope(
            plan,
            preview.snapshot,
            actionDef.sensitivity,
            assignment.proposal.policy_version,
            assignment.proposal.policy_digest
          );

          if (policyEval.decision === "DENY") {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "PREVIEW",
              outcome: "PREVIEW_DENIED",
              row_count: preview.snapshot.rowCount,
              target_set_digest: preview.snapshot.targetSetDigest,
              preview_digest: previewDigest,
              policy_decision: policyEval.decision,
              redacted_diff: redactedDiff,
              error_code: policyEval.errorCode ?? "POLICY_DENY",
              message: policyEval.reason,
            };
          } else {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "PREVIEW",
              outcome: "PREVIEW_OK",
              row_count: preview.snapshot.rowCount,
              target_set_digest: preview.snapshot.targetSetDigest,
              preview_digest: previewDigest,
              policy_decision: policyEval.decision,
              redacted_diff: redactedDiff,
            };
          }
        }
      } else if (assignment.task_type === "APPLY") {
        await this.faultInjector?.check("kill_switch_mid_flight");
        if (this.localKillSwitch) {
          throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch activated mid-flight before DB write");
        }

        const artifact = assignment.proposal.approval_artifact;
        if (!artifact || !verifyEnvelope(artifact, this.publicKeysByKid)) {
          throw new HandrailError("FORBIDDEN", "Missing or invalid SignedApprovalArtifact");
        }
        if (now >= new Date(artifact.expires_at)) {
          throw new HandrailError("PROPOSAL_EXPIRED", "Approval artifact has expired");
        }
        if (
          artifact.proposal_id !== lease.proposalId ||
          artifact.tenant_id !== this.config.tenantId ||
          artifact.environment_id !== this.config.environmentId ||
          artifact.action_name !== assignment.proposal.action ||
          artifact.action_version !== lease.actionVersion ||
          artifact.proposal_digest !== lease.requestDigest ||
          artifact.policy_version !== lease.policyVersion ||
          artifact.target_set_digest !== assignment.proposal.target_set_digest
        ) {
          throw new HandrailError("DIGEST_MISMATCH", "Approval artifact binding mismatch");
        }

        // Check durable target receipt FIRST to prevent duplicate apply on crash/retry (T19)
        const existingReceipt = await runTarget(() =>
          adapter.readReceipt(lease.proposalId, "apply", lease.requestDigest, this.faultInjector)
        );
        if (existingReceipt) {
          completion = {
            lease_id: assignment.lease_id,
            epoch: assignment.epoch,
            proposal_id: lease.proposalId,
            task_type: "APPLY",
            outcome: "APPLIED",
            receipt: existingReceipt,
          };
        } else {
          const currentPreview = await runTarget(() => adapter.preview(plan));
          if (currentPreview.status === "ZERO_MATCH") {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "APPLY",
              outcome: "STALE",
              message: "Matched rows disappeared before apply",
            };
          } else if (currentPreview.status === "ROW_LIMIT_EXCEEDED") {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "APPLY",
              outcome: "STALE",
              message: "Target set expanded past max_rows before apply",
            };
          } else if (
            currentPreview.snapshot.targetSetDigest !== assignment.proposal.target_set_digest ||
            computePreviewEnvelope(
              plan,
              currentPreview.snapshot,
              actionDef.sensitivity,
              assignment.proposal.policy_version,
              assignment.proposal.policy_digest
            ).previewDigest !== artifact.preview_digest
          ) {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "APPLY",
              outcome: "STALE",
              message: "Target set or row values changed since approved preview (T12)",
            };
          } else {
            const pendingPreimageRows = currentPreview.snapshot.rows.map((r) => {
              const beforeValues: Record<string, unknown> = {};
              const appliedValues: Record<string, unknown> = {};
              for (const col of plan.updateColumns) {
                beforeValues[col] = r.values[col];
                appliedValues[col] = plan.updateValues[col];
              }
              return {
                pkKey: r.pkKey,
                pkValues: r.pkValues,
                beforeValues,
                appliedValues,
              };
            });

            // Persist the encrypted undo preimage BEFORE the target transaction commits.
            // If the process dies after COMMIT but before receiving the adapter response,
            // the target receipt can be reconciled and the preimage is still available.
            const undoExpiresAt = new Date(
              now.getTime() + (this.config.undoWindowSeconds ?? 86_400) * 1000
            ).toISOString();
            this.localStore.saveEncryptedPreimage(
              this.config.tenantId,
              {
                proposalId: lease.proposalId,
                actionVersion: lease.actionVersion,
                rows: pendingPreimageRows,
              },
              this.config.preimageKeyId,
              this.config.preimageKeysById[this.config.preimageKeyId],
              undoExpiresAt,
              now.toISOString()
            );

            // R2: Durably record target-effect intent BEFORE invoking target mutation transaction.
            this.localStore.markJournalStage(assignment.lease_id, {
              stage: "target_intent_persisted",
              effectState: "commit_unknown",
              updatedAt: this.now().toISOString(),
            });
            await this.faultInjector?.check("after_journal_intent_before_target");

            applyDispatched = true;
            const applyRes = await runTarget(() =>
              adapter.apply(plan, currentPreview.snapshot, lease, this.faultInjector)
            );
            if (applyRes.status === "APPLIED") {
              await this.faultInjector?.check("after_target_commit_before_local_outbox");
              completion = {
                lease_id: assignment.lease_id,
                epoch: assignment.epoch,
                proposal_id: lease.proposalId,
                task_type: "APPLY",
                outcome: "APPLIED",
                receipt: applyRes.receipt,
              };
            } else {
              // A definite non-commit outcome does not need an undo preimage.
              this.localStore.deletePreimage(this.config.tenantId, lease.proposalId);
              if (applyRes.status === "STALE") {
                completion = {
                  lease_id: assignment.lease_id,
                  epoch: assignment.epoch,
                  proposal_id: lease.proposalId,
                  task_type: "APPLY",
                  outcome: "STALE",
                  message: applyRes.reason,
                };
              } else {
                completion = {
                  lease_id: assignment.lease_id,
                  epoch: assignment.epoch,
                  proposal_id: lease.proposalId,
                  task_type: "APPLY",
                  outcome: "FAILED",
                  error_code: applyRes.status === "ROW_LIMIT_EXCEEDED" ? "ROW_LIMIT_EXCEEDED" : applyRes.errorCode,
                  message: applyRes.status === "ROW_LIMIT_EXCEEDED" ? "Row limit exceeded" : applyRes.message,
                };
              }
            }
          }
        }
      } else if (assignment.task_type === "UNDO") {
        const existingUndo = await runTarget(() =>
          adapter.readReceipt(lease.proposalId, "undo", lease.requestDigest, this.faultInjector)
        );
        if (existingUndo) {
          completion = {
            lease_id: assignment.lease_id,
            epoch: assignment.epoch,
            proposal_id: lease.proposalId,
            task_type: "UNDO",
            outcome: "UNDONE",
            receipt: existingUndo,
          };
        } else {
          const preimage = this.localStore.loadDecryptedPreimage(
            this.config.tenantId,
            lease.proposalId,
            this.config.preimageKeysById,
            now
          );
          this.localStore.markJournalStage(assignment.lease_id, {
            stage: "target_intent_persisted",
            effectState: "commit_unknown",
            updatedAt: this.now().toISOString(),
          });
          applyDispatched = true;
          const undoRes = await runTarget(() => adapter.undo(plan, preimage, lease, this.faultInjector));
          if (undoRes.status === "UNDONE") {
            await this.faultInjector?.check("after_target_commit_before_local_outbox");
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "UNDO",
              outcome: "UNDONE",
              receipt: undoRes.receipt,
            };
          } else if (undoRes.status === "UNDO_BLOCKED") {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "UNDO",
              outcome: "UNDO_BLOCKED",
              message: undoRes.reason,
            };
          } else {
            completion = {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "UNDO",
              outcome: "FAILED",
              error_code: undoRes.errorCode,
              message: undoRes.message,
            };
          }
        }
      } else {
        // RECONCILE: inspect undo receipt first so UNDO_PENDING reconciliation distinguishes
        // a committed compensation from the original apply receipt.
        const undoReceipt = await runTarget(() =>
          adapter.readReceipt(lease.proposalId, "undo", lease.requestDigest, this.faultInjector)
        );
        if (undoReceipt) {
          completion = {
            lease_id: assignment.lease_id,
            epoch: assignment.epoch,
            proposal_id: lease.proposalId,
            task_type: "RECONCILE",
            outcome: "UNDONE",
            receipt: undoReceipt,
          };
        } else {
          const applyReceipt = await runTarget(() =>
            adapter.readReceipt(lease.proposalId, "apply", lease.requestDigest, this.faultInjector)
          );
          completion = applyReceipt
            ? {
                lease_id: assignment.lease_id,
                epoch: assignment.epoch,
                proposal_id: lease.proposalId,
                task_type: "RECONCILE",
                outcome: "APPLIED",
                receipt: applyReceipt,
              }
            : {
                lease_id: assignment.lease_id,
                epoch: assignment.epoch,
                proposal_id: lease.proposalId,
                task_type: "RECONCILE",
                outcome: "FAILED",
                error_code: "INTERNAL_ERROR",
                message: "Reconciliation confirmed no target execution receipt exists",
              };
        }
      }
    } catch (err) {
      const code = err instanceof HandrailError ? err.code : "INTERNAL_ERROR";
      if (applyDispatched) {
        // The encrypted preimage was durably stored before APPLY was dispatched.
        completion = {
          lease_id: assignment.lease_id,
          epoch: assignment.epoch,
          proposal_id: assignment.proposal.proposal_id,
          task_type: assignment.task_type,
          outcome: "RECONCILIATION_REQUIRED",
          error_code: code,
          message: (err as Error).message,
        };
      } else {
        completion = {
          lease_id: assignment.lease_id,
          epoch: assignment.epoch,
          proposal_id: assignment.proposal.proposal_id,
          task_type: assignment.task_type,
          outcome: "FAILED",
          error_code: code,
          message: (err as Error).message,
        };
      }
    } finally {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
      }
    }

    if (assignment.lease_token && !completion.lease_token) {
      completion = { ...completion, lease_token: assignment.lease_token };
    }

    const completionEffectState: EdgeEffectState =
      completion.outcome === "APPLIED" || completion.outcome === "UNDONE"
        ? "committed"
        : completion.outcome === "RECONCILIATION_REQUIRED"
        ? "commit_unknown"
        : completion.outcome === "STALE" || completion.outcome === "PREVIEW_OK" || completion.outcome === "PREVIEW_DENIED"
        ? "not_committed_proven"
        : "unknown";

    this.localStore.recordCompletionOutboxAtomic({
      outboxId: `${completion.lease_id}:${completion.epoch}`,
      proposalId: completion.proposal_id,
      leaseId: completion.lease_id,
      epoch: completion.epoch,
      payloadJson: JSON.stringify(completion),
      effectState: completionEffectState,
      receiptId: completion.receipt?.receiptId ?? null,
      receiptDigest: completion.receipt?.effectDigest ?? null,
      lastError: completion.error_code ?? null,
      nowIso: now.toISOString(),
    });
    await this.faultInjector?.check("after_local_outbox_before_cp_flush");
    await this.flushOutbox();
    return completion;
  }
}

function computePreviewEnvelope(
  plan: ReturnType<typeof compileActionPlan>,
  snapshot: {
    rowCount: number;
    targetSetDigest: string;
    rows: Array<{ pkKey: string; pkValues: Record<string, unknown>; values: Record<string, unknown> }>;
  },
  sensitivity: { display_columns: string[]; redact_columns: string[] },
  policyVersion: number,
  policyDigest: string
) {
  const redactedDiff = redactDiffRows(
    snapshot.rows.map((r) => r.values),
    plan.updateValues,
    sensitivity
  );
  // Bind approval to the complete unredacted source snapshot and proposed values.
  // Only the hash is sent to the Control Plane; sensitive values remain local to the edge.
  const sourceSnapshotDigest = sha256Canonical(
    snapshot.rows.map((row) => ({ pkKey: row.pkKey, pkValues: row.pkValues, values: row.values }))
  );
  const proposedValuesDigest = sha256Canonical(plan.updateValues);
  const previewDigest = sha256Canonical({
    action: plan.action,
    actionVersion: plan.actionVersion,
    targetSetDigest: snapshot.targetSetDigest,
    rowCount: snapshot.rowCount,
    sourceSnapshotDigest,
    proposedValuesDigest,
    redactedDiff,
    policyVersion,
    policyDigest,
  });
  return { redactedDiff, previewDigest };
}
