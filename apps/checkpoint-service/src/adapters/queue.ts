import { createHash, randomUUID } from "node:crypto";
import {
  canonicalizeJson,
  CheckpointSubmissionMessageV1Schema,
  type CheckpointSubmissionMessageV1,
} from "@handrail/contracts";
import type { CheckpointQueue, QueuedCheckpointDelivery } from "../interfaces.js";

/**
 * Minimal structural AWS SQS FIFO client interface matching `@aws-sdk/client-sqs`.
 */
export interface AwsSqsFifoClient {
  sendMessage(input: {
    QueueUrl: string;
    MessageBody: string;
    MessageGroupId: string;
    MessageDeduplicationId: string;
  }): Promise<{ MessageId?: string }>;
  receiveMessage(input: {
    QueueUrl: string;
    MaxNumberOfMessages: number;
    VisibilityTimeout?: number;
    AttributeNames?: string[];
  }): Promise<{
    Messages?: Array<{
      MessageId?: string;
      ReceiptHandle?: string;
      Body?: string;
      Attributes?: Record<string, string>;
    }>;
  }>;
  deleteMessage(input: { QueueUrl: string; ReceiptHandle: string }): Promise<unknown>;
}

/**
 * AWS SQS FIFO queue adapter (Account B durable ingestion queue, ADR-015 D2.2/D2.4).
 *
 * NOTE: SQS FIFO 5-minute deduplication is an optimization only — the Checkpoint Service
 * MUST still enforce persistent submissionId deduplication in its durable state store.
 */
export class AwsSqsFifoCheckpointQueue implements CheckpointQueue {
  readonly providerName = "aws_sqs_fifo" as const;
  readonly isTestDouble = false;

  private readonly client: AwsSqsFifoClient;
  private readonly queueUrl: string;
  private readonly messageGroupId: string;

  constructor(opts: { client: AwsSqsFifoClient; queueUrl: string; messageGroupId?: string }) {
    if (!opts.queueUrl.endsWith(".fifo")) {
      throw new Error(`AwsSqsFifoCheckpointQueue requires a .fifo QueueUrl, got '${opts.queueUrl}'`);
    }
    this.client = opts.client;
    this.queueUrl = opts.queueUrl;
    this.messageGroupId = opts.messageGroupId ?? "handrail-checkpoint-log";
  }

  async enqueue(message: CheckpointSubmissionMessageV1): Promise<{ messageId: string }> {
    const parsed = CheckpointSubmissionMessageV1Schema.parse(message);
    const body = canonicalizeJson(parsed);
    const dedupId = createHash("sha256")
      .update(`${parsed.submissionId}:${parsed.leafHash}`, "utf8")
      .digest("hex");
    const res = await this.client.sendMessage({
      QueueUrl: this.queueUrl,
      MessageBody: body,
      MessageGroupId: this.messageGroupId,
      MessageDeduplicationId: dedupId,
    });
    return { messageId: res.MessageId ?? dedupId };
  }

  async receive(maxMessages: number, visibilityTimeoutMs = 30_000): Promise<QueuedCheckpointDelivery[]> {
    const res = await this.client.receiveMessage({
      QueueUrl: this.queueUrl,
      MaxNumberOfMessages: Math.max(1, Math.min(10, maxMessages)),
      VisibilityTimeout: Math.max(1, Math.ceil(visibilityTimeoutMs / 1000)),
      AttributeNames: ["ApproximateReceiveCount"],
    });
    const deliveries: QueuedCheckpointDelivery[] = [];
    for (const msg of res.Messages ?? []) {
      if (!msg.Body || !msg.ReceiptHandle) continue;
      const parsed = CheckpointSubmissionMessageV1Schema.parse(JSON.parse(msg.Body));
      deliveries.push({
        receiptHandle: msg.ReceiptHandle,
        messageId: msg.MessageId ?? randomUUID(),
        receiveCount: Number(msg.Attributes?.ApproximateReceiveCount ?? 1),
        message: parsed,
      });
    }
    return deliveries;
  }

  async acknowledge(receiptHandle: string): Promise<void> {
    await this.client.deleteMessage({
      QueueUrl: this.queueUrl,
      ReceiptHandle: receiptHandle,
    });
  }
}

// ---------------------------------------------------------------------------
// Deterministic Local FIFO Queue Test Double (With Fault Injection)
// ---------------------------------------------------------------------------

interface LocalQueueEntry {
  messageId: string;
  message: CheckpointSubmissionMessageV1;
  visibleAtMs: number;
  receiveCount: number;
  activeReceiptHandle: string | null;
}

export class LocalDurableCheckpointQueue implements CheckpointQueue {
  readonly providerName = "local_durable_fifo_double" as const;
  readonly isTestDouble = true;

  private readonly entries: LocalQueueEntry[] = [];
  private readonly now: () => Date;

  /** Simulates SQS accepting the message but publisher losing the ack (D2.6 failure #2). */
  public loseNextSendAck = false;
  /** Simulates worker completing processing but losing queue delete ack (D2.6 failure #8). */
  public loseNextDeleteAck = false;
  /** Captures every raw serialized message transmitted across Account A -> Account B for privacy audits. */
  public readonly observedWirePayloads: string[] = [];

  constructor(opts: { now?: () => Date } = {}) {
    this.now = opts.now ?? (() => new Date());
  }

  get depth(): number {
    return this.entries.length;
  }

  async enqueue(message: CheckpointSubmissionMessageV1): Promise<{ messageId: string }> {
    const parsed = CheckpointSubmissionMessageV1Schema.parse(message);
    this.observedWirePayloads.push(canonicalizeJson(parsed));
    const messageId = randomUUID();
    this.entries.push({
      messageId,
      message: parsed,
      visibleAtMs: this.now().getTime(),
      receiveCount: 0,
      activeReceiptHandle: null,
    });
    if (this.loseNextSendAck) {
      this.loseNextSendAck = false;
      throw new Error("Injected lost SQS send acknowledgement after queue persisted message");
    }
    return { messageId };
  }

  async receive(maxMessages: number, visibilityTimeoutMs = 30_000): Promise<QueuedCheckpointDelivery[]> {
    const nowMs = this.now().getTime();
    const out: QueuedCheckpointDelivery[] = [];
    for (const entry of this.entries) {
      if (out.length >= maxMessages) break;
      if (entry.visibleAtMs <= nowMs) {
        const handle = `rh-${randomUUID()}`;
        entry.activeReceiptHandle = handle;
        entry.receiveCount += 1;
        entry.visibleAtMs = nowMs + visibilityTimeoutMs;
        out.push({
          receiptHandle: handle,
          messageId: entry.messageId,
          receiveCount: entry.receiveCount,
          message: entry.message,
        });
      }
    }
    return out;
  }

  async acknowledge(receiptHandle: string): Promise<void> {
    if (this.loseNextDeleteAck) {
      this.loseNextDeleteAck = false;
      // Make message immediately visible again to simulate redelivery after lost delete ack
      const existing = this.entries.find((e) => e.activeReceiptHandle === receiptHandle);
      if (existing) {
        existing.visibleAtMs = this.now().getTime();
      }
      throw new Error("Injected lost SQS delete acknowledgement");
    }
    const idx = this.entries.findIndex((e) => e.activeReceiptHandle === receiptHandle);
    if (idx !== -1) {
      this.entries.splice(idx, 1);
    }
  }

  /** Makes all in-flight messages immediately visible again (simulating consumer crash). */
  expireAllVisibilityTimeouts(): void {
    const nowMs = this.now().getTime();
    for (const entry of this.entries) {
      entry.visibleAtMs = nowMs;
    }
  }
}
