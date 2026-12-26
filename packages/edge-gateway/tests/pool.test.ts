import { describe, expect, it } from "vitest";
import { CircuitBreaker, computeFullJitterBackoffMs, Semaphore } from "../src/resilience.js";

describe("@handrail/edge-gateway-core resilience primitives (Fix D5)", () => {
  it("Semaphore enforces strict upper bound on concurrent executions", async () => {
    const sem = new Semaphore(3);
    let current = 0;
    let peak = 0;

    await Promise.all(
      Array.from({ length: 12 }, () =>
        sem.run(async () => {
          current += 1;
          if (current > peak) peak = current;
          await new Promise((r) => setTimeout(r, 15));
          current -= 1;
        })
      )
    );

    expect(peak).toBe(3);
    expect(sem.inFlight).toBe(0);
    expect(sem.queueDepth).toBe(0);
  });

  it("CircuitBreaker trips open on consecutive failures and recovers via half-open probe", async () => {
    let nowMs = 1_000;
    const cb = new CircuitBreaker({
      name: "target-db",
      failureThreshold: 3,
      resetTimeoutMs: 5_000,
      now: () => new Date(nowMs),
    });

    for (let i = 0; i < 3; i += 1) {
      await expect(
        cb.execute(async () => {
          throw new Error("db down");
        })
      ).rejects.toThrow("db down");
    }
    expect(cb.getState()).toBe("open");
    await expect(cb.execute(async () => "should-not-run")).rejects.toThrow(/Circuit breaker 'target-db' is open/);

    // Advance past reset timeout -> half-open probe succeeds -> closed
    nowMs += 6_000;
    expect(cb.getState()).toBe("half_open");
    const res = await cb.execute(async () => "recovered");
    expect(res).toBe("recovered");
    expect(cb.getState()).toBe("closed");
  });

  it("computeFullJitterBackoffMs stays strictly bounded", () => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const delay = computeFullJitterBackoffMs(attempt, 100, 5000, () => 0.99);
      expect(delay).toBeGreaterThanOrEqual(10);
      expect(delay).toBeLessThanOrEqual(5000);
    }
  });
});
