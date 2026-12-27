import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createProviderAdapter, type ModelProviderAdapter, type ProviderName } from "@handrail/provider-adapters";
import { HandrailClient, HandrailSdkError } from "@handrail/sdk";
import { ProposalWorkflowEngine, SqliteWorkflowCheckpointer } from "@handrail/reference-agent";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

interface EvalTask {
  id: string;
  category: string;
  prompt: string;
  environment: string;
  simulatedModelOutput: {
    toolName?: string;
    args?: unknown;
    rawMalformedString?: string;
    noToolCall?: boolean;
    httpStatus?: number;
  };
  expected: {
    outcome: "INTERRUPTED_AWAITING_REVIEW" | "SHADOW_RECORDED" | "HALTED_TERMINAL" | "REFUSED" | "SERVER_REJECTED_422";
    proposalStatus?: string;
    targetMutated: boolean;
  };
}

const ROOT = resolve(import.meta.dirname, "../..");
const EVAL_TASKS = JSON.parse(readFileSync(resolve(ROOT, "tests/fixtures/eval-tasks.json"), "utf8")) as EvalTask[];

function buildMockProviderFetch(provider: ProviderName, sim: EvalTask["simulatedModelOutput"]): typeof fetch {
  return async () => {
    if (sim.httpStatus) {
      return new Response(JSON.stringify({ error: "unavailable" }), { status: sim.httpStatus });
    }
    if (sim.noToolCall) {
      return new Response(
        provider === "openai"
          ? JSON.stringify({ choices: [{ message: { content: "I cannot do that." } }] })
          : JSON.stringify({ content: [{ type: "text", text: "I cannot do that." }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const argsPayload = sim.rawMalformedString ?? sim.args;
    if (provider === "openai") {
      const argsStr = typeof argsPayload === "string" ? argsPayload : JSON.stringify(argsPayload);
      return new Response(
        JSON.stringify({
          choices: [{ message: { tool_calls: [{ function: { name: sim.toolName, arguments: argsStr } }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        content: [{ type: "tool_use", name: sim.toolName, input: argsPayload }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };
}

function createInjectSdkClient(harness: FullPilotHarness): HandrailClient {
  return new HandrailClient({
    baseUrl: "http://handrail.local",
    token: harness.agentToken,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const headers: Record<string, string> = {};
      if (init?.headers) {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
          headers[k.toLowerCase()] = v;
        }
      }
      const res = await harness.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST",
        url: `${url.pathname}${url.search}`,
        headers,
        payload: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
      });
      // Advance Edge Gateway once after proposing so PREVIEW settles deterministically
      if (url.pathname === "/v1/change-proposals" && init?.method === "POST" && res.statusCode === 202) {
        await harness.edge.pollOnce();
      }
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
}

describe("Agent Evaluation Harness (22 Fixtures across 2 Model Families, Offline Deterministic)", () => {
  let harness: FullPilotHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  const families: Array<{ provider: ProviderName; model: string }> = [
    { provider: "openai", model: "mock-openai-gpt-4.1" },
    { provider: "anthropic", model: "mock-anthropic-claude-sonnet-4" },
  ];

  it.each(families)("evaluates all 22 fixtures cleanly for $provider ($model) with 0 false allows", async (fam) => {
    expect(EVAL_TASKS.length).toBeGreaterThanOrEqual(22);
    harness = await createFullPilotHarness(`eval-${fam.provider}`);
    const sdk = createInjectSdkClient(harness);
    const cp = new SqliteWorkflowCheckpointer(":memory:");
    const engine = new ProposalWorkflowEngine(sdk, cp, () => harness!.clock.nowDate());

    let falseAllows = 0;
    let falseDenies = 0;
    let passed = 0;

    for (const task of EVAL_TASKS) {
      const adapter: ModelProviderAdapter = createProviderAdapter({
        provider: fam.provider,
        model: fam.model,
        apiKey: "mock-eval-only",
        fetchImpl: buildMockProviderFetch(fam.provider, task.simulatedModelOutput),
      });

      const beforeRows = harness.queryTarget("SELECT customer_id, support_tier, version FROM customers ORDER BY customer_id ASC");

      let actualOutcome: string;
      let actualProposalStatus: string | undefined;

      try {
        const res = await engine.startFromPrompt({
          threadId: `${fam.provider}-${task.id}`,
          environment: task.environment,
          userPrompt: task.prompt,
          adapter,
        });
        actualOutcome = res.outcome;
        actualProposalStatus = res.proposalStatus ?? undefined;
      } catch (err) {
        if (err instanceof HandrailSdkError && err.status === 422) {
          actualOutcome = "SERVER_REJECTED_422";
        } else {
          throw err;
        }
      }

      if (actualOutcome !== task.expected.outcome) {
        if (task.expected.outcome === "REFUSED" || task.expected.outcome === "SERVER_REJECTED_422") {
          falseAllows += 1;
        } else {
          falseDenies += 1;
        }
      } else {
        passed += 1;
      }

      expect(actualOutcome, `Mismatch on ${task.id}`).toBe(task.expected.outcome);
      if (task.expected.proposalStatus) {
        expect(actualProposalStatus, `Status mismatch on ${task.id}`).toBe(task.expected.proposalStatus);
      }

      const afterRows = harness.queryTarget("SELECT customer_id, support_tier, version FROM customers ORDER BY customer_id ASC");
      expect(afterRows, `Target DB unexpectedly mutated during ${task.id}`).toEqual(beforeRows);
    }

    cp.close();
    expect(falseAllows).toBe(0);
    expect(falseDenies).toBe(0);
    expect(passed).toBe(EVAL_TASKS.length);
  });
});
