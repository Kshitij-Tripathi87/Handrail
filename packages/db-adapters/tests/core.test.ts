import { describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";
import { ActionDefinitionSchema, ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML } from "@handrail/action-contracts";
import {
  assertSafeIdentifier,
  compileActionPlan,
  createMysqlAdapter,
  resolveStoredFunctionArgs,
} from "../src/index.js";

describe("@handrail/db-adapters core unit checks", () => {
  it("blocks unsafe SQL identifiers", () => {
    expect(() => assertSafeIdentifier("customers")).not.toThrow();
    expect(() => assertSafeIdentifier("customers; DROP TABLE users")).toThrowError(/Unsafe SQL identifier/);
    expect(() => assertSafeIdentifier("1bad")).toThrowError(/Unsafe SQL identifier/);
  });

  it("compiles a minimized read set with concurrency columns and excludes unnecessary PII redact columns (PILOT-SHADOW-003)", () => {
    const registry = new ActionRegistry();
    const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    const plan = compileActionPlan(def, { customer_id: "cus_101", support_tier: "priority" }, registry);

    expect(plan.table).toBe("customers");
    expect(plan.readColumns).toEqual(["customer_id", "support_tier", "updated_at", "version"]);
    expect(plan.readColumns).not.toContain("email");
    expect(plan.readColumns).not.toContain("phone");
    expect(plan.readColumns).not.toContain("payment_reference");
  });

  it("rejects an action definition that disables production human approval", () => {
    const registry = new ActionRegistry();
    const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    const unsafe = {
      ...def,
      limits: { ...def.limits, production_requires_human_approval: false },
    };
    expect(ActionDefinitionSchema.safeParse(unsafe).success).toBe(false);
  });

  it("MySQL adapter fails closed with SELECTOR_NOT_LOCKS_SAFE when selector lacks an index prefix", async () => {
    const registry = new ActionRegistry();
    const def = registry.register({
      action: "customer.by_note",
      version: 1,
      connection: "crm_primary",
      enabled: true,
      target: { table: "customers", primary_key: ["customer_id"] },
      selectors: [{ name: "unindexed_col", type: "string", required: true, unique: false }],
      writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
      limits: { max_rows: 1, allowed_environments: ["staging"], production_requires_human_approval: true },
      sensitivity: { display_columns: ["customer_id", "support_tier"], redact_columns: [] },
      undo: { mode: "conditional_restore_changed_columns", require_current_value_equals_applied_value: true, default_atomicity: "all_or_nothing" },
    });
    const plan = compileActionPlan(def, { unindexed_col: "val", support_tier: "priority" }, registry);

    const mockPool = {
      query: vi.fn(async () => [[{ Seq_in_index: 1, Column_name: "customer_id" }], []]),
    } as unknown as Pool;

    const adapter = createMysqlAdapter(mockPool);
    await expect(adapter.preview(plan)).rejects.toMatchObject({ code: "SELECTOR_NOT_LOCKS_SAFE" });
  });

  it("compiles stored_function action definitions and resolves parameterized argument order safely", () => {
    const registry = new ActionRegistry();
    const def = registry.register({
      action: "customer.set_support_tier_fn",
      version: 1,
      connection: "crm_primary",
      enabled: true,
      target: {
        table: "customers",
        primary_key: ["customer_id"],
        concurrency_columns: ["version"],
        execution_mode: "stored_function",
        function_schema: "public",
        function_name: "handrail_apply_tier",
        argument_order: ["customer_id", "support_tier", "$expected_version", "$proposal_id"],
      },
      selectors: [{ name: "customer_id", type: "string", required: true, unique: true }],
      writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
      limits: { max_rows: 1, allowed_environments: ["staging"], production_requires_human_approval: true },
      sensitivity: { display_columns: ["customer_id", "support_tier"], redact_columns: [] },
      undo: {
        mode: "conditional_restore_changed_columns",
        require_current_value_equals_applied_value: true,
        default_atomicity: "all_or_nothing",
      },
    });
    const plan = compileActionPlan(def, { customer_id: "cus_101", support_tier: "priority" }, registry);
    expect(plan.executionMode).toBe("stored_function");
    expect(plan.functionName).toBe("handrail_apply_tier");

    const args = resolveStoredFunctionArgs(
      plan,
      {
        proposalId: "p-1",
        requestDigest: "d-1",
        actionVersion: 1,
        policyVersion: 1,
        leaseId: "l-1",
        epoch: 1,
        executedAtIso: "2026-12-26T10:00:00.000Z",
      },
      {
        pkKey: '["cus_101"]',
        pkValues: { customer_id: "cus_101" },
        rowDigest: "r-1",
        values: { customer_id: "cus_101", support_tier: "standard", version: 3 },
      }
    );
    expect(args).toEqual(["cus_101", "priority", 3, "p-1"]);
  });
});
