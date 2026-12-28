import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Pool } from "pg";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
import type { Engine } from "@handrail/db-adapters";
import type { SqliteDb } from "@handrail/proposal-domain";
import type { EngineHarness } from "./engine-matrix.js";

const ROOT = resolve(import.meta.dirname, "../..");

export interface SyntheticCustomerRow {
  readonly customer_id: string;
  readonly account_name: string;
  readonly support_tier: "standard" | "priority";
  readonly email: string;
  readonly phone: string;
  readonly payment_reference: string;
  readonly version: number;
  readonly updated_at: string;
}

export const SYNTHETIC_DEMO_BASELINE_UPDATED_AT = "2026-12-27T00:00:00.000Z";

export const SYNTHETIC_ALLOWED_DATABASE_NAMES = new Set(["crm_target", "handrail_target_test"]);

export const SYNTHETIC_ALLOWED_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "target-postgres",
  "target-mysql",
]);

/**
 * Deterministic 5-row synthetic customer dataset (cus_101 .. cus_105).
 * Explicitly synthetic — never references real customer identities or PII.
 *
 * Scenario mapping:
 * - cus_101: shadow evaluation & standard -> priority approval happy path
 * - cus_102: synthetic live approval -> apply -> readback -> conditional undo
 * - cus_103: NO_OP unchanged priority tier (zero mutation)
 * - cus_104: stale-version / concurrent drift conflict (STALE)
 * - cus_105: lost-ACK commit -> RECONCILIATION_REQUIRED receipt readback
 */
export const SYNTHETIC_DEMO_CUSTOMERS: readonly SyntheticCustomerRow[] = [
  {
    customer_id: "cus_101",
    account_name: "Northstar Enterprise [SYNTHETIC]",
    support_tier: "standard",
    email: "cfo@northstar.synthetic.invalid",
    phone: "+1-555-0101",
    payment_reference: "syn_pay_ref_901",
    version: 1,
    updated_at: SYNTHETIC_DEMO_BASELINE_UPDATED_AT,
  },
  {
    customer_id: "cus_102",
    account_name: "Vanguard Retail [SYNTHETIC]",
    support_tier: "standard",
    email: "ops@vanguard.synthetic.invalid",
    phone: "+1-555-0102",
    payment_reference: "syn_pay_ref_902",
    version: 1,
    updated_at: SYNTHETIC_DEMO_BASELINE_UPDATED_AT,
  },
  {
    customer_id: "cus_103",
    account_name: "Harbor Health [SYNTHETIC]",
    support_tier: "priority",
    email: "it@harbor.synthetic.invalid",
    phone: "+1-555-0103",
    payment_reference: "syn_pay_ref_903",
    version: 3,
    updated_at: SYNTHETIC_DEMO_BASELINE_UPDATED_AT,
  },
  {
    customer_id: "cus_104",
    account_name: "Summit Freight [SYNTHETIC]",
    support_tier: "standard",
    email: "eng@summit.synthetic.invalid",
    phone: "+1-555-0104",
    payment_reference: "syn_pay_ref_904",
    version: 2,
    updated_at: SYNTHETIC_DEMO_BASELINE_UPDATED_AT,
  },
  {
    customer_id: "cus_105",
    account_name: "Redwood Bio [SYNTHETIC]",
    support_tier: "standard",
    email: "sec@redwood.synthetic.invalid",
    phone: "+1-555-0105",
    payment_reference: "syn_pay_ref_905",
    version: 4,
    updated_at: SYNTHETIC_DEMO_BASELINE_UPDATED_AT,
  },
] as const;

export interface SyntheticResetGuardContext {
  nodeEnv?: string;
  deploymentMode?: string;
  allowSyntheticReset?: boolean;
  databaseUrl?: string;
  sqlitePath?: string;
}

/**
 * Fail-closed guard preventing the synthetic demo seed/reset workflow from
 * ever executing against a production, partner-pilot, or non-demo database.
 */
export function assertSyntheticDemoResetAllowed(ctx: SyntheticResetGuardContext): void {
  const nodeEnv = (ctx.nodeEnv ?? process.env.NODE_ENV ?? "development").trim().toLowerCase();
  if (nodeEnv === "production") {
    throw new HandrailError(
      "FORBIDDEN",
      "Refusing synthetic demo reset while NODE_ENV=production"
    );
  }

  const deploymentMode = (ctx.deploymentMode ?? process.env.HANDRAIL_DEPLOYMENT_MODE ?? "local-dev")
    .trim()
    .toLowerCase();
  if (deploymentMode === "production" || deploymentMode === "pilot" || deploymentMode === "partner-pilot") {
    throw new HandrailError(
      "FORBIDDEN",
      `Refusing synthetic demo reset in deployment mode '${deploymentMode}'`
    );
  }

  if (ctx.allowSyntheticReset !== true) {
    throw new HandrailError(
      "FORBIDDEN",
      "Synthetic demo reset requires explicit allowSyntheticReset=true opt-in"
    );
  }

  if (ctx.databaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(ctx.databaseUrl);
    } catch {
      throw new HandrailError("INVALID_REQUEST", "Invalid target database URL for synthetic demo reset");
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!SYNTHETIC_ALLOWED_HOSTS.has(host)) {
      throw new HandrailError(
        "FORBIDDEN",
        `Refusing synthetic demo reset against non-local/non-demo host '${host}'`
      );
    }
    const dbName = parsed.pathname.replace(/^\//, "").trim();
    if (!SYNTHETIC_ALLOWED_DATABASE_NAMES.has(dbName)) {
      throw new HandrailError(
        "FORBIDDEN",
        `Refusing synthetic demo reset against non-demo database '${dbName}' (allowed: ${[...SYNTHETIC_ALLOWED_DATABASE_NAMES].join(", ")})`
      );
    }
  }

  if (ctx.sqlitePath) {
    const normalized = ctx.sqlitePath.toLowerCase();
    if (normalized.includes("prod") || normalized.includes("partner") || normalized.includes("customer_live")) {
      throw new HandrailError(
        "FORBIDDEN",
        "Refusing synthetic demo reset on a SQLite path marked production/partner"
      );
    }
  }
}

function normalizeIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) && !s.includes("T")) {
    return `${s.replace(" ", "T")}.000Z`;
  }
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? s : parsed.toISOString();
}

export function computeSyntheticDatasetDigest(rows: ReadonlyArray<Record<string, unknown>>): string {
  const normalized = [...rows]
    .map((r) => ({
      customer_id: String(r.customer_id),
      account_name: String(r.account_name),
      support_tier: String(r.support_tier),
      email: String(r.email),
      phone: String(r.phone),
      payment_reference: String(r.payment_reference),
      version: Number(r.version),
      updated_at: normalizeIsoTimestamp(r.updated_at),
    }))
    .sort((a, b) => a.customer_id.localeCompare(b.customer_id));

  return createHash("sha256").update(canonicalizeJson(normalized), "utf8").digest("hex");
}

export const EXPECTED_SYNTHETIC_DATASET_DIGEST = computeSyntheticDatasetDigest(
  SYNTHETIC_DEMO_CUSTOMERS as unknown as Array<Record<string, unknown>>
);

export function resetSyntheticSqliteTarget(
  db: SqliteDb,
  guardCtx: SyntheticResetGuardContext
): { rows: SyntheticCustomerRow[]; datasetDigest: string; receiptsCleared: number } {
  assertSyntheticDemoResetAllowed(guardCtx);
  const receiptCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM handrail_execution_receipt`)
    .get() as { cnt: number };

  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DELETE FROM handrail_execution_receipt");
    db.exec("DELETE FROM customers");
    const insert = db.prepare(
      `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of SYNTHETIC_DEMO_CUSTOMERS) {
      insert.run(
        c.customer_id,
        c.account_name,
        c.support_tier,
        c.email,
        c.phone,
        c.payment_reference,
        c.version,
        c.updated_at
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const actualRows = db
    .prepare(
      `SELECT customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at
       FROM customers ORDER BY customer_id ASC`
    )
    .all() as unknown as SyntheticCustomerRow[];
  return {
    rows: actualRows,
    datasetDigest: computeSyntheticDatasetDigest(actualRows as unknown as Array<Record<string, unknown>>),
    receiptsCleared: Number(receiptCountRow.cnt ?? 0),
  };
}

export async function resetSyntheticPostgresTarget(
  pool: Pool,
  guardCtx: SyntheticResetGuardContext
): Promise<{ rows: SyntheticCustomerRow[]; datasetDigest: string; receiptsCleared: number }> {
  assertSyntheticDemoResetAllowed(guardCtx);
  const beforeReceipts = await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM handrail_execution_receipt`);
  const seedSql = readFileSync(resolve(ROOT, "db/target/004_synthetic_demo_seed_pg.sql"), "utf8");
  await pool.query(seedSql);

  const actual = await pool.query<SyntheticCustomerRow>(
    `SELECT customer_id, account_name, support_tier, email, phone, payment_reference, version::int AS version, updated_at
     FROM customers ORDER BY customer_id ASC`
  );
  return {
    rows: actual.rows,
    datasetDigest: computeSyntheticDatasetDigest(actual.rows as unknown as Array<Record<string, unknown>>),
    receiptsCleared: Number(beforeReceipts.rows[0]?.cnt ?? 0),
  };
}

export async function resetSyntheticTargetOnHarness(
  harness: EngineHarness,
  engine: Engine,
  guardCtx: SyntheticResetGuardContext
): Promise<{ rows: Array<Record<string, unknown>>; datasetDigest: string }> {
  assertSyntheticDemoResetAllowed(guardCtx);
  await harness.execTargetSql("DELETE FROM handrail_execution_receipt");
  await harness.execTargetSql("DELETE FROM customers");

  const p = (i: number) => (engine === "postgres" ? `$${i}` : "?");
  const ts = (iso: string) =>
    engine === "mysql" ? iso.replace("T", " ").replace(/(?:\.\d+)?Z$/, "") : iso;

  const insertSql = `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
    VALUES (${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}, ${p(8)})`;

  for (const c of SYNTHETIC_DEMO_CUSTOMERS) {
    await harness.execTargetSql(insertSql, [
      c.customer_id,
      c.account_name,
      c.support_tier,
      c.email,
      c.phone,
      c.payment_reference,
      c.version,
      ts(c.updated_at),
    ]);
  }

  const rows = await harness.queryTargetRows(
    `SELECT customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at
     FROM customers ORDER BY customer_id ASC`
  );
  return {
    rows,
    datasetDigest: computeSyntheticDatasetDigest(rows),
  };
}
