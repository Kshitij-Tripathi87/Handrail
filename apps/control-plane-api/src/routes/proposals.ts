import type { FastifyInstance } from "fastify";
import { assertHumanPermission, HandrailError, ProposalState } from "@handrail/contracts";
import type { ControlPlaneRouteContext } from "./context.js";

export function registerProposalRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): void {
  const {
    opts,
    telemetry,
    wakeupHub,
    clockNow,
    requireAgent,
    requireHuman,
    requireCsrf,
    assertTenantMutationRateLimit,
    recordUsageEventSafe,
  } = ctx;

  // ---------------------------------------------------------------------------
  // Northbound Change Proposals API (Handbook §7.3)
  // ---------------------------------------------------------------------------
  app.get("/v1/allowed-actions", async (req) => {
    const agent = await requireAgent(req, "read");
    const q = req.query as { environment?: string };
    if (!q.environment) {
      throw new HandrailError("INVALID_REQUEST", "environment query parameter is required");
    }
    const actions = await opts.service.listAllowedActions(agent, q.environment);
    return { actions };
  });

  app.post("/v1/change-proposals", async (req, reply) => {
    const agent = await requireAgent(req, "propose");
    const idempotencyKey = req.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      throw new HandrailError("INVALID_REQUEST", "Idempotency-Key header is required");
    }

    const nowIso = new Date(clockNow()).toISOString();
    const periodKey = nowIso.slice(0, 7);
    let reservationId: string | null = null;
    const hasDurableBilling = opts.store.hasDurableBillingStorage
      ? opts.store.hasDurableBillingStorage()
      : Boolean(opts.store.sweepExpiredSubscriptionGrace && opts.store.reserveDurableQuota);
    if (hasDurableBilling && opts.store.sweepExpiredSubscriptionGrace && opts.store.reserveDurableQuota) {
      const sub = await opts.store.sweepExpiredSubscriptionGrace(agent.tenantId, nowIso);
      if (sub.read_only_enforced) {
        throw new HandrailError(
          "FORBIDDEN",
          `Organization subscription is in '${sub.state}' read-only state; new proposals are paused while audit evidence remains accessible`
        );
      }
      const reserved = await opts.store.reserveDurableQuota({
        tenantId: agent.tenantId,
        metric: "proposal.submitted",
        periodKey,
        quantity: 1,
        limit: sub.monthly_proposal_quota,
        nowIso,
      });
      if (!reserved.allowed) {
        throw new HandrailError(
          "RATE_LIMITED",
          `Monthly proposal quota (${sub.monthly_proposal_quota}) reached for period ${periodKey}`
        );
      }
      reservationId = reserved.reservation?.id ?? null;
    }

    let res: Awaited<ReturnType<typeof opts.service.createChangeProposal>>;
    try {
      res = await opts.service.createChangeProposal(agent, idempotencyKey, req.body);
    } catch (err) {
      if (reservationId && opts.store.releaseDurableQuota) {
        await opts.store
          .releaseDurableQuota({ tenantId: agent.tenantId, reservationId, nowIso: new Date(clockNow()).toISOString() })
          .catch(() => undefined);
      }
      throw err;
    }

    if (res.duplicate) {
      if (reservationId && opts.store.releaseDurableQuota) {
        await opts.store
          .releaseDurableQuota({ tenantId: agent.tenantId, reservationId, nowIso: new Date(clockNow()).toISOString() })
          .catch(() => undefined);
      }
    } else {
      if (reservationId && opts.store.settleDurableQuota) {
        await opts.store
          .settleDurableQuota({
            tenantId: agent.tenantId,
            reservationId,
            actualQuantity: 1,
            nowIso: new Date(clockNow()).toISOString(),
          })
          .catch(() => undefined);
      }
      telemetry.inc("handrail_proposals_submitted_total");
      wakeupHub.notify(res.proposal.tenant_id, res.proposal.environment_id);
      await recordUsageEventSafe({
        tenantId: res.proposal.tenant_id,
        idempotencyKey: `proposal:${res.proposal.id}`,
        eventType: "proposal.submitted",
        eventTime: res.proposal.created_at,
        source: "control-plane-api",
        dimensions: { mode: res.proposal.mode, action_name: res.proposal.action_name },
      });
    }
    return reply.code(res.duplicate ? 200 : 202).send({
      proposal_id: res.proposal.id,
      status: res.proposal.status,
      request_digest: res.proposal.request_digest,
      duplicate: res.duplicate,
    });
  });

  app.get("/v1/change-proposals", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "proposals.read", "list change proposals");
    const q = req.query as { status?: string; environment_id?: string };
    let status: ProposalState | undefined;
    if (q.status) {
      const parsedStatus = ProposalState.safeParse(q.status);
      if (!parsedStatus.success) {
        throw new HandrailError("INVALID_REQUEST", `Invalid proposal status filter '${q.status}'`);
      }
      status = parsedStatus.data;
    }
    let proposals = await opts.service.listProposals(human.tenantId, status);
    if (q.environment_id && q.environment_id.trim()) {
      const envId = q.environment_id.trim();
      const env = await opts.store.getEnvironmentById(human.tenantId, envId);
      if (!env) {
        throw new HandrailError("NOT_FOUND", `Environment '${envId}' not found`);
      }
      proposals = proposals.filter((p) => p.environment_id === envId);
    }
    return { proposals };
  });

  app.get("/v1/change-proposals/:id", async (req) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      return opts.service.getProposalDetails(agent.tenantId, id, {
        agentId: agent.id,
        environmentId: agent.environmentId,
      });
    }
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "proposals.read", "view proposal details");
    return opts.service.getProposalDetails(human.tenantId, id);
  });

  app.get("/v1/change-proposals/:id/recovery", async (req, reply) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "proposals.read", "view proposal recovery timeline");
    const { id } = req.params as { id: string };
    reply.header("cache-control", "private, no-store");
    return opts.service.getProposalRecoveryDetail(human, id);
  });

  app.get("/v1/change-proposals/:id/events", async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { cursor?: string; limit?: string };
    let tenantId: string;
    let agentScope: { agentId: string; environmentId: string } | undefined;
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "read");
      tenantId = agent.tenantId;
      agentScope = { agentId: agent.id, environmentId: agent.environmentId };
    } else {
      const human = await requireHuman(req);
      assertHumanPermission(human.roles ?? [human.role], "proposals.read", "view proposal audit events");
      tenantId = human.tenantId;
    }
    if (q.cursor !== undefined || q.limit !== undefined) {
      const cursor = q.cursor !== undefined ? Number.parseInt(q.cursor, 10) : undefined;
      const limit = q.limit !== undefined ? Number.parseInt(q.limit, 10) : undefined;
      if ((cursor !== undefined && !Number.isFinite(cursor)) || (limit !== undefined && !Number.isFinite(limit))) {
        throw new HandrailError("INVALID_REQUEST", "cursor and limit must be integers");
      }
      return opts.service.getProposalEventsPage(tenantId, id, cursor, limit, agentScope);
    }
    return opts.service.getProposalEvents(tenantId, id, agentScope);
  });

  app.post("/v1/change-proposals/:id/apply", async (req, reply) => {
    const agent = await requireAgent(req, "apply");
    const { id } = req.params as { id: string };
    const res = await opts.service.requestApply(agent, id);
    wakeupHub.notify(agent.tenantId, agent.environmentId);
    return reply.code(202).send(res);
  });

  app.post("/v1/change-proposals/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (req.headers.authorization?.startsWith("Bearer ")) {
      const agent = await requireAgent(req, "propose");
      return opts.service.cancelProposal(
        { tenantId: agent.tenantId, id: agent.id, role: "agent", environmentId: agent.environmentId },
        id
      );
    }
    await requireCsrf(req, reply);
    const human = await requireHuman(req, { requireControlPlaneAdmin: true });
    assertHumanPermission(human.roles ?? [human.role], "proposals.reconcile", "cancel proposals as an administrator");
    return opts.service.cancelProposal({ tenantId: human.tenantId, id: human.id, role: "security_admin" }, id);
  });

  app.post(
    "/v1/change-proposals/:id/approve",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      await assertTenantMutationRateLimit(human.tenantId, `approve:${human.id}`, 30, 0.5);
      const { id } = req.params as { id: string };
      const res = await opts.service.approveProposal(human, id, req.body);
      telemetry.inc("handrail_proposals_approved_total");
      await recordUsageEventSafe({
        tenantId: human.tenantId,
        idempotencyKey: `approval:${res.artifact_id}`,
        eventType: "approval.task_created",
        eventTime: new Date(clockNow()).toISOString(),
        source: "control-plane-api",
        dimensions: { proposal_id: id },
      });
      return res;
    }
  );

  app.post(
    "/v1/change-proposals/:id/reject",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      await assertTenantMutationRateLimit(human.tenantId, `reject:${human.id}`, 30, 0.5);
      const { id } = req.params as { id: string };
      const res = await opts.service.rejectProposal(human, id, req.body);
      telemetry.inc("handrail_proposals_rejected_total");
      return res;
    }
  );

  app.post(
    "/v1/change-proposals/:id/undo",
    { preHandler: app.csrfProtection },
    async (req, reply) => {
      const human = await requireHuman(req, { requireWriteAuthority: true });
      await assertTenantMutationRateLimit(human.tenantId, `undo:${human.id}`, 20, 0.25);
      const { id } = req.params as { id: string };
      const res = await opts.service.requestUndo(human, id, req.body);
      telemetry.inc("handrail_undo_requested_total");
      const detail = await opts.service.getProposalDetails(human.tenantId, id);
      wakeupHub.notify(human.tenantId, detail.proposal.environment_id);
      return reply.code(202).send(res);
    }
  );

  app.post(
    "/v1/change-proposals/:id/reconcile",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      const { id } = req.params as { id: string };
      return opts.service.reconcileProposal(human, id, req.body);
    }
  );

}
