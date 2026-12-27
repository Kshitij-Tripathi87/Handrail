import { createHmac } from "node:crypto";

/**
 * Provider-neutral notification transport boundary (Master Plan §14).
 * Secrets and one-time tokens must never appear in delivery receipts or logs.
 */

export interface OutboundEmailMessage {
  idempotencyKey: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
}

export interface NotificationDeliveryReceipt {
  provider: string;
  messageId: string;
  idempotencyKey: string;
  acceptedAt: string;
  /** Redacted recipient domain only (never logs full token or raw body). */
  recipientDomain: string;
}

export interface NotificationProvider {
  readonly name: string;
  sendEmail(message: OutboundEmailMessage): Promise<NotificationDeliveryReceipt>;
}

function extractDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() : "unknown";
}

const PRIVATE_RELAY_HOST_RE =
  /^(127\.|10\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.|localhost$|::1$|fe80:|fc|fd)/i;

/**
 * Operational HTTPS Email Relay provider (Postmark / Resend / SendGrid / customer mail relay).
 * Enforces HTTPS + SSRF egress checks, idempotency key header, optional HMAC signature,
 * and strict timeout without ever logging raw invitation tokens.
 */
export class HttpRelayNotificationProvider implements NotificationProvider {
  readonly name = "https_email_relay";
  private readonly endpointUrl: string;
  private readonly fromAddress: string;
  private readonly apiKey?: string;
  private readonly signingSecret?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(options: {
    endpointUrl: string;
    fromAddress: string;
    apiKey?: string;
    signingSecret?: string;
    timeoutMs?: number;
    allowHttpLoopback?: boolean;
    fetchFn?: typeof fetch;
    now?: () => Date;
  }) {
    const parsed = new URL(options.endpointUrl);
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (parsed.protocol !== "https:" && !(options.allowHttpLoopback && isLoopback && parsed.protocol === "http:")) {
      throw new Error("Notification relay endpoint must use HTTPS");
    }
    if (!options.allowHttpLoopback && PRIVATE_RELAY_HOST_RE.test(host)) {
      throw new Error(`Notification relay host '${host}' is blocked by SSRF policy`);
    }
    this.endpointUrl = parsed.toString();
    this.fromAddress = options.fromAddress;
    this.apiKey = options.apiKey;
    this.signingSecret = options.signingSecret;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  async sendEmail(message: OutboundEmailMessage): Promise<NotificationDeliveryReceipt> {
    const payload = JSON.stringify({
      from: this.fromAddress,
      to: message.to,
      subject: message.subject,
      text: message.textBody,
      ...(message.htmlBody ? { html: message.htmlBody } : {}),
    });

    const headers: Record<string, string> = {
      "content-type": "application/json",
      "idempotency-key": message.idempotencyKey,
    };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }
    if (this.signingSecret) {
      const ts = Math.floor(this.now().getTime() / 1000);
      const sig = createHmac("sha256", this.signingSecret).update(`${ts}.${payload}`, "utf8").digest("hex");
      headers["x-handrail-notification-timestamp"] = String(ts);
      headers["x-handrail-notification-signature"] = sig;
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers,
        body: payload,
        signal: ac.signal,
      });
      if (!res.ok) {
        throw new Error(`Email relay rejected delivery with HTTP ${res.status}`);
      }
      const parsed = (await res.json().catch(() => ({}))) as { id?: string; messageId?: string; MessageID?: string };
      return {
        provider: this.name,
        messageId: parsed.id ?? parsed.messageId ?? parsed.MessageID ?? `relay_${message.idempotencyKey}`,
        idempotencyKey: message.idempotencyKey,
        acceptedAt: this.now().toISOString(),
        recipientDomain: extractDomain(message.to),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Deterministic in-memory provider for local development and automated testing.
 * Captures outbound messages in memory without network calls.
 */
export class InMemoryNotificationProvider implements NotificationProvider {
  readonly name = "in_memory_test";
  readonly sent: OutboundEmailMessage[] = [];
  private readonly receiptsByKey = new Map<string, NotificationDeliveryReceipt>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  async sendEmail(message: OutboundEmailMessage): Promise<NotificationDeliveryReceipt> {
    const existing = this.receiptsByKey.get(message.idempotencyKey);
    if (existing) {
      return existing;
    }
    this.sent.push(message);
    const receipt: NotificationDeliveryReceipt = {
      provider: this.name,
      messageId: `mem_${this.sent.length}`,
      idempotencyKey: message.idempotencyKey,
      acceptedAt: this.now().toISOString(),
      recipientDomain: extractDomain(message.to),
    };
    this.receiptsByKey.set(message.idempotencyKey, receipt);
    return receipt;
  }
}
