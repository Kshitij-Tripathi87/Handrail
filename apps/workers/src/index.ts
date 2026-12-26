#!/usr/bin/env node
import { Pool } from "pg";
import { HandrailTelemetry } from "@handrail/observability";
import {
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  resolveSecretValue,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import { WorkersRuntime } from "./runtime.js";

export * from "./runtime.js";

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
  const runtime = new WorkersRuntime({
    store,
    telemetry,
    sweepIntervalMs: Number(process.env.HANDRAIL_WORKER_SWEEP_INTERVAL_MS ?? 5_000),
  });

  const shutdown = async () => {
    await runtime.stop();
    if (pool) await pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  runtime.start();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
