import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { createFullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");
const WEB_DIST = resolve(ROOT, "apps/web/dist");

function signIdToken(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const encodedHeader = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, "utf8");
  const signature = cryptoSign("sha256", signingInput, privateKey);
  return `${encodedHeader}.${encodedPayload}.${signature.toString("base64url")}`;
}

function sendStaticFile(res: ServerResponse, filePath: string): void {
  const ext = extname(filePath);
  const contentType =
    ext === ".html" ? "text/html; charset=utf-8" :
    ext === ".js" ? "text/javascript; charset=utf-8" :
    ext === ".css" ? "text/css; charset=utf-8" :
    ext === ".svg" ? "image/svg+xml" :
    ext === ".png" ? "image/png" :
    ext === ".woff2" ? "font/woff2" :
    "application/octet-stream";
  res.writeHead(200, { "content-type": contentType, "cache-control": ext === ".html" ? "no-store" : "public, max-age=300" });
  res.end(readFileSync(filePath));
}

describe("real Chromium shadow observer console", () => {
  it("completes OIDC PKCE login and renders a read-only shadow console", async () => {
    expect(existsSync(join(WEB_DIST, "index.html"))).toBe(true);
    const playwrightRoot = process.env.PLAYWRIGHT_ROOT;
    if (!playwrightRoot) throw new Error("PLAYWRIGHT_ROOT must point to the isolated Playwright install");
    const { chromium } = await import(pathToFileURL(join(playwrightRoot, "node_modules/playwright/index.mjs")).href);

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const harness = await createFullPilotHarness("browser-observer-e2e");
    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keyId = "browser-e2e-rsa-1";
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: keyId,
      use: "sig",
      alg: "RS256",
      key_ops: ["verify"],
    };

    let apiPort = 0;
    let authNonce = "";
    let authChallenge = "";
    let idpAuthorizeChecked = false;
    let issuer = "";
    const clientId = "handrail-browser-e2e";
    const browserErrors: string[] = [];

    const idpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && reqUrl.pathname === "/authorize") {
        const responseType = reqUrl.searchParams.get("response_type");
        const challengeMethod = reqUrl.searchParams.get("code_challenge_method");
        const redirectUriParam = reqUrl.searchParams.get("redirect_uri");
        if (responseType !== "code" || challengeMethod !== "S256" || !redirectUriParam) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("Invalid OIDC PKCE authorization request");
          return;
        }
        authNonce = reqUrl.searchParams.get("nonce") ?? "";
        authChallenge = reqUrl.searchParams.get("code_challenge") ?? "";
        idpAuthorizeChecked = true;
        const redirect = new URL(redirectUriParam);
        redirect.searchParams.set("code", "browser-e2e-code");
        redirect.searchParams.set("state", reqUrl.searchParams.get("state") ?? "");
        const redirectHref = redirect.toString().replaceAll("&", "&amp;").replaceAll('"', "&quot;");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(
          `<!doctype html><html><body><main><h1>Partner identity provider test</h1><a id="continue" href="${redirectHref}">Continue sign in</a></main></body></html>`
        );
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/token") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const verifier = form.get("code_verifier") ?? "";
          const computed = createHash("sha256").update(verifier, "ascii").digest("base64url");
          if (form.get("code") !== "browser-e2e-code" || computed !== authChallenge || !authNonce) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          const now = Math.floor(harness.clock.nowMs() / 1000);
          const idToken = signIdToken(
            { alg: "RS256", typ: "JWT", kid: keyId },
            {
              iss: issuer,
              sub: "browser-observer",
              aud: clientId,
              nonce: authNonce,
              iat: now,
              exp: now + 300,
              groups: ["handrail-pilot-observers"],
            },
            idpKeys.privateKey
          );
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id_token: idToken }));
        });
        return;
      }

      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
    });

    const proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
      const path = req.url ?? "/";
      if (path.startsWith("/auth/") || path.startsWith("/v1/") || path.startsWith("/edge/") || path === "/health") {
        if (!apiPort) {
          res.writeHead(503);
          res.end("API not ready");
          return;
        }
        const upstream = httpRequest(
          {
            hostname: "127.0.0.1",
            port: apiPort,
            method: req.method,
            path,
            headers: { ...req.headers, host: `127.0.0.1:${apiPort}` },
          },
          (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
          }
        );
        upstream.on("error", (err) => {
          res.writeHead(502);
          res.end(err.message);
        });
        req.pipe(upstream);
        return;
      }

      const pathname = decodeURIComponent(new URL(path, "http://localhost").pathname);
      const candidate = resolve(WEB_DIST, `.${pathname}`);
      if (candidate.startsWith(WEB_DIST) && existsSync(candidate) && statSync(candidate).isFile()) {
        sendStaticFile(res, candidate);
      } else {
        sendStaticFile(res, join(WEB_DIST, "index.html"));
      }
    });

    let api: Awaited<ReturnType<typeof buildControlPlaneApp>> | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      await new Promise<void>((resolveListen, reject) => {
        idpServer.once("error", reject);
        idpServer.listen(0, "127.0.0.1", () => resolveListen());
      });
      const idpAddress = idpServer.address();
      if (!idpAddress || typeof idpAddress === "string") throw new Error("Could not resolve loopback IdP port");
      issuer = `http://127.0.0.1:${idpAddress.port}`;

      await new Promise<void>((resolveListen, reject) => {
        proxy.once("error", reject);
        proxy.listen(0, "127.0.0.1", () => resolveListen());
      });
      const proxyAddress = proxy.address();
      if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Could not resolve browser proxy port");
      const baseUrl = `http://127.0.0.1:${proxyAddress.port}`;
      const redirectUri = `${baseUrl}/auth/oidc/callback`;

      const oidc: OidcConfig = {
        issuer,
        clientId,
        redirectUri,
        tenantId: harness.tenantAId,
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        jwksUri: `${issuer}/jwks`,
        allowedAuditorGroups: ["handrail-pilot-observers"],
        allowProductionApprovals: false,
        allowHttpIssuer: true,
        now: () => harness.clock.nowMs(),
      };

      api = await buildControlPlaneApp({
        store: harness.store,
        service: harness.service,
        cookieSecret: randomBytes(24).toString("hex"),
        csrfSecret: randomBytes(24).toString("hex"),
        oidc,
        logger: false,
      });
      const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 });
      apiPort = Number(new URL(apiUrl).port);

      const proposal = await harness.app.inject({
        method: "POST",
        url: "/v1/change-proposals",
        headers: {
          authorization: `Bearer ${harness.agentToken}`,
          "idempotency-key": "browser-e2e-shadow-proposal",
        },
        payload: {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "Real browser shadow observer regression",
          mode: "shadow",
        },
      });
      expect(proposal.statusCode).toBe(202);

      browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.on("pageerror", (err: Error) => browserErrors.push(err.message));

      const authConfigResponse = page.waitForResponse(
        (response: { url(): string; request(): { method(): string } }) =>
          response.url().endsWith("/auth/config") && response.request().method() === "GET"
      );
      await page.goto(`${baseUrl}/settings`);
      const authConfig = await authConfigResponse;
      expect(authConfig.status()).toBe(200);
      expect((await authConfig.json()).oidc_enabled).toBe(true);
      await page.getByRole("heading", { name: "Operator Settings" }).waitFor({ state: "visible" });
      const oidcLink = page.getByRole("link", { name: /Sign In with OIDC/i });
      await oidcLink.waitFor({ state: "visible" });
      await oidcLink.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("link", { name: "Continue sign in" }).waitFor({ state: "visible" });
      expect(idpAuthorizeChecked).toBe(true);
      await page.getByRole("link", { name: "Continue sign in" }).focus();
      await page.keyboard.press("Enter");

      await page.getByText(/SHADOW-ONLY OBSERVER/i).waitFor({ state: "visible", timeout: 15_000 });
      await page.getByText(/Shadow|Proposals|Overview/i).first().waitFor({ state: "visible" });

      const forbiddenControls = page.getByRole("button", { name: /approve|apply|undo/i });
      expect(await forbiddenControls.count()).toBe(0);

      await page.setViewportSize({ width: 390, height: 844 });
      const horizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(horizontalOverflow).toBeLessThanOrEqual(1);
      expect(browserErrors).toEqual([]);
      const evidenceDir = join(ROOT, "test-results");
      mkdirSync(evidenceDir, { recursive: true });
      await page.screenshot({ path: join(evidenceDir, "observer-console.png"), fullPage: true });
    } finally {
      if (browser) await browser.close().catch(() => undefined);
      if (api) await api.close().catch(() => undefined);
      proxy.closeAllConnections?.();
      idpServer.closeAllConnections?.();
      await new Promise<void>((resolveClose) => proxy.close(() => resolveClose()));
      await new Promise<void>((resolveClose) => idpServer.close(() => resolveClose()));
      await harness.cleanup();
      process.env.NODE_ENV = previousNodeEnv;
    }
  }, 60_000);

  it("completes full hosted-organization first-login journey: OIDC -> OnboardingGate -> Create Org -> Enroll Edge -> Register Agent -> Simulate Policy -> Org Console", async () => {
    expect(existsSync(join(WEB_DIST, "index.html"))).toBe(true);
    const playwrightRoot = process.env.PLAYWRIGHT_ROOT;
    if (!playwrightRoot) throw new Error("PLAYWRIGHT_ROOT must point to the isolated Playwright install");
    const { chromium } = await import(pathToFileURL(join(playwrightRoot, "node_modules/playwright/index.mjs")).href);

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    const harness = await createFullPilotHarness("browser-hosted-onboarding-e2e");
    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keyId = "browser-hosted-rsa-1";
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: keyId,
      use: "sig",
      alg: "RS256",
      key_ops: ["verify"],
    };

    let apiPort = 0;
    let authNonce = "";
    let authChallenge = "";
    let issuer = "";
    const clientId = "handrail-hosted-e2e";
    const browserErrors: string[] = [];

    const idpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && reqUrl.pathname === "/authorize") {
        authNonce = reqUrl.searchParams.get("nonce") ?? "";
        authChallenge = reqUrl.searchParams.get("code_challenge") ?? "";
        const redirectUriParam = reqUrl.searchParams.get("redirect_uri") ?? "";
        const redirect = new URL(redirectUriParam);
        redirect.searchParams.set("code", "hosted-founder-code");
        redirect.searchParams.set("state", reqUrl.searchParams.get("state") ?? "");
        const redirectHref = redirect.toString().replaceAll("&", "&amp;").replaceAll('"', "&quot;");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(
          `<!doctype html><html><body><main><h1>Hosted Founder OIDC</h1><a id="continue-founder" href="${redirectHref}">Continue as founder</a></main></body></html>`
        );
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/token") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const verifier = form.get("code_verifier") ?? "";
          const computed = createHash("sha256").update(verifier, "ascii").digest("base64url");
          if (form.get("code") !== "hosted-founder-code" || computed !== authChallenge || !authNonce) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          const now = Math.floor(harness.clock.nowMs() / 1000);
          const idToken = signIdToken(
            { alg: "RS256", typ: "JWT", kid: keyId },
            {
              iss: issuer,
              sub: "alex.chen@veridian.demo",
              email: "alex.chen@veridian.demo",
              email_verified: true,
              aud: clientId,
              nonce: authNonce,
              iat: now,
              exp: now + 300,
              auth_time: now,
              amr: ["pwd", "mfa"],
            },
            idpKeys.privateKey
          );
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id_token: idToken }));
        });
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    });

    const proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
      const path = req.url ?? "/";
      if (path.startsWith("/auth/") || path.startsWith("/v1/") || path.startsWith("/edge/") || path === "/health") {
        const upstream = httpRequest(
          {
            hostname: "127.0.0.1",
            port: apiPort,
            method: req.method,
            path,
            headers: { ...req.headers, host: `127.0.0.1:${apiPort}` },
          },
          (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
          }
        );
        upstream.on("error", (err) => {
          res.writeHead(502);
          res.end(err.message);
        });
        req.pipe(upstream);
        return;
      }

      const pathname = decodeURIComponent(new URL(path, "http://localhost").pathname);
      const candidate = resolve(WEB_DIST, `.${pathname}`);
      if (candidate.startsWith(WEB_DIST) && existsSync(candidate) && statSync(candidate).isFile()) {
        sendStaticFile(res, candidate);
      } else {
        sendStaticFile(res, join(WEB_DIST, "index.html"));
      }
    });

    let api: Awaited<ReturnType<typeof buildControlPlaneApp>> | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      await new Promise<void>((resolveListen, reject) => {
        idpServer.once("error", reject);
        idpServer.listen(0, "127.0.0.1", () => resolveListen());
      });
      const idpAddress = idpServer.address();
      if (!idpAddress || typeof idpAddress === "string") throw new Error("Could not resolve loopback IdP port");
      issuer = `http://127.0.0.1:${idpAddress.port}`;

      await new Promise<void>((resolveListen, reject) => {
        proxy.once("error", reject);
        proxy.listen(0, "127.0.0.1", () => resolveListen());
      });
      const proxyAddress = proxy.address();
      if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Could not resolve proxy port");
      const baseUrl = `http://127.0.0.1:${proxyAddress.port}`;

      const oidc: OidcConfig = {
        issuer,
        clientId,
        redirectUri: `${baseUrl}/auth/oidc/callback`,
        tenantId: harness.tenantAId,
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        jwksUri: `${issuer}/jwks`,
        allowOrganizationAdministration: true,
        allowProductionApprovals: false,
        allowHttpIssuer: true,
        maxMfaAgeSeconds: 900,
        now: () => harness.clock.nowMs(),
      };

      api = await buildControlPlaneApp({
        store: harness.store,
        service: harness.service,
        cookieSecret: randomBytes(24).toString("hex"),
        csrfSecret: randomBytes(24).toString("hex"),
        oidc,
        logger: false,
      });
      const apiUrl = await api.listen({ host: "127.0.0.1", port: 0 });
      apiPort = Number(new URL(apiUrl).port);

      browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.on("pageerror", (err: Error) => browserErrors.push(err.message));

      // 1. OIDC PKCE first login with 0 existing orgs -> lands directly on OnboardingGate
      await page.goto(`${baseUrl}/settings`);
      await page.getByRole("link", { name: /Sign In with OIDC/i }).click();
      await page.getByRole("link", { name: "Continue as founder" }).click();

      await page.getByText(/Welcome to Handrail/i).waitFor({ state: "visible", timeout: 15_000 });
      await page.getByLabel("Organization name").fill("Veridian Labs");
      await page.getByRole("button", { name: "Create organization" }).click();

      // 2. Lands inside Console -> Enroll outbound-only Edge Gateway on /systems
      await page.getByRole("link", { name: "Systems" }).waitFor({ state: "visible", timeout: 15_000 });
      await page.getByRole("link", { name: "Systems" }).click();
      await page.getByPlaceholder("edge-aws-prod-shadow-01").fill("edge-veridian-01");
      await page.getByRole("button", { name: "Enroll Edge" }).click();
      await page.getByText(/HANDRAIL_EDGE_TOKEN=hr_edg_/i).waitFor({ state: "visible", timeout: 10_000 });

      // 3. Register least-privilege scoped agent on /agents
      await page.getByRole("link", { name: "Agents" }).click();
      await page.getByPlaceholder("agent-support-triage").fill("agent-veridian-shadow");
      await page.getByRole("button", { name: "Register agent" }).click();
      await page.getByText(/Authorization: Bearer hr_ag_/i).waitFor({ state: "visible", timeout: 10_000 });

      // 4. Deterministic Policy Simulation on /policies
      await page.getByRole("link", { name: "Policies" }).click();
      await page.getByRole("button", { name: /Simulate policy/i }).click();
      await page.getByText(/Decision: REQUIRE_APPROVAL/i).waitFor({ state: "visible", timeout: 10_000 });

      // 5. Organization Console & Gate G7 boundary verification
      await page.getByRole("link", { name: "Organization" }).click();
      await page.getByText("Veridian Labs").first().waitFor({ state: "visible", timeout: 10_000 });
      await page.getByText(/DISABLED \(Shadow-Only Boundary\)/i).waitFor({ state: "visible" });
      expect(await page.getByRole("button", { name: /Enable.*Write/i }).count()).toBe(0);

      // 6. Responsive mobile viewport check & zero page errors
      await page.setViewportSize({ width: 390, height: 844 });
      const horizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(horizontalOverflow).toBeLessThanOrEqual(1);
      expect(browserErrors).toEqual([]);

      const evidenceDir = join(ROOT, "test-results");
      mkdirSync(evidenceDir, { recursive: true });
      await page.screenshot({ path: join(evidenceDir, "hosted-onboarding-console.png"), fullPage: true });
    } finally {
      if (browser) await browser.close().catch(() => undefined);
      if (api) await api.close().catch(() => undefined);
      proxy.closeAllConnections?.();
      idpServer.closeAllConnections?.();
      await new Promise<void>((resolveClose) => proxy.close(() => resolveClose()));
      await new Promise<void>((resolveClose) => idpServer.close(() => resolveClose()));
      await harness.cleanup();
      process.env.NODE_ENV = previousNodeEnv;
    }
  }, 60_000);
});
