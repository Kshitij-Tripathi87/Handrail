import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML } from "@handrail/action-contracts";
import { compileActionPlan, createPostgresAdapter, verifyReadOnlyPostgresRole } from "@handrail/db-adapters";

const ROOT = resolve(import.meta.dirname, "../..");
const PG_ADMIN_URL = process.env.TARGET_DATABASE_URL;
const REQUIRE_PG_READONLY = process.env.HANDRAIL_REQUIRE_PG_READONLY === "1";

describe("PILOT-SHADOW-002: PostgreSQL 16 database-enforced read-only role verification", () => {
  if (REQUIRE_PG_READONLY && !PG_ADMIN_URL) {
    it("fails closed when HANDRAIL_REQUIRE_PG_READONLY=1 and TARGET_DATABASE_URL is missing", () => {
      expect(PG_ADMIN_URL, "HANDRAIL_REQUIRE_PG_READONLY=1 requires TARGET_DATABASE_URL").toBeTruthy();
    });
  }

  it.skipIf(!PG_ADMIN_URL)(
    "proves handrail_shadow_reader can preview minimized snapshot columns and fails all PII reads and DML/DDL",
    async () => {
      const adminUrl = new URL(PG_ADMIN_URL!);
      const dbName = adminUrl.pathname.replace(/^\//, "");
      const adminPool = new Pool({ connectionString: PG_ADMIN_URL! });

      const roleName = "handrail_shadow_reader_ci";
      const rolePass = "handrail_ro_ci_only_98765";

      try {
        // Seed customers fixture table cleanly
        const targetDdl = readFileSync(resolve(ROOT, "db/target/002_customers_pg.sql"), "utf8");
        await adminPool.query(targetDdl);
        await adminPool.query("TRUNCATE TABLE customers, handrail_execution_receipt");
        await adminPool.query(
          `INSERT INTO customers (customer_id, account_name, support_tier, email, phone, payment_reference, version, updated_at)
           VALUES ('cus_101', 'Acme Corp', 'standard', 'alice@acme.test', '+1-555-0101', 'pm_secret_101', 1, '2026-12-25T09:00:00.000Z')`
        );

        // Create dedicated least-privilege read-only role matching deploy/pilot/sql/001_handrail_shadow_reader.sql
        await adminPool.query(`
          DO $$
          BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleName}') THEN
              CREATE ROLE ${roleName} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${rolePass}';
            ELSE
              ALTER ROLE ${roleName} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${rolePass}';
            END IF;
          END $$;
        `);
        await adminPool.query(`REVOKE ALL ON DATABASE "${dbName}" FROM ${roleName}`);
        await adminPool.query(`GRANT CONNECT ON DATABASE "${dbName}" TO ${roleName}`);
        await adminPool.query(`REVOKE ALL ON SCHEMA public FROM ${roleName}`);
        await adminPool.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
        await adminPool.query(`REVOKE ALL ON TABLE public.customers FROM ${roleName}`);
        await adminPool.query(
          `GRANT SELECT (customer_id, support_tier, version, updated_at) ON TABLE public.customers TO ${roleName}`
        );
        await adminPool.query(
          `ALTER ROLE ${roleName} IN DATABASE "${dbName}" SET default_transaction_read_only = on`
        );

        const roUrl = new URL(PG_ADMIN_URL!);
        roUrl.username = roleName;
        roUrl.password = rolePass;

        // 1. Run operator probe (SELECT snapshot OK, PII SELECT denied, INSERT/UPDATE/DELETE/TRUNCATE/DDL denied)
        const roPool = new Pool({ connectionString: roUrl.toString() });
        try {
          // A parent role membership is unsafe even when the login is NOINHERIT because SET ROLE may be available.
          await adminPool.query(`CREATE ROLE handrail_ro_priv_parent_ci NOLOGIN CREATEDB`);
          await adminPool.query(`GRANT handrail_ro_priv_parent_ci TO handrail_shadow_reader_ci`);
          const unsafeMembershipReport = await verifyReadOnlyPostgresRole(roPool);
          expect(unsafeMembershipReport.ok).toBe(false);
          expect(unsafeMembershipReport.probes.find((p) => p.name === "zero_role_memberships")?.passed).toBe(false);
          await adminPool.query(`REVOKE handrail_ro_priv_parent_ci FROM handrail_shadow_reader_ci`);
          await adminPool.query(`DROP ROLE handrail_ro_priv_parent_ci`);

          const report = await verifyReadOnlyPostgresRole(roPool);
          for (const probe of report.probes) {
            expect(probe.passed, `Probe ${probe.name} failed: ${probe.detail}`).toBe(true);
          }

          // 2. Verify Handrail's real PostgreSQL adapter preview succeeds using the column-scoped read-only role!
          const adapter = createPostgresAdapter(roPool);
          const registry = new ActionRegistry();
          const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
          const plan = compileActionPlan(def, { customer_id: "cus_101", support_tier: "priority" }, registry);
          const preview = await adapter.preview(plan);
          expect(preview.status).toBe("OK");
          if (preview.status === "OK") {
            expect(preview.snapshot.rowCount).toBe(1);
            expect(preview.snapshot.rows[0].values.customer_id).toBe("cus_101");
            expect(preview.snapshot.rows[0].values.support_tier).toBe("standard");
            expect(Number(preview.snapshot.rows[0].values.version)).toBe(1);
            expect(preview.snapshot.rows[0].values.updated_at).toBeTruthy();
            expect(preview.snapshot.rows[0].values).not.toHaveProperty("email");
            expect(preview.snapshot.rows[0].values).not.toHaveProperty("phone");
            expect(preview.snapshot.rows[0].values).not.toHaveProperty("payment_reference");
          }
        } finally {
          await roPool.end();
        }
      } finally {
        await adminPool.query(`REVOKE ALL ON TABLE public.customers FROM ${roleName}`).catch(() => {});
        await adminPool.query(`REVOKE ALL ON SCHEMA public FROM ${roleName}`).catch(() => {});
        await adminPool.query(`REVOKE ALL ON DATABASE "${dbName}" FROM ${roleName}`).catch(() => {});
        await adminPool.query(`DROP ROLE IF EXISTS handrail_ro_priv_parent_ci`).catch(() => {});
        await adminPool.query(`DROP ROLE IF EXISTS ${roleName}`).catch(() => {});
        await adminPool.end();
      }
    }
  );
});
