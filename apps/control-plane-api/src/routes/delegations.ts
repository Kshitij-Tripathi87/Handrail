import type { FastifyInstance } from "fastify";
import { HandrailError } from "@handrail/contracts";
import { hasAuthenticatedHumanRole } from "@handrail/proposal-domain";
import type { ControlPlaneRouteContext } from "./context.js";

export function registerDelegationRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, requireAgent, requireHuman, requireCsrf } = ctx;

  // ---------------------------------------------------------------------------
  // Attenuated Sub-Agent Delegations API (Phase 3)
  // ---------------------------------------------------------------------------
  app.post("/v1/agents/delegations", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const res = await opts.service.createDelegation(agent, req.body);
    return reply.code(201).send(res);
  });

  app.get("/v1/agents/delegations", async (req) => {
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      const delegations = await opts.service.listDelegations(agent.tenantId, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
      return { delegations };
    }
    const human = await requireHuman(req);
    const delegations = await opts.service.listDelegations(human.tenantId);
    return { delegations };
  });

  app.post("/v1/agents/delegations/:id/revoke", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      return opts.service.revokeDelegation(agent.tenantId, id, agent);
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    if (!hasAuthenticatedHumanRole(human, "security_admin", "org_owner")) {
      throw new HandrailError("FORBIDDEN", "Only security_admin or org_owner can revoke delegations");
    }
    return opts.service.revokeDelegation(human.tenantId, id);
  });

}
