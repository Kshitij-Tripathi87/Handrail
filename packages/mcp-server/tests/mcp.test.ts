import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { HandrailClient } from "@handrail/sdk";
import {
  createHttpMcpServer,
  HandrailMcpCore,
  MCP_TOOL_NAMES,
  verifyPkceS256,
} from "../src/index.js";

function makeEdDsaJwt(payload: Record<string, unknown>, kid: string, privateKeyPem: string): string {
  const h = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign(null, Buffer.from(`${h}.${p}`, "utf8"), privateKeyPem).toString("base64url");
  return `${h}.${p}.${sig}`;
}

describe("@handrail/mcp-server", () => {
  let serverToClose: ReturnType<typeof createHttpMcpServer> | null = null;

  afterEach(async () => {
    if (serverToClose) {
      await new Promise<void>((resolve) => serverToClose?.close(() => resolve()));
      serverToClose = null;
    }
  });

  it("exposes strictly the 5 Handbook §7.4 tools and never exposes admin or SQL tools", async () => {
    const client = new HandrailClient({ baseUrl: "http://127.0.0.1:1", token: "hr_ag_k_x" });
    const core = new HandrailMcpCore({ client });

    const listResp = await core.handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (listResp?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(tools.map((t) => t.name)).not.toContain("approve");
    expect(tools.map((t) => t.name)).not.toContain("run_sql");
    expect(tools.map((t) => t.name)).not.toContain("publish_policy");

    const badCall = await core.handleRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "approve", arguments: {} },
    });
    expect(badCall?.error?.code).toBe(-32601);
  });

  it("verifies PKCE S256 and serves HTTP MCP with RFC 8707 WWW-Authenticate + EdDSA JWT", async () => {
    const verifier = "handrail_pkce_verifier_secret_value_0123456789abcdef";
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256(`${verifier}x`, challenge)).toBe(false);

    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/v1/allowed-actions")) {
        return new Response(
          JSON.stringify({ actions: [{ action: "customer.set_support_tier", version: 1, inputSchema: {} }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          proposal_id: "11111111-1111-4111-8111-111111111111",
          status: "PROPOSED",
          request_digest: "abc",
          duplicate: false,
        }),
        { status: 202, headers: { "Content-Type": "application/json" } }
      );
    };

    const sdkClient = new HandrailClient({
      baseUrl: "http://mock.handrail.local",
      token: "hr_ag_k_1",
      fetchImpl: mockFetch,
    });
    const core = new HandrailMcpCore({ client: sdkClient, environment: "staging" });

    const fixedNow = new Date("2026-12-25T10:00:00Z");
    const resourceUrl = "https://mcp.handrail.test";
    serverToClose = createHttpMcpServer(
      core,
      {
        expectedResource: resourceUrl,
        authorizationServers: ["https://auth.handrail.test"],
        publicKeysByKid: { "auth-k1": publicKey },
        now: () => fixedNow,
      },
      (principal) => (principal.sub === "agent-1" ? { client: sdkClient } : null)
    );

    await new Promise<void>((resolve) => serverToClose?.listen(0, "127.0.0.1", () => resolve()));
    const port = (serverToClose.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Protected resource metadata endpoint
    const metaRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
    expect(metaRes.status).toBe(200);
    expect((await metaRes.json()).resource).toBe(resourceUrl);

    // Unauthenticated POST -> 401 + RFC 8707 WWW-Authenticate
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("resource_metadata=");

    // Wrong audience JWT is rejected as an authentication failure (401)
    const expSec = Math.floor(fixedNow.getTime() / 1000) + 600;
    const wrongAudJwt = makeEdDsaJwt(
      { sub: "agent-1", iss: "https://auth.handrail.test", aud: "https://other.resource", scope: "handrail:read handrail:propose", exp: expSec },
      "auth-k1",
      privateKey
    );
    const wrongAud = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${wrongAudJwt}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(wrongAud.status).toBe(401);

    const wrongIssuerJwt = makeEdDsaJwt(
      { sub: "agent-1", iss: "https://evil.handrail.test", aud: resourceUrl, scope: "handrail:read handrail:propose", exp: expSec },
      "auth-k1",
      privateKey
    );
    const wrongIssuer = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${wrongIssuerJwt}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });
    expect(wrongIssuer.status).toBe(401);

    const unmappedJwt = makeEdDsaJwt(
      { sub: "unmapped-agent", iss: "https://auth.handrail.test", aud: resourceUrl, scope: "handrail:read", exp: expSec },
      "auth-k1",
      privateKey
    );
    const unmapped = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${unmappedJwt}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
    });
    expect(unmapped.status).toBe(403);

    // Valid RFC 8707 JWT -> 200 and proposes change via SDK
    const goodJwt = makeEdDsaJwt(
      { sub: "agent-1", iss: "https://auth.handrail.test", aud: resourceUrl, scope: "handrail:read handrail:propose", exp: expSec },
      "auth-k1",
      privateKey
    );
    const proposeRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${goodJwt}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "propose_change",
          arguments: {
            action_name: "customer.set_support_tier",
            environment: "staging",
            parameters: { customer_id: "cus_101", support_tier: "priority" },
            reason: "MCP call",
            mode: "shadow",
            idempotency_key: "mcp-k-1",
          },
        },
      }),
    });
    expect(proposeRes.status).toBe(200);
    const rpcBody = (await proposeRes.json()) as {
      result: { isError: boolean; structuredContent: { proposal_id: string } };
    };
    expect(rpcBody.result.isError).toBe(false);
    expect(rpcBody.result.structuredContent.proposal_id).toBe("11111111-1111-4111-8111-111111111111");
  });
});
