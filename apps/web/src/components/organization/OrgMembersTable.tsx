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
    <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <Users className="w-4 h-4 text-[#0b5cad]" />
          Members &amp; Role Bindings ({members.length})
        </h2>
        <span className="text-xs text-slate-500">
          Human allowlist only; suspended members are excluded from active seats and last org_owner is protected
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500">
              <th className="py-2 pr-3">Subject</th>
              <th className="py-2 pr-3">Membership</th>
              <th className="py-2 pr-3">Active human roles</th>
              {isOrgAdmin && <th className="py-2 pr-3">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const isEditing = editingMemberId === m.user_id;
              return (
                <React.Fragment key={m.user_id}>
                  <tr className="border-b border-slate-100">
                    <td className="py-2 pr-3 font-mono">{m.external_subject}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${
                          m.membership_status === "active"
                            ? "bg-emerald-100 text-emerald-900"
                            : m.membership_status === "suspended"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-rose-100 text-rose-900"
                        }`}
                      >
                        {m.membership_status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono">{m.roles.length > 0 ? m.roles.join(", ") : "none"}</td>
                    {isOrgAdmin && (
                      <td className="py-2 pr-3 align-middle">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMemberId(isEditing ? null : m.user_id);
                              setMemberDraftRoles(m.roles.length > 0 ? [...m.roles] : ["auditor"]);
                              setMemberReason("");
                            }}
                            className="rounded border border-slate-300 px-2 py-0.5 text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            {isEditing ? "Cancel" : "Edit roles"}
                          </button>
                          {m.membership_status === "active" ? (
                            <button
                              type="button"
                              onClick={() => onSelectStatusTarget({ member: m, nextStatus: "suspended" })}
                              className="rounded border border-amber-300 px-2 py-0.5 text-amber-800 hover:bg-amber-50 whitespace-nowrap"
                            >
                              Suspend
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectStatusTarget({ member: m, nextStatus: "active" })}
                              className="rounded border border-emerald-300 px-2 py-0.5 text-emerald-800 hover:bg-emerald-50 whitespace-nowrap"
                            >
                              Reactivate
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                  {isEditing && (
                    <tr className="border-b border-slate-200 bg-slate-50">
                      <td colSpan={4} className="p-3 space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {HUMAN_ROLE_DEFINITIONS.map((roleDef) => (
                            <label
                              key={roleDef.key}
                              className="flex items-start gap-2 rounded border border-slate-200 bg-white p-2 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={memberDraftRoles.includes(roleDef.key)}
                                onChange={() => toggleRole(memberDraftRoles, setMemberDraftRoles, roleDef.key)}
                              />
                              <div className="min-w-0">
                                <div className="font-mono font-semibold text-slate-900">{roleDef.key}</div>
                                <div className="text-[11px] text-slate-600">{roleDef.summary}</div>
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
                            className="flex-1 min-w-[200px] rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onSaveMemberRoles(m.user_id)}
                            className="rounded bg-[#0b5cad] px-3 py-1 font-medium text-white hover:bg-sky-800 disabled:opacity-50"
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
