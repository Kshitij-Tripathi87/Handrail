import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Info,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { ConsoleEvidenceFiveTruths } from "@handrail/contracts";

type Tone = "verified" | "neutral" | "pending" | "warning" | "error";

interface TruthRowModel {
  id: string;
  title: string;
  stateCode: string;
  label: string;
  tone: Tone;
  proves: string;
  doesNotProve: string;
  updatedAt: string | null;
  referenceId: string | null;
  warning: string | null;
  details: Array<{ key: string; value: string }>;
}

function toneForExecution(state: ConsoleEvidenceFiveTruths["execution_outcome"]["state"]): Tone {
  switch (state) {
    case "EXECUTED_RECEIPT_RECORDED":
    case "COMPENSATED":
      return "neutral"; // Receipt alone is never a "verified" green checkmark without readback
    case "NOT_ATTEMPTED":
      return "neutral";
    case "DISPATCHED":
      return "pending";
    case "EXECUTION_UNCERTAIN":
    case "COMPENSATION_BLOCKED":
      return "warning";
    case "EXECUTION_FAILED":
      return "error";
  }
}

function toneForReadback(state: ConsoleEvidenceFiveTruths["target_readback"]["state"]): Tone {
  switch (state) {
    case "VERIFIED":
      return "verified";
    case "NOT_REQUIRED":
      return "neutral";
    case "PENDING":
    case "NOT_RUN":
      return "pending";
    case "UNAVAILABLE":
      return "warning";
    case "MISMATCH":
      return "error";
  }
}

function toneForChain(state: ConsoleEvidenceFiveTruths["event_chain"]["state"]): Tone {
  switch (state) {
    case "V2_VALID":
      return "verified";
    case "V1_TO_V2_VALID":
    case "V1_VALID_LEGACY":
      return "warning";
    case "NOT_AVAILABLE":
    case "INCOMPLETE":
      return "pending";
    case "INVALID":
      return "error";
  }
}

function toneForCheckpoint(
  cp: ConsoleEvidenceFiveTruths["external_checkpoint"]
): Tone {
  switch (cp.state) {
    case "ANCHORED":
      return cp.unanchored_tail_events > 0 ? "warning" : "verified";
    case "ARCHIVED":
    case "SIGNED":
    case "ANCHOR_PENDING":
      return "pending";
    case "NOT_SUBMITTED":
      return "warning";
    case "SIGN_FAILED":
    case "ARCHIVE_FAILED":
    case "INVALID":
      return "error";
  }
}

function toneForWitness(w: ConsoleEvidenceFiveTruths["witness_freshness"]): Tone {
  switch (w.state) {
    case "CONSISTENT_CURRENT":
      return w.trust_domain === "independent_external" ? "verified" : "warning";
    case "CONSISTENT_BUT_OLDER":
    case "TRUST_DOMAIN_UNVERIFIED":
      return "warning";
    case "WITNESS_PENDING":
    case "WITNESS_UNAVAILABLE":
      return "pending";
    case "ROLLBACK_DETECTED":
    case "FORK_DETECTED":
      return "error";
  }
}

function toneClasses(tone: Tone): {
  card: string;
  badge: string;
  icon: React.ReactNode;
} {
  switch (tone) {
    case "verified":
      return {
        card: "border-emerald-200 bg-emerald-50/40",
        badge: "bg-emerald-100 text-emerald-950 border-emerald-200",
        icon: <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />,
      };
    case "pending":
      return {
        card: "border-sky-200 bg-sky-50/40",
        badge: "bg-sky-100 text-sky-950 border-sky-200",
        icon: <Clock className="w-4 h-4 text-sky-700 shrink-0" aria-hidden="true" />,
      };
    case "warning":
      return {
        card: "border-amber-300 bg-amber-50/50",
        badge: "bg-amber-100 text-amber-950 border-amber-300",
        icon: <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0" aria-hidden="true" />,
      };
    case "error":
      return {
        card: "border-rose-300 bg-rose-50/70",
        badge: "bg-rose-100 text-rose-950 border-rose-300",
        icon: <XCircle className="w-4 h-4 text-rose-700 shrink-0" aria-hidden="true" />,
      };
    default:
      return {
        card: "border-slate-200 bg-slate-50/60",
        badge: "bg-slate-100 text-slate-800 border-slate-300",
        icon: <Info className="w-4 h-4 text-slate-600 shrink-0" aria-hidden="true" />,
      };
  }
}

function buildTruthRows(truths: ConsoleEvidenceFiveTruths): TruthRowModel[] {
  const { execution_outcome, target_readback, event_chain, external_checkpoint, witness_freshness } = truths;
  return [
    {
      id: "execution-outcome",
      title: "1. Execution outcome",
      stateCode: execution_outcome.state,
      label: execution_outcome.label,
      tone: toneForExecution(execution_outcome.state),
      proves: execution_outcome.proves,
      doesNotProve: execution_outcome.does_not_prove,
      updatedAt: execution_outcome.updated_at,
      referenceId: execution_outcome.reference_id,
      warning: execution_outcome.warning,
      details: [
        { key: "State code", value: execution_outcome.state },
        { key: "Receipt / Ref ID", value: execution_outcome.reference_id ?? "none" },
        { key: "Effect digest", value: execution_outcome.effect_digest ?? "none" },
        {
          key: "Affected rows",
          value:
            execution_outcome.affected_row_count !== null ? String(execution_outcome.affected_row_count) : "none",
        },
        { key: "Last updated", value: execution_outcome.updated_at ?? "none" },
      ],
    },
    {
      id: "target-readback",
      title: "2. Independent target readback",
      stateCode: target_readback.state,
      label: target_readback.label,
      tone: toneForReadback(target_readback.state),
      proves: target_readback.proves,
      doesNotProve: target_readback.does_not_prove,
      updatedAt: target_readback.updated_at,
      referenceId: target_readback.reference_id,
      warning: target_readback.warning,
      details: [
        { key: "State code", value: target_readback.state },
        { key: "Attempt Ref ID", value: target_readback.reference_id ?? "none" },
        { key: "Verification status", value: target_readback.verification_status ?? "not run" },
        { key: "Last updated", value: target_readback.updated_at ?? "none" },
      ],
    },
    {
      id: "event-chain",
      title: "3. Event-chain integrity",
      stateCode: event_chain.state,
      label: event_chain.label,
      tone: toneForChain(event_chain.state),
      proves: event_chain.proves,
      doesNotProve: event_chain.does_not_prove,
      updatedAt: event_chain.updated_at,
      referenceId: event_chain.reference_id,
      warning: event_chain.warning,
      details: [
        { key: "State code", value: event_chain.state },
        { key: "Events", value: `${event_chain.event_count} total (v2: ${event_chain.v2_events}, legacy v1: ${event_chain.legacy_v1_events})` },
        { key: "Broken at sequence", value: event_chain.broken_at_sequence !== null ? `#${event_chain.broken_at_sequence}` : "none" },
        { key: "Last event", value: event_chain.reference_id ?? "none" },
        { key: "Last updated", value: event_chain.updated_at ?? "none" },
      ],
    },
    {
      id: "external-checkpoint",
      title: "4. External checkpoint anchor",
      stateCode: external_checkpoint.state,
      label: external_checkpoint.label,
      tone: toneForCheckpoint(external_checkpoint),
      proves: external_checkpoint.proves,
      doesNotProve: external_checkpoint.does_not_prove,
      updatedAt: external_checkpoint.updated_at,
      referenceId: external_checkpoint.reference_id,
      warning: external_checkpoint.warning,
      details: [
        { key: "State code", value: external_checkpoint.state },
        { key: "Checkpoint ID", value: external_checkpoint.reference_id ?? "none" },
        { key: "Anchored through", value: external_checkpoint.anchored_through_sequence > 0 ? `seq #${external_checkpoint.anchored_through_sequence}` : "none" },
        { key: "Unanchored tail", value: `${external_checkpoint.unanchored_tail_events} event(s)` },
        { key: "Archive VersionId", value: external_checkpoint.archive_version_id ?? "none" },
        { key: "Retain until (COMPLIANCE)", value: external_checkpoint.retain_until_date ?? "none" },
      ],
    },
    {
      id: "witness-freshness",
      title: "5. Witness freshness & consistency",
      stateCode: witness_freshness.state,
      label: witness_freshness.label,
      tone: toneForWitness(witness_freshness),
      proves: witness_freshness.proves,
      doesNotProve: witness_freshness.does_not_prove,
      updatedAt: witness_freshness.updated_at,
      referenceId: witness_freshness.reference_id,
      warning: witness_freshness.warning,
      details: [
        { key: "State code", value: witness_freshness.state },
        { key: "Witness ID", value: witness_freshness.reference_id ?? "none" },
        { key: "Trust domain", value: witness_freshness.trust_domain ?? "none" },
        { key: "Witnessed tree size", value: witness_freshness.witnessed_tree_size !== null ? String(witness_freshness.witnessed_tree_size) : "none" },
        { key: "Latest observed tree size", value: witness_freshness.latest_known_tree_size !== null ? String(witness_freshness.latest_known_tree_size) : "unknown" },
        { key: "Witnessed at", value: witness_freshness.updated_at ?? "none" },
      ],
    },
  ];
}

export interface EvidenceAssurancePanelProps {
  truths: ConsoleEvidenceFiveTruths | null;
  loading?: boolean;
  error?: string | null;
  forensicWarning?: string | null;
  onRefresh?: () => void;
}

/**
 * Five-truths operator evidence assurance panel (ADR-015, D4.1).
 * Consumes authoritative server-computed `ConsoleEvidenceFiveTruths` directly
 * without collapsing independent trust dimensions into a single green badge.
 */
export function EvidenceAssurancePanel({
  truths,
  loading = false,
  error = null,
  forensicWarning = null,
  onRefresh,
}: EvidenceAssurancePanelProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggle = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section
      aria-label="Evidence assurance dimensions"
      className="rounded-md border border-slate-200 bg-white p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
            {truths?.event_chain.state === "INVALID" ||
            truths?.witness_freshness.state === "FORK_DETECTED" ||
            truths?.witness_freshness.state === "ROLLBACK_DETECTED" ? (
              <ShieldAlert className="w-4 h-4 text-rose-700 shrink-0" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-[#0b5cad] shrink-0" aria-hidden="true" />
            )}
            Evidence Assurance — Five Separate Truths
          </h3>
          <p className="text-[11px] text-slate-600 mt-0.5">
            Each dimension below is verified independently by the server. A target receipt does not prove readback, and
            an internal hash chain does not prove external checkpointing or witness freshness.
          </p>
        </div>
        {onRefresh && (
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            {loading ? "Refreshing..." : "Refresh evidence status"}
          </button>
        )}
      </div>

      <div aria-live="polite" className="space-y-2">
        {forensicWarning && (
          <div role="alert" className="rounded border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-950 font-medium">
            {forensicWarning}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            Evidence assurance status unavailable: {error}
          </div>
        )}
        {loading && !truths && (
          <p role="status" className="text-xs text-slate-500">
            Loading authoritative five-truths evidence status from server...
          </p>
        )}
      </div>

      {!loading && !truths && !error && (
        <div role="status" className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          Authoritative server evidence assurance summary was not returned for this proposal. Do not assume readback,
          checkpointing, or witness verification succeeded.
        </div>
      )}

      {truths && (
        <div className="space-y-2">
          {buildTruthRows(truths).map((row) => {
            const visual = toneClasses(row.tone);
            const isOpen = Boolean(expanded[row.id]);
            const panelId = `evidence-truth-detail-${row.id}`;
            return (
              <article
                key={row.id}
                data-truth-id={row.id}
                data-truth-state={row.stateCode}
                className={`rounded-md border p-3 text-xs space-y-1.5 ${visual.card}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {visual.icon}
                    <span className="font-semibold text-slate-900">{row.title}</span>
                    <span
                      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium break-words ${visual.badge}`}
                    >
                      {row.label}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(row.id)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:text-slate-950 focus:outline-none focus:ring-2 focus:ring-[#0b5cad] rounded px-1.5 py-0.5"
                  >
                    <span>{isOpen ? "Hide details" : "Details"}</span>
                    {isOpen ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-slate-700">
                  <p className="break-words">
                    <strong className="text-slate-900">Proves:</strong> {row.proves}
                  </p>
                  <p className="break-words">
                    <strong className="text-slate-900">Does not prove:</strong> {row.doesNotProve}
                  </p>
                </div>

                {row.warning && (
                  <p className="rounded bg-amber-100/80 border border-amber-300 px-2.5 py-1 text-[11px] text-amber-950 break-words">
                    <strong>Warning:</strong> {row.warning}
                  </p>
                )}

                {isOpen && (
                  <dl
                    id={panelId}
                    className="mt-2 pt-2 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-[11px]"
                  >
                    {row.details.map((d) => (
                      <div key={d.key} className="min-w-0">
                        <dt className="text-slate-500">{d.key}</dt>
                        <dd className="font-mono text-slate-900 break-all">{d.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
