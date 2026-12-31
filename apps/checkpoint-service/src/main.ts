#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { HandrailTelemetry } from "@handrail/observability";
import {
  HttpAwsKmsEd25519Client,
  HttpAwsS3ObjectLockClient,
  HttpAwsSqsFifoClient,
} from "./adapters/aws-clients.js";
import { AwsKmsEd25519CheckpointSigner, LocalEd25519CheckpointSigner } from "./adapters/kms-signer.js";
import { AwsSqsFifoCheckpointQueue } from "./adapters/queue.js";
import { AwsS3ObjectLockCheckpointArchive, LocalObjectLockCheckpointArchive } from "./adapters/s3-archive.js";
import { HttpCheckpointWitnessClient } from "./adapters/witness.js";
import { buildCheckpointServer } from "./server.js";
import { CheckpointService } from "./service.js";
import {
  openCheckpointSqlite,
  PostgresCheckpointStateStore,
  SqliteCheckpointStateStore,
} from "./state-store.js";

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
    throw new Error(`Checkpoint Service startup failed: missing required configuration '${name}' (or '${name}_FILE')`);
  }
  return val;
}

async function main() {
  const nodeEnv = process.env.NODE_ENV ?? "development";
  const mode = (process.env.HANDRAIL_CHECKPOINT_MODE?.trim() || (nodeEnv === "production" ? "production_aws" : "split_compose")) as
    | "production_aws"
    | "split_compose";
  if (nodeEnv === "production" && mode !== "production_aws") {
    throw new Error("NODE_ENV=production requires HANDRAIL_CHECKPOINT_MODE=production_aws (test doubles forbidden)");
  }

  const logId = process.env.HANDRAIL_CHECKPOINT_LOG_ID?.trim() || "handrail-pilot-log-v1";
  const port = Number(process.env.PORT ?? 3002);
  const serviceAuthToken = requireEnv(process.env, "HANDRAIL_CHECKPOINT_AUTH_TOKEN");
  const requiredMtlsFingerprint = process.env.HANDRAIL_CHECKPOINT_MTLS_FINGERPRINT?.trim() || undefined;
  const telemetry = new HandrailTelemetry({ serviceName: "handrail-checkpoint-service" });

  let pool: Pool | null = null;
  const sqlitePath = process.env.CHECKPOINT_SQLITE_PATH?.trim();
  const stateStore = sqlitePath
    ? (() => {
        if (nodeEnv === "production") {
          throw new Error("CHECKPOINT_SQLITE_PATH is forbidden in NODE_ENV=production; use PostgreSQL 16");
        }
        return new SqliteCheckpointStateStore(openCheckpointSqlite(sqlitePath));
      })()
    : (() => {
        const dbUrl = requireEnv(process.env, "CHECKPOINT_DATABASE_URL");
        pool = new Pool({
          connectionString: dbUrl,
          max: Number(process.env.PG_POOL_MAX ?? 10),
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
          statement_timeout: 10_000,
        });
        return new PostgresCheckpointStateStore(pool);
      })();

  const witnessUrl = requireEnv(process.env, "HANDRAIL_WITNESS_URL");
  const witnessAuthToken = requireEnv(process.env, "HANDRAIL_WITNESS_AUTH_TOKEN");
  const witnessId = process.env.HANDRAIL_WITNESS_ID?.trim() || "handrail-independent-witness-v1";
  const witnessTrustDomain =
    (process.env.HANDRAIL_WITNESS_TRUST_DOMAIN?.trim() as
      | "independent_external"
      | "account_b_co_located"
      | undefined) || "independent_external";

  const witness = new HttpCheckpointWitnessClient({
    witnessId,
    trustDomain: witnessTrustDomain,
    baseUrl: witnessUrl,
    authToken: witnessAuthToken,
  });

  let service: CheckpointService;
  let sqsQueue: AwsSqsFifoCheckpointQueue | undefined;

  if (mode === "production_aws") {
    const awsRegion = requireEnv(process.env, "AWS_REGION");
    const kmsKeyId = requireEnv(process.env, "HANDRAIL_CHECKPOINT_KMS_KEY_ID");
    const archiveBucket = requireEnv(process.env, "HANDRAIL_ARCHIVE_BUCKET");
    const archiveSseKmsKeyId = requireEnv(process.env, "HANDRAIL_ARCHIVE_SSE_KMS_KEY_ID");
    const forbiddenKeyIds = (process.env.HANDRAIL_FORBIDDEN_KEY_IDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const kmsClient = new HttpAwsKmsEd25519Client({
      region: awsRegion,
      endpoint: process.env.AWS_KMS_ENDPOINT?.trim() || undefined,
    });
    const signer = new AwsKmsEd25519CheckpointSigner({
      client: kmsClient,
      keyId: kmsKeyId,
      forbiddenKeyIds,
    });

    const s3Client = new HttpAwsS3ObjectLockClient({
      region: awsRegion,
      endpoint: process.env.AWS_S3_ENDPOINT?.trim() || undefined,
    });
    const archive = new AwsS3ObjectLockCheckpointArchive({
      client: s3Client,
      bucket: archiveBucket,
      sseKmsKeyId: archiveSseKmsKeyId,
      forbiddenSigningKeyIds: [kmsKeyId, ...forbiddenKeyIds],
    });

    const sqsQueueUrl = process.env.HANDRAIL_CHECKPOINT_SQS_QUEUE_URL?.trim();
    if (sqsQueueUrl) {
      const sqsClient = new HttpAwsSqsFifoClient({
        region: awsRegion,
        endpoint: process.env.AWS_SQS_ENDPOINT?.trim() || undefined,
      });
      sqsQueue = new AwsSqsFifoCheckpointQueue({
        client: sqsClient,
        queueUrl: sqsQueueUrl,
      });
    }

    service = new CheckpointService({
      logId,
      nodeEnv,
      stateStore,
      signer,
      archive,
      witness,
      queue: sqsQueue,
      telemetry,
    });
  } else {
    // Isolated local/CI split-compose mode (non-production only)
    const signer = new LocalEd25519CheckpointSigner({
      kid: process.env.HANDRAIL_CHECKPOINT_KEY_ID?.trim() || "compose-ckpt-ed25519-k1",
    });
    const archive = new LocalObjectLockCheckpointArchive({
      bucket: process.env.HANDRAIL_ARCHIVE_BUCKET?.trim() || "handrail-local-worm-archive",
    });
    service = new CheckpointService({
      logId,
      nodeEnv,
      stateStore,
      signer,
      archive,
      witness,
      telemetry,
    });
  }

  await service.initialize();
  await service.resumeIncompleteBatches();

  let sqsTimer: ReturnType<typeof setInterval> | null = null;
  if (sqsQueue) {
    let polling = false;
    const pollIntervalMs = Number(process.env.HANDRAIL_CHECKPOINT_POLL_MS ?? 2_000);
    sqsTimer = setInterval(() => {
      if (polling) return;
      polling = true;
      void service
        .consumeQueueOnce(10)
        .catch((err: unknown) => {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              service: "handrail-checkpoint-service",
              event: "sqs_poll_error",
              error: err instanceof Error ? err.message : String(err),
            })
          );
        })
        .finally(() => {
          polling = false;
        });
    }, pollIntervalMs);
  }

  const app = buildCheckpointServer({
    service,
    serviceAuthToken,
    requiredMtlsFingerprint,
    telemetry,
  });

  const shutdown = async () => {
    if (sqsTimer) clearInterval(sqsTimer);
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
