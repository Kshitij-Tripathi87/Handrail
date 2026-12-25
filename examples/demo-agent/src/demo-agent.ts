// Scripted Day 2 synthetic demonstration. No approvals, live writes or fabricated outcomes.
import { HandrailClient } from "@handrail/sdk";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const token=process.env.HANDRAIL_TOKEN;
if(!token)throw new Error("Provide the local synthetic HANDRAIL_TOKEN");
const client=new HandrailClient({baseUrl:process.env.HANDRAIL_BASE_URL??"http://127.0.0.1:3000",token});
const org="10000000-0000-4000-8000-000000000001",agent="10000000-0000-4000-8000-000000000002";
const options={organizationId:org,agentId:agent};
const proposal={operation:"account.set_support_tier",target:"demo-postgres",resourceId:"acct_demo_101",arguments:{supportTier:"priority"},reason:"Synthetic Day 2 proof",mode:"shadow"} as const;
const denied=await client.propose({...proposal,resourceId:"acct_demo_103"},{...options,idempotencyKey:randomUUID()});
assert.equal(denied.state,"DENIED");console.log("Actual denial:",denied);
const key=randomUUID();
const shadow=await client.propose(proposal,{...options,idempotencyKey:key});
assert.equal(shadow.state,"SHADOW_RECORDED");console.log("Actual shadow:",shadow);
const replay=await client.propose(proposal,{...options,idempotencyKey:key});assert.equal(replay.actionId,shadow.actionId);
const action=await client.getAction(shadow.actionId,org);assert.equal(action.state,"SHADOW_RECORDED");console.log("Actual persisted action:",action);
console.log("Live approval, execution, readback, and independent receipt are NOT qualified; no claims made.");
