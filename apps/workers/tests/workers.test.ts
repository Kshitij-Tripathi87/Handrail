import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { HandrailTelemetry } from "@handrail/observability";
import {
  openControlPlaneSqlite,
  SqliteControlPlaneStore,
  type AlertTransitionEvent,
} from "@handrail/proposal-domain";
import { createWorkersHealthServer, WorkersRuntime } from "../src/index.js";

function createTestStore(): SqliteControlPlaneStore {
  const db = openControlPlaneSqlite(":memory:");
  const repoRoot = resolve(import.meta.dirname, "../../..");
  const migrations = [
    "001_control_plane.sql",
    "002_backend_scale_and_harness.sql",
    "003_production_identity_and_lifecycle.sql",
    "004_billing_metering_and_subscriptions.sql",
    "005_edge_credentials.sql",
    "006_durable_notification_envelopes.sql",
    "007_durable_billing_and_seat_caps.sql",
    "008_evidence_v2_and_key_lifecycle.sql",
    "009_checkpoint_outbox_and_anchors.sql",
    "010_durable_restart_recovery.sql",
    "011_integrations_registry.sql",
    "012_alerts_and_incidents.sql",
    "013_developer_role_and_session_revocation.sql",
    "014_alert_signals_worker_health_and_tenant_fks.sql",
  ];
  for (const m of migrations) {
    db.exec(readFileSync(resolve(repoRoot, "db/sqlite", m), "utf8"));
  }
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

  it("evaluates deterministic alert rules, trips evidence_chain_invalid on tamper, records heartbeats, drains notifications, and serves /healthz /readyz /metrics", async () => {
    const store = createTestStore();
    const telemetry = new HandrailTelemetry({ serviceName: "handrail-workers-test" });
    const transitions: AlertTransitionEvent[] = [];
    let drainedCalls = 0;
    const currentMs = Date.parse("2026-12-30T10:00:00.000Z");
    const nowIso = new Date(currentMs).toISOString();

    const orgId = randomUUID();
    const tenantId = randomUUID();
    const envId = randomUUID();

    store.db
      .prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, ?, 'ap-south-1', 'active', ?)`)
      .run(orgId, "AlertWorkerOrg", nowIso);
    store.db
      .prepare(
        `INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at)
         VALUES (?, ?, 'shared_rls', 90, 'active', ?)`
      )
      .run(tenantId, orgId, nowIso);
    store.db
      .prepare(
        `INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at)
         VALUES (?, ?, 'pilot-shadow', 0, 0, NULL, ?)`
      )
      .run(envId, tenantId, nowIso);

    // Enroll an Edge with no heartbeat yet so edge_offline fires deterministically
    store.db
      .prepare(
        `INSERT INTO edge_credentials
         (id, tenant_id, environment_id, edge_id, edge_name, key_id, token_hash, shadow_only, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, 'pilot-edge-1', 'ek1', 'hash', 1, ?, NULL, ?)`
      )
      .run(randomUUID(), tenantId, envId, randomUUID(), new Date(currentMs + 86_400_000 * 30).toISOString(), nowIso);

    // Seed two deterministic alert rules: edge_offline + evidence_chain_invalid
    await store.createAlertRuleAtomic({
      rule: {
        id: randomUUID(),
        tenant_id: tenantId,
        environment_id: envId,
        name: "Pilot Edge Offline",
        rule_type: "edge_offline",
        severity: "warning",
        threshold: 1,
        window_minutes: 15,
        enabled: true,
        routing_channel: "in_app",
        created_by_user_id: null,
        created_at: nowIso,
        updated_at: nowIso,
      },
      actorId: "system",
      actorRole: "org_owner",
      nowIso,
    });

    await store.createAlertRuleAtomic({
      rule: {
        id: randomUUID(),
        tenant_id: tenantId,
        environment_id: null,
        name: "Tampered Audit Chain",
        rule_type: "evidence_chain_invalid",
        severity: "critical",
        threshold: 1,
        window_minutes: 15,
        enabled: true,
        routing_channel: "email",
        created_by_user_id: null,
        created_at: nowIso,
        updated_at: nowIso,
      },
      actorId: "system",
      actorRole: "org_owner",
      nowIso,
    });

    // Inject a corrupted audit row directly to trigger evidence_verifier -> alert_evaluator escalation
    store.db
      .prepare(
        `INSERT INTO audit_events
         (id, tenant_id, aggregate_id, sequence, event_type, actor_id, actor_role, payload_json, prev_hash, digest, hash_version, occurred_at)
         VALUES (?, ?, ?, 1, 'proposal.created', 'attacker', 'agent', '{"tampered":true}', NULL, '0000000000000000000000000000000000000000000000000000000000000000', 'v2', ?)`
      )
      .run(randomUUID(), tenantId, randomUUID(), nowIso);

    const runtime = new WorkersRuntime({
      store,
      telemetry,
      instanceId: "worker-unit-1",
      now: () => new Date(currentMs),
      notificationDrainer: {
        async drainOnce() {
          drainedCalls += 1;
          return { delivered: 2 };
        },
      },
      onAlertTransition: (ev) => {
        transitions.push(ev);
      },
    });

    const report = await runtime.runOnce({ forceEvidenceVerify: true, forceAlertEval: true });
    expect(report.evidenceVerifier.brokenAggregates.length).toBe(1);
    expect(report.alertEvaluator.acquired).toBe(true);
    expect(report.alertEvaluator.fired).toBe(2);
    expect(report.notifications?.drained).toBe(2);
    expect(drainedCalls).toBe(1);
    expect(transitions.filter((t) => t.transition === "firing").length).toBe(2);

    const activeAlerts = (await store.listAlertInstances(tenantId)).filter((a) => a.status === "firing");
    expect(activeAlerts.length).toBe(2);
    expect(
      activeAlerts.some(
        (a) => a.severity === "critical" && a.title === "Tampered Audit Chain" && a.summary.includes("Tamper or hash-chain break")
      )
    ).toBe(true);

    const heartbeats = await store.listWorkerHeartbeats();
    expect(heartbeats.some((h) => h.worker_name === "alert_evaluator" && h.last_success_at !== null)).toBe(true);
    expect(
      heartbeats.some(
        (h) => h.worker_name === "evidence_verifier" && (h.last_error_summary ?? "").includes("broken audit chain")
      )
    ).toBe(true);
    expect(heartbeats.some((h) => h.worker_name === "notifications" && h.last_success_at !== null)).toBe(true);

    // Verify health / readiness / metrics HTTP probe server
    runtime.start();
    const server = createWorkersHealthServer({ runtime, telemetry, store });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    try {
      const addr = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${addr.port}`;

      const [healthRes, readyRes, metricsRes] = await Promise.all([
        fetch(`${base}/healthz`),
        fetch(`${base}/readyz`),
        fetch(`${base}/metrics`),
      ]);
      expect(healthRes.status).toBe(200);
      expect(readyRes.status).toBe(200);
      const readyJson = (await readyRes.json()) as { ready: boolean; db_reachable: boolean };
      expect(readyJson.ready).toBe(true);
      expect(readyJson.db_reachable).toBe(true);

      expect(metricsRes.status).toBe(200);
      const metricsText = await metricsRes.text();
      expect(metricsText).toContain("handrail_alert_eval_runs_total");
      expect(metricsText).toContain("handrail_notifications_drained_total");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await runtime.stop();
    }
  });
});
