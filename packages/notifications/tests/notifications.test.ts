import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EncryptedNotificationQueue,
  HttpRelayNotificationProvider,
  InMemoryNotificationProvider,
  renderInvitationEmail,
  type NotificationProvider,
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
    const env = await queue.enqueueInvitation({ tenantId: "ten-1", message: msg });

    // Serialized envelope must never contain the raw token or email address in plaintext
    const serialized = JSON.stringify(env);
    expect(serialized).not.toContain(rawToken);
    expect(serialized).not.toContain("alice@acme.test");

    // Duplicate enqueue with same (tenantId, idempotencyKey) returns existing envelope
    const dupEnv = await queue.enqueueInvitation({ tenantId: "ten-1", message: msg });
    expect(dupEnv.id).toBe(env.id);
    expect(await queue.listEnvelopes("ten-1")).toHaveLength(1);

    const provider = new InMemoryNotificationProvider(() => new Date(nowMs));
    const res = await queue.drainOnce(provider);
    expect(res.delivered).toHaveLength(1);
    expect(res.delivered[0].recipientDomain).toBe("acme.test");
    expect(JSON.stringify(res.delivered[0])).not.toContain(rawToken);
    expect(provider.sent).toHaveLength(1);

    // Ciphertext is wiped after one-time delivery
    const after = (await queue.listEnvelopes("ten-1"))[0];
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
    await queue.enqueueInvitation({ tenantId: "ten-1", message: msg2, ttlMs: 60_000 });
    nowMs += 120_000;
    const res2 = await queue.drainOnce(provider);
    expect(res2.expiredCount).toBe(1);
    expect(res2.delivered).toHaveLength(0);
    expect(provider.sent).toHaveLength(1);
    const expired = (await queue.listEnvelopes("ten-1")).find((e) => e.idempotencyKey === msg2.idempotencyKey);
    expect(expired?.status).toBe("expired");
    expect(expired?.ciphertextBase64).toBe("");
  });

  it("supports key rotation, timeout retry with identical idempotency key, error redaction, and lease recovery", async () => {
    let nowMs = Date.parse("2026-12-26T12:00:00.000Z");
    const key1 = randomBytes(32);
    const key2 = randomBytes(32);
    const rawToken = `hr_inv_${randomBytes(32).toString("hex")}`;

    // Share one underlying in-memory store across simulated process rotation
    const queueV1 = new EncryptedNotificationQueue({
      keyId: "notif-k1",
      encryptionKey: key1,
      retryBaseDelayMs: 5_000,
      maxAttempts: 2,
      now: () => new Date(nowMs),
    });
    const msg = renderInvitationEmail({
      invitationId: "inv-rot-1",
      organizationName: "Acme Corp",
      recipientEmail: "rot@acme.test",
      roles: ["reviewer"],
      acceptBaseUrl: "https://console.handrail.example",
      rawToken,
      expiresAtIso: "2026-12-29T12:00:00.000Z",
    });
    const queued = await queueV1.enqueueInvitation({ tenantId: "ten-rot", message: msg });
    expect(queued.kid).toBe("notif-k1");

    // Provider times out first attempt and leaks raw token in exception string
    const seenKeys: string[] = [];
    let shouldFail = true;
    const flakyProvider: NotificationProvider = {
      name: "flaky_relay",
      async sendEmail(m) {
        seenKeys.push(m.idempotencyKey);
        if (shouldFail) {
          throw new Error(`Gateway timeout delivering Bearer secret-xyz ${rawToken}`);
        }
        return {
          provider: "flaky_relay",
          messageId: "ok-1",
          idempotencyKey: m.idempotencyKey,
          acceptedAt: new Date(nowMs).toISOString(),
          recipientDomain: "acme.test",
        };
      },
    };

    const failTick = await queueV1.drainOnce(flakyProvider);
    expect(failTick.delivered).toHaveLength(0);
    expect(failTick.retriedCount).toBe(1);

    const afterFail = (await queueV1.listEnvelopes("ten-rot"))[0];
    expect(afterFail.status).toBe("pending");
    expect(afterFail.attempts).toBe(1);
    expect(afterFail.ciphertextBase64.length).toBeGreaterThan(0);
    expect(afterFail.lastError).not.toContain(rawToken);
    expect(afterFail.lastError).not.toContain("secret-xyz");
    expect(afterFail.lastError).toContain("[REDACTED_TOKEN]");

    // Backoff prevents immediate retry
    const earlyTick = await queueV1.drainOnce(flakyProvider);
    expect(earlyTick.delivered).toHaveLength(0);
    expect(seenKeys).toHaveLength(1);

    // Retry succeeds after backoff with the exact same idempotencyKey
    nowMs += 6_000;
    shouldFail = false;
    const okTick = await queueV1.drainOnce(flakyProvider);
    expect(okTick.delivered).toHaveLength(1);
    expect(seenKeys).toEqual([msg.idempotencyKey, msg.idempotencyKey]);
    expect((await queueV1.listEnvelopes("ten-rot"))[0].ciphertextBase64).toBe("");

    // Unknown kid fails cleanly into terminal 'failed' after maxAttempts and wipes ciphertext
    const storeBacked = (queueV1 as unknown as { store: ConstructorParameters<typeof EncryptedNotificationQueue>[0]["store"] }).store;
    const queueV2MissingOld = new EncryptedNotificationQueue({
      keyId: "notif-k2",
      encryptionKey: key2,
      store: storeBacked,
      retryBaseDelayMs: 1_000,
      maxAttempts: 1,
      now: () => new Date(nowMs),
    });
    const oldToken = `hr_inv_${randomBytes(32).toString("hex")}`;
    await queueV1.enqueueInvitation({
      tenantId: "ten-rot",
      message: renderInvitationEmail({
        invitationId: "inv-missing-k1",
        organizationName: "Acme Corp",
        recipientEmail: "old@acme.test",
        roles: ["auditor"],
        acceptBaseUrl: "https://console.handrail.example",
        rawToken: oldToken,
        expiresAtIso: "2026-12-29T12:00:00.000Z",
      }),
    });
    const missingKeyTick1 = await queueV2MissingOld.drainOnce(flakyProvider);
    expect(missingKeyTick1.retriedCount).toBe(1);
    nowMs += 6_000;
    const missingKeyTick2 = await queueV2MissingOld.drainOnce(flakyProvider);
    expect(missingKeyTick2.failedCount).toBe(1);
    const failedEnv = (await queueV2MissingOld.listEnvelopes("ten-rot")).find(
      (e) => e.idempotencyKey === "invite:inv-missing-k1"
    );
    expect(failedEnv?.status).toBe("failed");
    expect(failedEnv?.ciphertextBase64).toBe("");
    expect(failedEnv?.lastError).toContain("Unknown notification encryption key id");

    // Lease expiry recovery after simulated worker crash before delivery ack
    const leaseEnv = await queueV1.enqueueInvitation({
      tenantId: "ten-rot",
      message: renderInvitationEmail({
        invitationId: "inv-lease-1",
        organizationName: "Acme Corp",
        recipientEmail: "lease@acme.test",
        roles: ["auditor"],
        acceptBaseUrl: "https://console.handrail.example",
        rawToken: `hr_inv_${randomBytes(32).toString("hex")}`,
        expiresAtIso: "2026-12-29T12:00:00.000Z",
      }),
    });
    const crashedClaim = await storeBacked!.claimNotificationEnvelopes({
      tenantId: "ten-rot",
      nowIso: new Date(nowMs).toISOString(),
      leaseId: "crashed-worker-lease",
      leaseExpiresAtIso: new Date(nowMs + 1_000).toISOString(),
      limit: 5,
    });
    expect(crashedClaim.claimed.map((e) => e.id)).toContain(leaseEnv.id);
    // Advance clock past crashed lease expiry; queueV2WithPrev takes over and delivers once
    nowMs += 2_000;

    // With previousKeys supplied, queueV2 decrypts and delivers both pending notif-k1 envelopes seamlessly
    const queueV2WithPrev = new EncryptedNotificationQueue({
      keyId: "notif-k2",
      encryptionKey: key2,
      previousKeys: { "notif-k1": key1 },
      store: storeBacked,
      now: () => new Date(nowMs),
    });
    const oldEnv = await queueV1.enqueueInvitation({
      tenantId: "ten-rot",
      message: renderInvitationEmail({
        invitationId: "inv-rot-ok",
        organizationName: "Acme Corp",
        recipientEmail: "ok@acme.test",
        roles: ["auditor"],
        acceptBaseUrl: "https://console.handrail.example",
        rawToken: `hr_inv_${randomBytes(32).toString("hex")}`,
        expiresAtIso: "2026-12-29T12:00:00.000Z",
      }),
    });
    expect(oldEnv.kid).toBe("notif-k1");
    const rotTick = await queueV2WithPrev.drainOnce(flakyProvider);
    expect(rotTick.delivered).toHaveLength(2);
    expect(rotTick.delivered.map((r) => r.idempotencyKey).sort()).toEqual([
      "invite:inv-lease-1",
      "invite:inv-rot-ok",
    ]);
  });

  it("refuses implicit in-memory store when NODE_ENV=production", () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(
        () =>
          new EncryptedNotificationQueue({
            keyId: "notif-k1",
            encryptionKey: randomBytes(32),
          })
      ).toThrow(/durable store/);
    } finally {
      process.env.NODE_ENV = prev;
    }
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
