import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { cpus, totalmem } from "node:os";
import { describe, expect, it } from "vitest";
import { createFullPilotHarness } from "../support/integration-harness.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("shadow API throughput qualification", () => {
  it("sustains 5 proposal requests per second for five minutes with p95 below 500ms", async () => {
    const durationMs = Number(process.env.HANDRAIL_LOAD_DURATION_MS ?? 300_000);
    const intervalMs = 200;
    const requestCount = Math.floor(durationMs / intervalMs);
    const harness = await createFullPilotHarness("shadow-api-load", {
      rateLimitMax: requestCount + 100,
      rateLimitWindowMs: durationMs + 60_000,
    });
    let apiUrl = "";
    const latencies: number[] = [];
    const failures: Array<{ status: number; body: string }> = [];
    let accepted = 0;
    let nextIndex = 0;
    const startedAt = performance.now();

    try {
      apiUrl = await harness.app.listen({ host: "127.0.0.1", port: 0 });
      const worker = async () => {
        while (true) {
          const index = nextIndex++;
          if (index >= requestCount) return;
          const scheduledAt = startedAt + index * intervalMs;
          const wait = scheduledAt - performance.now();
          if (wait > 0) await sleep(wait);

          const requestStarted = performance.now();
          try {
            const response = await fetch(`${apiUrl}/v1/change-proposals`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${harness.agentToken}`,
                "idempotency-key": `load-${index.toString().padStart(6, "0")}`,
              },
              body: JSON.stringify({
                action_name: "customer.set_support_tier",
                environment: "staging",
                parameters: {
                  customer_id: index % 2 === 0 ? "cus_101" : "cus_102",
                  support_tier: index % 2 === 0 ? "priority" : "standard",
                },
                reason: "Five requests per second shadow-path benchmark",
                mode: "shadow",
              }),
              signal: AbortSignal.timeout(10_000),
            });
            const elapsed = performance.now() - requestStarted;
            latencies.push(elapsed);
            if (response.status === 202) {
              accepted += 1;
            } else {
              failures.push({ status: response.status, body: (await response.text()).slice(0, 240) });
            }
          } catch (error) {
            latencies.push(performance.now() - requestStarted);
            failures.push({ status: 0, body: error instanceof Error ? error.message : String(error) });
          }
        }
      };

      await Promise.all(Array.from({ length: 10 }, () => worker()));
      while (performance.now() - startedAt < durationMs) {
        const remainingWindow = startedAt + durationMs - performance.now();
        await sleep(Math.max(1, Math.ceil(remainingWindow)));
      }
      const finishedAt = performance.now();
      const sorted = [...latencies].sort((a, b) => a - b);
      const percentile = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
      const report = {
        planned_requests: requestCount,
        accepted,
        failures: failures.length,
        actual_duration_ms: finishedAt - startedAt,
        achieved_requests_per_second: Number((requestCount / ((finishedAt - startedAt) / 1000)).toFixed(3)),
        latency_ms: {
          p50: Number(percentile(0.5).toFixed(2)),
          p95: Number(percentile(0.95).toFixed(2)),
          p99: Number(percentile(0.99).toFixed(2)),
          max: Number(Math.max(...latencies).toFixed(2)),
        },
        benchmark: {
          target_rps: 5,
          target_duration_ms: durationMs,
          target_p95_ms: 500,
          runtime: process.version,
          platform: process.platform,
          arch: process.arch,
          cpu_count: cpus().length,
          memory_bytes: totalmem(),
        },
        sample_failures: failures.slice(0, 10),
      };
      const evidenceDir = resolve(import.meta.dirname, "../../test-results");
      mkdirSync(evidenceDir, { recursive: true });
      writeFileSync(resolve(evidenceDir, "shadow-api-load.json"), JSON.stringify(report, null, 2));
      process.stdout.write(`HANDRAIL_LOAD_REPORT=${JSON.stringify(report)}\n`);
      expect(accepted, JSON.stringify(report)).toBe(requestCount);
      expect(failures, JSON.stringify(report)).toHaveLength(0);
      expect(finishedAt - startedAt, JSON.stringify(report)).toBeGreaterThanOrEqual(durationMs);
      expect(percentile(0.95), JSON.stringify(report)).toBeLessThan(500);
    } finally {
      await harness.cleanup();
    }
  }, 360_000);
});
