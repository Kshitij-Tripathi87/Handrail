import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openControlPlaneSqlite } from "@handrail/proposal-domain";
import { applySqliteControlPlaneMigrations } from "./index.js";
import {
  createSqliteBackup,
  listSqliteBackups,
  restoreSqliteBackup,
  verifySqliteBackup,
} from "./db-backup.js";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../db/sqlite");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Control Plane SQLite atomic backup & restore", () => {
  it("creates verified SHA-256 backups, detects tampering, restores after loss, and prunes old snapshots", () => {
    const root = mkdtempSync(join(tmpdir(), "handrail-db-backup-"));
    tempDirs.push(root);
    const dbPath = join(root, "control-plane.sqlite");
    const backupDir = join(root, "backups");

    const db = openControlPlaneSqlite(dbPath);
    try {
      applySqliteControlPlaneMigrations(db, MIGRATIONS_DIR);
      db.prepare(
        "INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, ?, ?, ?)"
      ).run("22222222-2222-4222-8222-222222222222", "Acme Backup Org", "us-east-1", "active", "2027-01-02T00:00:00.000Z");
      db.prepare(
        "INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
        "shared_rls",
        90,
        "active",
        "2027-01-02T00:00:00.000Z"
      );

      const snap1 = createSqliteBackup(db, {
        backupDir,
        label: "initial",
        retainCount: 2,
        now: new Date("2027-01-02T10:00:00.000Z"),
      });
      expect(existsSync(snap1.backupPath)).toBe(true);
      expect(existsSync(snap1.manifestPath)).toBe(true);
      expect(snap1.manifest.integrity_check).toBe("ok");
      expect(snap1.manifest.table_counts.organizations).toBe(1);
      expect(snap1.manifest.table_counts.tenants).toBe(1);

      const verified = verifySqliteBackup(snap1.backupPath);
      expect(verified.ok).toBe(true);
      expect(verified.sha256).toBe(snap1.manifest.sha256);

      // Retention pruning: create 2 more snapshots with retainCount=2 -> oldest pruned
      const snap2 = createSqliteBackup(db, {
        backupDir,
        label: "second",
        retainCount: 2,
        now: new Date("2027-01-02T10:05:00.000Z"),
      });
      const snap3 = createSqliteBackup(db, {
        backupDir,
        label: "third",
        retainCount: 2,
        now: new Date("2027-01-02T10:10:00.000Z"),
      });
      const listed = listSqliteBackups(backupDir);
      expect(listed).toHaveLength(2);
      expect(listed.map((i) => i.backupPath)).toEqual([snap3.backupPath, snap2.backupPath]);

      // Tampering with 1 byte MUST fail verification and restore cleanly
      const raw = readFileSync(snap2.backupPath);
      raw[0] = raw[0] ^ 0xff;
      writeFileSync(snap2.backupPath, raw);
      expect(() => verifySqliteBackup(snap2.backupPath)).toThrow(/checksum mismatch/i);
      expect(() => restoreSqliteBackup(snap2.backupPath, dbPath, { backupDir })).toThrow(/checksum mismatch/i);
    } finally {
      db.close();
    }

    // Delete primary database and restore cleanly from snap3
    const latest = listSqliteBackups(backupDir)[0];
    expect(latest).toBeTruthy();
    rmSync(dbPath, { force: true });
    expect(existsSync(dbPath)).toBe(false);

    const restored = restoreSqliteBackup(latest!.backupPath, dbPath, { backupDir });
    expect(restored.tableCounts.tenants).toBe(1);

    const reopened = openControlPlaneSqlite(dbPath);
    try {
      const row = reopened
        .prepare("SELECT name FROM organizations WHERE id = ?")
        .get("22222222-2222-4222-8222-222222222222") as { name: string } | undefined;
      expect(row?.name).toBe("Acme Backup Org");
    } finally {
      reopened.close();
    }
  });
});
