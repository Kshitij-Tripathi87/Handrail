# SOURCE PART 011

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `packages/mcp-server/tests/mcp.test.ts`

- Blob SHA: `21eed613adc3c2587f244102176fa214deed56c9a4e904760e8895a63a487d18`
- Characters: 7659

```typescript
import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { HandrailClient } from "@handrail/sdk";
import {
  createHttpMcpServer,
  HandrailMcpCore,
  MCP_TOOL_NAMES,
  verifyPkceS256,
} from "../src/index.js";

function makeEdDsaJwt(payload: Record<string, unknown>, kid: string, privateKeyPem: string): string {
  const h = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign(null, Buffer.from(`${h}.${p}`, "utf8"), privateKeyPem).toString("base64url");
  return `${h}.${p}.${sig}`;
}

describe("@handrail/mcp-server", () => {
  let serverToClose: ReturnType<typeof createHttpMcpServer> | null = null;

  afterEach(async () => {
    if (serverToClose) {
      await new Promise<void>((resolve) => serverToClose?.close(() => resolve()));
      serverToClose = null;
    }
  });

  it("exposes strictly the 5 Handbook §7.4 tools and never exposes admin or SQL tools", async () => {
    const client = new HandrailClient({ baseUrl: "http://127.0.0.1:1", token: "hr_ag_k_x" });
    const core = new HandrailMcpCore({ client });

    const listResp = await core.handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (listResp?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(tools.map((t) => t.name)).not.toContain("approve");
    expect(tools.map((t) => t.name)).not.toContain("run_sql");
    expect(tools.map((t) => t.name)).not.toContain("publish_policy");

    const badCall = await core.handleRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "approve", arguments: {} },
    });
    expect(badCall?.error?.code).toBe(-32601);
  });

  it("verifies PKCE S256 and serves HTTP MCP with RFC 8707 WWW-Authenticate + EdDSA JWT", async () => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256(`${verifier}x`, challenge)).toBe(false);

    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/v1/allowed-actions")) {
        return new Response(
          JSON.stringify({ actions: [{ action: "customer.set_support_tier", version: 1, inputSchema: {} }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          proposal_id: "11111111-1111-4111-8111-111111111111",
          status: "PROPOSED",
          request_digest: "abc",
          duplicate: false,
        }),
        { status: 202, headers: { "Content-Type": "application/json" } }
      );
    };

    const sdkClient = new HandrailClient({
      baseUrl: "http://mock.handrail.local",
      token: "hr_ag_k_1",
      fetchImpl: mockFetch,
    });
    const core = new HandrailMcpCore({ client: sdkClient, environment: "staging" });

    const fixedNow = new Date("2026-12-25T10:00:00Z");
    const resourceUrl = "https://mcp.handrail.test";
    serverToClose = createHttpMcpServer(
      core,
      {
        expectedResource: resourceUrl,
        authorizationServers: ["https://auth.handrail.test"],
        publicKeysByKid: { "auth-k1": publicKey },
        now: () => fixedNow,
      },
      (principal) => (principal.sub === "agent-1" ? { client: sdkClient } : null)
    );

    await new Promise<void>((resolve) => serverToClose?.listen(0, "127.0.0.1", () => resolve()));
    const port = (serverToClose.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Protected resource metadata endpoint
    const metaRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
    expect(metaRes.status).toBe(200);
    expect((await metaRes.json()).resource).toBe(resourceUrl);

    // Unauthenticated POST -> 401 + RFC 8707 WWW-Authenticate
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("resource_metadata=");

    // Wrong audience JWT is rejected as an authentication failure (401)
    const expSec = Math.floor(fixedNow.getTime() / 1000) + 600;
    const wrongAudJwt = makeEdDsaJwt(
      { sub: "agent-1", iss: "https://auth.handrail.test", aud: "https://other.resource", scope: "handrail:read handrail:propose", exp: expSec },
      "auth-k1",
      privateKey
    );
    const wrongAud = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${wrongAudJwt}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(wrongAud.status).toBe(401);

    const wrongIssuerJwt = makeEdDsaJwt(
      { sub: "agent-1", iss: "https://evil.handrail.test", aud: resourceUrl, scope: "handrail:read handrail:propose", exp: expSec },
      "auth-k1",
      privateKey
    );
    const wrongIssuer = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${wrongIssuerJwt}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });
    expect(wrongIssuer.status).toBe(401);

    const unmappedJwt = makeEdDsaJwt(
      { sub: "unmapped-agent", iss: "https://auth.handrail.test", aud: resourceUrl, scope: "handrail:read", exp: expSec },
      "auth-k1",
      privateKey
    );
    const unmapped = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${unmappedJwt}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
    });
    expect(unmapped.status).toBe(403);

    // Valid RFC 8707 JWT -> 200 and proposes change via SDK
    const goodJwt = makeEdDsaJwt(
      { sub: "agent-1", iss: "https://auth.handrail.test", aud: resourceUrl, scope: "handrail:read handrail:propose", exp: expSec },
      "auth-k1",
      privateKey
    );
    const proposeRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${goodJwt}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "propose_change",
          arguments: {
            action_name: "customer.set_support_tier",
            environment: "staging",
            parameters: { customer_id: "cus_101", support_tier: "priority" },
            reason: "MCP call",
            mode: "shadow",
            idempotency_key: "mcp-k-1",
          },
        },
      }),
    });
    expect(proposeRes.status).toBe(200);
    const rpcBody = (await proposeRes.json()) as {
      result: { isError: boolean; structuredContent: { proposal_id: string } };
    };
    expect(rpcBody.result.isError).toBe(false);
    expect(rpcBody.result.structuredContent.proposal_id).toBe("11111111-1111-4111-8111-111111111111");
  });
});
```


## FILE: `packages/mcp-server/tests/streamable-http.test.ts`

- Blob SHA: `81dd66ee80e8bb2a11543fc8965b0ea4b7417a88a124f7afd47ec51f914b4ce0`
- Characters: 5863

```typescript
import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { HandrailClient } from "@handrail/sdk";
import { createHttpMcpServer, HandrailMcpCore } from "../src/index.js";

function makeJwt(
  payload: Record<string, unknown>,
  kid: string,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid }), "utf8").toString("base64url");
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = cryptoSign(null, Buffer.from(`${header}.${body}`, "utf8"), privateKey).toString("base64url");
  return `${header}.${body}.${sig}`;
}

describe("@handrail/mcp-server Streamable HTTP, Origin, JWKS & backpressure (Phase 5)", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((r) => s.close(() => r()));
      }
    }
  });

  it("enforces Origin allowlist, Mcp-Session-Id lifecycle (POST/GET/DELETE), dynamic JWKS rotation, and 429/-32029 backpressure", async () => {
    const kp1 = generateKeyPairSync("ed25519");
    const jwk1 = { ...(kp1.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "jwks-k1", use: "sig" };

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });
    let callCount = 0;

    const stubClient = {
      listAllowedActions: async () => {
        callCount += 1;
        if (callCount === 2) {
          await slowGate;
        }
        return [{ action: "customer.set_support_tier", version: 1, inputSchema: { type: "object" } }];
      },
    } as unknown as HandrailClient;

    const core = new HandrailMcpCore({ client: stubClient, environment: "staging" });
    const server = createHttpMcpServer(
      core,
      {
        expectedResource: "https://mcp.handrail.local",
        authorizationServers: ["https://auth.handrail.local"],
        jwksUri: "https://auth.handrail.local/.well-known/jwks.json",
        allowedOrigins: ["https://console.handrail.local"],
        maxConcurrentPerSession: 1,
        maxConcurrentRequests: 2,
        fetchImpl: async () =>
          new Response(JSON.stringify({ keys: [jwk1] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
      (principal) => (principal.sub === "agent-1" ? { client: stubClient } : null)
    );
    servers.push(server);

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const token = makeJwt(
      {
        sub: "agent-1",
        iss: "https://auth.handrail.local",
        aud: "https://mcp.handrail.local",
        scope: "handrail:read handrail:propose",
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      "jwks-k1",
      kp1.privateKey
    );

    // 1. Disallowed Origin rejected with 403
    const badOrigin = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.attacker.example",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(badOrigin.status).toBe(403);

    // 2. Valid JWKS token + allowed Origin creates Mcp-Session-Id
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://console.handrail.local",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();

    // 3. Per-session backpressure returns 429 / JSON-RPC -32029 while 1 slow call is in-flight
    const slowReq = fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId!,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_allowed_actions", arguments: { environment: "staging" } },
      }),
    });
    await new Promise((r) => setTimeout(r, 40));
    const overLimit = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
    });
    expect(overLimit.status).toBe(429);
    const overBody = (await overLimit.json()) as { error: { code: number } };
    expect(overBody.error.code).toBe(-32029);

    releaseSlow();
    const slowRes = await slowReq;
    expect(slowRes.status).toBe(200);

    // 4. DELETE /mcp tears down session cleanly (204), subsequent use returns 404
    const delRes = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}`, "Mcp-Session-Id": sessionId! },
    });
    expect(delRes.status).toBe(204);

    const afterDel = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" }),
    });
    expect(afterDel.status).toBe(404);
  });
});
```


## FILE: `packages/mcp-server/tsconfig.json`

- Blob SHA: `5ffb9a5bbbb9cce7948d512dbeb4214a3f578585f2aa07349205516eedc2788c`
- Characters: 366

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/observability/package.json`

- Blob SHA: `2861799acefe22fe0097f20dcb51ef57725d3013bcb5e99775a321f26a6f7ae3`
- Characters: 435

```json
{
  "name": "@handrail/observability",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/observability/src/index.ts`

- Blob SHA: `e48c54ff99f3a9348b070e0a5eaba4c4ce36654b1a5ac9dade942e99456cc5c1`
- Characters: 11695

```typescript
import { randomBytes } from "node:crypto";

/**
 * Handrail Telemetry & OpenTelemetry-compatible Metric Registry (Handbook §11.1, Defect D3 fix).
 * - Fixed-bucket histograms (O(1) memory, zero RSS leak under sustained load)
 * - Bounded ring-buffer span store (max 2048 spans)
 * - Strict low-cardinality label guard on Prometheus metrics
 * - Strict secret/PII attribute redaction (T22)
 * - W3C traceparent context propagation & optional OTLP/HTTP JSON exporter
 */

export const HANDRAIL_CORE_METRICS = [
  "handrail_proposals_submitted_total",
  "handrail_proposals_approved_total",
  "handrail_proposals_rejected_total",
  "handrail_proposals_expired_total",
  "handrail_executions_applied_total",
  "handrail_executions_stale_total",
  "handrail_executions_failed_total",
  "handrail_undo_requested_total",
  "handrail_undo_completed_total",
  "handrail_undo_blocked_total",
  "handrail_reconciliation_required_total",
  "handrail_kill_switch_activations_total",
] as const;

export type HandrailCounterName = (typeof HANDRAIL_CORE_METRICS)[number];

export type HandrailHistogramName =
  | "handrail_proposal_execution_duration_ms"
  | "handrail_edge_heartbeat_age_ms"
  | "handrail_api_request_duration_ms"
  | "handrail_model_call_duration_ms";

export const DEFAULT_HISTOGRAM_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;

const FORBIDDEN_ATTR_PATTERN = /(email|phone|payment|secret|token|password|authorization|cookie|preimage)/i;

const HIGH_CARDINALITY_LABEL_KEYS = new Set([
  "proposal_id",
  "user_id",
  "run_id",
  "request_id",
  "trace_id",
  "span_id",
  "lease_id",
  "customer_id",
  "agent_id",
  "idempotency_key",
]);

export function assertLowCardinalityLabels(labels: Record<string, string>): void {
  for (const key of Object.keys(labels)) {
    const normalized = key.toLowerCase();
    if (HIGH_CARDINALITY_LABEL_KEYS.has(normalized)) {
      throw new Error(
        `High-cardinality Prometheus label '${key}' is forbidden on metrics; attach it to trace spans instead`
      );
    }
    if (FORBIDDEN_ATTR_PATTERN.test(normalized)) {
      throw new Error(`Sensitive Prometheus label '${key}' is forbidden`);
    }
  }
}

export function redactTelemetryAttributes(
  attrs: Record<string, string | number | boolean>,
  additionalRedactKeys: string[] = []
): Record<string, string | number | boolean> {
  const blockedSet = new Set(additionalRedactKeys.map((k) => k.toLowerCase()));
  const safe: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (blockedSet.has(k.toLowerCase()) || FORBIDDEN_ATTR_PATTERN.test(k)) {
      safe[k] = "[REDACTED]";
    } else {
      safe[k] = v;
    }
  }
  return safe;
}

export interface TraceContext {
  traceId: string;
  spanId: string;
  traceFlags: string;
}

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export function parseTraceparent(header: string | undefined): TraceContext | null {
  if (!header) return null;
  const m = TRACEPARENT_RE.exec(header.trim().toLowerCase());
  if (!m) return null;
  if (/^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1], spanId: m[2], traceFlags: m[3] };
}

export function createTraceContext(parent?: TraceContext | null): TraceContext {
  return {
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    traceFlags: parent?.traceFlags ?? "01",
  };
}

export function formatTraceparent(ctx: TraceContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.traceFlags}`;
}

export interface TelemetrySpan {
  name: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  attributes: Record<string, string | number | boolean>;
  durationMs: number;
  recordedAt: string;
}

interface FixedBucketHistogram {
  readonly bounds: readonly number[];
  readonly counts: number[]; // length === bounds.length + 1 (last is +Inf)
  count: number;
  sum: number;
  max: number;
}

function createHistogram(bounds: readonly number[] = DEFAULT_HISTOGRAM_BUCKETS_MS): FixedBucketHistogram {
  return {
    bounds,
    counts: new Array<number>(bounds.length + 1).fill(0),
    count: 0,
    sum: 0,
    max: 0,
  };
}

export interface HandrailTelemetryOptions {
  maxSpans?: number;
  otlpEndpoint?: string;
  serviceName?: string;
}

export class HandrailTelemetry {
  private readonly counters = new Map<HandrailCounterName, number>();
  private readonly labeledCounters = new Map<string, { name: string; labels: Record<string, string>; value: number }>();
  private readonly histograms = new Map<string, FixedBucketHistogram>();
  private readonly spanRing: Array<TelemetrySpan | undefined>;
  private readonly maxSpans: number;
  private spanHead = 0;
  private spanCount = 0;
  private readonly otlpEndpoint?: string;
  private readonly serviceName: string;

  constructor(options: HandrailTelemetryOptions = {}) {
    this.maxSpans = Math.max(1, options.maxSpans ?? 2048);
    this.spanRing = new Array<TelemetrySpan | undefined>(this.maxSpans);
    this.otlpEndpoint = options.otlpEndpoint;
    this.serviceName = options.serviceName ?? "handrail-control-plane";
    for (const metric of HANDRAIL_CORE_METRICS) {
      this.counters.set(metric, 0);
    }
  }

  inc(metric: HandrailCounterName, delta = 1): void {
    this.counters.set(metric, (this.counters.get(metric) ?? 0) + delta);
  }

  incLabeled(metric: string, labels: Record<string, string>, delta = 1): void {
    assertLowCardinalityLabels(labels);
    const key = `${metric}|${Object.keys(labels)
      .sort()
      .map((k) => `${k}=${labels[k]}`)
      .join(",")}`;
    const existing = this.labeledCounters.get(key);
    if (existing) {
      existing.value += delta;
    } else if (this.labeledCounters.size < 4096) {
      this.labeledCounters.set(key, { name: metric, labels: { ...labels }, value: delta });
    }
  }

  observeHistogram(name: HandrailHistogramName, value: number): void {
    let hist = this.histograms.get(name);
    if (!hist) {
      hist = createHistogram();
      this.histograms.set(name, hist);
    }
    const safeVal = Number.isFinite(value) && value >= 0 ? value : 0;
    hist.count += 1;
    hist.sum += safeVal;
    if (safeVal > hist.max) hist.max = safeVal;
    for (let i = 0; i < hist.bounds.length; i += 1) {
      if (safeVal <= hist.bounds[i]) {
        hist.counts[i] += 1;
      }
    }
    hist.counts[hist.bounds.length] += 1;
  }

  recordSpan(
    name: string,
    attributes: Record<string, string | number | boolean>,
    durationMs: number,
    additionalRedactKeys: string[] = [],
    nowIso = new Date().toISOString(),
    trace?: { traceId?: string; spanId?: string; parentSpanId?: string }
  ): TelemetrySpan {
    const span: TelemetrySpan = {
      name,
      ...(trace?.traceId ? { traceId: trace.traceId } : {}),
      ...(trace?.spanId ? { spanId: trace.spanId } : {}),
      ...(trace?.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
      attributes: redactTelemetryAttributes(attributes, additionalRedactKeys),
      durationMs,
      recordedAt: nowIso,
    };
    this.spanRing[this.spanHead] = span;
    this.spanHead = (this.spanHead + 1) % this.maxSpans;
    if (this.spanCount < this.maxSpans) {
      this.spanCount += 1;
    }
    return span;
  }

  private getOrderedSpans(): TelemetrySpan[] {
    const out: TelemetrySpan[] = [];
    const start = this.spanCount < this.maxSpans ? 0 : this.spanHead;
    for (let i = 0; i < this.spanCount; i += 1) {
      const idx = (start + i) % this.maxSpans;
      const item = this.spanRing[idx];
      if (item) out.push(item);
    }
    return out;
  }

  snapshot(): {
    counters: Record<HandrailCounterName, number>;
    histograms: Record<string, { count: number; sum: number; avg: number; max: number; buckets: Record<string, number> }>;
    spans: TelemetrySpan[];
  } {
    const counters = {} as Record<HandrailCounterName, number>;
    for (const m of HANDRAIL_CORE_METRICS) {
      counters[m] = this.counters.get(m) ?? 0;
    }
    const histograms: Record<
      string,
      { count: number; sum: number; avg: number; max: number; buckets: Record<string, number> }
    > = {};
    for (const [k, h] of this.histograms.entries()) {
      const buckets: Record<string, number> = {};
      for (let i = 0; i < h.bounds.length; i += 1) {
        buckets[String(h.bounds[i])] = h.counts[i];
      }
      buckets["+Inf"] = h.counts[h.bounds.length];
      histograms[k] = {
        count: h.count,
        sum: h.sum,
        avg: h.count > 0 ? h.sum / h.count : 0,
        max: h.max,
        buckets,
      };
    }
    return { counters, histograms, spans: this.getOrderedSpans() };
  }

  toPrometheusText(): string {
    const lines: string[] = [];
    for (const m of HANDRAIL_CORE_METRICS) {
      lines.push(`# TYPE ${m} counter`);
      lines.push(`${m} ${this.counters.get(m) ?? 0}`);
    }
    const seenLabeled = new Set<string>();
    for (const entry of this.labeledCounters.values()) {
      if (!seenLabeled.has(entry.name)) {
        lines.push(`# TYPE ${entry.name} counter`);
        seenLabeled.add(entry.name);
      }
      const labelStr = Object.entries(entry.labels)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}="${v.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`)
        .join(",");
      lines.push(`${entry.name}{${labelStr}} ${entry.value}`);
    }
    for (const [k, h] of this.histograms.entries()) {
      lines.push(`# TYPE ${k} histogram`);
      for (let i = 0; i < h.bounds.length; i += 1) {
        lines.push(`${k}_bucket{le="${h.bounds[i]}"} ${h.counts[i]}`);
      }
      lines.push(`${k}_bucket{le="+Inf"} ${h.counts[h.bounds.length]}`);
      lines.push(`${k}_count ${h.count}`);
      lines.push(`${k}_sum ${h.sum}`);
    }
    return `${lines.join("\n")}\n`;
  }

  /**
   * Builds an OTLP/HTTP JSON trace payload from the bounded span ring buffer
   * and optionally exports it without blocking the request path.
   */
  buildOtlpTracePayload(): Record<string, unknown> {
    const spans = this.getOrderedSpans().map((s) => {
      const endNs = BigInt(Date.parse(s.recordedAt) || 0) * 1_000_000n;
      const durNs = BigInt(Math.max(0, Math.round(s.durationMs * 1_000_000)));
      const startNs = endNs > durNs ? endNs - durNs : 0n;
      return {
        traceId: s.traceId ?? "00000000000000000000000000000000",
        spanId: s.spanId ?? "0000000000000000",
        ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
        name: s.name,
        kind: 1,
        startTimeUnixNano: startNs.toString(),
        endTimeUnixNano: endNs.toString(),
        attributes: Object.entries(s.attributes).map(([key, val]) => ({
          key,
          value:
            typeof val === "boolean"
              ? { boolValue: val }
              : typeof val === "number"
                ? { doubleValue: val }
                : { stringValue: val },
        })),
      };
    });
    return {
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: "service.name", value: { stringValue: this.serviceName } }],
          },
          scopeSpans: [{ scope: { name: "@handrail/observability", version: "0.1.0" }, spans }],
        },
      ],
    };
  }

  async flushOtlp(endpoint = this.otlpEndpoint, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    if (!endpoint) return false;
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.buildOtlpTracePayload()),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  }
}
```


## FILE: `packages/observability/tests/observability.test.ts`

- Blob SHA: `9921d60dea4b03699a824e4ba308b8818c4913dbce0fd1e28ae9eac8a14207e5`
- Characters: 3090

```typescript
import { describe, expect, it } from "vitest";
import {
  assertLowCardinalityLabels,
  createTraceContext,
  formatTraceparent,
  HandrailTelemetry,
  parseTraceparent,
} from "../src/index.js";

describe("@handrail/observability bounded telemetry (Defect D3 fix)", () => {
  it("uses fixed-bucket histograms with O(1) memory even after 10,000 samples", () => {
    const telemetry = new HandrailTelemetry();
    for (let i = 0; i < 10_000; i += 1) {
      telemetry.observeHistogram("handrail_api_request_duration_ms", (i % 6000) + 1);
    }
    const snap = telemetry.snapshot();
    const h = snap.histograms["handrail_api_request_duration_ms"];
    expect(h.count).toBe(10_000);
    expect(h.buckets["+Inf"]).toBe(10_000);
    expect(Object.keys(h.buckets).length).toBe(11);

    const prom = telemetry.toPrometheusText();
    expect(prom).toContain('handrail_api_request_duration_ms_bucket{le="250"}');
    expect(prom).toContain('handrail_api_request_duration_ms_bucket{le="+Inf"} 10000');
    expect(prom).toContain("handrail_api_request_duration_ms_count 10000");
  });

  it("caps stored spans with a bounded ring buffer and redacts sensitive fields", () => {
    const telemetry = new HandrailTelemetry({ maxSpans: 32, serviceName: "test-cp" });
    for (let i = 0; i < 500; i += 1) {
      telemetry.recordSpan(
        `span-${i}`,
        { seq: i, email: "secret@example.com", token: "hr_ag_leaked" },
        12.5,
        [],
        "2026-12-26T10:00:00.000Z"
      );
    }
    const spans = telemetry.snapshot().spans;
    expect(spans).toHaveLength(32);
    expect(spans[0].name).toBe("span-468");
    expect(spans[31].name).toBe("span-499");
    expect(spans[0].attributes.email).toBe("[REDACTED]");
    expect(spans[0].attributes.token).toBe("[REDACTED]");

    const otlp = telemetry.buildOtlpTracePayload() as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: unknown[] }> }>;
    };
    expect(otlp.resourceSpans[0].scopeSpans[0].spans).toHaveLength(32);
  });

  it("rejects high-cardinality and sensitive labels on Prometheus counters", () => {
    const telemetry = new HandrailTelemetry();
    expect(() => assertLowCardinalityLabels({ proposal_id: "p1" })).toThrow(/High-cardinality/);
    expect(() => telemetry.incLabeled("handrail_http_requests_total", { user_id: "u1" })).toThrow(
      /High-cardinality/
    );
    expect(() => telemetry.incLabeled("handrail_http_requests_total", { auth_token: "x" })).toThrow(/Sensitive/);
    telemetry.incLabeled("handrail_http_requests_total", { method: "POST", status_class: "2xx" });
    expect(telemetry.toPrometheusText()).toContain(
      'handrail_http_requests_total{method="POST",status_class="2xx"} 1'
    );
  });

  it("round-trips W3C traceparent headers", () => {
    const parent = createTraceContext();
    const header = formatTraceparent(parent);
    const parsed = parseTraceparent(header);
    expect(parsed).toEqual(parent);
    expect(parseTraceparent("invalid")).toBeNull();
    expect(parseTraceparent("00-00000000000000000000000000000000-1234567890abcdef-01")).toBeNull();
  });
});
```


## FILE: `packages/observability/tsconfig.json`

- Blob SHA: `5ffb9a5bbbb9cce7948d512dbeb4214a3f578585f2aa07349205516eedc2788c`
- Characters: 366

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/policy/package.json`

- Blob SHA: `d815e3b7e6cfba61922b9d33020cc6a6556eda37eb5755dfcc67d3708ddab729`
- Characters: 694

```json
{
  "name": "@handrail/policy",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/action-contracts": "workspace:*",
    "@handrail/contracts": "workspace:*",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0",
    "yaml": "^2.4.2"
  }
}
```


## FILE: `packages/policy/src/index.ts`

- Blob SHA: `c50c0c45103733c6a460d8a08fe947f532d813cb52aa34d42aef3072358a5c37`
- Characters: 10350

```typescript
import { z } from "zod";
import { createHash } from "node:crypto";
import { canonicalizeJson, type PolicyResult, type OperationName, type SupportTier } from "@handrail/contracts";

/**
 * Policy YAML schema (mirrors starter/policy.yaml, extends as needed).
 * The evaluator consumes this structure and is the ONLY place that
 * implements policy logic — not SQL, not prompts, not config files.
 */

export const AllowedTransitionSchema = z.object({
  from: z.string(),
  to: z.string(),
  decision: z.enum(["allow", "deny", "require_approval", "no_op"]),
  approverRole: z.string().optional(),
  approvalTtlSeconds: z.number().int().positive().optional(),
});
export type AllowedTransition = z.infer<typeof AllowedTransitionSchema>;

export const DenyIfSchema = z.enum([
  "missing_trusted_actor",
  "missing_resource_version",
  "missing_policy_version",
  "caller_has_direct_target_write_access",
  "operation_or_field_unknown",
  "target_or_resource_not_allowlisted",
  "approval_expired_or_already_used",
  "resource_version_changed",
  "policy_or_approver_revoked",
  "kill_switch_enabled",
]);
export type DenyIf = z.infer<typeof DenyIfSchema>;

export const PolicyOperationSchema = z.object({
  target: z.string().min(1),
  allowedResourceIds: z.array(z.string()).min(1),
  allowedFields: z.array(z.string()).min(1),
  allowedTransitions: z.array(AllowedTransitionSchema).min(1),
  denyIf: z.array(DenyIfSchema).optional().default([]),
});
export type PolicyOperation = z.infer<typeof PolicyOperationSchema>;

export const PolicyDocumentSchema = z.object({
  schemaVersion: z.number().int().min(1).max(99),
  policyId: z.string().min(1),
  environment: z.string().min(1),
  defaultDecision: z.enum(["allow", "deny"]),
  validUntil: z.string().datetime(),
  operations: z.record(PolicyOperationSchema),
});
export type PolicyDocument = z.infer<typeof PolicyDocumentSchema>;

export const PolicyVersionSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  version: z.number().int().positive(),
  digest: z.string(), // SHA-256 of normalized JSON
  policyDocument: PolicyDocumentSchema,
  validUntil: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type PolicyVersion = z.infer<typeof PolicyVersionSchema>;

// ---------------------------------------------------------------------------
// Evaluator context
// ---------------------------------------------------------------------------

export interface EvaluatorContext {
  operation: OperationName;
  target: string;
  resourceId: string;
  currentSupportTier: SupportTier;
  proposedSupportTier: SupportTier;
  resourceVersion: number | null;
  policyVersion: PolicyVersion | null;
  environment: string;
  // Trusted facts gathered server-side, never from the caller:
  trustedActor: { id: string; kind: string; role: string } | null;
  killSwitchEnabled: boolean;
  // deny_if pre-conditions already checked:
  missingTrustedActor: boolean;
  missingResourceVersion: boolean;
  missingPolicyVersion: boolean;
  callerHasDirectTargetWriteAccess: boolean;
  operationOrFieldUnknown: boolean;
  targetOrResourceNotAllowlisted: boolean;
}

// ---------------------------------------------------------------------------
// Deterministic evaluator
// ---------------------------------------------------------------------------

/**
 * Pure function: same inputs → same output, zero network, zero secrets.
 * Ordering matters: deny-if first, then transition lookup, then default.
 */
export function evaluatePolicy(ctx: EvaluatorContext): PolicyResult {
  if (!ctx.policyVersion) {
    return {
      decision: "UNKNOWN",
      reason: "policy: no active policy version for this environment",
      policyVersion: undefined,
      policyDigest: undefined,
    };
  }

  const policy = ctx.policyVersion.policyDocument;

  if (!policy) {
    return {
      decision: "UNKNOWN",
      reason: "policy: no active policy version for this environment",
      policyVersion: undefined,
      policyDigest: undefined,
    };
  }

  if (new Date(policy.validUntil) < new Date()) {
    return {
      decision: "UNKNOWN",
      reason: "policy: active policy version has expired",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  const ops = policy.operations[ctx.operation];
  if (!ops) {
    return {
      decision: "DENY",
      reason: `policy: operation '${ctx.operation}' not found in active policy`,
      ruleId: "operation.unknown",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 1. Hard deny-if pre-conditions
  const hardDenialReasons: Array<{ reason: string; ruleId: string }> = [];

  if (ctx.missingTrustedActor) {
    hardDenialReasons.push({ reason: "policy: no authenticated trusted actor", ruleId: "missing_trusted_actor" });
  }
  if (ctx.callerHasDirectTargetWriteAccess) {
    hardDenialReasons.push({ reason: "policy: caller has direct target write access", ruleId: "caller_has_direct_target_write_access" });
  }
  if (ctx.operationOrFieldUnknown) {
    hardDenialReasons.push({ reason: "policy: operation or field is unknown", ruleId: "operation_or_field_unknown" });
  }
  if (ctx.targetOrResourceNotAllowlisted) {
    hardDenialReasons.push({ reason: "policy: target or resource ID is not in the allowlist", ruleId: "target_or_resource_not_allowlisted" });
  }
  if (ctx.missingResourceVersion) {
    hardDenialReasons.push({ reason: "policy: resource version could not be determined", ruleId: "missing_resource_version" });
  }
  if (ctx.missingPolicyVersion) {
    hardDenialReasons.push({ reason: "policy: policy version could not be determined", ruleId: "missing_policy_version" });
  }
  if (ctx.killSwitchEnabled) {
    hardDenialReasons.push({ reason: "policy: environment stop/kill switch is active", ruleId: "kill_switch_enabled" });
  }

  if (hardDenialReasons.length > 0) {
    return {
      decision: "DENY",
      reason: hardDenialReasons[0].reason,
      ruleId: hardDenialReasons[0].ruleId,
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 2. Check resource not allowlisted
  if (!ops.allowedResourceIds.includes(ctx.resourceId)) {
    return {
      decision: "DENY",
      reason: `policy: resource '${ctx.resourceId}' is not in the allowlist`,
      ruleId: "resource.not_allowlisted",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 3. Check field
  const allowedFields = ops.allowedFields as string[];
  // P0 only has support_tier; future ops add fields here.
  const requestedFields = Object.keys(ctx.proposedSupportTier ? { supportTier: ctx.proposedSupportTier } : {});
  for (const f of requestedFields) {
    if (!allowedFields.includes(f)) {
      return {
        decision: "DENY",
        reason: `policy: field '${f}' is not in the allowed fields`,
        ruleId: "field.not_allowed",
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    }
  }

  // 4. Match transition
  const transition = ops.allowedTransitions.find(
    (t: AllowedTransition) => t.from === ctx.currentSupportTier && t.to === ctx.proposedSupportTier
  );

  if (!transition) {
    return {
      decision: "DENY",
      reason: `policy: no rule for transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}'`,
      ruleId: "transition.not_found",
      policyVersion: ctx.policyVersion.version,
      policyDigest: ctx.policyVersion.digest,
    };
  }

  // 5. Apply decision
  switch (transition.decision) {
    case "allow":
      return {
        decision: "ALLOW",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' is allowed`,
        ruleId: transition.approverRole ?? `transition.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    case "no_op":
      return {
        decision: "NO_OP",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' is a no-op (no target mutation will occur)`,
        ruleId: transition.approverRole ?? `no_op.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    case "require_approval":
      return {
        decision: "REQUIRE_APPROVAL",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' requires human approval (role: ${transition.approverRole ?? "operations_approver"})`,
        ruleId: transition.approverRole ?? `require_approval.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    case "deny":
      return {
        decision: "DENY",
        reason: `policy: transition '${ctx.currentSupportTier}' → '${ctx.proposedSupportTier}' is denied by rule`,
        ruleId: `deny.${ctx.currentSupportTier}.${ctx.proposedSupportTier}`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
    default:
      return {
        decision: "UNKNOWN",
        reason: `policy: evaluator encountered an unknown decision for this transition`,
        policyVersion: ctx.policyVersion.version,
        policyDigest: ctx.policyVersion.digest,
      };
  }
}

// ---------------------------------------------------------------------------
// Canonical digest (for policy version binding)
// ---------------------------------------------------------------------------

export function computePolicyDigest(policyDocument: unknown): string {
  const normalized = canonicalizeJson(policyDocument);
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function computeRequestDigest(
  operation: OperationName,
  target: string,
  resourceId: string,
  arguments_: { supportTier: SupportTier },
  environment: string
): string {
  const payload = { operation, target, resourceId, arguments: arguments_, environment };
  return createHash("sha256").update(canonicalizeJson(payload), "utf8").digest("hex");
}

export * from "./v2.js";
```


## FILE: `packages/policy/src/v2.ts`

- Blob SHA: `849772d0990cb82b0f69e1371bdecef445869cef1f67101ab88da4d8e6de8c9d`
- Characters: 7851

```typescript
import { z } from "zod";
import type { CanonicalErrorCode, TerminalReason } from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";

/**
 * Deterministic Proposal Policy Evaluator v2 (Handbook §5-6, PR-001..PR-005).
 * Pure function: zero network calls, zero model inference, zero side effects.
 */

export const PolicyRuleDecision = z.enum(["allow", "deny", "require_approval"]);
export type PolicyRuleDecision = z.infer<typeof PolicyRuleDecision>;

export const PolicyActionRuleSchema = z
  .object({
    action: z.string().min(1),
    allowed_environments: z.array(z.string().min(1)).optional(),
    max_rows_override: z.number().int().positive().optional(),
    decision: PolicyRuleDecision,
    approver_role: z.string().min(1).default("reviewer"),
    approval_ttl_seconds: z.number().int().positive().default(900),
  })
  .strict();
export type PolicyActionRule = z.infer<typeof PolicyActionRuleSchema>;

export const PolicyRuleSetV2Schema = z
  .object({
    schema_version: z.literal(1),
    policy_id: z.string().min(1),
    version: z.number().int().positive(),
    environment: z.string().min(1),
    valid_until: z.string().datetime(),
    default_decision: z.literal("deny"),
    rules: z.array(PolicyActionRuleSchema),
  })
  .strict();
export type PolicyRuleSetV2 = z.infer<typeof PolicyRuleSetV2Schema>;

export interface ProposalPolicyInput {
  actionDef: ActionDefinition;
  policy: PolicyRuleSetV2 | null;
  policyDigest: string | null;
  environment: string;
  trustedActor: { id: string; role: string; active: boolean } | null;
  killSwitchActive: boolean;
  rowCount: number;
  beforeRows: Array<Record<string, unknown>>;
  proposedUpdates: Record<string, unknown>;
  now: Date;
}

export interface ProposalPolicyOutcome {
  decision: "ALLOW" | "REQUIRE_APPROVAL" | "DENY" | "NO_OP";
  reason: string;
  ruleId: string;
  terminalReason?: TerminalReason;
  errorCode?: CanonicalErrorCode;
  policyVersion?: number;
  policyDigest?: string;
  approverRole?: string;
  approvalTtlSeconds?: number;
}

export function evaluateProposalPolicy(input: ProposalPolicyInput): ProposalPolicyOutcome {
  if (input.killSwitchActive) {
    return {
      decision: "DENY",
      reason: "Environment kill switch is active",
      ruleId: "kill_switch_active",
      terminalReason: "kill_switch_blocked",
      errorCode: "KILL_SWITCH_ACTIVE",
    };
  }

  if (!input.trustedActor || !input.trustedActor.active) {
    return {
      decision: "DENY",
      reason: "No active authenticated principal",
      ruleId: "missing_trusted_actor",
      terminalReason: "policy_denied",
      errorCode: "UNAUTHENTICATED",
    };
  }

  if (!input.policy || !input.policyDigest) {
    return {
      decision: "DENY",
      reason: "No active policy bundle for environment",
      ruleId: "policy_unavailable",
      terminalReason: "policy_denied",
      errorCode: "POLICY_UNAVAILABLE",
    };
  }

  if (new Date(input.policy.valid_until) <= input.now) {
    return {
      decision: "DENY",
      reason: "Active policy version has expired",
      ruleId: "policy_expired",
      terminalReason: "policy_denied",
      errorCode: "POLICY_UNAVAILABLE",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (!input.actionDef.enabled || !input.actionDef.limits.allowed_environments.includes(input.environment)) {
    return {
      decision: "DENY",
      reason: `Action ${input.actionDef.action} is not permitted in environment '${input.environment}'`,
      ruleId: "environment_not_allowed",
      terminalReason: "policy_denied",
      errorCode: "ACTION_NOT_ALLOWED",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (input.rowCount === 0) {
    return {
      decision: "DENY",
      reason: "Target selector matched zero rows",
      ruleId: "zero_match",
      terminalReason: "policy_denied",
      errorCode: "ZERO_MATCH",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  const rule = input.policy.rules.find((r) => r.action === input.actionDef.action);
  if (!rule) {
    return {
      decision: "DENY",
      reason: `No policy rule permits '${input.actionDef.action}'`,
      ruleId: "default_deny",
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  const effectiveMaxRows = Math.min(
    input.actionDef.limits.max_rows,
    rule.max_rows_override ?? input.actionDef.limits.max_rows
  );
  if (input.rowCount > effectiveMaxRows) {
    return {
      decision: "DENY",
      reason: `Matched row count (${input.rowCount}) exceeds max_rows (${effectiveMaxRows})`,
      ruleId: "row_limit_exceeded",
      terminalReason: "policy_denied",
      errorCode: "ROW_LIMIT_EXCEEDED",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  if (rule.decision === "deny") {
    return {
      decision: "DENY",
      reason: `Policy explicitly denies '${input.actionDef.action}'`,
      ruleId: `deny.${input.actionDef.action}`,
      terminalReason: "policy_denied",
      errorCode: "POLICY_DENY",
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  const hasMutation = input.beforeRows.some((row) =>
    Object.entries(input.proposedUpdates).some(([col, val]) => row[col] !== val)
  );
  if (!hasMutation) {
    return {
      decision: "NO_OP",
      reason: "All target rows already match proposed values; zero mutation required",
      ruleId: `no_op.${input.actionDef.action}`,
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
    };
  }

  // ADR-006: production writes always require authenticated human approval during pilot.
  if (input.environment === "production" || rule.decision === "require_approval") {
    return {
      decision: "REQUIRE_APPROVAL",
      reason: `Human reviewer approval required (role: ${rule.approver_role})`,
      ruleId: `require_approval.${input.actionDef.action}`,
      policyVersion: input.policy.version,
      policyDigest: input.policyDigest,
      approverRole: rule.approver_role,
      approvalTtlSeconds: rule.approval_ttl_seconds,
    };
  }

  return {
    decision: "ALLOW",
    reason: `Non-production policy allows '${input.actionDef.action}'`,
    ruleId: `allow.${input.actionDef.action}`,
    policyVersion: input.policy.version,
    policyDigest: input.policyDigest,
  };
}

// ---------------------------------------------------------------------------
// Field-level sensitivity redaction (T22, Handbook §8.5)
// ---------------------------------------------------------------------------

export function redactRow(
  row: Record<string, unknown>,
  sensitivity: { display_columns: string[]; redact_columns: string[] }
): Record<string, unknown> {
  const redactedSet = new Set(sensitivity.redact_columns);
  const out: Record<string, unknown> = {};

  for (const col of sensitivity.display_columns) {
    if (redactedSet.has(col)) {
      out[col] = "[REDACTED]";
    } else if (col in row) {
      out[col] = row[col];
    }
  }
  return out;
}

export function redactDiffRows(
  beforeRows: Array<Record<string, unknown>>,
  proposedUpdates: Record<string, unknown>,
  sensitivity: { display_columns: string[]; redact_columns: string[] }
): Array<{ before: Record<string, unknown>; after: Record<string, unknown>; redacted_columns: string[] }> {
  const redactedCols = [...sensitivity.redact_columns];
  return beforeRows.map((row) => {
    const afterFull = { ...row, ...proposedUpdates };
    return {
      before: redactRow(row, sensitivity),
      after: redactRow(afterFull, sensitivity),
      redacted_columns: redactedCols,
    };
  });
}
```


## FILE: `packages/policy/tests/policy-v2.test.ts`

- Blob SHA: `144c53f8700f5c0b2ae3d3bd9f6369d1f69c3dc3bee11e24e0cbeee4f49e550d`
- Characters: 3446

```typescript
import { describe, expect, it } from "vitest";
import { ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML } from "@handrail/action-contracts";
import {
  evaluateProposalPolicy,
  redactDiffRows,
  redactRow,
  type PolicyRuleSetV2,
} from "../src/index.js";

const registry = new ActionRegistry();
const actionDef = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

function makeRuleSet(decision: "allow" | "deny" | "require_approval" = "allow"): PolicyRuleSetV2 {
  return {
    schema_version: 1,
    policy_id: "pilot-pol",
    version: 3,
    environment: "staging",
    valid_until: "2099-01-01T00:00:00Z",
    default_decision: "deny",
    rules: [
      {
        action: "customer.set_support_tier",
        decision,
        approver_role: "reviewer",
        approval_ttl_seconds: 900,
      },
    ],
  };
}

describe("@handrail/policy v2", () => {
  it("enforces zero-match (T04), row cap (T05), kill switch (T20), and production human approval (ADR-006)", () => {
    const base = {
      actionDef,
      policy: makeRuleSet("allow"),
      policyDigest: "digest-3",
      environment: "staging",
      trustedActor: { id: "agent-1", role: "agent", active: true },
      killSwitchActive: false,
      rowCount: 1,
      beforeRows: [{ customer_id: "cus_101", support_tier: "standard" }],
      proposedUpdates: { support_tier: "priority" },
      now: new Date("2026-12-25T00:00:00Z"),
    };

    expect(evaluateProposalPolicy({ ...base, rowCount: 0, beforeRows: [] }).errorCode).toBe("ZERO_MATCH");
    expect(evaluateProposalPolicy({ ...base, rowCount: 2 }).errorCode).toBe("ROW_LIMIT_EXCEEDED");
    expect(evaluateProposalPolicy({ ...base, killSwitchActive: true }).errorCode).toBe("KILL_SWITCH_ACTIVE");

    // Non-prod allow succeeds
    expect(evaluateProposalPolicy(base).decision).toBe("ALLOW");

    // Production forces human approval even if rule says allow (ADR-006)
    expect(evaluateProposalPolicy({ ...base, environment: "production" }).decision).toBe("REQUIRE_APPROVAL");

    // Unchanged value classifies as NO_OP
    expect(
      evaluateProposalPolicy({ ...base, proposedUpdates: { support_tier: "standard" } }).decision
    ).toBe("NO_OP");
  });

  it("redacts sensitive columns while preserving display_columns (T22)", () => {
    const raw = {
      customer_id: "cus_101",
      support_tier: "standard",
      email: "alice@example.com",
      phone: "+1-555-0199",
      payment_reference: "tok_secret_123",
    };

    const masked = redactRow(raw, actionDef.sensitivity);
    expect(masked).toEqual({ customer_id: "cus_101", support_tier: "standard" });
    expect(JSON.stringify(masked)).not.toContain("alice@example.com");
    expect(JSON.stringify(masked)).not.toContain("tok_secret_123");

    // If a sensitive column were mistakenly listed in display_columns too, redact_columns still masks it
    const forced = redactRow(raw, {
      display_columns: ["customer_id", "email"],
      redact_columns: ["email"],
    });
    expect(forced).toEqual({ customer_id: "cus_101", email: "[REDACTED]" });

    const diffs = redactDiffRows([raw], { support_tier: "priority" }, actionDef.sensitivity);
    expect(diffs[0].before).toEqual({ customer_id: "cus_101", support_tier: "standard" });
    expect(diffs[0].after).toEqual({ customer_id: "cus_101", support_tier: "priority" });
    expect(diffs[0].redacted_columns).toEqual(["email", "phone", "payment_reference"]);
  });
});
```


## FILE: `packages/policy/tests/policy.test.ts`

- Blob SHA: `c6a615770ffec719564688b24ba3b8b4bab9e22ddb3b2fe60cf657887925f203`
- Characters: 4097

```typescript
import { describe, expect, it } from "vitest";
import {
  computePolicyDigest,
  computeRequestDigest,
  evaluatePolicy,
  type EvaluatorContext,
  type PolicyVersion,
} from "../src/index.js";

function makePolicyVersion(overrideDecision?: "allow" | "deny" | "require_approval" | "no_op"): PolicyVersion {
  return {
    organizationId: "00000000-0000-0000-0000-000000000001",
    id: "00000000-0000-0000-0000-000000000010",
    version: 1,
    digest: "test-digest",
    validUntil: "2099-01-01T00:00:00Z",
    createdAt: "2026-01-01T00:00:00Z",
    policyDocument: {
      schemaVersion: 1,
      policyId: "pol-1",
      environment: "demo",
      defaultDecision: "deny",
      validUntil: "2099-01-01T00:00:00Z",
      operations: {
        "account.set_support_tier": {
          target: "demo-postgres",
          allowedResourceIds: ["acct_demo_101", "acct_demo_102"],
          allowedFields: ["supportTier"],
          allowedTransitions: [
            {
              from: "standard",
              to: "priority",
              decision: overrideDecision ?? "require_approval",
              approverRole: "operations_approver",
              approvalTtlSeconds: 900,
            },
            {
              from: "standard",
              to: "standard",
              decision: "no_op",
            },
          ],
          denyIf: ["missing_trusted_actor", "kill_switch_enabled"],
        },
      },
    },
  };
}

function baseCtx(override?: Partial<EvaluatorContext>): EvaluatorContext {
  return {
    operation: "account.set_support_tier",
    target: "demo-postgres",
    resourceId: "acct_demo_101",
    currentSupportTier: "standard",
    proposedSupportTier: "priority",
    resourceVersion: 1,
    policyVersion: makePolicyVersion(),
    environment: "demo",
    trustedActor: { id: "agent-1", kind: "agent", role: "agent" },
    killSwitchEnabled: false,
    missingTrustedActor: false,
    missingResourceVersion: false,
    missingPolicyVersion: false,
    callerHasDirectTargetWriteAccess: false,
    operationOrFieldUnknown: false,
    targetOrResourceNotAllowlisted: false,
    ...override,
  };
}

describe("@handrail/policy", () => {
  it("computes identical digests when nested policy keys are reordered and distinct digests when nested values change", () => {
    const docA = {
      schemaVersion: 1,
      operations: {
        "account.set_support_tier": { target: "demo-postgres", allowedResourceIds: ["acct_demo_101"] },
      },
    };
    const docB = {
      operations: {
        "account.set_support_tier": { allowedResourceIds: ["acct_demo_101"], target: "demo-postgres" },
      },
      schemaVersion: 1,
    };
    const docModified = {
      schemaVersion: 1,
      operations: {
        "account.set_support_tier": { target: "demo-postgres", allowedResourceIds: ["acct_demo_999"] },
      },
    };

    expect(computePolicyDigest(docA)).toBe(computePolicyDigest(docB));
    expect(computePolicyDigest(docA)).not.toBe(computePolicyDigest(docModified));
    expect(computePolicyDigest(docA)).toHaveLength(64);

    const reqA = computeRequestDigest("account.set_support_tier", "demo-postgres", "acct_demo_101", { supportTier: "priority" }, "demo");
    const reqB = computeRequestDigest("account.set_support_tier", "demo-postgres", "acct_demo_101", { supportTier: "standard" }, "demo");
    expect(reqA).not.toBe(reqB);
  });

  it("evaluates baseline policy scenarios deterministically", () => {
    expect(evaluatePolicy(baseCtx({ policyVersion: null })).decision).toBe("UNKNOWN");
    expect(evaluatePolicy(baseCtx({ missingTrustedActor: true })).decision).toBe("DENY");
    expect(evaluatePolicy(baseCtx({ killSwitchEnabled: true })).decision).toBe("DENY");
    expect(evaluatePolicy(baseCtx({ resourceId: "acct_unknown" })).decision).toBe("DENY");
    expect(evaluatePolicy(baseCtx()).decision).toBe("REQUIRE_APPROVAL");
    expect(evaluatePolicy(baseCtx({ policyVersion: makePolicyVersion("allow") })).decision).toBe("ALLOW");
    expect(evaluatePolicy(baseCtx({ proposedSupportTier: "standard" })).decision).toBe("NO_OP");
  });
});
```


## FILE: `packages/policy/tsconfig.json`

- Blob SHA: `7822a8211494b5787e05f2c1a0d8bc445da46e3b64cd6c747ff919ae71bd55ac`
- Characters: 383

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/proposal-domain/package.json`

- Blob SHA: `ab92fa40334e24ce764d661e7940d5fc02f1496cbf6cfe19dd00bff2664a395d`
- Characters: 913

```json
{
  "name": "@handrail/proposal-domain",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/action-contracts": "workspace:*",
    "@handrail/contracts": "workspace:*",
    "@handrail/edge-gateway-core": "workspace:*",
    "@handrail/evidence": "workspace:*",
    "@handrail/policy": "workspace:*",
    "pg": "^8.12.0",
    "uuid": "^10.0.0",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "@types/pg": "^8.11.6",
    "@types/uuid": "^10.0.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/proposal-domain/src/index.ts`

- Blob SHA: `c592d2456e46566d6b093aeaa614f9ae1b8787132e66da357811a1139ec092bd`
- Characters: 159

```typescript
export * from "./tokens.js";
export * from "./store.js";
export * from "./sqlite-store.js";
export * from "./postgres-store.js";
export * from "./service.js";
```


## FILE: `packages/proposal-domain/src/postgres-store.ts`

- Blob SHA: `1da3d51af3a1f9646da55c592f1f40f6d78a914449ab0f56bfa48f28d3fbae65`
- Characters: 87048

```typescript
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  canonicalizeJson,
  HandrailError,
  RbacRole,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type EdgeTaskType,
  type ProposalState,
} from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  hashAuditEvent,
  type ActionDefinitionRow,
  type AgentCheckpointRow,
  type AgentClientRow,
  type AgentRunRow,
  type AgentStepRow,
  type ApprovalDecisionRow,
  type AuditEventRow,
  type ChangeProposalRow,
  type ControlPlaneStore,
  type CreateProposalAtomicInput,
  type CreateProposalAtomicResult,
  type DelegationChainRow,
  type EnvironmentRow,
  type FederatedIdentityMembershipRow,
  type FederatedIdentityUpsertInput,
  type OutboxEventRow,
  type PolicyVersionRow,
  type ProposalSnapshotRow,
  type RateLimitDecision,
  type SigningKeyRow,
  type TenantQuotaRow,
  type TrajectoryRecordRow,
  type TransitionAtomicInput,
  type UserRow,
} from "./store.js";

function parseJsonField<T>(val: unknown): T {
  return typeof val === "string" ? (JSON.parse(val) as T) : (val as T);
}

function mapPgProposal(r: Record<string, unknown>): ChangeProposalRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    action_name: String(r.action_name),
    action_version: Number(r.action_version),
    policy_version_id: String(r.policy_version_id),
    policy_version: Number(r.policy_version),
    policy_digest: String(r.policy_digest),
    mode: r.mode as "shadow" | "live",
    status: r.status as ProposalState,
    terminal_reason: (r.terminal_reason as ChangeProposalRow["terminal_reason"]) ?? null,
    decision_source: (r.decision_source as ChangeProposalRow["decision_source"]) ?? null,
    reconciliation_required: Boolean(r.reconciliation_required),
    reconciliation_attempts: Number(r.reconciliation_attempts),
    parameters: parseJsonField<Record<string, unknown>>(r.parameters_json),
    request_digest: String(r.request_digest),
    preview_digest: r.preview_digest ? String(r.preview_digest) : null,
    target_set_digest: r.target_set_digest ? String(r.target_set_digest) : null,
    idempotency_key_hash: String(r.idempotency_key_hash),
    reason: String(r.reason),
    revision: Number(r.revision),
    expires_at: new Date(String(r.expires_at)).toISOString(),
    undo_expires_at: r.undo_expires_at ? new Date(String(r.undo_expires_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  };
}

function mapPgOutbox(r: Record<string, unknown>): OutboxEventRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    proposal_id: String(r.proposal_id),
    task_type: r.task_type as EdgeTaskType,
    delivery_state: r.delivery_state as OutboxEventRow["delivery_state"],
    lease_id: r.lease_id ? String(r.lease_id) : null,
    lease_token: r.lease_token ? String(r.lease_token) : null,
    epoch: Number(r.epoch),
    lease_expires_at: r.lease_expires_at ? new Date(String(r.lease_expires_at)).toISOString() : null,
    attempts: Number(r.attempts),
    next_attempt_at: new Date(String(r.next_attempt_at)).toISOString(),
    priority: r.priority !== undefined ? Number(r.priority) : 0,
    dead_letter_reason: r.dead_letter_reason ? String(r.dead_letter_reason) : null,
    last_error_code: r.last_error_code ? String(r.last_error_code) : null,
    replayed_from_id: r.replayed_from_id ? String(r.replayed_from_id) : null,
    created_at: new Date(String(r.created_at)).toISOString(),
  };
}

function mapPgAgentRun(r: Record<string, unknown>): AgentRunRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    delegation_id: r.delegation_id ? String(r.delegation_id) : null,
    status: r.status as AgentRunState,
    objective: String(r.objective),
    allowed_actions: parseJsonField<string[]>(r.allowed_actions_json),
    limits: parseJsonField<AgentRunLimits>(r.limits_json),
    usage: parseJsonField<AgentRunUsage>(r.usage_json),
    current_step: Number(r.current_step),
    cancel_requested: Boolean(r.cancel_requested),
    last_error: r.last_error ? String(r.last_error) : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
    expires_at: new Date(String(r.expires_at)).toISOString(),
  };
}

function mapPgDelegation(r: Record<string, unknown>): DelegationChainRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    root_agent_id: String(r.root_agent_id),
    parent_delegation_id: r.parent_delegation_id ? String(r.parent_delegation_id) : null,
    delegate_name: String(r.delegate_name),
    key_id: String(r.key_id),
    token_hash: String(r.token_hash),
    depth: Number(r.depth),
    max_depth: Number(r.max_depth),
    scopes: parseJsonField<string[]>(r.scopes_json),
    allowed_actions: parseJsonField<string[]>(r.allowed_actions_json),
    max_calls: Number(r.max_calls),
    used_calls: Number(r.used_calls),
    expires_at: new Date(String(r.expires_at)).toISOString(),
    revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
  };
}

export class PostgresControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Executes a transaction scoped strictly to `tenantId` via transaction-local
   * `set_config('app.tenant_id', $1, true)` (PgBouncer transaction-pooling safe, ADR-010).
   */
  private async runInTenantTx<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const res = await fn(client);
      await client.query("COMMIT");
      return res;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Serialized per-aggregate audit append using row-level lock on `evidence_heads` (Fixes D2).
   * Lock Order Tier 5 (always acquired last inside any transaction).
   */
  private async appendAudit(
    client: PoolClient,
    ev: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">
  ): Promise<void> {
    await client.query(
      `INSERT INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
       VALUES ($1, $2, 0, NULL, $3)
       ON CONFLICT (tenant_id, aggregate_id) DO NOTHING`,
      [ev.tenant_id, ev.aggregate_id, ev.occurred_at]
    );

    const headRes = await client.query<{ last_sequence: string; last_digest: string | null }>(
      `SELECT last_sequence, last_digest
       FROM evidence_heads
       WHERE tenant_id = $1 AND aggregate_id = $2
       FOR UPDATE`,
      [ev.tenant_id, ev.aggregate_id]
    );
    const head = headRes.rows[0];
    const seq = head ? Number(head.last_sequence) + 1 : 1;
    const prevHash = head?.last_digest ?? null;
    const digest = hashAuditEvent(seq, ev.event_type, ev.payload, prevHash, ev.occurred_at);

    await client.query(
      `INSERT INTO audit_events (
        id, tenant_id, aggregate_id, sequence, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
      [
        ev.id,
        ev.tenant_id,
        ev.aggregate_id,
        seq,
        ev.event_type,
        ev.actor_id,
        ev.actor_role,
        canonicalizeJson(ev.payload),
        prevHash,
        digest,
        ev.occurred_at,
      ]
    );

    await client.query(
      `UPDATE evidence_heads
       SET last_sequence = $1, last_digest = $2, updated_at = $3
       WHERE tenant_id = $4 AND aggregate_id = $5`,
      [seq, digest, ev.occurred_at, ev.tenant_id, ev.aggregate_id]
    );
  }

  private async notifyOutbox(client: PoolClient, tenantId: string, environmentId: string): Promise<void> {
    await client.query(`SELECT pg_notify('handrail_outbox', $1)`, [
      JSON.stringify({ tenant_id: tenantId, environment_id: environmentId }),
    ]);
  }

  async getSigningKeys(includeRetired = false): Promise<SigningKeyRow[]> {
    const res = includeRetired
      ? await this.pool.query(`SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys`)
      : await this.pool.query(
          `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status != 'retired'`
        );
    return res.rows.map((r) => ({
      kid: String(r.kid),
      public_key_pem: String(r.public_key_pem),
      status: r.status as SigningKeyRow["status"],
      not_after: r.not_after ? new Date(String(r.not_after)).toISOString() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async upsertSigningKey(key: SigningKeyRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO signing_keys (kid, public_key_pem, status, not_after, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (kid) DO UPDATE SET public_key_pem = EXCLUDED.public_key_pem, status = EXCLUDED.status, not_after = EXCLUDED.not_after`,
      [key.kid, key.public_key_pem, key.status, key.not_after, key.created_at]
    );
  }

  async getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM environments WHERE tenant_id = $1 AND name = $2`, [tenantId, name]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        name: String(r.name),
        write_enabled: Boolean(r.write_enabled),
        kill_switch_state: Boolean(r.kill_switch_state),
        kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
        updated_at: new Date(String(r.updated_at)).toISOString(),
      };
    });
  }

  async getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM environments WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        environmentId,
      ]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        name: String(r.name),
        write_enabled: Boolean(r.write_enabled),
        kill_switch_state: Boolean(r.kill_switch_state),
        kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
        updated_at: new Date(String(r.updated_at)).toISOString(),
      };
    });
  }

  async setKillSwitchAtomic(params: {
    tenantId: string;
    environmentId: string;
    active: boolean;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<string[]> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 2: environments
      await client.query(
        `UPDATE environments SET kill_switch_state = $1, kill_switch_reason = $2, updated_at = $3 WHERE tenant_id = $4 AND id = $5`,
        [params.active, params.reason, params.nowIso, params.tenantId, params.environmentId]
      );

      const cancelled: string[] = [];
      if (params.active) {
        // Lock Order Tier 3: change_proposals (ordered deterministically by id)
        const queued = await client.query<{ id: string; revision: string }>(
          `SELECT id, revision FROM change_proposals
           WHERE tenant_id = $1 AND environment_id = $2 AND status IN ('PENDING_REVIEW', 'APPROVED')
           ORDER BY id ASC FOR UPDATE`,
          [params.tenantId, params.environmentId]
        );
        for (const p of queued.rows) {
          await client.query(
            `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'kill_switch_blocked', decision_source = 'policy', revision = revision + 1, updated_at = $1
             WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
            [params.nowIso, p.id, params.tenantId, Number(p.revision)]
          );
          // Lock Order Tier 4: outbox_events
          await client.query(
            `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'kill_switch_activated'
             WHERE tenant_id = $1 AND proposal_id = $2 AND delivery_state = 'pending'`,
            [params.tenantId, p.id]
          );
          // Lock Order Tier 5: evidence_heads -> audit_events
          await this.appendAudit(client, {
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: p.id,
            event_type: "proposal.killed_before_apply",
            actor_id: params.actorId,
            actor_role: params.actorRole,
            payload: { reason: params.reason },
            occurred_at: params.nowIso,
          });
          cancelled.push(p.id);
        }
      }

      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.environmentId,
        event_type: params.active ? "environment.kill_switch_activated" : "environment.kill_switch_cleared",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { reason: params.reason, active: params.active },
        occurred_at: params.nowIso,
      });

      return cancelled;
    });
  }

  async getUserBySubject(tenantId: string, externalSubject: string): Promise<UserRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM users WHERE tenant_id = $1 AND external_subject = $2`, [
        tenantId,
        externalSubject,
      ]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        external_subject: String(r.external_subject),
        role: String(r.role),
        status: r.status as "active" | "disabled",
        mfa_verified: Boolean(r.mfa_verified),
        password_hash: r.password_hash ? String(r.password_hash) : null,
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async getUserById(tenantId: string, userId: string): Promise<UserRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM users WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        external_subject: String(r.external_subject),
        role: String(r.role),
        status: r.status as "active" | "disabled",
        mfa_verified: Boolean(r.mfa_verified),
        password_hash: r.password_hash ? String(r.password_hash) : null,
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async upsertFederatedIdentity(input: FederatedIdentityUpsertInput): Promise<string> {
    const result = await this.pool.query<{ id: string }>(
      "SELECT public.handrail_upsert_identity($1, $2, $3, $4) AS id",
      [input.issuer, input.subject, input.email ?? null, input.emailVerified]
    );
    const id = result.rows[0]?.id;
    if (!id) {
      throw new HandrailError("INTERNAL_ERROR", "Federated identity upsert returned no identity ID");
    }
    return String(id);
  }

  async findActiveFederatedIdentityId(issuer: string, subject: string): Promise<string | null> {
    const result = await this.pool.query<{ id: string | null }>(
      "SELECT public.handrail_lookup_identity_id($1, $2) AS id",
      [issuer, subject]
    );
    return result.rows[0]?.id ? String(result.rows[0].id) : null;
  }

  async linkFederatedIdentityToUser(tenantId: string, identityId: string, userId: string): Promise<void> {
    await this.runInTenantTx(tenantId, async (client) => {
      try {
        await client.query(
          "INSERT INTO identity_memberships (tenant_id, identity_id, user_id) " +
            "VALUES ($1, $2, $3) ON CONFLICT (tenant_id, identity_id) DO NOTHING",
          [tenantId, identityId, userId]
        );
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
          throw new HandrailError("STATE_CONFLICT", "User is already linked to a different federated identity in this tenant");
        }
        throw error;
      }
      const existing = await client.query<{ user_id: string; status: string }>(
        "SELECT user_id, status FROM identity_memberships WHERE tenant_id = $1 AND identity_id = $2",
        [tenantId, identityId]
      );
      const row = existing.rows[0];
      if (!row || String(row.user_id) !== userId || row.status !== "active") {
        throw new HandrailError("STATE_CONFLICT", "Federated identity is already linked to another or inactive tenant membership");
      }
    });
  }

  async getActiveFederatedIdentityMembership(
    tenantId: string,
    identityId: string
  ): Promise<FederatedIdentityMembershipRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const result = await client.query(
        `SELECT
           u.id,
           u.tenant_id,
           u.external_subject,
           u.role,
           u.status,
           u.mfa_verified,
           u.password_hash,
           u.created_at,
           COALESCE(
             array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL),
             ARRAY[]::text[]
           ) AS active_roles
         FROM identity_memberships m
         JOIN users u
           ON u.tenant_id = m.tenant_id
          AND u.id = m.user_id
         LEFT JOIN user_role_bindings r
           ON r.tenant_id = m.tenant_id
          AND r.user_id = m.user_id
          AND r.revoked_at IS NULL
          AND (r.expires_at IS NULL OR r.expires_at > now())
         WHERE m.tenant_id = $1
           AND m.identity_id = $2
           AND m.status = 'active'
           AND u.status = 'active'
         GROUP BY u.id, m.status`,
        [tenantId, identityId]
      );
      const row = result.rows[0];
      if (!row) return null;
      const activeRoles: FederatedIdentityMembershipRow["roles"] = [];
      const rawRoles: unknown[] = Array.isArray(row.active_roles) ? row.active_roles as unknown[] : [];
      for (const role of rawRoles) {
        const parsedRole = RbacRole.safeParse(String(role));
        if (parsedRole.success) activeRoles.push(parsedRole.data);
      }
      return {
        user: {
          id: String(row.id),
          tenant_id: String(row.tenant_id),
          external_subject: String(row.external_subject),
          role: String(row.role),
          status: row.status as "active" | "disabled",
          mfa_verified: Boolean(row.mfa_verified),
          password_hash: row.password_hash ? String(row.password_hash) : null,
          created_at: new Date(String(row.created_at)).toISOString(),
        },
        roles: activeRoles,
      };
    });
  }

  async findAgentByKeyId(keyId: string): Promise<AgentClientRow | null> {
    const res = await this.pool.query(`SELECT * FROM handrail_lookup_agent_by_key_id($1)`, [keyId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: parseJsonField<string[]>(r.scopes_json),
      expires_at: new Date(String(r.expires_at)).toISOString(),
      revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
      created_at: new Date(String(r.created_at)).toISOString(),
    };
  }

  async getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM agent_clients WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        agentId,
      ]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        client_id: String(r.client_id),
        key_id: String(r.key_id),
        token_hash: String(r.token_hash),
        audience: String(r.audience),
        scopes: parseJsonField<string[]>(r.scopes_json),
        expires_at: new Date(String(r.expires_at)).toISOString(),
        revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async listAgents(tenantId: string): Promise<AgentClientRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM agent_clients WHERE tenant_id = $1 ORDER BY created_at DESC`, [
        tenantId,
      ]);
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        client_id: String(r.client_id),
        key_id: String(r.key_id),
        token_hash: String(r.token_hash),
        audience: String(r.audience),
        scopes: parseJsonField<string[]>(r.scopes_json),
        expires_at: new Date(String(r.expires_at)).toISOString(),
        revoked_at: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
        created_at: new Date(String(r.created_at)).toISOString(),
      }));
    });
  }

  async revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`UPDATE agent_clients SET revoked_at = $1 WHERE tenant_id = $2 AND id = $3`, [
        revokedAtIso,
        tenantId,
        agentId,
      ]);
      // Cascade revocation to any sub-agent delegations rooted at this agent
      await client.query(
        `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, $1) WHERE tenant_id = $2 AND root_agent_id = $3`,
        [revokedAtIso, tenantId, agentId]
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM action_definitions WHERE tenant_id = $1 AND enabled = true`, [
        tenantId,
      ]);
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        action_name: String(r.action_name),
        version: Number(r.version),
        definition: parseJsonField<ActionDefinition>(r.definition_json),
        max_rows: Number(r.max_rows),
        enabled: Boolean(r.enabled),
        created_at: new Date(String(r.created_at)).toISOString(),
      }));
    });
  }

  async getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res =
        version !== undefined
          ? await client.query(
              `SELECT * FROM action_definitions WHERE tenant_id = $1 AND action_name = $2 AND version = $3`,
              [tenantId, actionName, version]
            )
          : await client.query(
              `SELECT * FROM action_definitions WHERE tenant_id = $1 AND action_name = $2 AND enabled = true ORDER BY version DESC LIMIT 1`,
              [tenantId, actionName]
            );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        action_name: String(r.action_name),
        version: Number(r.version),
        definition: parseJsonField<ActionDefinition>(r.definition_json),
        max_rows: Number(r.max_rows),
        enabled: Boolean(r.enabled),
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async upsertActionDefinition(row: ActionDefinitionRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO action_definitions (id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
         ON CONFLICT (tenant_id, action_name, version) DO UPDATE SET definition_json = EXCLUDED.definition_json, max_rows = EXCLUDED.max_rows, enabled = EXCLUDED.enabled`,
        [
          row.id,
          row.tenant_id,
          row.action_name,
          row.version,
          canonicalizeJson(row.definition),
          row.max_rows,
          row.enabled,
          row.created_at,
        ]
      );
    });
  }

  async getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM policy_versions WHERE tenant_id = $1 AND environment_id = $2 ORDER BY version DESC LIMIT 1`,
        [tenantId, environmentId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        version: Number(r.version),
        digest: String(r.digest),
        rules: parseJsonField<PolicyRuleSetV2>(r.rules_json),
        signature: String(r.signature),
        kid: String(r.kid),
        valid_until: new Date(String(r.valid_until)).toISOString(),
        published_by: String(r.published_by),
        published_at: new Date(String(r.published_at)).toISOString(),
      };
    });
  }

  async listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM policy_versions WHERE tenant_id = $1 AND environment_id = $2 ORDER BY version DESC`,
        [tenantId, environmentId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        environment_id: String(r.environment_id),
        version: Number(r.version),
        digest: String(r.digest),
        rules: parseJsonField<PolicyRuleSetV2>(r.rules_json),
        signature: String(r.signature),
        kid: String(r.kid),
        valid_until: new Date(String(r.valid_until)).toISOString(),
        published_by: String(r.published_by),
        published_at: new Date(String(r.published_at)).toISOString(),
      }));
    });
  }

  async publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }> {
    return this.runInTenantTx(params.policy.tenant_id, async (client) => {
      const p = params.policy;
      // Lock Order Tier 2: environments
      await client.query(`SELECT id FROM environments WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [
        p.tenant_id,
        p.environment_id,
      ]);

      await client.query(
        `INSERT INTO policy_versions (
          id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
        [
          p.id,
          p.tenant_id,
          p.environment_id,
          p.version,
          p.digest,
          canonicalizeJson(p.rules),
          p.signature,
          p.kid,
          p.valid_until,
          p.published_by,
          p.published_at,
        ]
      );

      // Lock Order Tier 3: change_proposals
      const open = await client.query<{ id: string; revision: string; policy_version: string }>(
        `SELECT id, revision, policy_version FROM change_proposals
         WHERE tenant_id = $1 AND environment_id = $2 AND status IN ('PENDING_REVIEW', 'APPROVED') AND policy_version < $3
         ORDER BY id ASC FOR UPDATE`,
        [p.tenant_id, p.environment_id, p.version]
      );

      const invalidatedProposalIds: string[] = [];
      for (const prop of open.rows) {
        await client.query(
          `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'policy_drift', decision_source = 'policy', revision = revision + 1, updated_at = $1
           WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
          [params.nowIso, prop.id, p.tenant_id, Number(prop.revision)]
        );
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: p.tenant_id,
          aggregate_id: prop.id,
          event_type: "proposal.invalidated_policy_drift",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: { old_policy_version: Number(prop.policy_version), new_policy_version: p.version },
          occurred_at: params.nowIso,
        });
        invalidatedProposalIds.push(prop.id);
      }

      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: p.tenant_id,
        aggregate_id: p.environment_id,
        event_type: "policy.published",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { policy_id: p.id, version: p.version, digest: p.digest },
        occurred_at: params.nowIso,
      });

      return { invalidatedProposalIds };
    });
  }

  async findIdempotency(
    tenantId: string,
    agentId: string,
    actionScope: string,
    keyHash: string
  ): Promise<{ request_fingerprint: string; proposal_id: string } | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ request_fingerprint: string; proposal_id: string }>(
        `SELECT request_fingerprint, proposal_id FROM idempotency_records
         WHERE tenant_id = $1 AND agent_id = $2 AND action_scope = $3 AND key_hash = $4`,
        [tenantId, agentId, actionScope, keyHash]
      );
      return res.rows[0] ?? null;
    });
  }

  /**
   * Fixes D1: Atomic savepoint-backed idempotency insert inside the transaction.
   * Zero 23505 exceptions or 500s under 100-way concurrent identical/conflicting submissions.
   */
  async createProposalAtomic(input: CreateProposalAtomicInput): Promise<CreateProposalAtomicResult> {
    const pr = input.proposal;
    return this.runInTenantTx(pr.tenant_id, async (client) => {
      // Lock Order Tier 2: environments shared check
      await client.query(`SELECT id FROM environments WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [
        pr.tenant_id,
        pr.environment_id,
      ]);

      await client.query("SAVEPOINT sp_create_proposal");
      await client.query(
        `INSERT INTO change_proposals (
          id, tenant_id, environment_id, agent_id, action_name, action_version,
          policy_version_id, policy_version, policy_digest, mode, status,
          terminal_reason, decision_source, reconciliation_required, reconciliation_attempts,
          parameters_json, request_digest, preview_digest, target_set_digest,
          idempotency_key_hash, reason, revision, expires_at, undo_expires_at, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
        [
          pr.id,
          pr.tenant_id,
          pr.environment_id,
          pr.agent_id,
          pr.action_name,
          pr.action_version,
          pr.policy_version_id,
          pr.policy_version,
          pr.policy_digest,
          pr.mode,
          pr.status,
          pr.terminal_reason,
          pr.decision_source,
          pr.reconciliation_required,
          pr.reconciliation_attempts,
          canonicalizeJson(pr.parameters),
          pr.request_digest,
          pr.preview_digest,
          pr.target_set_digest,
          pr.idempotency_key_hash,
          pr.reason,
          pr.revision,
          pr.expires_at,
          pr.undo_expires_at,
          pr.created_at,
          pr.updated_at,
        ]
      );

      const idemRes = await client.query(
        `INSERT INTO idempotency_records (id, tenant_id, agent_id, action_scope, key_hash, request_fingerprint, proposal_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id, agent_id, action_scope, key_hash) DO NOTHING
         RETURNING id`,
        [
          input.idempotencyId,
          pr.tenant_id,
          pr.agent_id,
          input.actionScope,
          pr.idempotency_key_hash,
          pr.request_digest,
          pr.id,
          pr.created_at,
        ]
      );

      if ((idemRes.rowCount ?? 0) === 0) {
        // Concurrent request won the unique idempotency constraint: rollback proposal insert cleanly
        await client.query("ROLLBACK TO SAVEPOINT sp_create_proposal");
        await client.query("RELEASE SAVEPOINT sp_create_proposal");
        const existingRes = await client.query<{ request_fingerprint: string; proposal_id: string }>(
          `SELECT request_fingerprint, proposal_id FROM idempotency_records
           WHERE tenant_id = $1 AND agent_id = $2 AND action_scope = $3 AND key_hash = $4`,
          [pr.tenant_id, pr.agent_id, input.actionScope, pr.idempotency_key_hash]
        );
        const row = existingRes.rows[0];
        return {
          created: false,
          existingProposalId: row?.proposal_id,
          existingFingerprint: row?.request_fingerprint,
        };
      }

      await client.query("RELEASE SAVEPOINT sp_create_proposal");

      if (input.outboxTask) {
        const ob = input.outboxTask;
        await client.query(
          `INSERT INTO outbox_events (
            id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, 0, NULL, 0, $6, $7, $8)`,
          [ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at]
        );
        await this.notifyOutbox(client, ob.tenant_id, ob.environment_id);
      }

      await this.appendAudit(client, input.initialEvent);
      return { created: true };
    });
  }

  async getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM change_proposals WHERE id = $1 AND tenant_id = $2`, [
        proposalId,
        tenantId,
      ]);
      return res.rows[0] ? mapPgProposal(res.rows[0]) : null;
    });
  }

  async listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = statusFilter
        ? await client.query(
            `SELECT * FROM change_proposals WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC`,
            [tenantId, statusFilter]
          )
        : await client.query(`SELECT * FROM change_proposals WHERE tenant_id = $1 ORDER BY created_at DESC`, [
            tenantId,
          ]);
      return res.rows.map(mapPgProposal);
    });
  }

  async getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM proposal_row_snapshots WHERE tenant_id = $1 AND proposal_id = $2`,
        [tenantId, proposalId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        proposal_id: String(r.proposal_id),
        row_count: Number(r.row_count),
        pk_set_digest: String(r.pk_set_digest),
        redacted_diff: parseJsonField<ProposalSnapshotRow["redacted_diff"]>(r.redacted_diff_json),
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM approval_decisions WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY created_at DESC LIMIT 1`,
        [tenantId, proposalId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        proposal_id: String(r.proposal_id),
        decision: r.decision as "approved" | "rejected",
        reviewer_id: String(r.reviewer_id),
        exact_preview_digest: String(r.exact_preview_digest),
        policy_version: Number(r.policy_version),
        artifact_json: r.artifact_json ? parseJsonField<Record<string, unknown>>(r.artifact_json) : null,
        reason: String(r.reason),
        consumed_at: r.consumed_at ? new Date(String(r.consumed_at)).toISOString() : null,
        expires_at: new Date(String(r.expires_at)).toISOString(),
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean> {
    return this.runInTenantTx(input.tenantId, async (client) => {
      const sets: string[] = ["status = $1", "revision = revision + 1", "updated_at = $2"];
      const params: unknown[] = [input.nextStatus, input.updatedAt];

      const push = (col: string, val: unknown) => {
        params.push(val);
        sets.push(`${col} = $${params.length}`);
      };

      if (input.terminalReason !== undefined) push("terminal_reason", input.terminalReason);
      if (input.decisionSource !== undefined) push("decision_source", input.decisionSource);
      if (input.reconciliationRequired !== undefined) push("reconciliation_required", input.reconciliationRequired);
      if (input.reconciliationAttempts !== undefined) push("reconciliation_attempts", input.reconciliationAttempts);
      if (input.previewDigest !== undefined) push("preview_digest", input.previewDigest);
      if (input.targetSetDigest !== undefined) push("target_set_digest", input.targetSetDigest);
      if (input.undoExpiresAt !== undefined) push("undo_expires_at", input.undoExpiresAt);

      const idIdx = params.length + 1;
      const tenIdx = params.length + 2;
      const revIdx = params.length + 3;
      const res = await client.query(
        `UPDATE change_proposals SET ${sets.join(", ")} WHERE id = $${idIdx} AND tenant_id = $${tenIdx} AND revision = $${revIdx}`,
        [...params, input.proposalId, input.tenantId, input.expectedRevision]
      );
      if ((res.rowCount ?? 0) !== 1) return false;

      if (input.snapshot) {
        const s = input.snapshot;
        await client.query(
          `INSERT INTO proposal_row_snapshots (id, tenant_id, proposal_id, row_count, pk_set_digest, redacted_diff_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
           ON CONFLICT (proposal_id) DO UPDATE SET row_count = EXCLUDED.row_count, pk_set_digest = EXCLUDED.pk_set_digest, redacted_diff_json = EXCLUDED.redacted_diff_json`,
          [s.id, s.tenant_id, s.proposal_id, s.row_count, s.pk_set_digest, canonicalizeJson(s.redacted_diff), s.created_at]
        );
      }

      if (input.approval) {
        const a = input.approval;
        await client.query(
          `INSERT INTO approval_decisions (
            id, tenant_id, proposal_id, decision, reviewer_id, exact_preview_digest, policy_version, artifact_json, reason, consumed_at, expires_at, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)`,
          [
            a.id,
            a.tenant_id,
            a.proposal_id,
            a.decision,
            a.reviewer_id,
            a.exact_preview_digest,
            a.policy_version,
            a.artifact_json ? canonicalizeJson(a.artifact_json) : null,
            a.reason,
            a.consumed_at,
            a.expires_at,
            a.created_at,
          ]
        );
      }

      if (input.consumeApprovalProposalId) {
        await client.query(
          `UPDATE approval_decisions SET consumed_at = $1 WHERE tenant_id = $2 AND proposal_id = $3 AND decision = 'approved' AND consumed_at IS NULL`,
          [input.updatedAt, input.tenantId, input.consumeApprovalProposalId]
        );
      }

      if (input.execution) {
        const ex = input.execution;
        await client.query(
          `INSERT INTO execution_records (
            id, tenant_id, proposal_id, lease_id, epoch, status, receipt_id, affected_row_count, effect_digest, error_code, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            ex.id,
            ex.tenant_id,
            ex.proposal_id,
            ex.lease_id,
            ex.epoch,
            ex.status,
            ex.receipt_id,
            ex.affected_row_count,
            ex.effect_digest,
            ex.error_code,
            ex.created_at,
          ]
        );
      }

      if (input.compensation) {
        const cm = input.compensation;
        await client.query(
          `INSERT INTO compensation_records (
            id, tenant_id, proposal_id, status, changed_columns_json, undo_digest, blocked_reason, actor_id, created_at
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
          [
            cm.id,
            cm.tenant_id,
            cm.proposal_id,
            cm.status,
            canonicalizeJson(cm.changed_columns),
            cm.undo_digest,
            cm.blocked_reason,
            cm.actor_id,
            cm.created_at,
          ]
        );
      }

      if (input.attemptUpdate) {
        const au = input.attemptUpdate;
        await client.query(
          `UPDATE execution_attempts
           SET status = $1, verification_status = $2, target_receipt_digest = COALESCE($3, target_receipt_digest),
               error_code = $4, finished_at = $5
           WHERE tenant_id = $6 AND lease_id = $7`,
          [
            au.status,
            au.verificationStatus,
            au.targetReceiptDigest ?? null,
            au.errorCode ?? null,
            au.finishedAt ?? input.updatedAt,
            input.tenantId,
            au.leaseId,
          ]
        );
      }

      if (input.completeLeaseId) {
        await client.query(
          `UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = $1 AND lease_id = $2`,
          [input.tenantId, input.completeLeaseId]
        );
      }

      if (input.outboxTask) {
        const ob = input.outboxTask;
        await client.query(
          `INSERT INTO outbox_events (
            id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
          ) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, 0, NULL, 0, $6, $7, $8)`,
          [ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at]
        );
        await this.notifyOutbox(client, ob.tenant_id, ob.environment_id);
      }

      await this.appendAudit(client, input.event);
      return true;
    });
  }

  async getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = aggregateId
        ? await client.query(
            `SELECT * FROM audit_events WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY sequence ASC`,
            [tenantId, aggregateId]
          )
        : await client.query(
            `SELECT * FROM audit_events WHERE tenant_id = $1 ORDER BY occurred_at ASC, sequence ASC`,
            [tenantId]
          );

      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        aggregate_id: String(r.aggregate_id),
        sequence: Number(r.sequence),
        event_type: String(r.event_type),
        actor_id: String(r.actor_id),
        actor_role: String(r.actor_role),
        payload: parseJsonField<Record<string, unknown>>(r.payload_json),
        prev_hash: r.prev_hash ? String(r.prev_hash) : null,
        digest: String(r.digest),
        occurred_at: new Date(String(r.occurred_at)).toISOString(),
      }));
    });
  }

  async getAuditEventsPage(
    tenantId: string,
    aggregateId: string,
    cursor = 0,
    limit = 100
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM audit_events
         WHERE tenant_id = $1 AND aggregate_id = $2 AND sequence > $3
         ORDER BY sequence ASC
         LIMIT $4`,
        [tenantId, aggregateId, cursor, safeLimit + 1]
      );
      const hasMore = res.rows.length > safeLimit;
      const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
      const events = slice.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        aggregate_id: String(r.aggregate_id),
        sequence: Number(r.sequence),
        event_type: String(r.event_type),
        actor_id: String(r.actor_id),
        actor_role: String(r.actor_role),
        payload: parseJsonField<Record<string, unknown>>(r.payload_json),
        prev_hash: r.prev_hash ? String(r.prev_hash) : null,
        digest: String(r.digest),
        occurred_at: new Date(String(r.occurred_at)).toISOString(),
      }));
      const nextCursor = hasMore && events.length > 0 ? events[events.length - 1].sequence : null;
      return { events, nextCursor };
    });
  }

  async getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]> {
    return this.getAuditEvents(tenantId);
  }

  async consumeRateLimit(params: {
    tenantId: string;
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision> {
    const cost = params.cost ?? 1;
    const nowIso = new Date(params.nowMs).toISOString();
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 1: rate_limit_buckets
      await client.query(
        `INSERT INTO rate_limit_buckets (bucket_key, tenant_id, tokens, last_refill_ms, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (bucket_key) DO NOTHING`,
        [params.bucketKey, params.tenantId, params.capacity, params.nowMs, nowIso]
      );
      const res = await client.query<{ tokens: number; last_refill_ms: string }>(
        `SELECT tokens, last_refill_ms FROM rate_limit_buckets WHERE bucket_key = $1 FOR UPDATE`,
        [params.bucketKey]
      );
      const row = res.rows[0];
      const elapsedSec = Math.max(0, (params.nowMs - Number(row.last_refill_ms)) / 1000);
      const refilled = Math.min(params.capacity, Number(row.tokens) + elapsedSec * params.refillPerSecond);
      if (refilled >= cost) {
        const remaining = refilled - cost;
        await client.query(
          `UPDATE rate_limit_buckets SET tokens = $1, last_refill_ms = $2, updated_at = $3 WHERE bucket_key = $4`,
          [remaining, params.nowMs, nowIso, params.bucketKey]
        );
        return { allowed: true, remaining, retryAfterMs: 0 };
      }
      const deficit = cost - refilled;
      const retryAfterMs =
        params.refillPerSecond > 0 ? Math.max(100, Math.ceil((deficit / params.refillPerSecond) * 1000)) : 1000;
      await client.query(
        `UPDATE rate_limit_buckets SET tokens = $1, last_refill_ms = $2, updated_at = $3 WHERE bucket_key = $4`,
        [refilled, params.nowMs, nowIso, params.bucketKey]
      );
      return { allowed: false, remaining: refilled, retryAfterMs };
    });
  }

  async getTenantQuota(tenantId: string): Promise<TenantQuotaRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM tenant_quotas WHERE tenant_id = $1`, [tenantId]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        tenant_id: String(r.tenant_id),
        max_inflight_proposals: Number(r.max_inflight_proposals),
        max_pending_outbox: Number(r.max_pending_outbox),
        max_concurrent_runs: Number(r.max_concurrent_runs),
        max_rpm: Number(r.max_rpm),
        max_burst: Number(r.max_burst),
        max_daily_ai_cost_micros: Number(r.max_daily_ai_cost_micros),
        updated_at: new Date(String(r.updated_at)).toISOString(),
      };
    });
  }

  async upsertTenantQuota(row: TenantQuotaRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO tenant_quotas (
          tenant_id, max_inflight_proposals, max_pending_outbox, max_concurrent_runs, max_rpm, max_burst, max_daily_ai_cost_micros, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (tenant_id) DO UPDATE SET
          max_inflight_proposals = EXCLUDED.max_inflight_proposals,
          max_pending_outbox = EXCLUDED.max_pending_outbox,
          max_concurrent_runs = EXCLUDED.max_concurrent_runs,
          max_rpm = EXCLUDED.max_rpm,
          max_burst = EXCLUDED.max_burst,
          max_daily_ai_cost_micros = EXCLUDED.max_daily_ai_cost_micros,
          updated_at = EXCLUDED.updated_at`,
        [
          row.tenant_id,
          row.max_inflight_proposals,
          row.max_pending_outbox,
          row.max_concurrent_runs,
          row.max_rpm,
          row.max_burst,
          row.max_daily_ai_cost_micros,
          row.updated_at,
        ]
      );
    });
  }

  async countTenantActiveWork(tenantId: string): Promise<{
    inflightProposals: number;
    pendingOutbox: number;
    activeRuns: number;
  }> {
    return this.runInTenantTx(tenantId, async (client) => {
      const pRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM change_proposals WHERE tenant_id = $1 AND status IN ('PROPOSED', 'PENDING_REVIEW', 'APPROVED', 'APPLYING', 'UNDO_PENDING')`,
        [tenantId]
      );
      const oRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = $1 AND delivery_state IN ('pending', 'leased')`,
        [tenantId]
      );
      const rRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM agent_runs WHERE tenant_id = $1 AND status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling')`,
        [tenantId]
      );
      return {
        inflightProposals: Number(pRes.rows[0]?.cnt ?? 0),
        pendingOutbox: Number(oRes.rows[0]?.cnt ?? 0),
        activeRuns: Number(rRes.rows[0]?.cnt ?? 0),
      };
    });
  }

  async claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    edgeId?: string;
    leaseId: string;
    leaseToken?: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null> {
    const leaseToken = params.leaseToken ?? randomBytes(16).toString("base64url");
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 2: environments shared lock (prevents concurrent kill-switch/shadow race)
      const envRes = await client.query<{ write_enabled: boolean; kill_switch_state: boolean }>(
        `SELECT write_enabled, kill_switch_state FROM environments WHERE tenant_id = $1 AND id = $2 FOR SHARE`,
        [params.tenantId, params.environmentId]
      );
      const env = envRes.rows[0];
      if (!env || env.kill_switch_state) return null;

      // Lock Order Tier 4: outbox_events SKIP LOCKED (queue claiming only, ADR-009)
      const claimRes = await client.query(
        `UPDATE outbox_events
         SET delivery_state = 'leased', lease_id = $1, lease_token = $2, epoch = epoch + 1, lease_expires_at = $3, attempts = attempts + 1
         WHERE id = (
           SELECT o.id FROM outbox_events o
           WHERE o.tenant_id = $4 AND o.environment_id = $5 AND o.delivery_state = 'pending' AND o.next_attempt_at <= $6
             AND ($7::boolean = TRUE OR o.task_type = 'PREVIEW')
           ORDER BY o.priority DESC, o.created_at ASC LIMIT 1
           FOR UPDATE OF o SKIP LOCKED
         )
         RETURNING *`,
        [
          params.leaseId,
          leaseToken,
          params.leaseExpiresAtIso,
          params.tenantId,
          params.environmentId,
          params.nowIso,
          env.write_enabled,
        ]
      );
      const obRow = claimRes.rows[0];
      if (!obRow) return null;

      const propRes = await client.query(`SELECT * FROM change_proposals WHERE id = $1 AND tenant_id = $2`, [
        obRow.proposal_id,
        params.tenantId,
      ]);
      if (!propRes.rows[0]) return null;
      const proposal = mapPgProposal(propRes.rows[0]);

      const appRes = await client.query(
        `SELECT * FROM approval_decisions WHERE tenant_id = $1 AND proposal_id = $2 AND decision = 'approved' ORDER BY created_at DESC LIMIT 1`,
        [params.tenantId, proposal.id]
      );
      const appRow = appRes.rows[0];
      const approval: ApprovalDecisionRow | null = appRow
        ? {
            id: String(appRow.id),
            tenant_id: String(appRow.tenant_id),
            proposal_id: String(appRow.proposal_id),
            decision: "approved",
            reviewer_id: String(appRow.reviewer_id),
            exact_preview_digest: String(appRow.exact_preview_digest),
            policy_version: Number(appRow.policy_version),
            artifact_json: appRow.artifact_json ? parseJsonField<Record<string, unknown>>(appRow.artifact_json) : null,
            reason: String(appRow.reason),
            consumed_at: appRow.consumed_at ? new Date(String(appRow.consumed_at)).toISOString() : null,
            expires_at: new Date(String(appRow.expires_at)).toISOString(),
            created_at: new Date(String(appRow.created_at)).toISOString(),
          }
        : null;

      // Record execution attempt (Machine #3 + #4 separation, ADR-011)
      await client.query(
        `INSERT INTO execution_attempts (
          id, tenant_id, proposal_id, outbox_id, edge_id, lease_id, lease_token, lease_epoch,
          status, verification_status, target_receipt_digest, error_code, started_at, finished_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'leased','attempted',NULL,NULL,$9,NULL)`,
        [
          randomUUID(),
          params.tenantId,
          proposal.id,
          String(obRow.id),
          params.edgeId ?? "edge-unknown",
          params.leaseId,
          leaseToken,
          Number(obRow.epoch),
          params.nowIso,
        ]
      );

      return { outbox: mapPgOutbox(obRow), proposal, approval };
    });
  }

  async getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM outbox_events WHERE tenant_id = $1 AND lease_id = $2`, [
        tenantId,
        leaseId,
      ]);
      return res.rows[0] ? mapPgOutbox(res.rows[0]) : null;
    });
  }

  async heartbeatOutboxLease(params: {
    tenantId: string;
    leaseId: string;
    leaseToken: string;
    epoch: number;
    stage: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ ok: boolean; reason?: string; leaseExpiresAt?: string }> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, delivery_state, lease_token, epoch, lease_expires_at
         FROM outbox_events
         WHERE tenant_id = $1 AND lease_id = $2
         FOR UPDATE`,
        [params.tenantId, params.leaseId]
      );
      const row = res.rows[0];
      if (!row) return { ok: false, reason: "unknown_lease" };
      if (row.delivery_state !== "leased") return { ok: false, reason: "lease_not_active" };
      if (row.lease_token && String(row.lease_token) !== params.leaseToken) {
        return { ok: false, reason: "lease_token_mismatch" };
      }
      if (Number(row.epoch) !== params.epoch) {
        return { ok: false, reason: "stale_epoch" };
      }
      if (row.lease_expires_at && new Date(String(row.lease_expires_at)) <= new Date(params.nowIso)) {
        return { ok: false, reason: "lease_expired" };
      }

      await client.query(
        `UPDATE outbox_events SET lease_expires_at = $1 WHERE tenant_id = $2 AND id = $3`,
        [params.leaseExpiresAtIso, params.tenantId, row.id]
      );
      await client.query(
        `UPDATE execution_attempts SET status = 'acked' WHERE tenant_id = $1 AND lease_id = $2 AND status = 'leased'`,
        [params.tenantId, params.leaseId]
      );
      return { ok: true, leaseExpiresAt: params.leaseExpiresAtIso };
    });
  }

  async listDeadLetterOutbox(tenantId: string, limit = 100): Promise<OutboxEventRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM outbox_events WHERE tenant_id = $1 AND delivery_state = 'dead_letter' ORDER BY created_at DESC LIMIT $2`,
        [tenantId, safeLimit]
      );
      return res.rows.map(mapPgOutbox);
    });
  }

  async replayDeadLetterOutbox(params: {
    tenantId: string;
    outboxId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OutboxEventRow | null> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT * FROM outbox_events WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [params.tenantId, params.outboxId]
      );
      const row = existing.rows[0];
      if (!row || row.delivery_state !== "dead_letter") return null;

      // Idempotency: if already replayed, return the existing replay task
      const already = await client.query(
        `SELECT * FROM outbox_events WHERE tenant_id = $1 AND replayed_from_id = $2 LIMIT 1`,
        [params.tenantId, params.outboxId]
      );
      if (already.rows[0]) {
        return mapPgOutbox(already.rows[0]);
      }

      const replayId = randomUUID();
      const inserted = await client.query(
        `INSERT INTO outbox_events (
          id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
          epoch, lease_expires_at, attempts, next_attempt_at, priority, replayed_from_id, created_at
        ) VALUES ($1,$2,$3,$4,$5,'pending',NULL,NULL,$6,NULL,0,$7,$8,$9,$10)
        RETURNING *`,
        [
          replayId,
          params.tenantId,
          row.environment_id,
          row.proposal_id,
          row.task_type,
          Number(row.epoch),
          params.nowIso,
          Number(row.priority ?? 0) + 1,
          params.outboxId,
          params.nowIso,
        ]
      );
      await this.notifyOutbox(client, params.tenantId, String(row.environment_id));
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: String(row.proposal_id),
        event_type: "outbox.dead_letter_replayed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { source_outbox_id: params.outboxId, replay_outbox_id: replayId, reason: params.reason },
        occurred_at: params.nowIso,
      });
      return mapPgOutbox(inserted.rows[0]);
    });
  }

  async updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void> {
    await this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
         VALUES ($1, $2, $3, $1, $4, $5, 'connected')
         ON CONFLICT (id) DO UPDATE SET bundle_version = EXCLUDED.bundle_version, last_heartbeat_at = EXCLUDED.last_heartbeat_at, status = 'connected'`,
        [params.edgeId, params.tenantId, params.environmentId, params.bundleVersion, params.nowIso]
      );
    });
  }

  async insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void> {
    await this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO webhook_subscriptions (id, tenant_id, url, secret_hash, enabled, created_at) VALUES ($1, $2, $3, $4, true, $5)`,
        [params.id, params.tenantId, params.url, params.secretHash, params.nowIso]
      );
    });
  }

  async sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const expiredIds: string[] = [];
      const reconciliationIds: string[] = [];

      // Lock Order Tier 3: SKIP LOCKED avoids contention with active reviewer approvals (Fixes D4)
      const expRows = await client.query<{ id: string; revision: string }>(
        `SELECT id, revision FROM change_proposals
         WHERE tenant_id = $1 AND status IN ('PENDING_REVIEW', 'APPROVED') AND expires_at <= $2
         ORDER BY id ASC
         FOR UPDATE SKIP LOCKED`,
        [params.tenantId, params.nowIso]
      );
      for (const row of expRows.rows) {
        await client.query(
          `UPDATE change_proposals SET status = 'EXPIRED', revision = revision + 1, updated_at = $1 WHERE id = $2 AND tenant_id = $3 AND revision = $4`,
          [params.nowIso, row.id, params.tenantId, Number(row.revision)]
        );
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: row.id,
          event_type: "proposal.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: params.nowIso },
          occurred_at: params.nowIso,
        });
        expiredIds.push(row.id);
      }

      // Lock Order Tier 4: outbox_events SKIP LOCKED (Fixes D4)
      const staleLeases = await client.query<{
        outbox_id: string;
        proposal_id: string;
        lease_id: string | null;
        epoch: string;
        environment_id: string;
        revision: string;
        status: string;
        reconciliation_attempts: string;
      }>(
        `SELECT o.id AS outbox_id, o.proposal_id, o.lease_id, o.epoch, p.environment_id, p.revision, p.status, p.reconciliation_attempts
         FROM outbox_events o
         JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
         WHERE o.tenant_id = $1 AND o.delivery_state = 'leased' AND o.lease_expires_at <= $2
         ORDER BY o.id ASC
         FOR UPDATE OF o SKIP LOCKED`,
        [params.tenantId, params.nowIso]
      );

      for (const sl of staleLeases.rows) {
        await client.query(
          `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'lease_expired' WHERE id = $1 AND tenant_id = $2`,
          [sl.outbox_id, params.tenantId]
        );
        if (sl.lease_id) {
          await client.query(
            `UPDATE execution_attempts SET status = 'reconciliation_required', verification_status = 'reconciliation_required', finished_at = $1
             WHERE tenant_id = $2 AND lease_id = $3 AND finished_at IS NULL`,
            [params.nowIso, params.tenantId, sl.lease_id]
          );
        }
        if (sl.status === "APPLYING" || sl.status === "UNDO_PENDING") {
          const nextAttempts = Number(sl.reconciliation_attempts) + 1;
          await client.query(
            `UPDATE change_proposals SET reconciliation_required = true, reconciliation_attempts = $1, revision = revision + 1, updated_at = $2
             WHERE id = $3 AND tenant_id = $4 AND revision = $5`,
            [nextAttempts, params.nowIso, sl.proposal_id, params.tenantId, Number(sl.revision)]
          );
          const nextAt = new Date(new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs).toISOString();
          await client.query(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
            ) VALUES ($1, $2, $3, $4, 'RECONCILE', 'pending', NULL, NULL, $5, NULL, 0, $6, 1, $7)`,
            [randomUUID(), params.tenantId, sl.environment_id, sl.proposal_id, Number(sl.epoch), nextAt, params.nowIso]
          );
          await this.notifyOutbox(client, params.tenantId, sl.environment_id);
          await this.appendAudit(client, {
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: sl.proposal_id,
            event_type: "proposal.reconciliation_flagged",
            actor_id: "reaper",
            actor_role: "reaper",
            payload: { stale_outbox_id: sl.outbox_id, attempt: nextAttempts },
            occurred_at: params.nowIso,
          });
          reconciliationIds.push(sl.proposal_id);
        }
      }

      return { expiredIds, reconciliationIds };
    });
  }

  async listActiveTenantIds(): Promise<string[]> {
    const res = await this.pool.query<{ id: string }>(`SELECT id FROM handrail_list_active_tenant_ids()`);
    return res.rows.map((r) => String(r.id));
  }

  async tryRunWithLeaderLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    const client = await this.pool.connect();
    let locked = false;
    try {
      const lockRes = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
        [lockName]
      );
      locked = Boolean(lockRes.rows[0]?.acquired);
      if (!locked) return { acquired: false };
      const result = await fn();
      return { acquired: true, result };
    } finally {
      if (locked) {
        await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockName]).catch(() => undefined);
      }
      client.release();
    }
  }

  async purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number }> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `DELETE FROM rate_limit_buckets WHERE tenant_id = $1 AND updated_at < $2`,
        [params.tenantId, params.olderThanIso]
      );
      return { rateLimitBucketsDeleted: res.rowCount ?? 0 };
    });
  }

  // ---------------------------------------------------------------------------
  // Durable Agent Runs (Machine #2)
  // ---------------------------------------------------------------------------

  async createAgentRun(row: AgentRunRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO agent_runs (
          id, tenant_id, environment_id, agent_id, delegation_id, status, objective,
          allowed_actions_json, limits_json, usage_json, current_step, cancel_requested,
          last_error, created_at, updated_at, expires_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15,$16)`,
        [
          row.id,
          row.tenant_id,
          row.environment_id,
          row.agent_id,
          row.delegation_id,
          row.status,
          row.objective,
          canonicalizeJson(row.allowed_actions),
          canonicalizeJson(row.limits),
          canonicalizeJson(row.usage),
          row.current_step,
          row.cancel_requested,
          row.last_error,
          row.created_at,
          row.updated_at,
          row.expires_at,
        ]
      );
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: row.tenant_id,
        aggregate_id: row.id,
        event_type: "agent_run.created",
        actor_id: row.agent_id,
        actor_role: "agent",
        payload: { environment_id: row.environment_id, delegation_id: row.delegation_id, limits: row.limits },
        occurred_at: row.created_at,
      });
    });
  }

  async getAgentRun(tenantId: string, runId: string): Promise<AgentRunRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM agent_runs WHERE tenant_id = $1 AND id = $2`, [tenantId, runId]);
      return res.rows[0] ? mapPgAgentRun(res.rows[0]) : null;
    });
  }

  async listAgentRuns(tenantId: string, limit = 100): Promise<AgentRunRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM agent_runs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantId, safeLimit]
      );
      return res.rows.map(mapPgAgentRun);
    });
  }

  async updateAgentRun(params: {
    tenantId: string;
    runId: string;
    status: AgentRunState;
    currentStep?: number;
    usage?: AgentRunUsage;
    cancelRequested?: boolean;
    lastError?: string | null;
    updatedAt: string;
  }): Promise<boolean> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      const sets: string[] = ["status = $1", "updated_at = $2"];
      const vals: unknown[] = [params.status, params.updatedAt];
      const push = (col: string, v: unknown, cast = "") => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}${cast}`);
      };
      if (params.currentStep !== undefined) push("current_step", params.currentStep);
      if (params.usage !== undefined) push("usage_json", canonicalizeJson(params.usage), "::jsonb");
      if (params.cancelRequested !== undefined) push("cancel_requested", params.cancelRequested);
      if (params.lastError !== undefined) push("last_error", params.lastError);

      const idIdx = vals.length + 1;
      const tenIdx = vals.length + 2;
      const res = await client.query(
        `UPDATE agent_runs SET ${sets.join(", ")} WHERE id = $${idIdx} AND tenant_id = $${tenIdx}`,
        [...vals, params.runId, params.tenantId]
      );
      return (res.rowCount ?? 0) === 1;
    });
  }

  async insertAgentStep(row: AgentStepRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO agent_steps (
          id, tenant_id, run_id, step_index, kind, status, input_redacted_json, output_redacted_json,
          proposal_id, error_code, duration_ms, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12)
        ON CONFLICT (tenant_id, run_id, step_index) DO UPDATE SET
          status = EXCLUDED.status, output_redacted_json = EXCLUDED.output_redacted_json,
          proposal_id = EXCLUDED.proposal_id, error_code = EXCLUDED.error_code, duration_ms = EXCLUDED.duration_ms`,
        [
          row.id,
          row.tenant_id,
          row.run_id,
          row.step_index,
          row.kind,
          row.status,
          canonicalizeJson(row.input_redacted),
          canonicalizeJson(row.output_redacted),
          row.proposal_id,
          row.error_code,
          row.duration_ms,
          row.created_at,
        ]
      );
    });
  }

  async listAgentSteps(tenantId: string, runId: string): Promise<AgentStepRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM agent_steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index ASC`,
        [tenantId, runId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        run_id: String(r.run_id),
        step_index: Number(r.step_index),
        kind: String(r.kind),
        status: String(r.status),
        input_redacted: parseJsonField<Record<string, unknown>>(r.input_redacted_json),
        output_redacted: parseJsonField<Record<string, unknown>>(r.output_redacted_json),
        proposal_id: r.proposal_id ? String(r.proposal_id) : null,
        error_code: r.error_code ? String(r.error_code) : null,
        duration_ms: Number(r.duration_ms),
        created_at: new Date(String(r.created_at)).toISOString(),
      }));
    });
  }

  async insertAgentCheckpoint(row: AgentCheckpointRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO agent_checkpoints (id, tenant_id, run_id, step_index, state_digest, snapshot_redacted_json, created_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
         ON CONFLICT (tenant_id, run_id, step_index) DO UPDATE SET
           state_digest = EXCLUDED.state_digest, snapshot_redacted_json = EXCLUDED.snapshot_redacted_json`,
        [
          row.id,
          row.tenant_id,
          row.run_id,
          row.step_index,
          row.state_digest,
          canonicalizeJson(row.snapshot_redacted),
          row.created_at,
        ]
      );
    });
  }

  async getLatestAgentCheckpoint(tenantId: string, runId: string): Promise<AgentCheckpointRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM agent_checkpoints WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index DESC LIMIT 1`,
        [tenantId, runId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        run_id: String(r.run_id),
        step_index: Number(r.step_index),
        state_digest: String(r.state_digest),
        snapshot_redacted: parseJsonField<Record<string, unknown>>(r.snapshot_redacted_json),
        created_at: new Date(String(r.created_at)).toISOString(),
      };
    });
  }

  async insertTrajectoryRecord(row: TrajectoryRecordRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO trajectory_records (id, tenant_id, run_id, step_index, record_type, payload_redacted_json, digest, created_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
        [
          row.id,
          row.tenant_id,
          row.run_id,
          row.step_index,
          row.record_type,
          canonicalizeJson(row.payload_redacted),
          row.digest,
          row.created_at,
        ]
      );
    });
  }

  async listTrajectoryRecords(tenantId: string, runId: string): Promise<TrajectoryRecordRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM trajectory_records WHERE tenant_id = $1 AND run_id = $2 ORDER BY step_index ASC, created_at ASC`,
        [tenantId, runId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        run_id: String(r.run_id),
        step_index: Number(r.step_index),
        record_type: String(r.record_type),
        payload_redacted: parseJsonField<Record<string, unknown>>(r.payload_redacted_json),
        digest: String(r.digest),
        created_at: new Date(String(r.created_at)).toISOString(),
      }));
    });
  }

  async expireStaleAgentRuns(tenantId: string, nowIso: string): Promise<string[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE agent_runs SET status = 'expired', updated_at = $1
         WHERE id IN (
           SELECT id FROM agent_runs
           WHERE tenant_id = $2 AND status IN ('queued', 'running', 'waiting_approval', 'paused') AND expires_at <= $1
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id`,
        [nowIso, tenantId]
      );
      for (const r of res.rows) {
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: String(r.id),
          event_type: "agent_run.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: nowIso },
          occurred_at: nowIso,
        });
      }
      return res.rows.map((r) => String(r.id));
    });
  }

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations (Phase 3)
  // ---------------------------------------------------------------------------

  async createDelegation(row: DelegationChainRow): Promise<void> {
    await this.runInTenantTx(row.tenant_id, async (client) => {
      await client.query(
        `INSERT INTO delegation_chains (
          id, tenant_id, environment_id, root_agent_id, parent_delegation_id, delegate_name,
          key_id, token_hash, depth, max_depth, scopes_json, allowed_actions_json,
          max_calls, used_calls, expires_at, revoked_at, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17)`,
        [
          row.id,
          row.tenant_id,
          row.environment_id,
          row.root_agent_id,
          row.parent_delegation_id,
          row.delegate_name,
          row.key_id,
          row.token_hash,
          row.depth,
          row.max_depth,
          canonicalizeJson(row.scopes),
          canonicalizeJson(row.allowed_actions),
          row.max_calls,
          row.used_calls,
          row.expires_at,
          row.revoked_at,
          row.created_at,
        ]
      );
      await this.appendAudit(client, {
        id: randomUUID(),
        tenant_id: row.tenant_id,
        aggregate_id: row.id,
        event_type: "delegation.created",
        actor_id: row.parent_delegation_id ?? row.root_agent_id,
        actor_role: "agent",
        payload: {
          root_agent_id: row.root_agent_id,
          parent_delegation_id: row.parent_delegation_id,
          depth: row.depth,
          scopes: row.scopes,
          allowed_actions: row.allowed_actions,
          max_calls: row.max_calls,
          expires_at: row.expires_at,
        },
        occurred_at: row.created_at,
      });
    });
  }

  async findDelegationByKeyId(keyId: string): Promise<DelegationChainRow | null> {
    const res = await this.pool.query(`SELECT * FROM handrail_lookup_delegation_by_key_id($1)`, [keyId]);
    return res.rows[0] ? mapPgDelegation(res.rows[0]) : null;
  }

  async getDelegationById(tenantId: string, delegationId: string): Promise<DelegationChainRow | null> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(`SELECT * FROM delegation_chains WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        delegationId,
      ]);
      return res.rows[0] ? mapPgDelegation(res.rows[0]) : null;
    });
  }

  async listDelegations(tenantId: string): Promise<DelegationChainRow[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM delegation_chains WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [tenantId]
      );
      return res.rows.map(mapPgDelegation);
    });
  }

  async incrementDelegationCall(
    tenantId: string,
    delegationId: string
  ): Promise<{ ok: boolean; usedCalls: number; maxCalls: number }> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ used_calls: string; max_calls: string }>(
        `UPDATE delegation_chains
         SET used_calls = used_calls + 1
         WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL AND used_calls < max_calls
         RETURNING used_calls, max_calls`,
        [tenantId, delegationId]
      );
      if (res.rows[0]) {
        return { ok: true, usedCalls: Number(res.rows[0].used_calls), maxCalls: Number(res.rows[0].max_calls) };
      }
      const cur = await client.query<{ used_calls: string; max_calls: string }>(
        `SELECT used_calls, max_calls FROM delegation_chains WHERE tenant_id = $1 AND id = $2`,
        [tenantId, delegationId]
      );
      return {
        ok: false,
        usedCalls: Number(cur.rows[0]?.used_calls ?? 0),
        maxCalls: Number(cur.rows[0]?.max_calls ?? 0),
      };
    });
  }

  async revokeDelegationCascade(tenantId: string, delegationId: string, revokedAtIso: string): Promise<string[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `WITH RECURSIVE tree AS (
           SELECT id FROM delegation_chains WHERE tenant_id = $1 AND id = $2
           UNION ALL
           SELECT d.id FROM delegation_chains d JOIN tree t ON d.parent_delegation_id = t.id WHERE d.tenant_id = $1
         )
         UPDATE delegation_chains
         SET revoked_at = COALESCE(revoked_at, $3)
         WHERE tenant_id = $1 AND id IN (SELECT id FROM tree)
         RETURNING id`,
        [tenantId, delegationId, revokedAtIso]
      );
      const ids = res.rows.map((r) => String(r.id));
      for (const id of ids) {
        await this.appendAudit(client, {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: id,
          event_type: "delegation.revoked",
          actor_id: "system",
          actor_role: "system",
          payload: { root_revoked_id: delegationId },
          occurred_at: revokedAtIso,
        });
      }
      return ids;
    });
  }

  async revokeDelegationsByRootAgent(tenantId: string, rootAgentId: string, revokedAtIso: string): Promise<string[]> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE delegation_chains
         SET revoked_at = COALESCE(revoked_at, $1)
         WHERE tenant_id = $2 AND root_agent_id = $3 AND revoked_at IS NULL
         RETURNING id`,
        [revokedAtIso, tenantId, rootAgentId]
      );
      return res.rows.map((r) => String(r.id));
    });
  }

  // ---------------------------------------------------------------------------
  // Reserve-Then-Settle AI Budget Accounting (ADR-013)
  // ---------------------------------------------------------------------------

  async reserveAiBudget(params: {
    id: string;
    tenantId: string;
    runId?: string | null;
    provider: string;
    model: string;
    taskClass: string;
    dataClassification: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }> {
    return this.runInTenantTx(params.tenantId, async (client) => {
      // Lock Order Tier 1: serialize tenant AI budget reservations via tenant_quotas row
      await client.query(
        `INSERT INTO tenant_quotas (
          tenant_id, max_inflight_proposals, max_pending_outbox, max_concurrent_runs,
          max_rpm, max_burst, max_daily_ai_cost_micros, updated_at
        ) VALUES ($1, 500, 1000, 25, 600, 100, $2, $3)
        ON CONFLICT (tenant_id) DO NOTHING`,
        [params.tenantId, params.maxDailyCostMicros, params.nowIso]
      );
      const qRes = await client.query<{ max_daily_ai_cost_micros: string }>(
        `SELECT max_daily_ai_cost_micros FROM tenant_quotas WHERE tenant_id = $1 FOR UPDATE`,
        [params.tenantId]
      );
      const cap = Math.min(params.maxDailyCostMicros, Number(qRes.rows[0]?.max_daily_ai_cost_micros ?? params.maxDailyCostMicros));
      const dayStartIso = new Date(new Date(params.nowIso).getTime() - 24 * 60 * 60 * 1000).toISOString();
      const sumRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_cost_micros WHEN status = 'settled' THEN settled_cost_micros ELSE 0 END), 0) AS total
         FROM ai_budget_usage
         WHERE tenant_id = $1 AND created_at >= $2`,
        [params.tenantId, dayStartIso]
      );
      const committed = Number(sumRes.rows[0]?.total ?? 0);
      if (committed + params.reserveCostMicros > cap) {
        return { allowed: false, dailyCommittedMicros: committed };
      }
      await client.query(
        `INSERT INTO ai_budget_usage (
          id, tenant_id, run_id, provider, model, task_class, data_classification,
          status, reserved_cost_micros, settled_cost_micros, input_tokens, output_tokens, latency_ms, created_at, settled_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved',$8,0,0,0,0,$9,NULL)`,
        [
          params.id,
          params.tenantId,
          params.runId ?? null,
          params.provider,
          params.model,
          params.taskClass,
          params.dataClassification,
          params.reserveCostMicros,
          params.nowIso,
        ]
      );
      return { allowed: true, dailyCommittedMicros: committed + params.reserveCostMicros };
    });
  }

  async settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void> {
    await this.runInTenantTx(params.tenantId, async (client) => {
      await client.query(
        `UPDATE ai_budget_usage
         SET status = $1, settled_cost_micros = $2, input_tokens = $3, output_tokens = $4, latency_ms = $5, settled_at = $6
         WHERE tenant_id = $7 AND id = $8`,
        [
          params.status,
          params.settledCostMicros,
          params.inputTokens,
          params.outputTokens,
          params.latencyMs,
          params.settledAtIso,
          params.tenantId,
          params.id,
        ]
      );
    });
  }

  async expireStaleAiBudgetReservations(tenantId: string, olderThanIso: string, nowIso: string): Promise<number> {
    return this.runInTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE ai_budget_usage SET status = 'expired', settled_at = $1
         WHERE tenant_id = $2 AND status = 'reserved' AND created_at <= $3`,
        [nowIso, tenantId, olderThanIso]
      );
      return res.rowCount ?? 0;
    });
  }
}
```


## FILE: `packages/proposal-domain/src/service.ts`

- Blob SHA: `0b6ef14a1bdae290fd4a3830c9284713493d21ca3e51c4cf651b65f865b1eb21`
- Characters: 79681

```typescript
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  AgentRunLimitsSchema,
  ApproveProposalRequestSchema,
  assertValidAgentRunTransition,
  assertValidTransition,
  canonicalizeJson,
  CreateAgentRunRequestSchema,
  CreateChangeProposalRequestSchema,
  CreateDelegationRequestSchema,
  EdgeTaskAckRequestSchema,
  HandrailError,
  ReconcileProposalRequestSchema,
  RejectProposalRequestSchema,
  UndoProposalRequestSchema,
  type AgentRunState,
  type AgentRunTrigger,
  type AgentRunUsage,
  type EdgeTaskAssignment,
  type ProposalState,
  type RbacRole,
  type SignedApprovalArtifact,
} from "@handrail/contracts";
import {
  ActionRegistry,
  signEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { buildEventChain, verifyEventChain } from "@handrail/evidence";
import { evaluateProposalPolicy, PolicyRuleSetV2Schema, type PolicyRuleSetV2 } from "@handrail/policy";
import type { EdgeWorkCompletionPayload } from "@handrail/edge-gateway-core";
import type {
  AgentRunRow,
  ChangeProposalRow,
  ControlPlaneStore,
  DelegationChainRow,
  OutboxEventRow,
  PolicyVersionRow,
} from "./store.js";
import {
  generateDelegationToken,
  hashToken,
  parseAgentToken,
  parseDelegationToken,
  validateWebhookUrl,
  verifyTokenHash,
} from "./tokens.js";

function sha256Hex(v: unknown): string {
  return createHash("sha256").update(canonicalizeJson(v), "utf8").digest("hex");
}

export interface ControlPlaneConfig {
  signingKid: string;
  signingPrivateKeyPem: string;
  signingPublicKeyPem: string;
  expectedAudience?: string;
  proposalTtlSeconds?: number;
  undoWindowSeconds?: number;
  bundleTtlSeconds?: number;
  allowLoopbackWebhooks?: boolean;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  maxDelegationDepth?: number;
  onOutboxEnqueued?: (tenantId: string, environmentId: string) => void;
}

export interface AuthenticatedAgent {
  id: string;
  tenantId: string;
  environmentId: string;
  clientId: string;
  scopes: string[];
  expiresAt?: string;
  delegationId?: string;
  delegationDepth?: number;
  delegationMaxDepth?: number;
  allowedActions?: string[];
}

export interface AuthenticatedHuman {
  id: string;
  tenantId: string;
  /** Primary role retained for legacy audit/UI contracts. */
  role: RbacRole;
  /** Current tenant-local role bindings. When present, authorization checks use the full set. */
  roles?: RbacRole[];
  mfaVerified: boolean;
}

export function hasAuthenticatedHumanRole(human: AuthenticatedHuman, ...allowed: RbacRole[]): boolean {
  return allowed.some((role) => human.roles?.includes(role) ?? human.role === role);
}

export class ControlPlaneService {
  private signingKid: string;
  private signingPrivateKeyPem: string;
  private signingPublicKeyPem: string;

  constructor(
    private readonly store: ControlPlaneStore,
    private readonly config: ControlPlaneConfig,
    private readonly now: () => Date = () => new Date()
  ) {
    this.signingKid = config.signingKid;
    this.signingPrivateKeyPem = config.signingPrivateKeyPem;
    this.signingPublicKeyPem = config.signingPublicKeyPem;
  }

  async ensureSigningKeyRegistered(): Promise<void> {
    await this.store.upsertSigningKey({
      kid: this.signingKid,
      public_key_pem: this.signingPublicKeyPem,
      status: "active",
      not_after: null,
      created_at: this.now().toISOString(),
    });
  }

  async rotateSigningKey(params: {
    newKid: string;
    newPrivateKeyPem: string;
    newPublicKeyPem: string;
    graceSeconds?: number;
  }): Promise<{ previousKid: string; activeKid: string }> {
    const previousKid = this.signingKid;
    const now = this.now();
    const notAfter = new Date(now.getTime() + (params.graceSeconds ?? 3600) * 1000).toISOString();
    await this.store.upsertSigningKey({
      kid: previousKid,
      public_key_pem: this.signingPublicKeyPem,
      status: "grace",
      not_after: notAfter,
      created_at: now.toISOString(),
    });
    this.signingKid = params.newKid;
    this.signingPrivateKeyPem = params.newPrivateKeyPem;
    this.signingPublicKeyPem = params.newPublicKeyPem;
    await this.store.upsertSigningKey({
      kid: this.signingKid,
      public_key_pem: this.signingPublicKeyPem,
      status: "active",
      not_after: null,
      created_at: now.toISOString(),
    });
    return { previousKid, activeKid: this.signingKid };
  }

  private emitOutboxWakeup(tenantId: string, environmentId: string): void {
    try {
      this.config.onOutboxEnqueued?.(tenantId, environmentId);
    } catch {
      // Wakeup is strictly a latency hint; authoritative work lives in outbox_events.
    }
  }

  async authenticateAgentToken(rawToken: string, requiredScope: string): Promise<AuthenticatedAgent> {
    const parsedAgent = parseAgentToken(rawToken);
    if (parsedAgent) {
      const agent = await this.store.findAgentByKeyId(parsedAgent.keyId);
      if (!agent || !verifyTokenHash(parsedAgent.token, agent.token_hash)) {
        throw new HandrailError("UNAUTHENTICATED", "Invalid agent token");
      }
      if (agent.revoked_at !== null) {
        throw new HandrailError("UNAUTHENTICATED", "Agent token has been revoked");
      }
      if (this.now() >= new Date(agent.expires_at)) {
        throw new HandrailError("UNAUTHENTICATED", "Agent token has expired");
      }
      if (this.config.expectedAudience && agent.audience !== this.config.expectedAudience) {
        throw new HandrailError("UNAUTHENTICATED", "Agent token audience mismatch");
      }
      if (!agent.scopes.includes(requiredScope)) {
        throw new HandrailError("FORBIDDEN", `Agent token lacks required scope '${requiredScope}'`);
      }
      return {
        id: agent.id,
        tenantId: agent.tenant_id,
        environmentId: agent.environment_id,
        clientId: agent.client_id,
        scopes: agent.scopes,
        expiresAt: agent.expires_at,
        delegationDepth: 0,
        delegationMaxDepth: this.config.maxDelegationDepth ?? 3,
      };
    }

    const parsedDel = parseDelegationToken(rawToken);
    if (!parsedDel) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid agent token format");
    }
    const del = await this.store.findDelegationByKeyId(parsedDel.keyId);
    if (!del || !verifyTokenHash(parsedDel.token, del.token_hash)) {
      throw new HandrailError("UNAUTHENTICATED", "Invalid delegation token");
    }
    if (del.revoked_at !== null) {
      throw new HandrailError("UNAUTHENTICATED", "Delegation token has been revoked");
    }
    if (this.now() >= new Date(del.expires_at)) {
      throw new HandrailError("UNAUTHENTICATED", "Delegation token has expired");
    }
    const rootAgent = await this.store.getAgentById(del.tenant_id, del.root_agent_id);
    if (!rootAgent || rootAgent.revoked_at !== null || this.now() >= new Date(rootAgent.expires_at)) {
      throw new HandrailError("UNAUTHENTICATED", "Root agent for delegation has been revoked or expired");
    }
    if (this.config.expectedAudience && rootAgent.audience !== this.config.expectedAudience) {
      throw new HandrailError("UNAUTHENTICATED", "Agent token audience mismatch");
    }
    if (!del.scopes.includes(requiredScope) || !rootAgent.scopes.includes(requiredScope)) {
      throw new HandrailError("FORBIDDEN", `Delegation token lacks required scope '${requiredScope}'`);
    }
    const callCheck = await this.store.incrementDelegationCall(del.tenant_id, del.id);
    if (!callCheck.ok) {
      throw new HandrailError("FORBIDDEN", `Delegation call budget exhausted (${callCheck.maxCalls} max calls)`);
    }
    return {
      id: rootAgent.id,
      tenantId: del.tenant_id,
      environmentId: del.environment_id,
      clientId: `${rootAgent.client_id}::${del.delegate_name}`,
      scopes: del.scopes,
      expiresAt: del.expires_at,
      delegationId: del.id,
      delegationDepth: del.depth,
      delegationMaxDepth: del.max_depth,
      allowedActions: del.allowed_actions.length > 0 ? del.allowed_actions : undefined,
    };
  }

  private async buildActionRegistry(tenantId: string): Promise<ActionRegistry> {
    const rows = await this.store.listActionDefinitions(tenantId);
    const registry = new ActionRegistry();
    for (const r of rows) {
      registry.register(r.definition);
    }
    return registry;
  }

  async listAllowedActions(agent: AuthenticatedAgent, environmentName: string) {
    const env = await this.store.getEnvironmentByName(agent.tenantId, environmentName);
    if (!env || env.id !== agent.environmentId) {
      throw new HandrailError("FORBIDDEN", `Agent is not scoped to environment '${environmentName}'`);
    }
    const registry = await this.buildActionRegistry(agent.tenantId);
    const allowedActionNames = agent.scopes
      .filter((s) => s.startsWith("action:"))
      .map((s) => s.slice("action:".length));
    const allNames = (await this.store.listActionDefinitions(agent.tenantId)).map((d) => d.action_name);
    let effectiveAllowed = allowedActionNames.length > 0 ? allowedActionNames : allNames;
    if (agent.allowedActions && agent.allowedActions.length > 0) {
      const delSet = new Set(agent.allowedActions);
      effectiveAllowed = effectiveAllowed.filter((name) => delSet.has(name));
    }
    const defs = registry.listAllowed(effectiveAllowed, environmentName);
    return defs.map((def) => ({
      action: def.action,
      version: def.version,
      inputSchema: registry.toMcpJsonSchema(def),
    }));
  }

  private async enforceRateLimitAndQuotas(agent: AuthenticatedAgent, nowMs: number): Promise<void> {
    const quota = await this.store.getTenantQuota(agent.tenantId);
    const defaultCap = this.config.rateLimitMax ?? 100;
    const defaultWindowMs = this.config.rateLimitWindowMs ?? 60_000;
    const capacity = quota ? quota.max_burst : defaultCap;
    const refillPerSecond = quota
      ? quota.max_rpm / 60
      : defaultCap / Math.max(1, defaultWindowMs / 1000);

    const decision = await this.store.consumeRateLimit({
      tenantId: agent.tenantId,
      bucketKey: `${agent.tenantId}:${agent.delegationId ?? agent.id}`,
      capacity,
      refillPerSecond,
      cost: 1,
      nowMs,
    });
    if (!decision.allowed) {
      throw new HandrailError("RATE_LIMITED", "Rate limit exceeded for principal", {
        retry_after_ms: decision.retryAfterMs,
      });
    }

    if (quota) {
      const active = await this.store.countTenantActiveWork(agent.tenantId);
      if (active.inflightProposals >= quota.max_inflight_proposals) {
        throw new HandrailError("RATE_LIMITED", "Tenant in-flight proposal quota exceeded", {
          retry_after_ms: 1000,
          inflight_proposals: active.inflightProposals,
          max_inflight_proposals: quota.max_inflight_proposals,
        });
      }
      if (active.pendingOutbox >= quota.max_pending_outbox) {
        throw new HandrailError("RATE_LIMITED", "Tenant pending outbox quota exceeded", {
          retry_after_ms: 1000,
          pending_outbox: active.pendingOutbox,
          max_pending_outbox: quota.max_pending_outbox,
        });
      }
    }
  }

  async createChangeProposal(
    agent: AuthenticatedAgent,
    idempotencyKey: string,
    rawBody: unknown
  ): Promise<{ duplicate: boolean; proposal: ChangeProposalRow }> {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new HandrailError("INVALID_REQUEST", "Idempotency-Key header is required");
    }

    const now = this.now();
    await this.enforceRateLimitAndQuotas(agent, now.getTime());

    const parsed = CreateChangeProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const hasUnknown = parsed.error.issues.some((i) => i.code === "unrecognized_keys");
      if (hasUnknown) {
        throw new HandrailError("UNKNOWN_FIELD", "Unexpected field in proposal request", parsed.error.issues);
      }
      throw new HandrailError("INVALID_REQUEST", "Proposal request validation failed", parsed.error.issues);
    }
    const req = parsed.data;

    if (agent.allowedActions && !agent.allowedActions.includes(req.action_name)) {
      throw new HandrailError(
        "ACTION_NOT_ALLOWED",
        `Delegation does not allow action '${req.action_name}'`
      );
    }

    const env = await this.store.getEnvironmentByName(agent.tenantId, req.environment);
    if (!env || env.id !== agent.environmentId) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Environment '${req.environment}' is not accessible to this agent`);
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active");
    }
    if (!env.write_enabled && req.mode === "live") {
      throw new HandrailError(
        "FORBIDDEN",
        `Environment '${env.name}' is locked to shadow-only mode; live execution cannot be requested`
      );
    }

    const registry = await this.buildActionRegistry(agent.tenantId);
    const actionDef = registry.get(req.action_name, req.action_version);
    if (!actionDef.limits.allowed_environments.includes(req.environment)) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Action '${actionDef.action}' not permitted in '${req.environment}'`);
    }
    registry.validateParameters(actionDef, req.parameters);

    const policy = await this.store.getActivePolicyVersion(agent.tenantId, env.id);
    if (!policy || now >= new Date(policy.valid_until)) {
      throw new HandrailError("POLICY_UNAVAILABLE", "No active unexpired policy for environment");
    }

    const requestDigest = sha256Hex({
      action_name: actionDef.action,
      action_version: actionDef.version,
      environment: req.environment,
      parameters: req.parameters,
      mode: req.mode,
    });
    const keyHash = hashToken(idempotencyKey);
    const actionScope = `${actionDef.action}@${actionDef.version}:${req.environment}`;

    const existing = await this.store.findIdempotency(agent.tenantId, agent.id, actionScope, keyHash);
    if (existing) {
      if (existing.request_fingerprint !== requestDigest) {
        throw new HandrailError("IDEMPOTENCY_CONFLICT", "Idempotency key already used with different request payload");
      }
      const existingProposal = await this.store.getProposal(agent.tenantId, existing.proposal_id);
      if (!existingProposal) {
        throw new HandrailError("INTERNAL_ERROR", "Idempotency record references missing proposal");
      }
      return { duplicate: true, proposal: existingProposal };
    }

    assertValidTransition({
      from: null,
      trigger: "PROPOSE",
      to: "PROPOSED",
      actorRole: "agent",
      actorId: agent.id,
    });

    const proposalId = randomUUID();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + (this.config.proposalTtlSeconds ?? 900) * 1000).toISOString();

    const proposal: ChangeProposalRow = {
      id: proposalId,
      tenant_id: agent.tenantId,
      environment_id: env.id,
      agent_id: agent.id,
      action_name: actionDef.action,
      action_version: actionDef.version,
      policy_version_id: policy.id,
      policy_version: policy.version,
      policy_digest: policy.digest,
      mode: req.mode,
      status: "PROPOSED",
      terminal_reason: null,
      decision_source: null,
      reconciliation_required: false,
      reconciliation_attempts: 0,
      parameters: req.parameters,
      request_digest: requestDigest,
      preview_digest: null,
      target_set_digest: null,
      idempotency_key_hash: keyHash,
      reason: req.reason,
      revision: 0,
      expires_at: expiresAt,
      undo_expires_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const createRes = await this.store.createProposalAtomic({
      proposal,
      idempotencyId: randomUUID(),
      actionScope,
      initialEvent: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.created",
        actor_id: agent.id,
        actor_role: "agent",
        payload: {
          action_name: actionDef.action,
          action_version: actionDef.version,
          mode: req.mode,
          request_digest: requestDigest,
          ...(agent.delegationId ? { delegation_id: agent.delegationId } : {}),
        },
        occurred_at: nowIso,
      },
      outboxTask: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        environment_id: env.id,
        proposal_id: proposalId,
        task_type: "PREVIEW",
        next_attempt_at: nowIso,
        created_at: nowIso,
      },
    });

    if (!createRes.created) {
      // D1 concurrency race resolution: a sibling request won the atomic idempotency unique index.
      if (createRes.existingFingerprint && createRes.existingFingerprint !== requestDigest) {
        throw new HandrailError("IDEMPOTENCY_CONFLICT", "Idempotency key already used with different request payload");
      }
      if (!createRes.existingProposalId) {
        throw new HandrailError("STATE_CONFLICT", "Concurrent idempotency conflict");
      }
      const winner = await this.store.getProposal(agent.tenantId, createRes.existingProposalId);
      if (!winner) {
        throw new HandrailError("INTERNAL_ERROR", "Idempotency record references missing proposal");
      }
      return { duplicate: true, proposal: winner };
    }

    this.emitOutboxWakeup(agent.tenantId, env.id);
    return { duplicate: false, proposal };
  }

  async getProposalDetails(tenantId: string, proposalId: string) {
    const proposal = await this.store.getProposal(tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    const snapshot = await this.store.getSnapshot(tenantId, proposalId);
    const approval = await this.store.getLatestApproval(tenantId, proposalId);
    return {
      proposal,
      snapshot,
      approval: approval ? { ...approval, artifact_json: undefined } : null,
    };
  }

  async listProposals(tenantId: string, status?: ProposalState) {
    return this.store.listProposals(tenantId, status);
  }

  async getProposalEvents(tenantId: string, proposalId: string) {
    const proposal = await this.store.getProposal(tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    const rows = await this.store.getAuditEvents(tenantId, proposalId);
    const mapped = rows.map((r) => ({
      organizationId: r.tenant_id,
      actionId: r.aggregate_id,
      seq: r.sequence,
      eventType: r.event_type,
      payload: r.payload,
      prevDigest: r.prev_hash ?? undefined,
      eventDigest: r.digest,
      createdAt: r.occurred_at,
    }));
    return {
      proposal_id: proposalId,
      events: rows,
      chain_valid: verifyEventChain(mapped),
      next_cursor: null as number | null,
    };
  }

  async getProposalEventsPage(
    tenantId: string,
    proposalId: string,
    cursor?: number,
    limit?: number
  ) {
    const proposal = await this.store.getProposal(tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }
    const full = await this.store.getAuditEvents(tenantId, proposalId);
    const mapped = full.map((r) => ({
      organizationId: r.tenant_id,
      actionId: r.aggregate_id,
      seq: r.sequence,
      eventType: r.event_type,
      payload: r.payload,
      prevDigest: r.prev_hash ?? undefined,
      eventDigest: r.digest,
      createdAt: r.occurred_at,
    }));
    const page = await this.store.getAuditEventsPage(tenantId, proposalId, cursor, limit);
    return {
      proposal_id: proposalId,
      events: page.events,
      chain_valid: verifyEventChain(mapped),
      next_cursor: page.nextCursor,
    };
  }

  private signApprovalArtifact(params: {
    proposal: ChangeProposalRow;
    reviewerId: string;
    now: Date;
    expiresAt: string;
  }): SignedApprovalArtifact {
    const unsigned = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: params.proposal.id,
      tenant_id: params.proposal.tenant_id,
      environment_id: params.proposal.environment_id,
      action_name: params.proposal.action_name,
      action_version: params.proposal.action_version,
      policy_version: params.proposal.policy_version,
      proposal_digest: params.proposal.request_digest,
      preview_digest: params.proposal.preview_digest ?? "",
      target_set_digest: params.proposal.target_set_digest ?? "",
      reviewer_subject_id: params.reviewerId,
      approved_at: params.now.toISOString(),
      expires_at: params.expiresAt,
      nonce: randomBytes(16).toString("base64url"),
      kid: this.signingKid,
    };
    return {
      ...unsigned,
      signature: signEnvelope<SignedApprovalArtifact>(unsigned, this.signingPrivateKeyPem),
    };
  }

  async approveProposal(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    if (!hasAuthenticatedHumanRole(human, "reviewer", "org_owner", "security_admin")) {
      throw new HandrailError("FORBIDDEN", "Human lacks reviewer privilege");
    }
    if (!human.mfaVerified) {
      throw new HandrailError("FORBIDDEN", "MFA step-up verification required for approval");
    }

    const parsed = ApproveProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid approve payload", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) {
      throw new HandrailError("NOT_FOUND", "Proposal not found");
    }

    const env = await this.store.getEnvironmentById(human.tenantId, proposal.environment_id);
    if (!env || !env.write_enabled) {
      throw new HandrailError("FORBIDDEN", "Environment is locked to shadow-only mode; approvals are disabled");
    }
    const activePolicy = await this.store.getActivePolicyVersion(human.tenantId, proposal.environment_id);
    const now = this.now();

    assertValidTransition({
      from: proposal.status,
      trigger: "APPROVE",
      to: "APPROVED",
      actorRole: "reviewer",
      actorId: human.id,
      requesterId: proposal.agent_id,
      mode: proposal.mode,
      environment: env?.name,
      expiresAt: new Date(proposal.expires_at),
      now,
      killSwitchActive: env?.kill_switch_state,
      digestMatch: proposal.preview_digest === parsed.data.preview_digest,
      policyVersionMatch:
        activePolicy?.version === proposal.policy_version &&
        parsed.data.policy_version === proposal.policy_version,
    });

    const artifact = this.signApprovalArtifact({
      proposal,
      reviewerId: human.id,
      now,
      expiresAt: proposal.expires_at,
    });

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "APPROVED",
      decisionSource: "human",
      updatedAt: nowIso,
      approval: {
        id: artifact.artifact_id,
        tenant_id: human.tenantId,
        proposal_id: proposalId,
        decision: "approved",
        reviewer_id: human.id,
        exact_preview_digest: parsed.data.preview_digest,
        policy_version: parsed.data.policy_version,
        artifact_json: artifact as unknown as Record<string, unknown>,
        reason: parsed.data.reason,
        consumed_at: null,
        expires_at: proposal.expires_at,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.approved",
        actor_id: human.id,
        actor_role: human.role,
        payload: {
          artifact_id: artifact.artifact_id,
          preview_digest: parsed.data.preview_digest,
          policy_version: parsed.data.policy_version,
        },
        occurred_at: nowIso,
      },
    });
    if (!ok) {
      throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    }
    return { proposal_id: proposalId, status: "APPROVED" as const, artifact_id: artifact.artifact_id };
  }

  async rejectProposal(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    if (!hasAuthenticatedHumanRole(human, "reviewer", "org_owner", "security_admin")) {
      throw new HandrailError("FORBIDDEN", "Human lacks reviewer privilege");
    }
    const parsed = RejectProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Rejection reason is required", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    const now = this.now();
    assertValidTransition({
      from: proposal.status,
      trigger: "REJECT",
      to: "REJECTED",
      actorRole: "reviewer",
      actorId: human.id,
      terminalReason: "human_rejected",
      expiresAt: new Date(proposal.expires_at),
      now,
    });

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "REJECTED",
      terminalReason: "human_rejected",
      decisionSource: "human",
      updatedAt: nowIso,
      approval: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        proposal_id: proposalId,
        decision: "rejected",
        reviewer_id: human.id,
        exact_preview_digest: proposal.preview_digest ?? "",
        policy_version: proposal.policy_version,
        artifact_json: null,
        reason: parsed.data.reason,
        consumed_at: nowIso,
        expires_at: proposal.expires_at,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.rejected",
        actor_id: human.id,
        actor_role: human.role,
        payload: { reason: parsed.data.reason, terminal_reason: "human_rejected" },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    return { proposal_id: proposalId, status: "REJECTED" as const, terminal_reason: "human_rejected" as const };
  }

  async cancelProposal(
    actor: { tenantId: string; id: string; role: "agent" | "security_admin" },
    proposalId: string
  ) {
    const proposal = await this.store.getProposal(actor.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    const terminalReason = actor.role === "agent" ? "requester_cancelled" : "admin_cancelled";
    assertValidTransition({
      from: proposal.status,
      trigger: "CANCEL",
      to: "REJECTED",
      actorRole: actor.role,
      actorId: actor.id,
      terminalReason,
    });

    const nowIso = this.now().toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: actor.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "REJECTED",
      terminalReason,
      decisionSource: actor.role === "security_admin" ? "human" : "policy",
      updatedAt: nowIso,
      event: {
        id: randomUUID(),
        tenant_id: actor.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.cancelled",
        actor_id: actor.id,
        actor_role: actor.role,
        payload: { terminal_reason: terminalReason },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    return { proposal_id: proposalId, status: "REJECTED" as const, terminal_reason: terminalReason };
  }

  async requestApply(agent: AuthenticatedAgent, proposalId: string) {
    const proposal = await this.store.getProposal(agent.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    const env = await this.store.getEnvironmentById(agent.tenantId, proposal.environment_id);
    if (!env || !env.write_enabled) {
      throw new HandrailError("FORBIDDEN", "Environment is locked to shadow-only mode; apply is disabled");
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active");
    }

    const activePolicy = await this.store.getActivePolicyVersion(agent.tenantId, proposal.environment_id);
    const now = this.now();
    if (!activePolicy || activePolicy.version !== proposal.policy_version) {
      await this.store.transitionProposalAtomic({
        tenantId: agent.tenantId,
        proposalId,
        expectedRevision: proposal.revision,
        nextStatus: "REJECTED",
        terminalReason: "policy_drift",
        decisionSource: "policy",
        updatedAt: now.toISOString(),
        event: {
          id: randomUUID(),
          tenant_id: agent.tenantId,
          aggregate_id: proposalId,
          event_type: "proposal.invalidated_policy_drift",
          actor_id: "system",
          actor_role: "system",
          payload: { expected_policy: proposal.policy_version, active_policy: activePolicy?.version ?? null },
          occurred_at: now.toISOString(),
        },
      });
      throw new HandrailError("DIGEST_MISMATCH", "Policy version changed after approval; re-propose required");
    }

    if (proposal.status === "APPLYING" || proposal.status === "APPLIED") {
      return { proposal_id: proposalId, status: proposal.status };
    }

    assertValidTransition({
      from: proposal.status,
      trigger: "DISPATCH_APPLY",
      to: "APPLYING",
      actorRole: "system",
      actorId: agent.id,
      mode: proposal.mode,
      expiresAt: new Date(proposal.expires_at),
      now,
    });

    const approval = await this.store.getLatestApproval(agent.tenantId, proposalId);
    if (!approval || approval.decision !== "approved" || approval.consumed_at !== null) {
      throw new HandrailError("FORBIDDEN", "No unconsumed approval artifact for proposal");
    }

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: agent.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "APPLYING",
      updatedAt: nowIso,
      consumeApprovalProposalId: proposalId,
      outboxTask: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        environment_id: proposal.environment_id,
        proposal_id: proposalId,
        task_type: "APPLY",
        next_attempt_at: nowIso,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: agent.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.apply_queued",
        actor_id: agent.id,
        actor_role: "agent",
        payload: { approval_id: approval.id },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    this.emitOutboxWakeup(agent.tenantId, proposal.environment_id);
    return { proposal_id: proposalId, status: "APPLYING" as const };
  }

  async requestUndo(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    if (!hasAuthenticatedHumanRole(human, "reviewer", "org_owner", "security_admin")) {
      throw new HandrailError("FORBIDDEN", "Human lacks reviewer privilege for undo");
    }
    const parsed = UndoProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Undo reason is required", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    const env = await this.store.getEnvironmentById(human.tenantId, proposal.environment_id);
    if (!env || !env.write_enabled) {
      throw new HandrailError("FORBIDDEN", "Environment is locked to shadow-only mode; undo is disabled");
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active");
    }

    const registry = await this.buildActionRegistry(human.tenantId);
    const def = registry.get(proposal.action_name, proposal.action_version);
    if (def.undo.mode === "none") {
      throw new HandrailError("UNDO_NOT_ALLOWED", `Undo is disabled for action '${def.action}'`);
    }

    const now = this.now();
    assertValidTransition({
      from: proposal.status,
      trigger: "REQUEST_UNDO",
      to: "UNDO_PENDING",
      actorRole: "reviewer",
      actorId: human.id,
      expiresAt: proposal.undo_expires_at ? new Date(proposal.undo_expires_at) : undefined,
      now,
    });

    const nowIso = now.toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: "UNDO_PENDING",
      updatedAt: nowIso,
      compensation: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        proposal_id: proposalId,
        status: "UNDO_PENDING",
        changed_columns: Object.keys(def.writable_columns),
        undo_digest: null,
        blocked_reason: null,
        actor_id: human.id,
        created_at: nowIso,
      },
      outboxTask: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        environment_id: proposal.environment_id,
        proposal_id: proposalId,
        task_type: "UNDO",
        next_attempt_at: nowIso,
        created_at: nowIso,
      },
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.undo_requested",
        actor_id: human.id,
        actor_role: human.role,
        payload: { reason: parsed.data.reason },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    this.emitOutboxWakeup(human.tenantId, proposal.environment_id);
    return { proposal_id: proposalId, status: "UNDO_PENDING" as const };
  }

  async reconcileProposal(human: AuthenticatedHuman, proposalId: string, rawBody: unknown) {
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Only security_admin or org_owner can resolve reconciliation");
    }
    const parsed = ReconcileProposalRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid reconciliation payload", parsed.error.issues);
    }

    const proposal = await this.store.getProposal(human.tenantId, proposalId);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    assertValidTransition({
      from: proposal.status,
      trigger: "RECONCILE_RESOLVE",
      to: parsed.data.resolution,
      actorRole: "security_admin",
      actorId: human.id,
      reconciliationRequired: proposal.reconciliation_required,
    });

    const nowIso = this.now().toISOString();
    const ok = await this.store.transitionProposalAtomic({
      tenantId: human.tenantId,
      proposalId,
      expectedRevision: proposal.revision,
      nextStatus: parsed.data.resolution,
      reconciliationRequired: false,
      updatedAt: nowIso,
      event: {
        id: randomUUID(),
        tenant_id: human.tenantId,
        aggregate_id: proposalId,
        event_type: "proposal.reconciled_by_operator",
        actor_id: human.id,
        actor_role: human.role,
        payload: {
          resolution: parsed.data.resolution,
          attestation: parsed.data.attestation,
          receipt_id: parsed.data.receipt_id ?? null,
        },
        occurred_at: nowIso,
      },
    });
    if (!ok) throw new HandrailError("STATE_CONFLICT", "Proposal revision changed concurrently");
    return { proposal_id: proposalId, status: parsed.data.resolution };
  }

  async publishPolicy(human: AuthenticatedHuman, environmentId: string, rawRules: unknown) {
    if (!hasAuthenticatedHumanRole(human, "policy_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Policy publication requires policy_admin or org_owner");
    }
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");

    const parsed = PolicyRuleSetV2Schema.safeParse(rawRules);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid policy ruleset", parsed.error.issues);
    }

    const current = await this.store.getActivePolicyVersion(human.tenantId, environmentId);
    const nextVersion = current ? current.version + 1 : parsed.data.version;
    const rulesWithVer: PolicyRuleSetV2 = { ...parsed.data, version: nextVersion };
    const digest = sha256Hex(rulesWithVer);
    const nowIso = this.now().toISOString();

    const unsignedRow = {
      id: randomUUID(),
      tenant_id: human.tenantId,
      environment_id: environmentId,
      version: nextVersion,
      digest,
      rules: rulesWithVer,
      kid: this.signingKid,
      valid_until: rulesWithVer.valid_until,
      published_by: human.id,
      published_at: nowIso,
    };

    const policyRow: PolicyVersionRow = {
      ...unsignedRow,
      signature: signEnvelope(unsignedRow, this.signingPrivateKeyPem),
    };

    const { invalidatedProposalIds } = await this.store.publishPolicyAtomic({
      policy: policyRow,
      actorId: human.id,
      actorRole: human.role,
      nowIso,
    });

    return { policy: policyRow, invalidated_proposal_ids: invalidatedProposalIds };
  }

  async setKillSwitch(human: AuthenticatedHuman, environmentId: string, active: boolean, reason: string) {
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Kill switch requires security_admin or org_owner");
    }
    const env = await this.store.getEnvironmentById(human.tenantId, environmentId);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");

    const cancelled = await this.store.setKillSwitchAtomic({
      tenantId: human.tenantId,
      environmentId,
      active,
      reason,
      actorId: human.id,
      actorRole: human.role,
      nowIso: this.now().toISOString(),
    });
    return { environment_id: environmentId, kill_switch_active: active, cancelled_proposal_ids: cancelled };
  }

  async revokeAgent(human: AuthenticatedHuman, agentId: string) {
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Only security_admin or org_owner can revoke agent tokens");
    }
    const nowIso = this.now().toISOString();
    const ok = await this.store.revokeAgent(human.tenantId, agentId, nowIso);
    if (!ok) throw new HandrailError("NOT_FOUND", "Agent not found");
    const revokedDelegations = await this.store.revokeDelegationsByRootAgent(human.tenantId, agentId, nowIso);
    return { revoked: true, agent_id: agentId, revoked_delegation_ids: revokedDelegations };
  }

  async listDeadLetterOutbox(human: AuthenticatedHuman, limit = 100) {
    if (!hasAuthenticatedHumanRole(human, "auditor", "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Dead-letter inspection requires auditor, security_admin, or org_owner");
    }
    return this.store.listDeadLetterOutbox(human.tenantId, limit);
  }

  async replayDeadLetterOutbox(human: AuthenticatedHuman, outboxId: string, reason: string) {
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Dead-letter replay requires security_admin or org_owner");
    }
    if (!reason || reason.trim().length < 3) {
      throw new HandrailError("INVALID_REQUEST", "Operator reason is required to replay a dead-letter outbox task");
    }
    const replayed = await this.store.replayDeadLetterOutbox({
      tenantId: human.tenantId,
      outboxId,
      actorId: human.id,
      actorRole: human.role,
      reason: reason.trim(),
      nowIso: this.now().toISOString(),
    });
    if (!replayed) {
      throw new HandrailError("NOT_FOUND", "Dead-letter outbox task not found");
    }
    this.emitOutboxWakeup(replayed.tenant_id, replayed.environment_id);
    return { replayed_task: replayed };
  }

  // ---------------------------------------------------------------------------
  // Durable Multi-Step Agent Runs (Machine #2 — ADR-011)
  // ---------------------------------------------------------------------------

  async createAgentRun(agent: AuthenticatedAgent, rawBody: unknown): Promise<AgentRunRow> {
    const parsed = CreateAgentRunRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid agent run request", parsed.error.issues);
    }
    const env = await this.store.getEnvironmentByName(agent.tenantId, parsed.data.environment);
    if (!env || env.id !== agent.environmentId) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Environment '${parsed.data.environment}' is not accessible to this agent`);
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active");
    }

    const limits = AgentRunLimitsSchema.parse(parsed.data.limits ?? {});
    const active = await this.store.countTenantActiveWork(agent.tenantId);
    const quota = await this.store.getTenantQuota(agent.tenantId);
    const maxConcurrent = Math.min(
      limits.max_concurrent_runs_per_tenant,
      quota?.max_concurrent_runs ?? limits.max_concurrent_runs_per_tenant
    );
    if (active.activeRuns >= maxConcurrent) {
      throw new HandrailError("RATE_LIMITED", "Tenant concurrent agent runs limit exceeded", {
        retry_after_ms: 1000,
        active_runs: active.activeRuns,
        max_concurrent_runs: maxConcurrent,
      });
    }

    let allowedActions = parsed.data.allowed_actions ?? [];
    if (agent.allowedActions && agent.allowedActions.length > 0) {
      const delSet = new Set(agent.allowedActions);
      allowedActions =
        allowedActions.length > 0
          ? allowedActions.filter((a) => delSet.has(a))
          : [...agent.allowedActions];
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const run: AgentRunRow = {
      id: randomUUID(),
      tenant_id: agent.tenantId,
      environment_id: env.id,
      agent_id: agent.id,
      delegation_id: agent.delegationId ?? null,
      status: "queued",
      objective: parsed.data.objective,
      allowed_actions: allowedActions,
      limits,
      usage: {
        steps: 0,
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        tool_calls: 0,
        proposals_created: 0,
        wall_clock_ms: 0,
      },
      current_step: 0,
      cancel_requested: false,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      expires_at: new Date(now.getTime() + limits.max_wall_clock_ms).toISOString(),
    };

    await this.store.createAgentRun(run);
    return run;
  }

  async getAgentRunDetails(tenantId: string, runId: string) {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    const [steps, latestCheckpoint, trajectory] = await Promise.all([
      this.store.listAgentSteps(tenantId, runId),
      this.store.getLatestAgentCheckpoint(tenantId, runId),
      this.store.listTrajectoryRecords(tenantId, runId),
    ]);
    return {
      run,
      steps,
      latest_checkpoint: latestCheckpoint,
      trajectory,
    };
  }

  async listAgentRuns(tenantId: string, limit = 50): Promise<AgentRunRow[]> {
    return this.store.listAgentRuns(tenantId, limit);
  }

  async transitionAgentRun(
    tenantId: string,
    runId: string,
    trigger: AgentRunTrigger,
    nextStatus: AgentRunState,
    opts?: {
      currentStep?: number;
      usage?: AgentRunUsage;
      cancelRequested?: boolean;
      lastError?: string | null;
    }
  ): Promise<AgentRunRow> {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    assertValidAgentRunTransition(run.status, trigger, nextStatus);
    const updatedAt = this.now().toISOString();
    await this.store.updateAgentRun({
      tenantId,
      runId,
      status: nextStatus,
      currentStep: opts?.currentStep,
      usage: opts?.usage,
      cancelRequested: opts?.cancelRequested,
      lastError: opts?.lastError,
      updatedAt,
    });
    const refreshed = await this.store.getAgentRun(tenantId, runId);
    if (!refreshed) throw new HandrailError("NOT_FOUND", "Agent run not found");
    return refreshed;
  }

  async pauseAgentRun(tenantId: string, runId: string) {
    return this.transitionAgentRun(tenantId, runId, "PAUSE", "paused");
  }

  async resumeAgentRun(tenantId: string, runId: string) {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    if (this.now() >= new Date(run.expires_at)) {
      await this.transitionAgentRun(tenantId, runId, "EXPIRE", "expired", {
        lastError: "Agent run wall-clock deadline expired before resume",
      });
      throw new HandrailError("PROPOSAL_EXPIRED", "Agent run has expired");
    }
    return this.transitionAgentRun(tenantId, runId, "RESUME", "running");
  }

  async cancelAgentRun(tenantId: string, runId: string, reason?: string) {
    const run = await this.store.getAgentRun(tenantId, runId);
    if (!run) throw new HandrailError("NOT_FOUND", "Agent run not found");
    if (run.status === "cancelling") {
      return this.transitionAgentRun(tenantId, runId, "FINISH_CANCEL", "failed", {
        cancelRequested: true,
        lastError: reason ?? run.last_error ?? "Cancelled",
      });
    }
    return this.transitionAgentRun(tenantId, runId, "REQUEST_CANCEL", "cancelling", {
      cancelRequested: true,
      lastError: reason ?? "Cancellation requested",
    });
  }

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations (Phase 3)
  // ---------------------------------------------------------------------------

  async createDelegation(
    agent: AuthenticatedAgent,
    rawBody: unknown
  ): Promise<{ delegation: Omit<DelegationChainRow, "token_hash">; token: string }> {
    const parsed = CreateDelegationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid delegation request", parsed.error.issues);
    }

    const parentDepth = agent.delegationDepth ?? 0;
    const maxDepth = agent.delegationMaxDepth ?? this.config.maxDelegationDepth ?? 3;
    const nextDepth = parentDepth + 1;
    if (nextDepth > maxDepth) {
      throw new HandrailError("FORBIDDEN", `Delegation depth ${nextDepth} exceeds maximum allowed depth (${maxDepth})`);
    }

    // Strict attenuation: child scopes must be a subset of parent scopes (never escalate!)
    const parentScopes = new Set(agent.scopes);
    for (const scope of parsed.data.scopes) {
      if (!parentScopes.has(scope)) {
        throw new HandrailError("FORBIDDEN", `Cannot delegate scope '${scope}' not held by caller`);
      }
    }

    if (parsed.data.environment) {
      const env = await this.store.getEnvironmentByName(agent.tenantId, parsed.data.environment);
      if (!env || env.id !== agent.environmentId) {
        throw new HandrailError("FORBIDDEN", "Cannot delegate across environment boundaries");
      }
    }

    let allowedActions = parsed.data.allowed_actions ?? [];
    if (agent.allowedActions && agent.allowedActions.length > 0) {
      const parentActions = new Set(agent.allowedActions);
      if (allowedActions.length === 0) {
        allowedActions = [...agent.allowedActions];
      } else {
        for (const action of allowedActions) {
          if (!parentActions.has(action)) {
            throw new HandrailError("FORBIDDEN", `Cannot delegate action '${action}' outside caller's allowed actions`);
          }
        }
      }
    }

    const now = this.now();
    const requestedExpiry = new Date(now.getTime() + parsed.data.ttl_seconds * 1000);
    const parentExpiry = agent.expiresAt ? new Date(agent.expiresAt) : null;
    if (parentExpiry && requestedExpiry > parentExpiry) {
      throw new HandrailError("FORBIDDEN", "Delegation TTL cannot exceed parent credential expiry");
    }

    const generated = generateDelegationToken();
    const row: DelegationChainRow = {
      id: randomUUID(),
      tenant_id: agent.tenantId,
      environment_id: agent.environmentId,
      root_agent_id: agent.id,
      parent_delegation_id: agent.delegationId ?? null,
      delegate_name: parsed.data.delegate_name,
      key_id: generated.keyId,
      token_hash: generated.tokenHash,
      depth: nextDepth,
      max_depth: maxDepth,
      scopes: parsed.data.scopes,
      allowed_actions: allowedActions,
      max_calls: parsed.data.max_calls,
      used_calls: 0,
      expires_at: requestedExpiry.toISOString(),
      revoked_at: null,
      created_at: now.toISOString(),
    };

    await this.store.createDelegation(row);
    const { token_hash: _omitted, ...safeRow } = row;
    void _omitted;
    return { delegation: safeRow, token: generated.token };
  }

  async listDelegations(tenantId: string) {
    const rows = await this.store.listDelegations(tenantId);
    return rows.map(({ token_hash: _omitted, ...safe }) => {
      void _omitted;
      return safe;
    });
  }

  async revokeDelegation(tenantId: string, delegationId: string) {
    const revokedIds = await this.store.revokeDelegationCascade(
      tenantId,
      delegationId,
      this.now().toISOString()
    );
    if (revokedIds.length === 0) {
      throw new HandrailError("NOT_FOUND", "Delegation not found or already revoked");
    }
    return { revoked: true, revoked_delegation_ids: revokedIds };
  }

  async exportAudit(human: AuthenticatedHuman, format: "jsonl" | "csv" = "jsonl") {
    if (!hasAuthenticatedHumanRole(human, "auditor", "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Audit export requires auditor, security_admin, or org_owner");
    }
    const events = await this.store.getAllTenantAuditEvents(human.tenantId);

    const byAgg = new Map<string, typeof events>();
    for (const ev of events) {
      const list = byAgg.get(ev.aggregate_id) ?? [];
      list.push(ev);
      byAgg.set(ev.aggregate_id, list);
    }

    const chainSummary = [...byAgg.entries()].map(([aggregateId, evs]) => {
      const mapped = evs.map((r) => ({
        organizationId: r.tenant_id,
        actionId: r.aggregate_id,
        seq: r.sequence,
        eventType: r.event_type,
        payload: r.payload,
        prevDigest: r.prev_hash ?? undefined,
        eventDigest: r.digest,
        createdAt: r.occurred_at,
      }));
      const chain = buildEventChain(mapped);
      return {
        aggregate_id: aggregateId,
        count: evs.length,
        last_seq: chain[chain.length - 1]?.seq ?? 0,
        last_digest: chain[chain.length - 1]?.eventDigest ?? null,
      };
    });

    if (format === "csv") {
      const header = "id,aggregate_id,sequence,event_type,actor_id,actor_role,digest,prev_hash,occurred_at";
      const lines = events.map((e) =>
        [
          e.id,
          e.aggregate_id,
          e.sequence,
          e.event_type,
          e.actor_id,
          e.actor_role,
          e.digest,
          e.prev_hash ?? "",
          e.occurred_at,
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(",")
      );
      return {
        contentType: "text/csv",
        body: [header, ...lines].join("\n"),
        chainSummary,
      };
    }

    return {
      contentType: "application/x-ndjson",
      body: events.map((e) => JSON.stringify(e)).join("\n"),
      chainSummary,
      limitations: [
        "Export reflects Control Plane state; independent external checkpoint storage is required to detect privileged database rewrites.",
      ],
    };
  }

  async registerWebhook(human: AuthenticatedHuman, url: string, secret: string) {
    if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin")) {
      throw new HandrailError("FORBIDDEN", "Webhook registration requires admin privilege");
    }
    const validated = validateWebhookUrl(url, Boolean(this.config.allowLoopbackWebhooks));
    const id = randomUUID();
    await this.store.insertWebhookSubscription({
      id,
      tenantId: human.tenantId,
      url: validated.toString(),
      secretHash: hashToken(secret),
      nowIso: this.now().toISOString(),
    });
    return { id, url: validated.toString() };
  }

  // ---------------------------------------------------------------------------
  // Edge Gateway Wire Protocol Handlers
  // ---------------------------------------------------------------------------

  async edgeGetKeys(): Promise<Record<string, string>> {
    const rows = await this.store.getSigningKeys(false);
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.kid] = r.public_key_pem;
    }
    return out;
  }

  async edgeFetchBundle(tenantId: string, environmentId: string): Promise<SignedPolicyBundle> {
    const env = await this.store.getEnvironmentById(tenantId, environmentId);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");
    const policy = await this.store.getActivePolicyVersion(tenantId, environmentId);
    const defs = await this.store.listActionDefinitions(tenantId);
    const agents = await this.store.listAgents(tenantId);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + (this.config.bundleTtlSeconds ?? 3600) * 1000).toISOString();

    const unsigned = {
      schema_version: 1 as const,
      tenant_id: tenantId,
      environment_id: environmentId,
      bundle_version: policy?.version ?? 1,
      issued_at: now.toISOString(),
      expires_at: expiresAt,
      kill_switch_active: env.kill_switch_state,
      revoked_agent_ids: agents.filter((a) => a.revoked_at !== null).map((a) => a.id),
      action_definitions: defs.map((d) => d.definition),
      policy_versions: policy ? [policy.rules as unknown as Record<string, unknown>] : [],
      kid: this.signingKid,
    };

    return {
      ...unsigned,
      signature: signEnvelope<SignedPolicyBundle>(unsigned, this.signingPrivateKeyPem),
    };
  }

  async edgeHeartbeat(payload: {
    edge_id: string;
    tenant_id: string;
    environment_id: string;
    bundle_version: number;
  }) {
    const env = await this.store.getEnvironmentById(payload.tenant_id, payload.environment_id);
    if (!env) throw new HandrailError("NOT_FOUND", "Environment not found");
    const nowIso = this.now().toISOString();
    await this.store.updateEdgeHeartbeat({
      edgeId: payload.edge_id,
      tenantId: payload.tenant_id,
      environmentId: payload.environment_id,
      bundleVersion: payload.bundle_version,
      nowIso,
    });
    const policy = await this.store.getActivePolicyVersion(payload.tenant_id, payload.environment_id);
    const agents = await this.store.listAgents(payload.tenant_id);
    return {
      kill_switch_active: env.kill_switch_state,
      latest_bundle_version: policy?.version ?? 1,
      revoked_agent_ids: agents.filter((a) => a.revoked_at !== null).map((a) => a.id),
      server_time: nowIso,
    };
  }

  async edgeClaimWork(
    tenantId: string,
    environmentId: string,
    edgeId: string,
    leaseTtlMs = 30_000
  ): Promise<EdgeTaskAssignment | null> {
    if (!edgeId) throw new HandrailError("INVALID_REQUEST", "Edge identity is required to claim work");
    const env = await this.store.getEnvironmentById(tenantId, environmentId);
    if (!env) {
      throw new HandrailError("NOT_FOUND", "Edge environment does not exist");
    }
    if (env.kill_switch_state) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Environment kill switch is active; no new Edge work may be claimed");
    }
    const now = this.now();
    const leaseId = randomUUID();
    const leaseToken = randomBytes(16).toString("base64url");
    const claimed = await this.store.claimOutboxWork({
      tenantId,
      environmentId,
      edgeId,
      leaseId,
      leaseToken,
      leaseExpiresAtIso: new Date(now.getTime() + leaseTtlMs).toISOString(),
      nowIso: now.toISOString(),
    });
    if (!claimed) return null;

    const { outbox, proposal, approval } = claimed;
    if (!env.write_enabled && outbox.task_type !== "PREVIEW") {
      throw new HandrailError(
        "FORBIDDEN",
        `Environment '${env.name}' is locked to shadow-only mode; '${outbox.task_type}' dispatch is forbidden`
      );
    }
    const unsigned = {
      schema_version: 1 as const,
      edge_id: edgeId,
      message_id: randomUUID(),
      nonce: randomBytes(16).toString("base64url"),
      lease_id: leaseId,
      lease_token: leaseToken,
      epoch: outbox.epoch,
      task_type: outbox.task_type,
      expires_at: outbox.lease_expires_at ?? new Date(now.getTime() + leaseTtlMs).toISOString(),
      proposal: {
        proposal_id: proposal.id,
        agent_id: proposal.agent_id,
        revision: proposal.revision,
        tenant_id: proposal.tenant_id,
        environment_id: proposal.environment_id,
        action: proposal.action_name,
        action_version: proposal.action_version,
        parameters: proposal.parameters,
        request_digest: proposal.request_digest,
        policy_version: proposal.policy_version,
        policy_digest: proposal.policy_digest,
        ...(proposal.target_set_digest ? { target_set_digest: proposal.target_set_digest } : {}),
        ...(proposal.preview_digest ? { preview_digest: proposal.preview_digest } : {}),
        ...(outbox.task_type === "APPLY" && approval?.artifact_json
          ? { approval_artifact: approval.artifact_json as unknown as SignedApprovalArtifact }
          : {}),
      },
      kid: this.signingKid,
    };

    return {
      ...unsigned,
      signature: signEnvelope<EdgeTaskAssignment>(unsigned, this.signingPrivateKeyPem),
    };
  }

  async edgeAckTask(tenantId: string, leaseId: string, rawBody: unknown) {
    const parsed = EdgeTaskAckRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid task ack payload", parsed.error.issues);
    }
    const now = this.now();
    const ttlMs = parsed.data.lease_ttl_ms ?? 30_000;
    const res = await this.store.heartbeatOutboxLease({
      tenantId,
      leaseId,
      leaseToken: parsed.data.lease_token,
      epoch: parsed.data.epoch,
      stage: parsed.data.stage,
      leaseExpiresAtIso: new Date(now.getTime() + ttlMs).toISOString(),
      nowIso: now.toISOString(),
    });
    if (!res.ok) {
      throw new HandrailError("STATE_CONFLICT", res.reason ?? "Lease heartbeat rejected by fencing check");
    }
    return {
      lease_id: leaseId,
      epoch: parsed.data.epoch,
      stage: parsed.data.stage,
      lease_expires_at: res.leaseExpiresAt,
    };
  }

  async edgeCompleteWork(tenantId: string, payload: EdgeWorkCompletionPayload) {
    const outbox: OutboxEventRow | null = await this.store.getOutboxByLease(tenantId, payload.lease_id);
    if (!outbox) {
      throw new HandrailError("NOT_FOUND", "Unknown lease_id");
    }

    const proposal = await this.store.getProposal(tenantId, payload.proposal_id);
    if (!proposal) throw new HandrailError("NOT_FOUND", "Proposal not found");

    // Epoch + lease_token fencing: reject stale lease unless target receipt provides reconciliation evidence
    if ((payload.epoch < outbox.epoch || (payload.lease_token && outbox.lease_token && payload.lease_token !== outbox.lease_token)) && !payload.receipt) {
      throw new HandrailError("STATE_CONFLICT", "Stale lease epoch or token rejected by fencing check");
    }

    const now = this.now();
    const nowIso = now.toISOString();

    if (payload.task_type === "PREVIEW") {
      if (proposal.status !== "PROPOSED") {
        return { proposal_id: proposal.id, status: proposal.status };
      }

      if (payload.outcome === "PREVIEW_DENIED") {
        const isPolicyDeny = payload.error_code === "POLICY_DENY" || payload.error_code === "ACTION_NOT_ALLOWED";
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: isPolicyDeny ? "REJECTED" : "FAILED",
          ...(isPolicyDeny ? { terminalReason: "policy_denied" as const, decisionSource: "policy" as const } : {}),
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: "completed",
            verificationStatus: "verified",
            errorCode: payload.error_code ?? null,
            finishedAt: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: isPolicyDeny ? "proposal.policy_denied" : "proposal.preview_failed",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: { error_code: payload.error_code ?? null, message: payload.message ?? "" },
            occurred_at: nowIso,
          },
        });
        return { proposal_id: proposal.id };
      }

      if (payload.outcome === "FAILED") {
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "FAILED",
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: "failed",
            verificationStatus: "failed",
            errorCode: payload.error_code ?? "INTERNAL_ERROR",
            finishedAt: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.preview_failed",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: { error_code: payload.error_code ?? "INTERNAL_ERROR", message: payload.message ?? "" },
            occurred_at: nowIso,
          },
        });
        return { proposal_id: proposal.id };
      }

      // PREVIEW_OK -> evaluate policy rules deterministically
      const env = await this.store.getEnvironmentById(tenantId, proposal.environment_id);
      const policy = await this.store.getActivePolicyVersion(tenantId, proposal.environment_id);
      const registry = await this.buildActionRegistry(tenantId);
      const actionDef = registry.get(proposal.action_name, proposal.action_version);
      const writableUpdates: Record<string, unknown> = {};
      for (const col of Object.keys(actionDef.writable_columns)) {
        if (col in proposal.parameters) {
          writableUpdates[col] = proposal.parameters[col];
        }
      }
      const policyEval = evaluateProposalPolicy({
        actionDef,
        policy: policy ? policy.rules : null,
        policyDigest: proposal.policy_digest,
        environment: env?.name ?? "staging",
        trustedActor: { id: proposal.agent_id, role: "agent", active: true },
        killSwitchActive: Boolean(env?.kill_switch_state),
        rowCount: payload.row_count ?? 0,
        beforeRows: (payload.redacted_diff ?? []).map((d) => d.before),
        proposedUpdates: writableUpdates,
        now,
      });

      const snapshot = {
        id: randomUUID(),
        tenant_id: tenantId,
        proposal_id: proposal.id,
        row_count: payload.row_count ?? 0,
        pk_set_digest: payload.target_set_digest ?? "",
        redacted_diff: payload.redacted_diff ?? [],
        created_at: nowIso,
      };

      const effectiveDecision = payload.policy_decision ?? policyEval.decision;
      const previewAttemptOk = {
        leaseId: payload.lease_id,
        status: "completed" as const,
        verificationStatus: "verified" as const,
        finishedAt: nowIso,
      };

      // Shadow proposals (or shadow-only environments) stay in PROPOSED with redacted snapshot recorded
      if (proposal.mode === "shadow" || !env?.write_enabled) {
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "PROPOSED",
          decisionSource: "policy",
          previewDigest: payload.preview_digest ?? null,
          targetSetDigest: payload.target_set_digest ?? null,
          updatedAt: nowIso,
          snapshot,
          completeLeaseId: payload.lease_id,
          attemptUpdate: previewAttemptOk,
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type:
              effectiveDecision === "NO_OP"
                ? "proposal.shadow_no_op_recorded"
                : "proposal.shadow_preview_recorded",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: {
              preview_digest: payload.preview_digest ?? null,
              policy_decision: effectiveDecision,
              no_op: effectiveDecision === "NO_OP",
              mode: "shadow",
            },
            occurred_at: nowIso,
          },
        });
        return { proposal_id: proposal.id };
      }

      if (effectiveDecision === "NO_OP") {
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "REJECTED",
          terminalReason: "no_op",
          decisionSource: "policy",
          previewDigest: payload.preview_digest ?? null,
          targetSetDigest: payload.target_set_digest ?? null,
          updatedAt: nowIso,
          snapshot,
          completeLeaseId: payload.lease_id,
          attemptUpdate: previewAttemptOk,
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.no_op_recorded",
            actor_id: "system",
            actor_role: "system",
            payload: {
              reason: policyEval.reason,
              policy_decision: "NO_OP",
              terminal_reason: "no_op",
            },
            occurred_at: nowIso,
          },
        });
        return { proposal_id: proposal.id };
      }

      if (effectiveDecision === "DENY") {
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "REJECTED",
          terminalReason: policyEval.terminalReason ?? "policy_denied",
          decisionSource: "policy",
          previewDigest: payload.preview_digest ?? null,
          targetSetDigest: payload.target_set_digest ?? null,
          updatedAt: nowIso,
          snapshot,
          completeLeaseId: payload.lease_id,
          attemptUpdate: previewAttemptOk,
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.policy_denied",
            actor_id: "system",
            actor_role: "system",
            payload: { reason: policyEval.reason, rule_id: policyEval.ruleId },
            occurred_at: nowIso,
          },
        });
        return { proposal_id: proposal.id };
      }

      if (effectiveDecision === "ALLOW") {
        const updatedProposal: ChangeProposalRow = {
          ...proposal,
          preview_digest: payload.preview_digest ?? null,
          target_set_digest: payload.target_set_digest ?? null,
        };
        const autoArtifact = this.signApprovalArtifact({
          proposal: updatedProposal,
          reviewerId: "policy_auto_non_prod",
          now,
          expiresAt: proposal.expires_at,
        });
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "APPROVED",
          decisionSource: "auto_non_production",
          previewDigest: payload.preview_digest ?? null,
          targetSetDigest: payload.target_set_digest ?? null,
          updatedAt: nowIso,
          snapshot,
          approval: {
            id: autoArtifact.artifact_id,
            tenant_id: tenantId,
            proposal_id: proposal.id,
            decision: "approved",
            reviewer_id: "policy_auto_non_prod",
            exact_preview_digest: payload.preview_digest ?? "",
            policy_version: proposal.policy_version,
            artifact_json: autoArtifact as unknown as Record<string, unknown>,
            reason: policyEval.reason,
            consumed_at: null,
            expires_at: proposal.expires_at,
            created_at: nowIso,
          },
          completeLeaseId: payload.lease_id,
          attemptUpdate: previewAttemptOk,
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.auto_approved_non_prod",
            actor_id: "system",
            actor_role: "system",
            payload: { artifact_id: autoArtifact.artifact_id },
            occurred_at: nowIso,
          },
        });
        return { proposal_id: proposal.id };
      }

      // REQUIRE_APPROVAL -> PENDING_REVIEW
      await this.store.transitionProposalAtomic({
        tenantId,
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        nextStatus: "PENDING_REVIEW",
        previewDigest: payload.preview_digest ?? null,
        targetSetDigest: payload.target_set_digest ?? null,
        updatedAt: nowIso,
        snapshot,
        completeLeaseId: payload.lease_id,
        attemptUpdate: previewAttemptOk,
        event: {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: proposal.id,
          event_type: "proposal.pending_review",
          actor_id: "edge_gateway",
          actor_role: "edge_gateway",
          payload: { preview_digest: payload.preview_digest ?? null, rule_id: policyEval.ruleId },
          occurred_at: nowIso,
        },
      });
      return { proposal_id: proposal.id };
    }

    if (payload.task_type === "APPLY" || payload.task_type === "RECONCILE") {
      if (proposal.status !== "APPLYING") {
        return { proposal_id: proposal.id, status: proposal.status };
      }
      if (payload.outcome === "APPLIED" && payload.receipt) {
        const undoExpiresAt = new Date(
          now.getTime() + (this.config.undoWindowSeconds ?? 86_400) * 1000
        ).toISOString();
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "APPLIED",
          reconciliationRequired: false,
          undoExpiresAt,
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: "completed",
            verificationStatus: "verified",
            targetReceiptDigest: payload.receipt.effectDigest,
            finishedAt: nowIso,
          },
          execution: {
            id: randomUUID(),
            tenant_id: tenantId,
            proposal_id: proposal.id,
            lease_id: payload.lease_id,
            epoch: payload.epoch,
            status: "APPLIED",
            receipt_id: payload.receipt.receiptId,
            affected_row_count: payload.receipt.affectedCount,
            effect_digest: payload.receipt.effectDigest,
            error_code: null,
            created_at: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: payload.task_type === "RECONCILE" ? "proposal.reconciled_applied" : "proposal.applied",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: {
              receipt_id: payload.receipt.receiptId,
              effect_digest: payload.receipt.effectDigest,
              affected_count: payload.receipt.affectedCount,
            },
            occurred_at: nowIso,
          },
        });
      } else if (payload.outcome === "STALE") {
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "STALE",
          reconciliationRequired: false,
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: "failed",
            verificationStatus: "failed",
            errorCode: "STALE",
            finishedAt: nowIso,
          },
          execution: {
            id: randomUUID(),
            tenant_id: tenantId,
            proposal_id: proposal.id,
            lease_id: payload.lease_id,
            epoch: payload.epoch,
            status: "STALE",
            receipt_id: null,
            affected_row_count: 0,
            effect_digest: null,
            error_code: "STALE",
            created_at: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.stale",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: { message: payload.message ?? "Row or target set changed since preview" },
            occurred_at: nowIso,
          },
        });
      } else if (payload.outcome === "RECONCILIATION_REQUIRED") {
        const nextAttempts = proposal.reconciliation_attempts + 1;
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "APPLYING",
          reconciliationRequired: true,
          reconciliationAttempts: nextAttempts,
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: "reconciliation_required",
            verificationStatus: "reconciliation_required",
            errorCode: payload.error_code ?? "INTERNAL_ERROR",
            finishedAt: nowIso,
          },
          outboxTask: {
            id: randomUUID(),
            tenant_id: tenantId,
            environment_id: proposal.environment_id,
            proposal_id: proposal.id,
            task_type: "RECONCILE",
            next_attempt_at: nowIso,
            created_at: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.reconciliation_required",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: {
              attempt: nextAttempts,
              error_code: payload.error_code ?? "INTERNAL_ERROR",
              message: payload.message ?? "Ambiguous post-commit outcome requires target receipt reconciliation",
            },
            occurred_at: nowIso,
          },
        });
        this.emitOutboxWakeup(tenantId, proposal.environment_id);
      } else {
        await this.store.transitionProposalAtomic({
          tenantId,
          proposalId: proposal.id,
          expectedRevision: proposal.revision,
          nextStatus: "FAILED",
          reconciliationRequired: false,
          updatedAt: nowIso,
          completeLeaseId: payload.lease_id,
          attemptUpdate: {
            leaseId: payload.lease_id,
            status: "failed",
            verificationStatus: "failed",
            errorCode: payload.error_code ?? "INTERNAL_ERROR",
            finishedAt: nowIso,
          },
          execution: {
            id: randomUUID(),
            tenant_id: tenantId,
            proposal_id: proposal.id,
            lease_id: payload.lease_id,
            epoch: payload.epoch,
            status: "FAILED",
            receipt_id: null,
            affected_row_count: 0,
            effect_digest: null,
            error_code: payload.error_code ?? "INTERNAL_ERROR",
            created_at: nowIso,
          },
          event: {
            id: randomUUID(),
            tenant_id: tenantId,
            aggregate_id: proposal.id,
            event_type: "proposal.failed",
            actor_id: "edge_gateway",
            actor_role: "edge_gateway",
            payload: { error_code: payload.error_code ?? "INTERNAL_ERROR", message: payload.message ?? "" },
            occurred_at: nowIso,
          },
        });
      }
      return { proposal_id: proposal.id };
    }

    if (payload.task_type === "UNDO") {
      if (proposal.status !== "UNDO_PENDING") {
        return { proposal_id: proposal.id, status: proposal.status };
      }
      const nextStatus =
        payload.outcome === "UNDONE"
          ? "UNDONE"
          : payload.outcome === "UNDO_BLOCKED"
          ? "UNDO_BLOCKED"
          : "FAILED";

      await this.store.transitionProposalAtomic({
        tenantId,
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        nextStatus,
        updatedAt: nowIso,
        completeLeaseId: payload.lease_id,
        attemptUpdate: {
          leaseId: payload.lease_id,
          status: nextStatus === "UNDONE" ? "completed" : "failed",
          verificationStatus: nextStatus === "UNDONE" ? "verified" : "failed",
          targetReceiptDigest: payload.receipt?.effectDigest ?? null,
          errorCode: nextStatus === "UNDO_BLOCKED" ? "UNDO_BLOCKED" : payload.error_code ?? null,
          finishedAt: nowIso,
        },
        compensation: {
          id: randomUUID(),
          tenant_id: tenantId,
          proposal_id: proposal.id,
          status: nextStatus,
          changed_columns: [],
          undo_digest: payload.receipt?.effectDigest ?? null,
          blocked_reason: payload.outcome === "UNDO_BLOCKED" ? payload.message ?? "Later edit detected" : null,
          actor_id: "edge_gateway",
          created_at: nowIso,
        },
        event: {
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: proposal.id,
          event_type:
            nextStatus === "UNDONE"
              ? "proposal.undone"
              : nextStatus === "UNDO_BLOCKED"
              ? "proposal.undo_blocked"
              : "proposal.undo_failed",
          actor_id: "edge_gateway",
          actor_role: "edge_gateway",
          payload: { message: payload.message ?? "", receipt_id: payload.receipt?.receiptId ?? null },
          occurred_at: nowIso,
        },
      });
    }

    return { proposal_id: proposal.id };
  }

  async sweep(tenantId: string) {
    return this.store.sweepExpiredAndStale({
      tenantId,
      nowIso: this.now().toISOString(),
      reconcileRetryDelayMs: 5000,
    });
  }
}
```


## FILE: `packages/proposal-domain/src/sqlite-store.ts`

- Blob SHA: `666eda4ee28a227f385f6f7763292d6564e4ef0dbee4d31032daf9810c4df236`
- Characters: 77916

```typescript
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  canonicalizeJson,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type EdgeTaskType,
  type ProposalState,
} from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";
import {
  hashAuditEvent,
  type ActionDefinitionRow,
  type AgentCheckpointRow,
  type AgentClientRow,
  type AgentRunRow,
  type AgentStepRow,
  type ApprovalDecisionRow,
  type AuditEventRow,
  type ChangeProposalRow,
  type ControlPlaneStore,
  type CreateProposalAtomicInput,
  type CreateProposalAtomicResult,
  type DelegationChainRow,
  type EnvironmentRow,
  type OutboxEventRow,
  type PolicyVersionRow,
  type ProposalSnapshotRow,
  type RateLimitDecision,
  type SigningKeyRow,
  type TenantQuotaRow,
  type TrajectoryRecordRow,
  type TransitionAtomicInput,
  type UserRow,
} from "./store.js";

type SQLInputValue = string | number | bigint | Uint8Array | null;

export interface SqliteStatement {
  all(...params: SQLInputValue[]): unknown[];
  get(...params: SQLInputValue[]): unknown;
  run(...params: SQLInputValue[]): { changes: number | bigint };
}

export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);

export function openControlPlaneSqlite(path: string): SqliteDb {
  const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDb };
  const db = new mod.DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

function mapProposalRow(r: Record<string, unknown>): ChangeProposalRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    action_name: String(r.action_name),
    action_version: Number(r.action_version),
    policy_version_id: String(r.policy_version_id),
    policy_version: Number(r.policy_version),
    policy_digest: String(r.policy_digest),
    mode: r.mode as "shadow" | "live",
    status: r.status as ProposalState,
    terminal_reason: (r.terminal_reason as ChangeProposalRow["terminal_reason"]) ?? null,
    decision_source: (r.decision_source as ChangeProposalRow["decision_source"]) ?? null,
    reconciliation_required: Number(r.reconciliation_required) === 1,
    reconciliation_attempts: Number(r.reconciliation_attempts),
    parameters: JSON.parse(String(r.parameters_json)) as Record<string, unknown>,
    request_digest: String(r.request_digest),
    preview_digest: r.preview_digest ? String(r.preview_digest) : null,
    target_set_digest: r.target_set_digest ? String(r.target_set_digest) : null,
    idempotency_key_hash: String(r.idempotency_key_hash),
    reason: String(r.reason),
    revision: Number(r.revision),
    expires_at: String(r.expires_at),
    undo_expires_at: r.undo_expires_at ? String(r.undo_expires_at) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function mapOutboxRow(r: Record<string, unknown>): OutboxEventRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    proposal_id: String(r.proposal_id),
    task_type: r.task_type as EdgeTaskType,
    delivery_state: r.delivery_state as OutboxEventRow["delivery_state"],
    lease_id: r.lease_id ? String(r.lease_id) : null,
    lease_token: r.lease_token ? String(r.lease_token) : null,
    epoch: Number(r.epoch),
    lease_expires_at: r.lease_expires_at ? String(r.lease_expires_at) : null,
    attempts: Number(r.attempts),
    next_attempt_at: String(r.next_attempt_at),
    priority: r.priority !== undefined ? Number(r.priority) : 0,
    dead_letter_reason: r.dead_letter_reason ? String(r.dead_letter_reason) : null,
    last_error_code: r.last_error_code ? String(r.last_error_code) : null,
    replayed_from_id: r.replayed_from_id ? String(r.replayed_from_id) : null,
    created_at: String(r.created_at),
  };
}

function mapAgentRunRow(r: Record<string, unknown>): AgentRunRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    agent_id: String(r.agent_id),
    delegation_id: r.delegation_id ? String(r.delegation_id) : null,
    status: r.status as AgentRunState,
    objective: String(r.objective),
    allowed_actions: JSON.parse(String(r.allowed_actions_json)) as string[],
    limits: JSON.parse(String(r.limits_json)) as AgentRunLimits,
    usage: JSON.parse(String(r.usage_json)) as AgentRunUsage,
    current_step: Number(r.current_step),
    cancel_requested: Number(r.cancel_requested) === 1,
    last_error: r.last_error ? String(r.last_error) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    expires_at: String(r.expires_at),
  };
}

function mapDelegationRow(r: Record<string, unknown>): DelegationChainRow {
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    root_agent_id: String(r.root_agent_id),
    parent_delegation_id: r.parent_delegation_id ? String(r.parent_delegation_id) : null,
    delegate_name: String(r.delegate_name),
    key_id: String(r.key_id),
    token_hash: String(r.token_hash),
    depth: Number(r.depth),
    max_depth: Number(r.max_depth),
    scopes: JSON.parse(String(r.scopes_json)) as string[],
    allowed_actions: JSON.parse(String(r.allowed_actions_json)) as string[],
    max_calls: Number(r.max_calls),
    used_calls: Number(r.used_calls),
    expires_at: String(r.expires_at),
    revoked_at: r.revoked_at ? String(r.revoked_at) : null,
    created_at: String(r.created_at),
  };
}

export class SqliteControlPlaneStore implements ControlPlaneStore {
  private readonly hasV2Schema: boolean;

  constructor(private readonly db: SqliteDb) {
    const tbl = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'evidence_heads'`)
      .get() as { name?: string } | undefined;
    this.hasV2Schema = Boolean(tbl?.name);
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = fn();
      this.db.exec("COMMIT");
      return res;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  private appendAuditSync(ev: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">): void {
    let seq: number;
    let prevHash: string | null;

    if (this.hasV2Schema) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO evidence_heads (tenant_id, aggregate_id, last_sequence, last_digest, updated_at)
           VALUES (?, ?, 0, NULL, ?)`
        )
        .run(ev.tenant_id, ev.aggregate_id, ev.occurred_at);
      const head = this.db
        .prepare(`SELECT last_sequence, last_digest FROM evidence_heads WHERE tenant_id = ? AND aggregate_id = ?`)
        .get(ev.tenant_id, ev.aggregate_id) as { last_sequence: number; last_digest: string | null } | undefined;
      seq = head ? Number(head.last_sequence) + 1 : 1;
      prevHash = head?.last_digest ?? null;
    } else {
      const prev = this.db
        .prepare(
          `SELECT sequence, digest FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? ORDER BY sequence DESC LIMIT 1`
        )
        .get(ev.tenant_id, ev.aggregate_id) as { sequence: number; digest: string } | undefined;
      seq = prev ? Number(prev.sequence) + 1 : 1;
      prevHash = prev ? prev.digest : null;
    }

    const digest = hashAuditEvent(seq, ev.event_type, ev.payload, prevHash, ev.occurred_at);

    this.db
      .prepare(
        `INSERT INTO audit_events (
          id, tenant_id, aggregate_id, sequence, event_type, actor_id, actor_role, payload_json, prev_hash, digest, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.id,
        ev.tenant_id,
        ev.aggregate_id,
        seq,
        ev.event_type,
        ev.actor_id,
        ev.actor_role,
        canonicalizeJson(ev.payload),
        prevHash,
        digest,
        ev.occurred_at
      );

    if (this.hasV2Schema) {
      this.db
        .prepare(
          `UPDATE evidence_heads SET last_sequence = ?, last_digest = ?, updated_at = ? WHERE tenant_id = ? AND aggregate_id = ?`
        )
        .run(seq, digest, ev.occurred_at, ev.tenant_id, ev.aggregate_id);
    }
  }

  async getSigningKeys(includeRetired = false): Promise<SigningKeyRow[]> {
    const sql = includeRetired
      ? `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys`
      : `SELECT kid, public_key_pem, status, not_after, created_at FROM signing_keys WHERE status != 'retired'`;
    return this.db.prepare(sql).all() as unknown as SigningKeyRow[];
  }

  async upsertSigningKey(key: SigningKeyRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO signing_keys (kid, public_key_pem, status, not_after, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(key.kid, key.public_key_pem, key.status, key.not_after, key.created_at);
  }

  async getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM environments WHERE tenant_id = ? AND name = ?`)
      .get(tenantId, name) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      name: String(r.name),
      write_enabled: Number(r.write_enabled) === 1,
      kill_switch_state: Number(r.kill_switch_state) === 1,
      kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
      updated_at: String(r.updated_at),
    };
  }

  async getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM environments WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, environmentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      name: String(r.name),
      write_enabled: Number(r.write_enabled) === 1,
      kill_switch_state: Number(r.kill_switch_state) === 1,
      kill_switch_reason: r.kill_switch_reason ? String(r.kill_switch_reason) : null,
      updated_at: String(r.updated_at),
    };
  }

  async setKillSwitchAtomic(params: {
    tenantId: string;
    environmentId: string;
    active: boolean;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<string[]> {
    return this.runInTx(() => {
      this.db
        .prepare(
          `UPDATE environments SET kill_switch_state = ?, kill_switch_reason = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`
        )
        .run(params.active ? 1 : 0, params.reason, params.nowIso, params.tenantId, params.environmentId);

      const cancelled: string[] = [];
      if (params.active) {
        const queued = this.db
          .prepare(
            `SELECT id, revision FROM change_proposals WHERE tenant_id = ? AND environment_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED') ORDER BY id ASC`
          )
          .all(params.tenantId, params.environmentId) as Array<{ id: string; revision: number }>;

        for (const p of queued) {
          this.db
            .prepare(
              `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'kill_switch_blocked', decision_source = 'policy', revision = revision + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND revision = ?`
            )
            .run(params.nowIso, p.id, params.tenantId, p.revision);

          if (this.hasV2Schema) {
            this.db
              .prepare(
                `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'kill_switch_activated'
                 WHERE tenant_id = ? AND proposal_id = ? AND delivery_state = 'pending'`
              )
              .run(params.tenantId, p.id);
          } else {
            this.db
              .prepare(
                `UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE tenant_id = ? AND proposal_id = ? AND delivery_state = 'pending'`
              )
              .run(params.tenantId, p.id);
          }

          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: p.id,
            event_type: "proposal.killed_before_apply",
            actor_id: params.actorId,
            actor_role: params.actorRole,
            payload: { reason: params.reason },
            occurred_at: params.nowIso,
          });
          cancelled.push(p.id);
        }
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: params.environmentId,
        event_type: params.active ? "environment.kill_switch_activated" : "environment.kill_switch_cleared",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { reason: params.reason, active: params.active },
        occurred_at: params.nowIso,
      });

      return cancelled;
    });
  }

  async getUserBySubject(tenantId: string, externalSubject: string): Promise<UserRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM users WHERE tenant_id = ? AND external_subject = ?`)
      .get(tenantId, externalSubject) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      external_subject: String(r.external_subject),
      role: String(r.role),
      status: r.status as "active" | "disabled",
      mfa_verified: Number(r.mfa_verified) === 1,
      password_hash: r.password_hash ? String(r.password_hash) : null,
      created_at: String(r.created_at),
    };
  }

  async getUserById(tenantId: string, userId: string): Promise<UserRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM users WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, userId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      external_subject: String(r.external_subject),
      role: String(r.role),
      status: r.status as "active" | "disabled",
      mfa_verified: Number(r.mfa_verified) === 1,
      password_hash: r.password_hash ? String(r.password_hash) : null,
      created_at: String(r.created_at),
    };
  }

  async findAgentByKeyId(keyId: string): Promise<AgentClientRow | null> {
    const r = this.db.prepare(`SELECT * FROM agent_clients WHERE key_id = ?`).get(keyId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: JSON.parse(String(r.scopes_json)) as string[],
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_at: String(r.created_at),
    };
  }

  async getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM agent_clients WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, agentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: JSON.parse(String(r.scopes_json)) as string[],
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_at: String(r.created_at),
    };
  }

  async listAgents(tenantId: string): Promise<AgentClientRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM agent_clients WHERE tenant_id = ? ORDER BY created_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      client_id: String(r.client_id),
      key_id: String(r.key_id),
      token_hash: String(r.token_hash),
      audience: String(r.audience),
      scopes: JSON.parse(String(r.scopes_json)) as string[],
      expires_at: String(r.expires_at),
      revoked_at: r.revoked_at ? String(r.revoked_at) : null,
      created_at: String(r.created_at),
    }));
  }

  async revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean> {
    return this.runInTx(() => {
      const res = this.db
        .prepare(`UPDATE agent_clients SET revoked_at = ? WHERE tenant_id = ? AND id = ?`)
        .run(revokedAtIso, tenantId, agentId);
      if (this.hasV2Schema) {
        this.db
          .prepare(
            `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND root_agent_id = ?`
          )
          .run(revokedAtIso, tenantId, agentId);
      }
      return Number(res.changes) > 0;
    });
  }

  async listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM action_definitions WHERE tenant_id = ? AND enabled = 1`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      action_name: String(r.action_name),
      version: Number(r.version),
      definition: JSON.parse(String(r.definition_json)) as ActionDefinition,
      max_rows: Number(r.max_rows),
      enabled: Number(r.enabled) === 1,
      created_at: String(r.created_at),
    }));
  }

  async getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null> {
    const r = (
      version !== undefined
        ? this.db
            .prepare(`SELECT * FROM action_definitions WHERE tenant_id = ? AND action_name = ? AND version = ?`)
            .get(tenantId, actionName, version)
        : this.db
            .prepare(
              `SELECT * FROM action_definitions WHERE tenant_id = ? AND action_name = ? AND enabled = 1 ORDER BY version DESC LIMIT 1`
            )
            .get(tenantId, actionName)
    ) as Record<string, unknown> | undefined;

    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      action_name: String(r.action_name),
      version: Number(r.version),
      definition: JSON.parse(String(r.definition_json)) as ActionDefinition,
      max_rows: Number(r.max_rows),
      enabled: Number(r.enabled) === 1,
      created_at: String(r.created_at),
    };
  }

  async upsertActionDefinition(row: ActionDefinitionRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO action_definitions (
          id, tenant_id, action_name, version, definition_json, max_rows, enabled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.action_name,
        row.version,
        canonicalizeJson(row.definition),
        row.max_rows,
        row.enabled ? 1 : 0,
        row.created_at
      );
  }

  async getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null> {
    const r = this.db
      .prepare(
        `SELECT * FROM policy_versions WHERE tenant_id = ? AND environment_id = ? ORDER BY version DESC LIMIT 1`
      )
      .get(tenantId, environmentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      version: Number(r.version),
      digest: String(r.digest),
      rules: JSON.parse(String(r.rules_json)) as PolicyRuleSetV2,
      signature: String(r.signature),
      kid: String(r.kid),
      valid_until: String(r.valid_until),
      published_by: String(r.published_by),
      published_at: String(r.published_at),
    };
  }

  async listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM policy_versions WHERE tenant_id = ? AND environment_id = ? ORDER BY version DESC`)
      .all(tenantId, environmentId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      environment_id: String(r.environment_id),
      version: Number(r.version),
      digest: String(r.digest),
      rules: JSON.parse(String(r.rules_json)) as PolicyRuleSetV2,
      signature: String(r.signature),
      kid: String(r.kid),
      valid_until: String(r.valid_until),
      published_by: String(r.published_by),
      published_at: String(r.published_at),
    }));
  }

  async publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }> {
    return this.runInTx(() => {
      const p = params.policy;
      this.db
        .prepare(
          `INSERT INTO policy_versions (
            id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          p.id,
          p.tenant_id,
          p.environment_id,
          p.version,
          p.digest,
          canonicalizeJson(p.rules),
          p.signature,
          p.kid,
          p.valid_until,
          p.published_by,
          p.published_at
        );

      const open = this.db
        .prepare(
          `SELECT id, revision, policy_version FROM change_proposals
           WHERE tenant_id = ? AND environment_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED') AND policy_version < ?`
        )
        .all(p.tenant_id, p.environment_id, p.version) as Array<{ id: string; revision: number; policy_version: number }>;

      const invalidatedProposalIds: string[] = [];
      for (const prop of open) {
        this.db
          .prepare(
            `UPDATE change_proposals SET status = 'REJECTED', terminal_reason = 'policy_drift', decision_source = 'policy', revision = revision + 1, updated_at = ?
             WHERE id = ? AND tenant_id = ? AND revision = ?`
          )
          .run(params.nowIso, prop.id, p.tenant_id, prop.revision);

        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: p.tenant_id,
          aggregate_id: prop.id,
          event_type: "proposal.invalidated_policy_drift",
          actor_id: params.actorId,
          actor_role: params.actorRole,
          payload: { old_policy_version: prop.policy_version, new_policy_version: p.version },
          occurred_at: params.nowIso,
        });
        invalidatedProposalIds.push(prop.id);
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: p.tenant_id,
        aggregate_id: p.environment_id,
        event_type: "policy.published",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { policy_id: p.id, version: p.version, digest: p.digest },
        occurred_at: params.nowIso,
      });

      return { invalidatedProposalIds };
    });
  }

  async findIdempotency(
    tenantId: string,
    agentId: string,
    actionScope: string,
    keyHash: string
  ): Promise<{ request_fingerprint: string; proposal_id: string } | null> {
    const r = this.db
      .prepare(
        `SELECT request_fingerprint, proposal_id FROM idempotency_records
         WHERE tenant_id = ? AND agent_id = ? AND action_scope = ? AND key_hash = ?`
      )
      .get(tenantId, agentId, actionScope, keyHash) as
      | { request_fingerprint: string; proposal_id: string }
      | undefined;
    return r ?? null;
  }

  async createProposalAtomic(input: CreateProposalAtomicInput): Promise<CreateProposalAtomicResult> {
    return this.runInTx(() => {
      const pr = input.proposal;
      const existing = this.db
        .prepare(
          `SELECT request_fingerprint, proposal_id FROM idempotency_records
           WHERE tenant_id = ? AND agent_id = ? AND action_scope = ? AND key_hash = ?`
        )
        .get(pr.tenant_id, pr.agent_id, input.actionScope, pr.idempotency_key_hash) as
        | { request_fingerprint: string; proposal_id: string }
        | undefined;
      if (existing) {
        return {
          created: false,
          existingProposalId: existing.proposal_id,
          existingFingerprint: existing.request_fingerprint,
        };
      }

      this.db
        .prepare(
          `INSERT INTO change_proposals (
            id, tenant_id, environment_id, agent_id, action_name, action_version,
            policy_version_id, policy_version, policy_digest, mode, status,
            terminal_reason, decision_source, reconciliation_required, reconciliation_attempts,
            parameters_json, request_digest, preview_digest, target_set_digest,
            idempotency_key_hash, reason, revision, expires_at, undo_expires_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          pr.id,
          pr.tenant_id,
          pr.environment_id,
          pr.agent_id,
          pr.action_name,
          pr.action_version,
          pr.policy_version_id,
          pr.policy_version,
          pr.policy_digest,
          pr.mode,
          pr.status,
          pr.terminal_reason,
          pr.decision_source,
          pr.reconciliation_required ? 1 : 0,
          pr.reconciliation_attempts,
          canonicalizeJson(pr.parameters),
          pr.request_digest,
          pr.preview_digest,
          pr.target_set_digest,
          pr.idempotency_key_hash,
          pr.reason,
          pr.revision,
          pr.expires_at,
          pr.undo_expires_at,
          pr.created_at,
          pr.updated_at
        );

      this.db
        .prepare(
          `INSERT INTO idempotency_records (id, tenant_id, agent_id, action_scope, key_hash, request_fingerprint, proposal_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.idempotencyId,
          pr.tenant_id,
          pr.agent_id,
          input.actionScope,
          pr.idempotency_key_hash,
          pr.request_digest,
          pr.id,
          pr.created_at
        );

      if (input.outboxTask) {
        const ob = input.outboxTask;
        if (this.hasV2Schema) {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, 0, NULL, 0, ?, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at);
        } else {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at);
        }
      }

      this.appendAuditSync(input.initialEvent);
      return { created: true };
    });
  }

  async getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM change_proposals WHERE id = ? AND tenant_id = ?`)
      .get(proposalId, tenantId) as Record<string, unknown> | undefined;
    return r ? mapProposalRow(r) : null;
  }

  async listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]> {
    const rows = (
      statusFilter
        ? this.db
            .prepare(`SELECT * FROM change_proposals WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC`)
            .all(tenantId, statusFilter)
        : this.db
            .prepare(`SELECT * FROM change_proposals WHERE tenant_id = ? ORDER BY created_at DESC`)
            .all(tenantId)
    ) as Array<Record<string, unknown>>;
    return rows.map(mapProposalRow);
  }

  async getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM proposal_row_snapshots WHERE tenant_id = ? AND proposal_id = ?`)
      .get(tenantId, proposalId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      row_count: Number(r.row_count),
      pk_set_digest: String(r.pk_set_digest),
      redacted_diff: JSON.parse(String(r.redacted_diff_json)),
      created_at: String(r.created_at),
    };
  }

  async getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null> {
    const r = this.db
      .prepare(
        `SELECT * FROM approval_decisions WHERE tenant_id = ? AND proposal_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(tenantId, proposalId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      proposal_id: String(r.proposal_id),
      decision: r.decision as "approved" | "rejected",
      reviewer_id: String(r.reviewer_id),
      exact_preview_digest: String(r.exact_preview_digest),
      policy_version: Number(r.policy_version),
      artifact_json: r.artifact_json ? (JSON.parse(String(r.artifact_json)) as Record<string, unknown>) : null,
      reason: String(r.reason),
      consumed_at: r.consumed_at ? String(r.consumed_at) : null,
      expires_at: String(r.expires_at),
      created_at: String(r.created_at),
    };
  }

  async transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean> {
    return this.runInTx(() => {
      const sets: string[] = ["status = ?", "revision = revision + 1", "updated_at = ?"];
      const params: SQLInputValue[] = [input.nextStatus, input.updatedAt];

      if (input.terminalReason !== undefined) {
        sets.push("terminal_reason = ?");
        params.push(input.terminalReason);
      }
      if (input.decisionSource !== undefined) {
        sets.push("decision_source = ?");
        params.push(input.decisionSource);
      }
      if (input.reconciliationRequired !== undefined) {
        sets.push("reconciliation_required = ?");
        params.push(input.reconciliationRequired ? 1 : 0);
      }
      if (input.reconciliationAttempts !== undefined) {
        sets.push("reconciliation_attempts = ?");
        params.push(input.reconciliationAttempts);
      }
      if (input.previewDigest !== undefined) {
        sets.push("preview_digest = ?");
        params.push(input.previewDigest);
      }
      if (input.targetSetDigest !== undefined) {
        sets.push("target_set_digest = ?");
        params.push(input.targetSetDigest);
      }
      if (input.undoExpiresAt !== undefined) {
        sets.push("undo_expires_at = ?");
        params.push(input.undoExpiresAt);
      }

      const sql = `UPDATE change_proposals SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ? AND revision = ?`;
      const res = this.db.prepare(sql).run(...params, input.proposalId, input.tenantId, input.expectedRevision);
      if (Number(res.changes) !== 1) return false;

      if (input.snapshot) {
        const s = input.snapshot;
        this.db
          .prepare(
            `INSERT OR REPLACE INTO proposal_row_snapshots (
              id, tenant_id, proposal_id, row_count, pk_set_digest, redacted_diff_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            s.id,
            s.tenant_id,
            s.proposal_id,
            s.row_count,
            s.pk_set_digest,
            canonicalizeJson(s.redacted_diff),
            s.created_at
          );
      }

      if (input.approval) {
        const a = input.approval;
        this.db
          .prepare(
            `INSERT INTO approval_decisions (
              id, tenant_id, proposal_id, decision, reviewer_id, exact_preview_digest, policy_version, artifact_json, reason, consumed_at, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            a.id,
            a.tenant_id,
            a.proposal_id,
            a.decision,
            a.reviewer_id,
            a.exact_preview_digest,
            a.policy_version,
            a.artifact_json ? canonicalizeJson(a.artifact_json) : null,
            a.reason,
            a.consumed_at,
            a.expires_at,
            a.created_at
          );
      }

      if (input.consumeApprovalProposalId) {
        this.db
          .prepare(
            `UPDATE approval_decisions SET consumed_at = ? WHERE tenant_id = ? AND proposal_id = ? AND decision = 'approved' AND consumed_at IS NULL`
          )
          .run(input.updatedAt, input.tenantId, input.consumeApprovalProposalId);
      }

      if (input.execution) {
        const ex = input.execution;
        this.db
          .prepare(
            `INSERT INTO execution_records (
              id, tenant_id, proposal_id, lease_id, epoch, status, receipt_id, affected_row_count, effect_digest, error_code, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            ex.id,
            ex.tenant_id,
            ex.proposal_id,
            ex.lease_id,
            ex.epoch,
            ex.status,
            ex.receipt_id,
            ex.affected_row_count,
            ex.effect_digest,
            ex.error_code,
            ex.created_at
          );
      }

      if (input.compensation) {
        const cm = input.compensation;
        this.db
          .prepare(
            `INSERT INTO compensation_records (
              id, tenant_id, proposal_id, status, changed_columns_json, undo_digest, blocked_reason, actor_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            cm.id,
            cm.tenant_id,
            cm.proposal_id,
            cm.status,
            canonicalizeJson(cm.changed_columns),
            cm.undo_digest,
            cm.blocked_reason,
            cm.actor_id,
            cm.created_at
          );
      }

      if (input.attemptUpdate && this.hasV2Schema) {
        const au = input.attemptUpdate;
        this.db
          .prepare(
            `UPDATE execution_attempts
             SET status = ?, verification_status = ?, target_receipt_digest = COALESCE(?, target_receipt_digest),
                 error_code = ?, finished_at = ?
             WHERE tenant_id = ? AND lease_id = ?`
          )
          .run(
            au.status,
            au.verificationStatus,
            au.targetReceiptDigest ?? null,
            au.errorCode ?? null,
            au.finishedAt ?? input.updatedAt,
            input.tenantId,
            au.leaseId
          );
      }

      if (input.completeLeaseId) {
        this.db
          .prepare(`UPDATE outbox_events SET delivery_state = 'completed' WHERE tenant_id = ? AND lease_id = ?`)
          .run(input.tenantId, input.completeLeaseId);
      }

      if (input.outboxTask) {
        const ob = input.outboxTask;
        if (this.hasV2Schema) {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token, epoch, lease_expires_at, attempts, next_attempt_at, priority, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, 0, NULL, 0, ?, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.priority ?? 0, ob.created_at);
        } else {
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, 0, ?, ?)`
            )
            .run(ob.id, ob.tenant_id, ob.environment_id, ob.proposal_id, ob.task_type, ob.next_attempt_at, ob.created_at);
        }
      }

      this.appendAuditSync(input.event);
      return true;
    });
  }

  async getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]> {
    const rows = (
      aggregateId
        ? this.db
            .prepare(`SELECT * FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? ORDER BY sequence ASC`)
            .all(tenantId, aggregateId)
        : this.db
            .prepare(`SELECT * FROM audit_events WHERE tenant_id = ? ORDER BY occurred_at ASC, sequence ASC`)
            .all(tenantId)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      event_type: String(r.event_type),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      prev_hash: r.prev_hash ? String(r.prev_hash) : null,
      digest: String(r.digest),
      occurred_at: String(r.occurred_at),
    }));
  }

  async getAuditEventsPage(
    tenantId: string,
    aggregateId: string,
    cursor = 0,
    limit = 100
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM audit_events WHERE tenant_id = ? AND aggregate_id = ? AND sequence > ? ORDER BY sequence ASC LIMIT ?`
      )
      .all(tenantId, aggregateId, cursor, safeLimit + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    const events = slice.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      aggregate_id: String(r.aggregate_id),
      sequence: Number(r.sequence),
      event_type: String(r.event_type),
      actor_id: String(r.actor_id),
      actor_role: String(r.actor_role),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      prev_hash: r.prev_hash ? String(r.prev_hash) : null,
      digest: String(r.digest),
      occurred_at: String(r.occurred_at),
    }));
    const nextCursor = hasMore && events.length > 0 ? events[events.length - 1].sequence : null;
    return { events, nextCursor };
  }

  async getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]> {
    return this.getAuditEvents(tenantId);
  }

  async consumeRateLimit(params: {
    tenantId: string;
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision> {
    if (!this.hasV2Schema) {
      return { allowed: true, remaining: params.capacity, retryAfterMs: 0 };
    }
    const cost = params.cost ?? 1;
    const nowIso = new Date(params.nowMs).toISOString();
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO rate_limit_buckets (bucket_key, tenant_id, tokens, last_refill_ms, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(params.bucketKey, params.tenantId, params.capacity, params.nowMs, nowIso);
      const row = this.db
        .prepare(`SELECT tokens, last_refill_ms FROM rate_limit_buckets WHERE bucket_key = ?`)
        .get(params.bucketKey) as { tokens: number; last_refill_ms: number };
      const elapsedSec = Math.max(0, (params.nowMs - Number(row.last_refill_ms)) / 1000);
      const refilled = Math.min(params.capacity, Number(row.tokens) + elapsedSec * params.refillPerSecond);
      if (refilled >= cost) {
        const remaining = refilled - cost;
        this.db
          .prepare(`UPDATE rate_limit_buckets SET tokens = ?, last_refill_ms = ?, updated_at = ? WHERE bucket_key = ?`)
          .run(remaining, params.nowMs, nowIso, params.bucketKey);
        return { allowed: true, remaining, retryAfterMs: 0 };
      }
      const deficit = cost - refilled;
      const retryAfterMs =
        params.refillPerSecond > 0 ? Math.max(100, Math.ceil((deficit / params.refillPerSecond) * 1000)) : 1000;
      this.db
        .prepare(`UPDATE rate_limit_buckets SET tokens = ?, last_refill_ms = ?, updated_at = ? WHERE bucket_key = ?`)
        .run(refilled, params.nowMs, nowIso, params.bucketKey);
      return { allowed: false, remaining: refilled, retryAfterMs };
    });
  }

  async getTenantQuota(tenantId: string): Promise<TenantQuotaRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db
      .prepare(`SELECT * FROM tenant_quotas WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      tenant_id: String(r.tenant_id),
      max_inflight_proposals: Number(r.max_inflight_proposals),
      max_pending_outbox: Number(r.max_pending_outbox),
      max_concurrent_runs: Number(r.max_concurrent_runs),
      max_rpm: Number(r.max_rpm),
      max_burst: Number(r.max_burst),
      max_daily_ai_cost_micros: Number(r.max_daily_ai_cost_micros),
      updated_at: String(r.updated_at),
    };
  }

  async upsertTenantQuota(row: TenantQuotaRow): Promise<void> {
    if (!this.hasV2Schema) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO tenant_quotas (
          tenant_id, max_inflight_proposals, max_pending_outbox, max_concurrent_runs,
          max_rpm, max_burst, max_daily_ai_cost_micros, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.tenant_id,
        row.max_inflight_proposals,
        row.max_pending_outbox,
        row.max_concurrent_runs,
        row.max_rpm,
        row.max_burst,
        row.max_daily_ai_cost_micros,
        row.updated_at
      );
  }

  async countTenantActiveWork(tenantId: string): Promise<{
    inflightProposals: number;
    pendingOutbox: number;
    activeRuns: number;
  }> {
    const p = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM change_proposals WHERE tenant_id = ? AND status IN ('PROPOSED', 'PENDING_REVIEW', 'APPROVED', 'APPLYING', 'UNDO_PENDING')`
      )
      .get(tenantId) as { cnt: number };
    const o = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? AND delivery_state IN ('pending', 'leased')`)
      .get(tenantId) as { cnt: number };
    const r = this.hasV2Schema
      ? (this.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM agent_runs WHERE tenant_id = ? AND status IN ('queued', 'running', 'waiting_approval', 'paused', 'cancelling')`
          )
          .get(tenantId) as { cnt: number })
      : { cnt: 0 };
    return {
      inflightProposals: Number(p?.cnt ?? 0),
      pendingOutbox: Number(o?.cnt ?? 0),
      activeRuns: Number(r?.cnt ?? 0),
    };
  }

  async claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    edgeId?: string;
    leaseId: string;
    leaseToken?: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null> {
    const leaseToken = params.leaseToken ?? randomBytes(16).toString("base64url");
    return this.runInTx(() => {
      const orderClause = this.hasV2Schema ? "o.priority DESC, o.created_at ASC" : "o.created_at ASC";
      const candidate = this.db
        .prepare(
          `SELECT o.* FROM outbox_events o
           JOIN environments e ON e.id = o.environment_id AND e.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.environment_id = ? AND o.delivery_state = 'pending' AND o.next_attempt_at <= ?
             AND e.kill_switch_state = 0
             AND (e.write_enabled = 1 OR o.task_type = 'PREVIEW')
           ORDER BY ${orderClause} LIMIT 1`
        )
        .get(params.tenantId, params.environmentId, params.nowIso) as Record<string, unknown> | undefined;
      if (!candidate) return null;

      const outboxId = String(candidate.id);
      const nextEpoch = Number(candidate.epoch) + 1;
      if (this.hasV2Schema) {
        this.db
          .prepare(
            `UPDATE outbox_events SET delivery_state = 'leased', lease_id = ?, lease_token = ?, epoch = ?, lease_expires_at = ?, attempts = attempts + 1
             WHERE id = ? AND tenant_id = ? AND delivery_state = 'pending'`
          )
          .run(params.leaseId, leaseToken, nextEpoch, params.leaseExpiresAtIso, outboxId, params.tenantId);
      } else {
        this.db
          .prepare(
            `UPDATE outbox_events SET delivery_state = 'leased', lease_id = ?, epoch = ?, lease_expires_at = ?, attempts = attempts + 1
             WHERE id = ? AND tenant_id = ? AND delivery_state = 'pending'`
          )
          .run(params.leaseId, nextEpoch, params.leaseExpiresAtIso, outboxId, params.tenantId);
      }

      const propRow = this.db
        .prepare(`SELECT * FROM change_proposals WHERE id = ? AND tenant_id = ?`)
        .get(String(candidate.proposal_id), params.tenantId) as Record<string, unknown> | undefined;
      if (!propRow) return null;

      const proposal = mapProposalRow(propRow);
      const approvalRow = this.db
        .prepare(
          `SELECT * FROM approval_decisions WHERE tenant_id = ? AND proposal_id = ? AND decision = 'approved' ORDER BY created_at DESC LIMIT 1`
        )
        .get(params.tenantId, proposal.id) as Record<string, unknown> | undefined;

      const approval: ApprovalDecisionRow | null = approvalRow
        ? {
            id: String(approvalRow.id),
            tenant_id: String(approvalRow.tenant_id),
            proposal_id: String(approvalRow.proposal_id),
            decision: "approved",
            reviewer_id: String(approvalRow.reviewer_id),
            exact_preview_digest: String(approvalRow.exact_preview_digest),
            policy_version: Number(approvalRow.policy_version),
            artifact_json: approvalRow.artifact_json
              ? (JSON.parse(String(approvalRow.artifact_json)) as Record<string, unknown>)
              : null,
            reason: String(approvalRow.reason),
            consumed_at: approvalRow.consumed_at ? String(approvalRow.consumed_at) : null,
            expires_at: String(approvalRow.expires_at),
            created_at: String(approvalRow.created_at),
          }
        : null;

      if (this.hasV2Schema) {
        this.db
          .prepare(
            `INSERT INTO execution_attempts (
              id, tenant_id, proposal_id, outbox_id, edge_id, lease_id, lease_token, lease_epoch,
              status, verification_status, target_receipt_digest, error_code, started_at, finished_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'leased', 'attempted', NULL, NULL, ?, NULL)`
          )
          .run(
            randomUUID(),
            params.tenantId,
            proposal.id,
            outboxId,
            params.edgeId ?? "edge-unknown",
            params.leaseId,
            leaseToken,
            nextEpoch,
            params.nowIso
          );
      }

      const outbox: OutboxEventRow = {
        id: outboxId,
        tenant_id: String(candidate.tenant_id),
        environment_id: String(candidate.environment_id),
        proposal_id: String(candidate.proposal_id),
        task_type: candidate.task_type as EdgeTaskType,
        delivery_state: "leased",
        lease_id: params.leaseId,
        lease_token: leaseToken,
        epoch: nextEpoch,
        lease_expires_at: params.leaseExpiresAtIso,
        attempts: Number(candidate.attempts) + 1,
        next_attempt_at: String(candidate.next_attempt_at),
        priority: candidate.priority !== undefined ? Number(candidate.priority) : 0,
        created_at: String(candidate.created_at),
      };

      return { outbox, proposal, approval };
    });
  }

  async getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND lease_id = ?`)
      .get(tenantId, leaseId) as Record<string, unknown> | undefined;
    return r ? mapOutboxRow(r) : null;
  }

  async heartbeatOutboxLease(params: {
    tenantId: string;
    leaseId: string;
    leaseToken: string;
    epoch: number;
    stage: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ ok: boolean; reason?: string; leaseExpiresAt?: string }> {
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND lease_id = ?`)
        .get(params.tenantId, params.leaseId) as Record<string, unknown> | undefined;
      if (!row) return { ok: false, reason: "unknown_lease" };
      if (row.delivery_state !== "leased") return { ok: false, reason: "lease_not_active" };
      if (row.lease_token && String(row.lease_token) !== params.leaseToken) {
        return { ok: false, reason: "lease_token_mismatch" };
      }
      if (Number(row.epoch) !== params.epoch) return { ok: false, reason: "stale_epoch" };
      if (row.lease_expires_at && String(row.lease_expires_at) <= params.nowIso) {
        return { ok: false, reason: "lease_expired" };
      }

      this.db
        .prepare(`UPDATE outbox_events SET lease_expires_at = ? WHERE tenant_id = ? AND id = ?`)
        .run(params.leaseExpiresAtIso, params.tenantId, String(row.id));

      if (this.hasV2Schema) {
        this.db
          .prepare(
            `UPDATE execution_attempts SET status = 'acked' WHERE tenant_id = ? AND lease_id = ? AND status = 'leased'`
          )
          .run(params.tenantId, params.leaseId);
      }
      return { ok: true, leaseExpiresAt: params.leaseExpiresAtIso };
    });
  }

  async listDeadLetterOutbox(tenantId: string, limit = 100): Promise<OutboxEventRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM outbox_events WHERE tenant_id = ? AND delivery_state = 'dead_letter' ORDER BY created_at DESC LIMIT ?`
      )
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(mapOutboxRow);
  }

  async replayDeadLetterOutbox(params: {
    tenantId: string;
    outboxId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OutboxEventRow | null> {
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.outboxId) as Record<string, unknown> | undefined;
      if (!row || row.delivery_state !== "dead_letter") return null;

      if (this.hasV2Schema) {
        const already = this.db
          .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND replayed_from_id = ? LIMIT 1`)
          .get(params.tenantId, params.outboxId) as Record<string, unknown> | undefined;
        if (already) return mapOutboxRow(already);
      }

      const replayId = randomUUID();
      if (this.hasV2Schema) {
        this.db
          .prepare(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, lease_token,
              epoch, lease_expires_at, attempts, next_attempt_at, priority, replayed_from_id, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, NULL, 0, ?, ?, ?, ?)`
          )
          .run(
            replayId,
            params.tenantId,
            String(row.environment_id),
            String(row.proposal_id),
            String(row.task_type),
            Number(row.epoch),
            params.nowIso,
            Number(row.priority ?? 0) + 1,
            params.outboxId,
            params.nowIso
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO outbox_events (
              id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL, 0, ?, ?)`
          )
          .run(
            replayId,
            params.tenantId,
            String(row.environment_id),
            String(row.proposal_id),
            String(row.task_type),
            Number(row.epoch),
            params.nowIso,
            params.nowIso
          );
      }

      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: params.tenantId,
        aggregate_id: String(row.proposal_id),
        event_type: "outbox.dead_letter_replayed",
        actor_id: params.actorId,
        actor_role: params.actorRole,
        payload: { source_outbox_id: params.outboxId, replay_outbox_id: replayId, reason: params.reason },
        occurred_at: params.nowIso,
      });

      const created = this.db
        .prepare(`SELECT * FROM outbox_events WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, replayId) as Record<string, unknown>;
      return mapOutboxRow(created);
    });
  }

  async updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_gateways (id, tenant_id, environment_id, edge_name, bundle_version, last_heartbeat_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'connected')`
      )
      .run(params.edgeId, params.tenantId, params.environmentId, params.edgeId, params.bundleVersion, params.nowIso);
  }

  async insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO webhook_subscriptions (id, tenant_id, url, secret_hash, enabled, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`
      )
      .run(params.id, params.tenantId, params.url, params.secretHash, params.nowIso);
  }

  async sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }> {
    return this.runInTx(() => {
      const expiredIds: string[] = [];
      const reconciliationIds: string[] = [];

      const expRows = this.db
        .prepare(
          `SELECT id, revision FROM change_proposals WHERE tenant_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED') AND expires_at <= ?`
        )
        .all(params.tenantId, params.nowIso) as Array<{ id: string; revision: number }>;

      for (const row of expRows) {
        this.db
          .prepare(
            `UPDATE change_proposals SET status = 'EXPIRED', revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND revision = ?`
          )
          .run(params.nowIso, row.id, params.tenantId, row.revision);

        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: params.tenantId,
          aggregate_id: row.id,
          event_type: "proposal.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: params.nowIso },
          occurred_at: params.nowIso,
        });
        expiredIds.push(row.id);
      }

      const staleLeases = this.db
        .prepare(
          `SELECT o.id AS outbox_id, o.proposal_id, o.lease_id, o.epoch, p.environment_id, p.revision, p.status, p.reconciliation_attempts
           FROM outbox_events o
           JOIN change_proposals p ON p.id = o.proposal_id AND p.tenant_id = o.tenant_id
           WHERE o.tenant_id = ? AND o.delivery_state = 'leased' AND o.lease_expires_at <= ?`
        )
        .all(params.tenantId, params.nowIso) as Array<{
        outbox_id: string;
        proposal_id: string;
        lease_id: string | null;
        epoch: number;
        environment_id: string;
        revision: number;
        status: string;
        reconciliation_attempts: number;
      }>;

      for (const sl of staleLeases) {
        if (this.hasV2Schema) {
          this.db
            .prepare(
              `UPDATE outbox_events SET delivery_state = 'dead_letter', dead_letter_reason = 'lease_expired' WHERE id = ? AND tenant_id = ?`
            )
            .run(sl.outbox_id, params.tenantId);
          if (sl.lease_id) {
            this.db
              .prepare(
                `UPDATE execution_attempts SET status = 'reconciliation_required', verification_status = 'reconciliation_required', finished_at = ?
                 WHERE tenant_id = ? AND lease_id = ? AND finished_at IS NULL`
              )
              .run(params.nowIso, params.tenantId, sl.lease_id);
          }
        } else {
          this.db
            .prepare(`UPDATE outbox_events SET delivery_state = 'dead_letter' WHERE id = ? AND tenant_id = ?`)
            .run(sl.outbox_id, params.tenantId);
        }

        if (sl.status === "APPLYING" || sl.status === "UNDO_PENDING") {
          const nextAttempts = Number(sl.reconciliation_attempts) + 1;
          this.db
            .prepare(
              `UPDATE change_proposals SET reconciliation_required = 1, reconciliation_attempts = ?, revision = revision + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND revision = ?`
            )
            .run(nextAttempts, params.nowIso, sl.proposal_id, params.tenantId, sl.revision);

          const nextAt = new Date(new Date(params.nowIso).getTime() + params.reconcileRetryDelayMs).toISOString();
          this.db
            .prepare(
              `INSERT INTO outbox_events (
                id, tenant_id, environment_id, proposal_id, task_type, delivery_state, lease_id, epoch, lease_expires_at, attempts, next_attempt_at, created_at
              ) VALUES (?, ?, ?, ?, 'RECONCILE', 'pending', NULL, ?, NULL, 0, ?, ?)`
            )
            .run(randomUUID(), params.tenantId, sl.environment_id, sl.proposal_id, sl.epoch, nextAt, params.nowIso);

          this.appendAuditSync({
            id: randomUUID(),
            tenant_id: params.tenantId,
            aggregate_id: sl.proposal_id,
            event_type: "proposal.reconciliation_flagged",
            actor_id: "reaper",
            actor_role: "reaper",
            payload: { stale_outbox_id: sl.outbox_id, attempt: nextAttempts },
            occurred_at: params.nowIso,
          });
          reconciliationIds.push(sl.proposal_id);
        }
      }

      return { expiredIds, reconciliationIds };
    });
  }

  async listActiveTenantIds(): Promise<string[]> {
    const rows = this.db.prepare(`SELECT id FROM tenants WHERE status = 'active'`).all() as Array<{ id: string }>;
    return rows.map((r) => String(r.id));
  }

  async tryRunWithLeaderLock<T>(_lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    const result = await fn();
    return { acquired: true, result };
  }

  async purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number }> {
    if (!this.hasV2Schema) return { rateLimitBucketsDeleted: 0 };
    const res = this.db
      .prepare(`DELETE FROM rate_limit_buckets WHERE tenant_id = ? AND updated_at < ?`)
      .run(params.tenantId, params.olderThanIso);
    return { rateLimitBucketsDeleted: Number(res.changes) };
  }

  // ---------------------------------------------------------------------------
  // Durable Agent Runs (Machine #2)
  // ---------------------------------------------------------------------------

  async createAgentRun(row: AgentRunRow): Promise<void> {
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO agent_runs (
            id, tenant_id, environment_id, agent_id, delegation_id, status, objective,
            allowed_actions_json, limits_json, usage_json, current_step, cancel_requested,
            last_error, created_at, updated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.tenant_id,
          row.environment_id,
          row.agent_id,
          row.delegation_id,
          row.status,
          row.objective,
          canonicalizeJson(row.allowed_actions),
          canonicalizeJson(row.limits),
          canonicalizeJson(row.usage),
          row.current_step,
          row.cancel_requested ? 1 : 0,
          row.last_error,
          row.created_at,
          row.updated_at,
          row.expires_at
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: row.tenant_id,
        aggregate_id: row.id,
        event_type: "agent_run.created",
        actor_id: row.agent_id,
        actor_role: "agent",
        payload: { environment_id: row.environment_id, delegation_id: row.delegation_id, limits: row.limits },
        occurred_at: row.created_at,
      });
    });
  }

  async getAgentRun(tenantId: string, runId: string): Promise<AgentRunRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, runId) as Record<string, unknown> | undefined;
    return r ? mapAgentRunRow(r) : null;
  }

  async listAgentRuns(tenantId: string, limit = 100): Promise<AgentRunRow[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(`SELECT * FROM agent_runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(mapAgentRunRow);
  }

  async updateAgentRun(params: {
    tenantId: string;
    runId: string;
    status: AgentRunState;
    currentStep?: number;
    usage?: AgentRunUsage;
    cancelRequested?: boolean;
    lastError?: string | null;
    updatedAt: string;
  }): Promise<boolean> {
    return this.runInTx(() => {
      const sets: string[] = ["status = ?", "updated_at = ?"];
      const vals: SQLInputValue[] = [params.status, params.updatedAt];
      if (params.currentStep !== undefined) {
        sets.push("current_step = ?");
        vals.push(params.currentStep);
      }
      if (params.usage !== undefined) {
        sets.push("usage_json = ?");
        vals.push(canonicalizeJson(params.usage));
      }
      if (params.cancelRequested !== undefined) {
        sets.push("cancel_requested = ?");
        vals.push(params.cancelRequested ? 1 : 0);
      }
      if (params.lastError !== undefined) {
        sets.push("last_error = ?");
        vals.push(params.lastError);
      }
      const res = this.db
        .prepare(`UPDATE agent_runs SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`)
        .run(...vals, params.runId, params.tenantId);
      return Number(res.changes) === 1;
    });
  }

  async insertAgentStep(row: AgentStepRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_steps (
          id, tenant_id, run_id, step_index, kind, status, input_redacted_json, output_redacted_json,
          proposal_id, error_code, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.run_id,
        row.step_index,
        row.kind,
        row.status,
        canonicalizeJson(row.input_redacted),
        canonicalizeJson(row.output_redacted),
        row.proposal_id,
        row.error_code,
        row.duration_ms,
        row.created_at
      );
  }

  async listAgentSteps(tenantId: string, runId: string): Promise<AgentStepRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM agent_steps WHERE tenant_id = ? AND run_id = ? ORDER BY step_index ASC`)
      .all(tenantId, runId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      run_id: String(r.run_id),
      step_index: Number(r.step_index),
      kind: String(r.kind),
      status: String(r.status),
      input_redacted: JSON.parse(String(r.input_redacted_json)) as Record<string, unknown>,
      output_redacted: JSON.parse(String(r.output_redacted_json)) as Record<string, unknown>,
      proposal_id: r.proposal_id ? String(r.proposal_id) : null,
      error_code: r.error_code ? String(r.error_code) : null,
      duration_ms: Number(r.duration_ms),
      created_at: String(r.created_at),
    }));
  }

  async insertAgentCheckpoint(row: AgentCheckpointRow): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_checkpoints (id, tenant_id, run_id, step_index, state_digest, snapshot_redacted_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.run_id,
        row.step_index,
        row.state_digest,
        canonicalizeJson(row.snapshot_redacted),
        row.created_at
      );
  }

  async getLatestAgentCheckpoint(tenantId: string, runId: string): Promise<AgentCheckpointRow | null> {
    const r = this.db
      .prepare(`SELECT * FROM agent_checkpoints WHERE tenant_id = ? AND run_id = ? ORDER BY step_index DESC LIMIT 1`)
      .get(tenantId, runId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      run_id: String(r.run_id),
      step_index: Number(r.step_index),
      state_digest: String(r.state_digest),
      snapshot_redacted: JSON.parse(String(r.snapshot_redacted_json)) as Record<string, unknown>,
      created_at: String(r.created_at),
    };
  }

  async insertTrajectoryRecord(row: TrajectoryRecordRow): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO trajectory_records (id, tenant_id, run_id, step_index, record_type, payload_redacted_json, digest, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.run_id,
        row.step_index,
        row.record_type,
        canonicalizeJson(row.payload_redacted),
        row.digest,
        row.created_at
      );
  }

  async listTrajectoryRecords(tenantId: string, runId: string): Promise<TrajectoryRecordRow[]> {
    const rows = this.db
      .prepare(`SELECT * FROM trajectory_records WHERE tenant_id = ? AND run_id = ? ORDER BY step_index ASC, created_at ASC`)
      .all(tenantId, runId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      run_id: String(r.run_id),
      step_index: Number(r.step_index),
      record_type: String(r.record_type),
      payload_redacted: JSON.parse(String(r.payload_redacted_json)) as Record<string, unknown>,
      digest: String(r.digest),
      created_at: String(r.created_at),
    }));
  }

  async expireStaleAgentRuns(tenantId: string, nowIso: string): Promise<string[]> {
    if (!this.hasV2Schema) return [];
    return this.runInTx(() => {
      const stale = this.db
        .prepare(
          `SELECT id FROM agent_runs WHERE tenant_id = ? AND status IN ('queued', 'running', 'waiting_approval', 'paused') AND expires_at <= ?`
        )
        .all(tenantId, nowIso) as Array<{ id: string }>;
      for (const r of stale) {
        this.db
          .prepare(`UPDATE agent_runs SET status = 'expired', updated_at = ? WHERE tenant_id = ? AND id = ?`)
          .run(nowIso, tenantId, r.id);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: r.id,
          event_type: "agent_run.expired",
          actor_id: "reaper",
          actor_role: "reaper",
          payload: { expired_at: nowIso },
          occurred_at: nowIso,
        });
      }
      return stale.map((r) => r.id);
    });
  }

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations (Phase 3)
  // ---------------------------------------------------------------------------

  async createDelegation(row: DelegationChainRow): Promise<void> {
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO delegation_chains (
            id, tenant_id, environment_id, root_agent_id, parent_delegation_id, delegate_name,
            key_id, token_hash, depth, max_depth, scopes_json, allowed_actions_json,
            max_calls, used_calls, expires_at, revoked_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.tenant_id,
          row.environment_id,
          row.root_agent_id,
          row.parent_delegation_id,
          row.delegate_name,
          row.key_id,
          row.token_hash,
          row.depth,
          row.max_depth,
          canonicalizeJson(row.scopes),
          canonicalizeJson(row.allowed_actions),
          row.max_calls,
          row.used_calls,
          row.expires_at,
          row.revoked_at,
          row.created_at
        );
      this.appendAuditSync({
        id: randomUUID(),
        tenant_id: row.tenant_id,
        aggregate_id: row.id,
        event_type: "delegation.created",
        actor_id: row.parent_delegation_id ?? row.root_agent_id,
        actor_role: "agent",
        payload: {
          root_agent_id: row.root_agent_id,
          parent_delegation_id: row.parent_delegation_id,
          depth: row.depth,
          scopes: row.scopes,
          allowed_actions: row.allowed_actions,
          max_calls: row.max_calls,
          expires_at: row.expires_at,
        },
        occurred_at: row.created_at,
      });
    });
  }

  async findDelegationByKeyId(keyId: string): Promise<DelegationChainRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db.prepare(`SELECT * FROM delegation_chains WHERE key_id = ?`).get(keyId) as
      | Record<string, unknown>
      | undefined;
    return r ? mapDelegationRow(r) : null;
  }

  async getDelegationById(tenantId: string, delegationId: string): Promise<DelegationChainRow | null> {
    if (!this.hasV2Schema) return null;
    const r = this.db
      .prepare(`SELECT * FROM delegation_chains WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, delegationId) as Record<string, unknown> | undefined;
    return r ? mapDelegationRow(r) : null;
  }

  async listDelegations(tenantId: string): Promise<DelegationChainRow[]> {
    if (!this.hasV2Schema) return [];
    const rows = this.db
      .prepare(`SELECT * FROM delegation_chains WHERE tenant_id = ? ORDER BY created_at DESC`)
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map(mapDelegationRow);
  }

  async incrementDelegationCall(
    tenantId: string,
    delegationId: string
  ): Promise<{ ok: boolean; usedCalls: number; maxCalls: number }> {
    return this.runInTx(() => {
      const res = this.db
        .prepare(
          `UPDATE delegation_chains SET used_calls = used_calls + 1
           WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL AND used_calls < max_calls`
        )
        .run(tenantId, delegationId);
      const cur = this.db
        .prepare(`SELECT used_calls, max_calls FROM delegation_chains WHERE tenant_id = ? AND id = ?`)
        .get(tenantId, delegationId) as { used_calls: number; max_calls: number } | undefined;
      return {
        ok: Number(res.changes) === 1,
        usedCalls: Number(cur?.used_calls ?? 0),
        maxCalls: Number(cur?.max_calls ?? 0),
      };
    });
  }

  async revokeDelegationCascade(tenantId: string, delegationId: string, revokedAtIso: string): Promise<string[]> {
    return this.runInTx(() => {
      const rows = this.db
        .prepare(
          `WITH RECURSIVE tree(id) AS (
             SELECT id FROM delegation_chains WHERE tenant_id = ? AND id = ?
             UNION ALL
             SELECT d.id FROM delegation_chains d JOIN tree t ON d.parent_delegation_id = t.id WHERE d.tenant_id = ?
           )
           SELECT id FROM tree`
        )
        .all(tenantId, delegationId, tenantId) as Array<{ id: string }>;
      const ids = rows.map((r) => String(r.id));
      for (const id of ids) {
        this.db
          .prepare(
            `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND id = ?`
          )
          .run(revokedAtIso, tenantId, id);
        this.appendAuditSync({
          id: randomUUID(),
          tenant_id: tenantId,
          aggregate_id: id,
          event_type: "delegation.revoked",
          actor_id: "system",
          actor_role: "system",
          payload: { root_revoked_id: delegationId },
          occurred_at: revokedAtIso,
        });
      }
      return ids;
    });
  }

  async revokeDelegationsByRootAgent(tenantId: string, rootAgentId: string, revokedAtIso: string): Promise<string[]> {
    if (!this.hasV2Schema) return [];
    return this.runInTx(() => {
      const rows = this.db
        .prepare(
          `SELECT id FROM delegation_chains WHERE tenant_id = ? AND root_agent_id = ? AND revoked_at IS NULL`
        )
        .all(tenantId, rootAgentId) as Array<{ id: string }>;
      this.db
        .prepare(
          `UPDATE delegation_chains SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND root_agent_id = ?`
        )
        .run(revokedAtIso, tenantId, rootAgentId);
      return rows.map((r) => String(r.id));
    });
  }

  // ---------------------------------------------------------------------------
  // Reserve-Then-Settle AI Budget Accounting (ADR-013)
  // ---------------------------------------------------------------------------

  async reserveAiBudget(params: {
    id: string;
    tenantId: string;
    runId?: string | null;
    provider: string;
    model: string;
    taskClass: string;
    dataClassification: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }> {
    return this.runInTx(() => {
      const quota = this.db
        .prepare(`SELECT max_daily_ai_cost_micros FROM tenant_quotas WHERE tenant_id = ?`)
        .get(params.tenantId) as { max_daily_ai_cost_micros: number } | undefined;
      const cap = Math.min(
        params.maxDailyCostMicros,
        quota ? Number(quota.max_daily_ai_cost_micros) : params.maxDailyCostMicros
      );
      const dayStartIso = new Date(new Date(params.nowIso).getTime() - 24 * 60 * 60 * 1000).toISOString();
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_cost_micros WHEN status = 'settled' THEN settled_cost_micros ELSE 0 END), 0) AS total
           FROM ai_budget_usage
           WHERE tenant_id = ? AND created_at >= ?`
        )
        .get(params.tenantId, dayStartIso) as { total: number };
      const committed = Number(row?.total ?? 0);
      if (committed + params.reserveCostMicros > cap) {
        return { allowed: false, dailyCommittedMicros: committed };
      }
      this.db
        .prepare(
          `INSERT INTO ai_budget_usage (
            id, tenant_id, run_id, provider, model, task_class, data_classification,
            status, reserved_cost_micros, settled_cost_micros, input_tokens, output_tokens, latency_ms, created_at, settled_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved', ?, 0, 0, 0, 0, ?, NULL)`
        )
        .run(
          params.id,
          params.tenantId,
          params.runId ?? null,
          params.provider,
          params.model,
          params.taskClass,
          params.dataClassification,
          params.reserveCostMicros,
          params.nowIso
        );
      return { allowed: true, dailyCommittedMicros: committed + params.reserveCostMicros };
    });
  }

  async settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void> {
    this.db
      .prepare(
        `UPDATE ai_budget_usage
         SET status = ?, settled_cost_micros = ?, input_tokens = ?, output_tokens = ?, latency_ms = ?, settled_at = ?
         WHERE tenant_id = ? AND id = ?`
      )
      .run(
        params.status,
        params.settledCostMicros,
        params.inputTokens,
        params.outputTokens,
        params.latencyMs,
        params.settledAtIso,
        params.tenantId,
        params.id
      );
  }

  async expireStaleAiBudgetReservations(tenantId: string, olderThanIso: string, nowIso: string): Promise<number> {
    if (!this.hasV2Schema) return 0;
    const res = this.db
      .prepare(
        `UPDATE ai_budget_usage SET status = 'expired', settled_at = ? WHERE tenant_id = ? AND status = 'reserved' AND created_at <= ?`
      )
      .run(nowIso, tenantId, olderThanIso);
    return Number(res.changes);
  }
}
```
