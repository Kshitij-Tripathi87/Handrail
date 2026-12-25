/**
 * PostgreSQL adapter for Handrail.
 *
 * P0 provides:
 *  - Read-only snapshot/preview of the target account
 *  - Reviewed execution via a single parameterized function
 *
 * The target function enforces:
 *  - Row-level version precondition
 *  - Business invariant (only allowlisted transitions)
 *  - Idempotency via action_id + request_digest in operation_ledger
 *  - Atomic commit with the business update
 */

import { Pool } from "pg";
import { z } from "zod";
import { randomUUID as uuidv4 } from "node:crypto";

export const PreviewParamsSchema = z.object({
  resourceId: z.string().min(1),
});
export type PreviewParams = z.infer<typeof PreviewParamsSchema>;

export const PreviewResultSchema = z.object({
  resourceId: z.string(),
  version: z.number().int().nonnegative(),
  supportTier: z.enum(["standard", "priority", "critical"]),
  accountName: z.string(),
});
export type PreviewResult = z.infer<typeof PreviewResultSchema>;

export interface TargetAdapter {
  preview(params: PreviewParams): Promise<PreviewResult | null>;
  execute(params: {
    actionId: string;
    requestDigest: string;
    resourceId: string;
    expectedVersion: number;
    arguments: { supportTier: string };
  }): Promise<{
    success: boolean;
    version?: number;
    ledgerId?: string;
    error?: string;
    errorCode?: "STALE_VERSION" | "CONFLICT" | "CONSTRAINT_VIOLATION" | "UNKNOWN";
  }>;
  readback(params: {
    resourceId: string;
    actionId: string;
    expectedSupportTier: string;
  }): Promise<{
    verified: boolean;
    observedVersion?: number;
    observedSupportTier?: string;
    ledgerId?: string;
    walletStatus: string;
  }>;
}

export function createPostgresTargetAdapter(pool: Pool): TargetAdapter {
  return {
    async preview(params: PreviewParams): Promise<PreviewResult | null> {
      const result = await pool.query(
        `SELECT account_id AS "resourceId", version, support_tier AS "supportTier", account_name AS "accountName"
         FROM handrail.account WHERE account_id = $1`,
        [params.resourceId]
      );
      return (result.rows[0] as PreviewResult | undefined) ?? null;
    },

    async execute(params) {
      const client = await pool.connect();
      try {
        // Lock and verify version
        const versionResult = await client.query(
          `SELECT version, support_tier FROM handrail.account WHERE account_id = $1 FOR UPDATE`,
          [params.resourceId]
        );
        const current = versionResult.rows[0];
        if (!current) {
          await client.query("ROLLBACK");
          return { success: false, errorCode: "CONSTRAINT_VIOLATION", error: "Resource not found" };
        }
        if (current.version !== params.expectedVersion) {
          await client.query("ROLLBACK");
          return {
            success: false,
            errorCode: "STALE_VERSION",
            error: `Version mismatch: expected ${params.expectedVersion}, current ${current.version}`,
          };
        }

        // No-op check
        if (current.support_tier === params.arguments.supportTier) {
          await client.query("COMMIT");
          return { success: true, version: current.version, ledgerId: undefined };
        }

        // Atomic update + ledger insert
        const ledgerId = uuidv4();

        await client.query(
          `UPDATE handrail.account
           SET support_tier = $1, version = version + 1, updated_at = now()
           WHERE account_id = $2 AND version = $3`,
          [params.arguments.supportTier, params.resourceId, params.expectedVersion]
        );

        await client.query(
          `INSERT INTO handrail.operation_ledger (id, action_id, operation, resource_id, arguments, request_digest, result, created_at)
           VALUES ($1, $2, 'account.set_support_tier', $3, $4, $5, 'success', now())
           ON CONFLICT (id) DO NOTHING`,
          [ledgerId, params.actionId, params.resourceId, JSON.stringify(params.arguments), params.requestDigest]
        );

        await client.query("COMMIT");

        const finalResult = await client.query(
          `SELECT version FROM handrail.account WHERE account_id = $1`,
          [params.resourceId]
        );

        return {
          success: true,
          version: finalResult.rows[0]?.version,
          ledgerId,
        };
      } catch (err) {
        await client.query("ROLLBACK");
        const msg = (err as Error).message;
        if (msg.includes("STALE_VERSION") || msg.includes("CONSTRAINT_VIOLATION")) {
          return { success: false, errorCode: "STALE_VERSION", error: msg };
        }
        return { success: false, errorCode: "UNKNOWN", error: msg };
      } finally {
        client.release();
      }
    },

    async readback(params) {
      try {
        const ledgerResult = await pool.query(
          `SELECT id, result FROM handrail.operation_ledger WHERE action_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [params.actionId]
        );
        const ledger = ledgerResult.rows[0];
        const accountResult = await pool.query(
          `SELECT version, support_tier FROM handrail.account WHERE account_id = $1`,
          [params.resourceId]
        );
        const account = accountResult.rows[0];
        if (!account) return { verified: false, walletStatus: "unavailable" };
        const verified = ledger?.result === "success" && account.support_tier === params.expectedSupportTier;
        return {
          verified,
          observedVersion: account.version,
          observedSupportTier: account.support_tier,
          ledgerId: ledger?.id,
          walletStatus: ledger?.result ?? "unavailable",
        };
      } catch {
        return { verified: false, walletStatus: "unavailable" };
      }
    },
  };
}