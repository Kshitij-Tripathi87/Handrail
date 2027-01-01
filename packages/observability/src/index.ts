import { randomBytes } from "node:crypto";

/**
 * Handrail Telemetry & OpenTelemetry-compatible Metric Registry (Handbook §11.1, Defect D3 fix).
 * - Fixed-bucket histograms (O(1) memory, zero RSS leak under sustained load)
 * - Bounded ring-buffer span store (max 2048 spans)
 * - Strict low-cardinality label guard on Prometheus metrics
 * - Strict secret/PII attribute redaction (T22)
 * - W3C traceparent context propagation & optional OTLP/HTTP JSON exporter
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
  "handrail_checkpoint_outbox_enqueued_total",
  "handrail_checkpoint_outbox_dispatch_failed_total",
  "handrail_checkpoint_leaves_appended_total",
  "handrail_checkpoint_signed_total",
  "handrail_checkpoint_sign_failed_total",
  "handrail_checkpoint_archived_total",
  "handrail_checkpoint_archive_failed_total",
  "handrail_checkpoint_witnessed_total",
  "handrail_checkpoint_witness_pending_total",
  "handrail_checkpoint_fork_detected_total",
  "handrail_checkpoint_anchored_total",
  "handrail_checkpoint_degraded_unwitnessed_total",
  "handrail_checkpoint_reconcile_failed_total",
  "handrail_evidence_bundle_export_total",
  "handrail_evidence_chain_invalid_total",
  "handrail_evidence_proof_verification_failures_total",
  "handrail_evidence_key_trust_failures_total",
  "handrail_alert_eval_runs_total",
  "handrail_alert_eval_failures_total",
  "handrail_notifications_drained_total",
  "handrail_notifications_delivery_unknown_total",
  "handrail_billing_reconciliations_total",
  "handrail_worker_tick_errors_total",
  "handrail_agent_run_recovery_total",
] as const;

export type HandrailCounterName = (typeof HANDRAIL_CORE_METRICS)[number];

export type HandrailHistogramName =
  | "handrail_proposal_execution_duration_ms"
  | "handrail_edge_heartbeat_age_ms"
  | "handrail_api_request_duration_ms"
  | "handrail_model_call_duration_ms"
  | "handrail_evidence_bundle_export_duration_ms";

export const DEFAULT_HISTOGRAM_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;

const FORBIDDEN_ATTR_PATTERN = /(email|phone|payment|secret|token|password|authorization|cookie|preimage|nonce)/i;
const SENSITIVE_VALUE_PATTERN = /\b(Bearer\s+[A-Za-z0-9._-]+|hr_(?:ag|edg|del|inv|rl)_[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]{12,})\b/i;

const HIGH_CARDINALITY_LABEL_KEYS = new Set([
  "proposal_id",
  "user_id",
  "run_id",
  "request_id",
  "trace_id",
  "span_id",
  "lease_id",
  "customer_id",
  "agent_id",
  "idempotency_key",
]);

export function assertLowCardinalityLabels(labels: Record<string, string>): void {
  for (const key of Object.keys(labels)) {
    const normalized = key.toLowerCase();
    if (HIGH_CARDINALITY_LABEL_KEYS.has(normalized)) {
      throw new Error(
        `High-cardinality Prometheus label '${key}' is forbidden on metrics; attach it to trace spans instead`
      );
    }
    if (FORBIDDEN_ATTR_PATTERN.test(normalized)) {
      throw new Error(`Sensitive Prometheus label '${key}' is forbidden`);
    }
  }
}

export function redactTelemetryAttributes(
  attrs: Record<string, string | number | boolean>,
  additionalRedactKeys: string[] = []
): Record<string, string | number | boolean> {
  const blockedSet = new Set(additionalRedactKeys.map((k) => k.toLowerCase()));
  const safe: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (
      blockedSet.has(k.toLowerCase()) ||
      FORBIDDEN_ATTR_PATTERN.test(k) ||
      (typeof v === "string" && SENSITIVE_VALUE_PATTERN.test(v))
    ) {
      safe[k] = "[REDACTED]";
    } else {
      safe[k] = v;
    }
  }
  return safe;
}

export interface TraceContext {
  traceId: string;
  spanId: string;
  traceFlags: string;
}

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export function parseTraceparent(header: string | undefined): TraceContext | null {
  if (!header) return null;
  const m = TRACEPARENT_RE.exec(header.trim().toLowerCase());
  if (!m) return null;
  if (/^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1], spanId: m[2], traceFlags: m[3] };
}

export function createTraceContext(parent?: TraceContext | null): TraceContext {
  return {
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    traceFlags: parent?.traceFlags ?? "01",
  };
}

export function formatTraceparent(ctx: TraceContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.traceFlags}`;
}

export interface TelemetrySpan {
  name: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  attributes: Record<string, string | number | boolean>;
  durationMs: number;
  recordedAt: string;
}

interface FixedBucketHistogram {
  readonly bounds: readonly number[];
  readonly counts: number[]; // length === bounds.length + 1 (last is +Inf)
  count: number;
  sum: number;
  max: number;
}

function createHistogram(bounds: readonly number[] = DEFAULT_HISTOGRAM_BUCKETS_MS): FixedBucketHistogram {
  return {
    bounds,
    counts: new Array<number>(bounds.length + 1).fill(0),
    count: 0,
    sum: 0,
    max: 0,
  };
}

export interface HandrailTelemetryOptions {
  maxSpans?: number;
  otlpEndpoint?: string;
  serviceName?: string;
}

export class HandrailTelemetry {
  private readonly counters = new Map<HandrailCounterName, number>();
  private readonly labeledCounters = new Map<string, { name: string; labels: Record<string, string>; value: number }>();
  private readonly histograms = new Map<string, FixedBucketHistogram>();
  private readonly spanRing: Array<{ seq: number; span: TelemetrySpan } | undefined>;
  private readonly maxSpans: number;
  private spanHead = 0;
  private spanCount = 0;
  private spanSeq = 0;
  private lastFlushedSpanSeq = 0;
  private readonly otlpEndpoint?: string;
  private readonly serviceName: string;

  constructor(options: HandrailTelemetryOptions = {}) {
    this.maxSpans = Math.max(1, options.maxSpans ?? 2048);
    this.spanRing = new Array<{ seq: number; span: TelemetrySpan } | undefined>(this.maxSpans);
    this.otlpEndpoint = options.otlpEndpoint;
    this.serviceName = options.serviceName ?? "handrail-control-plane";
    for (const metric of HANDRAIL_CORE_METRICS) {
      this.counters.set(metric, 0);
    }
  }

  inc(metric: HandrailCounterName, delta = 1): void {
    this.counters.set(metric, (this.counters.get(metric) ?? 0) + delta);
  }

  incLabeled(metric: string, labels: Record<string, string>, delta = 1): void {
    assertLowCardinalityLabels(labels);
    const key = `${metric}|${Object.keys(labels)
      .sort()
      .map((k) => `${k}=${labels[k]}`)
      .join(",")}`;
    const existing = this.labeledCounters.get(key);
    if (existing) {
      existing.value += delta;
    } else if (this.labeledCounters.size < 4096) {
      this.labeledCounters.set(key, { name: metric, labels: { ...labels }, value: delta });
    }
  }

  observeHistogram(name: HandrailHistogramName, value: number): void {
    let hist = this.histograms.get(name);
    if (!hist) {
      hist = createHistogram();
      this.histograms.set(name, hist);
    }
    const safeVal = Number.isFinite(value) && value >= 0 ? value : 0;
    hist.count += 1;
    hist.sum += safeVal;
    if (safeVal > hist.max) hist.max = safeVal;
    for (let i = 0; i < hist.bounds.length; i += 1) {
      if (safeVal <= hist.bounds[i]) {
        hist.counts[i] += 1;
      }
    }
    hist.counts[hist.bounds.length] += 1;
  }

  recordSpan(
    name: string,
    attributes: Record<string, string | number | boolean>,
    durationMs: number,
    additionalRedactKeys: string[] = [],
    nowIso = new Date().toISOString(),
    trace?: { traceId?: string; spanId?: string; parentSpanId?: string }
  ): TelemetrySpan {
    const span: TelemetrySpan = {
      name,
      ...(trace?.traceId ? { traceId: trace.traceId } : {}),
      ...(trace?.spanId ? { spanId: trace.spanId } : {}),
      ...(trace?.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
      attributes: redactTelemetryAttributes(attributes, additionalRedactKeys),
      durationMs,
      recordedAt: nowIso,
    };
    this.spanSeq += 1;
    this.spanRing[this.spanHead] = { seq: this.spanSeq, span };
    this.spanHead = (this.spanHead + 1) % this.maxSpans;
    if (this.spanCount < this.maxSpans) {
      this.spanCount += 1;
    }
    return span;
  }

  private getOrderedSpans(sinceSeq = 0): TelemetrySpan[] {
    const out: TelemetrySpan[] = [];
    const start = this.spanCount < this.maxSpans ? 0 : this.spanHead;
    for (let i = 0; i < this.spanCount; i += 1) {
      const idx = (start + i) % this.maxSpans;
      const item = this.spanRing[idx];
      if (item && item.seq > sinceSeq) out.push(item.span);
    }
    return out;
  }

  snapshot(): {
    counters: Record<HandrailCounterName, number>;
    histograms: Record<string, { count: number; sum: number; avg: number; max: number; buckets: Record<string, number> }>;
    spans: TelemetrySpan[];
  } {
    const counters = {} as Record<HandrailCounterName, number>;
    for (const m of HANDRAIL_CORE_METRICS) {
      counters[m] = this.counters.get(m) ?? 0;
    }
    const histograms: Record<
      string,
      { count: number; sum: number; avg: number; max: number; buckets: Record<string, number> }
    > = {};
    for (const [k, h] of this.histograms.entries()) {
      const buckets: Record<string, number> = {};
      for (let i = 0; i < h.bounds.length; i += 1) {
        buckets[String(h.bounds[i])] = h.counts[i];
      }
      buckets["+Inf"] = h.counts[h.bounds.length];
      histograms[k] = {
        count: h.count,
        sum: h.sum,
        avg: h.count > 0 ? h.sum / h.count : 0,
        max: h.max,
        buckets,
      };
    }
    return { counters, histograms, spans: this.getOrderedSpans() };
  }

  toPrometheusText(): string {
    const lines: string[] = [];
    for (const m of HANDRAIL_CORE_METRICS) {
      lines.push(`# TYPE ${m} counter`);
      lines.push(`${m} ${this.counters.get(m) ?? 0}`);
    }
    const labeledByName = new Map<string, Array<{ labels: Record<string, string>; value: number }>>();
    for (const entry of this.labeledCounters.values()) {
      const group = labeledByName.get(entry.name) ?? [];
      group.push({ labels: entry.labels, value: entry.value });
      labeledByName.set(entry.name, group);
    }
    for (const [metricName, entries] of labeledByName.entries()) {
      lines.push(`# TYPE ${metricName} counter`);
      for (const entry of entries) {
        const labelStr = Object.entries(entry.labels)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(
            ([k, v]) =>
              `${k}="${v
                .replaceAll("\\", "\\\\")
                .replaceAll('"', '\\"')
                .replaceAll("\n", "\\n")
                .replaceAll("\r", "\\r")}"`
          )
          .join(",");
        lines.push(`${metricName}{${labelStr}} ${entry.value}`);
      }
    }
    for (const [k, h] of this.histograms.entries()) {
      lines.push(`# TYPE ${k} histogram`);
      for (let i = 0; i < h.bounds.length; i += 1) {
        lines.push(`${k}_bucket{le="${h.bounds[i]}"} ${h.counts[i]}`);
      }
      lines.push(`${k}_bucket{le="+Inf"} ${h.counts[h.bounds.length]}`);
      lines.push(`${k}_count ${h.count}`);
      lines.push(`${k}_sum ${h.sum}`);
    }
    return `${lines.join("\n")}\n`;
  }

  /**
   * Builds an OTLP/HTTP JSON trace payload from the bounded span ring buffer
   * and optionally exports it without blocking the request path.
   */
  buildOtlpTracePayload(onlyUnflushed = false): Record<string, unknown> {
    const spans = this.getOrderedSpans(onlyUnflushed ? this.lastFlushedSpanSeq : 0).map((s) => {
      const endNs = BigInt(Date.parse(s.recordedAt) || 0) * 1_000_000n;
      const durNs = BigInt(Math.max(0, Math.round(s.durationMs * 1_000_000)));
      const startNs = endNs > durNs ? endNs - durNs : 0n;
      return {
        traceId: s.traceId ?? "00000000000000000000000000000000",
        spanId: s.spanId ?? "0000000000000000",
        ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
        name: s.name,
        kind: 1,
        startTimeUnixNano: startNs.toString(),
        endTimeUnixNano: endNs.toString(),
        attributes: Object.entries(s.attributes).map(([key, val]) => ({
          key,
          value:
            typeof val === "boolean"
              ? { boolValue: val }
              : typeof val === "number"
                ? { doubleValue: val }
                : { stringValue: val },
        })),
      };
    });
    return {
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: "service.name", value: { stringValue: this.serviceName } }],
          },
          scopeSpans: [{ scope: { name: "@handrail/observability", version: "0.1.0" }, spans }],
        },
      ],
    };
  }

  async flushOtlp(endpoint = this.otlpEndpoint, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    if (!endpoint) return false;
    const highWaterSeq = this.spanSeq;
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.buildOtlpTracePayload(true)),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      this.lastFlushedSpanSeq = Math.max(this.lastFlushedSpanSeq, highWaterSeq);
    }
    return res.ok;
  }
}
