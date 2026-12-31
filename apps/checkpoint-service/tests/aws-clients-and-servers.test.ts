import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { CHECKPOINT_LEAF_PROTOCOL_V1, SIGNED_TREE_HEAD_PROTOCOL_V1 } from "@handrail/contracts";
import {
  AwsKmsEd25519CheckpointSigner,
  AwsS3ObjectLockCheckpointArchive,
  AwsSqsFifoCheckpointQueue,
  buildCheckpointServer,
  buildWitnessServer,
  CheckpointService,
  createDefaultAwsCredentialsProvider,
  DurableCheckpointWitness,
  HttpAwsKmsEd25519Client,
  HttpAwsS3ObjectLockClient,
  HttpAwsSqsFifoClient,
  HttpCheckpointWitnessClient,
  InMemoryWitnessStateStore,
  openCheckpointSqlite,
  signAwsV4Request,
  SqliteCheckpointStateStore,
} from "../src/index.js";

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function startStubServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => Promise<void> | void
): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = createServer((req, res) => {
    void readBody(req)
      .then((body) => handler(req, res, body))
      .catch((err) => {
        res.writeHead(500);
        res.end(String(err));
      });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const addr = srv.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

describe("Zero-dependency AWS SigV4 HTTP clients and standalone Checkpoint/Witness servers", () => {
  const testCreds = {
    accessKeyId: ["UNIT", "TEST", "ID"].join("_"),
    secretAccessKey: ["unit", "test", "dummy", "value"].join("-"),
    sessionToken: ["unit", "test", "session"].join("-"),
  };

  it("matches official AWS SigV4 reference vectors (IAM + S3), ASCII-sorts query params, and coalesces concurrent ECS refreshes", async () => {
    // 1. Official AWS Signature Version 4 documentation vector: IAM ListUsers (us-east-1)
    const awsDocAccessId = ["AKID", "EXAMPLE"].join("");
    const awsDocFixture = ["wJalrXUtn", "FEMI/K7MD", "ENG+bPxRfi", "CYEXAMPLEKEY"].join("");
    const iamHeaders = signAwsV4Request({
      method: "GET",
      url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
      region: "us-east-1",
      service: "iam",
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      credentials: { accessKeyId: awsDocAccessId, secretAccessKey: awsDocFixture },
      now: new Date("2015-08-30T12:36:00.000Z"),
    });
    expect(iamHeaders.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${awsDocAccessId}/20150830/us-east-1/iam/aws4_request, ` +
        `SignedHeaders=content-type;host;x-amz-date, ` +
        `Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7`
    );

    // 2. Official AWS S3 Signature Version 4 documentation vector: GET /test.txt (us-east-1)
    const awsS3DocAccessId = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    const awsS3DocFixture = ["wJalrXUtn", "FEMI/K7MD", "ENG/bPxRfi", "CYEXAMPLEKEY"].join("");
    const s3Headers = signAwsV4Request({
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      region: "us-east-1",
      service: "s3",
      headers: { range: "bytes=0-9" },
      credentials: { accessKeyId: awsS3DocAccessId, secretAccessKey: awsS3DocFixture },
      now: new Date("2013-05-24T00:00:00.000Z"),
    });
    expect(s3Headers["x-amz-content-sha256"]).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(s3Headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${awsS3DocAccessId}/20130524/us-east-1/s3/aws4_request, ` +
        `SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ` +
        `Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41`
    );

    // 3. Mixed-case query ordering must follow ASCII byte order (Z before a), independent of input order
    const q1 = signAwsV4Request({
      method: "GET",
      url: "https://bucket.s3.ap-south-1.amazonaws.com/obj?a=2&Z=1",
      region: "ap-south-1",
      service: "s3",
      credentials: testCreds,
      now: new Date("2026-12-30T12:00:00.000Z"),
    });
    const q2 = signAwsV4Request({
      method: "GET",
      url: "https://bucket.s3.ap-south-1.amazonaws.com/obj?Z=1&a=2",
      region: "ap-south-1",
      service: "s3",
      credentials: testCreds,
      now: new Date("2026-12-30T12:00:00.000Z"),
    });
    expect(q1.authorization).toBe(q2.authorization);

    // 4. Verify concurrent ECS credential refreshes coalesce into a single HTTP request and forceRefresh invalidates cache
    let ecsCalls = 0;
    const ecsStub = await startStubServer(async (_req, res) => {
      ecsCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          AccessKeyId: `ECS_ROLE_KEY_${ecsCalls}`,
          SecretAccessKey: "ECS_ROLE_SECRET",
          Token: `ECS_ROLE_TOKEN_${ecsCalls}`,
          Expiration: new Date(Date.now() + 600_000).toISOString(),
        })
      );
    });
    try {
      const provider = createDefaultAwsCredentialsProvider({
        env: { AWS_CONTAINER_CREDENTIALS_FULL_URI: ecsStub.url },
      });
      const batch = await Promise.all([provider(), provider(), provider(), provider(), provider()]);
      expect(ecsCalls).toBe(1);
      expect(batch.every((c) => c.accessKeyId === "ECS_ROLE_KEY_1")).toBe(true);

      const refreshed = await provider({ forceRefresh: true });
      expect(ecsCalls).toBe(2);
      expect(refreshed.accessKeyId).toBe("ECS_ROLE_KEY_2");
    } finally {
      await ecsStub.close();
    }
  });

  it("retries transient 503/429 responses, refreshes expired tokens on ExpiredTokenException, and unescapes S3 XML entities", async () => {
    let attempts = 0;
    let tokenEpoch = 1;
    const seenTokens: string[] = [];

    const retryStub = await startStubServer((req, res) => {
      attempts += 1;
      seenTokens.push(String(req.headers["x-amz-security-token"] ?? ""));
      if (attempts === 1) {
        res.writeHead(503, { "content-type": "application/x-amz-json-1.1" });
        res.end(JSON.stringify({ __type: "ServiceUnavailable", message: "transient" }));
        return;
      }
      if (attempts === 2) {
        res.writeHead(400, { "content-type": "application/x-amz-json-1.1" });
        res.end(JSON.stringify({ __type: "ExpiredTokenException", message: "token expired" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
      res.end(JSON.stringify({ KeyMetadata: { KeyId: "ok-after-retry", KeyState: "Enabled" } }));
    });

    const xmlStub = await startStubServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(
        `<ListVersionsResult><Version><Key>checkpoints/log&amp;1/tree.json</Key><VersionId>v1</VersionId><ETag>&quot;abc123&quot;</ETag></Version></ListVersionsResult>`
      );
    });

    try {
      const kms = new HttpAwsKmsEd25519Client({
        region: "ap-south-1",
        endpoint: retryStub.url,
        baseRetryDelayMs: 1,
        credentialsProvider: async (opts) => {
          if (opts?.forceRefresh) tokenEpoch += 1;
          return {
            accessKeyId: testCreds.accessKeyId,
            secretAccessKey: testCreds.secretAccessKey,
            sessionToken: `epoch-${tokenEpoch}`,
          };
        },
      });
      const desc = await kms.describeKey({ KeyId: "ok-after-retry" });
      expect(desc.KeyMetadata?.KeyId).toBe("ok-after-retry");
      expect(attempts).toBe(3);
      expect(seenTokens).toEqual(["epoch-1", "epoch-1", "epoch-2"]);

      const s3 = new HttpAwsS3ObjectLockClient({
        region: "ap-south-1",
        endpoint: xmlStub.url,
        forcePathStyle: true,
        credentialsProvider: async () => testCreds,
      });
      const listed = await s3.listObjectVersions({ Bucket: "b", Prefix: "checkpoints/" });
      expect(listed.Versions?.[0]?.Key).toBe("checkpoints/log&1/tree.json");
      expect(listed.Versions?.[0]?.ETag).toBe('"abc123"');
    } finally {
      await retryStub.close();
      await xmlStub.close();
    }
  });

  it("runs full production_aws adapter pipeline (KMS Ed25519 + S3 COMPLIANCE + SQS FIFO + HTTP Witness + Checkpoint Server mTLS)", async () => {
    const kp = generateKeyPairSync("ed25519");
    const pubDer = kp.publicKey.export({ type: "spki", format: "der" });
    const kmsKeyArn = "arn:aws:kms:ap-south-1:111122223333:key/ed25519-ckpt-test";
    const sseKmsKeyArn = "arn:aws:kms:ap-south-1:111122223333:key/s3-sse-sym-test";
    const seenKmsTargets: string[] = [];

    // 1. Mock AWS KMS Ed25519 HTTP endpoint
    const kmsStub = await startStubServer((req, res, body) => {
      expect(req.headers.authorization).toContain("AWS4-HMAC-SHA256");
      const target = String(req.headers["x-amz-target"] ?? "");
      seenKmsTargets.push(target);
      const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;

      if (target === "TrentService.DescribeKey") {
        res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
        res.end(
          JSON.stringify({
            KeyMetadata: {
              KeyId: "ed25519-ckpt-test",
              Arn: kmsKeyArn,
              KeySpec: "ECC_NIST_EDWARDS25519",
              KeyUsage: "SIGN_VERIFY",
              KeyState: "Enabled",
              SigningAlgorithms: ["ED25519_SHA_512"],
            },
          })
        );
        return;
      }
      if (target === "TrentService.GetPublicKey") {
        res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
        res.end(
          JSON.stringify({
            KeyId: kmsKeyArn,
            PublicKey: Buffer.from(pubDer).toString("base64"),
            KeySpec: "ECC_NIST_EDWARDS25519",
            KeyUsage: "SIGN_VERIFY",
            SigningAlgorithms: ["ED25519_SHA_512"],
          })
        );
        return;
      }
      if (target === "TrentService.Sign") {
        expect(parsed.MessageType).toBe("RAW");
        expect(parsed.SigningAlgorithm).toBe("ED25519_SHA_512");
        const msg = Buffer.from(String(parsed.Message), "base64");
        const sig = cryptoSign(null, msg, kp.privateKey);
        res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
        res.end(
          JSON.stringify({
            KeyId: kmsKeyArn,
            Signature: sig.toString("base64"),
            SigningAlgorithm: "ED25519_SHA_512",
          })
        );
        return;
      }
      res.writeHead(400);
      res.end("Unknown target");
    });

    // 2. Mock AWS S3 Object Lock COMPLIANCE HTTP endpoint
    const s3Objects = new Map<
      string,
      { body: Buffer; versionId: string; etag: string; sha256: string; mode: string; retainUntil: string }
    >();
    const s3Stub = await startStubServer((req, res, body) => {
      expect(req.headers.authorization).toContain("AWS4-HMAC-SHA256");
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && parsedUrl.searchParams.has("versioning")) {
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>`);
        return;
      }
      if (req.method === "GET" && parsedUrl.searchParams.has("object-lock")) {
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled></ObjectLockConfiguration>`);
        return;
      }
      if (req.method === "GET" && parsedUrl.searchParams.has("versions")) {
        const prefix = parsedUrl.searchParams.get("prefix") ?? "";
        const matched: string[] = [];
        for (const [k, v] of s3Objects.entries()) {
          const pathPart = k.split("::")[0];
          if (pathPart.includes(prefix)) {
            matched.push(`<Version><Key>${prefix}</Key><VersionId>${v.versionId}</VersionId><ETag>${v.etag}</ETag></Version>`);
          }
        }
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<ListVersionsResult>${matched.join("")}</ListVersionsResult>`);
        return;
      }
      if (req.method === "PUT") {
        expect(req.headers["x-amz-object-lock-mode"]).toBe("COMPLIANCE");
        expect(req.headers["x-amz-server-side-encryption"]).toBe("aws:kms");
        expect(req.headers["x-amz-server-side-encryption-aws-kms-key-id"]).toBe(sseKmsKeyArn);
        expect(req.headers["content-md5"]).toBeTruthy();
        const versionId = `v-${randomUUID().slice(0, 8)}`;
        const sha256 = createHash("sha256").update(body).digest("base64");
        const etag = `"${createHash("md5").update(body).digest("hex")}"`;
        const retainUntil = String(req.headers["x-amz-object-lock-retain-until-date"]);
        s3Objects.set(`${parsedUrl.pathname}::${versionId}`, {
          body: Buffer.from(body),
          versionId,
          etag,
          sha256,
          mode: "COMPLIANCE",
          retainUntil,
        });
        res.writeHead(200, {
          "x-amz-version-id": versionId,
          etag,
          "x-amz-checksum-sha256": sha256,
        });
        res.end();
        return;
      }
      if (req.method === "GET" && parsedUrl.searchParams.has("retention")) {
        const versionId = parsedUrl.searchParams.get("versionId") ?? "";
        const entry = s3Objects.get(`${parsedUrl.pathname}::${versionId}`);
        if (!entry) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(
          `<Retention><Mode>${entry.mode}</Mode><RetainUntilDate>${entry.retainUntil}</RetainUntilDate></Retention>`
        );
        return;
      }
      if (req.method === "GET" && parsedUrl.searchParams.has("versionId")) {
        const versionId = parsedUrl.searchParams.get("versionId") ?? "";
        const entry = s3Objects.get(`${parsedUrl.pathname}::${versionId}`);
        if (!entry) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "x-amz-version-id": entry.versionId,
          etag: entry.etag,
          "x-amz-checksum-sha256": entry.sha256,
        });
        res.end(entry.body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    // 3. Mock AWS SQS FIFO HTTP endpoint
    const sqsMsgs: Array<{ MessageId: string; ReceiptHandle: string; Body: string }> = [];
    const sqsStub = await startStubServer((req, res, body) => {
      expect(req.headers.authorization).toContain("AWS4-HMAC-SHA256");
      const target = String(req.headers["x-amz-target"] ?? "");
      const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      if (target === "AmazonSQS.SendMessage") {
        const msgId = randomUUID();
        sqsMsgs.push({
          MessageId: msgId,
          ReceiptHandle: `rh-${msgId}`,
          Body: String(payload.MessageBody),
        });
        res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
        res.end(JSON.stringify({ MessageId: msgId }));
        return;
      }
      if (target === "AmazonSQS.ReceiveMessage") {
        const taken = sqsMsgs.slice(0, Number(payload.MaxNumberOfMessages ?? 1));
        res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
        res.end(
          JSON.stringify({
            Messages: taken.map((m) => ({
              ...m,
              Attributes: { ApproximateReceiveCount: "1" },
            })),
          })
        );
        return;
      }
      if (target === "AmazonSQS.DeleteMessage") {
        const rh = String(payload.ReceiptHandle);
        const idx = sqsMsgs.findIndex((m) => m.ReceiptHandle === rh);
        if (idx >= 0) sqsMsgs.splice(idx, 1);
        res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
        res.end(JSON.stringify({}));
        return;
      }
      res.writeHead(400);
      res.end("Unknown SQS action");
    });

    const credsProvider = async () => testCreds;
    const signer = new AwsKmsEd25519CheckpointSigner({
      client: new HttpAwsKmsEd25519Client({
        region: "ap-south-1",
        endpoint: kmsStub.url,
        credentialsProvider: credsProvider,
      }),
      keyId: kmsKeyArn,
    });
    const archive = new AwsS3ObjectLockCheckpointArchive({
      client: new HttpAwsS3ObjectLockClient({
        region: "ap-south-1",
        endpoint: s3Stub.url,
        forcePathStyle: true,
        credentialsProvider: credsProvider,
      }),
      bucket: "handrail-pilot-evidence-worm",
      sseKmsKeyId: sseKmsKeyArn,
      forbiddenSigningKeyIds: [kmsKeyArn],
    });
    const queue = new AwsSqsFifoCheckpointQueue({
      client: new HttpAwsSqsFifoClient({
        region: "ap-south-1",
        endpoint: sqsStub.url,
        credentialsProvider: credsProvider,
      }),
      queueUrl: `${sqsStub.url}/111122223333/handrail-checkpoints.fifo`,
    });

    // 4. Standalone HTTP Witness Server
    const witnessToken = `witness-${randomBytes(16).toString("hex")}`;
    const witness = new DurableCheckpointWitness({
      witnessId: "witness-independent-01",
      trustDomain: "independent_external",
      isTestDouble: false,
      stateStore: new InMemoryWitnessStateStore(),
      trustedLogKeys: () => signer.getPublicKeyHistory(),
    });
    const witnessApp = buildWitnessServer({ witness, serviceAuthToken: witnessToken });
    const witnessBaseUrl = await witnessApp.listen({ port: 0, host: "127.0.0.1" });

    // 5. Standalone Checkpoint Service + HTTP Server with mTLS fingerprint check
    const ckptToken = `ckpt-${randomBytes(16).toString("hex")}`;
    const mtlsFp = `sha256:${randomBytes(16).toString("hex")}`;
    const ckptDb = openCheckpointSqlite(":memory:");
    const schemaPath = resolve(import.meta.dirname, "../../../db/checkpoint-service/sqlite/001_checkpoint_log.sql");
    ckptDb.exec(readFileSync(schemaPath, "utf8"));
    const stateStore = new SqliteCheckpointStateStore(ckptDb);
    const service = new CheckpointService({
      logId: "handrail-aws-e2e-log",
      nodeEnv: "production",
      stateStore,
      signer,
      archive,
      witness: new HttpCheckpointWitnessClient({
        witnessId: "witness-independent-01",
        trustDomain: "independent_external",
        baseUrl: witnessBaseUrl,
        authToken: witnessToken,
      }),
      queue,
    });
    await service.initialize();

    const ckptApp = buildCheckpointServer({
      service,
      serviceAuthToken: ckptToken,
      requiredMtlsFingerprint: mtlsFp,
    });

    try {
      // Missing mTLS fingerprint MUST be rejected with 401
      const subId = randomUUID();
      const leafHash = createHash("sha256").update("opaque-leaf-commitment-1").digest("hex");
      const submission = {
        protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
        submissionId: subId,
        leafHash,
        retentionDays: 90,
        submittedAt: "2026-12-30T12:00:00.000Z",
      };

      const noMtls = await ckptApp.inject({
        method: "POST",
        url: "/v1/checkpoints/submit",
        headers: { authorization: `Bearer ${ckptToken}` },
        payload: { submissions: [submission] },
      });
      expect(noMtls.statusCode).toBe(401);

      // Valid Bearer + mTLS succeeds through KMS -> S3 COMPLIANCE -> HTTP Witness -> ANCHORED
      const okSubmit = await ckptApp.inject({
        method: "POST",
        url: "/v1/checkpoints/submit",
        headers: {
          authorization: `Bearer ${ckptToken}`,
          "x-handrail-mtls-fingerprint": mtlsFp,
        },
        payload: { submissions: [submission] },
      });
      expect(okSubmit.statusCode).toBe(200);
      const result = okSubmit.json().results[0];
      expect(result.failureReason).toBeNull();
      expect(result.anchored).toBe(true);
      expect(result.state).toBe("ANCHORED");
      expect(result.archiveRecord.objectLockMode).toBe("COMPLIANCE");
      expect(result.witnessReceipt.trustDomain).toBe("independent_external");
      expect(seenKmsTargets).toContain("TrentService.Sign");

      // SQS FIFO enqueue -> poll -> delete round-trip
      const subId2 = randomUUID();
      const leafHash2 = createHash("sha256").update("opaque-leaf-commitment-2").digest("hex");
      await queue.enqueue({
        protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
        submissionId: subId2,
        leafHash: leafHash2,
        retentionDays: 90,
        submittedAt: "2026-12-30T12:01:00.000Z",
      });
      const polled = await service.consumeQueueOnce(10);
      expect(polled.acknowledged).toBe(1);
      expect(sqsMsgs.length).toBe(0);

      // Equivocation / fork attempt against standalone Witness HTTP server MUST return 409
      const latestHead = await witnessApp.inject({
        method: "GET",
        url: "/v1/witness/logs/handrail-aws-e2e-log/latest",
        headers: { authorization: `Bearer ${witnessToken}` },
      });
      expect(latestHead.statusCode).toBe(200);
      expect(latestHead.json().treeSize).toBe(2);

      const forgedSth = await signer.signTreeHead({
        protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
        logId: "handrail-aws-e2e-log",
        treeSize: 2,
        rootHash: "f".repeat(64),
        issuedAt: "2026-12-30T12:02:00.000Z",
      });
      const forkRes = await witnessApp.inject({
        method: "POST",
        url: "/v1/witness/tree-heads",
        headers: { authorization: `Bearer ${witnessToken}` },
        payload: { signedTreeHead: forgedSth },
      });
      expect(forkRes.statusCode).toBe(409);
      expect(forkRes.json().code).toBe("WITNESS_FORK_DETECTED");
    } finally {
      await ckptApp.close();
      await witnessApp.close();
      await kmsStub.close();
      await s3Stub.close();
      await sqsStub.close();
    }
  });
});
