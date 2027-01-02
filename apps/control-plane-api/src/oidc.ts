/**
 * Minimal standards-based OIDC Authorization Code + PKCE (S256) + JWKS verifier
 * for read-only partner observer authentication (Pilot Blueprint §5.5 & §9.3).
 *
 * Security invariants:
 * - Strict algorithm allowlist: RS256, ES256, EdDSA only (rejects none / HS*).
 * - Validates iss, aud (+ azp for multi-aud), exp, iat, nbf, nonce, and exact redirect_uri.
 * - Derives MFA step-up strictly from cryptographic IdP claims (amr/acr + fresh auth_time),
 *   never from a mutable database boolean.
 * - Maps authenticated partner pilot users strictly to read-only 'auditor' by default.
 */

import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as cryptoVerify,
  type JsonWebKey as NodeJsonWebKey,
  type KeyObject,
} from "node:crypto";
import { HandrailError, type RbacRole } from "@handrail/contracts";
import { isBlockedSsrfHost } from "@handrail/proposal-domain";

const ALLOWED_ALGS = new Set(["RS256", "ES256", "EdDSA"]);
export const SYNTHETIC_DEMO_MFA_ACR = "urn:handrail:synthetic-demo-mfa";
export const SYNTHETIC_DEMO_MFA_CLAIM = "handrail_demo_synthetic_mfa";
export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  tenantId: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  jwksUri?: string;
  scopes?: string;
  roleClaim?: string;
  allowedAuditorGroups?: string[];
  /** Default false: keeps target execution/approval disabled until a separate G7 authorization. */
  allowProductionApprovals?: boolean;
  /** Enables tenant membership roles for Control Plane administration; does not enable target writes. */
  allowOrganizationAdministration?: boolean;
  maxMfaAgeSeconds?: number;
  maxIdTokenAgeSeconds?: number;
  allowedMfaAcrValues?: string[];
  /** Test-only override to allow http:// loopback test IdPs. */
  allowHttpIssuer?: boolean;
  fetchFn?: typeof fetch;
  now?: () => number;
}

interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

interface JwkEntry extends NodeJsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

export interface OidcPkceTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
  returnTo?: string;
  tenantId?: string;
  providerIssuer?: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface VerifiedOidcPrincipal {
  sub: string;
  tenantId: string;
  role: RbacRole;
  mfaVerifiedViaIdp: boolean;
  syntheticDemoMfa: boolean;
  groups: string[];
  email?: string;
  emailVerified: boolean;
  mfaVerifiedAtMs?: number;
}

const MAX_PKCE_TRANSACTION_TTL_MS = 10 * 60 * 1000;
const PKCE_NONCE_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Strictly sanitize a post-login redirect path to eliminate open-redirect attacks.
 * Only relative in-app paths starting with a single '/' (excluding '/auth/*' loops,
 * protocol-relative '//', backslashes, schemes, and control chars) are accepted.
 */
export function sanitizeReturnToPath(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return "/";
  if (!trimmed.startsWith("/")) return "/";
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return "/";
  if (trimmed.includes("\\") || trimmed.includes("://")) return "/";
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return "/";
  }
  if (trimmed === "/auth" || trimmed.startsWith("/auth/")) return "/";
  return trimmed;
}

/**
 * Validate the shape and cryptographic relationship of the signed browser transaction.
 * A valid cookie signature alone is not enough: stale deployments, old cookie formats,
 * and malformed-but-signed payloads must fail closed before token exchange.
 */
export function isValidOidcPkceTransaction(
  value: unknown,
  nowMs = Date.now()
): value is OidcPkceTransaction {
  if (!value || typeof value !== "object" || !Number.isSafeInteger(nowMs)) return false;
  const tx = value as Partial<OidcPkceTransaction>;
  if (
    typeof tx.state !== "string" ||
    !PKCE_NONCE_PATTERN.test(tx.state) ||
    typeof tx.nonce !== "string" ||
    !PKCE_NONCE_PATTERN.test(tx.nonce) ||
    typeof tx.codeVerifier !== "string" ||
    !PKCE_VERIFIER_PATTERN.test(tx.codeVerifier) ||
    typeof tx.codeChallenge !== "string" ||
    !PKCE_CHALLENGE_PATTERN.test(tx.codeChallenge) ||
    !Number.isSafeInteger(tx.issuedAtMs) ||
    !Number.isSafeInteger(tx.expiresAtMs)
  ) {
    return false;
  }

  const issuedAtMs = tx.issuedAtMs as number;
  const expiresAtMs = tx.expiresAtMs as number;
  if (
    issuedAtMs > nowMs + 60_000 ||
    expiresAtMs <= nowMs ||
    expiresAtMs <= issuedAtMs ||
    expiresAtMs - issuedAtMs > MAX_PKCE_TRANSACTION_TTL_MS
  ) {
    return false;
  }

  const expectedChallenge = createHash("sha256")
    .update(tx.codeVerifier, "ascii")
    .digest("base64url");
  if (tx.returnTo !== undefined && sanitizeReturnToPath(tx.returnTo) !== tx.returnTo) {
    return false;
  }
  if (
    tx.tenantId !== undefined &&
    (typeof tx.tenantId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tx.tenantId))
  ) {
    return false;
  }
  if (
    tx.providerIssuer !== undefined &&
    (typeof tx.providerIssuer !== "string" || tx.providerIssuer.length < 8 || tx.providerIssuer.length > 2048)
  ) {
    return false;
  }
  return expectedChallenge === tx.codeChallenge;
}

export function createPkceTransaction(
  nowMs = Date.now(),
  ttlMs = MAX_PKCE_TRANSACTION_TTL_MS,
  returnTo?: unknown,
  binding?: { tenantId?: string; providerIssuer?: string }
): OidcPkceTransaction {
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > MAX_PKCE_TRANSACTION_TTL_MS) {
    throw new Error("OIDC PKCE transaction clock and TTL must be safe integers within the 10-minute limit");
  }
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return {
    state: randomBytes(24).toString("base64url"),
    nonce: randomBytes(24).toString("base64url"),
    codeVerifier,
    codeChallenge,
    returnTo: sanitizeReturnToPath(returnTo),
    ...(binding?.tenantId ? { tenantId: binding.tenantId } : {}),
    ...(binding?.providerIssuer ? { providerIssuer: binding.providerIssuer } : {}),
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
  };
}

export class OidcClient {
  private discoveryCache: OidcDiscoveryDoc | null = null;
  private discoveryFetchedAtMs = 0;
  private jwksCache = new Map<string, KeyObject>();
  private jwksFetchedAtMs = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;

  private assertSafeEndpointUrl(rawUrl: string, label: string): void {
    const parsed = new URL(rawUrl);
    if ((parsed.protocol !== "https:" && !this.config.allowHttpIssuer) || parsed.username || parsed.password || parsed.hash) {
      throw new HandrailError("POLICY_UNAVAILABLE", `OIDC ${label} URL is unsafe`);
    }
    if (!this.config.allowHttpIssuer && isBlockedSsrfHost(parsed.hostname)) {
      throw new HandrailError("POLICY_UNAVAILABLE", `OIDC ${label} host is blocked by SSRF policy`);
    }
  }

  constructor(readonly config: OidcConfig) {
    const issuerUrl = new URL(config.issuer);
    if ((issuerUrl.protocol !== "https:" && !config.allowHttpIssuer) || issuerUrl.username || issuerUrl.password || issuerUrl.hash || issuerUrl.search) {
      throw new Error("HANDRAIL_OIDC_ISSUER must be a clean HTTPS issuer URL");
    }
    if (!config.allowHttpIssuer && isBlockedSsrfHost(issuerUrl.hostname)) {
      throw new Error("HANDRAIL_OIDC_ISSUER host is blocked by SSRF policy");
    }
    const redirectUrl = new URL(config.redirectUri);
    const isDevLoopbackRedirect =
      process.env.NODE_ENV !== "production" &&
      redirectUrl.protocol === "http:" &&
      (redirectUrl.hostname === "127.0.0.1" || redirectUrl.hostname === "localhost");
    if (
      (redirectUrl.protocol !== "https:" && !config.allowHttpIssuer && !isDevLoopbackRedirect) ||
      redirectUrl.username ||
      redirectUrl.password ||
      redirectUrl.hash
    ) {
      throw new Error("HANDRAIL_OIDC_REDIRECT_URI must be a clean HTTPS redirect URI");
    }
    this.fetchImpl = config.fetchFn ?? fetch;
    this.nowMs = config.now ?? (() => Date.now());
  }

  async resolveEndpoints(): Promise<OidcDiscoveryDoc> {
    if (
      this.config.authorizationEndpoint &&
      this.config.tokenEndpoint &&
      this.config.jwksUri
    ) {
      const explicit = {
        issuer: this.config.issuer,
        authorization_endpoint: this.config.authorizationEndpoint,
        token_endpoint: this.config.tokenEndpoint,
        jwks_uri: this.config.jwksUri,
      };
      this.assertSafeEndpointUrl(explicit.authorization_endpoint, "authorization_endpoint");
      this.assertSafeEndpointUrl(explicit.token_endpoint, "token_endpoint");
      this.assertSafeEndpointUrl(explicit.jwks_uri, "jwks_uri");
      return explicit;
    }
    if (this.discoveryCache && this.nowMs() - this.discoveryFetchedAtMs < 15 * 60 * 1000) {
      return this.discoveryCache;
    }

    const wellKnownUrl = `${this.config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
    const res = await this.fetchImpl(wellKnownUrl, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new HandrailError("POLICY_UNAVAILABLE", `OIDC discovery failed with HTTP ${res.status}`);
    }
    const doc = (await res.json()) as Partial<OidcDiscoveryDoc>;
    if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new HandrailError("POLICY_UNAVAILABLE", "OIDC discovery document missing required endpoints");
    }
    if (doc.issuer !== this.config.issuer) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC discovery issuer does not match configured issuer");
    }
    this.assertSafeEndpointUrl(doc.authorization_endpoint, "authorization_endpoint");
    this.assertSafeEndpointUrl(doc.token_endpoint, "token_endpoint");
    this.assertSafeEndpointUrl(doc.jwks_uri, "jwks_uri");
    this.discoveryCache = {
      issuer: doc.issuer,
      authorization_endpoint: doc.authorization_endpoint,
      token_endpoint: doc.token_endpoint,
      jwks_uri: doc.jwks_uri,
    };
    this.discoveryFetchedAtMs = this.nowMs();
    return this.discoveryCache;
  }

  async buildAuthorizationUrl(
    tx: OidcPkceTransaction,
    options?: { prompt?: "login"; maxAge?: number }
  ): Promise<string> {
    const endpoints = await this.resolveEndpoints();
    const url = new URL(endpoints.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", this.config.redirectUri);
    url.searchParams.set("scope", this.config.scopes ?? "openid profile email");
    url.searchParams.set("state", tx.state);
    url.searchParams.set("nonce", tx.nonce);
    url.searchParams.set("code_challenge", tx.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (options?.prompt) {
      url.searchParams.set("prompt", options.prompt);
    }
    if (typeof options?.maxAge === "number" && Number.isSafeInteger(options.maxAge) && options.maxAge >= 0) {
      url.searchParams.set("max_age", String(options.maxAge));
    }
    return url.toString();
  }

  async exchangeAuthorizationCode(code: string, codeVerifier: string): Promise<{ idToken: string }> {
    const endpoints = await this.resolveEndpoints();
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.redirectUri,
      client_id: this.config.clientId,
      code_verifier: codeVerifier,
    });
    if (this.config.clientSecret) {
      form.set("client_secret", this.config.clientSecret);
    }

    const res = await this.fetchImpl(endpoints.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new HandrailError("UNAUTHENTICATED", `OIDC token exchange failed (HTTP ${res.status})`);
    }
    const body = (await res.json()) as { id_token?: unknown };
    if (typeof body.id_token !== "string" || body.id_token.length === 0) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC token response omitted id_token");
    }
    return { idToken: body.id_token };
  }

  private async fetchJwksKey(kid: string, algorithm: string, forceRefresh = false): Promise<KeyObject | null> {
    const cacheKey = `${kid}:${algorithm}`;
    const cacheFresh = this.nowMs() - this.jwksFetchedAtMs < 5 * 60 * 1000;
    if (!forceRefresh && cacheFresh && this.jwksCache.has(cacheKey)) {
      return this.jwksCache.get(cacheKey) ?? null;
    }
    const endpoints = await this.resolveEndpoints();
    const res = await this.fetchImpl(endpoints.jwks_uri, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new HandrailError("POLICY_UNAVAILABLE", `OIDC JWKS fetch failed (HTTP ${res.status})`);
    }
    const body = (await res.json()) as { keys?: JwkEntry[] };
    const entries = Array.isArray(body.keys) ? body.keys : [];
    const nextCache = new Map<string, KeyObject>();
    for (const jwk of entries) {
      if (!jwk.kid || (jwk.use && jwk.use !== "sig")) continue;
      if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes("verify")) continue;
      const algs: string[] = [];
      if (jwk.kty === "RSA") algs.push("RS256");
      else if (jwk.kty === "EC" && jwk.crv === "P-256") algs.push("ES256");
      else if (jwk.kty === "OKP" && jwk.crv === "Ed25519") algs.push("EdDSA");
      for (const alg of algs) {
        if (jwk.alg && jwk.alg !== alg) continue;
        try {
          const keyObj = createPublicKey({ key: jwk, format: "jwk" });
          nextCache.set(`${jwk.kid}:${alg}`, keyObj);
        } catch {
          // Ignore malformed/unsupported JWK entries.
        }
      }
    }
    this.jwksCache = nextCache;
    this.jwksFetchedAtMs = this.nowMs();
    return this.jwksCache.get(cacheKey) ?? null;
  }

  async verifyIdToken(idToken: string, expectedNonce: string): Promise<VerifiedOidcPrincipal> {
    const parts = idToken.split(".");
    if (parts.length !== 3) {
      throw new HandrailError("UNAUTHENTICATED", "Malformed OIDC ID token");
    }
    const [headerB64, payloadB64, sigB64] = parts;

    let header: { alg?: string; kid?: string };
    let payload: {
      iss?: string;
      sub?: string;
      aud?: string | string[];
      azp?: string;
      exp?: number;
      iat?: number;
      nbf?: number;
      nonce?: string;
      auth_time?: number;
      amr?: unknown;
      acr?: unknown;
      email?: string;
      email_verified?: boolean;
      [key: string]: unknown;
    };
    try {
      header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as typeof header;
      payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as typeof payload;
    } catch {
      throw new HandrailError("UNAUTHENTICATED", "Unparseable OIDC ID token");
    }

    if (!header.alg || !ALLOWED_ALGS.has(header.alg)) {
      throw new HandrailError("UNAUTHENTICATED", `Unsupported OIDC JWT algorithm '${String(header.alg)}'`);
    }
    if (!header.kid || typeof header.kid !== "string") {
      throw new HandrailError("UNAUTHENTICATED", "OIDC ID token must include a signing key ID");
    }

    let pubKey = await this.fetchJwksKey(header.kid, header.alg, false);
    if (!pubKey) {
      pubKey = await this.fetchJwksKey(header.kid, header.alg, true);
    }
    if (!pubKey) {
      throw new HandrailError("UNAUTHENTICATED", "No matching signing key in OIDC JWKS");
    }

    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const sigBuf = Buffer.from(sigB64, "base64url");
    let sigOk = false;
    if (header.alg === "EdDSA") {
      sigOk = cryptoVerify(null, signingInput, pubKey, sigBuf);
    } else if (header.alg === "RS256") {
      sigOk = cryptoVerify("sha256", signingInput, pubKey, sigBuf);
    } else if (header.alg === "ES256") {
      sigOk = cryptoVerify("sha256", signingInput, { key: pubKey, dsaEncoding: "ieee-p1363" }, sigBuf);
    }
    if (!sigOk) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC ID token signature verification failed");
    }

    const nowMs = this.nowMs();
    if (payload.iss !== this.config.issuer) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC issuer mismatch");
    }
    const audiences = Array.isArray(payload.aud)
      ? payload.aud
      : typeof payload.aud === "string"
        ? [payload.aud]
        : [];
    if (audiences.length !== 1 || audiences[0] !== this.config.clientId) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC audience must exactly match the configured client ID");
    }
    if (payload.azp !== undefined && payload.azp !== this.config.clientId) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC authorized party (azp) mismatch");
    }
    if (!payload.sub || typeof payload.sub !== "string") {
      throw new HandrailError("UNAUTHENTICATED", "OIDC token missing sub claim");
    }
    const nonceOk =
      typeof payload.nonce === "string" &&
      timingSafeEqual(
        createHash("sha256").update(payload.nonce, "utf8").digest(),
        createHash("sha256").update(expectedNonce, "utf8").digest()
      );
    if (!nonceOk) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC nonce mismatch");
    }
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowMs >= payload.exp * 1000) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC ID token expired");
    }
    const maxTokenAgeMs = (this.config.maxIdTokenAgeSeconds ?? 600) * 1000;
    if (
      typeof payload.iat !== "number" ||
      !Number.isFinite(payload.iat) ||
      payload.iat * 1000 > nowMs + 60_000 ||
      nowMs - payload.iat * 1000 > maxTokenAgeMs ||
      (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || nowMs < payload.nbf * 1000 - 60_000))
    ) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC ID token temporal claims invalid or too old");
    }

    const claimName = this.config.roleClaim ?? "groups";
    const rawGroups = payload[claimName];
    const groups = Array.isArray(rawGroups)
      ? rawGroups.filter((g): g is string => typeof g === "string")
      : typeof rawGroups === "string"
        ? [rawGroups]
        : [];

    // In partner observer mode, require the explicit IdP group allowlist.
    // Hosted organization mode uses the verified issuer+subject and active
    // tenant membership/role bindings as its authorization boundary.
    if (!this.config.allowOrganizationAdministration) {
      if (!this.config.allowedAuditorGroups || this.config.allowedAuditorGroups.length === 0) {
        throw new HandrailError("POLICY_UNAVAILABLE", "OIDC observer group allowlist is not configured");
      }
      const allowed = groups.some((g) => this.config.allowedAuditorGroups!.includes(g));
      if (!allowed) {
        throw new HandrailError("FORBIDDEN", "OIDC principal is not a member of an authorized Handrail pilot group");
      }
    }

    const amrList = Array.isArray(payload.amr)
      ? payload.amr.filter((v): v is string => typeof v === "string").map((v) => v.toLowerCase())
      : [];
    const isSyntheticDemoMfa =
      payload[SYNTHETIC_DEMO_MFA_CLAIM] === true ||
      payload.acr === SYNTHETIC_DEMO_MFA_ACR ||
      amrList.includes("synthetic_demo_mfa");
    const hasMfaAmr = amrList.includes("mfa");
    const hasMfaAcr =
      typeof payload.acr === "string" &&
      payload.acr !== SYNTHETIC_DEMO_MFA_ACR &&
      Boolean(this.config.allowedMfaAcrValues?.includes(payload.acr));
    const maxMfaAgeMs = (this.config.maxMfaAgeSeconds ?? 900) * 1000;
    const authTimeValid =
      typeof payload.auth_time === "number" &&
      Number.isFinite(payload.auth_time) &&
      nowMs - payload.auth_time * 1000 <= maxMfaAgeMs &&
      payload.auth_time * 1000 <= nowMs + 60_000;
    // Synthetic demo MFA NEVER satisfies production IdP MFA verification (HR-D12-006).
    const productionMode = process.env.NODE_ENV === "production";
    const mfaVerifiedViaIdp = !(productionMode && isSyntheticDemoMfa) && (hasMfaAmr || hasMfaAcr) && authTimeValid;

    return {
      sub: payload.sub,
      tenantId: this.config.tenantId,
      // Shadow pilot strictly grants read-only auditor role from OIDC federation.
      role: "auditor",
      mfaVerifiedViaIdp,
      syntheticDemoMfa: isSyntheticDemoMfa,
      groups,
      email: typeof payload.email === "string" && payload.email.trim().length > 0
        ? payload.email.trim().toLowerCase()
        : undefined,
      emailVerified: payload.email_verified === true,
      mfaVerifiedAtMs: mfaVerifiedViaIdp && typeof payload.auth_time === "number"
        ? payload.auth_time * 1000
        : undefined,
    };
  }
}
