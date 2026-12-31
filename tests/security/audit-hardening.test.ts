import { afterEach, describe, expect, it } from "vitest";
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign } from "node:crypto";
import { canonicalizeJson } from "@handrail/contracts";
import { QuotaReservationManager, SubscriptionManager, MockBillingProvider } from "@handrail/billing";
import { verifyMcpAccessToken } from "@handrail/mcp-server";
import {
  canonicalizeJsonOffline,
  sha256Offline,
  verifyOfflineBundle,
  verifySignedProbeReceipt,
} from "@handrail/verify";
import { createFullPilotHarness, type FullPilotHarness } from "../support/integration-harness.js";

describe("Audit Hardening Security & Bug Regressions", () => {
  let h: FullPilotHarness | null = null;

  afterEach(async () => {
    if (h) {
      await h.cleanup();
      h = null;
    }
  });

  it("blocks Object.prototype static-token bypass (toString/constructor) on Edge API and MCP OAuth", async () => {
    h = await createFullPilotHarness("audit-proto-bypass");

    for (const protoKey of ["toString", "constructor", "valueOf", "__proto__"]) {
      const edgeRes = await h.app.inject({
        method: "GET",
        url: "/edge/v1/keys",
        headers: { authorization: `Bearer ${protoKey}` },
      });
      expect(edgeRes.statusCode).toBe(401);

      const mcpAuth = verifyMcpAccessToken(protoKey, "handrail:read", {
        expectedResource: "https://mcp.handrail.test",
        authorizationServers: ["https://idp.handrail.test"],
        now: () => h!.clock.nowDate(),
        staticTokens: {
          "real-static-token": {
            sub: "agent-1",
            aud: "https://mcp.handrail.test",
            scopes: ["handrail:read"],
            expiresAtMs: h.clock.nowMs() + 60_000,
          },
        },
      });
      expect(mcpAuth.ok).toBe(false);
    }
  });

  it("blocks compromised Edge policy_decision ALLOW forgery, missing lease_token, and lease replay", async () => {
    h = await createFullPilotHarness("audit-edge-forgery");

    const proposeRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "k-edge-forge-1" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "live",
      },
    });
    expect(proposeRes.statusCode).toBe(202);
    const { proposal_id } = proposeRes.json() as { proposal_id: string };

    const claimed = await h.service.edgeClaimWork(h.tenantAId, h.stagingEnvId, "edge-1");
    expect(claimed).not.toBeNull();

    // Missing lease_token must fail closed with STATE_CONFLICT (409)
    await expect(
      h.service.edgeCompleteWork(
        h.tenantAId,
        {
          lease_id: claimed!.lease_id,
          epoch: claimed!.epoch,
          proposal_id,
          task_type: "PREVIEW",
          outcome: "PREVIEW_OK",
          row_count: 1,
          target_set_digest: createHash("sha256").update("cus_101").digest("hex"),
          preview_digest: createHash("sha256").update("preview-1").digest("hex"),
          policy_decision: "ALLOW",
          redacted_diff: [
            {
              before: { customer_id: "cus_101", support_tier: "standard" },
              after: { customer_id: "cus_101", support_tier: "priority" },
              redacted_columns: ["email", "phone", "payment_reference"],
            },
          ],
        },
        { edgeId: "edge-1", environmentId: h.stagingEnvId, shadowOnly: false }
      )
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });

    // Cross-environment Edge completion attempt must fail with FORBIDDEN (403)
    await expect(
      h.service.edgeCompleteWork(
        h.tenantAId,
        {
          lease_id: claimed!.lease_id,
          lease_token: claimed!.lease_token,
          epoch: claimed!.epoch,
          proposal_id,
          task_type: "PREVIEW",
          outcome: "PREVIEW_OK",
          row_count: 1,
        },
        { edgeId: "edge-other", environmentId: h.prodEnvId, shadowOnly: false }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Compromised Edge sends policy_decision: "ALLOW" while CP policy requires approval -> MUST land in PENDING_REVIEW
    await h.service.edgeCompleteWork(
      h.tenantAId,
      {
        lease_id: claimed!.lease_id,
        lease_token: claimed!.lease_token,
        epoch: claimed!.epoch,
        proposal_id,
        task_type: "PREVIEW",
        outcome: "PREVIEW_OK",
        row_count: 1,
        target_set_digest: createHash("sha256").update("cus_101").digest("hex"),
        preview_digest: createHash("sha256").update("preview-1").digest("hex"),
        policy_decision: "ALLOW",
        redacted_diff: [
          {
            before: { customer_id: "cus_101", support_tier: "standard" },
            after: { customer_id: "cus_101", support_tier: "priority" },
            redacted_columns: ["email", "phone", "payment_reference"],
          },
        ],
      },
      { edgeId: "edge-1", environmentId: h.stagingEnvId, shadowOnly: false }
    );

    const detail = await h.service.getProposalDetails(h.tenantAId, proposal_id);
    expect(detail.proposal.status).toBe("PENDING_REVIEW");
    expect(detail.approval).toBeNull();

    // Replaying an already completed lease with a CONFLICTING payload must fail with IDEMPOTENCY_CONFLICT (409)
    await expect(
      h.service.edgeCompleteWork(
        h.tenantAId,
        {
          lease_id: claimed!.lease_id,
          lease_token: claimed!.lease_token,
          epoch: claimed!.epoch,
          proposal_id,
          task_type: "PREVIEW",
          outcome: "PREVIEW_OK",
          row_count: 1,
        },
        { edgeId: "edge-1", environmentId: h.stagingEnvId, shadowOnly: false }
      )
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });

    // Replaying the EXACT same completed payload must return idempotently (lost HTTP ack recovery)
    const idemReplay = await h.service.edgeCompleteWork(
      h.tenantAId,
      {
        lease_id: claimed!.lease_id,
        lease_token: claimed!.lease_token,
        epoch: claimed!.epoch,
        proposal_id,
        task_type: "PREVIEW",
        outcome: "PREVIEW_OK",
        row_count: 1,
        target_set_digest: createHash("sha256").update("cus_101").digest("hex"),
        preview_digest: createHash("sha256").update("preview-1").digest("hex"),
        policy_decision: "ALLOW",
        redacted_diff: [
          {
            before: { customer_id: "cus_101", support_tier: "standard" },
            after: { customer_id: "cus_101", support_tier: "priority" },
            redacted_columns: ["email", "phone", "payment_reference"],
          },
        ],
      },
      { edgeId: "edge-1", environmentId: h.stagingEnvId, shadowOnly: false }
    );
    expect(idemReplay.idempotent_replay).toBe(true);
  });

  it("enforces shadow_only Edge credentials on write-enabled environments and allows repeated bundle refreshes", async () => {
    h = await createFullPilotHarness("audit-shadow-edge");

    // Repeated periodic refreshBundle() at same bundle_version with advancing clock must NOT self-brick
    await h.edge.refreshBundle();
    h.clock.advanceByMs(65_000);
    await expect(h.edge.refreshBundle()).resolves.toMatchObject({ bundle_version: 1 });

    // Enroll a shadow_only=true Edge on the write-enabled staging environment
    const admin = await h.loginAndCsrf("sec_admin");
    const enrollRes = await h.app.inject({
      method: "POST",
      url: `/v1/environments/${h.stagingEnvId}/edges/enroll`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { edge_name: "edge-shadow-observer", shadow_only: true },
    });
    expect(enrollRes.statusCode).toBe(201);
    const { token: shadowEdgeToken } = enrollRes.json() as { token: string };

    // Propose, preview, approve, and queue APPLY on staging
    const propRes = await h.app.inject({
      method: "POST",
      url: "/v1/change-proposals",
      headers: { authorization: `Bearer ${h.agentToken}`, "idempotency-key": "k-shadow-cred" },
      payload: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        mode: "live",
      },
    });
    const { proposal_id } = propRes.json() as { proposal_id: string };
    await h.edge.pollOnce();

    const reviewer = await h.loginAndCsrf("reviewer");
    const det = (
      await h.app.inject({
        method: "GET",
        url: `/v1/change-proposals/${proposal_id}`,
        headers: { cookie: reviewer.cookieHeader },
      })
    ).json();
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/approve`,
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: { preview_digest: det.proposal.preview_digest, policy_version: det.proposal.policy_version },
    });
    await h.app.inject({
      method: "POST",
      url: `/v1/change-proposals/${proposal_id}/apply`,
      headers: { authorization: `Bearer ${h.agentToken}` },
    });

    // Shadow-only Edge MUST receive 204 (cannot claim APPLY outbox task)
    const shadowClaim = await h.app.inject({
      method: "POST",
      url: "/edge/v1/work/claim",
      headers: { authorization: `Bearer ${shadowEdgeToken}` },
      payload: { lease_ttl_ms: 30_000 },
    });
    expect(shadowClaim.statusCode).toBe(204);
  });

  it("enforces session-bound CSRF tokens (cross-user replay fails) and CSRF on POST /auth/logout", async () => {
    h = await createFullPilotHarness("audit-csrf-binding");

    const reviewer = await h.loginAndCsrf("reviewer");
    const admin = await h.loginAndCsrf("sec_admin");

    // Cross-session CSRF replay: admin's CSRF token paired with reviewer's session cookie must fail (403)
    const crossLogout = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(crossLogout.statusCode).toBe(403);

    // Missing CSRF on /auth/logout must fail (403)
    const noCsrfLogout = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: reviewer.cookieHeader },
      payload: {},
    });
    expect(noCsrfLogout.statusCode).toBe(403);

    // Valid session-bound CSRF on /auth/logout succeeds (200)
    const okLogout = await h.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: reviewer.cookieHeader, "x-csrf-token": reviewer.csrfToken },
      payload: {},
    });
    expect(okLogout.statusCode).toBe(200);
  });

  it("preserves Date precision in canonical JSON, enforces billing quota/dispute invariants, and hardens offline verification & model normalizer", () => {
    // Date canonicalization (prevents PG updated_at Date -> "{}" collision)
    const d1 = new Date("2026-12-27T10:00:00.000Z");
    const d2 = new Date("2026-12-27T10:00:01.000Z");
    expect(canonicalizeJson({ updated_at: d1 })).toBe('{"updated_at":"2026-12-27T10:00:00.000Z"}');
    expect(canonicalizeJson({ updated_at: d1 })).not.toBe(canonicalizeJson({ updated_at: d2 }));
    expect(canonicalizeJsonOffline({ updated_at: d1 })).toBe(canonicalizeJson({ updated_at: d1 }));

    // Billing quota settle cannot exceed reserved quantity
    const quotas = new QuotaReservationManager();
    const res = quotas.reserve({
      tenantId: "t1",
      metric: "proposal.submitted",
      periodKey: "2026-12",
      quantity: 5,
      limit: 10,
    });
    expect(res.allowed).toBe(true);
    expect(() => quotas.settle("t1", res.reservation!.id, 50)).toThrow(/exceed reserved quantity/i);

    // Billing disputed subscription cannot be silently resurrected by payment.succeeded
    const nowMs = Date.parse("2026-12-27T10:00:00.000Z");
    const subs = new SubscriptionManager(() => new Date(nowMs));
    const secret = randomBytes(24).toString("hex");
    const provider = new MockBillingProvider(secret, 300_000, () => new Date(nowMs));
    subs.registerProvider(provider);
    const send = (payload: Record<string, unknown>) => {
      const rawBody = JSON.stringify(payload);
      const ts = Math.floor(nowMs / 1000);
      return subs.processWebhook("mock", {
        rawBody,
        headers: {
          "X-Handrail-Billing-Signature": provider.signPayload(rawBody, ts),
          "X-Handrail-Billing-Timestamp": String(ts),
        },
      });
    };
    const disputeTenantId = randomUUID();
    send({
      provider: "mock",
      provider_event_id: "evt-dispute-1",
      event_type: "charge.disputed",
      tenant_id: disputeTenantId,
      occurred_at: new Date(nowMs).toISOString(),
    });
    expect(() =>
      send({
        provider: "mock",
        provider_event_id: "evt-resurrect-1",
        event_type: "payment.succeeded",
        tenant_id: disputeTenantId,
        occurred_at: new Date(nowMs).toISOString(),
      })
    ).toThrow(/dispute/i);

    // Offline verifier: approval_artifact requires trusted keys; checkpoint requires HMAC secret; probe receipt checks trustedKeys
    const kpTrusted = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const kpAttacker = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const missingKeysRes = verifyOfflineBundle({
      bundle: {
        events: [],
        linkage: [
          {
            proposal_id: "p1",
            request_digest: "d1",
            approval_artifact: {
              proposal_id: "p1",
              proposal_digest: "d1",
              kid: "k1",
              signature: "forged",
            },
          },
        ],
      },
    });
    expect(missingKeysRes.ok).toBe(false);

    const cpSecret = randomBytes(16).toString("hex");
    const cpWithoutSecret = verifyOfflineBundle({
      bundle: { events: [] },
      checkpoints: [
        {
          aggregate_id: "missing-agg",
          lastSeq: 1,
          lastEventDigest: "abc",
          hmac: createHmac("sha256", cpSecret).update("1:abc").digest("hex"),
        },
      ],
    });
    expect(cpWithoutSecret.ok).toBe(false);

    const core = { schema_version: 1, probe_id: "p-attack", passed: true, checks: [] };
    const unsigned = {
      ...core,
      receipt_digest: sha256Offline(core),
      kid: "probe-k1",
      public_key_pem: kpAttacker.publicKey,
    };
    const forgedReceipt = {
      ...unsigned,
      signature: cryptoSign(null, Buffer.from(canonicalizeJsonOffline(unsigned), "utf8"), kpAttacker.privateKey).toString(
        "base64url"
      ),
    };
    const untrustedCheck = verifySignedProbeReceipt(forgedReceipt);
    expect(untrustedCheck.ok).toBe(true);
    expect(untrustedCheck.self_signed_untrusted).toBe(true);

    const pinnedCheck = verifySignedProbeReceipt(forgedReceipt, [
      { kid: "probe-k1", public_key_pem: kpTrusted.publicKey, status: "active" },
    ]);
    expect(pinnedCheck.ok).toBe(false);
  });
});
