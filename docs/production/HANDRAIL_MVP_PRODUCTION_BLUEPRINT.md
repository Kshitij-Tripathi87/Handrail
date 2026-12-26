# Handrail MVP Production Blueprint

**Status:** Proposed implementation blueprint; not a declaration of production readiness.  
**Repository:** `Kshitij-Tripathi87/Handrail`  
**Reference implementation baseline:** PR #12, branch `feat/backend-scale-harness-ug1-ug8`, commit `a296ccf482d98623e2e6253b429d6c87b477821e19973ad6f5748e1a3ad52881`.  
**Prepared:** 26 December 2026.  
**Decision:** Evolve the existing controlled-execution product into a commercial, multi-tenant B2B MVP without weakening the execution safety model or making Gate G7 implicitly available.

> This document defines the implementation architecture, contracts, data model, security controls, deployment, commercial systems, operations, verification and release gates. It is intentionally not a day-by-day schedule. Requirements labelled “proposed” must be implemented and tested before being represented as available product capability.

---

## 0. Executive decision

Handrail is not a generic automation SaaS and must not become one during production hardening. Its product promise is:

**An AI agent may propose a narrow business operation; Handrail authenticates the actor, checks the contract and policy, requires the right human authority where needed, dispatches through a controlled execution boundary, reconciles the target result and preserves independently verifiable evidence.**

The commercial MVP should be a **hybrid B2B SaaS**:

1. A hosted Handrail Control Plane provides organization administration, identity, action and policy management, proposal governance, agent orchestration, usage metering, billing, audit and operator visibility.
2. A customer-side Edge Gateway runs inside the customer's network, obtains signed and scoped work over outbound HTTPS, and connects to only the customer-approved target systems.
3. The Control Plane must not hold customer target database credentials or have a network route to customer targets.
4. Customer data sent to the hosted Control Plane must be minimized and classified. The default is metadata and redacted evidence, not unrestricted target rows or prompts.
5. Shadow mode remains the default for new environments. Paid entitlement, plan tier or UI action does not automatically authorize live target writes.
6. Production target writes remain controlled by the separate environment authorization / Gate G7 process. Subscription status is not execution authorization.

The MVP is commercially useful when a customer can sign up or be invited, create an organization, invite members, register an Edge and a target, configure an approved action and policy, connect an agent, observe proposals, run shadow evaluation, review evidence, manage usage and pay for a subscription. A controlled live operation is enabled only for a specifically authorized environment and reviewed operation.

### 0.1 Product boundary: three different permissions

Do not collapse these concepts:

| Permission domain | Decides | Must not imply |
|---|---|---|
| Account / commercial entitlement | Whether an organization may use a product capability or consume a quota | Permission to mutate a target |
| Tenant / user authorization | Which organization data, configuration and administrative actions a principal may access | Permission for an agent to call an arbitrary operation |
| Environment execution authorization | Whether a particular operation may be dispatched to a particular target in a particular environment | Permission to bypass the target's own business invariants |

A payment webhook can activate a subscription entitlement. It cannot turn `write_enabled` on. An organization owner can manage membership. They cannot approve their own high-risk action unless an explicit policy allows it. An agent can submit a typed proposal. It cannot choose its tenant, reviewer, target connection or approval outcome by supplying arbitrary request fields.

### 0.2 What “MVP production” means

The target is a controlled, paid, invite-first B2B release with:
- Real multi-organization identity and tenant isolation.
- Secure invitations, membership, RBAC and audit.
- A hosted control plane and deployable customer-side Edge.
- The current proposal, policy, agent-run, worker, evidence and verifier systems.
- A supported PostgreSQL target path and a defined connector contract.
- Usage metering, subscription entitlements, payment webhooks and customer billing pages.
- Production deployment, monitoring, backups, tested restore, incident response and release rollback.
- Customer onboarding, support, privacy and commercial operating procedures.

It does **not** mean Handrail is SOC 2 certified, independently penetration-tested, approved for every regulated workload, or authorized to write to every customer's production systems. Those are separate claims requiring separate evidence.

---

## 1. Current repository baseline and implementation reuse

The public repository has an open PR #12, “Backend Scale, Harness and Qualification (UG1–UG8).” Its latest observed successful GitHub Actions run is [run 51904396772](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/51904396772), on commit `a296ccf482d98623e2e6253b429d6c87b477821e19973ad6f5748e1a3ad52881`. The run reported 15 successful jobs, including build/typecheck/lint, unit tests, PostgreSQL 16 FORCE RLS/concurrency, MySQL 8.4 adapter, browser OIDC flow, security, chaos/red-team/fuzz, load benchmark, deployment hardening, SBOM and backup/restore. PR #12 is a reference implementation branch, not a merged production release.

The supplied local report references `6a2d7b616d1db1f672fe9c4f8e091db4fdd29b7f` on `feat/handrail-v2`. That exact SHA and branch were not available in the connected public repository at the time this blueprint was prepared. Reconcile the local branch with the public PR #12 branch before production work. Do not silently combine results from different SHAs.

### 1.1 Keep and extend the existing components

| Existing component | Production MVP treatment |
|---|---|
| `@handrail/contracts` | Keep strict API and event schemas; version public contracts deliberately. |
| `@handrail/action-contracts` | Keep typed action registry; add tenant-owned lifecycle and review controls, not generic SQL. |
| `@handrail/policy` | Keep deterministic, versioned, fail-closed policy evaluation. LLM output is never policy authority. |
| `@handrail/proposal-domain` | Keep proposal lifecycle and stores; extend with identity, organization membership, billing and entitlements through bounded modules. |
| `@handrail/control-plane-api` | Keep API; add account, organization, membership, integration and commercial endpoints. |
| `@handrail/edge-gateway-core` | Keep customer-side execution boundary; no inbound customer-network listener is required for the hosted model. |
| `@handrail/workers` | Keep durable worker runtime; add scheduled metering, reconciliation, retention and billing jobs. |
| `@handrail/evidence` and `@handrail/verify` | Keep event-chain and offline verification semantics; improve external trust anchors and key lifecycle. |
| `@handrail/provider-adapters` | Keep residency-safe model routing, budgets and tool firewall. |
| `@handrail/connectors` | Keep typed connector boundary; add production adapter conformance and target-side idempotency requirements. |
| `apps/web` | Keep existing Review Console routes; add organization, member, integration, usage, billing and support experience. |
| `packages/sdk-python`, TS SDK and MCP | Keep as integration surfaces; use the same authorization and action contract. |

### 1.2 Current schema assets

The existing PostgreSQL schema already includes `organizations`, `tenants`, `environments`, `users`, `agent_clients`, `edge_gateways`, `db_connections`, `action_definitions`, `policy_versions`, `signing_keys`, `change_proposals`, `proposal_row_snapshots`, `approval_decisions`, `execution_records`, `compensation_records`, `idempotency_records`, `audit_events`, `audit_checkpoints`, `outbox_events` and `webhook_subscriptions`.

The backend scale migration adds `evidence_heads`, `rate_limit_buckets`, `tenant_quotas`, `execution_attempts`, `delegation_chains`, `agent_runs`, `agent_steps`, `agent_checkpoints`, `trajectory_records` and `ai_budget_usage`.

**Do not create duplicate tenant, proposal, agent-run, outbox, evidence or quota systems.** Inspect the actual current branch and migration generator before changing schema. The base `users` row is tenant-scoped and has a single role field; a commercial multi-organization product needs a deliberate human identity-to-membership mapping and role grants. The organization and tenant tables are useful foundations, but they do not alone implement a complete account lifecycle.

### 1.3 Candidate and release policy

- Pick one source SHA and one branch as the production-MVP source of truth.
- Rebase / synchronize stacked PRs before adding migrations.
- Keep migrations additive and use expand-and-contract for breaking schema changes.
- Build release artifacts once and promote the same image digests from staging to production.
- Evidence must identify source SHA, image digests, migration version, environment, test profile and date.
- A green job on an earlier SHA is not evidence for later source.
- Do not merge PR #12 or any implementation branch solely because the blueprint is approved; the code review and required status checks remain mandatory.

---

## 2. Product model and SaaS tenancy architecture

### 2.1 Domain hierarchy

Use this hierarchy:

```text
Handrail Platform
  └── Organization (commercial customer / billing owner)
        └── Tenant (security and data-isolation boundary)
              ├── Memberships (human users and roles)
              ├── Environments (development / staging / production)
              │     ├── Edge Gateways
              │     ├── Target Connections
              │     ├── Action Definitions
              │     ├── Policy Versions
              │     ├── Agent Clients and Delegations
              │     ├── Agent Runs and Steps
              │     ├── Change Proposals and Approvals
              │     ├── Execution Attempts and Receipts
              │     └── Usage Events and Audit Evidence
              └── Tenant Settings / Retention / Entitlements
```

**Organization** is the commercial account and contractual customer. **Tenant** is the security boundary whose data is isolated by PostgreSQL RLS. For the first commercial release, enforce one primary billing tenant per organization unless a documented customer need requires multiple independently billed tenants. The schema can support multiple tenants per organization, but cross-tenant organization reporting must not bypass RLS.

An organization can have many members. One human identity can belong to multiple organizations through tenant-scoped membership records. Each tenant can have multiple environments. Each environment can have multiple Edge instances and target connections. Every action, policy, agent, delegation, run, proposal, event, execution, receipt and metering event must be attached to the correct tenant and (where applicable) environment.

### 2.2 Isolation approach

Use the existing shared PostgreSQL database / shared tables approach with **database-enforced FORCE RLS** for tenant-owned rows. Preserve the PR #12 model:
- Runtime database role is `NOSUPERUSER`, `NOBYPASSRLS`, has no role/database/schema creation capability and is not a migration owner.
- Each tenant request opens a transaction and calls `set_config('app.tenant_id', $1, true)` through the existing `runInTenantTx(tenantId, ...)` pattern.
- Tenant context must be transaction-local, not session-scoped, to prevent pooled-connection context leakage.
- Every tenant-owned query and mutation runs in the tenant transaction wrapper.
- Cross-tenant reads return `404 NOT_FOUND` where existence concealment is appropriate.
- Composite tenant-aware foreign keys prevent references from tenant A to tenant B resources.
- Pre-authentication lookup functions are narrow `SECURITY DEFINER` functions with fixed `search_path`, minimal return fields and separate tests.
- Administrative platform operations use explicitly scoped service identities and separate authorization checks; never use an RLS bypass role in the request path.

The RLS inventory must be generated from the actual current migration and checked against every table. Global catalog tables (e.g. immutable plan definitions or public signing-key metadata) need an explicit classification, not accidental exclusion. Billing tables should be tenant-scoped for MVP and must not become a side door into another tenant's invoices or payment state.

**Acceptance:** test a tenant A connection, then reuse the same pool connection for tenant B; attempt unscoped, mismatched and cross-tenant reads/writes; test worker, scheduled task, export, webhook, billing, agent and support paths. Verify RLS with the actual non-superuser runtime role, not an administrator role.

### 2.3 Identity and membership model

Separate global authentication identity from tenant membership.

- `identity_accounts`: global identity ID, normalized verified email, status, creation and verification timestamps, authentication-provider reference. Do not store plaintext credentials or identity-provider secrets.
- `user_identity_links`: maps a tenant-local `users.id` membership principal to a global identity. A single identity may map to several tenant membership rows.
- Existing `users`: retain as the tenant-local principal for backward compatibility; migrate from the scalar `role` field to role bindings without silently changing permissions.
- `user_role_bindings`: tenant ID, user ID, role key, granted-by identity, creation/expiry and revocation. Unique active binding per principal/role. Use a constrained role catalogue.
- `organization_invitations`: tenant, normalized email, invited role set, hashed single-use token, inviter, expiry, accepted/revoked timestamp. Token is never stored in plaintext.
- `auth_sessions` or the identity provider's managed session store: session ID hash, identity ID, creation/expiry, last activity, revocation and MFA assurance details. Store only what the application needs.
- `identity_audit_events`: login, MFA, session revocation, invitation, membership, role grant/revoke and recovery operations.

Use an established OIDC identity provider for production authentication where possible. The existing OIDC observer implementation is a foundation, not by itself a complete public user lifecycle. A self-hosted email/password option requires Argon2id password hashing, email verification, secure reset tokens, password reset rate limits, breached-password policy, MFA enrollment/recovery and session/device revocation. Do not invent a custom authentication protocol.

### 2.4 Roles and separation of duties

Provide these default roles; implement permissions as explicit capability checks, not role-name comparisons scattered through routes.

| Role | Capabilities | Restrictions |
|---|---|---|
| Organization Owner | Manage organization, members, plan and billing; assign administrators | Cannot bypass environment execution gate or target safety |
| Organization Admin | Manage tenant settings, environments, integrations and members within granted scope | Cannot alter platform-wide controls |
| Policy Admin | Create, validate and publish policy versions | Cannot approve their own protected operation when separation is required |
| Reviewer | Review exact proposal, approve/reject within assigned scope | Cannot modify the proposal or policy being reviewed |
| Security Admin | Manage security settings, credentials, OIDC and security audit | Elevated actions require reason and audit |
| Operator | Inspect health, Edge, queues, reconciliation and allowed operational controls | No automatic access to raw target secrets or customer data |
| Auditor | Read approved evidence, history and exports | Read-only; no approve, write, undo or credential retrieval |
| Billing Admin | View invoices, update billing contact and manage payment method through provider portal | No execution-policy authority |
| Agent principal | Submit permitted proposals and read its own authorized results | Cannot approve, self-elevate, select arbitrary tenant or obtain target credentials |
| Edge principal | Claim scoped work, heartbeat and report receipts | Bound to one tenant/environment/Edge identity |
| Support principal | Limited customer support metadata | No standing raw-data access; just-in-time access with reason, expiry and audit |

Rules:
- Requester/agent and approver are distinct for protected operations.
- Do not allow a user to approve their own proposal merely because they have multiple roles.
- Sensitive role grants, signing-key operations, retention changes and support elevation require reauthentication/MFA and audit.
- Support access is time-boxed, tenant-scoped, reason-bound and revocable. Where access to customer content is required, obtain customer authorization and record it.
- Role changes invalidate affected sessions or authorization caches promptly.

### 2.5 Customer and tenant lifecycle

Required lifecycle states:
- Organization: `pending_verification`, `active`, `suspended`, `closing`, `deleted`.
- Membership: `invited`, `active`, `suspended`, `revoked`.
- Tenant: `provisioning`, `active`, `restricted`, `suspended`, `deletion_pending`, `deleted`.
- Environment: `configured`, `shadow_only`, `live_authorized`, `paused`, `disabled`.
- Subscription state is separate and must not be reused as tenant or environment state.

Provisioning must be idempotent. A failed signup must not create a partially active organization. Invitation acceptance must be atomic, single-use and bound to the verified invitee identity. Suspension blocks new privileged operations while preserving audit and billing history. Deletion follows retention and legal-hold rules, revokes credentials first and records completion evidence.

---

## 3. Core product capabilities and user journeys

### 3.1 Customer onboarding

1. Visitor applies or accepts an invite; MVP launch is invite-first.
2. Identity provider completes email verification and MFA policy.
3. Server creates organization, primary tenant, owner membership, default environment and default plan entitlement in one idempotent provisioning workflow.
4. User accepts Terms, Privacy Notice and applicable data-processing terms with version and timestamp recorded.
5. Owner enters organization profile and billing details; tax identifiers are validated according to jurisdictional rules by an appropriate provider/accounting workflow.
6. Owner invites members and assigns roles.
7. Admin registers Edge and target connection metadata. Target credentials remain in the customer environment or secret store, never in the web browser or hosted Control Plane.
8. Admin registers the approved action definition and a versioned policy.
9. Agent receives a scoped, revocable token; integration guide instructs the customer to remove direct target write credentials from the agent.
10. Environment starts in shadow mode. Live authorization remains an explicit, separately reviewed process.

**Onboarding is complete only when** the first agent proposal is received, evaluated, visible in the console and associated with evidence. A connected Edge heartbeat alone is not activation of a production write path.

### 3.2 Agent and operator experience

Keep the model independent from authority:
- The model can produce a typed proposal, explanation or classification.
- The Control Plane validates the schema and authenticated agent identity.
- Policy evaluation is deterministic and server-side.
- Human approval is bound to immutable proposal, preview digest, policy version, environment, target and expiry.
- Worker dispatch rechecks revocation, current policy, kill switch, lease fencing, target preconditions and approval validity.
- Target-side operation ledger and readback establish the actual effect.
- Uncertain post-commit state becomes `reconciliation_required`; never infer success from HTTP acknowledgement, agent text or model response.
- Compensation is a new separately governed action, not a database snapshot overwrite or automatic universal rollback.

Existing proposal, agent-run, execution-attempt and evidence state machines remain independent as in ADR-011. Preserve `attempted`, `executed`, `verified`, `failed` and `reconciliation_required` as distinct verification outcomes.

### 3.3 Required console areas

Existing routes include overview, approvals, actions, policies, systems, agents, evaluations, evidence and settings. Extend rather than replace:
- Organization switcher and organization settings.
- Members, invitations, roles and security activity.
- Environments, Edge instances, targets, connector health and action definitions.
- Policy versions, diffs, validation and publish history.
- Agent clients, delegations, revocation and usage.
- Agent runs, checkpoints, steps, proposals and execution attempts.
- Approvals with exact diff, target identity, policy version, expiry and requester.
- Evidence explorer, receipt verifier and export.
- Reconciliation and dead-letter queue operator view.
- Usage, quota, plan, payment status and invoices.
- Security settings, OIDC/MFA and audit.
- Platform support view with redacted metadata and just-in-time access trail.

Every view needs loading, empty, error, disconnected, stale, unauthorized and success states. Avoid misleading fake counters; each displayed value must be bound to a real endpoint or explicitly labelled sample/demo data. For shadow environments the UI must show “Shadow only / no write” and hide or disable approval/undo actions. The UI never decides authorization.

### 3.4 Product requirements acceptance

| Product area | MVP acceptance |
|---|---|
| Signup/invite | Verified identity, idempotent provisioning, invite expiry/revocation and account recovery |
| Organization | Tenant membership, role grants, organization switching and safe suspension |
| Integrations | Edge registration, scoped credentials, target connectivity status and documented permission checks |
| Agent | Scoped credentials, delegation limits, revocation, typed proposal and stable idempotency |
| Governance | Versioned policy, immutable approval binding, requester/approver separation and kill switch |
| Execution | Target-side idempotency, transaction/precondition checks, verified readback and reconciliation |
| Evidence | Ordered events, hash chain, signed receipt, key history, offline verification and retention |
| Billing | Plan, subscription, usage ledger, webhook idempotency, entitlement refresh, invoices/refunds references |
| Operations | Health/readiness, metrics, logs/traces, alarms, restore, incident and rollback procedures |
| Support | Contact route, issue tracking, customer communication and restricted support access |

---

## 4. Database and persistence design

### 4.1 Migration strategy

Do not replace the existing schema. Introduce additive migrations after verifying the current migration numbering and generated schema source:
- **Migration 004 — identity and memberships.**
- **Migration 005 — customer lifecycle and account settings.**
- **Migration 006 — billing catalog, subscriptions and entitlements.**
- **Migration 007 — usage ledger and reconciliation.**
- **Migration 008 — privacy retention / export jobs / operational settings**, only for gaps not already covered in the current implementation.

These are proposed logical migration boundaries; actual file numbers must be reconciled with the active branch before coding.

### 4.2 Proposed identity tables

`identity_accounts`
- `id UUID PRIMARY KEY`
- `provider_key TEXT NOT NULL`
- `provider_subject TEXT NOT NULL`
- `normalized_email TEXT NOT NULL`
- `email_verified_at TIMESTAMPTZ`
- `status TEXT CHECK (...)`
- `created_at`, `updated_at`
- Unique `(provider_key, provider_subject)`; use a verified-email uniqueness policy that supports provider and account-linking rules.

`user_identity_links`
- `identity_id UUID NOT NULL REFERENCES identity_accounts`
- `tenant_id UUID NOT NULL`
- `user_id UUID NOT NULL`
- `linked_at TIMESTAMPTZ NOT NULL`
- `linked_by UUID`
- Unique `(tenant_id, user_id)`; unique `(identity_id, tenant_id)`.
- Validate that referenced `users.tenant_id` equals link tenant through composite foreign keys.

`user_role_bindings`
- `id UUID PRIMARY KEY`, `tenant_id`, `user_id`, `role_key`, `scope_type`, `scope_id`, `granted_by`, `expires_at`, `revoked_at`, `created_at`.
- Unique active grant as appropriate; check allowed roles and scope types.
- Use transactionally audited grant/revoke operations.

`organization_invitations`
- `id UUID PRIMARY KEY`, `tenant_id`, `email_normalized`, `role_keys JSONB`, `token_hash`, `invited_by`, `expires_at`, `accepted_at`, `revoked_at`, `created_at`.
- Index pending invitations by tenant/email/expiry; never store bearer invite token.
- Acceptance validates verified email, expiry and tenant status and consumes the token once.

`identity_recovery_requests` if local credentials are provided; otherwise delegate recovery to the OIDC provider and retain only application-side security audit.

### 4.3 Commercial tables

Keep plan definitions immutable/versioned. Never rewrite the price or entitlements on a plan version after a customer has subscribed.

| Table | Key fields and purpose |
|---|---|
| `plan_catalog` | Global plan key, display metadata, active/deprecated state |
| `plan_versions` | Immutable version, feature configuration JSON, created by/time |
| `plan_prices` | Plan version, currency, amount in integer minor units, interval, provider price reference, effective dates |
| `billing_customers` | Tenant, provider, provider customer reference, billing contact reference, status |
| `subscriptions` | Tenant, provider, provider subscription ID, plan version, status, current period, trial dates, cancel-at-period-end, provider state version |
| `subscription_items` | Subscription, price ID, quantity, metered item key |
| `entitlement_grants` | Tenant, entitlement key, limit/value, source subscription/version, valid-from/to |
| `payment_transactions` | Tenant, provider payment/order/invoice reference, amount, currency, status, timestamps, redacted metadata |
| `billing_webhook_inbox` | Provider event ID, account/provider, received time, verified flag, processing status, attempt count, minimal canonical payload/digest, processed time |
| `invoices` | Tenant, provider invoice ID, invoice number, amount/tax/currency, issue/due/paid dates, secure document object reference |
| `refunds` | Tenant, payment reference, requested/refunded amount, status, reason, actor and provider reference |
| `usage_events` | Tenant, event type, logical source ID, quantity, unit, occurred time, idempotency key, metadata digest |
| `usage_period_rollups` | Tenant, metric, period, quantity, aggregation version |
| `billing_reconciliation_runs` | Provider, period, started/completed, discrepancy counts, report reference, operator |

All tenant-scoped billing rows use RLS. Provider webhook event IDs have a unique provider-scoped constraint. Monetary values use integer minor units and explicit ISO currency; do not use floating-point. Do not store card PAN, CVV, bank account credentials or raw payment secrets. Store provider references and use provider-hosted payment method flows.

### 4.4 Usage metering contract

Define billable units before writing billing code:
- Bill one **unique logical live operation** when it first crosses the authorized dispatch boundary, identified by tenant + proposal/action ID + billable event type.
- Count once, irrespective of HTTP retries, Edge lease reclaims or repeated webhook/event delivery.
- Shadow proposals, denied actions, no-op actions, expired proposals, approvals rejected and proposals cancelled before dispatch are not billable live operations.
- State explicitly in the commercial agreement whether a dispatched operation that later fails or needs reconciliation counts. Recommended initial rule: count the first authorized dispatch attempt if the customer received the governed execution service, and expose failed/reconciled counts separately; no duplicate charges for retries. Validate with buyers before contract.
- Meter target type, environment, agent runs, model usage and storage only if those metrics are separately described and visible. Do not silently meter “API calls” when the contract sells governed actions.
- Store usage as append-only events with a stable logical idempotency key. Rollups are derived and rebuildable; usage events are the audit source.
- Give users current-period usage, included quantity, forecast, hard/soft cap and billing-period reset time.
- Enforce quotas in the backend and database/worker claim path, not the frontend.
- Quota exhaustion fails closed for new eligible work with a clear status; it must not bypass policy or retroactively change existing approved work. Provide configurable warn, queue and hard-stop behavior with explicit customer agreement.

### 4.5 Entitlements

Use a centralized `EntitlementService` with keys such as:
- `org.members.max`
- `env.count.max`
- `edge.instances.max`
- `targets.max`
- `agents.max`
- `actions.live.monthly`
- `agent_runs.monthly`
- `ai_budget.monthly_minor_units` or token sublimits
- `evidence.retention.days`
- `audit.export.enabled`
- `sso.oidc.enabled`
- `mcp.enabled`
- `python_sdk.enabled`
- `customer_managed_edge.enabled`
- `support.sla_tier`

Check entitlements server-side for every relevant create, run, dispatch, export and admin operation. Cache only with tenant + entitlement version keys and short invalidation bounds. Subscription past-due handling must be an explicit grace policy; never revoke audit read access or destroy customer data because a webhook was delayed. Paid entitlement does not enable live writes.

---

## 5. Backend API and event contracts

### 5.1 Existing APIs to preserve

Preserve the current OpenAPI 3.1 endpoints for health, auth config / OIDC, allowed actions, change proposal submission/list/detail, events, approvals and Edge operations. Preserve current API error semantics including `404 NOT_FOUND` for cross-tenant resource concealment and `409 IDEMPOTENCY_CONFLICT` for changed request under a reused key.

### 5.2 Proposed commercial API surface

Use the existing API conventions, schemas and request IDs. Exact route names must be added to OpenAPI before handlers are implemented.

| Route | Purpose | Required control |
|---|---|---|
| `GET /v1/me` | Current identity and active organization | Session / identity |
| `GET /v1/organizations` | List organizations for identity | Verified membership |
| `POST /v1/organizations` | Create organization + tenant | Provisioning idempotency |
| `GET /v1/organizations/{id}` | Organization details | Membership + RLS |
| `PATCH /v1/organizations/{id}` | Change profile/settings | Owner/admin |
| `GET /v1/members` | List tenant memberships | Admin |
| `POST /v1/invitations` | Invite member | Admin, quota and email throttle |
| `POST /v1/invitations/{id}/accept` | Accept invitation | Verified identity + single-use token |
| `POST /v1/members/{id}/roles` | Grant/revoke role | Admin, SoD and audit |
| `GET /v1/environments` | List environments | Membership |
| `POST /v1/environments` | Create environment | Admin + entitlement |
| `GET /v1/targets` | List connection metadata | Operator/admin |
| `POST /v1/targets` | Register target metadata | Admin; secrets stay at Edge |
| `POST /v1/edges/enrollments` | Issue single-use enrollment challenge | Admin and expiry |
| `POST /v1/edges/{id}/revoke` | Revoke Edge | Security admin |
| `GET /v1/usage/current` | Current usage and quotas | Billing admin/owner |
| `GET /v1/billing/plans` | Published plan catalog | Public/authenticated |
| `POST /v1/billing/checkout-sessions` | Start provider checkout | Owner/billing admin |
| `GET /v1/billing/subscription` | Current subscription | Billing admin/owner |
| `POST /v1/billing/portal-sessions` | Provider-hosted payment method portal | Billing admin/owner |
| `POST /v1/billing/webhooks/{provider}` | Receive provider events | Signature + inbox idempotency |
| `GET /v1/billing/invoices` | List invoice metadata | Billing admin/owner |
| `POST /v1/exports` | Request scoped export | Auditor/admin + entitlement |
| `GET /v1/exports/{id}` | Export status/download | Same tenant, expiring signed URL |
| `POST /v1/support/access-requests` | Request time-bound support access | Customer approval / internal control |

Use pagination cursors for event and audit histories. Limit payload sizes. Reject unknown properties for sensitive writes. Every mutation requires idempotency where retries are possible. Use RFC 3339 UTC timestamps, UUID identifiers, integer amounts and versioned schemas. Never accept a caller-supplied `tenant_id`, `organization_id`, role, reviewer or environment authority as proof of permission; resolve from authenticated principal and membership.

### 5.3 API response and error contract

Every error includes stable `code`, safe `message`, `request_id` and optionally retry guidance. Avoid disclosing whether another tenant's identifier exists. Do not include SQL, stack traces, credentials, raw provider webhook body or model prompt in customer-visible errors.

Required error categories: unauthenticated, forbidden, not found, invalid request, unknown field, type mismatch, idempotency conflict, policy unavailable/deny, approval required/expired, stale precondition, rate limited/quota exhausted, subscription entitlement required, provider unavailable, Edge unavailable, reconciliation required and internal error.

### 5.4 Webhooks from Handrail

For outgoing customer event subscriptions:
- Require HTTPS; block private, loopback, link-local and metadata destinations; perform DNS resolution checks and revalidate redirects/rebinding.
- Sign payload with key ID, timestamp and HMAC; include event ID and tenant scope.
- Use retry with exponential full jitter, bounded attempts, delivery ledger and dead-letter view.
- Provide event replay with stable event ID and idempotency instructions.
- Never send unredacted PII or signing secrets.
- Customer webhook secrets rotate with overlapping verification window.

### 5.5 OpenAPI and SDK compatibility

The OpenAPI document is the source for route contracts. Generate or verify typed clients where existing SDK architecture allows. Version breaking changes via explicit API version or schema version; keep additive changes backward compatible. Include API examples, auth scope requirements, idempotency semantics, retry behavior and error catalog. SDK defaults must not conceal a failed/ambiguous result.

---

## 6. Billing, payments and subscriptions

### 6.1 Commercial model

Start invite-first with a small number of paid design partners. Use a configurable catalog and one primary payment provider. Do not hardcode prices in React or authorization logic.

A sensible packaging structure to test:
- **Shadow / Evaluation:** non-production and shadow-only capabilities, bounded retention and fair-use quotas.
- **Team / Growth:** paid governed-action usage, core review/evidence, limited environments and member seats.
- **Enterprise:** negotiated usage, customer-managed Edge, SSO, contractual retention, dedicated deployment options and support commitments only where implemented.

The exact prices, action allowance, seat limits, overage price, retention, annual discount, minimum term and cancellation terms are commercial hypotheses. The existing PRD has pricing hypotheses, but buyer interviews and cost-to-serve analysis must validate them. Keep plan data editable through controlled admin/catalog release, not through frontend constants.

### 6.2 Provider selection

For an India-based business, make the provider swappable behind a `BillingProvider` interface. Razorpay is the pragmatic first integration candidate for an India-focused checkout/subscription flow, subject to merchant underwriting, account availability, supported payment methods and recurring mandate setup. Razorpay documents both subscriptions and webhook-driven subscription events: [Subscriptions](https://razorpay.com/docs/payments/subscriptions), [subscription webhooks](https://razorpay.com/docs/webhooks/subscriptions) and [general webhooks](https://razorpay.com/docs/webhooks).

Stripe should not be the launch dependency for a newly created Indian merchant account: its official support page currently states India onboarding is invite-only and limited to selected businesses, with a focus on international expansion. Check eligibility directly before committing: [Stripe India account availability](https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india?locale=en-GB).

Provider interface:

```ts
interface BillingProvider {
  createCustomer(input: CreateCustomerInput): Promise<ProviderCustomer>;
  createCheckout(input: CheckoutInput): Promise<CheckoutSession>;
  createPortalSession(input: PortalInput): Promise<PortalSession>;
  verifyWebhook(rawBody: Uint8Array, headers: Headers): Promise<VerifiedProviderEvent>;
  fetchSubscription(providerSubscriptionId: string): Promise<ProviderSubscription>;
  cancelSubscription(input: CancelInput): Promise<ProviderSubscription>;
  refund(input: RefundInput): Promise<ProviderRefund>;
  reconcile(input: ReconcileInput): Promise<ProviderReconciliation>;
}
```

Store provider IDs and normalized internal state; never make provider-specific state strings leak through the entire domain layer.

### 6.3 Checkout flow

1. Authenticated owner/billing admin selects a published plan and interval.
2. Backend loads active price and computes amount/currency from trusted catalog.
3. Backend creates a pending checkout record with organization/tenant, user, plan version, price, idempotency key and expiry.
4. Backend asks provider to create a checkout session/order; browser receives only provider checkout data or hosted URL.
5. Browser completion is a user-experience signal only.
6. Provider webhook arrives at a dedicated endpoint; verify signature against exact raw request bytes before parsing/processing.
7. Insert provider event ID into `billing_webhook_inbox` under a unique constraint. Duplicate delivery is acknowledged without repeating side effects.
8. Normalize event and transition subscription/payment transaction with compare-and-set and provider event ordering safeguards.
9. Recompute entitlements transactionally or schedule a durable entitlement reconciliation job.
10. Emit billing audit event and notify customer.
11. Scheduled reconciliation compares provider state to Handrail state and records discrepancies.

Never activate a paid entitlement solely because the browser returns to a success page. Never trust a client-supplied amount, plan ID without catalog lookup or a webhook without signature verification.

### 6.4 Subscription state machine

Use internal states:
- `pending_payment`
- `trialing`
- `active`
- `past_due`
- `grace_period`
- `paused`
- `cancel_at_period_end`
- `canceled`
- `incomplete_expired`
- `suspended`

Allowed transitions are explicitly defined and tested. Delayed/out-of-order webhook events must not move a newer subscription state backwards. Use provider timestamps, event ID deduplication and provider reconciliation as source of truth when necessary.

Cancellation records requested date, effective date, actor and reason. Decide whether access remains through paid period end. Refund state is independent of subscription cancellation. Refunds are permissioned and audited.

### 6.5 Billing security and accounting

- Provider webhook endpoint is rate limited and isolated from browser cookie auth.
- Store webhook secret in secrets manager; rotate using overlap procedure.
- Keep raw body only as long as required for replay/debugging and encrypt it; prefer minimal canonical event storage.
- Use signed provider references, not trust browser payment IDs.
- Restrict refund authority to billing admin / owner and support dual approval for large refunds.
- Generate invoice metadata and store provider-generated tax invoice/document reference. Do not invent GST tax calculations.
- Reconcile orders, payments, settlements, refunds, chargebacks, invoices and subscription status.
- Log all manual adjustments with actor, approval, provider reference and reason.
- Build a customer portal for plan/status/renewal date, usage, payment method, invoices, cancellation and support.
- Do not store card or bank credentials.

### 6.6 India recurring-payment and tax readiness

RBI's Digital Payments – E-mandate Framework, 2026 was issued on 21 April 2026 and is effective immediately. It covers recurring transactions on cards, PPIs and UPI and sets requirements around mandate registration/revocation, authentication, pre/post-transaction notifications and transaction limits. Design recurring billing around the payment provider's compliant mandate flow; do not implement recurring debits yourself. See the [official RBI notification](https://www.rbi.org.in/scripts/FS_Notification.aspx?Id=13374) and [RBI announcement](https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx?prid=62594).

For GST, invoice and export-of-service treatment, obtain an Indian chartered accountant's review before charging customers. Product engineering should support configurable legal entity, GSTIN, customer tax identity, place-of-supply, currency, tax breakdown, invoice number series and export metadata. These fields do not replace the legal/tax determination. CBIC's guidance on export of services is a starting reference: [CBIC Circular 161/17/2021-GST](https://cbic-gst.gov.in/pdf/Circular-No-161-14-2021-GST.pdf).

---

## 7. Model gateway, connectors and target safety

### 7.1 Model layer is a planner, never an authority

Retain ADR-013:
- Provider capability registry states tool calling, schema support, region, data classification and retention capabilities.
- Route only to providers meeting tenant policy; no privacy/residency downgrade during failover.
- Reserve budget before request and settle actual usage after completion.
- Tool firewall normalizes and validates tool names/arguments and blocks forbidden tools.
- Prompt, response and trace content is redacted before persistence.
- No model can set `tenant_id`, target credential, approval identity, policy decision, entitlement or execution mode.
- Security violation does not trigger a permissive schema-repair or retry loop.
- Local model endpoints require operator-managed authentication and network allowlists; they are not trusted merely because they are local.

### 7.2 Connector contract

For every connector:
- Typed operation schema, version, allowed fields and row/object cap.
- Explicit precondition/readback contract.
- Stable operation ID and idempotency semantics.
- Target-side idempotency ledger or provider-native equivalent.
- Retry classification: retryable, permanent, unknown outcome.
- Compensation semantics explicitly declared as `compensating_action` or `none`.
- Secret stays in customer execution boundary.
- TLS peer verification and destination allowlists.
- Independent conformance tests including commit ambiguity and partial failure.

A connector without a reliable target idempotency or reconciliation strategy must report uncertain outcomes and must not automatically retry a non-idempotent mutation.

### 7.3 Production target authorization

For a PostgreSQL customer target:
- Customer DBA creates a dedicated role with only the required `EXECUTE` permission on the reviewed function or, for a specifically approved operation, narrow column/row permissions.
- Agent credentials cannot connect directly to the target.
- Edge has a dedicated secret file / secret-manager reference and verifies TLS CA/hostname.
- Function enforces business invariants, resource ownership, row count and version checks; operation ID is inserted into a unique target ledger in the same transaction as the business effect.
- Control Plane has no target DB DSN.
- Partner shadow mode uses a separate read-only role and zero write permission.
- Shadow environment rejects live mode, never queues APPLY/UNDO and Edge locally rejects mutations.
- Any future live environment requires a signed, customer-reviewed operation and a separate risk gate. A paid plan is not that gate.

### 7.4 Evidence truthfulness

Use these external-facing result labels:
- `attempted`: Handrail created or dispatched an execution attempt.
- `executed`: target or connector reported execution, but independent postcondition has not yet been established.
- `verified`: target receipt and independent readback prove the defined postcondition.
- `failed`: evidence establishes failure/rollback.
- `reconciliation_required`: outcome remains ambiguous and requires reconciliation; never display success.

The evidence verifier must check trusted key history, canonical digest, signatures, sequence continuity, previous-hash linkage, receipt linkage and known anchors. If a receipt embeds its own public key, that only establishes self-consistency. Production trust requires a public key obtained from an independently trusted registry or pinned out-of-band key. Probe signing key must be outside the process being probed.

---

## 8. Production infrastructure and deployment

### 8.1 Reference hosting architecture

The first hosted Control Plane can use one cloud provider and one region. For an India-first customer base, AWS Mumbai (`ap-south-1`) is a reasonable planning default, subject to customer residency, latency, legal review and actual account setup. This is a proposed choice, not a repository fact.

```text
Customer Browser / Agent SDK
          |
    DNS + TLS + WAF
          |
   Load Balancer (HTTPS)
          |
  Control Plane API (2+ stateless tasks)
          |                      Private PostgreSQL 16         Workers (separate process)
  Multi-AZ / PITR                |  - outbox dispatch
          |                      |  - billing reconciliation
  encrypted backups              |  - usage/retention jobs
                                 |
                   Signed outbound HTTPS
                                 |
                     Customer-side Edge
                                 |
                    Customer target system
```

Suggested AWS building blocks:
- Route 53 or existing DNS provider for zones and records.
- ACM-managed TLS certificates.
- Application Load Balancer with WAF rules and rate limiting.
- ECS Fargate for API, web serving and worker processes; separate task definitions and IAM roles.
- RDS PostgreSQL 16, private subnets, Multi-AZ when production traffic/contracts justify it, encryption with KMS, automated backups and point-in-time restore.
- S3 for encrypted, tenant-scoped evidence exports and backup artifacts, with bucket policy, versioning where needed and lifecycle retention.
- Secrets Manager for production credentials and signing secrets; KMS for key encryption/signing integration where supported.
- CloudWatch logs/alarms plus existing OpenTelemetry instrumentation and a compatible metrics/tracing backend.
- SES or a managed transactional email provider for invitations, login notifications, receipts and billing notices.
- Terraform or equivalent IaC; no console-only production infrastructure.

A lower-cost managed platform can be considered for early pilots, but it must provide private database networking, controlled secrets, deployment rollback, backups/restore, per-service identity and logs. Do not sacrifice RLS, network isolation or backups to reduce monthly cost.

### 8.2 Network boundaries

- Public: HTTPS entrypoint only.
- Private: API-to-PostgreSQL, API-to-worker coordination and internal telemetry.
- Customer network: Edge-to-target and Edge-to-Control-Plane outbound TLS.
- No public database port.
- No inbound customer Edge port.
- No Docker socket mount in application containers.
- Cloud admin access through SSO/MFA, role assumption, short-lived credentials and audit.
- Restrict egress from workers to required providers/endpoints; use SSRF protection for user-configured webhook destinations.
- Isolate staging and production accounts/projects, databases, secrets, storage and provider keys.

### 8.3 Environments

| Environment | Data | Purpose | Isolation |
|---|---|---|---|
| Local | Synthetic | Developer feedback | Local Compose, no production secrets |
| CI | Disposable synthetic | Repeatable test evidence | Ephemeral isolated services |
| Development | Synthetic | Shared integration | Separate database, keys, storage and email sandbox |
| Staging | Synthetic/anonymized | Release rehearsal | Production-like topology, separate billing sandbox |
| Production | Customer metadata and authorized evidence | Customer use | Private DB, managed secrets, backups, TLS, monitoring |
| Customer Edge | Customer target data | Target execution | Customer network, dedicated secrets and outbound-only connection |

Do not restore production backups into staging unless the data is first sanitized and the process is authorized. Use separate payment accounts or gateway test/live modes and separate webhook secrets.

### 8.4 Configuration and secrets

Validate configuration at process startup with Zod. Missing production configuration must fail fast. Keep public, non-secret config distinct from secret references.

Illustrative configuration keys (names must be aligned with the actual config schemas before implementation):

```text
NODE_ENV=production
HANDRAIL_PUBLIC_BASE_URL=https://app.example.com
HANDRAIL_API_BASE_URL=https://api.example.com
HANDRAIL_DEPLOYMENT_MODE=hosted-control-plane
HANDRAIL_DEFAULT_ENVIRONMENT_MODE=shadow
DATABASE_URL_FILE=/run/secrets/cp_database_url
COOKIE_SECRET_FILE=/run/secrets/cp_cookie_secret
CSRF_SECRET_FILE=/run/secrets/cp_csrf_secret
HANDRAIL_SIGNING_PRIVATE_KEY_FILE=/run/secrets/signing_private_key
HANDRAIL_SIGNING_PUBLIC_KEY_FILE=/run/secrets/signing_public_key
HANDRAIL_OIDC_ISSUER=https://identity.example.com/
HANDRAIL_OIDC_CLIENT_ID=<configured-client-id>
HANDRAIL_OIDC_REDIRECT_URI=https://app.example.com/auth/oidc/callback
HANDRAIL_OIDC_ALLOWED_GROUPS=<approved-group-list>
HANDRAIL_BILLING_PROVIDER=razorpay
HANDRAIL_BILLING_WEBHOOK_SECRET_FILE=/run/secrets/billing_webhook_secret
HANDRAIL_EMAIL_PROVIDER=<approved-provider>
OTEL_EXPORTER_OTLP_ENDPOINT=<private-endpoint>
HANDRAIL_EVIDENCE_BUCKET=<private-bucket>
HANDRAIL_ENVIRONMENT_ID=<provisioned-id>
```

Never put real values in docs or checked-in `.env` files. Use local `.env.example` with clearly fake placeholders. Production secret access is read-only by runtime role where possible. Signing key rotation must retain prior public-key history for offline verification. Rotate agent, Edge, OIDC, webhook and support credentials with overlap and revocation tests.

### 8.5 Containers and runtime

- Use Node 24 for the production runtime to match the current CI qualification baseline; the supplied local Node 26 run is not the release runtime standard until separately qualified.
- Multi-stage build, pinned image digests, non-root runtime user, read-only filesystem where practical, dropped Linux capabilities, `no-new-privileges`, health/readiness endpoints, graceful SIGTERM and bounded drain.
- Separate API, worker and web container responsibilities.
- Migrations run once as a dedicated migration identity, never as the application runtime user.
- Run deployment smoke tests and schema compatibility checks before shifting traffic.
- Use rolling/blue-green deployment with rollback to known immutable image digest.
- Database migrations use expand-and-contract: add nullable/new structures, dual-write/read compatibility if needed, backfill, validate, switch code, then remove obsolete columns in a later release.
- Never downgrade production schema automatically as a generic rollback.

### 8.6 Domains, TLS and email

Required public routes:
- `app.<domain>` — user console.
- `api.<domain>` — public API if separately routed.
- `status.<domain>` — status page, if operated.
- `docs.<domain>` — documentation/help.
- `hooks.<domain>` only if a separate webhook ingress is useful.

Use HTTPS everywhere, HSTS after confirming subdomain readiness, secure HttpOnly SameSite cookies, CSRF protection, CSP and strict CORS allowlists. Configure SPF, DKIM and DMARC for invitation/billing email. Monitor bounce and abuse rates. Do not expose `/metrics`, internal health details or debug routes publicly.

---

## 9. Security hardening and privacy

### 9.1 Application security

- Authentication: OIDC Authorization Code + PKCE S256; verify issuer, audience, signature, nonce, expiry, token age and approved group claims. Enforce MFA for owners, admins, security admins and approvers according to risk.
- Authorization: centralized policy/capability layer; deny by default; resource-level and tenant-level checks at every handler.
- Session: secure cookie, rotation, expiry, revocation, CSRF on mutation, session fixation protection, reauthentication for sensitive settings.
- API: Zod validation, request size limits, rate limits, strict content types, idempotency on mutating operations, safe errors and request IDs.
- Secrets: no tokens in local storage; no secret values in logs, audit payloads, telemetry, model prompts or browser bundles.
- SQL: parameterized queries only; no caller-supplied SQL; action registry controls allowed operations.
- Webhooks: raw-body signature verification, replay protection, event ID deduplication.
- SSRF: hostname/IP allowlist, block private and metadata addresses, DNS rebinding checks, redirect restrictions.
- Browser: CSP, HSTS, strict CORS, secure cookies, clickjacking protection and accessible safe confirmation views.
- Account protection: login throttling, reset/invite token expiry, suspicious activity logs, MFA recovery controls.
- Admin: just-in-time support access, approval and full audit; no unrestricted standing customer-data access.

### 9.2 Infrastructure and database security

- Runtime DB role is not owner/superuser/BYPASSRLS.
- RLS enabled and forced on every tenant-owned table, with a CI inventory test.
- Database in private subnets; TLS required; encryption at rest with managed key.
- Backups encrypted and access-controlled; restoration tested.
- Separate environment/provider credentials and cloud IAM roles.
- Host/container patching and image/dependency scanning.
- Least-privilege IAM; no long-lived access keys in CI. Use GitHub OIDC federation to cloud deployment identity.
- Separate audit log for cloud administrative changes.
- Network segmentation, egress control and WAF protection.
- Signing keys and payment webhook secrets stored in secret manager; key rotation and historical verification tested.

### 9.3 AI and agent-specific risks

- Prompt injection cannot change schema, policy, tenant, approver or tool authority.
- Model output is untrusted data. Tool arguments are schema-validated and checked against short-lived capabilities.
- High-risk or irreversible operations require a human decision under policy.
- Agent delegations are attenuated: child scopes/actions/expiry/call counts cannot exceed parent authority; revocation cascades.
- Checkpoints and trajectories are redacted and tenant-scoped.
- Model provider routing fails closed if residency, retention or classification guarantees cannot be met.
- Budgets reserve before upstream invocation and settle after usage. Budget failure does not switch to an unapproved provider.
- Model outage or invalid output cannot cause a default-allow operation.
- Agents never receive target DSN/password or platform signing key.

### 9.4 Privacy and retention

Define data classes:
1. **Secrets:** provider secrets, DB credentials, tokens, private keys — never logged or stored in ordinary business rows.
2. **Direct identifiers:** email, user IDs, organization contacts — minimized, access controlled and retained only as required.
3. **Customer business data:** target fields and snapshots — minimize; default to explicit approved display/concurrency columns.
4. **Operational metadata:** IDs, status, timings, model/provider usage, hashes — minimize and set retention.
5. **Evidence:** immutable audit event and receipt data — redact sensitive values; export and deletion policy must distinguish active and legally retained evidence.

For every data class define purpose, source, processing location, lawful basis/contract, retention, deletion behavior, access roles, subprocessors and breach response. Retention is configurable per customer agreement and plan but must have a minimum supported operational window. Do not use a commercial plan to override a legal hold or customer contract.

India's DPDP Act and Rules have a phased commencement schedule. The official commencement notification dated 13 November 2025 schedules the remaining listed core provisions for 18 months after publication (13 May 2027); certain other provisions commence earlier. Build notice, access, correction, erasure, grievance, security-safeguard and processor capabilities before applicability dates rather than assuming the entire framework is already operative. Verify the current official notification and obtain legal advice: [MeitY commencement notification](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf), [DPDP Rules notification](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf).

Create Terms, Privacy Notice, Acceptable Use, pilot terms, DPA where applicable, subprocessor list, retention schedule, deletion process, security contact and incident notice procedure. These documents require lawyer review and must match actual system behavior. Do not claim GDPR, SOC 2, ISO 27001 or regulatory certification without the appropriate assessment.

---

## 10. Testing and release qualification

### 10.1 Required test layers

| Layer | Required coverage |
|---|---|
| Unit | Policy, state transitions, entitlement decisions, billing normalization, canonicalization |
| Contract | OpenAPI schemas, SDK compatibility, webhook payload validation, event schema versioning |
| Integration | API + PostgreSQL, RLS, membership, invites, subscription and provider sandbox |
| Target adapter | Real PostgreSQL target, least privilege, target function, idempotency ledger, readback |
| Security | Cross-tenant, IDOR, role escalation, session/CSRF, SSRF, secret leakage, prompt/tool injection |
| Concurrency | Simultaneous idempotency, reviewer race, approval-policy drift, lease reclaim, event append, webhook duplicate |
| Failure/chaos | Process kill after target commit, DB timeout, provider outage, Edge disconnect, lease expiry, queue recovery |
| Browser E2E | Signup/invite, login/MFA, org switch, invite member, connect Edge, proposal, approval, usage and billing portal |
| Performance | API steady/burst, worker backlog, DB pool, tenant fairness, model budgets and rate limits |
| Operations | Backup restore, upgrade/rollback, secret rotation, tenant suspend/delete, support access, incident stop |
| Financial | Duplicate webhooks, out-of-order events, payment failure, cancellation, prorations, refund, reconciliation and invoice parity |

The PR #12 CI has meaningful qualification, but the production suite must add commercial and lifecycle paths. A smoke/fault-injection test is not a substitute for actual separate-process termination or separate-host recovery where those are claimed.

### 10.2 Tenant isolation matrix

For at least two test tenants:
- Read/list/detail by foreign proposal ID.
- Attempt user/membership/role/invitation lookup across tenant.
- Cross-tenant target, Edge, environment and action IDs.
- Cross-tenant audit/event/evidence/export.
- Background job carrying a mismatched tenant ID.
- Cache key contamination (if a cache is introduced).
- Billing subscription/invoice/usage visibility.
- Webhook event attached to wrong tenant.
- Org switch with stale session and revoked membership.
- Support elevation after expiry or customer rejection.

Expected: no data leak; write attempts fail; no existence leak where policy requires 404; tests run as the restricted runtime role.

### 10.3 Payment and entitlement matrix

- Checkout amount changed in browser — ignored/rejected; server catalog wins.
- Browser success redirect with no webhook — no active paid entitlement.
- Valid webhook duplicate — one state transition.
- Invalid signature — rejected and not processed.
- Same provider event ID — one inbox record.
- Out-of-order subscription events — no backwards transition.
- Payment failure — explicit past-due/grace state.
- Cancellation at period end — entitlement valid only through agreed expiry.
- Refund — payment and subscription status reconciled separately.
- Webhook outage — reconciliation job repairs state.
- Quota exhausted — new work safely blocked, existing work reconciled.
- Payment provider unavailable — no false active subscription.
- Tenant A subscription cannot modify Tenant B entitlement.

### 10.4 Release gates

A release candidate can be promoted only when:
- Required CI jobs pass on exact source SHA.
- Migrations succeed on empty and previous-version databases.
- PostgreSQL FORCE RLS and cross-tenant tests pass under runtime role.
- No unresolved critical/high exploitable vulnerability without explicit, time-bound risk acceptance approved by security owner.
- Browser E2E passes on staging.
- Real target adapter test proves success, failure, stale state, post-commit ambiguity and readback in synthetic environment.
- Backup restore and deployment rollback are rehearsed.
- Billing provider sandbox lifecycle passes (unless a documented no-charge invite-only release is selected).
- All critical observability alerts are tested.
- Support, incident and customer communication runbooks are available.
- G6 partner requirements are completed before partner target connection.
- G7 stays disabled except for a separately approved live extension.
- The release evidence bundle records every NOT RUN with reason.

---

## 11. Observability, reliability and incident operations

### 11.1 Service-level objectives

Start with internal targets; do not publish an SLA until sufficient production observations and contractual support capacity exist.

Proposed initial objectives:
- Control Plane API availability: 99.5% monthly for paid MVP, measured from external synthetic probes.
- API latency: p95 below 500 ms for non-target API requests under documented load profile.
- Proposal persistence: accepted proposal must have durable identity and event before HTTP success/accepted response.
- Evidence: no silent loss; every accepted proposal can be reconciled to events/receipt or explicit unresolved state.
- Queue age: warn at 60 seconds, critical at 5 minutes for eligible queue in healthy target environments; tune from pilot.
- Recovery: RPO 15 minutes and RTO 4 hours as initial business objectives, not guarantees until restore/region exercises measure them.
- Security incident acknowledgement: internal on-call target and customer notification timing documented contractually.

### 11.2 Metrics

Use existing OpenTelemetry instrumentation and bounded labels. Do not put tenant IDs, user IDs, proposal IDs, emails or target identifiers into unbounded metric labels.

Platform metrics:
- request count, error rate, p50/p95/p99 latency by route class;
- DB pool saturation, query timing, transaction abort/deadlock count;
- worker heartbeat, active leases, expired leases, claim latency, retry and DLQ depth;
- proposal counts by state and mode;
- time spent awaiting approval;
- execution attempts by outcome (attempted/executed/verified/failed/reconciliation_required);
- evidence append/verification/export failures;
- Edge last heartbeat age and policy bundle staleness;
- model provider latency, tokens/cost, budget reserve/release failure;
- subscription transitions, webhook lag, failed webhook processing, reconciliation discrepancies;
- tenant usage and quota consumption via protected tenant dashboards, not global metrics labels.

### 11.3 Alerts and runbooks

Create alerts for:
- API unavailable, elevated 5xx, latency breach.
- PostgreSQL unavailable, connection exhaustion, storage growth, replication lag.
- Audit append or signature verification failure.
- Reconciliation backlog or target outcome unknown.
- Edge stale heartbeat, policy bundle expiry, repeated auth failure.
- Kill switch activated or unexpected APPLY/UNDO attempt in shadow.
- Billing webhook lag, failed payment reconciliation or invoice mismatch.
- Backup failure, backup age threshold or restore test failure.
- Critical secret exposure / credential revocation event.
- High resource usage and noisy tenant quota breach.

Incident process: detect → assign incident owner → assess blast radius → disable affected dispatch / revoke credentials → preserve evidence → restore safe service → verify customer impact → notify customer under agreement → remediate → post-incident review. Every runbook names who can perform the action, required approval, safe rollback, evidence path and customer communication template.

### 11.4 Backups and disaster recovery

- RDS automated backup / PITR with retention set by business and contract.
- Periodic encrypted snapshots copied to a separate account or protected location.
- S3 versioning / lifecycle for evidence exports and release artifacts; access logged.
- Restore drills into isolated environment; never test restore by overwriting production.
- Measure actual RPO/RTO and record database size, restore time and application verification.
- Back up configuration and IaC, not plaintext secrets. Recovery must provision new secrets or rehydrate them from secret manager under dual control.
- Test signing-key history restore and verify historical receipts.
- Customer Edge local state has its own durable volume/backup and rebuild/re-enrollment process.
- Document which target systems are customer-managed and outside Handrail backup responsibility.

### 11.5 Support and customer lifecycle operations

Provide:
- Public support email/ticket route and security contact.
- Customer admin guide and agent integration guide.
- Status page and maintenance notifications.
- Incident severity levels, support hours and escalation path.
- Customer-controlled suspend/revoke Edge and API credentials.
- Customer data export and deletion request workflow.
- Tenant suspension without deleting audit evidence.
- Billing dispute and refund handling.
- Support case audit and time-boxed elevated access.

---

## 12. CI/CD, release, deployment and rollback

### 12.1 Protected CI pipeline

Preserve the current 18-workspace checks and PR #12 qualification jobs. Production pipeline must additionally validate:
- Frozen lockfile and supported runtime version (Node 24 baseline).
- Build, typecheck, lint, unit, integration, PostgreSQL, MySQL where supported.
- Security and policy regression.
- Real PostgreSQL tenant RLS and concurrency.
- Browser route and critical workflow tests.
- Billing provider sandbox contract tests.
- Container build, Trivy, Gitleaks, CycloneDX SBOM and image digest recording.
- Secret/config schema validation.
- IaC plan/policy checks.
- Migration compatibility and rollback plan.
- Artifact attestation/signing as signing infrastructure becomes available.

Pin third-party GitHub Actions to full commit SHA. Use least-privilege workflow permissions. Use GitHub OIDC for cloud deployments; never store long-lived cloud credentials in repository secrets when federation is available. Production deploy requires protected branch, review and environment approval.

### 12.2 Deployment workflow

```text
Pull request
   ↓
Static / unit / integration / security / adapter / browser
   ↓
Build immutable images + SBOM + scan
   ↓
Review and merge
   ↓
Deploy same image digest to staging
   ↓
Apply backward-compatible migrations
   ↓
Smoke + tenant isolation + billing sandbox + synthetic target test
   ↓
Manual production approval
   ↓
Canary / rolling deploy
   ↓
Health, error, queue and reconciliation observation
   ↓
Promote or rollback application image
```

Rollback rules:
- Application image can be rolled back to previous compatible image.
- Database schema must remain backward compatible during the rollback window.
- Do not automatically reverse destructive migrations.
- Disable a feature flag to stop a new feature; keep audit and evidence read-only.
- If target execution is uncertain, enter reconciliation; never “roll back” a database update without checking target state.
- Billing events are reconciled, not deleted or reversed by rolling back the application.

### 12.3 Release artifact set

For each release retain:
- Source commit SHA and branch.
- Container image digests.
- SBOM and vulnerability scan.
- Migration versions and result.
- Test report and exact CI run.
- Deployment manifest/config schema version.
- Release notes and feature flags.
- Backup/restore proof reference.
- Rollback instructions and operator approval.
- Known limitations and NOT RUN items.

---

## 13. Legal, commercial and launch readiness

### 13.1 Customer-facing documentation

Minimum:
- Terms of Service / Master Service Agreement (depending on sale).
- Privacy Notice.
- Acceptable Use Policy.
- Pilot / subscription order form.
- Data Processing Agreement where applicable.
- Security overview and architecture boundary.
- Subprocessor list and processing locations.
- Retention and deletion policy.
- Incident and security disclosure contact.
- SLA only if operationally supportable.
- Billing, cancellation, renewal, refund and overage terms.

Documents must describe actual data flow, retention, provider behavior and supported security controls. A feature in a roadmap cannot be described as already available.

### 13.2 India business and finance setup

Before charging:
- Confirm legal contracting entity, bank account and payment-provider onboarding.
- Obtain CA advice on GST registration, tax invoice requirements, place of supply, domestic vs export services, foreign currency settlement and return/reporting obligations.
- Configure provider settlement reconciliation and accounting ledger.
- Define refund/credit-note process, dispute handling and customer cancellation terms.
- Review RBI recurring mandate rules for subscription payment methods.
- Confirm export documentation and eligibility before representing a foreign transaction as an export of services.

### 13.3 Launch strategy

Use controlled stages:
1. Internal dogfood with synthetic data.
2. Invite-only alpha with trusted engineering users.
3. Shadow-only design partner pilot under signed scope and G6.
4. Paid pilot, after commercial and customer security approvals; live write extension only if separately authorized.
5. Limited general availability with invite-based organization creation, working billing/support and on-call.
6. Public self-service signup only after abuse controls, tenant lifecycle, payment reconciliation, capacity and support can absorb unreviewed signups.

For early MVP, invite-first is safer than open signup. The web application can be publicly accessible while tenant creation remains invite-gated. A paid subscription still does not unlock live execution.

### 13.4 Commercial scorecard

Measure:
- Time from invite to first valid proposal.
- Time from install to Edge healthy.
- Percent of proposals correctly classified after customer adjudication.
- Time to human review.
- Number of verified executions vs unresolved outcomes.
- False allow / false deny from an agreed labelled sample.
- Integration and support hours per tenant.
- Monthly active organizations and retained organizations.
- Actions dispatched and independently verified.
- Gross margin including deployment, storage, provider and human support cost.
- Subscription collection, failed payments, refunds and churn.
- AI and connector cost per tenant/feature.

Do not claim prevented losses without counterfactual evidence. Do not claim security certification based on internal test success.

---

## 14. Implementation epics and file-level work

This is the executable engineering backlog. It is grouped by product system and dependencies, not calendar day.

### Epic P0 — Candidate consolidation and release governance
**Likely surfaces:** `.github/workflows/`, `docs/STATUS.md/`, `docs/runbooks/`, PR stack and branch protection.
- Reconcile local `feat/handrail-v2` against public PR #12 candidate.
- Confirm stacked PR bases and exact merge order.
- Establish a protected production source branch, required reviewers/status checks and release tag convention.
- Freeze Node/pnpm/runtime/image versions.
- Add candidate manifest generation to release evidence.
**Acceptance:** one authoritative candidate SHA with all mandatory checks and no undocumented branch divergence.

### Epic P1 — Identity and organization membership
**Likely surfaces:** `db/migrations/`, `packages/proposal-domain/`, `apps/control-plane-api/`, auth routes and `apps/web/`.
- Add global identity link without breaking tenant-local user IDs.
- Add invitation lifecycle, expiry, resend, revoke, acceptance and membership suspension.
- Add role grant table and centralized capability evaluator.
- Enforce separation of duties and MFA assurance for privileged actions.
- Add org switcher and member-management views.
- Add security audit events for account changes.
**Acceptance:** identity can join two test tenants; tenant A cannot see or administer tenant B; revoked membership loses access promptly; invite replay fails.

### Epic P2 — Tenant lifecycle and RLS completeness
**Likely surfaces:** migrations 004–008 (final numbering to verify), tenant store, RLS helpers, background worker context, export and webhook paths.
- Produce machine-readable inventory of all tables and their tenant classification.
- Add FORCE RLS to every tenant-owned row table.
- Extend transaction-local `app.tenant_id` context to new identity membership, billing and operations queries.
- Add composite tenant-aware foreign keys on new tables.
- Add migration tests and cross-tenant fixtures.
- Implement create/suspend/close/delete lifecycle state transitions.
**Acceptance:** tests under runtime role prove no unscoped read/write, cross-tenant reference, worker context bleed or export/billing leakage.

### Epic P3 — Customer onboarding and integration management
**Likely surfaces:** API routes, OpenAPI, target/edge metadata, enrollment protocol, console systems/agents/settings.
- Idempotent organization/tenant provisioning.
- Invitation emails and onboarding state.
- Edge enrollment challenge with short TTL, one-use token and explicit tenant/environment binding.
- Edge heartbeat, revoke, re-enroll and version reporting.
- Target connection metadata and secret reference validation; actual credentials stay customer-side.
- Action definition review and policy publication.
**Acceptance:** fresh invited customer goes from verified identity to shadow proposal without operator SQL or manual DB edits.

### Epic P4 — Production execution assurance
**Likely surfaces:** action contracts, edge gateway, connectors, workers, target fixture and integration tests.
- Complete actual PostgreSQL target integration for the canonical action.
- Prove target-side transaction + operation ledger + version check.
- Prove post-commit process kill and reconciliation.
- Prove post-approval policy change invalidates approval before dispatch.
- Prove Edge token revoke and lease epoch fencing.
- Require independent readback before `verified`.
- Improve external probe trust anchor; do not use self-embedded public key as trust.
**Acceptance:** no duplicate target effect under replay/timeout; unresolved outcomes never display success; shadow target stays unchanged.

### Epic P5 — Usage metering and entitlement service
**Likely surfaces:** `packages/proposal-domain/`, `apps/workers/`, new billing modules, migration and tests.
- Define the billable action event precisely.
- Add append-only usage ledger and unique logical event key.
- Add aggregation and customer-visible usage API.
- Add entitlement evaluator and versioned grants.
- Enforce environment, agent, action, seat, target, retention and AI budget limits in API and worker paths.
- Add warning threshold, soft limit and hard stop.
**Acceptance:** duplicated dispatch/retry events meter once; shadow/denied/rejected events meter zero; quota cannot be bypassed by worker or direct API.

### Epic P6 — Billing and finance
**Likely surfaces:** `apps/control-plane-api/`, `apps/workers/`, `apps/web/`, new provider adapter and webhook tests.
- Add plan catalog and immutable price versions.
- Add Razorpay sandbox adapter behind provider interface.
- Implement checkout, webhook signature verification, inbox deduplication and subscription state machine.
- Implement grace/cancel/refund behavior.
- Add billing portal, invoice references and payment history.
- Add daily provider reconciliation and admin discrepancy view.
- Add tax identity/invoice fields and CA-reviewed configuration.
**Acceptance:** sandbox checkout only activates entitlement after verified provider event; duplicate/out-of-order events do not change paid state incorrectly; reconciliation repairs missed webhooks.

### Epic P7 — Production platform and deployment
**Likely surfaces:** `deploy/`, Terraform/IaC folder to define, Dockerfiles, environment schema and GitHub workflows.
- Create production cloud network, ECS API/worker services, RDS PostgreSQL 16, object storage, secrets, KMS and WAF.
- Separate staging/prod credentials and networks.
- Configure DNS, TLS, SPF/DKIM/DMARC.
- Deploy immutable images and same artifacts across environments.
- Run schema migrations under separate identity.
- Add canary/rolling deployment and rollback procedure.
**Acceptance:** infra reproducible from IaC, no public DB, no long-lived GitHub cloud keys, staging and production isolated and rollback tested.

### Epic P8 — Security and privacy operations
**Likely surfaces:** security middleware, OIDC, RLS, redaction, export/deletion, support console and docs.
- Complete threat model for public multi-tenant account and billing surfaces.
- Add security headers, rate limits, auth abuse controls, CSP and SSRF tests.
- Add support JIT elevation and customer consent trail.
- Add privacy notice version, data export, delete/retention job and subprocessor inventory.
- Add secret/key rotation runbooks and incident security playbook.
- Arrange independent penetration test before broad GA.
**Acceptance:** no unresolved critical bypass in in-scope flows; support access expires/revokes; retention/deletion test has verifiable result.

### Epic P9 — Observability, backup and support
**Likely surfaces:** `@handrail/observability`, `apps/workers/`, deployment, runbooks and support UI.
- Export traces/metrics with bounded labels.
- Build dashboards and alerts for queue, Edge, database, policy, evidence, billing and tenant quota.
- Add heartbeat and reconciliation backlog alert.
- Add encrypted backups and recurring restore rehearsal.
- Document incident severity, customer communication, restore and rollback.
- Add status page/support ticket workflow.
**Acceptance:** alert exercises page the documented owner; restore result recorded; incidents can be triaged without unrestricted data access.

### Epic P10 — Product experience and docs
**Likely surfaces:** `apps/web/src/App.tsx`, existing route components, SDK docs and customer guides.
- Finish responsive and accessible organization, integrations, proposals, evidence, usage and billing routes.
- Remove hardcoded sample values from live console; label demo data.
- Add empty/error/permission/expired/stale/reconciliation states.
- Add quickstart, agent integration, policy authoring, Edge install, troubleshooting and billing docs.
- Add first-run checklist and synthetic walkthrough.
**Acceptance:** a new invited organization can complete setup without developer intervention; critical user journey passes Chromium at desktop and narrow viewport.

---

## 15. Launch checklist and go/no-go

### Product
- [ ] Feature inventory maps every marketed claim to implementation and test.
- [ ] All critical web routes are responsive and accessible.
- [ ] Agent, Edge and human flows use production identity.
- [ ] API/OpenAPI/SDK versions are compatible.
- [ ] Onboarding and first successful shadow proposal work.

### Tenancy and identity
- [ ] Global identity to tenant membership works.
- [ ] Invitations, role changes, revocation and account recovery work.
- [ ] Cross-tenant tests cover proposals, events, agents, Edge, billing, exports and support.
- [ ] FORCE RLS inventory is complete and tested as runtime role.
- [ ] Membership revoke invalidates active access.

### Execution
- [ ] Real PostgreSQL target transaction and target ledger work.
- [ ] Shadow cannot enqueue or execute write tasks.
- [ ] Approval is bound to exact preview/policy/environment and expires.
- [ ] Dispatch rechecks all authority.
- [ ] Idempotency and reconciliation cover pre/post-commit faults.
- [ ] `verified` always has actual target readback and trusted receipt.
- [ ] Gate G7 is separately reviewed and disabled by default.

### Security and privacy
- [ ] OIDC/MFA/session/CSRF controls validated.
- [ ] Secrets are managed, rotated and absent from logs.
- [ ] Container/image/dependency/source scans pass or have approved risk records.
- [ ] SBOM and release artifact integrity retained.
- [ ] PII minimization and redaction tested in logs, prompts, events and exports.
- [ ] Support access is JIT, approved and audited.
- [ ] Privacy notice, retention, export/deletion and processor documents reviewed.

### Infrastructure and operations
- [ ] Production/staging isolated.
- [ ] DNS/TLS/WAF configured.
- [ ] PostgreSQL private, encrypted, backed up and restore-tested.
- [ ] Deploy and rollback tested using immutable artifacts.
- [ ] Metrics, traces, dashboards and actionable alerts available.
- [ ] Incident and recovery runbooks exercised.
- [ ] Support contact and status/maintenance communication available.

### Billing and commercial
- [ ] Merchant account approved and live keys provisioned safely.
- [ ] Published plans/prices and terms reviewed.
- [ ] Checkout, webhook, duplicate/out-of-order event and reconciliation tests pass.
- [ ] Entitlements are enforced server-side.
- [ ] Usage ledger matches customer-visible billable definition.
- [ ] Invoice, refund, cancellation and payment-failure flows tested.
- [ ] GST/accounting treatment reviewed by CA.
- [ ] Customer contract and DPA reviewed by counsel.

### Partner / public launch
- [ ] G6 signed partner scope and DBA approval completed before connecting real target.
- [ ] Partner shadow-only boundary visibly enforced.
- [ ] Public signup only opened after abuse and capacity controls.
- [ ] No live customer write is enabled by plan, payment or support action.
- [ ] Independent security review and known-risk signoff complete.
- [ ] Every NOT RUN item disclosed; no unsupported production or certification claim.

### Final release decision

**Conditional GO for internal and invite-only commercial evaluation** only after identity, tenant isolation, onboarding, production operations and billing sandbox are verified.

**NO-GO for broad public general availability** while any critical identity/RLS/payment/backup/incident control is unverified.

**NO-GO for a partner target connection** until G6 is complete.

**G7 remains disabled** unless a separately documented customer-specific live-write authorization and risk review is approved.

---

## 16. Decisions and external dependencies that cannot be inferred from source code

These require the business owner, customer, identity provider, merchant or legal/tax specialist:
- Contracting legal entity, registered address, bank settlement account, GSTIN and IEC if relevant.
- Domain ownership, DNS access, support mailbox and security contact.
- Cloud account, region, budget ceiling, billing owner and recovery contact.
- Identity-provider tenant, issuer, client ID, redirect URIs, signing keys and MFA/group claim mapping.
- Payment merchant account approval, webhook secret, supported currencies/methods and settlement configuration.
- Transactional email provider and sending-domain verification.
- Customer target inventory, reviewed function/API, DBA privilege grants, CA certificate and network egress rules.
- Customer data classification, retention, subprocessors, security questionnaire, DPA and pilot agreement.
- Operational owner, on-call expectations, incident notification commitments and support hours.
- Price/packaging approval and a definition of billable action.

No credentials or private values should be pasted into code review, this document or chat. Provide them through a secret manager or the approved local setup process. Without these external inputs, the code and deployment package can be prepared, but real production activation must remain blocked.

---

## 17. Source references

### Handrail implementation
- [PR #12 — backend scale, durable harness and qualification](https://github.com/Kshitij-Tripathi87/Handrail/pull/12)
- [PR #12 successful qualification run](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/51904396772)
- [ADR-010 — PostgreSQL FORCE RLS](https://github.com/Kshitij-Tripathi87/Handrail/blob/feat/backend-scale-harness-ug1-ug8/docs/adr/ADR-010.md)
- [ADR-011 — four independent state machines](https://github.com/Kshitij-Tripathi87/Handrail/blob/feat/backend-scale-harness-ug1-ug8/docs/adr/ADR-011.md)
- [ADR-013 — model gateway, budget and tool firewall](https://github.com/Kshitij-Tripathi87/Handrail/blob/feat/backend-scale-harness-ug1-ug8/docs/adr/ADR-013.md)

### Platform and payment references
- [PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [OWASP Multi-Tenant Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html)
- [OWASP ASVS](https://asvs.owasp.org/)
- [NIST Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final)
- [Razorpay Subscriptions](https://razorpay.com/docs/payments/subscriptions)
- [Razorpay Webhooks](https://razorpay.com/docs/webhooks)
- [Stripe India availability](https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india?locale=en-GB)
- [RBI Digital Payments – E-mandate Framework, 2026](https://www.rbi.org.in/scripts/FS_Notification.aspx?Id=13374)
- [MeitY DPDP commencement notification](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf)
- [Digital Personal Data Protection Rules, 2025](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf)
- [CBIC export of services clarification](https://cbic-gst.gov.in/pdf/Circular-No-161-14-2021-GST.pdf)

---

**Document control:** This blueprint is a proposed build specification. It does not certify that the described migrations, routes, billing integration, hosting, legal documents or operational controls have already been implemented. Update each requirement with code reference, test evidence, candidate SHA, reviewer and status as implementation proceeds.
