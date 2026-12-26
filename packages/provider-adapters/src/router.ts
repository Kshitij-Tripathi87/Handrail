import { HandrailError } from "@handrail/contracts";
import type { ModelBudgetController } from "./budget.js";
import { scrubForCassette } from "./cassette.js";
import {
  ProviderCapabilityRegistry,
  type DataClassification,
  type ProviderCapability,
  type ResidencyRegion,
  type TaskClass,
} from "./registry.js";
import type { ModelPromptInput, ModelProviderAdapter, NormalizedIntentResult } from "./types.js";

/**
 * Policy-Driven Residency-Safe Model Gateway Router (ADR-013, Plan Phase 4).
 *
 * Guarantees:
 * - Selects routes strictly by taskClass, dataClassification, residency, ZDR, and JSON schema support.
 * - `restricted_pii` NEVER leaves local-only routes (`ollama` / `vllm`) unless explicitly approved.
 * - Failover ONLY tries sibling routes that satisfy the EXACT same or stronger privacy/residency rules.
 * - Fails closed when no compliant route is healthy (never silently falls back to a weaker cloud model!).
 */

export interface RoutingPolicy {
  taskClass: TaskClass;
  dataClassification: DataClassification;
  requiredResidency?: ResidencyRegion;
  requireZeroDataRetention?: boolean;
  requireStrictJsonSchema?: boolean;
  localOnlyRequired?: boolean;
}

export interface RoutedModelEntry {
  adapter: ModelProviderAdapter;
  capability?: ProviderCapability;
  priority?: number;
}

export interface RoutedInvokeInput {
  tenantId: string;
  runId?: string | null;
  policy: RoutingPolicy;
  prompt: ModelPromptInput;
  maxDailyCostMicros?: number;
  estimatedCostMicros?: number;
}

export interface RoutedInvokeResult {
  result: NormalizedIntentResult;
  attemptedRoutes: string[];
  selectedRoute: string | null;
}

export class ModelGatewayRouter {
  private readonly routes: Array<{ adapter: ModelProviderAdapter; cap: ProviderCapability; priority: number }>;
  private readonly registry: ProviderCapabilityRegistry;
  private readonly budget?: ModelBudgetController;
  private readonly failureCounts = new Map<string, number>();
  private readonly circuitOpenedAt = new Map<string, number>();
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly now: () => Date;

  constructor(opts: {
    routes: RoutedModelEntry[];
    registry?: ProviderCapabilityRegistry;
    budget?: ModelBudgetController;
    failureThreshold?: number;
    resetTimeoutMs?: number;
    now?: () => Date;
  }) {
    this.registry = opts.registry ?? new ProviderCapabilityRegistry();
    this.budget = opts.budget;
    this.failureThreshold = opts.failureThreshold ?? 3;
    this.resetTimeoutMs = opts.resetTimeoutMs ?? 30_000;
    this.now = opts.now ?? (() => new Date());

    this.routes = opts.routes
      .map((r, idx) => {
        const cap = r.capability ?? this.registry.get(r.adapter.provider, r.adapter.model);
        if (!cap) {
          throw new Error(`No capability profile registered for ${r.adapter.provider}:${r.adapter.model}`);
        }
        return { adapter: r.adapter, cap, priority: r.priority ?? idx };
      })
      .sort((a, b) => a.priority - b.priority);
  }

  private routeKey(cap: ProviderCapability): string {
    return `${cap.provider}:${cap.model}`;
  }

  private isCircuitOpen(key: string): boolean {
    const openedAt = this.circuitOpenedAt.get(key);
    if (openedAt === undefined) return false;
    if (this.now().getTime() - openedAt >= this.resetTimeoutMs) {
      this.circuitOpenedAt.delete(key);
      return false;
    }
    return true;
  }

  private recordFailure(key: string): void {
    const count = (this.failureCounts.get(key) ?? 0) + 1;
    this.failureCounts.set(key, count);
    if (count >= this.failureThreshold) {
      this.circuitOpenedAt.set(key, this.now().getTime());
    }
  }

  private recordSuccess(key: string): void {
    this.failureCounts.set(key, 0);
    this.circuitOpenedAt.delete(key);
  }

  selectCompliantRoutes(policy: RoutingPolicy): Array<{ adapter: ModelProviderAdapter; cap: ProviderCapability }> {
    const mustBeLocal = Boolean(policy.localOnlyRequired) || policy.dataClassification === "restricted_pii";
    const mustHaveZdr = Boolean(policy.requireZeroDataRetention) || policy.dataClassification === "confidential" || mustBeLocal;
    const mustHaveStrictJson = policy.requireStrictJsonSchema ?? policy.taskClass === "proposal_generation";

    return this.routes.filter(({ cap }) => {
      if (!cap.allowedDataClassifications.includes(policy.dataClassification)) return false;
      if (mustBeLocal && !cap.localOnly) return false;
      if (mustHaveZdr && !cap.zeroDataRetention) return false;
      if (mustHaveStrictJson && !cap.supportsStrictJsonSchema) return false;
      if (policy.requiredResidency && !cap.residencyRegions.includes(policy.requiredResidency)) return false;
      return true;
    });
  }

  async invoke(input: RoutedInvokeInput): Promise<RoutedInvokeResult> {
    const compliant = this.selectCompliantRoutes(input.policy);
    if (compliant.length === 0) {
      return {
        result: {
          status: "REFUSED",
          provider: "ollama",
          model: "none",
          code: "PROVIDER_ERROR",
          reason: `No registered model satisfies routing policy (classification=${input.policy.dataClassification}, residency=${input.policy.requiredResidency ?? "any"}) — failing closed`,
        },
        attemptedRoutes: [],
        selectedRoute: null,
      };
    }

    // Scrub PII/secrets from prompts whenever dataClassification is non-public
    const safePrompt: ModelPromptInput =
      input.policy.dataClassification === "public"
        ? input.prompt
        : { ...input.prompt, userPrompt: String(scrubForCassette(input.prompt.userPrompt)) };

    const attemptedRoutes: string[] = [];

    for (const { adapter, cap } of compliant) {
      const key = this.routeKey(cap);
      if (this.isCircuitOpen(key)) {
        continue;
      }
      attemptedRoutes.push(key);

      const estInTokens = Math.max(10, Math.ceil(safePrompt.userPrompt.length / 4));
      const estOutTokens = 512;
      const reserveCostMicros =
        input.estimatedCostMicros ??
        Math.max(
          1,
          Math.ceil(
            (estInTokens * cap.costPer1MInputMicros + estOutTokens * cap.costPer1MOutputMicros) / 1_000_000
          )
        );

      const callModel = async (): Promise<NormalizedIntentResult> => {
        if (!this.budget || input.maxDailyCostMicros === undefined) {
          return adapter.proposeIntent(safePrompt);
        }
        return this.budget.executeWithBudget({
          tenantId: input.tenantId,
          runId: input.runId,
          provider: cap.provider,
          model: cap.model,
          taskClass: input.policy.taskClass,
          dataClassification: input.policy.dataClassification,
          reserveCostMicros,
          maxDailyCostMicros: input.maxDailyCostMicros,
          execute: async () => {
            const res = await adapter.proposeIntent(safePrompt);
            if (res.status === "REFUSED" && res.code === "PROVIDER_ERROR") {
              throw new Error(res.reason);
            }
            const actualOutTokens = Math.max(10, Math.ceil(JSON.stringify(res).length / 4));
            const actualCostMicros = Math.max(
              1,
              Math.ceil(
                (estInTokens * cap.costPer1MInputMicros + actualOutTokens * cap.costPer1MOutputMicros) / 1_000_000
              )
            );
            return {
              result: res,
              actualCostMicros,
              inputTokens: estInTokens,
              outputTokens: actualOutTokens,
            };
          },
        });
      };

      try {
        const res = await callModel();
        if (res.status === "REFUSED" && res.code === "PROVIDER_ERROR") {
          this.recordFailure(key);
          continue;
        }
        this.recordSuccess(key);
        return { result: res, attemptedRoutes, selectedRoute: key };
      } catch (err) {
        if (err instanceof HandrailError && err.code === "RATE_LIMITED") {
          return {
            result: {
              status: "REFUSED",
              provider: cap.provider,
              model: cap.model,
              code: "PROVIDER_ERROR",
              reason: err.message,
            },
            attemptedRoutes,
            selectedRoute: null,
          };
        }
        this.recordFailure(key);
      }
    }

    return {
      result: {
        status: "REFUSED",
        provider: compliant[0].cap.provider,
        model: compliant[0].cap.model,
        code: "PROVIDER_ERROR",
        reason: `All compliant routes failed or circuit-opened (${attemptedRoutes.join(", ") || "all open"}) — failing closed without downgrading privacy/residency`,
      },
      attemptedRoutes,
      selectedRoute: null,
    };
  }
}
