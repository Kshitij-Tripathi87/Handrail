#!/usr/bin/env node
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { HandrailTelemetry } from "@handrail/observability";
import { HttpAwsKmsEd25519Client } from "./adapters/aws-clients.js";
import {
  DurableCheckpointWitness,
  PostgresWitnessStateStore,
  SqliteWitnessStateStore,
  type WitnessRawSigner,
} from "./adapters/witness.js";
import type { CheckpointSigningKeyDescriptor } from "./interfaces.js";
import { buildWitnessServer } from "./witness-server.js";

function readSecretEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const filePath = env[`${name}_FILE`]?.trim();
  if (filePath) {
    return readFileSync(filePath, "utf8").trim();
  }
  const direct = env[name]?.trim();
  return direct || undefined;
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const val = readSecretEnv(env, name);
  if (!val) {
    throw new Error(`Independent Witness startup failed: missing required configuration '${name}' (or '${name}_FILE')`);
  }
  return val;
}

async function buildWitnessKmsSigner(awsRegion: string, kmsKeyId: string): Promise<WitnessRawSigner> {
  const client = new HttpAwsKmsEd25519Client({
    region: awsRegion,
    endpoint: process.env.AWS_KMS_ENDPOINT?.trim() || undefined,
  });
  const pub = await client.getPublicKey({ KeyId: kmsKeyId });
  if (!pub.PublicKey) {
    throw new Error(`Witness KMS GetPublicKey returned no PublicKey for '${kmsKeyId}'`);
  }
  const publicKeyPem = createPublicKey({
    key: Buffer.from(pub.PublicKey),
    format: "der",
    type: "spki",
  })
    .export({ type: "spki", format: "pem" })
    .toString();

  return {
    keyId: pub.KeyId ?? kmsKeyId,
    publicKeyPem,
    async signRaw(bytes: Uint8Array): Promise<string> {
      const signed = await client.sign({
        KeyId: kmsKeyId,
        Message: bytes,
        MessageType: "RAW",
        SigningAlgorithm: "ED25519_SHA_512",
      });
      if (!signed.Signature) {
        throw new Error(`Witness KMS Sign returned empty signature for '${kmsKeyId}'`);
      }
      return Buffer.from(signed.Signature).toString("base64");
    },
  };
}

async function main() {
  const nodeEnv = process.env.NODE_ENV ?? "development";
  const port = Number(process.env.PORT ?? 3003);
  const witnessId = process.env.HANDRAIL_WITNESS_ID?.trim() || "handrail-independent-witness-v1";
  const trustDomain =
    (process.env.HANDRAIL_WITNESS_TRUST_DOMAIN?.trim() as
      | "independent_external"
      | "account_b_co_located"
      | "local_test_double"
      | undefined) || (nodeEnv === "production" ? "independent_external" : "local_test_double");
  if (nodeEnv === "production" && trustDomain === "local_test_double") {
    throw new Error("NODE_ENV=production forbids HANDRAIL_WITNESS_TRUST_DOMAIN=local_test_double");
  }

  const serviceAuthToken = requireEnv(process.env, "HANDRAIL_WITNESS_AUTH_TOKEN");
  const requiredMtlsFingerprint = process.env.HANDRAIL_WITNESS_MTLS_FINGERPRINT?.trim() || undefined;
  const telemetry = new HandrailTelemetry({ serviceName: "handrail-witness" });

  let pool: Pool | null = null;
  const sqlitePath = process.env.WITNESS_SQLITE_PATH?.trim();
  const stateStore = sqlitePath
    ? (() => {
        if (nodeEnv === "production") {
          throw new Error("WITNESS_SQLITE_PATH is forbidden in NODE_ENV=production; use PostgreSQL 16");
        }
        return new SqliteWitnessStateStore(sqlitePath);
      })()
    : await (async () => {
        const dbUrl = requireEnv(process.env, "WITNESS_DATABASE_URL");
        pool = new Pool({
          connectionString: dbUrl,
          max: Number(process.env.PG_POOL_MAX ?? 6),
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
          statement_timeout: 10_000,
        });
        const pgStore = new PostgresWitnessStateStore(pool);
        await pgStore.ensureSchema();
        return pgStore;
      })();

  // Resolve pinned trusted Checkpoint Service log keys
  const staticKeysJson = readSecretEnv(process.env, "WITNESS_TRUSTED_LOG_KEYS_JSON");
  const keysFetchUrl = process.env.WITNESS_CHECKPOINT_KEYS_URL?.trim();
  const pinnedKids = new Set(
    (process.env.WITNESS_PINNED_LOG_KEY_IDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (!staticKeysJson && !keysFetchUrl) {
    throw new Error(
      "Independent Witness requires WITNESS_TRUSTED_LOG_KEYS_JSON (or _FILE) or WITNESS_CHECKPOINT_KEYS_URL"
    );
  }
  const parsedStaticKeys: CheckpointSigningKeyDescriptor[] = staticKeysJson
    ? (JSON.parse(staticKeysJson) as CheckpointSigningKeyDescriptor[])
    : [];

  const trustedLogKeys = async (): Promise<CheckpointSigningKeyDescriptor[]> => {
    if (parsedStaticKeys.length > 0) return parsedStaticKeys;
    const res = await fetch(keysFetchUrl!, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) {
      throw new Error(`Failed to fetch Checkpoint Service public keys (HTTP ${res.status})`);
    }
    const body = (await res.json()) as { checkpointKeys?: CheckpointSigningKeyDescriptor[] };
    const keys = body.checkpointKeys ?? [];
    if (pinnedKids.size > 0) {
      return keys.filter((k) => pinnedKids.has(k.kid));
    }
    return keys;
  };

  // Resolve Witness signing key (AWS KMS Ed25519 in production, or explicit PEM keypair)
  const witnessKmsKeyId = process.env.WITNESS_KMS_KEY_ID?.trim();
  let rawSigner: WitnessRawSigner | undefined;
  let keyPair: { publicKeyPem: string; privateKeyPem: string } | undefined;

  if (witnessKmsKeyId) {
    const awsRegion = requireEnv(process.env, "AWS_REGION");
    rawSigner = await buildWitnessKmsSigner(awsRegion, witnessKmsKeyId);
  } else {
    const pubPem = readSecretEnv(process.env, "WITNESS_SIGNING_PUBLIC_KEY");
    const privPem = readSecretEnv(process.env, "WITNESS_SIGNING_PRIVATE_KEY");
    if (nodeEnv === "production" && (!pubPem || !privPem)) {
      throw new Error(
        "NODE_ENV=production requires WITNESS_KMS_KEY_ID or persistent WITNESS_SIGNING_PUBLIC_KEY / WITNESS_SIGNING_PRIVATE_KEY"
      );
    }
    if (pubPem && privPem) {
      keyPair = { publicKeyPem: pubPem, privateKeyPem: privPem };
    }
  }

  const witness = new DurableCheckpointWitness({
    witnessId,
    trustDomain,
    isTestDouble: trustDomain === "local_test_double",
    stateStore,
    trustedLogKeys,
    keyId: process.env.WITNESS_SIGNING_KEY_ID?.trim() || undefined,
    keyPair,
    rawSigner,
  });

  const app = buildWitnessServer({
    witness,
    serviceAuthToken,
    requiredMtlsFingerprint,
    telemetry,
  });

  const shutdown = async () => {
    await app.close();
    if (pool) await pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  await app.listen({ port, host: "0.0.0.0" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
