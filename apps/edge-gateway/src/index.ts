#!/usr/bin/env node
/**
 * Production Edge Execution Gateway runtime (Handbook §5, §12.3).
 * Never imports test failpoints; outbound-only connectivity to Control Plane.
 */

import { Pool as PgPool } from "pg";
import mysql from "mysql2/promise";
import { createMysqlAdapter, createPostgresAdapter, createSqliteAdapter, openSqliteConnection, type DatabaseAdapter } from "@handrail/db-adapters";
import { EdgeGateway, EdgeLocalStore, type EdgeControlPlaneClient, type EdgeWorkCompletionPayload } from "@handrail/edge-gateway-core";
import type { EdgeTaskAssignment } from "@handrail/contracts";
import type { SignedPolicyBundle } from "@handrail/action-contracts";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

async function main() {
  if (process.env.NODE_ENV === "production" && process.env.HANDRAIL_DEPLOYMENT_MODE === "local-dev") {
    throw new Error("local-dev deployment mode is forbidden when NODE_ENV=production");
  }

  const controlPlaneUrl = (process.env.HANDRAIL_CONTROL_PLANE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const controlPlaneEndpoint = new URL(controlPlaneUrl);
  if (!["http:", "https:"].includes(controlPlaneEndpoint.protocol)) {
    throw new Error("HANDRAIL_CONTROL_PLANE_URL must use HTTP or HTTPS");
  }
  if (controlPlaneEndpoint.username || controlPlaneEndpoint.password || controlPlaneEndpoint.hash) {
    throw new Error("HANDRAIL_CONTROL_PLANE_URL must not contain userinfo or a fragment");
  }
  if (process.env.NODE_ENV === "production" && controlPlaneEndpoint.protocol !== "https:") {
    throw new Error("Production Edge Gateway requires HTTPS to the Control Plane");
  }
  const edgeToken = requireEnv("HANDRAIL_EDGE_TOKEN");
  const edgeId = requireEnv("HANDRAIL_EDGE_ID");
  const tenantId = requireEnv("HANDRAIL_TENANT_ID");
  const environmentId = requireEnv("HANDRAIL_ENVIRONMENT_ID");
  const environmentName = process.env.HANDRAIL_ENVIRONMENT_NAME ?? "staging";
  const connectionName = process.env.HANDRAIL_DB_CONNECTION_NAME ?? "crm_primary";
  const engine = process.env.HANDRAIL_DB_ENGINE ?? "postgres";
  const preimageKeyHex = requireEnv("HANDRAIL_PREIMAGE_KEY_HEX");
  const preimageKeyBuf = Buffer.from(preimageKeyHex, "hex");
  if (preimageKeyBuf.length !== 32) {
    throw new Error("HANDRAIL_PREIMAGE_KEY_HEX must be 64 hex chars (32 bytes for AES-256-GCM)");
  }

  let adapter: DatabaseAdapter;
  if (engine === "postgres") {
    const pool = new PgPool({ connectionString: requireEnv("HANDRAIL_DB_URL") });
    adapter = createPostgresAdapter(pool);
  } else if (engine === "mysql") {
    const pool = mysql.createPool({ uri: requireEnv("HANDRAIL_DB_URL") });
    adapter = createMysqlAdapter(pool);
  } else if (engine === "sqlite") {
    const db = openSqliteConnection(requireEnv("HANDRAIL_DB_URL"));
    adapter = createSqliteAdapter(db);
  } else {
    throw new Error(`Unsupported HANDRAIL_DB_ENGINE: ${engine}`);
  }

  const localStore = new EdgeLocalStore(process.env.HANDRAIL_EDGE_LOCAL_DB ?? "./edge-local.sqlite");

  const httpPost = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await fetch(`${controlPlaneUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${edgeToken}`,
      },
      body: JSON.stringify(body),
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
      const res = await fetch(`${controlPlaneUrl}/edge/v1/work/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${edgeToken}` },
        body: JSON.stringify(req),
      });
      if (res.status === 204) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} claiming work`);
      return (await res.json()) as EdgeTaskAssignment;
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
      policyBundleMaxAgeSeconds: Number(process.env.HANDRAIL_POLICY_BUNDLE_MAX_AGE_SECONDS ?? 300),
      preimageKeyId: process.env.HANDRAIL_PREIMAGE_KEY_ID ?? "edge-k1",
      preimageKeysById: { [process.env.HANDRAIL_PREIMAGE_KEY_ID ?? "edge-k1"]: preimageKeyBuf },
    },
    client,
    adapters: { [connectionName]: adapter },
    localStore,
  });

  await gateway.refreshBundle();
  const pollMs = Number(process.env.HANDRAIL_EDGE_POLL_MS ?? 2000);
  const bundleRefreshMs = Number(process.env.HANDRAIL_EDGE_BUNDLE_REFRESH_MS ?? 60_000);
  let lastRefresh = Date.now();

  while (true) {
    try {
      if (Date.now() - lastRefresh >= bundleRefreshMs) {
        await gateway.refreshBundle();
        lastRefresh = Date.now();
      }
      const worked = await gateway.pollOnce();
      if (!worked) {
        await new Promise((r) => setTimeout(r, pollMs));
      }
    } catch (err) {
      console.error(JSON.stringify({ ts: new Date().toISOString(), edgeId, error: (err as Error).message }));
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
