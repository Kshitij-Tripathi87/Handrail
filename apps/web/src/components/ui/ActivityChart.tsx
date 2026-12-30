import React, { useState } from "react";
import type { ConsoleActivityBucket, ConsoleTimeRange } from "@handrail/contracts";

const RANGE_LABELS: Record<ConsoleTimeRange, string> = {
  "24h": "Last 24 hours (UTC)",
  "7d": "Last 7 days (UTC)",
  "30d": "Last 30 days (UTC)",
  all: "All history (UTC)",
};

export function ActivityChart({
  series,
  range,
  loading = false,
  unavailable = false,
  onSelectCategory,
}: {
  series: ConsoleActivityBucket[];
  range: ConsoleTimeRange;
  loading?: boolean;
  unavailable?: boolean;
  onSelectCategory?: (category: "proposed" | "verified" | "failed") => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const totals = series.map((b) => b.proposed + b.verified + b.failed);
  const totalInWindow = totals.reduce((a, b) => a + b, 0);
  const maxVal = Math.max(4, ...totals);
  const yCeiling = maxVal <= 4 ? 4 : Math.ceil(maxVal / 4) * 4;
  const yMid = Math.round(yCeiling / 2);

  const hovered = hoveredIdx !== null ? series[hoveredIdx] ?? null : null;

  return (
    <section aria-label="Execution activity chart" className="console-card p-5 flex flex-col justify-between gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[14px] font-medium text-ink">Execution activity</h2>
          <span className="text-[12px] text-ink-muted">{RANGE_LABELS[range]}</span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-secondary">
          <button
            type="button"
            onClick={() => onSelectCategory?.("proposed")}
            className="inline-flex items-center gap-1.5 hover:text-ink transition-colors"
          >
            <span className="h-2 w-2 rounded-full bg-ink-muted opacity-70 inline-block" aria-hidden="true" />
            <span>Proposed</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectCategory?.("verified")}
            className="inline-flex items-center gap-1.5 hover:text-ink transition-colors"
          >
            <span className="h-2 w-2 rounded-full bg-accent inline-block" aria-hidden="true" />
            <span>Verified</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectCategory?.("failed")}
            className="inline-flex items-center gap-1.5 hover:text-ink transition-colors"
          >
            <span className="h-2 w-2 rounded-full bg-status-danger inline-block" aria-hidden="true" />
            <span>Failed</span>
          </button>
        </div>
      </div>

      {unavailable ? (
        <div role="status" className="h-36 rounded-lg border border-hairline bg-surface-subtle flex items-center justify-center text-[12px] text-ink-muted px-4 text-center">
          Activity series unavailable
        </div>
      ) : loading && series.length === 0 ? (
        <div role="status" className="h-36 rounded-lg border border-hairline bg-surface-subtle flex items-center justify-center text-[12px] text-ink-muted">
          Loading…
        </div>
      ) : (
        <div className="relative">
          <div className="flex gap-2.5 items-end h-36 pt-1">
            <div className="flex flex-col justify-between h-full text-[11px] font-mono text-ink-muted tabular-nums pr-1 select-none">
              <span>{yCeiling}</span>
              <span>{yMid}</span>
              <span>0</span>
            </div>

            <div className="relative flex-1 h-full flex items-end gap-1 sm:gap-1.5 border-b border-hairline">
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 border-t border-dotted border-dotted-rule" />
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dotted border-dotted-rule" />

              {series.map((bucket, idx) => {
                const total = bucket.proposed + bucket.verified + bucket.failed;
                const heightPct = total > 0 ? Math.max(8, Math.round((total / yCeiling) * 100)) : 0;
                const failPct = total > 0 ? Math.round((bucket.failed / total) * 100) : 0;
                const verPct = total > 0 ? Math.round((bucket.verified / total) * 100) : 0;
                const propPct = Math.max(0, 100 - failPct - verPct);
                const isHovered = hoveredIdx === idx;

                return (
                  <button
                    key={bucket.bucket_start}
                    type="button"
                    aria-label={`${bucket.label}: ${bucket.proposed} proposed, ${bucket.verified} verified, ${bucket.failed} failed`}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    onFocus={() => setHoveredIdx(idx)}
                    onBlur={() => setHoveredIdx(null)}
                    onClick={() => {
                      if (bucket.failed > 0) onSelectCategory?.("failed");
                      else if (bucket.verified > 0) onSelectCategory?.("verified");
                      else if (bucket.proposed > 0) onSelectCategory?.("proposed");
                    }}
                    className={`group relative flex-1 h-full flex flex-col justify-end rounded-t transition-colors ${
                      isHovered ? "bg-surface-hover" : ""
                    }`}
                  >
                    {total > 0 ? (
                      <div
                        style={{ height: `${heightPct}%` }}
                        className="w-full rounded-t-[3px] overflow-hidden flex flex-col justify-end"
                      >
                        {bucket.proposed > 0 && (
                          <div style={{ height: `${propPct}%` }} className="w-full bg-ink-muted opacity-65 min-h-[2px]" />
                        )}
                        {bucket.verified > 0 && (
                          <div style={{ height: `${verPct}%` }} className="w-full bg-accent min-h-[2px]" />
                        )}
                        {bucket.failed > 0 && (
                          <div style={{ height: `${failPct}%` }} className="w-full bg-status-danger min-h-[2px]" />
                        )}
                      </div>
                    ) : (
                      <div className="w-full h-[2px] bg-surface-hover rounded-t" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pl-7 mt-2 flex items-center justify-between text-[11px] font-mono text-ink-muted tabular-nums">
            {series.length > 0 ? (
              <>
                <span>{series[0]?.label}</span>
                <span>{series[Math.floor(series.length / 3)]?.label}</span>
                <span>{series[Math.floor((series.length * 2) / 3)]?.label}</span>
                <span>{series[series.length - 1]?.label}</span>
              </>
            ) : null}
          </div>

          {(hovered || totalInWindow === 0) && (
            <div className="mt-2 pt-2 border-t border-hairline text-[11.5px] text-ink-muted tabular-nums">
              {hovered ? (
                <span>
                  <strong className="font-mono text-ink">{hovered.label}</strong> · Proposed{" "}
                  <strong className="text-ink">{hovered.proposed}</strong> · Verified{" "}
                  <strong className="text-accent-ink">{hovered.verified}</strong> · Failed{" "}
                  <strong className="text-status-danger">{hovered.failed}</strong>
                </span>
              ) : (
                <span>No proposals recorded in this window</span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
