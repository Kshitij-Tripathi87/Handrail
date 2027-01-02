import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, LockKeyhole, Moon, Sun } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AuthConfigInfo,
  type DemoStatusInfo,
  type LocalAuthResponse,
  type SessionInfo,
} from "../api";
import { useTheme } from "../lib/theme";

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

function buildSafeOidcStartHref(pathname: string, search: string, orgSlug?: string): string {
  const params = new URLSearchParams();
  if (orgSlug && orgSlug.trim().length > 0) {
    params.set("org", orgSlug.trim().toLowerCase());
  }
  const candidate = `${pathname}${search}`;
  if (
    candidate.length > 1 &&
    candidate.length <= 256 &&
    candidate.startsWith("/") &&
    !candidate.startsWith("//") &&
    !candidate.startsWith("/auth/") &&
    !candidate.includes("\\")
  ) {
    params.set("return_to", candidate);
  }
  const qs = params.toString();
  return qs ? `/auth/oidc/start?${qs}` : "/auth/oidc/start";
}

export function SignInPage({
  demoStatus,
  onSessionChange,
  onRefreshIdentity,
}: {
  demoStatus: DemoStatusInfo | null;
  onSessionChange: (session: SessionInfo | null) => void;
  onRefreshIdentity?: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, toggleTheme } = useTheme();
  const [authConfig, setAuthConfig] = useState<AuthConfigInfo | null>(null);
  const [authConfigError, setAuthConfigError] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerConfirm, setRegisterConfirm] = useState("");
  const [localTab, setLocalTab] = useState<"signin" | "register">("signin");
  const [ssoEmail, setSsoEmail] = useState("");
  const [ssoDiscoverBusy, setSsoDiscoverBusy] = useState(false);
  const [discoveredOrgSlug, setDiscoveredOrgSlug] = useState<string | null>(null);
  const [ssoDiscoverNote, setSsoDiscoverNote] = useState<string | null>(null);
  const [busyPersona, setBusyPersona] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void consoleApi
      .authConfig()
      .then((config) => {
        if (active) {
          setAuthConfig(config);
          setAuthConfigError(null);
        }
      })
      .catch(() => {
        if (active) {
          setAuthConfig(null);
          setAuthConfigError("Could not reach the authentication service. Refresh to retry.");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!tenantId && demoStatus?.personas[0]?.tenant_id) {
      setTenantId(demoStatus.personas[0].tenant_id);
    }
  }, [demoStatus, tenantId]);

  const completeAuth = async (res: LocalAuthResponse) => {
    if (res.tenant_id && res.id && res.role) {
      onSessionChange({
        authenticated: true,
        id: res.id,
        tenant_id: res.tenant_id,
        role: res.role,
        roles: res.roles,
        permissions: res.permissions,
        mfa_verified: res.mfa_verified,
        synthetic_demo_mfa: res.synthetic_demo_mfa,
        auth_method: res.auth_method,
        subject: res.subject,
      });
      navigate("/", { replace: true });
      return;
    }
    if (onRefreshIdentity) {
      await onRefreshIdentity();
    }
    navigate("/", { replace: true });
  };

  const loginAs = async (key: string, orgTenantId: string, email: string, secret: string) => {
    setBusyPersona(key);
    setError(null);
    try {
      const session = await consoleApi.login(orgTenantId, email, secret);
      await completeAuth(session);
    } catch (err: unknown) {
      setError(
        err instanceof ConsoleApiError
          ? `[${err.code}] ${err.message}`
          : "Sign-in failed. Check the service connection and try again."
      );
    } finally {
      setBusyPersona(null);
    }
  };

  const submitManualLogin = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setManualBusy(true);
    setError(null);
    try {
      const session = await consoleApi.login(tenantId.trim() || undefined, username.trim(), password);
      await completeAuth(session);
    } catch (err: unknown) {
      setError(
        err instanceof ConsoleApiError
          ? `[${err.code}] ${err.message}`
          : "Sign-in failed. Check your credentials and try again."
      );
    } finally {
      setManualBusy(false);
    }
  };

  const submitLocalRegister = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (registerPassword !== registerConfirm) {
      setError("Passwords do not match.");
      return;
    }
    setManualBusy(true);
    setError(null);
    try {
      const res = await consoleApi.registerLocal(registerEmail.trim(), registerPassword);
      await completeAuth(res);
    } catch (err: unknown) {
      setError(
        err instanceof ConsoleApiError
          ? `[${err.code}] ${err.message}`
          : "Registration failed. Check the password requirements and try again."
      );
    } finally {
      setManualBusy(false);
    }
  };

  const submitSsoDiscover = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = ssoEmail.trim();
    if (!cleaned) return;
    setSsoDiscoverBusy(true);
    setDiscoveredOrgSlug(null);
    setSsoDiscoverNote(null);
    setError(null);
    try {
      const res = await consoleApi.discoverOrgOidc(cleaned);
      if (res.sso_enabled && res.org_slug) {
        setDiscoveredOrgSlug(res.org_slug);
      } else {
        setSsoDiscoverNote("No organization SSO provider is configured for that domain.");
      }
    } catch (err: unknown) {
      setError(
        err instanceof ConsoleApiError
          ? `[${err.code}] ${err.message}`
          : "Could not look up organization SSO provider."
      );
    } finally {
      setSsoDiscoverBusy(false);
    }
  };

  const canUseLocalLogin = authConfig?.local_login_enabled === true && authConfig.production_mode === false;
  const canUseLocalRegister = canUseLocalLogin && authConfig?.local_registration_enabled !== false;
  const personas = demoStatus?.enabled && canUseLocalLogin ? demoStatus.personas : [];
  const localPrimary = canUseLocalLogin && !authConfig?.oidc_enabled && personas.length === 0;
  const oidcHref = buildSafeOidcStartHref(location.pathname, location.search);

  return (
    <div className="min-h-screen bg-canvas text-ink flex flex-col">
      <header className="h-[56px] px-5 sm:px-8 flex items-center justify-between border-b border-hairline">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ink text-canvas">
            <HandrailMark className="h-4 w-4" />
          </span>
          <span className="text-[14px] font-semibold tracking-[-0.02em] text-ink">Handrail</span>
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
        >
          {theme === "dark" ? (
            <Sun className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          )}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-[420px] space-y-5">
          <div className="console-card p-6 sm:p-7 space-y-5">
            <div className="space-y-1">
              <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Sign in to Handrail</h1>
              <p className="text-[13px] text-ink-secondary">
                Govern, approve, and independently verify AI agent actions.
              </p>
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-[12.5px] text-status-danger">
                {error}
              </div>
            )}
            {authConfigError && (
              <div role="alert" className="rounded-lg border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-[12.5px] text-status-warn">
                {authConfigError}
              </div>
            )}

            {authConfig?.oidc_enabled ? (
              <a
                href={oidcHref}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-[13.5px] font-medium text-white transition-colors hover:bg-accent-hover"
              >
                <LockKeyhole className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span>Continue with Single Sign-On</span>
                <ArrowRight className="ml-auto h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              </a>
            ) : authConfig && !localPrimary ? (
              <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[12.5px] text-ink-secondary">
                Global Single Sign-On is not configured for this environment.
              </div>
            ) : authConfig || authConfigError ? null : (
              <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[12.5px] text-ink-muted">
                Checking sign-in methods…
              </div>
            )}

            {authConfig && !localPrimary && (
              <form onSubmit={(event) => void submitSsoDiscover(event)} className="space-y-2.5 pt-1">
                <label className="block text-[12px] font-medium text-ink-secondary">
                  Organization SSO by work email
                  <div className="mt-1 flex gap-2">
                    <input
                      type="email"
                      value={ssoEmail}
                      onChange={(event) => {
                        setSsoEmail(event.target.value);
                        setDiscoveredOrgSlug(null);
                        setSsoDiscoverNote(null);
                      }}
                      placeholder="you@company.com"
                      aria-label="Work email for organization SSO"
                      required
                      className="flex-1 min-w-0 rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                    />
                    <button
                      type="submit"
                      disabled={ssoDiscoverBusy}
                      className="shrink-0 rounded-lg border border-hairline bg-surface px-3 py-2 text-[12.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50 transition-colors"
                    >
                      {ssoDiscoverBusy ? "Checking…" : "Find SSO"}
                    </button>
                  </div>
                </label>

                {discoveredOrgSlug && (
                  <a
                    href={buildSafeOidcStartHref(location.pathname, location.search, discoveredOrgSlug)}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover"
                  >
                    <LockKeyhole className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                    <span>Continue with {discoveredOrgSlug} SSO</span>
                    <ArrowRight className="ml-auto h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                  </a>
                )}
                {ssoDiscoverNote && (
                  <p role="status" className="text-[12px] text-ink-muted">
                    {ssoDiscoverNote}
                  </p>
                )}
              </form>
            )}

            {personas.length > 0 && (
              <>
                <hr className="console-divider-dotted" />
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-ink">Demo identities</span>
                    <span className="text-ink-muted">Synthetic only</span>
                  </div>
                  <div className="space-y-1.5">
                    {personas.map((persona) => {
                      const busy = busyPersona === persona.username;
                      const anyBusy = busyPersona !== null || manualBusy;
                      return (
                        <button
                          key={`${persona.tenant_id}:${persona.username}`}
                          type="button"
                          disabled={anyBusy}
                          onClick={() => void loginAs(persona.username, persona.tenant_id, persona.username, persona.password)}
                          className="group flex w-full items-center justify-between gap-3 rounded-lg border border-hairline bg-surface-subtle px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-hover disabled:opacity-60"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-medium text-ink truncate">{persona.label}</span>
                              <span className="rounded bg-surface px-1.5 py-0.5 text-[10.5px] font-mono text-ink-muted border border-hairline">
                                {persona.role}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-ink-muted truncate">{persona.description}</div>
                          </div>
                          {busy ? (
                            <span className="text-[11.5px] text-accent-ink shrink-0">Signing in…</span>
                          ) : (
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ink-muted group-hover:text-ink transition-colors" strokeWidth={1.5} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {canUseLocalLogin &&
              (() => {
                const localFormBody = (
                  <>
                    {canUseLocalRegister && (
                      <div className="mt-3 inline-flex w-full rounded-lg border border-hairline bg-surface-subtle p-0.5 text-[12px]">
                        <button
                          type="button"
                          onClick={() => {
                            setLocalTab("signin");
                            setError(null);
                          }}
                          className={`flex-1 rounded-md py-1.5 font-medium transition-colors ${
                            localTab === "signin"
                              ? "bg-surface text-ink shadow-xs"
                              : "text-ink-muted hover:text-ink"
                          }`}
                        >
                          Sign in
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setLocalTab("register");
                            setError(null);
                          }}
                          className={`flex-1 rounded-md py-1.5 font-medium transition-colors ${
                            localTab === "register"
                              ? "bg-surface text-ink shadow-xs"
                              : "text-ink-muted hover:text-ink"
                          }`}
                        >
                          Create account
                        </button>
                      </div>
                    )}

                    {localTab === "signin" ? (
                      <form onSubmit={(event) => void submitManualLogin(event)} className="mt-3.5 space-y-3">
                        <label className="block text-[12px] font-medium text-ink-secondary">
                          Organisation / tenant ID
                          <input
                            value={tenantId}
                            onChange={(event) => setTenantId(event.target.value)}
                            className="mt-1 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                            placeholder="Optional for email accounts"
                          />
                        </label>
                        <label className="block text-[12px] font-medium text-ink-secondary">
                          Username or email
                          <input
                            value={username}
                            onChange={(event) => setUsername(event.target.value)}
                            autoComplete="username"
                            required
                            className="mt-1 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                            placeholder="operator@example.com"
                          />
                        </label>
                        <label className="block text-[12px] font-medium text-ink-secondary">
                          Password
                          <input
                            type="password"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            autoComplete="current-password"
                            required
                            className="mt-1 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                            placeholder="Password"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={manualBusy || busyPersona !== null}
                          className="w-full rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                        >
                          {manualBusy ? "Signing in…" : "Sign in"}
                        </button>
                      </form>
                    ) : (
                      <form onSubmit={(event) => void submitLocalRegister(event)} className="mt-3.5 space-y-3">
                        <label className="block text-[12px] font-medium text-ink-secondary">
                          Work email
                          <input
                            type="email"
                            value={registerEmail}
                            onChange={(event) => setRegisterEmail(event.target.value)}
                            autoComplete="email"
                            required
                            className="mt-1 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                            placeholder="you@company.com"
                          />
                        </label>
                        <label className="block text-[12px] font-medium text-ink-secondary">
                          Password
                          <input
                            type="password"
                            value={registerPassword}
                            onChange={(event) => setRegisterPassword(event.target.value)}
                            autoComplete="new-password"
                            minLength={12}
                            maxLength={128}
                            required
                            className="mt-1 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                            placeholder="12+ chars, upper, lower, number, symbol"
                          />
                        </label>
                        <label className="block text-[12px] font-medium text-ink-secondary">
                          Confirm password
                          <input
                            type="password"
                            value={registerConfirm}
                            onChange={(event) => setRegisterConfirm(event.target.value)}
                            autoComplete="new-password"
                            minLength={12}
                            maxLength={128}
                            required
                            className="mt-1 w-full rounded-lg border border-border-strong bg-surface-subtle px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
                            placeholder="Re-enter password"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={manualBusy || busyPersona !== null}
                          className="w-full rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                        >
                          {manualBusy ? "Creating account…" : "Create local account"}
                        </button>
                      </form>
                    )}
                  </>
                );

                return localPrimary ? (
                  <div className="space-y-3">{localFormBody}</div>
                ) : (
                  <details
                    open={manualOpen}
                    onToggle={(event) => setManualOpen(event.currentTarget.open)}
                    className="border-t border-dotted border-dotted-rule pt-4"
                  >
                    <summary className="cursor-pointer list-none flex items-center justify-between text-[12.5px] font-medium text-ink-secondary hover:text-ink">
                      <span>Use local credentials</span>
                      <span className="text-[11.5px] text-ink-muted">{manualOpen ? "Hide" : "Show"}</span>
                    </summary>
                    {localFormBody}
                  </details>
                );
              })()}

            {authConfig?.production_mode && (
              <p className="text-[11.5px] text-ink-muted">
                Federated identity provider required in production.
              </p>
            )}
          </div>

          {authConfig?.production_mode && (
            <div className="flex items-center justify-between px-1 text-[11.5px] text-ink-muted">
              <span>Shadow-only beta</span>
              <span>Gate G7 is disabled</span>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
