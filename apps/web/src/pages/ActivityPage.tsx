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
      return { label: "Verified", cls: "border-status-ok-border bg-status-ok-bg text-status-ok" };
    case "warning":
      return { label: "Attention", cls: "border-status-warn-border bg-status-warn-bg text-status-warn" };
    case "blocked":
      return { label: "Blocked", cls: "border-status-danger-border bg-status-danger-bg text-status-danger" };
    case "error":
      return { label: "Error", cls: "border-status-danger-border bg-status-danger-bg text-status-danger" };
    default:
      return { label: "Recorded", cls: "border-hairline bg-surface-subtle text-ink-secondary" };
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
        meta={
          <>
            <span className="tabular-nums">{totalMatching} matching event(s)</span>
            {lastRefreshed && <span className="font-mono tabular-nums">Updated {lastRefreshed.slice(11, 19)}Z</span>}
          </>
        }
        actions={
          <button type="button" disabled={loading} onClick={() => void loadPage(0, false)} className="btn-secondary">
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
            Refresh
          </button>
        }
      />

      {err && <ErrorState title="Activity feed unavailable." message={err} onRetry={() => void loadPage(0, false)} />}

      <DataTableCard
        toolbar={
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative min-w-[220px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-2.5" strokeWidth={1.5} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search activity events"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter by actor, event, or ID…"
                className="field-input h-8 pl-8 text-[12.5px]"
              />
            </div>
            <select
              aria-label="Filter activity event type"
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value)}
              className="field-select h-8"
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
                className="field-select h-8"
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
          <div role="status" className="p-6 text-[13px] text-ink-muted">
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
            <table className="w-full text-left border-collapse">
              <thead className="table-head">
                <tr>
                  <th className="table-th">Event</th>
                  <th className="table-th">Actor</th>
                  <th className="table-th">Resource</th>
                  <th className="table-th">Outcome</th>
                  <th className="table-th">Timestamp (UTC)</th>
                  <th className="table-th text-right">Detail</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => {
                  const pill = outcomePill(ev.outcome);
                  return (
                    <tr key={`${ev.id}:${ev.sequence}`} className="table-row">
                      <td className="table-td">
                        <div className="font-medium text-ink">{ev.label}</div>
                        <div className="font-mono text-[11px] text-ink-muted">{ev.event_type}</div>
                      </td>
                      <td className="table-td">
                        <div className="font-mono text-[12px] text-ink-secondary">{ev.actor_id.slice(0, 18)}</div>
                        <div className="text-[11px] text-ink-muted">{ev.actor_role}</div>
                      </td>
                      <td className="table-td">
                        <div className="font-mono text-[12px] text-ink-secondary">{ev.aggregate_id.slice(0, 14)}</div>
                        <div className="text-[11px] text-ink-muted">
                          {ev.environment_name ?? ev.resource_type}
                        </div>
                      </td>
                      <td className="table-td">
                        <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${pill.cls}`}>
                          {pill.label}
                        </span>
                      </td>
                      <td className="table-td font-mono text-[11.5px] text-ink-muted tabular-nums whitespace-nowrap">
                        {ev.occurred_at.replace("T", " ").slice(0, 19)}Z
                      </td>
                      <td className="table-td text-right">
                        {ev.link_to ? (
                          <Link to={ev.link_to} className="text-[12px] font-medium text-accent-ink hover:underline">
                            Inspect
                          </Link>
                        ) : (
                          <span className="text-ink-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {nextCursor !== null && (
              <div className="border-t border-hairline px-4 py-3 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadPage(nextCursor, true)}
                  className="btn-secondary"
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
