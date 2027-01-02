import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { openControlPlaneSqlite } from "@handrail/proposal-domain";

export type ControlPlaneSqliteDb = ReturnType<typeof openControlPlaneSqlite>;

const TRACKED_TABLES = [
  "organizations",
  "tenants",
  "users",
  "identity_accounts",
  "org_oidc_providers",
  "environments",
  "agent_clients",
  "change_proposals",
  "audit_events",
] as const;

export interface SqliteBackupManifest {
  schema_version: 1;
  engine: "sqlite";
  created_at: string;
  label: string;
  file: string;
  size_bytes: number;
  sha256: string;
  integrity_check: "ok";
  table_counts: Record<string, number>;
}

export interface SqliteBackupResult {
  backupPath: string;
  manifestPath: string;
  manifest: SqliteBackupManifest;
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function quoteSqliteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function formatBackupStamp(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}` +
    `-${pad(date.getUTCMilliseconds(), 3)}`
  );
}

function collectTableCounts(db: ControlPlaneSqliteDb): Record<string, number> {
  const counts: Record<string, number> = {};
  const existingRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;
  const existing = new Set(existingRows.map((r) => r.name));
  for (const table of TRACKED_TABLES) {
    if (!existing.has(table)) continue;
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
    counts[table] = Number(row?.cnt ?? 0);
  }
  return counts;
}

function assertSqliteIntegrity(db: ControlPlaneSqliteDb): void {
  const rows = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check?: string }>;
  const first = rows[0]?.integrity_check;
  if (rows.length !== 1 || first !== "ok") {
    throw new Error(`SQLite integrity check failed: ${JSON.stringify(rows)}`);
  }
}

export function manifestPathForBackup(backupPath: string): string {
  return `${backupPath}.manifest.json`;
}

/**
 * Create a transactionally consistent online snapshot of the Control Plane SQLite
 * database using `VACUUM INTO`, verify `PRAGMA integrity_check`, write a SHA-256
 * manifest, and enforce rolling retention.
 */
export function createSqliteBackup(
  db: ControlPlaneSqliteDb,
  opts: { backupDir: string; label?: string; retainCount?: number; now?: Date }
): SqliteBackupResult {
  const backupDir = resolve(opts.backupDir);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const now = opts.now ?? new Date();
  const safeLabel = (opts.label ?? "manual").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 32) || "manual";
  const fileName = `handrail-cp-${formatBackupStamp(now)}-${safeLabel}.sqlite`;
  const backupPath = join(backupDir, fileName);
  const manifestPath = manifestPathForBackup(backupPath);

  if (existsSync(backupPath)) {
    rmSync(backupPath, { force: true });
  }

  // Atomic online snapshot safe under active WAL writes.
  db.exec(`VACUUM INTO ${quoteSqliteString(backupPath)}`);

  const verifyDb = openControlPlaneSqlite(backupPath);
  let tableCounts: Record<string, number>;
  try {
    assertSqliteIntegrity(verifyDb);
    tableCounts = collectTableCounts(verifyDb);
  } finally {
    verifyDb.close();
  }

  const digest = sha256File(backupPath);
  const sizeBytes = statSync(backupPath).size;
  const manifest: SqliteBackupManifest = {
    schema_version: 1,
    engine: "sqlite",
    created_at: now.toISOString(),
    label: safeLabel,
    file: fileName,
    size_bytes: sizeBytes,
    sha256: digest,
    integrity_check: "ok",
    table_counts: tableCounts,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });

  const retainCount = opts.retainCount ?? 14;
  if (retainCount > 0) {
    pruneOldSqliteBackups(backupDir, retainCount);
  }

  return { backupPath, manifestPath, manifest };
}

export function listSqliteBackups(backupDir: string): Array<{
  backupPath: string;
  manifestPath: string;
  manifest: SqliteBackupManifest | null;
  sizeBytes: number;
}> {
  const dir = resolve(backupDir);
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir)
    .filter((name) => name.startsWith("handrail-cp-") && name.endsWith(".sqlite"))
    .sort()
    .reverse();

  return entries.map((name) => {
    const backupPath = join(dir, name);
    const manifestPath = manifestPathForBackup(backupPath);
    let manifest: SqliteBackupManifest | null = null;
    if (existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as SqliteBackupManifest;
      } catch {
        manifest = null;
      }
    }
    return {
      backupPath,
      manifestPath,
      manifest,
      sizeBytes: statSync(backupPath).size,
    };
  });
}

function pruneOldSqliteBackups(backupDir: string, retainCount: number): void {
  const all = listSqliteBackups(backupDir);
  const toDelete = all.slice(retainCount);
  for (const item of toDelete) {
    rmSync(item.backupPath, { force: true });
    rmSync(item.manifestPath, { force: true });
  }
}

export function verifySqliteBackup(
  backupPath: string,
  opts: { requireManifest?: boolean } = {}
): { ok: true; sha256: string; tableCounts: Record<string, number>; manifest: SqliteBackupManifest | null } {
  const absPath = resolve(backupPath);
  if (!existsSync(absPath)) {
    throw new Error(`Backup file not found: ${absPath}`);
  }
  const actualSha = sha256File(absPath);
  const manifestPath = manifestPathForBackup(absPath);
  let manifest: SqliteBackupManifest | null = null;

  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as SqliteBackupManifest;
    if (manifest.sha256 !== actualSha) {
      throw new Error(
        `Backup checksum mismatch for ${basename(absPath)}: expected ${manifest.sha256}, got ${actualSha}`
      );
    }
  } else if (opts.requireManifest !== false) {
    throw new Error(`Backup manifest missing for ${basename(absPath)} (expected ${basename(manifestPath)})`);
  }

  const verifyDb = openControlPlaneSqlite(absPath);
  let tableCounts: Record<string, number>;
  try {
    assertSqliteIntegrity(verifyDb);
    tableCounts = collectTableCounts(verifyDb);
  } finally {
    verifyDb.close();
  }

  return { ok: true, sha256: actualSha, tableCounts, manifest };
}

/**
 * Restore a verified SQLite backup into `targetDbPath` (taking an automatic
 * safety snapshot of any existing target database first).
 */
export function restoreSqliteBackup(
  backupPath: string,
  targetDbPath: string,
  opts: { backupDir?: string; requireManifest?: boolean } = {}
): {
  restoredPath: string;
  sha256: string;
  tableCounts: Record<string, number>;
  safetyBackupPath: string | null;
} {
  const verified = verifySqliteBackup(backupPath, { requireManifest: opts.requireManifest ?? true });
  const absTarget = resolve(targetDbPath);
  mkdirSync(dirname(absTarget), { recursive: true });

  let safetyBackupPath: string | null = null;
  if (existsSync(absTarget)) {
    const safetyDir = resolve(opts.backupDir ?? join(dirname(absTarget), "backups"));
    const existingDb = openControlPlaneSqlite(absTarget);
    try {
      const safety = createSqliteBackup(existingDb, {
        backupDir: safetyDir,
        label: "pre-restore",
        retainCount: 30,
      });
      safetyBackupPath = safety.backupPath;
    } finally {
      existingDb.close();
    }
  }

  // Remove stale WAL/SHM sidecars so SQLite never replays old WAL frames onto the restored image.
  rmSync(`${absTarget}-wal`, { force: true });
  rmSync(`${absTarget}-shm`, { force: true });
  copyFileSync(resolve(backupPath), absTarget);

  const restoredDb = openControlPlaneSqlite(absTarget);
  let restoredCounts: Record<string, number>;
  try {
    assertSqliteIntegrity(restoredDb);
    restoredCounts = collectTableCounts(restoredDb);
  } finally {
    restoredDb.close();
  }

  return {
    restoredPath: absTarget,
    sha256: verified.sha256,
    tableCounts: restoredCounts,
    safetyBackupPath,
  };
}
