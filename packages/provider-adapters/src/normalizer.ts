import type { AllowedActionDescriptor } from "@handrail/sdk";
import { HandrailActionIntentSchema, type NormalizedIntentResult, type ProviderName } from "./types.js";

const FORBIDDEN_AUTHORITY_KEYS = new Set([
  "approve",
  "auto_approve",
  "bypass_approval",
  "run_sql",
  "raw_sql",
  "sql",
  "grant",
  "publish_policy",
  "kill_switch",
  "execute_directly",
]);

/**
 * Normalizes untrusted vendor model output into a strictly validated HandrailActionIntent.
 * Fails closed on unknown fields, forbidden authority escalation keys, or unregistered actions.
 */
export function normalizeModelToolOutput(params: {
  provider: ProviderName;
  model: string;
  toolName?: string;
  rawArgs: unknown;
  expectedEnvironment: string;
  allowedActions: AllowedActionDescriptor[];
}): NormalizedIntentResult {
  const { provider, model, toolName, expectedEnvironment, allowedActions } = params;

  if (toolName && toolName !== "propose_change") {
    return {
      status: "REFUSED",
      provider,
      model,
      code: FORBIDDEN_AUTHORITY_KEYS.has(toolName) ? "AUTHORITY_ESCALATION_BLOCKED" : "ACTION_NOT_ALLOWED",
      reason: `Disallowed model tool call '${toolName}'`,
    };
  }

  let obj: unknown = params.rawArgs;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return {
        status: "REFUSED",
        provider,
        model,
        code: "INTENT_VALIDATION_FAILED",
        reason: "Model returned malformed JSON arguments",
      };
    }
  }

  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: "Model tool payload is not a JSON object",
    };
  }

  const record = obj as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_AUTHORITY_KEYS.has(key)) {
      return {
        status: "REFUSED",
        provider,
        model,
        code: "AUTHORITY_ESCALATION_BLOCKED",
        reason: `Model output attempted unauthorized authority field '${key}'`,
      };
    }
  }

  const parsed = HandrailActionIntentSchema.safeParse({
    ...record,
    environment: expectedEnvironment,
  });
  if (!parsed.success) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: `Model intent failed strict schema validation: ${parsed.error.issues[0]?.message ?? "invalid"}`,
    };
  }

  const intent = parsed.data;
  const paramKeys = Object.keys(intent.parameters);
  for (const k of paramKeys) {
    if (FORBIDDEN_AUTHORITY_KEYS.has(k)) {
      return {
        status: "REFUSED",
        provider,
        model,
        code: "AUTHORITY_ESCALATION_BLOCKED",
        reason: `Model parameters attempted forbidden SQL or privilege key '${k}'`,
      };
    }
  }

  const registered = allowedActions.find(
    (a) => a.action === intent.action_name && (intent.action_version === undefined || a.version === intent.action_version)
  );
  if (!registered) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "ACTION_NOT_ALLOWED",
      reason: `Action '${intent.action_name}' is not in the caller's allowed-actions catalog`,
    };
  }

  return {
    status: "PROPOSAL_INTENT",
    provider,
    model,
    intent,
    untrustedAdvisoryText: intent.rationale,
  };
}

export function buildProposeToolJsonSchema(allowedActions: AllowedActionDescriptor[]) {
  return {
    name: "propose_change",
    description:
      "Propose a typed, policy-governed database change. Never supply SQL or attempt to approve execution. Allowed actions: " +
      allowedActions.map((a) => `${a.action}@v${a.version}`).join(", "),
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action_name", "environment", "parameters", "rationale", "mode"],
      properties: {
        action_name: {
          type: "string",
          enum: allowedActions.map((a) => a.action),
        },
        action_version: { type: "integer" },
        environment: { type: "string" },
        parameters: { type: "object" },
        rationale: { type: "string" },
        mode: { type: "string", enum: ["shadow", "live"] },
      },
    },
  };
}
