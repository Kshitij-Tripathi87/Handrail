import React from "react";
import { Activity, ShieldAlert } from "lucide-react";
import type { ProposalEventRow } from "../../api";

export function OrgAuditPanel({ events }: { events: ProposalEventRow[] }) {
  return (
    <section className="console-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
          <Activity className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
          Organization Audit &amp; Security Activity ({events.length})
        </h2>
        <ShieldAlert className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
      </div>
      {events.length === 0 ? (
        <p className="text-[12.5px] text-ink-muted">No organization administrative events recorded yet.</p>
      ) : (
        <div className="space-y-1.5 text-[12px] font-mono max-h-64 overflow-y-auto">
          {events.map((ev) => (
            <div
              key={ev.id}
              className="rounded-lg border border-hairline bg-surface-subtle px-3 py-2 flex flex-wrap justify-between gap-2 text-ink-secondary"
            >
              <span className="break-all">
                #{ev.sequence} [{ev.event_type}] by {ev.actor_role} ({ev.actor_id.slice(0, 12)}) @ {ev.occurred_at}
              </span>
              <span className="text-[11px] text-ink-muted tabular-nums">sha256:{ev.digest.slice(0, 10)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
