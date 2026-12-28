import React, { useEffect, useState } from "react";
import {
  consoleApi,
  ConsoleApiError,
  type AuthConfigInfo,
  type DemoStatusInfo,
  type SessionInfo,
} from "../api";
import { canManageSecurity } from "../lib/rbac";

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
    setErr(null);
    try {
      const s = await consoleApi.login(tenantId.trim(), username.trim(), password);
      onSessionChange(s);
      setMsg(`Signed in as ${s.subject} (${s.role})`);
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Login failed");
    }
  };

  const handleQuickPersona = async (tId: string, user: string, pw: string) => {
    setErr(null);
    try {
      const s = await consoleApi.login(tId, user, pw);
      onSessionChange(s);
      setMsg(`Signed in as ${s.subject} (${s.role})`);
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Demo sign-in failed");
    }
  };

  const handleLogout = async () => {
    setErr(null);
    try {
      await consoleApi.logout();
      onSessionChange(null);
      setMsg("Signed out");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Sign out failed");
    }
  };

  const handleWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await consoleApi.registerWebhook(webhookUrl.trim(), webhookSecret);
      setMsg(`Webhook registered: ${res.url}`);
      setWebhookUrl("");
      setWebhookSecret("");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed");
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Operator Settings</h1>
      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}

      {session ? (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm">
          <div>
            Signed in as <strong>{session.subject}</strong> — Role:{" "}
            <span className="font-mono">{(session.roles ?? [session.role]).join(", ")}</span> — MFA Assurance:{" "}
            <strong>
              {session.synthetic_demo_mfa || (demoStatus?.enabled && session.mfa_verified)
                ? "Synthetic demo MFA (non-production)"
                : session.mfa_verified
                ? "Verified via IdP"
                : "Not verified"}
            </strong>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign Out
          </button>
        </div>
      ) : (
        <div className="space-y-4 max-w-xl">
          {authConfig?.oidc_enabled && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-sky-900">Partner Single Sign-On (OIDC)</h2>
              <p className="text-xs text-sky-800">
                Authenticate via your configured OIDC identity provider for read-only shadow pilot access.
              </p>
              <a
                href="/auth/oidc/start"
                className="inline-block rounded bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
              >
                Sign In with OIDC
              </a>
            </div>
          )}

          {demoStatus?.enabled && demoStatus.personas.length > 0 && !authConfig?.production_mode && (
            <div className="rounded-lg border border-sky-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Synthetic Demo Personas ({demoStatus.organization_name})
              </h2>
              <p className="text-xs text-slate-600">
                Select a local demo identity to explore organization administration, human approval, or read-only shadow
                observation.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {demoStatus.personas.map((p) => (
                  <button
                    key={`${p.tenant_id}:${p.username}`}
                    type="button"
                    onClick={() => void handleQuickPersona(p.tenant_id, p.username, p.password)}
                    className="rounded-md border border-slate-200 bg-slate-50 p-3 text-left hover:border-sky-400 hover:bg-sky-50"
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
            <form onSubmit={(e) => void handleLogin(e)} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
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
              <button type="submit" className="rounded bg-sky-700 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-800">
                Sign In
              </button>
            </form>
          )}
        </div>
      )}

      {session && canManageSecurity(session) && (
        <form onSubmit={(e) => void handleWebhook(e)} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 max-w-md">
          <h2 className="text-sm font-semibold text-slate-800">Event Webhook Subscription (HTTPS / SSRF Guarded)</h2>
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
          <button type="submit" className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50">
            Register Webhook
          </button>
        </form>
      )}
    </div>
  );
}
