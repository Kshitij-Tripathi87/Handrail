import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { EdgeGateway, EdgeLocalStore } from "@handrail/edge-gateway-core";
import { createSqliteAdapter } from "@handrail/db-adapters";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createFullPilotHarness, createInjectEdgeClient } from "../support/integration-harness.js";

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

      browser = await chromium.launch({
        headless: true,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
        args: ["--no-sandbox"],
      });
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
      await page.getByRole("heading", { name: "Sign in to Handrail" }).waitFor({ state: "visible" });
      const oidcLink = page.getByRole("link", { name: /Continue with Single Sign-On/i });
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

      browser = await chromium.launch({
        headless: true,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
        args: ["--no-sandbox"],
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.on("pageerror", (err: Error) => browserErrors.push(err.message));

      // 1. OIDC PKCE first login with 0 existing orgs -> lands directly on OnboardingGate
      await page.clock.setFixedTime(harness.clock.nowDate());
      await page.goto(`${baseUrl}/settings`);
      await page.getByRole("heading", { name: "Sign in to Handrail" }).waitFor({ state: "visible" });
      mkdirSync(join(ROOT, "test-results"), { recursive: true });
      await page.screenshot({ path: join(ROOT, "test-results", "sign-in-minimal-dark.png"), fullPage: true });
      await page.getByRole("link", { name: /Continue with Single Sign-On/i }).click();
      await page.getByRole("link", { name: "Continue as founder" }).click();

      await page.getByText(/Welcome to Handrail/i).waitFor({ state: "visible", timeout: 15_000 });
      await page.getByLabel("Organization name").fill("Veridian Labs");
      await page.getByRole("button", { name: "Create organization" }).click();

      // 2. Lands inside Console -> Enroll outbound-only Edge Gateway on /systems
      const nav = page.getByRole("navigation", { name: "Main navigation" });
      await nav.getByRole("link", { name: "Systems & Integrations", exact: true }).waitFor({ state: "visible", timeout: 15_000 });
      await nav.getByRole("link", { name: "Systems & Integrations", exact: true }).click();
      await page.getByPlaceholder("edge-aws-prod-shadow-01").fill("edge-veridian-01");
      const enrollment = page.waitForResponse((r: { url(): string }) => r.url().endsWith("/edges/enroll"));
      await page.getByRole("button", { name: "Enroll Edge" }).click();
      const { edge: credential, enrollment_env: vars, token } = await (await enrollment).json();
      await page.getByText(/HANDRAIL_EDGE_TOKEN=hr_edg_/i).waitFor({ state: "visible", timeout: 10_000 });
      await page.getByRole("tab", { name: "Kubernetes Helm" }).click();
      await page.getByText(/helm upgrade --install/i).waitFor({ state: "visible" });
      await page.getByRole("button", { name: "Hide credential" }).click();

      // 3. Register least-privilege scoped agent on /agents and inspect TS + Python SDK snippets
      await nav.getByRole("link", { name: "Agents & Edge", exact: true }).click();
      await page.getByPlaceholder("agent-support-triage").fill("agent-veridian-shadow");
      const registration = page.waitForResponse(
        (r: { url(): string; request(): { method(): string } }) =>
          r.url().endsWith("/v1/agents") && r.request().method() === "POST"
      );
      await page.getByRole("button", { name: "Register agent" }).click();
      const agent = await (await registration).json();
      const sample = await page.getByLabel("TypeScript example").textContent();
      expect(sample).toContain("proposeChange");
      expect(sample.includes(agent.token)).toBe(false);

      await page.getByRole("tab", { name: "Python SDK" }).click();
      const pythonSample = await page.getByLabel("Python example").textContent();
      expect(pythonSample).toContain("propose_change");
      expect(pythonSample.includes(agent.token)).toBe(false);
      await page.getByRole("button", { name: "Hide token" }).click();

      // 3b. Overview resumes live checklist: Edge is enrolled but MUST show Waiting for first heartbeat
      await nav.getByRole("link", { name: "Overview", exact: true }).click();
      await page.reload();
      await page.getByText(/Waiting for first heartbeat/i).first().waitFor({ state: "visible", timeout: 10_000 });
      const evidenceDir = join(ROOT, "test-results");
      mkdirSync(evidenceDir, { recursive: true });
      await page.screenshot({ path: join(evidenceDir, "activation-waiting-heartbeat.png"), fullPage: true });
      for (const width of [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      }
      // Verify mobile collapsible menu toggles cleanly at 390px
      await page.setViewportSize({ width: 390, height: 844 });
      const mobileMenuBtn = page.getByRole("button", { name: "Toggle navigation menu" });
      await mobileMenuBtn.click();
      expect(await mobileMenuBtn.getAttribute("aria-expanded")).toBe("true");
      await page.keyboard.press("Escape");
      expect(await mobileMenuBtn.getAttribute("aria-expanded")).toBe("false");
      await page.setViewportSize({ width: 1440, height: 1000 });

      // 3c. Run real Edge Gateway heartbeat + execute copied TS & Python snippets live -> verify zero target writes
      const local = new EdgeLocalStore(":memory:");
      try {
        const edge = new EdgeGateway({
          config: {
            edgeId: credential.edge_id,
            tenantId: vars.HANDRAIL_TENANT_ID,
            environmentId: credential.environment_id,
            environmentName: vars.HANDRAIL_ENVIRONMENT_NAME,
            shadowOnly: true,
            policyBundleMaxAgeSeconds: 300,
            undoWindowSeconds: 3600,
            preimageKeyId: harness.preimageKeyId,
            preimageKeysById: harness.preimageKeysById,
          },
          client: createInjectEdgeClient(() => harness.app, token, vars.HANDRAIL_TENANT_ID, credential.environment_id),
          adapters: { crm_primary: createSqliteAdapter(harness.targetHandle.db) },
          localStore: local,
          now: () => harness.clock.nowDate(),
        });
        await edge.refreshBundle();

        // Expired Edge credential check-in is rejected
        const currentTime = harness.clock.nowIso();
        harness.clock.setIso(credential.expires_at);
        try {
          await expect(edge.sendHeartbeat()).rejects.toThrow();
        } finally {
          harness.clock.setIso(currentTime);
        }

        // Valid Edge heartbeat succeeds
        await edge.sendHeartbeat();
        const before = harness.queryTarget("SELECT * FROM customers WHERE customer_id = ?", ["cus_101"]);
        expect(before).toHaveLength(1);

        // Execute copied TypeScript and Python snippets live against the running Control Plane
        const run = promisify(execFile);
        const sdkEnv = {
          ...process.env,
          HANDRAIL_CUSTOMER_ID: "cus_101",
          HANDRAIL_TOKEN: agent.token,
          PYTHONPATH: resolve(ROOT, "packages/sdk-python/src"),
          NO_PROXY: "127.0.0.1,localhost",
          HTTP_PROXY: "",
          HTTPS_PROXY: "",
          http_proxy: "",
          https_proxy: "",
        };
        const js = await run(process.execPath, ["--input-type=module", "--eval", sample], {
          cwd: resolve(ROOT, "tests"),
          env: sdkEnv,
        });
        const py = await run("python", ["-c", pythonSample], { env: sdkEnv });
        expect(js.stdout.trim()).toMatch(/^[0-9a-f-]{36}$/);
        // Same Idempotency-Key returns exact same proposal ID
        expect(py.stdout.trim()).toBe(js.stdout.trim());

        expect(await edge.pollOnce()).toBe(true);
        expect(harness.queryTarget("SELECT * FROM customers WHERE customer_id = ?", ["cus_101"])).toEqual(before);
        expect(harness.queryTarget("SELECT * FROM handrail_execution_receipt")).toHaveLength(0);

        // Inspect verified shadow preview & policy decision from Overview deep link (capture Graphite Dark + Kestrel Light + Collapsed Rail)
        await page.reload();
        await page.getByRole("heading", { name: "Execution activity" }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("heading", { name: "Needs attention" }).waitFor({ state: "visible", timeout: 10_000 });
        expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
        await page.screenshot({ path: join(evidenceDir, "overview-command-center-dark.png"), fullPage: true });
        await page.getByRole("button", { name: "Switch to light theme" }).click();
        expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
        await page.waitForTimeout(250);
        await page.screenshot({ path: join(evidenceDir, "overview-command-center-light.png"), fullPage: true });
        await page.getByRole("button", { name: "Switch to dark theme" }).click();
        await page.getByRole("button", { name: "Collapse navigation rail" }).click();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
        await page.waitForTimeout(250);
        await page.screenshot({ path: join(evidenceDir, "overview-collapsed-rail-dark.png"), fullPage: true });
        await page.getByRole("button", { name: "Expand navigation rail" }).click();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
        await page.waitForTimeout(250);
        await page.screenshot({ path: join(evidenceDir, "overview-command-center.png"), fullPage: true });
        await page.getByRole("link", { name: "Inspect shadow result" }).first().click();
        await page.getByText("Shadow-only (no write)", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByText("Policy decision: REQUIRE_APPROVAL", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.screenshot({ path: join(evidenceDir, "shadow-proposal-inspector.png"), fullPage: true });

        // Inspect real Activity page via Evidence & Audit hub sub-tabs
        await nav.getByRole("link", { name: "Evidence & Audit", exact: true }).click();
        await page.getByRole("navigation", { name: "Evidence & Audit views" }).getByRole("link", { name: "Audit log", exact: true }).click();
        await page.getByRole("heading", { name: "Activity", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByText(/Shadow preview evaluated/i).first().waitFor({ state: "visible", timeout: 10_000 });

        // Inspect live Integrations registry via Systems & Integrations hub sub-tabs
        await nav.getByRole("link", { name: "Systems & Integrations", exact: true }).click();
        await page.getByRole("navigation", { name: "Systems & Integrations views" }).getByRole("link", { name: "Integrations", exact: true }).click();
        await page.getByRole("heading", { name: "Integrations", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByLabel("Display name").fill("Primary CRM PostgreSQL");
        await page.getByLabel(/Non-secret Edge reference pointer/i).fill("edge_secret://pilot-shadow/crm-pg-readonly");
        await page.getByRole("button", { name: /Save manifest \(unverified\)/i }).click();
        await page.getByText("Primary CRM PostgreSQL").first().waitFor({ state: "visible", timeout: 10_000 });
        await page.getByText("Unverified", { exact: true }).first().waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: "Run health check" }).click();
        await page.getByText("Healthy", { exact: true }).first().waitFor({ state: "visible", timeout: 10_000 });
        await page.screenshot({ path: join(evidenceDir, "integrations-registry.png"), fullPage: true });

        // Inspect upgraded Agents & Edge page (Slice 4)
        await nav.getByRole("link", { name: "Agents & Edge", exact: true }).click();
        await page.getByRole("heading", { name: "Agents & Edge", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.screenshot({ path: join(evidenceDir, "agents-edge.png"), fullPage: true });

        // Revoke Edge credential via confirmation dialog -> subsequent heartbeats rejected -> Overview reflects revoked state
        await nav.getByRole("link", { name: "Systems & Integrations", exact: true }).click();
        await page.screenshot({ path: join(evidenceDir, "systems-environments.png"), fullPage: true });
        await page.getByRole("button", { name: "Revoke", exact: true }).click();
        await page.getByLabel(/Audit Reason/i).fill("Rotate shadow Edge token");
        await page.getByRole("button", { name: "Revoke Credential" }).click();
        await page.getByText("Revoked", { exact: true }).first().waitFor({ state: "visible", timeout: 10_000 });
        await expect(edge.sendHeartbeat()).rejects.toThrow();

        await nav.getByRole("link", { name: "Overview", exact: true }).click();
        await page.getByText(/Credential expired or revoked/i).waitFor({ state: "visible", timeout: 10_000 });

        // Inspect live Alerts & Incidents (Slice 6): Edge is now revoked -> create edge_offline rule -> evaluate -> fires -> acknowledge -> promote to incident
        await nav.getByRole("link", { name: "Alerts & Incidents", exact: true }).click();
        await page.getByRole("heading", { name: "Alerts", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: /New alert rule/i }).click();
        await page.getByLabel("Rule name").fill("Edge gateway offline > 5m");
        await page.getByRole("button", { name: "Create alert rule" }).click();
        await page.getByRole("button", { name: /Evaluate rules/i }).click();
        await page.getByText("Edge gateway offline > 5m").first().waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: "Acknowledge" }).click();
        await page.getByText("Acknowledged", { exact: true }).first().waitFor({ state: "visible", timeout: 10_000 });
        await page.screenshot({ path: join(evidenceDir, "alerts-console.png"), fullPage: true });

        await page.getByRole("button", { name: "Promote to incident" }).click();
        await page.getByRole("heading", { name: "Incidents", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByLabel("Investigation note").fill("Verified revoked Edge credential during rotation test.");
        await page.getByRole("button", { name: "Add", exact: true }).click();
        await page.getByText("Verified revoked Edge credential during rotation test.").waitFor({ state: "visible", timeout: 10_000 });
        await page.screenshot({ path: join(evidenceDir, "incidents-console.png"), fullPage: true });
      } finally {
        local.close();
      }

      // 4. Deterministic Policy Simulation & Version History / Diff on /policies (Slice 5)
      await nav.getByRole("link", { name: "Policies", exact: true }).click();
      await page.getByRole("button", { name: /Simulate policy/i }).click();
      await page.getByText(/Decision: REQUIRE_APPROVAL/i).waitFor({ state: "visible", timeout: 10_000 });
      await page.screenshot({ path: join(evidenceDir, "policies-editor-simulator.png"), fullPage: true });
      await page.getByRole("button", { name: /Version History & Diff/i }).click();
      await page.getByText(/Signed Policy Version History/i).waitFor({ state: "visible", timeout: 10_000 });
      await page.screenshot({ path: join(evidenceDir, "policies-version-history.png"), fullPage: true });

      // 5. Usage & Billing clarity + Evidence & Audit (Slice 5) + Team & Access Console & Gate G7 boundary verification
      await nav.getByRole("link", { name: "Billing", exact: true }).click();
      await page.getByRole("heading", { name: /Usage & Billing/i }).waitFor({ state: "visible", timeout: 10_000 });
      await page.getByText(/DISABLED \(Shadow-Only Boundary\)/i).waitFor({ state: "visible" });

      await nav.getByRole("link", { name: "Evidence & Audit", exact: true }).click();
      await page.getByText(/Verification Boundary & Public-Key Trust Bootstrap/i).waitFor({ state: "visible", timeout: 10_000 });
      expect(await page.getByText(/--hmac-secret-file/i).count()).toBe(0);
      await page.getByRole("button", { name: "5 truths" }).first().click();
      await page.getByText("Evidence Assurance — Five Separate Truths").waitFor({ state: "visible", timeout: 10_000 });
      await page.screenshot({ path: join(evidenceDir, "evidence-verification.png"), fullPage: true });

      await nav.getByRole("link", { name: "Team & Access", exact: true }).click();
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
