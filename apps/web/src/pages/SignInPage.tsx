import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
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

function FlowDownArrow({ accent = false }: { accent?: boolean }) {
  return (
    <div className="flex justify-center py-1" aria-hidden="true">
      <svg viewBox="0 0 16 24" className={`h-6 w-4 ${accent ? "text-accent-ink" : "text-ink-muted"}`} fill="none">
        <path d="M8 1V20M8 20L3.5 15.5M8 20L12.5 15.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/**
 * Clean architectural flowchart depicting how Handrail's hosted Control Plane
 * governs AI agents and executes via the customer's downloaded Edge runtime.
 */
function ExecutionFlowDiagram() {
  return (
    <div className="space-y-4 max-w-[360px]">
      <div
        role="img"
        aria-label="Handrail execution control flowchart"
        className="select-none"
      >
        {/* Node 1: AI Agent */}
        <div className="rounded-xl border border-border-strong bg-surface px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13.5px] font-semibold text-ink">AI Agent</span>
            <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">01</span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
            MCP · SDK · proposes typed action
          </div>
        </div>

        <FlowDownArrow />

        {/* Node 2: Hosted Control Plane */}
        <div className="rounded-xl border border-accent-border bg-surface p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] font-semibold tracking-wide uppercase text-accent-ink">
              Hosted Control Plane
            </span>
            <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">02–03</span>
          </div>

          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
            <div className="rounded-lg border border-hairline bg-surface-subtle px-3 py-2.5">
              <div className="text-[12.5px] font-semibold text-ink">Policy</div>
              <div className="mt-0.5 font-mono text-[10.5px] text-ink-muted">Allow / Deny</div>
            </div>

            <ArrowRight className="h-3.5 w-3.5 text-accent-ink shrink-0" strokeWidth={1.75} aria-hidden="true" />

            <div className="rounded-lg border border-hairline bg-surface-subtle px-3 py-2.5">
              <div className="text-[12.5px] font-semibold text-ink">Approval</div>
              <div className="mt-0.5 font-mono text-[10.5px] text-ink-muted">Signed diff</div>
            </div>
          </div>
        </div>

        <FlowDownArrow accent />

        {/* Node 3: Downloaded Edge Runtime */}
        <div className="rounded-xl border border-border-strong bg-surface px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13.5px] font-semibold text-ink">Downloaded Edge Runtime</span>
            <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">04</span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
            Your machine / VPC · execute &amp; verify
          </div>
        </div>
      </div>

      <p className="text-[12.5px] leading-[1.55] text-ink-secondary">
        Hosted web console for policy and approvals. Downloaded Edge runs in your infrastructure to execute and verify every change.
      </p>
    </div>
  );
}

function buildSafeOidcStartHref(pathname: string, search: string, orgSlug?: string): string {
  const params = new URLSearchParams();
  if (orgSlug && orgSlug.trim().length > 0) {
    params.set("org", orgSlug.trim().toLowerCase());
  }
  const cleanSearchParams = new URLSearchParams(search);
  cleanSearchParams.delete("auth_error");
  const cleanSearch = cleanSearchParams.toString();
  const candidate = `${pathname}${cleanSearch ? `?${cleanSearch}` : ""}`;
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
  const cleanSearchParams = new URLSearchParams(search);
  cleanSearchParams.delete("auth_error");
  const cleanSearch = cleanSearchParams.toString();
  const candidate = `${pathname}${cleanSearch ? `?${cleanSearch}` : ""}`;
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

const SSO_ERROR_MESSAGES: Record<string, string> = {
  sso_cancelled: "SSO sign-in was cancelled or rejected by your identity provider.",
  sso_expired: "SSO sign-in session expired. Please try again.",
  sso_not_configured: "Organization SSO is not configured or is disabled.",
  sso_no_access: "Your SSO account has no active membership in this organization.",
  sso_failed: "SSO verification failed. Check your identity provider configuration and retry.",
};

function formatAuthError(err: unknown, fallback: string): { message: string; code?: string } {
  if (err instanceof ConsoleApiError) {
    if (err.code === "UNAUTHENTICATED") {
      return { message: "Incorrect email or password.", code: err.code };
    }
    if (err.code === "STATE_CONFLICT") {
      return { message: "An account with this email already exists.", code: err.code };
    }
    if (err.code === "RATE_LIMITED") {
      return { message: "Too many attempts. Wait a minute and retry.", code: err.code };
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

type FlowStep = "identify" | "sso" | "signin" | "register";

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

  const [step, setStep] = useState<FlowStep>("identify");
  const [identifier, setIdentifier] = useState("");
  const [discoveredOrgSlug, setDiscoveredOrgSlug] = useState<string | null>(null);
  const [ssoNote, setSsoNote] = useState<string | null>(null);

  const [password, setPassword] = useState("");
  const [showSignInPass, setShowSignInPass] = useState(false);

  const [orgName, setOrgName] = useState("");
  const [showInviteInput, setShowInviteInput] = useState(false);
  const [inviteToken, setInviteToken] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerConfirm, setRegisterConfirm] = useState("");
  const [showRegPass, setShowRegPass] = useState(false);
  const [showRegConfirm, setShowRegConfirm] = useState(false);

  const [busyPersona, setBusyPersona] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const ssoErr = params.get("auth_error");
    if (ssoErr && SSO_ERROR_MESSAGES[ssoErr]) {
      setError({ message: SSO_ERROR_MESSAGES[ssoErr] });
      params.delete("auth_error");
      const nextSearch = params.toString();
      window.history.replaceState(null, "", `${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`);
    }
    const hash = window.location.hash || "";
    const invMatch = /token=(hr_inv_[0-9a-f]+)/i.exec(hash);
    if (invMatch?.[1]) {
      setInviteToken(invMatch[1]);
      setShowInviteInput(true);
    }
  }, [location.pathname, location.search]);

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
          setAuthConfigError("Authentication service unavailable.");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const canUseLocalLogin = authConfig?.local_login_enabled === true && authConfig.production_mode === false;
  const canUseLocalRegister = canUseLocalLogin && authConfig?.local_registration_enabled !== false;
  const personas = demoStatus?.enabled && canUseLocalLogin ? demoStatus.personas : [];
  const oidcHref = buildSafeOidcStartHref(location.pathname, location.search);

  const passwordChecks = useMemo(
    () => evaluatePassword(identifier, registerPassword),
    [identifier, registerPassword]
  );
  const allPasswordChecksPass =
    passwordChecks.length &&
    passwordChecks.caseMix &&
    passwordChecks.digit &&
    passwordChecks.symbol &&
    passwordChecks.noEmailLocal;
  const passwordsMatch = registerConfirm.length === 0 || registerPassword === registerConfirm;

  const resetToIdentify = () => {
    setStep("identify");
    setDiscoveredOrgSlug(null);
    setSsoNote(null);
    setPassword("");
    setRegisterPassword("");
    setRegisterConfirm("");
    setError(null);
  };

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
      setError(formatAuthError(err, "Sign-in failed."));
    } finally {
      setBusyPersona(null);
    }
  };

  const submitIdentify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = identifier.trim();
    if (!cleaned) return;
    setSubmitting(true);
    setError(null);
    setSsoNote(null);
    setDiscoveredOrgSlug(null);

    try {
      if (!canUseLocalLogin) {
        const res = cleaned.includes("@")
          ? await consoleApi.discoverOrgOidc(cleaned)
          : await consoleApi.discoverOrgOidcBySlug(cleaned);
        if (res.sso_enabled && res.org_slug) {
          setDiscoveredOrgSlug(res.org_slug);
          setStep("sso");
        } else {
          setSsoNote("No organization SSO provider is configured for that domain.");
        }
        return;
      }

      const res = await consoleApi.identifyAuth(cleaned);
      if (res.next_step === "sso" && res.org_slug) {
        setDiscoveredOrgSlug(res.org_slug);
        setStep("sso");
      } else if (res.next_step === "signin") {
        setStep("signin");
      } else if (res.next_step === "register" && canUseLocalRegister) {
        setStep("register");
      } else if (res.identifier_kind === "org_slug") {
        setSsoNote("No organization SSO provider is configured for that slug.");
      } else {
        setStep("signin");
      }
    } catch (err: unknown) {
      setError(formatAuthError(err, "Could not continue. Check your email or organization slug."));
    } finally {
      setSubmitting(false);
    }
  };

  const submitSignIn = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const session = await consoleApi.login(undefined, identifier.trim(), password);
      await completeAuth(session);
    } catch (err: unknown) {
      setError(formatAuthError(err, "Sign-in failed."));
    } finally {
      setSubmitting(false);
    }
  };

  const submitRegister = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!allPasswordChecksPass) {
      setError({ message: "Password does not meet the requirements below." });
      return;
    }
    if (registerPassword !== registerConfirm) {
      setError({ message: "Passwords do not match." });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const registered = await consoleApi.registerLocal(identifier.trim(), registerPassword);
      const trimmedInvite = inviteToken.trim();
      const trimmedOrg = orgName.trim();

      if (trimmedInvite) {
        await consoleApi.acceptInvitation(trimmedInvite);
        const session = await consoleApi.me();
        onSessionChange(session);
        navigate(resolvePostAuthDestination(location.pathname, location.search), { replace: true });
        return;
      }

      if (trimmedOrg.length >= 2) {
        await consoleApi.provisionOrganization({
          name: trimmedOrg,
          region: "us-east-1",
          retention_days: 90,
        });
        const session = await consoleApi.me();
        onSessionChange(session);
        navigate(resolvePostAuthDestination(location.pathname, location.search), { replace: true });
        return;
      }

      await completeAuth(registered);
    } catch (err: unknown) {
      setError(formatAuthError(err, "Could not create account."));
    } finally {
      setSubmitting(false);
    }
  };

  const headingText =
    step === "register"
      ? "Create your account"
      : step === "sso"
      ? "Continue with SSO"
      : "Sign in to Handrail";

  return (
    <div className="min-h-screen bg-canvas text-ink grid grid-cols-1 lg:grid-cols-12">
      {/* Left Visual Architecture Panel */}
      <aside className="hidden lg:flex lg:col-span-5 flex-col justify-between border-r border-hairline bg-sidebar p-10">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink text-canvas">
            <HandrailMark className="h-4 w-4" />
          </span>
          <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">Handrail</span>
        </div>

        <ExecutionFlowDiagram />

        <div />
      </aside>

      {/* Right Unified Email-First Auth Workspace */}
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
          <div className="w-full max-w-[380px] min-h-[360px] space-y-5">
            <div className="space-y-1">
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">{headingText}</h1>
              {step === "identify" && (
                <p className="text-[13px] text-ink-muted">
                  {canUseLocalLogin
                    ? "Enter your work email or company SSO slug."
                    : "Enter your work email or organization slug for SSO."}
                </p>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-[12.5px] text-status-danger space-y-1.5"
              >
                <div>{error.message}</div>
                {error.code === "STATE_CONFLICT" && step === "register" && (
                  <button
                    type="button"
                    onClick={() => {
                      setStep("signin");
                      setError(null);
                    }}
                    className="inline-flex items-center gap-1 font-medium underline hover:opacity-90"
                  >
                    Sign in instead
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
                Loading…
              </div>
            )}

            {/* Global Enterprise OIDC Primary Button (when configured) */}
            {authConfig?.oidc_enabled && step === "identify" && (
              <>
                <a
                  href={oidcHref}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-accent-hover"
                >
                  <LockKeyhole className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                  <span>Continue with Single Sign-On</span>
                  <ArrowRight className="ml-auto h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                </a>
                <div className="relative py-0.5">
                  <div className="absolute inset-0 flex items-center" aria-hidden="true">
                    <div className="w-full border-t border-hairline" />
                  </div>
                  <div className="relative flex justify-center text-[11.5px]">
                    <span className="bg-canvas px-2.5 text-ink-muted">or</span>
                  </div>
                </div>
              </>
            )}

            {/* STEP 1: Single Email-First Identifier Entry */}
            {authConfig && step === "identify" && (
              <form onSubmit={(event) => void submitIdentify(event)} className="space-y-3.5">
                <div>
                  <label htmlFor="auth-identifier" className="block text-[12.5px] font-medium text-ink-secondary mb-1.5">
                    Work email or org slug
                  </label>
                  <input
                    id="auth-identifier"
                    type="text"
                    value={identifier}
                    onChange={(event) => {
                      setIdentifier(event.target.value);
                      setSsoNote(null);
                      setError(null);
                    }}
                    autoComplete="username"
                    aria-label="Work email for organization SSO"
                    required
                    placeholder="you@company.com or acme-corp"
                    className="h-10 w-full rounded-lg border border-border-strong bg-surface px-3 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting || busyPersona !== null}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  <span>{submitting ? "Checking…" : "Continue"}</span>
                  {!submitting && <ArrowRight className="h-4 w-4" strokeWidth={1.6} aria-hidden="true" />}
                </button>

                {ssoNote && (
                  <p role="status" className="text-[12px] text-ink-secondary">
                    {ssoNote}
                  </p>
                )}
              </form>
            )}

            {/* Selected Identifier Pill (Step 2) */}
            {authConfig && step !== "identify" && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface-subtle px-3 py-2 text-[12.5px]">
                <span className="font-mono text-ink truncate">{identifier.trim()}</span>
                <button
                  type="button"
                  onClick={resetToIdentify}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-ink hover:underline shrink-0"
                >
                  <ArrowLeft className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                  <span>Change</span>
                </button>
              </div>
            )}

            {/* STEP 2A: Organization SSO */}
            {authConfig && step === "sso" && discoveredOrgSlug && (
              <div className="space-y-3.5">
                <a
                  href={buildSafeOidcStartHref(location.pathname, location.search, discoveredOrgSlug)}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-accent-hover"
                >
                  <LockKeyhole className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                  <span>Continue with {discoveredOrgSlug} SSO</span>
                  <ArrowRight className="ml-auto h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                </a>

                {canUseLocalLogin && identifier.includes("@") && (
                  <button
                    type="button"
                    onClick={() => {
                      setStep("signin");
                      setError(null);
                    }}
                    className="w-full text-center text-[12px] text-ink-muted hover:text-ink transition-colors"
                  >
                    Use password instead
                  </button>
                )}
              </div>
            )}

            {/* STEP 2B: Sign In (Existing Account) */}
            {canUseLocalLogin && step === "signin" && (
              <form onSubmit={(event) => void submitSignIn(event)} className="space-y-4">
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
                      autoFocus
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

                <button
                  type="submit"
                  disabled={submitting || busyPersona !== null}
                  className="h-10 w-full rounded-lg bg-accent px-4 text-[13.5px] font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {submitting ? "Signing in…" : "Sign in"}
                </button>

                {canUseLocalRegister && (
                  <button
                    type="button"
                    onClick={() => {
                      setStep("register");
                      setError(null);
                    }}
                    className="w-full text-center text-[12px] text-ink-muted hover:text-ink transition-colors"
                  >
                    New here? Create account instead
                  </button>
                )}
              </form>
            )}

            {/* STEP 2C: Create Account + Organization Inline */}
            {canUseLocalRegister && step === "register" && (
              <form onSubmit={(event) => void submitRegister(event)} className="space-y-3.5">
                {!showInviteInput ? (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="register-org-name" className="text-[12.5px] font-medium text-ink-secondary">
                        Organization name
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowInviteInput(true)}
                        className="text-[11.5px] text-accent-ink hover:underline"
                      >
                        Have an invite token?
                      </button>
                    </div>
                    <input
                      id="register-org-name"
                      type="text"
                      value={orgName}
                      onChange={(event) => setOrgName(event.target.value)}
                      autoFocus
                      placeholder="Acme Security"
                      className="h-10 w-full rounded-lg border border-border-strong bg-surface px-3 text-[13.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="register-invite-token" className="text-[12.5px] font-medium text-ink-secondary">
                        Invitation token
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setShowInviteInput(false);
                          setInviteToken("");
                        }}
                        className="text-[11.5px] text-accent-ink hover:underline"
                      >
                        Create new org instead
                      </button>
                    </div>
                    <input
                      id="register-invite-token"
                      type="text"
                      value={inviteToken}
                      onChange={(event) => setInviteToken(event.target.value)}
                      placeholder="hr_inv_..."
                      className="h-10 w-full rounded-lg border border-border-strong bg-surface px-3 font-mono text-[13px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                    />
                  </div>
                )}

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
                      placeholder="12+ characters"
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

                  <ul
                    aria-label="Password requirements"
                    className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px]"
                  >
                    {[
                      { ok: passwordChecks.length, label: "12+ chars" },
                      { ok: passwordChecks.caseMix, label: "Upper & lower" },
                      { ok: passwordChecks.digit, label: "Number" },
                      { ok: passwordChecks.symbol, label: "Symbol" },
                      { ok: passwordChecks.noEmailLocal, label: "No email name" },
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
                      placeholder="Confirm password"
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
                  {submitting
                    ? "Creating…"
                    : orgName.trim().length >= 2
                    ? "Create account & workspace"
                    : "Create account"}
                </button>
              </form>
            )}

            {/* Synthetic Demo Personas — ONLY when explicitly booted via demo:live */}
            {personas.length > 0 && step === "identify" && (
              <div className="border-t border-hairline pt-4 space-y-2">
                {personas.map((persona) => {
                  const busy = busyPersona === persona.username;
                  const anyBusy = busyPersona !== null || submitting;
                  return (
                    <button
                      key={`${persona.tenant_id}:${persona.username}`}
                      type="button"
                      disabled={anyBusy}
                      onClick={() => void loginAs(persona.username, persona.tenant_id, persona.username, persona.password)}
                      className="group flex w-full items-center justify-between gap-3 rounded-lg border border-hairline bg-surface-subtle px-3 py-2 text-left transition-colors hover:border-border-strong hover:bg-surface-hover disabled:opacity-60"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="text-[13px] font-medium text-ink truncate">{persona.label}</span>
                        <span className="rounded bg-surface px-1.5 py-0.5 text-[10.5px] font-mono text-ink-muted border border-hairline">
                          {persona.role}
                        </span>
                      </div>
                      {busy ? (
                        <span className="text-[11.5px] text-accent-ink shrink-0">…</span>
                      ) : (
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ink-muted group-hover:text-ink transition-colors" strokeWidth={1.5} />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {authConfig?.production_mode && (
              <p className="text-[11.5px] text-ink-muted">
                OIDC required · Gate G7 is disabled
              </p>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
