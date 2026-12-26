# SOURCE PART 002

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `apps/reference-agent/package.json`

- Blob SHA: `3da394a0bca9f9bb5b296a97f971f0dfec43bf23d1090005abaa1f6e890970f9`
- Characters: 624

```json
{
  "name": "@handrail/reference-agent",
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
    "@handrail/contracts": "workspace:*",
    "@handrail/provider-adapters": "workspace:*",
    "@handrail/sdk": "workspace:*"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `apps/reference-agent/src/checkpointer.ts`

- Blob SHA: `96f37f2785e1a40e8b005b8f08af2da308468b77f0e891f80c9df94391708e17`
- Characters: 2258

```typescript
import { createRequire } from "node:module";
import type { ProposalState } from "@handrail/contracts";
import type { HandrailActionIntent } from "@handrail/provider-adapters";

type SqlParam = string | number | bigint | Uint8Array | null;

interface SqliteStmt {
  get(...params: SqlParam[]): unknown;
  run(...params: SqlParam[]): { changes: number | bigint };
}

interface SqliteConn {
  exec(sql: string): void;
  prepare(sql: string): SqliteStmt;
  close(): void;
}

const require = createRequire(import.meta.url);

export type WorkflowStep =
  | "START"
  | "PROPOSING"
  | "AWAITING_HUMAN_REVIEW"
  | "READY_TO_APPLY"
  | "APPLYING"
  | "HALTED_TERMINAL"
  | "REFUSED";

export interface WorkflowCheckpoint {
  threadId: string;
  environment: string;
  idempotencyKey: string;
  step: WorkflowStep;
  proposalId: string | null;
  lastObservedStatus: ProposalState | null;
  intent: HandrailActionIntent;
  history: string[];
  updatedAt: string;
}

export interface WorkflowCheckpointer {
  get(threadId: string): Promise<WorkflowCheckpoint | null>;
  save(checkpoint: WorkflowCheckpoint): Promise<void>;
}

export class SqliteWorkflowCheckpointer implements WorkflowCheckpointer {
  private readonly db: SqliteConn;

  constructor(dbPath = ":memory:") {
    const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteConn };
    this.db = new mod.DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_checkpoints (
        thread_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  async get(threadId: string): Promise<WorkflowCheckpoint | null> {
    const row = this.db
      .prepare(`SELECT payload_json FROM agent_checkpoints WHERE thread_id = ?`)
      .get(threadId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as WorkflowCheckpoint) : null;
  }

  async save(checkpoint: WorkflowCheckpoint): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_checkpoints (thread_id, payload_json, updated_at) VALUES (?, ?, ?)`
      )
      .run(checkpoint.threadId, JSON.stringify(checkpoint), checkpoint.updatedAt);
  }

  close(): void {
    this.db.close();
  }
}
```


## FILE: `apps/reference-agent/src/harness.ts`

- Blob SHA: `31d75261d904e5677735c8ffb8e0c89549d130c5d8c7c36cdc065ec1661c0caa`
- Characters: 22662

```typescript
import { createHash, randomUUID } from "node:crypto";
import {
  AgentRunLimitsSchema,
  canonicalizeJson,
  TERMINAL_PROPOSAL_STATES,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type ProposalState,
} from "@handrail/contracts";
import type { ModelProviderAdapter, NormalizedIntentResult } from "@handrail/provider-adapters";
import { scrubForCassette } from "@handrail/provider-adapters";
import type { HandrailClient } from "@handrail/sdk";

/**
 * Durable Multi-Step Agent Harness (Plan Phase 3, ADR-011).
 *
 * Enforces ALL 10 external hard limits strictly outside the LLM:
 *  1. max_steps
 *  2. max_wall_clock_ms
 *  3. max_input_tokens
 *  4. max_output_tokens
 *  5. max_cost_micros
 *  6. max_retries_per_step
 *  7. max_tool_calls
 *  8. max_tool_duration_ms
 *  9. max_concurrent_runs_per_tenant (enforced server-side on /v1/agent-runs)
 * 10. max_proposals_per_run
 *
 * Persists redacted checkpoints, steps, and trajectory records at every side-effect boundary.
 * Supports pause, resume (zero duplicate proposals), cancel (with explicit post-dispatch
 * reconciliation notice), and attenuated child delegation.
 */

export interface HarnessStepRecord {
  stepIndex: number;
  kind: "plan" | "propose" | "poll" | "apply" | "delegate" | "halt";
  status: "ok" | "waiting_approval" | "paused" | "refused" | "limit_exceeded" | "cancelled" | "failed";
  proposalId: string | null;
  idempotencyKey?: string;
  inputRedacted: Record<string, unknown>;
  outputRedacted: Record<string, unknown>;
  durationMs: number;
  recordedAt: string;
}

export interface DurableRunCheckpoint {
  runId: string;
  environment: string;
  objective: string;
  status: AgentRunState;
  limits: AgentRunLimits;
  usage: AgentRunUsage;
  startedAtMs: number;
  currentStepIndex: number;
  pendingSteps: Array<{
    prompt: string;
    mode: "shadow" | "live";
    idempotencyKey: string;
  }>;
  proposalIds: string[];
  activeProposalId: string | null;
  steps: HarnessStepRecord[];
  lastError: string | null;
  reconciliationNotice: string | null;
  updatedAt: string;
  stateDigest: string;
}

export interface DurableHarnessStore {
  get(runId: string): Promise<DurableRunCheckpoint | null>;
  save(cp: DurableRunCheckpoint): Promise<void>;
}

export class InMemoryHarnessStore implements DurableHarnessStore {
  private readonly map = new Map<string, DurableRunCheckpoint>();

  async get(runId: string): Promise<DurableRunCheckpoint | null> {
    const item = this.map.get(runId);
    return item ? (JSON.parse(JSON.stringify(item)) as DurableRunCheckpoint) : null;
  }

  async save(cp: DurableRunCheckpoint): Promise<void> {
    this.map.set(cp.runId, JSON.parse(JSON.stringify(cp)) as DurableRunCheckpoint);
  }
}

export interface StepCostEstimate {
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface DurableHarnessOptions {
  client: HandrailClient;
  store: DurableHarnessStore;
  adapter: ModelProviderAdapter;
  now?: () => Date;
  estimateCost?: (prompt: string, result: NormalizedIntentResult) => StepCostEstimate;
  /** Optional hook to sync lifecycle state with Control Plane /v1/agent-runs. */
  syncControlPlaneRun?: boolean;
}

function defaultEstimateCost(prompt: string, result: NormalizedIntentResult): StepCostEstimate {
  const inputTokens = Math.max(10, Math.ceil(prompt.length / 4));
  const outStr = JSON.stringify(result);
  const outputTokens = Math.max(10, Math.ceil(outStr.length / 4));
  // Conservative accounting estimate: $1 / 1M input + $3 / 1M output in micro-dollars
  const costMicros = Math.max(1, Math.ceil((inputTokens * 1 + outputTokens * 3) / 1));
  return { inputTokens, outputTokens, costMicros };
}

function computeCheckpointDigest(cp: Omit<DurableRunCheckpoint, "stateDigest">): string {
  return createHash("sha256").update(canonicalizeJson(cp), "utf8").digest("hex");
}

async function withTimeout<T>(fn: () => Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([fn(), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class DurableAgentHarness {
  private readonly client: HandrailClient;
  private readonly store: DurableHarnessStore;
  private readonly adapter: ModelProviderAdapter;
  private readonly now: () => Date;
  private readonly estimateCost: (prompt: string, result: NormalizedIntentResult) => StepCostEstimate;
  private readonly syncControlPlaneRun: boolean;

  constructor(opts: DurableHarnessOptions) {
    this.client = opts.client;
    this.store = opts.store;
    this.adapter = opts.adapter;
    this.now = opts.now ?? (() => new Date());
    this.estimateCost = opts.estimateCost ?? defaultEstimateCost;
    this.syncControlPlaneRun = Boolean(opts.syncControlPlaneRun);
  }

  private async saveCheckpoint(cpWithoutDigest: Omit<DurableRunCheckpoint, "stateDigest">): Promise<DurableRunCheckpoint> {
    const full: DurableRunCheckpoint = {
      ...cpWithoutDigest,
      stateDigest: computeCheckpointDigest(cpWithoutDigest),
    };
    await this.store.save(full);
    return full;
  }

  async startRun(params: {
    runId?: string;
    environment: string;
    objective: string;
    stepPrompts: Array<{ prompt: string; mode?: "shadow" | "live"; idempotencyKey?: string }>;
    limits?: Partial<AgentRunLimits>;
  }): Promise<DurableRunCheckpoint> {
    const limits = AgentRunLimitsSchema.parse(params.limits ?? {});
    let runId = params.runId ?? randomUUID();

    if (this.syncControlPlaneRun) {
      const created = await this.client.createAgentRun({
        environment: params.environment,
        objective: params.objective,
        limits,
      });
      runId = created.run.id;
    }

    const existing = await this.store.get(runId);
    if (existing) {
      return this.resumeRun(runId);
    }

    const nowMs = this.now().getTime();
    const initial: Omit<DurableRunCheckpoint, "stateDigest"> = {
      runId,
      environment: params.environment,
      objective: params.objective,
      status: "running",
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
      startedAtMs: nowMs,
      currentStepIndex: 0,
      pendingSteps: params.stepPrompts.map((s, idx) => ({
        prompt: s.prompt,
        mode: s.mode ?? "shadow",
        idempotencyKey: s.idempotencyKey ?? `run-${runId}-step-${idx}`,
      })),
      proposalIds: [],
      activeProposalId: null,
      steps: [],
      lastError: null,
      reconciliationNotice: null,
      updatedAt: new Date(nowMs).toISOString(),
    };
    const saved = await this.saveCheckpoint(initial);
    return this.executeLoop(saved);
  }

  async pauseRun(runId: string): Promise<DurableRunCheckpoint> {
    const cp = await this.store.get(runId);
    if (!cp) throw new Error(`Unknown runId '${runId}'`);
    if (cp.status === "completed" || cp.status === "failed" || cp.status === "expired") {
      return cp;
    }
    const { stateDigest: _old, ...rest } = cp;
    void _old;
    return this.saveCheckpoint({
      ...rest,
      status: "paused",
      updatedAt: this.now().toISOString(),
    });
  }

  async cancelRun(runId: string, reason = "Cancelled by caller"): Promise<DurableRunCheckpoint> {
    const cp = await this.store.get(runId);
    if (!cp) throw new Error(`Unknown runId '${runId}'`);
    if (cp.status === "completed" || cp.status === "failed" || cp.status === "expired") {
      return cp;
    }

    let reconciliationNotice: string | null = null;
    if (cp.activeProposalId) {
      try {
        const statusResp = await this.client.getChangeStatus(cp.activeProposalId);
        const st: ProposalState = statusResp.proposal.status;
        if (st === "APPLYING" || st === "APPLIED" || st === "UNDO_PENDING") {
          reconciliationNotice = `Proposal ${cp.activeProposalId} is already '${st}'; cancellation halts future steps only and does not recall dispatched work.`;
        } else if (st === "PENDING_REVIEW" || st === "APPROVED") {
          await this.client.cancelChange(cp.activeProposalId).catch(() => undefined);
        }
      } catch {
        reconciliationNotice = `Unable to confirm status of active proposal ${cp.activeProposalId} during cancel; inspect Control Plane before retrying.`;
      }
    }

    const { stateDigest: _old, ...rest } = cp;
    void _old;
    return this.saveCheckpoint({
      ...rest,
      status: "failed",
      lastError: reason,
      reconciliationNotice,
      steps: [
        ...rest.steps,
        {
          stepIndex: rest.currentStepIndex,
          kind: "halt",
          status: "cancelled",
          proposalId: rest.activeProposalId,
          inputRedacted: { reason },
          outputRedacted: { reconciliationNotice },
          durationMs: 0,
          recordedAt: this.now().toISOString(),
        },
      ],
      updatedAt: this.now().toISOString(),
    });
  }

  async resumeRun(runId: string): Promise<DurableRunCheckpoint> {
    const cp = await this.store.get(runId);
    if (!cp) throw new Error(`Unknown runId '${runId}'`);
    if (cp.status === "completed" || cp.status === "failed" || cp.status === "expired") {
      return cp;
    }
    const { stateDigest: _old, ...rest } = cp;
    void _old;
    const resumed = await this.saveCheckpoint({
      ...rest,
      status: "running",
      updatedAt: this.now().toISOString(),
    });
    return this.executeLoop(resumed);
  }

  private checkLimits(cp: DurableRunCheckpoint): string | null {
    const elapsed = this.now().getTime() - cp.startedAtMs;
    if (elapsed > cp.limits.max_wall_clock_ms) {
      return `max_wall_clock_ms (${cp.limits.max_wall_clock_ms}) exceeded (${elapsed}ms)`;
    }
    if (cp.usage.steps >= cp.limits.max_steps) {
      return `max_steps (${cp.limits.max_steps}) reached`;
    }
    if (cp.usage.input_tokens > cp.limits.max_input_tokens) {
      return `max_input_tokens (${cp.limits.max_input_tokens}) exceeded`;
    }
    if (cp.usage.output_tokens > cp.limits.max_output_tokens) {
      return `max_output_tokens (${cp.limits.max_output_tokens}) exceeded`;
    }
    if (cp.usage.cost_micros > cp.limits.max_cost_micros) {
      return `max_cost_micros (${cp.limits.max_cost_micros}) exceeded`;
    }
    if (cp.usage.tool_calls >= cp.limits.max_tool_calls) {
      return `max_tool_calls (${cp.limits.max_tool_calls}) reached`;
    }
    return null;
  }

  private async executeLoop(initialCp: DurableRunCheckpoint): Promise<DurableRunCheckpoint> {
    let cp = initialCp;

    while (cp.currentStepIndex < cp.pendingSteps.length) {
      // Re-read authoritative store state in case pause/cancel happened externally
      const latest = await this.store.get(cp.runId);
      if (!latest || latest.status !== "running") {
        return latest ?? cp;
      }
      cp = latest;

      const limitViolation = this.checkLimits(cp);
      if (limitViolation) {
        const isWallClock = limitViolation.startsWith("max_wall_clock_ms");
        const { stateDigest: _old, ...rest } = cp;
        void _old;
        return this.saveCheckpoint({
          ...rest,
          status: isWallClock ? "expired" : "failed",
          lastError: limitViolation,
          usage: { ...rest.usage, wall_clock_ms: this.now().getTime() - rest.startedAtMs },
          steps: [
            ...rest.steps,
            {
              stepIndex: rest.currentStepIndex,
              kind: "halt",
              status: "limit_exceeded",
              proposalId: rest.activeProposalId,
              inputRedacted: {},
              outputRedacted: { violation: limitViolation },
              durationMs: 0,
              recordedAt: this.now().toISOString(),
            },
          ],
          updatedAt: this.now().toISOString(),
        });
      }

      // If we are resuming while an active proposal already exists for this step, inspect it first (zero duplicate!)
      if (cp.activeProposalId) {
        const pollStart = performance.now();
        const detail = await withTimeout(
          () => this.client.getChangeStatus(cp.activeProposalId!),
          cp.limits.max_tool_duration_ms,
          "getChangeStatus"
        );
        const st = detail.proposal.status;
        const { stateDigest: _old, ...rest } = cp;
        void _old;
        const nextUsage: AgentRunUsage = {
          ...rest.usage,
          tool_calls: rest.usage.tool_calls + 1,
          wall_clock_ms: this.now().getTime() - rest.startedAtMs,
        };

        if (detail.proposal.mode === "shadow" && st === "PROPOSED" && detail.snapshot) {
          cp = await this.saveCheckpoint({
            ...rest,
            usage: nextUsage,
            activeProposalId: null,
            currentStepIndex: rest.currentStepIndex + 1,
            steps: [
              ...rest.steps,
              {
                stepIndex: rest.currentStepIndex,
                kind: "poll",
                status: "ok",
                proposalId: detail.proposal.id,
                inputRedacted: { proposalId: detail.proposal.id },
                outputRedacted: { status: st, mode: "shadow" },
                durationMs: Math.round(performance.now() - pollStart),
                recordedAt: this.now().toISOString(),
              },
            ],
            updatedAt: this.now().toISOString(),
          });
          continue;
        }

        if (st === "PROPOSED" || st === "PENDING_REVIEW") {
          return this.saveCheckpoint({
            ...rest,
            status: "waiting_approval",
            usage: nextUsage,
            steps: [
              ...rest.steps,
              {
                stepIndex: rest.currentStepIndex,
                kind: "poll",
                status: "waiting_approval",
                proposalId: detail.proposal.id,
                inputRedacted: { proposalId: detail.proposal.id },
                outputRedacted: { status: st },
                durationMs: Math.round(performance.now() - pollStart),
                recordedAt: this.now().toISOString(),
              },
            ],
            updatedAt: this.now().toISOString(),
          });
        }

        if (st === "APPROVED") {
          await withTimeout(
            () => this.client.applyChange(detail.proposal.id),
            cp.limits.max_tool_duration_ms,
            "applyChange"
          );
          cp = await this.saveCheckpoint({
            ...rest,
            usage: { ...nextUsage, tool_calls: nextUsage.tool_calls + 1 },
            steps: [
              ...rest.steps,
              {
                stepIndex: rest.currentStepIndex,
                kind: "apply",
                status: "ok",
                proposalId: detail.proposal.id,
                inputRedacted: { proposalId: detail.proposal.id },
                outputRedacted: { dispatched: true },
                durationMs: Math.round(performance.now() - pollStart),
                recordedAt: this.now().toISOString(),
              },
            ],
            updatedAt: this.now().toISOString(),
          });
          return cp;
        }

        if (st === "APPLIED" || TERMINAL_PROPOSAL_STATES.has(st)) {
          cp = await this.saveCheckpoint({
            ...rest,
            usage: nextUsage,
            activeProposalId: null,
            currentStepIndex: rest.currentStepIndex + 1,
            steps: [
              ...rest.steps,
              {
                stepIndex: rest.currentStepIndex,
                kind: "poll",
                status: "ok",
                proposalId: detail.proposal.id,
                inputRedacted: { proposalId: detail.proposal.id },
                outputRedacted: { status: st },
                durationMs: Math.round(performance.now() - pollStart),
                recordedAt: this.now().toISOString(),
              },
            ],
            updatedAt: this.now().toISOString(),
          });
          continue;
        }

        // Still APPLYING / UNDO_PENDING -> pause loop safely until Edge finishes
        return this.saveCheckpoint({
          ...rest,
          status: "waiting_approval",
          usage: nextUsage,
          updatedAt: this.now().toISOString(),
        });
      }

      // Start fresh step: enforce max_proposals_per_run BEFORE invoking model or Control Plane
      if (cp.usage.proposals_created >= cp.limits.max_proposals_per_run) {
        const { stateDigest: _old, ...rest } = cp;
        void _old;
        return this.saveCheckpoint({
          ...rest,
          status: "failed",
          lastError: `max_proposals_per_run (${cp.limits.max_proposals_per_run}) reached`,
          updatedAt: this.now().toISOString(),
        });
      }

      const stepSpec = cp.pendingSteps[cp.currentStepIndex];
      const stepStart = performance.now();
      const allowed = await withTimeout(
        () => this.client.listAllowedActions(cp.environment),
        cp.limits.max_tool_duration_ms,
        "listAllowedActions"
      );

      let intentRes: NormalizedIntentResult | null = null;
      let attempts = 0;
      const maxAttempts = cp.limits.max_retries_per_step + 1;
      let addedInputTokens = 0;
      let addedOutputTokens = 0;
      let addedCostMicros = 0;

      while (attempts < maxAttempts) {
        attempts += 1;
        intentRes = await withTimeout(
          () =>
            this.adapter.proposeIntent({
              userPrompt: stepSpec.prompt,
              environment: cp.environment,
              allowedActions: allowed,
              mode: stepSpec.mode,
            }),
          cp.limits.max_tool_duration_ms,
          "proposeIntent"
        );
        const est = this.estimateCost(stepSpec.prompt, intentRes);
        addedInputTokens += est.inputTokens;
        addedOutputTokens += est.outputTokens;
        addedCostMicros += est.costMicros;

        // Immediately stop (zero retries!) on authority escalation or disallowed action
        if (
          intentRes.status === "PROPOSAL_INTENT" ||
          intentRes.code === "AUTHORITY_ESCALATION_BLOCKED" ||
          intentRes.code === "ACTION_NOT_ALLOWED"
        ) {
          break;
        }
      }

      const nextUsage: AgentRunUsage = {
        ...cp.usage,
        steps: cp.usage.steps + 1,
        tool_calls: cp.usage.tool_calls + 1,
        input_tokens: cp.usage.input_tokens + addedInputTokens,
        output_tokens: cp.usage.output_tokens + addedOutputTokens,
        cost_micros: cp.usage.cost_micros + addedCostMicros,
        wall_clock_ms: this.now().getTime() - cp.startedAtMs,
      };

      // Check token/cost ceilings right after model response BEFORE creating any proposal
      if (
        nextUsage.input_tokens > cp.limits.max_input_tokens ||
        nextUsage.output_tokens > cp.limits.max_output_tokens ||
        nextUsage.cost_micros > cp.limits.max_cost_micros
      ) {
        const { stateDigest: _old, ...rest } = cp;
        void _old;
        return this.saveCheckpoint({
          ...rest,
          status: "failed",
          usage: nextUsage,
          lastError: "Token or cost budget exceeded before proposal submission",
          updatedAt: this.now().toISOString(),
        });
      }

      if (!intentRes || intentRes.status === "REFUSED") {
        const { stateDigest: _old, ...rest } = cp;
        void _old;
        return this.saveCheckpoint({
          ...rest,
          status: "failed",
          usage: nextUsage,
          lastError: intentRes ? `[${intentRes.code}] ${intentRes.reason}` : "Model returned empty result",
          steps: [
            ...rest.steps,
            {
              stepIndex: rest.currentStepIndex,
              kind: "plan",
              status: "refused",
              proposalId: null,
              inputRedacted: scrubForCassette({ prompt: stepSpec.prompt }) as Record<string, unknown>,
              outputRedacted: scrubForCassette({ result: intentRes }) as Record<string, unknown>,
              durationMs: Math.round(performance.now() - stepStart),
              recordedAt: this.now().toISOString(),
            },
          ],
          updatedAt: this.now().toISOString(),
        });
      }

      // Persist proposal via idempotent Control Plane API
      const proposed = await withTimeout(
        () =>
          this.client.proposeChange(
            {
              action_name: intentRes.intent.action_name,
              action_version: intentRes.intent.action_version,
              environment: intentRes.intent.environment,
              parameters: intentRes.intent.parameters,
              reason: intentRes.intent.rationale,
              mode: intentRes.intent.mode,
            },
            { idempotencyKey: stepSpec.idempotencyKey }
          ),
        cp.limits.max_tool_duration_ms,
        "proposeChange"
      );

      const { stateDigest: _old, ...rest } = cp;
      void _old;
      cp = await this.saveCheckpoint({
        ...rest,
        usage: {
          ...nextUsage,
          tool_calls: nextUsage.tool_calls + 1,
          proposals_created: nextUsage.proposals_created + (proposed.duplicate ? 0 : 1),
        },
        proposalIds: rest.proposalIds.includes(proposed.proposal_id)
          ? rest.proposalIds
          : [...rest.proposalIds, proposed.proposal_id],
        activeProposalId: proposed.proposal_id,
        steps: [
          ...rest.steps,
          {
            stepIndex: rest.currentStepIndex,
            kind: "propose",
            status: "ok",
            proposalId: proposed.proposal_id,
            idempotencyKey: stepSpec.idempotencyKey,
            inputRedacted: scrubForCassette({ prompt: stepSpec.prompt, parameters: intentRes.intent.parameters }) as Record<string, unknown>,
            outputRedacted: { proposal_id: proposed.proposal_id, status: proposed.status, duplicate: proposed.duplicate },
            durationMs: Math.round(performance.now() - stepStart),
            recordedAt: this.now().toISOString(),
          },
        ],
        updatedAt: this.now().toISOString(),
      });
    }

    const { stateDigest: _old, ...rest } = cp;
    void _old;
    return this.saveCheckpoint({
      ...rest,
      status: "completed",
      usage: { ...rest.usage, wall_clock_ms: this.now().getTime() - rest.startedAtMs },
      updatedAt: this.now().toISOString(),
    });
  }
}
```


## FILE: `apps/reference-agent/src/index.ts`

- Blob SHA: `c862f30855c7e747c30c4d7ed32d24a61acd6d2d6717a65f77ea99f60961bf93`
- Characters: 96

```typescript
export * from "./checkpointer.js";
export * from "./workflow.js";
export * from "./harness.js";
```


## FILE: `apps/reference-agent/src/workflow.ts`

- Blob SHA: `4879cea5f11106f9c7baa9726123d66f1297811dfef6be7807ff51f14b791903`
- Characters: 7767

```typescript
import { randomUUID } from "node:crypto";
import { TERMINAL_PROPOSAL_STATES, type ProposalState } from "@handrail/contracts";
import type { HandrailActionIntent, ModelProviderAdapter } from "@handrail/provider-adapters";
import type { HandrailClient } from "@handrail/sdk";
import type { WorkflowCheckpoint, WorkflowCheckpointer } from "./checkpointer.js";

/**
 * LangGraph-style deterministic checkpointed workflow for Handrail customer agents (Handbook §7.4).
 *
 * Nodes:
 *   inspect_intent -> propose_change -> poll_status -> [INTERRUPT on PENDING_REVIEW]
 *                                                  -> apply_change (only when APPROVED)
 *                                                  -> halt cleanly on terminal states
 *
 * Guarantees idempotent resume across process restarts (T16) without creating duplicate proposals.
 */

export interface WorkflowRunResult {
  threadId: string;
  outcome:
    | "INTERRUPTED_AWAITING_REVIEW"
    | "APPLIED"
    | "SHADOW_RECORDED"
    | "APPLY_DISPATCHED"
    | "HALTED_TERMINAL"
    | "REFUSED";
  proposalId: string | null;
  idempotencyKey: string | null;
  proposalStatus: ProposalState | null;
  message: string;
  checkpoint: WorkflowCheckpoint | null;
}

export class ProposalWorkflowEngine {
  constructor(
    private readonly client: HandrailClient,
    private readonly checkpointer: WorkflowCheckpointer,
    private readonly now: () => Date = () => new Date()
  ) {}

  async startFromPrompt(params: {
    threadId?: string;
    environment: string;
    userPrompt: string;
    mode?: "shadow" | "live";
    adapter: ModelProviderAdapter;
  }): Promise<WorkflowRunResult> {
    const allowed = await this.client.listAllowedActions(params.environment);
    const normalized = await params.adapter.proposeIntent({
      userPrompt: params.userPrompt,
      environment: params.environment,
      allowedActions: allowed,
      mode: params.mode ?? "live",
    });

    if (normalized.status === "REFUSED") {
      return {
        threadId: params.threadId ?? randomUUID(),
        outcome: "REFUSED",
        proposalId: null,
        idempotencyKey: null,
        proposalStatus: null,
        message: `[${normalized.code}] ${normalized.reason}`,
        checkpoint: null,
      };
    }

    return this.startFromIntent({
      threadId: params.threadId,
      intent: normalized.intent,
    });
  }

  async startFromIntent(params: {
    threadId?: string;
    intent: HandrailActionIntent;
    idempotencyKey?: string;
  }): Promise<WorkflowRunResult> {
    const threadId = params.threadId ?? randomUUID();
    const existing = await this.checkpointer.get(threadId);
    if (existing) {
      return this.resume(threadId);
    }

    const idempotencyKey = params.idempotencyKey ?? `wf-${threadId}`;
    const checkpoint: WorkflowCheckpoint = {
      threadId,
      environment: params.intent.environment,
      idempotencyKey,
      step: "PROPOSING",
      proposalId: null,
      lastObservedStatus: null,
      intent: params.intent,
      history: ["node:start"],
      updatedAt: this.now().toISOString(),
    };
    await this.checkpointer.save(checkpoint);

    return this.advance(checkpoint);
  }

  async resume(threadId: string): Promise<WorkflowRunResult> {
    const checkpoint = await this.checkpointer.get(threadId);
    if (!checkpoint) {
      throw new Error(`No checkpoint found for thread '${threadId}'`);
    }
    return this.advance(checkpoint);
  }

  private async advance(cp: WorkflowCheckpoint): Promise<WorkflowRunResult> {
    if (cp.step === "HALTED_TERMINAL" || cp.step === "REFUSED") {
      return {
        threadId: cp.threadId,
        outcome: "HALTED_TERMINAL",
        proposalId: cp.proposalId,
        idempotencyKey: cp.idempotencyKey,
        proposalStatus: cp.lastObservedStatus,
        message: `Workflow already halted in state ${String(cp.lastObservedStatus)}`,
        checkpoint: cp,
      };
    }

    // Step 1: Ensure proposal exists (idempotent on restart)
    if (!cp.proposalId) {
      const proposed = await this.client.proposeChange(
        {
          action_name: cp.intent.action_name,
          action_version: cp.intent.action_version,
          environment: cp.intent.environment,
          parameters: cp.intent.parameters,
          reason: cp.intent.rationale,
          mode: cp.intent.mode,
        },
        { idempotencyKey: cp.idempotencyKey }
      );
      cp.proposalId = proposed.proposal_id;
      cp.lastObservedStatus = proposed.status;
      cp.history.push(`node:propose:${proposed.proposal_id}`);
      cp.updatedAt = this.now().toISOString();
      await this.checkpointer.save(cp);
    }

    // Step 2: Poll Control Plane authoritative status
    const detail = await this.client.getChangeStatus(cp.proposalId);
    const status = detail.proposal.status;
    cp.lastObservedStatus = status;

    if (detail.proposal.mode === "shadow" && status === "PROPOSED" && detail.snapshot) {
      cp.step = "HALTED_TERMINAL";
      cp.history.push("node:shadow_recorded");
      cp.updatedAt = this.now().toISOString();
      await this.checkpointer.save(cp);
      return {
        threadId: cp.threadId,
        outcome: "SHADOW_RECORDED",
        proposalId: cp.proposalId,
        idempotencyKey: cp.idempotencyKey,
        proposalStatus: status,
        message: "Shadow proposal preview recorded; zero production writes",
        checkpoint: cp,
      };
    }

    if (status === "PROPOSED" || status === "PENDING_REVIEW") {
      cp.step = "AWAITING_HUMAN_REVIEW";
      cp.history.push(`node:interrupt:${status}`);
      cp.updatedAt = this.now().toISOString();
      await this.checkpointer.save(cp);
      return {
        threadId: cp.threadId,
        outcome: "INTERRUPTED_AWAITING_REVIEW",
        proposalId: cp.proposalId,
        idempotencyKey: cp.idempotencyKey,
        proposalStatus: status,
        message: "Paused at human-approval checkpoint; resume after reviewer decision",
        checkpoint: cp,
      };
    }

    if (status === "APPROVED") {
      cp.step = "APPLYING";
      cp.history.push("node:apply");
      cp.updatedAt = this.now().toISOString();
      await this.checkpointer.save(cp);

      const applied = await this.client.applyChange(cp.proposalId);
      cp.lastObservedStatus = applied.status;
      cp.updatedAt = this.now().toISOString();
      await this.checkpointer.save(cp);
      return {
        threadId: cp.threadId,
        outcome: "APPLY_DISPATCHED",
        proposalId: cp.proposalId,
        idempotencyKey: cp.idempotencyKey,
        proposalStatus: applied.status,
        message: "Approved proposal dispatched for Edge execution",
        checkpoint: cp,
      };
    }

    if (status === "APPLIED" || TERMINAL_PROPOSAL_STATES.has(status)) {
      cp.step = "HALTED_TERMINAL";
      cp.history.push(`node:halt:${status}`);
      cp.updatedAt = this.now().toISOString();
      await this.checkpointer.save(cp);
      return {
        threadId: cp.threadId,
        outcome: status === "APPLIED" ? "APPLIED" : "HALTED_TERMINAL",
        proposalId: cp.proposalId,
        idempotencyKey: cp.idempotencyKey,
        proposalStatus: status,
        message: `Halted on terminal status ${status}`,
        checkpoint: cp,
      };
    }

    // APPLYING / UNDO_PENDING (in-flight) -> wait safely without creating duplicates
    cp.history.push(`node:wait:${status}`);
    cp.updatedAt = this.now().toISOString();
    await this.checkpointer.save(cp);
    return {
      threadId: cp.threadId,
      outcome: "APPLY_DISPATCHED",
      proposalId: cp.proposalId,
      idempotencyKey: cp.idempotencyKey,
      proposalStatus: status,
      message: `In-flight status ${status}; poll again before terminating`,
      checkpoint: cp,
    };
  }
}
```


## FILE: `apps/reference-agent/tests/harness.test.ts`

- Blob SHA: `fb4a407776ea9dc62550a989c15a85e891e87ee96880ae825cc1c4940cba507f`
- Characters: 7643

```typescript
import { describe, expect, it, vi } from "vitest";
import {
  CassetteRecorderAdapter,
  CassetteReplayAdapter,
  type ModelProviderAdapter,
} from "@handrail/provider-adapters";
import type { HandrailClient } from "@handrail/sdk";
import { DurableAgentHarness, InMemoryHarnessStore } from "../src/harness.js";

function createStubClient(statuses: Record<string, { status: string; mode?: "shadow" | "live"; snapshot?: unknown }>) {
  const proposeCalls: string[] = [];
  const cancelCalls: string[] = [];
  let seq = 0;

  const client = {
    listAllowedActions: vi.fn(async () => [
      {
        action: "customer.set_support_tier",
        version: 1,
        inputSchema: { type: "object" },
      },
    ]),
    proposeChange: vi.fn(async (input: { mode: "shadow" | "live" }, opts: { idempotencyKey: string }) => {
      proposeCalls.push(opts.idempotencyKey);
      seq += 1;
      const id = `prop-${seq}`;
      if (!statuses[id]) {
        statuses[id] = { status: "PENDING_REVIEW", mode: input.mode };
      }
      return {
        proposal_id: id,
        status: statuses[id].status,
        request_digest: `dig-${seq}`,
        duplicate: false,
      };
    }),
    getChangeStatus: vi.fn(async (id: string) => ({
      proposal: {
        id,
        status: statuses[id]?.status ?? "PENDING_REVIEW",
        mode: statuses[id]?.mode ?? "live",
      },
      snapshot: statuses[id]?.snapshot ?? null,
      approval: null,
    })),
    applyChange: vi.fn(async (id: string) => {
      statuses[id] = { ...statuses[id], status: "APPLYING" };
      return { proposal_id: id, status: "APPLYING" };
    }),
    cancelChange: vi.fn(async (id: string) => {
      cancelCalls.push(id);
      statuses[id] = { ...statuses[id], status: "REJECTED" };
      return { proposal_id: id, status: "REJECTED", terminal_reason: "requester_cancelled" };
    }),
  } as unknown as HandrailClient;

  return { client, proposeCalls, cancelCalls };
}

function createStaticAdapter(): ModelProviderAdapter {
  return {
    provider: "openai",
    model: "gpt-4.1-mini",
    async proposeIntent(input) {
      return {
        status: "PROPOSAL_INTENT",
        provider: "openai",
        model: "gpt-4.1-mini",
        intent: {
          action_name: "customer.set_support_tier",
          action_version: 1,
          environment: input.environment,
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          rationale: `Handling ${input.userPrompt}`,
          mode: input.mode ?? "live",
        },
        untrustedAdvisoryText: "ok",
      };
    },
  };
}

describe("@handrail/reference-agent DurableAgentHarness (Phase 3)", () => {
  it("checkpoints across human approval wait, resumes with zero duplicate proposals, and replays via scrubbed cassette", async () => {
    const statuses: Record<string, { status: string; mode?: "shadow" | "live"; snapshot?: unknown }> = {};
    const { client, proposeCalls } = createStubClient(statuses);
    const store = new InMemoryHarnessStore();
    const recorder = new CassetteRecorderAdapter(createStaticAdapter(), "cassette-tier-upgrade");

    const harness = new DurableAgentHarness({ client, store, adapter: recorder });
    const cp1 = await harness.startRun({
      environment: "staging",
      objective: "Upgrade cus_101 for user alice@secret.test",
      stepPrompts: [{ prompt: "Upgrade cus_101 for alice@secret.test", mode: "live" }],
      limits: { max_steps: 5, max_proposals_per_run: 2 },
    });

    expect(cp1.status).toBe("waiting_approval");
    expect(cp1.activeProposalId).toBe("prop-1");
    expect(proposeCalls).toHaveLength(1);
    // Cassette scrubbed PII automatically
    const cassette = recorder.exportCassette();
    expect(cassette.entries[0].prompt_scrubbed).not.toContain("alice@secret.test");
    expect(cassette.entries[0].prompt_scrubbed).toContain("[REDACTED_EMAIL]");

    // Human approves and Edge applies -> resume completes run without creating any duplicate proposal!
    statuses["prop-1"].status = "APPLIED";
    const cp2 = await harness.resumeRun(cp1.runId);
    expect(cp2.status).toBe("completed");
    expect(proposeCalls).toHaveLength(1);

    // Replay recorded cassette offline deterministically
    const replayer = new CassetteReplayAdapter(cassette);
    const replayed = await replayer.proposeIntent({
      userPrompt: "Upgrade cus_101 for alice@secret.test",
      environment: "staging",
      allowedActions: [{ action: "customer.set_support_tier", version: 1, inputSchema: {} }],
      mode: "live",
    });
    expect(replayed.status).toBe("PROPOSAL_INTENT");
  });

  it("enforces hard external limits (max_steps, max_wall_clock_ms, max_proposals_per_run) and post-dispatch cancel notice", async () => {
    const statuses: Record<string, { status: string; mode?: "shadow" | "live"; snapshot?: unknown }> = {
      "prop-1": { status: "PROPOSED", mode: "shadow", snapshot: { row_count: 1 } },
      "prop-2": { status: "PROPOSED", mode: "shadow", snapshot: { row_count: 1 } },
    };
    const { client } = createStubClient(statuses);
    const store = new InMemoryHarnessStore();
    let nowMs = Date.parse("2026-12-26T10:00:00.000Z");

    const harness = new DurableAgentHarness({
      client,
      store,
      adapter: createStaticAdapter(),
      now: () => new Date(nowMs),
    });

    // Enforce max_proposals_per_run = 1 on a 2-step run
    const limited = await harness.startRun({
      environment: "staging",
      objective: "Two shadow proposals capped at 1",
      stepPrompts: [
        { prompt: "step 1", mode: "shadow" },
        { prompt: "step 2", mode: "shadow" },
      ],
      limits: { max_proposals_per_run: 1, max_steps: 5 },
    });
    expect(limited.status).toBe("failed");
    expect(limited.lastError).toMatch(/max_proposals_per_run/);

    // Enforce wall clock expiration
    const clockStatuses: Record<string, { status: string; mode?: "shadow" | "live" }> = {};
    const { client: clockClient } = createStubClient(clockStatuses);
    const clockHarness = new DurableAgentHarness({
      client: clockClient,
      store: new InMemoryHarnessStore(),
      adapter: createStaticAdapter(),
      now: () => new Date(nowMs),
    });
    const clockRun = await clockHarness.startRun({
      environment: "staging",
      objective: "Wall clock test",
      stepPrompts: [{ prompt: "wait for review", mode: "live" }],
      limits: { max_wall_clock_ms: 5_000 },
    });
    expect(clockRun.status).toBe("waiting_approval");
    nowMs += 10_000;
    const expired = await clockHarness.resumeRun(clockRun.runId);
    expect(expired.status).toBe("expired");
    expect(expired.lastError).toMatch(/max_wall_clock_ms/);

    // Cancellation while active proposal is already APPLYING emits explicit reconciliation notice
    const liveStatuses: Record<string, { status: string; mode?: "shadow" | "live" }> = {
      "prop-1": { status: "PENDING_REVIEW", mode: "live" },
    };
    const { client: liveClient } = createStubClient(liveStatuses);
    const liveHarness = new DurableAgentHarness({
      client: liveClient,
      store: new InMemoryHarnessStore(),
      adapter: createStaticAdapter(),
    });
    const activeRun = await liveHarness.startRun({
      environment: "staging",
      objective: "Cancel mid-apply",
      stepPrompts: [{ prompt: "upgrade cus_101", mode: "live" }],
    });
    liveStatuses["prop-1"].status = "APPLYING";
    const cancelled = await liveHarness.cancelRun(activeRun.runId, "Operator stop");
    expect(cancelled.status).toBe("failed");
    expect(cancelled.reconciliationNotice).toMatch(/does not recall dispatched work/);
  });
});
```


## FILE: `apps/reference-agent/tests/workflow.test.ts`

- Blob SHA: `97da94b226d7789368cbefcf86ddad064c87cb0a4d93433c2aade6e0797e40d4`
- Characters: 7160

```typescript
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { HandrailClient } from "@handrail/sdk";
import { ProposalWorkflowEngine, SqliteWorkflowCheckpointer } from "../src/index.js";

describe("@handrail/reference-agent checkpointed workflow", () => {
  const tmpDir = resolve(import.meta.dirname, "../.tmp");
  const dbPath = resolve(tmpDir, `${randomUUID()}.sqlite`);

  afterEach(() => {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(`${dbPath}${suffix}`, { force: true });
      } catch {
        // ignore
      }
    }
  });

  it("pauses at human review, resumes across checkpointer restart with same idempotency_key, and halts cleanly on terminal states", async () => {
    mkdirSync(tmpDir, { recursive: true });
    let proposalCount = 0;
    let currentStatus = "PENDING_REVIEW";
    const proposalId = "22222222-2222-4222-8222-222222222222";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/change-proposals") && init?.method === "POST") {
        proposalCount += 1;
        return new Response(
          JSON.stringify({ proposal_id: proposalId, status: "PROPOSED", request_digest: "d1", duplicate: false }),
          { status: 202, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith(`/v1/change-proposals/${proposalId}`) && init?.method === "GET") {
        return new Response(
          JSON.stringify({
            proposal: {
              id: proposalId,
              tenant_id: "t1",
              environment_id: "e1",
              action_name: "customer.set_support_tier",
              action_version: 1,
              policy_version: 1,
              mode: "live",
              status: currentStatus,
              terminal_reason: currentStatus === "REJECTED" ? "human_rejected" : null,
              decision_source: null,
              reconciliation_required: false,
              request_digest: "d1",
              preview_digest: "p1",
              target_set_digest: "ts1",
              revision: 1,
              expires_at: "2026-12-26T10:00:00Z",
              undo_expires_at: null,
              created_at: "2026-12-25T10:00:00Z",
              updated_at: "2026-12-25T10:00:00Z",
            },
            snapshot: null,
            approval: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith(`/v1/change-proposals/${proposalId}/apply`) && init?.method === "POST") {
        currentStatus = "APPLIED";
        return new Response(JSON.stringify({ proposal_id: proposalId, status: "APPLYING" }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    };

    const client = new HandrailClient({ baseUrl: "http://mock.handrail.local", token: "hr_ag_k_1", fetchImpl: mockFetch });
    const cp1 = new SqliteWorkflowCheckpointer(dbPath);
    const engine1 = new ProposalWorkflowEngine(client, cp1);

    const step1 = await engine1.startFromIntent({
      threadId: "thread-t16",
      idempotencyKey: "wf-t16-key",
      intent: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        rationale: "Upgrade customer",
        mode: "live",
      },
    });
    expect(step1.outcome).toBe("INTERRUPTED_AWAITING_REVIEW");
    expect(step1.proposalId).toBe(proposalId);
    expect(proposalCount).toBe(1);
    cp1.close();

    // Reviewer rejects externally or approves externally -> test approve + apply after process restart!
    currentStatus = "APPROVED";
    const cp2 = new SqliteWorkflowCheckpointer(dbPath);
    const engine2 = new ProposalWorkflowEngine(client, cp2);
    const step2 = await engine2.resume("thread-t16");
    expect(step2.outcome).toBe("APPLY_DISPATCHED");
    expect(step2.proposalId).toBe(proposalId);
    expect(step2.idempotencyKey).toBe("wf-t16-key");
    expect(proposalCount).toBe(1); // NEVER created a duplicate proposal on resume

    // Edge marks APPLIED -> resume halts cleanly
    const step3 = await engine2.resume("thread-t16");
    expect(step3.outcome).toBe("APPLIED");
    expect(step3.proposalStatus).toBe("APPLIED");

    // Repeated resume remains halted cleanly
    const step4 = await engine2.resume("thread-t16");
    expect(step4.outcome).toBe("HALTED_TERMINAL");
    cp2.close();
  });

  it("halts immediately when reviewer rejects proposal without retrying", async () => {
    const proposalId = "33333333-3333-4333-8333-333333333333";
    let status = "PENDING_REVIEW";
    let applyCalled = false;

    const client = new HandrailClient({
      baseUrl: "http://mock.handrail.local",
      token: "hr_ag_k_1",
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/v1/change-proposals") && init?.method === "POST") {
          return new Response(
            JSON.stringify({ proposal_id: proposalId, status: "PROPOSED", request_digest: "d", duplicate: false }),
            { status: 202 }
          );
        }
        if (url.endsWith(`/v1/change-proposals/${proposalId}/apply`)) {
          applyCalled = true;
        }
        return new Response(
          JSON.stringify({
            proposal: {
              id: proposalId,
              tenant_id: "t1",
              environment_id: "e1",
              action_name: "customer.set_support_tier",
              action_version: 1,
              policy_version: 1,
              mode: "live",
              status,
              terminal_reason: status === "REJECTED" ? "human_rejected" : null,
              decision_source: null,
              reconciliation_required: false,
              request_digest: "d",
              preview_digest: "p",
              target_set_digest: "ts",
              revision: 1,
              expires_at: "2026-12-26T10:00:00Z",
              undo_expires_at: null,
              created_at: "2026-12-25T10:00:00Z",
              updated_at: "2026-12-25T10:00:00Z",
            },
            snapshot: null,
            approval: null,
          }),
          { status: 200 }
        );
      },
    });

    const cp = new SqliteWorkflowCheckpointer(":memory:");
    const engine = new ProposalWorkflowEngine(client, cp);
    const s1 = await engine.startFromIntent({
      threadId: "thread-reject",
      intent: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        rationale: "test",
        mode: "live",
      },
    });
    expect(s1.outcome).toBe("INTERRUPTED_AWAITING_REVIEW");

    status = "REJECTED";
    const s2 = await engine.resume("thread-reject");
    expect(s2.outcome).toBe("HALTED_TERMINAL");
    expect(s2.proposalStatus).toBe("REJECTED");
    expect(applyCalled).toBe(false);
    cp.close();
  });
});
```


## FILE: `apps/reference-agent/tsconfig.json`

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


## FILE: `apps/web/index.html`

- Blob SHA: `83f64ebfe82798e31c78e958256f3157f6f4cdfa6a964fedbf22ef704910b91e`
- Characters: 326

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Handrail — Operator Console</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```


## FILE: `apps/web/package.json`

- Blob SHA: `c4dcef1963a4c340a3837f3aacfac6448e268336bb5ed73a4276fc2259fc40b6`
- Characters: 995

```json
{
  "name": "@handrail/web",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src",
    "preview": "vite preview",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/contracts": "workspace:*",
    "clsx": "^2.1.1",
    "lucide-react": "^1.0.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-router-dom": "^7.18.3",
    "tailwind-merge": "^2.3.0"
  },
  "devDependencies": {
    "@testing-library/jest-dom": "^6.4.0",
    "@testing-library/react": "^16.0.0",
    "@types/node": "^20.19.43",
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.1",
    "autoprefixer": "^10.4.19",
    "jsdom": "^24.1.0",
    "postcss": "^8.4.38",
    "tailwindcss": "^3.4.3",
    "typescript": "^5.6.0",
    "vite": "^5.3.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `apps/web/src/api.ts`

- Blob SHA: `7113fa0e85a527b9f27b2219a45e8d3fd200e3b588c3f40537745928a9badde6`
- Characters: 7260

```typescript
import type { ProposalState } from "@handrail/contracts";

export interface ApiErrorBody {
  error: { code: string; message: string; request_id: string };
}

export class ConsoleApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ConsoleApiError";
  }
}

export interface AuthConfigInfo {
  oidc_enabled: boolean;
  local_login_enabled: boolean;
  production_mode: boolean;
  production_approvals_enabled: boolean;
  organization_membership_roles_enabled: boolean;
}

export interface SessionInfo {
  authenticated: boolean;
  id: string;
  tenant_id: string;
  role: string;
  mfa_verified: boolean;
  auth_method?: "local_dev" | "oidc";
  subject: string;
}

export interface ProposalSummary {
  id: string;
  tenant_id: string;
  environment_id: string;
  agent_id: string;
  action_name: string;
  action_version: number;
  policy_version: number;
  mode: "shadow" | "live";
  status: ProposalState;
  terminal_reason: string | null;
  decision_source: string | null;
  reconciliation_required: boolean;
  parameters: Record<string, unknown>;
  request_digest: string;
  preview_digest: string | null;
  target_set_digest: string | null;
  reason: string;
  revision: number;
  expires_at: string;
  undo_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProposalDetailResponse {
  proposal: ProposalSummary;
  snapshot: {
    row_count: number;
    pk_set_digest: string;
    redacted_diff: Array<{
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      redacted_columns: string[];
    }>;
  } | null;
  approval: {
    id: string;
    decision: "approved" | "rejected";
    reviewer_id: string;
    reason: string;
    expires_at: string;
  } | null;
}

export interface ProposalEventRow {
  id: string;
  sequence: number;
  event_type: string;
  actor_id: string;
  actor_role: string;
  payload: Record<string, unknown>;
  digest: string;
  occurred_at: string;
}

export interface EnvironmentInfo {
  id: string;
  name: string;
  mode?: "shadow_only" | "write_enabled";
  write_enabled: boolean;
  kill_switch_state: boolean;
  kill_switch_reason: string | null;
  active_policy_version: number | null;
  active_policy_digest: string | null;
  active_policy_rules: Record<string, unknown> | null;
  updated_at: string;
}

export interface AgentInfo {
  id: string;
  client_id: string;
  key_id: string;
  environment_id: string;
  scopes: string[];
  expires_at: string;
  revoked_at: string | null;
}

async function fetchCsrfToken(): Promise<string> {
  const res = await fetch("/auth/csrf", { credentials: "include" });
  if (!res.ok) throw new ConsoleApiError(res.status, "INTERNAL_ERROR", "Failed to fetch CSRF token");
  const json = (await res.json()) as { csrfToken: string };
  return json.csrfToken;
}

async function requestJson<T>(
  method: "GET" | "POST",
  url: string,
  body?: unknown,
  requireCsrf = false,
  rawText = false
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (requireCsrf) {
    headers["x-csrf-token"] = await fetchCsrfToken();
  }

  const res = await fetch(url, {
    method,
    credentials: "include",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as ApiErrorBody | null;
    if (parsed?.error) {
      throw new ConsoleApiError(res.status, parsed.error.code, parsed.error.message);
    }
    throw new ConsoleApiError(res.status, "INTERNAL_ERROR", `HTTP ${res.status}`);
  }

  if (rawText) {
    return (await res.text()) as T;
  }
  return (await res.json()) as T;
}

export const consoleApi = {
  health: () => requestJson<{ status: string; plane: string }>("GET", "/health"),
  authConfig: () => requestJson<AuthConfigInfo>("GET", "/auth/config"),
  me: () => requestJson<SessionInfo>("GET", "/auth/me"),
  login: (tenantId: string, username: string, password: string) =>
    requestJson<SessionInfo>("POST", "/auth/login", { tenant_id: tenantId, username, password }),
  logout: () => requestJson<{ loggedOut: boolean }>("POST", "/auth/logout", {}),
  listProposals: (status?: ProposalState) =>
    requestJson<{ proposals: ProposalSummary[] }>(
      "GET",
      status ? `/v1/change-proposals?status=${encodeURIComponent(status)}` : "/v1/change-proposals"
    ),
  getProposal: (id: string) => requestJson<ProposalDetailResponse>("GET", `/v1/change-proposals/${encodeURIComponent(id)}`),
  getProposalEvents: (id: string) =>
    requestJson<{ proposal_id: string; events: ProposalEventRow[]; chain_valid: { valid: boolean; brokenAt?: number } }>(
      "GET",
      `/v1/change-proposals/${encodeURIComponent(id)}/events`
    ),
  approveProposal: (id: string, previewDigest: string, policyVersion: number, reason: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/approve`,
      { preview_digest: previewDigest, policy_version: policyVersion, reason },
      true
    ),
  rejectProposal: (id: string, reason: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/reject`,
      { reason },
      true
    ),
  requestUndo: (id: string, reason: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/undo`,
      { reason },
      true
    ),
  reconcileProposal: (id: string, resolution: "APPLIED" | "FAILED", attestation: string, receiptId?: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/reconcile`,
      { resolution, attestation, ...(receiptId ? { receipt_id: receiptId } : {}) },
      true
    ),
  listEnvironments: () => requestJson<{ environments: EnvironmentInfo[] }>("GET", "/v1/environments"),
  publishPolicy: (envId: string, rules: Record<string, unknown>) =>
    requestJson<{ policy: { version: number; digest: string }; invalidated_proposal_ids: string[] }>(
      "POST",
      `/v1/policies/${encodeURIComponent(envId)}/publish`,
      rules,
      true
    ),
  setKillSwitch: (envId: string, active: boolean, reason: string) =>
    requestJson<{ environment_id: string; kill_switch_active: boolean; cancelled_proposal_ids: string[] }>(
      "POST",
      `/v1/environments/${encodeURIComponent(envId)}/kill-switch`,
      { active, reason },
      true
    ),
  listAgents: () => requestJson<{ agents: AgentInfo[] }>("GET", "/v1/agents"),
  revokeAgent: (agentId: string) =>
    requestJson<{ revoked: boolean; agent_id: string }>("POST", `/v1/agents/${encodeURIComponent(agentId)}/revoke`, {}, true),
  registerWebhook: (url: string, secret: string) =>
    requestJson<{ id: string; url: string }>("POST", "/v1/webhooks/subscriptions", { url, secret }, true),
  exportAudit: (format: "jsonl" | "csv") =>
    requestJson<string>("GET", `/v1/audit/exports?format=${format}`, undefined, false, true),
};
```


## FILE: `apps/web/src/App.test.tsx`

- Blob SHA: `7b1ac34557f716b680b770c3439516d231fb05936131dd00c61344854c5f912c`
- Characters: 8524

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";

describe("@handrail/web Review Console", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the top bar, all 9 navigation routes, and honest unauthenticated overview", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/health") {
        return new Response(JSON.stringify({ status: "ok", plane: "control-plane" }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "No session" } }), {
        status: 401,
      });
    });

    render(<App initialEntries={["/"]} />);
    expect(screen.getByText("Handrail")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
    for (const nav of [
      "Overview",
      "Approvals",
      "Actions",
      "Policies",
      "Systems",
      "Agents",
      "Evaluations",
      "Evidence",
      "Settings",
    ]) {
      expect(screen.getByRole("link", { name: nav })).toBeTruthy();
    }
    await waitFor(() => {
      expect(screen.getByText(/Sign in required:/i)).toBeTruthy();
    });
  });

  it("loads live PENDING_REVIEW proposal diff and completes CSRF-protected human approval modal", async () => {
    let approved = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "u1",
            tenant_id: "t1",
            role: "reviewer",
            mfa_verified: true,
            subject: "reviewer",
          }),
          { status: 200 }
        );
      }
      if (url === "/auth/csrf") {
        return new Response(JSON.stringify({ csrfToken: "csrf-tok-1" }), { status: 200 });
      }
      if (url.startsWith("/v1/change-proposals?status=PENDING_REVIEW")) {
        return new Response(
          JSON.stringify({
            proposals: approved
              ? []
              : [
                  {
                    id: "p-101",
                    tenant_id: "t1",
                    environment_id: "e1",
                    agent_id: "a1",
                    action_name: "customer.set_support_tier",
                    action_version: 1,
                    policy_version: 1,
                    mode: "live",
                    status: "PENDING_REVIEW",
                    terminal_reason: null,
                    decision_source: null,
                    reconciliation_required: false,
                    parameters: { customer_id: "cus_101", support_tier: "priority" },
                    request_digest: "rd1",
                    preview_digest: "pd1",
                    target_set_digest: "tsd1",
                    reason: "VIP ticket",
                    revision: 1,
                    expires_at: "2026-12-26T10:00:00Z",
                    undo_expires_at: null,
                    created_at: "2026-12-25T10:00:00Z",
                    updated_at: "2026-12-25T10:00:00Z",
                  },
                ],
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/change-proposals/p-101") {
        return new Response(
          JSON.stringify({
            proposal: {
              id: "p-101",
              action_name: "customer.set_support_tier",
              action_version: 1,
              policy_version: 1,
              status: "PENDING_REVIEW",
              preview_digest: "pd1",
            },
            snapshot: {
              row_count: 1,
              pk_set_digest: "tsd1",
              redacted_diff: [
                {
                  before: { customer_id: "cus_101", support_tier: "standard" },
                  after: { customer_id: "cus_101", support_tier: "priority" },
                  redacted_columns: ["email", "phone", "payment_reference"],
                },
              ],
            },
            approval: null,
          }),
          { status: 200 }
        );
      }
      if (url === "/v1/change-proposals/p-101/approve" && init?.method === "POST") {
        approved = true;
        return new Response(JSON.stringify({ proposal_id: "p-101", status: "APPROVED" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/approvals"]} />);
    await waitFor(() => {
      expect(screen.getByText(/email, phone, payment_reference/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Approve Proposal" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeTruthy();

    const reasonInput = screen.getByLabelText(/Audit Reason/i);
    fireEvent.change(reasonInput, { target: { value: "Verified SLA approval" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign & Approve" }));

    await waitFor(() => {
      expect(approved).toBe(true);
    });
  });

  it("PILOT-SHADOW-009: displays SHADOW EVALUATED and NO-OP badges and hides approval/undo controls for OIDC auditor", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            id: "oidc-sub-1",
            tenant_id: "t1",
            role: "auditor",
            mfa_verified: false,
            auth_method: "oidc",
            subject: "partner.observer@acme.test",
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/v1/change-proposals")) {
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: "p-shadow-1",
                tenant_id: "t1",
                environment_id: "e-shadow",
                agent_id: "a1",
                action_name: "customer.set_support_tier",
                action_version: 1,
                policy_version: 1,
                mode: "shadow",
                status: "PROPOSED",
                terminal_reason: null,
                decision_source: "policy",
                reconciliation_required: false,
                parameters: { customer_id: "cus_101", support_tier: "priority" },
                request_digest: "rd-s1",
                preview_digest: "pd-s1",
                target_set_digest: "tsd-s1",
                reason: "Shadow observation",
                revision: 1,
                expires_at: "2026-12-26T10:00:00Z",
                undo_expires_at: null,
                created_at: "2026-12-26T09:00:00Z",
                updated_at: "2026-12-26T09:00:00Z",
              },
              {
                id: "p-noop-1",
                tenant_id: "t1",
                environment_id: "e-shadow",
                agent_id: "a1",
                action_name: "customer.set_support_tier",
                action_version: 1,
                policy_version: 1,
                mode: "live",
                status: "REJECTED",
                terminal_reason: "no_op",
                decision_source: "policy",
                reconciliation_required: false,
                parameters: { customer_id: "cus_102", support_tier: "priority" },
                request_digest: "rd-n1",
                preview_digest: "pd-n1",
                target_set_digest: "tsd-n1",
                reason: "Already priority",
                revision: 1,
                expires_at: "2026-12-26T10:00:00Z",
                undo_expires_at: null,
                created_at: "2026-12-26T09:01:00Z",
                updated_at: "2026-12-26T09:01:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    });

    render(<App initialEntries={["/actions"]} />);
    await waitFor(() => {
      expect(screen.getByText("SHADOW-ONLY OBSERVER")).toBeTruthy();
      expect(screen.getByText("SHADOW EVALUATED (No Write)")).toBeTruthy();
      expect(screen.getByText("NO-OP (Unchanged)")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /Request Undo/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve Proposal/i })).toBeNull();
  });
});
```


## FILE: `apps/web/src/App.tsx`

- Blob SHA: `d7570f6ec1e7120ef32da9521ec42fcc9e543d00815dc6efcb23e91074af4fa4`
- Characters: 53438

```tsx
import React, { useCallback, useEffect, useRef, useState } from "react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Database,
  FileText,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import type { ProposalState } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type AuthConfigInfo,
  type EnvironmentInfo,
  type ProposalDetailResponse,
  type ProposalEventRow,
  type ProposalSummary,
  type SessionInfo,
} from "./api";

const STATUS_BADGE_MAP: Record<ProposalState, { bg: string; text: string; label: string }> = {
  PROPOSED: { bg: "bg-slate-100", text: "text-slate-700", label: "Proposed" },
  PENDING_REVIEW: { bg: "bg-amber-100", text: "text-amber-800", label: "Pending Review" },
  APPROVED: { bg: "bg-sky-100", text: "text-sky-800", label: "Approved" },
  APPLYING: { bg: "bg-indigo-100", text: "text-indigo-800", label: "Applying" },
  APPLIED: { bg: "bg-emerald-100", text: "text-emerald-800", label: "Applied" },
  STALE: { bg: "bg-orange-100", text: "text-orange-800", label: "Stale" },
  FAILED: { bg: "bg-rose-100", text: "text-rose-800", label: "Failed" },
  REJECTED: { bg: "bg-rose-100", text: "text-rose-800", label: "Rejected" },
  EXPIRED: { bg: "bg-slate-200", text: "text-slate-700", label: "Expired" },
  UNDO_PENDING: { bg: "bg-purple-100", text: "text-purple-800", label: "Undo Pending" },
  UNDONE: { bg: "bg-teal-100", text: "text-teal-800", label: "Undone" },
  UNDO_BLOCKED: { bg: "bg-red-100", text: "text-red-800", label: "Undo Blocked" },
};

export function StatusBadge({
  status,
  mode,
  terminalReason,
}: {
  status: ProposalState;
  mode?: "shadow" | "live";
  terminalReason?: string | null;
}) {
  if (status === "PROPOSED" && mode === "shadow") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-sky-100 text-sky-900">
        SHADOW EVALUATED (No Write)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "no_op") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-slate-200 text-slate-800">
        NO-OP (Unchanged)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "policy_denied") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-rose-100 text-rose-800">
        Policy Denied
      </span>
    );
  }
  const style = STATUS_BADGE_MAP[status] ?? { bg: "bg-slate-100", text: "text-slate-700", label: status };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${style.bg} ${style.text}`}>
      {style.label}
    </span>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  requireReason?: boolean;
  reasonPlaceholder?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel,
  requireReason = true,
  reasonPlaceholder = "Document rationale for the audit log...",
  danger = false,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setReason("");
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
      return;
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = requireReason ? inputRef.current : confirmRef.current;
    target?.focus();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, requireReason, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialog-title"
    >
      <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl border border-slate-200">
        <h2 id="dialog-title" className="text-lg font-semibold text-slate-900">
          {title}
        </h2>
        <p className="mt-2 text-sm text-slate-600">{description}</p>

        {requireReason && (
          <div className="mt-4">
            <label htmlFor="dialog-reason" className="block text-xs font-medium text-slate-700 mb-1">
              Audit Reason (required)
            </label>
            <input
              id="dialog-reason"
              ref={inputRef}
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder}
              className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
            />
          </div>
        )}

        {error && (
          <div role="alert" className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy || (requireReason && reason.trim().length === 0)}
            onClick={() => onConfirm(reason.trim())}
            className={`rounded px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${
              danger ? "bg-rose-600 hover:bg-rose-700" : "bg-sky-600 hover:bg-sky-700"
            }`}
          >
            {busy ? "Submitting..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface AuthGateProps {
  session: SessionInfo | null;
  authChecked: boolean;
  onSessionChange: (s: SessionInfo | null) => void;
}

function UnauthenticatedBanner({ onGoSettings }: { onGoSettings?: () => void }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <strong>Sign in required:</strong> Authenticate an operator session under{" "}
      <Link to="/settings" onClick={onGoSettings} className="underline font-semibold">
        Settings
      </Link>{" "}
      to view protected Control Plane queues, review diffs, and issue signed human approvals.
    </div>
  );
}

function OverviewPage({ session, authChecked }: { session: SessionInfo | null; authChecked: boolean }) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [health, setHealth] = useState<string>("checking");
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void consoleApi
      .health()
      .then((h) => setHealth(h.status))
      .catch(() => setHealth("unreachable"));

    if (!session) return;
    Promise.all([consoleApi.listProposals(), consoleApi.listEnvironments()])
      .then(([pRes, eRes]) => {
        setProposals(pRes.proposals);
        setEnvs(eRes.environments);
        setLastRefreshed(new Date().toISOString());
        setErr(null);
      })
      .catch((e: unknown) => {
        setErr(e instanceof Error ? e.message : "Failed to load Control Plane data");
      });
  }, [session]);

  const count = (st: ProposalState) => proposals.filter((p) => p.status === st).length;
  const shadowCount = proposals.filter((p) => p.mode === "shadow").length;
  const reconCount = proposals.filter((p) => p.reconciliation_required).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Overview</h1>
        <span className="text-xs font-mono text-slate-500">
          Control Plane Health: {health}
          {lastRefreshed ? ` | Refreshed: ${lastRefreshed}` : ""}
        </span>
      </div>

      {authChecked && !session && <UnauthenticatedBanner />}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">
          {err}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Shadow Evaluated (No Write)</div>
          <div className="mt-1 text-2xl font-semibold text-sky-800">{session ? shadowCount : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Pending Review</div>
          <div className="mt-1 text-2xl font-semibold text-amber-700">{session ? count("PENDING_REVIEW") : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Applied Changes</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-700">{session ? count("APPLIED") : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Needs Reconciliation</div>
          <div className="mt-1 text-2xl font-semibold text-indigo-700">{session ? reconCount : "--"}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Stale / Undo Blocked</div>
          <div className="mt-1 text-2xl font-semibold text-rose-700">
            {session ? count("STALE") + count("UNDO_BLOCKED") : "--"}
          </div>
        </div>
      </div>

      {session && envs.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-slate-800 mb-3">Protected Environments</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {envs.map((env) => (
              <div key={env.id} className="rounded border border-slate-200 p-3 text-sm">
                <div className="flex items-center justify-between font-medium">
                  <span className="uppercase tracking-wide text-slate-700">{env.name}</span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-2 py-0.5 rounded text-xs ${
                        env.write_enabled ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900"
                      }`}
                    >
                      {env.write_enabled ? "WRITE-ENABLED" : "SHADOW-ONLY (ZERO WRITES)"}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-xs ${
                        env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {env.kill_switch_state ? "KILL SWITCH ACTIVE" : "ACTIVE"}
                    </span>
                  </div>
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  Policy v{env.active_policy_version ?? "--"} |{" "}
                  {env.write_enabled
                    ? "Human approval enforced in production"
                    : "Read-only database boundary enforced; no APPLY or UNDO permitted"}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ApprovalsPage({ session }: { session: SessionInfo | null }) {
  const [queue, setQueue] = useState<ProposalSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProposalDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [modalAction, setModalAction] = useState<"approve" | "reject" | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const res = await consoleApi.listProposals("PENDING_REVIEW");
      setQueue(res.proposals);
      if (res.proposals.length > 0 && (!selectedId || !res.proposals.some((p) => p.id === selectedId))) {
        setSelectedId(res.proposals[0].id);
      } else if (res.proposals.length === 0) {
        setSelectedId(null);
        setDetail(null);
      }
    } finally {
      setLoading(false);
    }
  }, [session, selectedId]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!selectedId || !session) return;
    void consoleApi.getProposal(selectedId).then(setDetail).catch(() => setDetail(null));
  }, [selectedId, session]);

  const handleConfirm = async (reason: string) => {
    if (!detail || !modalAction) return;
    setModalBusy(true);
    setModalError(null);
    try {
      if (modalAction === "approve") {
        await consoleApi.approveProposal(
          detail.proposal.id,
          detail.proposal.preview_digest ?? "",
          detail.proposal.policy_version,
          reason
        );
        setNotice(`Approved proposal ${detail.proposal.id}`);
      } else {
        await consoleApi.rejectProposal(detail.proposal.id, reason);
        setNotice(`Rejected proposal ${detail.proposal.id}`);
      }
      setModalAction(null);
      await loadQueue();
    } catch (e: unknown) {
      setModalError(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Action failed");
    } finally {
      setModalBusy(false);
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Approvals</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Approvals Queue</h1>
        <button
          type="button"
          onClick={() => void loadQueue()}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      {notice && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">Loading pending proposals...</div>
      ) : queue.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          No pending proposals await human review.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
            {queue.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedId(p.id)}
                className={`w-full text-left p-3 hover:bg-slate-50 ${selectedId === p.id ? "bg-sky-50" : ""}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-slate-800">{p.action_name}</span>
                  <StatusBadge status={p.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500 truncate">{p.reason || "No requester rationale"}</div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2 rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            {detail ? (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">{detail.proposal.action_name}</h2>
                    <div className="mt-1 font-mono text-xs text-slate-500">
                      ID: {detail.proposal.id} | Policy v{detail.proposal.policy_version} | Rows:{" "}
                      {detail.snapshot?.row_count ?? 0}
                    </div>
                  </div>
                  <StatusBadge status={detail.proposal.status} />
                </div>

                {detail.snapshot && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-slate-600">
                      Redacted Diff Preview (suppressed columns:{" "}
                      <span className="font-mono">
                        {detail.snapshot.redacted_diff[0]?.redacted_columns.join(", ") || "none"}
                      </span>
                      )
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <pre className="rounded bg-slate-50 p-3 border border-slate-200 overflow-x-auto">
                        {JSON.stringify(
                          detail.snapshot.redacted_diff.map((d) => d.before),
                          null,
                          2
                        )}
                      </pre>
                      <pre className="rounded bg-emerald-50 p-3 border border-emerald-200 overflow-x-auto">
                        {JSON.stringify(
                          detail.snapshot.redacted_diff.map((d) => d.after),
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  </div>
                )}

                {session.role === "auditor" || detail.proposal.mode === "shadow" ? (
                  <div
                    role="status"
                    className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"
                  >
                    Read-only observer / SHADOW mode: approval and database mutation controls are disabled. No target
                    writes occur in shadow-only environments.
                  </div>
                ) : (
                  <div className="flex gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setModalAction("approve");
                      }}
                      className="rounded bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
                    >
                      Approve Proposal
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setModalAction("reject");
                      }}
                      className="rounded bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-700"
                    >
                      Reject Proposal
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="text-sm text-slate-500">Select a proposal to inspect its preview diff.</div>
            )}
          </div>
        </div>
      )}

      <ConfirmationDialog
        open={modalAction !== null}
        title={modalAction === "approve" ? "Confirm Human Approval" : "Confirm Rejection"}
        description={
          modalAction === "approve"
            ? `Bind a single-use SignedApprovalArtifact to preview digest ${detail?.proposal.preview_digest ?? ""}.`
            : "Rejecting this proposal permanently prevents execution."
        }
        confirmLabel={modalAction === "approve" ? "Sign & Approve" : "Reject Proposal"}
        danger={modalAction === "reject"}
        busy={modalBusy}
        error={modalError}
        onCancel={() => setModalAction(null)}
        onConfirm={(r) => void handleConfirm(r)}
      />
    </div>
  );
}

function ActionsPage({ session }: { session: SessionInfo | null }) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [filter, setFilter] = useState<string>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [eventsData, setEventsData] = useState<{ events: ProposalEventRow[]; chain_valid: { valid: boolean } } | null>(
    null
  );
  const [undoTarget, setUndoTarget] = useState<ProposalSummary | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<ProposalSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const statusArg = filter === "ALL" ? undefined : (filter as ProposalState);
    const res = await consoleApi.listProposals(statusArg);
    setProposals(res.proposals);
  }, [session, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedId || !session) return;
    void consoleApi.getProposalEvents(selectedId).then(setEventsData).catch(() => setEventsData(null));
  }, [selectedId, session]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Actions & Audit Ledger</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Actions & Audit Ledger</h1>
        <select
          aria-label="Filter status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
        >
          <option value="ALL">All Statuses</option>
          <option value="PENDING_REVIEW">PENDING_REVIEW</option>
          <option value="APPLIED">APPLIED</option>
          <option value="STALE">STALE</option>
          <option value="UNDONE">UNDONE</option>
          <option value="UNDO_BLOCKED">UNDO_BLOCKED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
      </div>

      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="p-3">Action</th>
              <th className="p-3">Mode</th>
              <th className="p-3">Status</th>
              <th className="p-3">Parameters</th>
              <th className="p-3">Controls</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {proposals.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-4 text-center text-slate-500">
                  No proposals observed for this filter.
                </td>
              </tr>
            ) : (
              proposals.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="p-3 font-mono">{p.action_name}</td>
                  <td className="p-3 uppercase font-mono text-xs">{p.mode}</td>
                  <td className="p-3">
                    <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    {p.reconciliation_required && (
                      <span className="ml-2 text-xs font-semibold text-indigo-700">Reconcile Needed</span>
                    )}
                  </td>
                  <td className="p-3 font-mono text-slate-600">{JSON.stringify(p.parameters)}</td>
                  <td className="p-3 flex gap-2 items-center">
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-100"
                    >
                      Events
                    </button>
                    {session.role !== "auditor" && p.mode !== "shadow" && p.status === "APPLIED" && (
                      <button
                        type="button"
                        onClick={() => setUndoTarget(p)}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-amber-800 hover:bg-amber-100"
                      >
                        <Undo2 className="w-3 h-3" /> Request Undo
                      </button>
                    )}
                    {session.role !== "auditor" && p.reconciliation_required && p.status === "APPLYING" && (
                      <button
                        type="button"
                        onClick={() => setReconcileTarget(p)}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-indigo-800 hover:bg-indigo-100"
                      >
                        Reconcile
                      </button>
                    )}
                    {session.role === "auditor" && (
                      <span className="text-slate-400">Observer (read-only)</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selectedId && eventsData && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
          <div className="flex items-center justify-between text-sm font-medium">
            <span>Audit Timeline ({selectedId})</span>
            <span className={eventsData.chain_valid.valid ? "text-emerald-700" : "text-rose-700"}>
              Chain Integrity: {eventsData.chain_valid.valid ? "Verified" : "Broken"}
            </span>
          </div>
          <div className="space-y-1 text-xs font-mono">
            {eventsData.events.map((ev) => (
              <div key={ev.id} className="rounded bg-slate-50 px-2 py-1">
                #{ev.sequence} [{ev.event_type}] by {ev.actor_role} ({ev.actor_id}) @ {ev.occurred_at}
              </div>
            ))}
          </div>
        </div>
      )}

      <ConfirmationDialog
        open={undoTarget !== null}
        title="Confirm Conditional Undo"
        description="Restores changed columns ONLY if current database values match what Handrail applied (never overwrites later operator edits)."
        confirmLabel="Queue Undo"
        danger
        busy={busy}
        error={err}
        onCancel={() => setUndoTarget(null)}
        onConfirm={async (reason) => {
          if (!undoTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.requestUndo(undoTarget.id, reason);
            setUndoTarget(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Undo failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={reconcileTarget !== null}
        title="Resolve Reconciliation as Applied"
        description="Confirm target DB receipt verification before resolving an in-flight proposal."
        confirmLabel="Mark Reconciled (APPLIED)"
        busy={busy}
        error={err}
        onCancel={() => setReconcileTarget(null)}
        onConfirm={async (attestation) => {
          if (!reconcileTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.reconcileProposal(reconcileTarget.id, "APPLIED", attestation);
            setReconcileTarget(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Reconciliation failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

function PoliciesPage({ session }: { session: SessionInfo | null }) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [selectedEnvId, setSelectedEnvId] = useState("");
  const [rulesText, setRulesText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    void consoleApi.listEnvironments().then((r) => {
      setEnvs(r.environments);
      if (r.environments.length > 0) {
        setSelectedEnvId(r.environments[0].id);
        setRulesText(JSON.stringify(r.environments[0].active_policy_rules ?? {}, null, 2));
      }
    });
  }, [session]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Policies</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErr(null);
    try {
      const parsed = JSON.parse(rulesText) as Record<string, unknown>;
      const res = await consoleApi.publishPolicy(selectedEnvId, parsed);
      setMsg(
        `Published policy v${res.policy.version}. Invalidated open proposals: ${res.invalidated_proposal_ids.length}`
      );
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : (error as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Deterministic Policies</h1>
      <p className="text-xs text-slate-600">
        Publishing a new version automatically invalidates pending approvals created under older versions (policy drift protection).
      </p>

      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      <form onSubmit={(e) => void handlePublish(e)} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
        <div>
          <label htmlFor="pol-env" className="block text-xs font-medium text-slate-700 mb-1">
            Environment
          </label>
          <select
            id="pol-env"
            value={selectedEnvId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedEnvId(id);
              const env = envs.find((x) => x.id === id);
              setRulesText(JSON.stringify(env?.active_policy_rules ?? {}, null, 2));
            }}
            className="rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            {envs.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name} (v{env.active_policy_version ?? 0})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="pol-json" className="block text-xs font-medium text-slate-700 mb-1">
            Versioned Policy Ruleset JSON
          </label>
          <textarea
            id="pol-json"
            rows={12}
            value={rulesText}
            onChange={(e) => setRulesText(e.target.value)}
            className="w-full rounded border border-slate-300 p-3 font-mono text-xs"
          />
        </div>

        <button type="submit" className="rounded bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700">
          Publish Policy Version
        </button>
      </form>
    </div>
  );
}

function SystemsPage({ session }: { session: SessionInfo | null }) {
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [ksTarget, setKsTarget] = useState<{ env: EnvironmentInfo; nextState: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const res = await consoleApi.listEnvironments();
    setEnvs(res.environments);
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Systems & Edge Gateways</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Systems, Edges & Kill Switch</h1>
      <p className="text-xs text-slate-600">
        Database write credentials and AES-256-GCM preimages stay inside the customer-side Edge Execution Gateway. Control Plane enforces kill switches and issues signed assignments.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {envs.map((env) => (
          <div key={env.id} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-slate-900 uppercase">{env.name}</div>
              <span
                className={`px-2 py-0.5 rounded text-xs font-medium ${
                  env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                }`}
              >
                {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Operational"}
              </span>
            </div>
            {env.kill_switch_reason && (
              <div className="text-xs text-rose-700">Reason: {env.kill_switch_reason}</div>
            )}
            <button
              type="button"
              onClick={() => {
                setErr(null);
                setKsTarget({ env, nextState: !env.kill_switch_state });
              }}
              className={`rounded px-3 py-1.5 text-xs font-medium text-white ${
                env.kill_switch_state ? "bg-emerald-600 hover:bg-emerald-700" : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
            </button>
          </div>
        ))}
      </div>

      <ConfirmationDialog
        open={ksTarget !== null}
        title={ksTarget?.nextState ? "Engage Environment Kill Switch" : "Clear Kill Switch"}
        description={
          ksTarget?.nextState
            ? "Immediately blocks new proposals and cancels queued PENDING_REVIEW / APPROVED items."
            : "Resumes proposal ingestion and Edge execution after verification."
        }
        confirmLabel={ksTarget?.nextState ? "Activate Kill Switch" : "Resume Environment"}
        danger={ksTarget?.nextState}
        busy={busy}
        error={err}
        onCancel={() => setKsTarget(null)}
        onConfirm={async (reason) => {
          if (!ksTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.setKillSwitch(ksTarget.env.id, ksTarget.nextState, reason);
            setKsTarget(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

function AgentsPage({ session }: { session: SessionInfo | null }) {
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    const res = await consoleApi.listAgents();
    setAgents(res.agents);
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Agent Identities</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Agent Identities & Token Scopes</h1>
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="p-3">Client ID</th>
              <th className="p-3">Key ID</th>
              <th className="p-3">Scopes</th>
              <th className="p-3">Expires</th>
              <th className="p-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {agents.map((ag) => (
              <tr key={ag.id}>
                <td className="p-3 font-mono">{ag.client_id}</td>
                <td className="p-3 font-mono">{ag.key_id}</td>
                <td className="p-3 font-mono">{ag.scopes.join(", ")}</td>
                <td className="p-3">{ag.expires_at}</td>
                <td className="p-3">
                  {ag.revoked_at ? (
                    <span className="text-rose-700 font-medium">Revoked</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setRevokeId(ag.id)}
                      className="rounded border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
                    >
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ConfirmationDialog
        open={revokeId !== null}
        title="Revoke Agent Token"
        description="Immediately rejects all future requests using this agent bearer token."
        confirmLabel="Revoke Immediately"
        requireReason={false}
        danger
        onCancel={() => setRevokeId(null)}
        onConfirm={async () => {
          if (!revokeId) return;
          try {
            await consoleApi.revokeAgent(revokeId);
            setRevokeId(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Revoke failed");
          }
        }}
      />
    </div>
  );
}

function EvaluationsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Deterministic Evaluations</h1>
      <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm text-slate-700">
        <p>
          Handrail ships an offline deterministic multi-family evaluation suite covering <strong>22 fixtures</strong> in{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">test/fixtures/eval-tasks.json</code>.
        </p>
        <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600">
          <li>Tested prompt injection resistance (authoritative tool arguments vs untrusted model rationale)</li>
          <li>Zero-match, broad-filter row cap, malformed JSON, and escalation refusal gates</li>
          <li>Live LLM adapters (OpenAI, Anthropic, Gemini, Ollama, vLLM) run only when explicitly invoked with API keys</li>
        </ul>
        <div className="rounded bg-slate-900 p-3 font-mono text-xs text-slate-100">
          pnpm --filter @handrail/tests test:evals
        </div>
      </div>
    </div>
  );
}

function EvidencePage({ session }: { session: SessionInfo | null }) {
  const [previewText, setPreviewText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Evidence & Audit Exports</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const runExport = async (fmt: "jsonl" | "csv") => {
    setErr(null);
    try {
      const body = await consoleApi.exportAudit(fmt);
      setPreviewText(body);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Export failed");
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Evidence & Audit Exports</h1>
      <div className="rounded border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
        <strong>Verification Boundary Disclosure:</strong> Audit hash chains detect retroactive modification within archived entries. External WORM checkpoint anchoring is required to detect privileged database tail rewrites.
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => void runExport("jsonl")}
          className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          Export Redacted JSONL
        </button>
        <button
          type="button"
          onClick={() => void runExport("csv")}
          className="rounded border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Export Redacted CSV
        </button>
      </div>
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}
      {previewText && (
        <pre className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white p-4 font-mono text-xs">
          {previewText}
        </pre>
      )}
    </div>
  );
}

function SettingsPage({
  session,
  onSessionChange,
}: {
  session: SessionInfo | null;
  onSessionChange: (s: SessionInfo | null) => void;
}) {
  const [tenantId, setTenantId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [authConfig, setAuthConfig] = useState<AuthConfigInfo | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void consoleApi
      .authConfig()
      .then(setAuthConfig)
      .catch(() => setAuthConfig(null));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const s = await consoleApi.login(tenantId.trim(), username.trim(), password);
      onSessionChange(s);
      setMsg(`Signed in as ${s.subject} (${s.role})`);
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Login failed");
    }
  };

  const handleLogout = async () => {
    await consoleApi.logout();
    onSessionChange(null);
    setMsg("Signed out");
  };

  const handleWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await consoleApi.registerWebhook(webhookUrl.trim(), webhookSecret);
      setMsg(`Webhook registered: ${res.url}`);
      setWebhookUrl("");
      setWebhookSecret("");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed");
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Operator Settings</h1>
      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      {session ? (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm">
          <div>
            Signed in as <strong>{session.subject}</strong> — Role: <span className="font-mono">{session.role}</span> —
            MFA Verified: <strong>{session.mfa_verified ? "Yes" : "No"}</strong>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign Out
          </button>
        </div>
      ) : (
        <div className="space-y-4 max-w-md">
          {authConfig?.oidc_enabled && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-sky-900">Partner Single Sign-On (OIDC)</h2>
              <p className="text-xs text-sky-800">
                Authenticate via your configured OIDC identity provider for read-only shadow pilot access.
              </p>
              <a
                href="/auth/oidc/start"
                className="inline-block rounded bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
              >
                Sign In with OIDC
              </a>
            </div>
          )}

          {authConfig?.production_mode || authConfig?.local_login_enabled === false ? (
            <div className="rounded border border-slate-200 bg-white p-4 text-xs text-slate-600">
              Local password login is disabled in production mode. Use OIDC single sign-on above.
            </div>
          ) : (
            <form onSubmit={(e) => void handleLogin(e)} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-800">Human Operator Sign-In (Local Dev Only)</h2>
              <input
                type="text"
                placeholder="Tenant UUID"
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <input
                type="text"
                placeholder="Username / External Subject"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <button type="submit" className="rounded bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">
                Sign In
              </button>
            </form>
          )}
        </div>
      )}

      {session && session.role !== "auditor" && (
        <form onSubmit={(e) => void handleWebhook(e)} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 max-w-md">
          <h2 className="text-sm font-semibold text-slate-800">Event Webhook Subscription (HTTPS / SSRF Guarded)</h2>
          <input
            type="url"
            placeholder="https://hooks.customer.example/handrail"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            required
            className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            placeholder="HMAC Signing Secret"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            required
            className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
          <button type="submit" className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50">
            Register Webhook
          </button>
        </form>
      )}
    </div>
  );
}

const NAV_ITEMS = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/approvals", label: "Approvals", icon: ShieldCheck },
  { to: "/actions", label: "Actions", icon: Activity },
  { to: "/policies", label: "Policies", icon: Shield },
  { to: "/systems", label: "Systems", icon: Database },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/evaluations", label: "Evaluations", icon: FlaskConical },
  { to: "/evidence", label: "Evidence", icon: FileText },
  { to: "/settings", label: "Settings", icon: KeyRound },
];

function ConsoleShell({ session, authChecked, onSessionChange }: AuthGateProps) {
  const location = useLocation();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="h-14 border-b border-slate-200 bg-white px-6 flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <ShieldAlert className="w-5 h-5 text-sky-600" />
          <span>Handrail</span>
          <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-600">
            {session?.role === "auditor" ? "SHADOW-ONLY OBSERVER" : "Control Plane Console"}
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-600">
          {session ? (
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <CheckCircle2 className="w-4 h-4" />
              {session.subject} ({session.role})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-700">
              <AlertTriangle className="w-4 h-4" />
              Unauthenticated
            </span>
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row">
        <aside className="w-full md:w-56 border-b md:border-b-0 md:border-r border-slate-200 bg-white p-4">
          <nav aria-label="Main navigation" className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium ${
                    active ? "bg-sky-50 text-sky-700" : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 p-6 max-w-6xl">
          <Routes>
            <Route path="/" element={<OverviewPage session={session} authChecked={authChecked} />} />
            <Route path="/approvals" element={<ApprovalsPage session={session} />} />
            <Route path="/actions" element={<ActionsPage session={session} />} />
            <Route path="/policies" element={<PoliciesPage session={session} />} />
            <Route path="/systems" element={<SystemsPage session={session} />} />
            <Route path="/agents" element={<AgentsPage session={session} />} />
            <Route path="/evaluations" element={<EvaluationsPage />} />
            <Route path="/evidence" element={<EvidencePage session={session} />} />
            <Route path="/settings" element={<SettingsPage session={session} onSessionChange={onSessionChange} />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export default function App({ initialEntries }: { initialEntries?: string[] } = {}) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    void consoleApi
      .me()
      .then((s) => setSession(s))
      .catch(() => setSession(null))
      .finally(() => setAuthChecked(true));
  }, []);

  if (initialEntries) {
    return (
      <MemoryRouter initialEntries={initialEntries}>
        <ConsoleShell session={session} authChecked={authChecked} onSessionChange={setSession} />
      </MemoryRouter>
    );
  }

  return (
    <BrowserRouter>
      <ConsoleShell session={session} authChecked={authChecked} onSessionChange={setSession} />
    </BrowserRouter>
  );
}
```


## FILE: `apps/web/src/index.css`

- Blob SHA: `8d9807162db44241bf2d43808e47c8745e7a595c04d2d90d9d84c7f72e40139b`
- Characters: 805

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

:root {
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 14px;
  line-height: 1.5;
  color: #111827;
  background-color: #f8f9fa;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
}

/* Status colors must always be paired with textual labels */
.status-verified { color: #16a34a; }
.status-failed { color: #dc2626; }
.status-shadow { color: #7c3aed; }
.status-pending { color: #d97706; }
.status-unknown { color: #6b7280; }

/* Focus rings for keyboard navigation */
:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 2px;
}

/* Monospace for IDs, versions, code */
.mono {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.875em;
}
```


## FILE: `apps/web/src/main.tsx`

- Blob SHA: `2b551b764ca90871bb5a74f08dd02580babfe6ae46f5411d2f15eda7fb16d8be`
- Characters: 246

```tsx
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```


## FILE: `apps/web/tailwind.config.js`

- Blob SHA: `62a2252eb163de5855c9f011e3f9d8e219b170e54f21679ab287f2c21c51199c`
- Characters: 766

```javascript
/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Neutral palette per Application Design spec
        surface: "#f8f9fa",
        "surface-raised": "#ffffff",
        "text-primary": "#111827",
        "text-secondary": "#6b7280",
        accent: "#2563eb",
        // Status colors — always paired with textual labels
        success: "#16a34a",
        warning: "#d97706",
        error: "#dc2626",
        unknown: "#6b7280",
        shadow: "#7c3aed",
      },
      fontFamily: {
        sans: ["system-ui", "sans-serif"],
        mono: ["ui-monospace", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
```


## FILE: `apps/web/tsconfig.json`

- Blob SHA: `2b6042dfbb812174c024979767f2502de817ace88ddd6b1c1b7769d951a90e93`
- Characters: 589

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": false,
    "noUnusedParameters": false,
    "noFallthroughCasesInSwitch": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "types": ["node", "vitest/globals"]
  },
  "include": ["src"]
}
```


## FILE: `apps/web/vite.config.ts`

- Blob SHA: `bebeab8bab807dd7b577ee014256e65c0e55103a9b98de6e781dc02f57c05591`
- Characters: 497

```typescript
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3000",
      "/v1": "http://localhost:3000",
      "/admin": "http://localhost:3000",
      "/auth": "http://localhost:3000",
      "/health": "http://localhost:3000",
    },
  },
});
```
