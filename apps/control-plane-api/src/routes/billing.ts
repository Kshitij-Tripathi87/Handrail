import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { ControlPlaneRouteContext } from "./context.js";

export async function registerBillingRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): Promise<void> {
  const { opts, clockNow, usageLedger, quotaManager, subscriptionManager, requireHuman } = ctx;

  // ---------------------------------------------------------------------------
  // Metering, Quotas, Subscriptions & Verified Billing Webhooks (Master Plan §8)
  // Commercial state NEVER grants RBAC roles or enables Gate G7 customer writes.
  // ---------------------------------------------------------------------------
  app.get("/v1/organizations/:id/usage", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    const sub = subscriptionManager.sweepExpiredGracePeriods(human.tenantId);
    const plan = subscriptionManager.getPlan(sub.plan_code);
    const periodKey = new Date(clockNow()).toISOString().slice(0, 7);
    const periodStartIso = `${periodKey}-01T00:00:00.000Z`;
    const durableTotals: Record<string, number> = opts.store.summarizeDurableUsage
      ? await opts.store.summarizeDurableUsage(human.tenantId, periodStartIso).catch(() => ({}) as Record<string, number>)
      : {};
    const memTotals = usageLedger.summarizeByTenant(human.tenantId);
    const mergedTotals: Record<string, number> = { ...memTotals };
    for (const [metric, total] of Object.entries(durableTotals)) {
      mergedTotals[metric] = Math.max(mergedTotals[metric] ?? 0, total);
    }
    return {
      tenant_id: human.tenantId,
      period_key: periodKey,
      plan_code: plan.plan_code,
      plan_version: plan.plan_version,
      monthly_proposal_quota: plan.monthly_proposal_quota,
      committed_proposals: Math.max(
        quotaManager.getCommitted(human.tenantId, "proposal.submitted", periodKey),
        mergedTotals["proposal.submitted"] ?? 0
      ),
      totals_by_metric: mergedTotals,
      recent_events: usageLedger.listByTenant(human.tenantId).slice(-50),
      target_writes_authorized: false,
    };
  });

  app.get("/v1/organizations/:id/subscription", async (req) => {
    const human = await requireHuman(req);
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    const subscription = subscriptionManager.sweepExpiredGracePeriods(human.tenantId);
    const plan = subscriptionManager.getPlan(subscription.plan_code);
    const activeHumanSeats = await opts.store.countActiveHumanSeats?.(human.tenantId) ?? null;
    return {
      subscription,
      plan,
      active_human_seats: activeHumanSeats,
      billing_audit: subscriptionManager.listAudit(human.tenantId),
      g7_customer_writes_enabled: Boolean(opts.oidc?.allowProductionApprovals),
    };
  });

  await app.register(async (webhookScope) => {
    webhookScope.removeContentTypeParser("application/json");
    webhookScope.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
      done(null, body);
    });
    webhookScope.post("/v1/billing/webhooks/:provider", async (req) => {
      const { provider } = req.params as { provider: string };
      const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }
      const res = subscriptionManager.processWebhook(provider, { rawBody, headers });
      if (!res.duplicate && opts.store.appendTenantAuditEvent) {
        try {
          await opts.store.appendTenantAuditEvent({
            id: randomUUID(),
            tenant_id: res.event.tenant_id,
            aggregate_id: res.event.tenant_id,
            event_type: `billing.${res.event.event_type}`,
            actor_id: `billing:${provider}`,
            actor_role: "system",
            payload: {
              provider,
              provider_event_id: res.event.provider_event_id,
              subscription_state: res.subscription.state,
              plan_code: res.subscription.plan_code,
              target_writes_authorized: false,
            },
            occurred_at: new Date(clockNow()).toISOString(),
          });
        } catch {
          // Do not fail webhook acknowledgement if tenant audit append is unavailable in isolated tests.
        }
      }
      return {
        received: true,
        duplicate: res.duplicate,
        subscription_state: res.subscription.state,
        plan_code: res.subscription.plan_code,
        read_only_enforced: res.subscription.read_only_enforced,
        target_writes_authorized: false,
      };
    });
  });

}
