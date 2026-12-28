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
    <section className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900 flex items-center gap-1.5">
          <Settings2 className="w-4 h-4 text-[#0b5cad]" />
          Organization profile
        </h2>
        {isOrgAdmin && org && org.lifecycle_status !== "closed" && (
          <button
            type="button"
            onClick={() => setEditOpen((v) => !v)}
            className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {editOpen ? "Close editor" : "Edit settings"}
          </button>
        )}
      </div>

      {org && !editOpen && (
        <>
          <dl className="grid grid-cols-2 gap-y-1.5 text-xs">
            <dt className="text-slate-500">Name</dt>
            <dd className="font-medium text-slate-900">{org.name}</dd>
            <dt className="text-slate-500">Lifecycle state</dt>
            <dd>
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-slate-800">
                {org.lifecycle_status.toUpperCase()}
              </span>
            </dd>
            <dt className="text-slate-500">Region metadata</dt>
            <dd className="font-mono">{org.region}</dd>
            <dt className="text-slate-500">Evidence retention</dt>
            <dd className="tabular-nums">{org.retention_days} days</dd>
            <dt className="text-slate-500">OIDC issuer</dt>
            <dd className="font-mono break-all">{org.idp_issuer ?? "Not configured"}</dd>
            <dt className="text-slate-500">Legal hold</dt>
            <dd>{org.legal_hold ? "Active" : "None"}</dd>
          </dl>

          {isOrgAdmin && org.lifecycle_status !== "closed" && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2">
              {org.lifecycle_status === "active" && (
                <button
                  type="button"
                  onClick={() => setLifecycleTarget("suspended")}
                  className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  Suspend organization
                </button>
              )}
              {org.lifecycle_status === "suspended" && (
                <button
                  type="button"
                  onClick={() => setLifecycleTarget("active")}
                  className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
                >
                  Resume organization
                </button>
              )}
              {(org.lifecycle_status === "active" || org.lifecycle_status === "suspended") && (
                <button
                  type="button"
                  onClick={() => setLifecycleTarget("closing")}
                  className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100"
                >
                  Initiate close
                </button>
              )}
            </div>
          )}
        </>
      )}

      {org && editOpen && (
        <form onSubmit={(e) => void onSaveSettings(e)} className="space-y-2.5 text-xs">
          <div>
            <label htmlFor="org-name" className="block text-slate-700 mb-1">
              Organization name
            </label>
            <input
              id="org-name"
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="org-region" className="block text-slate-700 mb-1">
                Region metadata
              </label>
              <input
                id="org-region"
                type="text"
                required
                value={editRegion}
                onChange={(e) => setEditRegion(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="org-ret" className="block text-slate-700 mb-1">
                Retention days
              </label>
              <input
                id="org-ret"
                type="number"
                min={1}
                max={3650}
                value={editRetention}
                onChange={(e) => setEditRetention(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>
          </div>
          <div>
            <label htmlFor="org-idp" className="block text-slate-700 mb-1">
              HTTPS OIDC IdP issuer (optional)
            </label>
            <input
              id="org-idp"
              type="url"
              value={editIdpIssuer}
              onChange={(e) => setEditIdpIssuer(e.target.value)}
              placeholder="https://idp.company.example"
              className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-slate-700">
            <input
              type="checkbox"
              checked={editLegalHold}
              onChange={(e) => setEditLegalHold(e.target.checked)}
            />
            <span>Legal hold (retain audit evidence indefinitely)</span>
          </label>
          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              disabled={busy}
              className="rounded bg-[#0b5cad] px-3 py-1.5 font-medium text-white hover:bg-sky-800 disabled:opacity-50"
            >
              Save settings
            </button>
            <button
              type="button"
              onClick={() => setEditOpen(false)}
              className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {lifecycleTarget && (
        <form
          onSubmit={(e) => void onLifecycleTransition(e)}
          className="rounded border border-rose-200 bg-rose-50/70 p-3 space-y-2 text-xs"
        >
          <div className="font-semibold text-rose-900">
            Confirm transition to &ldquo;{lifecycleTarget}&rdquo;
          </div>
          <p className="text-rose-800">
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
            className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded bg-rose-700 px-3 py-1 font-medium text-white hover:bg-rose-800 disabled:opacity-50"
            >
              Confirm transition
            </button>
            <button
              type="button"
              onClick={() => {
                setLifecycleTarget(null);
                setLifecycleReason("");
              }}
              className="rounded border border-slate-300 bg-white px-3 py-1 text-slate-700"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {!org && <p className="text-xs text-slate-500">Loading profile...</p>}
    </section>
  );
}
