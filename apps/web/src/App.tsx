import React, { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Bot,
  Building2,
  CheckCircle2,
  CreditCard,
  Database,
  FileText,
  KeyRound,
  LayoutDashboard,
  Menu,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { OnboardingGate } from "./pages/OnboardingGate";
import { OrganizationPage } from "./pages/OrganizationPage";
import { StatusBadge } from "./components/StatusBadge";
import { isReadOnlyObserver } from "./lib/rbac";
import { OverviewPage } from "./pages/OverviewPage";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { ActionsPage } from "./pages/ActionsPage";
import { PoliciesPage } from "./pages/PoliciesPage";
import { SystemsPage } from "./pages/SystemsPage";
import { AgentsPage } from "./pages/AgentsPage";
import { EvidencePage } from "./pages/EvidencePage";
import { BillingPage } from "./pages/BillingPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignInPage } from "./pages/SignInPage";
import {
  consoleApi,
  ConsoleApiError,
  type DemoStatusInfo,
  type IdentityOrganizationInfo,
  type IdentitySessionInfo,
  type SessionInfo,
} from "./api";

export { StatusBadge };

interface AuthGateProps {
  session: SessionInfo | null;
  unboundIdentity: IdentitySessionInfo | null;
  identityOrgs: IdentityOrganizationInfo[];
  authChecked: boolean;
  demoStatus: DemoStatusInfo | null;
  onSessionChange: (s: SessionInfo | null) => void;
  onRefreshIdentity: () => Promise<void>;
  onRefreshDemo: () => Promise<void>;
}

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: "Operations" | "Governance" | "Infrastructure" | "Account";
  demoOnly?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { to: "/", label: "Overview", icon: LayoutDashboard, group: "Operations" },
  { to: "/approvals", label: "Approvals", icon: ShieldCheck, group: "Operations" },
  { to: "/actions", label: "Actions", icon: Activity, group: "Operations" },
  { to: "/policies", label: "Policies", icon: Shield, group: "Governance" },
  { to: "/evidence", label: "Evidence", icon: FileText, group: "Governance" },
  { to: "/systems", label: "Systems", icon: Database, group: "Infrastructure" },
  { to: "/agents", label: "Agents", icon: Bot, group: "Infrastructure" },
  { to: "/organization", label: "Organization", icon: Building2, group: "Account" },
  { to: "/billing", label: "Usage & Billing", icon: CreditCard, group: "Account" },
  { to: "/settings", label: "Settings", icon: KeyRound, group: "Account" },
];

const NAV_GROUPS: ReadonlyArray<NavItem["group"]> = ["Operations", "Governance", "Infrastructure", "Account"];

function NotFoundPage() {
  return (
    <div className="rounded-lg border border-[#dce3ec] bg-white p-6 space-y-3">
      <h1 className="text-lg font-semibold text-slate-900">Page not found</h1>
      <p className="text-sm text-slate-600">
        The requested Handrail Console route does not exist or is unavailable in this mode.
      </p>
      <Link to="/" className="inline-block text-sm font-medium text-[#0b5cad] hover:underline">
        Return to Overview
      </Link>
    </div>
  );
}

function ConsoleShell({
  session,
  unboundIdentity,
  identityOrgs,
  authChecked,
  demoStatus,
  onSessionChange,
  onRefreshIdentity,
  onRefreshDemo,
}: AuthGateProps) {
  const location = useLocation();
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Close mobile drawer on route navigation or Escape key
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileNavOpen]);

  const handleHeaderSwitch = async (tenantId: string) => {
    setSwitchError(null);
    setSwitching(true);
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const updated = await consoleApi.me();
      onSessionChange(updated);
      await onRefreshIdentity();
    } catch (e: unknown) {
      setSwitchError(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to switch organization");
    } finally {
      setSwitching(false);
    }
  };

  const activeOrg = session ? identityOrgs.find((o) => o.tenant_id === session.tenant_id) : undefined;
  const visibleNavItems = NAV_ITEMS.filter((item) => !item.demoOnly || demoStatus?.enabled);

  // The console is an authenticated workspace, not a public landing page.
  // Keep the signed-out experience focused and avoid exposing empty operator routes.
  if (!authChecked && !session && !unboundIdentity) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#071321] px-6 text-sm text-slate-300">
        Checking your secure Handrail session…
      </div>
    );
  }
  if (!session && !unboundIdentity) {
    return <SignInPage demoStatus={demoStatus} onSessionChange={onSessionChange} />;
  }

  return (
    <div className="min-h-screen bg-[#f5f7fa] text-[#0f1c2e] flex flex-col overflow-x-hidden">
      <header className="min-h-14 border-b border-[#dce3ec] bg-white px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            aria-label="Toggle navigation menu"
            aria-expanded={mobileNavOpen}
            aria-controls="handrail-sidebar-nav"
            onClick={() => setMobileNavOpen((v) => !v)}
            className="md:hidden inline-flex items-center justify-center rounded-md border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100"
          >
            {mobileNavOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>

          <Link to="/" className="inline-flex items-center gap-2 font-semibold text-[#0f1c2e] hover:opacity-90">
            <ShieldAlert className="w-5 h-5 text-[#0b5cad] shrink-0" />
            <span>Handrail</span>
          </Link>

          <span
            className={`rounded px-2 py-0.5 text-xs font-medium ${
              session && isReadOnlyObserver(session)
                ? "bg-sky-100 text-sky-900"
                : demoStatus?.enabled
                ? "bg-amber-100 text-amber-950"
                : "bg-slate-100 text-slate-700"
            }`}
          >
            {session && isReadOnlyObserver(session)
              ? "SHADOW-ONLY OBSERVER"
              : demoStatus?.enabled
              ? "Synthetic Demo Console"
              : "Control Plane Console"}
          </span>

          {session && identityOrgs.length === 1 && activeOrg && (
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-800 max-w-[180px] truncate">
              {activeOrg.organization_name}
            </span>
          )}

          {session && identityOrgs.length > 1 && (
            <select
              aria-label="Active organization"
              disabled={switching}
              value={session.tenant_id}
              onChange={(e) => void handleHeaderSwitch(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-800 max-w-[200px] disabled:opacity-60"
            >
              {identityOrgs.map((org) => (
                <option key={org.tenant_id} value={org.tenant_id}>
                  {org.organization_name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2.5 text-xs text-slate-600 min-w-0 max-w-full">
          {session ? (
            <Link
              to="/settings"
              className="inline-flex items-center gap-1.5 text-emerald-800 font-medium hover:underline min-w-0 max-w-full"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="truncate max-w-[240px] sm:max-w-none">
                {session.subject} ({session.role})
              </span>
            </Link>
          ) : unboundIdentity?.authenticated ? (
            <span className="inline-flex items-center gap-1 text-sky-800 font-medium min-w-0">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="truncate">{unboundIdentity.subject} (select organization)</span>
            </span>
          ) : (
            <Link to="/settings" className="inline-flex items-center gap-1 text-amber-800 font-medium hover:underline">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Unauthenticated</span>
            </Link>
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-w-0">
        <aside
          id="handrail-sidebar-nav"
          className={`${
            mobileNavOpen ? "block" : "hidden"
          } md:block w-full md:w-56 lg:w-60 shrink-0 border-b md:border-b-0 md:border-r border-[#dce3ec] bg-white px-3 py-3 sm:py-4`}
        >
          <nav aria-label="Main navigation" className="space-y-4">
            {NAV_GROUPS.map((groupName) => {
              const items = visibleNavItems.filter((item) => item.group === groupName);
              if (items.length === 0) return null;
              return (
                <div key={groupName} className="space-y-1">
                  <div className="px-3 text-[11px] font-medium text-[#516278]">{groupName}</div>
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active =
                      item.to === "/"
                        ? location.pathname === "/"
                        : location.pathname === item.to ||
                          (item.to === "/organization" && location.pathname === "/invitations/accept");
                    return (
                      <Link
                        key={item.to}
                        to={item.to}
                        aria-current={active ? "page" : undefined}
                        className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                          active
                            ? "bg-sky-50 text-[#0b5cad] ring-1 ring-inset ring-sky-200/80"
                            : "text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl w-full">
          {switchError && (
            <div role="alert" className="mb-4 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {switchError}
            </div>
          )}
          {!session && unboundIdentity?.authenticated ? (
            <OnboardingGate
              identity={unboundIdentity}
              onBound={(bound) => {
                onSessionChange(bound);
                void onRefreshIdentity();
              }}
              onLogout={() => {
                void consoleApi
                  .logout()
                  .then(() => {
                    onSessionChange(null);
                    void onRefreshIdentity();
                  })
                  .catch(() => {
                    onSessionChange(null);
                  });
              }}
            />
          ) : (
            /* Keyed by active tenant_id so switching organizations remounts every page
               and guarantees zero plaintext tokens or org state leak across tenants. */
            <Routes key={session?.tenant_id ?? "anon"}>
              <Route
                path="/"
                element={
                  <OverviewPage
                    session={session}
                    authChecked={authChecked}
                    demoStatus={demoStatus}
                    onRefreshDemo={onRefreshDemo}
                  />
                }
              />
              <Route
                path="/approvals"
                element={
                  <ApprovalsPage session={session} demoStatus={demoStatus} onRefreshDemo={onRefreshDemo} />
                }
              />
              <Route
                path="/actions"
                element={
                  <ActionsPage session={session} demoStatus={demoStatus} onRefreshDemo={onRefreshDemo} />
                }
              />
              <Route path="/policies" element={<PoliciesPage session={session} />} />
              <Route path="/systems" element={<SystemsPage session={session} />} />
              <Route path="/agents" element={<AgentsPage session={session} />} />
              <Route
                path="/organization"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route
                path="/invitations/accept"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route path="/billing" element={<BillingPage session={session} />} />
              <Route path="/evidence" element={<EvidencePage session={session} />} />
              <Route
                path="/settings"
                element={
                  <SettingsPage session={session} demoStatus={demoStatus} onSessionChange={onSessionChange} />
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          )}
        </main>
      </div>
    </div>
  );
}

export default function App({ initialEntries }: { initialEntries?: string[] } = {}) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [unboundIdentity, setUnboundIdentity] = useState<IdentitySessionInfo | null>(null);
  const [identityOrgs, setIdentityOrgs] = useState<IdentityOrganizationInfo[]>([]);
  const [authChecked, setAuthChecked] = useState(false);
  const [demoStatus, setDemoStatus] = useState<DemoStatusInfo | null>(null);

  const refreshDemo = useCallback(async () => {
    const status = await consoleApi.getDemoStatus();
    setDemoStatus(status);
  }, []);

  const refreshIdentity = useCallback(async () => {
    try {
      const s = await consoleApi.me();
      setSession(s);
      setUnboundIdentity(null);
      try {
        const discovered = await consoleApi.listIdentityOrganizations();
        setIdentityOrgs(Array.isArray(discovered.organizations) ? discovered.organizations : []);
      } catch {
        setIdentityOrgs([]);
      }
    } catch {
      setSession(null);
      setIdentityOrgs([]);
      try {
        const ident = await consoleApi.identity();
        setUnboundIdentity(ident.authenticated ? ident : null);
      } catch {
        setUnboundIdentity(null);
      }
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void refreshIdentity();
    void refreshDemo();
  }, [refreshIdentity, refreshDemo]);

  const handleSessionChange = (next: SessionInfo | null) => {
    setSession(next);
    if (next) {
      setUnboundIdentity(null);
      void consoleApi
        .listIdentityOrganizations()
        .then((d) => setIdentityOrgs(Array.isArray(d.organizations) ? d.organizations : []))
        .catch(() => setIdentityOrgs([]));
    } else {
      setIdentityOrgs([]);
      setUnboundIdentity(null);
    }
  };

  if (initialEntries) {
    return (
      <MemoryRouter initialEntries={initialEntries}>
        <ConsoleShell
          session={session}
          unboundIdentity={unboundIdentity}
          identityOrgs={identityOrgs}
          authChecked={authChecked}
          demoStatus={demoStatus}
          onSessionChange={handleSessionChange}
          onRefreshIdentity={refreshIdentity}
          onRefreshDemo={refreshDemo}
        />
      </MemoryRouter>
    );
  }

  return (
    <BrowserRouter>
      <ConsoleShell
        session={session}
        unboundIdentity={unboundIdentity}
        identityOrgs={identityOrgs}
        authChecked={authChecked}
        demoStatus={demoStatus}
        onSessionChange={handleSessionChange}
        onRefreshIdentity={refreshIdentity}
        onRefreshDemo={refreshDemo}
      />
    </BrowserRouter>
  );
}
