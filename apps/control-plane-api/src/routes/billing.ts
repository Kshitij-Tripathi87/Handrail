import type { FastifyInstance } from "fastify";
import {
  BillingCancelRequestSchema,
  BillingCheckoutRequestSchema,
} from "@handrail/billing-contracts";
import { assertHumanPermission, HandrailError } from "@handrail/contracts";
import { hasAuthenticatedHumanRole } from "@handrail/proposal-domain";
import type { ControlPlaneRouteContext } from "./context.js";

export async function registerBillingRoutes(app: FastifyInstance, ctx: ControlPlaneRouteContext): Promise<void> {
  const { opts, clockNow, usageLedger, quotaManager, subscriptionManager, requireHuman } = ctx;

  // ---------------------------------------------------------------------------
  // Durable Metering, Quotas, Plans, Invoices, Reconciliation & Verified Webhooks (PR-B)
  // Commercial state NEVER grants RBAC roles or enables Gate G7 customer writes.
  // ---------------------------------------------------------------------------
  app.get("/v1/organizations/:id/usage", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "billing.read", "view organization usage");
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    const nowIso = new Date(clockNow()).toISOString();
    const periodKey = nowIso.slice(0, 7);
    const periodStartIso = `${periodKey}-01T00:00:00.000Z`;

    const hasDurableBilling = opts.store.hasDurableBillingStorage
      ? opts.store.hasDurableBillingStorage()
      : Boolean(opts.store.sweepExpiredSubscriptionGrace && opts.store.getCommittedDurableQuota);
    if (hasDurableBilling && opts.store.sweepExpiredSubscriptionGrace && opts.store.getCommittedDurableQuota) {
      const sub = await opts.store.sweepExpiredSubscriptionGrace(human.tenantId, nowIso);
      const durableTotals = opts.store.summarizeDurableUsage
        ? await opts.store.summarizeDurableUsage(human.tenantId, periodStartIso)
        : {};
      const committedDurable = await opts.store.getCommittedDurableQuota(
        human.tenantId,
        "proposal.submitted",
        periodKey
      );
      const recentEvents = opts.store.listRecentDurableUsageEvents
        ? await opts.store.listRecentDurableUsageEvents(human.tenantId, 50)
        : usageLedger.listByTenant(human.tenantId).slice(-50);
      return {
        tenant_id: human.tenantId,
        period_key: periodKey,
        plan_code: sub.plan_code,
        plan_version: sub.plan_version,
        monthly_proposal_quota: sub.monthly_proposal_quota,
        committed_proposals: Math.max(committedDurable, durableTotals["proposal.submitted"] ?? 0),
        totals_by_metric: durableTotals,
        recent_events: recentEvents,
        target_writes_authorized: false,
      };
    }

    const sub = subscriptionManager.sweepExpiredGracePeriods(human.tenantId);
    const plan = subscriptionManager.getPlan(sub.plan_code);
    const memTotals = usageLedger.summarizeByTenant(human.tenantId);
    return {
      tenant_id: human.tenantId,
      period_key: periodKey,
      plan_code: plan.plan_code,
      plan_version: plan.plan_version,
      monthly_proposal_quota: plan.monthly_proposal_quota,
      committed_proposals: Math.max(
        quotaManager.getCommitted(human.tenantId, "proposal.submitted", periodKey),
        memTotals["proposal.submitted"] ?? 0
      ),
      totals_by_metric: memTotals,
      recent_events: usageLedger.listByTenant(human.tenantId).slice(-50),
      target_writes_authorized: false,
    };
  });

  app.get("/v1/organizations/:id/subscription", async (req) => {
    const human = await requireHuman(req);
    assertHumanPermission(human.roles ?? [human.role], "billing.read", "view organization subscription");
    const { id } = req.params as { id: string };
    await opts.service.getOrganization(human, id);
    const nowIso = new Date(clockNow()).toISOString();
    const activeHumanSeats = (await opts.store.countActiveHumanSeats?.(human.tenantId)) ?? null;

    const hasDurableBilling = opts.store.hasDurableBillingStorage
      ? opts.store.hasDurableBillingStorage()
      : Boolean(opts.store.sweepExpiredSubscriptionGrace && opts.store.listBillingPlans);
    if (hasDurableBilling && opts.store.sweepExpiredSubscriptionGrace && opts.store.listBillingPlans) {
      const subscription = await opts.store.sweepExpiredSubscriptionGrace(human.tenantId, nowIso);
      const plans = await opts.store.listBillingPlans();
      const plan =
        plans.find((p) => p.plan_code === subscription.plan_code) ??
        subscriptionManager.getPlan(subscription.plan_code);
      const invoices = opts.store.listBillingInvoices
        ? await opts.store.listBillingInvoices(human.tenantId, 50)
        : [];
      const billingAudit = opts.store.listBillingAuditEvents
        ? await opts.store.listBillingAuditEvents(human.tenantId, 100)
        : [];
      return {
        subscription,
        plan,
        available_plans: plans,
        active_human_seats: activeHumanSeats,
        invoices,
        billing_audit: billingAudit,
        international_checkout_enabled: process.env.RAZORPAY_INTERNATIONAL_ENABLED === "true",
        g7_customer_writes_enabled: Boolean(opts.oidc?.allowProductionApprovals),
      };
    }

    const subscription = subscriptionManager.sweepExpiredGracePeriods(human.tenantId);
    const plan = subscriptionManager.getPlan(subscription.plan_code);
    return {
      subscription,
      plan,
      available_plans: [plan],
      active_human_seats: activeHumanSeats,
      invoices: [],
      billing_audit: subscriptionManager.listAudit(human.tenantId),
      international_checkout_enabled: process.env.RAZORPAY_INTERNATIONAL_ENABLED === "true",
      g7_customer_writes_enabled: Boolean(opts.oidc?.allowProductionApprovals),
    };
  });

  app.post(
    "/v1/organizations/:id/billing/checkout",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      if (!hasAuthenticatedHumanRole(human, "org_owner")) {
        throw new HandrailError("FORBIDDEN", "Only an organization owner can initiate subscription checkout");
      }
      const { id } = req.params as { id: string };
      const org = await opts.service.getOrganization(human, id);
      const parsed = BillingCheckoutRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid checkout payload");
      }
      const adapter = subscriptionManager.getProvider(parsed.data.provider);
      if (!adapter || !adapter.createCheckoutSession) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          `Billing checkout provider '${parsed.data.provider}' is not configured`
        );
      }
      if (!opts.store.listBillingPlans || !opts.store.recordSubscriptionCheckoutPending) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Durable billing storage is unavailable");
      }
      const plans = await opts.store.listBillingPlans();
      const plan = plans.find((p) => p.plan_code === parsed.data.plan_code);
      if (!plan) {
        throw new HandrailError("NOT_FOUND", `Billing plan '${parsed.data.plan_code}' not found`);
      }
      const activeSeats = (await opts.store.countActiveHumanSeats?.(human.tenantId)) ?? 1;
      const checkout = await adapter.createCheckoutSession({
        tenantId: human.tenantId,
        organizationName: org.name,
        plan: { ...plan, target_writes_authorized: false },
        currency: parsed.data.currency,
        seatCount: parsed.data.seat_count ?? Math.max(1, activeSeats),
        customerEmail: parsed.data.customer_email,
      });

      const nowIso = new Date(clockNow()).toISOString();
      await opts.store.recordSubscriptionCheckoutPending({
        tenantId: human.tenantId,
        provider: checkout.provider,
        providerSubscriptionId: checkout.provider_subscription_id,
        planCode: plan.plan_code,
        planVersion: plan.plan_version,
        currency: checkout.currency,
        actorId: human.id,
        actorRole: human.role,
        nowIso,
      });
      return {
        checkout,
        notice: "Entitlements update only after verified provider webhook confirmation or reconciliation.",
        target_writes_authorized: false,
      };
    }
  );

  app.post(
    "/v1/organizations/:id/billing/reconcile",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      if (!hasAuthenticatedHumanRole(human, "org_owner", "security_admin")) {
        throw new HandrailError("FORBIDDEN", "Insufficient role to trigger billing reconciliation");
      }
      const { id } = req.params as { id: string };
      await opts.service.getOrganization(human, id);
      if (!opts.store.getOrCreateTenantSubscription || !opts.store.recordSubscriptionReconciliation) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Durable billing storage is unavailable");
      }
      const nowIso = new Date(clockNow()).toISOString();
      const current = await opts.store.getOrCreateTenantSubscription(human.tenantId, "shadow_pilot_v1", nowIso);
      if (!current.provider_subscription_id || current.provider === "none") {
        throw new HandrailError("STATE_CONFLICT", "No linked payment-provider subscription to reconcile");
      }
      const adapter = subscriptionManager.getProvider(current.provider);
      if (!adapter || !adapter.fetchSubscriptionState) {
        throw new HandrailError(
          "POLICY_UNAVAILABLE",
          `Billing reconciliation provider '${current.provider}' is not configured`
        );
      }

      const snap = await adapter.fetchSubscriptionState(current.provider_subscription_id);
      const drifted =
        snap.state !== current.state ||
        (snap.plan_code !== undefined && snap.plan_code !== current.plan_code);
      const updated = await opts.store.recordSubscriptionReconciliation({
        tenantId: human.tenantId,
        provider: current.provider,
        providerSubscriptionId: current.provider_subscription_id,
        providerState: snap.state,
        planCode: snap.plan_code,
        currentPeriodStart: snap.current_period_start,
        currentPeriodEnd: snap.current_period_end,
        cancelAtPeriodEnd: snap.cancel_at_period_end,
        drifted,
        status: drifted ? "drift_detected" : "ok",
        details: { raw_provider_status: snap.raw_status },
        actorId: human.id,
        actorRole: human.role,
        nowIso,
      });
      return {
        reconciled: true,
        drifted,
        subscription: updated,
        target_writes_authorized: false,
      };
    }
  );

  app.post(
    "/v1/organizations/:id/billing/cancel",
    { preHandler: app.csrfProtection },
    async (req) => {
      const human = await requireHuman(req, { requireControlPlaneAdmin: true });
      if (!hasAuthenticatedHumanRole(human, "org_owner")) {
        throw new HandrailError("FORBIDDEN", "Only an organization owner can cancel the subscription");
      }
      const { id } = req.params as { id: string };
      await opts.service.getOrganization(human, id);
      const parsed = BillingCancelRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HandrailError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Invalid cancellation payload");
      }
      if (!opts.store.getOrCreateTenantSubscription || !opts.store.requestSubscriptionCancellation) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Durable billing storage is unavailable");
      }
      const nowIso = new Date(clockNow()).toISOString();
      const current = await opts.store.getOrCreateTenantSubscription(human.tenantId, "shadow_pilot_v1", nowIso);
      if (current.provider !== "none" && current.provider_subscription_id) {
        const adapter = subscriptionManager.getProvider(current.provider);
        if (adapter?.cancelSubscription) {
          await adapter.cancelSubscription(current.provider_subscription_id, {
            cancelAtPeriodEnd: parsed.data.cancel_at_period_end,
          });
        }
      }
      const updated = await opts.store.requestSubscriptionCancellation({
        tenantId: human.tenantId,
        actorId: human.id,
        actorRole: human.role,
        cancelAtPeriodEnd: parsed.data.cancel_at_period_end,
        reason: parsed.data.reason,
        nowIso,
      });
      return {
        cancelled: !parsed.data.cancel_at_period_end,
        cancel_at_period_end: parsed.data.cancel_at_period_end,
        subscription: updated,
        target_writes_authorized: false,
      };
    }
  );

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

      const adapter = subscriptionManager.getProvider(provider);
      const hasDurableBilling = opts.store.hasDurableBillingStorage
        ? opts.store.hasDurableBillingStorage()
        : Boolean(opts.store.applyBillingWebhookAtomic);
      if (adapter && hasDurableBilling && opts.store.applyBillingWebhookAtomic) {
        const event = adapter.verifyWebhook({ rawBody, headers });
        const applied = await opts.store.applyBillingWebhookAtomic({
          provider: event.provider,
          provider_event_id: event.provider_event_id,
          event_type: event.event_type,
          tenant_id: event.tenant_id,
          provider_subscription_id: event.provider_subscription_id,
          plan_code: event.plan_code,
          grace_until: event.grace_until,
          current_period_start: event.current_period_start,
          current_period_end: event.current_period_end,
          cancel_at_period_end: event.cancel_at_period_end,
          invoice: event.invoice,
          occurred_at: event.occurred_at,
          payload_json: {
            provider_event_id: event.provider_event_id,
            event_type: event.event_type,
            plan_code: event.plan_code ?? null,
            provider_subscription_id: event.provider_subscription_id ?? null,
          },
          nowIso: new Date(clockNow()).toISOString(),
        });
        return {
          received: true,
          duplicate: applied.duplicate,
          ignored_out_of_order: applied.ignoredOutOfOrder,
          subscription_state: applied.subscription.state,
          plan_code: applied.subscription.plan_code,
          read_only_enforced: applied.subscription.read_only_enforced,
          invoice_id: applied.invoice?.provider_invoice_id ?? null,
          target_writes_authorized: false,
        };
      }

      const res = subscriptionManager.processWebhook(provider, { rawBody, headers });
      return {
        received: true,
        duplicate: res.duplicate,
        ignored_out_of_order: false,
        subscription_state: res.subscription.state,
        plan_code: res.subscription.plan_code,
        read_only_enforced: res.subscription.read_only_enforced,
        invoice_id: null,
        target_writes_authorized: false,
      };
    });
  });
}
