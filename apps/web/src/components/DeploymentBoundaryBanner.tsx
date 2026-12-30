import React, { useState } from "react";
import { ChevronDown, ChevronUp, Lock } from "lucide-react";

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
      className="border-t border-dotted border-dotted-rule pt-4 text-[12px] text-ink-muted"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Lock className="w-3.5 h-3.5 text-ink-muted shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span className="truncate">
            Control Plane holds zero target database credentials
            {isDemo ? " · Synthetic local demo" : ""}
          </span>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-secondary hover:text-ink transition-colors"
        >
          <span>{expanded ? "Hide details" : "Architecture boundary"}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-[12px]">
          <div className="rounded-lg border border-hairline bg-surface-subtle p-3 space-y-1">
            <div className="font-medium text-ink">Hosted Control Plane</div>
            <p className="text-ink-secondary leading-relaxed">
              Identity, policy, approvals, redacted previews, and hash-chained audit logs. Zero target DB secrets.
            </p>
          </div>
          <div className="rounded-lg border border-hairline bg-surface-subtle p-3 space-y-1">
            <div className="font-medium text-ink">Outbound-Only Edge</div>
            <p className="text-ink-secondary leading-relaxed">
              Runs inside your network and keeps local target database credentials strictly inside your perimeter.
            </p>
          </div>
          <div className="rounded-lg border border-hairline bg-surface-subtle p-3 space-y-1">
            <div className="font-medium text-ink">Shadow-Only Default</div>
            <p className="text-ink-secondary leading-relaxed">
              Zero customer mutations until separate Gate G7 authorization.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
