import { expect,it } from "vitest";
import {buildEventChain,verifyEventChain,createCheckpoint,verifyCheckpoint,computeDigest} from "../src/index";
const event={organizationId:"10000000-0000-4000-8000-000000000001",actionId:"10000000-0000-4000-8000-000000000002",seq:1,eventType:"action.shadow",payload:{before:{tier:"standard"}},createdAt:"2026-12-25T00:00:00Z"};
const chain=buildEventChain([event]);
const signed={...event,eventDigest:chain[0].eventDigest};
it("nested data changes digest",()=>expect(computeDigest(event)).not.toBe(computeDigest({...event,payload:{before:{tier:"critical"}}})));
it("valid event verifies",()=>expect(verifyEventChain([signed]).valid).toBe(true));
it("missing digest fails",()=>expect(verifyEventChain([event]).valid).toBe(false));
it("payload tampering fails",()=>expect(verifyEventChain([{...signed,payload:{before:{tier:"critical"}}}]).valid).toBe(false));
it("sequence gaps fail",()=>expect(verifyEventChain([{...signed,seq:2}]).valid).toBe(false));
it("checkpoint requires the correct key",()=>{
 const cp=createCheckpoint(chain,1,"independent-test-secret","fixture")!;
 expect(verifyCheckpoint(chain,cp,"independent-test-secret").status).toBe("verified");
 expect(verifyCheckpoint(chain,cp,"wrong-key").status).toBe("modified");
});
