import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  KeyRound,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AuthConfigInfo,
  type DemoStatusInfo,
  type SessionInfo,
} from "../api";

export function SignInPage({
  demoStatus,
  onSessionChange,
}: {
  demoStatus: DemoStatusInfo | null;
  onSessionChange: (session: SessionInfo | null) => void;
}) {
  const navigate = useNavigate();
  const [authConfig, setAuthConfig] = useState<AuthConfigInfo | null>(null);
  const [authConfigError, setAuthConfigError] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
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
          setAuthConfigError("Handrail could not reach the authentication service. Refresh the page or contact your administrator.");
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

  const completeLogin = (session: SessionInfo) => {
    onSessionChange(session);
    navigate("/", { replace: true });
  };

  const loginAs = async (key: string, orgTenantId: string, email: string, secret: string) => {
    setBusyPersona(key);
    setError(null);
    try {
      const session = await consoleApi.login(orgTenantId, email, secret);
      completeLogin(session);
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
      const session = await consoleApi.login(tenantId.trim(), username.trim(), password);
      completeLogin(session);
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

  const canUseLocalLogin = authConfig?.local_login_enabled === true && authConfig.production_mode === false;
  const personas = demoStatus?.enabled && canUseLocalLogin ? demoStatus.personas : [];

  return (
    <div className="min-h-screen bg-[#071321] text-white">
      <div className="mx-auto flex min-h-screen max-w-[1440px] flex-col px-5 py-6 sm:px-8 lg:px-12">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-white/10">
              <ShieldCheck className="h-5 w-5 text-cyan-300" />
            </div>
            <div>
              <div className="text-lg font-semibold tracking-tight">Handrail</div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-400">
                Controlled agent execution
              </div>
            </div>
          </div>
          <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 sm:flex">
            <LockKeyhole className="h-3.5 w-3.5 text-emerald-300" />
            Protected operator access
          </div>
        </header>

        <main className="grid flex-1 items-center gap-10 py-12 lg:grid-cols-[1fr_0.92fr] lg:gap-20">
          <section className="max-w-2xl">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-cyan-300/20 bg-cyan-300/10 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-cyan-200">
              <Sparkles className="h-3.5 w-3.5" />
              The governance layer for AI actions
            </div>
            <h1 className="max-w-xl text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl xl:text-6xl">
              Agents can propose.
              <span className="mt-2 block text-cyan-300">Handrail decides what may execute.</span>
            </h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-slate-300 sm:text-lg">
              One control plane for identity, policy, human approval, controlled execution and independent verification.
              Every consequential action leaves evidence you can inspect.
            </p>

            <div className="mt-10 grid max-w-xl gap-4 sm:grid-cols-3">
              {[
                { icon: LockKeyhole, title: "Authority first", body: "Identity and permissions are checked server-side." },
                { icon: BadgeCheck, title: "Verified outcomes", body: "Execution is not success until readback agrees." },
                { icon: Building2, title: "Tenant isolation", body: "Organisation membership scopes every workspace." },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.title} className="border-l border-white/15 pl-3">
                    <Icon className="mb-2 h-4 w-4 text-cyan-300" />
                    <div className="text-sm font-semibold text-white">{item.title}</div>
                    <p className="mt-1 text-xs leading-5 text-slate-400">{item.body}</p>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="mx-auto w-full max-w-[520px]">
            <div className="rounded-2xl border border-white/10 bg-white p-6 text-slate-900 shadow-[0_28px_100px_rgba(0,0,0,0.38)] sm:p-8">
              <div className="mb-7">
                <div className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-700">Operator console</div>
                <h2 className="mt-2 text-2xl font-semibold tracking-tight text-slate-950">Sign in to Handrail</h2>
                <p className="mt-2 text-sm leading-6 text-slate-600">
                  Continue with your organisation identity provider or use a local synthetic persona for this demo.
                </p>
              </div>

              {error && (
                <div role="alert" className="mb-5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm text-rose-800">
                  {error}
                </div>
              )}
              {authConfigError && (
                <div role="alert" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900">
                  {authConfigError}
                </div>
              )}

              {authConfig?.oidc_enabled ? (
                <a
                  href="/auth/oidc/start"
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0b5cad] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#084b8e] focus:outline-none focus:ring-2 focus:ring-sky-600 focus:ring-offset-2"
                >
                  <LockKeyhole className="h-4 w-4" />
                  Continue with Single Sign-On
                  <ArrowRight className="ml-auto h-4 w-4" />
                </a>
              ) : authConfig ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                  Single Sign-On is not configured for this environment.
                </div>
              ) : authConfigError ? null : (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                  Checking available sign-in methods…
                </div>
              )}

              {personas.length > 0 && (
                <>
                  <div className="my-6 flex items-center gap-3">
                    <div className="h-px flex-1 bg-slate-200" />
                    <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">Or explore the demo</span>
                    <div className="h-px flex-1 bg-slate-200" />
                  </div>

                  <div className="mb-3 flex items-center justify-between">
                    <div className="text-sm font-semibold text-slate-900">Demo identities</div>
                    <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-amber-900">
                      Synthetic only
                    </span>
                  </div>
                  <div className="space-y-2.5">
                    {personas.map((persona) => {
                      const busy = busyPersona === persona.username;
                      const anyBusy = busyPersona !== null || manualBusy;
                      return (
                        <button
                          key={`${persona.tenant_id}:${persona.username}`}
                          type="button"
                          disabled={anyBusy}
                          onClick={() => void loginAs(persona.username, persona.tenant_id, persona.username, persona.password)}
                          className="group flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-left transition hover:border-sky-300 hover:bg-sky-50/70 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600 transition group-hover:bg-sky-100 group-hover:text-sky-800">
                            <span className="text-sm font-semibold">{persona.label.split(" ").map((part) => part[0]).join("").slice(0, 2)}</span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900">{persona.label}</span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">{persona.role}</span>
                            </div>
                            <div className="mt-0.5 text-xs leading-5 text-slate-500">{persona.description}</div>
                          </div>
                          {busy ? <span className="text-xs font-medium text-sky-700">Signing in…</span> : <ArrowRight className="h-4 w-4 shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-sky-700" />}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-3 text-[11px] leading-5 text-slate-500">
                    Demo identities use simulated MFA and disposable local data. They are not production credentials.
                  </p>
                </>
              )}

              {canUseLocalLogin && (
                <details
                  open={manualOpen}
                  onToggle={(event) => setManualOpen(event.currentTarget.open)}
                  className="mt-6 border-t border-slate-200 pt-4"
                >
                  <summary className="cursor-pointer list-none text-sm font-semibold text-slate-700 marker:hidden">
                    Use local development credentials
                    <span className="float-right text-xs font-medium text-slate-400">{manualOpen ? "Hide" : "Show"}</span>
                  </summary>
                  <form onSubmit={(event) => void submitManualLogin(event)} className="mt-4 space-y-3">
                    <label className="block text-xs font-medium text-slate-700">
                      Organisation / tenant ID
                      <input
                        value={tenantId}
                        onChange={(event) => setTenantId(event.target.value)}
                        required
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-normal text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
                        placeholder="Tenant UUID"
                      />
                    </label>
                    <label className="block text-xs font-medium text-slate-700">
                      Username
                      <input
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                        autoComplete="username"
                        required
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-normal text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
                        placeholder="operator@example.com"
                      />
                    </label>
                    <label className="block text-xs font-medium text-slate-700">
                      Password
                      <input
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        autoComplete="current-password"
                        required
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-normal text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
                        placeholder="Your password"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={manualBusy || busyPersona !== null}
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50"
                    >
                      {manualBusy ? "Signing in…" : "Sign in"}
                    </button>
                  </form>
                </details>
              )}

              {authConfig?.production_mode && (
                <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-xs leading-5 text-emerald-900">
                  Production password sign-in is disabled. Access is federated through your configured identity provider.
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-col items-center justify-between gap-2 px-2 text-center text-[11px] text-slate-400 sm:flex-row sm:text-left">
              <span>© {new Date().getFullYear()} Handrail</span>
              <span>Customer target writes remain separately gated. Gate G7 is disabled.</span>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
