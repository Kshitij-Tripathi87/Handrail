import { describe, expect, it } from "vitest";
import {
  createPkceTransaction,
  isValidOidcPkceTransaction,
} from "./oidc.js";

describe("OIDC PKCE browser transaction", () => {
  const nowMs = 1_800_000_000_000;

  it("creates a valid S256 transaction with bounded lifetime", () => {
    const tx = createPkceTransaction(nowMs);

    expect(isValidOidcPkceTransaction(tx, nowMs)).toBe(true);
    expect(tx.expiresAtMs - tx.issuedAtMs).toBe(10 * 60 * 1000);
    expect(tx.codeVerifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(tx.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("accepts a transaction immediately before expiry and rejects it at expiry", () => {
    const tx = createPkceTransaction(nowMs);

    expect(isValidOidcPkceTransaction(tx, tx.expiresAtMs - 1)).toBe(true);
    expect(isValidOidcPkceTransaction(tx, tx.expiresAtMs)).toBe(false);
  });

  it("rejects malformed state, nonce, verifier and challenge fields", () => {
    const tx = createPkceTransaction(nowMs);

    expect(isValidOidcPkceTransaction({ ...tx, state: "short" }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, nonce: "short" }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, codeVerifier: "not-a-pkce-verifier" }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, codeChallenge: "A".repeat(43) }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction(null, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction("not-an-object", nowMs)).toBe(false);
  });

  it("rejects expired, future-issued, overlong and internally inconsistent transactions", () => {
    const tx = createPkceTransaction(nowMs);

    expect(isValidOidcPkceTransaction({ ...tx, expiresAtMs: nowMs }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, issuedAtMs: nowMs + 60_001 }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, expiresAtMs: tx.issuedAtMs + 10 * 60 * 1000 + 1 }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, expiresAtMs: tx.issuedAtMs }, nowMs)).toBe(false);
    expect(isValidOidcPkceTransaction({ ...tx, issuedAtMs: Number.NaN }, nowMs)).toBe(false);
  });

  it("rejects unsafe transaction clock and TTL values at creation", () => {
    expect(() => createPkceTransaction(Number.NaN)).toThrow();
    expect(() => createPkceTransaction(nowMs, 0)).toThrow();
    expect(() => createPkceTransaction(nowMs, 10 * 60 * 1000 + 1)).toThrow();
  });
});
