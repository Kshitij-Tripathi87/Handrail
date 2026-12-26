import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateEdgeRuntimeConfig } from "../src/index.js";

describe("@handrail/edge-gateway production entrypoint", () => {
  it("never imports or bundles TestFaultInjector into production runtime", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../src/index.ts"), "utf8");
    const dist = readFileSync(resolve(import.meta.dirname, "../dist/index.js"), "utf8");

    for (const content of [src, dist]) {
      expect(content).not.toMatch(/from\s+["'].*failpoints/);
      expect(content).not.toContain("TestFaultInjector");
      expect(content).not.toContain("injectOnce");
      expect(content).not.toContain("injectAlways");
    }
  });

  it("PILOT-SHADOW-006: enforces HTTPS, secret hygiene, and allows shadow-only startup without preimage key", () => {
    const baseProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      HANDRAIL_EDGE_SHADOW_ONLY: "true",
      HANDRAIL_CONTROL_PLANE_URL: "https://cp.partner.example",
      HANDRAIL_EDGE_TOKEN: `hr_edge_prod_${randomBytes(16).toString("hex")}`,
      HANDRAIL_EDGE_ID: "00000000-0000-4000-8000-000000000003",
      HANDRAIL_TENANT_ID: "00000000-0000-4000-8000-000000000001",
      HANDRAIL_ENVIRONMENT_ID: "00000000-0000-4000-8000-000000000002",
      HANDRAIL_ENVIRONMENT_NAME: "pilot-shadow",
      HANDRAIL_DB_ENGINE: "postgres",
      HANDRAIL_DB_URL: "postgresql://handrail_shadow_reader:secret@pg.internal:5432/crm",
      HANDRAIL_DB_CA_FILE: "/run/secrets/partner_pg_ca.pem",
    };

    const valid = validateEdgeRuntimeConfig(baseProdEnv);
    expect(valid.shadowOnly).toBe(true);
    expect(valid.controlPlaneUrl).toBe("https://cp.partner.example");

    // HTTP Control Plane forbidden in production
    expect(() =>
      validateEdgeRuntimeConfig({ ...baseProdEnv, HANDRAIL_CONTROL_PLANE_URL: "http://cp.partner.example" })
    ).toThrow(/HTTPS/);

    // local-dev mode forbidden in production
    expect(() =>
      validateEdgeRuntimeConfig({ ...baseProdEnv, HANDRAIL_DEPLOYMENT_MODE: "local-dev" })
    ).toThrow(/local-dev/);

    // A missing target CA must fail before a production connection is attempted.
    expect(() =>
      validateEdgeRuntimeConfig({ ...baseProdEnv, HANDRAIL_DB_CA_FILE: undefined })
    ).toThrow(/HANDRAIL_DB_CA_FILE/);

    // Production pilot Edge cannot switch to a different target engine.
    expect(() =>
      validateEdgeRuntimeConfig({ ...baseProdEnv, HANDRAIL_DB_ENGINE: "mysql" })
    ).toThrow(/PostgreSQL only/);

    // Placeholder edge token forbidden in production
    expect(() =>
      validateEdgeRuntimeConfig({ ...baseProdEnv, HANDRAIL_EDGE_TOKEN: "edge-local-dev-token" })
    ).toThrow(/placeholder|development/i);

    // Non-shadow edge requires preimage key and rejects demo key
    expect(() =>
      validateEdgeRuntimeConfig({ ...baseProdEnv, HANDRAIL_EDGE_SHADOW_ONLY: "false" })
    ).toThrow(/HANDRAIL_EDGE_SHADOW_ONLY/);

    const demoDefaultKey = Buffer.from([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]).toString("hex").repeat(4);
    expect(() =>
      validateEdgeRuntimeConfig({
        ...baseProdEnv,
        HANDRAIL_EDGE_SHADOW_ONLY: "true",
        HANDRAIL_PREIMAGE_KEY_HEX: demoDefaultKey,
      })
    ).toThrow(/demo default key/i);
  });
});
