import type { FastifyInstance } from "fastify";
import { assertHumanPermission } from "@handrail/contracts";
import type { ControlPlaneRouteContext } from "./context.js";

export function registerAgentRunRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, requireAgent, requireHuman, requireCsrf } = ctx;

  // ---------------------------------------------------------------------------
  // Durable Agent Runs API (Machine #2 — ADR-011)
  // ---------------------------------------------------------------------------
  app.post("/v1/agent-runs", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const run = await opts.service.createAgentRun(agent, req.body);
    return reply.code(201).send({ run });
  });

  app.get("/v1/agent-runs", async (req) => {
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.min(200, Math.max(1, Number.parseInt(q.limit, 10) || 50)) : 50;
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      const runs = await opts.service.listAgentRuns(agent.tenantId, limit, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { runs };
    }
    const human = await requireHuman(req);
    const runs = await opts.service.listAgentRuns(human.tenantId, limit);
    return { runs };
  });

  app.get("/v1/agent-runs/:id", async (req) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      return opts.service.getAgentRunDetails(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
    }
    const human = await requireHuman(req);
    return opts.service.getAgentRunDetails(human.tenantId, id);
  });

  app.post("/v1/agent-runs/:id/pause", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      const run = await opts.service.pauseAgentRun(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { run };
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    assertHumanPermission(human.roles ?? [human.role], "agent_runs.manage", "pause agent runs");
    const run = await opts.service.pauseAgentRun(human.tenantId, id);
    return { run };
  });

  app.post("/v1/agent-runs/:id/resume", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      const run = await opts.service.resumeAgentRun(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { run };
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    assertHumanPermission(human.roles ?? [human.role], "agent_runs.manage", "resume agent runs");
    const run = await opts.service.resumeAgentRun(human.tenantId, id);
    return { run };
  });

  app.post("/v1/agent-runs/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { reason?: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      const run = await opts.service.cancelAgentRun(agent.tenantId, id, body.reason, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { run };
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    assertHumanPermission(human.roles ?? [human.role], "agent_runs.manage", "cancel agent runs");
    const run = await opts.service.cancelAgentRun(human.tenantId, id, body.reason);
    return { run };
  });

  // ---------------------------------------------------------------------------
  // WP-R3: Fenced Agent-Run Leasing, Step Attempts & Atomic Checkpoint Resume
  // ---------------------------------------------------------------------------
  app.post("/v1/agent-runs/:id/lease/claim", async (req) => {
    const agent = await requireAgent(req, "propose");
    const { id } = req.params as { id: string };
    return opts.service.claimAgentRunLease(agent, id, req.body);
  });

  app.post("/v1/agent-runs/:id/lease/heartbeat", async (req) => {
    const agent = await requireAgent(req, "propose");
    const { id } = req.params as { id: string };
    return opts.service.heartbeatAgentRunLease(agent, id, req.body);
  });

  app.post("/v1/agent-runs/:id/lease/release", async (req) => {
    const agent = await requireAgent(req, "propose");
    const { id } = req.params as { id: string };
    return opts.service.releaseAgentRunLease(agent, id, req.body);
  });

  app.post("/v1/agent-runs/:id/attempts", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const { id } = req.params as { id: string };
    const result = await opts.service.startAgentStepAttempt(agent, id, req.body);
    return reply.code(result.idempotent ? 200 : 201).send(result);
  });

  app.patch("/v1/agent-runs/:id/attempts/:attemptId", async (req) => {
    const agent = await requireAgent(req, "propose");
    const { id, attemptId } = req.params as { id: string; attemptId: string };
    return opts.service.recordAgentStepAttemptOutcome(agent, id, attemptId, req.body);
  });

  app.post("/v1/agent-runs/:id/checkpoints/commit", async (req) => {
    const agent = await requireAgent(req, "propose");
    const { id } = req.params as { id: string };
    return opts.service.commitAgentStepCheckpoint(agent, id, req.body);
  });

  app.post("/v1/agent-runs/:id/recovery/resolve", async (req, reply) => {
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    const { id } = req.params as { id: string };
    return opts.service.resolveAgentRunRecovery(human, id, req.body);
  });

}
