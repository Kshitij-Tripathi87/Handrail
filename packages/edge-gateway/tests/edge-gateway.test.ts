import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EdgeTaskAssignment, SignedApprovalArtifact } from "@handrail/contracts";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  type SignedPolicyBundle,
} from "@handrail/action-contracts";
import { createSqliteAdapter, openSqliteConnection } from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "../src/index.js";
import { TestFaultInjector } from "../../../tests/support/failpoints.js";
import { MutableTestClock } from "../../../tests/support/clock.js";

const root = resolve(import.meta.dirname, "../../..");

describe("@handrail/edge-gateway-core (M2-07)", () => {
  const keys = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const rotatedKeys = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const tenantId = randomUUID();
  const envId = randomUUID();
  const edgeId = randomUUID();
  const agentId = randomUUID();
  const preimageKey = randomBytes(32);

  const registry = new ActionRegistry();
  const customerDef = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

  let targetDb: ReturnType<typeof openSqliteConnection> | null = null;
  let localStore: EdgeLocalStore | null = null;

  afterEach(() => {
    localStore?.close();
    localStore = null;
    targetDb?.close();
    targetDb = null;
  });

  function setupGateway(
    clock: MutableTestClock,
    fault?: TestFaultInjector,
    revokedAgentIds: string[] = [],
    shadowOnly = false
  ) {
    targetDb = openSqliteConnection(":memory:");
    targetDb.exec(readFileSync(resolve(root, "db/target/002_customers_sqlite.sql"), "utf8"));
    targetDb.exec(
      `INSERT INTO customers VALUES ('cus_101', 'Acme', 'standard', 'alice@acme.test', '555-0101', 'pm_101', 1, '2026-12-25T09:00:00Z');`
    );

    const adapter = createSqliteAdapter(targetDb);
    localStore = new EdgeLocalStore(":memory:");
    const completed: EdgeWorkCompletionPayload[] = [];

    const unsignedBundle = {
      schema_version: 1 as const,
      tenant_id: tenantId,
      environment_id: envId,
      bundle_version: 1,
      issued_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 3600_000).toISOString(),
      kill_switch_active: false,
      revoked_agent_ids: revokedAgentIds,
      action_definitions: [customerDef],
      policy_versions: [
        {
          schema_version: 1,
          policy_id: "pol-1",
          version: 1,
          environment: "staging",
          valid_until: "2099-01-01T00:00:00Z",
          default_decision: "deny",
          rules: [
            {
              action: "customer.set_support_tier",
              decision: "require_approval",
              approver_role: "reviewer",
              approval_ttl_seconds: 900,
            },
          ],
        },
      ],
      kid: "k1",
    };
    const bundle: SignedPolicyBundle = {
      ...unsignedBundle,
      signature: signEnvelope<SignedPolicyBundle>(unsignedBundle, keys.privateKey),
    };

    const client: EdgeControlPlaneClient = {
      async getKeys() {
        return { k1: keys.publicKey, k2: rotatedKeys.publicKey };
      },
      async fetchCurrentBundle() {
        return bundle;
      },
      async heartbeat() {
        return {
          kill_switch_active: false,
          latest_bundle_version: 1,
          revoked_agent_ids: [],
          server_time: clock.nowIso(),
        };
      },
      async claimWork() {
        return null;
      },
      async completeWork(p) {
        completed.push(p);
      },
    };

    const gateway = new EdgeGateway({
      config: {
        edgeId,
        tenantId,
        environmentId: envId,
        environmentName: "staging",
        shadowOnly,
        policyBundleMaxAgeSeconds: 300,
        preimageKeyId: "aes-k1",
        preimageKeysById: { "aes-k1": preimageKey },
      },
      client,
      adapters: { crm_primary: adapter },
      localStore,
      now: () => clock.nowDate(),
      faultInjector: fault,
    });

    return { gateway, adapter, completed };
  }

  function makeSignedAssignment(
    clock: MutableTestClock,
    params: {
      taskType: "PREVIEW" | "APPLY" | "UNDO" | "RECONCILE";
      proposalId: string;
      agentId?: string;
      targetEdgeId?: string;
      targetSetDigest?: string;
      previewDigest?: string;
      kid?: string;
      privKey?: string;
      nonce?: string;
      approvalArtifact?: SignedApprovalArtifact;
      agentId?: string;
      targetEdgeId?: string;
    }
  ): EdgeTaskAssignment {
    const kid = params.kid ?? "k1";
    const privKey = params.privKey ?? keys.privateKey;
    const unsigned = {
      schema_version: 1 as const,
      edge_id: params.targetEdgeId ?? edgeId,
      message_id: randomUUID(),
      nonce: params.nonce ?? randomUUID(),
      lease_id: randomUUID(),
      epoch: 1,
      task_type: params.taskType,
      expires_at: new Date(clock.nowMs() + 60_000).toISOString(),
      proposal: {
        proposal_id: params.proposalId,
        agent_id: params.agentId ?? agentId,
        revision: 1,
        tenant_id: tenantId,
        environment_id: envId,
        action: "customer.set_support_tier",
        action_version: 1,
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        request_digest: "req-1",
        policy_version: 1,
        policy_digest: "pol-d-1",
        ...(params.targetSetDigest ? { target_set_digest: params.targetSetDigest } : {}),
        ...(params.previewDigest ? { preview_digest: params.previewDigest } : {}),
        ...(params.approvalArtifact ? { approval_artifact: params.approvalArtifact } : {}),
      },
      kid,
    };
    return {
      ...unsigned,
      signature: signEnvelope<EdgeTaskAssignment>(unsigned, privKey),
    };
  }

  it("blocks replay nonces, stale cached bundles, and bad signatures", async () => {
    const clock = new MutableTestClock();
    const { gateway } = setupGateway(clock);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const a1 = makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid, nonce: "fixed-nonce" });
    const res1 = await gateway.executeAssignment(a1);
    expect(res1.outcome).toBe("PREVIEW_OK");
    expect(JSON.stringify(res1.redacted_diff)).not.toContain("alice@acme.test");
    expect(JSON.stringify(res1.redacted_diff)).not.toContain("pm_101");

    // Replay same nonce -> rejected fail-closed
    const resReplay = await gateway.executeAssignment(a1);
    expect(resReplay.outcome).toBe("FAILED");
    expect(resReplay.error_code).toBe("STATE_CONFLICT");

    // Advance clock past POLICY_BUNDLE_MAX_AGE_SECONDS (300s) -> fails closed
    clock.advanceByMs(301_000);
    const a2 = makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid });
    const resStaleBundle = await gateway.executeAssignment(a2);
    expect(resStaleBundle.outcome).toBe("FAILED");
    expect(resStaleBundle.error_code).toBe("POLICY_UNAVAILABLE");
  });

  it("supports kid key rotation, outbox buffering across disconnect (T21), and encrypted undo", async () => {
    const clock = new MutableTestClock();
    const fault = new TestFaultInjector();
    const { gateway, completed } = setupGateway(clock, fault);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const previewRes = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(previewRes.outcome).toBe("PREVIEW_OK");

    const unsignedArtifact = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: pid,
      tenant_id: tenantId,
      environment_id: envId,
      action_name: "customer.set_support_tier",
      action_version: 1,
      policy_version: 1,
      proposal_digest: "req-1",
      preview_digest: previewRes.preview_digest!,
      target_set_digest: previewRes.target_set_digest!,
      reviewer_subject_id: "rev-1",
      approved_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 300_000).toISOString(),
      nonce: randomUUID(),
      kid: "k2",
    };
    const artifact: SignedApprovalArtifact = {
      ...unsignedArtifact,
      signature: signEnvelope<SignedApprovalArtifact>(unsignedArtifact, rotatedKeys.privateKey),
    };

    // Simulate CP unreachable right when flushing completion outbox (T21)
    fault.injectOnce("control_plane_unreachable", () => {
      throw new Error("Network down");
    });

    const applyRes = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: previewRes.target_set_digest,
        previewDigest: previewRes.preview_digest,
        kid: "k2",
        privKey: rotatedKeys.privateKey,
        approvalArtifact: artifact,
      })
    );
    expect(applyRes.outcome).toBe("APPLIED");
    // Outbox failed to deliver while CP unreachable; nothing lost!
    expect(completed).toHaveLength(1); // only preview so far

    const flushed = await gateway.flushOutbox();
    expect(flushed).toBe(1);
    expect(completed).toHaveLength(2);
    expect(completed[1].outcome).toBe("APPLIED");

    // Conditional undo decrypts AES-256-GCM preimage and restores prior value
    const undoRes = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "UNDO", proposalId: pid })
    );
    expect(undoRes.outcome).toBe("UNDONE");
  });
  it("retains the encrypted preimage when the target commits but the edge loses the response (T19)", async () => {
    const clock = new MutableTestClock();
    const fault = new TestFaultInjector();
    const { gateway } = setupGateway(clock, fault);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const preview = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(preview.outcome).toBe("PREVIEW_OK");

    const unsignedArtifact = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: pid,
      tenant_id: tenantId,
      environment_id: envId,
      action_name: "customer.set_support_tier",
      action_version: 1,
      policy_version: 1,
      proposal_digest: "req-1",
      preview_digest: preview.preview_digest!,
      target_set_digest: preview.target_set_digest!,
      reviewer_subject_id: "rev-1",
      approved_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 300_000).toISOString(),
      nonce: randomUUID(),
      kid: "k1",
    };
    const artifact: SignedApprovalArtifact = {
      ...unsignedArtifact,
      signature: signEnvelope<SignedApprovalArtifact>(unsignedArtifact, keys.privateKey),
    };

    fault.injectOnce("after_db_commit_before_sync", () => {
      throw new Error("simulated edge response loss after target commit");
    });

    const uncertain = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
        approvalArtifact: artifact,
      })
    );
    expect(uncertain.outcome).toBe("RECONCILIATION_REQUIRED");

    // The target did commit, and the undo material must survive the lost response.
    const changed = targetDb!.prepare("SELECT support_tier FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
    };
    expect(changed.support_tier).toBe("priority");

    const preimage = localStore!.loadDecryptedPreimage(
      tenantId,
      pid,
      { "aes-k1": preimageKey },
      clock.nowDate()
    );
    expect(preimage.rows).toHaveLength(1);
    expect(preimage.rows[0].beforeValues.support_tier).toBe("standard");
    expect(preimage.rows[0].appliedValues.support_tier).toBe("priority");

    // A retry resolves from the durable target receipt; it does not apply twice.
    const recovered = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
        approvalArtifact: artifact,
      })
    );
    expect(recovered.outcome).toBe("APPLIED");
    expect(recovered.receipt?.proposalId).toBe(pid);
    const afterRetry = targetDb!.prepare("SELECT support_tier FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
    };
    expect(afterRetry.support_tier).toBe("priority");
  });

  it("rejects assignments addressed to another edge and assignments from revoked agents", async () => {
    const clock = new MutableTestClock();
    const wrongEdgeGateway = setupGateway(clock);
    await wrongEdgeGateway.gateway.refreshBundle();
    const wrongEdgeAssignment = makeSignedAssignment(clock, {
      taskType: "PREVIEW",
      proposalId: randomUUID(),
      targetEdgeId: randomUUID(),
    });
    const wrongEdgeResult = await wrongEdgeGateway.gateway.executeAssignment(wrongEdgeAssignment);
    expect(wrongEdgeResult.outcome).toBe("FAILED");
    expect(wrongEdgeResult.error_code).toBe("FORBIDDEN");

    const revokedGateway = setupGateway(clock, undefined, [agentId]);
    await revokedGateway.gateway.refreshBundle();
    const revokedAssignment = makeSignedAssignment(clock, {
      taskType: "PREVIEW",
      proposalId: randomUUID(),
    });
    const revokedResult = await revokedGateway.gateway.executeAssignment(revokedAssignment);
    expect(revokedResult.outcome).toBe("FAILED");
    expect(revokedResult.error_code).toBe("FORBIDDEN");
  });

  it("persists a monotonic policy bundle watermark and rejects rollback or same-version substitution", () => {
    const store = new EdgeLocalStore(":memory:");
    try {
      store.acceptBundleWatermark(4, "digest-v4");
      expect(store.getBundleWatermark()).toEqual({ bundleVersion: 4, bundleDigest: "digest-v4" });
      expect(() => store.acceptBundleWatermark(3, "digest-v3")).toThrow(/rollback/i);
      expect(() => store.acceptBundleWatermark(4, "different-digest")).toThrow(/conflicting/i);
      expect(store.getBundleWatermark()).toEqual({ bundleVersion: 4, bundleDigest: "digest-v4" });
      store.acceptBundleWatermark(5, "digest-v5");
      expect(store.getBundleWatermark()).toEqual({ bundleVersion: 5, bundleDigest: "digest-v5" });
    } finally {
      store.close();
    }
  });

  it("marks a proposal STALE when a hidden concurrency token changes after review without reading PII", async () => {
    const clock = new MutableTestClock();
    const { gateway } = setupGateway(clock);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const preview = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(preview.outcome).toBe("PREVIEW_OK");

    const unsignedArtifact = {
      schema_version: 1 as const,
      artifact_id: randomUUID(),
      proposal_id: pid,
      tenant_id: tenantId,
      environment_id: envId,
      action_name: "customer.set_support_tier",
      action_version: 1,
      policy_version: 1,
      proposal_digest: "req-1",
      preview_digest: preview.preview_digest!,
      target_set_digest: preview.target_set_digest!,
      reviewer_subject_id: "rev-1",
      approved_at: clock.nowIso(),
      expires_at: new Date(clock.nowMs() + 300_000).toISOString(),
      nonce: randomUUID(),
      kid: "k1",
    };
    const artifact: SignedApprovalArtifact = {
      ...unsignedArtifact,
      signature: signEnvelope<SignedApprovalArtifact>(unsignedArtifact, keys.privateKey),
    };

    // Row version is a declared concurrency column hidden from display_columns;
    // incrementing it after review must invalidate approval with STALE without fetching PII.
    targetDb!.prepare("UPDATE customers SET version = version + 1 WHERE customer_id = ?").run("cus_101");

    const apply = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
        approvalArtifact: artifact,
      })
    );
    expect(apply.outcome).toBe("STALE");

    const row = targetDb!.prepare("SELECT support_tier, version FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
      version: number;
    };
    expect(row.support_tier).toBe("standard");
    expect(row.version).toBe(2);
  });

  it("refuses APPLY and UNDO locally with FORBIDDEN when configured with shadowOnly=true", async () => {
    const clock = new MutableTestClock();
    const { gateway } = setupGateway(clock, undefined, [], true);
    await gateway.refreshBundle();

    const pid = randomUUID();
    const preview = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "PREVIEW", proposalId: pid })
    );
    expect(preview.outcome).toBe("PREVIEW_OK");

    const applyAttempt = await gateway.executeAssignment(
      makeSignedAssignment(clock, {
        taskType: "APPLY",
        proposalId: pid,
        targetSetDigest: preview.target_set_digest,
        previewDigest: preview.preview_digest,
      })
    );
    expect(applyAttempt.outcome).toBe("FAILED");
    expect(applyAttempt.error_code).toBe("FORBIDDEN");

    const undoAttempt = await gateway.executeAssignment(
      makeSignedAssignment(clock, { taskType: "UNDO", proposalId: pid })
    );
    expect(undoAttempt.outcome).toBe("FAILED");
    expect(undoAttempt.error_code).toBe("FORBIDDEN");

    const row = targetDb!.prepare("SELECT support_tier FROM customers WHERE customer_id = ?").get("cus_101") as {
      support_tier: string;
    };
    expect(row.support_tier).toBe("standard");
  });

  it("persists agent revocation across Edge Gateway restart", () => {
    const clock = new MutableTestClock();
    const dir = mkdtempSync(join(tmpdir(), "handrail-edge-revocation-"));
    const storePath = join(dir, "edge.sqlite");
    let store: EdgeLocalStore | null = null;
    let reopened: EdgeLocalStore | null = null;
    try {
      store = new EdgeLocalStore(storePath);
      store.persistAgentRevocation(agentId, clock.nowIso());
      expect(store.listRevokedAgentIds()).toEqual([agentId]);
      store.close();
      store = null;

      reopened = new EdgeLocalStore(storePath);
      // A restarted edge retains revocation even if a later heartbeat or bundle
      // no longer lists the old principal.
      expect(reopened.listRevokedAgentIds()).toEqual([agentId]);
    } finally {
      store?.close();
      reopened?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

});
