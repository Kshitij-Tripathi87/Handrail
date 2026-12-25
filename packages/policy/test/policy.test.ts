import { describe, expect, it } from "vitest";
import { computePolicyDigest, evaluatePolicy, type EvaluatorContext, type PolicyDocument } from "../src/index";
const policy: PolicyDocument = {
 schemaVersion:1,policyId:"demo",environment:"demo",defaultDecision:"deny",validUntil:"2027-01-31T00:00:00Z",
 operations:{"account.set_support_tier":{target:"demo-postgres",allowedResourceIds:["acct_demo_101"],allowedFields:["support_tier"],
 allowedTransitions:[{from:"standard",to:"priority",decision:"require_approval",approverRole:"operations_approver",approvalTtlSeconds:900}],denyIf:[]}}
};
function ctx(doc=policy):EvaluatorContext {
 return {now:"2026-12-25T00:00:00Z",operation:"account.set_support_tier",target:"demo-postgres",resourceId:"acct_demo_101",currentSupportTier:"standard",proposedSupportTier:"priority",resourceVersion:1,
 policyVersion:{organizationId:"10000000-0000-4000-8000-000000000001",id:"10000000-0000-4000-8000-000000000004",version:1,digest:computePolicyDigest(doc),policyDocument:doc,validUntil:doc.validUntil,createdAt:"2026-12-01T00:00:00Z"},
 environment:"demo",trustedActor:{id:"agent",kind:"agent",role:"agent"},killSwitchEnabled:false,missingTrustedActor:false,missingResourceVersion:false,missingPolicyVersion:false,callerHasDirectTargetWriteAccess:false,operationOrFieldUnknown:false,targetOrResourceNotAllowlisted:false};
}
describe("Day 2 policy",()=>{
 it("requires approval for valid transition",()=>expect(evaluatePolicy(ctx()).decision).toBe("REQUIRE_APPROVAL"));
 it.each([
  ["missing actor",{trustedActor:null},"DENY"],["unknown policy",{policyVersion:null},"UNKNOWN"],["wrong target",{target:"other"},"DENY"],
  ["unknown resource",{resourceId:"acct_demo_103"},"DENY"],["missing version",{resourceVersion:null},"DENY"],["stop",{killSwitchEnabled:true},"DENY"],
  ["direct write",{callerHasDirectTargetWriteAccess:true},"DENY"],["unlisted transition",{proposedSupportTier:"critical"},"DENY"],
  ["expired",{now:"2027-01-31T00:00:00Z"},"UNKNOWN"],["wrong environment",{environment:"other"},"UNKNOWN"]
 ] as const)("%s",(name,override,decision)=>expect(evaluatePolicy({...ctx(),...override}).decision).toBe(decision));
 it("binds nested content in complete digest",()=>{
  const modified=structuredClone(policy);modified.operations["account.set_support_tier"].allowedResourceIds.push("other");
  expect(computePolicyDigest(modified)).not.toEqual(computePolicyDigest(policy));
  expect(computePolicyDigest(policy)).toHaveLength(64);
  const c=ctx();c.policyVersion!.policyDocument=modified;
  expect(evaluatePolicy(c).decision).toBe("UNKNOWN");
 });
 it("rejects ambiguous duplicate rules",()=>{
  const modified=structuredClone(policy);modified.operations["account.set_support_tier"].allowedTransitions.push(modified.operations["account.set_support_tier"].allowedTransitions[0]);
  expect(evaluatePolicy(ctx(modified)).decision).toBe("DENY");
 });
});
