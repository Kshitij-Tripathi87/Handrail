import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { RefreshCw, Search } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type ConsoleActivityEvent,
  type EnvironmentInfo,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { DataTableCard, EmptyState, ErrorState, PageHeader } from "../components/ui/ConsolePrimitives";

function outcomePill(outcome: ConsoleActivityEvent["outcome"]): { label: string; cls: string } {
  switch (outcome) {
    case "verified":
      return { label: "Verified", cls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]" };
    case "warning":
      return { label: "Attention", cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" };
    case "blocked":
      return { label: "Blocked", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" };
    case "error":
      return { label: "Error", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" };
    default:
      return { label: "Recorded", cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]" };
  }
}

export function ActivityPage({
  session,
  activeEnvironmentId,
  environments,
}: {
  session: SessionInfo | null;
  activeEnvironmentId: string;
  environments: EnvironmentInfo[];
}) {
  const [events, setEvents] = useState<ConsoleActivityEvent[]>([]);
  const [totalMatching, setTotalMatching] = useState<number>(0);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [eventTypeFilter, setEventTypeFilter] = useState("ALL");
  const [envFilter, setEnvFilter] = useState<string>(activeEnvironmentId);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const reqSeq = useRef(0);

  useEffect(() => {
    setEnvFilter(activeEnvironmentId);
  }, [activeEnvironmentId]);

  const loadPage = useCallback(
    async (cursor = 0, append = false) => {
      if (!session) return;
      const mySeq = ++reqSeq.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setErr(null);
      try {
        const res = await consoleApi.listActivity({
          environmentId: envFilter === "ALL" ? undefined : envFilter,
          eventType: eventTypeFilter === "ALL" ? undefined : eventTypeFilter,
          q: query.trim() || undefined,
          cursor,
          limit: 50,
        });
        if (mySeq !== reqSeq.current) return;
        const incoming = Array.isArray(res?.events) ? res.events : [];
        setEvents((prev) => (append ? [...prev, ...incoming] : incoming));
        setTotalMatching(typeof res?.total_matching === "number" ? res.total_matching : incoming.length);
        setNextCursor(typeof res?.next_cursor === "number" ? res.next_cursor : null);
        setLastRefreshed(res?.generated_at ?? new Date().toISOString());
      } catch (e: unknown) {
        if (mySeq !== reqSeq.current) return;
        setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Activity feed is unavailable");
      } finally {
        if (mySeq === reqSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [session, envFilter, eventTypeFilter, query]
  );

  useEffect(() => {
    void loadPage(0, false);
  }, [loadPage]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Activity" subtitle="Immutable tenant-scoped operational activity ledger." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Activity"
        subtitle="Chronological operational log derived directly from persisted, hash-chained audit events."
        meta={
          <>
            <span className="tabular-nums">{totalMatching} matching event(s)</span>
            {lastRefreshed && <span className="font-mono tabular-nums">Updated {lastRefreshed.slice(11, 19)}Z</span>}
          </>
        }
        actions={
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadPage(0, false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      {err && <ErrorState title="Activity feed unavailable." message={err} onRetry={() => void loadPage(0, false)} />}

      <DataTableCard
        toolbar={
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative min-w-[220px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-[#98a2b3] absolute left-2.5 top-2" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search activity events"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter by actor, event, or resource ID…"
                className="w-full rounded-lg border border-[#d0d5dd] bg-white pl-8 pr-3 py-1.5 text-[12px] text-[#101828]"
              />
            </div>
            <select
              aria-label="Filter activity event type"
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value)}
              className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#344054]"
            >
              <option value="ALL">All event types</option>
              <option value="proposal.created">Proposal submitted</option>
              <option value="proposal.shadow_preview_recorded">Shadow preview recorded</option>
              <option value="proposal.policy_denied">Policy denied</option>
              <option value="proposal.approved">Human approval recorded</option>
              <option value="proposal.applied">Applied</option>
              <option value="proposal.reconciliation_required">Reconciliation required</option>
              <option value="proposal.operator_intervention_required">Operator intervention required</option>
              <option value="policy.published">Policy published</option>
              <option value="edge.credential_enrolled">Edge enrolled</option>
              <option value="edge.credential_revoked">Edge revoked</option>
            </select>
            {environments.length > 0 && (
              <select
                aria-label="Filter activity environment"
                value={envFilter}
                onChange={(e) => setEnvFilter(e.target.value)}
                className="rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#344054]"
              >
                <option value="ALL">All environments</option>
                {environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        }
      >
        {loading && events.length === 0 ? (
          <div role="status" className="p-6 text-[13px] text-[#667085]">
            Loading tenant audit activity…
          </div>
        ) : events.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No activity recorded for this filter"
              description="Operational events appear here as agents propose actions, policies evaluate previews, and administrators configure environments or credentials."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5">Event</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Resource</th>
                  <th className="px-4 py-2.5">Outcome</th>
                  <th className="px-4 py-2.5">Timestamp (UTC)</th>
                  <th className="px-4 py-2.5 text-right">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f2f4f7]">
                {events.map((ev) => {
                  const pill = outcomePill(ev.outcome);
                  return (
                    <tr key={`${ev.id}:${ev.sequence}`} className="hover:bg-[#f9fafb]">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[#101828]">{ev.label}</div>
                        <div className="font-mono text-[11px] text-[#667085]">{ev.event_type}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[12px] text-[#344054]">{ev.actor_id.slice(0, 18)}</div>
                        <div className="text-[11px] text-[#667085]">{ev.actor_role}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[12px] text-[#344054]">{ev.aggregate_id.slice(0, 14)}</div>
                        <div className="text-[11px] text-[#667085]">
                          {ev.environment_name ?? ev.resource_type}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${pill.cls}`}>
                          {pill.label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11.5px] text-[#667085] tabular-nums whitespace-nowrap">
                        {ev.occurred_at.replace("T", " ").slice(0, 19)}Z
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {ev.link_to ? (
                          <Link to={ev.link_to} className="text-[12px] font-medium text-[#1d4ed8] hover:underline">
                            Inspect
                          </Link>
                        ) : (
                          <span className="text-[#98a2b3]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {nextCursor !== null && (
              <div className="border-t border-[#eaecf0] px-4 py-3 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadPage(nextCursor, true)}
                  className="rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
                >
                  {loadingMore ? "Loading…" : "Load older events"}
                </button>
              </div>
            )}
          </div>
        )}
      </DataTableCard>
    </div>
  );
}
