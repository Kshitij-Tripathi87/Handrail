import { afterEach, describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonicalizeJson, type SignedApprovalArtifact } from "@handrail/contracts";
import { signEnvelope } from "@handrail/action-contracts";
import {
  EncryptedNotificationQueue,
  renderInvitationEmail,
  type NotificationProvider,
} from "@handrail/notifications";
import { openControlPlaneSqlite, SqliteControlPlaneStore } from "@handrail/proposal-domain";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

const ROOT = resolve(import.meta.dirname, "../..");

async function proposePreviewAndApprove(
  h: FullPilotHarness,
  idempotencyKey: string,
  customerId = "cus_101"
): Promise<{ proposalId: string; previewDigest: string; policyVersion: number }> {
  const proposeRes = await h.app.inject({
    method: "POST",
    url: "/v1/change-proposals",
    headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": idempotencyKey },
    payload: {
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: customerId, support_tier: "priority" },
      mode: "live",
    },
  });
  expect(proposeRes.statusCode).toBe(202);
  const { proposal_id: proposalId } = proposeRes.json() as { proposal_id: string };

  const previewPoll = await h.edge.pollOnce();
  expect(previewPoll).toBe(true);

  const detailRes = await h.app.inject({
    method: "GET",
    url: `/v1/change-proposals/${proposalId}`,
    headers: { authorization: `Bearer ${h.agentToken}` },
  });
  expect(detailRes.statusCode).toBe(200);
  const detail = detailRes.json() as {
    proposal: { status: string; preview_digest: string; policy_version: number };
  };
  expect(detail.proposal.status).toBe("PENDING_REVIEW");

  const reviewer = await h.loginAndCsrf("reviewer");
  const approveRes = await h.app.inject({
    method: "POST",
    url: `/v1/change-proposals/${proposalId}/approve`,
    headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
    payload: {
      preview_digest: detail.proposal.preview_digest,
      policy_version: detail.proposal.policy_version,
      reason: "Approved in PR-A hardening suite",
    },
  });
  expect(approveRes.statusCode).toBe(200);

  return {
    proposalId,
    previewDigest: detail.proposal.preview_digest,
    policyVersion: detail.proposal.policy_version,
  };
}

function getApplyOutboxCount(h: FullPilotHarness, proposalId: string): number {
  const row = h.cpDb
    .prepare(
      `SELECT COUNT(*) AS cnt FROM outbox_events WHERE tenant_id = ? AND proposal_id = ? AND task_type = 'APPLY'`
    )
    .get(h.tenantAId, proposalId) as { cnt: number };
  return Number(row.cnt);
}

describe("PR-A C-02 Control Plane approval verification & D-02 durable notifications", () => {
  let h: FullPilotHarness | null = null;
  const tempDirs: string[] = [];

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dispatches valid approved proposal once, handles duplicate and concurrent dispatch races cleanly", async () => {
    h = await createFullPilotHarness("pr-a-valid-and-race");
    const { proposalId } = await proposePreviewAndApprove(h, "pr-a-valid-1");

    const results = await Promise.all([
      h.app.inject({
        method: "POST",
        url: `/v1/change-proposals/${proposalId}/apply`,
        headers: { authorization: `Bearer ${h.agentToken}` },
      }),
      h.app.inject({
        method: "POST",
        url: `/v1/change-proposals/${proposalId}/apply`,
        headers: { authorization: `Bearer ${h.agentToken}` },
      }),
      h.app.inject({
        method: "POST",
        url: `/v1/change-proposals/${proposalId}/apply`,
        headers: { authorization: `Bearer ${h.agentToken}` },
      }),
    ]);

    const accepted = results.filter((r) => r.statusCode === 202);
    expect(accepted.length).toBeGreaterThanOrEqual(1);
    for (const r of results) {
      expect([202, 409]).toContain(r.statusCode);
    }
    expect(getApplyOutboxCount(h, proposalId)).toBe(1);

    // Sequential duplicate dispatch is idempotent and does not enqueue a second APPLY
    const dupRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(dupRes.statusCode).toBe(202);
    expect(getApplyOutboxCount(h, proposalId)).toBe(1);

    // Edge applies the verified task end-to-end
    const applyPoll = await h.edge.pollOnce();
    expect(applyPoll).toBe(true);
    const finalDetail = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${proposalId}`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(finalDetail.json().proposal.status).toBe("APPLIED");
  });

  it("rejects expired approval, digest mismatch, snapshot mismatch, wrong proposal/env, SoD violation, and consumed approval", async () => {
    h = await createFullPilotHarness("pr-a-neg-bindings");

    // 1. Expired approval (even while proposal.expires_at is still in the future)
    const exp = await proposePreviewAndApprove(h, "pr-a-exp-1");
    const pastIso = new Date(h.clock.nowMs() - 10_000).toISOString();
    h.cpDb
      .prepare(`UPDATE approval_decisions SET expires_at = ? WHERE proposal_id = ?`)
      .run(pastIso, exp.proposalId);
    const expRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${exp.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(expRes.statusCode).toBe(410);
    expect(expRes.json().error.code).toBe("PROPOSAL_EXPIRED");
    expect(getApplyOutboxCount(h, exp.proposalId)).toBe(0);

    // 2. Preview digest mismatch on approval row
    const dig = await proposePreviewAndApprove(h, "pr-a-dig-1");
    h.cpDb
      .prepare(`UPDATE approval_decisions SET exact_preview_digest = ? WHERE proposal_id = ?`)
      .run("deadbeef".repeat(8), dig.proposalId);
    const digRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${dig.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(digRes.statusCode).toBe(409);
    expect(digRes.json().error.code).toBe("DIGEST_MISMATCH");
    expect(getApplyOutboxCount(h, dig.proposalId)).toBe(0);

    // 3. Snapshot target-set digest tampered
    const snap = await proposePreviewAndApprove(h, "pr-a-snap-1");
    h.cpDb
      .prepare(`UPDATE proposal_row_snapshots SET pk_set_digest = ? WHERE proposal_id = ?`)
      .run("cafebabe".repeat(8), snap.proposalId);
    const snapRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${snap.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(snapRes.statusCode).toBe(409);
    expect(snapRes.json().error.code).toBe("DIGEST_MISMATCH");
    expect(getApplyOutboxCount(h, snap.proposalId)).toBe(0);

    // 4. Artifact proposal_id swapped (re-signed with valid key so binding check catches it)
    const wrongProp = await proposePreviewAndApprove(h, "pr-a-wrong-prop-1");
    const wrongPropRow = h.cpDb
      .prepare(`SELECT artifact_json FROM approval_decisions WHERE proposal_id = ?`)
      .get(wrongProp.proposalId) as { artifact_json: string };
    const wpArt = JSON.parse(wrongPropRow.artifact_json) as SignedApprovalArtifact;
    const wpUnsigned = { ...wpArt } as Omit<SignedApprovalArtifact, "signature"> & { signature?: string };
    delete wpUnsigned.signature;
    const wpUnsignedFixed = { ...wpUnsigned, proposal_id: randomUUID() };
    const wpTampered: SignedApprovalArtifact = {
      ...wpUnsignedFixed,
      signature: signEnvelope<SignedApprovalArtifact>(wpUnsignedFixed, h.keys.privateKey),
    };
    h.cpDb
      .prepare(`UPDATE approval_decisions SET artifact_json = ? WHERE proposal_id = ?`)
      .run(canonicalizeJson(wpTampered), wrongProp.proposalId);
    const wpRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${wrongProp.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(wpRes.statusCode).toBe(409);
    expect(wpRes.json().error.code).toBe("DIGEST_MISMATCH");
    expect(getApplyOutboxCount(h, wrongProp.proposalId)).toBe(0);

    // 5. Environment mismatch in artifact
    const wrongEnv = await proposePreviewAndApprove(h, "pr-a-wrong-env-1");
    const wrongEnvRow = h.cpDb
      .prepare(`SELECT artifact_json FROM approval_decisions WHERE proposal_id = ?`)
      .get(wrongEnv.proposalId) as { artifact_json: string };
    const weArt = JSON.parse(wrongEnvRow.artifact_json) as SignedApprovalArtifact;
    const weUnsigned = { ...weArt } as Omit<SignedApprovalArtifact, "signature"> & { signature?: string };
    delete weUnsigned.signature;
    const weUnsignedFixed = { ...weUnsigned, environment_id: h.prodEnvId };
    const weTampered: SignedApprovalArtifact = {
      ...weUnsignedFixed,
      signature: signEnvelope<SignedApprovalArtifact>(weUnsignedFixed, h.keys.privateKey),
    };
    h.cpDb
      .prepare(`UPDATE approval_decisions SET artifact_json = ? WHERE proposal_id = ?`)
      .run(canonicalizeJson(weTampered), wrongEnv.proposalId);
    const weRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${wrongEnv.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(weRes.statusCode).toBe(409);
    expect(weRes.json().error.code).toBe("DIGEST_MISMATCH");
    expect(getApplyOutboxCount(h, wrongEnv.proposalId)).toBe(0);

    // 6. Separation-of-duties violation (reviewer_id === proposal.agent_id)
    const sod = await proposePreviewAndApprove(h, "pr-a-sod-1");
    h.cpDb
      .prepare(`UPDATE approval_decisions SET reviewer_id = ? WHERE proposal_id = ?`)
      .run(h.agentId, sod.proposalId);
    const sodRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${sod.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(sodRes.statusCode).toBe(403);
    expect(sodRes.json().error.code).toBe("SEPARATION_OF_DUTIES");
    expect(getApplyOutboxCount(h, sod.proposalId)).toBe(0);

    // 7. Wrong tenant agent cannot dispatch tenant A proposal
    const crossRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${sod.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.tenantBToken}` },
    });
    expect(crossRes.statusCode).toBe(404);

    // 8. Already consumed approval rejected + direct store rollback when consume affects 0 rows
    const cons = await proposePreviewAndApprove(h, "pr-a-cons-1");
    h.cpDb
      .prepare(`UPDATE approval_decisions SET consumed_at = ? WHERE proposal_id = ?`)
      .run(h.clock.nowIso(), cons.proposalId);
    const consRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${cons.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(consRes.statusCode).toBe(403);
    expect(getApplyOutboxCount(h, cons.proposalId)).toBe(0);

    const beforeProposal = await h.store.getProposal(h.tenantAId, cons.proposalId);
    const atomicOk = await h.store.transitionProposalAtomic({
      tenantId: h.tenantAId,
      proposalId: cons.proposalId,
      expectedRevision: beforeProposal!.revision,
      nextStatus: "APPLYING",
      updatedAt: h.clock.nowIso(),
      consumeApprovalProposalId: cons.proposalId,
      event: {
        id: randomUUID(),
        tenant_id: h.tenantAId,
        aggregate_id: cons.proposalId,
        event_type: "proposal.apply_queued",
        actor_id: h.agentId,
        actor_role: "agent",
        payload: {},
        occurred_at: h.clock.nowIso(),
      },
    });
    expect(atomicOk).toBe(false);
    const afterProposal = await h.store.getProposal(h.tenantAId, cons.proposalId);
    expect(afterProposal?.status).toBe("APPROVED");
    expect(afterProposal?.revision).toBe(beforeProposal?.revision);
  });

  it("rejects invalid Ed25519 signature, unknown kid, retired key, and key past not_after without leaking signature in audit", async () => {
    h = await createFullPilotHarness("pr-a-crypto");

    // 1. Tampered signature
    const badSig = await proposePreviewAndApprove(h, "pr-a-badsig-1");
    const badRow = h.cpDb
      .prepare(`SELECT artifact_json FROM approval_decisions WHERE proposal_id = ?`)
      .get(badSig.proposalId) as { artifact_json: string };
    const origArt = JSON.parse(badRow.artifact_json) as SignedApprovalArtifact;
    const rogueKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const origUnsigned = { ...origArt } as Omit<SignedApprovalArtifact, "signature"> & { signature?: string };
    delete origUnsigned.signature;
    const rogueSig = signEnvelope<SignedApprovalArtifact>(origUnsigned, rogueKp.privateKey);
    h.cpDb
      .prepare(`UPDATE approval_decisions SET artifact_json = ? WHERE proposal_id = ?`)
      .run(canonicalizeJson({ ...origUnsigned, signature: rogueSig }), badSig.proposalId);

    const badSigRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${badSig.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(badSigRes.statusCode).toBe(403);
    expect(badSigRes.json().error.code).toBe("FORBIDDEN");
    expect(getApplyOutboxCount(h, badSig.proposalId)).toBe(0);

    const auditRows = await h.store.getAuditEvents(h.tenantAId, badSig.proposalId);
    const rejAudit = auditRows.find((e) => e.event_type === "proposal.apply_rejected");
    expect(rejAudit).toBeDefined();
    expect(JSON.stringify(rejAudit)).not.toContain(rogueSig);

    // 2. Unknown kid
    const unknownKid = await proposePreviewAndApprove(h, "pr-a-unkkid-1");
    const unkRow = h.cpDb
      .prepare(`SELECT artifact_json FROM approval_decisions WHERE proposal_id = ?`)
      .get(unknownKid.proposalId) as { artifact_json: string };
    const unkArt = JSON.parse(unkRow.artifact_json) as SignedApprovalArtifact;
    const unkUnsigned = { ...unkArt } as Omit<SignedApprovalArtifact, "signature"> & { signature?: string };
    delete unkUnsigned.signature;
    const unkUnsignedFixed = { ...unkUnsigned, kid: "unknown-kid-999" };
    h.cpDb
      .prepare(`UPDATE approval_decisions SET artifact_json = ? WHERE proposal_id = ?`)
      .run(
        canonicalizeJson({
          ...unkUnsignedFixed,
          signature: signEnvelope<SignedApprovalArtifact>(unkUnsignedFixed, h.keys.privateKey),
        }),
        unknownKid.proposalId
      );
    const unkRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${unknownKid.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(unkRes.statusCode).toBe(403);
    expect(getApplyOutboxCount(h, unknownKid.proposalId)).toBe(0);

    // 3. Key past not_after (grace expired)
    const pastKey = await proposePreviewAndApprove(h, "pr-a-pastkey-1");
    h.cpDb
      .prepare(`UPDATE signing_keys SET status = 'grace', not_after = ? WHERE kid = ?`)
      .run(new Date(h.clock.nowMs() - 1000).toISOString(), h.keys.kid);
    const pastKeyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${pastKey.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(pastKeyRes.statusCode).toBe(403);
    expect(getApplyOutboxCount(h, pastKey.proposalId)).toBe(0);

    // 4. Retired key
    h.cpDb
      .prepare(`UPDATE signing_keys SET status = 'retired', not_after = NULL WHERE kid = ?`)
      .run(h.keys.kid);
    const retiredRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${pastKey.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(retiredRes.statusCode).toBe(403);
    expect(getApplyOutboxCount(h, pastKey.proposalId)).toBe(0);
  });

  it("rejects policy version/digest drift on CP and target resource version drift on Edge (STALE)", async () => {
    h = await createFullPilotHarness("pr-a-drift");

    // 1. Same-version policy digest tampered
    const polDrift = await proposePreviewAndApprove(h, "pr-a-poldrift-1");
    h.cpDb
      .prepare(`UPDATE policy_versions SET digest = ? WHERE tenant_id = ? AND environment_id = ?`)
      .run(createHash("sha256").update("tampered").digest("hex"), h.tenantAId, h.stagingEnvId);
    const polRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${polDrift.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(polRes.statusCode).toBe(409);
    expect(polRes.json().error.code).toBe("DIGEST_MISMATCH");
    expect(getApplyOutboxCount(h, polDrift.proposalId)).toBe(0);
    expect((await h.store.getProposal(h.tenantAId, polDrift.proposalId))?.status).toBe("REJECTED");

    // 2. Restore policy digest, approve another proposal, then mutate target resource version directly
    const origPolDigest = (
      h.cpDb
        .prepare(`SELECT policy_digest FROM change_proposals WHERE id = ?`)
        .get(polDrift.proposalId) as { policy_digest: string }
    ).policy_digest;
    h.cpDb
      .prepare(`UPDATE policy_versions SET digest = ? WHERE tenant_id = ? AND environment_id = ?`)
      .run(origPolDigest, h.tenantAId, h.stagingEnvId);

    const staleCase = await proposePreviewAndApprove(h, "pr-a-stale-1", "cus_101");
    h.execTarget(`UPDATE customers SET version = version + 1, support_tier = 'priority' WHERE customer_id = ?`, [
      "cus_101",
    ]);

    const applyRes = await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${staleCase.proposalId}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(applyRes.statusCode).toBe(202);
    await h.edge.pollOnce();

    const after = await h.app.inject({
      method: "GET",
      url: `/v1/change-proposals/${staleCase.proposalId}`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });
    expect(after.json().proposal.status).toBe("STALE");
    const row = h.queryTarget(`SELECT support_tier, version FROM customers WHERE customer_id = ?`, ["cus_101"])[0];
    expect(row.support_tier).toBe("priority");
    expect(Number(row.version)).toBeGreaterThan(1);
  });

  it("persists encrypted notification envelopes across SQLite restart, key rotation, and provider timeout retries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "handrail-pr-a-notif-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "cp.sqlite");
    const orgId = randomUUID();
    const tenantId = randomUUID();
    let nowMs = Date.parse("2026-12-28T08:00:00.000Z");
    const key1 = randomBytes(32);
    const key2 = randomBytes(32);
    const rawToken = `hr_inv_${randomBytes(32).toString("hex")}`;

    const openStore = () => {
      const db = openControlPlaneSqlite(dbPath);
      return { db, store: new SqliteControlPlaneStore(db) };
    };

    const initDb = openControlPlaneSqlite(dbPath);
    for (const file of [
      "db/sqlite/001_control_plane.sql",
      "db/sqlite/002_backend_scale_and_harness.sql",
      "db/sqlite/003_production_identity_and_lifecycle.sql",
      "db/sqlite/004_billing_metering_and_subscriptions.sql",
      "db/sqlite/005_edge_credentials.sql",
      "db/sqlite/006_durable_notification_envelopes.sql",
    ]) {
      initDb.exec(readFileSync(resolve(ROOT, file), "utf8"));
    }
    const nowIso = new Date(nowMs).toISOString();
    initDb
      .prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, 'RestartOrg', 'ap-south-1', 'active', ?)`)
      .run(orgId, nowIso);
    initDb
      .prepare(`INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 30, 'active', ?)`)
      .run(tenantId, orgId, nowIso);
    initDb.close();

    const boot1 = openStore();
    try {
      const queue1 = new EncryptedNotificationQueue({
        keyId: "notif-k1",
        encryptionKey: key1,
        store: boot1.store,
        retryBaseDelayMs: 5_000,
        maxAttempts: 3,
        now: () => new Date(nowMs),
      });
      const msg = renderInvitationEmail({
        invitationId: "inv-restart-1",
        organizationName: "RestartOrg",
        recipientEmail: "ops@restart.test",
        roles: ["reviewer"],
        acceptBaseUrl: "https://console.handrail.example",
        rawToken,
        expiresAtIso: "2026-12-30T08:00:00.000Z",
      });
      const enq1 = await queue1.enqueueInvitation({ tenantId, message: msg });
      const enqDup = await queue1.enqueueInvitation({ tenantId, message: msg });
      expect(enqDup.id).toBe(enq1.id);

      // Raw DB ciphertext never contains the plaintext invitation token or email
      const rawRow = boot1.db
        .prepare(`SELECT ciphertext_base64 FROM notification_envelopes WHERE id = ?`)
        .get(enq1.id) as { ciphertext_base64: string };
      expect(rawRow.ciphertext_base64.length).toBeGreaterThan(0);
      expect(rawRow.ciphertext_base64).not.toContain(rawToken);
    } finally {
      boot1.db.close();
    }

    // Restart with rotated active key k2 + previousKeys k1
    const seenKeys: string[] = [];
    const boot2 = openStore();
    try {
      const queue2 = new EncryptedNotificationQueue({
        keyId: "notif-k2",
        encryptionKey: key2,
        previousKeys: { "notif-k1": key1 },
        store: boot2.store,
        retryBaseDelayMs: 5_000,
        maxAttempts: 3,
        now: () => new Date(nowMs),
      });

      const timeoutProvider: NotificationProvider = {
        name: "timeout_relay",
        async sendEmail(m) {
          seenKeys.push(m.idempotencyKey);
          throw new Error(`Upstream timeout with ${rawToken}`);
        },
      };
      const t1 = await queue2.drainOnce(timeoutProvider);
      expect(t1.delivered).toHaveLength(0);
      expect(t1.retriedCount).toBe(1);
    } finally {
      boot2.db.close();
    }

    // Restart again after timeout; ciphertext is preserved and delivered with exact same idempotencyKey
    nowMs += 6_000;
    const boot3 = openStore();
    try {
      const queue3 = new EncryptedNotificationQueue({
        keyId: "notif-k2",
        encryptionKey: key2,
        previousKeys: { "notif-k1": key1 },
        store: boot3.store,
        retryBaseDelayMs: 5_000,
        maxAttempts: 3,
        now: () => new Date(nowMs),
      });
      const okProvider: NotificationProvider = {
        name: "ok_relay",
        async sendEmail(m) {
          seenKeys.push(m.idempotencyKey);
          expect(m.textBody).toContain(rawToken);
          return {
            provider: "ok_relay",
            messageId: "msg-restart-ok",
            idempotencyKey: m.idempotencyKey,
            acceptedAt: new Date(nowMs).toISOString(),
            recipientDomain: "restart.test",
          };
        },
      };
      const t2 = await queue3.drainOnce(okProvider);
      expect(t2.delivered).toHaveLength(1);
      expect(seenKeys).toEqual(["invite:inv-restart-1", "invite:inv-restart-1"]);

      const persisted = (await queue3.listEnvelopes(tenantId))[0];
      expect(persisted.status).toBe("delivered");
      expect(persisted.attempts).toBe(2);
      expect(persisted.ciphertextBase64).toBe("");
      expect(persisted.lastError).not.toContain(rawToken);
    } finally {
      boot3.db.close();
    }
  });
});
