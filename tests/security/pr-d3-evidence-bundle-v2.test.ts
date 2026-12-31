import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalizeJson,
  CHECKPOINT_SIGNATURE_ALGORITHM,
  EVIDENCE_TRUST_STORE_PROTOCOL_V1,
  type EvidenceBundleV2,
  type EvidenceTrustStoreV1,
} from "@handrail/contracts";
import {
  CheckpointService,
  DurableCheckpointWitness,
  LocalDurableCheckpointQueue,
  LocalEd25519CheckpointSigner,
  LocalObjectLockCheckpointArchive,
  openCheckpointSqlite,
  SqliteCheckpointStateStore,
  SqliteWitnessStateStore,
} from "@handrail/checkpoint-service";
import {
  computePublicKeyFingerprintSha256,
  signEvidenceTrustStore,
} from "@handrail/evidence";
import {
  verifyEvidenceBundleV2Offline,
  type OfflineEvidenceBundleV2,
  type OfflineEvidenceTrustStoreV1,
} from "@handrail/verify";
import { CheckpointOutboxPublisher } from "@handrail/workers";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");
const CP_LOG_SCHEMA = readFileSync(resolve(ROOT, "db/checkpoint-service/sqlite/001_checkpoint_log.sql"), "utf8");
const VERIFY_CLI = resolve(ROOT, "packages/verify/dist/cli.js");

function resignManifest(bundle: EvidenceBundleV2): EvidenceBundleV2 {
  const { manifest, ...unsigned } = bundle;
  const digest = createHash("sha256").update(canonicalizeJson(unsigned), "utf8").digest("hex");
  return { ...bundle, manifest: { ...manifest, digest } };
}

function runVerifyCli(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [VERIFY_CLI, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
    return {
      status: typeof e.status === "number" ? e.status : 1,
      stdout: typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? ""),
      stderr: typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? ""),
    };
  }
}

describe("PR-D3: Server-Side EvidenceBundleV2 Export, Trust Bootstrap, Offline Verifier & CLI Exit-Code Matrix", () => {
  let harness: FullPilotHarness | null = null;
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  function setupAccountB(h: FullPilotHarness, trustDomain: "independent_external" | "local_test_double" = "independent_external") {
    const dir = mkdtempSync(join(tmpdir(), "handrail-d3-acctb-"));
    const db = openCheckpointSqlite(join(dir, "cp-log.sqlite"));
    db.exec(CP_LOG_SCHEMA);
    const stateStore = new SqliteCheckpointStateStore(db);
    const signer = new LocalEd25519CheckpointSigner({ kid: "evcp-d3-k1", nowIso: h.clock.nowIso() });
    const archive = new LocalObjectLockCheckpointArchive({ now: () => h.clock.nowDate() });
    const witnessStore = new SqliteWitnessStateStore(join(dir, "witness.sqlite"));
    const witness = new DurableCheckpointWitness({
      witnessId: "witness-ext-d3",
      trustDomain,
      isTestDouble: trustDomain === "local_test_double",
      stateStore: witnessStore,
      trustedLogKeys: () => signer.getPublicKeyHistory(),
      now: () => h.clock.nowDate(),
    });
    const queue = new LocalDurableCheckpointQueue({ now: () => h.clock.nowDate() });
    const service = new CheckpointService({
      logId: "handrail-log-d3",
      nodeEnv: "test",
      stateStore,
      signer,
      archive,
      witness,
      queue,
      now: () => h.clock.nowDate(),
    });
    cleanups.push(() => {
      witnessStore.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    return { dir, stateStore, signer, archive, witness, queue, service };
  }

  async function buildTrustStore(
    acctB: ReturnType<typeof setupAccountB>,
    issuedAt: string,
    extraCpKeys: EvidenceTrustStoreV1["checkpoint_keys"] = []
  ): Promise<{ trustStore: EvidenceTrustStoreV1; rootFingerprint: string; rootPrivateKey: string }> {
    const rootKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const pubBundle = await acctB.service.getPublicKeyBundle();
    const cpKeys: EvidenceTrustStoreV1["checkpoint_keys"] = [
      ...pubBundle.checkpointKeys.map((k) => ({
        kid: k.kid,
        ...(k.keyArn ? { key_arn: k.keyArn } : {}),
        public_key_pem: k.publicKeyPem,
        purpose: "evidence_checkpoint" as const,
        algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
        status: k.status,
        not_before: k.notBefore,
        not_after: k.notAfter,
        revoked_at: k.revokedAt,
        compromised_at: k.compromisedAt,
      })),
      ...extraCpKeys,
    ];
    const wKeys: EvidenceTrustStoreV1["witness_keys"] = pubBundle.witnessKeys.map((k) => ({
      kid: k.kid,
      witness_id: k.witnessId,
      trust_domain: k.trustDomain,
      public_key_pem: k.publicKeyPem,
      algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
      status: k.status,
      not_before: null,
      not_after: null,
      revoked_at: null,
      compromised_at: null,
    }));

    const trustStore = signEvidenceTrustStore(
      {
        schema_version: 1,
        protocol_version: EVIDENCE_TRUST_STORE_PROTOCOL_V1,
        store_version: 1,
        issued_at: issuedAt,
        root_key_id: "root-offline-k1",
        root_public_key_pem: rootKp.publicKey,
        checkpoint_keys: cpKeys,
        witness_keys: wKeys,
        signature_algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
      },
      rootKp.privateKey
    );
    const rootFingerprint = computePublicKeyFingerprintSha256(rootKp.publicKey);
    return { trustStore, rootFingerprint, rootPrivateKey: rootKp.privateKey };
  }

  it("enforces export RBAC, cross-tenant non-disclosure, fail-closed corrupt-chain 409, elevated forensic export, and bounded batch status", async () => {
    harness = await createFullPilotHarness("pr-d3-api-authz");
    const h = harness;
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const createRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "d3-authz-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(createRes.statusCode).toBe(202);
    const { proposal_id } = createRes.json() as { proposal_id: string };
    await h.edge.pollOnce();

    // 1. Unauthenticated -> 401
    const unauth = await h.app.inject({ method: "GET", url: `/v1/change-proposals/${proposal_id}/evidence-bundle` });
    expect(unauth.statusCode).toBe(401);

    // 2. Reviewer -> 403 FORBIDDEN (cannot export tenant evidence)
    const reviewer = await h.loginAndCsrf("reviewer");
    const revRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/evidence-bundle`,
      headers: { cookie: reviewer.cookieHeader },
    });
    expect(revRes.statusCode).toBe(403);

    // 3. Cross-tenant proposal lookup -> non-disclosing 404
    // Promote tenant_b_reviewer to auditor in DB to isolate tenant boundary check from role check
    h.cpDb.prepare(`UPDATE users SET role = 'auditor' WHERE external_subject = 'tenant_b_reviewer'`).run();
    h.cpDb
      .prepare(
        `UPDATE user_role_bindings SET role_key = 'auditor'
         WHERE user_id IN (SELECT id FROM users WHERE external_subject = 'tenant_b_reviewer')`
      )
      .run();
    const tenantBAuditor = await h.loginAndCsrf("tenant_b_reviewer", "correct-horse-battery", h.tenantBId);
    const crossTenantRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/evidence-bundle`,
      headers: { cookie: tenantBAuditor.cookieHeader },
    });
    expect(crossTenantRes.statusCode).toBe(404);

    // 4. Auditor valid unanchored export -> 200 with private/no-store & attachment filename & ANCHOR_PENDING
    const auditor = await h.loginAndCsrf("auditor");
    const unanchoredRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/evidence-bundle`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(unanchoredRes.statusCode).toBe(200);
    expect(unanchoredRes.headers["cache-control"]).toBe("private, no-store");
    expect(String(unanchoredRes.headers["content-disposition"])).toContain(`handrail-evidence-${proposal_id}.json`);
    expect(unanchoredRes.headers["x-handrail-bundle-schema"]).toBe("2");
    const unanchoredBundle = unanchoredRes.json() as EvidenceBundleV2;
    expect(unanchoredBundle.schema_version).toBe(2);
    expect(unanchoredBundle.anchor).toBeNull();
    expect(unanchoredBundle.anchor_status).toBe("ANCHOR_PENDING");
    expect(unanchoredBundle.five_truths.target_readback.state).toBe("NOT_REQUIRED");
    expect(unanchoredBundle.five_truths.target_readback.label).toMatch(/No target writes; read-only preview only/i);
    expect(unanchoredBundle.five_truths.event_chain.state).toBe("V2_VALID");

    // Offline verify of valid unanchored bundle exits 2 (VALID_UNANCHORED)
    const unanchoredCheck = verifyEvidenceBundleV2Offline({
      bundle: unanchoredBundle as unknown as OfflineEvidenceBundleV2,
    });
    expect(unanchoredCheck.exit_code).toBe(2);
    expect(unanchoredCheck.overall_status).toBe("VALID_UNANCHORED");

    // 5. Batched /v1/evidence/status validation + cross-tenant omission
    const badBatch = await h.app.inject({
      method: "GET",
      url: "/v1/evidence/status",
      headers: { cookie: auditor.cookieHeader },
    });
    expect(badBatch.statusCode).toBe(400);

    const oversized = Array.from({ length: 51 }, (_, i) => `prop_${i}`).join(",");
    const overRes = await h.app.inject({
      method: "GET",
      url: `/v1/evidence/status?proposal_ids=${oversized}`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(overRes.statusCode).toBe(400);

    const batchRes = await h.app.inject({
      method: "GET",
      url: `/v1/evidence/status?proposal_ids=${proposal_id},${randomUUID()}`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(batchRes.statusCode).toBe(200);
    const batchBody = batchRes.json() as { statuses: Record<string, { anchor_status: string }> };
    expect(Object.keys(batchBody.statuses)).toEqual([proposal_id]);
    expect(batchBody.statuses[proposal_id].anchor_status).toBe("ANCHOR_PENDING");

    // Tenant B batch query silently omits Tenant A proposal ID
    const crossBatch = await h.app.inject({
      method: "GET",
      url: `/v1/evidence/status?proposal_ids=${proposal_id}`,
      headers: { cookie: tenantBAuditor.cookieHeader },
    });
    expect(crossBatch.statusCode).toBe(200);
    expect(Object.keys((crossBatch.json() as { statuses: Record<string, unknown> }).statuses)).toHaveLength(0);

    // 6. Simulate privileged DBA bypassing append-only trigger to corrupt stored audit event:
    // normal export fails closed (409); auditor cannot request forensic (403);
    // security_admin gets INVALID_FORENSIC_ONLY (200) which offline verifier MUST reject (exit 1)!
    h.cpDb.exec("DROP TRIGGER IF EXISTS audit_events_no_update;");
    h.cpDb
      .prepare(`UPDATE audit_events SET payload_json = '{"tampered":true}' WHERE aggregate_id = ? AND sequence = 1`)
      .run(proposal_id);

    const blockedRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/evidence-bundle`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(blockedRes.statusCode).toBe(409);
    expect(blockedRes.json().error.code).toBe("STATE_CONFLICT");

    const auditorForensic = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/evidence-bundle?forensic=true`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(auditorForensic.statusCode).toBe(403);

    const secAdmin = await h.loginAndCsrf("sec_admin");
    const forensicRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposal_id}/evidence-bundle?forensic=true`,
      headers: { cookie: secAdmin.cookieHeader },
    });
    expect(forensicRes.statusCode).toBe(200);
    expect(forensicRes.headers["x-handrail-forensic-export"]).toBe("true");
    const forensicBundle = forensicRes.json() as EvidenceBundleV2;
    expect(forensicBundle.export.integrity_mode).toBe("INVALID_FORENSIC_ONLY");
    expect(forensicBundle.event_chain.chain_valid).toBe(false);

    const forensicVerify = verifyEvidenceBundleV2Offline({
      bundle: forensicBundle as unknown as OfflineEvidenceBundleV2,
    });
    expect(forensicVerify.ok).toBe(false);
    expect(forensicVerify.exit_code).toBe(1);
    expect(forensicVerify.overall_status).toBe("INVALID_FORENSIC_ONLY");
  });

  it("produces fully anchored EvidenceBundleV2, verifies offline via CLI with public-key trust store, and rejects all cryptographic/freshness/revocation attacks", async () => {
    harness = await createFullPilotHarness("pr-d3-anchored-cli");
    const h = harness;
    const acctB = setupAccountB(h, "independent_external");
    const agentHeader = { authorization: `Bearer ${h.agentToken}` };

    const c1 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "d3-anch-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "shadow",
      },
    });
    const { proposal_id: prop1 } = c1.json() as { proposal_id: string };
    await h.edge.pollOnce();

    // Anchor prop1 through Account A outbox -> Account B CheckpointService -> Account A checkpoint_anchors
    const publisher = new CheckpointOutboxPublisher({
      store: h.store,
      queue: acctB.queue,
      receiptClient: acctB.service,
      now: () => h.clock.nowDate(),
    });
    await publisher.publishPendingOnce();
    await acctB.service.consumeQueueOnce(50);
    h.clock.advanceByMs(35_000);
    await publisher.publishPendingOnce();

    // Export server-built EvidenceBundleV2
    const auditor = await h.loginAndCsrf("auditor");
    const expRes = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${prop1}/evidence-bundle`,
      headers: { cookie: auditor.cookieHeader },
    });
    expect(expRes.statusCode).toBe(200);
    const bundle1 = expRes.json() as EvidenceBundleV2;
    expect(bundle1.anchor_status).toBe("ANCHORED");
    expect(bundle1.unanchored_tail_events).toBe(0);
    expect(bundle1.five_truths.external_checkpoint.state).toBe("ANCHORED");
    expect(bundle1.five_truths.witness_freshness.state).toBe("CONSISTENT_CURRENT");

    const { trustStore, rootFingerprint } = await buildTrustStore(acctB, h.clock.nowIso());

    // Write temp files for direct subprocess CLI testing
    const tmpDir = mkdtempSync(join(tmpdir(), "handrail-d3-cli-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const bundlePath = join(tmpDir, "bundle.json");
    const trustPath = join(tmpDir, "trust-store.json");
    writeFileSync(bundlePath, JSON.stringify(bundle1, null, 2), "utf8");
    writeFileSync(trustPath, JSON.stringify(trustStore, null, 2), "utf8");

    // 1. CLI anchored happy path -> exit 0 (JSON & human)
    const cliOk = runVerifyCli(["--bundle", bundlePath, "--trust-store", trustPath, "--root-fingerprint", rootFingerprint]);
    expect(cliOk.status).toBe(0);
    const okParsed = JSON.parse(cliOk.stdout) as { overall_status: string; freshness_status: string; anchor_verified: boolean };
    expect(okParsed.overall_status).toBe("VERIFIED_ANCHORED");
    expect(okParsed.freshness_status).toBe("UNCHECKED_OFFLINE");
    expect(okParsed.anchor_verified).toBe(true);

    const cliHuman = runVerifyCli(["--bundle", bundlePath, "--trust-store", trustPath, "--format", "human"]);
    expect(cliHuman.status).toBe(0);
    expect(cliHuman.stdout).toContain("VERIFIED_ANCHORED");

    // 2. CLI WITHOUT --trust-store MUST NOT trust embedded keys -> exit 3 (UNTRUSTED_KEY_BOOTSTRAP)
    const cliNoTrust = runVerifyCli(["--bundle", bundlePath]);
    expect(cliNoTrust.status).toBe(3);
    expect(JSON.parse(cliNoTrust.stdout).overall_status).toBe("UNTRUSTED_KEY_BOOTSTRAP");

    // 3. CLI with wrong root fingerprint -> exit 3
    const cliBadFp = runVerifyCli(["--bundle", bundlePath, "--trust-store", trustPath, "--root-fingerprint", "0".repeat(64)]);
    expect(cliBadFp.status).toBe(3);

    // 4. Freshness: exact latest tree head -> CONSISTENT_CURRENT (exit 0)
    const latestSamePath = join(tmpDir, "latest-same.json");
    writeFileSync(
      latestSamePath,
      JSON.stringify({
        signed_tree_head: bundle1.anchor!.signedTreeHead,
        witness_receipt: bundle1.anchor!.witnessReceipt,
      }),
      "utf8"
    );
    const cliCurrent = runVerifyCli([
      "--bundle",
      bundlePath,
      "--trust-store",
      trustPath,
      "--latest-tree-head",
      latestSamePath,
    ]);
    expect(cliCurrent.status).toBe(0);
    expect(JSON.parse(cliCurrent.stdout).freshness_status).toBe("CONSISTENT_CURRENT");

    // 5. Grow log with a second proposal -> prop1 bundle compared to newer head reports CONSISTENT_BUT_OLDER!
    const c2 = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { ...agentHeader, "idempotency-key": "d3-anch-2" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_102", support_tier: "priority" },
        mode: "shadow",
      },
    });
    expect(c2.statusCode).toBe(202);
    await h.edge.pollOnce();
    await publisher.publishPendingOnce();
    await acctB.service.consumeQueueOnce(50);

    const latestAnchored = await acctB.service.getLatestAnchoredTreeHead();
    const consProof = await acctB.service.getConsistencyProof(
      bundle1.anchor!.signedTreeHead.treeSize,
      latestAnchored!.signedTreeHead.treeSize
    );
    const latestNewerPath = join(tmpDir, "latest-newer.json");
    writeFileSync(
      latestNewerPath,
      JSON.stringify({
        signed_tree_head: latestAnchored!.signedTreeHead,
        witness_receipt: latestAnchored!.witnessReceipt,
        consistency_proof: consProof,
      }),
      "utf8"
    );
    const cliOlder = runVerifyCli([
      "--bundle",
      bundlePath,
      "--trust-store",
      trustPath,
      "--latest-tree-head",
      latestNewerPath,
    ]);
    expect(cliOlder.status).toBe(0);
    expect(JSON.parse(cliOlder.stdout).freshness_status).toBe("CONSISTENT_BUT_OLDER");

    // 6. Attack matrix (all exit 1 or 2 as specified):
    // 6a. Missing consistency proof for growth -> CONSISTENCY_FAILED (exit 1)
    const missingConsRes = verifyEvidenceBundleV2Offline({
      bundle: bundle1 as unknown as OfflineEvidenceBundleV2,
      trustStore: trustStore as unknown as OfflineEvidenceTrustStoreV1,
      latestTreeHead: {
        signed_tree_head: latestAnchored!.signedTreeHead,
        witness_receipt: latestAnchored!.witnessReceipt!,
        consistency_proof: null,
      },
    });
    expect(missingConsRes.exit_code).toBe(1);
    expect(missingConsRes.freshness_status).toBe("CONSISTENCY_FAILED");

    // 6b. Tampered leafOpening tenantId (even after re-signing manifest!) -> exit 1
    const badOpening = resignManifest({
      ...bundle1,
      anchor: {
        ...bundle1.anchor!,
        leafOpening: { ...bundle1.anchor!.leafOpening, tenantId: h.tenantBId },
      },
    });
    expect(
      verifyEvidenceBundleV2Offline({
        bundle: badOpening as unknown as OfflineEvidenceBundleV2,
        trustStore: trustStore as unknown as OfflineEvidenceTrustStoreV1,
      }).exit_code
    ).toBe(1);

    // 6c. Archive GOVERNANCE downgrade -> exit 1
    const badArchive = resignManifest({
      ...bundle1,
      anchor: {
        ...bundle1.anchor!,
        archiveRecord: {
          ...bundle1.anchor!.archiveRecord,
          objectLockMode: "GOVERNANCE" as unknown as "COMPLIANCE",
        },
      },
    });
    expect(
      verifyEvidenceBundleV2Offline({
        bundle: badArchive as unknown as OfflineEvidenceBundleV2,
        trustStore: trustStore as unknown as OfflineEvidenceTrustStoreV1,
      }).exit_code
    ).toBe(1);

    // 6d. Archived without witness receipt -> ARCHIVED_UNWITNESSED (exit 2, NEVER 0!)
    const noWitness = resignManifest({
      ...bundle1,
      anchor: { ...bundle1.anchor!, witnessReceipt: null },
    });
    const noWitRes = verifyEvidenceBundleV2Offline({
      bundle: noWitness as unknown as OfflineEvidenceBundleV2,
      trustStore: trustStore as unknown as OfflineEvidenceTrustStoreV1,
    });
    expect(noWitRes.exit_code).toBe(2);
    expect(noWitRes.overall_status).toBe("ARCHIVED_UNWITNESSED");

    // 6e. Unanchored tail: append a new event to prop1 after anchoring -> VALID_WITH_UNANCHORED_TAIL (exit 2)
    await h.store.appendAuditEvent({
      id: randomUUID(),
      tenant_id: h.tenantAId,
      aggregate_id: prop1,
      event_type: "proposal.post_anchor_note",
      actor_id: "auditor",
      actor_role: "auditor",
      payload: { note: "post-anchor event" },
      occurred_at: h.clock.nowIso(),
    });
    const tailBundle = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${prop1}/evidence-bundle`,
        headers: { cookie: auditor.cookieHeader },
      })
    ).json() as EvidenceBundleV2;
    expect(tailBundle.unanchored_tail_events).toBe(1);
    const tailRes = verifyEvidenceBundleV2Offline({
      bundle: tailBundle as unknown as OfflineEvidenceBundleV2,
      trustStore: trustStore as unknown as OfflineEvidenceTrustStoreV1,
    });
    expect(tailRes.exit_code).toBe(2);
    expect(tailRes.overall_status).toBe("VALID_WITH_UNANCHORED_TAIL");
    expect(tailRes.unanchored_tail_events).toBe(1);

    // 6f. Key compromise & retirement policies:
    // Ordinary retirement -> verifies cleanly (exit 0)
    const rootKp2 = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const makeStoreWithStatus = (
      status: "retired" | "revoked",
      compromisedAt: string | null
    ): OfflineEvidenceTrustStoreV1 =>
      signEvidenceTrustStore(
        {
          schema_version: 1,
          protocol_version: EVIDENCE_TRUST_STORE_PROTOCOL_V1,
          store_version: 2,
          issued_at: h.clock.nowIso(),
          root_key_id: "root-2",
          root_public_key_pem: rootKp2.publicKey,
          checkpoint_keys: trustStore.checkpoint_keys.map((k) => ({
            ...k,
            status,
            revoked_at: status === "revoked" ? h.clock.nowIso() : null,
            compromised_at: compromisedAt,
          })),
          witness_keys: trustStore.witness_keys,
          signature_algorithm: CHECKPOINT_SIGNATURE_ALGORITHM,
        },
        rootKp2.privateKey
      ) as unknown as OfflineEvidenceTrustStoreV1;

    expect(
      verifyEvidenceBundleV2Offline({
        bundle: bundle1 as unknown as OfflineEvidenceBundleV2,
        trustStore: makeStoreWithStatus("retired", null),
      }).exit_code
    ).toBe(0);

    // Emergency revocation WITHOUT compromised_at -> conservative fail closed EVEN with allowPreCompromiseHistorical
    expect(
      verifyEvidenceBundleV2Offline({
        bundle: bundle1 as unknown as OfflineEvidenceBundleV2,
        trustStore: makeStoreWithStatus("revoked", null),
        allowPreCompromiseHistorical: true,
      }).exit_code
    ).toBe(1);

    // Revoked WITH compromised_at strictly AFTER issuedAt -> fails default, passes with allowPreCompromiseHistorical
    const afterCutoff = new Date(Date.parse(bundle1.anchor!.signedTreeHead.issuedAt) + 60_000).toISOString();
    expect(
      verifyEvidenceBundleV2Offline({
        bundle: bundle1 as unknown as OfflineEvidenceBundleV2,
        trustStore: makeStoreWithStatus("revoked", afterCutoff),
      }).exit_code
    ).toBe(1);
    const preCompOk = verifyEvidenceBundleV2Offline({
      bundle: bundle1 as unknown as OfflineEvidenceBundleV2,
      trustStore: makeStoreWithStatus("revoked", afterCutoff),
      allowPreCompromiseHistorical: true,
    });
    expect(preCompOk.exit_code).toBe(0);
    expect(preCompOk.warnings.join(" ")).toMatch(/compromised/i);

    // 7. CLI usage error exits 64
    expect(runVerifyCli([]).status).toBe(64);
  });

  it("enforces zero external dependencies and zero network/database imports in @handrail/verify", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "packages/verify/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);

    const srcDir = resolve(ROOT, "packages/verify/src");
    for (const file of readdirSync(srcDir).filter((f) => f.endsWith(".ts"))) {
      const content = readFileSync(join(srcDir, file), "utf8");
      expect(content).not.toMatch(/from\s+["'](?:node:)?(?:http|https|net|tls|dns|dgram|pg|sqlite)["']/);
      expect(content).not.toMatch(/\bfetch\s*\(/);
    }
  });
});
