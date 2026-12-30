import React from "react";
import { MailPlus } from "lucide-react";
import type { NotificationDeliveryInfo, OrganizationInvitationInfo } from "../../api";
import { HUMAN_ROLE_DEFINITIONS } from "../../lib/roles";

const HUMAN_ROLE_OPTIONS = ["auditor", "developer", "reviewer", "policy_admin", "security_admin", "org_owner"] as const;

function inviteStatusBadge(status: OrganizationInvitationInfo["status"]): string {
  switch (status) {
    case "accepted":
      return "border-status-ok-border bg-status-ok-bg text-status-ok";
    case "pending":
      return "border-status-info-border bg-status-info-bg text-status-info";
    case "revoked":
      return "border-status-danger-border bg-status-danger-bg text-status-danger";
    default:
      return "border-hairline bg-surface-subtle text-ink-muted";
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
    <section className="console-card p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
          <MailPlus className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
          Organization Invitations &amp; Delivery Queue
        </h2>
        <span className="text-[12px] text-ink-muted">
          Pending invites do not consume active seats
        </span>
      </div>

      {isOrgAdmin && (
        <form onSubmit={(e) => void onCreateInvite(e)} className="space-y-3 border-b border-dotted border-dotted-rule pb-5">
          <div className="text-[12px] font-medium text-ink-secondary">
            Invite a teammate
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
              className="field-input"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {HUMAN_ROLE_DEFINITIONS.filter((r) => HUMAN_ROLE_OPTIONS.includes(r.key)).map((roleDef) => (
              <label
                key={roleDef.key}
                className={`flex items-start gap-2 rounded-lg border p-2.5 cursor-pointer transition-colors ${
                  inviteRoles.includes(roleDef.key)
                    ? "border-accent-border bg-accent-soft"
                    : "border-hairline bg-surface-subtle hover:bg-surface-hover"
                }`}
              >
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={inviteRoles.includes(roleDef.key)}
                  onChange={() => toggleRole(inviteRoles, setInviteRoles, roleDef.key)}
                />
                <div className="min-w-0">
                  <div className="font-mono text-[12px] font-medium text-ink">{roleDef.key}</div>
                  <div className="text-[11.5px] text-ink-muted mt-0.5">{roleDef.summary}</div>
                </div>
              </label>
            ))}
          </div>

          <button type="submit" disabled={busy} className="btn-primary">
            Send Invitation
          </button>
          {lastIssuedToken && (
            <div className="rounded-lg border border-status-info-border bg-status-info-bg p-3 text-[12px] text-status-info break-all max-w-xl">
              <div className="font-medium">One-time demo token (shown once in non-production):</div>
              <code className="mt-1 block font-mono text-ink">{lastIssuedToken}</code>
            </div>
          )}
        </form>
      )}

      {invitations.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-hairline">
          <table className="w-full text-left border-collapse">
            <thead className="table-head">
              <tr>
                <th className="table-th">Email</th>
                <th className="table-th">Roles</th>
                <th className="table-th">Status</th>
                <th className="table-th">Expires</th>
                {isOrgAdmin && <th className="table-th text-right">Action</th>}
              </tr>
            </thead>
            <tbody>
              {invitations.map((inv) => (
                <tr key={inv.id} className="table-row">
                  <td className="table-td font-mono text-[12.5px] text-ink">{inv.email_normalized}</td>
                  <td className="table-td font-mono text-[12px]">{inv.roles.join(", ")}</td>
                  <td className="table-td">
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${inviteStatusBadge(
                        inv.status
                      )}`}
                    >
                      {inv.status}
                    </span>
                  </td>
                  <td className="table-td tabular-nums text-[12px] text-ink-muted">{inv.expires_at}</td>
                  {isOrgAdmin && (
                    <td className="table-td text-right">
                      {inv.status === "pending" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onRevokeInvite(inv.id)}
                          className="btn-danger h-7 px-2.5 text-[12px]"
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="text-ink-muted">—</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-[12.5px] text-ink-muted">No invitations recorded.</p>
      )}

      {notifications.length > 0 && (
        <div className="pt-3 border-t border-dotted border-dotted-rule space-y-2">
          <div className="text-[12px] font-medium text-ink-secondary">
            Encrypted notification delivery log (tokens redacted)
          </div>
          <div className="space-y-1 text-[12px] font-mono">
            {notifications.map((n) => (
              <div
                key={n.id}
                className="rounded-lg border border-hairline bg-surface-subtle px-3 py-1.5 flex flex-wrap justify-between gap-2 text-ink-secondary"
              >
                <span>
                  {n.kind} [{n.status}] key={n.key_id}
                </span>
                <span className="text-ink-muted tabular-nums">{n.delivered_at ?? n.created_at}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={(e) => void onAcceptInvite(e)} className="pt-3 border-t border-dotted border-dotted-rule max-w-lg space-y-2">
        <div className="text-[12px] font-medium text-ink-secondary">Accept an invitation token</div>
        <div className="flex flex-wrap gap-2">
          <input
            type="password"
            value={acceptToken}
            onChange={(e) => setAcceptToken(e.target.value)}
            placeholder="Paste one-time invitation token"
            className="field-input flex-1 min-w-0 h-8 text-[12.5px]"
          />
          <button
            type="submit"
            disabled={busy || !acceptToken.trim()}
            className="btn-secondary"
          >
            Accept
          </button>
        </div>
      </form>
    </section>
  );
}
