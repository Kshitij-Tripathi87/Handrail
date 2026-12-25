/**
 * Handrail demo agent — scripted deterministic proposal generator.
 *
 * Runs the seven-minute demonstration script against Control Plane API (/v1/change-proposals).
 * All proposals are explicitly scripted; no model or autonomous decisions.
 */

import { HandrailClient, isHandrailSdkError } from "@handrail/sdk";

const BASE = process.env.HANDRAIL_BASE_URL ?? "http://localhost:3000";
const TOKEN = process.env.HANDRAIL_TOKEN ?? "hr_ag_demo_replace_me";
const ENVIRONMENT = process.env.HANDRAIL_ENVIRONMENT ?? "staging";

const client = new HandrailClient({ baseUrl: BASE, token: TOKEN });

const now = () => new Date().toISOString().slice(0, 19).replace(/[:-]/g, "");

async function log(label: string, ...args: unknown[]) {
  console.log(`[${now()}] ${label}`, ...args);
}

async function demo() {
  log("=== Handrail demo agent starting ===");
  log("NOTE: All proposals are EXPLICITLY SCRIPTED. No model or autonomous decisions.");

  // ---- Step 1: List allowed actions ----
  log("\n--- Step 1: Inspect scoped allowed actions ---");
  const allowed = await client.listAllowedActions(ENVIRONMENT);
  log("Allowed actions:", JSON.stringify(allowed, null, 2));

  // ---- Step 2: Policy/Registry-denied proposal ----
  log("\n--- Step 2: Unregistered action (ACTION_NOT_ALLOWED) ---");
  try {
    await client.proposeChange(
      {
        action_name: "customer.delete_everything",
        environment: ENVIRONMENT,
        parameters: { customer_id: "cus_101" },
        reason: "Synthetic demo: unregistered action",
        mode: "live",
      },
      { idempotencyKey: `demo-denied-${now()}` }
    );
  } catch (err: unknown) {
    if (isHandrailSdkError(err)) {
      log(`Rejected as expected: ${err.status} ${err.code} - ${err.message}`);
    } else {
      throw err;
    }
  }

  // ---- Step 3: Shadow mode ----
  log("\n--- Step 3: Shadow mode — preview diff only, zero target writes ---");
  const shadowResult = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      environment: ENVIRONMENT,
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Synthetic demo: shadow proposal",
      mode: "shadow",
    },
    { idempotencyKey: `demo-shadow-${now()}` }
  );
  log("Shadow proposal:", JSON.stringify(shadowResult, null, 2));

  // ---- Step 4: Live proposal awaiting human approval ----
  log("\n--- Step 4: Live proposal — requires authenticated human approval ---");
  const liveIdempotencyKey = `demo-live-${now()}`;
  const approvalResult = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      environment: ENVIRONMENT,
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Synthetic demo: live proposal awaiting approval",
      mode: "live",
    },
    { idempotencyKey: liveIdempotencyKey }
  );
  log("Live proposal:", JSON.stringify(approvalResult, null, 2));

  // ---- Step 5: Idempotent replay with exact same key ----
  log("\n--- Step 5: Idempotency — exact same key returns existing proposal ---");
  const replay = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      environment: ENVIRONMENT,
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Synthetic demo: live proposal awaiting approval",
      mode: "live",
    },
    { idempotencyKey: liveIdempotencyKey }
  );
  log("Replay duplicate flag:", replay.duplicate, "proposal_id:", replay.proposal_id);

  // ---- Step 6: Wait for terminal or inspect events ----
  const events = await client.getProposalEvents(approvalResult.proposal_id);
  log("Audit events recorded:", events.events.length, "chain valid:", events.chain_valid.valid);

  log("\n=== Demo script complete ===");
}

demo().catch((err) => {
  console.error("Demo agent fatal error:", err);
  process.exit(1);
});
