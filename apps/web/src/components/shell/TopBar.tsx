import React, { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  HelpCircle,
  Menu,
  Moon,
  Search,
  ShieldAlert,
  Sun,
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
import { cleanOperationalTitle } from "../../lib/formatters";
import { isReadOnlyObserver } from "../../lib/rbac";
import { useTheme } from "../../lib/theme";
import { matchNavItem, matchSubTab } from "./navConfig";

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
  const { theme, toggleTheme } = useTheme();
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
  const activeSubTab = matchSubTab(activeNav, location.pathname);
  const attentionTotal = attention?.total_count ?? 0;
  const attentionCritical = attention?.critical_count ?? 0;

  return (
    <header className="sticky top-0 z-30 h-[52px] border-b border-hairline bg-canvas/90 backdrop-blur-md px-3 sm:px-6 flex items-center justify-between gap-3 shrink-0">
      {/* Left: mobile menu + breadcrumb + observer posture badge when applicable */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          aria-label="Toggle navigation menu"
          aria-expanded={mobileNavOpen}
          aria-controls="handrail-sidebar-nav"
          onClick={onToggleMobileNav}
          className="md:hidden inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
        >
          {mobileNavOpen ? <X className="w-4 h-4" strokeWidth={1.5} /> : <Menu className="w-4 h-4" strokeWidth={1.5} />}
        </button>

        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] min-w-0">
          {activeNav ? (
            <>
              <span className="text-ink-muted hidden sm:inline truncate">{activeNav.section}</span>
              <span className="text-ink-muted/60 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-ink truncate">
                {activeSubTab && activeSubTab.to !== activeNav.to ? activeSubTab.label : activeNav.label}
              </span>
            </>
          ) : (
            <span className="font-medium text-ink">Handrail</span>
          )}
        </nav>

        {session && isReadOnlyObserver(session) && (
          <span className="rounded-full border border-status-info-border bg-status-info-bg px-2.5 py-0.5 text-[11px] font-medium text-status-info whitespace-nowrap">
            SHADOW-ONLY OBSERVER
          </span>
        )}
        {!session && demoStatus?.enabled && (
          <span className="rounded-full border border-status-warn-border bg-status-warn-bg px-2.5 py-0.5 text-[11px] font-medium text-status-warn whitespace-nowrap">
            Synthetic demo
          </span>
        )}
      </div>

      {/* Right: org/env scope + Search ⌘K + Theme toggle + Attention bell + Help */}
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        {session && identityOrgs.length > 1 && (
          <select
            aria-label="Active organization"
            disabled={switchingOrg}
            value={session.tenant_id}
            onChange={(e) => onSwitchOrg(e.target.value)}
            className="h-8 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink max-w-[168px] hover:border-border-strong disabled:opacity-60 transition-colors"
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
            className="h-8 rounded-lg border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink-secondary hover:border-border-strong hover:text-ink max-w-[160px] transition-colors"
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
            className="hidden sm:inline-flex h-8 items-center gap-2 rounded-lg border border-hairline bg-surface px-2.5 text-[12.5px] text-ink-muted hover:border-border-strong hover:text-ink transition-colors"
          >
            <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span>Search</span>
            <kbd className="ml-2 rounded border border-hairline bg-surface-subtle px-1.5 py-0.5 text-[10px] text-ink-muted">
              ⌘K
            </kbd>
          </button>
        )}

        {/* Dual-Theme Toggle (Graphite Dark <-> Kestrel Light) */}
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "dark" ? "Switch to Kestrel Light" : "Switch to Graphite Dark"}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
        >
          {theme === "dark" ? (
            <Sun className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          )}
        </button>

        {/* Operational Attention Bell */}
        {session && (
          <div className="relative" ref={popoverRef}>
            <button
              type="button"
              aria-label="Operational attention"
              aria-expanded={attentionOpen}
              onClick={() => setAttentionOpen((v) => !v)}
              className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
            >
              <Bell className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              {attentionTotal > 0 && (
                <span
                  className={`absolute top-1.5 right-1.5 h-2 w-2 rounded-full ring-2 ring-surface ${
                    attentionCritical > 0 ? "bg-status-danger" : "bg-status-warn"
                  }`}
                  aria-hidden="true"
                />
              )}
            </button>

            {attentionOpen && (
              <div
                role="region"
                aria-label="Operational attention items"
                className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-border-strong bg-surface-elevated shadow-popover overflow-hidden z-40"
              >
                <div className="px-4 py-3 border-b border-hairline flex items-center justify-between">
                  <span className="text-[12.5px] font-medium text-ink">
                    Needs attention ({attentionTotal})
                  </span>
                  <Link
                    to="/alerts"
                    onClick={() => setAttentionOpen(false)}
                    className="text-[12px] font-medium text-accent-ink hover:underline"
                  >
                    View all
                  </Link>
                </div>
                {attentionTotal === 0 ? (
                  <div className="px-4 py-6 text-center text-[12.5px] text-ink-muted">
                    No active operational risks or unresolved reconciliation tasks.
                  </div>
                ) : (
                  <ul className="max-h-72 overflow-y-auto divide-y divide-hairline">
                    {(attention?.items ?? []).slice(0, 6).map((item) => (
                      <li key={item.id}>
                        <Link
                          to={item.link_to}
                          onClick={() => setAttentionOpen(false)}
                          className="block px-4 py-3 hover:bg-surface-hover transition-colors space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-medium text-ink truncate flex items-center gap-1.5">
                              {item.severity === "critical" ? (
                                <ShieldAlert className="h-3.5 w-3.5 text-status-danger shrink-0" strokeWidth={1.5} />
                              ) : (
                                <AlertTriangle className="h-3.5 w-3.5 text-status-warn shrink-0" strokeWidth={1.5} />
                              )}
                              <span className="truncate">{cleanOperationalTitle(item.title)}</span>
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${
                                item.severity === "critical"
                                  ? "bg-status-danger-bg text-status-danger"
                                  : "bg-status-warn-bg text-status-warn"
                              }`}
                            >
                              {item.severity === "critical" ? "Critical" : "Warning"}
                            </span>
                          </div>
                          <p className="text-[11.5px] text-ink-secondary line-clamp-2">{item.detail}</p>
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
          className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
        >
          <HelpCircle className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        </button>

        {!session && (
          <div className="flex items-center text-[12px] text-ink-secondary min-w-0">
            {unboundIdentity?.authenticated ? (
              <span className="inline-flex items-center gap-1.5 text-accent-ink font-medium min-w-0">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="truncate">{unboundIdentity.subject}</span>
              </span>
            ) : (
              <Link to="/settings" className="inline-flex items-center gap-1 text-status-warn font-medium hover:underline">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span>Unauthenticated</span>
              </Link>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
