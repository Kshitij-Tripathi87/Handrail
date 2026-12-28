import type { FastifyInstance } from "fastify";
import { HandrailError } from "@handrail/contracts";
import type { ControlPlaneRouteContext } from "./context.js";

export function registerOperationsRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, telemetry, wakeupHub, requireHuman } = ctx;

  // ---------------------------------------------------------------------------
  // Dead-Letter Outbox Inspection & Replay
  // ---------------------------------------------------------------------------
  app.get("/v1/outbox/dead-letter", async (req) => {
    const human = await requireHuman(req);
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
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { reason?: string };
      const res = await opts.service.replayDeadLetterOutbox(human, id, body.reason ?? "");
      wakeupHub.notify(res.replayed_task.tenant_id, res.replayed_task.environment_id);
      return reply.code(202).send(res);
    }
  );

  app.post(
    "/v1/policies/:id/publish",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      return opts.service.publishPolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/policies/:id/simulate",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      return opts.service.simulatePolicy(human, id, req.body);
    }
  );

  app.post(
    "/v1/environments/:id/kill-switch",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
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
    return opts.service.listEnvironmentsWithEdges(human.tenantId);
  });

  app.post(
    "/v1/environments",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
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
      const { id } = req.params as { id: string };
      const res = await opts.service.enrollEdge(human, id, req.body);
      return reply.code(201).send(res);
    }
  );

  app.get("/v1/edges", async (req) => {
    const human = await requireHuman(req);
    return opts.service.listEdges(human);
  });

  app.post(
    "/v1/edges/:id/revoke",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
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
    const q = req.query as { format?: string };
    const fmt = q.format === "csv" ? "csv" : "jsonl";
    const exported = await opts.service.exportAudit(human, fmt);
    return reply.type(exported.contentType).send(exported.body);
  });

  app.get("/v1/agents", async (req) => {
    const human = await requireHuman(req);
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
    const res = await opts.service.registerAgent(human, req.body);
    return reply.code(201).send(res);
  });

  app.post("/v1/agents/:id/revoke", { preHandler: app.csrfProtection }, async (req) => {
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    const { id } = req.params as { id: string };
    return opts.service.revokeAgent(human, id);
  });

}
