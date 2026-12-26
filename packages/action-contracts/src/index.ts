import { z, type ZodTypeAny } from "zod";
import { parse as parseYaml } from "yaml";
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";

const SafeIdentifierSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Identifier must contain only [a-zA-Z0-9_] and start with letter/underscore");

const SafeActionNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, "Action name must be namespaced snake_case (e.g. customer.set_support_tier)");

export const SelectorDefinitionSchema = z
  .object({
    name: SafeIdentifierSchema,
    type: z.enum(["string", "integer"]),
    required: z.boolean().default(true),
    unique: z.boolean().default(false),
    min_length: z.number().int().positive().optional(),
    max_length: z.number().int().positive().optional(),
  })
  .strict();
export type SelectorDefinition = z.infer<typeof SelectorDefinitionSchema>;

export const WritableColumnDefinitionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("enum"),
      values: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal("string"),
      min_length: z.number().int().nonnegative().optional(),
      max_length: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("integer"),
      min: z.number().int().optional(),
      max: z.number().int().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("number"),
      min: z.number().optional(),
      max: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("boolean"),
    })
    .strict(),
]);
export type WritableColumnDefinition = z.infer<typeof WritableColumnDefinitionSchema>;

export const ActionDefinitionSchema = z
  .object({
    action: SafeActionNameSchema,
    version: z.number().int().positive(),
    connection: z.string().min(1).max(128),
    enabled: z.boolean().default(true),
    target: z
      .object({
        table: SafeIdentifierSchema,
        primary_key: z.array(SafeIdentifierSchema).min(1),
        concurrency_columns: z.array(SafeIdentifierSchema).optional(),
        execution_mode: z.enum(["table_update", "stored_function"]).optional(),
        function_schema: SafeIdentifierSchema.optional(),
        function_name: SafeIdentifierSchema.optional(),
        argument_order: z
          .array(z.string().min(1).max(64).regex(/^(\$[a-z_]+|[a-zA-Z_][a-zA-Z0-9_]*)$/))
          .optional(),
      })
      .strict()
      .refine(
        (t) =>
          t.execution_mode !== "stored_function" ||
          (Boolean(t.function_name) && Array.isArray(t.argument_order) && t.argument_order.length > 0),
        "stored_function execution_mode requires target.function_name and non-empty target.argument_order"
      ),
    selectors: z.array(SelectorDefinitionSchema).min(1),
    writable_columns: z.record(SafeIdentifierSchema, WritableColumnDefinitionSchema).refine(
      (cols) => Object.keys(cols).length > 0,
      "At least one writable column is required"
    ),
    limits: z
      .object({
        max_rows: z.number().int().positive().max(1000),
        allowed_environments: z.array(z.string().min(1)).min(1),
        production_requires_human_approval: z.literal(true),
      })
      .strict(),
    sensitivity: z
      .object({
        display_columns: z.array(SafeIdentifierSchema).min(1),
        redact_columns: z.array(SafeIdentifierSchema).default([]),
      })
      .strict(),
    undo: z
      .object({
        mode: z.enum(["conditional_restore_changed_columns", "none"]),
        require_current_value_equals_applied_value: z.boolean().default(true),
        default_atomicity: z.enum(["all_or_nothing"]).default("all_or_nothing"),
      })
      .strict(),
  })
  .strict();
export type ActionDefinition = z.infer<typeof ActionDefinitionSchema>;

export const SignedPolicyBundleSchema = z
  .object({
    schema_version: z.literal(1),
    tenant_id: z.string().uuid(),
    environment_id: z.string().uuid(),
    bundle_version: z.number().int().positive(),
    issued_at: z.string().datetime(),
    expires_at: z.string().datetime(),
    kill_switch_active: z.boolean(),
    revoked_agent_ids: z.array(z.string()),
    action_definitions: z.array(ActionDefinitionSchema),
    policy_versions: z.array(z.record(z.unknown())),
    kid: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();
export type SignedPolicyBundle = z.infer<typeof SignedPolicyBundleSchema>;

// ---------------------------------------------------------------------------
// Strict parameter Zod compiler & MCP JSON Schema generator
// ---------------------------------------------------------------------------

function compileSelectorZod(sel: SelectorDefinition): ZodTypeAny {
  if (sel.type === "integer") {
    const base = z.number().int();
    return sel.required ? base : base.optional();
  }
  const base = z.string().min(sel.min_length ?? 1).max(sel.max_length ?? 256);
  if (!sel.required) {
    return base.optional();
  }
  return base;
}

function compileColumnZod(col: WritableColumnDefinition): ZodTypeAny {
  switch (col.type) {
    case "enum":
      return z.enum(col.values as [string, ...string[]]).optional();
    case "string": {
      let s = z.string();
      if (col.min_length !== undefined) s = s.min(col.min_length);
      if (col.max_length !== undefined) s = s.max(col.max_length);
      return s.optional();
    }
    case "integer": {
      let n = z.number().int();
      if (col.min !== undefined) n = n.min(col.min);
      if (col.max !== undefined) n = n.max(col.max);
      return n.optional();
    }
    case "number": {
      let n = z.number();
      if (col.min !== undefined) n = n.min(col.min);
      if (col.max !== undefined) n = n.max(col.max);
      return n.optional();
    }
    case "boolean":
      return z.boolean().optional();
  }
}

export class ActionRegistry {
  private readonly definitions = new Map<string, ActionDefinition>();

  private key(action: string, version: number): string {
    return `${action}@${version}`;
  }

  register(raw: unknown): ActionDefinition {
    const parsed = ActionDefinitionSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid action definition", parsed.error.issues);
    }
    const def = parsed.data;
    this.definitions.set(this.key(def.action, def.version), def);
    return def;
  }

  registerYaml(yamlText: string): ActionDefinition {
    const doc = parseYaml(yamlText);
    return this.register(doc);
  }

  get(action: string, version?: number): ActionDefinition {
    if (version !== undefined) {
      const exact = this.definitions.get(this.key(action, version));
      if (!exact || !exact.enabled) {
        throw new HandrailError("ACTION_NOT_ALLOWED", `Action ${action}@${version} is not registered or enabled`);
      }
      return exact;
    }
    const matching = [...this.definitions.values()]
      .filter((d) => d.action === action && d.enabled)
      .sort((a, b) => b.version - a.version);
    if (matching.length === 0) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Action '${action}' is not in the registered Action Registry`);
    }
    return matching[0];
  }

  listAllowed(allowedActions: string[], environment: string): ActionDefinition[] {
    return [...this.definitions.values()].filter(
      (d) =>
        d.enabled &&
        allowedActions.includes(d.action) &&
        d.limits.allowed_environments.includes(environment)
    );
  }

  validateParameters(def: ActionDefinition, rawParams: Record<string, unknown>): {
    selectorValues: Record<string, string | number>;
    updateValues: Record<string, unknown>;
  } {
    const shape: Record<string, ZodTypeAny> = {};
    for (const sel of def.selectors) {
      shape[sel.name] = compileSelectorZod(sel);
    }
    for (const [colName, colDef] of Object.entries(def.writable_columns)) {
      shape[colName] = compileColumnZod(colDef);
    }

    const strictSchema = z.object(shape).strict();
    const res = strictSchema.safeParse(rawParams);
    if (!res.success) {
      const hasUnrecognized = res.error.issues.some((i) => i.code === "unrecognized_keys");
      if (hasUnrecognized) {
        throw new HandrailError("UNKNOWN_FIELD", "Unexpected parameter field in action arguments", res.error.issues);
      }
      throw new HandrailError("TYPE_MISMATCH", "Action parameter validation failed", res.error.issues);
    }

    const selectorValues: Record<string, string | number> = {};
    const updateValues: Record<string, unknown> = {};
    for (const sel of def.selectors) {
      const val = res.data[sel.name];
      if (val !== undefined) {
        selectorValues[sel.name] = val as string | number;
      } else if (sel.required) {
        throw new HandrailError("AMBIGUOUS_TARGET", `Missing required selector '${sel.name}'`);
      }
    }
    if (Object.keys(selectorValues).length === 0) {
      throw new HandrailError("AMBIGUOUS_TARGET", "At least one selector must be provided");
    }

    for (const colName of Object.keys(def.writable_columns)) {
      if (res.data[colName] !== undefined) {
        updateValues[colName] = res.data[colName];
      }
    }
    if (Object.keys(updateValues).length === 0) {
      throw new HandrailError("INVALID_REQUEST", "At least one writable column must be specified");
    }

    return { selectorValues, updateValues };
  }

  toMcpJsonSchema(def: ActionDefinition): Record<string, unknown> {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const sel of def.selectors) {
      properties[sel.name] = {
        type: sel.type,
        ...(sel.min_length !== undefined ? { minLength: sel.min_length } : {}),
        ...(sel.max_length !== undefined ? { maxLength: sel.max_length } : {}),
      };
      if (sel.required) required.push(sel.name);
    }
    for (const [colName, colDef] of Object.entries(def.writable_columns)) {
      if (colDef.type === "enum") {
        properties[colName] = { type: "string", enum: colDef.values };
      } else {
        properties[colName] = { type: colDef.type };
      }
    }

    return {
      type: "object",
      additionalProperties: false,
      properties,
      required,
    };
  }
}

// ---------------------------------------------------------------------------
// Ed25519 signing / verification for Policy Bundles, Assignments & Artifacts
// ---------------------------------------------------------------------------

export function signEnvelope<T extends Record<string, unknown>>(
  payloadWithoutSig: Omit<T, "signature">,
  privateKeyPem: string
): string {
  const key = createPrivateKey(privateKeyPem);
  const canonical = canonicalizeJson(payloadWithoutSig);
  return cryptoSign(null, Buffer.from(canonical, "utf8"), key).toString("base64url");
}

export function verifyEnvelope<T extends { kid: string; signature: string }>(
  envelope: T,
  publicKeysByKid: Record<string, string>
): boolean {
  const pubPem = publicKeysByKid[envelope.kid];
  if (!pubPem) return false;
  const { signature, ...rest } = envelope;
  try {
    const key = createPublicKey(pubPem);
    const canonical = canonicalizeJson(rest);
    return cryptoVerify(null, Buffer.from(canonical, "utf8"), key, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

export function parseYamlDocument(yamlText: string): unknown {
  return parseYaml(yamlText);
}

export * from "./defaults.js";
