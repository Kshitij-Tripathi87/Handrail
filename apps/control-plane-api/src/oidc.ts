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
  verify as cryptoVerify,
  type JsonWebKey as NodeJsonWebKey,
  type KeyObject,
} from "node:crypto";
import { HandrailError, type RbacRole } from "@handrail/contracts";

const ALLOWED_ALGS = new Set(["RS256", "ES256", "EdDSA"]);
const MFA_AMR_VALUES = new Set(["mfa", "hwk", "otp", "totp", "webauthn", "fido", "swk"]);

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
  /** Default false: keeps partner pilot read-only (Gate G7 required before enabling). */
  allowProductionApprovals?: boolean;
  maxMfaAgeSeconds?: number;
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
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface VerifiedOidcPrincipal {
  sub: string;
  tenantId: string;
  role: RbacRole;
  mfaVerifiedViaIdp: boolean;
  groups: string[];
  email?: string;
}

export function createPkceTransaction(nowMs = Date.now(), ttlMs = 10 * 60 * 1000): OidcPkceTransaction {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return {
    state: randomBytes(24).toString("base64url"),
    nonce: randomBytes(24).toString("base64url"),
    codeVerifier,
    codeChallenge,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
  };
}

export class OidcClient {
  private discoveryCache: OidcDiscoveryDoc | null = null;
  private jwksCache = new Map<string, KeyObject>();
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;

  constructor(readonly config: OidcConfig) {
    const issuerUrl = new URL(config.issuer);
    if (issuerUrl.protocol !== "https:" && !config.allowHttpIssuer) {
      throw new Error("HANDRAIL_OIDC_ISSUER must use HTTPS");
    }
    const redirectUrl = new URL(config.redirectUri);
    if (redirectUrl.protocol !== "https:" && !config.allowHttpIssuer) {
      throw new Error("HANDRAIL_OIDC_REDIRECT_URI must use HTTPS");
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
      return {
        issuer: this.config.issuer,
        authorization_endpoint: this.config.authorizationEndpoint,
        token_endpoint: this.config.tokenEndpoint,
        jwks_uri: this.config.jwksUri,
      };
    }
    if (this.discoveryCache) return this.discoveryCache;

    const wellKnownUrl = `${this.config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
    const res = await this.fetchImpl(wellKnownUrl, { headers: { Accept: "application/json" } });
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
    this.discoveryCache = {
      issuer: doc.issuer,
      authorization_endpoint: doc.authorization_endpoint,
      token_endpoint: doc.token_endpoint,
      jwks_uri: doc.jwks_uri,
    };
    return this.discoveryCache;
  }

  async buildAuthorizationUrl(tx: OidcPkceTransaction): Promise<string> {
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

  private async fetchJwksKey(kid: string | undefined, forceRefresh = false): Promise<KeyObject | null> {
    if (!forceRefresh && kid && this.jwksCache.has(kid)) {
      return this.jwksCache.get(kid) ?? null;
    }
    const endpoints = await this.resolveEndpoints();
    const res = await this.fetchImpl(endpoints.jwks_uri, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      throw new HandrailError("POLICY_UNAVAILABLE", `OIDC JWKS fetch failed (HTTP ${res.status})`);
    }
    const body = (await res.json()) as { keys?: JwkEntry[] };
    const entries = Array.isArray(body.keys) ? body.keys : [];
    const nextCache = new Map<string, KeyObject>();
    let fallbackKey: KeyObject | null = null;
    for (const jwk of entries) {
      if (jwk.use && jwk.use !== "sig") continue;
      try {
        const keyObj = createPublicKey({ key: jwk, format: "jwk" });
        if (jwk.kid) nextCache.set(jwk.kid, keyObj);
        if (!fallbackKey && entries.length === 1) fallbackKey = keyObj;
      } catch {
        // Ignore malformed/unsupported JWK entries in a multi-key set
      }
    }
    this.jwksCache = nextCache;
    if (kid) return this.jwksCache.get(kid) ?? null;
    return fallbackKey;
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

    let pubKey = await this.fetchJwksKey(header.kid, false);
    if (!pubKey) {
      pubKey = await this.fetchJwksKey(header.kid, true);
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
    if (!audiences.includes(this.config.clientId)) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC audience mismatch");
    }
    if (audiences.length > 1 && payload.azp !== this.config.clientId) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC authorized party (azp) mismatch");
    }
    if (!payload.sub || typeof payload.sub !== "string") {
      throw new HandrailError("UNAUTHENTICATED", "OIDC token missing sub claim");
    }
    if (!payload.nonce || payload.nonce !== expectedNonce) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC nonce mismatch");
    }
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowMs >= payload.exp * 1000) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC ID token expired");
    }
    if (
      (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || nowMs < payload.nbf * 1000 - 60_000)) ||
      (payload.iat !== undefined && (!Number.isFinite(payload.iat) || payload.iat * 1000 > nowMs + 60_000))
    ) {
      throw new HandrailError("UNAUTHENTICATED", "OIDC ID token temporal claims invalid");
    }

    const claimName = this.config.roleClaim ?? "groups";
    const rawGroups = payload[claimName];
    const groups = Array.isArray(rawGroups)
      ? rawGroups.filter((g): g is string => typeof g === "string")
      : typeof rawGroups === "string"
        ? [rawGroups]
        : [];

    if (this.config.allowedAuditorGroups && this.config.allowedAuditorGroups.length > 0) {
      const allowed = groups.some((g) => this.config.allowedAuditorGroups!.includes(g));
      if (!allowed) {
        throw new HandrailError("FORBIDDEN", "OIDC principal is not a member of an authorized Handrail pilot group");
      }
    }

    const amrList = Array.isArray(payload.amr)
      ? payload.amr.filter((v): v is string => typeof v === "string").map((v) => v.toLowerCase())
      : [];
    const hasMfaAmr = amrList.some((v) => MFA_AMR_VALUES.has(v));
    const hasMfaAcr = typeof payload.acr === "string" && /(mfa|aal2|aal3|phr)/i.test(payload.acr);
    const maxMfaAgeMs = (this.config.maxMfaAgeSeconds ?? 900) * 1000;
    const authTimeValid =
      typeof payload.auth_time === "number" &&
      Number.isFinite(payload.auth_time) &&
      nowMs - payload.auth_time * 1000 <= maxMfaAgeMs &&
      payload.auth_time * 1000 <= nowMs + 60_000;
    const mfaVerifiedViaIdp = (hasMfaAmr || hasMfaAcr) && authTimeValid;

    return {
      sub: payload.sub,
      tenantId: this.config.tenantId,
      // Shadow pilot strictly grants read-only auditor role from OIDC federation.
      role: "auditor",
      mfaVerifiedViaIdp,
      groups,
      email: typeof payload.email === "string" ? payload.email : undefined,
    };
  }
}
