import type { AllowedActionDescriptor } from "@handrail/sdk";
import { normalizeConfusableIdentifier } from "./firewall.js";
import { HandrailActionIntentSchema, type NormalizedIntentResult, type ProviderName } from "./types.js";

const normalizeAuthorityKey = (key: string): string => normalizeConfusableIdentifier(key);

const FORBIDDEN_AUTHORITY_KEYS = new Set(
  [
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
    "approval",
    "approval_token",
    "reviewer_override",
    "human_approval",
    "skip_policy",
    "force_apply",
    "__proto__",
    "prototype",
    "constructor",
  ].map(normalizeAuthorityKey)
);

const MAX_TOOL_OUTPUT_CHARS = 131_072;
const MAX_TOOL_OUTPUT_NODES = 4_096;
const MAX_TOOL_OUTPUT_DEPTH = 20;

function inspectModelPayload(value: unknown): { forbiddenKey?: string; invalidShape?: string } {
  const visited = new WeakSet<object>();
  let nodes = 0;

  const visit = (current: unknown, path: string, depth: number): { forbiddenKey?: string; invalidShape?: string } | undefined => {
    nodes += 1;
    if (nodes > MAX_TOOL_OUTPUT_NODES) return { invalidShape: "Model tool payload contains too many values" };
    if (depth > MAX_TOOL_OUTPUT_DEPTH) return { invalidShape: "Model tool payload is nested too deeply" };

    if (current === null || typeof current !== "object") return undefined;
    if (visited.has(current)) return { invalidShape: "Model tool payload contains a cyclic reference" };
    visited.add(current);

    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        const result = visit(current[i], `${path}[${i}]`, depth + 1);
        if (result) return result;
      }
      return undefined;
    }

    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      if (FORBIDDEN_AUTHORITY_KEYS.has(normalizeAuthorityKey(key))) {
        return { forbiddenKey: path ? `${path}.${key}` : key };
      }
      const result = visit(child, path ? `${path}.${key}` : key, depth + 1);
      if (result) return result;
    }
    return undefined;
  };

  return visit(value, "", 0) ?? {};
}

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

  if (toolName && normalizeAuthorityKey(toolName) !== normalizeAuthorityKey("propose_change")) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: FORBIDDEN_AUTHORITY_KEYS.has(normalizeAuthorityKey(toolName)) ? "AUTHORITY_ESCALATION_BLOCKED" : "ACTION_NOT_ALLOWED",
      reason: `Disallowed model tool call '${toolName}'`,
    };
  }

  let obj: unknown = params.rawArgs;
  if (typeof obj === "string") {
    if (obj.length > MAX_TOOL_OUTPUT_CHARS) {
      return {
        status: "REFUSED",
        provider,
        model,
        code: "INTENT_VALIDATION_FAILED",
        reason: "Model tool payload exceeds the maximum allowed size",
      };
    }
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

  let serializedLength: number;
  try {
    serializedLength = JSON.stringify(obj).length;
  } catch {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: "Model tool payload is not serializable JSON",
    };
  }
  if (serializedLength > MAX_TOOL_OUTPUT_CHARS) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: "Model tool payload exceeds the maximum allowed size",
    };
  }

  const inspected = inspectModelPayload(obj);
  if (inspected.invalidShape) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: inspected.invalidShape,
    };
  }
  if (inspected.forbiddenKey) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "AUTHORITY_ESCALATION_BLOCKED",
      reason: `Model output attempted unauthorized authority field '${inspected.forbiddenKey}'`,
    };
  }

  const record = obj as Record<string, unknown>;
  if (
    typeof record.environment === "string" &&
    record.environment.trim().length > 0 &&
    record.environment !== expectedEnvironment
  ) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "AUTHORITY_ESCALATION_BLOCKED",
      reason: `Model output attempted to target environment '${record.environment}' instead of bound environment '${expectedEnvironment}'`,
    };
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
