import React, { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  HelpCircle,
  Menu,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import type {
  ConsoleAttentionResponse,
  DemoStatusInfo,
  EnvironmentInfo,
  IdentityOrganizationInfo,
  IdentitySessionInfo,
  SessionInfo,
} from "../../api";
import { isReadOnlyObserver } from "../../lib/rbac";
import { matchNavItem } from "./navConfig";

export function TopBar({
  session,
  unboundIdentity,
  identityOrgs,
  environments,
  selectedEnvironmentId,
  onSelectEnvironment,
  switchingOrg,
  onSwitchOrg,
  demoStatus,
  mobileNavOpen,
  onToggleMobileNav,
  attention,
  onOpenSearch,
  onOpenHelp,
}: {
  session: SessionInfo | null;
  unboundIdentity: IdentitySessionInfo | null;
  identityOrgs: IdentityOrganizationInfo[];
  environments: EnvironmentInfo[];
  selectedEnvironmentId: string;
  onSelectEnvironment: (envId: string) => void;
  switchingOrg: boolean;
  onSwitchOrg: (tenantId: string) => void;
  demoStatus: DemoStatusInfo | null;
  mobileNavOpen: boolean;
  onToggleMobileNav: () => void;
  attention: ConsoleAttentionResponse | null;
  onOpenSearch: () => void;
  onOpenHelp: () => void;
}) {
  const location = useLocation();
  const [attentionOpen, setAttentionOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAttentionOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!attentionOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setAttentionOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAttentionOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [attentionOpen]);

  const activeNav = matchNavItem(location.pathname);
  const activeOrg = session ? identityOrgs.find((o) => o.tenant_id === session.tenant_id) : undefined;
  const attentionTotal = attention?.total_count ?? 0;
  const attentionCritical = attention?.critical_count ?? 0;

  return (
    <header className="sticky top-0 z-30 min-h-[52px] border-b border-[#e4e7ec] bg-white/95 backdrop-blur-sm px-3 sm:px-5 py-1.5 flex flex-wrap items-center justify-between gap-2">
      {/* Left: mobile menu + breadcrumb + boundary pill */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <button
          type="button"
          aria-label="Toggle navigation menu"
          aria-expanded={mobileNavOpen}
          aria-controls="handrail-sidebar-nav"
          onClick={onToggleMobileNav}
          className="md:hidden inline-flex items-center justify-center rounded-md border border-[#e4e7ec] p-1.5 text-[#344054] hover:bg-[#f2f4f7]"
        >
          {mobileNavOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
        </button>

        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
          {activeNav ? (
            <>
              <span className="text-[#667085] hidden sm:inline truncate">{activeNav.section}</span>
              <span className="text-[#d0d5dd] hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-[#101828] truncate">{activeNav.label}</span>
            </>
          ) : (
            <span className="font-medium text-[#101828]">Handrail</span>
          )}
        </nav>

        <span
          className={`rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
            session && isReadOnlyObserver(session)
              ? "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]"
              : demoStatus?.enabled
              ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
              : "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]"
          }`}
        >
          {session && isReadOnlyObserver(session)
            ? "SHADOW-ONLY OBSERVER"
            : demoStatus?.enabled
            ? "Synthetic Demo Console"
            : "Shadow-only beta"}
        </span>
      </div>

      {/* Right: tenant/env selectors + search + attention bell + help + identity */}
      <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
        {session && identityOrgs.length === 1 && activeOrg && (
          <span className="hidden lg:inline-block rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-2.5 py-1 text-[12px] font-medium text-[#344054] max-w-[170px] truncate">
            {activeOrg.organization_name}
          </span>
        )}

        {session && identityOrgs.length > 1 && (
          <select
            aria-label="Active organization"
            disabled={switchingOrg}
            value={session.tenant_id}
            onChange={(e) => onSwitchOrg(e.target.value)}
            className="rounded-md border border-[#d0d5dd] bg-white px-2.5 py-1 text-[12px] font-medium text-[#101828] max-w-[180px] disabled:opacity-60"
          >
            {identityOrgs.map((org) => (
              <option key={org.tenant_id} value={org.tenant_id}>
                {org.organization_name}
              </option>
            ))}
          </select>
        )}

        {session && environments.length > 0 && (
          <select
            aria-label="Active environment"
            value={selectedEnvironmentId}
            onChange={(e) => onSelectEnvironment(e.target.value)}
            className="rounded-md border border-[#d0d5dd] bg-white px-2.5 py-1 text-[12px] font-medium text-[#344054] max-w-[165px]"
          >
            <option value="ALL">All environments</option>
            {environments.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name}
              </option>
            ))}
          </select>
        )}

        {session && (
          <button
            type="button"
            onClick={onOpenSearch}
            className="hidden sm:inline-flex items-center gap-2 rounded-lg border border-[#e4e7ec] bg-[#f9fafb] px-2.5 py-1 text-[12px] text-[#667085] hover:border-[#d0d5dd] hover:text-[#101828]"
          >
            <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Search Handrail</span>
            <kbd className="ml-1 rounded border border-[#e4e7ec] bg-white px-1 py-0.5 font-mono text-[10px] text-[#667085]">
              ⌘K
            </kbd>
          </button>
        )}

        {/* Operational Attention Bell */}
        {session && (
          <div className="relative" ref={popoverRef}>
            <button
              type="button"
              aria-label="Operational attention"
              aria-expanded={attentionOpen}
              onClick={() => setAttentionOpen((v) => !v)}
              className="relative inline-flex items-center justify-center rounded-lg border border-[#e4e7ec] bg-white p-1.5 text-[#475467] hover:bg-[#f9fafb] hover:text-[#101828]"
            >
              <Bell className="w-4 h-4" aria-hidden="true" />
              {attentionTotal > 0 && (
                <span
                  className={`absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums text-white ${
                    attentionCritical > 0 ? "bg-[#d92d20]" : "bg-[#dc6803]"
                  }`}
                >
                  {attentionTotal > 99 ? "99+" : attentionTotal}
                </span>
              )}
            </button>

            {attentionOpen && (
              <div
                role="region"
                aria-label="Operational attention items"
                className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-[#e4e7ec] bg-white shadow-lg overflow-hidden z-40"
              >
                <div className="px-3.5 py-2.5 border-b border-[#eaecf0] flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#101828]">
                    Needs attention ({attentionTotal})
                  </span>
                  <Link
                    to="/alerts"
                    onClick={() => setAttentionOpen(false)}
                    className="text-[11px] font-medium text-[#1d4ed8] hover:underline"
                  >
                    View all signals
                  </Link>
                </div>
                {attentionTotal === 0 ? (
                  <div className="px-4 py-5 text-center text-[12px] text-[#667085]">
                    No active operational risks or unresolved reconciliation tasks.
                  </div>
                ) : (
                  <ul className="max-h-72 overflow-y-auto divide-y divide-[#f2f4f7]">
                    {(attention?.items ?? []).slice(0, 6).map((item) => (
                      <li key={item.id}>
                        <Link
                          to={item.link_to}
                          onClick={() => setAttentionOpen(false)}
                          className="block px-3.5 py-2.5 hover:bg-[#f9fafb] space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-[#101828] truncate flex items-center gap-1.5">
                              {item.severity === "critical" ? (
                                <ShieldAlert className="w-3.5 h-3.5 text-[#d92d20] shrink-0" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5 text-[#dc6803] shrink-0" />
                              )}
                              <span className="truncate">{item.title}</span>
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${
                                item.severity === "critical"
                                  ? "bg-[#fef3f2] text-[#b42318]"
                                  : "bg-[#fffaeb] text-[#b54708]"
                              }`}
                            >
                              {item.severity === "critical" ? "Critical" : "Warning"}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#667085] line-clamp-2">{item.detail}</p>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          aria-label="Help and support"
          onClick={onOpenHelp}
          className="hidden sm:inline-flex items-center justify-center rounded-lg border border-[#e4e7ec] bg-white p-1.5 text-[#475467] hover:bg-[#f9fafb] hover:text-[#101828]"
        >
          <HelpCircle className="w-4 h-4" aria-hidden="true" />
        </button>

        {/* Unbound identity or unauthenticated status (signed-in profile lives cleanly in the Sidebar footer) */}
        {!session && (
          <div className="flex items-center text-[12px] text-[#475467] min-w-0 max-w-full">
            {unboundIdentity?.authenticated ? (
              <span className="inline-flex items-center gap-1 text-[#175cd3] font-medium min-w-0">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{unboundIdentity.subject} (select organization)</span>
              </span>
            ) : (
              <Link to="/settings" className="inline-flex items-center gap-1 text-[#b54708] font-medium hover:underline">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Unauthenticated</span>
              </Link>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
