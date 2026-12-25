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
