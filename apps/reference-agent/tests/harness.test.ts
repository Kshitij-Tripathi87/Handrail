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
