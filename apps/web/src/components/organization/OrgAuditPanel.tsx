import React from "react";
import { Activity, ShieldAlert } from "lucide-react";
import type { ProposalEventRow } from "../../api";

export function OrgAuditPanel({ events }: { events: ProposalEventRow[] }) {
  return (
    <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <Activity className="w-4 h-4 text-[#0b5cad]" />
          Organization Audit &amp; Security Activity ({events.length})
        </h2>
        <ShieldAlert className="w-4 h-4 text-slate-400" />
      </div>
      {events.length === 0 ? (
        <p className="text-xs text-slate-500">No organization administrative events recorded yet.</p>
      ) : (
        <div className="space-y-1.5 text-xs font-mono max-h-64 overflow-y-auto">
          {events.map((ev) => (
            <div
              key={ev.id}
              className="rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 flex flex-wrap justify-between gap-2"
            >
              <span className="break-all">
                #{ev.sequence} [{ev.event_type}] by {ev.actor_role} ({ev.actor_id.slice(0, 12)}) @ {ev.occurred_at}
              </span>
              <span className="text-[10px] text-slate-500">sha256:{ev.digest.slice(0, 10)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
