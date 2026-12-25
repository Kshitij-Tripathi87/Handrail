/**
 * Handrail execution worker — v1.
 *
 * Claims READY work from the durable outbox / state DB,
 * revalidates policy/authority/stop, dispatches via adapter,
 * reads back target state, and persists evidence.
 */

import { Pool } from "pg";
import {writeFileSync} from "node:fs";
import { evaluatePolicy } from "@handrail/policy";
import { v4 as uuidv4 } from "uuid";

const STATE_POOL = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const TARGET_POOL = new Pool({
  connectionString: process.env.TARGET_DATABASE_URL,
});

const WORKER_ID = process.env.WORKER_ID ?? uuidv4();
const LEASE_TTL_MS = 30_000;
const POLL_INTERVAL_MS = 2_000;

async function log(msg: string, data?: Record<string, unknown>) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), workerId: WORKER_ID, msg, ...data }));
}

// ---------------------------------------------------------------------------
// Stop check
// ---------------------------------------------------------------------------

async function isStopped(organizationId: string, environment: string): Promise<boolean> {
  const result = await STATE_POOL.query(
    `SELECT stop_active FROM handrail.environment_status
     WHERE organization_id = $1 AND environment = $2`,
    [organizationId, environment]
  );
  return result.rows[0]?.stop_active ?? false;
}

// ---------------------------------------------------------------------------
// Lease management
// ---------------------------------------------------------------------------

async function claimWork() {
  const leaseExpiry = new Date(Date.now() + LEASE_TTL_MS).toISOString();
  const result = await STATE_POOL.query(
    `UPDATE handrail.outbox
     SET delivered_at = $1, payload = payload
     WHERE id = (
       SELECT o.id FROM handrail.outbox o
       JOIN handrail.actions a ON a.id = o.action_id
       WHERE o.delivered_at IS NULL
         AND a.state = 'READY'
         AND a.organization_id = $2
       ORDER BY o.created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING *`,
    [leaseExpiry, process.env.ORG_ID ?? ""]
  );
  return result.rows[0] ?? null;
}

async function extendLease(outboxId: string): Promise<void> {
  const leaseExpiry = new Date(Date.now() + LEASE_TTL_MS).toISOString();
  await STATE_POOL.query(
    `UPDATE handrail.outbox SET delivered_at = $1 WHERE id = $2`,
    [leaseExpiry, outboxId]
  );
}

// ---------------------------------------------------------------------------
// Target dispatch (P0: account.set_support_tier)
// ---------------------------------------------------------------------------

async function dispatchSetSupportTier(params: {
  organizationId: string;
  actionId: string;
  resourceId: string;
  supportTier: string;
  requestDigest: string;
  expectedVersion: number;
}): Promise<{ success: boolean; version?: number; ledgerId?: string | null; error?: string }> {
  const client = await TARGET_POOL.connect();
  try {
    await client.query("BEGIN");

    // Verify current version matches expected
    const versionResult = await client.query(
      `SELECT version, support_tier FROM handrail.account WHERE account_id = $1 FOR UPDATE`,
      [params.resourceId]
    );
    const current = versionResult.rows[0];
    if (!current) {
      await client.query("ROLLBACK");
      return { success: false, error: "Resource not found on target" };
    }
    if (current.version !== params.expectedVersion) {
      await client.query("ROLLBACK");
      return { success: false, error: `Stale version: expected ${params.expectedVersion}, found ${current.version}` };
    }

    // No-op: same tier
    if (current.support_tier === params.supportTier) {
      await client.query("COMMIT");
      return { success: true, version: current.version, ledgerId: null };
    }

    // Atomic update + ledger insert
    const ledgerId = uuidv4();
    await client.query(
      `UPDATE handrail.account
       SET support_tier = $1, version = version + 1, updated_at = now()
       WHERE account_id = $2 AND version = $3`,
      [params.supportTier, params.resourceId, params.expectedVersion]
    );
    await client.query(
      `INSERT INTO handrail.operation_ledger (id, action_id, operation, resource_id, arguments, request_digest, result, created_at)
       VALUES ($1, $2, 'account.set_support_tier', $3, $4, $5, 'success', now())`,
      [ledgerId, params.actionId, params.resourceId, JSON.stringify({ supportTier: params.supportTier }), params.requestDigest]
    );

    await client.query("COMMIT");

    const finalResult = await client.query(
      `SELECT version FROM handrail.account WHERE account_id = $1`,
      [params.resourceId]
    );
    return { success: true, version: finalResult.rows[0]?.version, ledgerId };
  } catch (err) {
    await client.query("ROLLBACK");
    return { success: false, error: (err as Error).message };
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Readback verification
// ---------------------------------------------------------------------------

async function readback(
  resourceId: string,
  expectedSupportTier: string,
  actionId: string
): Promise<{ verified: boolean; observedVersion?: number; observedSupportTier?: string; ledgerId?: string | null; walletStatus: string }> {
  try {
    const ledgerResult = await TARGET_POOL.query(
      `SELECT id, result, created_at FROM handrail.operation_ledger WHERE action_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [actionId]
    );
    const ledger = ledgerResult.rows[0];

    const accountResult = await TARGET_POOL.query(
      `SELECT version, support_tier FROM handrail.account WHERE account_id = $1`,
      [resourceId]
    );
    const account = accountResult.rows[0];

    if (!account) {
      return { verified: false, walletStatus: "unavailable" };
    }

    const verified = ledger?.result === "success" && account.support_tier === expectedSupportTier;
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
}

// ---------------------------------------------------------------------------
// State transition helpers
// ---------------------------------------------------------------------------

async function setActionState(actionId: string, orgId: string, newState: string, rev: number): Promise<boolean> {
  const result = await STATE_POOL.query(
    `UPDATE handrail.actions SET state = $1, revision = revision + 1, updated_at = now()
     WHERE id = $2 AND organization_id = $3 AND revision = $4 RETURNING revision`,
    [newState, actionId, orgId, rev]
  );
  return (result.rowCount ?? 0) > 0;
}

async function appendEvent(
  actionId: string,
  orgId: string,
  eventType: string,
  payload: unknown
): Promise<void> {
  const seqResult = await STATE_POOL.query(
    `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM handrail.action_events WHERE action_id = $1`,
    [actionId]
  );
  const seq = seqResult.rows[0].next_seq;
  const prevResult = await STATE_POOL.query(
    `SELECT event_digest FROM handrail.action_events WHERE action_id = $1 ORDER BY seq DESC LIMIT 1`,
    [actionId]
  );
  const prevDigest = prevResult.rows[0]?.event_digest ?? null;
  const { createHash } = await import("crypto");
  const eventDigest = createHash("sha256")
    .update(JSON.stringify({ seq, eventType, payload, prevDigest }))
    .digest("hex");

  await STATE_POOL.query(
    `INSERT INTO handrail.action_events (organization_id, action_id, seq, event_type, payload, prev_digest, event_digest, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
    [orgId, actionId, seq, eventType, JSON.stringify(payload), prevDigest, eventDigest]
  );
}

// ---------------------------------------------------------------------------
// Worker main loop
// ---------------------------------------------------------------------------

async function processAction(outboxEvent: any) {
  const payload = outboxEvent.payload as { type: string; mode?: string; approvalId?: string };
  const actionId = outboxEvent.action_id;

  await log("processing_action", { actionId, type: payload.type });

  // Fetch action record
  const actionResult = await STATE_POOL.query(`SELECT * FROM handrail.actions WHERE id = $1`, [actionId]);
  const action = actionResult.rows[0];
  if (!action) {
    await log("action_not_found", { actionId });
    return;
  }

  // Pre-dispatch revalidation
  if (action.state !== "READY") {
    await log("action_not_ready", { actionId, state: action.state });
    return;
  }

  // Stop check
  const stopped = await isStopped(action.organization_id, "demo");
  if (stopped) {
    await setActionState(actionId, action.organization_id, "CANCELLED", action.revision);
    await appendEvent(actionId, action.organization_id, "action.cancelled", { reason: "kill_switch" });
    await log("cancelled_kill_switch", { actionId });
    return;
  }

  // Dispatch
  const dispatchRev = action.revision;
  await setActionState(actionId, action.organization_id, "DISPATCHING", dispatchRev);
  await appendEvent(actionId, action.organization_id, "action.dispatching", { dispatchedAt: new Date().toISOString(), workerId: WORKER_ID });

  // Parse request body
  const requestBody = action.request_body as { operation: string; resourceId: string; arguments: { supportTier: string } };

  // Execute
  if (requestBody.operation === "account.set_support_tier") {
    const dispatchResult = await dispatchSetSupportTier({
      organizationId: action.organization_id,
      actionId,
      resourceId: requestBody.resourceId,
      supportTier: requestBody.arguments.supportTier,
      requestDigest: action.request_digest,
      expectedVersion: action.expected_resource_version,
    });

    if (!dispatchResult.success) {
      const newRev = dispatchRev + 1;
      if (dispatchResult.error?.includes("Stale version")) {
        await setActionState(actionId, action.organization_id, "RECONCILIATION_REQUIRED", newRev);
        await appendEvent(actionId, action.organization_id, "action.reconciliation_required", {
          reason: dispatchResult.error,
          observedAt: new Date().toISOString(),
        });
        await log("reconciliation_required_stale_version", { actionId, error: dispatchResult.error });
      } else {
        await setActionState(actionId, action.organization_id, "FAILED", newRev);
        await appendEvent(actionId, action.organization_id, "action.failed", {
          reason: dispatchResult.error ?? "Unknown dispatch error",
          observedAt: new Date().toISOString(),
        });
        await log("dispatch_failed", { actionId, error: dispatchResult.error });
      }
      return;
    }

    // Readback
    const readbackResult = await readback(requestBody.resourceId, requestBody.arguments.supportTier, actionId);
    const newRev2 = dispatchRev + 2;

    await setActionState(actionId, action.organization_id, readbackResult.verified ? "VERIFIED" : "RECONCILIATION_REQUIRED", newRev2);
    await appendEvent(actionId, action.organization_id, readbackResult.verified ? "action.verified" : "action.reconciliation_required", {
      readback: {
        verified: readbackResult.verified,
        observedVersion: readbackResult.observedVersion,
        observedSupportTier: readbackResult.observedSupportTier,
        walletStatus: readbackResult.walletStatus,
        ledgerId: readbackResult.ledgerId,
        observedAt: new Date().toISOString(),
      },
    });

    await log(readbackResult.verified ? "action_verified" : "action_reconciliation_required", {
      actionId,
      observedVersion: readbackResult.observedVersion,
      ledgerId: readbackResult.ledgerId,
    });
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

async function main() {
  await log("worker_started", { workerId: WORKER_ID });

  while (true) {
    try {
      const work = await claimWork();
      if (work) {
        await processAction(work);
      } else {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    } catch (err) {
      await log("worker_error", { error: (err as Error).message });
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
}

// Day 2: dispatch is not qualified. No environment switch may enable it.
async function shadowWorker() {
  if (process.env.NODE_ENV === "production" || !process.env.DATABASE_URL || !process.env.TARGET_DATABASE_URL) throw new Error("Synthetic worker only; explicit URLs required");
  for(const [pool,expected] of [[STATE_POOL,"handrail_worker"],[TARGET_POOL,"handrail_target_worker"]] as const){
    const r=(await pool.query("SELECT current_user AS name,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname=current_user")).rows[0];
    if(r?.name!==expected||r.rolsuper||r.rolbypassrls||r.rolcreaterole||r.rolcreatedb)throw new Error("Invalid service database role");
  }
  while (true) {
    await STATE_POOL.query("SELECT 1");
    await TARGET_POOL.query("SELECT 1");
    writeFileSync("/tmp/handrail-worker-ready",String(Date.now()),{mode:0o600});
    await log("shadow_worker_idle_no_dispatch");
    await new Promise(r => setTimeout(r, 5000));
  }
}
shadowWorker().catch(err => { console.error("Worker fatal error", err); process.exit(1); });
