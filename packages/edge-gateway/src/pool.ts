import type { EdgeGateway } from "./gateway.js";
import { CircuitBreaker, computeFullJitterBackoffMs } from "./resilience.js";

export interface EdgeWorkerPoolOptions {
  gateway: EdgeGateway;
  concurrency?: number;
  claimWaitMs?: number;
  leaseTtlMs?: number;
  heartbeatIntervalMs?: number;
  bundleRefreshIntervalMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  drainTimeoutMs?: number;
  onError?: (err: Error, workerId: number) => void;
}

export interface EdgePoolMetrics {
  running: boolean;
  recoveryCompleted: boolean;
  concurrency: number;
  inFlightTasks: number;
  completedTasks: number;
  failedClaims: number;
  pendingOutboxCount: number;
  unresolvedJournalCount: number;
  controlPlaneCircuitState: string;
}

/**
 * Bounded-concurrency Edge Worker Pool (Fixes Defect D5).
 * Runs N concurrent long-polling claim+execute loops, maintains an independent
 * heartbeat & outbox-flush loop, applies full-jitter backoff + circuit breaker
 * on Control Plane errors, and drains in-flight tasks cleanly on SIGTERM/SIGINT.
 */
export class EdgeWorkerPool {
  private readonly gateway: EdgeGateway;
  private readonly concurrency: number;
  private readonly claimWaitMs: number;
  private readonly leaseTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly bundleRefreshIntervalMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly drainTimeoutMs: number;
  private readonly onError?: (err: Error, workerId: number) => void;
  private readonly cpBreaker: CircuitBreaker;

  private stopping = false;
  private running = false;
  private inFlightTasks = 0;
  private completedTasks = 0;
  private failedClaims = 0;
  private workerPromises: Promise<void>[] = [];
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private lastBundleRefreshMs = 0;

  constructor(opts: EdgeWorkerPoolOptions) {
    this.gateway = opts.gateway;
    this.concurrency = Math.max(1, opts.concurrency ?? 8);
    this.claimWaitMs = Math.max(0, Math.min(25_000, opts.claimWaitMs ?? 15_000));
    this.leaseTtlMs = Math.max(5_000, opts.leaseTtlMs ?? 30_000);
    this.heartbeatIntervalMs = Math.max(500, opts.heartbeatIntervalMs ?? 5_000);
    this.bundleRefreshIntervalMs = Math.max(5_000, opts.bundleRefreshIntervalMs ?? 60_000);
    this.baseBackoffMs = opts.baseBackoffMs ?? 200;
    this.maxBackoffMs = opts.maxBackoffMs ?? 10_000;
    this.drainTimeoutMs = opts.drainTimeoutMs ?? 20_000;
    this.onError = opts.onError;
    this.cpBreaker = new CircuitBreaker({
      name: "edge-control-plane",
      failureThreshold: 5,
      resetTimeoutMs: 10_000,
    });
  }

  getMetrics(): EdgePoolMetrics {
    const local = this.gateway.getLocalRecoveryMetrics();
    return {
      running: this.running,
      recoveryCompleted: local.recoveryCompleted,
      concurrency: this.concurrency,
      inFlightTasks: this.inFlightTasks,
      completedTasks: this.completedTasks,
      failedClaims: this.failedClaims,
      pendingOutboxCount: local.pendingOutboxCount,
      unresolvedJournalCount: local.unresolvedJournalCount,
      controlPlaneCircuitState: this.cpBreaker.getState(),
    };
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.stopping = false;
    await this.gateway.refreshBundle();
    // R2: Complete durable startup recovery (outbox flush + receipt-first journal reconciliation)
    // BEFORE enabling normal claim loops.
    await this.gateway.recoverOnStartup();
    this.running = true;
    this.lastBundleRefreshMs = performance.now();

    this.maintenanceTimer = setInterval(() => {
      if (this.stopping) return;
      void this.runMaintenanceTick();
    }, this.heartbeatIntervalMs);
    this.maintenanceTimer.unref?.();

    this.workerPromises = Array.from({ length: this.concurrency }, (_, workerId) => this.workerLoop(workerId));
  }

  private async runMaintenanceTick(): Promise<void> {
    try {
      await this.gateway.flushOutbox({ respectBackoff: true });
      if (performance.now() - this.lastBundleRefreshMs >= this.bundleRefreshIntervalMs) {
        await this.gateway.refreshBundle();
        this.lastBundleRefreshMs = performance.now();
      }
      await this.gateway.sendHeartbeat();
    } catch (err) {
      this.onError?.(err as Error, -1);
    }
  }

  private async workerLoop(workerId: number): Promise<void> {
    let consecutiveErrors = 0;
    while (!this.stopping) {
      try {
        const assignment = await this.cpBreaker.execute(() =>
          this.gateway.claimNextWork({
            leaseTtlMs: this.leaseTtlMs,
            waitMs: this.claimWaitMs,
          })
        );
        consecutiveErrors = 0;

        if (!assignment) {
          if (this.claimWaitMs === 0 && !this.stopping) {
            await this.sleep(50);
          }
          continue;
        }

        this.inFlightTasks += 1;
        try {
          await this.gateway.executeAssignment(assignment);
          this.completedTasks += 1;
        } finally {
          this.inFlightTasks -= 1;
        }
      } catch (err) {
        this.failedClaims += 1;
        consecutiveErrors += 1;
        this.onError?.(err as Error, workerId);
        if (!this.stopping) {
          const delay = computeFullJitterBackoffMs(consecutiveErrors, this.baseBackoffMs, this.maxBackoffMs);
          await this.sleep(delay);
        }
      }
    }
  }

  /**
   * Stops claiming new leases, waits up to `drainTimeoutMs` for in-flight
   * executions to finish, and flushes completed receipts to Control Plane.
   */
  async stop(overrideDrainTimeoutMs?: number): Promise<{ drainedCleanly: boolean; remainingInFlight: number }> {
    this.stopping = true;
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }

    const timeout = overrideDrainTimeoutMs ?? this.drainTimeoutMs;
    const allDone = Promise.allSettled(this.workerPromises).then(() => true);
    const timedOut = new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), timeout);
      t.unref?.();
    });

    const drainedCleanly = await Promise.race([allDone, timedOut]);
    await this.gateway.flushOutbox().catch(() => undefined);
    this.running = false;
    this.workerPromises = [];
    return { drainedCleanly, remainingInFlight: this.inFlightTasks };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
    });
  }
}
