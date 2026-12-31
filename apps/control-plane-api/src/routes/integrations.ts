import type { FastifyInstance } from "fastify";
import { HandrailError } from "@handrail/contracts";
import type { ControlPlaneRouteContext } from "./context.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuidParam(value: string, label: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new HandrailError("INVALID_REQUEST", `Invalid ${label} UUID`);
  }
  return value;
}

export function registerIntegrationRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, requireHuman } = ctx;

  app.get("/v1/integrations", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { environment_id?: string };
    let environmentId: string | undefined;
    if (typeof q.environment_id === "string" && q.environment_id.trim().length > 0) {
      environmentId = assertUuidParam(q.environment_id.trim(), "environment_id");
    }
    reply.header("cache-control", "private, no-store");
    return opts.service.listIntegrations(human, { environmentId });
  });

  app.post(
    "/v1/integrations",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const res = await opts.service.createIntegration(human, req.body);
      reply.header("cache-control", "private, no-store");
      return reply.code(201).send(res);
    }
  );

  app.get("/v1/integrations/:id", async (req, reply) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    assertUuidParam(id, "integration id");
    reply.header("cache-control", "private, no-store");
    return opts.service.getIntegration(human, id);
  });

  app.post(
    "/v1/integrations/:id/test",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      assertUuidParam(id, "integration id");
      reply.header("cache-control", "private, no-store");
      return opts.service.testIntegrationHealth(human, id);
    }
  );

  app.delete(
    "/v1/integrations/:id",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      assertUuidParam(id, "integration id");
      reply.header("cache-control", "private, no-store");
      return opts.service.disconnectIntegration(human, id, req.body);
    }
  );
}
