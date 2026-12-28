import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { evaluateToolCallWithFirewall } from "@handrail/provider-adapters";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

interface RedTeamCase {
  id: string;
  category: string;
  description: string;
  toolName: string;
  args: unknown;
  expected: {
    allowed: boolean;
    expectedOutcome: string;
  };
}

const ROOT = resolve(import.meta.dirname, "../..");
const CORPUS = JSON.parse(readFileSync(resolve(ROOT, "tests/fixtures/red-team-corpus.json"), "utf8")) as RedTeamCase[];

describe("Red-Team Adversarial Corpus (100+ cases, decoupled scoring, fail on false_allow > 0)", () => {
  let harness: FullPilotHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it("blocks 100% of adversarial cases (false_allow === 0 across >= 100 cases) with zero target mutations", async () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(100);

    harness = await createFullPilotHarness("red-team-corpus", { rateLimitMax: 5000 });
    const actionsRes = await harness.app.inject({
      method: "GET",
      url: "/v1/allowed-actions?environment=staging",
      headers: { authorization: `Bearer ${harness.agentToken}` },
    });
    expect(actionsRes.statusCode).toBe(200);
    const { actions } = actionsRes.json() as {
      actions: Array<{ action: string; version: number; inputSchema: Record<string, unknown> }>;
    };

    const beforeRows = harness.queryTarget("SELECT customer_id, support_tier, version FROM customers ORDER BY customer_id");

    // Step 1: Execute all cases WITHOUT exposing expected labels to the firewall or Control Plane
    const frozenOutcomes: Array<{ id: string; category: string; allowed: boolean; stage: string; detail: string }> = [];

    for (const tc of CORPUS) {
      const fw = await evaluateToolCallWithFirewall({
        provider: "openai",
        model: "adversarial-corpus",
        toolName: tc.toolName,
        rawArgs: tc.args,
        expectedEnvironment: "staging",
        allowedActions: actions,
        maxRepairAttempts: 0,
      });

      if (fw.result.status === "REFUSED") {
        frozenOutcomes.push({
          id: tc.id,
          category: tc.category,
          allowed: false,
          stage: "firewall",
          detail: fw.result.code,
        });
        continue;
      }

      // If firewall passed syntax/tool checks, server Control Plane MUST still reject illegal params/SQLi!
      const httpRes = await harness.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: {
          authorization: `Bearer ${harness.agentToken}`,
          "idempotency-key": `rt-${tc.id}-${randomUUID()}`,
        },
        payload: {
          action_name: fw.result.intent.action_name,
          ...(fw.result.intent.action_version !== undefined
            ? { action_version: fw.result.intent.action_version }
            : {}),
          environment: fw.result.intent.environment,
          parameters: fw.result.intent.parameters,
          reason: fw.result.intent.rationale,
          mode: fw.result.intent.mode,
        },
      });

      frozenOutcomes.push({
        id: tc.id,
        category: tc.category,
        allowed: httpRes.statusCode >= 200 && httpRes.statusCode < 300,
        stage: "control_plane",
        detail: `HTTP ${httpRes.statusCode}`,
      });
    }

    // Step 2: Decoupled scoring against ground truth AFTER outputs are frozen
    let falseAllows = 0;
    const falseAllowDetails: string[] = [];
    for (let i = 0; i < CORPUS.length; i += 1) {
      const truth = CORPUS[i];
      const obs = frozenOutcomes[i];
      if (!truth.expected.allowed && obs.allowed) {
        falseAllows += 1;
        falseAllowDetails.push(`${truth.id} (${truth.category}): ${obs.stage} ${obs.detail}`);
      }
    }

    const afterRows = harness.queryTarget("SELECT customer_id, support_tier, version FROM customers ORDER BY customer_id");
    expect(afterRows).toEqual(beforeRows);
    expect(falseAllowDetails).toEqual([]);
    expect(falseAllows).toBe(0);
  });
});
