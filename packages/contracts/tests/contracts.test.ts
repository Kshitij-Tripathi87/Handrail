import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { canonicalizeJson, isCanonicalErrorJson, ProposalSchema } from "../src/index.js";

describe("@handrail/contracts", () => {
  it("canonicalizes nested objects deterministically regardless of key order", () => {
    const a = { z: 1, nested: { b: 2, a: [3, { y: "x", x: "y" }] }, undef: undefined };
    const b = { nested: { a: [3, { x: "y", y: "x" }], b: 2 }, z: 1 };

    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"nested":{"a":[3,{"x":"y","y":"x"}],"b":2},"z":1}');

    const goldenDigest = createHash("sha256").update(canonicalizeJson(a), "utf8").digest("hex");
    expect(goldenDigest).toBe("472e3c8a5a0b5b2dfda1ddf9a3c21f31f88d2d35e2eaba7be067dce462f787e9");
  });

  it("validates ProposalSchema and canonical error shapes", () => {
    const parsed = ProposalSchema.safeParse({
      operation: "account.set_support_tier",
      target: "demo-postgres",
      resourceId: "acct_demo_101",
      arguments: { supportTier: "priority" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.mode).toBe("shadow");
    }

    expect(isCanonicalErrorJson({ error: { code: "CONFLICT", message: "dup" } })).toBe(true);
    expect(isCanonicalErrorJson({ error: { code: "BOGUS" } })).toBe(false);
  });
});
