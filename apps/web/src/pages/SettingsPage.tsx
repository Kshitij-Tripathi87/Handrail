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
import { OrgOidcSettingsCard } from "../components/settings/OrgOidcSettingsCard";
import { canManageSecurity, canReadOrganization } from "../lib/rbac";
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

  const handleRevokeAllSessions = async () => {
    setBusy(true);
    setErr(null);
    try {
      await consoleApi.revokeAllSessions();
      onSessionChange(null);
      setMsg("Revoked all active sessions");
    } catch (error: unknown) {
      setErr(error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed to revoke sessions");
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
    <div className="space-y-6">
      <PageHeader
        title="Account & SSO Settings"
        subtitle="Session security, organization OIDC single sign-on, and outbound webhooks"
      />

      {msg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-[12.5px] text-status-danger">
          {err}
        </div>
      )}

      {session ? (
        <section className="console-card p-5 space-y-4 text-[13px]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-status-ok" />
              Active Operator Session
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={busy} onClick={() => void handleRevokeAllSessions()} className="btn-secondary">
                Sign out all devices
              </button>
              <button type="button" disabled={busy} onClick={() => void handleLogout()} className="btn-secondary">
                Sign Out
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">Authenticated subject</dt>
              <dd className="mt-1 font-mono font-semibold text-ink break-all">{session.subject}</dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">Authentication method</dt>
              <dd className="mt-1 font-medium text-ink">
                {session.auth_method === "oidc" ? "OIDC Single Sign-On (PKCE)" : "Local Development Session"}
              </dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">MFA assurance</dt>
              <dd className="mt-1 font-semibold text-ink">
                {session.synthetic_demo_mfa || (demoStatus?.enabled && session.mfa_verified)
                  ? "Synthetic demo MFA (non-production)"
                  : session.mfa_verified
                    ? "Verified via IdP"
                    : "Not verified"}
              </dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">Active tenant ID</dt>
              <dd className="mt-1 font-mono text-ink-secondary break-all">{session.tenant_id}</dd>
            </div>
          </dl>

          <div className="space-y-2">
            <div className="text-[12px] font-medium text-ink-secondary">Server-resolved roles</div>
            <div className="flex flex-wrap gap-2">
              {activeRoles.map((role) => {
                const def = getRoleDefinition(role);
                return (
                  <div key={role} className="rounded-lg border border-hairline bg-surface-subtle px-3 py-1.5 text-[12px]">
                    <span className="font-mono font-semibold text-ink">{role}</span>
                    {def && <span className="ml-2 text-ink-secondary">— {def.summary}</span>}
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
            <div className="rounded-xl border border-status-info-border bg-status-info-bg p-5 space-y-3">
              <h2 className="text-[14px] font-semibold text-ink">Single Sign-On (OIDC PKCE)</h2>
              <p className="text-[12px] text-ink-secondary">
                Authenticate via your configured OIDC identity provider.
              </p>
              <a href="/auth/oidc/start" className="btn-primary h-9 px-4">
                Sign In with OIDC
              </a>
            </div>
          )}

          {demoStatus?.enabled && demoStatus.personas.length > 0 && !authConfig?.production_mode && (
            <div className="console-card p-5 space-y-3 border-status-warn-border">
              <h2 className="text-[14px] font-semibold text-ink">
                Synthetic Demo Personas ({demoStatus.organization_name})
              </h2>
              <p className="text-[12px] text-ink-muted">
                Local synthetic identities against disposable local data
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {demoStatus.personas.map((p) => (
                  <button
                    key={`${p.tenant_id}:${p.username}`}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleQuickPersona(p.tenant_id, p.username, p.password)}
                    className="rounded-lg border border-hairline bg-surface-subtle p-3 text-left hover:border-accent-border hover:bg-surface-hover disabled:opacity-50 transition-colors"
                  >
                    <div className="text-[12.5px] font-semibold text-ink">{p.label}</div>
                    <div className="text-[11px] font-mono text-accent-ink mt-0.5">{p.role}</div>
                    <div className="text-[11px] text-ink-muted mt-1">{p.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {authConfig?.production_mode || authConfig?.local_login_enabled === false ? (
            <div className="console-card p-4 text-[12px] text-ink-secondary">
              Local password login is disabled in production mode. Use OIDC single sign-on above.
            </div>
          ) : (
            <form onSubmit={(e) => void handleLogin(e)} className="console-card p-5 space-y-3">
              <h2 className="text-[14px] font-semibold text-ink">Human Operator Sign-In (Local Dev Only)</h2>
              <input
                type="text"
                placeholder="Tenant UUID"
                value={tenantId}
                onChange={(e) => setTenantId(e.target.value)}
                required
                className="field-input font-mono"
              />
              <input
                type="text"
                placeholder="Username / External Subject"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="field-input"
              />
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="field-input"
              />
              <button type="submit" disabled={busy} className="btn-primary h-9 px-4">
                {busy ? "Signing in..." : "Sign In"}
              </button>
            </form>
          )}
        </div>
      )}

      {session && canReadOrganization(session) && <OrgOidcSettingsCard session={session} />}

      {session && canManageSecurity(session) && (
        <form onSubmit={(e) => void handleWebhook(e)} className="console-card p-5 space-y-3 max-w-md">
          <h2 className="text-[14px] font-semibold text-ink">Event Webhook Subscription (HTTPS / SSRF Guarded)</h2>
          <p className="text-[12px] text-ink-muted">
            Signing secrets are hashed at rest; private and link-local hosts are blocked in production.
          </p>
          <input
            type="url"
            placeholder="https://hooks.customer.example/handrail"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            required
            className="field-input font-mono"
          />
          <input
            type="password"
            placeholder="HMAC Signing Secret"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            required
            className="field-input"
          />
          <button type="submit" disabled={busy} className="btn-primary">
            {busy ? "Registering..." : "Register Webhook"}
          </button>
        </form>
      )}
    </div>
  );
}
