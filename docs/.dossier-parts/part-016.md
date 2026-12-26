# SOURCE PART 016

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `tests/support/sqlite.ts`

- Blob SHA: `b479deb2f5052f5428219b33cad7cf4dedb8112cbbaf0a750b20fa29d4f9aad8`
- Characters: 405

```typescript
import { createRequire } from "node:module";
import type { SqliteDatabaseLike } from "@handrail/db-adapters";

const require = createRequire(import.meta.url);

export type SqliteDatabase = SqliteDatabaseLike;

export function openSqlite(path: string): SqliteDatabase {
  const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDatabaseLike };
  return new mod.DatabaseSync(path);
}
```


## FILE: `tests/support/temp-db.ts`

- Blob SHA: `545db4c01f4fe8524040e95473e78d4b6aad7222f34a901a84f09d9585bc61a2`
- Characters: 1561

```typescript
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "./sqlite.js";
import { openSqlite } from "./sqlite.js";

const TMP_ROOT = resolve(import.meta.dirname, "../../.tmp/tests");

export interface TempSqliteHandle {
  path: string;
  db: SqliteDatabase;
  openExtraConnection: () => SqliteDatabase;
  cleanup: () => void;
}

export function createTempSqliteDb(suiteName: string, mode: "WAL" | "DELETE" = "WAL"): TempSqliteHandle {
  const dir = resolve(TMP_ROOT, suiteName);
  mkdirSync(dir, { recursive: true });
  const dbPath = resolve(dir, `${randomUUID()}.sqlite`);

  const openConn = () => {
    const conn = openSqlite(dbPath);
    conn.exec(`PRAGMA journal_mode = ${mode};`);
    conn.exec("PRAGMA foreign_keys = ON;");
    conn.exec("PRAGMA busy_timeout = 5000;");
    return conn;
  };

  const primary = openConn();
  const extras: SqliteDatabase[] = [];

  return {
    path: dbPath,
    db: primary,
    openExtraConnection: () => {
      const extra = openConn();
      extras.push(extra);
      return extra;
    },
    cleanup: () => {
      for (const extra of extras) {
        try {
          extra.close();
        } catch {
          // ignore
        }
      }
      try {
        primary.close();
      } catch {
        // ignore
      }
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          rmSync(`${dbPath}${suffix}`, { force: true });
        } catch {
          // ignore
        }
      }
    },
  };
}
```


## FILE: `tests/tsconfig.json`

- Blob SHA: `b8a2f7a397b14bc8c595f18f2f65b9b992b589c6145ee494cfb425e0be235a3a`
- Characters: 235

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["**/*.ts"]
}
```


## FILE: `tools/build_handrail_docx.py`

- Blob SHA: `58b9e25c2e20bfcaff0b7a03171bcc5785c1bad5750b9455b3e2352bfe9a1621`
- Characters: 3827

````python
#!/usr/bin/env python3
"""Build Handrail DOCX documents from their Markdown sources.
Requires Python 3.10+, python-docx, Pillow and Graphviz (dot). Run from any directory.
The PRD contains explicit requirements-catalogue page breaks for review and annotation.
"""
import re, subprocess
from pathlib import Path
from PIL import Image
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

ROOT=Path(__file__).resolve().parent.parent
DOCS=ROOT/"docs"
DIAGRAMS=DOCS/"architecture"
OUTPUT=ROOT/"generated_docs"
OUTPUT.mkdir(exist_ok=True)
for name in ('architecture','deployment','experience'):
 subprocess.run(['dot','-Tpng','-Gdpi=160',str(DIAGRAMS/f'{name}.dot'),'-o',str(OUTPUT/f'{name}.png')],check=True)

def build(src,out):
 d=Document(); sec=d.sections[0]; sec.top_margin=sec.bottom_margin=Inches(.85); sec.left_margin=sec.right_margin=Inches(.85)
 for name in ['Normal','Title','Heading 1','Heading 2','Heading 3']:
  st=d.styles[name]; st.font.name='Times New Roman'; st.font.color.rgb=RGBColor.from_string('17283A')
 d.styles['Normal'].font.size=Pt(11); d.styles['Normal'].paragraph_format.space_after=Pt(5)
 d.styles['Title'].font.size=Pt(19)
 for n,s in [('Heading 1',15),('Heading 2',13),('Heading 3',11.5)]: d.styles[n].font.size=Pt(s)
 sec.footer.paragraphs[0].alignment=WD_ALIGN_PARAGRAPH.CENTER
 sec.footer.paragraphs[0].add_run('Handrail  |  Working draft  |  21 December 2026')
 lines=(DOCS/src).read_text().splitlines(); i=0; diag=0
 def clean(s):
  s=re.sub(r'\[([^\]]+)\]\(([^)]+)\)',r'\1 (\2)',s)
  return s.replace('**','').replace('`','')
 while i<len(lines):
  line=lines[i]
  if line.strip()=='<!-- PAGEBREAK -->': d.add_page_break()
  elif line.startswith('```'):
   kind=line[3:]; i+=1; body=[]
   while i<len(lines) and not lines[i].startswith('```'): body.append(lines[i]); i+=1
   if kind=='mermaid':
    img=OUTPUT/('experience.png' if src=='Handrail_Application_Design.md' else ('architecture.png' if diag==0 else 'deployment.png')); w,h=Image.open(img).size; width=min(5.2,6.1*w/h); d.add_picture(str(img),width=Inches(width)); diag+=1
   else:
    para=d.add_paragraph(); para.paragraph_format.left_indent=Inches(.2)
    run=para.add_run('\n'.join(body)); run.font.name='Consolas'; run.font.size=Pt(8)
  elif line.startswith('|'):
   rows=[]
   while i<len(lines) and lines[i].startswith('|'):
    cells=[clean(x.strip()) for x in lines[i].strip('|').split('|')]
    if not all(re.fullmatch(r'[-: ]+',x or '-') for x in cells): rows.append(cells)
    i+=1
   i-=1
   if rows:
    t=d.add_table(rows=0,cols=max(map(len,rows))); t.style='Light Shading Accent 1'
    for j,row in enumerate(rows):
     cells=t.add_row().cells
     for k,val in enumerate(row):
      cells[k].text=val
      for para in cells[k].paragraphs:
       for run in para.runs: run.font.name='Times New Roman'; run.font.size=Pt(9); run.bold=j==0
     if j==0:
      prop=t.rows[-1]._tr.get_or_add_trPr(); h=OxmlElement('w:tblHeader'); h.set(qn('w:val'),'true'); prop.append(h)
  elif line.startswith('# '): d.add_heading(clean(line[2:]),0)
  elif line.startswith('## '): d.add_heading(clean(line[3:]),1)
  elif line.startswith('### '): d.add_heading(clean(line[4:]),2)
  elif line.strip():
   bullet=line.startswith('- ')
   d.add_paragraph(clean(line[2:] if bullet else line),style='List Bullet' if bullet else None)
  i+=1
 d.save(OUTPUT/out)

for src,out in [('handrail_master_plan.md','Handrail_Master_Plan.docx'),('Handrail_PRD.md','Handrail_PRD.docx'),('Handrail_Technology_Stack.md','Handrail_Technology_Stack.docx'),('Handrail_Application_Design.md','Handrail_Application_Design.docx')]:
 build(src,out); print(out)
````


## FILE: `tools/day2-integration.mjs`

- Blob SHA: `b16a0dd0024c6e79bc3285dd336bca7cbd80b219f52e4782ed159fade372c357`
- Characters: 108

```javascript
// Compatibility entry. Day 3 extends and reruns the complete Day 2 suite.
import "./day3-integration.mjs";
```


## FILE: `tools/day3-integration.mjs`

- Blob SHA: `02b30c13146bbb18915492a7c19d1873e9d50890aa4ae312a786cf7e150bd8ac`
- Characters: 20270

```javascript
// Real disposable PostgreSQL integration. Admin URLs for fixture setup/oracle ONLY.
// WARNING: requires fresh, empty isolated databases; never point at customer systems.
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
const require=createRequire(new URL("../apps/api/package.json",import.meta.url));
const {Pool}=require("pg");
const env=process.env;
if(env.HANDRAIL_DISPOSABLE_TEST!=="yes")throw new Error("Set HANDRAIL_DISPOSABLE_TEST=yes only for empty disposable databases");
for(const name of ["STATE_ADMIN_URL","TARGET_ADMIN_URL","DATABASE_URL","TARGET_DATABASE_URL","WORKER_DATABASE_URL","WORKER_TARGET_DATABASE_URL"])if(!env[name])throw new Error("Missing "+name);
const state=new Pool({connectionString:env.STATE_ADMIN_URL}),target=new Pool({connectionString:env.TARGET_ADMIN_URL});
const reader=new Pool({connectionString:env.TARGET_DATABASE_URL});
const apiDb=new Pool({connectionString:env.DATABASE_URL}),workerDb=new Pool({connectionString:env.WORKER_DATABASE_URL}),workerTarget=new Pool({connectionString:env.WORKER_TARGET_DATABASE_URL});
let api, worker, checks=0;
const check=(label,fn)=>Promise.resolve().then(fn).then(()=>{checks++;console.log("PASS",label);});
const snapshot=async()=>({rows:(await target.query("SELECT * FROM handrail.account ORDER BY account_id")).rows,ledger:(await target.query("SELECT * FROM handrail.operation_ledger")).rows});
const base="http://127.0.0.1:"+(env.PORT??13000);
const token="handrail-day2-local-demo-token";
const proposal={operation:"account.set_support_tier",target:"demo-postgres",resourceId:"acct_demo_101",arguments:{supportTier:"priority"},mode:"shadow"};
const request=async(key,p=proposal,t=token)=>{const r=await fetch(base+"/v1/actions",{method:"POST",headers:{"content-type":"application/json","idempotency-key":key,authorization:"Bearer "+t},body:JSON.stringify({proposal:p})});return {status:r.status,body:await r.json()};};
try {
 for(const [pool,files] of [[state,["db/migrations/001_init.sql","db/migrations/002_demo_shadow.sql","db/migrations/003_identity_authorization.sql"]],[target,["db/target/001_target.sql","db/target/002_shadow_grants.sql","db/target/003_service_roles.sql"]]]) {
  const exists=await pool.query("SELECT to_regnamespace('handrail') AS schema");
  assert.equal(exists.rows[0].schema,null,"Database must be fresh");
  for(const file of files)await pool.query(await readFile(new URL("../"+file,import.meta.url),"utf8"));
 }
 console.log("PostgreSQL", (await target.query("SHOW server_version")).rows[0].server_version);
 const baseline=await snapshot();assert.equal(baseline.rows.length,3);
 api=spawn(process.execPath,["apps/api/dist/index.js"],{env:{...env,PORT:env.PORT??"13000"},stdio:"inherit"});
 worker=spawn(process.execPath,["apps/worker/dist/index.js"],{env:{...env,DATABASE_URL:env.WORKER_DATABASE_URL,TARGET_DATABASE_URL:env.WORKER_TARGET_DATABASE_URL},stdio:"inherit"});
 await check("health/migrations",async()=>{for(let i=0;i<60;i++){try{const r=await fetch(base+"/health");if(r.ok){const b=await r.json();assert.equal(b.status,"ok");return;}}catch{}await new Promise(r=>setTimeout(r,250));}throw new Error("API not healthy");});
 let action;
 await check("valid shadow requires approval but records no dispatch",async()=>{const r=await request("valid");assert.equal(r.status,202);assert.equal(r.body.state,"SHADOW_RECORDED");assert.equal(r.body.policyResult.decision,"REQUIRE_APPROVAL");action=r.body.actionId;});
 await check("out-of-allowlist denied",async()=>{const r=await request("denied",{...proposal,resourceId:"acct_demo_103"});assert.equal(r.status,422);assert.equal(r.body.state,"DENIED");});
 await check("invalid schema rejected",async()=>assert.equal((await request("invalid",{...proposal,sql:"UPDATE"})).status,400));
 await check("live disabled",async()=>assert.equal((await request("live",{...proposal,mode:"live"})).status,403));
 await check("bad token rejected",async()=>assert.equal((await request("auth",proposal,"invalid")).status,401));
 await check("identical retries return same action",async()=>{const r=await request("valid");assert.equal(r.status,202);assert.equal(r.body.actionId,action);});
 await check("different request conflicts",async()=>assert.equal((await request("valid",{...proposal,reason:"changed"})).status,409));
 await check("concurrent duplicate keys create one action",async()=>{const r=await Promise.all(Array.from({length:5},()=>request("concurrent")));assert.ok(r.every(x=>x.status===202&&x.body.actionId===r[0].body.actionId));});
 await check("agent can get durable action and event",async()=>{const r=await fetch(base+"/v1/actions/"+action,{headers:{authorization:"Bearer "+token}});assert.equal(r.status,200);const b=await r.json();assert.equal(b.state,"SHADOW_RECORDED");assert.equal(b.events.length,1);});
 // PR #5: preserve the retired predicate-membership regression's safety intent.
 // V2 binds a single named resource; this is shadow scope isolation, not live execution.
 await check("new same-tier row cannot expand a recorded named action",async()=>{
  const extraId="acct_phantom_pr5";
  await target.query("INSERT INTO handrail.account(account_id,account_name,support_tier,version) VALUES ($1,$2,'standard',1)",[extraId,"Synthetic phantom account"]);
  try{
   const afterInsertion=await snapshot();
   const replay=await request("valid");
   assert.equal(replay.status,202);assert.equal(replay.body.actionId,action);
   assert.equal((await request("valid",{...proposal,resourceId:extraId})).status,409);
   const unlisted=await request("phantom-unlisted",{...proposal,resourceId:extraId});
   assert.equal(unlisted.status,422);assert.equal(unlisted.body.state,"DENIED");
   const bound=await state.query("SELECT resource_id,request_body FROM handrail.actions WHERE id=$1",[action]);
   assert.equal(bound.rows.length,1);
   assert.equal(bound.rows[0].resource_id,proposal.resourceId);
   assert.equal(bound.rows[0].request_body.resourceId,proposal.resourceId);
   assert.deepEqual(await snapshot(),afterInsertion);
   assert.equal((await state.query("SELECT count(*)::int AS n FROM handrail.outbox")).rows[0].n,0);
  }finally{await target.query("DELETE FROM handrail.account WHERE account_id=$1",[extraId]);}
 });
 await check("scripted SDK demo against actual API",async()=>{
  const demo=spawn("pnpm",["--filter","@handrail/demo-agent","start"],{env:{...env,HANDRAIL_BASE_URL:base,HANDRAIL_TOKEN:token},stdio:"inherit"});
  await new Promise((resolve,reject)=>{demo.once("error",reject);demo.once("exit",code=>code===0?resolve():reject(new Error("SDK demo exited "+code)));});
 });
 console.log("DAY2 BASELINE + DAY3 IDENTITY CHECKS");
 const org="10000000-0000-4000-8000-000000000001",agentId="10000000-0000-4000-8000-000000000002",targetId="10000000-0000-4000-8000-000000000003";
 const otherOrg="20000000-0000-4000-8000-000000000001",otherAgent="20000000-0000-4000-8000-000000000002",peer="10000000-0000-4000-8000-000000000099";
 const tokenHash=t=>createHash("sha256").update(t).digest("hex");
 const secondToken="handrail-local-peer-agent-token",thirdToken="handrail-other-org-agent-token",unscoped="handrail-local-unscoped-token";
 await state.query("INSERT INTO handrail.organizations(id,name) VALUES ($1,'Isolation test tenant')",[otherOrg]);
 for(const [o,id,t] of [[org,peer,secondToken],[otherOrg,otherAgent,thirdToken]]){
  await state.query("INSERT INTO handrail.principals(organization_id,id,kind,name) VALUES ($1,$2,'agent','Test peer')",[o,id]);
  await state.query("INSERT INTO handrail.principal_roles(organization_id,principal_id,role) VALUES ($1,$2,'agent')",[o,id]);
  await state.query("INSERT INTO handrail.agent_tokens(organization_id,principal_id,token_digest) VALUES ($1,$2,$3)",[o,id,tokenHash(t)]);
 }
 await state.query("INSERT INTO handrail.agent_tokens(organization_id,principal_id,token_digest) VALUES ($1,$2,$3)",[org,peer,tokenHash(unscoped)]);
 await state.query("INSERT INTO handrail.agent_scopes VALUES ($1,$2,$3,'demo','account.set_support_tier')",[tokenHash(secondToken),org,targetId]);
 const get=async(t,id=action)=>fetch(base+"/v1/actions/"+id,{headers:{authorization:"Bearer "+t}});
 const origin=env.HANDRAIL_CONSOLE_ORIGIN??"http://127.0.0.1:5173";
 const login=async(role,password="handrail-local-"+role+"-demo",organizationId=org,site=origin)=>{
  const r=await fetch(base+"/auth/login",{method:"POST",headers:{"content-type":"application/json",Origin:site},body:JSON.stringify({organizationId,username:role,password})});
  const body=await r.json();return {status:r.status,body,cookie:r.headers.get("set-cookie")?.split(";")[0],rawCookie:r.headers.get("set-cookie")};
 };
 const hreq=(path,session,method="GET",csrf=true,site=origin)=>fetch(base+path,{method,headers:{Cookie:session.cookie,Origin:site,...(csrf?{"X-CSRF-Token":session.body.csrfToken}:{})}});
 await check("missing bearer denied and caller-supplied identity rejected",async()=>{
  assert.equal((await fetch(base+"/v1/actions/"+action)).status,401);
  assert.equal((await request("forged",{...proposal,organizationId:otherOrg,agentId:peer})).status,400);
 });
 await check("peer cannot read another agent action or collide with its key",async()=>{assert.equal((await get(secondToken)).status,404);assert.equal((await request("valid",proposal,secondToken)).status,409);assert.equal((await request("peer",proposal,secondToken)).status,202);});
 await check("cross-tenant read and proposal denied",async()=>{assert.equal((await get(thirdToken)).status,404);assert.equal((await request("cross",proposal,thirdToken)).status,403);});
 await check("unscoped machine credential denied even with valid principal",async()=>assert.equal((await request("unscoped",proposal,unscoped)).status,403));
 await check("scope removal blocks new proposal and existing read",async()=>{
  await state.query("DELETE FROM handrail.agent_scopes WHERE token_digest=$1",[tokenHash(token)]);
  assert.equal((await request("scope-removed")).status,403);assert.equal((await get(token)).status,404);
  await state.query("INSERT INTO handrail.agent_scopes VALUES ($1,$2,$3,'demo','account.set_support_tier')",[tokenHash(token),org,targetId]);
 });
 await check("token revocation blocks proposal and read",async()=>{
  await state.query("UPDATE handrail.agent_tokens SET active=false WHERE token_digest=$1",[tokenHash(token)]);
  assert.equal((await request("revoked")).status,401);assert.equal((await get(token)).status,401);
  await state.query("UPDATE handrail.agent_tokens SET active=true WHERE token_digest=$1",[tokenHash(token)]);
 });
 await check("expired token and removed agent role denied",async()=>{
  await state.query("UPDATE handrail.agent_tokens SET expires_at=now()-interval '1 second' WHERE token_digest=$1",[tokenHash(token)]);
  assert.equal((await request("expired")).status,401);
  await state.query("UPDATE handrail.agent_tokens SET expires_at=now()+interval '1 day' WHERE token_digest=$1",[tokenHash(token)]);
  await state.query("DELETE FROM handrail.principal_roles WHERE organization_id=$1 AND principal_id=$2 AND role='agent'",[org,agentId]);
  assert.equal((await get(token)).status,401);
  await state.query("INSERT INTO handrail.principal_roles(organization_id,principal_id,role) VALUES ($1,$2,'agent')",[org,agentId]);
 });
 await check("inactive agent principal denied",async()=>{
  await state.query("UPDATE handrail.principals SET active=false WHERE organization_id=$1 AND id=$2",[org,agentId]);assert.equal((await get(token)).status,401);
  await state.query("UPDATE handrail.principals SET active=true WHERE organization_id=$1 AND id=$2",[org,agentId]);
 });
 let admin,approver,viewer,developer;
 await check("human login verifies password, organization and trusted origin",async()=>{
  assert.equal((await login("admin","wrong")).status,401);assert.equal((await login("admin",undefined,otherOrg)).status,401);
  assert.equal((await login("admin",undefined,org,"https://untrusted.invalid")).status,403);
  admin=await login("admin");approver=await login("approver");viewer=await login("viewer");developer=await login("developer");
  for(const sess of [admin,approver,viewer,developer]){assert.equal(sess.status,200);assert.match(sess.rawCookie,/HttpOnly/);assert.match(sess.rawCookie,/SameSite=Strict/);assert.equal(sess.body.organizationId,org);}
  assert.deepEqual(admin.body.roles,["admin"]);assert.deepEqual(approver.body.roles,["operations_approver"]);
 });
 await check("authenticated console reads scoped action; session cannot propose",async()=>{
  assert.equal((await hreq("/auth/me",viewer)).status,200);assert.equal((await hreq("/v1/actions/"+action,viewer)).status,200);
  const r=await fetch(base+"/v1/actions",{method:"POST",headers:{"content-type":"application/json","idempotency-key":"human",Cookie:admin.cookie},body:JSON.stringify({proposal})});assert.equal(r.status,401);
  assert.equal((await fetch(base+"/auth/me",{headers:{authorization:"Bearer "+token}})).status,401);
 });
 await check("cross-tenant human is authenticated but cannot see another tenant",async()=>{
  const human="20000000-0000-4000-8000-000000000013";
  await state.query("INSERT INTO handrail.principals(organization_id,id,kind,name) VALUES ($1,$2,'human','Second tenant viewer')",[otherOrg,human]);
  await state.query("INSERT INTO handrail.principal_roles(organization_id,principal_id,role) VALUES ($1,$2,'viewer')",[otherOrg,human]);
  await state.query("INSERT INTO handrail.user_credentials(organization_id,principal_id,username,password_hash) SELECT $1,$2,'viewer',password_hash FROM handrail.user_credentials WHERE organization_id=$3 AND username='viewer'",[otherOrg,human,org]);
  const cross=await login("viewer",undefined,otherOrg);assert.equal(cross.status,200);assert.equal((await hreq("/v1/actions/"+action,cross)).status,404);
 });
 await check("agent and wrong-role humans cannot approve; qualified role still gated",async()=>{
  const path="/v1/actions/"+action+"/approve";
  assert.equal((await fetch(base+path,{method:"POST",headers:{authorization:"Bearer "+token}})).status,401);
  for(const sess of [admin,viewer,developer])assert.equal((await hreq(path,sess,"POST")).status,403);
  assert.equal((await hreq(path,approver,"POST")).status,503);
  assert.equal((await hreq("/admin/resume",approver,"POST")).status,403);
  assert.equal((await hreq("/admin/resume",admin,"POST")).status,503);
 });
 await check("CSRF missing and wrong origin rejected",async()=>{
  assert.equal((await hreq("/admin/stop",admin,"POST",false)).status,403);
  assert.equal((await hreq("/admin/stop",admin,"POST",true,"https://untrusted.invalid")).status,403);
 });
 await check("human role revocation and disabled principal instantly block session",async()=>{
  await state.query("DELETE FROM handrail.principal_roles WHERE organization_id=$1 AND principal_id=$2 AND role='operations_approver'",[org,approver.body.principalId]);
  assert.equal((await hreq("/auth/me",approver)).status,401);
  await state.query("UPDATE handrail.principals SET active=false WHERE organization_id=$1 AND id=$2",[org,viewer.body.principalId]);
  assert.equal((await hreq("/v1/actions/"+action,viewer)).status,401);
 });
 await check("human logout revokes opaque session and expiry blocks replay",async()=>{
  assert.equal((await hreq("/auth/logout",admin,"POST",false)).status,403);
  assert.equal((await hreq("/auth/logout",admin,"POST")).status,204);assert.equal((await hreq("/auth/me",admin)).status,401);
  await state.query("UPDATE handrail.human_sessions SET expires_at=now()-interval '1 second' WHERE principal_id=$1",[developer.body.principalId]);
  assert.equal((await hreq("/auth/me",developer)).status,401);
  assert.equal((await state.query("SELECT count(*)::int n FROM handrail.human_sessions WHERE session_digest=$1",[admin.cookie.split("=")[1]])).rows[0].n,0);
 });
 await check("row-level isolation denies unbound API queries and protected updates",async()=>{
  assert.equal((await apiDb.query("SELECT count(*)::int n FROM handrail.actions")).rows[0].n,0);
  await assert.rejects(apiDb.query("UPDATE handrail.actions SET state='READY'"),e=>e.code==="42501");
  await assert.rejects(apiDb.query("INSERT INTO handrail.outbox(organization_id,action_id,payload) VALUES ($1,$2,'{}')",[org,action]),e=>e.code==="42501");
 });
 await check("distinct worker and target DB roles cannot inspect credentials or modify data",async()=>{
  assert.equal((await workerDb.query("SELECT current_user AS name")).rows[0].name,"handrail_worker");
  assert.equal((await workerTarget.query("SELECT current_user AS name")).rows[0].name,"handrail_target_worker");
  await assert.rejects(workerDb.query("SELECT * FROM handrail.agent_tokens"),e=>e.code==="42501");
  await assert.rejects(workerTarget.query("SELECT * FROM handrail.account"),e=>e.code==="42501");
  await assert.rejects(workerTarget.query("UPDATE handrail.account SET support_tier='critical'"),e=>e.code==="42501");
  await assert.rejects(workerTarget.query("SELECT * FROM handrail.set_support_tier($1,$2,$3,$4,$5,$6)",["10000000-0000-4000-8000-000000000005","digest","acct_demo_101",1,"priority","agent"]),e=>e.code==="42501");
  assert.equal(worker.exitCode,null);
 });
 await check("agent token is not a database credential (password enforced)",async()=>{
  const url=new URL(env.TARGET_DATABASE_URL);url.password=token;
  const unauthorized=new Pool({connectionString:url.toString(),connectionTimeoutMillis:2000});
  try{await assert.rejects(unauthorized.query("UPDATE handrail.account SET support_tier='critical'"),e=>e.code==="28P01");}finally{await unauthorized.end();}
 });
 await check("API and worker reject substituted database roles at startup",async()=>{
  async function rejectsStartup(script,override){
   const child=spawn(process.execPath,[script],{env:{...env,...override,PORT:"13001"},stdio:"ignore"});
   try{const code=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error("Process accepted wrong database role")),5000);child.once("exit",c=>{clearTimeout(timeout);resolve(c);});child.once("error",e=>{clearTimeout(timeout);reject(e);});});assert.notEqual(code,0);}finally{child.kill();}
  }
  await rejectsStartup("apps/api/dist/index.js",{DATABASE_URL:env.STATE_ADMIN_URL});
  await rejectsStartup("apps/worker/dist/index.js",{DATABASE_URL:env.DATABASE_URL,TARGET_DATABASE_URL:env.TARGET_DATABASE_URL});
 });
 await check("authorization denial audit is persisted without raw credentials",async()=>{
  const events=(await state.query("SELECT * FROM handrail.auth_events")).rows;
  assert.ok(events.some(e=>e.outcome==="denied"));assert.ok(events.some(e=>e.outcome==="disabled"));
  assert.ok(!JSON.stringify(events).includes(token));assert.ok(!JSON.stringify(events).includes(admin.cookie.split("=")[1]));
  await assert.rejects(apiDb.query("DELETE FROM handrail.auth_events"),e=>e.code==="42501");
 });
 await check("active stop denies",async()=>{await state.query("UPDATE handrail.environment_status SET stop_active=true");const r=await request("stop");assert.equal(r.body.state,"DENIED");await state.query("UPDATE handrail.environment_status SET stop_active=false");});
 await check("unknown policy fails closed",async()=>{await state.query("UPDATE handrail.policy_versions SET digest='tampered'");const r=await request("unknown");assert.equal(r.status,422);assert.equal(r.body.policyResult.decision,"UNKNOWN");});
 await check("direct UPDATE and reviewed function unavailable to target reader",async()=>{await assert.rejects(reader.query("UPDATE handrail.account SET support_tier='critical'"),e=>e.code==="42501");await assert.rejects(reader.query("SELECT * FROM handrail.set_support_tier($1,$2,$3,$4,$5,$6)",["10000000-0000-4000-8000-000000000005","digest","acct_demo_101",1,"priority","agent"]),e=>e.code==="42501");});
 await check("no target mutation, no ledger, no outbox",async()=>{assert.deepEqual(await snapshot(),baseline);assert.equal((await state.query("SELECT count(*)::int AS n FROM handrail.outbox")).rows[0].n,0);});
 console.log("DAY3 REAL POSTGRES CHECKS PASSED:",checks);
}finally {api?.kill();worker?.kill();await Promise.all([state.end(),target.end(),reader.end(),apiDb.end(),workerDb.end(),workerTarget.end()]);}
```


## FILE: `tsconfig.json`

- Blob SHA: `9c94032e212f08811d9945324d5961b8b4ffb74a734cc82c956154fab2ee2857`
- Characters: 574

```json
// Root TypeScript project configuration
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022"],
    "strict": true,
    "noImplicitAny": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "declaration": true,
    "sourceMap": true,
    "outDir": "dist",
    "resolveJsonModule": true,
    "types": ["node"]
  }
}
```
