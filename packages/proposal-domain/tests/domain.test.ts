import { describe, expect, it } from "vitest";
import {
  assertProductionSecretsSafe,
  generateAgentToken,
  parseAgentToken,
  SlidingWindowRateLimiter,
  validateWebhookUrl,
  verifyTokenHash,
} from "../src/index.js";

describe("@handrail/proposal-domain security primitives", () => {
  it("generates, parses, and timing-safe verifies hr_ag_<kid>_<secret> tokens", () => {
    const { token, keyId, tokenHash } = generateAgentToken("kid1");
    expect(token.startsWith("hr_ag_kid1_")).toBe(true);
    expect(parseAgentToken(token)).toEqual({ keyId: "kid1", token });
    expect(verifyTokenHash(token, tokenHash)).toBe(true);
    expect(verifyTokenHash(`${token}x`, tokenHash)).toBe(false);
    expect(parseAgentToken("raw-uuid-should-fail")).toBeNull();
  });

  it("fails fast in production on missing or default secrets (INV-5)", () => {
    expect(() =>
      assertProductionSecretsSafe({ NODE_ENV: "production", COOKIE_SECRET: "dev-secret-change-in-prod" })
    ).toThrow(/INV-5/);
  });

  it("enforces sliding window rate limits and SSRF webhook filtering", () => {
    const limiter = new SlidingWindowRateLimiter(2, 1000);
    limiter.consume("t:a", 100);
    limiter.consume("t:a", 200);
    expect(() => limiter.consume("t:a", 300)).toThrowError(/Rate limit/);

    expect(() => validateWebhookUrl("http://169.254.169.254/latest/meta-data/")).toThrowError(/HTTPS/);
    expect(() => validateWebhookUrl("https://169.254.169.254/latest/meta-data/")).toThrowError(/SSRF/);
    expect(() => validateWebhookUrl("https://127.0.0.1/hook")).toThrowError(/SSRF/);
    expect(validateWebhookUrl("https://hooks.example.com/handrail").hostname).toBe("hooks.example.com");
  });
});
