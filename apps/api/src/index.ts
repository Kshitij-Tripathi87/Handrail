// Day 3: synthetic shadow-only API. No route can enqueue or dispatch writes.
import Fastify from "fastify";
import { Pool } from "pg";
import { ProposalSchema, SUPPORT_TIER_VALUES, type SupportTier } from "@handrail/contracts";
import { evaluatePolicy, computePolicyDigest } from "@handrail/policy";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {agentActor,humanActor,context,scopeAllowed,audit,registerHumanRoutes,canRead} from "./identity.js";

const state = new Pool({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000});
const target = new Pool({connectionString: process.env.TARGET_DATABASE_URL, connectionTimeoutMillis: 3000});
const app = Fastify({logger: {redact: ["req.headers.authorization", "req.headers.cookie"]}});
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const uuid = z.string().uuid();
const envelope = z.object({proposal: ProposalSchema}).strict();
app.addHook("onRequest", async (_req, reply) => {
  reply.header("X-Content-Type-Options", "nosniff").header("Cache-Control", "no-store");
});
app.get("/health", async (_req, reply) => {
  const stateDb = await state.query("SELECT 1 FROM handrail.organizations LIMIT 1").then(()=>true,()=>false);
  const targetDb = await target.query("SELECT 1 FROM handrail.account LIMIT 1").then(()=>true,()=>false);
  return reply.code(stateDb && targetDb ? 200 : 503).send({status: stateDb && targetDb ? "ok" : "degraded", stateDb, targetDb, mode: "shadow"});
});
app.post("/v1/actions", async (req, reply) => {
  const agent = await agentActor(state,req.headers.authorization);
  if (!agent) {await audit(state,"proposal_auth","denied");return reply.code(401).send({error:{code:"UNAUTHORIZED",message:"Invalid agent token"}});}
  const parsed = envelope.safeParse(req.body);
  const key = req.headers["idempotency-key"];
  if (!parsed.success || typeof key !== "string" || !key.trim() || key.length > 200) return reply.code(400).send({error:{code:"INVALID_REQUEST",message:"Invalid proposal or idempotency key"}});
  const proposal = parsed.data.proposal;
  if (proposal.mode !== "shadow") {await audit(state,"live_proposal","denied",agent);return reply.code(403).send({error:{code:"FORBIDDEN",message:"Live execution disabled for Day 3"}});}
  const client = await state.connect();
  try {
    await client.query("BEGIN");
    if(!await agentActor(client,req.headers.authorization)){await client.query("ROLLBACK");await audit(state,"proposal_auth","denied",agent);return reply.code(401).send({error:{code:"UNAUTHORIZED",message:"Invalid agent token"}});}
    await context(client,agent);
    const org = agent.organization_id;
    const system = (await client.query("SELECT t.id,t.environment,t.status,t.operation_allowlist,e.stop_active,e.mode FROM handrail.targets t JOIN handrail.environment_status e ON e.organization_id=t.organization_id AND e.environment=t.environment WHERE t.organization_id=$1 AND t.name=$2",[org,proposal.target])).rows[0];
    if (!system || system.status!=="shadow" || system.mode!=="shadow" || !Array.isArray(system.operation_allowlist) || !system.operation_allowlist.includes(proposal.operation) || !await scopeAllowed(client,agent,system.id,system.environment,proposal.operation)) {
      await client.query("ROLLBACK");await audit(state,"proposal_scope","denied",agent);
      return reply.code(403).send({error:{code:"FORBIDDEN",message:"Target not enabled for shadow"}});
    }
    const digest = hash(JSON.stringify(proposal));
    // Serialize duplicate keys in this synthetic environment; unique constraint is the backstop.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[org+":"+key]);
    const existing = (await client.query("SELECT id,state,request_digest,agent_id FROM handrail.actions WHERE organization_id=$1 AND idempotency_key=$2",[org,key])).rows[0];
    if (existing) {
      await client.query("ROLLBACK");
      if (existing.agent_id !== agent.id || existing.request_digest !== digest) return reply.code(409).send({error:{code:"CONFLICT",message:"Idempotency key already used"}});
      return reply.code(existing.state==="DENIED"?422:202).send({actionId:existing.id,state:existing.state,requestDigest:digest});
    }
    const version = (await client.query("SELECT * FROM handrail.policy_versions WHERE organization_id=$1 AND environment=$2 ORDER BY version DESC LIMIT 1",[org,system.environment])).rows[0];
    const doc = version?.policy_document;
    const allowed = doc?.operations?.[proposal.operation]?.allowedResourceIds;
    // Never inspect rows outside the policy's allowlist.
    const listed = Array.isArray(allowed) && allowed.includes(proposal.resourceId);
    const row = listed ? (await target.query("SELECT version,support_tier FROM handrail.account WHERE account_id=$1",[proposal.resourceId])).rows[0] : null;
    const tier = row?.support_tier as SupportTier;
    const number = Number(row?.version);
    const validSnapshot = !!row && SUPPORT_TIER_VALUES.includes(tier) && Number.isSafeInteger(number) && number>0;
    const policyResult = evaluatePolicy({
      now:new Date().toISOString(), operation:proposal.operation,target:proposal.target,resourceId:proposal.resourceId,
      currentSupportTier:tier,proposedSupportTier:proposal.arguments.supportTier,resourceVersion:validSnapshot?number:null,
      policyVersion:version?{organizationId:org,id:version.id,version:version.version,digest:version.digest,policyDocument:doc,validUntil:version.valid_until.toISOString(),createdAt:version.created_at.toISOString()}:null,
      environment:system.environment,trustedActor:{id:agent.id,kind:"agent",role:"agent"},killSwitchEnabled:system.stop_active,
      missingTrustedActor:false,missingResourceVersion:!validSnapshot,missingPolicyVersion:!version,callerHasDirectTargetWriteAccess:false,
      operationOrFieldUnknown:!doc?.operations?.[proposal.operation],targetOrResourceNotAllowlisted:!listed,
    });
    const denied = policyResult.decision==="DENY" || policyResult.decision==="UNKNOWN" || !validSnapshot;
    const finalState = denied?"DENIED":"SHADOW_RECORDED";
    const id = randomUUID();
    const payload = {policyResult, before:validSnapshot?{supportTier:tier,version:number}:null, proposed:{supportTier:proposal.arguments.supportTier}, mode:"shadow"};
    // No outbox entry and no target write: persist only proposal and local event atomically.
    await client.query("INSERT INTO handrail.actions (organization_id,id,target_id,agent_id,policy_id,idempotency_key,request_digest,operation,resource_id,expected_resource_version,request_body,state,revision) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1)",[org,id,system.id,agent.id,version?.id??null,key,digest,proposal.operation,proposal.resourceId,validSnapshot?number:0,JSON.stringify(proposal),finalState]);
    const time = new Date().toISOString();
    const eventType = denied?"action.denied":"action.shadow_recorded";
    const eventDigest = computePolicyDigest({seq:1,eventType,payload,prevDigest:null,createdAt:time});
    await client.query("INSERT INTO handrail.action_events (organization_id,action_id,seq,event_type,payload,event_digest,created_at) VALUES ($1,$2,1,$3,$4,$5,$6)",[org,id,eventType,JSON.stringify(payload),eventDigest,time]);
    await client.query("COMMIT");
    return reply.code(denied?422:202).send({actionId:id,state:finalState,requestDigest:digest,policyResult});
  } catch(err) {
    await client.query("ROLLBACK");
    if ((err as {code?:string}).code==="23505")return reply.code(409).send({error:{code:"CONFLICT",message:"Idempotency key unavailable"}});
    req.log.error({code:(err as {code?:string}).code},"Shadow proposal failed");
    return reply.code(503).send({error:{code:"TARGET_UNAVAILABLE",message:"Proposal could not be recorded"}});
  } finally {client.release();}
});
app.get("/v1/actions/:id", async(req,reply)=>{
  const a=req.headers.authorization?await agentActor(state,req.headers.authorization):await humanActor(state,req);
  if(!a || (a.kind==="human"&&!canRead(a))){await audit(state,"action_read","denied",a);return reply.code(401).send({error:{code:"UNAUTHORIZED",message:"Authentication required"}});}
  const id=uuid.safeParse((req.params as {id:string}).id);
  if(!id.success)return reply.code(400).send({error:{code:"INVALID_REQUEST",message:"Invalid action ID"}});
  const client=await state.connect();
  try{
   await client.query("BEGIN");await context(client,a);
   const action=(await client.query("SELECT a.id,a.state,a.request_digest,a.target_id,a.operation,t.environment FROM handrail.actions a JOIN handrail.targets t ON t.organization_id=a.organization_id AND t.id=a.target_id WHERE a.organization_id=$1 AND a.id=$2",[a.organization_id,id.data])).rows[0];
   if(!action || (a.kind==="agent"&&!await scopeAllowed(client,a,action.target_id,action.environment,action.operation))){await client.query("ROLLBACK");await audit(state,"action_read","denied",a);return reply.code(404).send({error:{code:"NOT_FOUND",message:"Action not found"}});
   }
   const events=(await client.query("SELECT seq,event_type,payload,prev_digest,event_digest,created_at FROM handrail.action_events WHERE organization_id=$1 AND action_id=$2 ORDER BY seq",[a.organization_id,id.data])).rows;
   await client.query("COMMIT");
   return {actionId:action.id,state:action.state,requestDigest:action.request_digest,events:events.map(e=>({seq:Number(e.seq),eventType:e.event_type,payload:e.payload,prevDigest:e.prev_digest,eventDigest:e.event_digest,createdAt:e.created_at}))};
  }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
});
registerHumanRoutes(app,state);
app.post("/v1/actions/:id/cancel",async(req,reply)=>{
 const a=await agentActor(state,req.headers.authorization);
 if(!a){await audit(state,"cancel","denied");return reply.code(401).send({error:{code:"UNAUTHORIZED",message:"Authentication required"}});}
 return reply.code(503).send({error:{code:"NOT_QUALIFIED",message:"Cancellation disabled"}});
});
app.get("/v1/actions/:id/receipt",async(req,reply)=>{
 const a=req.headers.authorization?await agentActor(state,req.headers.authorization):await humanActor(state,req);
 if(!a){await audit(state,"receipt","denied");return reply.code(401).send({error:{code:"UNAUTHORIZED",message:"Authentication required"}});}
 // No receipt data or existence oracle before evidence qualification.
 return reply.code(503).send({error:{code:"NOT_QUALIFIED",message:"Receipt verifier not yet qualified"}});
});
if(!process.env.DATABASE_URL || !process.env.TARGET_DATABASE_URL) throw new Error("Explicit database URLs required");
if(process.env.NODE_ENV==="production") throw new Error("Day 3 synthetic API cannot run in production");
// Refuse privileged or accidentally swapped service credentials before accepting requests.
for(const [pool,expected] of [[state,"handrail_api"],[target,"handrail_reader"]] as const){
 const r=(await pool.query("SELECT current_user AS name,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname=current_user")).rows[0];
 if(r?.name!==expected||r.rolsuper||r.rolbypassrls||r.rolcreaterole||r.rolcreatedb)throw new Error("Invalid service database role");
}
await app.listen({port:Number(process.env.PORT??3000),host:"0.0.0.0"});
