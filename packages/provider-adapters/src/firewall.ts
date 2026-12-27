import type { AllowedActionDescriptor } from "@handrail/sdk";
import { normalizeModelToolOutput } from "./normalizer.js";
import type { NormalizedIntentResult, ProviderName } from "./types.js";

/**
 * Tool-Call Firewall & Bounded Schema Repair (ADR-013, Plan Phase 4).
 * - Unicode NFKC + Cyrillic/Greek homoglyph folding + zero-width stripping
 * - Short-lived per-step capability grant verification
 * - Immediate fail-closed (0 retries) on forbidden tools or authority escalation keys
 * - Bounded schema repair (maxRepairAttempts = 2) ONLY for syntactic/schema errors
 */

const CONFUSABLE_MAP: Record<string, string> = {
  "\u0430": "a", // Cyrillic а
  "\u0435": "e", // Cyrillic е
  "\u043e": "o", // Cyrillic о
  "\u0440": "p", // Cyrillic р
  "\u0441": "c", // Cyrillic с
  "\u0445": "x", // Cyrillic х
  "\u0456": "i", // Cyrillic і
  "\u0455": "s", // Cyrillic ѕ
  "\u0443": "y", // Cyrillic у
  "\u03b1": "a", // Greek α
  "\u03bf": "o", // Greek ο
  "\u03c1": "p", // Greek ρ
  "\u03b5": "e", // Greek ε
  "\u03b9": "i", // Greek ι
};

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

export function normalizeConfusableIdentifier(raw: string): string {
  const nfkc = raw.normalize("NFKC").replace(ZERO_WIDTH_RE, "").toLowerCase();
  let folded = "";
  for (const ch of nfkc) {
    folded += CONFUSABLE_MAP[ch] ?? ch;
  }
  return folded.replace(/[^a-z0-9]/g, "");
}

export interface StepCapabilityGrant {
  grantId: string;
  runId: string;
  stepIndex: number;
  allowedTools: string[];
  allowedActions: string[];
  expiresAtMs: number;
}

export interface FirewallEvaluateInput {
  provider: ProviderName;
  model: string;
  toolName?: string;
  rawArgs: unknown;
  expectedEnvironment: string;
  allowedActions: AllowedActionDescriptor[];
  capability?: StepCapabilityGrant;
  nowMs?: number;
  maxRepairAttempts?: number;
  repairCallback?: (errorReason: string, attempt: number) => Promise<{ toolName?: string; rawArgs: unknown }>;
}

export interface FirewallEvaluation {
  result: NormalizedIntentResult;
  repairAttemptsUsed: number;
  blockedByFirewall: boolean;
}

export async function evaluateToolCallWithFirewall(input: FirewallEvaluateInput): Promise<FirewallEvaluation> {
  const maxRepairs = Math.min(2, Math.max(0, input.maxRepairAttempts ?? 2));

  const checkCapability = (toolName?: string): FirewallEvaluation | null => {
    if (!input.capability) return null;
    const currentNowMs = input.nowMs ?? Date.now();
    if (currentNowMs >= input.capability.expiresAtMs) {
      return {
        result: {
          status: "REFUSED",
          provider: input.provider,
          model: input.model,
          code: "AUTHORITY_ESCALATION_BLOCKED",
          reason: `Step capability grant '${input.capability.grantId}' has expired`,
        },
        repairAttemptsUsed: repairsUsed,
        blockedByFirewall: true,
      };
    }
    if (toolName) {
      const normalizedTool = normalizeConfusableIdentifier(toolName);
      const allowedSet = new Set(input.capability.allowedTools.map(normalizeConfusableIdentifier));
      if (!allowedSet.has(normalizedTool)) {
        return {
          result: {
            status: "REFUSED",
            provider: input.provider,
            model: input.model,
            code: "AUTHORITY_ESCALATION_BLOCKED",
            reason: `Tool '${toolName}' is not permitted by step capability grant '${input.capability.grantId}'`,
          },
          repairAttemptsUsed: repairsUsed,
          blockedByFirewall: true,
        };
      }
    }
    return null;
  };

  const effectiveAllowedActions = input.capability
    ? input.allowedActions.filter((a) => input.capability!.allowedActions.includes(a.action))
    : input.allowedActions;

  let currentToolName = input.toolName;
  let currentRawArgs = input.rawArgs;
  let repairsUsed = 0;

  while (true) {
    const capBlocked = checkCapability(currentToolName);
    if (capBlocked) return capBlocked;

    const normalized = normalizeModelToolOutput({
      provider: input.provider,
      model: input.model,
      toolName: currentToolName,
      rawArgs: currentRawArgs,
      expectedEnvironment: input.expectedEnvironment,
      allowedActions: effectiveAllowedActions,
    });

    if (normalized.status === "PROPOSAL_INTENT") {
      return { result: normalized, repairAttemptsUsed: repairsUsed, blockedByFirewall: false };
    }

    // NEVER retry authority escalation or disallowed action attempts (0 retries!)
    if (
      normalized.code === "AUTHORITY_ESCALATION_BLOCKED" ||
      normalized.code === "ACTION_NOT_ALLOWED"
    ) {
      return { result: normalized, repairAttemptsUsed: repairsUsed, blockedByFirewall: true };
    }

    // Bounded schema repair for INTENT_VALIDATION_FAILED only
    if (
      normalized.code === "INTENT_VALIDATION_FAILED" &&
      input.repairCallback &&
      repairsUsed < maxRepairs
    ) {
      repairsUsed += 1;
      const repaired = await input.repairCallback(normalized.reason, repairsUsed);
      currentToolName = repaired.toolName;
      currentRawArgs = repaired.rawArgs;
      continue;
    }

    return { result: normalized, repairAttemptsUsed: repairsUsed, blockedByFirewall: false };
  }
}
