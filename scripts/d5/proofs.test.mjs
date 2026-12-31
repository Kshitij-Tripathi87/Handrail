import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { control, denied, matches, pollEvents, selectorsMatch, substitution, trailReader } from "./proofs.mjs";

const rejection = {status:403, bytes:Buffer.from("<Error><Code>AccessDenied</Code></Error>")};
const until = new Date(Date.now()+86400000).toISOString();
function fixture(block = false) {
  const versions = new Map([["original",{id:"original",bytes:Buffer.from("original"),mode:"COMPLIANCE",until}]]);
  return async (_bucket,_key,method,id,body,date) => {
    if(method==="PUT") {
      id = String(versions.size);
      versions.set(id,{id,bytes:Buffer.from(body),mode:date && "COMPLIANCE",until:date});
      return {id};
    }
    const v = id ? versions.get(id) : [...versions.values()].at(-1);
    if(method==="GET") return v;
    if(v.mode || block) return rejection;
    versions.delete(id);
    return {status:204,id};
  };
}
test("paired deletes distinguish an unconditional policy deny",async()=>{
  await control(fixture(),"control");
  await assert.rejects(control(fixture(true),"control"),/not permitted/);
  assert.throws(()=>denied({...rejection,bytes:Buffer.from("<Code>SignatureDoesNotMatch</Code>")}));
  assert.throws(()=>denied({...rejection,status:204}));
});
test("pinned digest and retention survive newer version, substituted record fails specifically",async()=>{
  const rec={versionId:"original",retainUntilDate:until,sha256Checksum:createHash("sha256").update("original").digest("hex")};
  const archive={verifyExistingRecord:async r=>({ok:r.versionId==="original",reason:"checksum mismatch"})};
  await substitution(fixture(),rec,archive);
  await assert.rejects(substitution(fixture(),{...rec,sha256Checksum:"bad"},archive),/pinned/);
  await assert.rejects(substitution(fixture(),{...rec,retainUntilDate:"invalid"},archive),/pinned/);
  await assert.rejects(substitution(fixture(),rec,{verifyExistingRecord:async()=>({ok:true})}),/not rejected/);
});
const ctx={region:"ap-south-1",account:"123456789012",bucket:"archive",key:"checkpoints/x",principal:"role",trail:"trail",start:Date.now()};
const expected=["PutObject","GetObject","DeleteObject"].map((name,i)=>({name,requestId:String(i),version:i?"v1":"v2",error:i===2?"AccessDenied":undefined}));
const events=expected.map(e=>({eventName:e.name,requestID:e.requestId,eventID:"event"+e.requestId,
  eventSource:"s3.amazonaws.com",eventCategory:"Data",awsRegion:ctx.region,recipientAccountId:ctx.account,
  userIdentity:{arn:ctx.principal},requestParameters:{bucketName:ctx.bucket,key:ctx.key,versionId:e.version},errorCode:e.error}));
const selectors=[{FieldSelectors:[{Field:"eventCategory",Equals:["Data"]},{Field:"resources.type",Equals:["AWS::S3::Object"]},
  {Field:"resources.ARN",StartsWith:["arn:aws:s3:::archive/"]}]}];
test("only matching delivered events count",async()=>{
  assert.equal(selectorsMatch(selectors,"other"),false);
  for(const change of [{requestID:"wrong"},{eventCategory:"Management"},{userIdentity:{arn:"other"}},
    {requestParameters:{...events[1].requestParameters,versionId:"v2"}},{errorCode:"AccessDenied"}])
    assert.equal(matches({...events[1],...change},expected[1],ctx),false);
  await assert.rejects(pollEvents(ctx,expected,()=>[],null,1),/incomplete/);
});
test("reads gzip delivery from the configured trail and correlates all three requests",async()=>{
  const cli=(_service,op)=>({
    "get-caller-identity":{Arn:ctx.principal,Account:ctx.account},
    "get-trail":{Trail:{TrailARN:ctx.trail,S3BucketName:"audit",LogFileValidationEnabled:true}},
    "get-trail-status":{IsLogging:true},
    "get-event-selectors":{AdvancedEventSelectors:selectors},
    "list-objects-v2":{Contents:[{Key:"test.json.gz",Size:100,LastModified:new Date().toISOString()}]},
  })[op];
  const read=trailReader(ctx,{},cli);
  const found=await pollEvents(ctx,expected,read,async bucket=>{
    assert.equal(bucket,"audit");
    return {bytes:gzipSync(JSON.stringify({Records:events}))};
  },1000);
  assert.equal(found.length,3);
  assert.throws(()=>trailReader({...ctx,principal:"other"},{},cli),/principal/);
});
