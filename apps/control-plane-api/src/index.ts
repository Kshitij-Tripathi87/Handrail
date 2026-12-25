#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { Pool } from "pg";
import {
  assertProductionSecretsSafe,
  ControlPlaneService,
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import { buildControlPlaneApp } from "./app.js";
export * from "./app.js";

function loadSigningKeys(): { kid: string; privateKey: string; publicKey: string } {
  const kid = process.env.HANDRAIL_SIGNING_KID ?? "cp-ed25519-v1";
  const privEnv = process.env.HANDRAIL_SIGNING_PRIVATE_KEY;
  const pubEnv = process.env.HANDRAIL_SIGNING_PUBLIC_KEY;
  if (privEnv && pubEnv) {
    return {
      kid,
      privateKey: privEnv.startsWith("-----") ? privEnv : readFileSync(privEnv, "utf8"),
      publicKey: pubEnv.startsWith("-----") ? pubEnv : readFileSync(pubEnv, "utf8"),
    };
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("HANDRAIL_SIGNING_PRIVATE_KEY and HANDRAIL_SIGNING_PUBLIC_KEY are required in production");
  }
  const pair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { kid, ...pair };
}

async function main() {
  assertProductionSecretsSafe(process.env);
  const { kid, privateKey, publicKey } = loadSigningKeys();

  const store = process.env.HANDRAIL_CP_SQLITE_PATH
    ? new SqliteControlPlaneStore(openControlPlaneSqlite(process.env.HANDRAIL_CP_SQLITE_PATH))
    : new PostgresControlPlaneStore(
        new Pool({
          connectionString:
            process.env.DATABASE_URL ?? "postgres://handrail:handrail@localhost:5432/handrail",
        })
      );

  const service = new ControlPlaneService(store, {
    signingKid: kid,
    signingPrivateKeyPem: privateKey,
    signingPublicKeyPem: publicKey,
    expectedAudience: process.env.HANDRAIL_TOKEN_AUDIENCE,
    allowLoopbackWebhooks: process.env.NODE_ENV !== "production",
  });
  await service.ensureSigningKeyRegistered();

  const edgeToken = process.env.HANDRAIL_EDGE_TOKEN;
  const edgeTokensByToken =
    edgeToken && process.env.HANDRAIL_TENANT_ID && process.env.HANDRAIL_ENVIRONMENT_ID
      ? {
          [edgeToken]: {
            edgeId: process.env.HANDRAIL_EDGE_ID ?? "edge-1",
            tenantId: process.env.HANDRAIL_TENANT_ID,
            environmentId: process.env.HANDRAIL_ENVIRONMENT_ID,
          },
        }
      : {};

  const app = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: process.env.COOKIE_SECRET ?? "dev-secret-change-in-prod",
    csrfSecret: process.env.CSRF_SECRET ?? "dev-csrf-change-in-prod",
    edgeTokensByToken,
    logger: true,
  });

  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: "0.0.0.0" });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
