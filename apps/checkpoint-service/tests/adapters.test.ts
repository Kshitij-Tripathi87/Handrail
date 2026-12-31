import { generateKeyPairSync, randomUUID, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKPOINT_ARCHIVE_PROTOCOL_V1,
  CHECKPOINT_LEAF_PROTOCOL_V1,
  SIGNED_TREE_HEAD_PROTOCOL_V1,
  type CheckpointArchivePayloadV1,
} from "@handrail/contracts";
import { createCheckpointLeafCommitment, verifySignedTreeHeadSignature } from "@handrail/evidence";
import {
  AwsKmsEd25519CheckpointSigner,
  AwsS3ObjectLockCheckpointArchive,
  AwsSqsFifoCheckpointQueue,
  buildCheckpointServer,
  CheckpointService,
  DurableCheckpointWitness,
  InMemoryWitnessStateStore,
  LocalDurableCheckpointQueue,
  LocalEd25519CheckpointSigner,
  LocalObjectLockCheckpointArchive,
  openCheckpointSqlite,
  SqliteCheckpointStateStore,
  SqliteWitnessStateStore,
  type AwsKmsEd25519Client,
  type AwsS3ObjectLockClient,
  type AwsSqsFifoClient,
} from "../src/index.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const SCHEMA_SQL = readFileSync(resolve(ROOT, "db/checkpoint-service/sqlite/001_checkpoint_log.sql"), "utf8");

describe("Account B AWS adapter contracts (KMS Ed25519, S3 Object Lock, SQS FIFO) and HTTP boundary (D2.4)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces exact AWS KMS Ed25519 RAW signing contract, purpose separation, and self-verification", async () => {
    const kp = generateKeyPairSync("ed25519");
    const spkiDer = kp.publicKey.export({ type: "spki", format: "der" });
    const capturedSignCalls: Array<{
      KeyId: string;
      Message: Uint8Array;
      MessageType: string;
      SigningAlgorithm: string;
    }> = [];

    const mockKmsClient: AwsKmsEd25519Client = {
      describeKey: async ({ KeyId }) => ({
        KeyMetadata: {
          KeyId,
          Arn: `arn:aws:kms:ap-south-1:222222222222:key/${KeyId}`,
          KeySpec: "ECC_NIST_EDWARDS25519",
          KeyUsage: "SIGN_VERIFY",
          KeyState: "Enabled",
          SigningAlgorithms: ["ED25519_SHA_512", "ED25519_PH_SHA_512"],
        },
      }),
      getPublicKey: async ({ KeyId }) => ({
        KeyId,
        PublicKey: new Uint8Array(spkiDer),
        KeySpec: "ECC_NIST_EDWARDS25519",
        KeyUsage: "SIGN_VERIFY",
        SigningAlgorithms: ["ED25519_SHA_512"],
      }),
      sign: async (input) => {
        capturedSignCalls.push(input);
        const sig = cryptoSign(null, Buffer.from(input.Message), kp.privateKey);
        return {
          KeyId: input.KeyId,
          Signature: new Uint8Array(sig),
          SigningAlgorithm: "ED25519_SHA_512",
        };
      },
    };

    // Reject reusing an approval key
    expect(
      () =>
        new AwsKmsEd25519CheckpointSigner({
          client: mockKmsClient,
          keyId: "approval-key-1",
          forbiddenKeyIds: ["approval-key-1"],
        })
    ).toThrow(/forbidden/i);

    const signer = new AwsKmsEd25519CheckpointSigner({
      client: mockKmsClient,
      keyId: "evcp-kms-key-1",
      forbiddenKeyIds: ["approval-key-1"],
      now: () => new Date("2026-12-28T18:00:00.000Z"),
    });

    const desc = await signer.verifyKeyConfiguration();
    expect(desc.purpose).toBe("evidence_checkpoint");
    expect(desc.keyArn).toBe("arn:aws:kms:ap-south-1:222222222222:key/evcp-kms-key-1");

    const sth = await signer.signTreeHead({
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId: "handrail-log-ap-south-1",
      treeSize: 1,
      rootHash: "a".repeat(64),
      issuedAt: "2026-12-28T18:00:00.000Z",
    });

    // Verify exact AWS KMS call parameters: ED25519_SHA_512 + MessageType: RAW + <= 4096B
    expect(capturedSignCalls).toHaveLength(1);
    expect(capturedSignCalls[0].SigningAlgorithm).toBe("ED25519_SHA_512");
    expect(capturedSignCalls[0].MessageType).toBe("RAW");
    expect(capturedSignCalls[0].Message.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.from(capturedSignCalls[0].Message).toString("utf8")).toMatch(/^handrail\.signed-tree-head\.v1\n/);

    // Verify signature verifies offline against exported SPKI PEM
    expect(verifySignedTreeHeadSignature(sth, desc.publicKeyPem)).toEqual({ ok: true });

    // Wrong KeySpec (e.g. symmetric or RSA) MUST fail configuration verification
    const badSpecSigner = new AwsKmsEd25519CheckpointSigner({
      client: {
        ...mockKmsClient,
        describeKey: async () => ({
          KeyMetadata: { KeyId: "bad", KeySpec: "SYMMETRIC_DEFAULT", KeyUsage: "ENCRYPT_DECRYPT", KeyState: "Enabled" },
        }),
      },
      keyId: "bad",
    });
    await expect(badSpecSigner.verifyKeyConfiguration()).rejects.toThrow(/ECC_NIST_EDWARDS25519/);
  });

  it("enforces S3 Object Lock COMPLIANCE version-pinned readback and rejects downgrade/substitution/corruption", async () => {
    const fixedNow = new Date("2026-12-28T18:00:00.000Z");
    const signer = new LocalEd25519CheckpointSigner({ nowIso: fixedNow.toISOString() });
    const leaf = createCheckpointLeafCommitment({
      tenantId: "11111111-1111-4111-8111-111111111111",
      aggregateId: "22222222-2222-4222-8222-222222222222",
      sequence: 1,
      eventDigest: "b".repeat(64),
      hashVersion: "v2",
      checkpointId: randomUUID(),
    });
    const sth = await signer.signTreeHead({
      protocolVersion: SIGNED_TREE_HEAD_PROTOCOL_V1,
      logId: "handrail-log-1",
      treeSize: 1,
      rootHash: leaf.leafHash,
      issuedAt: fixedNow.toISOString(),
    });
    const payload: CheckpointArchivePayloadV1 = {
      protocolVersion: CHECKPOINT_ARCHIVE_PROTOCOL_V1,
      logId: "handrail-log-1",
      batchId: randomUUID(),
      treeSize: 1,
      previousTreeSize: 0,
      previousRootHash: null,
      signedTreeHead: sth,
      leaves: [
        {
          protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
          submissionId: leaf.opening.checkpointId,
          leafIndex: 0,
          leafHash: leaf.leafHash,
          appendedAt: fixedNow.toISOString(),
        },
      ],
      consistencyProof: null,
      archivedAt: fixedNow.toISOString(),
    };

    // Reject reusing Ed25519 signing key as SSE-KMS key
    expect(
      () =>
        new AwsS3ObjectLockCheckpointArchive({
          client: {} as AwsS3ObjectLockClient,
          bucket: "bkt",
          sseKmsKeyId: "evcp-ed25519-k1",
          forbiddenSigningKeyIds: ["evcp-ed25519-k1"],
        })
    ).toThrow(/cannot reuse/i);

    const archive = new LocalObjectLockCheckpointArchive({ now: () => fixedNow });

    // Retention < 90 days rejected
    await expect(archive.archiveAndVerify({ payload, retentionDays: 14, nowIso: fixedNow.toISOString() })).rejects.toThrow(
      /below minimum/i
    );

    // Valid archive with 90-day COMPLIANCE retention
    const record = await archive.archiveAndVerify({ payload, retentionDays: 90, nowIso: fixedNow.toISOString() });
    expect(record.objectLockMode).toBe("COMPLIANCE");
    expect(record.versionId).toBeTruthy();

    // Attacker places a delete marker & overwritten version on the mutable key:
    // version-pinned verification MUST still pass on record.versionId!
    archive.injectDeleteMarkerOrNewerVersion(record.objectKey, undefined);
    archive.injectDeleteMarkerOrNewerVersion(record.objectKey, Buffer.from("forged-latest"));
    expect(await archive.verifyExistingRecord(record)).toEqual({ ok: true });

    // Attempting to delete COMPLIANCE-protected version MUST throw AccessDenied
    expect(() => archive.attemptDeleteVersion(record.objectKey, record.versionId)).toThrow(/COMPLIANCE/i);

    // GOVERNANCE downgrade MUST be rejected by readback verification
    archive.downgradeNextToGovernance = true;
    await expect(archive.archiveAndVerify({ payload, retentionDays: 90, nowIso: fixedNow.toISOString() })).rejects.toThrow(
      /COMPLIANCE/i
    );

    // Shortened RetainUntilDate MUST be rejected
    archive.shortenNextRetentionMs = 86_400_000;
    await expect(archive.archiveAndVerify({ payload, retentionDays: 90, nowIso: fixedNow.toISOString() })).rejects.toThrow(
      /RetainUntilDate/i
    );

    // Corrupted readback bytes MUST be rejected
    archive.corruptNextReadback = true;
    await expect(archive.archiveAndVerify({ payload, retentionDays: 90, nowIso: fixedNow.toISOString() })).rejects.toThrow(
      /checksum mismatch/i
    );

    // Version substitution MUST be rejected
    archive.substituteNextVersionId = "v-wrong-version";
    await expect(archive.archiveAndVerify({ payload, retentionDays: 90, nowIso: fixedNow.toISOString() })).rejects.toThrow(
      /version substitution/i
    );
  });

  it("validates SQS FIFO queue contract, production fail-closed guard, and authenticated HTTP endpoints", async () => {
    const sent: Array<{ QueueUrl: string; MessageGroupId: string; MessageDeduplicationId: string; MessageBody: string }> = [];
    const mockSqs: AwsSqsFifoClient = {
      sendMessage: async (input) => {
        sent.push(input);
        return { MessageId: "sqs-msg-1" };
      },
      receiveMessage: async () => ({
        Messages: sent.map((s, i) => ({
          MessageId: `sqs-msg-${i + 1}`,
          ReceiptHandle: `rh-${i + 1}`,
          Body: s.MessageBody,
          Attributes: { ApproximateReceiveCount: "1" },
        })),
      }),
      deleteMessage: async () => ({}),
    };

    expect(
      () => new AwsSqsFifoCheckpointQueue({ client: mockSqs, queueUrl: "https://sqs.ap-south-1.amazonaws.com/2/standard" })
    ).toThrow(/\.fifo/);

    const sqs = new AwsSqsFifoCheckpointQueue({
      client: mockSqs,
      queueUrl: "https://sqs.ap-south-1.amazonaws.com/2/handrail-checkpoints.fifo",
    });
    const subId = randomUUID();
    const leafHash = "c".repeat(64);
    await sqs.enqueue({
      protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
      submissionId: subId,
      leafHash,
      retentionDays: 90,
      submittedAt: "2026-12-28T18:00:00.000Z",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].MessageDeduplicationId).toHaveLength(64);
    const received = await sqs.receive(5);
    expect(received).toHaveLength(1);
    expect(received[0].message.submissionId).toBe(subId);

    // Production fail-closed guard refuses test doubles
    const dir = mkdtempSync(join(tmpdir(), "handrail-cp-svc-"));
    tempDirs.push(dir);
    const db = openCheckpointSqlite(join(dir, "cp-log.sqlite"));
    db.exec(SCHEMA_SQL);
    const stateStore = new SqliteCheckpointStateStore(db);
    const signer = new LocalEd25519CheckpointSigner({ nowIso: "2026-12-28T18:00:00.000Z" });
    const archive = new LocalObjectLockCheckpointArchive();
    const witnessStore = new SqliteWitnessStateStore(join(dir, "witness.sqlite"));
    const witness = new DurableCheckpointWitness({
      witnessId: "witness-local-1",
      trustDomain: "local_test_double",
      isTestDouble: true,
      stateStore: witnessStore,
      trustedLogKeys: () => signer.getPublicKeyHistory(),
    });
    const queue = new LocalDurableCheckpointQueue();

    expect(
      () =>
        new CheckpointService({
          logId: "log-prod",
          nodeEnv: "production",
          stateStore,
          signer,
          archive,
          witness,
          queue,
        })
    ).toThrow(/Production fail-closed/);

    // Authenticated Fastify server flow
    const service = new CheckpointService({
      logId: "log-http-test",
      nodeEnv: "test",
      stateStore,
      signer,
      archive,
      witness,
      queue,
    });
    const server = buildCheckpointServer({ service, serviceAuthToken: "cross-account-secret-token-1234" });

    const unauth = await server.inject({ method: "POST", url: "/v1/checkpoints/submit", payload: { submissions: [] } });
    expect(unauth.statusCode).toBe(401);

    const submitRes = await server.inject({
      method: "POST",
      url: "/v1/checkpoints/submit",
      headers: { authorization: "Bearer cross-account-secret-token-1234" },
      payload: {
        submissions: [
          {
            protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
            submissionId: subId,
            leafHash,
            retentionDays: 90,
            submittedAt: "2026-12-28T18:00:00.000Z",
          },
        ],
      },
    });
    expect(submitRes.statusCode).toBe(200);
    const body = submitRes.json() as { results: Array<{ state: string; anchored: boolean }> };
    expect(body.results[0].state).toBe("ANCHORED");
    expect(body.results[0].anchored).toBe(true);

    // Conflicting leafHash for same submissionId returns 409
    const conflictRes = await server.inject({
      method: "POST",
      url: "/v1/checkpoints/submit",
      headers: { authorization: "Bearer cross-account-secret-token-1234" },
      payload: {
        submissions: [
          {
            protocol: CHECKPOINT_LEAF_PROTOCOL_V1,
            submissionId: subId,
            leafHash: "d".repeat(64),
            retentionDays: 90,
            submittedAt: "2026-12-28T18:01:00.000Z",
          },
        ],
      },
    });
    expect(conflictRes.statusCode).toBe(409);

    const keysRes = await server.inject({ method: "GET", url: "/v1/keys" });
    expect(keysRes.statusCode).toBe(200);
    const keysBody = keysRes.json() as { checkpointKeys: unknown[]; witnessKeys: unknown[] };
    expect(keysBody.checkpointKeys.length).toBeGreaterThanOrEqual(1);
    expect(keysBody.witnessKeys.length).toBeGreaterThanOrEqual(1);

    const healthRes = await server.inject({ method: "GET", url: "/healthz" });
    expect(healthRes.statusCode).toBe(200);
    expect((healthRes.json() as { status: string; treeSize: number }).status).toBe("ok");

    await server.close();
    witnessStore.close();
    db.close();
    // Ensure InMemoryWitnessStateStore export is valid
    expect(new InMemoryWitnessStateStore()).toBeTruthy();
  });
});
