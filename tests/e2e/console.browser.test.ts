import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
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
    const browserErrors: string[] = [];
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
            if (path === "/auth/oidc/start" && upstreamRes.headers.location) {
              const authUrl = new URL(upstreamRes.headers.location);
              authNonce = authUrl.searchParams.get("nonce") ?? "";
              authChallenge = authUrl.searchParams.get("code_challenge") ?? "";
            }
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
        proxy.once("error", reject);
        proxy.listen(0, "127.0.0.1", () => resolveListen());
      });
      const proxyAddress = proxy.address();
      if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Could not resolve browser proxy port");
      const baseUrl = `http://127.0.0.1:${proxyAddress.port}`;
      const issuer = "https://idp.browser-e2e.test";
      const clientId = "handrail-browser-e2e";
      const redirectUri = `${baseUrl}/auth/oidc/callback`;

      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url === `${issuer}/jwks`) {
          return new Response(JSON.stringify({ keys: [publicJwk] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === `${issuer}/token`) {
          const form = new URLSearchParams(String(init?.body ?? ""));
          const verifier = form.get("code_verifier") ?? "";
          const computed = createHash("sha256").update(verifier, "ascii").digest("base64url");
          if (form.get("code") !== "browser-e2e-code" || computed !== authChallenge || !authNonce) {
            return new Response(JSON.stringify({ error: "invalid_grant" }), {
              status: 400,
              headers: { "content-type": "application/json" },
            });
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
          return new Response(JSON.stringify({ id_token: idToken }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      };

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
        fetchFn: mockFetch,
        now: () => harness.clock.nowMs(),
      };

      api = await buildControlPlaneApp({
        store: harness.store,
        service: harness.service,
        cookieSecret: "browser-e2e-cookie-secret-0123456789-abcdef",
        csrfSecret: "browser-e2e-csrf-secret-0123456789-abcdef",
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
      await page.route(`${issuer}/authorize**`, async (route: { request(): { url(): string }; fulfill(options: { status: number; contentType: string; body: string }): Promise<void> }) => {
        const authUrl = new URL(route.request().url());
        expect(authUrl.searchParams.get("response_type")).toBe("code");
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
        const redirect = new URL(authUrl.searchParams.get("redirect_uri") ?? "");
        redirect.searchParams.set("code", "browser-e2e-code");
        redirect.searchParams.set("state", authUrl.searchParams.get("state") ?? "");
        const redirectHref = redirect.toString().replaceAll("&", "&amp;").replaceAll('"', "&quot;");
        await route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><html><body><main><h1>Partner identity provider test</h1><a id="continue" href="${redirectHref}">Continue sign in</a></main></body></html>`,
        });
      });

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
      await new Promise<void>((resolveClose) => proxy.close(() => resolveClose()));
      await harness.cleanup();
      process.env.NODE_ENV = previousNodeEnv;
    }
  }, 60_000);
});
