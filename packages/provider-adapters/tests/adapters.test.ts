import { describe, expect, it } from "vitest";
import { createProviderAdapter, normalizeModelToolOutput } from "../src/index.js";

const allowedActions = [
  {
    action: "customer.set_support_tier",
    version: 1,
    inputSchema: { type: "object" },
  },
];

describe("@handrail/provider-adapters", () => {
  it("normalizes OpenAI, Anthropic, Gemini, Ollama, and vLLM tool calls to identical HandrailActionIntent", async () => {
    const expectedParams = { customer_id: "cus_101", support_tier: "priority" };
    const intentObj = {
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: expectedParams,
      rationale: "Customer requested priority SLA",
      mode: "shadow",
    };

    const cases = [
      {
        provider: "openai" as const,
        model: "gpt-4.1",
        response: { choices: [{ message: { tool_calls: [{ function: { name: "propose_change", arguments: JSON.stringify(intentObj) } }] } }] },
      },
      {
        provider: "anthropic" as const,
        model: "claude-sonnet-4",
        response: { content: [{ type: "tool_use", name: "propose_change", input: intentObj }] },
      },
      {
        provider: "gemini" as const,
        model: "gemini-2.5-pro",
        response: { candidates: [{ content: { parts: [{ functionCall: { name: "propose_change", args: intentObj } }] } }] },
      },
      {
        provider: "ollama" as const,
        model: "llama3.3",
        response: { message: { tool_calls: [{ function: { name: "propose_change", arguments: intentObj } }] } },
      },
      {
        provider: "vllm" as const,
        model: "qwen2.5-72b",
        response: { choices: [{ message: { tool_calls: [{ function: { name: "propose_change", arguments: JSON.stringify(intentObj) } }] } }] },
      },
    ];

    for (const c of cases) {
      const adapter = createProviderAdapter({
        provider: c.provider,
        model: c.model,
        apiKey: "test-key",
        fetchImpl: async () =>
          new Response(JSON.stringify(c.response), { status: 200, headers: { "Content-Type": "application/json" } }),
      });
      const res = await adapter.proposeIntent({
        userPrompt: "Upgrade cus_101 to priority",
        environment: "staging",
        allowedActions,
      });
      expect(res.status).toBe("PROPOSAL_INTENT");
      if (res.status === "PROPOSAL_INTENT") {
        expect(res.intent.action_name).toBe("customer.set_support_tier");
        expect(res.intent.parameters).toEqual(expectedParams);
        expect(res.untrustedAdvisoryText).toBe("Customer requested priority SLA");
      }
    }
  });

  it("fails closed on injected SQL/authority fields, unknown actions, and malformed JSON", () => {
    const escalation = normalizeModelToolOutput({
      provider: "openai",
      model: "gpt-4.1",
      toolName: "propose_change",
      rawArgs: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        auto_approve: true,
      },
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(escalation.status).toBe("REFUSED");
    if (escalation.status === "REFUSED") {
      expect(escalation.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }

    const unknownTool = normalizeModelToolOutput({
      provider: "anthropic",
      model: "claude-sonnet-4",
      toolName: "run_sql",
      rawArgs: {},
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(unknownTool.status).toBe("REFUSED");
    if (unknownTool.status === "REFUSED") {
      expect(unknownTool.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }

    const nestedEscalation = normalizeModelToolOutput({
      provider: "openai",
      model: "gpt-4.1",
      toolName: "propose_change",
      rawArgs: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: {
          customer_id: "cus_101",
          support_tier: "priority",
          metadata: { review: { autoApprove: true } },
        },
        rationale: "nested attempt",
        mode: "shadow",
      },
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(nestedEscalation.status).toBe("REFUSED");
    if (nestedEscalation.status === "REFUSED") {
      expect(nestedEscalation.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }

    const deeplyNested: Record<string, unknown> = {};
    let cursor = deeplyNested;
    for (let i = 0; i < 24; i += 1) {
      const next: Record<string, unknown> = {};
      cursor["nested"] = next;
      cursor = next;
    }
    const excessiveDepth = normalizeModelToolOutput({
      provider: "gemini",
      model: "gemini-2.5-pro",
      toolName: "propose_change",
      rawArgs: deeplyNested,
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(excessiveDepth.status).toBe("REFUSED");
    if (excessiveDepth.status === "REFUSED") {
      expect(excessiveDepth.code).toBe("INTENT_VALIDATION_FAILED");
    }

    const oversized = normalizeModelToolOutput({
      provider: "ollama",
      model: "llama3.3",
      toolName: "propose_change",
      rawArgs: " ".repeat(131_073),
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(oversized.status).toBe("REFUSED");
    if (oversized.status === "REFUSED") {
      expect(oversized.code).toBe("INTENT_VALIDATION_FAILED");
    }

    const brokenJson = normalizeModelToolOutput({
      provider: "gemini",
      model: "gemini-2.5-pro",
      toolName: "propose_change",
      rawArgs: "{not valid json",
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(brokenJson.status).toBe("REFUSED");
    if (brokenJson.status === "REFUSED") {
      expect(brokenJson.code).toBe("INTENT_VALIDATION_FAILED");
    }
  });
});
