import { describe, expect, it } from "vitest";
import { HANDRAIL_CORE_METRICS, HandrailTelemetry, redactTelemetryAttributes } from "../src/index.js";

describe("@handrail/observability", () => {
  it("tracks all 12 core Handbook metrics and exports Prometheus format", () => {
    const telemetry = new HandrailTelemetry();
    expect(HANDRAIL_CORE_METRICS).toHaveLength(12);

    telemetry.inc("handrail_proposals_submitted_total", 3);
    telemetry.inc("handrail_executions_applied_total", 2);
    telemetry.inc("handrail_kill_switch_activations_total", 1);
    telemetry.observeHistogram("handrail_proposal_execution_duration_ms", 42);

    const prom = telemetry.toPrometheusText();
    expect(prom).toContain("handrail_proposals_submitted_total 3");
    expect(prom).toContain("handrail_executions_applied_total 2");
    expect(prom).toContain("handrail_kill_switch_activations_total 1");
    expect(prom).toContain("handrail_proposal_execution_duration_ms_sum 42");
  });

  it("redacts sensitive PII and credential attributes from telemetry spans (T22)", () => {
    const attrs = redactTelemetryAttributes(
      {
        tenant_id: "t1",
        proposal_id: "p1",
        email: "alice@acme.test",
        payment_reference: "pm_secret",
        authorization: "Bearer hr_ag_123",
        custom_secret_col: "val",
      },
      ["custom_secret_col"]
    );
    expect(attrs.tenant_id).toBe("t1");
    expect(attrs.email).toBe("[REDACTED]");
    expect(attrs.payment_reference).toBe("[REDACTED]");
    expect(attrs.authorization).toBe("[REDACTED]");
    expect(attrs.custom_secret_col).toBe("[REDACTED]");
  });
});
