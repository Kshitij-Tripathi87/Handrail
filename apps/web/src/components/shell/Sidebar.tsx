import React, { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ChevronDown,
  ChevronRight,
  HelpCircle,
  Lock,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
} from "lucide-react";
import type { DemoStatusInfo, IdentityOrganizationInfo, SessionInfo } from "../../api";
import { initialsForActor } from "../../lib/formatters";
import { CONSOLE_NAV_ITEMS, NAV_SECTIONS, type NavSectionName } from "./navConfig";

/** Precision flat geometric brand mark (two parallel guardrails + vertical stanchion) */
function HandrailMark({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M3.5 6.5H16.5M3.5 13.5H16.5M6.5 3.5V16.5M13.5 3.5V16.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Sidebar({
  session,
  activeOrg,
  demoStatus,
  mobileOpen,
  railCollapsed,
  onToggleRail,
  pendingApprovalsCount,
  attentionCriticalCount,
  onOpenHelp,
  onLogout,
}: {
  session: SessionInfo | null;
  activeOrg?: IdentityOrganizationInfo;
  demoStatus: DemoStatusInfo | null;
  mobileOpen: boolean;
  railCollapsed: boolean;
  onToggleRail: () => void;
  pendingApprovalsCount: number | null;
  attentionCriticalCount: number | null;
  onOpenHelp: () => void;
  onLogout: () => void;
}) {
  const location = useLocation();
  const [collapsedSections, setCollapsedSections] = useState<Record<NavSectionName, boolean>>({
    Operations: false,
    Infrastructure: false,
    Governance: false,
    Admin: false,
  });

  const toggleSection = (section: NavSectionName) => {
    setCollapsedSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  return (
    <aside
      id="handrail-sidebar-nav"
      data-collapsed={railCollapsed ? "true" : "false"}
      className={`${
        mobileOpen ? "flex" : "hidden"
      } md:flex flex-col shrink-0 border-b md:border-b-0 md:border-r border-hairline bg-sidebar transition-[width] duration-150 ${
        railCollapsed ? "w-full md:w-[60px]" : "w-full md:w-[236px]"
      }`}
    >
      {/* Brand header */}
      <div
        className={`h-[52px] border-b border-hairline flex items-center shrink-0 ${
          railCollapsed ? "justify-center px-2" : "justify-between px-3.5 gap-2"
        }`}
      >
        {!railCollapsed && (
          <Link to="/" className="flex items-center gap-2.5 min-w-0 group">
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink text-canvas"
              aria-hidden="true"
            >
              <HandrailMark className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold tracking-[-0.02em] text-ink leading-tight truncate">
                Handrail
              </div>
              {activeOrg && (
                <div className="text-[11px] text-ink-muted leading-tight truncate">
                  {activeOrg.organization_name}
                </div>
              )}
            </div>
          </Link>
        )}

        <button
          type="button"
          onClick={onToggleRail}
          aria-label={railCollapsed ? "Expand navigation rail" : "Collapse navigation rail"}
          title={railCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="hidden md:inline-flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
        >
          {railCollapsed ? (
            <PanelLeftOpen className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <PanelLeftClose className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Collapsible 4-section navigation (11 crisp destinations) */}
      <nav
        aria-label="Main navigation"
        className={`flex-1 overflow-y-auto py-3 ${railCollapsed ? "px-2 space-y-2" : "px-2.5 space-y-5"}`}
      >
        {NAV_SECTIONS.map((sectionName, sectionIndex) => {
          const items = CONSOLE_NAV_ITEMS.filter((item) => item.section === sectionName);
          const isCollapsed = collapsedSections[sectionName];
          return (
            <div key={sectionName} className="space-y-1">
              {railCollapsed ? (
                sectionIndex > 0 && <hr className="console-divider-dotted my-2" />
              ) : (
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleSection(sectionName)}
                  className="flex w-full items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium text-ink-muted hover:text-ink-secondary rounded transition-colors"
                >
                  <span>{sectionName}</span>
                  {isCollapsed ? (
                    <ChevronRight className="h-3 w-3 opacity-70" strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3 w-3 opacity-70" strokeWidth={1.5} aria-hidden="true" />
                  )}
                </button>
              )}

              {(railCollapsed || !isCollapsed) && (
                <div className="space-y-0.5">
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active =
                      item.to === "/"
                        ? location.pathname === "/"
                        : location.pathname === item.to || Boolean(item.aliases?.includes(location.pathname));

                    // Show ONLY real, server-backed counts (never placeholder badges)
                    const badgeCount =
                      item.id === "approvals" && pendingApprovalsCount && pendingApprovalsCount > 0
                        ? pendingApprovalsCount
                        : item.id === "alerts" && attentionCriticalCount && attentionCriticalCount > 0
                        ? attentionCriticalCount
                        : null;

                    if (railCollapsed) {
                      return (
                        <Link
                          key={item.id}
                          to={item.to}
                          title={item.label}
                          aria-label={item.label}
                          aria-current={active ? "page" : undefined}
                          className={`relative mx-auto flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                            active
                              ? "bg-surface-hover text-ink"
                              : "text-ink-muted hover:bg-surface-hover/70 hover:text-ink"
                          }`}
                        >
                          <Icon className="h-[17px] w-[17px]" strokeWidth={1.5} aria-hidden="true" />
                          {badgeCount !== null && (
                            <span
                              className={`absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full ${
                                item.id === "alerts" ? "bg-status-danger" : "bg-accent"
                              }`}
                              aria-hidden="true"
                            />
                          )}
                        </Link>
                      );
                    }

                    return (
                      <Link
                        key={item.id}
                        to={item.to}
                        aria-current={active ? "page" : undefined}
                        className={`flex h-[34px] items-center justify-between gap-2 rounded-lg px-2.5 text-[13px] font-medium transition-colors ${
                          active
                            ? "bg-surface-hover text-ink"
                            : "text-ink-secondary hover:bg-surface-hover/60 hover:text-ink"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${active ? "text-ink" : "text-ink-muted"}`}
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {badgeCount !== null && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums leading-none ${
                              item.id === "alerts"
                                ? "bg-status-danger-bg text-status-danger border border-status-danger-border"
                                : "bg-surface-subtle text-ink-secondary border border-hairline"
                            }`}
                          >
                            {badgeCount}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Quiet dotted footer: Boundary posture, Help & docs, User profile */}
      <div className="border-t border-dotted border-dotted-rule p-2.5 space-y-1.5 shrink-0">
        {!railCollapsed ? (
          <>
            <button
              type="button"
              onClick={onOpenHelp}
              className="flex h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2.5 text-[12px] text-ink-muted hover:bg-surface-hover/60 hover:text-ink-secondary transition-colors"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Lock className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="truncate">
                  {demoStatus?.enabled ? "Synthetic demo" : "Shadow-only beta"}
                </span>
              </span>
              <span className="h-1.5 w-1.5 rounded-full bg-status-ok shrink-0" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onOpenHelp}
              className="flex h-[32px] w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-ink-secondary hover:bg-surface-hover/60 hover:text-ink transition-colors"
            >
              <HelpCircle className="h-4 w-4 text-ink-muted shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span>Docs &amp; support</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onOpenHelp}
            title="Docs & support"
            aria-label="Docs & support"
            className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
          >
            <HelpCircle className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}

        {session && (
          railCollapsed ? (
            <div className="flex flex-col items-center gap-1 pt-1">
              <Link
                to="/settings"
                title={`${session.subject} (${session.role})`}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-accent-ink border border-accent-border text-[11px] font-semibold"
              >
                {initialsForActor(session.subject)}
              </Link>
              <button
                type="button"
                aria-label="Sign out"
                title="Sign out"
                onClick={onLogout}
                className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface-subtle/70 px-2.5 py-2">
              <Link to="/settings" className="flex items-center gap-2.5 min-w-0 flex-1 group">
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-ink border border-accent-border text-[11px] font-semibold"
                  aria-hidden="true"
                >
                  {initialsForActor(session.subject)}
                </span>
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-ink truncate group-hover:underline">
                    {session.subject} ({session.role})
                  </div>
                  <div className="flex items-center gap-1 text-[11px] text-ink-muted truncate">
                    <span className="truncate">
                      {session.mfa_verified
                        ? session.synthetic_demo_mfa
                          ? "Synthetic demo MFA"
                          : "MFA verified"
                        : "Session active"}
                    </span>
                    {session.mfa_verified && (
                      <ShieldCheck className="h-3 w-3 text-status-ok shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </div>
                </div>
              </Link>
              <button
                type="button"
                aria-label="Sign out"
                title="Sign out"
                onClick={onLogout}
                className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )
        )}
      </div>
    </aside>
  );
}
