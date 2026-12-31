#!/usr/bin/env node
import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { HandrailTelemetry } from "@handrail/observability";
import {
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  resolveSecretValue,
  SqliteControlPlaneStore,
  type ControlPlaneStore,
} from "@handrail/proposal-domain";
import { CheckpointOutboxPublisher, HttpCheckpointQueueClient } from "./checkpoint-publisher.js";
import { WorkersRuntime } from "./runtime.js";

export * from "./runtime.js";
export * from "./checkpoint-publisher.js";

export interface WorkersHealthServerOptions {
  runtime: WorkersRuntime;
  telemetry: HandrailTelemetry;
  store: ControlPlaneStore;
  startedAtMs?: number;
}

/**
 * Lightweight internal HTTP probe & Prometheus metrics endpoint for `@handrail/workers`
 * (`GET /healthz`, `GET /readyz`, `GET /metrics`).
 */
export function createWorkersHealthServer(opts: WorkersHealthServerOptions): Server {
  const startedAtMs = opts.startedAtMs ?? Date.now();
  return createServer(async (req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0];
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    if (urlPath === "/healthz" || urlPath === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          service: "handrail-workers",
          uptime_seconds: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
        })
      );
      return;
    }
    if (urlPath === "/readyz" || urlPath === "/ready") {
      const readiness = opts.runtime.getReadinessStatus();
      let dbReachable: boolean;
      try {
        await opts.store.listActiveTenantIds();
        dbReachable = true;
      } catch {
        dbReachable = false;
      }
      const ok = readiness.ready && dbReachable;
      res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...readiness, db_reachable: dbReachable }));
      return;
    }
    if (urlPath === "/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
      res.end(opts.telemetry.toPrometheusText());
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });
}

async function main() {
  const sqlitePath = process.env.HANDRAIL_CP_SQLITE_PATH?.trim();
  const databaseUrl = resolveSecretValue(process.env, "DATABASE_URL");
  if (process.env.NODE_ENV === "production" && !databaseUrl) {
    throw new Error("DATABASE_URL is required for @handrail/workers in production");
  }

  let pool: Pool | null = null;
  const store = sqlitePath
    ? new SqliteControlPlaneStore(openControlPlaneSqlite(sqlitePath))
    : (() => {
        pool = new Pool({
          connectionString: databaseUrl ?? "postgres://handrail:handrail@localhost:5432/handrail",
          max: Number(process.env.PG_POOL_MAX ?? 10),
          idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS ?? 30_000),
          connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS ?? 5_000),
          statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS ?? 10_000),
        });
        return new PostgresControlPlaneStore(pool);
      })();

  const telemetry = new HandrailTelemetry({ serviceName: "handrail-workers" });

  const checkpointServiceUrl = process.env.HANDRAIL_CHECKPOINT_SERVICE_URL?.trim();
  const checkpointAuthToken = resolveSecretValue(process.env, "HANDRAIL_CHECKPOINT_SERVICE_TOKEN");
  let checkpointPublisher: CheckpointOutboxPublisher | undefined;
  if (checkpointServiceUrl) {
    if (!checkpointAuthToken) {
      throw new Error(
        "HANDRAIL_CHECKPOINT_SERVICE_TOKEN (or _FILE) is required when HANDRAIL_CHECKPOINT_SERVICE_URL is configured"
      );
    }
    const client = new HttpCheckpointQueueClient({
      baseUrl: checkpointServiceUrl,
      authToken: checkpointAuthToken,
      mtlsFingerprint: process.env.HANDRAIL_CHECKPOINT_MTLS_FINGERPRINT?.trim() || undefined,
    });
    checkpointPublisher = new CheckpointOutboxPublisher({
      store,
      queue: client,
      receiptClient: client,
      telemetry,
    });
  }

  const runtime = new WorkersRuntime({
    store,
    telemetry,
    checkpointPublisher,
    sweepIntervalMs: Number(process.env.HANDRAIL_WORKER_SWEEP_INTERVAL_MS ?? 5_000),
    evidenceVerifyIntervalMs: Number(process.env.HANDRAIL_WORKER_EVIDENCE_INTERVAL_MS ?? 60_000),
    alertEvalIntervalMs: Number(process.env.HANDRAIL_WORKER_ALERT_INTERVAL_MS ?? 30_000),
    keepProcessAlive: true,
    onError: (err) => {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: "handrail-workers",
          event: "worker_tick_error",
          error: err instanceof Error ? err.message : String(err),
        })
      );
    },
    onEvidenceTamper: (brokenAggregates) => {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: "handrail-workers",
          event: "evidence_chain_tamper_detected",
          severity: "CRITICAL",
          broken_aggregates: brokenAggregates,
        })
      );
    },
  });

  const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
  const healthHost = process.env.WORKER_HEALTH_HOST?.trim() || "0.0.0.0";
  let healthServer: Server | null = null;
  if (Number.isFinite(healthPort) && healthPort > 0) {
    healthServer = createWorkersHealthServer({ runtime, telemetry, store });
    await new Promise<void>((resolveReady, rejectReady) => {
      healthServer!.once("error", rejectReady);
      healthServer!.listen(healthPort, healthHost, () => {
        healthServer!.off("error", rejectReady);
        resolveReady();
      });
    });
  }

  const shutdown = async () => {
    if (healthServer) {
      await new Promise<void>((r) => healthServer!.close(() => r()));
    }
    await runtime.stop();
    if (pool) await pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  runtime.start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
