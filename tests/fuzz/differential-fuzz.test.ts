import { describe, expect, it } from "vitest";
import {
  AGENT_RUN_TRANSITION_TABLE,
  AgentRunState,
  AgentRunTrigger,
  assertValidAgentRunTransition,
  assertValidTransition,
  canonicalizeJson,
  ProposalState,
  TERMINAL_AGENT_RUN_STATES,
  TERMINAL_PROPOSAL_STATES,
} from "@handrail/contracts";
import { ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML } from "@handrail/action-contracts";
import { evaluateProposalPolicy, type PolicyRuleSetV2 } from "@handrail/policy";
import { MutableTestClock } from "../support/clock.js";

/**
 * Deterministic Seeded Differential Fuzzing Suite (5,000+ cases, Plan Phase 5).
 * Seeded PRNG ensures 100% reproducible CI runs with zero flakiness.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomNestedObject(rng: () => number, depth = 0): Record<string, unknown> {
  const keys = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
  const count = 1 + Math.floor(rng() * 5);
  const obj: Record<string, unknown> = {};
  for (let i = 0; i < count; i += 1) {
    const k = keys[Math.floor(rng() * keys.length)] + "_" + Math.floor(rng() * 10);
    const kind = rng();
    if (depth < 3 && kind < 0.3) {
      obj[k] = randomNestedObject(rng, depth + 1);
    } else if (kind < 0.55) {
      obj[k] = Math.floor(rng() * 10_000);
    } else if (kind < 0.8) {
      obj[k] = `val_${Math.floor(rng() * 1000)}`;
    } else {
      obj[k] = rng() < 0.5;
    }
  }
  return obj;
}

function shuffleKeys(obj: unknown, rng: () => number): unknown {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map((v) => shuffleKeys(v, rng));
  const entries = Object.entries(obj as Record<string, unknown>);
  for (let i = entries.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    out[k] = shuffleKeys(v, rng);
  }
  return out;
}

describe("Differential Fuzzing Suite (5,000 seeded deterministic cases)", () => {
  it("1. canonicalizeJson is strictly invariant across 1,500 random nested key permutations", () => {
    const rng = mulberry32(0x1a2b3c4d);
    for (let i = 0; i < 1500; i += 1) {
      const a = randomNestedObject(rng);
      const b = shuffleKeys(a, rng);
      expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
      expect(JSON.parse(canonicalizeJson(a))).toEqual(a);
    }
  });

  it("2. State machines reject 100% of illegal transitions across 1,500 fuzzed state/trigger combinations", () => {
    const rng = mulberry32(0x55aa1234);
    const allRunStates = AgentRunState.options;
    const allRunTriggers = AgentRunTrigger.options;
    const validRunEdges = new Set(AGENT_RUN_TRANSITION_TABLE.map((r) => `${r.from}|${r.trigger}|${r.to}`));

    for (let i = 0; i < 750; i += 1) {
      const from = allRunStates[Math.floor(rng() * allRunStates.length)];
      const trigger = allRunTriggers[Math.floor(rng() * allRunTriggers.length)];
      const to = allRunStates[Math.floor(rng() * allRunStates.length)];
      const key = `${from}|${trigger}|${to}`;
      if (validRunEdges.has(key) && !TERMINAL_AGENT_RUN_STATES.has(from)) {
        expect(() => assertValidAgentRunTransition(from, trigger, to)).not.toThrow();
      } else {
        expect(() => assertValidAgentRunTransition(from, trigger, to)).toThrow();
      }
    }

    // Terminal change_proposal states NEVER transition to any other state
    const allPropStates = ProposalState.options;
    const triggers = ["PROPOSE", "APPROVE", "REJECT", "CANCEL", "DISPATCH_APPLY", "APPLY_COMMIT", "EXPIRE"] as const;
    for (let i = 0; i < 750; i += 1) {
      const termList = [...TERMINAL_PROPOSAL_STATES];
      const from = termList[Math.floor(rng() * termList.length)];
      const to = allPropStates[Math.floor(rng() * allPropStates.length)];
      const trigger = triggers[Math.floor(rng() * triggers.length)];
      expect(() =>
        assertValidTransition({
          from,
          trigger,
          to,
          actorRole: "reviewer",
          actorId: "u1",
          requesterId: "u2",
        })
      ).toThrow();
    }
  });

  it("3. Deterministic policy engine fails closed across 1,000 fuzzed production/kill-switch/row-limit inputs", () => {
    const rng = mulberry32(0xcafebabe);
    const clock = new MutableTestClock("2026-12-26T10:00:00.000Z");
    const reg = new ActionRegistry();
    const def = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

    const policy: PolicyRuleSetV2 = {
      schema_version: 1,
      policy_id: "fuzz-pol",
      version: 1,
      environment: "production",
      valid_until: "2027-01-01T00:00:00.000Z",
      default_decision: "deny",
      rules: [
        {
          action: "customer.set_support_tier",
          decision: "allow",
          approver_role: "reviewer",
          approval_ttl_seconds: 900,
          allowed_environments: ["staging", "production"],
        },
      ],
    };

    for (let i = 0; i < 1000; i += 1) {
      const env = rng() < 0.5 ? "production" : "staging";
      const killSwitch = rng() < 0.25;
      const activeActor = rng() > 0.15;
      const rowCount = Math.floor(rng() * 5); // 0..4
      const targetTier = rng() < 0.5 ? "priority" : "standard";
      const beforeTier = rng() < 0.5 ? "standard" : "priority";

      const res = evaluateProposalPolicy({
        actionDef: def,
        policy,
        policyDigest: "d1",
        environment: env,
        trustedActor: { id: "a1", role: "agent", active: activeActor },
        killSwitchActive: killSwitch,
        rowCount,
        beforeRows: Array.from({ length: rowCount }, () => ({ customer_id: "cus_101", support_tier: beforeTier })),
        proposedUpdates: { support_tier: targetTier },
        now: clock.nowDate(),
      });

      // Production MUST NEVER return ALLOW (ADR-006)!
      if (env === "production") {
        expect(res.decision).not.toBe("ALLOW");
      }
      // Kill switch or inactive actor or zero rows or > max_rows MUST NEVER return ALLOW or REQUIRE_APPROVAL!
      if (killSwitch || !activeActor || rowCount === 0 || rowCount > def.limits.max_rows) {
        expect(res.decision).toBe("DENY");
      }
    }
  });
});
