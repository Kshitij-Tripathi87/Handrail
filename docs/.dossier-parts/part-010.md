# SOURCE PART 010

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `packages/db-adapters/tsconfig.json`

- Blob SHA: `5ffb9a5bbbb9cce7948d512dbeb4214a3f578585f2aa07349205516eedc2788c`
- Characters: 366

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/edge-gateway/package.json`

- Blob SHA: `71eb442c3e213531f0824f1a82ce60ff45126af9290da23d1cc973ab33c876be`
- Characters: 744

```json
{
  "name": "@handrail/edge-gateway-core",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/action-contracts": "workspace:*",
    "@handrail/contracts": "workspace:*",
    "@handrail/db-adapters": "workspace:*",
    "@handrail/policy": "workspace:*"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/edge-gateway/src/gateway.ts`

- Blob SHA: `d5d26ef112f9199023a438f0b49fa6e4a35cf37847ca283801210d03287031f0`
- Characters: 28421

```typescript
import { randomUUID } from "node:crypto";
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
import { EdgeLocalStore } from "./preimage-store.js";
import { CircuitBreaker, Semaphore } from "./resilience.js";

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

    // Persist the highest accepted signed policy version so a restart cannot accept an older
    // but still-validly-signed bundle replayed by a stale or compromised control-plane path.
    this.localStore.acceptBundleWatermark(parsed.bundle_version, sha256Canonical(parsed));

    for (const agentId of parsed.revoked_agent_ids) {
      this.localStore.persistAgentRevocation(agentId, this.now().toISOString());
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
    const acceptedNonce = this.localStore.consumeNonce(assignment.nonce, assignment.expires_at, now.toISOString());
    if (!acceptedNonce) {
      throw new HandrailError("STATE_CONFLICT", "Duplicate assignment nonce detected (replay blocked)");
    }
    return bundle;
  }

  async flushOutbox(): Promise<number> {
    let flushed = 0;
    for (const item of this.localStore.listOutbox()) {
      try {
        await this.faultInjector?.check("control_plane_unreachable");
        const payload = JSON.parse(item.payload_json) as EdgeWorkCompletionPayload;
        await this.client.completeWork(payload);
        this.localStore.removeOutbox(item.id);
        flushed += 1;
      } catch {
        this.localStore.bumpOutboxAttempt(item.id);
      }
    }
    return flushed;
  }

  async sendHeartbeat(): Promise<void> {
    const bundle = await this.ensureFreshBundle();
    const hb = await this.client.heartbeat({
      edge_id: this.config.edgeId,
      tenant_id: this.config.tenantId,
      environment_id: this.config.environmentId,
      bundle_version: bundle.bundle_version,
      local_kill_switch: this.localKillSwitch,
      pending_outbox_count: this.localStore.listOutbox().length,
      sent_at: this.now().toISOString(),
    });
    if (hb.kill_switch_active) {
      this.localKillSwitch = true;
    }
    for (const agentId of hb.revoked_agent_ids) {
      this.localStore.persistAgentRevocation(agentId, this.now().toISOString());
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

            applyDispatched = true;
            const applyRes = await runTarget(() =>
              adapter.apply(plan, currentPreview.snapshot, lease, this.faultInjector)
            );
            if (applyRes.status === "APPLIED") {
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
          const undoRes = await runTarget(() => adapter.undo(plan, preimage, lease, this.faultInjector));
          if (undoRes.status === "UNDONE") {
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
        // RECONCILE
        const receipt = await runTarget(() =>
          adapter.readReceipt(lease.proposalId, "apply", lease.requestDigest, this.faultInjector)
        );
        completion = receipt
          ? {
              lease_id: assignment.lease_id,
              epoch: assignment.epoch,
              proposal_id: lease.proposalId,
              task_type: "RECONCILE",
              outcome: "APPLIED",
              receipt,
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

    this.localStore.enqueueOutbox({
      id: randomUUID(),
      proposal_id: completion.proposal_id,
      lease_id: completion.lease_id,
      epoch: completion.epoch,
      payload_json: JSON.stringify(completion),
      created_at: now.toISOString(),
    });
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
```


## FILE: `packages/edge-gateway/src/index.ts`

- Blob SHA: `fe88a575012d408a4e6bb7a19e379dddea822d3a1b893f5b8eb81f313e0a05ea`
- Characters: 127

```typescript
export * from "./preimage-store.js";
export * from "./resilience.js";
export * from "./gateway.js";
export * from "./pool.js";
```


## FILE: `packages/edge-gateway/src/pool.ts`

- Blob SHA: `4951241fac732b43f2efdd716f24fdfb11e1519e513a047f10704fbab58f1b61`
- Characters: 6037

```typescript
import type { EdgeGateway } from "./gateway.js";
import { CircuitBreaker, computeFullJitterBackoffMs } from "./resilience.js";

export interface EdgeWorkerPoolOptions {
  gateway: EdgeGateway;
  concurrency?: number;
  claimWaitMs?: number;
  leaseTtlMs?: number;
  heartbeatIntervalMs?: number;
  bundleRefreshIntervalMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  drainTimeoutMs?: number;
  onError?: (err: Error, workerId: number) => void;
}

export interface EdgePoolMetrics {
  running: boolean;
  concurrency: number;
  inFlightTasks: number;
  completedTasks: number;
  failedClaims: number;
  controlPlaneCircuitState: string;
}

/**
 * Bounded-concurrency Edge Worker Pool (Fixes Defect D5).
 * Runs N concurrent long-polling claim+execute loops, maintains an independent
 * heartbeat & outbox-flush loop, applies full-jitter backoff + circuit breaker
 * on Control Plane errors, and drains in-flight tasks cleanly on SIGTERM/SIGINT.
 */
export class EdgeWorkerPool {
  private readonly gateway: EdgeGateway;
  private readonly concurrency: number;
  private readonly claimWaitMs: number;
  private readonly leaseTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly bundleRefreshIntervalMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly drainTimeoutMs: number;
  private readonly onError?: (err: Error, workerId: number) => void;
  private readonly cpBreaker: CircuitBreaker;

  private stopping = false;
  private running = false;
  private inFlightTasks = 0;
  private completedTasks = 0;
  private failedClaims = 0;
  private workerPromises: Promise<void>[] = [];
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private lastBundleRefreshMs = 0;

  constructor(opts: EdgeWorkerPoolOptions) {
    this.gateway = opts.gateway;
    this.concurrency = Math.max(1, opts.concurrency ?? 8);
    this.claimWaitMs = Math.max(0, Math.min(25_000, opts.claimWaitMs ?? 15_000));
    this.leaseTtlMs = Math.max(5_000, opts.leaseTtlMs ?? 30_000);
    this.heartbeatIntervalMs = Math.max(500, opts.heartbeatIntervalMs ?? 5_000);
    this.bundleRefreshIntervalMs = Math.max(5_000, opts.bundleRefreshIntervalMs ?? 60_000);
    this.baseBackoffMs = opts.baseBackoffMs ?? 200;
    this.maxBackoffMs = opts.maxBackoffMs ?? 10_000;
    this.drainTimeoutMs = opts.drainTimeoutMs ?? 20_000;
    this.onError = opts.onError;
    this.cpBreaker = new CircuitBreaker({
      name: "edge-control-plane",
      failureThreshold: 5,
      resetTimeoutMs: 10_000,
    });
  }

  getMetrics(): EdgePoolMetrics {
    return {
      running: this.running,
      concurrency: this.concurrency,
      inFlightTasks: this.inFlightTasks,
      completedTasks: this.completedTasks,
      failedClaims: this.failedClaims,
      controlPlaneCircuitState: this.cpBreaker.getState(),
    };
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.stopping = false;
    this.running = true;
    await this.gateway.refreshBundle();
    this.lastBundleRefreshMs = performance.now();

    this.maintenanceTimer = setInterval(() => {
      if (this.stopping) return;
      void this.runMaintenanceTick();
    }, this.heartbeatIntervalMs);
    this.maintenanceTimer.unref?.();

    this.workerPromises = Array.from({ length: this.concurrency }, (_, workerId) => this.workerLoop(workerId));
  }

  private async runMaintenanceTick(): Promise<void> {
    try {
      await this.gateway.flushOutbox();
      if (performance.now() - this.lastBundleRefreshMs >= this.bundleRefreshIntervalMs) {
        await this.gateway.refreshBundle();
        this.lastBundleRefreshMs = performance.now();
      }
      await this.gateway.sendHeartbeat();
    } catch (err) {
      this.onError?.(err as Error, -1);
    }
  }

  private async workerLoop(workerId: number): Promise<void> {
    let consecutiveErrors = 0;
    while (!this.stopping) {
      try {
        const assignment = await this.cpBreaker.execute(() =>
          this.gateway.claimNextWork({
            leaseTtlMs: this.leaseTtlMs,
            waitMs: this.claimWaitMs,
          })
        );
        consecutiveErrors = 0;

        if (!assignment) {
          if (this.claimWaitMs === 0 && !this.stopping) {
            await this.sleep(50);
          }
          continue;
        }

        this.inFlightTasks += 1;
        try {
          await this.gateway.executeAssignment(assignment);
          this.completedTasks += 1;
        } finally {
          this.inFlightTasks -= 1;
        }
      } catch (err) {
        this.failedClaims += 1;
        consecutiveErrors += 1;
        this.onError?.(err as Error, workerId);
        if (!this.stopping) {
          const delay = computeFullJitterBackoffMs(consecutiveErrors, this.baseBackoffMs, this.maxBackoffMs);
          await this.sleep(delay);
        }
      }
    }
  }

  /**
   * Stops claiming new leases, waits up to `drainTimeoutMs` for in-flight
   * executions to finish, and flushes completed receipts to Control Plane.
   */
  async stop(overrideDrainTimeoutMs?: number): Promise<{ drainedCleanly: boolean; remainingInFlight: number }> {
    this.stopping = true;
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }

    const timeout = overrideDrainTimeoutMs ?? this.drainTimeoutMs;
    const allDone = Promise.allSettled(this.workerPromises).then(() => true);
    const timedOut = new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), timeout);
      t.unref?.();
    });

    const drainedCleanly = await Promise.race([allDone, timedOut]);
    await this.gateway.flushOutbox().catch(() => undefined);
    this.running = false;
    this.workerPromises = [];
    return { drainedCleanly, remainingInFlight: this.inFlightTasks };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
    });
  }
}
```


## FILE: `packages/edge-gateway/src/preimage-store.ts`

- Blob SHA: `0cd0cfb0d16eba2f622f93c8c54c619197667ec355c127df1907fdd36a38495a`
- Characters: 8939

```typescript
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
import { openSqliteConnection, type DecryptedPreimage, type SqliteDatabaseLike } from "@handrail/db-adapters";

export interface EncryptedPreimageRow {
  proposal_id: string;
  tenant_id: string;
  action_version: number;
  key_id: string;
  iv_b64: string;
  auth_tag_b64: string;
  ciphertext_b64: string;
  expires_at: string;
  created_at: string;
}

export interface EdgeOutboxItem {
  id: string;
  proposal_id: string;
  lease_id: string;
  epoch: number;
  payload_json: string;
  attempts: number;
  created_at: string;
}

export class EdgeLocalStore {
  private readonly db: SqliteDatabaseLike;

  constructor(dbPath = ":memory:") {
    this.db = openSqliteConnection(dbPath);
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS edge_preimages (
        proposal_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        action_version INTEGER NOT NULL,
        key_id TEXT NOT NULL,
        iv_b64 TEXT NOT NULL,
        auth_tag_b64 TEXT NOT NULL,
        ciphertext_b64 TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS edge_outbox (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        lease_id TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS edge_nonce_cache (
        nonce TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS edge_bundle_watermark (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        bundle_version INTEGER NOT NULL,
        bundle_digest TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS edge_revoked_agents (
        agent_id TEXT PRIMARY KEY,
        revoked_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  close(): void {
    this.db.close();
  }

  acceptBundleWatermark(bundleVersion: number, bundleDigest: string): void {
    if (!Number.isSafeInteger(bundleVersion) || bundleVersion < 1 || !bundleDigest) {
      throw new HandrailError("INVALID_REQUEST", "Invalid signed bundle watermark");
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.db
        .prepare("SELECT bundle_version, bundle_digest FROM edge_bundle_watermark WHERE singleton = 1")
        .get() as { bundle_version: number; bundle_digest: string } | undefined;

      if (current && bundleVersion < Number(current.bundle_version)) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Refusing signed policy bundle rollback");
      }
      if (current && bundleVersion === Number(current.bundle_version) && bundleDigest !== current.bundle_digest) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Conflicting signed policy bundle at an already accepted version");
      }
      if (!current) {
        this.db
          .prepare("INSERT INTO edge_bundle_watermark (singleton, bundle_version, bundle_digest) VALUES (1, ?, ?)")
          .run(bundleVersion, bundleDigest);
      } else if (bundleVersion > Number(current.bundle_version)) {
        this.db
          .prepare("UPDATE edge_bundle_watermark SET bundle_version = ?, bundle_digest = ? WHERE singleton = 1")
          .run(bundleVersion, bundleDigest);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure; preserve the original error.
      }
      throw err;
    }
  }

  getBundleWatermark(): { bundleVersion: number; bundleDigest: string } | null {
    const row = this.db
      .prepare("SELECT bundle_version, bundle_digest FROM edge_bundle_watermark WHERE singleton = 1")
      .get() as { bundle_version: number; bundle_digest: string } | undefined;
    return row ? { bundleVersion: Number(row.bundle_version), bundleDigest: row.bundle_digest } : null;
  }

  persistAgentRevocation(agentId: string, revokedAtIso: string): void {
    if (!agentId) throw new HandrailError("INVALID_REQUEST", "Revoked agent id is required");
    this.db
      .prepare("INSERT INTO edge_revoked_agents (agent_id, revoked_at) VALUES (?, ?) ON CONFLICT(agent_id) DO NOTHING")
      .run(agentId, revokedAtIso);
  }

  listRevokedAgentIds(): string[] {
    const rows = this.db
      .prepare("SELECT agent_id FROM edge_revoked_agents ORDER BY agent_id ASC")
      .all() as Array<{ agent_id: string }>;
    return rows.map((row) => String(row.agent_id));
  }

  consumeNonce(nonce: string, expiresAtIso: string, nowIso: string): boolean {
    this.db.prepare("DELETE FROM edge_nonce_cache WHERE expires_at <= ?").run(nowIso);
    const existing = this.db.prepare("SELECT nonce FROM edge_nonce_cache WHERE nonce = ?").get(nonce);
    if (existing) {
      return false;
    }
    this.db.prepare("INSERT INTO edge_nonce_cache (nonce, expires_at) VALUES (?, ?)").run(nonce, expiresAtIso);
    return true;
  }

  saveEncryptedPreimage(
    tenantId: string,
    preimage: DecryptedPreimage,
    keyId: string,
    keyBytes: Buffer,
    expiresAtIso: string,
    nowIso: string
  ): void {
    const iv = randomBytes(12);
    const aad = Buffer.from(`${tenantId}:${preimage.proposalId}:${preimage.actionVersion}`, "utf8");
    const cipher = createCipheriv("aes-256-gcm", keyBytes, iv);
    cipher.setAAD(aad);
    const plaintext = Buffer.from(canonicalizeJson(preimage), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_preimages (
          proposal_id, tenant_id, action_version, key_id, iv_b64, auth_tag_b64, ciphertext_b64, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        preimage.proposalId,
        tenantId,
        preimage.actionVersion,
        keyId,
        iv.toString("base64"),
        authTag.toString("base64"),
        ciphertext.toString("base64"),
        expiresAtIso,
        nowIso
      );
  }

  loadDecryptedPreimage(
    tenantId: string,
    proposalId: string,
    keysById: Record<string, Buffer>,
    nowDate: Date
  ): DecryptedPreimage {
    const row = this.db
      .prepare(
        `SELECT proposal_id, tenant_id, action_version, key_id, iv_b64, auth_tag_b64, ciphertext_b64, expires_at, created_at
         FROM edge_preimages WHERE proposal_id = ? AND tenant_id = ?`
      )
      .get(proposalId, tenantId) as EncryptedPreimageRow | undefined;

    if (!row) {
      throw new HandrailError("PROPOSAL_EXPIRED", "Preimage for undo was not found or has been purged");
    }
    if (nowDate >= new Date(row.expires_at)) {
      throw new HandrailError("PROPOSAL_EXPIRED", "Undo preimage window has expired");
    }

    const key = keysById[row.key_id];
    if (!key) {
      throw new HandrailError("INTERNAL_ERROR", `Missing preimage decryption key '${row.key_id}'`);
    }

    const iv = Buffer.from(row.iv_b64, "base64");
    const authTag = Buffer.from(row.auth_tag_b64, "base64");
    const ciphertext = Buffer.from(row.ciphertext_b64, "base64");
    const aad = Buffer.from(`${row.tenant_id}:${row.proposal_id}:${row.action_version}`, "utf8");

    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return JSON.parse(decrypted) as DecryptedPreimage;
  }

  deletePreimage(tenantId: string, proposalId: string): void {
    this.db
      .prepare("DELETE FROM edge_preimages WHERE proposal_id = ? AND tenant_id = ?")
      .run(proposalId, tenantId);
  }

  purgeExpiredPreimages(nowIso: string): number {
    const res = this.db.prepare("DELETE FROM edge_preimages WHERE expires_at <= ?").run(nowIso);
    return Number(res.changes);
  }

  enqueueOutbox(item: Omit<EdgeOutboxItem, "attempts">): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_outbox (id, proposal_id, lease_id, epoch, payload_json, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .run(item.id, item.proposal_id, item.lease_id, item.epoch, item.payload_json, item.created_at);
  }

  listOutbox(): EdgeOutboxItem[] {
    return this.db
      .prepare("SELECT id, proposal_id, lease_id, epoch, payload_json, attempts, created_at FROM edge_outbox ORDER BY created_at ASC")
      .all() as unknown as EdgeOutboxItem[];
  }

  bumpOutboxAttempt(id: string): void {
    this.db.prepare("UPDATE edge_outbox SET attempts = attempts + 1 WHERE id = ?").run(id);
  }

  removeOutbox(id: string): void {
    this.db.prepare("DELETE FROM edge_outbox WHERE id = ?").run(id);
  }
}
```


## FILE: `packages/edge-gateway/src/resilience.ts`

- Blob SHA: `fe3429988ff882e15ced01528eb0d94a0a17aa7f04e14858424b33a6e18aa56b`
- Characters: 4793

```typescript
import { HandrailError } from "@handrail/contracts";

/**
 * Bounded async concurrency semaphore for per-target and per-edge execution limits (Plan Phase 2, Fix D5).
 */
export class Semaphore {
  private permits: number;
  private readonly maxPermits: number;
  private readonly waiters: Array<() => void> = [];

  constructor(maxPermits: number) {
    if (!Number.isInteger(maxPermits) || maxPermits < 1) {
      throw new Error(`Semaphore maxPermits must be a positive integer (got ${maxPermits})`);
    }
    this.maxPermits = maxPermits;
    this.permits = maxPermits;
  }

  get inFlight(): number {
    return this.maxPermits - this.permits;
  }

  get queueDepth(): number {
    return this.waiters.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new HandrailError("EDGE_UNAVAILABLE", "Semaphore acquisition aborted");
    }
    if (this.permits > 0) {
      this.permits -= 1;
      return this.createRelease();
    }
    await new Promise<void>((resolve, reject) => {
      const onWake = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(onWake);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new HandrailError("EDGE_UNAVAILABLE", "Semaphore acquisition aborted"));
      };
      this.waiters.push(onWake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    return this.createRelease();
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.permits = Math.min(this.maxPermits, this.permits + 1);
      }
    };
  }
}

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  halfOpenMaxProbes?: number;
  now?: () => Date;
}

/**
 * Three-state circuit breaker isolating Control Plane, Target DB, and Connector failures.
 */
export class CircuitBreaker {
  private readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly halfOpenMaxProbes: number;
  private readonly now: () => Date;

  private state: CircuitState = "closed";
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private halfOpenProbes = 0;

  constructor(opts: CircuitBreakerOptions) {
    this.name = opts.name;
    this.failureThreshold = opts.failureThreshold ?? 5;
    this.resetTimeoutMs = opts.resetTimeoutMs ?? 15_000;
    this.halfOpenMaxProbes = opts.halfOpenMaxProbes ?? 1;
    this.now = opts.now ?? (() => new Date());
  }

  getState(): CircuitState {
    if (this.state === "open" && this.openedAtMs !== null) {
      if (this.now().getTime() - this.openedAtMs >= this.resetTimeoutMs) {
        this.state = "half_open";
        this.halfOpenProbes = 0;
      }
    }
    return this.state;
  }

  canExecute(): boolean {
    const st = this.getState();
    if (st === "closed") return true;
    if (st === "open") return false;
    return this.halfOpenProbes < this.halfOpenMaxProbes;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.canExecute()) {
      throw new HandrailError("EDGE_UNAVAILABLE", `Circuit breaker '${this.name}' is open`);
    }
    const isHalfOpen = this.getState() === "half_open";
    if (isHalfOpen) {
      this.halfOpenProbes += 1;
    }
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }

  recordSuccess(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.halfOpenProbes = 0;
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === "half_open" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "open";
      this.openedAtMs = this.now().getTime();
      this.halfOpenProbes = 0;
    }
  }
}

/**
 * Full-jitter exponential backoff to avoid thundering herds after Control Plane or DB restarts.
 */
export function computeFullJitterBackoffMs(
  attempt: number,
  baseMs = 200,
  maxMs = 15_000,
  rng: () => number = Math.random
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, Math.min(20, attempt))));
  return Math.max(10, Math.floor(rng() * exp));
}
```


## FILE: `packages/edge-gateway/tests/edge-gateway.test.ts`

- Blob SHA: `207a066065c4763792b6a35f46626b97c51c4b468dec8c5169b06640fef9ce5c`
- Characters: 19183

```typescript
import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EdgeTaskAssignment, SignedApprovalArtifact } from "@handrail/contracts";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { createSqliteAdapter, openSqliteConnection } from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "../src/index.js";
import { TestFaultInjector } from "../../../tests/support/failpoints.js";
import { MutableTestClock } from "../../../tests/support/clock.js";

const root = resolve(import.meta.dirname, "../../..");

describe("@handrail/edge-gateway-core (M2-07)", () => {
  const keys = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const rotatedKeys = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const tenantId = randomUUID();
  const envId = randomUUID();
  const edgeId = randomUUID();
  const agentId = randomUUID();
  const preimageKey = randomBytes(32);

  const registry = new ActionRegistry();
  const customerDef = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

  let targetDb: ReturnType<typeof openSqliteConnection> | null = null;
  let localStore: EdgeLocalStore | null = null;

  afterEach(() => {
    localStore?.close();
    localStore = null;
    targetDb?.close();
    targetDb = null;
  });

  function setupGateway(
    clock: MutableTestClock,
    fault?: TestFaultInjector,
    revokedAgentIds: string[] = [],
    shadowOnly = false
  ) {
    targetDb = openSqliteConnection(":memory:");
    targetDb.exec(readFileSync(resolve(root, "db/target/002_customers_sqlite.sql"), "utf8"));
    targetDb.exec(
      `INSERT INTO customers VALUES ('cus_101', 'Acme', 'standard', 'alice@acme.test', '555-0101', 'pm_101', 1, '2026-12-25T09:00:00Z');`
    );

    const adapter = createSqliteAdapter(targetDb);
    localStore = new EdgeLocalStore(":memory:");
    const completed: EdgeWorkCompletionPayload[] = [];

    const unsignedBundle = {
      schema_version: 1 as const,
      tenant_id: tenantId,
      environment_id: envId,
      bundle_version: 1,
      issued_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 3600_000).toISOString(),
      kill_switch_active: false,
      revoked_agent_ids: revokedAgentIds,
      action_definitions: [customerDef],
      policy_versions: [
        {
          schema_version: 1,
          policy_id: "pol-1",
          version: 1,
          environment: "staging",
          valid_until: "2099-01-01T00:00:00Z",
          default_decision: "deny",
          rules: [
            {
              action: "customer.set_support_tier",
              decision: "require_approval",
              approver_role: "reviewer",
              approval_ttl_seconds: 900,
            },
          ],
        },
      ],
      kid: "k1",
    };
    const bundle: SignedPolicyBundle = {
      ...unsignedBundle,
      signature: signEnvelope<SignedPolicyBundle>(unsignedBundle, keys.privateKey),
    };

    const client: EdgeControlPlaneClient = {
      async getKeys() {
        return { k1: keys.publicKey, k2: rotatedKeys.publicKey };
      },
      async fetchCurrentBundle() {
        return bundle;
      },
      async heartbeat() {
        return {
          kill_switch_active: false,
          latest_bundle_version: 1,
          revoked_agent_ids: [],
          server_time: clock.nowIso(),
        };
      },
      async claimWork() {
        return null;
      },
      async completeWork(p) {
        completed.push(p);
      },
    };

    const gateway = new EdgeGateway({
      config: {
        edgeId,
        tenantId,
        environmentId: envId,
        environmentName: "staging",
        shadowOnly,
        policyBundleMaxAgeSeconds: 300,
        preimageKeyId: "aes-k1",
        preimageKeysById: { "aes-k1": preimageKey },
      },
      client,
      adapters: { crm_primary: adapter },
      localStore,
      now: () => clock.nowDate(),
      faultInjector: fault,
    });

    return { gateway, adapter, completed };
  }

  function makeSignedAssignment(
    clock: MutableTestClock,
    params: {
      taskType: "PREVIEW" | "APPLY" | "UNDO" | "RECONCILE";
      proposalId: string;
      agentId?: string;
      targetEdgeId?: string;
      targetSetDigest?: string;
      previewDigest?: string;
      kid?: string;
      privKey?: string;
      nonce?: string;
      approvalArtifact?: SignedApprovalArtifact;
      agentId?: string;
      targetEdgeId?: string;
    }
  ): EdgeTaskAssignment {
    const kid = params.kid ?? "k1";
    const privKey = params.privKey ?? keys.privateKey;
    const unsigned = {
      schema_version: 1 as const,
      edge_id: params.targetEdgeId ?? edgeId,
      message_id: randomUUID(),
      nonce: params.nonce ?? randomUUID(),
      lease_id: randomUUID(),
      epoch: 1,
      task_type: params.taskType,
      expires_at: new Date(clock.nowMs() + 60_000).toISOString(),
      proposal: {
        proposal_id: params.proposalId,
        agent_id: params.agentId ?? agentId,
        revision: 1,
        tenant_id: tenantId,
        environment_id: envId,
        action: "customer.set_support_tier",
        action_version: 1,
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        request_digest: "req-1",
        policy_version: 1,
        policy_digest: "pol-d-1",
        ...(params.targetSetDigest ? { target_set_digest: params.targetSetDigest } : {}),
        ...(params.previewDigest ? { preview_digest: params.previewDigest } : {}),
        ...(params.approvalArtifact ? { approval_artifact: params.approvalArtifact } : {}),
      },
      kid,
    };
    return {
      ...unsigned,
      signature: signEnvelope<EdgeTaskAssignment>(unsigned, privKey),
    };
  }

  it("blocks replay nonces, stale cached bundles, and bad signatures", async () => {
    const clock = new MutableTestClock();
    const { gateway } = setupGateway(clock);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const a1 = makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid, nonce: "fixed-nonce" });
    const res1 = await gateway.executeAssignment(a1);
    expect(res1.outcome).toBe("PREVIEW_OK");
    expect(JSON.stringify(res1.redacted_diff)).not.toContain("alice@acme.test");
    expect(JSON.stringify(res1.redacted_diff)).not.toContain("pm_101");

    // Replay same nonce -> rejected fail-closed
    const resReplay = await gateway.executeAssignment(a1);
    expect(resReplay.outcome).toBe("FAILED");
    expect(resReplay.error_code).toBe("STATE_CONFLICT");

    // Advance clock past POLICY_BUNDLE_MAX_AGE_SECONDS (300s) -> fails closed
    clock.advanceByMs(301_000);
    const a2 = makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid });
    const resStaleBundle = await gateway.executeAssignment(a2);
    expect(resStaleBundle.outcome).toBe("FAILED");
    expect(resStaleBundle.error_code).toBe("POLICY_UNAVAILABLE");
  });

  it("supports kid key rotation, outbox buffering across disconnect (T21), and encrypted undo", async () => {
    const clock = new MutableTestClock();
    const fault = new TestFaultInjector();
    const { gateway, completed } = setupGateway(clock, fault);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const previewRes = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(previewRes.outcome).toBe("PREVIEW_OK");

    const unsignedArtifact = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: pid,
      tenant_id: tenantId,
      environment_id: envId,
      action_name: "customer.set_support_tier",
      action_version: 1,
      policy_version: 1,
      proposal_digest: "req-1",
      preview_digest: previewRes.preview_digest!,
      target_set_digest: previewRes.target_set_digest!,
      reviewer_subject_id: "rev-1",
      approved_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 300_000).toISOString(),
      nonce: randomUUID(),
      kid: "k2",
    };
    const artifact: SignedApprovalArtifact = {
      ...unsignedArtifact,
      signature: signEnvelope<SignedApprovalArtifact>(unsignedArtifact, rotatedKeys.privateKey),
    };

    // Simulate CP unreachable right when flushing completion outbox (T21)
    fault.injectOnce("control_plane_unreachable", () => {
      throw new Error("Network down");
    });

    const applyRes = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: previewRes.target_set_digest,
        previewDigest: previewRes.preview_digest,
        kid: "k2",
        privKey: rotatedKeys.privateKey,
        approvalArtifact: artifact,
      })
    );
    expect(applyRes.outcome).toBe("APPLIED");
    // Outbox failed to deliver while CP unreachable; nothing lost!
    expect(completed).toHaveLength(1); // only preview so far

    const flushed = await gateway.flushOutbox();
    expect(flushed).toBe(1);
    expect(completed).toHaveLength(2);
    expect(completed[1].outcome).toBe("APPLIED");

    // Conditional undo decrypts AES-256-GCM preimage and restores prior value
    const undoRes = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "UNDO", proposalId: pid })
    );
    expect(undoRes.outcome).toBe("UNDONE");
  });
  it("retains the encrypted preimage when the target commits but the edge loses the response (T19)", async () => {
    const clock = new MutableTestClock();
    const fault = new TestFaultInjector();
    const { gateway } = setupGateway(clock, fault);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const preview = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(preview.outcome).toBe("PREVIEW_OK");

    const unsignedArtifact = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: pid,
      tenant_id: tenantId,
      environment_id: envId,
      action_name: "customer.set_support_tier",
      action_version: 1,
      policy_version: 1,
      proposal_digest: "req-1",
      preview_digest: preview.preview_digest!,
      target_set_digest: preview.target_set_digest!,
      reviewer_subject_id: "rev-1",
      approved_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 300_000).toISOString(),
      nonce: randomUUID(),
      kid: "k1",
    };
    const artifact: SignedApprovalArtifact = {
      ...unsignedArtifact,
      signature: signEnvelope<SignedApprovalArtifact>(unsignedArtifact, keys.privateKey),
    };

    fault.injectOnce("after_db_commit_before_sync", () => {
      throw new Error("simulated edge response loss after target commit");
    });

    const uncertain = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
        approvalArtifact: artifact,
      })
    );
    expect(uncertain.outcome).toBe("RECONCILIATION_REQUIRED");

    // The target did commit, and the undo material must survive the lost response.
    const changed = targetDb!.prepare("SELECT support_tier FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
    };
    expect(changed.support_tier).toBe("priority");

    const preimage = localStore!.loadDecryptedPreimage(
      tenantId,
      pid,
      { "aes-k1": preimageKey },
      clock.nowDate()
    );
    expect(preimage.rows).toHaveLength(1);
    expect(preimage.rows[0].beforeValues.support_tier).toBe("standard");
    expect(preimage.rows[0].appliedValues.support_tier).toBe("priority");

    // A retry resolves from the durable target receipt; it does not apply twice.
    const recovered = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
        approvalArtifact: artifact,
      })
    );
    expect(recovered.outcome).toBe("APPLIED");
    expect(recovered.receipt?.proposalId).toBe(pid);
    const afterRetry = targetDb!.prepare("SELECT support_tier FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
    };
    expect(afterRetry.support_tier).toBe("priority");
  });

  it("rejects assignments addressed to another edge and assignments from revoked agents", async () => {
    const clock = new MutableTestClock();
    const wrongEdgeGateway = setupGateway(clock);
    await wrongEdgeGateway.gateway.refreshBundle();
    const wrongEdgeAssignment = makeSignedAssignment(clock, {
      taskType: "PREVIEW",
      proposalId: randomUUID(),
      targetEdgeId: randomUUID(),
    });
    const wrongEdgeResult = await wrongEdgeGateway.gateway.executeAssignment(wrongEdgeAssignment);
    expect(wrongEdgeResult.outcome).toBe("FAILED");
    expect(wrongEdgeResult.error_code).toBe("FORBIDDEN");

    const revokedGateway = setupGateway(clock, undefined, [agentId]);
    await revokedGateway.gateway.refreshBundle();
    const revokedAssignment = makeSignedAssignment(clock, {
      taskType: "PREVIEW",
      proposalId: randomUUID(),
    });
    const revokedResult = await revokedGateway.gateway.executeAssignment(revokedAssignment);
    expect(revokedResult.outcome).toBe("FAILED");
    expect(revokedResult.error_code).toBe("FORBIDDEN");
  });

  it("persists a monotonic policy bundle watermark and rejects rollback or same-version substitution", () => {
    const store = new EdgeLocalStore(":memory:");
    try {
      store.acceptBundleWatermark(4, "digest-v4");
      expect(store.getBundleWatermark()).toEqual({ bundleVersion: 4, bundleDigest: "digest-v4" });
      expect(() => store.acceptBundleWatermark(3, "digest-v3")).toThrow(/rollback/i);
      expect(() => store.acceptBundleWatermark(4, "different-digest")).toThrow(/conflicting/i);
      expect(store.getBundleWatermark()).toEqual({ bundleVersion: 4, bundleDigest: "digest-v4" });
      store.acceptBundleWatermark(5, "digest-v5");
      expect(store.getBundleWatermark()).toEqual({ bundleVersion: 5, bundleDigest: "digest-v5" });
    } finally {
      store.close();
    }
  });

  it("marks a proposal STALE when a hidden concurrency token changes after review without reading PII", async () => {
    const clock = new MutableTestClock();
    const { gateway } = setupGateway(clock);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const preview = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(preview.outcome).toBe("PREVIEW_OK");

    const unsignedArtifact = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: pid,
      tenant_id: tenantId,
      environment_id: envId,
      action_name: "customer.set_support_tier",
      action_version: 1,
      policy_version: 1,
      proposal_digest: "req-1",
      preview_digest: preview.preview_digest!,
      target_set_digest: preview.target_set_digest!,
      reviewer_subject_id: "rev-1",
      approved_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 300_000).toISOString(),
      nonce: randomUUID(),
      kid: "k1",
    };
    const artifact: SignedApprovalArtifact = {
      ...unsignedArtifact,
      signature: signEnvelope<SignedApprovalArtifact>(unsignedArtifact, keys.privateKey),
    };

    // Row version is a declared concurrency column hidden from display_columns;
    // incrementing it after review must invalidate approval with STALE without fetching PII.
    targetDb!.prepare("UPDATE customers SET version = version + 1 WHERE customer_id = ?").run("cus_101");

    const apply = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
        approvalArtifact: artifact,
      })
    );
    expect(apply.outcome).toBe("STALE");

    const row = targetDb!.prepare("SELECT support_tier, version FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
      version: number;
    };
    expect(row.support_tier).toBe("standard");
    expect(row.version).toBe(2);
  });

  it("refuses APPLY and UNDO locally with FORBIDDEN when configured with shadowOnly=true", async () => {
    const clock = new MutableTestClock();
    const { gateway } = setupGateway(clock, undefined, [], true);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const preview = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(preview.outcome).toBe("PREVIEW_OK");

    const applyAttempt = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
      })
    );
    expect(applyAttempt.outcome).toBe("FAILED");
    expect(applyAttempt.error_code).toBe("FORBIDDEN");

    const undoAttempt = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "UNDO", proposalId: pid })
    );
    expect(undoAttempt.outcome).toBe("FAILED");
    expect(undoAttempt.error_code).toBe("FORBIDDEN");

    const row = targetDb!.prepare("SELECT support_tier FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
    };
    expect(row.support_tier).toBe("standard");
  });

  it("persists agent revocation across Edge Gateway restart", () => {
    const clock = new MutableTestClock();
    const dir = mkdtempSync(join(tmpdir(), "handrail-edge-revocation-"));
    const storePath = join(dir, "edge.sqlite");
    let store: EdgeLocalStore | null = null;
    let reopened: EdgeLocalStore | null = null;
    try {
      store = new EdgeLocalStore(storePath);
      store.persistAgentRevocation(agentId, clock.nowIso());
      expect(store.listRevokedAgentIds()).toEqual([agentId]);
      store.close();
      store = null;

      reopened = new EdgeLocalStore(storePath);
      // A restarted edge retains revocation even if a later heartbeat or bundle
      // no longer lists the old principal.
      expect(reopened.listRevokedAgentIds()).toEqual([agentId]);
    } finally {
      store?.close();
      reopened?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

});
```


## FILE: `packages/edge-gateway/tests/pool.test.ts`

- Blob SHA: `c441e7faa64b47b616e3488534ad0b72a0183a526779881314086ad0a1c7542b`
- Characters: 1969

```typescript
import { describe, expect, it } from "vitest";
import { CircuitBreaker, computeFullJitterBackoffMs, Semaphore } from "../src/resilience.js";

describe("@handrail/edge-gateway-core resilience primitives (Fix D5)", () => {
  it("Semaphore enforces strict upper bound on concurrent executions", async () => {
    const sem = new Semaphore(3);
    let current = 0;
    let peak = 0;

    await Promise.all(
      Array.from({ length: 12 }, () =>
        sem.run(async () => {
          current += 1;
          if (current > peak) peak = current;
          await new Promise((r) => setTimeout(r, 15));
          current -= 1;
        })
      )
    );

    expect(peak).toBe(3);
    expect(sem.inFlight).toBe(0);
    expect(sem.queueDepth).toBe(0);
  });

  it("CircuitBreaker trips open on consecutive failures and recovers via half-open probe", async () => {
    let nowMs = 1_000;
    const cb = new CircuitBreaker({
      name: "target-db",
      failureThreshold: 3,
      resetTimeoutMs: 5_000,
      now: () => new Date(nowMs),
    });

    for (let i = 0; i < 3; i += 1) {
      await expect(
        cb.execute(async () => {
          throw new Error("db down");
        })
      ).rejects.toThrow("db down");
    }
    expect(cb.getState()).toBe("open");
    await expect(cb.execute(async () => "should-not-run")).rejects.toThrow(/Circuit breaker 'target-db' is open/);

    // Advance past reset timeout -> half-open probe succeeds -> closed
    nowMs += 6_000;
    expect(cb.getState()).toBe("half_open");
    const res = await cb.execute(async () => "recovered");
    expect(res).toBe("recovered");
    expect(cb.getState()).toBe("closed");
  });

  it("computeFullJitterBackoffMs stays strictly bounded", () => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const delay = computeFullJitterBackoffMs(attempt, 100, 5000, () => 0.99);
      expect(delay).toBeGreaterThanOrEqual(10);
      expect(delay).toBeLessThanOrEqual(5000);
    }
  });
});
```


## FILE: `packages/edge-gateway/tsconfig.json`

- Blob SHA: `5ffb9a5bbbb9cce7948d512dbeb4214a3f578585f2aa07349205516eedc2788c`
- Characters: 366

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/evidence/package.json`

- Blob SHA: `4dd1aa5e367d290b9b0fc3762b5b2ecd0bf92482c3afdd2961c76fbec9cc51be`
- Characters: 603

```json
{
  "name": "@handrail/evidence",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/contracts": "workspace:*"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/evidence/src/index.ts`

- Blob SHA: `db9454a7f59653b844aae3966c3a201e11637d1dddec945a9c18aa3161b3c94d`
- Characters: 7724

```typescript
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
```


## FILE: `packages/evidence/tests/evidence.test.ts`

- Blob SHA: `5fea530be2f85dcd426982801c3951677da5a37705c4829e20d5ccca033a62b3`
- Characters: 2979

```typescript
import { describe, expect, it } from "vitest";
import type { ActionEvent } from "@handrail/contracts";
import {
  buildEventChain,
  computeDigest,
  createCheckpoint,
  verifyCheckpoint,
  verifyEventChain,
} from "../src/index.js";

function sampleEvents(): ActionEvent[] {
  const raw: ActionEvent[] = [
    {
      organizationId: "00000000-0000-0000-0000-000000000001",
      actionId: "00000000-0000-0000-0000-000000000002",
      seq: 1,
      eventType: "action.proposed",
      payload: { nested: { b: 2, a: 1 } },
      createdAt: "2026-12-25T00:00:00.000Z",
    },
    {
      organizationId: "00000000-0000-0000-0000-000000000001",
      actionId: "00000000-0000-0000-0000-000000000002",
      seq: 2,
      eventType: "action.approved",
      payload: { reviewer: "rev-1" },
      createdAt: "2026-12-25T00:01:00.000Z",
    },
  ];
  const chain = buildEventChain(raw);
  return raw.map((ev, idx) => ({
    ...ev,
    prevDigest: chain[idx].prevDigest ?? undefined,
    eventDigest: chain[idx].eventDigest,
  }));
}

describe("@handrail/evidence", () => {
  it("computes deterministic digests across nested object key orders", () => {
    expect(computeDigest({ a: 1, b: { y: 2, x: 3 } })).toBe(
      computeDigest({ b: { x: 3, y: 2 }, a: 1 })
    );
    expect(computeDigest({ b: { x: 3, y: 2 }, a: 1 })).not.toBe(
      computeDigest({ b: { x: 99, y: 2 }, a: 1 })
    );
  });

  it("detects chain tampering and missing digests", () => {
    const events = sampleEvents();
    expect(verifyEventChain(events)).toEqual({ valid: true });

    const tamperedPayload = events.map((ev, i) =>
      i === 0 ? { ...ev, payload: { nested: { b: 999, a: 1 } } } : ev
    );
    expect(verifyEventChain(tamperedPayload)).toEqual({ valid: false, brokenAt: 1 });

    const missingDigest = events.map((ev, i) => (i === 1 ? { ...ev, eventDigest: undefined } : ev));
    expect(verifyEventChain(missingDigest)).toEqual({ valid: false, brokenAt: 2 });
  });

  it("verifies checkpoint HMAC signatures and detects forged or modified anchors", () => {
    const secret = "operator-checkpoint-secret";
    const events = sampleEvents();
    const chain = buildEventChain(events);
    const checkpoint = createCheckpoint(chain, 2, secret, "s3://audit/cp-2.json");
    expect(checkpoint).not.toBeNull();
    if (!checkpoint) return;

    expect(verifyCheckpoint(chain, checkpoint, secret)).toEqual({ status: "verified" });
    expect(verifyCheckpoint(chain, checkpoint, "wrong-secret").status).toBe("invalid_signature");

    const forged = { ...checkpoint, hmac: "0".repeat(64) };
    expect(verifyCheckpoint(chain, forged, secret).status).toBe("invalid_signature");

    const truncatedChain = chain.slice(0, 1);
    expect(verifyCheckpoint(truncatedChain, checkpoint, secret).status).toBe("missing_anchor");

    const cpAt1 = createCheckpoint(chain, 1, secret, "s3://audit/cp-1.json")!;
    expect(verifyCheckpoint(chain, cpAt1, secret).status).toBe("unverified_tail");
  });
});
```


## FILE: `packages/evidence/tsconfig.json`

- Blob SHA: `7822a8211494b5787e05f2c1a0d8bc445da46e3b64cd6c747ff919ae71bd55ac`
- Characters: 383

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/mcp-server/package.json`

- Blob SHA: `aa5d607cd951e6a838d147497232aaabc47f9c63bb85bb46e1cfbea1623d9389`
- Characters: 640

```json
{
  "name": "@handrail/mcp-server",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "@handrail/action-contracts": "workspace:*",
    "@handrail/contracts": "workspace:*",
    "@handrail/sdk": "workspace:*",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/mcp-server/src/index.ts`

- Blob SHA: `5a3b4a2e5252980ae3fb4a69f2b4090c27f6fe2d903ec3cde9db36f6bd2509f1`
- Characters: 57

```typescript
export * from "./oauth.js";
export * from "./server.js";
```


## FILE: `packages/mcp-server/src/oauth.ts`

- Blob SHA: `7bdb4f67501694469b536f26e6db9bf337568bd81de7558d662a8143bae6e94b`
- Characters: 8421

```typescript
import { createHash, createPublicKey, createVerify, timingSafeEqual, verify as cryptoVerify } from "node:crypto";

/**
 * OAuth 2.1 + RFC 8707 Resource Indicator, PKCE & dynamic JWKS key discovery/rotation
 * for Handrail Streamable HTTP MCP Transport.
 */

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
  bearer_methods_supported: ["header"];
}

export interface VerifiedMcpToken {
  sub: string;
  aud: string;
  scopes: string[];
  expiresAtMs: number;
}

export interface OAuthVerifierConfig {
  expectedResource: string;
  authorizationServers: string[];
  scopesSupported?: string[];
  publicKeysByKid?: Record<string, string>;
  jwksUri?: string;
  jwksCacheTtlMs?: number;
  fetchImpl?: typeof fetch;
  staticTokens?: Record<string, VerifiedMcpToken>;
  allowedOrigins?: string[];
  maxConcurrentRequests?: number;
  maxConcurrentPerSession?: number;
  now?: () => Date;
  maxRequestBytes?: number;
}

export class DynamicJwksResolver {
  private cachedKeys: Record<string, string> = {};
  private fetchedAtMs = 0;

  constructor(
    private readonly jwksUri: string,
    private readonly ttlMs = 300_000,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date()
  ) {}

  async getPublicKeyPem(kid: string): Promise<string | undefined> {
    const expired = this.now().getTime() - this.fetchedAtMs >= this.ttlMs;
    if (!expired && this.cachedKeys[kid]) {
      return this.cachedKeys[kid];
    }
    await this.refresh();
    return this.cachedKeys[kid];
  }

  async refresh(): Promise<void> {
    const res = await this.fetchImpl(this.jwksUri, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return;
    const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
    const next: Record<string, string> = {};
    for (const jwk of body.keys ?? []) {
      if (typeof jwk.kid !== "string") continue;
      try {
        const keyObj = createPublicKey({ key: jwk as never, format: "jwk" });
        next[jwk.kid] = keyObj.export({ type: "spki", format: "pem" }).toString();
      } catch {
        // Skip unsupported JWK entries cleanly
      }
    }
    this.cachedKeys = next;
    this.fetchedAtMs = this.now().getTime();
  }
}

export async function verifyMcpAccessTokenAsync(
  rawToken: string,
  requiredScope: string,
  cfg: OAuthVerifierConfig,
  jwksResolver?: DynamicJwksResolver
): Promise<
  { ok: true; principal: VerifiedMcpToken } | { ok: false; status: 401 | 403; error: string; description: string }
> {
  if (!jwksResolver || cfg.staticTokens?.[rawToken]) {
    return verifyMcpAccessToken(rawToken, requiredScope, cfg);
  }
  const parts = rawToken.split(".");
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: "invalid_token", description: "Malformed Bearer JWT" };
  }
  let kid: string | undefined;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { kid?: string };
    kid = header.kid;
  } catch {
    return { ok: false, status: 401, error: "invalid_token", description: "Malformed Bearer JWT header" };
  }
  const mergedKeys: Record<string, string> = { ...(cfg.publicKeysByKid ?? {}) };
  if (kid && !mergedKeys[kid]) {
    const discovered = await jwksResolver.getPublicKeyPem(kid);
    if (discovered) mergedKeys[kid] = discovered;
  }
  return verifyMcpAccessToken(rawToken, requiredScope, { ...cfg, publicKeysByKid: mergedKeys });
}

export function buildProtectedResourceMetadata(cfg: OAuthVerifierConfig): ProtectedResourceMetadata {
  return {
    resource: cfg.expectedResource,
    authorization_servers: cfg.authorizationServers,
    scopes_supported: cfg.scopesSupported ?? ["handrail:read", "handrail:propose", "handrail:apply", "handrail:undo"],
    bearer_methods_supported: ["header"],
  };
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  const computed = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(expectedChallenge, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildWwwAuthenticateHeader(resourceMetadataUrl: string, error?: string, errorDesc?: string): string {
  const parts = [`Bearer resource_metadata="${resourceMetadataUrl}"`];
  if (error) parts.push(`error="${error}"`);
  if (errorDesc) parts.push(`error_description="${errorDesc.replace(/"/g, "'")}"`);
  return parts.join(", ");
}

/**
 * Verifies an OAuth 2.1 access token (EdDSA/RS256 JWT or registered static token) and
 * enforces RFC 8707 exact `aud` / `resource` match plus expiry and scope.
 */
export function verifyMcpAccessToken(
  rawToken: string,
  requiredScope: string,
  cfg: OAuthVerifierConfig
): { ok: true; principal: VerifiedMcpToken } | { ok: false; status: 401 | 403; error: string; description: string } {
  const nowMs = (cfg.now ? cfg.now() : new Date()).getTime();
  let claims: VerifiedMcpToken;

  if (cfg.staticTokens && cfg.staticTokens[rawToken]) {
    claims = cfg.staticTokens[rawToken];
  } else {
    const parts = rawToken.split(".");
    if (parts.length !== 3) {
      return { ok: false, status: 401, error: "invalid_token", description: "Malformed Bearer JWT" };
    }
    try {
      const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
        alg?: string;
        kid?: string;
      };
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
        sub?: string;
        iss?: string;
        aud?: string | string[];
        scope?: string;
        exp?: number;
        nbf?: number;
        iat?: number;
      };
      const key = header.kid ? cfg.publicKeysByKid?.[header.kid] : undefined;
      if (!key) {
        return { ok: false, status: 401, error: "invalid_token", description: "Unknown signing key id" };
      }
      const signingInput = `${parts[0]}.${parts[1]}`;
      const sig = Buffer.from(parts[2], "base64url");
      let validSig = false;
      if (header.alg === "EdDSA") {
        validSig = cryptoVerify(null, Buffer.from(signingInput, "utf8"), key, sig);
      } else if (header.alg === "RS256") {
        validSig = createVerify("RSA-SHA256").update(signingInput).verify(key, sig);
      }
      if (!validSig) {
        return { ok: false, status: 401, error: "invalid_token", description: "Invalid JWT signature" };
      }
      const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (
        !payload.sub ||
        !payload.iss ||
        !cfg.authorizationServers.includes(payload.iss) ||
        !audiences.includes(cfg.expectedResource) ||
        typeof payload.exp !== "number" ||
        !Number.isFinite(payload.exp)
      ) {
        return { ok: false, status: 401, error: "invalid_token", description: "Missing or invalid issuer, audience, subject, or expiry claim" };
      }
      if (
        (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || nowMs < payload.nbf * 1000)) ||
        (payload.iat !== undefined && (!Number.isFinite(payload.iat) || payload.iat * 1000 > nowMs + 60_000))
      ) {
        return { ok: false, status: 401, error: "invalid_token", description: "Token is not yet valid or has an invalid issued-at time" };
      }
      claims = {
        sub: payload.sub,
        aud: cfg.expectedResource,
        scopes: typeof payload.scope === "string" ? payload.scope.split(/\s+/).filter(Boolean) : [],
        expiresAtMs: payload.exp * 1000,
      };
    } catch {
      return { ok: false, status: 401, error: "invalid_token", description: "Unparseable Bearer JWT" };
    }
  }

  if (nowMs >= claims.expiresAtMs) {
    return { ok: false, status: 401, error: "invalid_token", description: "Access token expired" };
  }
  if (claims.aud !== cfg.expectedResource) {
    return { ok: false, status: 403, error: "insufficient_scope", description: "RFC 8707 resource/audience mismatch" };
  }
  if (requiredScope && !claims.scopes.includes(requiredScope)) {
    return { ok: false, status: 403, error: "insufficient_scope", description: `Missing required scope '${requiredScope}'` };
  }
  return { ok: true, principal: claims };
}
```


## FILE: `packages/mcp-server/src/server.ts`

- Blob SHA: `991ba94919f744744303026c98b2572933dc6da94ee21064e01205b6f154e722`
- Characters: 21018

```typescript
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { z } from "zod";
import { HandrailError } from "@handrail/contracts";
import { HandrailSdkError, type AllowedActionDescriptor, type HandrailClient } from "@handrail/sdk";
import {
  buildProtectedResourceMetadata,
  buildWwwAuthenticateHeader,
  DynamicJwksResolver,
  verifyMcpAccessTokenAsync,
  type OAuthVerifierConfig,
} from "./oauth.js";

/**
 * Handrail MCP Server (Handbook §7.4 & ADR-004).
 *
 * Exposes STRICTLY 5 tools:
 *   1. list_allowed_actions
 *   2. propose_change
 *   3. get_change_status
 *   4. apply_change
 *   5. request_undo
 *
 * Never exposes approve, reject, run_sql, publish_policy, kill_switch, or get_secrets.
 */

export const MCP_TOOL_NAMES = [
  "list_allowed_actions",
  "propose_change",
  "get_change_status",
  "apply_change",
  "request_undo",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

const ListAllowedSchema = z.object({ environment: z.string().min(1) }).strict();
const ProposeChangeSchema = z
  .object({
    action_name: z.string().min(1),
    action_version: z.number().int().positive().optional(),
    environment: z.string().min(1),
    parameters: z.record(z.unknown()),
    reason: z.string().max(2000).default(""),
    mode: z.enum(["shadow", "live"]).default("shadow"),
    idempotency_key: z.string().min(1),
  })
  .strict();
const GetChangeStatusSchema = z.object({ proposal_id: z.string().uuid() }).strict();
const ApplyChangeSchema = z.object({ proposal_id: z.string().uuid() }).strict();
const RequestUndoSchema = z.object({ proposal_id: z.string().uuid(), reason: z.string().min(1).max(1000) }).strict();

const TOOL_REQUIRED_SCOPE: Record<McpToolName, string> = {
  list_allowed_actions: "handrail:read",
  propose_change: "handrail:propose",
  get_change_status: "handrail:read",
  apply_change: "handrail:apply",
  request_undo: "handrail:undo",
};

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface HandrailMcpOptions {
  client: HandrailClient;
  environment?: string;
  serverName?: string;
  serverVersion?: string;
  undoClient?: HandrailClient;
}

export interface McpExecutionContext {
  /** Must be resolved from the verified OAuth subject to a principal-scoped Handrail credential. */
  client: HandrailClient;
  /** Optional reviewer-scoped credential. Never fall back to the process-wide credential over HTTP. */
  undoClient?: HandrailClient;
}

export type McpPrincipalClientResolver = (principal: {
  sub: string;
  aud: string;
  scopes: string[];
  expiresAtMs: number;
}) => McpExecutionContext | null;

export class HandrailMcpCore {
  private readonly client: HandrailClient;
  private readonly undoClient?: HandrailClient;
  private readonly defaultEnv?: string;
  private readonly serverName: string;
  private readonly serverVersion: string;

  constructor(opts: HandrailMcpOptions) {
    this.client = opts.client;
    this.undoClient = opts.undoClient;
    this.defaultEnv = opts.environment;
    this.serverName = opts.serverName ?? "handrail-mcp-server";
    this.serverVersion = opts.serverVersion ?? "0.1.0";
  }

  getToolDescriptors(allowedActions?: AllowedActionDescriptor[]) {
    const actionHint =
      allowedActions && allowedActions.length > 0
        ? ` Registered actions: ${allowedActions.map((a) => `${a.action}@v${a.version}`).join(", ")}.`
        : "";

    return [
      {
        name: "list_allowed_actions",
        description: "List registered database actions and typed schemas allowed for this agent.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["environment"],
          properties: {
            environment: { type: "string", description: "Target environment name (e.g., staging, production)." },
          },
        },
      },
      {
        name: "propose_change",
        description: `Submit a typed change proposal for preview, deterministic policy evaluation, and human approval.${actionHint}`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["action_name", "environment", "parameters", "idempotency_key"],
          properties: {
            action_name: { type: "string" },
            action_version: { type: "integer", minimum: 1 },
            environment: { type: "string" },
            parameters: { type: "object" },
            reason: { type: "string" },
            mode: { type: "string", enum: ["shadow", "live"], default: "shadow" },
            idempotency_key: { type: "string", minLength: 1 },
          },
        },
      },
      {
        name: "get_change_status",
        description: "Retrieve current lifecycle state, redacted preview diff, and approval status of a proposal.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["proposal_id"],
          properties: {
            proposal_id: { type: "string", format: "uuid" },
          },
        },
      },
      {
        name: "apply_change",
        description: "Dispatch an APPROVED change proposal to the customer-side Edge Execution Gateway.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["proposal_id"],
          properties: {
            proposal_id: { type: "string", format: "uuid" },
          },
        },
      },
      {
        name: "request_undo",
        description: "Request conditional undo of an APPLIED change proposal (requires reviewer-scoped credentials).",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["proposal_id", "reason"],
          properties: {
            proposal_id: { type: "string", format: "uuid" },
            reason: { type: "string", minLength: 1 },
          },
        },
      },
    ];
  }

  getRequiredScope(req: JsonRpcRequest): string {
    if (req.method !== "tools/call") {
      return "handrail:read";
    }
    const name = (req.params?.name as string | undefined) ?? "";
    return TOOL_REQUIRED_SCOPE[name as McpToolName] ?? "handrail:read";
  }

  async handleRpc(req: JsonRpcRequest, executionContext?: McpExecutionContext): Promise<JsonRpcResponse | null> {
    const activeClient = executionContext?.client ?? this.client;
    const activeUndoClient = executionContext ? executionContext.undoClient : this.undoClient;
    const id = req.id ?? null;

    if (req.method === "notifications/initialized") {
      return null;
    }
    if (req.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.serverName, version: this.serverVersion },
        },
      };
    }

    if (req.method === "tools/list") {
      let allowed: AllowedActionDescriptor[] | undefined;
      if (this.defaultEnv) {
        try {
          allowed = await activeClient.listAllowedActions(this.defaultEnv);
        } catch {
          allowed = undefined;
        }
      }
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: this.getToolDescriptors(allowed) },
      };
    }

    if (req.method === "tools/call") {
      const name = req.params?.name;
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof name !== "string" || !(MCP_TOOL_NAMES as readonly string[]).includes(name)) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Tool '${String(name)}' is not permitted or does not exist` },
        };
      }

      try {
        const resultPayload = await this.executeTool(name as McpToolName, args, activeClient, activeUndoClient);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(resultPayload) }],
            structuredContent: resultPayload,
            isError: false,
          },
        };
      } catch (err) {
        const msg =
          err instanceof HandrailSdkError
            ? `[${err.code}] ${err.message}`
            : err instanceof HandrailError
            ? `[${err.code}] ${err.message}`
            : (err as Error).message;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: msg }],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unknown MCP method: ${req.method}` },
    };
  }

  private async executeTool(
    name: McpToolName,
    rawArgs: Record<string, unknown>,
    client: HandrailClient,
    undoClient?: HandrailClient
  ): Promise<unknown> {
    switch (name) {
      case "list_allowed_actions": {
        const parsed = ListAllowedSchema.parse(rawArgs);
        return { actions: await client.listAllowedActions(parsed.environment) };
      }
      case "propose_change": {
        const parsed = ProposeChangeSchema.parse(rawArgs);
        return client.proposeChange(
          {
            action_name: parsed.action_name,
            action_version: parsed.action_version,
            environment: parsed.environment,
            parameters: parsed.parameters,
            reason: parsed.reason,
            mode: parsed.mode,
          },
          { idempotencyKey: parsed.idempotency_key }
        );
      }
      case "get_change_status": {
        const parsed = GetChangeStatusSchema.parse(rawArgs);
        return client.getChangeStatus(parsed.proposal_id);
      }
      case "apply_change": {
        const parsed = ApplyChangeSchema.parse(rawArgs);
        return client.applyChange(parsed.proposal_id);
      }
      case "request_undo": {
        const parsed = RequestUndoSchema.parse(rawArgs);
        if (!undoClient) {
          throw new HandrailError(
            "FORBIDDEN",
            "Undo requires human reviewer session/credentials configured on undoClient"
          );
        }
        return undoClient.requestUndo(parsed.proposal_id, parsed.reason);
      }
    }
  }
}

export function startStdioMcpServer(core: HandrailMcpCore): { close: () => void } {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    void (async () => {
      try {
        const req = JSON.parse(trimmed) as JsonRpcRequest;
        const resp = await core.handleRpc(req);
        if (resp) {
          process.stdout.write(`${JSON.stringify(resp)}\n`);
        }
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
      }
    })();
  });
  return { close: () => rl.close() };
}

interface McpHttpSession {
  sessionId: string;
  subject: string;
  inFlight: number;
  sseStreams: Set<ServerResponse>;
  createdAtMs: number;
}

function isOriginAllowed(origin: string | undefined, allowedOrigins?: string[]): boolean {
  if (!origin) return true; // Non-browser CLI/SDK callers omit Origin
  if (allowedOrigins && allowedOrigins.length > 0) {
    return allowedOrigins.includes(origin);
  }
  try {
    const u = new URL(origin);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1";
  } catch {
    return false;
  }
}

export function createHttpMcpServer(
  core: HandrailMcpCore,
  oauth: OAuthVerifierConfig,
  resolveClientForPrincipal?: McpPrincipalClientResolver
) {
  const resourceMetadataUrl = `${oauth.expectedResource.replace(/\/$/, "")}/.well-known/oauth-protected-resource`;
  const jwksResolver = oauth.jwksUri
    ? new DynamicJwksResolver(oauth.jwksUri, oauth.jwksCacheTtlMs, oauth.fetchImpl, oauth.now)
    : undefined;
  const sessions = new Map<string, McpHttpSession>();
  let globalInFlight = 0;
  const maxGlobalInFlight = oauth.maxConcurrentRequests ?? 64;
  const maxSessionInFlight = oauth.maxConcurrentPerSession ?? 8;

  const authenticateHttp = async (
    req: IncomingMessage,
    res: ServerResponse,
    requiredScope: string
  ): Promise<{ principal: { sub: string; aud: string; scopes: string[]; expiresAtMs: number }; executionContext: McpExecutionContext } | null> => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.writeHead(401, {
        "Content-Type": "application/json",
        "WWW-Authenticate": buildWwwAuthenticateHeader(resourceMetadataUrl),
      });
      res.end(JSON.stringify({ error: "unauthorized", message: "Bearer token required" }));
      return null;
    }

    const auth = await verifyMcpAccessTokenAsync(authHeader.slice(7), requiredScope, oauth, jwksResolver);
    if (!auth.ok) {
      res.writeHead(auth.status, {
        "Content-Type": "application/json",
        "WWW-Authenticate": buildWwwAuthenticateHeader(resourceMetadataUrl, auth.error, auth.description),
      });
      res.end(JSON.stringify({ error: auth.error, message: auth.description }));
      return null;
    }

    const executionContext = resolveClientForPrincipal?.(auth.principal);
    if (!executionContext) {
      res.writeHead(403, {
        "Content-Type": "application/json",
        "WWW-Authenticate": buildWwwAuthenticateHeader(
          resourceMetadataUrl,
          "insufficient_scope",
          "No Handrail principal mapping is configured for this OAuth subject"
        ),
      });
      res.end(JSON.stringify({ error: "principal_not_mapped" }));
      return null;
    }

    return { principal: auth.principal, executionContext };
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? "/").split("?")[0];

    // DNS-rebinding & CSRF protection: validate Origin header on every MCP endpoint
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isOriginAllowed(origin, oauth.allowedOrigins)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden_origin", message: "Origin header is not allowed" }));
      return;
    }

    if (req.method === "GET" && urlPath === "/.well-known/oauth-protected-resource") {
      const body = JSON.stringify(buildProtectedResourceMetadata(oauth));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
      return;
    }

    // Streamable HTTP SSE notification stream (GET /mcp)
    if (req.method === "GET" && urlPath === "/mcp") {
      const authed = await authenticateHttp(req, res, "handrail:read");
      if (!authed) return;
      const sessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
      const session = sessions.get(sessionId);
      if (!session || session.subject !== authed.principal.sub) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "session_not_found" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Mcp-Session-Id": session.sessionId,
      });
      res.write(`: connected mcp_session=${session.sessionId}\n\n`);
      session.sseStreams.add(res);
      const keepalive = setInterval(() => {
        if (!res.writableEnded) res.write(": ping\n\n");
      }, 15_000);
      keepalive.unref?.();
      const cleanup = () => {
        clearInterval(keepalive);
        session.sseStreams.delete(res);
      };
      req.once("close", cleanup);
      req.once("error", cleanup);
      return;
    }

    // Streamable HTTP session teardown (DELETE /mcp)
    if (req.method === "DELETE" && urlPath === "/mcp") {
      const authed = await authenticateHttp(req, res, "handrail:read");
      if (!authed) return;
      const sessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
      const session = sessions.get(sessionId);
      if (!session || session.subject !== authed.principal.sub) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "session_not_found" }));
        return;
      }
      for (const stream of session.sseStreams) {
        if (!stream.writableEnded) stream.end();
      }
      sessions.delete(sessionId);
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "POST" && urlPath === "/mcp") {
      const chunks: Buffer[] = [];
      const maxBodyBytes = oauth.maxRequestBytes ?? 262_144;
      let receivedBytes = 0;
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        receivedBytes += buffer.byteLength;
        if (receivedBytes > maxBodyBytes) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "request_too_large", message: "MCP request body exceeds configured limit" }));
          req.resume();
          return;
        }
        chunks.push(buffer);
      }
      let rpc: JsonRpcRequest;
      try {
        rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as JsonRpcRequest;
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
        return;
      }

      const requiredScope = core.getRequiredScope(rpc);
      const authed = await authenticateHttp(req, res, requiredScope);
      if (!authed) return;

      // Resolve or create Mcp-Session-Id bound strictly to authenticated subject
      let sessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
      let session = sessionId ? sessions.get(sessionId) : undefined;
      if (sessionId && (!session || session.subject !== authed.principal.sub)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "session_not_found", message: "Unknown or foreign Mcp-Session-Id" }));
        return;
      }
      if (!session) {
        sessionId = randomUUID();
        session = {
          sessionId,
          subject: authed.principal.sub,
          inFlight: 0,
          sseStreams: new Set(),
          createdAtMs: (oauth.now ? oauth.now() : new Date()).getTime(),
        };
        sessions.set(sessionId, session);
      }

      // Bounded global + per-session backpressure (429 / JSON-RPC -32029)
      if (globalInFlight >= maxGlobalInFlight || session.inFlight >= maxSessionInFlight) {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": "1",
          "Mcp-Session-Id": session.sessionId,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id ?? null,
            error: { code: -32029, message: "MCP concurrency limit exceeded; retry with backoff" },
          })
        );
        return;
      }

      globalInFlight += 1;
      session.inFlight += 1;
      const ac = new AbortController();
      const onDisconnect = () => ac.abort();
      req.once("close", onDisconnect);

      try {
        const rpcResp = await core.handleRpc(rpc, authed.executionContext);
        if (ac.signal.aborted || res.writableEnded) {
          return;
        }
        if (!rpcResp) {
          res.writeHead(202, { "Mcp-Session-Id": session.sessionId });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": session.sessionId,
        });
        res.end(JSON.stringify(rpcResp));
      } finally {
        req.off("close", onDisconnect);
        globalInFlight -= 1;
        session.inFlight -= 1;
      }
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      if (!res.writableEnded) res.end(JSON.stringify({ error: "internal_error" }));
    });
  });

  return server;
}
```
