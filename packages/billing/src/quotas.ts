import { randomUUID } from "node:crypto";
import type { QuotaReservation, UsageEventType } from "@handrail/billing-contracts";
import { HandrailError } from "@handrail/contracts";

/**
 * Atomic reserve / settle / release quota controller (Master Plan §8 & Gate G5).
 * Enforces server-side caps without oversubscription; overruns degrade to safe read-only mode.
 */
export class QuotaReservationManager {
  private readonly reservations = new Map<string, QuotaReservation>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  private committedFor(tenantId: string, metric: UsageEventType, periodKey: string): number {
    let total = 0;
    for (const r of this.reservations.values()) {
      if (r.tenant_id !== tenantId || r.metric !== metric || r.period_key !== periodKey) continue;
      if (r.status === "reserved") total += r.reserved_quantity;
      else if (r.status === "settled") total += r.settled_quantity;
    }
    return total;
  }

  reserve(params: {
    tenantId: string;
    metric: UsageEventType;
    periodKey: string;
    quantity: number;
    limit: number;
  }): { allowed: boolean; reservation?: QuotaReservation; committed: number; readOnlyFallback: boolean } {
    if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
      throw new HandrailError("INVALID_REQUEST", "Quota reservation quantity must be positive");
    }
    const committed = this.committedFor(params.tenantId, params.metric, params.periodKey);
    if (committed + params.quantity > params.limit) {
      return { allowed: false, committed, readOnlyFallback: true };
    }
    const reservation: QuotaReservation = {
      id: randomUUID(),
      tenant_id: params.tenantId,
      metric: params.metric,
      period_key: params.periodKey,
      reserved_quantity: params.quantity,
      settled_quantity: 0,
      status: "reserved",
      created_at: this.now().toISOString(),
      settled_at: null,
    };
    this.reservations.set(reservation.id, reservation);
    return {
      allowed: true,
      reservation: { ...reservation },
      committed: committed + params.quantity,
      readOnlyFallback: false,
    };
  }

  settle(tenantId: string, reservationId: string, actualQuantity: number): QuotaReservation {
    const r = this.reservations.get(reservationId);
    if (!r || r.tenant_id !== tenantId) {
      throw new HandrailError("NOT_FOUND", "Quota reservation not found");
    }
    if (r.status !== "reserved") {
      throw new HandrailError("STATE_CONFLICT", `Reservation is already '${r.status}'`);
    }
    if (!Number.isFinite(actualQuantity) || actualQuantity < 0) {
      throw new HandrailError("INVALID_REQUEST", "Settled quantity must be non-negative");
    }
    if (actualQuantity > r.reserved_quantity) {
      throw new HandrailError(
        "INVALID_REQUEST",
        `Settled quantity (${actualQuantity}) cannot exceed reserved quantity (${r.reserved_quantity})`
      );
    }
    r.status = "settled";
    r.settled_quantity = actualQuantity;
    r.settled_at = this.now().toISOString();
    return { ...r };
  }

  release(tenantId: string, reservationId: string): QuotaReservation {
    const r = this.reservations.get(reservationId);
    if (!r || r.tenant_id !== tenantId) {
      throw new HandrailError("NOT_FOUND", "Quota reservation not found");
    }
    if (r.status !== "reserved") {
      throw new HandrailError("STATE_CONFLICT", `Reservation is already '${r.status}'`);
    }
    r.status = "released";
    r.settled_quantity = 0;
    r.settled_at = this.now().toISOString();
    return { ...r };
  }

  getCommitted(tenantId: string, metric: UsageEventType, periodKey: string): number {
    return this.committedFor(tenantId, metric, periodKey);
  }
}
