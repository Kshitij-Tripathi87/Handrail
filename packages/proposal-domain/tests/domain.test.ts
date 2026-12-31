import { describe, expect, it } from "vitest";
import {
  assertProductionSecretsSafe,
  generateAgentToken,
  generateEdgeToken,
  hashAuditEventV2,
  parseAgentToken,
  parseEdgeToken,
  timingSafeStringEqual,
  toPgIso,
  validateWebhookUrl,
  verifyTokenHash,
} from "../src/index.js";

describe("@handrail/proposal-domain security primitives", () => {
  it("generates, parses, and timing-safe verifies hr_ag_* and hr_edg_* tokens", () => {
    const { token, keyId, tokenHash } = generateAgentToken("kid1");
    expect(token.startsWith("hr_ag_kid1_")).toBe(true);
    expect(parseAgentToken(token)).toEqual({ keyId: "kid1", token });
    expect(verifyTokenHash(token, tokenHash)).toBe(true);
    expect(verifyTokenHash(`${token}x`, tokenHash)).toBe(false);
    expect(parseAgentToken("raw-uuid-should-fail")).toBeNull();

    const edge = generateEdgeToken("ek1");
    expect(edge.token.startsWith("hr_edg_ek1_")).toBe(true);
    expect(parseEdgeToken(edge.token)).toEqual({ keyId: "ek1", token: edge.token });
    expect(verifyTokenHash(edge.token, edge.tokenHash)).toBe(true);
    expect(timingSafeStringEqual("abc", "abc")).toBe(true);
    expect(timingSafeStringEqual("abc", "abcd")).toBe(false);
  });

  it("fails fast in production on missing or default secrets (INV-5)", () => {
    expect(() =>
      assertProductionSecretsSafe({ NODE_ENV: "production", COOKIE_SECRET: "dev-secret-change-in-prod" })
    ).toThrow(/INV-5/);
  });

  it("enforces comprehensive IPv4, IPv6, IPv4-mapped hex, CGNAT, and credential SSRF webhook filtering", () => {
    expect(() => validateWebhookUrl("http://169.254.169.254/latest/meta-data/")).toThrowError(/HTTPS/);
    for (const blocked of [
      "https://169.254.169.254/latest/meta-data/",
      "https://127.0.0.1/hook",
      "https://100.64.0.1/cgnat",
      "https://[::1]/loopback",
      "https://[::ffff:169.254.169.254]/meta",
      "https://[::ffff:a9fe:a9fe]/meta-hex",
      "https://[fe80::1]/link-local",
      "https://[fc00::1]/ula",
      "https://[64:ff9b::10.0.0.1]/nat64",
      "https://localhost./trailing-dot",
      "https://user:pass@hooks.example.com/creds",
    ]) {
      expect(() => validateWebhookUrl(blocked), `expected ${blocked} to be blocked`).toThrow();
    }
    expect(validateWebhookUrl("https://hooks.example.com/handrail").hostname).toBe("hooks.example.com");
  });

  it("preserves exact millisecond precision when normalizing pg Date instances via toPgIso", () => {
    // node-postgres returns JS Date instances for timestamptz columns; String(date) strips milliseconds.
    const pgReturnedDate = new Date("2026-12-28T16:10:00.250Z");
    expect(toPgIso(pgReturnedDate)).toBe("2026-12-28T16:10:00.250Z");
    expect(toPgIso("2026-12-28T16:10:01.500Z")).toBe("2026-12-28T16:10:01.500Z");

    const digestOriginal = hashAuditEventV2({
      tenantId: "11111111-1111-4111-8111-111111111111",
      aggregateId: "22222222-2222-4222-8222-222222222222",
      eventId: "33333333-3333-4333-8333-333333333333",
      sequence: 1,
      eventType: "proposal.created",
      actorId: "agent-pg-1",
      actorRole: "agent",
      payload: { customer_id: "cus_101", support_tier: "priority" },
      previousDigest: null,
      occurredAt: "2026-12-28T16:10:00.250Z",
    });
    const digestAfterPgRoundTrip = hashAuditEventV2({
      tenantId: "11111111-1111-4111-8111-111111111111",
      aggregateId: "22222222-2222-4222-8222-222222222222",
      eventId: "33333333-3333-4333-8333-333333333333",
      sequence: 1,
      eventType: "proposal.created",
      actorId: "agent-pg-1",
      actorRole: "agent",
      payload: { customer_id: "cus_101", support_tier: "priority" },
      previousDigest: null,
      occurredAt: toPgIso(pgReturnedDate),
    });
    expect(digestAfterPgRoundTrip).toBe(digestOriginal);
  });
});
