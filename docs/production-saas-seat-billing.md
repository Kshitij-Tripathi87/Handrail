# Handrail production SaaS — monthly per-seat commercial model

## Product model

Each organization/tenant is billed monthly per active human seat. The same identity may belong to more than one tenant; each active tenant membership is a separate seat in that tenant. Roles do not multiply seats.

A billable seat is counted when both an `identity_memberships` record and its tenant-local `users` record are active. Pending invitations, suspended/revoked memberships, disabled users, agents, service accounts and Edge gateways are excluded.

The active seat count is calculated server-side from the tenant-scoped database. The browser cannot provide or override the count. PostgreSQL reads use the existing transaction-local tenant context and FORCE RLS controls.

## Price catalog

The platform operator supplies monthly per-seat prices through `HANDRAIL_BILLING_PRICE_CATALOG_JSON` (or its supported `_FILE` secret-file reference). Example syntax:

```json
{
  "hosted_team_v1": {
    "unit_amount_minor": 125000,
    "currency": "INR",
    "billing_interval": "month",
    "minimum_seats": 1
  },
  "hosted_enterprise_v1": {
    "unit_amount_minor": 250000,
    "currency": "INR",
    "billing_interval": "month",
    "minimum_seats": 10
  }
}
```

These numbers are illustrative only, not published Handrail prices. Use approved commercial rates before quoting a customer. Amounts are integer minor currency units (paise for INR; cents for USD). Only monthly intervals are currently accepted. Minimum seat commitments are explicit. Invalid JSON, invalid amounts, unknown plan codes and minimum commitments above plan seat caps are rejected.

When no price is configured, Handrail displays “Price not configured”; it does not silently create a zero price or represent a free subscription.

## Monthly estimate

The current estimate is:

`max(active_human_seats, minimum_seats) × configured_monthly_unit_price`

The organization console displays active seats, the current plan seat cap, per-seat monthly price and the estimated monthly run rate. It is not an invoice, does not include taxes, discounts, credits, proration or collection, and does not claim payment has occurred.

## Production revenue readiness still required

The current commit adds a pricing contract, tenant-scoped active-seat count and UI quote. It does not yet constitute a complete revenue/collections stack.

Remaining product work:
1. Persist tenant subscriptions and plan changes in PostgreSQL; the current `SubscriptionManager` state is in-process and not restart-safe.
2. Implement durable, atomic webhook deduplication and state transitions using `billing_webhook_dedupe` / `tenant_subscriptions`.
3. Select a merchant/payment provider and implement, configure and verify its real recurring payment adapter. Do not treat the mock provider as production.
4. Implement a recurring invoice worker, immutable invoice line items, invoice numbering, tax policy and a unique tenant/billing-period idempotency key.
5. Define seat additions/removals and their effective time, upgrade/downgrade behavior, proration and refunds.
6. Implement failed-payment retries, dunning, grace periods, cancellation, disputes, receipts and self-service billing history.
7. Test delayed/out-of-order provider events, replay, multi-replica processing, restart recovery and tenant isolation.

Until this work is complete, `billing_collection_status` remains `not_configured`. An estimated price must never be described as a paid invoice or an active paid subscription.

## Non-negotiable separation

Commercial entitlements, seat quantities, payment events and subscription status do not grant RBAC roles, authorize agent actions, bypass policy or enable Gate G7. G7 production writes remain a separate signed release/customer decision.
