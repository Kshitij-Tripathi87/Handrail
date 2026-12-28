import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  canonicalizeJson,
  CreateChangeProposalRequestSchema,
  isCanonicalHandbookErrorBody,
} from "../src/index.js";

describe("@handrail/contracts", () => {
  it("canonicalizes nested objects deterministically regardless of key order", () => {
    const a = { z: 1, nested: { b: 2, a: [3, { y: "x", x: "y" }] }, undef: undefined };
    const b = { nested: { a: [3, { x: "y", y: "x" }], b: 2 }, z: 1 };

    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"nested":{"a":[3,{"x":"y","y":"x"}],"b":2},"z":1}');

    const goldenDigest = createHash("sha256").update(canonicalizeJson(a), "utf8").digest("hex");
    expect(goldenDigest).toBe("472e3c8a5a0b5b2dfda1ddf9a3c21f31f88d2d35e2eaba7be067dce462f787e9");
  });

  it("validates canonical CreateChangeProposalRequestSchema and Handbook error bodies", () => {
    const parsed = CreateChangeProposalRequestSchema.safeParse({
      action_name: "customer.set_support_tier",
      environment: "pilot-shadow",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Contract test",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.mode).toBe("shadow");
    }

    expect(
      isCanonicalHandbookErrorBody({ error: { code: "STATE_CONFLICT", message: "dup", request_id: "req-1" } })
    ).toBe(true);
    expect(isCanonicalHandbookErrorBody({ error: { code: "BOGUS", message: "bad", request_id: "req-1" } })).toBe(
      false
    );
  });
});
