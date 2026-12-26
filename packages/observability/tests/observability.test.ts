import { describe, expect, it } from "vitest";
import {
  assertLowCardinalityLabels,
  createTraceContext,
  formatTraceparent,
  HandrailTelemetry,
  parseTraceparent,
} from "../src/index.js";

describe("@handrail/observability bounded telemetry (Defect D3 fix)", () => {
  it("uses fixed-bucket histograms with O(1) memory even after 10,000 samples", () => {
    const telemetry = new HandrailTelemetry();
    for (let i = 0; i < 10_000; i += 1) {
      telemetry.observeHistogram("handrail_api_request_duration_ms", (i % 6000) + 1);
    }
    const snap = telemetry.snapshot();
    const h = snap.histograms["handrail_api_request_duration_ms"];
    expect(h.count).toBe(10_000);
    expect(h.buckets["+Inf"]).toBe(10_000);
    expect(Object.keys(h.buckets).length).toBe(11);

    const prom = telemetry.toPrometheusText();
    expect(prom).toContain('handrail_api_request_duration_ms_bucket{le="250"}');
    expect(prom).toContain('handrail_api_request_duration_ms_bucket{le="+Inf"} 10000');
    expect(prom).toContain("handrail_api_request_duration_ms_count 10000");
  });

  it("caps stored spans with a bounded ring buffer and redacts sensitive fields", () => {
    const telemetry = new HandrailTelemetry({ maxSpans: 32, serviceName: "test-cp" });
    for (let i = 0; i < 500; i += 1) {
      telemetry.recordSpan(
        `span-${i}`,
        { seq: i, email: "secret@example.com", token: "hr_ag_leaked" },
        12.5,
        [],
        "2026-12-26T10:00:00.000Z"
      );
    }
    const spans = telemetry.snapshot().spans;
    expect(spans).toHaveLength(32);
    expect(spans[0].name).toBe("span-468");
    expect(spans[31].name).toBe("span-499");
    expect(spans[0].attributes.email).toBe("[REDACTED]");
    expect(spans[0].attributes.token).toBe("[REDACTED]");

    const otlp = telemetry.buildOtlpTracePayload() as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: unknown[] }> }>;
    };
    expect(otlp.resourceSpans[0].scopeSpans[0].spans).toHaveLength(32);
  });

  it("rejects high-cardinality and sensitive labels on Prometheus counters", () => {
    const telemetry = new HandrailTelemetry();
    expect(() => assertLowCardinalityLabels({ proposal_id: "p1" })).toThrow(/High-cardinality/);
    expect(() => telemetry.incLabeled("handrail_http_requests_total", { user_id: "u1" })).toThrow(
      /High-cardinality/
    );
    expect(() => telemetry.incLabeled("handrail_http_requests_total", { auth_token: "x" })).toThrow(/Sensitive/);
    telemetry.incLabeled("handrail_http_requests_total", { method: "POST", status_class: "2xx" });
    expect(telemetry.toPrometheusText()).toContain(
      'handrail_http_requests_total{method="POST",status_class="2xx"} 1'
    );
  });

  it("round-trips W3C traceparent headers", () => {
    const parent = createTraceContext();
    const header = formatTraceparent(parent);
    const parsed = parseTraceparent(header);
    expect(parsed).toEqual(parent);
    expect(parseTraceparent("invalid")).toBeNull();
    expect(parseTraceparent("00-00000000000000000000000000000000-1234567890abcdef-01")).toBeNull();
  });
});
