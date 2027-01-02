import { createHash, generateKeyPairSync, randomUUID, sign as cryptoSign } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { buildControlPlaneApp } from "@handrail/control-plane-api";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

function mergeCookies(baseHeader: string, setCookie: string | string[] | undefined): string {
  const jar = new Map<string, string>();
  for (const part of baseHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  const list = !setCookie ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const line of list) {
    const pair = line.split(";")[0]?.trim() ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function signRs256Jwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = cryptoSign("sha256", Buffer.from(`${h}.${p}`, "utf8"), privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

async function getCsrf(
  app: FullPilotHarness["app"],
  cookie = ""
): Promise<{ cookie: string; token: string }> {
  const res = await app.inject({
    method: "GET",
    url: "/auth/csrf",
    headers: cookie ? { cookie } : undefined,
  });
  expect(res.statusCode).toBe(200);
  return {
    cookie: mergeCookies(cookie, res.headers["set-cookie"]),
    token: (res.json() as { csrfToken: string }).csrfToken,
  };
}

async function seedTenantUser(
  h: FullPilotHarness,
  params: {
    tenantId?: string;
    subject: string;
    roles: Array<"org_owner" | "security_admin" | "policy_admin" | "reviewer" | "developer" | "auditor">;
    mfaVerified?: boolean;
    password?: string;
    issuer?: string;
  }
): Promise<{ userId: string; password: string }> {
  const tenantId = params.tenantId ?? h.tenantAId;
  const userId = randomUUID();
  const password = params.password ?? "HardenedWave2!2027#";
  const hash = await bcrypt.hash(password, 10);
  const nowIso = h.clock.nowIso();
  const primaryRole = params.roles[0]!;
  h.cpDb
    .prepare(
      `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`
    )
    .run(userId, tenantId, params.subject, primaryRole, params.mfaVerified === false ? 0 : 1, hash, nowIso);

  const identityId = await h.store.upsertFederatedIdentity!({
    issuer: params.issuer ?? "https://local-dev.handrail.local",
    subject: params.subject,
    email: params.subject.includes("@") ? params.subject : `${params.subject}@handrail.test`,
    emailVerified: true,
  });
  await h.store.linkFederatedIdentityToUser!(tenantId, identityId, userId);
  for (const roleKey of params.roles) {
    h.cpDb
      .prepare(
        `INSERT INTO user_role_bindings (id, tenant_id, user_id, role_key, grant_source, grant_reason, granted_at)
         VALUES (?, ?, ?, ?, 'manual', 'Wave 2 security test seed', ?)`
      )
      .run(randomUUID(), tenantId, userId, roleKey, nowIso);
  }
  return { userId, password };
}

async function loginAs(
  app: FullPilotHarness["app"],
  tenantId: string,
  username: string,
  password: string
): Promise<{ cookie: string; csrf: string; userId: string }> {
  const pre = await getCsrf(app);
  const loginRes = await app.inject({
    method: "POST",
    url: "/auth/login",
    headers: { cookie: pre.cookie, "x-csrf-token": pre.token },
    payload: { tenant_id: tenantId, username, password },
  });
  expect(loginRes.statusCode).toBe(200);
  const sessionCookie = mergeCookies(pre.cookie, loginRes.headers["set-cookie"]);
  const postCsrf = await getCsrf(app, sessionCookie);
  return {
    cookie: postCsrf.cookie,
    csrf: postCsrf.token,
    userId: (loginRes.json() as { id: string }).id,
  };
}

describe("Security Hardening Wave 2 (S7): Per-Org OIDC SSO, Creator/Initiator SoD & Dual-Approval Quorum", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("S7.1: enforces org_owner + fresh MFA, SSRF protection, AES-256-GCM secret encryption, 1:1 issuer uniqueness, and domain discovery", async () => {
    h = await createFullPilotHarness("wave2-s7-oidc-admin");
    const encKey = "wave2-test-oidc-secret-encryption-key-32bytes-minimum!";
    const app = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: "test-cookie-secret-do-not-use-in-prod",
      csrfSecret: "test-csrf-secret-do-not-use-in-prod",
      oidcSecretEncryptionKey: encKey,
      now: () => h!.clock.nowMs(),
    });

    try {
      const ownerA = await loginAs(app, h.tenantAId, "org_owner", "correct-horse-battery");
      const secSeed = await seedTenantUser(h, { subject: "w2-sec-admin", roles: ["security_admin"] });
      const secA = await loginAs(app, h.tenantAId, "w2-sec-admin", secSeed.password);
      const devSeed = await seedTenantUser(h, { subject: "w2-dev", roles: ["developer"] });
      const devA = await loginAs(app, h.tenantAId, "w2-dev", devSeed.password);
      const ownerNoMfaSeed = await seedTenantUser(h, {
        subject: "w2-owner-nomfa",
        roles: ["org_owner"],
        mfaVerified: false,
      });
      const ownerNoMfa = await loginAs(app, h.tenantAId, "w2-owner-nomfa", ownerNoMfaSeed.password);
      const ownerBSeed = await seedTenantUser(h, {
        tenantId: h.tenantBId,
        subject: "w2-owner-b",
        roles: ["org_owner"],
      });
      const ownerB = await loginAs(app, h.tenantBId, "w2-owner-b", ownerBSeed.password);

      const validPayload = {
        org_slug: "acme-sso",
        issuer: "https://idp.acme-sso.example",
        client_id: "handrail-acme-client",
        client_secret: "super-secret-oidc-client-value",
        authorization_endpoint: "https://idp.acme-sso.example/authorize",
        token_endpoint: "https://idp.acme-sso.example/token",
        jwks_uri: "https://idp.acme-sso.example/jwks.json",
        scopes: "openid profile email",
        role_claim: "groups",
        allowed_mfa_acr_values: ["urn:mfa:webauthn"],
        verified_email_domains: ["acme-sso.example"],
        enabled: true,
      };

      // 1. Non-owners (security_admin, developer) and org_owner without MFA MUST be blocked (403)
      for (const actor of [secA, devA, ownerNoMfa]) {
        const res = await app.inject({
          method: "PUT",
          url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
          headers: { cookie: actor.cookie, "x-csrf-token": actor.csrf },
          payload: validPayload,
        });
        expect(res.statusCode).toBe(403);
      }

      // 2. Insecure HTTP URL -> 400 INVALID_REQUEST; SSRF loopback/metadata hosts -> 403 FORBIDDEN
      const httpRes = await app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
        headers: { cookie: ownerA.cookie, "x-csrf-token": ownerA.csrf },
        payload: { ...validPayload, issuer: "http://idp.acme-sso.example" },
      });
      expect(httpRes.statusCode).toBe(400);

      for (const ssrfIssuer of ["https://127.0.0.1/idp", "https://169.254.169.254/latest"]) {
        const badRes = await app.inject({
          method: "PUT",
          url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
          headers: { cookie: ownerA.cookie, "x-csrf-token": ownerA.csrf },
          payload: { ...validPayload, issuer: ssrfIssuer },
        });
        expect(badRes.statusCode).toBe(403);
      }

      // 3. org_owner with fresh MFA configures provider cleanly
      const putRes = await app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
        headers: { cookie: ownerA.cookie, "x-csrf-token": ownerA.csrf },
        payload: validPayload,
      });
      expect(putRes.statusCode).toBe(200);
      const savedProvider = (putRes.json() as { provider: Record<string, unknown> }).provider;
      expect(savedProvider.org_slug).toBe("acme-sso");
      expect(savedProvider.issuer).toBe("https://idp.acme-sso.example");
      expect(savedProvider.client_secret_configured).toBe(true);
      expect(savedProvider).not.toHaveProperty("client_secret");
      expect(savedProvider).not.toHaveProperty("client_secret_enc");

      // 4. Verify raw SQLite storage holds AES-256-GCM ciphertext (never plaintext)
      const rawRow = h.cpDb
        .prepare(`SELECT client_secret_enc FROM org_oidc_providers WHERE tenant_id = ?`)
        .get(h.tenantAId) as { client_secret_enc: string };
      expect(rawRow.client_secret_enc).toMatch(/^enc_v1:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      expect(rawRow.client_secret_enc).not.toContain("super-secret-oidc-client-value");

      // 5. GET never leaks client secret; subsequent PUT omitting client_secret preserves ciphertext
      const getRes = await app.inject({
        method: "GET",
        url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
        headers: { cookie: ownerA.cookie },
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json().provider.client_secret_configured).toBe(true);
      expect(JSON.stringify(getRes.json())).not.toContain("super-secret-oidc-client-value");

      const { client_secret: _omitted, ...updateWithoutSecret } = validPayload;
      const updateRes = await app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
        headers: { cookie: ownerA.cookie, "x-csrf-token": ownerA.csrf },
        payload: { ...updateWithoutSecret, verified_email_domains: ["acme-sso.example", "corp.acme-sso.example"] },
      });
      expect(updateRes.statusCode).toBe(200);
      const afterUpdateRow = h.cpDb
        .prepare(`SELECT client_secret_enc FROM org_oidc_providers WHERE tenant_id = ?`)
        .get(h.tenantAId) as { client_secret_enc: string };
      expect(afterUpdateRow.client_secret_enc).toBe(rawRow.client_secret_enc);

      // 6. Strict 1:1 issuer & slug isolation: Tenant B trying to claim Tenant A's issuer OR org_slug MUST fail (409)
      const hijackIssuer = await app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantBId}/oidc-provider`,
        headers: { cookie: ownerB.cookie, "x-csrf-token": ownerB.csrf },
        payload: { ...validPayload, org_slug: "beta-org" },
      });
      expect(hijackIssuer.statusCode).toBe(409);
      expect(hijackIssuer.json().error.code).toBe("STATE_CONFLICT");

      const hijackSlug = await app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantBId}/oidc-provider`,
        headers: { cookie: ownerB.cookie, "x-csrf-token": ownerB.csrf },
        payload: { ...validPayload, issuer: "https://idp.beta-org.example" },
      });
      expect(hijackSlug.statusCode).toBe(409);
      expect(hijackSlug.json().error.code).toBe("STATE_CONFLICT");

      // 7. Email-domain discovery returns org_slug for verified domain and false for unknown domains
      const discoverHit = await app.inject({
        method: "GET",
        url: "/auth/oidc/discover?email=alice@corp.acme-sso.example",
      });
      expect(discoverHit.statusCode).toBe(200);
      expect(discoverHit.json()).toEqual({ sso_enabled: true, org_slug: "acme-sso" });

      const discoverMiss = await app.inject({
        method: "GET",
        url: "/auth/oidc/discover?email=bob@unconfigured.example",
      });
      expect(discoverMiss.statusCode).toBe(200);
      expect(discoverMiss.json()).toEqual({ sso_enabled: false, org_slug: null });

      // 8. POST /auth/identify routes email-first flow cleanly (SSO domain, org slug, new dev registration)
      const idSsoEmail = await app.inject({
        method: "POST",
        url: "/auth/identify",
        payload: { identifier: "alice@corp.acme-sso.example" },
      });
      expect(idSsoEmail.statusCode).toBe(200);
      expect(idSsoEmail.json()).toMatchObject({ sso_enabled: true, org_slug: "acme-sso", next_step: "sso" });

      const idSsoSlug = await app.inject({
        method: "POST",
        url: "/auth/identify",
        payload: { identifier: "acme-sso" },
      });
      expect(idSsoSlug.statusCode).toBe(200);
      expect(idSsoSlug.json()).toMatchObject({ sso_enabled: true, org_slug: "acme-sso", next_step: "sso" });

      const idNewEmail = await app.inject({
        method: "POST",
        url: "/auth/identify",
        payload: { identifier: "newuser@unconfigured.example" },
      });
      expect(idNewEmail.statusCode).toBe(200);
      expect(idNewEmail.json()).toMatchObject({ sso_enabled: false, next_step: "register" });
    } finally {
      await app.close();
    }
  });

  it("S7.2: completes per-org OIDC PKCE login, rejects cross-org IdP token forgery, and instantly invalidates sessions when org IdP is disabled/removed", async () => {
    h = await createFullPilotHarness("wave2-s7-oidc-sso-flow");
    const encKey = "wave2-test-oidc-secret-encryption-key-32bytes-minimum!";
    const redirectUri = "https://console.handrail.example/auth/oidc/callback";

    const idpAKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const idpBKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwkA = {
      ...(idpAKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "org-a-k1",
      use: "sig",
      alg: "RS256",
    };

    const issuerA = "https://idp-org-a.example";
    const clientIdA = "handrail-org-a";
    const clientSecretA = "org-a-encrypted-secret-9876";

    let capturedNonce = "";
    let capturedChallenge = "";
    let receivedClientSecret = "";
    let forgeWithOrgBKey = false;
    let tokenSub = "alice-org-a";
    let tokenEmail = "alice@org-a.example";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === `${issuerA}/jwks.json`) {
        return new Response(JSON.stringify({ keys: [jwkA] }), { status: 200 });
      }
      if (url === `${issuerA}/token`) {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const challenge = createHash("sha256")
          .update(params.get("code_verifier") ?? "", "ascii")
          .digest("base64url");
        if (challenge !== capturedChallenge) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        receivedClientSecret = params.get("client_secret") ?? "";
        const nowSec = Math.floor(h!.clock.nowMs() / 1000);
        const token = signRs256Jwt(
          { alg: "RS256", typ: "JWT", kid: "org-a-k1" },
          {
            iss: issuerA,
            sub: tokenSub,
            aud: clientIdA,
            nonce: capturedNonce,
            iat: nowSec,
            exp: nowSec + 300,
            auth_time: nowSec,
            amr: ["pwd", "mfa"],
            email: tokenEmail,
            email_verified: true,
          },
          forgeWithOrgBKey ? idpBKeys.privateKey : idpAKeys.privateKey
        );
        return new Response(JSON.stringify({ id_token: token }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const app = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: "test-cookie-secret-do-not-use-in-prod",
      csrfSecret: "test-csrf-secret-do-not-use-in-prod",
      oidcSecretEncryptionKey: encKey,
      oidcDefaultRedirectUri: redirectUri,
      oidcFetchFn: mockFetch,
      now: () => h!.clock.nowMs(),
    });

    try {
      // Seed Alice in Tenant A so federated IdP login maps to her active reviewer membership
      await seedTenantUser(h, {
        tenantId: h.tenantAId,
        subject: "alice-org-a",
        roles: ["reviewer"],
        issuer: issuerA,
      });
      const ownerA = await loginAs(app, h.tenantAId, "org_owner", "correct-horse-battery");

      const cfgRes = await app.inject({
        method: "PUT",
        url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
        headers: { cookie: ownerA.cookie, "x-csrf-token": ownerA.csrf },
        payload: {
          org_slug: "org-a",
          issuer: issuerA,
          client_id: clientIdA,
          client_secret: clientSecretA,
          authorization_endpoint: `${issuerA}/authorize`,
          token_endpoint: `${issuerA}/token`,
          jwks_uri: `${issuerA}/jwks.json`,
          verified_email_domains: ["org-a.example"],
          enabled: true,
        },
      });
      expect(cfgRes.statusCode).toBe(200);

      // 1. Cross-org forgery: token signed by Org B's private key MUST fail closed (401)
      forgeWithOrgBKey = true;
      const forgedStart = await app.inject({ method: "GET", url: "/auth/oidc/start?org=org-a" });
      expect(forgedStart.statusCode).toBe(302);
      const forgedAuthUrl = new URL(String(forgedStart.headers.location));
      capturedNonce = forgedAuthUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = forgedAuthUrl.searchParams.get("code_challenge") ?? "";
      const forgedTxCookie = mergeCookies("", forgedStart.headers["set-cookie"]);

      const forgedCb = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=auth-code-forged&state=${encodeURIComponent(
          forgedAuthUrl.searchParams.get("state") ?? ""
        )}`,
        headers: { cookie: forgedTxCookie },
      });
      expect(forgedCb.statusCode).toBe(401);

      // 2. Genuine Org A SSO login succeeds & passes decrypted client_secret to Org A token endpoint
      forgeWithOrgBKey = false;
      const validStart = await app.inject({ method: "GET", url: "/auth/oidc/start?org=org-a" });
      expect(validStart.statusCode).toBe(302);
      const validAuthUrl = new URL(String(validStart.headers.location));
      expect(validAuthUrl.origin).toBe(issuerA);
      capturedNonce = validAuthUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = validAuthUrl.searchParams.get("code_challenge") ?? "";
      const validTxCookie = mergeCookies("", validStart.headers["set-cookie"]);

      const validCb = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=auth-code-ok&state=${encodeURIComponent(
          validAuthUrl.searchParams.get("state") ?? ""
        )}`,
        headers: { cookie: validTxCookie, accept: "application/json" },
      });
      expect([200, 302]).toContain(validCb.statusCode);
      expect(receivedClientSecret).toBe(clientSecretA);

      const aliceCookie = mergeCookies("", validCb.headers["set-cookie"]);
      const aliceMe = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: aliceCookie },
      });
      expect(aliceMe.statusCode).toBe(200);
      expect(aliceMe.json().tenant_id).toBe(h.tenantAId);
      expect(aliceMe.json().roles).toContain("reviewer");

      // 2b. Per-org verified-email linking: email-registered org member with opaque IdP sub + mixed-case email
      await seedTenantUser(h, {
        tenantId: h.tenantAId,
        subject: "owner-sso@org-a.example",
        roles: ["org_owner"],
      });
      tokenSub = "google-oauth2|opaque-998877";
      tokenEmail = "Owner-Sso@Org-A.Example";
      const emailLinkStart = await app.inject({ method: "GET", url: "/auth/oidc/start?org=org-a" });
      expect(emailLinkStart.statusCode).toBe(302);
      const emailLinkAuthUrl = new URL(String(emailLinkStart.headers.location));
      capturedNonce = emailLinkAuthUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = emailLinkAuthUrl.searchParams.get("code_challenge") ?? "";
      const emailLinkTxCookie = mergeCookies("", emailLinkStart.headers["set-cookie"]);
      const emailLinkCb = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=auth-code-email-link&state=${encodeURIComponent(
          emailLinkAuthUrl.searchParams.get("state") ?? ""
        )}`,
        headers: { cookie: emailLinkTxCookie, accept: "application/json" },
      });
      expect(emailLinkCb.statusCode).toBe(200);
      expect(emailLinkCb.json().tenant_id).toBe(h.tenantAId);
      expect(emailLinkCb.json().roles).toContain("org_owner");
      const linkedOwnerCookie = mergeCookies("", emailLinkCb.headers["set-cookie"]);
      const linkedOwnerMe = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: linkedOwnerCookie },
      });
      expect(linkedOwnerMe.statusCode).toBe(200);
      expect(linkedOwnerMe.json().tenant_id).toBe(h.tenantAId);
      expect(linkedOwnerMe.json().roles).toContain("org_owner");

      // 2b-neg: User already bound to ANOTHER real federated IdP MUST NOT be overwritten via email-linking (409)
      await seedTenantUser(h, {
        tenantId: h.tenantAId,
        subject: "fed-locked@org-a.example",
        roles: ["security_admin"],
        issuer: "https://other-external-idp.example",
      });
      tokenSub = "google-oauth2|attempted-hijack";
      tokenEmail = "fed-locked@org-a.example";
      const hijackStart = await app.inject({ method: "GET", url: "/auth/oidc/start?org=org-a" });
      expect(hijackStart.statusCode).toBe(302);
      const hijackAuthUrl = new URL(String(hijackStart.headers.location));
      capturedNonce = hijackAuthUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = hijackAuthUrl.searchParams.get("code_challenge") ?? "";
      const hijackTxCookie = mergeCookies("", hijackStart.headers["set-cookie"]);
      const hijackCb = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=auth-code-hijack&state=${encodeURIComponent(
          hijackAuthUrl.searchParams.get("state") ?? ""
        )}`,
        headers: { cookie: hijackTxCookie, accept: "application/json" },
      });
      expect(hijackCb.statusCode).toBe(409);

      // 2c. Browser HTML callback error redirects cleanly without reflecting raw IdP error string; JSON gets 401
      const htmlCancelRes = await app.inject({
        method: "GET",
        url: "/auth/oidc/callback?error=access_denied&error_description=evil_raw_text",
        headers: { accept: "text/html,application/xhtml+xml" },
      });
      expect(htmlCancelRes.statusCode).toBe(302);
      expect(htmlCancelRes.headers.location).toBe("/?auth_error=sso_cancelled");

      const jsonCancelRes = await app.inject({
        method: "GET",
        url: "/auth/oidc/callback?error=access_denied",
        headers: { accept: "application/json" },
      });
      expect(jsonCancelRes.statusCode).toBe(401);

      // 3. Instant org-IdP kill-switch: disabling/removing Org A's IdP immediately invalidates Alice's active session!
      const delRes = await app.inject({
        method: "DELETE",
        url: `/v1/organizations/${h.tenantAId}/oidc-provider`,
        headers: { cookie: ownerA.cookie, "x-csrf-token": ownerA.csrf },
      });
      expect(delRes.statusCode).toBe(200);

      const aliceAfterRevoke = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: aliceCookie },
      });
      expect(aliceAfterRevoke.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("S7.3: enforces human-to-agent Separation of Duties (agent creator SoD under enforce_creator_sod + unconditional initiator SoD)", async () => {
    h = await createFullPilotHarness("wave2-s7-creator-initiator-sod");
    const owner = await h.loginAndCsrf("org_owner");

    // Dual-role human (developer + reviewer) who registers an agent, plus an independent reviewer
    const creatorSeed = await seedTenantUser(h, {
      subject: "w2-creator-reviewer",
      roles: ["developer", "reviewer"],
    });
    const creator = await loginAs(h.app, h.tenantAId, "w2-creator-reviewer", creatorSeed.password);
    const indepSeed = await seedTenantUser(h, {
      subject: "w2-independent-reviewer",
      roles: ["reviewer"],
    });
    const indep = await loginAs(h.app, h.tenantAId, "w2-independent-reviewer", indepSeed.password);

    // 1. creator registers a new agent -> created_by_user_id persisted
    const regRes = await h.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: { cookie: creator.cookie, "x-csrf-token": creator.csrf },
      payload: {
        client_id: "creator-sod-agent",
        environment_id: h.stagingEnvId,
        scopes: ["propose", "apply", "read"],
        ttl_days: 30,
      },
    });
    expect(regRes.statusCode).toBe(201);
    const agentBody = regRes.json() as { agent: { id: string }; token: string };

    // 1b. Live agent sign-in verification via GET /v1/agents/whoami (valid -> 200; invalid -> 401)
    const whoamiOk = await h.app.inject({
      method: "GET",
      url: "/v1/agents/whoami",
      headers: { authorization: `Bearer ${agentBody.token}` },
    });
    expect(whoamiOk.statusCode).toBe(200);
    expect(whoamiOk.json()).toMatchObject({
      authenticated: true,
      agent_id: agentBody.agent.id,
      client_id: "creator-sod-agent",
      environment_id: h.stagingEnvId,
    });
    const whoamiBad = await h.app.inject({
      method: "GET",
      url: "/v1/agents/whoami",
      headers: { authorization: "Bearer hr_ag_invalid_0000000000000000" },
    });
    expect(whoamiBad.statusCode).toBe(401);

    const createdByRow = h.cpDb
      .prepare(`SELECT created_by_user_id FROM agent_clients WHERE id = ?`)
      .get(agentBody.agent.id) as { created_by_user_id: string | null };
    expect(createdByRow.created_by_user_id).toBe(creatorSeed.userId);

    // 2. Publish staging policy v2 with enforce_creator_sod: true
    const pubV2 = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-staging-creator-sod",
        version: 2,
        environment: "staging",
        valid_until: new Date(h.clock.nowMs() + 86_400_000).toISOString(),
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            decision: "require_approval",
            approver_role: "reviewer",
            approval_ttl_seconds: 900,
            enforce_creator_sod: true,
            min_approvals: 1,
          },
        ],
      },
    });
    expect(pubV2.statusCode).toBe(200);
    const v2Version = (pubV2.json() as { policy: { version: number } }).policy.version;

    // Agent created by `creator` submits proposal -> Edge previews
    const p1Res = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${agentBody.token}`, "idempotency-key": `sod-p1-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Creator SoD verification",
      },
    });
    expect(p1Res.statusCode).toBe(202);
    const p1Id = (p1Res.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const p1Detail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p1Id}`,
      headers: { cookie: creator.cookie },
    });
    const p1Digest = (p1Detail.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    // Creator trying to approve their own agent's proposal MUST fail with 403 SEPARATION_OF_DUTIES!
    const creatorAttempt = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/approve`,
      headers: { cookie: creator.cookie, "x-csrf-token": creator.csrf },
      payload: { preview_digest: p1Digest, policy_version: v2Version, reason: "Self-approval attempt" },
    });
    expect(creatorAttempt.statusCode).toBe(403);
    expect(creatorAttempt.json().error.code).toBe("SEPARATION_OF_DUTIES");

    // Independent reviewer succeeds!
    const indepApprove = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/approve`,
      headers: { cookie: indep.cookie, "x-csrf-token": indep.csrf },
      payload: { preview_digest: p1Digest, policy_version: v2Version, reason: "Independent review" },
    });
    expect(indepApprove.statusCode).toBe(200);
    expect(indepApprove.json().status).toBe("APPROVED");

    // 3. Publish staging policy v3 with enforce_creator_sod: false and verify initiator_user_id SoD is STILL unconditionally enforced!
    const pubV3 = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-staging-initiator-sod",
        version: 3,
        environment: "staging",
        valid_until: new Date(h.clock.nowMs() + 86_400_000).toISOString(),
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            decision: "require_approval",
            approver_role: "reviewer",
            approval_ttl_seconds: 900,
            enforce_creator_sod: false,
            min_approvals: 1,
          },
        ],
      },
    });
    expect(pubV3.statusCode).toBe(200);
    const v3Version = (pubV3.json() as { policy: { version: number } }).policy.version;

    const p2Res = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": `sod-p2-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        initiator_user_id: indepSeed.userId,
        parameters: { customer_id: "cus_102", support_tier: "priority" },
        reason: "Initiator SoD verification",
      },
    });
    expect(p2Res.statusCode).toBe(202);
    const p2Id = (p2Res.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const p2Detail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p2Id}`,
      headers: { cookie: indep.cookie },
    });
    const p2Digest = (p2Detail.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    // Initiator trying to approve MUST fail with 403 SEPARATION_OF_DUTIES!
    const initAttempt = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2Id}/approve`,
      headers: { cookie: indep.cookie, "x-csrf-token": indep.csrf },
      payload: { preview_digest: p2Digest, policy_version: v3Version, reason: "Initiator self-approval" },
    });
    expect(initAttempt.statusCode).toBe(403);
    expect(initAttempt.json().error.code).toBe("SEPARATION_OF_DUTIES");

    // Different reviewer approves cleanly
    const otherApprove = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2Id}/approve`,
      headers: { cookie: creator.cookie, "x-csrf-token": creator.csrf },
      payload: { preview_digest: p2Digest, policy_version: v3Version, reason: "Distinct human reviewer" },
    });
    expect(otherApprove.statusCode).toBe(200);
    expect(otherApprove.json().status).toBe("APPROVED");
  });

  it("S7.4: enforces dual-approval quorum (min_approvals=2), blocks same-reviewer double approval, and re-verifies EVERY quorum reviewer at APPLY time", async () => {
    h = await createFullPilotHarness("wave2-s7-dual-approval");
    const owner = await h.loginAndCsrf("org_owner");
    const rev1Seed = await seedTenantUser(h, { subject: "w2-quorum-rev1", roles: ["reviewer"] });
    const rev2Seed = await seedTenantUser(h, { subject: "w2-quorum-rev2", roles: ["reviewer"] });
    const rev3Seed = await seedTenantUser(h, { subject: "w2-quorum-rev3", roles: ["reviewer"] });
    const rev1 = await loginAs(h.app, h.tenantAId, "w2-quorum-rev1", rev1Seed.password);
    const rev2 = await loginAs(h.app, h.tenantAId, "w2-quorum-rev2", rev2Seed.password);
    const rev3 = await loginAs(h.app, h.tenantAId, "w2-quorum-rev3", rev3Seed.password);

    // Publish policy requiring min_approvals: 2 on staging
    const pubRes = await h.app.inject({
      method: "POST",
      url: `/v1/policies/${h.stagingEnvId}/publish`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        schema_version: 1,
        policy_id: "pol-staging-dual-quorum",
        version: 2,
        environment: "staging",
        valid_until: new Date(h.clock.nowMs() + 86_400_000).toISOString(),
        default_decision: "deny",
        rules: [
          {
            action: "customer.set_support_tier",
            allowed_environments: ["staging"],
            decision: "require_approval",
            approver_role: "reviewer",
            approval_ttl_seconds: 900,
            enforce_creator_sod: false,
            min_approvals: 2,
          },
        ],
      },
    });
    expect(pubRes.statusCode).toBe(200);
    const polVersion = (pubRes.json() as { policy: { version: number } }).policy.version;
    await h.edge.refreshBundle();

    // --- Proposal 1: quorum reached, then rev1 suspended before APPLY -> APPLY MUST FAIL CLOSED ---
    const p1Res = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": `quorum-p1-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Dual-approval quorum test 1",
      },
    });
    expect(p1Res.statusCode).toBe(202);
    const p1Id = (p1Res.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const p1Detail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p1Id}`,
      headers: { cookie: rev1.cookie },
    });
    const p1Digest = (p1Detail.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    // 1st approval leaves status in PENDING_REVIEW (1/2 collected)
    const app1 = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/approve`,
      headers: { cookie: rev1.cookie, "x-csrf-token": rev1.csrf },
      payload: { preview_digest: p1Digest, policy_version: polVersion, reason: "First approval (1/2)" },
    });
    expect(app1.statusCode).toBe(200);
    expect(app1.json()).toMatchObject({
      status: "PENDING_REVIEW",
      approvals_collected: 1,
      approvals_required: 2,
    });

    // Agent trying /apply after 1/2 approvals MUST fail (409 STATE_CONFLICT)
    const earlyApply = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(earlyApply.statusCode).toBe(409);

    // Same reviewer trying to provide the 2nd approval MUST fail (403 SEPARATION_OF_DUTIES)
    const doubleApp = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/approve`,
      headers: { cookie: rev1.cookie, "x-csrf-token": rev1.csrf },
      payload: { preview_digest: p1Digest, policy_version: polVersion, reason: "Duplicate self second-approval" },
    });
    expect(doubleApp.statusCode).toBe(403);
    expect(doubleApp.json().error.code).toBe("SEPARATION_OF_DUTIES");

    // 2nd distinct reviewer reaches quorum -> status transitions to APPROVED (2/2)!
    const app2 = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/approve`,
      headers: { cookie: rev2.cookie, "x-csrf-token": rev2.csrf },
      payload: { preview_digest: p1Digest, policy_version: polVersion, reason: "Second approval (2/2)" },
    });
    expect(app2.statusCode).toBe(200);
    expect(app2.json()).toMatchObject({
      status: "APPROVED",
      approvals_collected: 2,
      approvals_required: 2,
    });

    // Suspend rev1 BEFORE /apply -> APPLY MUST FAIL CLOSED because one of the two quorum reviewers is inactive!
    const suspendRev1 = await h.app.inject({
      method: "PATCH",
      url: `/v1/organizations/${h.tenantAId}/members/${rev1Seed.userId}`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { status: "suspended", reason: "Revoked prior to dispatch" },
    });
    expect(suspendRev1.statusCode).toBe(200);

    const blockedApply = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p1Id}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(blockedApply.statusCode).toBe(403);

    // --- Proposal 2: both rev2 and rev3 approve and stay active -> APPLY succeeds and Edge applies! ---
    const p2Res = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": `quorum-p2-${randomUUID()}` },
      payload: {
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment: "staging",
        mode: "live",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        reason: "Dual-approval quorum test 2 (happy path)",
      },
    });
    expect(p2Res.statusCode).toBe(202);
    const p2Id = (p2Res.json() as { proposal_id: string }).proposal_id;
    await h.edge.pollOnce();

    const p2Detail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p2Id}`,
      headers: { cookie: rev2.cookie },
    });
    const p2Digest = (p2Detail.json() as { proposal: { preview_digest: string } }).proposal.preview_digest;

    const p2App1 = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2Id}/approve`,
      headers: { cookie: rev2.cookie, "x-csrf-token": rev2.csrf },
      payload: { preview_digest: p2Digest, policy_version: polVersion, reason: "First quorum approval" },
    });
    expect(p2App1.statusCode).toBe(200);
    expect(p2App1.json().status).toBe("PENDING_REVIEW");

    const p2App2 = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2Id}/approve`,
      headers: { cookie: rev3.cookie, "x-csrf-token": rev3.csrf },
      payload: { preview_digest: p2Digest, policy_version: polVersion, reason: "Second quorum approval" },
    });
    expect(p2App2.statusCode).toBe(200);
    expect(p2App2.json().status).toBe("APPROVED");

    const okApply = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${p2Id}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(okApply.statusCode).toBe(202);
    await h.edge.pollOnce();

    const finalDetail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${p2Id}`,
      headers: { cookie: owner.cookieHeader },
    });
    expect(finalDetail.json().proposal.status).toBe("APPLIED");
  });
});
