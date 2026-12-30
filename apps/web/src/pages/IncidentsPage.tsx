import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertOctagon,
  CheckCircle2,
  ClipboardList,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type DeadLetterTaskInfo,
  type EnvironmentInfo,
  type IncidentRecord,
  type IncidentSeverity,
  type IncidentStatus,
  type IncidentTimelineNoteRecord,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { StatusBadge } from "../components/StatusBadge";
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
import { hasAnyRole } from "../lib/rbac";

const SEV_META: Record<IncidentSeverity, { label: string; cls: string }> = {
  sev1_critical: { label: "SEV1 Critical", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" },
  sev2_high: { label: "SEV2 High", cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" },
  sev3_medium: { label: "SEV3 Medium", cls: "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]" },
  sev4_low: { label: "SEV4 Low", cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]" },
};

const STATUS_META: Record<IncidentStatus, { label: string; cls: string }> = {
  open: { label: "Open", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" },
  investigating: { label: "Investigating", cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" },
  mitigated: { label: "Mitigated", cls: "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]" },
  resolved: { label: "Resolved", cls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]" },
};

function formatActorLabel(actor: string, session: SessionInfo | null): string {
  if (session && actor === session.id) return session.subject;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(actor) ? `${actor.slice(0, 8)}…` : actor;
}

type IncidentFilter = "all" | IncidentStatus;

export function IncidentsPage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [searchParams] = useSearchParams();
  const requestedIncidentId = searchParams.get("incident");

  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [summary, setSummary] = useState({
    open_count: 0,
    investigating_count: 0,
    mitigated_count: 0,
    resolved_count: 0,
  });
  const [selectedId, setSelectedId] = useState<string | null>(requestedIncidentId);
  const [selectedNotes, setSelectedNotes] = useState<IncidentTimelineNoteRecord[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);

  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [deadLetters, setDeadLetters] = useState<DeadLetterTaskInfo[]>([]);
  const [filter, setFilter] = useState<IncidentFilter>("all");

  // Declare incident form
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [summaryText, setSummaryText] = useState("");
  const [severity, setSeverity] = useState<IncidentSeverity>("sev2_high");
  const [envId, setEnvId] = useState("ALL");

  // Timeline note & resolution form
  const [noteBody, setNoteBody] = useState("");
  const [resolutionText, setResolutionText] = useState("");

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const envParam = activeEnvironmentId !== "ALL" ? activeEnvironmentId : undefined;

  const loadIncidentDetail = useCallback(async (incidentId: string) => {
    setNotesLoading(true);
    try {
      const det = await consoleApi.getIncident(incidentId);
      setSelectedNotes(Array.isArray(det?.notes) ? det.notes : []);
    } catch {
      setSelectedNotes([]);
    } finally {
      setNotesLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [incRes, envRes, pRes, dlRes] = await Promise.all([
        consoleApi.listIncidents(envParam),
        consoleApi.listEnvironments().catch(() => ({ environments: [] as EnvironmentInfo[] })),
        consoleApi.listProposals(undefined, envParam).catch(() => ({ proposals: [] as ProposalSummary[] })),
        consoleApi.listDeadLetterOutbox().catch(() => ({ tasks: [] as DeadLetterTaskInfo[] })),
      ]);
      const incList = Array.isArray(incRes?.incidents) ? incRes.incidents : [];
      setIncidents(incList);
      if (incRes?.summary) setSummary(incRes.summary);
      setEnvs(Array.isArray(envRes?.environments) ? envRes.environments : []);

      const allProposals = Array.isArray(pRes?.proposals) ? pRes.proposals : [];
      setProposals(
        allProposals.filter(
          (p) =>
            p.reconciliation_required ||
            Boolean(p.operator_intervention_required) ||
            p.status === "UNDO_BLOCKED" ||
            p.status === "FAILED"
        )
      );
      const allDlq = Array.isArray(dlRes?.tasks) ? dlRes.tasks : [];
      setDeadLetters(envParam ? allDlq.filter((t) => t.environment_id === envParam) : allDlq);

      if (requestedIncidentId && incList.some((i) => i.id === requestedIncidentId)) {
        setSelectedId(requestedIncidentId);
      }
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load incidents");
    } finally {
      setLoading(false);
    }
  }, [session, envParam, requestedIncidentId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (selectedId) {
      void loadIncidentDetail(selectedId);
    } else {
      setSelectedNotes([]);
    }
  }, [selectedId, loadIncidentDetail]);

  const handleCreateIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createIncident({
        title: title.trim(),
        summary: summaryText.trim(),
        severity,
        environment_id: envId === "ALL" ? null : envId,
      });
      setTitle("");
      setSummaryText("");
      setShowCreate(false);
      setSelectedId(res.incident.id);
      setMsg(`Declared incident '${res.incident.title}' with auditable timeline.`);
      await load();
      await loadIncidentDetail(res.incident.id);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to declare incident");
    } finally {
      setBusy(false);
    }
  };

  const handleTransitionStatus = async (incident: IncidentRecord, nextStatus: IncidentStatus) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await consoleApi.updateIncident(incident.id, {
        status: nextStatus,
        reason: `Transitioned incident to ${nextStatus} in Incidents console`,
        ...(nextStatus === "resolved" && resolutionText.trim()
          ? { resolution_summary: resolutionText.trim() }
          : {}),
      });
      if (nextStatus === "resolved") setResolutionText("");
      setMsg(`Updated incident '${incident.title}' to ${nextStatus}.`);
      await load();
      await loadIncidentDetail(incident.id);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Incident status update failed");
    } finally {
      setBusy(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !noteBody.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await consoleApi.addIncidentNote(selectedId, noteBody.trim(), "comment");
      setNoteBody("");
      await loadIncidentDetail(selectedId);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to append timeline note");
    } finally {
      setBusy(false);
    }
  };

  const filteredIncidents = useMemo(
    () => (filter === "all" ? incidents : incidents.filter((i) => i.status === filter)),
    [incidents, filter]
  );

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title="Incidents" subtitle="Auditable incident tracking, investigation timelines, and recovery queue." />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const canRespond = hasAnyRole(session, "reviewer", "security_admin", "org_owner");
  const selectedIncident = incidents.find((i) => i.id === selectedId) ?? null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Incidents"
        subtitle="Manage auditable operational incidents, record investigation timelines, and reconcile uncertain execution outcomes without unsafe blind retries."
        actions={
          <>
            {canRespond && (
              <button
                type="button"
                onClick={() => setShowCreate((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af]"
              >
                <Plus className="w-3.5 h-3.5" />
                Declare incident
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Open incidents"
          value={loading ? "—" : summary.open_count}
          sublabel="awaiting triage"
          icon={<ShieldAlert className="w-4 h-4" />}
          iconBg="bg-[#fef3f2] text-[#d92d20]"
          valueTone={summary.open_count > 0 ? "text-[#b42318]" : "text-[#101828]"}
          active={filter === "open"}
          onClick={() => setFilter("open")}
        />
        <StatCell
          label="Investigating"
          value={loading ? "—" : summary.investigating_count}
          sublabel="active response"
          icon={<ClipboardList className="w-4 h-4" />}
          iconBg="bg-[#fffaeb] text-[#dc6803]"
          valueTone={summary.investigating_count > 0 ? "text-[#b54708]" : "text-[#101828]"}
          active={filter === "investigating"}
          onClick={() => setFilter("investigating")}
        />
        <StatCell
          label="Mitigated"
          value={loading ? "—" : summary.mitigated_count}
          sublabel="monitoring recovery"
          icon={<Wrench className="w-4 h-4" />}
          iconBg="bg-[#eff8ff] text-[#175cd3]"
          active={filter === "mitigated"}
          onClick={() => setFilter("mitigated")}
        />
        <StatCell
          label="Resolved"
          value={loading ? "—" : summary.resolved_count}
          sublabel="audit trail closed"
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg="bg-[#ecfdf3] text-[#067647]"
          active={filter === "resolved"}
          onClick={() => setFilter("resolved")}
        />
      </StatStrip>

      {msg && (
        <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
          {msg}
        </div>
      )}
      {err && <ErrorState title="Incident operation failed." message={err} onRetry={() => void load()} />}

      {/* Declare Incident Form */}
      {canRespond && showCreate && (
        <form
          aria-label="Declare operational incident"
          onSubmit={(e) => void handleCreateIncident(e)}
          className="console-card p-4 space-y-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[#101828]">Declare operational incident</h2>
              <p className="text-[12px] text-[#667085] mt-0.5">
                Creates an auditable case with an immutable timeline logged in the tenant hash chain.
              </p>
            </div>
            <button
              type="button"
              aria-label="Close declare incident form"
              onClick={() => setShowCreate(false)}
              className="rounded-md p-1 text-[#667085] hover:bg-[#f2f4f7]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
            <div className="sm:col-span-1">
              <label htmlFor="inc-title" className="block font-medium text-[#344054] mb-1">
                Incident title
              </label>
              <input
                id="inc-title"
                type="text"
                required
                minLength={3}
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Edge gateway offline in pilot-shadow"
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[#101828]"
              />
            </div>
            <div>
              <label htmlFor="inc-severity" className="block font-medium text-[#344054] mb-1">
                Severity
              </label>
              <select
                id="inc-severity"
                value={severity}
                onChange={(e) => setSeverity(e.target.value as IncidentSeverity)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
              >
                <option value="sev1_critical">SEV1 Critical</option>
                <option value="sev2_high">SEV2 High</option>
                <option value="sev3_medium">SEV3 Medium</option>
                <option value="sev4_low">SEV4 Low</option>
              </select>
            </div>
            <div>
              <label htmlFor="inc-env" className="block font-medium text-[#344054] mb-1">
                Environment
              </label>
              <select
                id="inc-env"
                value={envId}
                onChange={(e) => setEnvId(e.target.value)}
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[#101828]"
              >
                <option value="ALL">All environments</option>
                {envs.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="inc-summary" className="block font-medium text-[#344054] mb-1">
                Summary &amp; initial evidence
              </label>
              <textarea
                id="inc-summary"
                required
                rows={2}
                value={summaryText}
                onChange={(e) => setSummaryText(e.target.value)}
                placeholder="Describe affected Edge/proposal, observed impact, and initial verification steps."
                className="w-full rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[#101828]"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-[#1d4ed8] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#1e40af] disabled:opacity-50"
            >
              {busy ? "Declaring…" : "Create incident"}
            </button>
          </div>
        </form>
      )}

      {/* Incidents Ledger + Investigation Timeline Inspector */}
      <div className={`grid grid-cols-1 ${selectedIncident ? "xl:grid-cols-3" : ""} gap-4 items-start`}>
        <div className={selectedIncident ? "xl:col-span-2" : ""}>
          <DataTableCard
            title={`Operational Incidents (${filteredIncidents.length})`}
            subtitle="Click any incident to inspect its auditable timeline, update response status, or append findings."
            toolbar={
              <SegmentedTabs
                ariaLabel="Filter incidents by status"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "All", count: incidents.length },
                  { value: "open", label: "Open", count: summary.open_count },
                  { value: "investigating", label: "Investigating", count: summary.investigating_count },
                  { value: "mitigated", label: "Mitigated", count: summary.mitigated_count },
                  { value: "resolved", label: "Resolved", count: summary.resolved_count },
                ]}
              />
            }
          >
            {loading ? (
              <div role="status" className="p-5 text-[12px] text-[#667085]">
                Loading operational incidents…
              </div>
            ) : filteredIncidents.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title={incidents.length === 0 ? "No operational incidents declared" : "No incidents match this filter"}
                  description={
                    incidents.length === 0
                      ? "Promote a firing alert from Alerts or click Declare incident to begin an auditable investigation."
                      : "Switch back to All to inspect every recorded incident."
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Incident</th>
                      <th className="px-4 py-2.5 font-medium">Scope</th>
                      <th className="px-4 py-2.5 font-medium">Severity</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Updated (UTC)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eaecf0]">
                    {filteredIncidents.map((inc) => {
                      const sev = SEV_META[inc.severity];
                      const st = STATUS_META[inc.status];
                      const isSelected = selectedIncident?.id === inc.id;
                      return (
                        <tr
                          key={inc.id}
                          onClick={() => setSelectedId(isSelected ? null : inc.id)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? "bg-[#eff4ff]/70" : "hover:bg-[#f9fafb]"
                          }`}
                        >
                          <td className="px-4 py-3">
                            <div className="font-medium text-[#101828]">{inc.title}</div>
                            <div className="text-[11.5px] text-[#667085] mt-0.5 line-clamp-2">{inc.summary}</div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[#475467] whitespace-nowrap">
                            {inc.environment_name ?? "all environments"}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${sev.cls}`}>
                              {sev.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${st.cls}`}>
                              {st.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-[#667085] tabular-nums whitespace-nowrap">
                            {inc.updated_at.replace("T", " ").slice(0, 19)}Z
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </DataTableCard>
        </div>

        {/* Investigation Timeline Inspector */}
        {selectedIncident && (
          <aside aria-label="Incident investigation timeline" className="console-card p-4 space-y-3.5 text-[12px]">
            <div className="flex items-start justify-between gap-2 border-b border-[#eaecf0] pb-2.5">
              <div className="min-w-0">
                <div className="font-semibold text-[13.5px] text-[#101828]">{selectedIncident.title}</div>
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  <span
                    className={`inline-flex rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${
                      SEV_META[selectedIncident.severity].cls
                    }`}
                  >
                    {SEV_META[selectedIncident.severity].label}
                  </span>
                  <span
                    className={`inline-flex rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${
                      STATUS_META[selectedIncident.status].cls
                    }`}
                  >
                    {STATUS_META[selectedIncident.status].label}
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close incident timeline"
                onClick={() => setSelectedId(null)}
                className="rounded-md p-1 text-[#667085] hover:bg-[#f2f4f7]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[#475467] leading-relaxed">{selectedIncident.summary}</p>

            {selectedIncident.linked_proposal_id && (
              <div className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-[#475467]">Linked proposal</span>
                <Link
                  to={`/actions?proposal=${encodeURIComponent(selectedIncident.linked_proposal_id)}`}
                  className="font-mono text-[#1d4ed8] hover:underline"
                >
                  {selectedIncident.linked_proposal_id.slice(0, 14)}
                </Link>
              </div>
            )}

            {canRespond && selectedIncident.status !== "resolved" && (
              <div className="space-y-2 border-t border-[#eaecf0] pt-3">
                <div className="font-medium text-[#101828]">Response transitions</div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedIncident.status === "open" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTransitionStatus(selectedIncident, "investigating")}
                      className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-2.5 py-1 text-[11px] font-medium text-[#b54708] hover:bg-[#fef0c7] disabled:opacity-50"
                    >
                      Start investigation
                    </button>
                  )}
                  {(selectedIncident.status === "open" || selectedIncident.status === "investigating") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTransitionStatus(selectedIncident, "mitigated")}
                      className="rounded-md border border-[#b2ddff] bg-[#eff8ff] px-2.5 py-1 text-[11px] font-medium text-[#175cd3] hover:bg-[#d1e9ff] disabled:opacity-50"
                    >
                      Mark mitigated
                    </button>
                  )}
                </div>

                <div className="space-y-1.5 pt-1">
                  <input
                    type="text"
                    aria-label="Resolution summary"
                    value={resolutionText}
                    onChange={(e) => setResolutionText(e.target.value)}
                    placeholder="Optional resolution summary…"
                    className="w-full rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#101828]"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleTransitionStatus(selectedIncident, "resolved")}
                    className="rounded-lg bg-[#067647] px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#054f31] disabled:opacity-50"
                  >
                    Resolve incident
                  </button>
                </div>
              </div>
            )}

            {/* Auditable Investigation Timeline */}
            <div className="border-t border-[#eaecf0] pt-3 space-y-2.5">
              <div className="font-medium text-[#101828]">Auditable timeline ({selectedNotes.length})</div>
              {notesLoading ? (
                <p className="text-[#667085]">Loading timeline…</p>
              ) : (
                <ol className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {selectedNotes.map((n) => (
                    <li key={n.id} className="rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-mono font-medium text-[#101828] truncate">
                          {formatActorLabel(n.actor_id, session)}
                        </span>
                        <span className="font-mono text-[#667085] tabular-nums whitespace-nowrap shrink-0">
                          {n.created_at.replace("T", " ").slice(0, 19)}Z
                        </span>
                      </div>
                      <p className="text-[#344054] leading-relaxed">{n.body}</p>
                    </li>
                  ))}
                </ol>
              )}

              {canRespond && (
                <form onSubmit={(e) => void handleAddNote(e)} className="flex gap-1.5 pt-1">
                  <input
                    type="text"
                    aria-label="Investigation note"
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    placeholder="Add investigation finding…"
                    className="flex-1 rounded-lg border border-[#d0d5dd] bg-white px-2.5 py-1.5 text-[12px] text-[#101828]"
                  />
                  <button
                    type="submit"
                    disabled={busy || !noteBody.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#101828] px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#1d2939] disabled:opacity-50"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    Add
                  </button>
                </form>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Live Reconciliation & Recovery Queue */}
      <DataTableCard
        title={`Proposals requiring reconciliation or recovery (${proposals.length})`}
        subtitle="Uncertain outcomes are never blindly retried; inspect the target receipt before resolving."
      >
        {loading ? (
          <div role="status" className="p-5 text-[12px] text-[#667085]">
            Checking proposals for reconciliation and failure states…
          </div>
        ) : proposals.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title="No proposals require reconciliation or recovery"
              description="Any operation with a lost target acknowledgement, exhausted reconciliation attempts, failed execution, or blocked undo will appear here."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Proposal</th>
                  <th className="px-4 py-2.5 font-medium">State</th>
                  <th className="px-4 py-2.5 font-medium">Condition</th>
                  <th className="px-4 py-2.5 font-medium">Updated (UTC)</th>
                  <th className="px-4 py-2.5 text-right font-medium">Investigate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecf0]">
                {proposals.map((p) => (
                  <tr key={p.id} className="hover:bg-[#f9fafb]">
                    <td className="px-4 py-2.5">
                      <div className="font-mono font-medium text-[#101828]">{p.action_name}</div>
                      <div className="font-mono text-[11px] text-[#667085]">{p.id}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    </td>
                    <td className="px-4 py-2.5">
                      {p.operator_intervention_required ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[#b42318]">
                          <AlertOctagon className="w-3.5 h-3.5" />
                          Operator intervention required
                        </span>
                      ) : p.reconciliation_required ? (
                        <span className="font-medium text-[#b54708]">Reconciliation required</span>
                      ) : p.status === "UNDO_BLOCKED" ? (
                        <span className="font-medium text-[#b42318]">Undo blocked (target drift)</span>
                      ) : (
                        <span className="text-[#475467]">Execution failed</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-[#667085] tabular-nums">
                      {p.updated_at.replace("T", " ").slice(0, 19)}Z
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link
                        to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                        className="font-medium text-[#1d4ed8] hover:underline"
                      >
                        Inspect &amp; reconcile
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DataTableCard>

      {deadLetters.length > 0 && (
        <DataTableCard
          title={`Dead-letter outbox tasks (${deadLetters.length})`}
          subtitle="Tasks that exhausted delivery retries; manage replays in Systems & Environments."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Task</th>
                  <th className="px-4 py-2.5 font-medium">Proposal</th>
                  <th className="px-4 py-2.5 font-medium">Attempts</th>
                  <th className="px-4 py-2.5 font-medium">Reason</th>
                  <th className="px-4 py-2.5 text-right font-medium">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecf0]">
                {deadLetters.map((dl) => (
                  <tr key={dl.id} className="hover:bg-[#f9fafb]">
                    <td className="px-4 py-2.5 font-mono text-[#101828]">{dl.task_type}</td>
                    <td className="px-4 py-2.5 font-mono text-[#475467]">{dl.proposal_id.slice(0, 14)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{dl.attempts}</td>
                    <td className="px-4 py-2.5 text-[#475467]">
                      {dl.dead_letter_reason ?? dl.last_error_code ?? "Retry budget exhausted"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link
                        to={`/systems?environment=${encodeURIComponent(dl.environment_id)}`}
                        className="font-medium text-[#1d4ed8] hover:underline"
                      >
                        Open Systems
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataTableCard>
      )}
    </div>
  );
}
