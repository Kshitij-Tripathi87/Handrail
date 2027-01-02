// @vitest-environment jsdom
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assessEdgeConnection, edgeStatus } from "./edgeStatus";
import {
  buildCurlQuickstart,
  buildMcpConfigSnippet,
  buildPythonQuickstart,
  buildTypeScriptQuickstart,
} from "./sdkSnippets";
import {
  buildPortableEvidenceBundle,
  computeCheckpointLeafHashBrowser,
  verifyEvidenceBundleInBrowser,
  verifyMerkleInclusionProofBrowser,
} from "./evidenceBundle";
import type { EdgeCredentialInfo, EdgeGatewayInfo, ProposalDetailResponse, ProposalEventRow } from "../api";
import {
  canonicalizeJson,
  type CheckpointLeafOpeningV1,
  type EvidenceBundleV2,
  type EvidenceTrustStoreV1,
  type MerkleInclusionProofV1,
} from "@handrail/contracts";

const NOW = Date.parse("2026-12-28T10:00:00.000Z");

const baseCred: EdgeCredentialInfo = {
  id: "cred-1",
  edge_id: "edge-1",
  edge_name: "edge-shadow-01",
  key_id: "ek1",
  environment_id: "env-1",
  shadow_only: true,
  expires_at: "2027-01-28T10:00:00.000Z",
  revoked_at: null,
  created_at: "2026-12-28T09:00:00.000Z",
};

const baseGateway: EdgeGatewayInfo = {
  id: "edge-1",
  tenant_id: "t-1",
  environment_id: "env-1",
  edge_name: "edge-shadow-01",
  bundle_version: 2,
  last_heartbeat_at: "2026-12-28T09:58:00.000Z",
  status: "connected",
};

describe("Edge readiness derivation (edgeStatus / assessEdgeConnection)", () => {
  it("never marks an enrolled Edge healthy before its first authenticated heartbeat", () => {
    const res = assessEdgeConnection({ credential: baseCred, activePolicyVersion: 2, now: NOW });
    expect(res.state).toBe("waiting_heartbeat");
    expect(res.healthy).toBe(false);
    expect(res.label).toBe("Waiting for first heartbeat");
    expect(edgeStatus(undefined, baseCred, NOW)).toBe("Waiting for first heartbeat");
  });

  it("marks Edge healthy only on recent connected heartbeat matching active policy watermark", () => {
    const healthy = assessEdgeConnection({
      gateway: baseGateway,
      credential: baseCred,
      activePolicyVersion: 2,
      now: NOW,
    });
    expect(healthy.state).toBe("connected");
    expect(healthy.healthy).toBe(true);
    expect(healthy.label).toBe("Recent heartbeat");

    const stalePolicy = assessEdgeConnection({
      gateway: { ...baseGateway, bundle_version: 1 },
      credential: baseCred,
      activePolicyVersion: 2,
      now: NOW,
    });
    expect(stalePolicy.state).toBe("stale_policy");
    expect(stalePolicy.healthy).toBe(false);
  });

  it("classifies stale heartbeat (>5m), expired credential, revoked credential, and not configured accurately", () => {
    const staleHb = assessEdgeConnection({
      gateway: { ...baseGateway, last_heartbeat_at: "2026-12-28T09:50:00.000Z" },
      credential: baseCred,
      activePolicyVersion: 2,
      now: NOW,
    });
    expect(staleHb.state).toBe("stale_heartbeat");
    expect(staleHb.healthy).toBe(false);

    const expired = assessEdgeConnection({
      gateway: baseGateway,
      credential: { ...baseCred, expires_at: "2026-12-28T09:59:00.000Z" },
      activePolicyVersion: 2,
      now: NOW,
    });
    expect(expired.state).toBe("expired");
    expect(expired.healthy).toBe(false);

    const revoked = assessEdgeConnection({
      gateway: baseGateway,
      credential: { ...baseCred, revoked_at: "2026-12-28T09:55:00.000Z" },
      activePolicyVersion: 2,
      now: NOW,
    });
    expect(revoked.state).toBe("revoked");
    expect(revoked.healthy).toBe(false);

    const unconfigured = assessEdgeConnection({ activePolicyVersion: 1, now: NOW });
    expect(unconfigured.state).toBe("not_configured");
    expect(unconfigured.healthy).toBe(false);
  });
});

describe("Canonical SDK quickstart generators", () => {
  const ctx = { baseUrl: "https://app.handrail.example", environmentName: "pilot-shadow", mode: "shadow" as const };

  it("generates secret-safe TypeScript, Python, and curl snippets aligned to canonical contracts", () => {
    const ts = buildTypeScriptQuickstart(ctx);
    expect(ts).toContain('import { HandrailClient, isHandrailSdkError } from "@handrail/sdk"');
    expect(ts).toContain("process.env.HANDRAIL_TOKEN");
    expect(ts).toContain("listAllowedActions");
    expect(ts).toContain("proposeChange");
    expect(ts).toContain("customer.set_support_tier");
    expect(ts).toContain("reconciliation_required");
    expect(ts).not.toMatch(/hr_ag_/);

    const py = buildPythonQuickstart(ctx);
    expect(py).toContain("from handrail import CreateProposalRequest, HandrailApiError, HandrailClient");
    expect(py).toContain('os.environ["HANDRAIL_TOKEN"]');
    expect(py).toContain("list_allowed_actions");
    expect(py).toContain("propose_change");
    expect(py).toContain("get_proposal_events");
    expect(py).not.toMatch(/hr_ag_/);

    const curl = buildCurlQuickstart(ctx);
    expect(curl).toContain("/v1/change-proposals");
    expect(curl).toContain("HANDRAIL_TOKEN");
    expect(curl).toContain("Idempotency-Key");
    expect(curl).not.toMatch(/hr_ag_/);

    const mcp = buildMcpConfigSnippet(ctx);
    const parsedMcp = JSON.parse(mcp) as {
      mcpServers: {
        handrail: {
          command: string;
          args: string[];
          env: Record<string, string>;
        };
      };
    };
    expect(parsedMcp.mcpServers.handrail.command).toBe("node");
    expect(parsedMcp.mcpServers.handrail.args).toContain("packages/mcp-server/dist/cli.js");
    expect(parsedMcp.mcpServers.handrail.env.HANDRAIL_BASE_URL).toBe("https://app.handrail.example");
    expect(parsedMcp.mcpServers.handrail.env.HANDRAIL_TOKEN).toBe("${HANDRAIL_TOKEN}");
    expect(parsedMcp.mcpServers.handrail.env.HANDRAIL_ENVIRONMENT).toBe("pilot-shadow");
    expect(mcp).not.toMatch(/hr_ag_/);
  });
});

describe("Portable evidence bundle builder & offline browser verifier", () => {
  async function sha256Hex(v: unknown): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalizeJson(v)));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  it("builds a valid bundle, verifies it honestly with unanchored checkpoint notice, and rejects corruption", async () => {
    const occurredAt = "2026-12-28T10:00:00.000Z";
    const payload = { mode: "shadow", policy_decision: "REQUIRE_APPROVAL" };
    const digest = await sha256Hex({
      seq: 1,
      eventType: "proposal.shadow_preview_recorded",
      payload,
      prevDigest: null,
      createdAt: occurredAt,
    });

    const events: ProposalEventRow[] = [
      {
        id: "ev-1",
        aggregate_id: "prop-ev-1",
        sequence: 1,
        event_type: "proposal.shadow_preview_recorded",
        actor_id: "edge_gateway",
        actor_role: "edge_gateway",
        payload,
        prev_hash: null,
        digest,
        occurred_at: occurredAt,
      },
    ];

    const detail: ProposalDetailResponse = {
      proposal: {
        id: "prop-ev-1",
        tenant_id: "t-1",
        environment_id: "env-1",
        agent_id: "ag-1",
        action_name: "customer.set_support_tier",
        action_version: 1,
        policy_version: 1,
        mode: "shadow",
        status: "PROPOSED",
        terminal_reason: null,
        decision_source: "policy",
        reconciliation_required: false,
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        request_digest: "req-dig-1",
        preview_digest: "prev-dig-1",
        target_set_digest: "ts-dig-1",
        reason: "Shadow test",
        revision: 1,
        expires_at: "2026-12-28T11:00:00.000Z",
        undo_expires_at: null,
        created_at: occurredAt,
        updated_at: occurredAt,
      },
      snapshot: null,
      approval: null,
      executions: [],
      attempts: [],
      compensations: [],
      environment: { id: "env-1", name: "pilot-shadow", write_enabled: false, kill_switch_state: false },
    };

    const bundle = await buildPortableEvidenceBundle(detail, { events, chain_valid: { valid: true } });
    expect(bundle.manifest.version).toBe(1);
    expect(bundle.manifest.proposal_id).toBe("prop-ev-1");

    const okReport = await verifyEvidenceBundleInBrowser(JSON.stringify(bundle));
    expect(okReport.ok).toBe(true);
    expect(okReport.manifestStatus).toBe("valid");
    expect(okReport.chainValid).toBe(true);
    expect(okReport.checkpointStatus).toBe("not_provided");
    expect(okReport.unanchoredEvents).toBe(1);

    // Tamper with exported content -> manifest MUST fail
    const corrupted = { ...bundle, proposal: { ...bundle.proposal, status: "APPLIED" } };
    const badReport = await verifyEvidenceBundleInBrowser(JSON.stringify(corrupted));
    expect(badReport.ok).toBe(false);
    expect(badReport.manifestStatus).toBe("invalid");
  });

  it("verifies cross-package v2 golden vectors in browser WebCrypto and rejects metadata tampering or v2->v1 downgrade", async () => {
    const vectors = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../../packages/verify/fixtures/audit-event-v2-vectors.json"),
        "utf8"
      )
    ) as {
      v2_chain: ProposalEventRow[];
      v1_to_v2_upgrade_chain: ProposalEventRow[];
    };

    const report = await verifyEvidenceBundleInBrowser(
      JSON.stringify({
        proposal: { id: vectors.v2_chain[0].aggregate_id, tenant_id: vectors.v2_chain[0].tenant_id },
        events: vectors.v2_chain,
      })
    );
    expect(report.ok).toBe(true);
    expect(report.chainValid).toBe(true);
    expect(report.hashVersions).toEqual(["v2"]);
    expect(report.v2Events).toBe(2);
    expect(report.legacyV1Events).toBe(0);

    // Mutate actor_id on v2 event -> browser verifier MUST fail
    const tamperedActor = vectors.v2_chain.map((ev, idx) =>
      idx === 0 ? { ...ev, actor_id: "spoofed-actor" } : ev
    );
    const badActor = await verifyEvidenceBundleInBrowser(JSON.stringify({ events: tamperedActor }));
    expect(badActor.ok).toBe(false);
    expect(badActor.chainValid).toBe(false);
    expect(badActor.brokenAtSequence).toBe(1);

    // Monotonic v1 -> v2 upgrade verifies and flags legacy v1 count honestly
    const upgradeReport = await verifyEvidenceBundleInBrowser(
      JSON.stringify({ events: vectors.v1_to_v2_upgrade_chain })
    );
    expect(upgradeReport.ok).toBe(true);
    expect(upgradeReport.hashVersions).toEqual(["v1", "v2"]);
    expect(upgradeReport.legacyV1Events).toBe(1);
    expect(upgradeReport.v2Events).toBe(1);
    expect(upgradeReport.limitations.join(" ")).toMatch(/legacy v1/i);

    // Expanded Unicode / escaping / numeric / empty-container / leap-day edge-case vector verifies in WebCrypto
    const fullVectors = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../../packages/verify/fixtures/audit-event-v2-vectors.json"),
        "utf8"
      )
    ) as { v2_edge_case_event: ProposalEventRow };
    const edgeReport = await verifyEvidenceBundleInBrowser(
      JSON.stringify({ events: [fullVectors.v2_edge_case_event] })
    );
    expect(edgeReport.ok).toBe(true);
    expect(edgeReport.chainValid).toBe(true);
    expect(edgeReport.v2Events).toBe(1);
  });

  it("matches RFC 9162 golden vectors and verifies anchored EvidenceBundleV2 + EvidenceTrustStoreV1 via Web Crypto Ed25519", async () => {
    const merkleVec = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../../packages/verify/fixtures/merkle-rfc9162-vectors.json"),
        "utf8"
      )
    ) as {
      inclusion_proofs: MerkleInclusionProofV1[];
      privacy_leaf_commitment: { opening: CheckpointLeafOpeningV1; leaf_hash: string };
    };
    const eventVec = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../../packages/verify/fixtures/audit-event-v2-vectors.json"),
        "utf8"
      )
    ) as { v2_chain: ProposalEventRow[] };

    // Shared RFC 9162 inclusion proof & privacy leaf commitment golden parity
    for (const p of merkleVec.inclusion_proofs) {
      expect(await verifyMerkleInclusionProofBrowser(p)).toEqual({ ok: true });
    }
    expect(await computeCheckpointLeafHashBrowser(merkleVec.privacy_leaf_commitment.opening)).toBe(
      merkleVec.privacy_leaf_commitment.leaf_hash
    );

    // Construct a complete signed EvidenceBundleV2 + independently signed EvidenceTrustStoreV1
    const rootKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const cpKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const witKp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const opening = merkleVec.privacy_leaf_commitment.opening;
    const leafHash = merkleVec.privacy_leaf_commitment.leaf_hash;
    const issuedAt = "2026-12-29T08:00:00.000Z";
    const unsignedSth = {
      protocolVersion: "handrail.signed-tree-head.v1" as const,
      logId: "handrail-log-browser-test",
      treeSize: 1,
      rootHash: leafHash,
      issuedAt,
      keyId: "evcp-web-k1",
      signatureAlgorithm: "ED25519_SHA_512" as const,
    };
    const sthSig = nodeSign(
      null,
      Buffer.from(`handrail.signed-tree-head.v1\n${canonicalizeJson(unsignedSth)}`, "utf8"),
      cpKp.privateKey
    ).toString("base64");

    const unsignedWitness = {
      protocolVersion: "handrail.witness-receipt.v1" as const,
      witnessId: "witness-ext-web",
      trustDomain: "independent_external" as const,
      logId: "handrail-log-browser-test",
      treeSize: 1,
      rootHash: leafHash,
      previousTreeSize: 0,
      previousRootHash: null,
      consistencyVerified: true as const,
      witnessedAt: "2026-12-29T08:00:01.000Z",
      keyId: "wit-web-k1",
      signatureAlgorithm: "ED25519_SHA_512" as const,
    };
    const witSig = nodeSign(
      null,
      Buffer.from(`handrail.witness-receipt.v1\n${canonicalizeJson(unsignedWitness)}`, "utf8"),
      witKp.privateKey
    ).toString("base64");

    const unsignedTrust = {
      schema_version: 1 as const,
      protocol_version: "handrail.evidence-trust-store.v1" as const,
      store_version: 1,
      issued_at: issuedAt,
      root_key_id: "root-web-k1",
      root_public_key_pem: rootKp.publicKey,
      checkpoint_keys: [
        {
          kid: "evcp-web-k1",
          public_key_pem: cpKp.publicKey,
          purpose: "evidence_checkpoint" as const,
          algorithm: "ED25519_SHA_512" as const,
          status: "active" as const,
          not_before: null,
          not_after: null,
          revoked_at: null,
          compromised_at: null,
        },
      ],
      witness_keys: [
        {
          kid: "wit-web-k1",
          witness_id: "witness-ext-web",
          trust_domain: "independent_external" as const,
          public_key_pem: witKp.publicKey,
          algorithm: "ED25519_SHA_512" as const,
          status: "active" as const,
          not_before: null,
          not_after: null,
          revoked_at: null,
          compromised_at: null,
        },
      ],
      signature_algorithm: "ED25519_SHA_512" as const,
    };
    const trustStore: EvidenceTrustStoreV1 = {
      ...unsignedTrust,
      signature: nodeSign(
        null,
        Buffer.from(`handrail.evidence-trust-store.v1\n${canonicalizeJson(unsignedTrust)}`, "utf8"),
        rootKp.privateKey
      ).toString("base64"),
    };

    const unsignedBundle = {
      schema_version: 2 as const,
      export: {
        export_id: "11111111-1111-4111-8111-111111111111",
        exported_at: issuedAt,
        protocol_version: "handrail.evidence-bundle.v2" as const,
        producer: "Handrail" as const,
        integrity_mode: "STANDARD" as const,
      },
      proposal: {
        id: opening.aggregateId,
        tenant_id: opening.tenantId,
        action: "customer.set_support_tier@1",
        action_name: "customer.set_support_tier",
        action_version: 1,
        environment_id: "env-shadow",
        environment: "pilot-shadow",
        mode: "shadow" as const,
        status: "PROPOSED",
        terminal_reason: null,
        decision_source: "policy",
        reconciliation_required: false,
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        request_digest: "a".repeat(64),
        preview_digest: "b".repeat(64),
        target_set_digest: "c".repeat(64),
        policy_version: 1,
        policy_digest: "d".repeat(64),
        expires_at: "2026-12-30T08:00:00.000Z",
        created_at: issuedAt,
        updated_at: issuedAt,
      },
      approval: null,
      execution: { source_authenticity: "control_plane_recorded_source_record" as const, receipts: [] },
      readback: { attempts: [], compensations: [] },
      events: eventVec.v2_chain,
      event_chain: {
        protocols: ["v2" as const],
        event_count: 2,
        v2_events: 2,
        legacy_v1_events: 0,
        last_sequence: 2,
        last_digest: eventVec.v2_chain[1].digest,
        chain_valid: true,
        broken_at_sequence: null,
        failure_reason: null,
      },
      anchor_status: "ANCHORED" as const,
      anchored_through_sequence: 2,
      unanchored_tail_events: 0,
      anchor: {
        leafOpening: opening,
        signedTreeHead: { ...unsignedSth, signature: sthSig },
        inclusionProof: {
          protocolVersion: "handrail.merkle-inclusion-proof.v1" as const,
          logId: "handrail-log-browser-test",
          leafIndex: 0,
          treeSize: 1,
          leafHash,
          rootHash: leafHash,
          hashes: [],
        },
        consistencyProof: null,
        archiveRecord: {
          protocolVersion: "handrail.checkpoint-archive-ref.v1" as const,
          provider: "local_object_lock_double" as const,
          bucket: "handrail-worm",
          objectKey: "checkpoints/log/tree-1.json",
          versionId: "v-web-1",
          etag: '"abc"',
          sha256Checksum: "e".repeat(64),
          sha256ChecksumBase64: "AAAA",
          objectLockMode: "COMPLIANCE" as const,
          retainUntilDate: "2027-03-30T08:00:00.000Z",
          retentionDays: 90,
          kmsEncryptionKeyId: "sym-sse-k1",
          verifiedAt: issuedAt,
          verifiedReadbackBytes: 512,
        },
        witnessReceipt: { ...unsignedWitness, signature: witSig },
      },
      checkpoint_key_history: trustStore.checkpoint_keys,
      witness_key_history: trustStore.witness_keys,
      trust: {
        bootstrap_required: true as const,
        root_fingerprint_sha256: null,
        trust_store_version: 1,
        note: "Supply trust store out-of-band.",
      },
      limitations: [],
    };
    const manifestDigest = await sha256Hex(unsignedBundle);
    const fullBundle = {
      ...unsignedBundle,
      manifest: {
        algorithm: "SHA-256" as const,
        canonicalization: "handrail.canonical-json.v1" as const,
        digest: manifestDigest,
      },
    } as unknown as EvidenceBundleV2;

    // 1. Anchored v2 bundle + valid trust store -> VERIFIED_ANCHORED!
    const okRes = await verifyEvidenceBundleInBrowser(JSON.stringify(fullBundle), {
      trustStoreJson: JSON.stringify(trustStore),
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.overallStatus).toBe("VERIFIED_ANCHORED");
    expect(okRes.checkpointStatus).toBe("anchored");
    expect(okRes.trustStoreVerified).toBe(true);
    expect(okRes.witnessVerified).toBe(true);

    // 2. Anchored v2 bundle WITHOUT trust store -> UNTRUSTED_KEY_BOOTSTRAP!
    const noTrustRes = await verifyEvidenceBundleInBrowser(JSON.stringify(fullBundle));
    expect(noTrustRes.ok).toBe(false);
    expect(noTrustRes.overallStatus).toBe("UNTRUSTED_KEY_BOOTSTRAP");

    // 3. Tampered manifest -> INVALID!
    const badManifest = { ...fullBundle, proposal: { ...fullBundle.proposal, status: "APPLIED" } };
    const badRes = await verifyEvidenceBundleInBrowser(JSON.stringify(badManifest), {
      trustStoreJson: JSON.stringify(trustStore),
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.manifestStatus).toBe("invalid");
  });
});
