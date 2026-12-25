import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTROL_PLANE_TABLES,
  TARGET_FIXTURE_TABLES,
  generateDdl,
  type DbEngine,
} from "../../tests/support/schema-spec.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const outputs: Array<{ path: string; engine: DbEngine; target: boolean; banner: string }> = [
  {
    path: "db/migrations/002_handbook_v1_schema.sql",
    engine: "postgres",
    target: false,
    banner: "Handrail v1 Control Plane Schema (PostgreSQL)",
  },
  {
    path: "db/sqlite/001_control_plane.sql",
    engine: "sqlite",
    target: false,
    banner: "Handrail v1 Control Plane Schema (SQLite STRICT)",
  },
  {
    path: "db/mysql/001_control_plane.sql",
    engine: "mysql",
    target: false,
    banner: "Handrail v1 Control Plane Schema (MySQL 8.4 InnoDB)",
  },
  {
    path: "db/target/002_customers_pg.sql",
    engine: "postgres",
    target: true,
    banner: "Handrail Synthetic Pilot Target Fixture (PostgreSQL)",
  },
  {
    path: "db/target/002_customers_sqlite.sql",
    engine: "sqlite",
    target: true,
    banner: "Handrail Synthetic Pilot Target Fixture (SQLite STRICT)",
  },
  {
    path: "db/target/002_customers_mysql.sql",
    engine: "mysql",
    target: true,
    banner: "Handrail Synthetic Pilot Target Fixture (MySQL 8.4 InnoDB)",
  },
];

for (const o of outputs) {
  const fullPath = resolve(root, o.path);
  mkdirSync(dirname(fullPath), { recursive: true });
  const sql = generateDdl(o.target ? TARGET_FIXTURE_TABLES : CONTROL_PLANE_TABLES, o.engine, o.banner);
  writeFileSync(fullPath, sql, "utf8");
  console.log(`Generated ${o.path}`);
}
