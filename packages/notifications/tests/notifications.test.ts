import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EncryptedNotificationQueue,
  HttpRelayNotificationProvider,
  InMemoryNotificationProvider,
  renderInvitationEmail,
} from "../src/index.js";

describe("@handrail/notifications encrypted invitation delivery", () => {
  it("encrypts raw invitation tokens at rest, delivers once, and wipes ciphertext", async () => {
    let nowMs = Date.parse("2026-12-26T12:00:00.000Z");
    const rawToken = `hr_inv_${randomBytes(32).toString("hex")}`;
    const msg = renderInvitationEmail({
      invitationId: "inv-1",
      organizationName: "Acme Corp",
      recipientEmail: "Alice@Acme.Test",
      roles: ["reviewer", "auditor"],
      acceptBaseUrl: "https://console.handrail.example",
      rawToken,
      expiresAtIso: "2026-12-29T12:00:00.000Z",
    });

    expect(msg.to).toBe("alice@acme.test");
    expect(msg.textBody).toContain(`https://console.handrail.example/invitations/accept#token=${rawToken}`);

    const queue = new EncryptedNotificationQueue({
      keyId: "notif-k1",
      encryptionKey: randomBytes(32),
      defaultTtlMs: 10 * 60 * 1000,
      now: () => new Date(nowMs),
    });
    const env = queue.enqueueInvitation({ tenantId: "ten-1", message: msg });

    // Serialized envelope must never contain the raw token or email address in plaintext
    const serialized = JSON.stringify(env);
    expect(serialized).not.toContain(rawToken);
    expect(serialized).not.toContain("alice@acme.test");

    const provider = new InMemoryNotificationProvider(() => new Date(nowMs));
    const res = await queue.drainOnce(provider);
    expect(res.delivered).toHaveLength(1);
    expect(res.delivered[0].recipientDomain).toBe("acme.test");
    expect(JSON.stringify(res.delivered[0])).not.toContain(rawToken);
    expect(provider.sent).toHaveLength(1);

    // Ciphertext is wiped after one-time delivery
    const after = queue.listEnvelopes("ten-1")[0];
    expect(after.status).toBe("delivered");
    expect(after.ciphertextBase64).toBe("");

    // Expired envelope is never delivered and ciphertext is wiped
    const msg2 = renderInvitationEmail({
      invitationId: "inv-2",
      organizationName: "Acme Corp",
      recipientEmail: "bob@acme.test",
      roles: ["auditor"],
      acceptBaseUrl: "https://console.handrail.example",
      rawToken: `hr_inv_${randomBytes(32).toString("hex")}`,
      expiresAtIso: "2026-12-29T12:00:00.000Z",
    });
    queue.enqueueInvitation({ tenantId: "ten-1", message: msg2, ttlMs: 60_000 });
    nowMs += 120_000;
    const res2 = await queue.drainOnce(provider);
    expect(res2.expiredCount).toBe(1);
    expect(res2.delivered).toHaveLength(0);
    expect(provider.sent).toHaveLength(1);
  });

  it("rejects non-HTTPS invitation base URLs", () => {
    expect(() =>
      renderInvitationEmail({
        invitationId: "inv-http",
        organizationName: "Acme Corp",
        recipientEmail: "alice@acme.test",
        roles: ["auditor"],
        acceptBaseUrl: "http://evil.example",
        rawToken: `hr_inv_${randomBytes(32).toString("hex")}`,
        expiresAtIso: "2026-12-29T12:00:00.000Z",
      })
    ).toThrow(/HTTPS/);
  });

  it("enforces HTTPS + SSRF checks and HMAC signing on HttpRelayNotificationProvider", async () => {
    expect(
      () =>
        new HttpRelayNotificationProvider({
          endpointUrl: "http://relay.example/send",
          fromAddress: "no-reply@handrail.example",
        })
    ).toThrow(/HTTPS/);

    expect(
      () =>
        new HttpRelayNotificationProvider({
          endpointUrl: "https://127.0.0.1/send",
          fromAddress: "no-reply@handrail.example",
        })
    ).toThrow(/SSRF/);

    let capturedHeaders: Record<string, string> = {};
    const relay = new HttpRelayNotificationProvider({
      endpointUrl: "https://mail-relay.example/v1/send",
      fromAddress: "no-reply@handrail.example",
      apiKey: `rk_${randomBytes(16).toString("hex")}`,
      signingSecret: randomBytes(24).toString("hex"),
      fetchFn: async (_input, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(JSON.stringify({ id: "relay_msg_42" }), { status: 200 });
      },
    });

    const receipt = await relay.sendEmail({
      idempotencyKey: "invite:inv-relay-1",
      to: "ops@partner.example",
      subject: "Invitation",
      textBody: "Welcome",
    });
    expect(receipt.provider).toBe("https_email_relay");
    expect(receipt.messageId).toBe("relay_msg_42");
    expect(receipt.recipientDomain).toBe("partner.example");
    expect(capturedHeaders["idempotency-key"]).toBe("invite:inv-relay-1");
    expect(capturedHeaders["x-handrail-notification-signature"]).toMatch(/^[0-9a-f]{64}$/);
  });
});
