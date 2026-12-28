import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { buildControlPlaneApp, type OidcConfig } from "@handrail/control-plane-api";
import { createSqliteAdapter } from "@handrail/db-adapters";
import { EdgeGateway, EdgeLocalStore } from "@handrail/edge-gateway-core";
import { verifyOfflineBundle, type EvidenceBundleInput } from "@handrail/verify";
import { canonicalizeJson } from "@handrail/contracts";
import { createFullPilotHarness, createInjectEdgeClient, type FullPilotHarness } from "../support/integration-harness.js";
import { buildPythonQuickstart, buildTypeScriptQuickstart } from "../../apps/web/src/lib/sdkSnippets.js";

const ROOT = resolve(import.meta.dirname, "../..");
const runExec = promisify(execFile);

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = cryptoSign("sha256", Buffer.from(`${h}.${p}`, "utf8"), privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

function extractCookies(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("Issue #20 clean-tenant activation: live SDK snippets, Edge lifecycle, zero shadow writes & offline evidence verification", () => {
  let h: FullPilotHarness | null = null;
  let api: Awaited<ReturnType<typeof buildControlPlaneApp>> | null = null;

  afterEach(async () => {
    if (api) {
      await api.close().catch(() => undefined);
      api = null;
    }
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("executes generated TypeScript and Python quickstart snippets against live Fastify CP, verifies shadow preview, idempotency, Edge expiry/revocation, and offline bundle integrity", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    h = await createFullPilotHarness("issue20-activation");

    const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const publicJwk = {
      ...(idpKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "act-idp-k1",
      use: "sig",
      alg: "RS256",
    };
    const issuer = "https://idp.activation.example";
    const clientId = "handrail-activation";
    let capturedNonce = "";
    let capturedChallenge = "";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
          }),
          { status: 200 }
        );
      }
      if (url === `${issuer}/jwks`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
      }
      if (url === `${issuer}/token`) {
        const params = new URLSearchParams(String(init?.body ?? ""));
        const challenge = createHash("sha256")
          .update(params.get("code_verifier") ?? "", "ascii")
          .digest("base64url");
        if (challenge !== capturedChallenge) return new Response("bad", { status: 400 });
        const nowSec = Math.floor(h!.clock.nowMs() / 1000);
        const token = signJwt(
          { alg: "RS256", typ: "JWT", kid: "act-idp-k1" },
          {
            iss: issuer,
            sub: "clean-founder@veridian.test",
            email: "clean-founder@veridian.test",
            email_verified: true,
            aud: clientId,
            nonce: capturedNonce,
            iat: nowSec,
            exp: nowSec + 300,
            auth_time: nowSec,
            amr: ["pwd", "mfa"],
          },
          idpKeys.privateKey
        );
        return new Response(JSON.stringify({ id_token: token }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const oidc: OidcConfig = {
      issuer,
      clientId,
      redirectUri: "https://console.handrail.example/auth/oidc/callback",
      tenantId: h.tenantAId,
      allowOrganizationAdministration: true,
      allowProductionApprovals: false,
      maxMfaAgeSeconds: 900,
      fetchFn: mockFetch,
      now: () => h!.clock.nowMs(),
    };

    api = await buildControlPlaneApp({
      store: h.store,
      service: h.service,
      cookieSecret: randomBytes(24).toString("hex"),
      csrfSecret: randomBytes(24).toString("hex"),
      oidc,
      logger: false,
    });

    const baseUrl = await api.listen({ host: "127.0.0.1", port: 0 });
    const localEdgeStore = new EdgeLocalStore(":memory:");

    try {
      // 1. First-login OIDC PKCE -> unbound identity -> provision clean org
      const start = await api.inject({ method: "GET", url: "/auth/oidc/start" });
      const authUrl = new URL(start.headers.location as string);
      const txCookie = extractCookies(start.headers["set-cookie"]);
      capturedNonce = authUrl.searchParams.get("nonce") ?? "";
      capturedChallenge = authUrl.searchParams.get("code_challenge") ?? "";

      const cb = await api.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=code-1&state=${encodeURIComponent(authUrl.searchParams.get("state") ?? "")}`,
        headers: { cookie: txCookie, accept: "application/json" },
      });
      expect(cb.statusCode).toBe(200);
      expect(cb.json().tenant_id).toBeNull();

      const sessCookie = extractCookies(cb.headers["set-cookie"]);
      const csrfRes = await api.inject({ method: "GET", url: "/auth/csrf", headers: { cookie: sessCookie } });
      const csrfCookie = extractCookies(csrfRes.headers["set-cookie"]);
      const csrfToken = (csrfRes.json() as { csrfToken: string }).csrfToken;
      const unboundCookie = [sessCookie, csrfCookie].filter(Boolean).join("; ");

      const createOrg = await api.inject({
        method: "POST",
        url: "/v1/organizations",
        headers: { cookie: unboundCookie, "x-csrf-token": csrfToken },
        payload: { name: "Veridian Activation Org", region: "us-east-1", retention_days: 90 },
      });
      expect(createOrg.statusCode).toBe(201);
      const orgBody = createOrg.json() as {
        organization: { tenant_id: string };
        default_environment: { id: string; name: string; write_enabled: boolean };
      };
      expect(orgBody.default_environment.name).toBe("pilot-shadow");
      expect(orgBody.default_environment.write_enabled).toBe(false);

      const boundCookie = [extractCookies(createOrg.headers["set-cookie"]), csrfCookie].filter(Boolean).join("; ");

      // 2. Enroll Edge (1-day TTL) -> confirm 0 gateways until real heartbeat -> reject expired -> accept valid heartbeat
      const enrollRes = await api.inject({
        method: "POST",
        url: `/v1/environments/${orgBody.default_environment.id}/edges/enroll`,
        headers: { cookie: boundCookie, "x-csrf-token": csrfToken },
        payload: { edge_name: "edge-veridian-01", shadow_only: true, ttl_days: 1 },
      });
      expect(enrollRes.statusCode).toBe(201);
      const { edge: cred, enrollment_env: vars, token: edgeToken } = enrollRes.json() as {
        edge: { id: string; edge_id: string; environment_id: string; expires_at: string };
        enrollment_env: Record<string, string>;
        token: string;
      };

      const preHbEdges = await api.inject({ method: "GET", url: "/v1/edges", headers: { cookie: boundCookie } });
      expect(preHbEdges.json().credentials).toHaveLength(1);
      // Enrolled gateway row may exist with null last_heartbeat_at; MUST NOT show a heartbeat before real Edge check-in
      const preGateways = preHbEdges.json().gateways as Array<{ last_heartbeat_at: string | null }>;
      expect(preGateways.every((g) => g.last_heartbeat_at === null)).toBe(true);

      const edge = new EdgeGateway({
        config: {
          edgeId: cred.edge_id,
          tenantId: vars.HANDRAIL_TENANT_ID,
          environmentId: cred.environment_id,
          environmentName: vars.HANDRAIL_ENVIRONMENT_NAME,
          shadowOnly: true,
          policyBundleMaxAgeSeconds: 300,
          undoWindowSeconds: 3600,
          preimageKeyId: h.preimageKeyId,
          preimageKeysById: h.preimageKeysById,
        },
        client: createInjectEdgeClient(() => api!, edgeToken, vars.HANDRAIL_TENANT_ID, cred.environment_id),
        adapters: { crm_primary: createSqliteAdapter(h.targetHandle.db) },
        localStore: localEdgeStore,
        now: () => h!.clock.nowDate(),
      });
      await edge.refreshBundle();

      // Expired check-in MUST fail
      const savedTime = h.clock.nowIso();
      h.clock.setIso(cred.expires_at);
      await expect(edge.sendHeartbeat()).rejects.toThrow();
      h.clock.setIso(savedTime);

      // Valid heartbeat succeeds and populates gateways list
      await edge.sendHeartbeat();
      const postHbEdges = await api.inject({ method: "GET", url: "/v1/edges", headers: { cookie: boundCookie } });
      expect(postHbEdges.json().gateways).toHaveLength(1);
      expect(postHbEdges.json().gateways[0].last_heartbeat_at).toBeTruthy();

      // 3. Register shadow agent (tampered request asks for 'apply' -> server clamps to ['propose', 'read'])
      const regAgent = await api.inject({
        method: "POST",
        url: "/v1/agents",
        headers: { cookie: boundCookie, "x-csrf-token": csrfToken },
        payload: {
          client_id: "veridian-triage-agent",
          environment_id: orgBody.default_environment.id,
          scopes: ["propose", "read", "apply"],
          ttl_days: 30,
        },
      });
      expect(regAgent.statusCode).toBe(201);
      const { agent, token: agentToken } = regAgent.json() as { agent: { scopes: string[] }; token: string };
      expect(agent.scopes).toEqual(["propose", "read"]);

      // 4. Execute exact TypeScript and Python snippets from sdkSnippets.ts against live Fastify CP
      const tsCode = buildTypeScriptQuickstart({ baseUrl, environmentName: "pilot-shadow", mode: "shadow" });
      const pyCode = buildPythonQuickstart({ baseUrl, environmentName: "pilot-shadow", mode: "shadow" });
      expect(tsCode).not.toContain(agentToken);
      expect(pyCode).not.toContain(agentToken);

      const beforeRows = h.queryTarget("SELECT * FROM customers WHERE customer_id = ?", ["cus_101"]);
      expect(beforeRows).toHaveLength(1);

      const env = {
        ...process.env,
        HANDRAIL_TOKEN: agentToken,
        HANDRAIL_CUSTOMER_ID: "cus_101",
        PYTHONPATH: resolve(ROOT, "packages/sdk-python/src"),
        NO_PROXY: "127.0.0.1,localhost",
        HTTP_PROXY: "",
        HTTPS_PROXY: "",
        http_proxy: "",
        https_proxy: "",
      };

      const tsOut = await runExec(process.execPath, ["--input-type=module", "--eval", tsCode], {
        cwd: resolve(ROOT, "tests"),
        env,
      });
      const proposalId = tsOut.stdout.trim();
      expect(proposalId).toMatch(/^[0-9a-f-]{36}$/);

      // Running Python snippet with same idempotency key returns identical proposal ID
      const pyOut = await runExec("python", ["-c", pyCode], { env });
      expect(pyOut.stdout.trim()).toBe(proposalId);

      // Edge polls and executes shadow preview with ZERO target mutations & ZERO receipts
      expect(await edge.pollOnce()).toBe(true);
      expect(h.queryTarget("SELECT * FROM customers WHERE customer_id = ?", ["cus_101"])).toEqual(beforeRows);
      expect(h.queryTarget("SELECT * FROM handrail_execution_receipt")).toHaveLength(0);

      // 5. Verify agent cannot call human approval endpoint or apply endpoint
      const agentApprove = await api.inject({
        method: "POST",
        url: `/v1/change-proposals/${proposalId}/approve`,
        headers: { authorization: `Bearer ${agentToken}` },
        payload: { preview_digest: "x", policy_version: 1, reason: "self-approve attempt" },
      });
      expect(agentApprove.statusCode).toBeGreaterThanOrEqual(401);

      const agentApply = await api.inject({
        method: "POST",
        url: `/v1/change-proposals/${proposalId}/apply`,
        headers: { authorization: `Bearer ${agentToken}` },
      });
      expect(agentApply.statusCode).toBe(403);

      // 6. Inspect proposal & events, construct portable bundle, and verify with @handrail/verify
      const [detailRes, eventsRes] = await Promise.all([
        api.inject({ method: "GET", url: `/v1/change-proposals/${proposalId}`, headers: { cookie: boundCookie } }),
        api.inject({ method: "GET", url: `/v1/change-proposals/${proposalId}/events`, headers: { cookie: boundCookie } }),
      ]);
      expect(detailRes.statusCode).toBe(200);
      expect(eventsRes.statusCode).toBe(200);
      const detail = detailRes.json();
      const evBody = eventsRes.json();
      expect(detail.proposal.preview_digest).toBeTruthy();
      expect(evBody.chain_valid.valid).toBe(true);

      const contents = {
        proposal: {
          id: detail.proposal.id,
          action: `${detail.proposal.action_name}@${detail.proposal.action_version}`,
          environment: detail.environment.name,
          mode: detail.proposal.mode,
          status: detail.proposal.status,
          request_digest: detail.proposal.request_digest,
          preview_digest: detail.proposal.preview_digest,
          policy_version: detail.proposal.policy_version,
        },
        approval: null,
        execution_receipts: detail.executions,
        verification: detail.attempts,
        events: evBody.events,
      };
      const sha256 = createHash("sha256").update(canonicalizeJson(contents), "utf8").digest("hex");
      const bundle = { ...contents, manifest: { version: 1, proposal_id: proposalId, sha256 } };

      const verified = verifyOfflineBundle({ bundle: bundle as unknown as EvidenceBundleInput });
      expect(verified.ok).toBe(true);
      expect(verified.manifest_status).toBe("valid");
      expect(verified.aggregates[0].checkpoint_status).toBe("not_provided");

      // Corrupted bundle rejected
      const tampered = verifyOfflineBundle({
        bundle: { ...bundle, proposal: { ...bundle.proposal, status: "APPLIED" } } as unknown as EvidenceBundleInput,
      });
      expect(tampered.ok).toBe(false);
      expect(tampered.manifest_status).toBe("invalid");

      // 7. Revoke Edge credential -> subsequent heartbeat fails immediately
      const revokeRes = await api.inject({
        method: "POST",
        url: `/v1/edges/${cred.id}/revoke`,
        headers: { cookie: boundCookie, "x-csrf-token": csrfToken },
        payload: { reason: "Rotate credential" },
      });
      expect(revokeRes.statusCode).toBe(200);
      await expect(edge.sendHeartbeat()).rejects.toThrow();
    } finally {
      localEdgeStore.close();
      process.env.NODE_ENV = prevNodeEnv;
    }
  }, 45_000);
});
