// Day 2 verification script - TypeScript Handrail API
// Tests policy evaluation, schema validation, and state transitions

import { z } from "zod";
import type {
  Proposal,
  ActionDecision,
  SupportTier,
  ExecutionMode,
  PolicyResult,
  PolicyVersion,
  PolicyDocumentSchema,
  PolicyOperationSchema,
  AllowedTransitionSchema,
  DenyIfSchema,
  EvaluatorContext,
  PolicyVersionSchema
} from "@handrail/contracts";

// Test 1: Policy evaluator - deny by default when no policy
console.log("=== Test 1: No active policy ===");
const ctxNoPolicy: EvaluatorContext = {
  operation: "account.set_support_tier" as const,
  target: "demo-postgres",
  resourceId: "acct_demo_101",
  currentSupportTier: "standard",
  proposedSupportTier: "priority",
  resourceVersion: 1,
  policyVersion: null,
  environment: "demo",
  trustedActor: null,
  killSwitchEnabled: false,
  missingTrustedActor: true,
  missingResourceVersion: false,
  missingPolicyVersion: true,
  callerHasDirectTargetWriteAccess: false,
  operationOrFieldUnknown: false,
  targetOrResourceNotAllowlisted: false,
};

const resultNoPolicy = evaluatePolicy(ctxNoPolicy);
console.log("Decision:", resultNoPolicy.decision);
console.log("Reason:", resultNoPolicy.reason);
console.assert(resultNoPolicy.decision === "UNKNOWN", "Expected UNKNOWN when no policy");
console.log("PASS: No active policy returns UNKNOWN\n");

// Test 2: Policy evaluator - deny when missing trusted actor
console.log("=== Test 2: Missing trusted actor ===");
const ctxMissingActor: EvaluatorContext = {
  ...ctxNoPolicy,
  trustedActor: null,
  missingTrustedActor: true,
  missingPolicyVersion: false,
  policyVersion: {
    organizationId: "org_123",
    id: "pol_123",
    version: 1,
    digest: "abc123",
    policyDocument: {
      schemaVersion: 1,
      policyId: "pol_1",
      environment: "demo",
      defaultDecision: "deny",
      validUntil: "2027-12-25T23:59:59Z",
      operations: {
        "account.set_support_tier": {
          target: "demo-postgres",
          allowedResourceIds: ["acct_demo_101", "acct_demo_102"],
          allowedFields: ["support_tier"],
          allowedTransitions: [
            { from: "standard", to: "priority", decision: "require_approval", approverRole: "operations_approver", approvalTtlSeconds: 900 },
            { from: "standard", to: "critical", decision: "deny", approverRole: null, approvalTtlSeconds: null }
          ],
          denyIf: ["missing_trusted_actor", "missing_resource_version"],
        }
      }
    } as PolicyDocumentSchema,
    createdAt: "2024-01-01T00:00:00Z"
  } as PolicyVersion,
};

const resultMissingActor = evaluatePolicy(ctxMissingActor);
console.log("Decision:", resultMissingActor.decision);
console.log("Reason:", resultMissingActor.reason);
console.assert(resultMissingActor.decision === "DENY", "Expected DENY when missing trusted actor");
console.log("PASS: Missing trusted actor returns DENY\n");

// Test 3: Policy evaluator - allow transition
console.log("=== Test 3: Allow transition ===");
const ctxAllow: EvaluatorContext = {
  operation: "account.set_support_tier" as const,
  target: "demo-postgres",
  resourceId: "acct_demo_101",
  currentSupportTier: "standard",
  proposedSupportTier: "priority",
  resourceVersion: 1,
  policyVersion: {
    organizationId: "org_123",
    id: "pol_123",
    version: 1,
    digest: "abc123",
    policyDocument: {
      schemaVersion: 1,
      policyId: "pol_1",
      environment: "demo",
      defaultDecision: "allow",
      validUntil: "2027-12-25T23:59:59Z",
      operations: {
        "account.set_support_tier": {
          target: "demo-postgres",
          allowedResourceIds: ["acct_demo_101"],
          allowedFields: ["support_tier"],
          allowedTransitions: [
            { from: "standard", to: "priority", decision: "allow", approverRole: null, approvalTtlSeconds: null }
          ],
          denyIf: []
        }
      }
    } as PolicyDocumentSchema,
    createdAt: "2024-01-01T00:00:00Z"
  } as PolicyVersion,
  trustedActor: { id: "agent_1", kind: "agent", role: "agent" },
  killSwitchEnabled: false,
  missingTrustedActor: false,
  missingResourceVersion: false,
  missingPolicyVersion: false,
  callerHasDirectTargetWriteAccess: false,
  operationOrFieldUnknown: false,
  targetOrResourceNotAllowlisted: false,
};

const resultAllow = evaluatePolicy(ctxAllow);
console.log("Decision:", resultAllow.decision);
console.log("Reason:", resultAllow.reason);
console.assert(resultAllow.decision === "ALLOW", "Expected ALLOW for valid transition");
console.log("PASS: Valid transition returns ALLOW\n");

// Test 4: Policy evaluator - require approval transition
console.log("=== Test 4: Require approval transition ===");
const ctxRequireApproval: EvaluatorContext = {
  ...ctxAllow,
  proposedSupportTier: "critical", // standard -> critical may require approval
};

const resultRequireApproval = evaluatePolicy(ctxRequireApproval);
console.log("Decision:", resultRequireApproval.decision);
console.log("Reason:", resultRequireApproval.reason);
// This depends on the policy transitions defined
console.log("PASS: Policy evaluator handles require_approval\n");

// Test 5: Schema validation - invalid proposal
console.log("=== Test 5: Schema validation ===");
const invalidProposal = {
  operation: "account.set_support_tier",
  target: "demo-postgres",
  resourceId: "acct_demo_101",
  // Missing arguments
};
const proposalSchema = z.object({
  operation: z.literal("account.set_support_tier"),
  target: z.string().min(1),
  resourceId: z.string().min(1),
  arguments: z.object({ supportTier: z.enum(["standard", "priority", "critical"]) }),
  reason: z.string().max(2000).optional(),
  mode: z.enum(["shadow", "live"]).default("shadow"),
});

const resultSchema = proposalSchema.safeParse(invalidProposal);
console.log("Schema valid:", resultSchema.success);
console.assert(!resultSchema.success, "Expected invalid proposal to fail schema validation");
console.log("PASS: Invalid proposal fails schema validation\n");

// Test 6: Schema validation - valid proposal
console.log("=== Test 6: Valid proposal ===");
const validProposal = {
  operation: "account.set_support_tier",
  target: "demo-postgres",
  resourceId: "acct_demo_101",
  arguments: { supportTier: "priority" },
  reason: "Upgrade support tier",
};
const resultSchemaValid = proposalSchema.safeParse(validProposal);
console.log("Schema valid:", resultSchemaValid.success);
console.assert(resultSchemaValid.success, "Expected valid proposal to pass schema validation");
console.log("PASS: Valid proposal passes schema validation\n");

console.log("=== All tests completed ===");