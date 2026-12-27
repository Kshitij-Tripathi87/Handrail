import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
import type {
  ActionConnector,
  CompensationMode,
  ConnectorCompensationResult,
  ConnectorContext,
  ConnectorExecutionResult,
  ConnectorPreconditionResult,
  ConnectorPreviewResult,
  ConnectorReceipt,
  ConnectorVerificationResult,
} from "./types.js";

function sha256(val: unknown): string {
  return createHash("sha256").update(canonicalizeJson(val), "utf8").digest("hex");
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const normalized = ip.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (
    normalized === "::" ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:0" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    /^fe[89ab][0-9a-f]:/.test(normalized) ||
    /^f[cd][0-9a-f]{2}:/.test(normalized) ||
    /^ff[0-9a-f]{2}:/.test(normalized) ||
    normalized.startsWith("64:ff9b:")
  ) {
    return true;
  }
  if (normalized.startsWith("::ffff:")) {
    const rest = normalized.slice(7);
    if (rest.includes(".")) return isPrivateOrBlockedIpv4(rest);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      return isPrivateOrBlockedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  return isPrivateOrBlockedIpv4(normalized);
}

export async function assertSafeConnectorUrl(
  rawUrl: string,
  allowedHosts: string[],
  allowLoopback = false,
  lookupImpl: typeof dnsLookup = dnsLookup
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new HandrailError("INVALID_REQUEST", `Invalid connector URL '${rawUrl}'`);
  }
  if (!allowLoopback && url.protocol !== "https:") {
    throw new HandrailError("FORBIDDEN", `Connector URL must use HTTPS (got ${url.protocol})`);
  }
  if (allowLoopback && url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HandrailError("FORBIDDEN", `Unsupported connector URL protocol '${url.protocol}'`);
  }
  if (url.username || url.password) {
    throw new HandrailError("FORBIDDEN", "Connector URL must not embed credentials");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  const allowed = new Set(allowedHosts.map((h) => h.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase()));
  if (!allowed.has(host)) {
    throw new HandrailError("FORBIDDEN", `Connector target host '${host}' is not in the explicit allowlist`);
  }
  if (!allowLoopback) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
      throw new HandrailError("FORBIDDEN", `Connector host '${host}' is blocked by SSRF policy`);
    }
    if (isIP(host)) {
      if (isPrivateOrBlockedIp(host)) {
        throw new HandrailError("FORBIDDEN", `Connector IP '${host}' is blocked by SSRF policy`);
      }
    } else {
      const records = await lookupImpl(host, { all: true });
      if (records.length === 0) {
        throw new HandrailError("EDGE_UNAVAILABLE", `DNS lookup returned no addresses for '${host}'`);
      }
      for (const rec of records) {
        if (isPrivateOrBlockedIp(rec.address)) {
          throw new HandrailError(
            "FORBIDDEN",
            `Connector host '${host}' resolved to private/blocked IP '${rec.address}' (SSRF blocked)`
          );
        }
      }
    }
  }
  return url;
}

export interface HttpActionConnectorConfig {
  name: string;
  baseUrl: string;
  allowedHosts: string[];
  compensationMode: CompensationMode;
  readPathTemplate: (ctx: ConnectorContext) => string;
  executePathTemplate: (ctx: ConnectorContext) => string;
  executeMethod?: "POST" | "PUT" | "PATCH";
  compensatePathTemplate?: (ctx: ConnectorContext, beforeState: Record<string, unknown>) => string;
  receiptPathTemplate?: (ctx: ConnectorContext) => string;
  healthPath?: string;
  redactFields?: string[];
  verifyPredicate: (ctx: ConnectorContext, observed: Record<string, unknown>) => boolean;
  authHeaders?: () => Record<string, string>;
  timeoutMs?: number;
  allowLoopback?: boolean;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: typeof dnsLookup;
  now?: () => Date;
}

export class HttpActionConnector implements ActionConnector {
  readonly name: string;
  readonly compensationMode: CompensationMode;

  private readonly cfg: HttpActionConnectorConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly lookupImpl: typeof dnsLookup;
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;

  private consecutiveFailures = 0;
  private circuitOpenedAtMs: number | null = null;

  constructor(cfg: HttpActionConnectorConfig) {
    this.name = cfg.name;
    this.compensationMode = cfg.compensationMode;
    this.cfg = cfg;
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.lookupImpl = cfg.lookupImpl ?? dnsLookup;
    this.now = cfg.now ?? (() => new Date());
    this.timeoutMs = cfg.timeoutMs ?? 10_000;
    this.failureThreshold = cfg.failureThreshold ?? 5;
    this.resetTimeoutMs = cfg.resetTimeoutMs ?? 30_000;
  }

  private assertCircuitClosed(): void {
    if (this.circuitOpenedAtMs !== null) {
      const elapsed = this.now().getTime() - this.circuitOpenedAtMs;
      if (elapsed < this.resetTimeoutMs) {
        throw new HandrailError("EDGE_UNAVAILABLE", `Circuit breaker open for connector '${this.name}'`);
      }
      // Half-open probe permitted
      this.circuitOpenedAtMs = null;
    }
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenedAtMs = null;
  }

  private recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.circuitOpenedAtMs = this.now().getTime();
    }
  }

  private redact(obj: Record<string, unknown>): { safe: Record<string, unknown>; redactedFields: string[] } {
    const blocked = new Set((this.cfg.redactFields ?? []).map((f) => f.toLowerCase()));
    const safe: Record<string, unknown> = {};
    const redacted: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      if (blocked.has(k.toLowerCase())) {
        safe[k] = "[REDACTED]";
        redacted.push(k);
      } else {
        safe[k] = v;
      }
    }
    return { safe, redactedFields: redacted.sort() };
  }

  private async requestJson(
    method: "GET" | "POST" | "PUT" | "PATCH",
    path: string,
    opts?: { body?: unknown; idempotencyKey?: string }
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    this.assertCircuitClosed();
    const base = this.cfg.baseUrl.replace(/\/$/, "");
    const targetUrl = await assertSafeConnectorUrl(
      `${base}${path}`,
      this.cfg.allowedHosts,
      Boolean(this.cfg.allowLoopback),
      this.lookupImpl
    );

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(opts?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts?.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
      ...(this.cfg.authHeaders ? this.cfg.authHeaders() : {}),
    };

    try {
      const res = await this.fetchImpl(targetUrl.toString(), {
        method,
        headers,
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
      if (res.status >= 500) {
        this.recordFailure();
      } else {
        this.recordSuccess();
      }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }

  async preview(ctx: ConnectorContext): Promise<ConnectorPreviewResult> {
    const res = await this.requestJson("GET", this.cfg.readPathTemplate(ctx));
    if (!res.ok) {
      return {
        ok: false,
        targetDigest: "",
        beforeState: {},
        proposedState: {},
        redactedFields: [],
        errorCode: res.status === 404 ? "ZERO_MATCH" : "EDGE_UNAVAILABLE",
        message: `Target read returned HTTP ${res.status}`,
      };
    }
    const targetDigest = sha256(res.data);
    const { safe: beforeState, redactedFields } = this.redact(res.data);
    const { safe: proposedState } = this.redact({ ...res.data, ...ctx.parameters });
    return {
      ok: true,
      targetDigest,
      beforeState,
      proposedState,
      redactedFields,
    };
  }

  async checkPreconditions(ctx: ConnectorContext, expectedTargetDigest: string): Promise<ConnectorPreconditionResult> {
    const res = await this.requestJson("GET", this.cfg.readPathTemplate(ctx));
    if (!res.ok) {
      return { ok: false, reason: `Precondition read failed with HTTP ${res.status}` };
    }
    const observedDigest = sha256(res.data);
    if (observedDigest !== expectedTargetDigest) {
      return {
        ok: false,
        observedDigest,
        reason: "External target state diverged since preview",
      };
    }
    return { ok: true, observedDigest };
  }

  async execute(ctx: ConnectorContext): Promise<ConnectorExecutionResult> {
    try {
      const res = await this.requestJson(this.cfg.executeMethod ?? "POST", this.cfg.executePathTemplate(ctx), {
        body: {
          proposal_id: ctx.proposalId,
          request_digest: ctx.requestDigest,
          parameters: ctx.parameters,
        },
        idempotencyKey: ctx.idempotencyKey,
      });
      if (!res.ok) {
        if (res.status >= 500) {
          return {
            status: "RECONCILIATION_REQUIRED",
            errorCode: "EDGE_UNAVAILABLE",
            message: `Ambiguous upstream HTTP ${res.status} during execute`,
          };
        }
        return {
          status: "FAILED",
          errorCode: res.status === 409 ? "STATE_CONFLICT" : "INVALID_REQUEST",
          message: `Connector target rejected execute with HTTP ${res.status}`,
        };
      }
      const externalId = String(res.data.id ?? res.data.receipt_id ?? ctx.idempotencyKey);
      return {
        status: "EXECUTED",
        externalId,
        receiptDigest: sha256({ externalId, proposalId: ctx.proposalId, requestDigest: ctx.requestDigest }),
      };
    } catch (err) {
      // Network timeout/disconnect after dispatch is ALWAYS ambiguous -> RECONCILIATION_REQUIRED
      return {
        status: "RECONCILIATION_REQUIRED",
        errorCode: "EDGE_UNAVAILABLE",
        message: `Upstream dispatch interrupted: ${(err as Error).message}`,
      };
    }
  }

  async verify(ctx: ConnectorContext, _execution: ConnectorExecutionResult): Promise<ConnectorVerificationResult> {
    try {
      const res = await this.requestJson("GET", this.cfg.readPathTemplate(ctx));
      if (!res.ok) {
        return { status: "UNAVAILABLE", reason: `Verification readback returned HTTP ${res.status}` };
      }
      const matched = this.cfg.verifyPredicate(ctx, res.data);
      const { safe } = this.redact(res.data);
      return matched
        ? { status: "VERIFIED", observedState: safe, observedDigest: sha256(res.data) }
        : {
            status: "MISMATCH",
            observedState: safe,
            observedDigest: sha256(res.data),
            reason: "Independent readback did not satisfy expected postcondition",
          };
    } catch (err) {
      return { status: "UNAVAILABLE", reason: (err as Error).message };
    }
  }

  async compensate(
    ctx: ConnectorContext,
    beforeState: Record<string, unknown>,
    execution: ConnectorExecutionResult
  ): Promise<ConnectorCompensationResult> {
    if (this.compensationMode === "none" || !this.cfg.compensatePathTemplate) {
      return {
        status: "COMPENSATION_NOT_SUPPORTED",
        reason: `Connector '${this.name}' explicitly declares compensationMode='none' (irreversible external side effect)`,
      };
    }
    const res = await this.requestJson("POST", this.cfg.compensatePathTemplate(ctx, beforeState), {
      body: {
        proposal_id: ctx.proposalId,
        original_external_id: execution.externalId ?? null,
        restore_state: beforeState,
      },
      idempotencyKey: `${ctx.idempotencyKey}:compensate`,
    });
    if (!res.ok) {
      return {
        status: res.status === 409 ? "COMPENSATION_BLOCKED" : "FAILED",
        reason: `Compensating action returned HTTP ${res.status}`,
      };
    }
    const externalId = String(res.data.id ?? `${ctx.idempotencyKey}:compensate`);
    return {
      status: "COMPENSATED",
      externalId,
      receiptDigest: sha256({ externalId, kind: "compensate", proposalId: ctx.proposalId }),
    };
  }

  async readReceipt(ctx: ConnectorContext): Promise<ConnectorReceipt | null> {
    if (!this.cfg.receiptPathTemplate) return null;
    const res = await this.requestJson("GET", this.cfg.receiptPathTemplate(ctx));
    if (res.status === 404 || !res.ok) return null;
    const externalId = String(res.data.id ?? res.data.external_id ?? ctx.idempotencyKey);
    return {
      proposalId: ctx.proposalId,
      idempotencyKey: ctx.idempotencyKey,
      externalId,
      effectDigest: sha256(res.data),
      observedAt: this.now().toISOString(),
    };
  }

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const res = await this.requestJson("GET", this.cfg.healthPath ?? "/health");
      return { ok: res.ok, detail: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}
