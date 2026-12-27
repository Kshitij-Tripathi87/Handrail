#!/usr/bin/env node
/**
 * Repeatable, guarded synthetic demo target reset CLI (HR-D12-004).
 *
 * Refuses execution if NODE_ENV=production, HANDRAIL_DEPLOYMENT_MODE=pilot|production,
 * HANDRAIL_ALLOW_SYNTHETIC_RESET!=true, or if target host/database is not an
 * allowlisted disposable synthetic target.
 *
 * Usage:
 *   HANDRAIL_ALLOW_SYNTHETIC_RESET=true pnpm --filter @handrail/tests demo:reset -- --engine=postgres --url=postgres://...
 *   HANDRAIL_ALLOW_SYNTHETIC_RESET=true pnpm --filter @handrail/tests demo:reset -- --engine=sqlite --path=/tmp/demo.sqlite
 */
import { Pool } from "pg";
import { openControlPlaneSqlite } from "@handrail/proposal-domain";
import {
  EXPECTED_SYNTHETIC_DATASET_DIGEST,
  resetSyntheticPostgresTarget,
  resetSyntheticSqliteTarget,
} from "../support/synthetic-demo-fixture.js";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of argv) {
    if (arg.startsWith("--") && arg.includes("=")) {
      const idx = arg.indexOf("=");
      out[arg.slice(2, idx)] = arg.slice(idx + 1);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const engine = (args.engine ?? "postgres").toLowerCase();
  const allowSyntheticReset = process.env.HANDRAIL_ALLOW_SYNTHETIC_RESET === "true";

  if (engine === "postgres") {
    const url = args.url ?? process.env.TARGET_DATABASE_URL ?? process.env.HANDRAIL_DB_URL;
    if (!url) {
      throw new Error("Provide --url=postgres://... or set TARGET_DATABASE_URL");
    }
    const pool = new Pool({ connectionString: url, max: 2 });
    try {
      const res = await resetSyntheticPostgresTarget(pool, {
        allowSyntheticReset,
        databaseUrl: url,
      });
      if (res.datasetDigest !== EXPECTED_SYNTHETIC_DATASET_DIGEST) {
        throw new Error(`Synthetic dataset digest mismatch: ${res.datasetDigest}`);
      }
      console.log(
        JSON.stringify(
          {
            reset: true,
            engine: "postgres",
            customer_count: res.rows.length,
            receipts_cleared: res.receiptsCleared,
            dataset_digest: res.datasetDigest,
          },
          null,
          2
        )
      );
    } finally {
      await pool.end();
    }
    return;
  }

  if (engine === "sqlite") {
    const path = args.path;
    if (!path) {
      throw new Error("Provide --path=/path/to/synthetic-target.sqlite");
    }
    const db = openControlPlaneSqlite(path);
    try {
      const res = resetSyntheticSqliteTarget(db, {
        allowSyntheticReset,
        sqlitePath: path,
      });
      if (res.datasetDigest !== EXPECTED_SYNTHETIC_DATASET_DIGEST) {
        throw new Error(`Synthetic dataset digest mismatch: ${res.datasetDigest}`);
      }
      console.log(
        JSON.stringify(
          {
            reset: true,
            engine: "sqlite",
            customer_count: res.rows.length,
            receipts_cleared: res.receiptsCleared,
            dataset_digest: res.datasetDigest,
          },
          null,
          2
        )
      );
    } finally {
      db.close();
    }
    return;
  }

  throw new Error(`Unsupported engine '${engine}'. Supported: postgres, sqlite`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
