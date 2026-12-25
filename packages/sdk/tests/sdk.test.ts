import { afterEach, describe, expect, it, vi } from "vitest";
import { HandrailClient, HandrailSdkError, isHandrailSdkError } from "../src/index.js";

describe("@handrail/sdk", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends Idempotency-Key to /v1/change-proposals and parses 409 IDEMPOTENCY_CONFLICT", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: "Key reused with different payload",
            request_id: "req-123",
          },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      )
    );

    const client = new HandrailClient({ baseUrl: "http://localhost:3000", token: "hr_ag_k_secret" });

    try {
      await client.proposeChange(
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "upgrade",
          mode: "shadow",
        },
        { idempotencyKey: "idem-1" }
      );
      expect.unreachable("Should have thrown HandrailSdkError");
    } catch (err) {
      expect(isHandrailSdkError(err)).toBe(true);
      if (err instanceof HandrailSdkError) {
        expect(err.code).toBe("IDEMPOTENCY_CONFLICT");
        expect(err.status).toBe(409);
        expect(err.requestId).toBe("req-123");
      }
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:3000/v1/change-proposals");
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("idem-1");
  });

  it("exposes no human approval or policy mutation methods on the agent SDK", () => {
    const client = new HandrailClient({ baseUrl: "http://localhost:3000", token: "hr_ag_k_secret" });
    const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(client));
    expect(proto).not.toContain("approve");
    expect(proto).not.toContain("reject");
    expect(proto).not.toContain("publishPolicy");
    expect(proto).not.toContain("setKillSwitch");
  });
});
