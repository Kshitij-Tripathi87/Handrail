import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  LockKeyhole,
  Radio,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type OrgOidcProviderInfo,
  type SessionInfo,
  type TestOrgOidcProviderResponse,
} from "../../api";
import { canManageOrgOidc } from "../../lib/rbac";

function parseCsvList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

const IDP_PRESETS = [
  {
    id: "google",
    label: "Google Workspace",
    issuer: "https://accounts.google.com",
    scopes: "openid profile email",
    roleClaim: "groups",
  },
  {
    id: "okta",
    label: "Okta",
    issuer: "https://<your-org>.okta.com/oauth2/default",
    scopes: "openid profile email groups",
    roleClaim: "groups",
  },
  {
    id: "entra",
    label: "Microsoft Entra ID",
    issuer: "https://login.microsoftonline.com/<tenant-id>/v2.0",
    scopes: "openid profile email",
    roleClaim: "groups",
  },
  {
    id: "auth0",
    label: "Auth0",
    issuer: "https://<your-domain>.us.auth0.com",
    scopes: "openid profile email",
    roleClaim: "https://handrail.app/roles",
  },
] as const;

export function OrgOidcSettingsCard({ session }: { session: SessionInfo }) {
  const canEdit = canManageOrgOidc(session);
  const [provider, setProvider] = useState<OrgOidcProviderInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [orgSlug, setOrgSlug] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [domainsText, setDomainsText] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [authEndpoint, setAuthEndpoint] = useState("");
  const [tokenEndpoint, setTokenEndpoint] = useState("");
  const [jwksUri, setJwksUri] = useState("");
  const [scopes, setScopes] = useState("openid profile email");
  const [roleClaim, setRoleClaim] = useState("groups");
  const [mfaAcrText, setMfaAcrText] = useState("");

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestOrgOidcProviderResponse | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const origin =
    typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://app.handrail.example";
  const callbackUri = `${origin}/auth/oidc/callback`;

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      window.setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setCopiedField(null);
    }
  };

  const populateForm = useCallback((row: OrgOidcProviderInfo | null) => {
    setProvider(row);
    setOrgSlug(row?.org_slug ?? "");
    setIssuer(row?.issuer ?? "");
    setClientId(row?.client_id ?? "");
    setClientSecret("");
    setDomainsText(row ? row.verified_email_domains.join(", ") : "");
    setEnabled(row ? row.enabled : true);
    setAuthEndpoint(row?.authorization_endpoint ?? "");
    setTokenEndpoint(row?.token_endpoint ?? "");
    setJwksUri(row?.jwks_uri ?? "");
    setScopes(row?.scopes ?? "openid profile email");
    setRoleClaim(row?.role_claim ?? "groups");
    setMfaAcrText(row ? row.allowed_mfa_acr_values.join(", ") : "");
  }, []);

  const loadProvider = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await consoleApi.getOrgOidcProvider(session.tenant_id);
      populateForm(res?.provider ?? null);
    } catch (error: unknown) {
      setLoadError(
        error instanceof ConsoleApiError
          ? `[${error.code}] ${error.message}`
          : "Could not load organization SSO settings."
      );
    } finally {
      setLoading(false);
    }
  }, [session.tenant_id, populateForm]);

  useEffect(() => {
    void loadProvider();
  }, [loadProvider]);

  const handleTestDiscovery = async () => {
    if (!issuer.trim()) {
      setActionErr("Enter an HTTPS OIDC Issuer URL before testing discovery.");
      return;
    }
    setTesting(true);
    setActionErr(null);
    setTestResult(null);
    try {
      const res = await consoleApi.testOrgOidcProvider(session.tenant_id, {
        issuer: issuer.trim(),
        authorization_endpoint: authEndpoint.trim() || null,
        token_endpoint: tokenEndpoint.trim() || null,
        jwks_uri: jwksUri.trim() || null,
      });
      setTestResult(res);
    } catch (error: unknown) {
      setActionErr(
        error instanceof ConsoleApiError
          ? error.message
          : "OIDC discovery failed. Confirm the issuer URL exposes /.well-known/openid-configuration."
      );
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    setActionErr(null);
    try {
      const res = await consoleApi.upsertOrgOidcProvider(session.tenant_id, {
        org_slug: orgSlug.trim().toLowerCase(),
        issuer: issuer.trim(),
        client_id: clientId.trim(),
        ...(clientSecret.trim().length > 0 ? { client_secret: clientSecret.trim() } : {}),
        authorization_endpoint: authEndpoint.trim() || null,
        token_endpoint: tokenEndpoint.trim() || null,
        jwks_uri: jwksUri.trim() || null,
        scopes: scopes.trim() || "openid profile email",
        role_claim: roleClaim.trim() || "groups",
        allowed_mfa_acr_values: parseCsvList(mfaAcrText),
        verified_email_domains: parseCsvList(domainsText).map((d) => d.toLowerCase()),
        enabled,
      });
      populateForm(res.provider);
      setConfirmRemove(false);
      setStatusMsg(
        res.provider.enabled
          ? `Saved OIDC provider for /auth/oidc/start?org=${res.provider.org_slug}`
          : "Saved OIDC provider in disabled state — active SSO sessions for this IdP are invalidated."
      );
    } catch (error: unknown) {
      setActionErr(
        error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed to save OIDC provider."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setSaving(true);
    setStatusMsg(null);
    setActionErr(null);
    try {
      await consoleApi.deleteOrgOidcProvider(session.tenant_id);
      populateForm(null);
      setTestResult(null);
      setConfirmRemove(false);
      setStatusMsg("Removed organization OIDC provider — active sessions issued by this IdP are now invalid.");
    } catch (error: unknown) {
      setActionErr(
        error instanceof ConsoleApiError ? `[${error.code}] ${error.message}` : "Failed to remove OIDC provider."
      );
    } finally {
      setSaving(false);
    }
  };

  const statusPill = provider
    ? provider.enabled
      ? {
          label: "Active",
          cls: "border-status-ok-border bg-status-ok-bg text-status-ok",
        }
      : {
          label: "Disabled",
          cls: "border-status-warn-border bg-status-warn-bg text-status-warn",
        }
    : {
        label: "Not configured",
        cls: "border-hairline bg-surface-subtle text-ink-muted",
      };

  return (
    <section aria-label="Organization SSO (OIDC)" className="console-card p-5 space-y-4 text-[13px]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
            <LockKeyhole className="w-4 h-4 text-accent-ink" strokeWidth={1.6} aria-hidden="true" />
            Organization SSO (OIDC)
          </h2>
          <p className="text-[12px] text-ink-muted mt-0.5">
            Dedicated 1:1 IdP binding with PKCE S256, AES-256-GCM secret encryption, and instant session revocation
          </p>
        </div>
        <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusPill.cls}`}>
          {loading ? "Loading…" : statusPill.label}
        </span>
      </div>

      {/* Copyable Callback URI & Active SSO Link */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
        <div className="rounded-lg border border-hairline bg-surface-subtle px-3 py-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] text-ink-muted">Authorized Redirect URI (paste into your IdP)</div>
            <div className="font-mono text-ink truncate mt-0.5">{callbackUri}</div>
          </div>
          <button
            type="button"
            onClick={() => void copyValue("callback", callbackUri)}
            className="btn-secondary h-7 px-2 text-[11px] shrink-0"
          >
            {copiedField === "callback" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copiedField === "callback" ? "Copied" : "Copy"}
          </button>
        </div>

        {provider?.enabled && (
          <div className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-status-ok">Direct Organization SSO Sign-In URL</div>
              <div className="font-mono text-ink truncate mt-0.5">
                {`${origin}/auth/oidc/start?org=${provider.org_slug}`}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void copyValue("ssoUrl", `${origin}/auth/oidc/start?org=${provider.org_slug}`)}
              className="btn-secondary h-7 px-2 text-[11px] shrink-0"
            >
              {copiedField === "ssoUrl" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedField === "ssoUrl" ? "Copied" : "Copy"}
            </button>
          </div>
        )}
      </div>

      {statusMsg && (
        <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12px] text-status-ok">
          {statusMsg}
        </div>
      )}
      {(actionErr || loadError) && (
        <div role="alert" className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-[12px] text-status-danger space-y-1">
          <div>{actionErr ?? loadError}</div>
          {actionErr?.includes("MFA") && (
            <a href="/auth/oidc/step-up?return_to=%2Fsettings" className="inline-block underline font-medium">
              Complete fresh MFA step-up
            </a>
          )}
        </div>
      )}

      {loading ? (
        <p role="status" className="text-[12px] text-ink-muted">
          Loading identity provider configuration…
        </p>
      ) : !canEdit ? (
        provider ? (
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">Organization slug</dt>
              <dd className="mt-1 font-mono font-medium text-ink">{provider.org_slug}</dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">OIDC issuer</dt>
              <dd className="mt-1 font-mono text-ink break-all">{provider.issuer}</dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">Client ID &amp; secret</dt>
              <dd className="mt-1 font-mono text-ink">
                {provider.client_id}{" "}
                <span className="font-sans text-ink-muted">
                  ({provider.client_secret_configured ? "secret encrypted at rest" : "public PKCE"})
                </span>
              </dd>
            </div>
            <div className="rounded-lg border border-hairline bg-surface-subtle p-3">
              <dt className="text-ink-muted">Verified email domains</dt>
              <dd className="mt-1 font-mono text-ink-secondary">
                {provider.verified_email_domains.length > 0 ? provider.verified_email_domains.join(", ") : "None"}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="text-[12px] text-ink-muted">
            No dedicated organization OIDC provider is configured. Requires <code>org_owner</code> with fresh MFA to configure.
          </p>
        )
      ) : (
        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          {/* Quick Identity Provider Presets */}
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-ink-muted">Quick-fill provider template</div>
            <div className="flex flex-wrap gap-2">
              {IDP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setIssuer(preset.issuer);
                    setScopes(preset.scopes);
                    setRoleClaim(preset.roleClaim);
                    setTestResult(null);
                    setActionErr(null);
                  }}
                  className="rounded-lg border border-hairline bg-surface-subtle px-2.5 py-1.5 text-[12px] font-medium text-ink-secondary hover:border-border-strong hover:text-ink transition-colors"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
            <label className="block font-medium text-ink-secondary">
              Organization slug
              <input
                type="text"
                required
                pattern="[a-z0-9][a-z0-9-]{1,61}[a-z0-9]"
                value={orgSlug}
                onChange={(e) => setOrgSlug(e.target.value)}
                placeholder="acme-corp"
                className="field-input mt-1 font-mono"
              />
            </label>
            <label className="block font-medium text-ink-secondary">
              OIDC Issuer URL (HTTPS)
              <input
                type="url"
                required
                value={issuer}
                onChange={(e) => {
                  setIssuer(e.target.value);
                  setTestResult(null);
                }}
                placeholder="https://idp.acme.com"
                className="field-input mt-1 font-mono"
              />
            </label>
            <label className="block font-medium text-ink-secondary">
              Client ID
              <input
                type="text"
                required
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="handrail-console"
                className="field-input mt-1 font-mono"
              />
            </label>
            <label className="block font-medium text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                Client secret (optional)
              </span>
              <input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                autoComplete="new-password"
                placeholder={
                  provider?.client_secret_configured
                    ? "Encrypted secret stored — leave blank to keep"
                    : "Optional for public PKCE clients"
                }
                className="field-input mt-1 font-mono"
              />
            </label>
            <label className="block font-medium text-ink-secondary sm:col-span-2">
              Verified email domains (comma-separated, for email sign-in discovery)
              <input
                type="text"
                value={domainsText}
                onChange={(e) => setDomainsText(e.target.value)}
                placeholder="acme.com, corp.acme.com"
                className="field-input mt-1 font-mono"
              />
            </label>
          </div>

          {testResult && (
            <div
              role="status"
              className="rounded-lg border border-status-ok-border bg-status-ok-bg p-3 text-[12px] text-status-ok space-y-1.5"
            >
              <div className="font-medium flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span>
                  OIDC discovery verified ({testResult.jwks_reachable ? `${testResult.jwks_key_count} JWKS signing keys reachable` : "JWKS unreachable"})
                </span>
              </div>
              <div className="font-mono text-[11px] text-ink-secondary space-y-0.5 break-all">
                <div>authorize: {testResult.authorization_endpoint}</div>
                <div>token: {testResult.token_endpoint}</div>
                <div>jwks: {testResult.jwks_uri}</div>
              </div>
            </div>
          )}

          <label className="flex items-start gap-2.5 text-[12px] text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="mt-0.5 rounded border-border-strong"
            />
            <span>
              <strong className="font-medium text-ink">Enable organization SSO</strong> — disabling immediately
              invalidates active sessions issued by this provider.
            </span>
          </label>

          <details className="rounded-lg border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[12px]">
            <summary className="cursor-pointer font-medium text-ink-secondary hover:text-ink">
              Advanced endpoints &amp; MFA claims
            </summary>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block font-medium text-ink-secondary">
                Authorization endpoint
                <input
                  type="url"
                  value={authEndpoint}
                  onChange={(e) => setAuthEndpoint(e.target.value)}
                  placeholder="Auto-discovered via /.well-known"
                  className="field-input mt-1 font-mono"
                />
              </label>
              <label className="block font-medium text-ink-secondary">
                Token endpoint
                <input
                  type="url"
                  value={tokenEndpoint}
                  onChange={(e) => setTokenEndpoint(e.target.value)}
                  placeholder="Auto-discovered via /.well-known"
                  className="field-input mt-1 font-mono"
                />
              </label>
              <label className="block font-medium text-ink-secondary">
                JWKS URI
                <input
                  type="url"
                  value={jwksUri}
                  onChange={(e) => setJwksUri(e.target.value)}
                  placeholder="Auto-discovered via /.well-known"
                  className="field-input mt-1 font-mono"
                />
              </label>
              <label className="block font-medium text-ink-secondary">
                Role claim
                <input
                  type="text"
                  value={roleClaim}
                  onChange={(e) => setRoleClaim(e.target.value)}
                  placeholder="groups"
                  className="field-input mt-1 font-mono"
                />
              </label>
              <label className="block font-medium text-ink-secondary">
                Scopes
                <input
                  type="text"
                  value={scopes}
                  onChange={(e) => setScopes(e.target.value)}
                  placeholder="openid profile email"
                  className="field-input mt-1 font-mono"
                />
              </label>
              <label className="block font-medium text-ink-secondary">
                Allowed MFA ACR values
                <input
                  type="text"
                  value={mfaAcrText}
                  onChange={(e) => setMfaAcrText(e.target.value)}
                  placeholder="urn:mfa:webauthn, phr"
                  className="field-input mt-1 font-mono"
                />
              </label>
            </div>
          </details>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" disabled={saving || testing} className="btn-primary">
                {saving ? "Saving…" : "Save SSO Provider"}
              </button>
              <button
                type="button"
                disabled={saving || testing || !issuer.trim()}
                onClick={() => void handleTestDiscovery()}
                className="btn-secondary"
              >
                <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                {testing ? "Testing…" : "Test OIDC Discovery"}
              </button>
            </div>

            {provider && !confirmRemove && (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmRemove(true)}
                className="btn-secondary text-status-danger hover:border-status-danger-border"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Remove Provider
              </button>
            )}

            {provider && confirmRemove && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-1.5 text-[12px] text-status-danger">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Revoke all IdP sessions?</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleRemove()}
                  className="rounded-md bg-status-danger px-2.5 py-1 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  Confirm Remove
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmRemove(false)}
                  className="text-[11.5px] underline"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
