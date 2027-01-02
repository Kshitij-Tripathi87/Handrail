import type { FastifyInstance } from "fastify";
import { assertHumanPermission, HandrailError } from "@handrail/contracts";
import type { ControlPlaneRouteContext } from "./context.js";

export function registerOperationsRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, telemetry, wakeupHub, clockNow, requireHuman, assertTenantMutationRateLimit } = ctx;

  // ---------------------------------------------------------------------------
  // Dead-Letter Outbox Inspection & Replay
  // ---------------------------------------------------------------------------
  app.get("/v1/outbox/dead-letter", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "outbox.read", "inspect dead-letter outbox tasks");
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.min(200, Math.max(1, Number.parseInt(q.limit, 10) || 100)) : 100;
    const tasks = await opts.service.listDeadLetterOutbox(human, limit);
    return { tasks };
  });

  app.post(
    "/v1/outbox/dead-letter/:id/replay",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      assertHumanPermission(human.roles ?? [human.role], "outbox.replay", "replay dead-letter outbox tasks");
      await assertTenantMutationRateLimit(human.tenantId, `outbox_replay:${human.id}`, 20, 0.25);
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { reason?: string };
      const res = await opts.service.replayDeadLetterOutbox(human, id, body.reason ?? "");
      wakeupHub.notify(res.replayed_task.tenant_id, res.replayed_task.environment_id);
      return reply.code(202).send(res);
    }
  );

  app.get("/v1/policies/:id/versions", async (req, reply) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "policies.read", "view policy versions");
    const { id } = req.params as { id: string };
    if (!id || id.length > 128 || !/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new HandrailError("INVALID_REQUEST", "Invalid environment identifier");
    }
    reply.header("cache-control", "private, no-store");
    return opts.service.listPolicyVersions(human, id);
  });

  app.post(
    "/v1/policies/:id/publish",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `policy_publish:${human.id}`, 20, 0.25);
      const { id } = req.params as { id: string };
      return opts.service.publishPolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/policies/:id/simulate",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req);
      assertHumanPermission(human.roles ?? [human.role], "policies.simulate", "simulate policy evaluation");
      const { id } = req.params as { id: string };
      return opts.service.simulatePolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/environments/:id/kill-switch",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `kill_switch:${human.id}`, 20, 0.25);
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { active?: boolean; reason?: string };
      if (typeof body.active !== "boolean") {
        throw new HandrailError("INVALID_REQUEST", "Boolean 'active' field is required");
      }
      const res = await opts.service.setKillSwitch(human, id, body.active, body.reason ?? "");
      if (body.active) telemetry.inc("handrail_kill_switch_activations_total");
      return res;
    }
  );

  app.get("/v1/environments", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "environments.read", "list environments");
    return opts.service.listEnvironmentsWithEdges(human.tenantId);
  });

  app.post(
    "/v1/environments",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `env_admin:${human.id}`, 20, 0.25);
      const allowWriteEnabled =
        process.env.NODE_ENV !== "production" || Boolean(opts.oidc?.allowProductionApprovals);
      const res = await opts.service.createEnvironment(human, req.body, { allowWriteEnabled });
      return reply.code(201).send(res);
    }
  );

  app.post(
    "/v1/environments/:id/edges/enroll",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `edge_admin:${human.id}`, 20, 0.25);
      const { id } = req.params as { id: string };
      const res = await opts.service.enrollEdge(human, id, req.body);
      return reply.code(201).send(res);
    }
  );

  app.get("/v1/edges", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "edges.read", "list Edge gateways and credentials");
    return opts.service.listEdges(human);
  });

  app.post(
    "/v1/edges/:id/revoke",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `edge_admin:${human.id}`, 20, 0.25);
      const { id } = req.params as { id: string };
      return opts.service.revokeEdge(human, id, req.body);
    }
  );

  app.post(
    "/v1/webhooks/subscriptions",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const body = (req.body ?? {}) as { url?: string; secret?: string };
      if (!body.url || !body.secret) {
        throw new HandrailError("INVALID_REQUEST", "url and secret are required");
      }
      return opts.service.registerWebhook(human, body.url, body.secret);
    }
  );

  app.get("/v1/audit/exports", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { format?: string; forensic?: string };
    const fmt = q.format === "csv" ? "csv" : "jsonl";
    const forensicRequested = q.forensic === "true" || q.forensic === "1";
    const exported = await opts.service.exportAudit(human, fmt);
    if (!exported.chain_verified && !forensicRequested) {
      throw new HandrailError(
        "STATE_CONFLICT",
        "Audit export blocked: persisted event hash chain failed integrity verification. Re-request with ?forensic=true to retrieve an explicit invalid forensic bundle.",
        { broken_aggregates: exported.broken_aggregates }
      );
    }
    reply
      .header("x-handrail-chain-verified", String(exported.chain_verified))
      .header("x-handrail-broken-aggregates", String(exported.broken_aggregates.length))
      .header("x-handrail-export-sha256", exported.export_sha256)
      .header("x-handrail-evidence-protocols", exported.protocols.join(",") || "none")
      .header("x-handrail-checkpoint-status", "not_anchored");
    if (!exported.chain_verified && forensicRequested) {
      reply.header("x-handrail-forensic-export", "true");
      return reply.type("application/json").send({
        integrity_status: "INVALID_FORENSIC_ONLY",
        chain_verified: false,
        broken_aggregates: exported.broken_aggregates,
        chain_summary: exported.chainSummary,
        protocols: exported.protocols,
        checkpoint_status: "not_anchored",
        export_sha256: exported.export_sha256,
        limitations: exported.limitations,
        events: exported.events,
      });
    }
    return reply.type(exported.contentType).send(exported.body);
  });

  app.get("/v1/evidence/keys", async (req, reply) => {
    const human = await requireHuman(req);
    reply.header("cache-control", "private, no-store");
    return opts.service.listEvidenceKeyHistory(human);
  });

  app.get("/v1/evidence/status", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { proposal_ids?: string };
    if (typeof q.proposal_ids !== "string" || q.proposal_ids.trim().length === 0) {
      throw new HandrailError("INVALID_REQUEST", "proposal_ids query parameter is required (comma-separated, max 50)");
    }
    if (q.proposal_ids.length > 2000) {
      throw new HandrailError("INVALID_REQUEST", "proposal_ids query parameter exceeds maximum length (2000 chars)");
    }
    const ids = q.proposal_ids.split(",").map((s) => s.trim()).filter(Boolean);
    reply.header("cache-control", "private, no-store");
    return opts.service.getEvidenceStatusBatch(human, ids);
  });

  app.get("/v1/change-proposals/:id/evidence-bundle", async (req, reply) => {
    const startedMs = clockNow();
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    if (!id || id.length > 128 || !/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new HandrailError("INVALID_REQUEST", "Invalid proposal identifier");
    }

    const q = req.query as { forensic?: string };
    const forensicRequested = q.forensic === "true" || q.forensic === "1";

    // Bounded per-human export rate limit (60-request burst, 1 req/s refill = 60/60s)
    const rl = await opts.store.consumeRateLimit({
      tenantId: human.tenantId,
      bucketKey: `evidence_export:${human.id}`,
      capacity: 60,
      refillPerSecond: 1,
      cost: 1,
      nowMs: startedMs,
    });
    if (!rl.allowed) {
      telemetry.incLabeled("handrail_evidence_bundle_export_total", { result_class: "rate_limited" }, 1);
      throw new HandrailError("RATE_LIMITED", "Evidence bundle export rate limit exceeded; retry shortly");
    }

    try {
      const exported = await opts.service.exportProposalEvidenceBundle(human, id, {
        forensic: forensicRequested,
      });
      const resultClass = exported.forensic
        ? "forensic_invalid"
        : exported.bundle.anchor_status === "ANCHORED"
          ? "anchored"
          : "valid_unanchored";
      telemetry.incLabeled("handrail_evidence_bundle_export_total", { result_class: resultClass }, 1);
      if (!exported.chain_verified) {
        telemetry.inc("handrail_evidence_chain_invalid_total", 1);
      }
      telemetry.observeHistogram(
        "handrail_evidence_bundle_export_duration_ms",
        Math.max(0, clockNow() - startedMs)
      );

      reply
        .header("cache-control", "private, no-store")
        .header("content-disposition", `attachment; filename="handrail-evidence-${id}.json"`)
        .header("x-handrail-bundle-schema", "2")
        .header("x-handrail-chain-verified", String(exported.chain_verified))
        .header("x-handrail-anchor-status", exported.bundle.anchor_status)
        .header("x-handrail-export-sha256", exported.bundle.manifest.digest);
      if (exported.forensic) {
        reply.header("x-handrail-forensic-export", "true");
      }
      return reply.type("application/json").send(exported.bundle);
    } catch (err) {
      if (err instanceof HandrailError && err.code === "STATE_CONFLICT") {
        telemetry.inc("handrail_evidence_chain_invalid_total", 1);
        telemetry.incLabeled("handrail_evidence_bundle_export_total", { result_class: "blocked_corrupt_chain" }, 1);
      } else {
        telemetry.incLabeled("handrail_evidence_bundle_export_total", { result_class: "error" }, 1);
      }
      throw err;
    }
  });

  app.get("/v1/agents/whoami", async (req) => {
    const agent = await ctx.requireAgent(req, "read");
    const env = await opts.store.getEnvironmentById(agent.tenantId, agent.environmentId);
    return {
      authenticated: true,
      agent_id: agent.id,
      client_id: agent.clientId,
      tenant_id: agent.tenantId,
      environment_id: agent.environmentId,
      environment_name: env?.name ?? null,
      write_enabled: Boolean(env?.write_enabled),
      scopes: agent.scopes,
      expires_at: agent.expiresAt,
      delegation_id: agent.delegationId ?? null,
      delegation_depth: agent.delegationDepth,
    };
  });

  app.get("/v1/agents", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "agents.read", "list registered agents");
    const agents = await opts.store.listAgents(human.tenantId);
    return {
      agents: agents.map((a) => ({
        id: a.id,
        client_id: a.client_id,
        key_id: a.key_id,
        environment_id: a.environment_id,
        scopes: a.scopes,
        expires_at: a.expires_at,
        revoked_at: a.revoked_at,
      })),
    };
  });

  app.post("/v1/agents", { preHandler: app.csrfProtection }, async (req, reply) => {
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    await assertTenantMutationRateLimit(human.tenantId, `agent_admin:${human.id}`, 30, 0.5);
    const res = await opts.service.registerAgent(human, req.body);
    return reply.code(201).send(res);
  });

  app.post("/v1/agents/:id/revoke", { preHandler: app.csrfProtection }, async (req) => {
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    await assertTenantMutationRateLimit(human.tenantId, `agent_admin:${human.id}`, 30, 0.5);
    const { id } = req.params as { id: string };
    return opts.service.revokeAgent(human, id);
  });

}
