import { hostname } from "node:os";
import { verifyEventChain } from "@handrail/evidence";
import type { HandrailTelemetry } from "@handrail/observability";
import {
  evaluateTenantAlertRules,
  type AlertTransitionEvent,
  type ControlPlaneStore,
} from "@handrail/proposal-domain";
import type { CheckpointOutboxPublisher, CheckpointPublishReport } from "./checkpoint-publisher.js";

export interface NotificationDrainerLike {
  drainOnce(): Promise<
    | {
        processed?: number;
        delivered?: number | unknown[];
        failed?: number;
        deliveryUnknownCount?: number;
      }
    | unknown
  >;
}

export interface BillingProviderReconcileLike {
  readonly name: string;
  fetchSubscriptionState?(providerSubscriptionId: string): Promise<{
    state: "trialing" | "active" | "past_due" | "grace_period" | "suspended" | "cancelled";
    plan_code?: string;
    current_period_start?: string;
    current_period_end?: string;
    cancel_at_period_end?: boolean;
    raw_status?: string;
  }>;
}

export interface WorkersRuntimeOptions {
  store: ControlPlaneStore;
  telemetry?: HandrailTelemetry;
  checkpointPublisher?: CheckpointOutboxPublisher;
  notificationDrainer?: NotificationDrainerLike;
  billingProviders?:
    | ReadonlyMap<string, BillingProviderReconcileLike>
    | Record<string, BillingProviderReconcileLike>;
  instanceId?: string;
  now?: () => Date;
  sweepIntervalMs?: number;
  evidenceVerifyIntervalMs?: number;
  alertEvalIntervalMs?: number;
  billingReconcileIntervalMs?: number;
  reconcileRetryDelayMs?: number;
  staleReservationTtlMs?: number;
  rateLimitRetentionMs?: number;
  keepProcessAlive?: boolean;
  onError?: (err: unknown) => void;
  onEvidenceTamper?: (brokenAggregates: string[]) => void;
  onAlertTransition?: (event: AlertTransitionEvent) => Promise<void> | void;
}

export interface WorkerAlertEvalReport {
  acquired: boolean;
  evaluatedTenants: number;
  evaluatedRules: number;
  fired: number;
  resolved: number;
  failures: number;
}

export interface WorkerNotificationReport {
  acquired: boolean;
  drained: number;
  deliveryUnknown: number;
}

export interface WorkerBillingReconcileReport {
  acquired: boolean;
  checkedTenants: number;
  graceSwept: number;
  reconciled: number;
  drifted: number;
  providerErrors: number;
}

export interface WorkerTickReport {
  sweeper: { acquired: boolean; expiredProposals: number; reconciliationQueued: number };
  runCoordinator: {
    acquired: boolean;
    expiredRuns: number;
    recoverableRuns: number;
    cancelledRecoveredRuns: number;
    operatorRequiredRuns: number;
  };
  budgetReconciler: { acquired: boolean; expiredReservations: number };
  evidenceVerifier: { acquired: boolean; verifiedAggregates: number; brokenAggregates: string[] };
  alertEvaluator: WorkerAlertEvalReport;
  retention: { acquired: boolean; rateLimitBucketsDeleted: number };
  notifications?: WorkerNotificationReport;
  billingReconciler?: WorkerBillingReconcileReport;
  checkpointPublisher?: CheckpointPublishReport;
}

export interface WorkerLoopCheckStatus {
  ok: boolean;
  lastRunAt: string | null;
  lastError: string | null;
}

export interface WorkersReadinessStatus {
  ready: boolean;
  running: boolean;
  instanceId: string;
  lastTickAt: string | null;
  lastTickError: string | null;
  consecutiveErrors: number;
  checks: Record<string, WorkerLoopCheckStatus>;
}

/**
 * Standalone durable Control Plane background workers runtime (ADR-009, PR-G P2).
 * Uses PostgreSQL advisory leader locks (`tryRunWithLeaderLock`) and bounded per-tenant sweeps
 * so multiple replicas can run safely with zero duplicate scheduling and zero Redis/Kafka sprawl.
 */
export class WorkersRuntime {
  private readonly store: ControlPlaneStore;
  private readonly telemetry?: HandrailTelemetry;
  private readonly checkpointPublisher?: CheckpointOutboxPublisher;
  private readonly notificationDrainer?: NotificationDrainerLike;
  private readonly billingProviders: Map<string, BillingProviderReconcileLike>;
  private readonly instanceId: string;
  private readonly now: () => Date;
  private readonly sweepIntervalMs: number;
  private readonly evidenceVerifyIntervalMs: number;
  private readonly alertEvalIntervalMs: number;
  private readonly billingReconcileIntervalMs: number;
  private readonly reconcileRetryDelayMs: number;
  private readonly staleReservationTtlMs: number;
  private readonly rateLimitRetentionMs: number;
  private readonly keepProcessAlive: boolean;
  private readonly onError?: (err: unknown) => void;
  private readonly onEvidenceTamper?: (brokenAggregates: string[]) => void;
  private readonly onAlertTransition?: (event: AlertTransitionEvent) => Promise<void> | void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastEvidenceCheckMs = 0;
  private lastAlertEvalMs = 0;
  private lastBillingReconcileMs = 0;
  private lastBrokenByTenant = new Map<string, string[]>();
  private lastTickAt: string | null = null;
  private lastTickError: string | null = null;
  private consecutiveErrors = 0;
  private readonly loopStatus = new Map<string, WorkerLoopCheckStatus>();
  private inflightTick: Promise<WorkerTickReport> | null = null;

  constructor(opts: WorkersRuntimeOptions) {
    this.store = opts.store;
    this.telemetry = opts.telemetry;
    this.checkpointPublisher = opts.checkpointPublisher;
    this.notificationDrainer = opts.notificationDrainer;
    this.billingProviders = new Map<string, BillingProviderReconcileLike>();
    if (opts.billingProviders instanceof Map) {
      for (const [k, v] of opts.billingProviders.entries()) {
        this.billingProviders.set(k, v);
      }
    } else if (opts.billingProviders) {
      for (const [k, v] of Object.entries(opts.billingProviders)) {
        this.billingProviders.set(k, v);
      }
    }
    this.instanceId = opts.instanceId ?? `${hostname()}:${process.pid}`;
    this.now = opts.now ?? (() => new Date());
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 5_000;
    this.evidenceVerifyIntervalMs = opts.evidenceVerifyIntervalMs ?? 60_000;
    this.alertEvalIntervalMs = opts.alertEvalIntervalMs ?? 30_000;
    this.billingReconcileIntervalMs = opts.billingReconcileIntervalMs ?? 5 * 60_000;
    this.reconcileRetryDelayMs = opts.reconcileRetryDelayMs ?? 5_000;
    this.staleReservationTtlMs = opts.staleReservationTtlMs ?? 120_000;
    this.rateLimitRetentionMs = opts.rateLimitRetentionMs ?? 3_600_000;
    this.keepProcessAlive = Boolean(opts.keepProcessAlive);
    this.onError = opts.onError;
    this.onEvidenceTamper = opts.onEvidenceTamper;
    this.onAlertTransition = opts.onAlertTransition;
  }

  private async recordHeartbeatSafe(
    workerName: string,
    status: "ok" | "degraded" | "error",
    errorMessage: string | null
  ): Promise<void> {
    const nowIso = this.now().toISOString();
    this.loopStatus.set(workerName, {
      ok: status !== "error",
      lastRunAt: nowIso,
      lastError: errorMessage,
    });
    if (!this.store.recordWorkerHeartbeat) return;
    try {
      await this.store.recordWorkerHeartbeat({
        workerName,
        startedAtIso: nowIso,
        successAtIso: status === "error" ? undefined : nowIso,
        errorAtIso: status === "ok" ? undefined : nowIso,
        errorSummary: errorMessage,
        nowIso,
      });
    } catch {
      // Never fail a worker loop solely because telemetry heartbeat recording failed
    }
  }

  async runSweeperOnce(): Promise<{ acquired: boolean; expiredProposals: number; reconciliationQueued: number }> {
    try {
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
      const out = {
        acquired: lockRes.acquired,
        expiredProposals: lockRes.result?.expiredProposals ?? 0,
        reconciliationQueued: lockRes.result?.reconciliationQueued ?? 0,
      };
      if (out.acquired) {
        await this.recordHeartbeatSafe("sweeper", "ok", null);
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("sweeper", "error", msg);
      throw err;
    }
  }

  async runCoordinatorOnce(): Promise<{
    acquired: boolean;
    expiredRuns: number;
    recoverableRuns: number;
    cancelledRecoveredRuns: number;
    operatorRequiredRuns: number;
  }> {
    try {
      const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:run_coordinator", async () => {
        const tenants = await this.store.listActiveTenantIds();
        const nowIso = this.now().toISOString();
        let expiredRuns = 0;
        let recoverableRuns = 0;
        let cancelledRecoveredRuns = 0;
        let operatorRequiredRuns = 0;
        for (const tenantId of tenants) {
          if (this.store.sweepRecoverableAgentRuns) {
            const swept = await this.store.sweepRecoverableAgentRuns(tenantId, nowIso);
            expiredRuns += swept.expiredIds.length;
            recoverableRuns += swept.recoverableIds.length;
            cancelledRecoveredRuns += swept.cancelledRecoveredIds.length;
            operatorRequiredRuns += swept.operatorRequiredIds.length;
            if (swept.expiredIds.length > 0) {
              this.telemetry?.incLabeled("handrail_agent_run_recovery_total", { result: "expired" }, swept.expiredIds.length);
            }
            if (swept.recoverableIds.length > 0) {
              this.telemetry?.incLabeled("handrail_agent_run_recovery_total", { result: "recoverable" }, swept.recoverableIds.length);
            }
            if (swept.cancelledRecoveredIds.length > 0) {
              this.telemetry?.incLabeled("handrail_agent_run_recovery_total", { result: "cancel_recovered" }, swept.cancelledRecoveredIds.length);
            }
            if (swept.operatorRequiredIds.length > 0) {
              this.telemetry?.incLabeled("handrail_agent_run_recovery_total", { result: "operator_required" }, swept.operatorRequiredIds.length);
            }
          } else {
            const ids = await this.store.expireStaleAgentRuns(tenantId, nowIso);
            expiredRuns += ids.length;
          }
        }
        return { expiredRuns, recoverableRuns, cancelledRecoveredRuns, operatorRequiredRuns };
      });
      const out = {
        acquired: lockRes.acquired,
        expiredRuns: lockRes.result?.expiredRuns ?? 0,
        recoverableRuns: lockRes.result?.recoverableRuns ?? 0,
        cancelledRecoveredRuns: lockRes.result?.cancelledRecoveredRuns ?? 0,
        operatorRequiredRuns: lockRes.result?.operatorRequiredRuns ?? 0,
      };
      if (out.acquired) {
        await this.recordHeartbeatSafe(
          "run_coordinator",
          out.operatorRequiredRuns > 0 ? "degraded" : "ok",
          out.operatorRequiredRuns > 0 ? `${out.operatorRequiredRuns} agent run(s) require operator recovery` : null
        );
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("run_coordinator", "error", msg);
      throw err;
    }
  }

  async runBudgetReconcilerOnce(): Promise<{ acquired: boolean; expiredReservations: number }> {
    try {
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
      const out = { acquired: lockRes.acquired, expiredReservations: lockRes.result ?? 0 };
      if (out.acquired) {
        await this.recordHeartbeatSafe("budget_reconciler", "ok", null);
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("budget_reconciler", "error", msg);
      throw err;
    }
  }

  async runEvidenceVerifierOnce(): Promise<{
    acquired: boolean;
    verifiedAggregates: number;
    brokenAggregates: string[];
  }> {
    try {
      const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:evidence_verifier", async () => {
        const tenants = await this.store.listActiveTenantIds();
        let verifiedAggregates = 0;
        const brokenAggregates: string[] = [];
        const brokenByTenant = new Map<string, string[]>();
        for (const tenantId of tenants) {
          const events = await this.store.getAllTenantAuditEvents(tenantId);
          const byAgg = new Map<string, typeof events>();
          for (const ev of events) {
            const list = byAgg.get(ev.aggregate_id) ?? [];
            list.push(ev);
            byAgg.set(ev.aggregate_id, list);
          }
          const tenantBroken: string[] = [];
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
              tenantBroken.push(aggId);
            }
          }
          if (tenantBroken.length > 0) {
            brokenByTenant.set(tenantId, tenantBroken);
          }
        }
        return { verifiedAggregates, brokenAggregates, brokenByTenant };
      });
      if (lockRes.acquired && lockRes.result) {
        this.lastBrokenByTenant = lockRes.result.brokenByTenant;
      }
      const broken = lockRes.result?.brokenAggregates ?? [];
      if (broken.length > 0) {
        this.telemetry?.incLabeled("handrail_evidence_tamper_detected_total", { plane: "workers" }, broken.length);
        this.onEvidenceTamper?.(broken);
      }
      const out = {
        acquired: lockRes.acquired,
        verifiedAggregates: lockRes.result?.verifiedAggregates ?? 0,
        brokenAggregates: broken,
      };
      if (out.acquired) {
        await this.recordHeartbeatSafe(
          "evidence_verifier",
          broken.length > 0 ? "degraded" : "ok",
          broken.length > 0 ? `${broken.length} broken audit chain(s)` : null
        );
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("evidence_verifier", "error", msg);
      throw err;
    }
  }

  /**
   * Leader-locked scheduled deterministic alert evaluator (PR-G P2.1).
   * Fires and auto-resolves alerts across every active tenant without any browser or manual trigger,
   * and feeds verified evidence-chain tamper findings directly into `evidence_chain_invalid` rules.
   */
  async runAlertEvaluatorOnce(
    brokenByTenantOverride?: ReadonlyMap<string, readonly string[]>
  ): Promise<WorkerAlertEvalReport> {
    if (!this.store.listAlertRules || !this.store.upsertFiringAlertAtomic) {
      return {
        acquired: false,
        evaluatedTenants: 0,
        evaluatedRules: 0,
        fired: 0,
        resolved: 0,
        failures: 0,
      };
    }

    try {
      const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:alert_evaluator", async () => {
        const tenants = await this.store.listActiveTenantIds();
        const nowMs = this.now().getTime();
        const brokenMap = brokenByTenantOverride ?? this.lastBrokenByTenant;
        let evaluatedTenants = 0;
        let evaluatedRules = 0;
        let fired = 0;
        let resolved = 0;
        let failures = 0;

        for (const tenantId of tenants) {
          try {
            const res = await evaluateTenantAlertRules({
              store: this.store,
              tenantId,
              nowMs,
              brokenEvidenceAggregates: brokenMap.get(tenantId) ?? [],
              onTransition: this.onAlertTransition,
            });
            evaluatedTenants += 1;
            evaluatedRules += res.evaluated_rules;
            fired += res.firing_upserted;
            resolved += res.auto_resolved;
          } catch (err) {
            failures += 1;
            this.telemetry?.inc("handrail_alert_eval_failures_total", 1);
            this.onError?.(err);
          }
        }
        return { evaluatedTenants, evaluatedRules, fired, resolved, failures };
      });

      const out: WorkerAlertEvalReport = {
        acquired: lockRes.acquired,
        evaluatedTenants: lockRes.result?.evaluatedTenants ?? 0,
        evaluatedRules: lockRes.result?.evaluatedRules ?? 0,
        fired: lockRes.result?.fired ?? 0,
        resolved: lockRes.result?.resolved ?? 0,
        failures: lockRes.result?.failures ?? 0,
      };
      if (out.acquired) {
        this.telemetry?.inc("handrail_alert_eval_runs_total", 1);
        await this.recordHeartbeatSafe(
          "alert_evaluator",
          out.failures > 0 ? "degraded" : "ok",
          out.failures > 0 ? `${out.failures} tenant alert evaluation failure(s)` : null
        );
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.telemetry?.inc("handrail_alert_eval_failures_total", 1);
      await this.recordHeartbeatSafe("alert_evaluator", "error", msg);
      throw err;
    }
  }

  async runNotificationDrainerOnce(): Promise<WorkerNotificationReport | undefined> {
    if (!this.notificationDrainer) return undefined;
    try {
      const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:notifications", async () => {
        const res = (await this.notificationDrainer!.drainOnce()) as
          | { processed?: number; delivered?: number | unknown[]; deliveryUnknownCount?: number }
          | undefined;
        const drained = Array.isArray(res?.delivered)
          ? res.delivered.length
          : Number(res?.delivered ?? res?.processed ?? 0);
        const deliveryUnknown = Number(res?.deliveryUnknownCount ?? 0);
        return { drained, deliveryUnknown };
      });
      const out: WorkerNotificationReport = {
        acquired: lockRes.acquired,
        drained: lockRes.result?.drained ?? 0,
        deliveryUnknown: lockRes.result?.deliveryUnknown ?? 0,
      };
      if (out.acquired) {
        if (out.drained > 0) {
          this.telemetry?.inc("handrail_notifications_drained_total", out.drained);
        }
        if (out.deliveryUnknown > 0) {
          this.telemetry?.inc("handrail_notifications_delivery_unknown_total", out.deliveryUnknown);
        }
        await this.recordHeartbeatSafe(
          "notifications",
          out.deliveryUnknown > 0 ? "degraded" : "ok",
          out.deliveryUnknown > 0 ? `${out.deliveryUnknown} notification envelope(s) in delivery_unknown` : null
        );
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("notifications", "error", msg);
      throw err;
    }
  }

  /**
   * Leader-locked scheduled billing reconciliation & grace-expiry worker (WP-R5 E2).
   * Recovers missed webhooks or restart drift via authoritative provider lookup with
   * bounded exponential backoff. Never downgrades active entitlements on transient
   * provider outages and never authorizes Gate G7 customer writes.
   */
  async runBillingReconcilerOnce(): Promise<WorkerBillingReconcileReport> {
    if (!this.store.sweepExpiredSubscriptionGrace || !this.store.recordSubscriptionReconciliation) {
      return {
        acquired: false,
        checkedTenants: 0,
        graceSwept: 0,
        reconciled: 0,
        drifted: 0,
        providerErrors: 0,
      };
    }

    try {
      const lockRes = await this.store.tryRunWithLeaderLock("handrail:worker:billing_reconciler", async () => {
        const tenants = await this.store.listActiveTenantIds();
        const nowMs = this.now().getTime();
        const nowIso = new Date(nowMs).toISOString();
        let checkedTenants = 0;
        let graceSwept = 0;
        let reconciled = 0;
        let drifted = 0;
        let providerErrors = 0;

        for (const tenantId of tenants) {
          const beforeSub = this.store.getOrCreateTenantSubscription
            ? await this.store.getOrCreateTenantSubscription(tenantId, "shadow_pilot_v1", nowIso)
            : null;
          const sub = await this.store.sweepExpiredSubscriptionGrace!(tenantId, nowIso);
          checkedTenants += 1;
          if (beforeSub && beforeSub.state === "grace_period" && sub.state === "suspended") {
            graceSwept += 1;
          }

          if (!sub.provider_subscription_id || sub.provider === "none") {
            continue;
          }
          const adapter = this.billingProviders.get(sub.provider);
          if (!adapter?.fetchSubscriptionState) {
            continue;
          }
          if (sub.reconcile_next_attempt_at && sub.reconcile_next_attempt_at > nowIso) {
            continue;
          }
          const lastRecMs = sub.last_reconciled_at ? Date.parse(sub.last_reconciled_at) : 0;
          const isStale = !Number.isFinite(lastRecMs) || lastRecMs === 0 || nowMs - lastRecMs >= this.billingReconcileIntervalMs;
          const needsAttention =
            sub.reconciliation_status !== "ok" ||
            sub.state === "trialing" ||
            sub.state === "past_due" ||
            sub.state === "grace_period";
          if (!isStale && !needsAttention) {
            continue;
          }

          try {
            const snap = await adapter.fetchSubscriptionState(sub.provider_subscription_id);
            const isDrifted =
              snap.state !== sub.state ||
              (snap.plan_code !== undefined && snap.plan_code !== sub.plan_code);
            await this.store.recordSubscriptionReconciliation!({
              tenantId,
              provider: sub.provider,
              providerSubscriptionId: sub.provider_subscription_id,
              providerState: snap.state,
              planCode: snap.plan_code,
              currentPeriodStart: snap.current_period_start,
              currentPeriodEnd: snap.current_period_end,
              cancelAtPeriodEnd: snap.cancel_at_period_end,
              drifted: isDrifted,
              status: isDrifted ? "drift_detected" : "ok",
              details: {
                raw_provider_status: snap.raw_status ?? snap.state,
                trigger: "scheduled_worker",
              },
              actorId: "system:billing_reconciler",
              actorRole: "system",
              nowIso,
            });
            reconciled += 1;
            if (isDrifted) drifted += 1;
            this.telemetry?.inc("handrail_billing_reconciliations_total", 1);
          } catch (err) {
            providerErrors += 1;
            const errMsg = err instanceof Error ? err.message : String(err);
            const failures = sub.reconcile_failures ?? 0;
            const backoffMs = Math.min(30 * 60_000, 30_000 * Math.pow(2, Math.min(6, failures)));
            const nextAttemptAtIso = new Date(nowMs + backoffMs).toISOString();
            await this.store.recordSubscriptionReconciliationFailure?.({
              tenantId,
              provider: sub.provider,
              providerSubscriptionId: sub.provider_subscription_id,
              errorMessage: errMsg,
              nextAttemptAtIso,
              nowIso,
            });
          }
        }

        return { checkedTenants, graceSwept, reconciled, drifted, providerErrors };
      });

      const out: WorkerBillingReconcileReport = {
        acquired: lockRes.acquired,
        checkedTenants: lockRes.result?.checkedTenants ?? 0,
        graceSwept: lockRes.result?.graceSwept ?? 0,
        reconciled: lockRes.result?.reconciled ?? 0,
        drifted: lockRes.result?.drifted ?? 0,
        providerErrors: lockRes.result?.providerErrors ?? 0,
      };
      if (out.acquired) {
        await this.recordHeartbeatSafe(
          "billing_reconciler",
          out.providerErrors > 0 || out.drifted > 0 ? "degraded" : "ok",
          out.providerErrors > 0
            ? `${out.providerErrors} billing provider reconciliation error(s)`
            : out.drifted > 0
              ? `${out.drifted} subscription drift(s) reconciled`
              : null
        );
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("billing_reconciler", "error", msg);
      throw err;
    }
  }

  async runRetentionOnce(): Promise<{ acquired: boolean; rateLimitBucketsDeleted: number }> {
    try {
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
      const out = { acquired: lockRes.acquired, rateLimitBucketsDeleted: lockRes.result ?? 0 };
      if (out.acquired) {
        await this.recordHeartbeatSafe("retention", "ok", null);
      }
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.recordHeartbeatSafe("retention", "error", msg);
      throw err;
    }
  }

  async runOnce(
    options: { forceEvidenceVerify?: boolean; forceAlertEval?: boolean; forceBillingReconcile?: boolean } = {}
  ): Promise<WorkerTickReport> {
    const nowMs = this.now().getTime();
    const shouldVerifyEvidence =
      options.forceEvidenceVerify ??
      (this.lastEvidenceCheckMs === 0 || nowMs - this.lastEvidenceCheckMs >= this.evidenceVerifyIntervalMs);
    if (shouldVerifyEvidence) {
      this.lastEvidenceCheckMs = nowMs;
    }
    const shouldEvalAlerts =
      options.forceAlertEval ??
      (this.lastAlertEvalMs === 0 || nowMs - this.lastAlertEvalMs >= this.alertEvalIntervalMs);
    if (shouldEvalAlerts) {
      this.lastAlertEvalMs = nowMs;
    }
    const shouldReconcileBilling =
      options.forceBillingReconcile ??
      (this.billingProviders.size > 0 &&
        (this.lastBillingReconcileMs === 0 || nowMs - this.lastBillingReconcileMs >= this.billingReconcileIntervalMs));
    if (shouldReconcileBilling) {
      this.lastBillingReconcileMs = nowMs;
    }

    try {
      // Evidence verification runs before alert evaluation when scheduled in the same tick
      // so newly detected chain tampering immediately trips `evidence_chain_invalid` alert rules.
      const [
        sweeper,
        runCoordinator,
        budgetReconciler,
        evidenceVerifier,
        retention,
        notifications,
        billingReconciler,
        checkpointPublisher,
      ] = await Promise.all([
          this.runSweeperOnce(),
          this.runCoordinatorOnce(),
          this.runBudgetReconcilerOnce(),
          shouldVerifyEvidence
            ? this.runEvidenceVerifierOnce()
            : Promise.resolve({ acquired: false, verifiedAggregates: 0, brokenAggregates: [] }),
          this.runRetentionOnce(),
          this.runNotificationDrainerOnce(),
          shouldReconcileBilling ? this.runBillingReconcilerOnce() : Promise.resolve(undefined),
          this.checkpointPublisher
            ? this.checkpointPublisher.publishPendingOnce().then(async (r) => {
                if (r.acquired) {
                  await this.recordHeartbeatSafe(
                    "checkpoint_publisher",
                    r.dispatchFailedCount > 0 || r.reconciledFailedCount > 0 ? "degraded" : "ok",
                    r.dispatchFailedCount > 0 ? `${r.dispatchFailedCount} checkpoint dispatch failure(s)` : null
                  );
                }
                return r;
              })
            : Promise.resolve(undefined),
        ]);

      const alertEvaluator = shouldEvalAlerts
        ? await this.runAlertEvaluatorOnce()
        : { acquired: false, evaluatedTenants: 0, evaluatedRules: 0, fired: 0, resolved: 0, failures: 0 };

      this.lastTickAt = this.now().toISOString();
      this.lastTickError = null;
      this.consecutiveErrors = 0;

      return {
        sweeper,
        runCoordinator,
        budgetReconciler,
        evidenceVerifier,
        alertEvaluator,
        retention,
        ...(notifications ? { notifications } : {}),
        ...(billingReconciler ? { billingReconciler } : {}),
        ...(checkpointPublisher ? { checkpointPublisher } : {}),
      };
    } catch (err) {
      this.lastTickAt = this.now().toISOString();
      this.lastTickError = err instanceof Error ? err.message : String(err);
      this.consecutiveErrors += 1;
      this.telemetry?.inc("handrail_worker_tick_errors_total", 1);
      throw err;
    }
  }

  getReadinessStatus(): WorkersReadinessStatus {
    const checks: Record<string, WorkerLoopCheckStatus> = {};
    for (const [k, v] of this.loopStatus.entries()) {
      checks[k] = { ...v };
    }
    const ready = this.running && this.consecutiveErrors < 3;
    return {
      ready,
      running: this.running,
      instanceId: this.instanceId,
      lastTickAt: this.lastTickAt,
      lastTickError: this.lastTickError,
      consecutiveErrors: this.consecutiveErrors,
      checks,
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
            runCoordinator: {
              acquired: false,
              expiredRuns: 0,
              recoverableRuns: 0,
              cancelledRecoveredRuns: 0,
              operatorRequiredRuns: 0,
            },
            budgetReconciler: { acquired: false, expiredReservations: 0 },
            evidenceVerifier: { acquired: false, verifiedAggregates: 0, brokenAggregates: [] },
            alertEvaluator: {
              acquired: false,
              evaluatedTenants: 0,
              evaluatedRules: 0,
              fired: 0,
              resolved: 0,
              failures: 0,
            },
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
      await this.inflightTick.catch(() => undefined);
    }
  }
}
