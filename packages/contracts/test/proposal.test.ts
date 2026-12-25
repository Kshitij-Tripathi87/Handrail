import { expect, it } from "vitest";
import { ProposalSchema } from "../src/index";
const proposal={operation:"account.set_support_tier",target:"demo-postgres",resourceId:"acct_demo_101",arguments:{supportTier:"priority"}};
it("defaults to shadow",()=>expect(ProposalSchema.parse(proposal).mode).toBe("shadow"));
it.each([{operation:"raw_sql"},{arguments:{supportTier:"priority",sql:"UPDATE"}},{extra:true},{arguments:{supportTier:"unknown"}},{resourceId:""}])("rejects unsupported input %j",(invalid)=>expect(ProposalSchema.safeParse({...proposal,...invalid}).success).toBe(false));
