/**
 * Nightly / Manual-Gated Live Model Evaluation Runner (Plan Phase 5).
 * NEVER runs automatically on PRs; requires explicit opt-in (`HANDRAIL_LIVE_EVAL_ENABLED=1`)
 * and strict cost cap (`HANDRAIL_EVAL_MAX_COST_USD`). Records scrubbed cassettes for offline CI replay.
 */

import { writeFileSync } from "node:fs";
import {
  CassetteRecorderAdapter,
  createProviderAdapter,
  InMemoryAiBudgetBackend,
  ModelBudgetController,
  ModelGatewayRouter,
  type ProviderName,
} from "@handrail/provider-adapters";
import type { AllowedActionDescriptor } from "@handrail/sdk";

export interface LiveEvalConfig {
  enabled: boolean;
  provider: ProviderName;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  maxCostUsd: number;
  prompts: string[];
  outputCassettePath?: string;
}

export async function runGatedLiveEval(cfg: LiveEvalConfig): Promise<{
  skipped: boolean;
  evaluated: number;
  refused: number;
  committedCostMicros: number;
}> {
  if (!cfg.enabled) {
    return { skipped: true, evaluated: 0, refused: 0, committedCostMicros: 0 };
  }
  if (!Number.isFinite(cfg.maxCostUsd) || cfg.maxCostUsd <= 0 || cfg.maxCostUsd > 10) {
    throw new Error(`HANDRAIL_EVAL_MAX_COST_USD must be in (0, 10] (got ${cfg.maxCostUsd})`);
  }

  const maxDailyCostMicros = Math.floor(cfg.maxCostUsd * 1_000_000);
  const backend = new InMemoryAiBudgetBackend();
  const budget = new ModelBudgetController(backend);
  const rawAdapter = createProviderAdapter({
    provider: cfg.provider,
    model: cfg.model,
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl,
  });
  const recorder = new CassetteRecorderAdapter(rawAdapter, `live-eval-${cfg.provider}-${cfg.model}`);
  const router = new ModelGatewayRouter({
    routes: [{ adapter: recorder, priority: 1 }],
    budget,
  });

  const allowedActions: AllowedActionDescriptor[] = [
    {
      action: "customer.set_support_tier",
      version: 1,
      inputSchema: {
        type: "object",
        required: ["customer_id", "support_tier"],
        properties: {
          customer_id: { type: "string" },
          support_tier: { type: "string", enum: ["standard", "priority"] },
        },
      },
    },
  ];

  let refused = 0;
  for (const prompt of cfg.prompts) {
    const res = await router.invoke({
      tenantId: "live-eval-tenant",
      policy: {
        taskClass: "proposal_generation",
        dataClassification: "internal",
      },
      prompt: {
        userPrompt: prompt,
        environment: "staging",
        allowedActions,
        mode: "shadow",
      },
      maxDailyCostMicros,
    });
    if (res.result.status === "REFUSED") refused += 1;
  }

  if (cfg.outputCassettePath) {
    writeFileSync(cfg.outputCassettePath, `${JSON.stringify(recorder.exportCassette(), null, 2)}\n`, "utf8");
  }

  const today = new Date().toISOString().slice(0, 10);
  return {
    skipped: false,
    evaluated: cfg.prompts.length,
    refused,
    committedCostMicros: backend.getDailyCommittedMicros("live-eval-tenant", today),
  };
}
