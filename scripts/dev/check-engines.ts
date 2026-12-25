#!/usr/bin/env node
/**
 * Runtime probe for Tier 1 (SQLite) and Tier 2 (PostgreSQL / MySQL) test engines.
 * Reads actual server versions, performs a write/rollback check, and exits non-zero
 * if any engine configured in HANDRAIL_TEST_ENGINES is unreachable.
 */

import { DatabaseSync } from "node:sqlite";

type EngineName = "sqlite" | "postgres" | "mysql";

interface ProbeResult {
  engine: EngineName;
  reachable: boolean;
  version?: string;
  writeRollbackOk?: boolean;
  durationMs: number;
  error?: string;
}

const configured = (process.env.HANDRAIL_TEST_ENGINES ?? "sqlite")
  .split(",")
  .map((s) => s.trim())
  .filter((s): s is EngineName => s === "sqlite" || s === "postgres" || s === "mysql");

async function probeSqlite(): Promise<ProbeResult> {
  const start = performance.now();
  try {
    const db = new DatabaseSync(":memory:");
    const row = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
    db.exec("BEGIN IMMEDIATE; CREATE TABLE _probe (id INTEGER PRIMARY KEY) STRICT; ROLLBACK;");
    db.close();
    return {
      engine: "sqlite",
      reachable: true,
      version: row.v,
      writeRollbackOk: true,
      durationMs: Math.round(performance.now() - start),
    };
  } catch (err) {
    return {
      engine: "sqlite",
      reachable: false,
      durationMs: Math.round(performance.now() - start),
      error: (err as Error).message,
    };
  }
}

async function probePostgres(): Promise<ProbeResult> {
  const start = performance.now();
  const url = process.env.TARGET_DATABASE_URL ?? "postgres://handrail_test:handrail_test_only@127.0.0.1:5432/handrail_target_test";
  try {
    const { Client } = await import("pg");
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 3000 });
    await client.connect();
    try {
      const verRes = await client.query<{ server_version: string }>("SHOW server_version");
      await client.query("BEGIN");
      await client.query("CREATE TEMP TABLE _probe (id int)");
      await client.query("INSERT INTO _probe VALUES (1)");
      await client.query("ROLLBACK");
      return {
        engine: "postgres",
        reachable: true,
        version: verRes.rows[0]?.server_version,
        writeRollbackOk: true,
        durationMs: Math.round(performance.now() - start),
      };
    } finally {
      await client.end();
    }
  } catch (err) {
    return {
      engine: "postgres",
      reachable: false,
      durationMs: Math.round(performance.now() - start),
      error: (err as Error).message,
    };
  }
}

async function probeMysql(): Promise<ProbeResult> {
  const start = performance.now();
  const url = process.env.MYSQL_TARGET_URL ?? "mysql://handrail_test:handrail_test_only@127.0.0.1:3306/handrail_target_test";
  try {
    const mysql = await import("mysql2/promise" as string) as {
      createConnection: (opts: { uri: string; connectTimeout: number }) => Promise<{
        query: (sql: string) => Promise<[unknown[], unknown]>;
        beginTransaction: () => Promise<void>;
        rollback: () => Promise<void>;
        end: () => Promise<void>;
      }>;
    };
    const conn = await mysql.createConnection({ uri: url, connectTimeout: 3000 });
    try {
      const [rows] = await conn.query("SELECT VERSION() AS v");
      const version = (rows as Array<{ v: string }>)[0]?.v;
      await conn.beginTransaction();
      await conn.query("CREATE TEMPORARY TABLE _probe (id INT)");
      await conn.query("INSERT INTO _probe VALUES (1)");
      await conn.rollback();
      return {
        engine: "mysql",
        reachable: true,
        version,
        writeRollbackOk: true,
        durationMs: Math.round(performance.now() - start),
      };
    } finally {
      await conn.end();
    }
  } catch (err) {
    return {
      engine: "mysql",
      reachable: false,
      durationMs: Math.round(performance.now() - start),
      error: (err as Error).message,
    };
  }
}

async function main() {
  const results: ProbeResult[] = [];
  for (const engine of configured) {
    if (engine === "sqlite") results.push(await probeSqlite());
    if (engine === "postgres") results.push(await probePostgres());
    if (engine === "mysql") results.push(await probeMysql());
  }

  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), engines: results }, null, 2));
  const anyFailed = results.some((r) => !r.reachable || !r.writeRollbackOk);
  if (anyFailed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
