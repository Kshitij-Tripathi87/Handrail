import { randomUUID } from "node:crypto";
import {
  UsageEventInputSchema,
  type UsageEventInput,
  type UsageEventType,
  type UsageLedgerEvent,
} from "@handrail/billing-contracts";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";

/**
 * Append-only idempotent usage ledger (Master Plan §8).
 * - Deduplicates identical (tenant_id, idempotency_key) submissions.
 * - Rejects divergent payloads reusing an existing idempotency key (IDEMPOTENCY_CONFLICT).
 * - Corrections are recorded as explicit adjustment events; prior events are immutable.
 */
export class UsageLedger {
  private readonly events: UsageLedgerEvent[] = [];
  private readonly byKey = new Map<string, { fingerprint: string; event: UsageLedgerEvent }>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  record(raw: UsageEventInput): { event: UsageLedgerEvent; duplicate: boolean } {
    const parsed = UsageEventInputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid usage event");
    }
    const input = parsed.data;
    if (input.kind === "usage" && input.quantity < 0) {
      throw new HandrailError("INVALID_REQUEST", "Standard usage event quantity must be non-negative; use kind='adjustment' for corrections");
    }
    if (input.kind === "adjustment" && !input.adjustment_reason) {
      throw new HandrailError("INVALID_REQUEST", "Adjustment events require an explicit adjustment_reason");
    }

    const compositeKey = `${input.tenant_id}:${input.idempotency_key}`;
    const fingerprint = canonicalizeJson(input);
    const existing = this.byKey.get(compositeKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new HandrailError(
          "IDEMPOTENCY_CONFLICT",
          `Usage idempotency key '${input.idempotency_key}' was already used with a different payload`
        );
      }
      return { event: existing.event, duplicate: true };
    }

    const event: UsageLedgerEvent = {
      ...input,
      id: randomUUID(),
      recorded_at: this.now().toISOString(),
    };
    this.events.push(event);
    this.byKey.set(compositeKey, { fingerprint, event });
    return { event, duplicate: false };
  }

  listByTenant(tenantId: string, eventType?: UsageEventType): UsageLedgerEvent[] {
    return this.events
      .filter((e) => e.tenant_id === tenantId && (!eventType || e.event_type === eventType))
      .map((e) => ({ ...e, dimensions: { ...e.dimensions } }));
  }

  summarizeByTenant(tenantId: string): Record<string, number> {
    const totals: Record<string, number> = {};
    for (const ev of this.events) {
      if (ev.tenant_id !== tenantId) continue;
      totals[ev.event_type] = (totals[ev.event_type] ?? 0) + ev.quantity;
    }
    return totals;
  }
}
