import { HandrailError } from "@handrail/contracts";

/**
 * Bounded async concurrency semaphore for per-target and per-edge execution limits (Plan Phase 2, Fix D5).
 */
export class Semaphore {
  private permits: number;
  private readonly maxPermits: number;
  private readonly waiters: Array<() => void> = [];

  constructor(maxPermits: number) {
    if (!Number.isInteger(maxPermits) || maxPermits < 1) {
      throw new Error(`Semaphore maxPermits must be a positive integer (got ${maxPermits})`);
    }
    this.maxPermits = maxPermits;
    this.permits = maxPermits;
  }

  get inFlight(): number {
    return this.maxPermits - this.permits;
  }

  get queueDepth(): number {
    return this.waiters.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new HandrailError("EDGE_UNAVAILABLE", "Semaphore acquisition aborted");
    }
    if (this.permits > 0) {
      this.permits -= 1;
      return this.createRelease();
    }
    await new Promise<void>((resolve, reject) => {
      const onWake = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(onWake);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new HandrailError("EDGE_UNAVAILABLE", "Semaphore acquisition aborted"));
      };
      this.waiters.push(onWake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    return this.createRelease();
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.permits = Math.min(this.maxPermits, this.permits + 1);
      }
    };
  }
}

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  halfOpenMaxProbes?: number;
  now?: () => Date;
}

/**
 * Three-state circuit breaker isolating Control Plane, Target DB, and Connector failures.
 */
export class CircuitBreaker {
  private readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly halfOpenMaxProbes: number;
  private readonly now: () => Date;

  private state: CircuitState = "closed";
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private halfOpenProbes = 0;

  constructor(opts: CircuitBreakerOptions) {
    this.name = opts.name;
    this.failureThreshold = opts.failureThreshold ?? 5;
    this.resetTimeoutMs = opts.resetTimeoutMs ?? 15_000;
    this.halfOpenMaxProbes = opts.halfOpenMaxProbes ?? 1;
    this.now = opts.now ?? (() => new Date());
  }

  getState(): CircuitState {
    if (this.state === "open" && this.openedAtMs !== null) {
      if (this.now().getTime() - this.openedAtMs >= this.resetTimeoutMs) {
        this.state = "half_open";
        this.halfOpenProbes = 0;
      }
    }
    return this.state;
  }

  canExecute(): boolean {
    const st = this.getState();
    if (st === "closed") return true;
    if (st === "open") return false;
    return this.halfOpenProbes < this.halfOpenMaxProbes;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.canExecute()) {
      throw new HandrailError("EDGE_UNAVAILABLE", `Circuit breaker '${this.name}' is open`);
    }
    const isHalfOpen = this.getState() === "half_open";
    if (isHalfOpen) {
      this.halfOpenProbes += 1;
    }
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }

  recordSuccess(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.halfOpenProbes = 0;
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === "half_open" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "open";
      this.openedAtMs = this.now().getTime();
      this.halfOpenProbes = 0;
    }
  }
}

/**
 * Full-jitter exponential backoff to avoid thundering herds after Control Plane or DB restarts.
 */
export function computeFullJitterBackoffMs(
  attempt: number,
  baseMs = 200,
  maxMs = 15_000,
  rng: () => number = Math.random
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, Math.min(20, attempt))));
  return Math.max(10, Math.floor(rng() * exp));
}
