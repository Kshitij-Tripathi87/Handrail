import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EncryptedNotificationQueue,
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
});
