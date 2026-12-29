import React, { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronDown, ChevronRight, HelpCircle, LogOut, ShieldCheck } from "lucide-react";
import type { DemoStatusInfo, IdentityOrganizationInfo, SessionInfo } from "../../api";
import { CONSOLE_NAV_ITEMS, NAV_SECTIONS, type NavSectionName } from "./navConfig";

function initialsFor(subject: string): string {
  const clean = subject.split("@")[0] ?? subject;
  const parts = clean.split(/[._\-\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || "HR";
}

export function Sidebar({
  session,
  activeOrg,
  demoStatus,
  mobileOpen,
  pendingApprovalsCount,
  attentionCriticalCount,
  onOpenHelp,
  onLogout,
}: {
  session: SessionInfo | null;
  activeOrg?: IdentityOrganizationInfo;
  demoStatus: DemoStatusInfo | null;
  mobileOpen: boolean;
  pendingApprovalsCount: number | null;
  attentionCriticalCount: number | null;
  onOpenHelp: () => void;
  onLogout: () => void;
}) {
  const location = useLocation();
  const [collapsed, setCollapsed] = useState<Record<NavSectionName, boolean>>({
    Operations: false,
    Infrastructure: false,
    "Governance & Trust": false,
    Administration: false,
  });

  const toggleSection = (section: NavSectionName) => {
    setCollapsed((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  return (
    <aside
      id="handrail-sidebar-nav"
      className={`${
        mobileOpen ? "flex" : "hidden"
      } md:flex flex-col w-full md:w-[248px] shrink-0 border-b md:border-b-0 md:border-r border-[#e4e7ec] bg-white`}
    >
      {/* Brand header */}
      <div className="h-[52px] px-4 border-b border-[#eaecf0] flex items-center justify-between gap-2 shrink-0">
        <Link to="/" className="flex items-center gap-2.5 min-w-0 group">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#101828] text-white font-semibold text-[13px] tracking-tight"
            aria-hidden="true"
          >
            H
          </span>
          <div className="min-w-0">
            <div className="text-[14px] font-semibold tracking-[-0.01em] text-[#101828] leading-tight truncate">
              Handrail
            </div>
            <div className="text-[11px] text-[#667085] leading-tight truncate">
              {demoStatus?.enabled ? "Synthetic demo" : "Shadow-only"}
            </div>
          </div>
        </Link>
        {activeOrg && (
          <span
            title={activeOrg.organization_name}
            className="hidden lg:inline-block rounded-md border border-[#e4e7ec] bg-[#f9fafb] px-1.5 py-0.5 text-[11px] font-medium text-[#475467] max-w-[92px] truncate"
          >
            {activeOrg.region}
          </span>
        )}
      </div>

      {/* Collapsible 4-section navigation */}
      <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
        {NAV_SECTIONS.map((sectionName) => {
          const items = CONSOLE_NAV_ITEMS.filter((item) => item.section === sectionName);
          const isCollapsed = collapsed[sectionName];
          return (
            <div key={sectionName} className="space-y-0.5">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() => toggleSection(sectionName)}
                className="flex w-full items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium text-[#667085] hover:text-[#101828] rounded"
              >
                <span>{sectionName}</span>
                {isCollapsed ? (
                  <ChevronRight className="w-3 h-3 text-[#98a2b3]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3 h-3 text-[#98a2b3]" aria-hidden="true" />
                )}
              </button>

              {!isCollapsed && (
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
                        : item.id === "incidents" && attentionCriticalCount && attentionCriticalCount > 0
                        ? attentionCriticalCount
                        : null;

                    return (
                      <Link
                        key={item.id}
                        to={item.to}
                        aria-current={active ? "page" : undefined}
                        className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                          active
                            ? "bg-[#f2f4f7] text-[#101828]"
                            : "text-[#475467] hover:bg-[#f9fafb] hover:text-[#101828]"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${active ? "text-[#1d4ed8]" : "text-[#667085]"}`}
                            aria-hidden="true"
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {badgeCount !== null && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums leading-none ${
                              item.id === "incidents"
                                ? "bg-[#fef3f2] text-[#b42318] border border-[#fecdca]"
                                : "bg-[#f2f4f7] text-[#344054] border border-[#e4e7ec]"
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

      {/* Bottom Help & User Profile footer */}
      <div className="border-t border-[#eaecf0] p-2.5 space-y-1.5 shrink-0">
        <button
          type="button"
          onClick={onOpenHelp}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-[#475467] hover:bg-[#f9fafb] hover:text-[#101828]"
        >
          <HelpCircle className="h-4 w-4 text-[#667085] shrink-0" aria-hidden="true" />
          <span>Help &amp; Support</span>
        </button>

        {session && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-[#eaecf0] bg-[#f9fafb] px-2.5 py-2">
            <Link to="/settings" className="flex items-center gap-2 min-w-0 flex-1 group">
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e0eaff] text-[#1d4ed8] text-[11px] font-semibold"
                aria-hidden="true"
              >
                {initialsFor(session.subject)}
              </span>
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[#101828] truncate group-hover:underline">
                  {session.subject} ({session.role})
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-[#667085] truncate">
                  <span className="truncate">
                    {session.mfa_verified
                      ? session.synthetic_demo_mfa
                        ? "Synthetic demo MFA"
                        : "MFA verified"
                      : "Session active"}
                  </span>
                  {session.mfa_verified && (
                    <span
                      title={session.synthetic_demo_mfa ? "Synthetic demo MFA" : "MFA verified"}
                      className="inline-flex items-center text-[#067647]"
                    >
                      <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                    </span>
                  )}
                </div>
              </div>
            </Link>
            <button
              type="button"
              aria-label="Sign out"
              title="Sign out"
              onClick={onLogout}
              className="rounded-md p-1 text-[#667085] hover:bg-white hover:text-[#101828]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
