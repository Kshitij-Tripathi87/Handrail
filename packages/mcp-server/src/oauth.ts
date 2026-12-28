import { createHash, createPublicKey, createVerify, timingSafeEqual, verify as cryptoVerify } from "node:crypto";

/**
 * OAuth 2.1 + RFC 8707 Resource Indicator, PKCE & dynamic JWKS key discovery/rotation
 * for Handrail Streamable HTTP MCP Transport.
 */

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
  bearer_methods_supported: ["header"];
}

export interface VerifiedMcpToken {
  sub: string;
  aud: string;
  scopes: string[];
  expiresAtMs: number;
}

export interface OAuthVerifierConfig {
  expectedResource: string;
  authorizationServers: string[];
  scopesSupported?: string[];
  publicKeysByKid?: Record<string, string>;
  jwksUri?: string;
  jwksCacheTtlMs?: number;
  fetchImpl?: typeof fetch;
  staticTokens?: Record<string, VerifiedMcpToken>;
  allowedOrigins?: string[];
  maxConcurrentRequests?: number;
  maxConcurrentPerSession?: number;
  now?: () => Date;
  maxRequestBytes?: number;
}

function lookupStaticToken(
  staticTokens: Record<string, VerifiedMcpToken> | undefined,
  rawToken: string
): VerifiedMcpToken | undefined {
  if (!staticTokens) return undefined;
  const rawDigest = createHash("sha256").update(rawToken, "utf8").digest();
  let matched: VerifiedMcpToken | undefined;
  for (const [key, val] of Object.entries(staticTokens)) {
    if (!Object.hasOwn(staticTokens, key)) continue;
    const keyDigest = createHash("sha256").update(key, "utf8").digest();
    if (timingSafeEqual(rawDigest, keyDigest)) {
      matched = val;
    }
  }
  return matched;
}

export class DynamicJwksResolver {
  private cachedKeys: Record<string, string> = {};
  private fetchedAtMs = 0;
  private lastRefreshAttemptMs = 0;

  constructor(
    private readonly jwksUri: string,
    private readonly ttlMs = 300_000,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
    private readonly minRefreshCooldownMs = 30_000
  ) {}

  async getPublicKeyPem(kid: string): Promise<string | undefined> {
    const nowMs = this.now().getTime();
    const expired = nowMs - this.fetchedAtMs >= this.ttlMs;
    if (!expired && Object.hasOwn(this.cachedKeys, kid)) {
      return this.cachedKeys[kid];
    }
    if (this.lastRefreshAttemptMs > 0 && nowMs - this.lastRefreshAttemptMs < this.minRefreshCooldownMs) {
      return Object.hasOwn(this.cachedKeys, kid) ? this.cachedKeys[kid] : undefined;
    }
    await this.refresh();
    return Object.hasOwn(this.cachedKeys, kid) ? this.cachedKeys[kid] : undefined;
  }

  async refresh(): Promise<void> {
    this.lastRefreshAttemptMs = this.now().getTime();
    const res = await this.fetchImpl(this.jwksUri, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return;
    const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
    const next: Record<string, string> = {};
    for (const jwk of body.keys ?? []) {
      if (typeof jwk.kid !== "string") continue;
      if (jwk.use !== undefined && jwk.use !== "sig") continue;
      try {
        const keyObj = createPublicKey({ key: jwk as never, format: "jwk" });
        next[jwk.kid] = keyObj.export({ type: "spki", format: "pem" }).toString();
      } catch {
        // Skip unsupported JWK entries cleanly
      }
    }
    this.cachedKeys = next;
    this.fetchedAtMs = this.now().getTime();
  }
}

export async function verifyMcpAccessTokenAsync(
  rawToken: string,
  requiredScope: string,
  cfg: OAuthVerifierConfig,
  jwksResolver?: DynamicJwksResolver
): Promise<
  { ok: true; principal: VerifiedMcpToken } | { ok: false; status: 401 | 403; error: string; description: string }
> {
  if (!jwksResolver || lookupStaticToken(cfg.staticTokens, rawToken)) {
    return verifyMcpAccessToken(rawToken, requiredScope, cfg);
  }
  const parts = rawToken.split(".");
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: "invalid_token", description: "Malformed Bearer JWT" };
  }
  let kid: string | undefined;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { kid?: string };
    kid = header.kid;
  } catch {
    return { ok: false, status: 401, error: "invalid_token", description: "Malformed Bearer JWT header" };
  }
  const mergedKeys: Record<string, string> = { ...(cfg.publicKeysByKid ?? {}) };
  if (kid && !mergedKeys[kid]) {
    const discovered = await jwksResolver.getPublicKeyPem(kid);
    if (discovered) mergedKeys[kid] = discovered;
  }
  return verifyMcpAccessToken(rawToken, requiredScope, { ...cfg, publicKeysByKid: mergedKeys });
}

export function buildProtectedResourceMetadata(cfg: OAuthVerifierConfig): ProtectedResourceMetadata {
  return {
    resource: cfg.expectedResource,
    authorization_servers: cfg.authorizationServers,
    scopes_supported: cfg.scopesSupported ?? ["handrail:read", "handrail:propose", "handrail:apply", "handrail:undo"],
    bearer_methods_supported: ["header"],
  };
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  const computed = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(expectedChallenge, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildWwwAuthenticateHeader(resourceMetadataUrl: string, error?: string, errorDesc?: string): string {
  const parts = [`Bearer resource_metadata="${resourceMetadataUrl}"`];
  if (error) parts.push(`error="${error}"`);
  if (errorDesc) parts.push(`error_description="${errorDesc.replace(/"/g, "'")}"`);
  return parts.join(", ");
}

/**
 * Verifies an OAuth 2.1 access token (EdDSA/RS256 JWT or registered static token) and
 * enforces RFC 8707 exact `aud` / `resource` match plus expiry and scope.
 */
export function verifyMcpAccessToken(
  rawToken: string,
  requiredScope: string,
  cfg: OAuthVerifierConfig
): { ok: true; principal: VerifiedMcpToken } | { ok: false; status: 401 | 403; error: string; description: string } {
  const nowMs = (cfg.now ? cfg.now() : new Date()).getTime();
  let claims: VerifiedMcpToken;

  const staticMatch = lookupStaticToken(cfg.staticTokens, rawToken);
  if (staticMatch) {
    claims = staticMatch;
  } else {
    const parts = rawToken.split(".");
    if (parts.length !== 3) {
      return { ok: false, status: 401, error: "invalid_token", description: "Malformed Bearer JWT" };
    }
    try {
      const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
        alg?: string;
        kid?: string;
      };
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
        sub?: string;
        iss?: string;
        aud?: string | string[];
        scope?: string;
        exp?: number;
        nbf?: number;
        iat?: number;
      };
      const key =
        header.kid && cfg.publicKeysByKid && Object.hasOwn(cfg.publicKeysByKid, header.kid)
          ? cfg.publicKeysByKid[header.kid]
          : undefined;
      if (!key) {
        return { ok: false, status: 401, error: "invalid_token", description: "Unknown signing key id" };
      }
      const signingInput = `${parts[0]}.${parts[1]}`;
      const sig = Buffer.from(parts[2], "base64url");
      let validSig = false;
      if (header.alg === "EdDSA") {
        validSig = cryptoVerify(null, Buffer.from(signingInput, "utf8"), key, sig);
      } else if (header.alg === "RS256") {
        validSig = createVerify("RSA-SHA256").update(signingInput).verify(key, sig);
      }
      if (!validSig) {
        return { ok: false, status: 401, error: "invalid_token", description: "Invalid JWT signature" };
      }
      const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (
        !payload.sub ||
        !payload.iss ||
        !cfg.authorizationServers.includes(payload.iss) ||
        !audiences.includes(cfg.expectedResource) ||
        typeof payload.exp !== "number" ||
        !Number.isFinite(payload.exp)
      ) {
        return { ok: false, status: 401, error: "invalid_token", description: "Missing or invalid issuer, audience, subject, or expiry claim" };
      }
      if (
        (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || nowMs < payload.nbf * 1000)) ||
        (payload.iat !== undefined && (!Number.isFinite(payload.iat) || payload.iat * 1000 > nowMs + 60_000))
      ) {
        return { ok: false, status: 401, error: "invalid_token", description: "Token is not yet valid or has an invalid issued-at time" };
      }
      claims = {
        sub: payload.sub,
        aud: cfg.expectedResource,
        scopes: typeof payload.scope === "string" ? payload.scope.split(/\s+/).filter(Boolean) : [],
        expiresAtMs: payload.exp * 1000,
      };
    } catch {
      return { ok: false, status: 401, error: "invalid_token", description: "Unparseable Bearer JWT" };
    }
  }

  if (nowMs >= claims.expiresAtMs) {
    return { ok: false, status: 401, error: "invalid_token", description: "Access token expired" };
  }
  if (claims.aud !== cfg.expectedResource) {
    return { ok: false, status: 403, error: "insufficient_scope", description: "RFC 8707 resource/audience mismatch" };
  }
  if (requiredScope && !claims.scopes.includes(requiredScope)) {
    return { ok: false, status: 403, error: "insufficient_scope", description: `Missing required scope '${requiredScope}'` };
  }
  return { ok: true, principal: claims };
}
