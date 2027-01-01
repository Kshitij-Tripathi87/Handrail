import type { FastifyInstance } from "fastify";
import { HandrailError } from "@handrail/contracts";
import type { EdgeWorkCompletionPayload } from "@handrail/edge-gateway-core";
import { type ControlPlaneRouteContext, EdgeWorkCompletionSchema } from "./context.js";

export function registerEdgeRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const { opts, wakeupHub, telemetry, clockNow, requireEdge, recordUsageEventSafe } = ctx;

  // ---------------------------------------------------------------------------
  // Edge Gateway Internal Protocol (/edge/v1/*)
  // ---------------------------------------------------------------------------
  app.get("/edge/v1/keys", async (req) => {
    await requireEdge(req);
    return opts.service.edgeGetKeys();
  });

  app.post("/edge/v1/policy-bundles/current", async (req) => {
    const edge = await requireEdge(req);
    return opts.service.edgeFetchBundle(edge.tenantId, edge.environmentId);
  });

  app.post("/edge/v1/heartbeat", async (req) => {
    const edge = await requireEdge(req);
    const body = (req.body ?? {}) as { bundle_version?: unknown };
    const bundleVersion =
      typeof body.bundle_version === "number" &&
      Number.isInteger(body.bundle_version) &&
      body.bundle_version >= 1
        ? body.bundle_version
        : 1;
    return opts.service.edgeHeartbeat({
      edge_id: edge.edgeId,
      tenant_id: edge.tenantId,
      environment_id: edge.environmentId,
      bundle_version: bundleVersion,
    });
  });

  app.post("/edge/v1/work/claim", async (req, reply) => {
    const edge = await requireEdge(req);
    const body = (req.body ?? {}) as { lease_ttl_ms?: number; wait_ms?: number };
    const waitMs = Math.min(25_000, Math.max(0, Number(body.wait_ms ?? 0) || 0));
    const leaseTtlMs =
      body.lease_ttl_ms !== undefined
        ? Math.min(300_000, Math.max(5_000, Number(body.lease_ttl_ms) || 30_000))
        : 30_000;
    const deadline = performance.now() + waitMs;

    const ac = new AbortController();
    const onClose = () => ac.abort();
    req.raw.once("close", onClose);
    try {
      while (true) {
        const assignment = await opts.service.edgeClaimWork(
          edge.tenantId,
          edge.environmentId,
          edge.edgeId,
          leaseTtlMs,
          edge.shadowOnly
        );
        if (assignment) return assignment;
        const remaining = deadline - performance.now();
        if (remaining <= 0 || ac.signal.aborted) {
          return reply.code(204).send();
        }
        await wakeupHub.waitForWakeup(edge.tenantId, edge.environmentId, remaining, ac.signal);
      }
    } finally {
      req.raw.off("close", onClose);
    }
  });

  app.get("/edge/v1/work/stream", async (req, reply) => {
    const edge = await requireEdge(req);
    await opts.service.assertEdgeOrganizationActive(edge.tenantId, "open Edge work stream");
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    let closed = false;
    const safeWrite = (chunk: string) => {
      if (closed || reply.raw.writableEnded || reply.raw.destroyed) return;
      try {
        reply.raw.write(chunk);
      } catch {
        cleanup();
      }
    };

    const unsubscribe = wakeupHub.subscribe(edge.tenantId, edge.environmentId, (payload) => {
      safeWrite(`event: work_available\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    const keepalive = setInterval(() => {
      safeWrite(": ping\n\n");
    }, 15_000);
    keepalive.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      unsubscribe();
    };
    safeWrite(`: connected edge=${edge.edgeId}\n\n`);
    req.raw.once("close", cleanup);
    req.raw.once("error", cleanup);
    reply.raw.once("close", cleanup);
    reply.raw.once("error", cleanup);
  });

  app.post("/edge/v1/tasks/:id/ack", async (req) => {
    const edge = await requireEdge(req);
    const { id } = req.params as { id: string };
    return opts.service.edgeAckTask(edge.tenantId, id, req.body, {
      edgeId: edge.edgeId,
      environmentId: edge.environmentId,
    });
  });

  app.post("/edge/v1/work/complete", async (req) => {
    const edge = await requireEdge(req);
    const parsed = EdgeWorkCompletionSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid Edge completion payload", parsed.error.issues);
    }
    const payload = parsed.data as EdgeWorkCompletionPayload;
    const result = await opts.service.edgeCompleteWork(edge.tenantId, payload, {
      edgeId: edge.edgeId,
      environmentId: edge.environmentId,
      shadowOnly: edge.shadowOnly,
    });
    if (!result.idempotent_replay) {
      if (payload.outcome === "APPLIED") {
        telemetry.inc("handrail_executions_applied_total");
        await recordUsageEventSafe({
          tenantId: edge.tenantId,
          idempotencyKey: `execution:${payload.proposal_id}:${payload.lease_id}`,
          eventType: "execution.verified",
          eventTime: new Date(clockNow()).toISOString(),
          source: "edge-gateway",
          dimensions: { edge_id: edge.edgeId, task_type: payload.task_type },
        });
      } else if (payload.outcome === "STALE") telemetry.inc("handrail_executions_stale_total");
      else if (payload.outcome === "FAILED") telemetry.inc("handrail_executions_failed_total");
      else if (payload.outcome === "UNDONE") telemetry.inc("handrail_undo_completed_total");
      else if (payload.outcome === "UNDO_BLOCKED") telemetry.inc("handrail_undo_blocked_total");
      else if (payload.outcome === "RECONCILIATION_REQUIRED") {
        telemetry.inc("handrail_reconciliation_required_total");
        wakeupHub.notify(edge.tenantId, edge.environmentId);
      }
    }
    return result;
  });

}
