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
