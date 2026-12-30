import React from "react";
import type { ProposalState } from "@handrail/contracts";

interface BadgeSpec {
  cls: string;
  dot: string;
  label: string;
}

const STATUS_BADGE_MAP: Record<ProposalState, BadgeSpec> = {
  PROPOSED: {
    cls: "border-hairline bg-surface-subtle text-ink-secondary",
    dot: "bg-ink-muted",
    label: "Proposed",
  },
  PENDING_REVIEW: {
    cls: "border-status-warn-border bg-status-warn-bg text-status-warn",
    dot: "bg-status-warn",
    label: "Pending review",
  },
  APPROVED: {
    cls: "border-status-info-border bg-status-info-bg text-status-info",
    dot: "bg-status-info",
    label: "Approved",
  },
  APPLYING: {
    cls: "border-status-info-border bg-status-info-bg text-status-info",
    dot: "bg-status-info",
    label: "Applying",
  },
  APPLIED: {
    cls: "border-status-ok-border bg-status-ok-bg text-status-ok",
    dot: "bg-status-ok",
    label: "Applied",
  },
  STALE: {
    cls: "border-status-warn-border bg-status-warn-bg text-status-warn",
    dot: "bg-status-warn",
    label: "Stale",
  },
  FAILED: {
    cls: "border-status-danger-border bg-status-danger-bg text-status-danger",
    dot: "bg-status-danger",
    label: "Failed",
  },
  REJECTED: {
    cls: "border-status-danger-border bg-status-danger-bg text-status-danger",
    dot: "bg-status-danger",
    label: "Rejected",
  },
  EXPIRED: {
    cls: "border-hairline bg-surface-subtle text-ink-muted",
    dot: "bg-ink-muted",
    label: "Expired",
  },
  UNDO_PENDING: {
    cls: "border-status-info-border bg-status-info-bg text-status-info",
    dot: "bg-status-info",
    label: "Undo pending",
  },
  UNDONE: {
    cls: "border-status-ok-border bg-status-ok-bg text-status-ok",
    dot: "bg-status-ok",
    label: "Undone",
  },
  UNDO_BLOCKED: {
    cls: "border-status-danger-border bg-status-danger-bg text-status-danger",
    dot: "bg-status-danger",
    label: "Undo blocked",
  },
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
      <span className="inline-flex items-center gap-1.5 rounded-full border border-status-info-border bg-status-info-bg px-2.5 py-0.5 text-[11.5px] font-medium text-status-info whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-status-info shrink-0" aria-hidden="true" />
        <span>SHADOW EVALUATED (No Write)</span>
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "no_op") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface-subtle px-2.5 py-0.5 text-[11.5px] font-medium text-ink-secondary whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-ink-muted shrink-0" aria-hidden="true" />
        <span>NO-OP (Unchanged)</span>
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "policy_denied") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-status-danger-border bg-status-danger-bg px-2.5 py-0.5 text-[11.5px] font-medium text-status-danger whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-status-danger shrink-0" aria-hidden="true" />
        <span>Policy denied</span>
      </span>
    );
  }
  const style = STATUS_BADGE_MAP[status] ?? {
    cls: "border-hairline bg-surface-subtle text-ink-secondary",
    dot: "bg-ink-muted",
    label: status,
  };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap ${style.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${style.dot}`} aria-hidden="true" />
      <span>{style.label}</span>
    </span>
  );
}
