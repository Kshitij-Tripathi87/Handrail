import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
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
    const cookieSecret = randomBytes(24).toString("hex");
    const csrfSecret = randomBytes(24).toString("hex");
    const notifKeyHex = randomBytes(32).toString("hex");
    const prevNotifKeyHex = randomBytes(32).toString("hex");
    const validProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: "production",
      DATABASE_URL: `postgresql://handrail_cp_prod:${dbPass}@pg.internal:5432/handrail_cp`,
      COOKIE_SECRET: cookieSecret,
      CSRF_SECRET: csrfSecret,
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
      HANDRAIL_NOTIFICATION_KEY_ID: "notif-k2",
      HANDRAIL_NOTIFICATION_KEY_HEX: notifKeyHex,
      HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON: JSON.stringify({ "notif-k1": prevNotifKeyHex }),
      HANDRAIL_NOTIFICATION_PROVIDER: "https_email_relay",
      HANDRAIL_EMAIL_RELAY_URL: "https://mail-relay.partner.example/v1/send",
      HANDRAIL_EMAIL_FROM: "no-reply@partner.example",
    };

    const cfg = validateControlPlaneStartupConfig(validProdEnv);
    expect(cfg.isProd).toBe(true);
    expect(cfg.oidc?.issuer).toBe("https://idp.partner.example");
    expect(cfg.oidc?.allowProductionApprovals).toBe(false);
    expect(cfg.oidc?.allowOrganizationAdministration).toBe(false);
    expect(cfg.notification.providerMode).toBe("https_email_relay");
    expect(cfg.notification.keyId).toBe("notif-k2");
    expect(cfg.notification.encryptionKey.equals(Buffer.from(notifKeyHex, "hex"))).toBe(true);
    expect(cfg.notification.previousKeys["notif-k1"].equals(Buffer.from(prevNotifKeyHex, "hex"))).toBe(true);

    // Hosted organization mode uses database membership rather than a fixed observer group.
    const hostedCfg = validateControlPlaneStartupConfig({
      ...validProdEnv,
      HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN: "true",
      HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS: " ",
    });
    expect(hostedCfg.oidc?.allowOrganizationAdministration).toBe(true);
    expect(hostedCfg.oidc?.allowProductionApprovals).toBe(false);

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

    // D-02: missing notification encryption key fails closed in production
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_KEY_HEX: undefined,
      })
    ).toThrow(/HANDRAIL_NOTIFICATION_KEY_HEX/);

    // D-02: malformed notification key fails closed without echoing key material
    const badKeyFragment = "zz_secret_material_should_never_log";
    try {
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_KEY_HEX: badKeyFragment,
      });
      throw new Error("Expected invalid key to throw");
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toMatch(/64 hexadecimal/);
      expect(msg).not.toContain(badKeyFragment);
    }

    // D-02: weak/repeated/placeholder keys rejected
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_KEY_HEX: "ab".repeat(32),
      })
    ).toThrow(/repeated or placeholder/);

    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_KEY_HEX: "0123456789abcdef".repeat(4), // gitleaks:allow
      })
    ).toThrow(/repeated or placeholder/);

    // D-02: COOKIE_SECRET / CSRF_SECRET derivation or reuse rejected
    const shaCookie = createHash("sha256").update(cookieSecret, "utf8").digest("hex");
    const shaCsrf = createHash("sha256").update(csrfSecret, "utf8").digest("hex");
    const longHexCookie = randomBytes(32).toString("hex");
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_KEY_HEX: shaCookie,
      })
    ).toThrow(/COOKIE_SECRET/);
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_KEY_HEX: shaCsrf,
      })
    ).toThrow(/CSRF_SECRET/);
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        COOKIE_SECRET: longHexCookie,
        HANDRAIL_NOTIFICATION_KEY_HEX: longHexCookie,
      })
    ).toThrow(/COOKIE_SECRET/);

    // D-02: invalid previous-key JSON or conflict rejected without leaking secret value
    const badPrevSecret = "not-hex-prev-secret-leak-check";
    try {
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON: JSON.stringify({ "notif-k0": badPrevSecret }),
      });
      throw new Error("Expected invalid previous key to throw");
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toMatch(/64 hexadecimal/);
      expect(msg).not.toContain(badPrevSecret);
    }
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON: JSON.stringify({ "notif-k2": prevNotifKeyHex }),
      })
    ).toThrow(/conflicts with active/);

    // D-02: missing relay URL, invalid from address, explicit in_memory, HTTP/SSRF relay rejected
    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_EMAIL_RELAY_URL: undefined,
      })
    ).toThrow(/HANDRAIL_EMAIL_RELAY_URL/);

    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_EMAIL_FROM: "invalid-address",
      })
    ).toThrow(/HANDRAIL_EMAIL_FROM/);

    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_NOTIFICATION_PROVIDER: "in_memory",
      })
    ).toThrow(/in_memory.*forbidden/);

    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_EMAIL_RELAY_URL: "http://mail-relay.partner.example/v1/send",
      })
    ).toThrow(/HTTPS/);

    expect(() =>
      validateControlPlaneStartupConfig({
        ...validProdEnv,
        HANDRAIL_EMAIL_RELAY_URL: "https://127.0.0.1/v1/send",
      })
    ).toThrow(/SSRF/);

    // Non-production dev config allows ephemeral key and in_memory provider
    const devCfg = validateControlPlaneStartupConfig({ NODE_ENV: "development" });
    expect(devCfg.isProd).toBe(false);
    expect(devCfg.notification.providerMode).toBe("in_memory");
    expect(devCfg.notification.encryptionKey).toHaveLength(32);
  });
});
