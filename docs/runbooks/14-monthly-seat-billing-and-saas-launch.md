# Monthly Seat Billing and Production SaaS Launch Runbook

## Commercial unit

Handrail's commercial unit is one **active human organization membership per month**.

A billable seat is counted when both the tenant-local user and its identity membership are active. Pending invitations, expired/revoked/suspended memberships, Edge credentials, agents, service accounts, and API tokens are not seats.

Each plan has a separate hard active-seat cap. The API enforces the cap in the invitation-acceptance transaction:
- PostgreSQL locks the tenant row before counting seats and admitting a new membership.
- SQLite uses `BEGIN IMMEDIATE` for the same serial admission guarantee.
- Re-accepting/reactivating an already-active membership does not consume another seat.
- The cap is checked at acceptance, not invitation creation, because pending invitations are not billable.

Current plan caps:
| Plan | Active seats |
|---|---:|
| `shadow_pilot_v1` | 10 |
| `hosted_team_v1` | 50 |
| `hosted_enterprise_v1` | 500 |

## Monthly pricing configuration

Prices are configured in integer minor currency units. Never use floating point to calculate monetary values.

Set these Control Plane environment variables through the secret/configuration manager:

```dotenv
HANDRAIL_BILLING_CURRENCY=USD
HANDRAIL_PRICE_SHADOW_PILOT_V1_SEAT_MONTHLY_MINOR=<integer-minor-units>
HANDRAIL_PRICE_HOSTED_TEAM_V1_SEAT_MONTHLY_MINOR=<integer-minor-units>
HANDRAIL_PRICE_HOSTED_ENTERPRISE_V1_SEAT_MONTHLY_MINOR=<integer-minor-units>
```

Examples of minor units: USD 12.50 is `1250`; INR 1,250.00 is `125000`. These are formatting examples, not recommended Handrail commercial rates.

If a plan's price variable is absent, its price remains `null`, and the billing preview states **Pricing not configured**. Null is never treated as a free plan. Approve exact commercial rates before setting these values.

The configured rate is snapshotted into `tenant_subscriptions` when a tenant subscription is created or when a verified provider event changes its plan. Changing environment variables does not silently rewrite existing customer price agreements. Use an explicit, audited plan/price-change workflow for existing tenants.

## Estimate calculation

```text
monthly recurring estimate (minor units)
  = current active human seats × snapshotted monthly seat price
```

The preview estimates the current active membership count. It does not yet calculate mid-cycle proration, tax, discounts, minimum commitments, annual prepayment, refunds, disputes, or invoice rounding. Do not present it as a final invoice or tax-inclusive quote.

## API and operator console

- `GET /v1/organizations/{id}/billing/preview`: tenant-scoped monthly estimate.
- `GET /v1/organizations/{id}/subscription`: persisted plan/subscription and monthly seat quote.
- Organization Console displays active seats, plan cap, monthly estimate, and whether pricing is configured.

The API derives the tenant from the authenticated session and verifies that the requested organization belongs to that session. Client-supplied seat counts or prices are never accepted as billing authority.

## Applying the billing snapshot migration

Compose `docker-entrypoint-initdb.d` scripts run only when PostgreSQL initializes an empty data directory. They do **not** update an existing persistent pilot database.

For an existing PostgreSQL deployment:
1. Put the API in maintenance/read-only mode and confirm no billing webhook is being processed.
2. Take and verify a Control Plane database backup.
3. Apply `db/migrations/008_billing_subscription_price_snapshot.sql` using the restricted migration-owner credential (never `handrail_cp_runtime`):
   `psql "$CP_MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/008_billing_subscription_price_snapshot.sql`
4. Verify that `billing_currency`, `seat_price_minor`, `billing_interval` and `last_billing_event_at` exist on `public.tenant_subscriptions`.
5. Deploy the API and verify organization subscription and billing preview endpoints.
6. Re-enable traffic only after schema and API checks pass.

Migration 008 is additive and uses `ADD COLUMN IF NOT EXISTS`. Do not attempt a destructive down migration; restore from the verified backup if rollback is required. SQLite migration `006_billing_subscription_price_snapshot.sql` is applied once after `005_edge_credentials.sql` for local/demo databases.

## Durable subscription state

PostgreSQL migration `008_billing_subscription_price_snapshot.sql` and SQLite migration `006_billing_subscription_price_snapshot.sql` add:
- Billing currency.
- Monthly seat price snapshot (integer minor units).
- Monthly billing interval.
- Last accepted provider event timestamp.

The PostgreSQL store uses the existing tenant transaction context and FORCE RLS tables. Webhook event deduplication, subscription transition, and tenant audit event are committed in the same transaction. Duplicate provider event IDs are idempotent. Events older than the last accepted provider timestamp are recorded as stale and do not change subscription state.

Subscription state never creates RBAC roles, grants target access, or enables Gate G7. `target_writes_authorized` remains false.

## Subscription entitlement enforcement

The Control Plane and both durable stores enforce the subscription state as a veto on new work:
- Active subscriptions and unexpired trial subscriptions can create proposals and new agent runs.
- A verified payment failure enters `past_due` with a seven-day default grace period (provider-supplied grace is honored).
- During an unexpired `past_due` / `grace_period`, existing contractual access continues. When grace expires, the store transitions the tenant to suspended/read-only and appends a billing audit event.
- Expired trials, suspended subscriptions, cancelled subscriptions and unknown states fail closed for new proposals, approvals, apply and undo scheduling.
- Proposal creation, approval/apply/undo transitions and Edge queue claiming repeat the decision inside the tenant database transaction. PostgreSQL takes the subscription row `FOR SHARE` as Lock Order Tier 1 before environment/outbox locks. SQLite checks inside `BEGIN IMMEDIATE`.
- Billing suspension and the environment kill switch do not block `RECONCILE` queue claims. Reconciliation is read-only evidence gathering required to resolve an uncertain target commit. No new APPLY/UNDO task can be leased while suspended.
- Organization reads, audit, receipts, rejection/cancellation, billing management, webhook handling and reconciliation remain available while work is paused.

## Payment provider is not yet live

The current `MockBillingProvider` is for tests/local qualification only. A live payment provider adapter, merchant account, checkout/customer portal, invoice issuance, tax treatment, proration policy, dunning communications, and settlement/reconciliation have not been activated by this work.

Before production collection:
1. Select a payment service provider and complete merchant onboarding/KYC for the selling entity and target countries.
2. Implement and register its production adapter. Verify its signature against the exact raw request body and timestamp.
3. Resolve tenant ownership from a provider-side subscription/customer mapping; do not trust a caller-supplied tenant ID in an unverified event.
4. Support customer creation, subscription checkout/change/cancel, provider subscription IDs, invoices, payment retries, refunds, disputes and tax details.
5. Verify webhook retries, duplicate IDs, out-of-order events, cross-tenant event substitution and provider reconciliation.
6. Establish approved pricing, contract terms, tax registration, invoice numbering, retention and support/refund processes.
7. Test the payment lifecycle in the provider sandbox, then obtain a signed production billing release decision.

Until these items are complete, `billing_collection_enabled` remains false. Configured pricing enables estimates only; it does not collect payment.

## Production release gates

- [ ] Product owner approved exact currency and per-seat monthly rates.
- [ ] Each environment has approved price configuration.
- [ ] Organization-specific price snapshots persist across restarts and replicas.
- [ ] Active-seat count excludes invitations and machine identities.
- [ ] Concurrent invitations cannot exceed the plan seat cap.
- [ ] Seat increases/decreases and cancellation semantics are contractually defined.
- [ ] Real payment provider adapter is registered and its merchant account is live.
- [ ] Invoices/tax handling and payment reconciliation are tested.
- [ ] Webhook idempotency, event ordering and tenant mapping pass provider sandbox tests.
- [ ] Billing delinquency policy is approved and separate from execution authorization.
- [ ] G7 customer production writes remain separately disabled pending signed approval.
