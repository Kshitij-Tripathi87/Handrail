import { createRequire } from "node:module";
import type { SqliteDatabaseLike } from "@handrail/db-adapters";

const require = createRequire(import.meta.url);

export type SqliteDatabase = SqliteDatabaseLike;

export function openSqlite(path: string): SqliteDatabase {
  const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDatabaseLike };
  return new mod.DatabaseSync(path);
}
