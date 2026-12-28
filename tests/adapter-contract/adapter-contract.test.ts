import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  type ActionDefinition,
} from "@handrail/action-contracts";
import {
  compileActionPlan,
  type DecryptedPreimage,
  type Engine,
  type LeaseContext,
} from "@handrail/db-adapters";
import { MutableTestClock } from "../support/clock.js";
import { createTargetHarness, getConfiguredEngines, type EngineHarness } from "../support/engine-matrix.js";
import { TestFaultInjector } from "../support/failpoints.js";
import {
  computeSyntheticDatasetDigest,
  EXPECTED_SYNTHETIC_DATASET_DIGEST,
  resetSyntheticTargetOnHarness,
} from "../support/synthetic-demo-fixture.js";

const registry = new ActionRegistry();
const customerDef = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

const broadTierDef: ActionDefinition = registry.register({
  action: "customer.bulk_tier_test",
  version: 1,
  connection: "crm_primary",
  enabled: true,
  target: { table: "customers", primary_key: ["customer_id"] },
  selectors: [{ name: "support_tier", type: "string", required: true, unique: false }],
  writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
  limits: {
    max_rows: 1,
    allowed_environments: ["staging"],
    production_requires_human_approval: true,
  },
  sensitivity: {
    display_columns: ["customer_id", "support_tier"],
    redact_columns: ["email", "phone", "payment_reference"],
  },
  undo: {
    mode: "conditional_restore_changed_columns",
    require_current_value_equals_applied_value: true,
    default_atomicity: "all_or_nothing",
  },
});

const engines: Engine[] = getConfiguredEngines();

describe.each(engines)("Adapter Contract Suite [%s] (T04, T05, T12, T13, T17, T18, T19)", (engine) => {
  let harness: EngineHarness | null = null;
  const clock = new MutableTestClock("2026-12-25T10:00:00.000Z");

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  function placeholder(idx: number): string {
    return engine === "postgres" ? `$${idx}` : "?";
  }

  function targetTimestamp(iso: string): string {
    // MySQL DATETIME does not accept the ISO 'T' / 'Z' suffix that SQLite and
    // PostgreSQL fixtures accept. Keep the same UTC wall-clock value.
    return engine === "mysql" ? iso.replace("T", " ").replace(/(?:\.\d+)?Z$/, "") : iso;
  }

  async function seedCustomers(h: EngineHarness) {
    const sql = `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
      VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)})`;
    await h.execTargetSql(sql, [
      "cus_101",
      "Acme Corp",
      "standard",
      "alice@acme.test",
      "+1-555-0101",
      "pm_secret_101",
      1,
      targetTimestamp("2026-12-25T09:00:00.000Z"),
    ]);
    await h.execTargetSql(sql, [
      "cus_102",
      "Beta LLC",
      "priority",
      "bob@beta.test",
      "+1-555-0102",
      "pm_secret_102",
      3,
      targetTimestamp("2026-12-25T09:00:00.000Z"),
    ]);
  }

  function makeLease(proposalId: string, requestDigest = "req-digest-1"): LeaseContext {
    return {
      proposalId,
      requestDigest,
      actionVersion: 1,
      policyVersion: 1,
      leaseId: randomUUID(),
      epoch: 1,
      executedAtIso: clock.nowIso(),
    };
  }

  it("T04: returns ZERO_MATCH when selector matches no row", async () => {
    harness = await createTargetHarness(engine, "adapter-t04");
    await seedCustomers(harness);

    const plan = compileActionPlan(customerDef, { customer_id: "cus_missing", support_tier: "priority" }, registry);
    const preview = await harness.adapter.preview(plan);
    expect(preview).toEqual({ status: "ZERO_MATCH" });
  });

  it("T05: returns ROW_LIMIT_EXCEEDED when matched rows exceed max_rows", async () => {
    harness = await createTargetHarness(engine, "adapter-t05");
    await seedCustomers(harness);
    // Add second standard customer so selector support_tier='standard' matches 2 rows (> max_rows: 1)
    const sql = `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
      VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)})`;
    await harness.execTargetSql(sql, ["cus_103", "Gamma Inc", "standard", "c@g.test", "555", "pm_103", 1, targetTimestamp("2026-12-25T09:00:00Z")]);

    const plan = compileActionPlan(broadTierDef, { support_tier: "priority" }, registry);
    // Wait: selector uses support_tier='priority' vs 'standard'; let's select priority where only 1 exists vs update!
    // Actually broadTierDef selects support_tier: 'priority', so let's seed a 2nd priority row:
    await harness.execTargetSql(sql, ["cus_104", "Delta Inc", "priority", "d@d.test", "555", "pm_104", 1, targetTimestamp("2026-12-25T09:00:00Z")]);

    const preview = await harness.adapter.preview(plan);
    expect(preview.status).toBe("ROW_LIMIT_EXCEEDED");
  });

  it("T12: rejects apply with STALE and zero writes when row changes after preview", async () => {
    harness = await createTargetHarness(engine, "adapter-t12");
    await seedCustomers(harness);

    const plan = compileActionPlan(customerDef, { customer_id: "cus_101", support_tier: "priority" }, registry);
    const preview = await harness.adapter.preview(plan);
    expect(preview.status).toBe("OK");
    if (preview.status !== "OK") return;

    // Competing external update bumps support_tier or version between preview and apply
    await harness.execTargetSql(
      `UPDATE customers SET support_tier = ${placeholder(1)}, version = version + 1 WHERE customer_id = ${placeholder(2)}`,
      ["priority", "cus_101"]
    );

    const applyRes = await harness.adapter.apply(plan, preview.snapshot, makeLease(randomUUID()));
    expect(applyRes.status).toBe("STALE");

    const receipts = await harness.queryTargetRows("SELECT * FROM handrail_execution_receipt");
    expect(receipts).toHaveLength(0);
  });

  it("T13: rejects apply with STALE when a newly matching phantom row is inserted after preview", async () => {
    harness = await createTargetHarness(engine, "adapter-t13");
    await seedCustomers(harness);

    // Broad selector matches only cus_102 (support_tier='priority') at preview time
    const plan = compileActionPlan(broadTierDef, { support_tier: "priority" }, registry);
    const preview = await harness.adapter.preview(plan);
    expect(preview.status).toBe("OK");
    if (preview.status !== "OK") return;

    // Competing writer inserts a second matching row ('priority') before apply
    await harness.execTargetSql(
      `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
       VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)})`,
      ["cus_phantom", "Phantom", "priority", "p@p.test", "555", "pm_p", 1, targetTimestamp("2026-12-25T09:30:00Z")]
    );

    const applyRes = await harness.adapter.apply(plan, preview.snapshot, makeLease(randomUUID()));
    expect(applyRes.status === "STALE" || applyRes.status === "ROW_LIMIT_EXCEEDED").toBe(true);
    const receipts = await harness.queryTargetRows("SELECT * FROM handrail_execution_receipt");
    expect(receipts).toHaveLength(0);
  });

  it("T17 & T18: executes conditional undo cleanly when untouched and returns UNDO_BLOCKED when a later actor modifies the changed column", async () => {
    harness = await createTargetHarness(engine, "adapter-t17-t18");
    await seedCustomers(harness);

    const proposalId = randomUUID();
    const plan = compileActionPlan(customerDef, { customer_id: "cus_101", support_tier: "priority" }, registry);
    const preview = await harness.adapter.preview(plan);
    expect(preview.status).toBe("OK");
    if (preview.status !== "OK") return;

    const lease = makeLease(proposalId);
    const applyRes = await harness.adapter.apply(plan, preview.snapshot, lease);
    expect(applyRes.status).toBe("APPLIED");
    if (applyRes.status !== "APPLIED") return;

    expect(applyRes.changedCount).toBe(1);
    const preimage: DecryptedPreimage = {
      proposalId,
      actionVersion: 1,
      rows: applyRes.preimageRows,
    };

    // Modify an UNRELATED column (account_name) -> undo should STILL succeed and preserve account_name!
    await harness.execTargetSql(
      `UPDATE customers SET account_name = ${placeholder(1)} WHERE customer_id = ${placeholder(2)}`,
      ["Acme Renamed", "cus_101"]
    );

    clock.advanceByMs(60_000);
    const undoOk = await harness.adapter.undo(plan, preimage, makeLease(proposalId));
    expect(undoOk.status).toBe("UNDONE");

    const afterUndo = await harness.queryTargetRows(
      `SELECT account_name, support_tier FROM customers WHERE customer_id = ${placeholder(1)}`,
      ["cus_101"]
    );
    expect(afterUndo[0]).toEqual({ account_name: "Acme Renamed", support_tier: "standard" });

    // T18: apply again, then have external actor edit support_tier -> undo must return UNDO_BLOCKED!
    const proposal2 = randomUUID();
    const preview2 = await harness.adapter.preview(plan);
    expect(preview2.status).toBe("OK");
    if (preview2.status !== "OK") return;
    const apply2 = await harness.adapter.apply(plan, preview2.snapshot, makeLease(proposal2));
    expect(apply2.status).toBe("APPLIED");
    if (apply2.status !== "APPLIED") return;

    await harness.execTargetSql(
      `UPDATE customers SET support_tier = ${placeholder(1)} WHERE customer_id = ${placeholder(2)}`,
      ["standard", "cus_101"]
    );

    const undoBlocked = await harness.adapter.undo(
      plan,
      { proposalId: proposal2, actionVersion: 1, rows: apply2.preimageRows },
      makeLease(proposal2)
    );
    expect(undoBlocked.status).toBe("UNDO_BLOCKED");
    if (undoBlocked.status === "UNDO_BLOCKED") {
      expect(undoBlocked.divergedColumns).toEqual(["support_tier"]);
    }
  });

  it("T19 failpoints: before_db_commit leaves zero target mutation; after_db_commit_before_sync is recoverable via readReceipt", async () => {
    harness = await createTargetHarness(engine, "adapter-t19");
    await seedCustomers(harness);

    const plan = compileActionPlan(customerDef, { customer_id: "cus_101", support_tier: "priority" }, registry);
    const preview = await harness.adapter.preview(plan);
    expect(preview.status).toBe("OK");
    if (preview.status !== "OK") return;

    const fault = new TestFaultInjector();
    fault.injectOnce("before_db_commit", () => {
      throw new Error("Simulated connection drop before commit");
    });

    const p1 = randomUUID();
    const failedPreCommit = await harness.adapter.apply(plan, preview.snapshot, makeLease(p1, "d1"), fault);
    expect(failedPreCommit.status).toBe("FAILED");
    expect(await harness.adapter.readReceipt(p1, "apply", "d1")).toBeNull();

    // Now simulate post-commit sync failure: DB commits, throw occurs right after COMMIT, readReceipt resolves outcome!
    const p2 = randomUUID();
    fault.injectOnce("after_db_commit_before_sync", () => {
      throw new Error("Simulated timeout after DB commit");
    });

    await expect(harness.adapter.apply(plan, preview.snapshot, makeLease(p2, "d2"), fault)).rejects.toThrow(
      /Simulated timeout/
    );
    const recoveredReceipt = await harness.adapter.readReceipt(p2, "apply", "d2");
    expect(recoveredReceipt).not.toBeNull();
    expect(recoveredReceipt?.proposalId).toBe(p2);
    expect(recoveredReceipt?.affectedCount).toBe(1);
  });

  if (engine === "mysql") {
    it("MySQL fail-closed guard: rejects unindexed selectors with SELECTOR_NOT_LOCKS_SAFE", async () => {
      harness = await createTargetHarness(engine, "adapter-mysql-unindexed");
      await seedCustomers(harness);

      const unindexedDef = registry.register({
        action: "customer.unindexed_selector_test",
        version: 1,
        connection: "crm_primary",
        enabled: true,
        target: { table: "customers", primary_key: ["customer_id"] },
        selectors: [{ name: "account_name", type: "string", required: true, unique: false }],
        writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
        limits: {
          max_rows: 1,
          allowed_environments: ["staging"],
          production_requires_human_approval: true,
        },
        sensitivity: {
          display_columns: ["customer_id", "support_tier"],
          redact_columns: ["email", "phone", "payment_reference"],
        },
        undo: {
          mode: "conditional_restore_changed_columns",
          require_current_value_equals_applied_value: true,
          default_atomicity: "all_or_nothing",
        },
      });

      const plan = compileActionPlan(unindexedDef, { account_name: "Acme Corp", support_tier: "priority" }, registry);
      await expect(harness.adapter.preview(plan)).rejects.toMatchObject({ code: "SELECTOR_NOT_LOCKS_SAFE" });
    });
  }

  if (engine === "postgres") {
    it("PostgreSQL stored_function execution mode executes reviewed function and verifies postcondition readback", async () => {
      harness = await createTargetHarness(engine, "adapter-pg-stored-fn");
      await seedCustomers(harness);

      await harness.execTargetSql(`
        CREATE OR REPLACE FUNCTION public.handrail_test_set_tier(
          p_customer_id text,
          p_tier text,
          p_expected_version bigint,
          p_executed_at timestamptz
        ) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE public.customers
             SET support_tier = p_tier,
                 version = version + 1,
                 updated_at = p_executed_at
           WHERE customer_id = p_customer_id AND version = p_expected_version;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Version precondition mismatch';
          END IF;
        END;
        $$;
      `);

      const fnDef = registry.register({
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
          function_name: "handrail_test_set_tier",
          argument_order: ["customer_id", "support_tier", "$expected_version", "$executed_at"],
        },
        selectors: [{ name: "customer_id", type: "string", required: true, unique: true }],
        writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
        limits: {
          max_rows: 1,
          allowed_environments: ["staging"],
          production_requires_human_approval: true,
        },
        sensitivity: {
          display_columns: ["customer_id", "support_tier"],
          redact_columns: ["email", "phone", "payment_reference"],
        },
        undo: {
          mode: "conditional_restore_changed_columns",
          require_current_value_equals_applied_value: true,
          default_atomicity: "all_or_nothing",
        },
      });

      const plan = compileActionPlan(fnDef, { customer_id: "cus_101", support_tier: "priority" }, registry);
      const preview = await harness.adapter.preview(plan);
      expect(preview.status).toBe("OK");
      if (preview.status !== "OK") return;

      const proposalId = randomUUID();
      const applyRes = await harness.adapter.apply(plan, preview.snapshot, makeLease(proposalId, "fn-d1"));
      expect(applyRes.status).toBe("APPLIED");
      const receipt = await harness.adapter.readReceipt(proposalId, "apply", "fn-d1");
      expect(receipt?.affectedCount).toBe(1);
    });

    it("HR-D12-004 (PostgreSQL 16): 004_synthetic_demo_seed_pg.sql resets cus_101..cus_105 idempotently and refuses when blocked", async () => {
      harness = await createTargetHarness(engine, "adapter-pg-synthetic-seed");
      const seedSql = readFileSync(
        resolve(import.meta.dirname, "../../db/target/004_synthetic_demo_seed_pg.sql"),
        "utf8"
      );

      // Run 1: seeds exact 5 synthetic customers
      await harness.execTargetSql(seedSql);
      const rows1 = await harness.queryTargetRows(
        `SELECT customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at
         FROM customers ORDER BY customer_id ASC`
      );
      expect(rows1).toHaveLength(5);
      expect(rows1.map((r) => r.customer_id)).toEqual(["cus_101", "cus_102", "cus_103", "cus_104", "cus_105"]);
      expect(computeSyntheticDatasetDigest(rows1)).toBe(EXPECTED_SYNTHETIC_DATASET_DIGEST);

      // Mutate cus_101 through canonical table_update action + atomic receipt
      const plan = compileActionPlan(customerDef, { customer_id: "cus_101", support_tier: "priority" }, registry);
      const preview = await harness.adapter.preview(plan);
      expect(preview.status).toBe("OK");
      if (preview.status !== "OK") return;
      const propId = randomUUID();
      const applied = await harness.adapter.apply(plan, preview.snapshot, makeLease(propId, "pg-seed-d1"));
      expect(applied.status).toBe("APPLIED");
      expect(await harness.adapter.readReceipt(propId, "apply", "pg-seed-d1")).not.toBeNull();

      // Run 2: idempotently clears receipt and restores exact deterministic digest
      await harness.execTargetSql(seedSql);
      const rows2 = await harness.queryTargetRows(
        `SELECT customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at
         FROM customers ORDER BY customer_id ASC`
      );
      expect(computeSyntheticDatasetDigest(rows2)).toBe(EXPECTED_SYNTHETIC_DATASET_DIGEST);
      expect(await harness.adapter.readReceipt(propId, "apply", "pg-seed-d1")).toBeNull();
    });
  }

  it("HR-D12-004: cross-engine synthetic fixture reset produces identical deterministic dataset digest across repeated resets", async () => {
    harness = await createTargetHarness(engine, "adapter-cross-engine-reset");
    const r1 = await resetSyntheticTargetOnHarness(harness, engine, {
      nodeEnv: "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
    });
    expect(r1.rows).toHaveLength(5);
    expect(r1.datasetDigest).toBe(EXPECTED_SYNTHETIC_DATASET_DIGEST);

    const plan = compileActionPlan(customerDef, { customer_id: "cus_102", support_tier: "priority" }, registry);
    const preview = await harness.adapter.preview(plan);
    expect(preview.status).toBe("OK");
    if (preview.status !== "OK") return;
    const applied = await harness.adapter.apply(plan, preview.snapshot, makeLease(randomUUID(), "xeng-d1"));
    expect(applied.status).toBe("APPLIED");

    const r2 = await resetSyntheticTargetOnHarness(harness, engine, {
      nodeEnv: "development",
      deploymentMode: "local-dev",
      allowSyntheticReset: true,
    });
    expect(r2.datasetDigest).toBe(EXPECTED_SYNTHETIC_DATASET_DIGEST);
    expect(r2.rows.map((r) => r.customer_id)).toEqual(["cus_101", "cus_102", "cus_103", "cus_104", "cus_105"]);
  });
});
