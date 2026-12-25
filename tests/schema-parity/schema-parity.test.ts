import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openSqlite } from "../support/sqlite.js";
import {
  CONTROL_PLANE_TABLES,
  TARGET_FIXTURE_TABLES,
  generateDdl,
} from "../support/schema-spec.js";
import { checkSqliteParity } from "../support/schema-parity.js";

const root = resolve(import.meta.dirname, "../..");

describe("Multi-engine schema parity (M1-06 / M1-07)", () => {
  it("matches checked-in DDL files byte-for-byte with generator output (no drift)", () => {
    const checks: Array<{ file: string; tables: typeof CONTROL_PLANE_TABLES; engine: "postgres" | "mysql" | "sqlite"; banner: string }> = [
      {
        file: "db/migrations/002_handbook_v1_schema.sql",
        tables: CONTROL_PLANE_TABLES,
        engine: "postgres",
        banner: "Handrail v1 Control Plane Schema (PostgreSQL)",
      },
      {
        file: "db/sqlite/001_control_plane.sql",
        tables: CONTROL_PLANE_TABLES,
        engine: "sqlite",
        banner: "Handrail v1 Control Plane Schema (SQLite STRICT)",
      },
      {
        file: "db/mysql/001_control_plane.sql",
        tables: CONTROL_PLANE_TABLES,
        engine: "mysql",
        banner: "Handrail v1 Control Plane Schema (MySQL 8.4 InnoDB)",
      },
      {
        file: "db/target/002_customers_pg.sql",
        tables: TARGET_FIXTURE_TABLES,
        engine: "postgres",
        banner: "Handrail Synthetic Pilot Target Fixture (PostgreSQL)",
      },
      {
        file: "db/target/002_customers_sqlite.sql",
        tables: TARGET_FIXTURE_TABLES,
        engine: "sqlite",
        banner: "Handrail Synthetic Pilot Target Fixture (SQLite STRICT)",
      },
      {
        file: "db/target/002_customers_mysql.sql",
        tables: TARGET_FIXTURE_TABLES,
        engine: "mysql",
        banner: "Handrail Synthetic Pilot Target Fixture (MySQL 8.4 InnoDB)",
      },
    ];

    for (const c of checks) {
      const actual = readFileSync(resolve(root, c.file), "utf8").replace(/\r\n/g, "\n");
      const expected = generateDdl(c.tables, c.engine, c.banner);
      expect(actual).toBe(expected);
    }
  });

  it("verifies live SQLite 3.54+ STRICT schema parity and audit_events append-only trigger", () => {
    const cpDb = openSqlite(":memory:");
    cpDb.exec("PRAGMA foreign_keys = ON;");
    cpDb.exec(readFileSync(resolve(root, "db/sqlite/001_control_plane.sql"), "utf8"));
    expect(checkSqliteParity(cpDb, CONTROL_PLANE_TABLES)).toEqual([]);

    // Verify append-only enforcement on audit_events
    cpDb.exec(`
      INSERT INTO organizations VALUES ('org-1', 'Org', 'us', 'active', '2026-12-25T00:00:00Z');
      INSERT INTO tenants VALUES ('ten-1', 'org-1', 'shared', 90, 'active', '2026-12-25T00:00:00Z');
      INSERT INTO audit_events VALUES ('ev-1', 'ten-1', 'prop-1', 1, 'proposal.created', 'agent-1', 'agent', '{}', NULL, 'd1', '2026-12-25T00:00:00Z');
    `);
    expect(() => cpDb.exec("UPDATE audit_events SET digest = 'tampered' WHERE id = 'ev-1'")).toThrowError(/append-only/);
    expect(() => cpDb.exec("DELETE FROM audit_events WHERE id = 'ev-1'")).toThrowError(/append-only/);
    cpDb.close();

    const targetDb = openSqlite(":memory:");
    targetDb.exec(readFileSync(resolve(root, "db/target/002_customers_sqlite.sql"), "utf8"));
    expect(checkSqliteParity(targetDb, TARGET_FIXTURE_TABLES)).toEqual([]);
    targetDb.close();
  });
});
