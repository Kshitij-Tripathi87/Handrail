#!/usr/bin/env node
/**
 * Production Edge Execution Gateway runtime (Handbook §5, §12.3).
 * Never imports test failpoints; outbound-only connectivity to Control Plane.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool as PgPool } from "pg";
import mysql from "mysql2/promise";
import { createMysqlAdapter, createPostgresAdapter, createSqliteAdapter, openSqliteConnection, type DatabaseAdapter } from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  EdgeWorkerPool,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "@handrail/edge-gateway-core";
import type { EdgeTaskAckRequest, EdgeTaskAssignment } from "@handrail/contracts";
import type { SignedPolicyBundle } from "@handrail/action-contracts";

function readSecretEnv(env: NodeJS.ProcessEnv, name: string, required = true): string | undefined {
  const filePath = env[`${name}_FILE`];
  if (filePath && filePath.trim().length > 0) {
    const content = readFileSync(filePath.trim(), "utf8").trim();
    if (content.length > 0) return content;
  }
  const direct = env[name];
  if (direct && direct.trim().length > 0) {
    return direct.trim();
  }
  if (required) {
    throw new Error(`Missing required environment variable: ${name} (or ${name}_FILE)`);
  }
  return undefined;
}

export interface ValidatedEdgeRuntimeConfig {
  controlPlaneUrl: string;
  edgeToken: string;
  edgeId: string;
  tenantId: string;
  environmentId: string;
  environmentName: string;
  connectionName: string;
  engine: "postgres" | "mysql" | "sqlite";
  dbUrl: string;
  dbCaFile?: string;
  shadowOnly: boolean;
  preimageKeyId: string;
  preimageKeyBuf: Buffer;
  localDbPath: string;
  policyBundleMaxAgeSeconds: number;
  pollMs: number;
  bundleRefreshMs: number;
  concurrency: number;
  maxTargetConcurrency: number;
  claimWaitMs: number;
  drainTimeoutMs: number;
}

export function validateEdgeRuntimeConfig(env: NodeJS.ProcessEnv): ValidatedEdgeRuntimeConfig {
  const isProd = env.NODE_ENV === "production";
  if (isProd && env.HANDRAIL_DEPLOYMENT_MODE === "local-dev") {
    throw new Error("local-dev deployment mode is forbidden when NODE_ENV=production");
  }

  const rawControlPlaneUrl = env.HANDRAIL_CONTROL_PLANE_URL;
  if (isProd && !rawControlPlaneUrl) {
    throw new Error("HANDRAIL_CONTROL_PLANE_URL is required when NODE_ENV=production");
  }
  const controlPlaneUrl = (rawControlPlaneUrl ?? "http://localhost:3000").replace(/\/$/, "");
  const controlPlaneEndpoint = new URL(controlPlaneUrl);
  if (!["http:", "https:"].includes(controlPlaneEndpoint.protocol)) {
    throw new Error("HANDRAIL_CONTROL_PLANE_URL must use HTTP or HTTPS");
  }
  if (controlPlaneEndpoint.username || controlPlaneEndpoint.password || controlPlaneEndpoint.hash) {
    throw new Error("HANDRAIL_CONTROL_PLANE_URL must not contain userinfo or a fragment");
  }
  if (isProd && controlPlaneEndpoint.protocol !== "https:") {
    throw new Error("Production Edge Gateway requires HTTPS to the Control Plane");
  }

  const edgeToken = readSecretEnv(env, "HANDRAIL_EDGE_TOKEN", true)!;
  if (isProd && /dev|local|example|placeholder|changeme/i.test(edgeToken)) {
    throw new Error("Production HANDRAIL_EDGE_TOKEN must not use a development/placeholder secret");
  }
  const edgeId = readSecretEnv(env, "HANDRAIL_EDGE_ID", true)!;
  const tenantId = readSecretEnv(env, "HANDRAIL_TENANT_ID", true)!;
  const environmentId = readSecretEnv(env, "HANDRAIL_ENVIRONMENT_ID", true)!;
  const environmentName = env.HANDRAIL_ENVIRONMENT_NAME ?? "staging";
  const connectionName = env.HANDRAIL_DB_CONNECTION_NAME ?? "crm_primary";
  const engineRaw = env.HANDRAIL_DB_ENGINE ?? "postgres";
  if (engineRaw !== "postgres" && engineRaw !== "mysql" && engineRaw !== "sqlite") {
    throw new Error(`Unsupported HANDRAIL_DB_ENGINE: ${engineRaw}`);
  }
  const dbUrl = readSecretEnv(env, "HANDRAIL_DB_URL", true)!;
  const shadowOnly = env.HANDRAIL_EDGE_SHADOW_ONLY === "true";
  let dbCaFile: string | undefined;

  if (isProd) {
    if (!shadowOnly) {
      throw new Error("Production Edge Gateway requires HANDRAIL_EDGE_SHADOW_ONLY=true; live mode is a separate reviewed deployment");
    }
    if (engineRaw !== "postgres") {
      throw new Error("Production partner pilot Edge Gateway supports PostgreSQL only");
    }
    let targetUrl: URL;
    try {
      targetUrl = new URL(dbUrl);
    } catch {
      throw new Error("HANDRAIL_DB_URL must be a valid PostgreSQL connection URL");
    }
    if (!["postgres:", "postgresql:"].includes(targetUrl.protocol)) {
      throw new Error("Production partner target must use a PostgreSQL connection URL");
    }
    if ([...targetUrl.searchParams.keys()].some((key) => key.toLowerCase().startsWith("ssl"))) {
      throw new Error("Do not put SSL overrides in HANDRAIL_DB_URL; configure verified TLS using HANDRAIL_DB_CA_FILE");
    }
    dbCaFile = env.HANDRAIL_DB_CA_FILE?.trim() || undefined;
    if (!dbCaFile || !isAbsolute(dbCaFile)) {
      throw new Error("Production PostgreSQL target requires an absolute HANDRAIL_DB_CA_FILE path");
    }
  }

  const preimageKeyHex = readSecretEnv(env, "HANDRAIL_PREIMAGE_KEY_HEX", !shadowOnly);
  let preimageKeyBuf: Buffer;
  if (preimageKeyHex) {
    if (!/^[0-9a-f]{64}$/i.test(preimageKeyHex)) {
      throw new Error("HANDRAIL_PREIMAGE_KEY_HEX must be exactly 64 hex characters (32 bytes for AES-256-GCM)");
    }
    preimageKeyBuf = Buffer.from(preimageKeyHex, "hex");
    if (isProd && /^0123456789abcdef/i.test(preimageKeyHex)) {
      throw new Error("Production HANDRAIL_PREIMAGE_KEY_HEX must not use the demo default key");
    }
  } else {
    // Shadow-only partner edge never executes writes or persists target preimages.
    preimageKeyBuf = randomBytes(32);
  }

  return {
    controlPlaneUrl,
    edgeToken,
    edgeId,
    tenantId,
    environmentId,
    environmentName,
    connectionName,
    engine: engineRaw,
    dbUrl,
    dbCaFile,
    shadowOnly,
    preimageKeyId: env.HANDRAIL_PREIMAGE_KEY_ID ?? "edge-k1",
    preimageKeyBuf,
    localDbPath: env.HANDRAIL_EDGE_LOCAL_DB ?? "./edge-local.sqlite",
    policyBundleMaxAgeSeconds: Number(env.HANDRAIL_POLICY_BUNDLE_MAX_AGE_SECONDS ?? 300),
    pollMs: Number(env.HANDRAIL_EDGE_POLL_MS ?? 2000),
    bundleRefreshMs: Number(env.HANDRAIL_EDGE_BUNDLE_REFRESH_MS ?? 60_000),
    concurrency: Number(env.HANDRAIL_EDGE_CONCURRENCY ?? 8),
    maxTargetConcurrency: Number(env.HANDRAIL_TARGET_MAX_CONCURRENCY ?? 4),
    claimWaitMs: Number(env.HANDRAIL_EDGE_CLAIM_WAIT_MS ?? 15_000),
    drainTimeoutMs: Number(env.HANDRAIL_EDGE_DRAIN_TIMEOUT_MS ?? 20_000),
  };
}

async function main() {
  const cfg = validateEdgeRuntimeConfig(process.env);
  const {
    controlPlaneUrl,
    edgeToken,
    edgeId,
    tenantId,
    environmentId,
    environmentName,
    connectionName,
    engine,
    dbUrl,
    dbCaFile,
    shadowOnly,
    preimageKeyId,
    preimageKeyBuf,
    localDbPath,
    policyBundleMaxAgeSeconds,
    bundleRefreshMs,
    concurrency,
    maxTargetConcurrency,
    claimWaitMs,
    drainTimeoutMs,
  } = cfg;

  let adapter: DatabaseAdapter;
  let closeTargetConnection: () => Promise<void> = async () => undefined;
  if (engine === "postgres") {
    const pgPool = new PgPool({
      connectionString: dbUrl,
      ...(process.env.NODE_ENV === "production"
        ? { ssl: { ca: readFileSync(dbCaFile!, "utf8"), rejectUnauthorized: true } }
        : {}),
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 10_000,
      query_timeout: 15_000,
      max: 5,
    });
    adapter = createPostgresAdapter(pgPool);
    closeTargetConnection = () => pgPool.end();
  } else if (engine === "mysql") {
    const mysqlPool = mysql.createPool({ uri: dbUrl });
    adapter = createMysqlAdapter(mysqlPool);
    closeTargetConnection = () => mysqlPool.end();
  } else {
    const db = openSqliteConnection(dbUrl);
    adapter = createSqliteAdapter(db);
    closeTargetConnection = async () => {
      db.close();
    };
  }

  const localStore = new EdgeLocalStore(localDbPath);
  const controlPlaneTimeoutMs = 15_000;

  const httpPost = async <T>(path: string, body: unknown, timeoutMs = controlPlaneTimeoutMs): Promise<T> => {
    const res = await fetch(`${controlPlaneUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${edgeToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Control Plane HTTP ${res.status} on ${path}`);
    }
    return (await res.json()) as T;
  };

  const client: EdgeControlPlaneClient = {
    async getKeys() {
      const res = await fetch(`${controlPlaneUrl}/edge/v1/keys`, {
        headers: { Authorization: `Bearer ${edgeToken}` },
        signal: AbortSignal.timeout(controlPlaneTimeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching /edge/v1/keys`);
      return (await res.json()) as Record<string, string>;
    },
    async fetchCurrentBundle() {
      return httpPost<SignedPolicyBundle>("/edge/v1/policy-bundles/current", {
        tenant_id: tenantId,
        environment_id: environmentId,
      });
    },
    async heartbeat(payload) {
      return httpPost("/edge/v1/heartbeat", payload);
    },
    async claimWork(req) {
      const waitTimeoutMs = Math.max(controlPlaneTimeoutMs, (req.wait_ms ?? claimWaitMs) + 15_000);
      const res = await fetch(`${controlPlaneUrl}/edge/v1/work/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${edgeToken}` },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(waitTimeoutMs),
      });
      if (res.status === 204) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} claiming work`);
      return (await res.json()) as EdgeTaskAssignment;
    },
    async ackTask(leaseId: string, body: EdgeTaskAckRequest) {
      return httpPost<{ lease_expires_at?: string }>(`/edge/v1/tasks/${encodeURIComponent(leaseId)}/ack`, body);
    },
    async completeWork(payload: EdgeWorkCompletionPayload) {
      await httpPost("/edge/v1/work/complete", payload);
    },
  };

  const gateway = new EdgeGateway({
    config: {
      edgeId,
      tenantId,
      environmentId,
      environmentName,
      shadowOnly,
      policyBundleMaxAgeSeconds,
      maxTargetConcurrency,
      preimageKeyId,
      preimageKeysById: { [preimageKeyId]: preimageKeyBuf },
    },
    client,
    adapters: { [connectionName]: adapter },
    localStore,
  });

  const pool = new EdgeWorkerPool({
    gateway,
    concurrency,
    claimWaitMs,
    bundleRefreshIntervalMs: bundleRefreshMs,
    drainTimeoutMs,
    onError: (err, workerId) => {
      console.error(JSON.stringify({ ts: new Date().toISOString(), edgeId, workerId, error: err.message }));
    },
  });

  const shutdown = async () => {
    const res = await pool.stop();
    const recovery = gateway.getLocalRecoveryMetrics();
    await closeTargetConnection().catch(() => undefined);
    localStore.close();
    console.log(JSON.stringify({ ts: new Date().toISOString(), edgeId, event: "shutdown", ...res, ...recovery }));
    process.exit(res.drainedCleanly && res.remainingInFlight === 0 ? 0 : 1);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  await pool.start();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
