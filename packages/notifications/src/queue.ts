import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { NotificationDeliveryReceipt, NotificationProvider, OutboundEmailMessage } from "./provider.js";

/**
 * Encrypted one-time notification envelope queue (Master Plan §14).
 *
 * Security invariant:
 * - Raw invitation tokens and message bodies are encrypted at rest with AES-256-GCM
 *   bound to tenant/envelope AAD before queueing.
 * - Envelopes carry a short TTL and are purged immediately after delivery or expiry.
 * - Serialized queue records never expose plaintext tokens.
 */
export interface EncryptedNotificationEnvelope {
  id: string;
  tenantId: string;
  kind: "invitation";
  idempotencyKey: string;
  kid: string;
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  status: "pending" | "delivered" | "expired" | "failed";
  attempts: number;
  createdAt: string;
  expiresAt: string;
  deliveredAt: string | null;
  lastError: string | null;
}

export interface NotificationQueueOptions {
  keyId: string;
  encryptionKey: Buffer;
  defaultTtlMs?: number;
  maxAttempts?: number;
  now?: () => Date;
}

export class EncryptedNotificationQueue {
  private readonly envelopes = new Map<string, EncryptedNotificationEnvelope>();
  private readonly keyId: string;
  private readonly encryptionKey: Buffer;
  private readonly defaultTtlMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;

  private readonly maxEnvelopes: number;

  constructor(options: NotificationQueueOptions & { maxEnvelopes?: number }) {
    if (options.encryptionKey.length !== 32) {
      throw new Error("Notification encryptionKey must be 32 bytes (AES-256-GCM)");
    }
    this.keyId = options.keyId;
    this.encryptionKey = Buffer.from(options.encryptionKey);
    this.defaultTtlMs = options.defaultTtlMs ?? 15 * 60 * 1000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.maxEnvelopes = Math.max(10, options.maxEnvelopes ?? 10_000);
    this.now = options.now ?? (() => new Date());
  }

  private pruneCompletedIfNeeded(): void {
    if (this.envelopes.size <= this.maxEnvelopes) return;
    for (const [id, env] of this.envelopes.entries()) {
      if (this.envelopes.size <= this.maxEnvelopes) break;
      if (env.status !== "pending") {
        this.envelopes.delete(id);
      }
    }
  }

  private aad(id: string, tenantId: string, idempotencyKey: string): Buffer {
    return Buffer.from(`${id}:${tenantId}:${idempotencyKey}`, "utf8");
  }

  enqueueInvitation(params: {
    tenantId: string;
    message: OutboundEmailMessage;
    ttlMs?: number;
  }): EncryptedNotificationEnvelope {
    const id = randomUUID();
    const nowDate = this.now();
    const ttl = Math.min(this.defaultTtlMs, Math.max(1000, params.ttlMs ?? this.defaultTtlMs));
    const expiresAt = new Date(nowDate.getTime() + ttl).toISOString();

    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, iv);
    cipher.setAAD(this.aad(id, params.tenantId, params.message.idempotencyKey));
    const plaintext = Buffer.from(JSON.stringify(params.message), "utf8");
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope: EncryptedNotificationEnvelope = {
      id,
      tenantId: params.tenantId,
      kind: "invitation",
      idempotencyKey: params.message.idempotencyKey,
      kid: this.keyId,
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      ciphertextBase64: encrypted.toString("base64"),
      status: "pending",
      attempts: 0,
      createdAt: nowDate.toISOString(),
      expiresAt,
      deliveredAt: null,
      lastError: null,
    };
    this.envelopes.set(id, envelope);
    this.pruneCompletedIfNeeded();
    return { ...envelope };
  }

  listEnvelopes(tenantId?: string): EncryptedNotificationEnvelope[] {
    return [...this.envelopes.values()]
      .filter((e) => (tenantId ? e.tenantId === tenantId : true))
      .map((e) => ({ ...e }));
  }

  private decryptMessage(env: EncryptedNotificationEnvelope): OutboundEmailMessage {
    const decipher = createDecipheriv("aes-256-gcm", this.encryptionKey, Buffer.from(env.ivHex, "hex"));
    decipher.setAAD(this.aad(env.id, env.tenantId, env.idempotencyKey));
    decipher.setAuthTag(Buffer.from(env.authTagHex, "hex"));
    const buf = Buffer.concat([decipher.update(Buffer.from(env.ciphertextBase64, "base64")), decipher.final()]);
    return JSON.parse(buf.toString("utf8")) as OutboundEmailMessage;
  }

  /**
   * Worker delivery loop tick: expires stale envelopes and delivers pending envelopes once,
   * wiping ciphertext immediately upon terminal delivery or expiry.
   */
  async drainOnce(provider: NotificationProvider): Promise<{
    delivered: NotificationDeliveryReceipt[];
    expiredCount: number;
    failedCount: number;
  }> {
    const nowIso = this.now().toISOString();
    const delivered: NotificationDeliveryReceipt[] = [];
    let expiredCount = 0;
    let failedCount = 0;

    for (const env of this.envelopes.values()) {
      if (env.status !== "pending") continue;
      if (env.expiresAt <= nowIso) {
        env.status = "expired";
        env.ciphertextBase64 = "";
        expiredCount += 1;
        continue;
      }

      env.attempts += 1;
      try {
        const message = this.decryptMessage(env);
        const receipt = await provider.sendEmail(message);
        env.status = "delivered";
        env.deliveredAt = nowIso;
        // Wipe ciphertext after one-time delivery so raw token cannot be decrypted again.
        env.ciphertextBase64 = "";
        delivered.push(receipt);
      } catch (err) {
        env.lastError = err instanceof Error ? err.message : "Notification delivery failed";
        if (env.attempts >= this.maxAttempts) {
          env.status = "failed";
          env.ciphertextBase64 = "";
        }
        failedCount += 1;
      }
    }

    this.pruneCompletedIfNeeded();
    return { delivered, expiredCount, failedCount };
  }
}
