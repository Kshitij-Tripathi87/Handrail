/**
 * Handrail Telemetry & OpenTelemetry-compatible Metric Registry (Handbook §11.1).
 * Enforces strict secret/PII attribute redaction (T22).
 */

export const HANDRAIL_CORE_METRICS = [
  "handrail_proposals_submitted_total",
  "handrail_proposals_approved_total",
  "handrail_proposals_rejected_total",
  "handrail_proposals_expired_total",
  "handrail_executions_applied_total",
  "handrail_executions_stale_total",
  "handrail_executions_failed_total",
  "handrail_undo_requested_total",
  "handrail_undo_completed_total",
  "handrail_undo_blocked_total",
  "handrail_reconciliation_required_total",
  "handrail_kill_switch_activations_total",
] as const;

export type HandrailCounterName = (typeof HANDRAIL_CORE_METRICS)[number];

const FORBIDDEN_ATTR_PATTERN = /(email|phone|payment|secret|token|password|authorization|cookie|preimage)/i;

export function redactTelemetryAttributes(
  attrs: Record<string, string | number | boolean>,
  additionalRedactKeys: string[] = []
): Record<string, string | number | boolean> {
  const blockedSet = new Set(additionalRedactKeys.map((k) => k.toLowerCase()));
  const safe: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (blockedSet.has(k.toLowerCase()) || FORBIDDEN_ATTR_PATTERN.test(k)) {
      safe[k] = "[REDACTED]";
    } else {
      safe[k] = v;
    }
  }
  return safe;
}

export interface TelemetrySpan {
  name: string;
  attributes: Record<string, string | number | boolean>;
  durationMs: number;
  recordedAt: string;
}

export class HandrailTelemetry {
  private readonly counters = new Map<HandrailCounterName, number>();
  private readonly histograms = new Map<string, number[]>();
  private readonly spans: TelemetrySpan[] = [];

  constructor() {
    for (const metric of HANDRAIL_CORE_METRICS) {
      this.counters.set(metric, 0);
    }
  }

  inc(metric: HandrailCounterName, delta = 1): void {
    this.counters.set(metric, (this.counters.get(metric) ?? 0) + delta);
  }

  observeHistogram(name: "handrail_proposal_execution_duration_ms" | "handrail_edge_heartbeat_age_ms", value: number): void {
    const list = this.histograms.get(name) ?? [];
    list.push(value);
    this.histograms.set(name, list);
  }

  recordSpan(
    name: string,
    attributes: Record<string, string | number | boolean>,
    durationMs: number,
    additionalRedactKeys: string[] = [],
    nowIso = new Date().toISOString()
  ): TelemetrySpan {
    const span: TelemetrySpan = {
      name,
      attributes: redactTelemetryAttributes(attributes, additionalRedactKeys),
      durationMs,
      recordedAt: nowIso,
    };
    this.spans.push(span);
    return span;
  }

  snapshot(): {
    counters: Record<HandrailCounterName, number>;
    histograms: Record<string, { count: number; sum: number; avg: number }>;
    spans: TelemetrySpan[];
  } {
    const counters = {} as Record<HandrailCounterName, number>;
    for (const m of HANDRAIL_CORE_METRICS) {
      counters[m] = this.counters.get(m) ?? 0;
    }
    const histograms: Record<string, { count: number; sum: number; avg: number }> = {};
    for (const [k, vals] of this.histograms.entries()) {
      const sum = vals.reduce((a, b) => a + b, 0);
      histograms[k] = { count: vals.length, sum, avg: vals.length > 0 ? sum / vals.length : 0 };
    }
    return { counters, histograms, spans: [...this.spans] };
  }

  toPrometheusText(): string {
    const lines: string[] = [];
    for (const m of HANDRAIL_CORE_METRICS) {
      lines.push(`# TYPE ${m} counter`);
      lines.push(`${m} ${this.counters.get(m) ?? 0}`);
    }
    for (const [k, vals] of this.histograms.entries()) {
      const sum = vals.reduce((a, b) => a + b, 0);
      lines.push(`# TYPE ${k} summary`);
      lines.push(`${k}_count ${vals.length}`);
      lines.push(`${k}_sum ${sum}`);
    }
    return `${lines.join("\n")}\n`;
  }
}
