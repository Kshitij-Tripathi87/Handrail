import React from "react";
import type { ProposalState } from "@handrail/contracts";

const STATUS_BADGE_MAP: Record<ProposalState, { bg: string; text: string; label: string }> = {
  PROPOSED: { bg: "bg-slate-100", text: "text-slate-700", label: "Proposed" },
  PENDING_REVIEW: { bg: "bg-amber-100", text: "text-amber-900", label: "Pending Review" },
  APPROVED: { bg: "bg-sky-100", text: "text-sky-900", label: "Approved" },
  APPLYING: { bg: "bg-indigo-100", text: "text-indigo-900", label: "Applying" },
  APPLIED: { bg: "bg-emerald-100", text: "text-emerald-900", label: "Applied" },
  STALE: { bg: "bg-orange-100", text: "text-orange-900", label: "Stale" },
  FAILED: { bg: "bg-rose-100", text: "text-rose-900", label: "Failed" },
  REJECTED: { bg: "bg-rose-100", text: "text-rose-900", label: "Rejected" },
  EXPIRED: { bg: "bg-slate-200", text: "text-slate-700", label: "Expired" },
  UNDO_PENDING: { bg: "bg-purple-100", text: "text-purple-900", label: "Undo Pending" },
  UNDONE: { bg: "bg-teal-100", text: "text-teal-900", label: "Undone" },
  UNDO_BLOCKED: { bg: "bg-red-100", text: "text-red-900", label: "Undo Blocked" },
};

export function StatusBadge({
  status,
  mode,
  terminalReason,
}: {
  status: ProposalState;
  mode?: "shadow" | "live";
  terminalReason?: string | null;
}) {
  if (status === "PROPOSED" && mode === "shadow") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-sky-100 text-sky-900">
        SHADOW EVALUATED (No Write)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "no_op") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-slate-200 text-slate-800">
        NO-OP (Unchanged)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "policy_denied") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-rose-100 text-rose-900">
        Policy Denied
      </span>
    );
  }
  const style = STATUS_BADGE_MAP[status] ?? { bg: "bg-slate-100", text: "text-slate-700", label: status };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${style.bg} ${style.text}`}>
      {style.label}
    </span>
  );
}
