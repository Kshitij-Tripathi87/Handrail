import { randomUUID } from "node:crypto";
import { HandrailError } from "@handrail/contracts";
import type { DataClassification, TaskClass } from "./registry.js";
import type { ProviderName } from "./types.js";

/**
 * Reserve-Then-Settle AI Budget Controller (ADR-013, Plan Phase 4).
 * Reserves worst-case cost BEFORE any outbound provider HTTP call and settles actual
 * token usage after completion (or releases reservation on error/refusal).
 */

export interface AiBudgetBackend {
  reserveAiBudget(params: {
    id: string;
    tenantId: string;
    runId?: string | null;
    provider: string;
    model: string;
    taskClass: string;
    dataClassification: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }>;

  settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void>;
}

export class InMemoryAiBudgetBackend implements AiBudgetBackend {
  private readonly records = new Map<
    string,
    {
      tenantId: string;
      status: "reserved" | "settled" | "released";
      reservedCostMicros: number;
      settledCostMicros: number;
      day: string;
    }
  >();

  async reserveAiBudget(params: {
    id: string;
    tenantId: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }> {
    const day = params.nowIso.slice(0, 10);
    let committed = 0;
    for (const r of this.records.values()) {
      if (r.tenantId !== params.tenantId || r.day !== day) continue;
      if (r.status === "reserved") committed += r.reservedCostMicros;
      else if (r.status === "settled") committed += r.settledCostMicros;
    }
    if (committed + params.reserveCostMicros > params.maxDailyCostMicros) {
      return { allowed: false, dailyCommittedMicros: committed };
    }
    this.records.set(params.id, {
      tenantId: params.tenantId,
      status: "reserved",
      reservedCostMicros: params.reserveCostMicros,
      settledCostMicros: 0,
      day,
    });
    return { allowed: true, dailyCommittedMicros: committed + params.reserveCostMicros };
  }

  async settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
  }): Promise<void> {
    const rec = this.records.get(params.id);
    if (!rec || rec.tenantId !== params.tenantId) return;
    rec.status = params.status;
    rec.settledCostMicros = params.settledCostMicros;
  }

  getDailyCommittedMicros(tenantId: string, dayIsoPrefix: string): number {
    let total = 0;
    for (const r of this.records.values()) {
      if (r.tenantId !== tenantId || r.day !== dayIsoPrefix) continue;
      if (r.status === "reserved") total += r.reservedCostMicros;
      else if (r.status === "settled") total += r.settledCostMicros;
    }
    return total;
  }
}

export class ModelBudgetController {
  constructor(
    private readonly backend: AiBudgetBackend,
    private readonly now: () => Date = () => new Date()
  ) {}

  async executeWithBudget<T>(params: {
    tenantId: string;
    runId?: string | null;
    provider: ProviderName;
    model: string;
    taskClass: TaskClass;
    dataClassification: DataClassification;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    execute: () => Promise<{ result: T; actualCostMicros: number; inputTokens: number; outputTokens: number }>;
  }): Promise<T> {
    const reservationId = randomUUID();
    const startMs = performance.now();
    const res = await this.backend.reserveAiBudget({
      id: reservationId,
      tenantId: params.tenantId,
      runId: params.runId ?? null,
      provider: params.provider,
      model: params.model,
      taskClass: params.taskClass,
      dataClassification: params.dataClassification,
      reserveCostMicros: params.reserveCostMicros,
      maxDailyCostMicros: params.maxDailyCostMicros,
      nowIso: this.now().toISOString(),
    });
    if (!res.allowed) {
      throw new HandrailError(
        "RATE_LIMITED",
        `Tenant AI daily budget exhausted (committed=${res.dailyCommittedMicros}, max=${params.maxDailyCostMicros})`
      );
    }

    try {
      const out = await params.execute();
      await this.backend.settleAiBudget({
        tenantId: params.tenantId,
        id: reservationId,
        status: "settled",
        settledCostMicros: out.actualCostMicros,
        inputTokens: out.inputTokens,
        outputTokens: out.outputTokens,
        latencyMs: Math.round(performance.now() - startMs),
        settledAtIso: this.now().toISOString(),
      });
      return out.result;
    } catch (err) {
      await this.backend
        .settleAiBudget({
          tenantId: params.tenantId,
          id: reservationId,
          status: "released",
          settledCostMicros: 0,
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: Math.round(performance.now() - startMs),
          settledAtIso: this.now().toISOString(),
        })
        .catch(() => undefined);
      throw err;
    }
  }
}
