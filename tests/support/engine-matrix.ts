import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseAdapter, Engine } from "@handrail/db-adapters";
import { createMysqlAdapter, createPostgresAdapter, createSqliteAdapter } from "@handrail/db-adapters";
import { createTempSqliteDb, type TempSqliteHandle } from "./temp-db.js";

const root = resolve(import.meta.dirname, "../..");

export interface EngineHarness {
  engine: Engine;
  adapter: DatabaseAdapter;
  execTargetSql(sql: string, params?: unknown[]): Promise<void>;
  queryTargetRows(sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
  cleanup(): Promise<void>;
}

export function getConfiguredEngines(): Engine[] {
  const raw = process.env.HANDRAIL_TEST_ENGINES ?? "sqlite";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is Engine => s === "sqlite" || s === "postgres" || s === "mysql");
}

export async function createTargetHarness(engine: Engine, suiteName: string): Promise<EngineHarness> {
  if (engine === "sqlite") {
    const handle: TempSqliteHandle = createTempSqliteDb(suiteName, "WAL");
    const ddl = readFileSync(resolve(root, "db/target/002_customers_sqlite.sql"), "utf8");
    handle.db.exec(ddl);
    const writer = handle.openExtraConnection();

    return {
      engine: "sqlite",
      adapter: createSqliteAdapter(handle.db),
      async execTargetSql(sql: string, params: unknown[] = []) {
        writer.prepare(sql).run(...(params as Array<string | number | bigint | null>));
      },
      async queryTargetRows(sql: string, params: unknown[] = []) {
        return writer.prepare(sql).all(...(params as Array<string | number | bigint | null>)) as Array<
          Record<string, unknown>
        >;
      },
      async cleanup() {
        handle.cleanup();
      },
    };
  }

  if (engine === "postgres") {
    const { Pool } = await import("pg");
    const url = process.env.TARGET_DATABASE_URL ?? "postgres://handrail_test:handrail_test_only@127.0.0.1:5432/handrail_target_test";
    const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3000 });
    const ddl = readFileSync(resolve(root, "db/target/002_customers_pg.sql"), "utf8");
    await pool.query(ddl);
    await pool.query("TRUNCATE TABLE handrail_execution_receipt, customers");

    return {
      engine: "postgres",
      adapter: createPostgresAdapter(pool),
      async execTargetSql(sql: string, params: unknown[] = []) {
        await pool.query(sql, params);
      },
      async queryTargetRows(sql: string, params: unknown[] = []) {
        const res = await pool.query(sql, params);
        return res.rows as Array<Record<string, unknown>>;
      },
      async cleanup() {
        await pool.end();
      },
    };
  }

  const mysql = await import("mysql2/promise");
  const url = process.env.MYSQL_TARGET_URL ?? "mysql://handrail_test:handrail_test_only@127.0.0.1:3306/handrail_target_test";
  const caPath = process.env.MYSQL_CA_CERT_PATH;
  const ssl = caPath
    ? {
        ca: readFileSync(caPath),
        rejectUnauthorized: true,
        // The ephemeral MySQL 8.4 service generates this server identity.
        // Its CA is copied from that exact service container and explicitly pinned.
        checkServerIdentity: (_host: string, cert: { subject?: { CN?: string } }) =>
          cert.subject?.CN === "MySQL_Server_8.4_Auto_Generated_Server_Certificate"
            ? undefined
            : new Error("Unexpected MySQL service certificate identity"),
      }
    : undefined;
  const pool = mysql.createPool({
    uri: url,
    waitForConnections: true,
    multipleStatements: true,
    ...(ssl ? { ssl } : {}),
  });
  const ddl = readFileSync(resolve(root, "db/target/002_customers_mysql.sql"), "utf8");
  await pool.query(ddl);
  await pool.query("TRUNCATE TABLE handrail_execution_receipt; TRUNCATE TABLE customers;");

  return {
    engine: "mysql",
    adapter: createMysqlAdapter(pool),
    async execTargetSql(sql: string, params: unknown[] = []) {
      await pool.query(sql, params);
    },
    async queryTargetRows(sql: string, params: unknown[] = []) {
      const [rows] = await pool.query(sql, params);
      return rows as Array<Record<string, unknown>>;
    },
    async cleanup() {
      await pool.end();
    },
  };
}
