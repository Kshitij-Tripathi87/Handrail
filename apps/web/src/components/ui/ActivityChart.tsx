import React, { useState } from "react";
import type { ConsoleActivityBucket, ConsoleTimeRange } from "@handrail/contracts";

const RANGE_LABELS: Record<ConsoleTimeRange, string> = {
  "24h": "Proposals per hour · last 24 hours (UTC)",
  "7d": "Proposals per day · last 7 days (UTC)",
  "30d": "Proposals per 2-day window · last 30 days (UTC)",
  all: "Proposals across all observed history (UTC)",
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
    <section aria-label="Execution activity chart" className="console-card p-4 flex flex-col justify-between gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-semibold text-[#101828]">Execution activity</h2>
          <p className="text-[12px] text-[#667085] mt-0.5">{RANGE_LABELS[range]}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[12px] text-[#475467]">
          <button
            type="button"
            onClick={() => onSelectCategory?.("proposed")}
            className="inline-flex items-center gap-1.5 hover:text-[#101828]"
          >
            <span className="h-2.5 w-2.5 rounded-full bg-[#cbd5e1] inline-block" aria-hidden="true" />
            <span>Proposed</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectCategory?.("verified")}
            className="inline-flex items-center gap-1.5 hover:text-[#101828]"
          >
            <span className="h-2.5 w-2.5 rounded-full bg-[#1d4ed8] inline-block" aria-hidden="true" />
            <span>Verified</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectCategory?.("failed")}
            className="inline-flex items-center gap-1.5 hover:text-[#101828]"
          >
            <span className="h-2.5 w-2.5 rounded-full bg-[#dc2626] inline-block" aria-hidden="true" />
            <span>Failed / Denied</span>
          </button>
        </div>
      </div>

      {unavailable ? (
        <div role="status" className="h-40 rounded-lg border border-[#e4e7ec] bg-[#f9fafb] flex items-center justify-center text-[12px] text-[#667085] px-4 text-center">
          Execution activity series is unavailable. Refresh to retry.
        </div>
      ) : loading && series.length === 0 ? (
        <div role="status" className="h-40 rounded-lg border border-[#e4e7ec] bg-[#f9fafb] flex items-center justify-center text-[12px] text-[#667085]">
          Loading execution activity…
        </div>
      ) : (
        <div className="relative">
          {/* Chart grid + stacked bars */}
          <div className="flex gap-2.5 items-end h-40 pt-2">
            {/* Y-axis ticks */}
            <div className="flex flex-col justify-between h-full text-[11px] text-[#98a2b3] tabular-nums pr-1 select-none">
              <span>{yCeiling}</span>
              <span>{yMid}</span>
              <span>0</span>
            </div>

            {/* Bars area */}
            <div className="relative flex-1 h-full flex items-end gap-1 sm:gap-1.5 border-b border-[#e4e7ec]">
              {/* Subtle horizontal gridlines */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-[#eaecf0]"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-[#eaecf0]"
              />

              {series.map((bucket, idx) => {
                const total = bucket.proposed + bucket.verified + bucket.failed;
                const heightPct = total > 0 ? Math.max(6, Math.round((total / yCeiling) * 100)) : 0;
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
                      isHovered ? "bg-[#f2f4f7]/70" : ""
                    }`}
                  >
                    {total > 0 ? (
                      <div
                        style={{ height: `${heightPct}%` }}
                        className="w-full rounded-t-[3px] overflow-hidden flex flex-col justify-end"
                      >
                        {bucket.proposed > 0 && (
                          <div style={{ height: `${propPct}%` }} className="w-full bg-[#cbd5e1] min-h-[2px]" />
                        )}
                        {bucket.verified > 0 && (
                          <div style={{ height: `${verPct}%` }} className="w-full bg-[#1d4ed8] min-h-[2px]" />
                        )}
                        {bucket.failed > 0 && (
                          <div style={{ height: `${failPct}%` }} className="w-full bg-[#dc2626] min-h-[2px]" />
                        )}
                      </div>
                    ) : (
                      <div className="w-full h-[2px] bg-[#f2f4f7] rounded-t" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* X-axis labels (evenly sampled so never crowded) */}
          <div className="pl-7 mt-1.5 flex items-center justify-between text-[11px] text-[#667085] tabular-nums">
            {series.length > 0 ? (
              <>
                <span>{series[0]?.label}</span>
                <span>{series[Math.floor(series.length / 3)]?.label}</span>
                <span>{series[Math.floor((series.length * 2) / 3)]?.label}</span>
                <span>{series[series.length - 1]?.label}</span>
              </>
            ) : null}
          </div>

          {/* Live detail caption row */}
          <div className="mt-2 pt-2 border-t border-[#f2f4f7] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#667085] tabular-nums">
            {hovered ? (
              <span>
                Bucket <strong className="text-[#101828]">{hovered.label}</strong> · Proposed:{" "}
                <strong className="text-[#101828]">{hovered.proposed}</strong> · Verified:{" "}
                <strong className="text-[#1d4ed8]">{hovered.verified}</strong> · Failed/Denied:{" "}
                <strong className="text-[#b42318]">{hovered.failed}</strong>
              </span>
            ) : totalInWindow === 0 ? (
              <span>No proposals recorded in the selected time window.</span>
            ) : (
              <span>
                {totalInWindow} proposal{totalInWindow === 1 ? "" : "s"} plotted across {series.length} buckets. Click a
                legend item or bar to filter the execution ledger.
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
