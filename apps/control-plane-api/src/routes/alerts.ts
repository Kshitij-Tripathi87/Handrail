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

function parseOptionalEnvUuid(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  return assertUuidParam(raw.trim(), "environment_id");
}

export function registerAlertRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, requireHuman } = ctx;

  // ---------------------------------------------------------------------------
  // Deterministic Alerts & Rules
  // ---------------------------------------------------------------------------
  app.get("/v1/alerts", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { environment_id?: string };
    const environmentId = parseOptionalEnvUuid(q.environment_id);
    reply.header("cache-control", "private, no-store");
    return opts.service.getAlertsOverview(human, { environmentId });
  });

  app.post(
    "/v1/alerts/rules",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const res = await opts.service.createAlertRule(human, req.body);
      reply.header("cache-control", "private, no-store");
      return reply.code(201).send(res);
    }
  );

  app.patch(
    "/v1/alerts/rules/:id",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      assertUuidParam(id, "alert rule id");
      reply.header("cache-control", "private, no-store");
      return opts.service.updateAlertRule(human, id, req.body);
    }
  );

  app.post(
    "/v1/alerts/evaluate",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const body = (req.body ?? {}) as { environment_id?: string };
      const environmentId = parseOptionalEnvUuid(body.environment_id);
      reply.header("cache-control", "private, no-store");
      return opts.service.evaluateAlertRules(human, { environmentId });
    }
  );

  app.post(
    "/v1/alerts/:id/ack",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      assertUuidParam(id, "alert id");
      reply.header("cache-control", "private, no-store");
      return opts.service.acknowledgeAlert(human, id, req.body);
    }
  );

  app.post(
    "/v1/alerts/:id/silence",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      assertUuidParam(id, "alert id");
      reply.header("cache-control", "private, no-store");
      return opts.service.silenceAlert(human, id, req.body);
    }
  );

  app.post(
    "/v1/alerts/:id/resolve",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      assertUuidParam(id, "alert id");
      reply.header("cache-control", "private, no-store");
      return opts.service.resolveAlert(human, id, req.body);
    }
  );

  // ---------------------------------------------------------------------------
  // Auditable Incidents & Investigation Timelines
  // ---------------------------------------------------------------------------
  app.get("/v1/incidents", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { environment_id?: string };
    const environmentId = parseOptionalEnvUuid(q.environment_id);
    reply.header("cache-control", "private, no-store");
    return opts.service.listIncidents(human, { environmentId });
  });

  app.post(
    "/v1/incidents",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const res = await opts.service.createIncident(human, req.body);
      reply.header("cache-control", "private, no-store");
      return reply.code(201).send(res);
    }
  );

  app.get("/v1/incidents/:id", async (req, reply) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    assertUuidParam(id, "incident id");
    reply.header("cache-control", "private, no-store");
    return opts.service.getIncident(human, id);
  });

  app.patch(
    "/v1/incidents/:id",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      assertUuidParam(id, "incident id");
      reply.header("cache-control", "private, no-store");
      return opts.service.updateIncident(human, id, req.body);
    }
  );

  app.post(
    "/v1/incidents/:id/notes",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req);
      const { id } = req.params as { id: string };
      assertUuidParam(id, "incident id");
      const res = await opts.service.addIncidentNote(human, id, req.body);
      reply.header("cache-control", "private, no-store");
      return reply.code(201).send(res);
    }
  );
}
