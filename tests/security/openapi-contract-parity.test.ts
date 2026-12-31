import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ALERT_RULE_TYPES } from "@handrail/contracts";

const ROOT = resolve(import.meta.dirname, "../..");

function normalizePathShape(pathStr: string): string {
  return pathStr
    .replace(/:([a-zA-Z0-9_]+)/g, "{param}")
    .replace(/\{[^}]+\}/g, "{param}");
}

function collectRegisteredFastifyRoutes(): Array<{ method: string; path: string; shape: string; file: string }> {
  const routesDir = resolve(ROOT, "apps/control-plane-api/src/routes");
  const files = [
    resolve(ROOT, "apps/control-plane-api/src/app.ts"),
    ...readdirSync(routesDir)
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => resolve(routesDir, f)),
  ];

  const found: Array<{ method: string; path: string; shape: string; file: string }> = [];
  const seen = new Set<string>();

  for (const file of files) {
    const src = readFileSync(file, "utf8");
    // Matches both single-line and multi-line app.get|post|patch|put|delete( ... "/path" )
    const re = /\bapp\.(get|post|patch|put|delete)\s*(?:<[\s\S]*?>)?\s*\(\s*["'](\/[^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const method = m[1].toUpperCase();
      const rawPath = m[2];
      const shape = `${method} ${normalizePathShape(rawPath)}`;
      if (!seen.has(shape)) {
        seen.add(shape);
        found.push({
          method,
          path: rawPath,
          shape,
          file: file.replace(`${ROOT}`, "").replace(/^[\\/]/, ""),
        });
      }
    }
  }
  return found.sort((a, b) => a.shape.localeCompare(b.shape));
}

function collectOpenApiRoutes(yamlText: string): Set<string> {
  const routes = new Set<string>();
  let currentPath: string | null = null;
  for (const line of yamlText.split(/\r?\n/)) {
    const pathMatch = /^ {2}(\/[^:\s]+):\s*$/.exec(line);
    if (pathMatch) {
      currentPath = pathMatch[1];
      continue;
    }
    if (/^\S/.test(line) && !line.startsWith("#")) {
      currentPath = null;
      continue;
    }
    const methodMatch = /^ {4}(get|post|patch|put|delete):\s*$/.exec(line);
    if (methodMatch && currentPath) {
      routes.add(`${methodMatch[1].toUpperCase()} ${normalizePathShape(currentPath)}`);
    }
  }
  return routes;
}

describe("OpenAPI 3.1 Contract Parity (PR-G API Freeze)", () => {
  const specPath = resolve(ROOT, "packages/contracts/openapi/control-plane.v1.yaml");
  const specText = readFileSync(specPath, "utf8");

  it("documents every registered Control Plane Fastify route (method + path shape) in control-plane.v1.yaml", () => {
    const registered = collectRegisteredFastifyRoutes();
    const documented = collectOpenApiRoutes(specText);

    expect(registered.length).toBeGreaterThanOrEqual(85);

    const missing = registered
      .filter((r) => !documented.has(r.shape))
      .map((r) => `${r.method} ${r.path} (${r.file})`);

    expect(missing).toEqual([]);
  });

  it("documents all deterministic AlertRuleType values and optimistic-concurrency fields", () => {
    for (const ruleType of ALERT_RULE_TYPES) {
      expect(specText).toContain(ruleType);
    }
    expect(specText).toContain("expected_updated_at");
    expect(specText).toContain("x-csrf-token");
    expect(specText).toContain("ErrorResponse");
  });
});
