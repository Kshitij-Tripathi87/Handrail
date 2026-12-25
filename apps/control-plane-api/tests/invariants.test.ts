import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("@handrail/control-plane-api architectural invariants (INV-3)", () => {
  it("never imports target DB drivers, db-adapters, or references TARGET_DATABASE_URL", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@handrail/db-adapters"]).toBeUndefined();
    expect(pkg.dependencies["mysql2"]).toBeUndefined();

    for (const file of ["../src/app.ts", "../src/index.ts"]) {
      const content = readFileSync(resolve(import.meta.dirname, file), "utf8");
      expect(content).not.toContain("TARGET_DATABASE_URL");
      expect(content).not.toContain("mysql2");
      expect(content).not.toContain("@handrail/db-adapters");
    }
  });
});
