import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Bell, Info, RefreshCw, ShieldAlert } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type ConsoleAttentionItem,
  type ConsoleAttentionResponse,
  type SessionInfo,
} from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  DataTableCard,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedTabs,
  StatCell,
  StatStrip,
} from "../components/ui/ConsolePrimitives";

export function AlertsPage({
  session,
  activeEnvironmentId,
}: {
  session: SessionInfo | null;
  activeEnvironmentId: string;
}) {
  const [data, setData] = useState<ConsoleAttentionResponse | null>(null);
  const [severityFilter, setSeverityFilter] = useState<"all" | "critical" | "warning">("all");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setErr(null);
    try {
      const res = await consoleApi.getConsoleAttention(
        activeEnvironmentId === "ALL" ? undefined : activeEnvironmentId
      );
      setData(res);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Operational signals unavailable");
    } finally {
      setLoading(false);
    }
  }, [session, activeEnvironmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Alerts" subtitle="Deterministic operational control signals." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const items: ConsoleAttentionItem[] = (data?.items ?? []).filter((item) =>
    severityFilter === "all" ? true : item.severity === severityFilter
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Alerts"
        subtitle="Live deterministic operational attention signals derived from Control Plane proposals, Edge heartbeats, dead-letter tasks, and evidence checks."
        actions={
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        }
      />

      <div
        role="note"
        className="rounded-xl border border-[#b2ddff] bg-[#eff8ff] px-4 py-3 text-[12.5px] text-[#175cd3] flex items-start gap-2.5"
      >
        <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <strong>Live control signals (Slice 6 alert rule engine upcoming):</strong> This view surfaces only real,
          persisted Control Plane signals. Versioned custom alert rules, silences, and provider-acknowledged
          PagerDuty/Slack delivery routing will ship once their durable persistence contracts land in Slice 6.
        </div>
      </div>

      {err && <ErrorState title="Could not load live operational signals." message={err} onRetry={() => void load()} />}

      <StatStrip columns={4}>
        <StatCell
          label="Active signals"
          value={loading && !data ? "…" : (data?.total_count ?? "—")}
          sublabel="evaluated live"
          icon={<Bell className="w-4 h-4" />}
        />
        <StatCell
          label="Critical"
          value={loading && !data ? "…" : (data?.critical_count ?? "—")}
          sublabel="reconciliation / chain / kill switch"
          icon={<ShieldAlert className="w-4 h-4" />}
          iconBg="bg-[#fef3f2] text-[#d92d20]"
          valueTone={(data?.critical_count ?? 0) > 0 ? "text-[#b42318]" : "text-[#101828]"}
        />
        <StatCell
          label="Warning"
          value={loading && !data ? "…" : (data?.warning_count ?? "—")}
          sublabel="Edge drift / expiry / DLQ"
          icon={<AlertTriangle className="w-4 h-4" />}
          iconBg="bg-[#fffaeb] text-[#dc6803]"
          valueTone={(data?.warning_count ?? 0) > 0 ? "text-[#b54708]" : "text-[#101828]"}
        />
        <StatCell
          label="Awaiting approval"
          value={loading && !data ? "…" : (data?.pending_approvals_count ?? "—")}
          sublabel="human review queue"
          to="/approvals"
        />
      </StatStrip>

      <DataTableCard
        title="Active operational signals"
        subtitle="Sorted by severity, then most recent occurrence"
        toolbar={
          <SegmentedTabs
            ariaLabel="Filter signals by severity"
            value={severityFilter}
            onChange={setSeverityFilter}
            options={[
              { value: "all", label: "All", count: data?.total_count ?? 0 },
              { value: "critical", label: "Critical", count: data?.critical_count ?? 0 },
              { value: "warning", label: "Warning", count: data?.warning_count ?? 0 },
            ]}
          />
        }
      >
        {loading && !data ? (
          <div role="status" className="p-6 text-[13px] text-[#667085]">
            Evaluating live operational signals…
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No active signals"
              description="No reconciliation tasks, stale Edge heartbeats, broken audit chains, or dead-letter items are active in this scope."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[12px] font-medium text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5">Signal</th>
                  <th className="px-4 py-2.5">Resource</th>
                  <th className="px-4 py-2.5">Severity</th>
                  <th className="px-4 py-2.5">Observed (UTC)</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f2f4f7]">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-[#f9fafb]">
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#101828]">{item.title}</div>
                      <div className="text-[12px] text-[#667085] mt-0.5">{item.detail}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-[12px] text-[#344054]">{item.resource_id.slice(0, 14)}</div>
                      <div className="text-[11px] text-[#667085]">{item.environment_name ?? item.resource_type}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                          item.severity === "critical"
                            ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                            : "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                        }`}
                      >
                        {item.severity === "critical" ? "Critical" : "Warning"}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11.5px] text-[#667085] tabular-nums whitespace-nowrap">
                      {item.occurred_at.replace("T", " ").slice(0, 19)}Z
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link to={item.link_to} className="text-[12px] font-medium text-[#1d4ed8] hover:underline">
                        Open record
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DataTableCard>
    </div>
  );
}
