#!/usr/bin/env node
/**
 * Independent Out-of-Process Black-Box Probe (ADR-012, Plan Phase 2).
 *
 * ZERO internal workspace imports and ZERO database credentials.
 * Talks exclusively to live HTTP(S) Control Plane endpoints, verifies:
 *   1. /health liveness on primary (and optional secondary failover replica)
 *   2. Idempotent POST /v1/change-proposals + duplicate replay + conflict 409
 *   3. Cross-tenant isolation (Tenant B cannot read Tenant A proposal -> 404)
 *   4. Cursor-paginated /events retrieval + chain_valid
 *   5. Optional secondary replica read consistency
 * Emits an Ed25519-signed `probe-receipt.json` verifiable offline.
 */

import { createHash, generateKeyPairSync, randomUUID, sign as cryptoSign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
    .join(",")}}`;
}

export interface BlackBoxProbeConfig {
  primaryUrl: string;
  secondaryUrl?: string;
  tenantAToken: string;
  tenantBToken?: string;
  environment: string;
  actionName?: string;
  customerId?: string;
  signingKid?: string;
  signingPrivateKeyPem?: string;
  signingPublicKeyPem?: string;
  outputPath?: string;
}

export interface ProbeCheckResult {
  name: string;
  passed: boolean;
  statusCode?: number;
  latencyMs: number;
  detail: string;
}

export interface SignedProbeReceipt {
  schema_version: 1;
  probe_id: string;
  executed_at: string;
  primary_url: string;
  secondary_url: string | null;
  passed: boolean;
  checks: ProbeCheckResult[];
  receipt_digest: string;
  kid: string;
  public_key_pem: string;
  signature: string;
}

async function timedFetch(
  url: string,
  init?: RequestInit
): Promise<{ res: Response; latencyMs: number; json: unknown }> {
  const start = performance.now();
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const latencyMs = Math.round((performance.now() - start) * 100) / 100;
  const json = await res.json().catch(() => null);
  return { res, latencyMs, json };
}

export async function runBlackBoxProbe(cfg: BlackBoxProbeConfig): Promise<SignedProbeReceipt> {
  const checks: ProbeCheckResult[] = [];
  const primary = cfg.primaryUrl.replace(/\/$/, "");
  const secondary = cfg.secondaryUrl?.replace(/\/$/, "") ?? null;
  const actionName = cfg.actionName ?? "customer.set_support_tier";
  const customerId = cfg.customerId ?? "cus_101";

  // 1. Primary /health
  const h1 = await timedFetch(`${primary}/health`);
  checks.push({
    name: "primary_health",
    passed: h1.res.status === 200 && (h1.json as { status?: string } | null)?.status === "ok",
    statusCode: h1.res.status,
    latencyMs: h1.latencyMs,
    detail: `HTTP ${h1.res.status}`,
  });

  // 2. Shadow proposal submission + exact idempotent replay + divergent conflict (409)
  const idemKey = `probe-${randomUUID()}`;
  const bodyA = {
    action_name: actionName,
    action_version: 1,
    environment: cfg.environment,
    parameters: { customer_id: customerId, support_tier: "priority" },
    reason: "Black-box probe verification",
    mode: "shadow",
  };
  const p1 = await timedFetch(`${primary}/v1/change-proposals`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.tenantAToken}`,
      "Idempotency-Key": idemKey,
    },
    body: JSON.stringify(bodyA),
  });
  const proposalId = (p1.json as { proposal_id?: string } | null)?.proposal_id;
  checks.push({
    name: "proposal_create_shadow",
    passed: p1.res.status === 202 && typeof proposalId === "string",
    statusCode: p1.res.status,
    latencyMs: p1.latencyMs,
    detail: proposalId ? `Created ${proposalId}` : `HTTP ${p1.res.status}`,
  });

  const pDup = await timedFetch(`${primary}/v1/change-proposals`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.tenantAToken}`,
      "Idempotency-Key": idemKey,
    },
    body: JSON.stringify(bodyA),
  });
  const dupBody = pDup.json as { proposal_id?: string; duplicate?: boolean } | null;
  checks.push({
    name: "idempotency_replay_exact",
    passed: pDup.res.status === 200 && dupBody?.duplicate === true && dupBody?.proposal_id === proposalId,
    statusCode: pDup.res.status,
    latencyMs: pDup.latencyMs,
    detail: `duplicate=${String(dupBody?.duplicate)}`,
  });

  const pConflict = await timedFetch(`${primary}/v1/change-proposals`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.tenantAToken}`,
      "Idempotency-Key": idemKey,
    },
    body: JSON.stringify({ ...bodyA, parameters: { customer_id: customerId, support_tier: "standard" } }),
  });
  checks.push({
    name: "idempotency_conflict_409",
    passed: pConflict.res.status === 409,
    statusCode: pConflict.res.status,
    latencyMs: pConflict.latencyMs,
    detail: `HTTP ${pConflict.res.status}`,
  });

  // 3. Cross-tenant isolation check (Tenant B must get 404, zero existence leak)
  if (cfg.tenantBToken && proposalId) {
    const cross = await timedFetch(`${primary}/v1/change-proposals/${encodeURIComponent(proposalId)}`, {
      headers: { Authorization: `Bearer ${cfg.tenantBToken}` },
    });
    checks.push({
      name: "cross_tenant_isolation_404",
      passed: cross.res.status === 404,
      statusCode: cross.res.status,
      latencyMs: cross.latencyMs,
      detail: `Tenant B read received HTTP ${cross.res.status}`,
    });
  }

  // 4. Cursor-paginated event retrieval + chain validity
  if (proposalId) {
    const ev = await timedFetch(
      `${primary}/v1/change-proposals/${encodeURIComponent(proposalId)}/events?cursor=0&limit=10`,
      { headers: { Authorization: `Bearer ${cfg.tenantAToken}` } }
    );
    const evBody = ev.json as { events?: unknown[]; chain_valid?: { valid?: boolean } } | null;
    checks.push({
      name: "events_cursor_and_chain_valid",
      passed:
        ev.res.status === 200 &&
        Array.isArray(evBody?.events) &&
        evBody.events.length >= 1 &&
        evBody.chain_valid?.valid === true,
      statusCode: ev.res.status,
      latencyMs: ev.latencyMs,
      detail: `events=${evBody?.events?.length ?? 0}, chain_valid=${String(evBody?.chain_valid?.valid)}`,
    });
  }

  // 5. Optional secondary replica failover read consistency
  if (secondary && proposalId) {
    const h2 = await timedFetch(`${secondary}/health`);
    checks.push({
      name: "secondary_replica_health",
      passed: h2.res.status === 200,
      statusCode: h2.res.status,
      latencyMs: h2.latencyMs,
      detail: `HTTP ${h2.res.status}`,
    });
    const read2 = await timedFetch(`${secondary}/v1/change-proposals/${encodeURIComponent(proposalId)}`, {
      headers: { Authorization: `Bearer ${cfg.tenantAToken}` },
    });
    const read2Body = read2.json as { proposal?: { id?: string } } | null;
    checks.push({
      name: "secondary_replica_read_consistency",
      passed: read2.res.status === 200 && read2Body?.proposal?.id === proposalId,
      statusCode: read2.res.status,
      latencyMs: read2.latencyMs,
      detail: `HTTP ${read2.res.status}`,
    });
  }

  let privateKeyPem = cfg.signingPrivateKeyPem;
  let publicKeyPem = cfg.signingPublicKeyPem;
  if (!privateKeyPem || !publicKeyPem) {
    const pair = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    privateKeyPem = pair.privateKey;
    publicKeyPem = pair.publicKey;
  }

  const passed = checks.every((c) => c.passed);
  const coreBody = {
    schema_version: 1 as const,
    probe_id: randomUUID(),
    executed_at: new Date().toISOString(),
    primary_url: primary,
    secondary_url: secondary,
    passed,
    checks,
  };
  const receiptDigest = createHash("sha256").update(canonicalize(coreBody), "utf8").digest("hex");
  const unsigned = {
    ...coreBody,
    receipt_digest: receiptDigest,
    kid: cfg.signingKid ?? "probe-ed25519-ephemeral",
    public_key_pem: publicKeyPem,
  };
  const signature = cryptoSign(null, Buffer.from(canonicalize(unsigned), "utf8"), privateKeyPem).toString("base64url");
  const receipt: SignedProbeReceipt = { ...unsigned, signature };

  if (cfg.outputPath) {
    mkdirSync(dirname(cfg.outputPath), { recursive: true });
    writeFileSync(cfg.outputPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const primaryUrl = process.env.HANDRAIL_PROBE_PRIMARY_URL;
  const tenantAToken = process.env.HANDRAIL_PROBE_TENANT_A_TOKEN;
  if (!primaryUrl || !tenantAToken) {
    console.error("Usage: set HANDRAIL_PROBE_PRIMARY_URL and HANDRAIL_PROBE_TENANT_A_TOKEN");
    process.exit(2);
  }
  const privFile = process.env.HANDRAIL_PROBE_PRIVATE_KEY_FILE;
  const pubFile = process.env.HANDRAIL_PROBE_PUBLIC_KEY_FILE;
  runBlackBoxProbe({
    primaryUrl,
    secondaryUrl: process.env.HANDRAIL_PROBE_SECONDARY_URL,
    tenantAToken,
    tenantBToken: process.env.HANDRAIL_PROBE_TENANT_B_TOKEN,
    environment: process.env.HANDRAIL_PROBE_ENVIRONMENT ?? "staging",
    signingKid: process.env.HANDRAIL_PROBE_KID,
    signingPrivateKeyPem: privFile ? readFileSync(privFile, "utf8") : undefined,
    signingPublicKeyPem: pubFile ? readFileSync(pubFile, "utf8") : undefined,
    outputPath: process.env.HANDRAIL_PROBE_OUTPUT ?? "test-results/probe-receipt.json",
  })
    .then((receipt) => {
      console.log(JSON.stringify({ probe_id: receipt.probe_id, passed: receipt.passed, checks: receipt.checks.length }));
      process.exit(receipt.passed ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
