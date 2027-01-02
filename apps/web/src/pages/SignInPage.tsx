import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Building2,
  Check,
  Eye,
  EyeOff,
  LockKeyhole,
  Moon,
  Sun,
} from "lucide-react";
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

function resolvePostAuthDestination(pathname: string, search: string): string {
  const candidate = `${pathname}${search}`;
  if (
    candidate.length > 1 &&
    candidate.length <= 256 &&
    candidate.startsWith("/") &&
    !candidate.startsWith("//") &&
    !candidate.startsWith("/auth/") &&
    !candidate.startsWith("/login") &&
    !candidate.startsWith("/signin") &&
    !candidate.startsWith("/signup") &&
    !candidate.includes("\\")
  ) {
    return candidate;
  }
  return "/";
}

function formatAuthError(err: unknown, fallback: string): { message: string; code?: string } {
  if (err instanceof ConsoleApiError) {
    if (err.code === "UNAUTHENTICATED") {
      return { message: "Incorrect email or password. Check your credentials and try again.", code: err.code };
    }
    if (err.code === "STATE_CONFLICT") {
      return { message: "An account with this email already exists.", code: err.code };
    }
    if (err.code === "RATE_LIMITED") {
      return { message: "Too many attempts. Wait a minute before trying again.", code: err.code };
    }
    return { message: err.message, code: err.code };
  }
  return { message: fallback };
}

interface PasswordChecks {
  length: boolean;
  caseMix: boolean;
  digit: boolean;
  symbol: boolean;
  noEmailLocal: boolean;
}

function evaluatePassword(email: string, password: string): PasswordChecks {
  const localPart = email.split("@")[0]?.trim().toLowerCase() ?? "";
  return {
    length: password.length >= 12 && password.length <= 128,
    caseMix: /[A-Z]/.test(password) && /[a-z]/.test(password),
    digit: /[0-9]/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
    noEmailLocal: localPart.length < 3 || !password.toLowerCase().includes(localPart),
  };
}

const PROTOCOL_STAGES = [
  { step: "01", label: "Propose", detail: "Agents submit typed intents via MCP or SDK" },
  { step: "02", label: "Policy", detail: "Deny-by-default Ed25519 rules evaluate scope" },
  { step: "03", label: "Approve", detail: "Reviewers sign exact redacted diffs with MFA" },
  { step: "04", label: "Verify", detail: "Outbound Edge executes and proves target readback" },
] as const;

type AuthMode = "signin" | "register" | "sso";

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
  const [healthOk, setHealthOk] = useState<boolean | null>(null);

  const [mode, setMode] = useState<AuthMode>("signin");
  const [tenantId, setTenantId] = useState("");
  const [showTenantField, setShowTenantField] = useState(false);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showSignInPass, setShowSignInPass] = useState(false);
  const [inlineSsoSlug, setInlineSsoSlug] = useState<string | null>(null);

  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerConfirm, setRegisterConfirm] = useState("");
  const [showRegPass, setShowRegPass] = useState(false);
  const [showRegConfirm, setShowRegConfirm] = useState(false);

  const [ssoIdentifier, setSsoIdentifier] = useState("");
  const [ssoDiscoverBusy, setSsoDiscoverBusy] = useState(false);
  const [discoveredOrgSlug, setDiscoveredOrgSlug] = useState<string | null>(null);
  const [ssoDiscoverNote, setSsoDiscoverNote] = useState<string | null>(null);

  const [busyPersona, setBusyPersona] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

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
    void consoleApi
      .health()
      .then((h) => {
        if (active) setHealthOk(h.status === "ok");
      })
      .catch(() => {
        if (active) setHealthOk(false);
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

  const passwordChecks = useMemo(
    () => evaluatePassword(registerEmail, registerPassword),
    [registerEmail, registerPassword]
  );
  const allPasswordChecksPass =
    passwordChecks.length &&
    passwordChecks.caseMix &&
    passwordChecks.digit &&
    passwordChecks.symbol &&
    passwordChecks.noEmailLocal;
  const passwordsMatch = registerConfirm.length === 0 || registerPassword === registerConfirm;

  const completeAuth = async (res: LocalAuthResponse) => {
    const dest = resolvePostAuthDestination(location.pathname, location.search);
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
      navigate(dest, { replace: true });
      return;
    }
    if (onRefreshIdentity) {
      await onRefreshIdentity();
    }
    navigate(dest, { replace: true });
  };

  const loginAs = async (key: string, orgTenantId: string, email: string, secret: string) => {
    setBusyPersona(key);
    setError(null);
    try {
      const session = await consoleApi.login(orgTenantId, email, secret);
      await completeAuth(session);
    } catch (err: unknown) {
      setError(formatAuthError(err, "Sign-in failed. Check the service connection and try again."));
    } finally {
      setBusyPersona(null);
    }
  };

  const checkInlineEmailSso = async (rawEmail: string) => {
    const cleaned = rawEmail.trim().toLowerCase();
    if (!cleaned.includes("@") || cleaned.length < 5) {
      setInlineSsoSlug(null);
      return;
    }
    try {
      const res = await consoleApi.discoverOrgOidc(cleaned);
      setInlineSsoSlug(res.sso_enabled && res.org_slug ? res.org_slug : null);
    } catch {
      setInlineSsoSlug(null);
    }
  };

  const submitManualLogin = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const session = await consoleApi.login(
        showTenantField && tenantId.trim().length > 0 ? tenantId.trim() : undefined,
        username.trim(),
        password
      );
      await completeAuth(session);
    } catch (err: unknown) {
      setError(formatAuthError(err, "Sign-in failed. Check your credentials and try again."));
    } finally {
      setSubmitting(false);
    }
  };

  const submitLocalRegister = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!allPasswordChecksPass) {
      setError({ message: "Password does not meet all security requirements below." });
      return;
    }
    if (registerPassword !== registerConfirm) {
      setError({ message: "Passwords do not match." });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await consoleApi.registerLocal(registerEmail.trim(), registerPassword);
      await completeAuth(res);
    } catch (err: unknown) {
      setError(formatAuthError(err, "Could not create account. Check the password requirements and try again."));
    } finally {
      setSubmitting(false);
    }
  };

  const submitSsoDiscover = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = ssoIdentifier.trim();
    if (!cleaned) return;
    setSsoDiscoverBusy(true);
    setDiscoveredOrgSlug(null);
    setSsoDiscoverNote(null);
    setError(null);
    try {
      const res = cleaned.includes("@")
        ? await consoleApi.discoverOrgOidc(cleaned)
        : await consoleApi.discoverOrgOidcBySlug(cleaned);
      if (res.sso_enabled && res.org_slug) {
        setDiscoveredOrgSlug(res.org_slug);
      } else {
        setSsoDiscoverNote("No organization SSO provider is configured for that domain.");
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, "Could not look up organization SSO provider."));
    } finally {
      setSsoDiscoverBusy(false);
    }
  };

  const canUseLocalLogin = authConfig?.local_login_enabled === true && authConfig.production_mode === false;
  const canUseLocalRegister = canUseLocalLogin && authConfig?.local_registration_enabled !== false;
  const personas = demoStatus?.enabled && canUseLocalLogin ? demoStatus.personas : [];
  const oidcHref = buildSafeOidcStartHref(location.pathname, location.search);

  const headingText =
    mode === "register" && canUseLocalRegister
      ? "Create your account"
      : mode === "sso" && canUseLocalLogin
      ? "Sign in with SSO"
      : "Sign in to Handrail";

  const subheadingText =
    mode === "register" && canUseLocalRegister
      ? "Set up your operator account to create or join an organization"
      : mode === "sso" && canUseLocalLogin
      ? "Authenticate through your organization OIDC identity provider"
      : "Govern, approve, and independently verify AI agent actions";

  return (
    <div className="min-h-screen bg-canvas text-ink grid grid-cols-1 lg:grid-cols-12">
      {/* Left Architectural Rail (Desktop) */}
      <aside className="hidden lg:flex lg:col-span-5 flex-col justify-between border-r border-hairline bg-sidebar p-10">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink text-canvas">
              <HandrailMark className="h-4 w-4" />
            </span>
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">Handrail</span>
          </div>
          {healthOk !== null && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-ink-muted">
              <span
                className={`h-1.5 w-1.5 rounded-full ${healthOk ? "bg-status-ok" : "bg-status-danger"}`}
                aria-hidden="true"
              />
              {healthOk ? "Control plane ok" : "Offline"}
            </span>
          )}
        </div>

        <div className="space-y-8 max-w-[380px]">
          <div className="space-y-2.5">
            <h2 className="text-[24px] font-medium tracking-[-0.025em] leading-[1.2] text-ink">
              Execution control for autonomous agents
            </h2>
            <p className="text-[13.5px] leading-relaxed text-ink-secondary">
              Every state-changing operation passes through deterministic policy evaluation, MFA-bound human approval, and outbound Edge readback.
            </p>
          </div>

          <ol className="divide-y divide-hairline rounded-xl border border-hairline bg-surface">
            {PROTOCOL_STAGES.map((item) => (
              <li key={item.step} className="flex items-start gap-3.5 px-4 py-3.5">
                <span className="font-mono text-[11px] font-medium text-ink-muted tabular-nums pt-0.5 shrink-0">
                  {item.step}
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink leading-snug">{item.label}</div>
                  <div className="text-[12px] text-ink-muted leading-snug mt-0.5">{item.detail}</div>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="flex items-center justify-between text-[11.5px] font-mono text-ink-muted">
          <span>OIDC PKCE S256 · Ed25519</span>
          <span>Outbound-only Edge</span>
        </div>
      </aside>

      {/* Right Focused Auth Surface */}
      <div className="lg:col-span-7 flex flex-col min-h-screen">
        <header className="h-[56px] px-6 sm:px-8 flex items-center justify-between lg:justify-end">
          <div className="flex lg:hidden items-center gap-2.5">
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

        <main className="flex-1 flex items-center justify-center px-6 py-8 sm:px-10">
          <div className="w-full max-w-[400px] min-h-[460px] space-y-6">
            <div className="space-y-1.5">
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">{headingText}</h1>
              <p className="text-[13px] text-ink-secondary">{subheadingText}</p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-3 text-[12.5px] text-status-danger space-y-2"
              >
                <div>{error.message}</div>
                {error.code === "STATE_CONFLICT" && mode === "register" && (
                  <button
                    type="button"
                    onClick={() => {
                      setUsername(registerEmail.trim());
                      setMode("signin");
                      setError(null);
                    }}
                    className="inline-flex items-center gap-1 font-medium underline hover:opacity-90"
                  >
                    Sign in with {registerEmail.trim() || "this email"}
                    <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            )}

            {authConfigError && (
              <div
                role="alert"
                className="rounded-lg border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-[12.5px] text-status-warn"
              >
                {authConfigError}
              </div>
            )}

            {!authConfig && !authConfigError && (
              <div className="rounded-lg border border-hairline bg-surface px-3.5 py-3 text-[12.5px] text-ink-muted">
                Checking authentication methods…
              </div>
            )}

            {/* Global Enterprise OIDC Primary Button (when configured) */}
            {authConfig?.oidc_enabled && (
              <a
                href={oidcHref}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-accent-hover"
              >
                <LockKeyhole className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span>Continue with Single Sign-On</span>
                <ArrowRight className="ml-auto h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              </a>
            )}

            {/* Mode switcher when local email/password auth is enabled */}
            {canUseLocalLogin && (
              <div
                role="tablist"
                aria-label="Authentication method"
                className="grid grid-cols-3 rounded-lg border border-hairline bg-surface-subtle p-1 text-[12.5px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "signin"}
                  onClick={() => {
                    setMode("signin");
                    setError(null);
                  }}
                  className={`h-8 rounded-md font-medium transition-colors ${
                    mode === "signin"
                      ? "bg-surface text-ink border border-border-strong"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  Sign in
                </button>
                {canUseLocalRegister && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === "register"}
                    onClick={() => {
                      setMode("register");
                      setError(null);
                    }}
                    className={`h-8 rounded-md font-medium transition-colors ${
                      mode === "register"
                        ? "bg-surface text-ink border border-border-strong"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    Create account
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "sso"}
                  onClick={() => {
                    setMode("sso");
                    setError(null);
                    if (!ssoIdentifier && username.includes("@")) {
                      setSsoIdentifier(username.trim());
                    }
                  }}
                  className={`h-8 rounded-md font-medium transition-colors ${
                    mode === "sso"
                      ? "bg-surface text-ink border border-border-strong"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  Company SSO
                </button>
              </div>
            )}

            {/* Sign-In Form (Local Email/Password) */}
            {canUseLocalLogin && mode === "signin" && (
              <form onSubmit={(event) => void submitManualLogin(event)} className="space-y-4">
                <div>
                  <label htmlFor="signin-email" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Work email
                  </label>
                  <input
                    id="signin-email"
                    type="text"
                    value={username}
                    onChange={(event) => {
                      setUsername(event.target.value);
                      setInlineSsoSlug(null);
                    }}
                    onBlur={(event) => void checkInlineEmailSso(event.target.value)}
                    autoComplete="username"
                    required
                    placeholder="you@company.com"
                    className="h-10 w-full rounded-lg border border-border-strong bg-surface px-3 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                  />
                </div>

                {inlineSsoSlug && (
                  <div className="rounded-lg border border-accent-border bg-accent-soft p-3 flex items-center justify-between gap-3">
                    <div className="text-[12px] text-ink">
                      <span className="font-medium">SSO enabled</span> for <code className="font-mono">{inlineSsoSlug}</code>
                    </div>
                    <a
                      href={buildSafeOidcStartHref(location.pathname, location.search, inlineSsoSlug)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-white hover:bg-accent-hover transition-colors shrink-0"
                    >
                      <span>Continue with SSO</span>
                      <ArrowRight className="h-3 w-3" strokeWidth={1.75} />
                    </a>
                  </div>
                )}

                <div>
                  <label htmlFor="signin-password" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="signin-password"
                      type={showSignInPass ? "text" : "password"}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="current-password"
                      required
                      placeholder="Enter your password"
                      className="h-10 w-full rounded-lg border border-border-strong bg-surface pl-3 pr-10 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignInPass((v) => !v)}
                      aria-label={showSignInPass ? "Hide password" : "Show password"}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-ink transition-colors"
                    >
                      {showSignInPass ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                    </button>
                  </div>
                </div>

                {showTenantField && (
                  <div>
                    <label htmlFor="signin-tenant" className="block text-[12px] font-medium text-ink-secondary mb-1.5">
                      Workspace tenant ID (optional)
                    </label>
                    <input
                      id="signin-tenant"
                      value={tenantId}
                      onChange={(event) => setTenantId(event.target.value)}
                      placeholder="UUID for tenant-scoped account"
                      className="h-9 w-full rounded-lg border border-hairline bg-surface-subtle px-3 font-mono text-[12.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || busyPersona !== null}
                  className="h-10 w-full rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {submitting ? "Signing in…" : "Sign in"}
                </button>

                <div className="relative py-1">
                  <div className="absolute inset-0 flex items-center" aria-hidden="true">
                    <div className="w-full border-t border-hairline" />
                  </div>
                  <div className="relative flex justify-center text-[11.5px]">
                    <span className="bg-canvas px-2.5 text-ink-muted">or</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setMode("sso");
                    setError(null);
                    if (!ssoIdentifier && username.includes("@")) {
                      setSsoIdentifier(username.trim());
                    }
                  }}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface px-4 text-[13px] font-medium text-ink hover:bg-surface-hover transition-colors"
                >
                  <Building2 className="h-4 w-4 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
                  <span>Continue with Company SSO (OIDC)</span>
                </button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => setShowTenantField((v) => !v)}
                    className="text-[12px] text-ink-muted hover:text-ink-secondary transition-colors"
                  >
                    {showTenantField ? "Hide workspace ID field" : "Sign in with a specific tenant ID"}
                  </button>
                </div>
              </form>
            )}

            {/* Create Account Form */}
            {canUseLocalRegister && mode === "register" && (
              <form onSubmit={(event) => void submitLocalRegister(event)} className="space-y-4">
                <div>
                  <label htmlFor="register-email" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Work email
                  </label>
                  <input
                    id="register-email"
                    type="email"
                    value={registerEmail}
                    onChange={(event) => setRegisterEmail(event.target.value)}
                    autoComplete="email"
                    required
                    placeholder="you@company.com"
                    className="h-10 w-full rounded-lg border border-border-strong bg-surface px-3 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="register-password" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="register-password"
                      type={showRegPass ? "text" : "password"}
                      value={registerPassword}
                      onChange={(event) => setRegisterPassword(event.target.value)}
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={128}
                      required
                      placeholder="Create a strong password"
                      className="h-10 w-full rounded-lg border border-border-strong bg-surface pl-3 pr-10 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPass((v) => !v)}
                      aria-label={showRegPass ? "Hide password" : "Show password"}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-ink transition-colors"
                    >
                      {showRegPass ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                    </button>
                  </div>

                  {/* Live password requirements checklist */}
                  <ul
                    aria-label="Password requirements"
                    className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11.5px]"
                  >
                    {[
                      { ok: passwordChecks.length, label: "12+ characters" },
                      { ok: passwordChecks.caseMix, label: "Upper & lowercase" },
                      { ok: passwordChecks.digit, label: "One number" },
                      { ok: passwordChecks.symbol, label: "One symbol" },
                      { ok: passwordChecks.noEmailLocal, label: "No email username" },
                    ].map((req) => (
                      <li
                        key={req.label}
                        className={`flex items-center gap-1.5 transition-colors ${
                          registerPassword.length === 0
                            ? "text-ink-muted"
                            : req.ok
                            ? "text-status-ok"
                            : "text-ink-secondary"
                        }`}
                      >
                        {registerPassword.length > 0 && req.ok ? (
                          <Check className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />
                        ) : (
                          <span className="h-1.5 w-1.5 rounded-full bg-current opacity-50 ml-0.5 mr-1 shrink-0" aria-hidden="true" />
                        )}
                        <span>{req.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <label htmlFor="register-confirm" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Confirm password
                  </label>
                  <div className="relative">
                    <input
                      id="register-confirm"
                      type={showRegConfirm ? "text" : "password"}
                      value={registerConfirm}
                      onChange={(event) => setRegisterConfirm(event.target.value)}
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={128}
                      required
                      placeholder="Re-enter password"
                      className={`h-10 w-full rounded-lg border bg-surface pl-3 pr-10 text-[13.5px] text-ink placeholder:text-ink-muted focus:outline-none ${
                        !passwordsMatch ? "border-status-danger" : "border-border-strong focus:border-accent"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegConfirm((v) => !v)}
                      aria-label={showRegConfirm ? "Hide confirm password" : "Show confirm password"}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-ink transition-colors"
                    >
                      {showRegConfirm ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                    </button>
                  </div>
                  {!passwordsMatch && (
                    <p className="mt-1 text-[11.5px] text-status-danger">Passwords do not match</p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting || busyPersona !== null}
                  className="h-10 w-full rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {submitting ? "Creating account…" : "Create account"}
                </button>
              </form>
            )}

            {/* Organization SSO Discovery (Always accessible via Company SSO tab, or directly in production OIDC mode) */}
            {authConfig && (!canUseLocalLogin || mode === "sso") && (
              <div className="space-y-4">
                {!authConfig.oidc_enabled && !canUseLocalLogin && (
                  <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[12.5px] text-ink-secondary">
                    Sign in using your organization SSO provider below.
                  </div>
                )}

                <form onSubmit={(event) => void submitSsoDiscover(event)} className="space-y-3">
                  <div>
                    <label htmlFor="sso-lookup" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                      Work email or organization slug
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="sso-lookup"
                        type="text"
                        value={ssoIdentifier}
                        onChange={(event) => {
                          setSsoIdentifier(event.target.value);
                          setDiscoveredOrgSlug(null);
                          setSsoDiscoverNote(null);
                        }}
                        placeholder="you@company.com or acme-corp"
                        aria-label="Work email for organization SSO"
                        required
                        className="h-10 flex-1 min-w-0 rounded-lg border border-border-strong bg-surface px-3 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={ssoDiscoverBusy}
                        className="h-10 shrink-0 rounded-lg border border-border-strong bg-surface px-4 text-[13px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50 transition-colors"
                      >
                        {ssoDiscoverBusy ? "Checking…" : "Find SSO"}
                      </button>
                    </div>
                  </div>

                  {discoveredOrgSlug && (
                    <a
                      href={buildSafeOidcStartHref(location.pathname, location.search, discoveredOrgSlug)}
                      className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-accent-hover"
                    >
                      <LockKeyhole className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                      <span>Continue with {discoveredOrgSlug} SSO</span>
                      <ArrowRight className="ml-auto h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                    </a>
                  )}

                  {ssoDiscoverNote && (
                    <div
                      role="status"
                      className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[12px] text-ink-secondary space-y-1"
                    >
                      <div>{ssoDiscoverNote}</div>
                      {canUseLocalLogin && (
                        <div className="text-ink-muted">
                          Connect Okta, Google Workspace, Microsoft Entra ID, or Auth0 in Account &amp; SSO settings after creating your organization.
                        </div>
                      )}
                    </div>
                  )}
                </form>

                <div className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-3 space-y-1.5 text-[12px] text-ink-muted">
                  <div className="font-medium text-ink-secondary">Supported OIDC identity providers</div>
                  <div>Google Workspace · Okta · Microsoft Entra ID · Auth0 · Custom OIDC (PKCE S256)</div>
                </div>
              </div>
            )}

            {/* Synthetic Demo Personas — ONLY when explicitly booted via demo:live */}
            {personas.length > 0 && (
              <div className="border-t border-hairline pt-5 space-y-2.5">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-ink">Demo identities</span>
                  <span className="text-ink-muted">Synthetic only</span>
                </div>
                <div className="space-y-1.5">
                  {personas.map((persona) => {
                    const busy = busyPersona === persona.username;
                    const anyBusy = busyPersona !== null || submitting;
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
            )}

            {authConfig?.production_mode && (
              <p className="text-[11.5px] text-ink-muted">
                Federated OIDC identity provider required in production · Gate G7 is disabled
              </p>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
