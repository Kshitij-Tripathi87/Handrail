import React, { useState } from "react";
import { ChevronDown, ChevronUp, Cloud, Lock, Server } from "lucide-react";

export function DeploymentBoundaryBanner({
  defaultExpanded = false,
  isDemo = false,
}: {
  defaultExpanded?: boolean;
  isDemo?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <section
      aria-label="Deployment and data boundary"
      className="rounded-lg border border-[#dce3ec] bg-white px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Lock className="w-4 h-4 text-[#0b5cad] shrink-0" />
          <div className="text-xs sm:text-sm font-medium text-[#0f1c2e]">
            Deployment boundary: Control Plane holds zero target database credentials
          </div>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1 text-xs font-medium text-[#0b5cad] hover:underline"
        >
          {expanded ? "Hide boundary details" : "How Control Plane and Edge separate access"}
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-slate-100 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="rounded-md border border-slate-200 bg-slate-50/80 p-3 space-y-1">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-[#0b5cad]" />
                Handrail Control Plane (Hosted)
              </div>
              <p className="text-slate-600 leading-relaxed">
                Hosts tenant identity, versioned policies, approval bindings, redacted proposal previews, and
                hash-chained audit metadata. Never stores customer target DB credentials.
              </p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/80 p-3 space-y-1">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-emerald-700" />
                Handrail Edge (Your Network)
              </div>
              <p className="text-slate-600 leading-relaxed">
                Runs inside your infrastructure, connects outbound-only over HTTPS, and holds local read-only target
                database connectivity with CA-verified TLS.
              </p>
            </div>
            <div className="rounded-md border border-sky-200 bg-sky-50/60 p-3 space-y-1">
              <div className="font-semibold text-sky-950 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-sky-700" />
                Shadow-Only Customer Default
              </div>
              <p className="text-sky-900 leading-relaxed">
                New customer environments are server-locked to shadow mode: Handrail previews diffs and evaluates
                policy with zero mutations to customer records. Gate G7 remains disabled.
              </p>
            </div>
          </div>
          {isDemo && (
            <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              <strong>Synthetic local demo active:</strong> Write-enabled scenarios in this local session run strictly
              against disposable local SQLite rows (<code>cus_101</code>–<code>cus_105</code>), never against a
              customer target database.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
