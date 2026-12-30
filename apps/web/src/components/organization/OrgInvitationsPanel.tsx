import React from "react";
import { MailPlus } from "lucide-react";
import type { NotificationDeliveryInfo, OrganizationInvitationInfo } from "../../api";
import { HUMAN_ROLE_DEFINITIONS } from "../../lib/roles";

const HUMAN_ROLE_OPTIONS = ["auditor", "developer", "reviewer", "policy_admin", "security_admin", "org_owner"] as const;

function inviteStatusBadge(status: OrganizationInvitationInfo["status"]): string {
  switch (status) {
    case "accepted":
      return "bg-emerald-100 text-emerald-900";
    case "pending":
      return "bg-sky-100 text-sky-900";
    case "revoked":
      return "bg-rose-100 text-rose-900";
    default:
      return "bg-slate-200 text-slate-700";
  }
}

interface OrgInvitationsPanelProps {
  isOrgAdmin: boolean;
  busy: boolean;
  inviteEmail: string;
  setInviteEmail: (v: string) => void;
  inviteRoles: string[];
  setInviteRoles: React.Dispatch<React.SetStateAction<string[]>>;
  lastIssuedToken: string | null;
  invitations: OrganizationInvitationInfo[];
  notifications: NotificationDeliveryInfo[];
  acceptToken: string;
  setAcceptToken: (v: string) => void;
  toggleRole: (list: string[], setter: React.Dispatch<React.SetStateAction<string[]>>, role: string) => void;
  onCreateInvite: (e: React.FormEvent) => Promise<void>;
  onRevokeInvite: (inviteId: string) => Promise<void>;
  onAcceptInvite: (e: React.FormEvent) => Promise<void>;
}

export function OrgInvitationsPanel({
  isOrgAdmin,
  busy,
  inviteEmail,
  setInviteEmail,
  inviteRoles,
  setInviteRoles,
  lastIssuedToken,
  invitations,
  notifications,
  acceptToken,
  setAcceptToken,
  toggleRole,
  onCreateInvite,
  onRevokeInvite,
  onAcceptInvite,
}: OrgInvitationsPanelProps) {
  return (
    <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <MailPlus className="w-4 h-4 text-[#0b5cad]" />
          Organization Invitations &amp; Delivery Queue
        </h2>
        <span className="text-xs text-slate-500">
          Pending invitations do not count toward active human seats until accepted.
        </span>
      </div>

      {isOrgAdmin && (
        <form onSubmit={(e) => void onCreateInvite(e)} className="space-y-3 border-b border-slate-200 pb-4">
          <div className="text-xs font-medium text-slate-700">
            Invite a teammate (one-time token · fresh MFA required)
          </div>
          <div className="max-w-lg">
            <label htmlFor="invite-email" className="sr-only">
              Invitee email address
            </label>
            <input
              id="invite-email"
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="colleague@company.example"
              className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
            {HUMAN_ROLE_DEFINITIONS.filter((r) => HUMAN_ROLE_OPTIONS.includes(r.key)).map((roleDef) => (
              <label
                key={roleDef.key}
                className={`flex items-start gap-2 rounded border p-2.5 cursor-pointer ${
                  inviteRoles.includes(roleDef.key)
                    ? "border-sky-300 bg-sky-50/60"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={inviteRoles.includes(roleDef.key)}
                  onChange={() => toggleRole(inviteRoles, setInviteRoles, roleDef.key)}
                />
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-slate-900">{roleDef.key}</div>
                  <div className="text-[11px] text-slate-600 mt-0.5">{roleDef.capabilities}</div>
                </div>
              </label>
            ))}
          </div>

          <button
            type="submit"
            disabled={busy}
            className="rounded bg-[#0b5cad] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
          >
            Send Invitation
          </button>
          {lastIssuedToken && (
            <div className="rounded border border-sky-200 bg-sky-50 p-2.5 text-xs text-sky-950 break-all max-w-xl">
              <div className="font-semibold">One-time demo token (shown once in non-production):</div>
              <code className="mt-1 block">{lastIssuedToken}</code>
            </div>
          )}
        </form>
      )}

      {invitations.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Email</th>
                <th className="py-2 pr-3">Roles</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Expires</th>
                {isOrgAdmin && <th className="py-2 pr-3">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invitations.map((inv) => (
                <tr key={inv.id}>
                  <td className="py-2 pr-3 font-mono">{inv.email_normalized}</td>
                  <td className="py-2 pr-3 font-mono">{inv.roles.join(", ")}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${inviteStatusBadge(
                        inv.status
                      )}`}
                    >
                      {inv.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-slate-600">{inv.expires_at}</td>
                  {isOrgAdmin && (
                    <td className="py-2 pr-3">
                      {inv.status === "pending" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onRevokeInvite(inv.id)}
                          className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-slate-500">No invitations recorded.</p>
      )}

      {notifications.length > 0 && (
        <div className="pt-2 border-t border-slate-200 space-y-1.5">
          <div className="text-xs font-medium text-slate-700">
            Encrypted notification delivery log (tokens redacted)
          </div>
          <div className="space-y-1 text-xs font-mono">
            {notifications.map((n) => (
              <div key={n.id} className="rounded bg-slate-50 px-2.5 py-1 flex flex-wrap justify-between gap-2">
                <span>
                  {n.kind} [{n.status}] key={n.key_id}
                </span>
                <span className="text-slate-500">{n.delivered_at ?? n.created_at}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={(e) => void onAcceptInvite(e)} className="pt-2 border-t border-slate-200 max-w-lg space-y-2">
        <div className="text-xs font-medium text-slate-700">Accept an invitation token</div>
        <div className="flex flex-wrap gap-2">
          <input
            type="password"
            value={acceptToken}
            onChange={(e) => setAcceptToken(e.target.value)}
            placeholder="Paste one-time invitation token"
            className="flex-1 min-w-0 rounded border border-slate-300 px-3 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={busy || !acceptToken.trim()}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Accept
          </button>
        </div>
      </form>
    </section>
  );
}
