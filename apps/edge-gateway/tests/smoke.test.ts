import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("@handrail/edge-gateway production entrypoint", () => {
  it("never imports or bundles TestFaultInjector into production runtime", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../src/index.ts"), "utf8");
    const dist = readFileSync(resolve(import.meta.dirname, "../dist/index.js"), "utf8");

    for (const content of [src, dist]) {
      expect(content).not.toMatch(/from\s+["'].*failpoints/);
      expect(content).not.toContain("TestFaultInjector");
      expect(content).not.toContain("injectOnce");
      expect(content).not.toContain("injectAlways");
    }
  });
});
