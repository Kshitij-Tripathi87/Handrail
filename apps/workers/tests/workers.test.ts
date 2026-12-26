import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { openControlPlaneSqlite, SqliteControlPlaneStore } from "@handrail/proposal-domain";
import { WorkersRuntime } from "../src/runtime.js";

function createTestStore(): SqliteControlPlaneStore {
  const db = openControlPlaneSqlite(":memory:");
  const repoRoot = resolve(import.meta.dirname, "../../..");
  db.exec(readFileSync(resolve(repoRoot, "db/sqlite/001_control_plane.sql"), "utf8"));
  db.exec(readFileSync(resolve(repoRoot, "db/sqlite/002_backend_scale_and_harness.sql"), "utf8"));
  return new SqliteControlPlaneStore(db);
}

describe("@handrail/workers runtime", () => {
  it("sweeps expired agent runs, stale AI budget reservations, rate-limit buckets, and verifies audit chains", async () => {
    const store = createTestStore();
    let currentMs = Date.parse("2026-12-26T10:00:00.000Z");
    const runtime = new WorkersRuntime({
      store,
      now: () => new Date(currentMs),
      staleReservationTtlMs: 60_000,
      rateLimitRetentionMs: 60_000,
    });

    const orgId = randomUUID();
    const tenantId = randomUUID();
    const envId = randomUUID();
    const agentId = randomUUID();
    const nowIso = new Date(currentMs).toISOString();

    store.db
      .prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, 'us-east-1', 'active', ?)`)
      .run(orgId, "WorkerOrg", nowIso);
    store.db
      .prepare(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
         VALUES (?, ?, 'shared_rls', 30, 'active', ?)`
      )
      .run(tenantId, orgId, nowIso);
    store.db
      .prepare(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
         VALUES (?, ?, ?, 1, 0, NULL, ?)`
      )
      .run(envId, tenantId, "staging", nowIso);
    store.db
      .prepare(
        `INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, 'worker-test-agent', 'wk1', 'hash', 'handrail-api', '["propose","read"]', ?, NULL, ?)`
      )
      .run(agentId, tenantId, envId, new Date(currentMs + 86_400_000).toISOString(), nowIso);

    await store.createAgentRun({
      id: randomUUID(),
      tenant_id: tenantId,
      environment_id: envId,
      agent_id: agentId,
      delegation_id: null,
      status: "running",
      objective: "test run expiry",
      allowed_actions: ["customer.set_support_tier"],
      limits: {
        max_steps: 5,
        max_wall_clock_ms: 30_000,
        max_input_tokens: 10_000,
        max_output_tokens: 5_000,
        max_cost_micros: 1_000_000,
        max_retries_per_step: 2,
        max_tool_calls: 10,
        max_tool_duration_ms: 5_000,
        max_concurrent_runs_per_tenant: 10,
        max_proposals_per_run: 3,
      },
      usage: {
        steps: 0,
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        tool_calls: 0,
        proposals_created: 0,
        wall_clock_ms: 0,
      },
      current_step: 0,
      cancel_requested: false,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      expires_at: new Date(currentMs + 30_000).toISOString(),
    });

    await store.reserveAiBudget({
      id: randomUUID(),
      tenantId,
      provider: "openai",
      model: "gpt-4.1-mini",
      taskClass: "triage",
      dataClassification: "internal",
      reserveCostMicros: 50_000,
      maxDailyCostMicros: 1_000_000,
      nowIso,
    });

    await store.consumeRateLimit({
      tenantId,
      bucketKey: `${tenantId}:stale-bucket`,
      capacity: 10,
      refillPerSecond: 1,
      nowMs: currentMs,
    });

    // Advance clock 2 minutes -> run, reservation, and rate limit bucket expire
    currentMs += 120_000;
    const report = await runtime.runOnce();

    expect(report.runCoordinator.acquired).toBe(true);
    expect(report.runCoordinator.expiredRuns).toBe(1);
    expect(report.budgetReconciler.expiredReservations).toBe(1);
    expect(report.retention.rateLimitBucketsDeleted).toBe(1);
    expect(report.evidenceVerifier.brokenAggregates).toEqual([]);
  });
});
