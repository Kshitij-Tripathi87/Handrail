import { verifyEventChain } from "@handrail/evidence";
import type { HandrailTelemetry } from "@handrail/observability";
import type { ControlPlaneStore } from "@handrail/proposal-domain";
import type { CheckpointOutboxPublisher, CheckpointPublishReport } from "./checkpoint-publisher.js";

export interface WorkersRuntimeOptions {
  store: ControlPlaneStore;
  telemetry?: HandrailTelemetry;
  checkpointPublisher?: CheckpointOutboxPublisher;
  now?: () => Date;
  sweepIntervalMs?: number;
  evidenceVerifyIntervalMs?: number;
  reconcileRetryDelayMs?: number;
  staleReservationTtlMs?: number;
  rateLimitRetentionMs?: number;
  keepProcessAlive?: boolean;
  onError?: (err: unknown) => void;
  onEvidenceTamper?: (brokenAggregates: string[]) => void;
}

export interface WorkerTickReport {
  sweeper: { acquired: boolean; expiredProposals: number; reconciliationQueued: number };
  runCoordinator: { acquired: boolean; expiredRuns: number };
  budgetReconciler: { acquired: boolean; expiredReservations: number };
  evidenceVerifier: { acquired: boolean; verifiedAggregates: number; brokenAggregates: string[] };
  retention: { acquired: boolean; rateLimitBucketsDeleted: number };
  checkpointPublisher?: CheckpointPublishReport;
}

/**
 * Standalone durable Control Plane background workers runtime (ADR-009).
 * Uses PostgreSQL advisory leader locks (`tryRunWithLeaderLock`) and bounded per-tenant sweeps
 * so multiple replicas can run safely with zero duplicate scheduling and zero Redis/Kafka sprawl.
 */
export class WorkersRuntime {
  private readonly store: ControlPlaneStore;
  private readonly telemetry?: HandrailTelemetry;
  private readonly checkpointPublisher?: CheckpointOutboxPublisher;
  private readonly now: () => Date;
  private readonly sweepIntervalMs: number;
  private readonly evidenceVerifyIntervalMs: number;
  private readonly reconcileRetryDelayMs: number;
  private readonly staleReservationTtlMs: number;
  private readonly rateLimitRetentionMs: number;
  private readonly keepProcessAlive: boolean;
  private readonly onError?: (err: unknown) => void;
  private readonly onEvidenceTamper?: (brokenAggregates: string[]) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastEvidenceCheckMs = 0;
  private inflightTick: Promise<WorkerTickReport> | null = null;

  constructor(opts: WorkersRuntimeOptions) {
    this.store = opts.store;
    this.telemetry = opts.telemetry;
    this.checkpointPublisher = opts.checkpointPublisher;
    this.now = opts.now ?? (() => new Date());
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 5_000;
    this.evidenceVerifyIntervalMs = opts.evidenceVerifyIntervalMs ?? 60_000;
    this.reconcileRetryDelayMs = opts.reconcileRetryDelayMs ?? 5_000;
    this.staleReservationTtlMs = opts.staleReservationTtlMs ?? 120_000;
    this.rateLimitRetentionMs = opts.rateLimitRetentionMs ?? 3_600_000;
    this.keepProcessAlive = Boolean(opts.keepProcessAlive);
    this.onError = opts.onError;
    this.onEvidenceTamper = opts.onEvidenceTamper;
  }

  async runSweeperOnce(): Promise<{ acquired: boolean; expiredProposals: number; reconciliationQueued: number }> {
    const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:sweeper", async () => {
      const tenants = await this.store.listActiveTenantIds();
      const nowIso = this.now().toISOString();
      let expiredProposals = 0;
      let reconciliationQueued = 0;
      for (const tenantId of tenants) {
        const res = await this.store.sweepExpiredAndStale({
          tenantId,
          nowIso,
          reconcileRetryDelayMs: this.reconcileRetryDelayMs,
        });
        expiredProposals += res.expiredIds.length;
        reconciliationQueued += res.reconciliationIds.length;
        if (res.expiredIds.length > 0) {
          this.telemetry?.inc("handrail_proposals_expired_total", res.expiredIds.length);
        }
        if (res.reconciliationIds.length > 0) {
          this.telemetry?.inc("handrail_reconciliation_required_total", res.reconciliationIds.length);
        }
      }
      return { expiredProposals, reconciliationQueued };
    });
    return {
      acquired: lockRes.acquired,
      expiredProposals: lockRes.result?.expiredProposals ?? 0,
      reconciliationQueued: lockRes.result?.reconciliationQueued ?? 0,
    };
  }

  async runCoordinatorOnce(): Promise<{ acquired: boolean; expiredRuns: number }> {
    const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:run_coordinator", async () => {
      const tenants = await this.store.listActiveTenantIds();
      const nowIso = this.now().toISOString();
      let expiredRuns = 0;
      for (const tenantId of tenants) {
        const ids = await this.store.expireStaleAgentRuns(tenantId, nowIso);
        expiredRuns += ids.length;
      }
      return expiredRuns;
    });
    return { acquired: lockRes.acquired, expiredRuns: lockRes.result ?? 0 };
  }

  async runBudgetReconcilerOnce(): Promise<{ acquired: boolean; expiredReservations: number }> {
    const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:budget_reconciler", async () => {
      const tenants = await this.store.listActiveTenantIds();
      const now = this.now();
      const olderThanIso = new Date(now.getTime() - this.staleReservationTtlMs).toISOString();
      let expiredReservations = 0;
      for (const tenantId of tenants) {
        expiredReservations += await this.store.expireStaleAiBudgetReservations(
          tenantId,
          olderThanIso,
          now.toISOString()
        );
      }
      return expiredReservations;
    });
    return { acquired: lockRes.acquired, expiredReservations: lockRes.result ?? 0 };
  }

  async runEvidenceVerifierOnce(): Promise<{
    acquired: boolean;
    verifiedAggregates: number;
    brokenAggregates: string[];
  }> {
    const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:evidence_verifier", async () => {
      const tenants = await this.store.listActiveTenantIds();
      let verifiedAggregates = 0;
      const brokenAggregates: string[] = [];
      for (const tenantId of tenants) {
        const events = await this.store.getAllTenantAuditEvents(tenantId);
        const byAgg = new Map<string, typeof events>();
        for (const ev of events) {
          const list = byAgg.get(ev.aggregate_id) ?? [];
          list.push(ev);
          byAgg.set(ev.aggregate_id, list);
        }
        for (const [aggId, evs] of byAgg.entries()) {
          const mapped = evs.map((r) => ({
            organizationId: r.tenant_id,
            actionId: r.aggregate_id,
            eventId: r.id,
            actorId: r.actor_id,
            actorRole: r.actor_role,
            hashVersion: r.hash_version,
            seq: r.sequence,
            eventType: r.event_type,
            payload: r.payload,
            prevDigest: r.prev_hash,
            eventDigest: r.digest,
            createdAt: r.occurred_at,
          }));
          if (verifyEventChain(mapped).valid) {
            verifiedAggregates += 1;
          } else {
            brokenAggregates.push(`${tenantId}:${aggId}`);
          }
        }
      }
      return { verifiedAggregates, brokenAggregates };
    });
    const broken = lockRes.result?.brokenAggregates ?? [];
    if (broken.length > 0) {
      this.telemetry?.incLabeled("handrail_evidence_tamper_detected_total", { plane: "workers" }, broken.length);
      this.onEvidenceTamper?.(broken);
    }
    return {
      acquired: lockRes.acquired,
      verifiedAggregates: lockRes.result?.verifiedAggregates ?? 0,
      brokenAggregates: broken,
    };
  }

  async runRetentionOnce(): Promise<{ acquired: boolean; rateLimitBucketsDeleted: number }> {
    const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:retention", async () => {
      const tenants = await this.store.listActiveTenantIds();
      const olderThanIso = new Date(this.now().getTime() - this.rateLimitRetentionMs).toISOString();
      let rateLimitBucketsDeleted = 0;
      for (const tenantId of tenants) {
        const res = await this.store.purgeExpiredOperationalRecords({ tenantId, olderThanIso });
        rateLimitBucketsDeleted += res.rateLimitBucketsDeleted;
      }
      return rateLimitBucketsDeleted;
    });
    return { acquired: lockRes.acquired, rateLimitBucketsDeleted: lockRes.result ?? 0 };
  }

  async runOnce(options: { forceEvidenceVerify?: boolean } = {}): Promise<WorkerTickReport> {
    const nowMs = this.now().getTime();
    const shouldVerifyEvidence =
      options.forceEvidenceVerify ??
      (this.lastEvidenceCheckMs === 0 || nowMs - this.lastEvidenceCheckMs >= this.evidenceVerifyIntervalMs);
    if (shouldVerifyEvidence) {
      this.lastEvidenceCheckMs = nowMs;
    }
    const [sweeper, runCoordinator, budgetReconciler, evidenceVerifier, retention, checkpointPublisher] =
      await Promise.all([
        this.runSweeperOnce(),
        this.runCoordinatorOnce(),
        this.runBudgetReconcilerOnce(),
        shouldVerifyEvidence
          ? this.runEvidenceVerifierOnce()
          : Promise.resolve({ acquired: false, verifiedAggregates: 0, brokenAggregates: [] }),
        this.runRetentionOnce(),
        this.checkpointPublisher ? this.checkpointPublisher.publishPendingOnce() : Promise.resolve(undefined),
      ]);
    return {
      sweeper,
      runCoordinator,
      budgetReconciler,
      evidenceVerifier,
      retention,
      ...(checkpointPublisher ? { checkpointPublisher } : {}),
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      if (!this.running || this.inflightTick) return;
      this.inflightTick = this.runOnce()
        .catch((err) => {
          this.onError?.(err);
          return {
            sweeper: { acquired: false, expiredProposals: 0, reconciliationQueued: 0 },
            runCoordinator: { acquired: false, expiredRuns: 0 },
            budgetReconciler: { acquired: false, expiredReservations: 0 },
            evidenceVerifier: { acquired: false, verifiedAggregates: 0, brokenAggregates: [] },
            retention: { acquired: false, rateLimitBucketsDeleted: 0 },
          };
        })
        .finally(() => {
          this.inflightTick = null;
        });
    };
    this.timer = setInterval(tick, this.sweepIntervalMs);
    if (!this.keepProcessAlive) {
      this.timer.unref?.();
    }
    tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inflightTick) {
      await this.inflightTick;
    }
  }
}
