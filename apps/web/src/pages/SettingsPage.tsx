import React, { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { PageHeader } from "../components/ui/ConsolePrimitives";
import {
  consoleApi,
  ConsoleApiError,
  type AuthConfigInfo,
  type DemoStatusInfo,
  type SessionInfo,
} from "../api";
import { DeploymentBoundaryBanner } from "../components/DeploymentBoundaryBanner";
import { canManageSecurity } from "../lib/rbac";
import { getRoleDefinition } from "../lib/roles";

export function SettingsPage({
  session,
  demoStatus,
  onSessionChange,
}: {
  session: SessionInfo | null;
  demoStatus: DemoStatusInfo | null;
  onSessionChange: (s: SessionInfo | null) => void;
}) {
  const [tenantId, setTenantId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [authConfig, setAuthConfig] = useState<AuthConfigInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void consoleApi
      .authConfig()
      .then(setAuthConfig)
      .catch(() => setAuthConfig(null));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const s = await consoleApi.login(tenantId.trim() || undefined, username.trim(), password);
      if (s.id && s.tenant_id && s.role) {
        onSessionChange({
          authenticated: true,
          id: s.id,
          tenant_id: s.tenant_id,
          role: s.role,
          roles: s.roles,
          permissions: s.permissions,
          mfa_verified: s.mfa_verified,
          synthetic_demo_mfa: s.synthetic_demo_mfa,
          auth_method: s.auth_method,
          subject: s.subject,
        });
        setMsg(`Signed in as ${s.subject} (${s.role})`);
      } else {
        onSessionChange(null);
        setMsg(`Signed in as ${s.subject} — select or create an organization to continue.`);
      }
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Login failed");
    } finally {
      setBusy(false);
    }
  };

  const handleQuickPersona = async (tId: string, user: string, pw: string) => {
    setBusy(true);
    setErr(null);
    try {
      const s = await consoleApi.login(tId, user, pw);
      if (s.id && s.tenant_id && s.role) {
        onSessionChange({
          authenticated: true,
          id: s.id,
          tenant_id: s.tenant_id,
          role: s.role,
          roles: s.roles,
          permissions: s.permissions,
          mfa_verified: s.mfa_verified,
          synthetic_demo_mfa: s.synthetic_demo_mfa,
          auth_method: s.auth_method,
          subject: s.subject,
        });
        setMsg(`Signed in as ${s.subject} (${s.role})`);
      }
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Demo sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setErr(null);
    try {
      await consoleApi.logout();
      onSessionChange(null);
      setMsg("Signed out");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Sign out failed");
    } finally {
      setBusy(false);
    }
  };

  const handleWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const res = await consoleApi.registerWebhook(webhookUrl.trim(), webhookSecret);
      setMsg(`Webhook registered: ${res.url}`);
      setWebhookUrl("");
      setWebhookSecret("");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const activeRoles = session ? session.roles ?? [session.role] : [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Settings"
        subtitle="Manage your authenticated session, inspect MFA assurance and server-resolved roles, and configure SSRF-guarded outbound webhooks."
      />

      {msg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {err}
        </div>
      )}

      {session ? (
        <section className="console-card p-5 space-y-4 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              Active Operator Session
            </h2>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleLogout()}
              className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Sign Out
            </button>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Authenticated subject</dt>
              <dd className="mt-1 font-mono font-semibold text-slate-900 break-all">{session.subject}</dd>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Authentication method</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {session.auth_method === "oidc" ? "OIDC Single Sign-On (PKCE)" : "Local Development Session"}
              </dd>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">MFA assurance</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {session.synthetic_demo_mfa || (demoStatus?.enabled && session.mfa_verified)
                  ? "Synthetic demo MFA (non-production)"
                  : session.mfa_verified
                  ? "Verified via IdP"
                  : "Not verified"}
              </dd>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Active tenant ID</dt>
              <dd className="mt-1 font-mono text-slate-800 break-all">{session.tenant_id}</dd>
            </div>
          </dl>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-700">Server-resolved roles</div>
            <div className="flex flex-wrap gap-2">
              {activeRoles.map((role) => {
                const def = getRoleDefinition(role);
                return (
                  <div key={role} className="rounded border border-slate-200 bg-white px-3 py-1.5 text-xs">
                    <span className="font-mono font-semibold text-slate-900">{role}</span>
                    {def && <span className="ml-2 text-slate-600">— {def.summary}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      ) : (
        <div className="space-y-4 max-w-2xl">
          <DeploymentBoundaryBanner defaultExpanded isDemo={Boolean(demoStatus?.enabled)} />

          {authConfig?.oidc_enabled && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-sky-900">Single Sign-On (OIDC PKCE)</h2>
              <p className="text-xs text-sky-800">
                Authenticate via your configured OIDC identity provider. First-time users are guided through selecting
                an organization, accepting an invitation, or provisioning a shadow-only organization.
              </p>
              <a
                href="/auth/oidc/start"
                className="inline-block rounded bg-[#0b5cad] px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
              >
                Sign In with OIDC
              </a>
            </div>
          )}

          {demoStatus?.enabled && demoStatus.personas.length > 0 && !authConfig?.production_mode && (
            <div className="rounded-lg border border-amber-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Synthetic Demo Personas ({demoStatus.organization_name})
              </h2>
              <p className="text-xs text-slate-600">
                Select a local synthetic identity to explore organization administration, human approval, or read-only
                shadow observation against disposable local data.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {demoStatus.personas.map((p) => (
                  <button
                    key={`${p.tenant_id}:${p.username}`}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleQuickPersona(p.tenant_id, p.username, p.password)}
                    className="rounded-md border border-slate-200 bg-slate-50 p-3 text-left hover:border-sky-400 hover:bg-sky-50 disabled:opacity-50"
                  >
                    <div className="text-xs font-semibold text-slate-900">{p.label}</div>
                    <div className="text-[11px] font-mono text-sky-800 mt-0.5">{p.role}</div>
                    <div className="text-[11px] text-slate-600 mt-1">{p.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {authConfig?.production_mode || authConfig?.local_login_enabled === false ? (
            <div className="rounded border border-slate-200 bg-white p-4 text-xs text-slate-600">
              Local password login is disabled in production mode. Use OIDC single sign-on above.
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleLogin(e)}
              className="rounded-lg border border-[#dce3ec] bg-white p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-800">Human Operator Sign-In (Local Dev Only)</h2>
              <input
                type="text"
                placeholder="Tenant UUID"
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <input
                type="text"
                placeholder="Username / External Subject"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded bg-[#0b5cad] px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50"
              >
                {busy ? "Signing in..." : "Sign In"}
              </button>
            </form>
          )}
        </div>
      )}

      {session && canManageSecurity(session) && (
        <form
          onSubmit={(e) => void handleWebhook(e)}
          className="console-card p-5 space-y-3 max-w-md"
        >
          <h2 className="text-sm font-semibold text-slate-800">Event Webhook Subscription (HTTPS / SSRF Guarded)</h2>
          <p className="text-xs text-slate-600">
            Webhook signing secrets are stored hashed and never returned again. Private/link-local addresses are blocked
            in production.
          </p>
          <input
            type="url"
            placeholder="https://hooks.customer.example/handrail"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            required
            className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            placeholder="HMAC Signing Secret"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            required
            className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {busy ? "Registering..." : "Register Webhook"}
          </button>
        </form>
      )}
    </div>
  );
}
