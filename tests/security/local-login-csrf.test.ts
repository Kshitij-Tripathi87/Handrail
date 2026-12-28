import { afterEach, describe, expect, it } from "vitest";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

function cookieHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) return "";
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  return values.map((value) => value.split(";")[0]).join("; ");
}

describe("local development authentication CSRF boundary", () => {
  let harness: FullPilotHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it("rejects a password login without CSRF and accepts an anonymous CSRF-bound login", async () => {
    harness = await createFullPilotHarness("local-login-csrf");
    const csrf = await harness.app.inject({ method: "GET", url: "/auth/csrf" });
    expect(csrf.statusCode).toBe(200);

    const anonymousCookies = cookieHeader(csrf.headers["set-cookie"]);
    const csrfToken = (csrf.json() as { csrfToken: string }).csrfToken;
    const payload = {
      tenant_id: harness.tenantAId,
      username: "reviewer",
      password: "correct-horse-battery",
    };

    const denied = await harness.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { cookie: anonymousCookies },
      payload,
    });
    expect(denied.statusCode).toBe(403);

    const accepted = await harness.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { cookie: anonymousCookies, "x-csrf-token": csrfToken },
      payload,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({
      authenticated: true,
      tenant_id: harness.tenantAId,
      role: "reviewer",
      roles: ["reviewer"],
      auth_method: "local_dev",
      subject: "reviewer",
    });

    const sessionSetCookie = accepted.headers["set-cookie"];
    const sessionCookieHeader = cookieHeader(sessionSetCookie);
    const sessionCookieLine = Array.isArray(sessionSetCookie)
      ? sessionSetCookie.find((value) => value.startsWith("handrail_cp_session="))
      : sessionSetCookie;
    expect(sessionCookieLine).toContain("HttpOnly");
    expect(sessionCookieLine).toContain("SameSite=Strict");

    const me = await harness.app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: sessionCookieHeader },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      authenticated: true,
      tenant_id: harness.tenantAId,
      role: "reviewer",
      roles: ["reviewer"],
    });
  });
});
