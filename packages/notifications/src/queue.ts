import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import {
  NotificationDeliveryAmbiguousError,
  type NotificationDeliveryReceipt,
  type NotificationProvider,
  type OutboundEmailMessage,
} from "./provider.js";

/**
 * Durable encrypted one-time notification envelope queue (Master Plan §14, D-02).
 *
 * Security invariants:
 * - Raw invitation tokens and message bodies are encrypted at rest with AES-256-GCM
 *   bound to `(id, tenantId, idempotencyKey)` AAD before persisting.
 * - Multi-key decryption keyring (`keyId` + optional `previousKeys`) supports
 *   zero-downtime key rotation across pending envelopes and process restarts.
 * - Envelopes carry an idempotency key unique per tenant, atomic lease claims,
 *   bounded exponential backoff on transient failures/timeouts, and keep
 *   ciphertext intact until terminal delivery, expiry, or max-attempt failure,
 *   at which point ciphertext is immediately wiped (`""`).
 * - Serialized records and sanitized error strings never expose plaintext tokens.
 */
export type NotificationEnvelopeStatus =
  | "pending"
  | "sending"
  | "delivery_unknown"
  | "delivered"
  | "expired"
  | "failed";

export interface EncryptedNotificationEnvelope {
  id: string;
  tenantId: string;
  kind: "invitation";
  idempotencyKey: string;
  kid: string;
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  status: NotificationEnvelopeStatus;
  attempts: number;
  maxAttempts: number;
  leaseId: string | null;
  leaseExpiresAt: string | null;
  nextAttemptAt: string;
  createdAt: string;
  expiresAt: string;
  deliveredAt: string | null;
  providerMessageId?: string | null;
  lastError: string | null;
}

export interface DurableNotificationStore {
  listActiveTenantIds(): Promise<string[]>;
  enqueueNotificationEnvelope(
    envelope: EncryptedNotificationEnvelope
  ): Promise<{ envelope: EncryptedNotificationEnvelope; duplicate: boolean }>;
  claimNotificationEnvelopes(params: {
    tenantId: string;
    nowIso: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    limit: number;
  }): Promise<{ claimed: EncryptedNotificationEnvelope[]; expiredCount: number; failedCount: number }>;
  markNotificationDelivered(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    deliveredAtIso: string;
    providerMessageId?: string | null;
  }): Promise<boolean>;
  markNotificationExpired(params: {
    tenantId: string;
    id: string;
    leaseId: string;
  }): Promise<boolean>;
  markNotificationDeliveryUnknown?(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<boolean>;
  markNotificationRetryOrFailed(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<"pending" | "failed" | null>;
  listNotificationEnvelopes(tenantId: string, limit?: number): Promise<EncryptedNotificationEnvelope[]>;
}

export interface NotificationQueueOptions {
  keyId: string;
  encryptionKey: Buffer;
  previousKeys?: Record<string, Buffer>;
  store?: DurableNotificationStore;
  allowInMemoryStore?: boolean;
  defaultTtlMs?: number;
  maxAttempts?: number;
  leaseDurationMs?: number;
  retryBaseDelayMs?: number;
  batchSize?: number;
  maxEnvelopes?: number;
  now?: () => Date;
}

const KEY_ID_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;

export function sanitizeNotificationError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "Notification delivery failed";
  return raw
    .replace(/hr_inv_[0-9a-zA-Z_-]+/g, "[REDACTED_TOKEN]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/#token=\S+/gi, "#token=[REDACTED]")
    .replace(/([?&]token=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240) || "Notification delivery failed";
}

class InMemoryNotificationStore implements DurableNotificationStore {
  private readonly byId = new Map<string, EncryptedNotificationEnvelope>();
  private readonly idByTenantKey = new Map<string, string>();
  private readonly tenants = new Set<string>();
  private readonly maxEnvelopes: number;

  constructor(maxEnvelopes: number) {
    this.maxEnvelopes = Math.max(10, maxEnvelopes);
  }

  private dedupeKey(tenantId: string, idempotencyKey: string): string {
    return `${tenantId}\0${idempotencyKey}`;
  }

  private pruneCompletedIfNeeded(): void {
    if (this.byId.size <= this.maxEnvelopes) return;
    for (const [id, env] of this.byId.entries()) {
      if (this.byId.size <= this.maxEnvelopes) break;
      if (env.status === "delivered" || env.status === "expired" || env.status === "failed") {
        this.byId.delete(id);
        this.idByTenantKey.delete(this.dedupeKey(env.tenantId, env.idempotencyKey));
      }
    }
  }

  async listActiveTenantIds(): Promise<string[]> {
    return [...this.tenants];
  }

  async enqueueNotificationEnvelope(
    envelope: EncryptedNotificationEnvelope
  ): Promise<{ envelope: EncryptedNotificationEnvelope; duplicate: boolean }> {
    const dk = this.dedupeKey(envelope.tenantId, envelope.idempotencyKey);
    const existingId = this.idByTenantKey.get(dk);
    if (existingId) {
      const existing = this.byId.get(existingId);
      if (existing) return { envelope: { ...existing }, duplicate: true };
    }
    const copy: EncryptedNotificationEnvelope = { ...envelope };
    this.byId.set(copy.id, copy);
    this.idByTenantKey.set(dk, copy.id);
    this.tenants.add(copy.tenantId);
    this.pruneCompletedIfNeeded();
    return { envelope: { ...copy }, duplicate: false };
  }

  async claimNotificationEnvelopes(params: {
    tenantId: string;
    nowIso: string;
    leaseId: string;
    leaseExpiresAtIso: string;
    limit: number;
  }): Promise<{ claimed: EncryptedNotificationEnvelope[]; expiredCount: number; failedCount: number }> {
    let expiredCount = 0;
    let failedCount = 0;
    const claimed: EncryptedNotificationEnvelope[] = [];

    const rows = [...this.byId.values()]
      .filter((e) => e.tenantId === params.tenantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    for (const env of rows) {
      const isLeaseExpired = env.status === "sending" && env.leaseExpiresAt !== null && env.leaseExpiresAt <= params.nowIso;
      const isDeliveryUnknownDue = env.status === "delivery_unknown" && env.nextAttemptAt <= params.nowIso;
      if ((env.status === "pending" || env.status === "delivery_unknown" || isLeaseExpired) && env.expiresAt <= params.nowIso) {
        env.status = "expired";
        env.ciphertextBase64 = "";
        env.leaseId = null;
        env.leaseExpiresAt = null;
        expiredCount += 1;
        continue;
      }
      if (isLeaseExpired && env.attempts >= env.maxAttempts) {
        env.status = "failed";
        env.ciphertextBase64 = "";
        env.leaseId = null;
        env.leaseExpiresAt = null;
        env.lastError = env.lastError ?? "Delivery lease expired after maximum attempts";
        failedCount += 1;
        continue;
      }
      if (claimed.length >= params.limit) continue;
      const isDuePending = env.status === "pending" && env.nextAttemptAt <= params.nowIso;
      if ((isDuePending || isLeaseExpired || isDeliveryUnknownDue) && env.attempts < env.maxAttempts) {
        env.status = "sending";
        env.leaseId = params.leaseId;
        env.leaseExpiresAt = params.leaseExpiresAtIso;
        env.attempts += 1;
        claimed.push({ ...env });
      }
    }
    this.pruneCompletedIfNeeded();
    return { claimed, expiredCount, failedCount };
  }

  async markNotificationDelivered(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    deliveredAtIso: string;
    providerMessageId?: string | null;
  }): Promise<boolean> {
    const env = this.byId.get(params.id);
    if (!env || env.tenantId !== params.tenantId || env.status !== "sending" || env.leaseId !== params.leaseId) {
      return false;
    }
    env.status = "delivered";
    env.deliveredAt = params.deliveredAtIso;
    env.providerMessageId = params.providerMessageId ?? env.providerMessageId ?? null;
    env.ciphertextBase64 = "";
    env.leaseId = null;
    env.leaseExpiresAt = null;
    this.pruneCompletedIfNeeded();
    return true;
  }

  async markNotificationDeliveryUnknown(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<boolean> {
    const env = this.byId.get(params.id);
    if (!env || env.tenantId !== params.tenantId || env.status !== "sending" || env.leaseId !== params.leaseId) {
      return false;
    }
    env.status = "delivery_unknown";
    env.leaseId = null;
    env.leaseExpiresAt = null;
    env.nextAttemptAt = params.nextAttemptAtIso;
    env.lastError = params.errorMessage;
    // Preserve ciphertext intentionally until delivery is confirmed, expired, or terminally failed!
    return true;
  }

  async markNotificationExpired(params: {
    tenantId: string;
    id: string;
    leaseId: string;
  }): Promise<boolean> {
    const env = this.byId.get(params.id);
    if (!env || env.tenantId !== params.tenantId || env.status !== "sending" || env.leaseId !== params.leaseId) {
      return false;
    }
    env.status = "expired";
    env.ciphertextBase64 = "";
    env.leaseId = null;
    env.leaseExpiresAt = null;
    this.pruneCompletedIfNeeded();
    return true;
  }

  async markNotificationRetryOrFailed(params: {
    tenantId: string;
    id: string;
    leaseId: string;
    nowIso: string;
    nextAttemptAtIso: string;
    errorMessage: string;
  }): Promise<"pending" | "failed" | null> {
    const env = this.byId.get(params.id);
    if (!env || env.tenantId !== params.tenantId || env.status !== "sending" || env.leaseId !== params.leaseId) {
      return null;
    }
    env.leaseId = null;
    env.leaseExpiresAt = null;
    env.lastError = params.errorMessage;
    if (env.attempts >= env.maxAttempts) {
      env.status = "failed";
      env.ciphertextBase64 = "";
      this.pruneCompletedIfNeeded();
      return "failed";
    }
    env.status = "pending";
    env.nextAttemptAt = params.nextAttemptAtIso;
    return "pending";
  }

  async listNotificationEnvelopes(tenantId: string, limit = 100): Promise<EncryptedNotificationEnvelope[]> {
    return [...this.byId.values()]
      .filter((e) => e.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((e) => ({ ...e }));
  }
}

export class EncryptedNotificationQueue {
  private readonly store: DurableNotificationStore;
  private readonly keyId: string;
  private readonly encryptionKey: Buffer;
  private readonly decryptionKeys = new Map<string, Buffer>();
  private readonly defaultTtlMs: number;
  private readonly maxAttempts: number;
  private readonly leaseDurationMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly batchSize: number;
  private readonly now: () => Date;

  constructor(options: NotificationQueueOptions) {
    if (!KEY_ID_PATTERN.test(options.keyId)) {
      throw new Error("Notification keyId must match /^[a-zA-Z0-9._-]{1,64}$/");
    }
    if (options.encryptionKey.length !== 32) {
      throw new Error("Notification encryptionKey must be 32 bytes (AES-256-GCM)");
    }
    if (!options.store && process.env.NODE_ENV === "production" && !options.allowInMemoryStore) {
      throw new Error("EncryptedNotificationQueue requires a durable store in NODE_ENV=production");
    }
    this.store = options.store ?? new InMemoryNotificationStore(options.maxEnvelopes ?? 10_000);
    this.keyId = options.keyId;
    this.encryptionKey = Buffer.from(options.encryptionKey);
    this.decryptionKeys.set(this.keyId, this.encryptionKey);

    if (options.previousKeys) {
      for (const [prevKid, prevKey] of Object.entries(options.previousKeys)) {
        if (!KEY_ID_PATTERN.test(prevKid)) {
          throw new Error(`Invalid previous notification key id '${prevKid}'`);
        }
        if (prevKey.length !== 32) {
          throw new Error(`Previous notification key '${prevKid}' must be 32 bytes (AES-256-GCM)`);
        }
        if (prevKid === this.keyId && !prevKey.equals(this.encryptionKey)) {
          throw new Error(`Previous notification key id '${prevKid}' conflicts with active keyId`);
        }
        if (!this.decryptionKeys.has(prevKid)) {
          this.decryptionKeys.set(prevKid, Buffer.from(prevKey));
        }
      }
    }

    this.defaultTtlMs = options.defaultTtlMs ?? 15 * 60 * 1000;
    this.maxAttempts = Math.min(20, Math.max(1, options.maxAttempts ?? 3));
    this.leaseDurationMs = Math.max(1000, options.leaseDurationMs ?? 30_000);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 5_000);
    this.batchSize = Math.min(100, Math.max(1, options.batchSize ?? 25));
    this.now = options.now ?? (() => new Date());
  }

  private aad(id: string, tenantId: string, idempotencyKey: string): Buffer {
    return Buffer.from(`${id}:${tenantId}:${idempotencyKey}`, "utf8");
  }

  async enqueueInvitation(params: {
    tenantId: string;
    message: OutboundEmailMessage;
    ttlMs?: number;
  }): Promise<EncryptedNotificationEnvelope> {
    const id = randomUUID();
    const nowDate = this.now();
    const ttl = Math.min(this.defaultTtlMs, Math.max(1000, params.ttlMs ?? this.defaultTtlMs));
    const nowIso = nowDate.toISOString();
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
      maxAttempts: this.maxAttempts,
      leaseId: null,
      leaseExpiresAt: null,
      nextAttemptAt: nowIso,
      createdAt: nowIso,
      expiresAt,
      deliveredAt: null,
      providerMessageId: null,
      lastError: null,
    };
    const { envelope: persisted } = await this.store.enqueueNotificationEnvelope(envelope);
    return persisted;
  }

  async listEnvelopes(tenantId?: string, limit = 100): Promise<EncryptedNotificationEnvelope[]> {
    if (tenantId) {
      return this.store.listNotificationEnvelopes(tenantId, limit);
    }
    const tenantIds = await this.store.listActiveTenantIds();
    const results: EncryptedNotificationEnvelope[] = [];
    for (const tid of tenantIds) {
      results.push(...(await this.store.listNotificationEnvelopes(tid, limit)));
    }
    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  private decryptMessage(env: EncryptedNotificationEnvelope): OutboundEmailMessage {
    const key = this.decryptionKeys.get(env.kid);
    if (!key) {
      throw new Error(`Unknown notification encryption key id '${env.kid}'`);
    }
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(env.ivHex, "hex"));
    decipher.setAAD(this.aad(env.id, env.tenantId, env.idempotencyKey));
    decipher.setAuthTag(Buffer.from(env.authTagHex, "hex"));
    const buf = Buffer.concat([decipher.update(Buffer.from(env.ciphertextBase64, "base64")), decipher.final()]);
    return JSON.parse(buf.toString("utf8")) as OutboundEmailMessage;
  }

  /**
   * Worker delivery loop tick: atomically claims due envelopes across active tenants
   * (or a specified `tenantId`), expires stale envelopes, retries transient errors
   * with the exact same `idempotencyKey` while preserving ciphertext, and wipes
   * ciphertext immediately upon terminal delivery, expiry, or max-attempt failure.
   */
  async drainOnce(
    provider: NotificationProvider,
    options?: { tenantId?: string; limit?: number }
  ): Promise<{
    delivered: NotificationDeliveryReceipt[];
    expiredCount: number;
    failedCount: number;
    retriedCount: number;
    deliveryUnknownCount: number;
  }> {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const leaseExpiresAtIso = new Date(nowDate.getTime() + this.leaseDurationMs).toISOString();
    const delivered: NotificationDeliveryReceipt[] = [];
    let expiredCount = 0;
    let failedCount = 0;
    let retriedCount = 0;
    let deliveryUnknownCount = 0;

    const tenantIds = options?.tenantId ? [options.tenantId] : await this.store.listActiveTenantIds();
    const limit = Math.min(100, Math.max(1, options?.limit ?? this.batchSize));

    for (const tenantId of tenantIds) {
      const leaseId = randomUUID();
      const batch = await this.store.claimNotificationEnvelopes({
        tenantId,
        nowIso,
        leaseId,
        leaseExpiresAtIso,
        limit,
      });
      expiredCount += batch.expiredCount;
      failedCount += batch.failedCount;

      for (const env of batch.claimed) {
        if (env.expiresAt <= nowIso) {
          await this.store.markNotificationExpired({ tenantId, id: env.id, leaseId });
          expiredCount += 1;
          continue;
        }
        try {
          // WP-R5 E1: on retry / lease-expiry / delivery_unknown recovery, check provider status
          // by stable idempotencyKey BEFORE re-transmitting so already-accepted messages settle
          // cleanly without duplicate sends.
          if (env.attempts > 1 && provider.lookupDeliveryStatus) {
            const existingReceipt = await provider.lookupDeliveryStatus(env.idempotencyKey).catch(() => null);
            if (existingReceipt) {
              const marked = await this.store.markNotificationDelivered({
                tenantId,
                id: env.id,
                leaseId,
                deliveredAtIso: existingReceipt.acceptedAt || this.now().toISOString(),
                providerMessageId: existingReceipt.messageId,
              });
              if (marked) {
                delivered.push(existingReceipt);
              }
              continue;
            }
          }

          const message = this.decryptMessage(env);
          const receipt = await provider.sendEmail(message);
          const marked = await this.store.markNotificationDelivered({
            tenantId,
            id: env.id,
            leaseId,
            deliveredAtIso: this.now().toISOString(),
            providerMessageId: receipt.messageId,
          });
          if (marked) {
            delivered.push(receipt);
          }
        } catch (err) {
          const backoffMs = Math.min(5 * 60_000, this.retryBaseDelayMs * Math.pow(2, Math.max(0, env.attempts - 1)));
          const nextAttemptAtIso = new Date(nowDate.getTime() + backoffMs).toISOString();
          if (err instanceof NotificationDeliveryAmbiguousError && this.store.markNotificationDeliveryUnknown) {
            const markedUnknown = await this.store.markNotificationDeliveryUnknown({
              tenantId,
              id: env.id,
              leaseId,
              nowIso,
              nextAttemptAtIso,
              errorMessage: sanitizeNotificationError(err),
            });
            if (markedUnknown) {
              deliveryUnknownCount += 1;
              continue;
            }
          }
          const outcome = await this.store.markNotificationRetryOrFailed({
            tenantId,
            id: env.id,
            leaseId,
            nowIso,
            nextAttemptAtIso,
            errorMessage: sanitizeNotificationError(err),
          });
          if (outcome === "failed") {
            failedCount += 1;
          } else if (outcome === "pending") {
            retriedCount += 1;
          }
        }
      }
    }

    return { delivered, expiredCount, failedCount, retriedCount, deliveryUnknownCount };
  }
}
