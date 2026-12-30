#!/usr/bin/env node
/**
 * Deterministically purges ephemeral local caches and test outputs without touching
 * source code, tests, lockfiles, or installed dependencies.
 */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const DIRECT_REMOVE = [
  ".tmp",
  "test-results",
  "coverage",
  ".pytest_cache",
  "apps/web/node_modules/.vite",
  "apps/web/.vite",
];

let removedCount = 0;

function removeTarget(absPath) {
  if (!existsSync(absPath)) return;
  rmSync(absPath, { recursive: true, force: true });
  removedCount += 1;
}

for (const rel of DIRECT_REMOVE) {
  removeTarget(join(ROOT, rel));
}

const SCAN_ROOTS = ["apps", "packages", "tests", "scripts", "examples"];

function walkAndClean(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "__pycache__" ||
        entry.name === ".pytest_cache" ||
        entry.name === ".vite" ||
        entry.name === "coverage" ||
        entry.name.endsWith(".egg-info")
      ) {
        removeTarget(full);
        continue;
      }
      walkAndClean(full);
    } else if (entry.isFile()) {
      if (
        entry.name.endsWith(".tsbuildinfo") ||
        entry.name.endsWith(".pyc") ||
        entry.name.endsWith(".sqlite") ||
        entry.name.endsWith(".sqlite-wal") ||
        entry.name.endsWith(".sqlite-shm")
      ) {
        // Only purge SQLite files under ephemeral output dirs, never fixtures
        if (entry.name.endsWith(".tsbuildinfo") || entry.name.endsWith(".pyc")) {
          removeTarget(full);
        } else if (statSync(full).isFile() && full.includes("test-results")) {
          removeTarget(full);
        }
      }
    }
  }
}

for (const rel of SCAN_ROOTS) {
  walkAndClean(join(ROOT, rel));
}

console.log(`Handrail clean complete: removed ${removedCount} ephemeral cache/output path(s).`);
