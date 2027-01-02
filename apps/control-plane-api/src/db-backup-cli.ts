#!/usr/bin/env node
/**
 * Handrail Control Plane Database Backup & Restore CLI.
 *
 * Commands:
 *   backup   [--label <name>]   Create & verify an atomic SQLite (or pg_dump) backup with SHA-256 manifest
 *   list                        List verified backups with timestamps, sizes, and table counts
 *   verify   <backup-file>      Verify SHA-256 checksum and SQLite integrity_check
 *   restore  <backup-file>      Verify backup, take safety snapshot, and restore Control Plane DB
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openControlPlaneSqlite } from "@handrail/proposal-domain";
import {
  createSqliteBackup,
  listSqliteBackups,
  restoreSqliteBackup,
  verifySqliteBackup,
} from "./db-backup.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const DATA_DIR = resolve(process.env.HANDRAIL_DATA_DIR ?? join(ROOT, ".handrail-local"));
const SQLITE_PATH = resolve(process.env.HANDRAIL_SQLITE_PATH ?? join(DATA_DIR, "control-plane.sqlite"));
const BACKUP_DIR = resolve(process.env.HANDRAIL_BACKUP_DIR ?? join(DATA_DIR, "backups"));

function runPostgresBackup(databaseUrl: string, label: string): void {
  mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `handrail-pg-${stamp}-${label}.dump`;
  const dumpPath = join(BACKUP_DIR, fileName);
  execFileSync("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", dumpPath, databaseUrl], {
    stdio: "inherit",
  });
  const sha256 = createHash("sha256").update(readFileSync(dumpPath)).digest("hex");
  writeFileSync(
    `${dumpPath}.manifest.json`,
    JSON.stringify({ schema_version: 1, engine: "postgres", created_at: new Date().toISOString(), file: fileName, sha256 }, null, 2),
    { mode: 0o600 }
  );
  console.log(JSON.stringify({ ok: true, engine: "postgres", backupPath: dumpPath, sha256 }, null, 2));
}

function main(): void {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const cmd = args[0] ?? "backup";
  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (cmd === "backup") {
    const labelIdx = args.indexOf("--label");
    const label = labelIdx >= 0 && args[labelIdx + 1] ? args[labelIdx + 1] : "manual";
    if (databaseUrl) {
      runPostgresBackup(databaseUrl, label);
      return;
    }
    if (!existsSync(SQLITE_PATH)) {
      console.error(`No SQLite database found at ${SQLITE_PATH}. Start the app first with \`pnpm run start:app\`.`);
      process.exit(1);
    }
    const db = openControlPlaneSqlite(SQLITE_PATH);
    try {
      const res = createSqliteBackup(db, { backupDir: BACKUP_DIR, label });
      console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    } finally {
      db.close();
    }
    return;
  }

  if (cmd === "list") {
    const items = listSqliteBackups(BACKUP_DIR);
    console.log(JSON.stringify({ backupDir: BACKUP_DIR, count: items.length, backups: items }, null, 2));
    return;
  }

  if (cmd === "verify") {
    const target = args[1];
    if (!target) {
      console.error("Usage: db-backup-cli verify <backup-file>");
      process.exit(1);
    }
    const res = verifySqliteBackup(target);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "restore") {
    const target = args[1];
    if (!target) {
      console.error("Usage: db-backup-cli restore <backup-file>");
      process.exit(1);
    }
    if (databaseUrl) {
      execFileSync("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--dbname", databaseUrl, resolve(target)], {
        stdio: "inherit",
      });
      console.log(JSON.stringify({ ok: true, engine: "postgres", restoredFrom: resolve(target) }, null, 2));
      return;
    }
    const res = restoreSqliteBackup(target, SQLITE_PATH, { backupDir: BACKUP_DIR });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return;
  }

  console.error(`Unknown command '${cmd}'. Use: backup | list | verify <file> | restore <file>`);
  process.exit(1);
}

main();
