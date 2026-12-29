import React from "react";
import type { ProposalState } from "@handrail/contracts";

const STATUS_BADGE_MAP: Record<ProposalState, { cls: string; label: string }> = {
  PROPOSED: { cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#344054]", label: "Proposed" },
  PENDING_REVIEW: { cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]", label: "Pending Review" },
  APPROVED: { cls: "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]", label: "Approved" },
  APPLYING: { cls: "border-[#c7d7fe] bg-[#eef4ff] text-[#1d4ed8]", label: "Applying" },
  APPLIED: { cls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]", label: "Applied" },
  STALE: { cls: "border-[#f9dbaf] bg-[#fef6ee] text-[#b93815]", label: "Stale" },
  FAILED: { cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]", label: "Failed" },
  REJECTED: { cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]", label: "Rejected" },
  EXPIRED: { cls: "border-[#e4e7ec] bg-[#f2f4f7] text-[#475467]", label: "Expired" },
  UNDO_PENDING: { cls: "border-[#d9d6fe] bg-[#f4f3ff] text-[#5925dc]", label: "Undo Pending" },
  UNDONE: { cls: "border-[#99f6e0] bg-[#f0fdf9] text-[#107569]", label: "Undone" },
  UNDO_BLOCKED: { cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]", label: "Undo Blocked" },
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
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#b2ddff] text-[11.5px] font-medium bg-[#eff8ff] text-[#175cd3]">
        SHADOW EVALUATED (No Write)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "no_op") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#e4e7ec] text-[11.5px] font-medium bg-[#f2f4f7] text-[#344054]">
        NO-OP (Unchanged)
      </span>
    );
  }
  if (status === "REJECTED" && terminalReason === "policy_denied") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#fecdca] text-[11.5px] font-medium bg-[#fef3f2] text-[#b42318]">
        Policy Denied
      </span>
    );
  }
  const style = STATUS_BADGE_MAP[status] ?? {
    cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#344054]",
    label: status,
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11.5px] font-medium ${style.cls}`}>
      {style.label}
    </span>
  );
}
