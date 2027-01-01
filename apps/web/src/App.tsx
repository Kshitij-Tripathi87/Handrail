import React, { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { OnboardingGate } from "./pages/OnboardingGate";
import { OrganizationPage } from "./pages/OrganizationPage";
import { StatusBadge } from "./components/StatusBadge";
import { Sidebar } from "./components/shell/Sidebar";
import { TopBar } from "./components/shell/TopBar";
import { CommandPalette } from "./components/shell/CommandPalette";
import { HelpDrawer } from "./components/shell/HelpDrawer";
import { matchNavItem } from "./components/shell/navConfig";
import { RouteSubTabs } from "./components/ui/ConsolePrimitives";
import { OverviewPage } from "./pages/OverviewPage";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { ActionsPage } from "./pages/ActionsPage";
import { ActivityPage } from "./pages/ActivityPage";
import { AlertsPage } from "./pages/AlertsPage";
import { IncidentsPage } from "./pages/IncidentsPage";
import { RecoveryPage } from "./pages/RecoveryPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { PoliciesPage } from "./pages/PoliciesPage";
import { SystemsPage } from "./pages/SystemsPage";
import { AgentsPage } from "./pages/AgentsPage";
import { EvidencePage } from "./pages/EvidencePage";
import { BillingPage } from "./pages/BillingPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignInPage } from "./pages/SignInPage";
import { ThemeProvider } from "./lib/theme";
import {
  consoleApi,
  ConsoleApiError,
  type ConsoleAttentionResponse,
  type DemoStatusInfo,
  type EnvironmentInfo,
  type IdentityOrganizationInfo,
  type IdentitySessionInfo,
  type SessionInfo,
} from "./api";

export { StatusBadge };

const RAIL_STORAGE_KEY = "handrail.console.sidebar_collapsed";

function readInitialRailCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(RAIL_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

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

function NotFoundPage() {
  return (
    <div className="console-card p-6 space-y-3">
      <h1 className="text-lg font-semibold text-ink">Page not found</h1>
      <p className="text-[13px] text-ink-secondary">
        The requested Handrail Console route does not exist or is unavailable in this mode.
      </p>
      <Link to="/" className="inline-block text-[13px] font-medium text-accent-ink hover:underline">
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
  const [railCollapsed, setRailCollapsed] = useState<boolean>(readInitialRailCollapsed);
  const [searchOpen, setSearchOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  // Active tenant-scoped shell state — explicitly reset on every tenant change
  const [environments, setEnvironments] = useState<EnvironmentInfo[]>([]);
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<string>("ALL");
  const [attention, setAttention] = useState<ConsoleAttentionResponse | null>(null);

  const activeTenantId = session?.tenant_id ?? null;

  const toggleRail = useCallback(() => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RAIL_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  }, []);

  // Reset tenant-scoped environment selection, cached envs, and attention signals whenever tenant changes
  useEffect(() => {
    setEnvironments([]);
    setSelectedEnvironmentId("ALL");
    setAttention(null);
    setSearchOpen(false);
  }, [activeTenantId]);

  const refreshShellContext = useCallback(async () => {
    if (!session) {
      setEnvironments([]);
      setAttention(null);
      return;
    }
    const envIdForAttention = selectedEnvironmentId === "ALL" ? undefined : selectedEnvironmentId;
    const [envRes, attRes] = await Promise.all([
      consoleApi.listEnvironments().catch(() => null),
      consoleApi.getConsoleAttention(envIdForAttention).catch(() => null),
    ]);
    if (envRes && Array.isArray(envRes.environments)) {
      setEnvironments(envRes.environments);
      if (
        selectedEnvironmentId !== "ALL" &&
        !envRes.environments.some((e) => e.id === selectedEnvironmentId)
      ) {
        setSelectedEnvironmentId("ALL");
      }
    }
    if (attRes && attRes.schema_version === 1) {
      setAttention(attRes);
    } else {
      setAttention(null);
    }
  }, [session, selectedEnvironmentId]);

  useEffect(() => {
    void refreshShellContext();
  }, [refreshShellContext]);

  // Close mobile drawer on route navigation
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname, location.search]);

  // Global keyboard shortcuts: Cmd/Ctrl+K for command search, Esc for mobile drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && session) {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === "Escape" && mobileNavOpen) {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileNavOpen, session]);

  const handleHeaderSwitch = async (tenantId: string) => {
    setSwitchError(null);
    setSwitching(true);
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const updated = await consoleApi.me();
      setEnvironments([]);
      setSelectedEnvironmentId("ALL");
      setAttention(null);
      onSessionChange(updated);
      await onRefreshIdentity();
    } catch (e: unknown) {
      setSwitchError(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to switch organization");
    } finally {
      setSwitching(false);
    }
  };

  const handleLogout = () => {
    void consoleApi
      .logout()
      .then(() => {
        setEnvironments([]);
        setSelectedEnvironmentId("ALL");
        setAttention(null);
        onSessionChange(null);
        void onRefreshIdentity();
      })
      .catch(() => {
        onSessionChange(null);
      });
  };

  const activeOrg = session ? identityOrgs.find((o) => o.tenant_id === session.tenant_id) : undefined;
  const activeNav = matchNavItem(location.pathname);

  // Keep the signed-out experience focused without exposing empty operator routes.
  if (!authChecked && !session && !unboundIdentity) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-6 text-[13px] text-ink-secondary">
        Checking your Handrail session…
      </div>
    );
  }
  if (!session && !unboundIdentity) {
    return (
      <SignInPage
        demoStatus={demoStatus}
        onSessionChange={onSessionChange}
        onRefreshIdentity={onRefreshIdentity}
      />
    );
  }

  return (
    <div className="min-h-screen bg-canvas text-ink flex flex-col md:flex-row overflow-x-hidden">
      <Sidebar
        session={session}
        activeOrg={activeOrg}
        demoStatus={demoStatus}
        mobileOpen={mobileNavOpen}
        railCollapsed={railCollapsed}
        onToggleRail={toggleRail}
        pendingApprovalsCount={attention ? attention.pending_approvals_count : null}
        attentionCriticalCount={attention ? attention.critical_count : null}
        onOpenHelp={() => setHelpOpen(true)}
        onLogout={handleLogout}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          session={session}
          unboundIdentity={unboundIdentity}
          identityOrgs={identityOrgs}
          environments={environments}
          selectedEnvironmentId={selectedEnvironmentId}
          onSelectEnvironment={setSelectedEnvironmentId}
          switchingOrg={switching}
          onSwitchOrg={(tid) => void handleHeaderSwitch(tid)}
          demoStatus={demoStatus}
          mobileNavOpen={mobileNavOpen}
          onToggleMobileNav={() => setMobileNavOpen((v) => !v)}
          attention={attention}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenHelp={() => setHelpOpen(true)}
        />

        <main className="flex-1 min-w-0 px-4 py-6 sm:px-6 lg:px-8 max-w-[1440px] w-full mx-auto">
          {switchError && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-status-danger-border bg-status-danger-bg px-4 py-2.5 text-[12.5px] text-status-danger"
            >
              {switchError}
            </div>
          )}

          {session && activeNav?.subTabs && (
            <RouteSubTabs tabs={activeNav.subTabs} ariaLabel={`${activeNav.label} views`} />
          )}

          {!session && unboundIdentity?.authenticated ? (
            <OnboardingGate
              identity={unboundIdentity}
              onBound={(bound) => {
                onSessionChange(bound);
                void onRefreshIdentity();
              }}
              onLogout={handleLogout}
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
                    activeEnvironmentId={selectedEnvironmentId}
                    onSelectEnvironment={setSelectedEnvironmentId}
                    onRefreshDemo={onRefreshDemo}
                    onRefreshShell={refreshShellContext}
                  />
                }
              />
              <Route
                path="/approvals"
                element={
                  <ApprovalsPage
                    session={session}
                    demoStatus={demoStatus}
                    activeEnvironmentId={selectedEnvironmentId}
                    onRefreshDemo={onRefreshDemo}
                  />
                }
              />
              <Route
                path="/actions"
                element={
                  <ActionsPage
                    session={session}
                    demoStatus={demoStatus}
                    activeEnvironmentId={selectedEnvironmentId}
                    onRefreshDemo={onRefreshDemo}
                  />
                }
              />
              <Route
                path="/proposals"
                element={
                  <ActionsPage
                    session={session}
                    demoStatus={demoStatus}
                    activeEnvironmentId={selectedEnvironmentId}
                    onRefreshDemo={onRefreshDemo}
                  />
                }
              />
              <Route
                path="/alerts"
                element={<AlertsPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/incidents"
                element={<IncidentsPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/recovery"
                element={<RecoveryPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/activity"
                element={
                  <ActivityPage
                    session={session}
                    activeEnvironmentId={selectedEnvironmentId}
                    environments={environments}
                  />
                }
              />
              <Route
                path="/policies"
                element={<PoliciesPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/systems"
                element={<SystemsPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/agents"
                element={<AgentsPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/integrations"
                element={<IntegrationsPage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
              <Route
                path="/organization"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route
                path="/team"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route
                path="/invitations/accept"
                element={<OrganizationPage session={session} onSessionChange={onSessionChange} />}
              />
              <Route path="/billing" element={<BillingPage session={session} />} />
              <Route
                path="/evidence"
                element={<EvidencePage session={session} activeEnvironmentId={selectedEnvironmentId} />}
              />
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

      <CommandPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        environments={environments}
        onSelectEnvironment={setSelectedEnvironmentId}
      />
      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} />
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

  const shell = (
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
  );

  return (
    <ThemeProvider>
      {initialEntries ? <MemoryRouter initialEntries={initialEntries}>{shell}</MemoryRouter> : <BrowserRouter>{shell}</BrowserRouter>}
    </ThemeProvider>
  );
}
