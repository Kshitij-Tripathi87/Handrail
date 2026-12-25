import { describe, expect, it } from "vitest";
import {
  computePolicyDigest,
  computeRequestDigest,
  evaluatePolicy,
  type EvaluatorContext,
  type PolicyVersion,
} from "../src/index.js";

function makePolicyVersion(overrideDecision?: "allow" | "deny" | "require_approval" | "no_op"): PolicyVersion {
  return {
    organizationId: "00000000-0000-0000-0000-000000000001",
    id: "00000000-0000-0000-0000-000000000010",
    version: 1,
    digest: "test-digest",
    validUntil: "2099-01-01T00:00:00Z",
    createdAt: "2026-01-01T00:00:00Z",
    policyDocument: {
      schemaVersion: 1,
      policyId: "pol-1",
      environment: "demo",
      defaultDecision: "deny",
      validUntil: "2099-01-01T00:00:00Z",
      operations: {
        "account.set_support_tier": {
          target: "demo-postgres",
          allowedResourceIds: ["acct_demo_101", "acct_demo_102"],
          allowedFields: ["supportTier"],
          allowedTransitions: [
            {
              from: "standard",
              to: "priority",
              decision: overrideDecision ?? "require_approval",
              approverRole: "operations_approver",
              approvalTtlSeconds: 900,
            },
            {
              from: "standard",
              to: "standard",
              decision: "no_op",
            },
          ],
          denyIf: ["missing_trusted_actor", "kill_switch_enabled"],
        },
      },
    },
  };
}

function baseCtx(override?: Partial<EvaluatorContext>): EvaluatorContext {
  return {
    operation: "account.set_support_tier",
    target: "demo-postgres",
    resourceId: "acct_demo_101",
    currentSupportTier: "standard",
    proposedSupportTier: "priority",
    resourceVersion: 1,
    policyVersion: makePolicyVersion(),
    environment: "demo",
    trustedActor: { id: "agent-1", kind: "agent", role: "agent" },
    killSwitchEnabled: false,
    missingTrustedActor: false,
    missingResourceVersion: false,
    missingPolicyVersion: false,
    callerHasDirectTargetWriteAccess: false,
    operationOrFieldUnknown: false,
    targetOrResourceNotAllowlisted: false,
    ...override,
  };
}

describe("@handrail/policy", () => {
  it("computes identical digests when nested policy keys are reordered and distinct digests when nested values change", () => {
    const docA = {
      schemaVersion: 1,
      operations: {
        "account.set_support_tier": { target: "demo-postgres", allowedResourceIds: ["acct_demo_101"] },
      },
    };
    const docB = {
      operations: {
        "account.set_support_tier": { allowedResourceIds: ["acct_demo_101"], target: "demo-postgres" },
      },
      schemaVersion: 1,
    };
    const docModified = {
      schemaVersion: 1,
      operations: {
        "account.set_support_tier": { target: "demo-postgres", allowedResourceIds: ["acct_demo_999"] },
      },
    };

    expect(computePolicyDigest(docA)).toBe(computePolicyDigest(docB));
    expect(computePolicyDigest(docA)).not.toBe(computePolicyDigest(docModified));
    expect(computePolicyDigest(docA)).toHaveLength(64);

    const reqA = computeRequestDigest("account.set_support_tier", "demo-postgres", "acct_demo_101", { supportTier: "priority" }, "demo");
    const reqB = computeRequestDigest("account.set_support_tier", "demo-postgres", "acct_demo_101", { supportTier: "standard" }, "demo");
    expect(reqA).not.toBe(reqB);
  });

  it("evaluates baseline policy scenarios deterministically", () => {
    expect(evaluatePolicy(baseCtx({ policyVersion: null })).decision).toBe("UNKNOWN");
    expect(evaluatePolicy(baseCtx({ missingTrustedActor: true })).decision).toBe("DENY");
    expect(evaluatePolicy(baseCtx({ killSwitchEnabled: true })).decision).toBe("DENY");
    expect(evaluatePolicy(baseCtx({ resourceId: "acct_unknown" })).decision).toBe("DENY");
    expect(evaluatePolicy(baseCtx()).decision).toBe("REQUIRE_APPROVAL");
    expect(evaluatePolicy(baseCtx({ policyVersion: makePolicyVersion("allow") })).decision).toBe("ALLOW");
    expect(evaluatePolicy(baseCtx({ proposedSupportTier: "standard" })).decision).toBe("NO_OP");
  });
});
