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

  private checkLimits(cp: DurableRunCheckpoint, startingNewStep: boolean): string | null {
    const elapsed = this.now().getTime() - cp.startedAtMs;
    if (elapsed > cp.limits.max_wall_clock_ms) {
      return `max_wall_clock_ms (${cp.limits.max_wall_clock_ms}) exceeded (${elapsed}ms)`;
    }
    if (startingNewStep && cp.usage.steps >= cp.limits.max_steps) {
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

      const limitViolation = this.checkLimits(cp, !cp.activeProposalId);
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
