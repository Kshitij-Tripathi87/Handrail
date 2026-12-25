import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  DEMO_ACCOUNT_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  verifyEnvelope,
  type SignedPolicyBundle,
} from "../src/index.js";

describe("@handrail/action-contracts", () => {
  it("registers default YAML actions and rejects unregistered actions (T02)", () => {
    const registry = new ActionRegistry();
    registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    registry.registerYaml(DEMO_ACCOUNT_SET_SUPPORT_TIER_YAML);

    const def = registry.get("customer.set_support_tier", 1);
    expect(def.target.table).toBe("customers");
    expect(def.limits.max_rows).toBe(1);

    expect(() => registry.get("drop.all_tables")).toThrowError(/not in the registered Action Registry/);
  });

  it("enforces strict parameter schemas (T03) and generates strict MCP JSON schema", () => {
    const registry = new ActionRegistry();
    const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

    const ok = registry.validateParameters(def, {
      customer_id: "cus_101",
      support_tier: "priority",
    });
    expect(ok.selectorValues).toEqual({ customer_id: "cus_101" });
    expect(ok.updateValues).toEqual({ support_tier: "priority" });

    expect(() =>
      registry.validateParameters(def, {
        customer_id: "cus_101",
        support_tier: "priority",
        extra_sql: "1=1; DROP TABLE customers",
      })
    ).toThrowError(/Unexpected parameter field/);

    expect(() =>
      registry.validateParameters(def, {
        customer_id: "cus_101",
        support_tier: "invalid_enum",
      })
    ).toThrowError(/validation failed/);

    const mcpSchema = registry.toMcpJsonSchema(def);
    expect(mcpSchema.additionalProperties).toBe(false);
    expect(mcpSchema.required).toEqual(["customer_id"]);
  });

  it("signs and verifies Ed25519 policy bundles with kid key rotation", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const unsigned = {
      schema_version: 1 as const,
      tenant_id: "00000000-0000-0000-0000-000000000001",
      environment_id: "00000000-0000-0000-0000-000000000002",
      bundle_version: 1,
      issued_at: "2026-12-25T00:00:00Z",
      expires_at: "2026-12-26T00:00:00Z",
      kill_switch_active: false,
      revoked_agent_ids: [],
      action_definitions: [],
      policy_versions: [],
      kid: "cp-key-1",
    };

    const signature = signEnvelope<SignedPolicyBundle>(unsigned, privateKey);
    const bundle: SignedPolicyBundle = { ...unsigned, signature };

    expect(verifyEnvelope(bundle, { "cp-key-1": publicKey })).toBe(true);
    expect(verifyEnvelope(bundle, { "cp-key-2": publicKey })).toBe(false);
    expect(verifyEnvelope({ ...bundle, bundle_version: 99 }, { "cp-key-1": publicKey })).toBe(false);
  });
});
