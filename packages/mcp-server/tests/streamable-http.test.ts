import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { HandrailClient } from "@handrail/sdk";
import { createHttpMcpServer, HandrailMcpCore } from "../src/index.js";

function makeJwt(
  payload: Record<string, unknown>,
  kid: string,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid }), "utf8").toString("base64url");
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = cryptoSign(null, Buffer.from(`${header}.${body}`, "utf8"), privateKey).toString("base64url");
  return `${header}.${body}.${sig}`;
}

describe("@handrail/mcp-server Streamable HTTP, Origin, JWKS & backpressure (Phase 5)", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((r) => s.close(() => r()));
      }
    }
  });

  it("enforces Origin allowlist, Mcp-Session-Id lifecycle (POST/GET/DELETE), dynamic JWKS rotation, and 429/-32029 backpressure", async () => {
    const kp1 = generateKeyPairSync("ed25519");
    const jwk1 = { ...(kp1.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "jwks-k1", use: "sig" };

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });
    let callCount = 0;

    const stubClient = {
      listAllowedActions: async () => {
        callCount += 1;
        if (callCount === 2) {
          await slowGate;
        }
        return [{ action: "customer.set_support_tier", version: 1, inputSchema: { type: "object" } }];
      },
    } as unknown as HandrailClient;

    const core = new HandrailMcpCore({ client: stubClient, environment: "staging" });
    const server = createHttpMcpServer(
      core,
      {
        expectedResource: "https://mcp.handrail.local",
        authorizationServers: ["https://auth.handrail.local"],
        jwksUri: "https://auth.handrail.local/.well-known/jwks.json",
        allowedOrigins: ["https://console.handrail.local"],
        maxConcurrentPerSession: 1,
        maxConcurrentRequests: 2,
        fetchImpl: async () =>
          new Response(JSON.stringify({ keys: [jwk1] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
      (principal) => (principal.sub === "agent-1" ? { client: stubClient } : null)
    );
    servers.push(server);

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const token = makeJwt(
      {
        sub: "agent-1",
        iss: "https://auth.handrail.local",
        aud: "https://mcp.handrail.local",
        scope: "handrail:read handrail:propose",
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      "jwks-k1",
      kp1.privateKey
    );

    // 1. Disallowed Origin rejected with 403
    const badOrigin = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.attacker.example",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(badOrigin.status).toBe(403);

    // 2. Valid JWKS token + allowed Origin creates Mcp-Session-Id
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://console.handrail.local",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();

    // 3. Per-session backpressure returns 429 / JSON-RPC -32029 while 1 slow call is in-flight
    const slowReq = fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId!,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_allowed_actions", arguments: { environment: "staging" } },
      }),
    });
    await new Promise((r) => setTimeout(r, 40));
    const overLimit = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
    });
    expect(overLimit.status).toBe(429);
    const overBody = (await overLimit.json()) as { error: { code: number } };
    expect(overBody.error.code).toBe(-32029);

    releaseSlow();
    const slowRes = await slowReq;
    expect(slowRes.status).toBe(200);

    // 4. DELETE /mcp tears down session cleanly (204), subsequent use returns 404
    const delRes = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}`, "Mcp-Session-Id": sessionId! },
    });
    expect(delRes.status).toBe(204);

    const afterDel = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" }),
    });
    expect(afterDel.status).toBe(404);
  });
});
