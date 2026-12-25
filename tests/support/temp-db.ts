import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "./sqlite.js";
import { openSqlite } from "./sqlite.js";

const TMP_ROOT = resolve(import.meta.dirname, "../../.tmp/tests");

export interface TempSqliteHandle {
  path: string;
  db: SqliteDatabase;
  openExtraConnection: () => SqliteDatabase;
  cleanup: () => void;
}

export function createTempSqliteDb(suiteName: string, mode: "WAL" | "DELETE" = "WAL"): TempSqliteHandle {
  const dir = resolve(TMP_ROOT, suiteName);
  mkdirSync(dir, { recursive: true });
  const dbPath = resolve(dir, `${randomUUID()}.sqlite`);

  const openConn = () => {
    const conn = openSqlite(dbPath);
    conn.exec(`PRAGMA journal_mode = ${mode};`);
    conn.exec("PRAGMA foreign_keys = ON;");
    conn.exec("PRAGMA busy_timeout = 5000;");
    return conn;
  };

  const primary = openConn();
  const extras: SqliteDatabase[] = [];

  return {
    path: dbPath,
    db: primary,
    openExtraConnection: () => {
      const extra = openConn();
      extras.push(extra);
      return extra;
    },
    cleanup: () => {
      for (const extra of extras) {
        try {
          extra.close();
        } catch {
          // ignore
        }
      }
      try {
        primary.close();
      } catch {
        // ignore
      }
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          rmSync(`${dbPath}${suffix}`, { force: true });
        } catch {
          // ignore
        }
      }
    },
  };
}
