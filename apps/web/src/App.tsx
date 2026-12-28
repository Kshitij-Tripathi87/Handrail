import React, { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  Bot,
  Building2,
  CheckCircle2,
  Database,
  FileText,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { OnboardingGate } from "./OnboardingGate";
import { OrganizationPage } from "./OrganizationConsole";
import { StatusBadge } from "./components/StatusBadge";
import { isReadOnlyObserver } from "./lib/rbac";
import { OverviewPage } from "./pages/OverviewPage";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { ActionsPage } from "./pages/ActionsPage";
import { PoliciesPage } from "./pages/PoliciesPage";
import { SystemsPage } from "./pages/SystemsPage";
import { AgentsPage } from "./pages/AgentsPage";
import { EvaluationsPage } from "./pages/EvaluationsPage";
import { EvidencePage } from "./pages/EvidencePage";
import { SettingsPage } from "./pages/SettingsPage";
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

const NAV_ITEMS = [
  { to: "/", label: "Overview", icon: LayoutDashboard },
  { to: "/approvals", label: "Approvals", icon: ShieldCheck },
  { to: "/actions", label: "Actions", icon: Activity },
  { to: "/policies", label: "Policies", icon: Shield },
  { to: "/systems", label: "Systems", icon: Database },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/organization", label: "Organization", icon: Building2 },
  { to: "/evaluations", label: "Evaluations", icon: FlaskConical },
  { to: "/evidence", label: "Evidence", icon: FileText },
  { to: "/settings", label: "Settings", icon: KeyRound },
];

function NotFoundPage() {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-3">
      <h1 className="text-lg font-semibold text-slate-900">Page not found</h1>
      <p className="text-sm text-slate-600">The requested Handrail Console route does not exist.</p>
      <Link to="/" className="inline-block text-sm font-medium text-sky-700 hover:underline">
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

  const handleHeaderSwitch = async (tenantId: string) => {
    setSwitchError(null);
    try {
      await consoleApi.switchActiveOrganization(tenantId);
      const updated = await consoleApi.me();
      onSessionChange(updated);
      await onRefreshIdentity();
    } catch (e: unknown) {
      setSwitchError(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to switch organization");
    }
  };

  return (
    <div className="min-h-screen bg-[#f5f7fa] text-[#0f1c2e] flex flex-col overflow-x-hidden">
      <header className="min-h-14 border-b border-[#dce3ec] bg-white px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0 font-semibold text-[#0f1c2e]">
          <ShieldAlert className="w-5 h-5 text-[#0b5cad]" />
          <span>Handrail</span>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {session && isReadOnlyObserver(session)
              ? "SHADOW-ONLY OBSERVER"
              : demoStatus?.enabled
              ? "Synthetic Demo Console"
              : "Control Plane Console"}
          </span>
          {session && identityOrgs.length === 1 && identityOrgs[0]?.tenant_id === session.tenant_id && (
            <span className="text-sm">{identityOrgs[0].organization_name}</span>
          )}
          {session && identityOrgs.length > 1 && (
            <select
              aria-label="Active organization"
              value={session.tenant_id}
              onChange={(e) => void handleHeaderSwitch(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-normal text-slate-800"
            >
              {identityOrgs.map((org) => (
                <option key={org.tenant_id} value={org.tenant_id}>
                  {org.organization_name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-600">
          {session ? (
            <span className="inline-flex items-center gap-1 text-emerald-800 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="break-all">
                {session.subject} ({session.role})
              </span>
            </span>
          ) : unboundIdentity?.authenticated ? (
            <span className="inline-flex items-center gap-1 text-sky-800 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{unboundIdentity.subject} (select organization)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-800">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Unauthenticated
            </span>
          )}
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-w-0">
        <aside className="w-full md:w-56 border-b md:border-b-0 md:border-r border-[#dce3ec] bg-white p-3 sm:p-4">
          <nav aria-label="Main navigation" className="space-y-1">
            {NAV_ITEMS.filter((item) => item.to !== "/evaluations" || demoStatus?.enabled).map((item) => {
              const Icon = item.icon;
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium ${
                    active ? "bg-sky-50 text-[#0b5cad]" : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 p-4 sm:p-6 max-w-6xl">
          {switchError && (
            <div role="alert" className="mb-4 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {switchError}
            </div>
          )}
          {!session && unboundIdentity?.authenticated && location.pathname !== "/settings" ? (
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
              <Route path="/evaluations" element={demoStatus?.enabled ? <EvaluationsPage /> : <NotFoundPage />} />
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
