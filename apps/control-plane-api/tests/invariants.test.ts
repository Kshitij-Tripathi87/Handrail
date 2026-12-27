import { describe, expect, it } from "vitest";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateControlPlaneStartupConfig } from "../src/index.js";

describe("@handrail/control-plane-api architectural invariants (INV-3 & INV-5)", () => {
  it("never imports target DB drivers, db-adapters, or references TARGET_DATABASE_URL", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@handrail/db-adapters"]).toBeUndefined();
    expect(pkg.dependencies["mysql2"]).toBeUndefined();

    for (const file of ["../src/app.ts", "../src/index.ts", "../src/oidc.ts"]) {
      const content = readFileSync(resolve(import.meta.dirname, file), "utf8");
      expect(content).not.toContain("TARGET_DATABASE_URL");
      expect(content).not.toContain("mysql2");
      expect(content).not.toContain("@handrail/db-adapters");
    }
  });

  it("PILOT-SHADOW-006: fails fast on missing DATABASE_URL, SQLite fallback, or dev defaults in production", () => {
    const pair = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const dbPass = randomBytes(12).toString("hex");
    const validProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      DATABASE_URL: `postgresql://handrail_cp_prod:${dbPass}@pg.internal:5432/handrail_cp`,
      COOKIE_SECRET: randomBytes(24).toString("hex"),
      CSRF_SECRET: randomBytes(24).toString("hex"),
      HANDRAIL_SIGNING_KID: "pilot-k1",
      HANDRAIL_SIGNING_PRIVATE_KEY: pair.privateKey,
      HANDRAIL_SIGNING_PUBLIC_KEY: pair.publicKey,
      HANDRAIL_TENANT_ID: "00000000-0000-4000-8000-000000000001",
      HANDRAIL_ENVIRONMENT_ID: "00000000-0000-4000-8000-000000000002",
      HANDRAIL_EDGE_ID: "00000000-0000-4000-8000-000000000003",
      HANDRAIL_EDGE_TOKEN: `hr_edge_prod_${randomBytes(16).toString("hex")}`,
      HANDRAIL_OIDC_ISSUER: "https://idp.partner.example",
      HANDRAIL_OIDC_CLIENT_ID: "handrail-pilot",
      HANDRAIL_OIDC_REDIRECT_URI: "https://handrail.partner.example/auth/oidc/callback",
      HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS: "handrail-pilot-observers",
    };

    const cfg = validateControlPlaneStartupConfig(validProdEnv);
    expect(cfg.isProd).toBe(true);
    expect(cfg.defaultPlanCode).toBe("shadow_pilot_v1");
    expect(cfg.oidc?.issuer).toBe("https://idp.partner.example");
    expect(cfg.oidc?.allowProductionApprovals).toBe(false);
    expect(cfg.oidc?.allowOrganizationAdministration).toBe(false);

    // Hosted organization mode uses database membership rather than a fixed observer group.
    const hostedCfg = validateControlPlaneStartupConfig({
      ...validProdEnv,
      HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN: "true",
      HANDRAIL_DEFAULT_PLAN_CODE: "hosted_team_v1",
      HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS: " ",
    });
    expect(hostedCfg.oidc?.allowOrganizationAdministration).toBe(true);
    expect(hostedCfg.defaultPlanCode).toBe("hosted_team_v1");
    expect(hostedCfg.oidc?.allowProductionApprovals).toBe(false);

    expect(() =>
      validateControlPlaneStartupConfig({ ...validProdEnv, HANDRAIL_DEFAULT_PLAN_CODE: "unknown_plan" })
    ).toThrow(/HANDRAIL_DEFAULT_PLAN_CODE/);

    // Production observer access must never be available without an explicit IdP group allowlist
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS: " , ",
      })
    ).toThrow(/ALLOWED_AUDITOR_GROUPS/);

    // Missing DATABASE_URL must abort
    expect(() =>
      validateControlPlaneStartupConfig({ ...validProdEnv, DATABASE_URL: undefined })
    ).toThrow(/DATABASE_URL/);

    // SQLite forbidden in production
    expect(() =>
      validateControlPlaneStartupConfig({ ...validProdEnv, HANDRAIL_CP_SQLITE_PATH: "/tmp/cp.sqlite" })
    ).toThrow(/HANDRAIL_CP_SQLITE_PATH/);

    // Dev fallback DB URL forbidden in production
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        DATABASE_URL: "postgres://handrail:handrail@localhost:5432/handrail",
      })
    ).toThrow(/INV-5/);

    // Compose dev cookie secret forbidden in production
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        COOKIE_SECRET: "local-dev-cookie-secret-do-not-use-in-prod",
      })
    ).toThrow(/INV-5/);
  });
});
