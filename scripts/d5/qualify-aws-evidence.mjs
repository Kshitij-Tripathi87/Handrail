#!/usr/bin/env node
/**
 * Handrail Gate D5 — Live Two-Account AWS Evidence Qualification Script (ADR-015, PR-G P3.2).
 *
 * Executes live cryptographic & immutability proofs against real deployed AWS Account B
 * resources without mutating any customer target database:
 *   1. KMS Ed25519 (`ECC_NIST_EDWARDS25519`, `RAW`, `ED25519_SHA_512`) signing + offline verify.
 *   2. S3 Object Lock `COMPLIANCE` version-pinned write + readback checksum/retention verification.
 *   3. S3 Object Lock `DeleteObjectVersion` negative proof (MUST fail with AccessDenied / 403).
 *   4. S3 key-overwrite / version-substitution proof (pinned `VersionId` stays intact).
 *   5. Account B Witness HTTP submission + equivocation fork rejection (`409 WITNESS_FORK_DETECTED`).
 *   6. CloudTrail S3 Object data-event configuration verification.
 *
 * Usage:
 *   node scripts/d5/qualify-aws-evidence.mjs --help
 *   node scripts/d5/qualify-aws-evidence.mjs --dry-run
 *   AWS_REGION=ap-south-1 HANDRAIL_CHECKPOINT_KMS_KEY_ID=... HANDRAIL_ARCHIVE_BUCKET=... \
 *     HANDRAIL_ARCHIVE_SSE_KMS_KEY_ID=... HANDRAIL_WITNESS_URL=... HANDRAIL_WITNESS_AUTH_TOKEN=... \
 *     node scripts/d5/qualify-aws-evidence.mjs --output=reports/d5-aws-qualification.json
 */
import { createPublicKey, createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { control, createProbe, denied, pollEvents, substitution, trailReader } from "./proofs.mjs";

const REQUIRED_ENV = [
  "HANDRAIL_D5_CONTROL_BUCKET",
  "HANDRAIL_D5_TRAIL_ARN",
  "HANDRAIL_D5_PRINCIPAL_ARN",
  "HANDRAIL_D5_ACCOUNT_A",
  "AWS_REGION",
  "HANDRAIL_CHECKPOINT_KMS_KEY_ID",
  "HANDRAIL_ARCHIVE_BUCKET",
  "HANDRAIL_ARCHIVE_SSE_KMS_KEY_ID",
  "HANDRAIL_WITNESS_ID",
  "WITNESS_KMS_KEY_ID",
  "HANDRAIL_WITNESS_URL",
  "HANDRAIL_WITNESS_AUTH_TOKEN",
];

function parseArgs(argv) {
  let dryRun = false;
  let outputPath = "";
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/d5/qualify-aws-evidence.mjs [--dry-run] [--output=reports/d5-aws-qualification.json]"
      );
      process.exit(0);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--output=")) {
      outputPath = arg.slice("--output=".length).trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { dryRun, outputPath };
}

async function run() {
  const { dryRun, outputPath } = parseArgs(process.argv.slice(2));
  const missing = REQUIRED_ENV.filter((k) => !process.env[k]?.trim());

  const report = {
    gate: "D5_LIVE_AWS_EVIDENCE_QUALIFICATION",
    executed_at: new Date().toISOString(),
    mode: dryRun ? "dry_run" : "live_aws",
    verdict: "NOT_QUALIFIED",
    checks: [],
  };

  if (dryRun) {
    report.checks = [
      { id: "D5-1", name: "KMS Ed25519 RAW sign + offline verify", status: "DRY_RUN_READY" },
      { id: "D5-2", name: "S3 Object Lock COMPLIANCE write + pinned VersionId readback", status: "DRY_RUN_READY" },
      { id: "D5-3", name: "S3 Object Lock COMPLIANCE DeleteObjectVersion denied (403)", status: "DRY_RUN_READY" },
      { id: "D5-4", name: "Account B Witness HTTP receipt + 409 fork rejection", status: "DRY_RUN_READY" },
      { id: "D5-3-CONTROL", name: "S3 DELETE 403 attribution with permitted unlocked synthetic control", status: "DRY_RUN_READY" },
      { id: "D5-5", name: "S3 key overwrite/version substitution negative proof", status: "DRY_RUN_READY" },
      { id: "D5-6", name: "CloudTrail actual S3 object data-event verification", status: "DRY_RUN_READY" },
      { id: "D5-ENV", name: "Missing required env var audit", status: missing.length === 0 ? "PASS" : "PENDING_ENV", missing },
    ];
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (missing.length > 0) {
    throw new Error(`Cannot execute live D5 qualification; missing required env vars: ${missing.join(", ")}`);
  }

  const repoRoot = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");
  const ckptModUrl = pathToFileURL(resolve(repoRoot, "apps/checkpoint-service/dist/index.js")).href;
  const contractsModUrl = pathToFileURL(resolve(repoRoot, "packages/contracts/dist/index.js")).href;
  const evidenceModUrl = pathToFileURL(resolve(repoRoot, "packages/evidence/dist/index.js")).href;

  const ckpt = await import(ckptModUrl);
  const contracts = await import(contractsModUrl);
  const evidence = await import(evidenceModUrl);

  const region = process.env.AWS_REGION.trim();
  const kmsKeyId = process.env.HANDRAIL_CHECKPOINT_KMS_KEY_ID.trim();
  const bucket = process.env.HANDRAIL_ARCHIVE_BUCKET.trim();
  const sseKmsKeyId = process.env.HANDRAIL_ARCHIVE_SSE_KMS_KEY_ID.trim();
  const witnessKey = process.env.WITNESS_KMS_KEY_ID.trim();
  const witnessId = process.env.HANDRAIL_WITNESS_ID.trim();
  const witnessUrl = process.env.HANDRAIL_WITNESS_URL.trim();
  const witnessToken = process.env.HANDRAIL_WITNESS_AUTH_TOKEN.trim();
  const logId = `d5-qual-${randomUUID()}`;
  const trail = process.env.HANDRAIL_D5_TRAIL_ARN.trim();
  const account = trail.split(":")[4];
  const accountA = process.env.HANDRAIL_D5_ACCOUNT_A.trim();
  const principal = process.env.HANDRAIL_D5_PRINCIPAL_ARN.trim();
  const controlBucket = process.env.HANDRAIL_D5_CONTROL_BUCKET.trim();
  if (!/^\d{12}$/.test(accountA) || !/^\d{12}$/.test(account) || account === accountA ||
      !trail.startsWith(`arn:aws:cloudtrail:${region}:${account}:trail/`) ||
      new Set([kmsKeyId, sseKmsKeyId, witnessKey]).size !== 3 ||
      ![kmsKeyId, sseKmsKeyId, witnessKey].every(id => id.startsWith(`arn:aws:kms:${region}:${account}:key/`)) ||
      controlBucket === bucket || !witnessUrl.startsWith("https://")) throw new Error("Invalid D5 staging configuration");
  const ctx = { region, account, principal, bucket, trail, start: Date.now() };
  const credentials = await ckpt.createDefaultAwsCredentialsProvider()();
  const credsProvider = async () => credentials;
  const probe = createProbe({ region, credentials, sign: ckpt.signAwsV4Request, account, kms: sseKmsKeyId });
  const read = trailReader(ctx, credentials);
  const pair = await control(probe, controlBucket);
  report.checks.push({ id: "D5-3-CONTROL", status: "PASS", ...pair });
  const kmsClient = new ckpt.HttpAwsKmsEd25519Client({ region, credentialsProvider: credsProvider });
  const signer = new ckpt.AwsKmsEd25519CheckpointSigner({ client: kmsClient, keyId: kmsKeyId });

  const s3Client = new ckpt.HttpAwsS3ObjectLockClient({ region, credentialsProvider: credsProvider });
  const archive = new ckpt.AwsS3ObjectLockCheckpointArchive({
    client: s3Client,
    bucket,
    sseKmsKeyId,
    forbiddenSigningKeyIds: [kmsKeyId],
  });

  // 1. KMS Ed25519 verification & sign
  const keyDesc = await signer.verifyKeyConfiguration();
  const leafHash = createHash("sha256").update(`d5-qualification-${randomUUID()}`).digest("hex");
  const sth = await signer.signTreeHead({
    protocolVersion: contracts.SIGNED_TREE_HEAD_PROTOCOL_V1,
    logId,
    treeSize: 1,
    rootHash: leafHash,
    issuedAt: new Date().toISOString(),
  });
  const sigCheck = evidence.verifySignedTreeHeadSignature(sth, keyDesc.publicKeyPem);
  if (!sigCheck.ok) {
    throw new Error(`D5-1 FAILED: Offline Ed25519 verification failed: ${sigCheck.reason}`);
  }
  report.checks.push({ id: "D5-1", name: "KMS Ed25519 RAW sign + offline verify", status: "PASS", kid: keyDesc.kid });

  // 2. S3 Object Lock COMPLIANCE write & pinned VersionId readback
  await archive.verifyBucketConfiguration();
  const archivePayload = {
    protocolVersion: contracts.CHECKPOINT_ARCHIVE_PROTOCOL_V1,
    logId,
    batchId: randomUUID(),
    treeSize: 1,
    previousTreeSize: 0,
    previousRootHash: null,
    signedTreeHead: sth,
    leaves: [
      {
        protocol: contracts.CHECKPOINT_LEAF_PROTOCOL_V1,
        submissionId: randomUUID(),
        leafIndex: 0,
        leafHash,
        appendedAt: sth.issuedAt,
      },
    ],
    consistencyProof: null,
    archivedAt: sth.issuedAt,
  };
  const archiveRec = await archive.archiveAndVerify({
    payload: archivePayload,
    retentionDays: 90,
    nowIso: sth.issuedAt,
  });
  report.checks.push({
    id: "D5-2",
    name: "S3 Object Lock COMPLIANCE write + pinned VersionId readback",
    status: "PASS",
    bucket: archiveRec.bucket,
    objectKey: archiveRec.objectKey,
    versionId: archiveRec.versionId,
    retainUntilDate: archiveRec.retainUntilDate,
  });

  // 3. Negative proof: attempt DeleteObjectVersion against the locked version -> MUST be denied (403)
  ctx.key = archiveRec.objectKey;
  const deletion = await probe(bucket, ctx.key, "DELETE", archiveRec.versionId);
  denied(deletion);
  report.checks.push({ id: "D5-3", status: "PASS", httpStatus: deletion.status,
    name: "Archive version deletion denied (bucket policy also denies deletion)" });

  // 4. Account B Witness submission + equivocation fork rejection (409)
  const witnessClient = new ckpt.HttpCheckpointWitnessClient({
    witnessId,
    trustDomain: "account_b_co_located",
    baseUrl: witnessUrl,
    authToken: witnessToken,
  });
  const receipt = await witnessClient.submitTreeHead({ signedTreeHead: sth, consistencyProof: null });
  const pub = await kmsClient.getPublicKey({ KeyId: witnessKey });
  if (pub.KeyId !== witnessKey || !pub.PublicKey || receipt.keyId !== witnessKey ||
      receipt.witnessId !== witnessId || receipt.trustDomain !== "account_b_co_located" ||
      receipt.logId !== logId || receipt.rootHash !== sth.rootHash || receipt.treeSize !== sth.treeSize) {
    throw new Error("Unexpected Account B witness receipt");
  }
  const pem = createPublicKey({ key: Buffer.from(pub.PublicKey), format: "der", type: "spki" })
    .export({ format: "pem", type: "spki" }).toString();
  if (!evidence.verifyWitnessReceiptSignature(receipt, pem).ok) throw new Error("Invalid witness signature");
  const forkSth = await signer.signTreeHead({
    protocolVersion: contracts.SIGNED_TREE_HEAD_PROTOCOL_V1,
    logId,
    treeSize: 1,
    rootHash: "e".repeat(64),
    issuedAt: new Date().toISOString(),
  });
  let forkRejected = false;
  try {
    await witnessClient.submitTreeHead({ signedTreeHead: forkSth, consistencyProof: null });
  } catch (err) {
    if (err instanceof ckpt.WitnessRejectionError && err.code === "WITNESS_FORK_DETECTED") {
      forkRejected = true;
    } else {
      throw err;
    }
  }
  if (!forkRejected) {
    throw new Error("D5-4 FAILED: Witness failed to reject conflicting root at same treeSize");
  }
  report.checks.push({
    id: "D5-4",
    name: "Account B Witness HTTP receipt + 409 fork rejection",
    status: "PASS",
    witnessId: receipt.witnessId,
    trustDomain: receipt.trustDomain,
  });

  const { other, pinned } = await substitution(probe, archiveRec, archive);
  report.checks.push({ id: "D5-5", status: "PASS", replacementVersion: other.id });
  const events = await pollEvents(ctx, [
    { name: "PutObject", requestId: other.requestId, version: other.id },
    { name: "GetObject", requestId: pinned.requestId, version: archiveRec.versionId },
    { name: "DeleteObject", requestId: deletion.requestId, version: archiveRec.versionId, error: "AccessDenied" },
  ], read, probe);
  report.checks.push({ id: "D5-6", status: "PASS", events });
  report.live_probes = "PASS";
  // Independent witness ownership and Account A separation still need operator evidence.
  report.verdict = "NOT_QUALIFIED";
  const outputJson = `${JSON.stringify(report, null, 2)}\n`;
  if (outputPath) {
    mkdirSync(dirname(resolve(outputPath)), { recursive: true });
    writeFileSync(resolve(outputPath), outputJson, "utf8");
  }
  console.log(outputJson);
  // Non-zero is intentional: a partial D5 report is not release authorization.
  process.exitCode = 2;
}

run().catch((err) => {
  console.error("D5 NOT_QUALIFIED", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
