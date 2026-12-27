# Handrail production SaaS — monthly per-seat commercial model

## Product model

Each organization/tenant is billed monthly per active human seat. The same identity may belong to more than one tenant; each active tenant membership is a separate seat in that tenant. Roles do not multiply seats.

A billable seat is counted when both an `identity_memberships` record and its tenant-local `users` record are active. Pending invitations, suspended/revoked memberships, disabled users, agents, service accounts and Edge gateways are excluded.

The active seat count is calculated server-side from the tenant-scoped database. The browser cannot provide or override the count. PostgreSQL reads use the existing transaction-local tenant context and FORCE RLS controls.

Seat capacity is also enforced when a human accepts an organization invitation. The acceptance transaction serializes against other invitation acceptances for that tenant and counts active memberships before activating the new one. Pending invites do not consume seats. Existing active members can re-accept without being counted twice. If an organization's plan is suspended or cancelled, new membership acceptance is blocked.

Subscription state is persisted in `tenant_subscriptions` by the PostgreSQL and SQLite stores. Verified provider webhook events are deduplicated through `billing_webhook_dedupe`; the subscription transition and durable billing audit event commit atomically. Concurrent distinct events are protected by state/version checks. Expired grace-period updates use compare-and-set so a stale replica cannot overwrite a newer event.

## New-organization default plan

New organizations default to `shadow_pilot_v1` to preserve the safe pilot posture. A commercial hosted deployment must explicitly set `HANDRAIL_DEFAULT_PLAN_CODE=hosted_team_v1` (or another approved plan code). Startup validates the plan code against the compiled plan catalog; an unknown plan fails closed instead of silently falling back. Existing organizations keep their persisted plan and are not changed by this setting.

The pilot Control Plane Compose service passes this setting through. The sample pilot environment retains the shadow default. Selecting a commercial plan is separate from configuring its approved monthly per-seat rate.

## Price catalog

The platform operator supplies monthly per-seat prices through `HANDRAIL_BILLING_PRICE_CATALOG_JSON` (or its supported `_FILE` secret-file reference). The pilot Control Plane Compose service passes the optional raw JSON environment value through. No rate is configured by default. Example syntax:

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

The tenant subscription persistence, verified-webhook idempotency, transactional billing audit, seat-cap enforcement at invitation acceptance and restart-safe grace-period compare-and-set are implemented in the current product branch and covered by the qualification tests.

The product still does **not** have a complete revenue/collections stack. Remaining launch work:
1. Select a merchant/payment provider and implement, configure and verify its real recurring payment adapter. The mock adapter is test infrastructure only.
2. Implement a recurring invoice worker with immutable invoice line items, invoice numbering, tax policy, a unique tenant/billing-period idempotency key and period snapshots.
3. Define seat additions/removals and their effective time, upgrade/downgrade behavior, proration and credits/refunds.
4. Implement payment-method management, failed-payment retries, dunning, grace-period/customer-access policy, cancellation, disputes, receipts and self-service billing history.
5. Define provider-specific ordering rules for delayed/out-of-order distinct events; stale subscription versions currently fail closed for retry/reconciliation.
6. Complete provider-signature tests, replay, multi-replica processing and restart/recovery tests when the selected merchant adapter is integrated.
7. Configure approved commercial prices, merchant account, production webhooks, customer terms, tax treatment and settlement/reconciliation operations.

Until a real provider, invoice lifecycle and merchant account are configured and qualified, `billing_collection_status` remains `not_configured`. An estimated price must never be described as a paid invoice or an active paid subscription.

## Non-negotiable separation

Commercial entitlements, seat quantities, payment events and subscription status do not grant RBAC roles, authorize agent actions, bypass policy or enable Gate G7. G7 production writes remain a separate signed release/customer decision.
