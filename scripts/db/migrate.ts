#!/usr/bin/env node
/**
 * Handrail Idempotent Rolling PostgreSQL 16 Migration Runner (PR-G P2.4).
 *
 * Guarantees:
 *   1. Acquires a PostgreSQL session advisory lock (`handrail:db:migrate:<target>`) so concurrent
 *      deployments/rollouts serialize cleanly.
 *   2. Verifies PostgreSQL server major version >= 16.
 *   3. Tracks every applied migration in `public.schema_migrations(version, sha256, applied_at)`.
 *   4. Fails closed on checksum drift if an already-applied migration file was modified.
 *   5. Applies each pending migration atomically inside a single transaction.
 *   6. For `control-plane` target, idempotently reconciles `handrail_cp_runtime` least-privilege
 *      grants and verifies `rolsuper = false` AND `rolbypassrls = false`.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type PgPoolClass = typeof import("../../apps/workers/node_modules/pg").Pool;

interface CliOptions {
  target: "control-plane" | "checkpoint";
  skipRuntimeRole: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let target: "control-plane" | "checkpoint" = "control-plane";
  let skipRuntimeRole = false;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--target=checkpoint") target = "checkpoint";
    else if (arg === "--target=control-plane") target = "control-plane";
    else if (arg === "--skip-runtime-role") skipRuntimeRole = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: migrate.ts [--target=control-plane|checkpoint] [--skip-runtime-role] [--dry-run]");
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return { target, skipRuntimeRole, dryRun };
}

function resolveDatabaseUrl(target: "control-plane" | "checkpoint"): string {
  const envKey = target === "checkpoint" ? "CHECKPOINT_DATABASE_URL" : "DATABASE_URL";
  const fileKey = `${envKey}_FILE`;
  const fromFile = process.env[fileKey]?.trim();
  if (fromFile) return readFileSync(fromFile, "utf8").trim();
  const direct = process.env[envKey]?.trim();
  if (direct) return direct;
  throw new Error(`Missing required ${envKey} (or ${fileKey}) for migration runner`);
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const requireFromWorkers = createRequire(resolve(repoRoot, "apps/workers/package.json"));
  const { Pool } = requireFromWorkers("pg") as { Pool: PgPoolClass };
  const migrationsDir =
    opts.target === "checkpoint"
      ? resolve(repoRoot, "db/checkpoint-service/postgres")
      : resolve(repoRoot, "db/migrations");
  const lockKey = `handrail:db:migrate:${opts.target}`;
  const databaseUrl = resolveDatabaseUrl(opts.target);

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });

  const client = await pool.connect();
  try {
    // 1. Serialize concurrent rollouts via PostgreSQL advisory lock
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [lockKey]);

    // 2. Verify PostgreSQL >= 16
    const verRes = await client.query<{ server_version_num: string; server_version: string }>(
      `SELECT current_setting('server_version_num') AS server_version_num, current_setting('server_version') AS server_version`
    );
    const verNum = Number.parseInt(verRes.rows[0]?.server_version_num ?? "0", 10);
    if (!Number.isFinite(verNum) || verNum < 160000) {
      throw new Error(
        `Handrail requires PostgreSQL 16+ (detected ${verRes.rows[0]?.server_version ?? "unknown"})`
      );
    }

    // 3. Ensure schema_migrations ledger exists
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version TEXT NOT NULL PRIMARY KEY,
        sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const existingRows = await client.query<{ version: string; sha256: string }>(
      `SELECT version, sha256 FROM public.schema_migrations ORDER BY version ASC`
    );
    const appliedByVersion = new Map(existingRows.rows.map((r) => [r.version, r.sha256]));

    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    let appliedCount = 0;
    let skippedCount = 0;

    for (const file of files) {
      const fullPath = resolve(migrationsDir, file);
      const sql = readFileSync(fullPath, "utf8");
      const hash = sha256Hex(sql);
      const prevHash = appliedByVersion.get(file);

      if (prevHash !== undefined) {
        if (prevHash !== hash) {
          throw new Error(
            `Migration checksum drift detected for '${file}': recorded=${prevHash}, current=${hash}. Refusing to proceed.`
          );
        }
        skippedCount += 1;
        continue;
      }

      if (opts.dryRun) {
        console.log(`[dry-run] pending migration: ${file} (sha256=${hash.slice(0, 12)})`);
        appliedCount += 1;
        continue;
      }

      console.log(`[migrate] applying ${file}...`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO public.schema_migrations (version, sha256, applied_at) VALUES ($1, $2, now())`,
          [file, hash]
        );
        await client.query("COMMIT");
        appliedCount += 1;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(
          `Migration '${file}' failed and was rolled back: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // 4. Reconcile restricted runtime role for Control Plane target
    if (opts.target === "control-plane" && !opts.skipRuntimeRole && !opts.dryRun) {
      const runtimeSqlPath = resolve(repoRoot, "deploy/pilot/sql/002_handrail_cp_runtime.sql");
      const runtimeSql = readFileSync(runtimeSqlPath, "utf8").replace(/^\\set\s+.*$/gm, "");
      await client.query(runtimeSql);

      const roleRes = await client.query<{
        rolname: string;
        rolcanlogin: boolean;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'handrail_cp_runtime'`
      );
      const role = roleRes.rows[0];
      if (!role || !role.rolcanlogin || role.rolsuper || role.rolbypassrls) {
        throw new Error(
          `Runtime role verification failed for handrail_cp_runtime: ${JSON.stringify(role ?? null)}`
        );
      }
      console.log(
        `[migrate] verified handrail_cp_runtime (rolcanlogin=true, rolsuper=false, rolbypassrls=false)`
      );
    }

    console.log(
      `[migrate] target=${opts.target} complete: applied=${appliedCount}, skipped=${skippedCount}, total=${files.length}`
    );
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]).catch(() => undefined);
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
