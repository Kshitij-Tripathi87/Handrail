import { describe, expect, it } from "vitest";
import { validateStdioCliConfig } from "./cli.js";

describe("handrail-mcp stdio CLI config validation", () => {
  it("fails closed when HANDRAIL_BASE_URL or HANDRAIL_TOKEN is missing", () => {
    expect(() => validateStdioCliConfig({})).toThrow(/HANDRAIL_BASE_URL/);
    expect(() => validateStdioCliConfig({ HANDRAIL_BASE_URL: "http://127.0.0.1:4173" })).toThrow(
      /HANDRAIL_TOKEN/
    );
  });

  it("rejects non-HTTP schemes or URLs with embedded credentials", () => {
    expect(() =>
      validateStdioCliConfig({
        HANDRAIL_BASE_URL: "file:///etc/passwd",
        HANDRAIL_TOKEN: "hr_ag_test",
      })
    ).toThrow(/http: or https:/);

    expect(() =>
      validateStdioCliConfig({
        HANDRAIL_BASE_URL: "http://user:pass@127.0.0.1:4173",
        HANDRAIL_TOKEN: "hr_ag_test",
      })
    ).toThrow(/userinfo/);
  });

  it("normalizes trailing slashes and passes optional environment and undo token", () => {
    const cfg = validateStdioCliConfig({
      HANDRAIL_BASE_URL: "http://127.0.0.1:4173/",
      HANDRAIL_TOKEN: "hr_ag_test_token",
      HANDRAIL_ENVIRONMENT: "pilot-shadow",
    });
    expect(cfg).toEqual({
      baseUrl: "http://127.0.0.1:4173",
      token: "hr_ag_test_token",
      environment: "pilot-shadow",
      undoToken: undefined,
    });
  });
});
