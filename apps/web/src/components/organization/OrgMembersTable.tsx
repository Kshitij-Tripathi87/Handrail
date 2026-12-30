import React from "react";
import { Users } from "lucide-react";
import type { OrganizationMemberInfo } from "../../api";
import { HUMAN_ROLE_DEFINITIONS } from "../../lib/roles";

interface OrgMembersTableProps {
  members: OrganizationMemberInfo[];
  isOrgAdmin: boolean;
  busy: boolean;
  editingMemberId: string | null;
  setEditingMemberId: (id: string | null) => void;
  memberDraftRoles: string[];
  setMemberDraftRoles: React.Dispatch<React.SetStateAction<string[]>>;
  memberReason: string;
  setMemberReason: (v: string) => void;
  toggleRole: (list: string[], setter: React.Dispatch<React.SetStateAction<string[]>>, role: string) => void;
  onSaveMemberRoles: (userId: string) => Promise<void>;
  onSelectStatusTarget: (target: { member: OrganizationMemberInfo; nextStatus: "active" | "suspended" }) => void;
}

export function OrgMembersTable({
  members,
  isOrgAdmin,
  busy,
  editingMemberId,
  setEditingMemberId,
  memberDraftRoles,
  setMemberDraftRoles,
  memberReason,
  setMemberReason,
  toggleRole,
  onSaveMemberRoles,
  onSelectStatusTarget,
}: OrgMembersTableProps) {
  return (
    <section className="console-card overflow-hidden">
      <div className="px-5 py-4 border-b border-hairline flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
          <Users className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
          Members &amp; Role Bindings ({members.length})
        </h2>
        <span className="text-[12px] text-ink-muted">
          Last active org_owner is protected
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead className="table-head">
            <tr>
              <th className="table-th">Subject</th>
              <th className="table-th">Membership</th>
              <th className="table-th">Active human roles</th>
              {isOrgAdmin && <th className="table-th text-right">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const isEditing = editingMemberId === m.user_id;
              return (
                <React.Fragment key={m.user_id}>
                  <tr className="table-row">
                    <td className="table-td font-mono text-[12.5px] text-ink">{m.external_subject}</td>
                    <td className="table-td">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                          m.membership_status === "active"
                            ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                            : m.membership_status === "suspended"
                            ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                            : "border-status-danger-border bg-status-danger-bg text-status-danger"
                        }`}
                      >
                        {m.membership_status}
                      </span>
                    </td>
                    <td className="table-td font-mono text-[12px] text-ink-secondary">
                      {m.roles.length > 0 ? m.roles.join(", ") : "none"}
                    </td>
                    {isOrgAdmin && (
                      <td className="table-td text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMemberId(isEditing ? null : m.user_id);
                              setMemberDraftRoles(m.roles.length > 0 ? [...m.roles] : ["auditor"]);
                              setMemberReason("");
                            }}
                            className="btn-secondary h-7 px-2.5 text-[12px]"
                          >
                            {isEditing ? "Cancel" : "Edit roles"}
                          </button>
                          {m.membership_status === "active" ? (
                            <button
                              type="button"
                              onClick={() => onSelectStatusTarget({ member: m, nextStatus: "suspended" })}
                              className="inline-flex h-7 items-center rounded-lg border border-status-warn-border bg-status-warn-bg px-2.5 text-[12px] font-medium text-status-warn hover:opacity-90 transition-opacity whitespace-nowrap"
                            >
                              Suspend
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectStatusTarget({ member: m, nextStatus: "active" })}
                              className="inline-flex h-7 items-center rounded-lg border border-status-ok-border bg-status-ok-bg px-2.5 text-[12px] font-medium text-status-ok hover:opacity-90 transition-opacity whitespace-nowrap"
                            >
                              Reactivate
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                  {isEditing && (
                    <tr className="border-b border-hairline bg-surface-subtle">
                      <td colSpan={4} className="p-4 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {HUMAN_ROLE_DEFINITIONS.map((roleDef) => (
                            <label
                              key={roleDef.key}
                              className={`flex items-start gap-2 rounded-lg border p-2.5 cursor-pointer transition-colors ${
                                memberDraftRoles.includes(roleDef.key)
                                  ? "border-accent-border bg-accent-soft"
                                  : "border-hairline bg-surface hover:bg-surface-hover"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={memberDraftRoles.includes(roleDef.key)}
                                onChange={() => toggleRole(memberDraftRoles, setMemberDraftRoles, roleDef.key)}
                              />
                              <div className="min-w-0">
                                <div className="font-mono text-[12px] font-medium text-ink">{roleDef.key}</div>
                                <div className="text-[11.5px] text-ink-muted">{roleDef.summary}</div>
                              </div>
                            </label>
                          ))}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            value={memberReason}
                            onChange={(e) => setMemberReason(e.target.value)}
                            placeholder="Audit reason for role update"
                            className="field-input flex-1 min-w-[200px] h-8 text-[12.5px]"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onSaveMemberRoles(m.user_id)}
                            className="btn-primary"
                          >
                            Save roles
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
