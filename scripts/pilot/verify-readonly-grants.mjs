#!/usr/bin/env node
/**
 * Operator CLI wrapper for PILOT-SHADOW-002.
 * Uses verifyReadOnlyPostgresRole() from @handrail/db-adapters to prove a
 * PostgreSQL pilot role can SELECT approved snapshot columns and CANNOT read
 * PII or execute INSERT/UPDATE/DELETE/TRUNCATE/DDL.
 *
 * Usage (after `pnpm -r build`):
 *   HANDRAIL_SHADOW_DB_URL=postgres://handrail_shadow_reader:...@host:5432/crm \
 *     node scripts/pilot/verify-readonly-grants.mjs
 */

import { Pool } from "pg";
import { verifyReadOnlyPostgresRole } from "../../packages/db-adapters/dist/index.js";

const url = process.env.HANDRAIL_SHADOW_DB_URL ?? process.env.HANDRAIL_DB_URL;
if (!url) {
  console.error("Set HANDRAIL_SHADOW_DB_URL to the partner read-only PostgreSQL DSN.");
  process.exit(2);
}

const pool = new Pool({ connectionString: url });
verifyReadOnlyPostgresRole(pool)
  .then(async (report) => {
    await pool.end();
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  })
  .catch(async (err) => {
    await pool.end().catch(() => {});
    console.error(err);
    process.exit(1);
  });
