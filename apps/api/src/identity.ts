import {createHash, randomBytes, timingSafeEqual} from "node:crypto";
import bcrypt from "bcryptjs";
import type {Pool, PoolClient} from "pg";
import type {FastifyInstance,FastifyRequest,FastifyReply} from "fastify";
import {z} from "zod";

type DB=Pool|PoolClient;
export type Actor={id:string;organization_id:string;kind:"agent"|"human";roles:string[];token_digest?:string;session_digest?:string;csrf_digest?:string};
export const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const dummyHash="$2a$12$IVMYYKdBHGfC4BzkmmWuuOehPV5a1QYmeh7x2Pi0oBpBTLScIxvhS";
const secret=()=>randomBytes(32).toString("hex");
const allowedHumanRoles=["admin","operations_approver","viewer","developer"];
export const canRead=(a:Actor)=>a.kind==="human"&&a.roles.some(r=>allowedHumanRoles.includes(r));
export async function agentActor(db:DB,header?:string):Promise<Actor|null>{
 if(!header || !/^Bearer [A-Za-z0-9_-]{16,256}$/.test(header))return null;
 const token_digest=digest(header.slice(7));
 const {rows}=await db.query("SELECT p.id,p.organization_id,p.kind FROM handrail.principals p JOIN handrail.agent_tokens t ON t.organization_id=p.organization_id AND t.principal_id=p.id JOIN handrail.principal_roles r ON r.organization_id=p.organization_id AND r.principal_id=p.id AND r.role='agent' WHERE t.token_digest=$1 AND p.active AND p.kind='agent' AND t.active AND t.expires_at>now()",[token_digest]);
 return rows[0]?{...rows[0],roles:["agent"],token_digest}:null;
}
function sessionCookie(req:FastifyRequest):string|null{
 const values=(req.headers.cookie??"").split(";").map(v=>v.trim()).filter(v=>v.startsWith("handrail_session="));
 if(values.length!==1)return null;
 const v=values[0].slice("handrail_session=".length);
 return /^[a-f0-9]{64}$/.test(v)?v:null;
}
export async function humanActor(db:DB,req:FastifyRequest):Promise<Actor|null>{
 if(req.headers.authorization)return null; // never combine bearer and human sessions
 const cookie=sessionCookie(req);if(!cookie)return null;
 const session_digest=digest(cookie);
 const {rows}=await db.query("SELECT p.id,p.organization_id,p.kind,s.csrf_digest,ARRAY(SELECT r.role FROM handrail.principal_roles r WHERE r.organization_id=p.organization_id AND r.principal_id=p.id AND r.role IN ('admin','operations_approver','viewer','developer')) AS roles FROM handrail.human_sessions s JOIN handrail.principals p ON p.organization_id=s.organization_id AND p.id=s.principal_id WHERE s.session_digest=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND p.kind='human' AND p.active",[session_digest]);
 const row=rows[0];return row?.roles.length?{...row,session_digest}:null;
}
export async function scopeAllowed(db:DB,a:Actor,target:string,environment:string,operation:string){
 return (await db.query("SELECT 1 FROM handrail.agent_scopes WHERE token_digest=$1 AND organization_id=$2 AND target_id=$3 AND environment=$4 AND operation=$5",[a.token_digest,a.organization_id,target,environment,operation])).rowCount===1;
}
export async function context(db:PoolClient,a:Actor){
 await db.query("SELECT set_config('handrail.org',$1,true),set_config('handrail.actor',$2,true),set_config('handrail.human_read',$3,true)",[a.organization_id,a.id,a.kind==="human"?"yes":"no"]);
}
export async function audit(db:DB,kind:string,outcome:"allowed"|"denied"|"disabled",a?:Actor|null){
 await db.query("INSERT INTO handrail.auth_events(organization_id,principal_id,kind,outcome) VALUES ($1,$2,$3,$4)",[a?.organization_id??null,a?.id??null,kind,outcome]);
}
const origin=process.env.HANDRAIL_CONSOLE_ORIGIN??"http://127.0.0.1:5173";
// The demo allows loopback HTTP only. Remote console deployments require HTTPS.
const originUrl=new URL(origin);
if(originUrl.origin!==origin || (originUrl.protocol!=="https:" && !(originUrl.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(originUrl.hostname))))throw new Error("Invalid console origin");
function csrf(req:FastifyRequest,a:Actor){
 const supplied=req.headers["x-csrf-token"];if(req.headers.origin!==origin||typeof supplied!=="string"||!/^[a-f0-9]{64}$/.test(supplied)||!a.csrf_digest)return false;
 return timingSafeEqual(Buffer.from(digest(supplied),"hex"),Buffer.from(a.csrf_digest,"hex"));
}
const unauthorized=(reply:FastifyReply)=>reply.code(401).send({error:{code:"UNAUTHORIZED",message:"Authentication required"}});
const forbidden=(reply:FastifyReply)=>reply.code(403).send({error:{code:"FORBIDDEN",message:"Insufficient authority"}});
const cookieAttrs="; Path=/; HttpOnly; SameSite=Strict"+(origin.startsWith("https://")?"; Secure":"");
export function registerHumanRoutes(app:FastifyInstance,state:Pool){
 // Bounded local per-process limiter; a production distributed limiter is not qualified.
 let windowStart=Date.now(),attempts=0;
 app.post("/auth/login",async(req,reply)=>{
  if(req.headers.origin!==origin||req.headers.authorization){await audit(state,"login","denied");return forbidden(reply);}
  if(Date.now()-windowStart>60000){windowStart=Date.now();attempts=0;}
  if(++attempts>30)return reply.code(429).send({error:{code:"RATE_LIMIT",message:"Retry later"}});
  const p=z.object({organizationId:z.string().uuid(),username:z.string().min(1).max(100),password:z.string().min(1).max(72)}).strict().safeParse(req.body);
  if(!p.success||Buffer.byteLength(p.data.password)>72){await audit(state,"login","denied");return unauthorized(reply);}
  const {organizationId,username,password}=p.data;
  const row=(await state.query("SELECT p.id,p.organization_id,p.kind,p.active,c.password_hash,ARRAY(SELECT r.role FROM handrail.principal_roles r WHERE r.organization_id=p.organization_id AND r.principal_id=p.id AND r.role IN ('admin','operations_approver','viewer','developer')) AS roles FROM handrail.user_credentials c JOIN handrail.principals p ON p.organization_id=c.organization_id AND p.id=c.principal_id WHERE c.organization_id=$1 AND c.username=$2 AND p.kind='human'",[organizationId,username])).rows[0];
  const valid=await bcrypt.compare(password,row?.password_hash??dummyHash);
  if(!valid||!row?.active||!row.roles.length){await audit(state,"login","denied");return unauthorized(reply);}
  const session=secret(),csrfToken=secret();
  const client=await state.connect();
  try{
   await client.query("BEGIN");
   // Rotate the current session if presented; never reuse a caller-chosen session ID.
   const old=sessionCookie(req);if(old)await client.query("UPDATE handrail.human_sessions SET revoked_at=now() WHERE session_digest=$1 AND revoked_at IS NULL",[digest(old)]);
   await client.query("INSERT INTO handrail.human_sessions(session_digest,csrf_digest,organization_id,principal_id,expires_at) VALUES ($1,$2,$3,$4,now()+interval '30 minutes')",[digest(session),digest(csrfToken),row.organization_id,row.id]);
   await audit(client,"login","allowed",row);
   await client.query("COMMIT");
  }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
  reply.header("Set-Cookie","handrail_session="+session+cookieAttrs+"; Max-Age=1800");
  return {principalId:row.id,organizationId:row.organization_id,roles:row.roles,csrfToken};
 });
 app.get("/auth/me",async(req,reply)=>{const a=await humanActor(state,req);if(!a)return unauthorized(reply);return {principalId:a.id,organizationId:a.organization_id,roles:a.roles};});
 app.post("/auth/logout",async(req,reply)=>{
  const a=await humanActor(state,req);if(!a)return unauthorized(reply);
  if(!csrf(req,a)){await audit(state,"logout","denied",a);return forbidden(reply);}
  await state.query("UPDATE handrail.human_sessions SET revoked_at=now() WHERE session_digest=$1 AND revoked_at IS NULL",[a.session_digest]);
  await audit(state,"logout","allowed",a);
  return reply.header("Set-Cookie","handrail_session="+cookieAttrs+"; Max-Age=0").code(204).send();
 });
 for(const [path,role] of [["/v1/actions/:id/approve","operations_approver"],["/v1/actions/:id/reject","operations_approver"],["/admin/stop","admin"],["/admin/resume","admin"]] as const){
  app.post(path,async(req,reply)=>{
   const a=await humanActor(state,req);
   if(!a){await audit(state,path,"denied");return unauthorized(reply);}
   if(!a.roles.includes(role)||!csrf(req,a)){await audit(state,path,"denied",a);return forbidden(reply);}
   // Approval binding and environment mutation have separate qualification gates.
   await audit(state,path,"disabled",a);
   return reply.code(503).send({error:{code:"NOT_QUALIFIED",message:"Authority verified; operation disabled until later safety gate"}});
  });
 }
}
