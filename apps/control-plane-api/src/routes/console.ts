import type { FastifyInstance } from "fastify";
import { HandrailError } from "@handrail/contracts";
import type { ControlPlaneRouteContext } from "./context.js";

const ENV_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

function parseOptionalEnvId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !ENV_ID_REGEX.test(raw.trim())) {
    throw new HandrailError("INVALID_REQUEST", "Invalid environment_id query parameter");
  }
  return raw.trim();
}

export function registerConsoleRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, requireHuman } = ctx;

  app.get("/v1/console/overview", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as {
      range?: string;
      from?: string;
      to?: string;
      environment_id?: string;
    };
    const environmentId = parseOptionalEnvId(q.environment_id);
    reply.header("cache-control", "private, no-store");
    return opts.service.getConsoleOverview(human, {
      range: typeof q.range === "string" && q.range.trim() ? q.range.trim() : undefined,
      from: typeof q.from === "string" && q.from.trim() ? q.from.trim() : undefined,
      to: typeof q.to === "string" && q.to.trim() ? q.to.trim() : undefined,
      environmentId,
    });
  });

  app.get("/v1/console/attention", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { environment_id?: string };
    const environmentId = parseOptionalEnvId(q.environment_id);
    reply.header("cache-control", "private, no-store");
    return opts.service.getConsoleAttention(human, { environmentId });
  });

  app.get("/v1/console/recovery", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as { environment_id?: string };
    const environmentId = parseOptionalEnvId(q.environment_id);
    reply.header("cache-control", "private, no-store");
    return opts.service.getConsoleRecoverySummary(human, {
      environmentId,
      g7CustomerWritesEnabled: Boolean(opts.oidc?.allowProductionApprovals),
    });
  });

  app.get("/v1/activity", async (req, reply) => {
    const human = await requireHuman(req);
    const q = req.query as {
      environment_id?: string;
      from?: string;
      to?: string;
      event_type?: string;
      q?: string;
      cursor?: string;
      limit?: string;
    };
    const environmentId = parseOptionalEnvId(q.environment_id);
    let cursor: number | undefined;
    let limit: number | undefined;
    if (q.cursor !== undefined && q.cursor !== "") {
      cursor = Number.parseInt(q.cursor, 10);
      if (!Number.isFinite(cursor) || cursor < 0) {
        throw new HandrailError("INVALID_REQUEST", "cursor must be a non-negative integer");
      }
    }
    if (q.limit !== undefined && q.limit !== "") {
      limit = Number.parseInt(q.limit, 10);
      if (!Number.isFinite(limit) || limit < 1 || limit > 200) {
        throw new HandrailError("INVALID_REQUEST", "limit must be an integer between 1 and 200");
      }
    }
    reply.header("cache-control", "private, no-store");
    return opts.service.listActivity(human, {
      environmentId,
      from: typeof q.from === "string" && q.from.trim() ? q.from.trim() : undefined,
      to: typeof q.to === "string" && q.to.trim() ? q.to.trim() : undefined,
      eventType: typeof q.event_type === "string" && q.event_type.trim() ? q.event_type.trim() : undefined,
      q: typeof q.q === "string" ? q.q.slice(0, 256) : undefined,
      cursor,
      limit,
    });
  });
}
