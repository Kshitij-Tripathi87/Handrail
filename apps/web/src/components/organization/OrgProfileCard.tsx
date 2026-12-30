import React from "react";
import { Settings2 } from "lucide-react";
import type { OrganizationProfileInfo } from "../../api";

interface OrgProfileCardProps {
  org: OrganizationProfileInfo | null;
  isOrgAdmin: boolean;
  busy: boolean;
  editOpen: boolean;
  setEditOpen: React.Dispatch<React.SetStateAction<boolean>>;
  editName: string;
  setEditName: (v: string) => void;
  editRegion: string;
  setEditRegion: (v: string) => void;
  editRetention: string;
  setEditRetention: (v: string) => void;
  editIdpIssuer: string;
  setEditIdpIssuer: (v: string) => void;
  editLegalHold: boolean;
  setEditLegalHold: (v: boolean) => void;
  lifecycleTarget: "suspended" | "active" | "closing" | null;
  setLifecycleTarget: (v: "suspended" | "active" | "closing" | null) => void;
  lifecycleReason: string;
  setLifecycleReason: (v: string) => void;
  onSaveSettings: (e: React.FormEvent) => Promise<void>;
  onLifecycleTransition: (e: React.FormEvent) => Promise<void>;
}

export function OrgProfileCard(props: OrgProfileCardProps) {
  const {
    org,
    isOrgAdmin,
    busy,
    editOpen,
    setEditOpen,
    editName,
    setEditName,
    editRegion,
    setEditRegion,
    editRetention,
    setEditRetention,
    editIdpIssuer,
    setEditIdpIssuer,
    editLegalHold,
    setEditLegalHold,
    lifecycleTarget,
    setLifecycleTarget,
    lifecycleReason,
    setLifecycleReason,
    onSaveSettings,
    onLifecycleTransition,
  } = props;

  return (
    <section className="console-card p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
          <Settings2 className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
          Organization profile
        </h2>
        {isOrgAdmin && org && org.lifecycle_status !== "closed" && (
          <button
            type="button"
            onClick={() => setEditOpen((v) => !v)}
            className="btn-secondary h-7 px-2.5 text-[12px]"
          >
            {editOpen ? "Close editor" : "Edit settings"}
          </button>
        )}
      </div>

      {org && !editOpen && (
        <>
          <dl className="grid grid-cols-2 gap-y-2 text-[12.5px]">
            <dt className="text-ink-muted">Name</dt>
            <dd className="font-medium text-ink">{org.name}</dd>
            <dt className="text-ink-muted">Lifecycle state</dt>
            <dd>
              <span className="inline-flex rounded-md border border-hairline bg-surface-subtle px-2 py-0.5 font-mono text-[11.5px] text-ink">
                {org.lifecycle_status}
              </span>
            </dd>
            <dt className="text-ink-muted">Region metadata</dt>
            <dd className="font-mono text-ink-secondary">{org.region}</dd>
            <dt className="text-ink-muted">Evidence retention</dt>
            <dd className="tabular-nums text-ink-secondary">{org.retention_days} days</dd>
            <dt className="text-ink-muted">OIDC issuer</dt>
            <dd className="font-mono text-ink-secondary break-all">{org.idp_issuer ?? "Not configured"}</dd>
            <dt className="text-ink-muted">Legal hold</dt>
            <dd className="text-ink-secondary">{org.legal_hold ? "Active" : "None"}</dd>
          </dl>

          {isOrgAdmin && org.lifecycle_status !== "closed" && (
            <div className="pt-3 border-t border-dotted border-dotted-rule flex flex-wrap gap-2">
              {org.lifecycle_status === "active" && (
                <button
                  type="button"
                  onClick={() => setLifecycleTarget("suspended")}
                  className="inline-flex h-7 items-center rounded-lg border border-status-warn-border bg-status-warn-bg px-2.5 text-[12px] font-medium text-status-warn hover:opacity-90 transition-opacity"
                >
                  Suspend organization
                </button>
              )}
              {org.lifecycle_status === "suspended" && (
                <button
                  type="button"
                  onClick={() => setLifecycleTarget("active")}
                  className="inline-flex h-7 items-center rounded-lg border border-status-ok-border bg-status-ok-bg px-2.5 text-[12px] font-medium text-status-ok hover:opacity-90 transition-opacity"
                >
                  Resume organization
                </button>
              )}
              {(org.lifecycle_status === "active" || org.lifecycle_status === "suspended") && (
                <button
                  type="button"
                  onClick={() => setLifecycleTarget("closing")}
                  className="btn-danger h-7 px-2.5 text-[12px]"
                >
                  Initiate close
                </button>
              )}
            </div>
          )}
        </>
      )}

      {org && editOpen && (
        <form onSubmit={(e) => void onSaveSettings(e)} className="space-y-3 text-[12.5px]">
          <div>
            <label htmlFor="org-name" className="block text-[12px] font-medium text-ink-secondary mb-1">
              Organization name
            </label>
            <input
              id="org-name"
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="field-input"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="org-region" className="block text-[12px] font-medium text-ink-secondary mb-1">
                Region metadata
              </label>
              <input
                id="org-region"
                type="text"
                required
                value={editRegion}
                onChange={(e) => setEditRegion(e.target.value)}
                className="field-input"
              />
            </div>
            <div>
              <label htmlFor="org-ret" className="block text-[12px] font-medium text-ink-secondary mb-1">
                Retention days
              </label>
              <input
                id="org-ret"
                type="number"
                min={1}
                max={3650}
                value={editRetention}
                onChange={(e) => setEditRetention(e.target.value)}
                className="field-input tabular-nums"
              />
            </div>
          </div>
          <div>
            <label htmlFor="org-idp" className="block text-[12px] font-medium text-ink-secondary mb-1">
              HTTPS OIDC IdP issuer (optional)
            </label>
            <input
              id="org-idp"
              type="url"
              value={editIdpIssuer}
              onChange={(e) => setEditIdpIssuer(e.target.value)}
              placeholder="https://idp.company.example"
              className="field-input"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={editLegalHold}
              onChange={(e) => setEditLegalHold(e.target.checked)}
            />
            <span>Legal hold (retain audit evidence indefinitely)</span>
          </label>
          <div className="flex gap-2 pt-1">
            <button type="submit" disabled={busy} className="btn-primary">
              Save settings
            </button>
            <button type="button" onClick={() => setEditOpen(false)} className="btn-secondary">
              Cancel
            </button>
          </div>
        </form>
      )}

      {lifecycleTarget && (
        <form
          onSubmit={(e) => void onLifecycleTransition(e)}
          className="rounded-lg border border-status-danger-border bg-status-danger-bg p-3.5 space-y-2.5 text-[12px]"
        >
          <div className="font-medium text-status-danger">
            Confirm transition to &ldquo;{lifecycleTarget}&rdquo;
          </div>
          <p className="text-ink-secondary">
            {lifecycleTarget === "closing"
              ? "Closing drains pending proposals, engages kill switches, revokes agents/invitations, and preserves audit evidence."
              : lifecycleTarget === "suspended"
              ? "Suspending blocks new proposals, approvals, and invitations while preserving read-only evidence."
              : "Resuming restores normal organization operations."}
          </p>
          <input
            type="text"
            required
            value={lifecycleReason}
            onChange={(e) => setLifecycleReason(e.target.value)}
            placeholder="Audit reason (required)"
            className="field-input h-8 text-[12px]"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-7 items-center rounded-lg bg-status-danger px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              Confirm transition
            </button>
            <button
              type="button"
              onClick={() => {
                setLifecycleTarget(null);
                setLifecycleReason("");
              }}
              className="btn-secondary h-7 px-2.5 text-[12px]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {!org && <p className="text-[12.5px] text-ink-muted">Loading profile…</p>}
    </section>
  );
}
