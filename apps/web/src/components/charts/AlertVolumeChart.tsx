import React from "react";
import type { AlertVolumeBucket } from "../../api";

export function AlertVolumeChart({ buckets }: { buckets: AlertVolumeBucket[] }) {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  const totals = safeBuckets.map((b) => b.critical + b.warning + b.info);
  const maxVal = Math.max(4, ...totals);
  const topTick = Math.ceil(maxVal / 2) * 2;
  const midTick = Math.floor(topTick / 2);
  const totalFired = totals.reduce((a, b) => a + b, 0);

  const chartH = 124;
  const barW = 14;
  const gap = 8;
  const padLeft = 28;
  const padTop = 10;
  const padBottom = 24;
  const width = Math.max(440, padLeft + safeBuckets.length * (barW + gap) + 12);
  const height = padTop + chartH + padBottom;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[14px] font-medium text-ink">Alert volume</h2>
          <span className="text-[12px] text-ink-muted">Last 24 hours (UTC)</span>
        </div>
        <div className="flex items-center gap-3 text-[11.5px] text-ink-secondary">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-status-danger" aria-hidden="true" />
            Critical
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-status-warn" aria-hidden="true" />
            Warning
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-ink-muted opacity-60" aria-hidden="true" />
            Info
          </span>
        </div>
      </div>

      {safeBuckets.length === 0 ? (
        <div className="rounded-lg border border-hairline bg-surface-subtle py-10 text-center text-[12px] text-ink-muted">
          No alert activity in the last 24 hours
        </div>
      ) : (
        <div className="overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`Alert volume over the last 24 hours: ${totalFired} total alerts`}
            className="w-full h-[158px] block"
          >
            {[0, midTick, topTick].map((tick) => {
              const y = padTop + chartH - (tick / topTick) * chartH;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - 8}
                    y2={y}
                    stroke="var(--border-hairline)"
                    strokeWidth={1}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fill="var(--ink-muted)"
                    fontSize={10}
                    fontFamily="JetBrains Mono, ui-monospace, monospace"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {safeBuckets.map((b, idx) => {
              const x = padLeft + 6 + idx * (barW + gap);
              const total = b.critical + b.warning + b.info;
              const critH = (b.critical / topTick) * chartH;
              const warnH = (b.warning / topTick) * chartH;
              const infoH = (b.info / topTick) * chartH;

              const baseY = padTop + chartH;
              const critY = baseY - critH;
              const warnY = critY - warnH;
              const infoY = warnY - infoH;

              const showLabel = idx === 0 || idx === 6 || idx === 12 || idx === 18 || idx === safeBuckets.length - 1;
              return (
                <g key={b.bucket_start}>
                  <title>{`${b.label} UTC — ${b.critical} critical, ${b.warning} warning, ${b.info} info`}</title>
                  {total === 0 ? (
                    <rect
                      x={x}
                      y={baseY - 2}
                      width={barW}
                      height={2}
                      rx={1}
                      fill="var(--bg-surface-hover)"
                    />
                  ) : (
                    <>
                      {b.critical > 0 && (
                        <rect x={x} y={critY} width={barW} height={Math.max(2, critH)} rx={2} fill="var(--status-danger)" />
                      )}
                      {b.warning > 0 && (
                        <rect x={x} y={warnY} width={barW} height={Math.max(2, warnH)} rx={2} fill="var(--status-warn)" />
                      )}
                      {b.info > 0 && (
                        <rect x={x} y={infoY} width={barW} height={Math.max(2, infoH)} rx={2} fill="var(--ink-muted)" opacity={0.45} />
                      )}
                    </>
                  )}
                  {showLabel && (
                    <text
                      x={x + barW / 2}
                      y={height - 6}
                      textAnchor="middle"
                      fill="var(--ink-muted)"
                      fontSize={10}
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      {b.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
