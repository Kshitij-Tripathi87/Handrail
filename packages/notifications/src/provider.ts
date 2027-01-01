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

export class NotificationDeliveryAmbiguousError extends Error {
  readonly ambiguous = true as const;
  constructor(message: string, public readonly causeError?: unknown) {
    super(message);
    this.name = "NotificationDeliveryAmbiguousError";
  }
}

export interface NotificationProvider {
  readonly name: string;
  sendEmail(message: OutboundEmailMessage): Promise<NotificationDeliveryReceipt>;
  /**
   * Optional idempotency-key status lookup used during restart / lease-expiry
   * recovery to confirm whether a prior ambiguous attempt was already accepted
   * by the mail provider before re-transmitting.
   */
  lookupDeliveryStatus?(idempotencyKey: string): Promise<NotificationDeliveryReceipt | null>;
}

function extractDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() : "unknown";
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isBlockedRelayHost(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").replace(/\.+$/, "").split("%")[0].toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::" ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:0" ||
    host === "0:0:0:0:0:0:0:1" ||
    /^fe[89ab][0-9a-f]:/.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^ff[0-9a-f]{2}:/.test(host) ||
    host.startsWith("64:ff9b:")
  ) {
    return true;
  }
  if (host.startsWith("::ffff:")) {
    const rest = host.slice(7);
    if (rest.includes(".")) return isBlockedIpv4(rest);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      return isBlockedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  return isBlockedIpv4(host);
}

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
    if (parsed.username || parsed.password) {
      throw new Error("Notification relay URL must not embed credentials");
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (parsed.protocol !== "https:" && !(options.allowHttpLoopback && isLoopback && parsed.protocol === "http:")) {
      throw new Error("Notification relay endpoint must use HTTPS");
    }
    if (!options.allowHttpLoopback && isBlockedRelayHost(host)) {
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
      let res: Response;
      try {
        res = await this.fetchFn(this.endpointUrl, {
          method: "POST",
          headers,
          body: payload,
          redirect: "error",
          signal: ac.signal,
        });
      } catch (networkErr) {
        const msg = networkErr instanceof Error ? networkErr.message : "Network/timeout failure during email relay send";
        throw new NotificationDeliveryAmbiguousError(
          `Ambiguous email relay outcome (timeout or transport drop after dispatch): ${msg}`,
          networkErr
        );
      }
      if (!res.ok) {
        if (res.status >= 500 || res.status === 408) {
          throw new NotificationDeliveryAmbiguousError(
            `Email relay returned ambiguous HTTP ${res.status}`
          );
        }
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

  async lookupDeliveryStatus(idempotencyKey: string): Promise<NotificationDeliveryReceipt | null> {
    return this.receiptsByKey.get(idempotencyKey) ?? null;
  }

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
