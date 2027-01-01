import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ConsoleRecoverySummaryResponse,
  type ProposalRecoveryDetailResponse,
} from "@handrail/contracts";
import {
  EncryptedNotificationQueue,
  NotificationDeliveryAmbiguousError,
  renderInvitationEmail,
  type NotificationDeliveryReceipt,
  type NotificationProvider,
} from "@handrail/notifications";
import { HandrailTelemetry } from "@handrail/observability";
import { WorkersRuntime, type BillingProviderReconcileLike } from "@handrail/workers";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("WP-R5 & WP-R6: Notification/Billing/Budget/Retention Recovery & Operator Recovery API", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("R5.1: preserves ciphertext on delivery_unknown and reconciles via provider lookupDeliveryStatus without duplicate send", async () => {
    h = await createFullPilotHarness("pr-r5-notifications");
    const encKey = randomBytes(32);
    const rawToken = `hr_inv_${randomBytes(24).toString("hex")}`;

    const queue = new EncryptedNotificationQueue({
      keyId: "r5-notif-k1",
      encryptionKey: encKey,
      store: h.store,
      retryBaseDelayMs: 5_000,
      maxAttempts: 4,
      now: () => h!.clock.nowDate(),
    });

    const msg = renderInvitationEmail({
      invitationId: "inv-r5-1",
      organizationName: "Northstar FinOps",
      recipientEmail: "ops@northstar.test",
      roles: ["reviewer"],
      acceptBaseUrl: "https://console.handrail.example",
      rawToken,
      expiresAtIso: "2026-12-30T12:00:00.000Z",
    });

    const env = await queue.enqueueInvitation({ tenantId: h.tenantAId, message: msg });
    expect(env.status).toBe("pending");
    expect(env.ciphertextBase64.length).toBeGreaterThan(20);

    // Provider accepts message on attempt 1, then drops TCP response -> NotificationDeliveryAmbiguousError!
    let sendCalls = 0;
    let lookupCalls = 0;
    const acceptedReceipts = new Map<string, NotificationDeliveryReceipt>();
    const flakyProvider: NotificationProvider = {
      name: "r5_ambiguous_relay",
      async sendEmail(m) {
        sendCalls += 1;
        acceptedReceipts.set(m.idempotencyKey, {
          provider: "r5_ambiguous_relay",
          messageId: "relay-msg-991",
          idempotencyKey: m.idempotencyKey,
          acceptedAt: h!.clock.nowIso(),
          recipientDomain: "northstar.test",
        });
        throw new NotificationDeliveryAmbiguousError(`Timeout after send (${rawToken})`);
      },
      async lookupDeliveryStatus(idempotencyKey) {
        lookupCalls += 1;
        return acceptedReceipts.get(idempotencyKey) ?? null;
      },
    };

    const tick1 = await queue.drainOnce(flakyProvider, { tenantId: h.tenantAId });
    expect(tick1.deliveryUnknownCount).toBe(1);
    expect(tick1.delivered).toHaveLength(0);
    expect(sendCalls).toBe(1);

    // Envelope is in delivery_unknown, ciphertext is PRESERVED (not prematurely wiped), token redacted in error
    const afterUnknown = (await h.store.listNotificationEnvelopes(h.tenantAId, 10))[0]!;
    expect(afterUnknown.status).toBe("delivery_unknown");
    expect(afterUnknown.ciphertextBase64.length).toBeGreaterThan(20);
    expect(afterUnknown.lastError).not.toContain(rawToken);

    // Advance past backoff -> restarted worker reconciles via lookupDeliveryStatus -> ZERO duplicate sendEmail calls!
    h.clock.advanceByMs(10_000);
    const tick2 = await queue.drainOnce(flakyProvider, { tenantId: h.tenantAId });
    expect(tick2.delivered).toHaveLength(1);
    expect(tick2.delivered[0].messageId).toBe("relay-msg-991");
    expect(sendCalls).toBe(1);
    expect(lookupCalls).toBe(1);

    const afterDelivered = (await h.store.listNotificationEnvelopes(h.tenantAId, 10))[0]!;
    expect(afterDelivered.status).toBe("delivered");
    expect(afterDelivered.providerMessageId).toBe("relay-msg-991");
    expect(afterDelivered.ciphertextBase64).toBe("");
  });

  it("R5.2: scheduled billing reconciler repairs webhook drift, backs off on provider outage, and keeps G7 disabled", async () => {
    h = await createFullPilotHarness("pr-r5-billing");
    const nowIso = h.clock.nowIso();

    // Link a pending checkout subscription where a webhook was missed
    await h.store.recordSubscriptionCheckoutPending!({
      tenantId: h.tenantAId,
      provider: "razorpay",
      providerSubscriptionId: "sub_rzp_r5_001",
      planCode: "hosted_team_v1",
      planVersion: 1,
      currency: "INR",
      actorId: "owner-1",
      actorRole: "org_owner",
      nowIso,
    });

    let providerDown = false;
    let fetchCalls = 0;
    const fakeProvider: BillingProviderReconcileLike = {
      name: "razorpay",
      async fetchSubscriptionState() {
        fetchCalls += 1;
        if (providerDown) {
          throw new Error("Razorpay API 503 Service Unavailable");
        }
        return {
          state: "active",
          plan_code: "hosted_team_v1",
          raw_status: "active",
        };
      },
    };

    const telemetry = new HandrailTelemetry({ serviceName: "workers-r5-billing" });
    const workers = new WorkersRuntime({
      store: h.store,
      telemetry,
      billingProviders: { razorpay: fakeProvider },
      billingReconcileIntervalMs: 60_000,
      now: () => h!.clock.nowDate(),
    });

    // Tick 1: reconciles missed webhook drift -> active, target_writes_authorized remains false
    const rep1 = await workers.runBillingReconcilerOnce();
    expect(rep1.acquired).toBe(true);
    expect(rep1.reconciled).toBe(1);
    expect(rep1.drifted).toBe(1);
    expect(rep1.providerErrors).toBe(0);

    const subAfterDrift = await h.store.getOrCreateTenantSubscription!(
      h.tenantAId,
      "shadow_pilot_v1",
      h.clock.nowIso()
    );
    expect(subAfterDrift.state).toBe("active");
    expect(subAfterDrift.plan_code).toBe("hosted_team_v1");
    expect(subAfterDrift.reconciliation_status).toBe("drift_detected");
    expect(subAfterDrift.target_writes_authorized).toBe(false);

    // Tick 2: provider outage -> records provider_error with bounded backoff WITHOUT downgrading active entitlements!
    providerDown = true;
    h.clock.advanceByMs(65_000);
    const rep2 = await workers.runBillingReconcilerOnce();
    expect(rep2.providerErrors).toBe(1);
    const callsAfterOutage = fetchCalls;

    const subDuringOutage = await h.store.getOrCreateTenantSubscription!(
      h.tenantAId,
      "shadow_pilot_v1",
      h.clock.nowIso()
    );
    expect(subDuringOutage.state).toBe("active");
    expect(subDuringOutage.read_only_enforced).toBe(false);
    expect(subDuringOutage.reconciliation_status).toBe("provider_error");
    expect(subDuringOutage.reconcile_failures).toBe(1);
    expect(subDuringOutage.reconcile_next_attempt_at).toBeTruthy();

    // Immediate tick before backoff window elapses MUST skip provider call!
    h.clock.advanceByMs(5_000);
    await workers.runBillingReconcilerOnce();
    expect(fetchCalls).toBe(callsAfterOutage);

    // After backoff elapses and provider recovers -> returns cleanly to reconciliation_status = ok!
    providerDown = false;
    h.clock.advanceByMs(120_000);
    const rep3 = await workers.runBillingReconcilerOnce();
    expect(rep3.reconciled).toBe(1);
    const subRecovered = await h.store.getOrCreateTenantSubscription!(
      h.tenantAId,
      "shadow_pilot_v1",
      h.clock.nowIso()
    );
    expect(subRecovered.reconciliation_status).toBe("ok");
    expect(subRecovered.reconcile_failures).toBe(0);
  });

  it("R5.3: protects AI budget reservations linked to ambiguous agent step attempts and honors organization legal_hold on retention", async () => {
    h = await createFullPilotHarness("pr-r5-budget-retention");
    const nowIso = h.clock.nowIso();

    // Create an agent run + claim lease + create two AI budget reservations (one linked to provider_call_unknown, one unlinked)
    const runId = randomUUID();
    await h.store.createAgentRun({
      id: runId,
      tenant_id: h.tenantAId,
      environment_id: h.stagingEnvId,
      agent_id: h.agentId,
      delegation_id: null,
      status: "queued",
      objective: "Budget guard test",
      allowed_actions: ["customer.set_support_tier"],
      limits: {
        max_steps: 5,
        max_wall_clock_ms: 300_000,
        max_input_tokens: 50_000,
        max_output_tokens: 10_000,
        max_cost_micros: 1_000_000,
        max_retries_per_step: 2,
        max_tool_calls: 10,
        max_tool_duration_ms: 15_000,
        max_concurrent_runs_per_tenant: 10,
        max_proposals_per_run: 5,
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
      expires_at: "2026-12-26T12:00:00.000Z",
    });

    const leaseHash = "c".repeat(64);
    const claim = await h.store.claimAgentRunLeaseAtomic!({
      tenantId: h.tenantAId,
      runId,
      workerId: "r5-worker-1",
      leaseTokenHash: leaseHash,
      leaseExpiresAtIso: "2026-12-25T12:15:00.000Z",
      runtimeVersion: "1.0.0",
      supportedSchemaVersions: [1],
      nowIso,
    });
    expect(claim.ok).toBe(true);

    const protectedResId = randomUUID();
    const unlinkedResId = randomUUID();
    await h.store.reserveAiBudget({
      id: protectedResId,
      tenantId: h.tenantAId,
      runId,
      provider: "openai",
      model: "gpt-4.1-mini",
      taskClass: "planning",
      dataClassification: "internal",
      reserveCostMicros: 500,
      maxDailyCostMicros: 1_000_000,
      nowIso,
    });
    await h.store.reserveAiBudget({
      id: unlinkedResId,
      tenantId: h.tenantAId,
      runId,
      provider: "openai",
      model: "gpt-4.1-mini",
      taskClass: "planning",
      dataClassification: "internal",
      reserveCostMicros: 500,
      maxDailyCostMicros: 1_000_000,
      nowIso,
    });

    const attemptId = randomUUID();
    const started = await h.store.startAgentStepAttemptAtomic!({
      tenantId: h.tenantAId,
      runId,
      workerId: "r5-worker-1",
      leaseEpoch: 1,
      leaseTokenHash: leaseHash,
      attempt: {
        id: attemptId,
        tenant_id: h.tenantAId,
        run_id: runId,
        step_index: 0,
        idempotency_key: `r5-budget-step0-${runId}`,
        lease_epoch: 1,
        kind: "model",
        side_effect_capable: true,
        input_digest: "d".repeat(64),
        input_redacted: { step: 0 },
        status: "provider_call_started",
        provider: "openai",
        model: "gpt-4.1-mini",
        provider_request_key: `req-${attemptId}`,
        budget_reservation_id: protectedResId,
        input_tokens: 100,
        output_tokens: 0,
        cost_micros: 0,
        external_proposal_id: null,
        external_operation_ref: null,
        recovery_disposition: null,
        error_code: null,
        error_message: null,
        started_at: nowIso,
        finished_at: null,
      },
      nowIso,
    });
    expect(started.ok).toBe(true);

    // Advance past stale TTL -> ONLY unlinkedResId expires; protectedResId stays 'reserved'!
    h.clock.advanceByMs(600_000);
    const expired = await h.store.expireStaleAiBudgetReservations(
      h.tenantAId,
      new Date(h.clock.nowMs() - 120_000).toISOString(),
      h.clock.nowIso()
    );
    expect(expired).toBe(1);

    const rows = h.cpDb
      .prepare(`SELECT id, status FROM ai_budget_usage WHERE tenant_id = ?`)
      .all(h.tenantAId) as Array<{ id: string; status: string }>;
    const byId = new Map(rows.map((r) => [r.id, r.status]));
    expect(byId.get(protectedResId)).toBe("reserved");
    expect(byId.get(unlinkedResId)).toBe("expired");

    // E4: Retention purge MUST skip when organization legal_hold = 1!
    h.cpDb
      .prepare(
        `INSERT OR REPLACE INTO rate_limit_buckets (bucket_key, tenant_id, tokens, last_refill_ms, updated_at)
         VALUES ('rl:test', ?, 10.0, 1000, '2026-12-01T00:00:00.000Z')`
      )
      .run(h.tenantAId);
    h.cpDb
      .prepare(`UPDATE organization_lifecycle SET legal_hold = 1 WHERE tenant_id = ?`)
      .run(h.tenantAId);

    const heldPurge = await h.store.purgeExpiredOperationalRecords({
      tenantId: h.tenantAId,
      olderThanIso: h.clock.nowIso(),
    });
    expect(heldPurge.rateLimitBucketsDeleted).toBe(0);
    expect(heldPurge.skippedLegalHold).toBe(true);

    // Lifting legal_hold permits cleanup of expired rate limit bucket
    h.cpDb
      .prepare(`UPDATE organization_lifecycle SET legal_hold = 0 WHERE tenant_id = ?`)
      .run(h.tenantAId);
    const normalPurge = await h.store.purgeExpiredOperationalRecords({
      tenantId: h.tenantAId,
      olderThanIso: h.clock.nowIso(),
    });
    expect(normalPurge.rateLimitBucketsDeleted).toBe(1);
    expect(normalPurge.skippedLegalHold).toBe(false);
  });

  it("R6.1: serves redacted tenant-scoped Operator Recovery summary & per-proposal timeline without leaking secrets or exposing blind retry", async () => {
    h = await createFullPilotHarness("pr-r6-operator-recovery-api");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    // 1. Create a shadow proposal and put it into reconciliation_required for inspection
    const propRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "r6-prop-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(propRes.statusCode).toBe(202);
    const { proposal_id } = propRes.json() as { proposal_id: string };
    await h.edge.pollOnce();
    h.cpDb
      .prepare(`UPDATE change_proposals SET reconciliation_required = 1, reconciliation_attempts = 2 WHERE id = ?`)
      .run(proposal_id);

    // 2. Quarantine an agent run (with lease token hash that MUST NEVER appear in recovery API!)
    const runId = randomUUID();
    const secretLeaseTokenHash = "e".repeat(64);
    await h.store.createAgentRun({
      id: runId,
      tenant_id: h.tenantAId,
      environment_id: h.stagingEnvId,
      agent_id: h.agentId,
      delegation_id: null,
      status: "running",
      objective: "Quarantined run test",
      allowed_actions: ["customer.set_support_tier"],
      limits: {
        max_steps: 5,
        max_wall_clock_ms: 300_000,
        max_input_tokens: 50_000,
        max_output_tokens: 10_000,
        max_cost_micros: 1_000_000,
        max_retries_per_step: 2,
        max_tool_calls: 10,
        max_tool_duration_ms: 15_000,
        max_concurrent_runs_per_tenant: 10,
        max_proposals_per_run: 5,
      },
      usage: {
        steps: 1,
        input_tokens: 100,
        output_tokens: 50,
        cost_micros: 100,
        tool_calls: 1,
        proposals_created: 0,
        wall_clock_ms: 500,
      },
      current_step: 1,
      cancel_requested: false,
      last_error: "Ambiguous side-effect step attempt requires operator review",
      created_at: h.clock.nowIso(),
      updated_at: h.clock.nowIso(),
      expires_at: "2026-12-26T12:00:00.000Z",
    });
    h.cpDb
      .prepare(
        `UPDATE agent_runs
         SET recovery_state = 'operator_required', lease_token_hash = ?, lease_epoch = 2, recovery_attempts = 1
         WHERE id = ?`
      )
      .run(secretLeaseTokenHash, runId);

    // 3. Seed an encrypted notification envelope in delivery_unknown (ciphertext MUST NEVER leak!)
    const rawInviteToken = `hr_inv_${randomBytes(24).toString("hex")}`;
    const queue = new EncryptedNotificationQueue({
      keyId: "r6-k1",
      encryptionKey: randomBytes(32),
      store: h.store,
      now: () => h!.clock.nowDate(),
    });
    const env = await queue.enqueueInvitation({
      tenantId: h.tenantAId,
      message: renderInvitationEmail({
        invitationId: "inv-r6-1",
        organizationName: "Northstar FinOps",
        recipientEmail: "secret.user@northstar.test",
        roles: ["auditor"],
        acceptBaseUrl: "https://console.handrail.example",
        rawToken: rawInviteToken,
        expiresAtIso: "2026-12-30T12:00:00.000Z",
      }),
    });
    h.cpDb
      .prepare(`UPDATE notification_envelopes SET status = 'delivery_unknown', last_error = 'Ambiguous relay timeout' WHERE id = ?`)
      .run(env.id);

    // Unauthenticated -> 401
    const unauth = await h.app.inject({ method: "GET", url: "/v1/console/recovery" });
    expect(unauth.statusCode).toBe(401);

    // Authenticated Tenant A auditor -> 200 private, no-store with exact counts and ZERO leaked secrets
    const auditor = await h.loginAndCsrf("auditor");
    const summaryRes = await h.app.inject({
      method: "GET",
      url: "/v1/console/recovery",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.headers["cache-control"]).toBe("private, no-store");
    const rawSummaryText = summaryRes.body;
    expect(rawSummaryText).not.toContain(secretLeaseTokenHash);
    expect(rawSummaryText).not.toContain(rawInviteToken);
    expect(rawSummaryText).not.toContain(env.ciphertextBase64);
    expect(rawSummaryText).not.toContain("secret.user@northstar.test");

    const summary = summaryRes.json() as ConsoleRecoverySummaryResponse;
    expect(summary.schema_version).toBe(1);
    expect(summary.g7_customer_writes_enabled).toBe(false);
    expect(summary.counts.proposals_needing_reconciliation).toBe(1);
    expect(summary.counts.agent_runs_quarantined).toBe(1);
    expect(summary.counts.notifications_delivery_unknown).toBe(1);
    expect(summary.proposals[0].proposal_id).toBe(proposal_id);
    expect(summary.proposals[0].target_write_possible).toBe(false); // shadow proposal
    expect(summary.agent_runs[0].run_id).toBe(runId);
    expect(summary.notifications[0].status).toBe("delivery_unknown");

    // Per-proposal recovery timeline -> 200 for Tenant A, non-disclosing 404 for Tenant B!
    const detailRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/recovery`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.headers["cache-control"]).toBe("private, no-store");
    const detail = detailRes.json() as ProposalRecoveryDetailResponse;
    expect(detail.proposal_id).toBe(proposal_id);
    expect(detail.reconciliation_required).toBe(true);
    expect(detail.allowed_operator_actions).toEqual(["reconcile"]);
    expect(detail.allowed_operator_actions).not.toContain("retry_apply");
    expect(detail.allowed_operator_actions).not.toContain("force_complete");

    const tenantBReviewer = await h.loginAndCsrf("tenant_b_reviewer", "correct-horse-battery", h.tenantBId);
    const crossTenantDetail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/recovery`,
      headers: { cookie: tenantBReviewer.cookieHeader },
    });
    expect(crossTenantDetail.statusCode).toBe(404);
  });
});
