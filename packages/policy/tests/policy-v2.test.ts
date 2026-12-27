import { describe, expect, it } from "vitest";
import { ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML } from "@handrail/action-contracts";
import {
  evaluateProposalPolicy,
  redactDiffRows,
  redactRow,
  type PolicyRuleSetV2,
} from "../src/index.js";

const registry = new ActionRegistry();
const actionDef = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

function makeRuleSet(decision: "allow" | "deny" | "require_approval" = "allow"): PolicyRuleSetV2 {
  return {
    schema_version: 1,
    policy_id: "pilot-pol",
    version: 3,
    environment: "staging",
    valid_until: "2099-01-01T00:00:00Z",
    default_decision: "deny",
    rules: [
      {
        action: "customer.set_support_tier",
        decision,
        approver_role: "reviewer",
        approval_ttl_seconds: 900,
      },
    ],
  };
}

describe("@handrail/policy v2", () => {
  it("enforces zero-match (T04), row cap (T05), kill switch (T20), and production human approval (ADR-006)", () => {
    const base = {
      actionDef,
      policy: makeRuleSet("allow"),
      policyDigest: "digest-3",
      environment: "staging",
      trustedActor: { id: "agent-1", role: "agent", active: true },
      killSwitchActive: false,
      rowCount: 1,
      beforeRows: [{ customer_id: "cus_101", support_tier: "standard" }],
      proposedUpdates: { support_tier: "priority" },
      now: new Date("2026-12-25T00:00:00Z"),
    };

    expect(evaluateProposalPolicy({ ...base, rowCount: 0, beforeRows: [] }).errorCode).toBe("ZERO_MATCH");
    expect(evaluateProposalPolicy({ ...base, rowCount: 2 }).errorCode).toBe("ROW_LIMIT_EXCEEDED");
    expect(evaluateProposalPolicy({ ...base, killSwitchActive: true }).errorCode).toBe("KILL_SWITCH_ACTIVE");

    // Non-prod allow succeeds
    expect(evaluateProposalPolicy(base).decision).toBe("ALLOW");

    // Staging policy cannot be reused against production (environment binding enforced)
    expect(evaluateProposalPolicy({ ...base, environment: "production" })).toMatchObject({
      decision: "DENY",
      ruleId: "policy_environment_mismatch",
    });

    // Production forces human approval even if production policy rule says allow (ADR-006)
    expect(
      evaluateProposalPolicy({
        ...base,
        environment: "production",
        policy: { ...makeRuleSet("allow"), environment: "production" },
      }).decision
    ).toBe("REQUIRE_APPROVAL");

    // Unchanged value classifies as NO_OP
    expect(
      evaluateProposalPolicy({ ...base, proposedUpdates: { support_tier: "standard" } }).decision
    ).toBe("NO_OP");

    // Non-zero rowCount without before-state fails closed instead of misclassifying as NO_OP
    expect(
      evaluateProposalPolicy({ ...base, rowCount: 1, beforeRows: [] })
    ).toMatchObject({
      decision: "DENY",
      ruleId: "missing_before_state",
      errorCode: "POLICY_DENY",
    });
  });

  it("redacts sensitive columns while preserving display_columns (T22)", () => {
    const raw = {
      customer_id: "cus_101",
      support_tier: "standard",
      email: "alice@example.com",
      phone: "+1-555-0199",
      payment_reference: "tok_secret_123",
    };

    const masked = redactRow(raw, actionDef.sensitivity);
    expect(masked).toEqual({ customer_id: "cus_101", support_tier: "standard" });
    expect(JSON.stringify(masked)).not.toContain("alice@example.com");
    expect(JSON.stringify(masked)).not.toContain("tok_secret_123");

    // If a sensitive column were mistakenly listed in display_columns too, redact_columns still masks it
    const forced = redactRow(raw, {
      display_columns: ["customer_id", "email"],
      redact_columns: ["email"],
    });
    expect(forced).toEqual({ customer_id: "cus_101", email: "[REDACTED]" });

    const diffs = redactDiffRows([raw], { support_tier: "priority" }, actionDef.sensitivity);
    expect(diffs[0].before).toEqual({ customer_id: "cus_101", support_tier: "standard" });
    expect(diffs[0].after).toEqual({ customer_id: "cus_101", support_tier: "priority" });
    expect(diffs[0].redacted_columns).toEqual(["email", "phone", "payment_reference"]);
  });
});
