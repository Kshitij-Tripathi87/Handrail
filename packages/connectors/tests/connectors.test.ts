import { describe, expect, it } from "vitest";
import { assertSafeConnectorUrl, HttpActionConnector, type ConnectorContext } from "../src/index.js";

const SAMPLE_CTX: ConnectorContext = {
  proposalId: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  environmentId: "33333333-3333-4333-8333-333333333333",
  actionName: "crm.set_tier",
  actionVersion: 1,
  requestDigest: "abc123",
  idempotencyKey: "idem-crm-1",
  parameters: { customer_id: "cus_101", support_tier: "priority" },
};

describe("@handrail/connectors HttpActionConnector", () => {
  it("blocks SSRF private/metadata IPs, non-HTTPS, and non-allowlisted hosts", async () => {
    await expect(assertSafeConnectorUrl("http://api.partner.example/x", ["api.partner.example"], false)).rejects.toThrow(
      /HTTPS/
    );
    await expect(assertSafeConnectorUrl("https://evil.example/x", ["api.partner.example"], false)).rejects.toThrow(
      /allowlist/
    );
    await expect(
      assertSafeConnectorUrl("https://169.254.169.254/latest/meta-data", ["169.254.169.254"], false)
    ).rejects.toThrow(/SSRF/);
    await expect(
      assertSafeConnectorUrl(
        "https://rebind.example/x",
        ["rebind.example"],
        false,
        (async () => [{ address: "10.0.0.5", family: 4 }]) as never
      )
    ).rejects.toThrow(/SSRF/);
  });

  it("performs preview -> precondition -> idempotent execute -> independent verify -> explicit compensation", async () => {
    const state: Record<string, unknown> = {
      customer_id: "cus_101",
      support_tier: "standard",
      email: "pii@example.com",
    };
    let lastIdempotencyKey: string | null = null;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (init?.method === "GET" && url.pathname === "/customers/cus_101") {
        return new Response(JSON.stringify(state), { status: 200 });
      }
      if (init?.method === "POST" && url.pathname === "/customers/cus_101/tier") {
        lastIdempotencyKey = headers.get("Idempotency-Key");
        state.support_tier = "priority";
        return new Response(JSON.stringify({ id: "ext-op-1" }), { status: 200 });
      }
      if (init?.method === "POST" && url.pathname === "/customers/cus_101/compensate") {
        state.support_tier = "standard";
        return new Response(JSON.stringify({ id: "ext-comp-1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const connector = new HttpActionConnector({
      name: "crm-http",
      baseUrl: "http://127.0.0.1:9999",
      allowedHosts: ["127.0.0.1"],
      allowLoopback: true,
      compensationMode: "compensating_action",
      redactFields: ["email"],
      readPathTemplate: (ctx) => `/customers/${String(ctx.parameters.customer_id)}`,
      executePathTemplate: (ctx) => `/customers/${String(ctx.parameters.customer_id)}/tier`,
      compensatePathTemplate: (ctx) => `/customers/${String(ctx.parameters.customer_id)}/compensate`,
      verifyPredicate: (ctx, obs) => obs.support_tier === ctx.parameters.support_tier,
      fetchImpl: fakeFetch,
    });

    const preview = await connector.preview(SAMPLE_CTX);
    expect(preview.ok).toBe(true);
    expect(preview.beforeState.email).toBe("[REDACTED]");
    expect(preview.redactedFields).toEqual(["email"]);

    const pre = await connector.checkPreconditions(SAMPLE_CTX, preview.targetDigest);
    expect(pre.ok).toBe(true);

    const exec = await connector.execute(SAMPLE_CTX);
    expect(exec.status).toBe("EXECUTED");
    expect(lastIdempotencyKey).toBe("idem-crm-1");

    const ver = await connector.verify(SAMPLE_CTX, exec);
    expect(ver.status).toBe("VERIFIED");

    const comp = await connector.compensate(SAMPLE_CTX, { support_tier: "standard" }, exec);
    expect(comp.status).toBe("COMPENSATED");
    expect(state.support_tier).toBe("standard");
  });

  it("refuses compensation when compensationMode='none' and marks upstream 5xx/timeouts as RECONCILIATION_REQUIRED", async () => {
    const connector = new HttpActionConnector({
      name: "email-irreversible",
      baseUrl: "http://127.0.0.1:9999",
      allowedHosts: ["127.0.0.1"],
      allowLoopback: true,
      compensationMode: "none",
      readPathTemplate: () => "/status",
      executePathTemplate: () => "/send",
      verifyPredicate: () => true,
      fetchImpl: async () => new Response(JSON.stringify({ err: "gateway timeout" }), { status: 504 }),
    });

    const exec = await connector.execute(SAMPLE_CTX);
    expect(exec.status).toBe("RECONCILIATION_REQUIRED");

    const comp = await connector.compensate(SAMPLE_CTX, {}, exec);
    expect(comp.status).toBe("COMPENSATION_NOT_SUPPORTED");
  });
});
