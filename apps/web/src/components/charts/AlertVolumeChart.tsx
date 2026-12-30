import React from "react";
import type { AlertVolumeBucket } from "../../api";

export function AlertVolumeChart({ buckets }: { buckets: AlertVolumeBucket[] }) {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  const totals = safeBuckets.map((b) => b.critical + b.warning + b.info);
  const maxVal = Math.max(4, ...totals);
  const topTick = Math.ceil(maxVal / 2) * 2;
  const midTick = Math.floor(topTick / 2);
  const totalFired = totals.reduce((a, b) => a + b, 0);

  const chartH = 128;
  const barW = 14;
  const gap = 8;
  const padLeft = 28;
  const padTop = 10;
  const padBottom = 24;
  const width = Math.max(440, padLeft + safeBuckets.length * (barW + gap) + 12);
  const height = padTop + chartH + padBottom;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-semibold text-[#101828]">Alert volume</h2>
          <p className="text-[12px] text-[#667085]">Alerts fired per hour · last 24 hours (UTC)</p>
        </div>
        <div className="flex items-center gap-3 text-[11.5px] text-[#475467]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#dc2626]" aria-hidden="true" />
            Critical
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#d97706]" aria-hidden="true" />
            Warning
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#d0d5dd]" aria-hidden="true" />
            Info
          </span>
        </div>
      </div>

      {safeBuckets.length === 0 ? (
        <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] py-10 text-center text-[12px] text-[#667085]">
          No hourly alert volume data available yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`Alert volume over the last 24 hours: ${totalFired} total alerts`}
            className="w-full h-[162px] block"
          >
            {/* Horizontal grid lines */}
            {[0, midTick, topTick].map((tick) => {
              const y = padTop + chartH - (tick / topTick) * chartH;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - 8}
                    y2={y}
                    stroke="#eaecf0"
                    strokeWidth={1}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fill="#98a2b3"
                    fontSize={10}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {/* Stacked bars */}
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
                      fill="#f2f4f7"
                    />
                  ) : (
                    <>
                      {b.critical > 0 && (
                        <rect x={x} y={critY} width={barW} height={Math.max(2, critH)} rx={2} fill="#dc2626" />
                      )}
                      {b.warning > 0 && (
                        <rect x={x} y={warnY} width={barW} height={Math.max(2, warnH)} rx={2} fill="#d97706" />
                      )}
                      {b.info > 0 && (
                        <rect x={x} y={infoY} width={barW} height={Math.max(2, infoH)} rx={2} fill="#d0d5dd" />
                      )}
                    </>
                  )}
                  {showLabel && (
                    <text
                      x={x + barW / 2}
                      y={height - 6}
                      textAnchor="middle"
                      fill="#98a2b3"
                      fontSize={10}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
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
