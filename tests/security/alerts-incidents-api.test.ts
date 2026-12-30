import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { AlertInstanceRecord, AlertsOverviewResponse, IncidentRecord } from "@handrail/contracts";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Deterministic Alerts & Auditable Incidents API (Slice 6 security, deduplication & lifecycle)", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("evaluates real telemetry, deduplicates firing alerts, auto-resolves cleared conditions, and tracks auditable incidents", async () => {
    h = await createFullPilotHarness("alerts-incidents-lifecycle");
    const owner = await h.loginAndCsrf("org_owner");
    const auditor = await h.loginAndCsrf("auditor");

    // 1. Auditor cannot create alert rules
    const forbiddenRule = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/rules",
      headers: { cookie: auditor.cookieHeader, "x-csrf-token": auditor.csrfToken },
      payload: {
        name: "Unauthorized Rule",
        rule_type: "kill_switch_engaged",
        severity: "critical",
      },
    });
    expect(forbiddenRule.statusCode).toBe(403);

    // 2. Owner creates deterministic kill-switch rule on staging
    const createRule = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/rules",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        name: "Staging kill switch engaged",
        environment_id: h.stagingEnvId,
        rule_type: "kill_switch_engaged",
        severity: "critical",
        threshold: 1,
        window_minutes: 15,
        routing_channel: "pagerduty_secops",
      },
    });
    expect(createRule.statusCode).toBe(201);
    const ruleId = createRule.json().rule.id as string;

    // 3. Evaluate BEFORE kill switch -> 0 firing alerts (never fakes alerts!)
    const evalClean = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {},
    });
    expect(evalClean.statusCode).toBe(200);
    expect(evalClean.json().evaluation.firing_upserted).toBe(0);
    expect(evalClean.json().summary.active_count).toBe(0);

    // 4. Engage real kill switch -> evaluate twice -> single deduplicated alert with firing_count = 2
    const ksOn = await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/kill-switch`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { active: true, reason: "Testing deterministic kill-switch alert" },
    });
    expect(ksOn.statusCode).toBe(200);

    const eval1 = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {},
    });
    expect(eval1.statusCode).toBe(200);
    const body1 = eval1.json() as AlertsOverviewResponse & {
      evaluation: { firing_upserted: number; auto_resolved: number };
    };
    expect(body1.evaluation.firing_upserted).toBe(1);
    expect(body1.alerts).toHaveLength(1);
    expect(body1.alerts[0].status).toBe("firing");
    expect(body1.alerts[0].firing_count).toBe(1);
    expect(body1.summary.critical_active).toBe(1);

    const eval2 = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {},
    });
    expect(eval2.statusCode).toBe(200);
    const body2 = eval2.json() as AlertsOverviewResponse;
    expect(body2.alerts).toHaveLength(1);
    expect(body2.alerts[0].firing_count).toBe(2);
    expect(body2.noisiest_rules[0]?.trigger_count).toBe(2);
    const alertId = body2.alerts[0].id;

    // 5. Promote firing alert to an auditable Incident, append timeline note, transition to resolved
    const incCreate = await h.app.inject({
      method: "POST",
      url: "/v1/incidents",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        title: "Staging kill switch emergency stop",
        summary: "Kill switch engaged during safety drill.",
        severity: "sev1_critical",
        linked_alert_id: alertId,
      },
    });
    expect(incCreate.statusCode).toBe(201);
    const incId = (incCreate.json().incident as IncidentRecord).id;
    expect(incCreate.json().incident.environment_id).toBe(h.stagingEnvId);

    const noteRes = await h.app.inject({
      method: "POST",
      url: `/v1/incidents/${incId}/notes`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { kind: "comment", body: "Verified zero mutations dispatched while kill switch active." },
    });
    expect(noteRes.statusCode).toBe(201);

    const resolveInc = await h.app.inject({
      method: "PATCH",
      url: `/v1/incidents/${incId}`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {
        status: "resolved",
        reason: "Cleared drill kill switch and verified heartbeat",
        resolution_summary: "Zero impact; drill complete.",
      },
    });
    expect(resolveInc.statusCode).toBe(200);
    expect(resolveInc.json().incident.status).toBe("resolved");

    const incDetail = await h.app.inject({
      method: "GET",
      url: `/v1/incidents/${incId}`,
      headers: { cookie: owner.cookieHeader },
    });
    expect(incDetail.statusCode).toBe(200);
    expect(incDetail.json().notes).toHaveLength(3);

    // 6. Clear kill switch -> evaluate -> firing alert auto-resolves!
    const ksOff = await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/kill-switch`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { active: false, reason: "Drill complete" },
    });
    expect(ksOff.statusCode).toBe(200);

    const evalCleared = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: {},
    });
    expect(evalCleared.statusCode).toBe(200);
    expect(evalCleared.json().evaluation.auto_resolved).toBe(1);
    const resolvedAlert = evalCleared.json().alerts[0] as AlertInstanceRecord;
    expect(resolvedAlert.status).toBe("resolved");
    expect(resolvedAlert.resolved_at).toBeTruthy();

    // 7. Pause rule via PATCH and confirm audit trail
    const pauseRule = await h.app.inject({
      method: "PATCH",
      url: `/v1/alerts/rules/${ruleId}`,
      headers: { cookie: owner.cookieHeader, "x-csrf-token": owner.csrfToken },
      payload: { enabled: false },
    });
    expect(pauseRule.statusCode).toBe(200);
    expect(pauseRule.json().rule.enabled).toBe(false);

    const auditTypes = (await h.store.getAuditEvents(h.tenantAId, h.tenantAId)).map((e) => e.event_type);
    expect(auditTypes).toContain("alert_rule.created");
    expect(auditTypes).toContain("alert_rule.updated");
    expect(auditTypes).toContain("alert.fired");
    expect(auditTypes).toContain("alert.resolved");
    expect(auditTypes).toContain("incident.created");
    expect(auditTypes).toContain("incident.note_added");
    expect(auditTypes).toContain("incident.resolved");
  });

  it("enforces strict cross-tenant 404 isolation across all alert rules, alert instances, and incident endpoints", async () => {
    h = await createFullPilotHarness("alerts-incidents-isolation");
    const ownerA = await h.loginAndCsrf("org_owner");

    // Seed privileged org_owner in Tenant B
    const pwRow = h.cpDb
      .prepare(`SELECT password_hash FROM users WHERE tenant_id = ? AND external_subject = 'tenant_b_reviewer' LIMIT 1`)
      .get(h.tenantBId) as { password_hash: string };
    h.cpDb
      .prepare(
        `INSERT INTO users (id, tenant_id, external_subject, role, status, mfa_verified, password_hash, created_at)
         VALUES (?, ?, 'tenant_b_owner', 'org_owner', 'active', 1, ?, ?)`
      )
      .run(randomUUID(), h.tenantBId, pwRow.password_hash, h.clock.nowIso());
    const ownerB = await h.loginAndCsrf("tenant_b_owner", undefined, h.tenantBId);

    // Create rule, fire alert, and create incident in Tenant A
    const ruleA = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/rules",
      headers: { cookie: ownerA.cookieHeader, "x-csrf-token": ownerA.csrfToken },
      payload: {
        name: "Tenant A Secret Rule",
        environment_id: h.stagingEnvId,
        rule_type: "kill_switch_engaged",
        severity: "critical",
      },
    });
    const ruleAId = ruleA.json().rule.id as string;

    await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/kill-switch`,
      headers: { cookie: ownerA.cookieHeader, "x-csrf-token": ownerA.csrfToken },
      payload: { active: true, reason: "Tenant A confidential stop" },
    });
    const evalA = await h.app.inject({
      method: "POST",
      url: "/v1/alerts/evaluate",
      headers: { cookie: ownerA.cookieHeader, "x-csrf-token": ownerA.csrfToken },
      payload: {},
    });
    const alertAId = evalA.json().alerts[0].id as string;

    const incA = await h.app.inject({
      method: "POST",
      url: "/v1/incidents",
      headers: { cookie: ownerA.cookieHeader, "x-csrf-token": ownerA.csrfToken },
      payload: {
        title: "Tenant A Confidential Incident",
        summary: "Tenant A investigation details",
        severity: "sev1_critical",
        linked_alert_id: alertAId,
      },
    });
    const incAId = incA.json().incident.id as string;

    // Tenant B sees ZERO of Tenant A's alerts or incidents
    const alertsB = await h.app.inject({ method: "GET", url: "/v1/alerts", headers: { cookie: ownerB.cookieHeader } });
    expect(alertsB.statusCode).toBe(200);
    expect(alertsB.json().rules).toHaveLength(0);
    expect(alertsB.json().alerts).toHaveLength(0);
    expect(alertsB.body).not.toContain("Tenant A Secret Rule");

    const incsB = await h.app.inject({ method: "GET", url: "/v1/incidents", headers: { cookie: ownerB.cookieHeader } });
    expect(incsB.statusCode).toBe(200);
    expect(incsB.json().incidents).toHaveLength(0);
    expect(incsB.body).not.toContain("Tenant A Confidential Incident");

    // Cross-tenant ID probes return 404 NOT_FOUND with zero leakage
    expect(
      (
        await h.app.inject({
          method: "PATCH",
          url: `/v1/alerts/rules/${ruleAId}`,
          headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
          payload: { enabled: false },
        })
      ).statusCode
    ).toBe(404);

    expect(
      (
        await h.app.inject({
          method: "POST",
          url: `/v1/alerts/${alertAId}/ack`,
          headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
          payload: { reason: "Cross-tenant ack" },
        })
      ).statusCode
    ).toBe(404);

    expect(
      (
        await h.app.inject({
          method: "GET",
          url: `/v1/incidents/${incAId}`,
          headers: { cookie: ownerB.cookieHeader },
        })
      ).statusCode
    ).toBe(404);

    expect(
      (
        await h.app.inject({
          method: "POST",
          url: `/v1/incidents/${incAId}/notes`,
          headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
          payload: { body: "Cross-tenant injection" },
        })
      ).statusCode
    ).toBe(404);

    expect(
      (
        await h.app.inject({
          method: "POST",
          url: "/v1/incidents",
          headers: { cookie: ownerB.cookieHeader, "x-csrf-token": ownerB.csrfToken },
          payload: {
            title: "Cross-tenant alert link attempt",
            summary: "Should fail 404",
            severity: "sev2_high",
            linked_alert_id: alertAId,
          },
        })
      ).statusCode
    ).toBe(404);
  });
});
