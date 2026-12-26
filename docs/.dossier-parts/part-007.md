# SOURCE PART 007

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `docs/PILOT_IMPLEMENTATION_PLAN.md`

- Blob SHA: `fe0c6d0f9016ef50b332cf7d88726ee0a4687de28fe4a6eb44376edd67cb0139`
- Characters: 10263

```markdown
# Handrail — 7-Day Pilot Implementation Blueprint & Operating Specification

**Version:** 1.0 (Working Engineering Specification)  
**Baseline Commit:** `d253c149cecd8c1592e14eff25e265653abf783d867466d635b502db37b4b124` (`main`, post-merge CI run `51814667031` 8/8 green)  
**Sprint Window:** 26 December 2026 – 1 January 2027  
**Canonical Operation:** `customer.set_support_tier@1` (`ADR-008`)

---

## 1. Operating Mode Separation (Non-Negotiable)

| Track | Operating Boundary | Target System | Target Mutations |
|---|---|---|---|
| **30-Day Partner Pilot** | Server-locked `SHADOW` (`write_enabled = false`), Edge `HANDRAIL_EDGE_SHADOW_ONLY=true`, OIDC read-only `auditor` console | Partner-owned PostgreSQL 16 via dedicated `handrail_shadow_reader` role (`SELECT` on snapshot columns only) | **Zero (database-enforced + application-enforced)** |
| **7-Minute Product Demo** | Isolated `local-dev` profile (`compose.local-demo.yaml`) demonstrating proposal, approval, atomic write + receipt, readback, idempotency, stale/reconciliation, conditional undo, kill switch | Disposable synthetic PostgreSQL container | Synthetic fixture rows only |
| **Later Live Extension (`Gate G7`)** | Separate signed launch decision, IdP-verified MFA step-up (`amr`/`acr` + fresh `auth_time`), separation of duties, customer-reviewed target function/API | Customer-approved operation | **Explicitly out of scope for the 7-day shadow pilot** |

---

## 2. Pilot Controls Implemented on `feat/pilot-shadow-v1` (PR #9 candidate; not yet merged)

1. **Double-enforced Shadow Lock (`P-04`, `P-11`, `PILOT-SHADOW-001`):**
   - `ControlPlaneService` rejects `mode: "live"` with `403 FORBIDDEN` when `environment.write_enabled === false`, blocks `/approve`, `/apply`, `/undo`, and refuses signing non-`PREVIEW` outbox assignments in `edgeClaimWork()`.
   - `EdgeGateway` supports `shadowOnly: true` (`HANDRAIL_EDGE_SHADOW_ONLY=true`) and refuses `APPLY`/`UNDO` locally.
2. **Database-Enforced Read-Only PostgreSQL Role (`P-05`, `PILOT-SHADOW-002`):**
   - [001_handrail_shadow_reader.sql](../deploy/pilot/sql/001_handrail_shadow_reader.sql) grants column-scoped `SELECT (customer_id, support_tier, version, updated_at)` and enforces `default_transaction_read_only = on`.
   - Verified automatically against real PostgreSQL 16 in CI (`tests/pilot-shadow/postgres-readonly.test.ts`) and via operator CLI (`scripts/pilot/verify-readonly-grants.mjs`).
3. **Snapshot Data Minimization & `NO_OP` Disposition (`P-09`, `ADR-008`, `PILOT-SHADOW-003`, `PILOT-SHADOW-004`):**
   - `compileActionPlan()` reads only primary key, selector, explicit `target.concurrency_columns` (`version`, `updated_at`), `display_columns`, and `writable_columns`; unrelated PII (`email`, `phone`, `payment_reference`) is never fetched from partner databases.
   - `NO_OP` records `proposal.shadow_no_op_recorded` / `proposal.no_op_recorded` (`terminal_reason: "no_op"`) without entering `PENDING_REVIEW` or queueing `APPLY`.
4. **OIDC PKCE Read-Only Observer Access & Strict Production Startup (`P-03`, `PILOT-SHADOW-005`, `PILOT-SHADOW-006`):**
   - `apps/control-plane-api/src/oidc.ts` verifies Authorization Code + `S256` PKCE, `state`, `nonce`, JWKS signature (`RS256`/`ES256`/`EdDSA`), `iss`, `aud`/`azp`, `exp`, `iat`, `nbf`, and group membership, issuing bounded 30-minute read-only `auditor` sessions in production while keeping local login and all production approvals blocked.
   - `validateControlPlaneStartupConfig()` and `validateEdgeRuntimeConfig()` fail fast on missing PostgreSQL `DATABASE_URL`, SQLite fallback, HTTP CP URLs, or dev default secrets, and support `*_FILE` secret mounts.
   - Published OpenAPI 3.1 contract at [control-plane.v1.yaml](openapi/control-plane.v1.yaml).
5. **Shadow-First Observer Console (`P-12`, `P-23`, `PILOT-SHADOW-009`):**
   - Explicit `SHADOW-ONLY OBSERVER` header pill, `SHADOW EVALUATED (No Write)` and `NO-OP (Unchanged)` badges, `SHADOW-ONLY (ZERO WRITES)` environment cards, hidden write/approval controls for `auditor` / shadow proposals, OIDC sign-in button in Settings, mobile layout, and dialog focus return.
6. **Hardened Split Deployment (`P-22`, `PILOT-SHADOW-008`):**
   - Multi-stage non-root Node 24 + `pnpm@11.24.0 --frozen-lockfile` images (`Dockerfile.control-plane`, `Dockerfile.web`, `Dockerfile.edge`).
   - Separate `compose.local-demo.yaml`, `compose.pilot-control-plane.yaml`, and `compose.pilot-edge.yaml` (zero default secrets, zero published DB ports, zero inbound Edge ports, Caddy TLS template, and reproducible PostgreSQL backup/restore rehearsal script).

---

## 3. Release Gates (`G0`–`G7`) & Go/No-Go Matrix

| Gate | Requirement | Status |
|---|---|---|
| **G0 — Product Scope** | Single partner, single PG 16 target, `customer.set_support_tier@1`, `max_rows=1`, 30-day shadow-only | Locked in `ADR-008` |
| **G1 — Source & Contracts** | Clean SHA-256 branch off `d253c14`, OpenAPI 3.1, canonical action/state/NO_OP frozen | Complete |
| **G2 — Shadow Safety** | Server lock + Edge `shadowOnly` + PG 16 `SELECT`-only grant proof + PII non-collection | Verified in CI (`PILOT-SHADOW-001..004`) |
| **G3 — Identity & Console** | OIDC PKCE + JWKS read-only `auditor`, blocked prod approvals, shadow-first UI | Code verified; awaits partner IdP issuer/client config |
| **G4 — Deployment & Ops** | Node 24 frozen non-root images, split CP/Edge Compose, TLS proxy, PG backup/restore rehearsal | Base deployment checks passed in PR #9 CI; file-secret, digest-pinned images and Compose runtime rehearsal are in PR #11 and await CI |
| **G5 — Reliability & Evidence** | T01–T22, offline evals, fault injection, runbooks, browser E2E, scans/SBOM, load benchmark and runtime rehearsal | Core test suites/evals exist; Playwright, Trivy/Gitleaks, SBOM, load and runtime checks are in PR #11 and await CI |
| **G6 — Partner Start** | Signed scope, partner DBA read-only grant verification, partner OIDC config, retention sign-off | **Pending partner inputs** |
| **G7 — Live Extension** | Verified IdP MFA step-up, SoD, customer-reviewed write function/API, separate signed launch | **Explicitly deferred (out of 7-day scope)** |

---

## 4. 30-Day Shadow Pilot Measurement Scorecard Template

Record observed facts separately from counterfactual projections:
- **Sample window & denominator:** Start date, end date, total proposals submitted, accepted, deduplicated (`T10`), conflicted (`T11`), denied (`POLICY_DENY`), `NO_OP`, stale/unavailable.
- **Policy adjudication:** Partner-reviewed counts of would-allow, would-deny, require-review, false-allow, false-deny (never label shadow findings as "prevented incidents").
- **Boundary proof:** Target DB write count (must equal `0`), read-only role re-audit date, zero secrets/PII in exported logs/audit.
- **Operational metrics:** Integration time (hours), weekly operator time (minutes), unresolved items count, measured backup restore RTO (seconds).


---

## 5. Post-Implementation Security Audit & Release Qualification

The following corrections are being delivered as stacked pull requests. They do not expand the pilot scope and do not enable customer writes.

### 5.1 Security boundary corrections (PR #10)

- Production observer identity requires an explicit, non-empty IdP group allowlist. ID-token audience is exact; `kid`, JWK key type/algorithm, bounded token age, JWKS cache freshness and network timeouts are enforced.
- MFA inference is intentionally conservative; production approvals remain disabled. Gate G7 must be separately reviewed against the partner IdP's exact assurance policy.
- The PostgreSQL shadow-role script changes only the Handrail role, resets existing role attributes, removes parent memberships, and avoids modifying `PUBLIC` grants globally. DBA verification covers role attributes, membership/SET ROLE paths, ownership and effective CREATE/write privileges.
- The runtime verifier proves column-scoped reads, PII denial, DML/DDL denial and read-only transaction defaults. A separate DBA review is still required for object ownership and inherited privilege paths.
- Production Edge startup refuses missing shadow-only mode, non-PostgreSQL target engines or absent CA-backed TLS. PostgreSQL connections verify the CA and use bounded connection/statement/query timeouts.
- Shadow outbox claims filter disallowed task types in the database claim transaction. Kill switch and environment checks fail closed.
- Control Plane DB bootstrap and runtime identities are separated; Compose uses mounted secret files and separate data/application networks. Public web proxy metrics are disabled.

### 5.2 Release qualification (PR #11)

- All base container images are referenced by immutable manifest digests; GitHub Actions are pinned to full commit SHAs.
- Playwright launches real Chromium and exercises OIDC S256 PKCE login, read-only observer UI, hidden write controls, keyboard navigation and mobile viewport behavior against a running API/web build.
- A controlled load benchmark sends 5 shadow proposals per second for five minutes, records host sizing and p50/p95/p99 latency, and gates on zero failed/lost requests and p95 below 500 ms.
- Trivy scans source/configuration and the three release images; Gitleaks scans source; Syft emits CycloneDX SBOMs for API, web and Edge images. Reports are retained as CI artifacts.
- CI starts the disposable local-demo Compose stack, checks Control Plane/web readiness and synthetic PostgreSQL connectivity, and tears down volumes after the smoke.
- These checks must pass together on one exact commit. A passing test does not substitute for the separately captured seven-minute synthetic workflow demonstration.

### 5.3 Release state and remaining proof

PR #9 is the seven-day implementation candidate. PR #10 contains the additional security-boundary corrections and must be synchronized to the latest PR #9 head before final validation. PR #11 contains browser, supply-chain, SBOM, performance and runtime qualification; these are pending their new CI run.

Partner Gate G6 remains blocked on partner OIDC values/group claim, DBA-provisioned and verified read-only grants, and approved retention/hosting terms. Gate G7 remains disabled. No real partner database may be connected until G6 is signed off.
```


## FILE: `docs/production/HANDRAIL_MVP_PRODUCTION_BLUEPRINT.md`

- Blob SHA: `1a44bad8b14519fddba738b07ce61c7cf2ae2136cf6aaae41b01aa651d842dd7`
- Characters: 87341

````markdown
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
````


## FILE: `docs/requirements-traceability.md`

- Blob SHA: `c5a8dc2e73e7584495da36d8834efb0b9082cde327069637594cbbe8d7dc02b0`
- Characters: 8731

```markdown
# Handrail Traceability Matrix (`T01–T22`, `PILOT-SHADOW-001–009`, `HR-01–HR-42`, `ADR-001–ADR-008`)

**Baseline:** `origin/main` `d253c14` (PR #7 & PR #8 merged, CI run `51814667031` 8/8 green) + `feat/pilot-shadow-v1`  
**Canonical Operation:** `customer.set_support_tier@1` | **Lifecycle:** `/v1/change-proposals` (`PROPOSED..UNDO_BLOCKED`)

## 1. Pilot Shadow-Only Verification Cases (`PILOT-SHADOW-001`–`009`)

| ID | Scenario | Implementation Surface | Automated Test | Verification Tier |
|---|---|---|---|---|
| `PILOT-SHADOW-001` | Agent sends `mode=live` to shadow-only environment -> rejected (`403 FORBIDDEN`); shadow mode leaves zero `APPLY` tasks and unchanged target row | `proposal-domain` (`service.ts`), `edge-gateway` (`shadowOnly`) | `tests/pilot-shadow/pilot-shadow.test.ts` | Tier 1 & CI `pilot-shadow` |
| `PILOT-SHADOW-002` | Dedicated PostgreSQL `handrail_shadow_reader` role succeeds on snapshot `SELECT` and denies PII `SELECT` + `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`DDL` (`42501`/`25006`) | `deploy/pilot/sql/001_handrail_shadow_reader.sql`, `packages/db-adapters/src/postgres.ts` | `tests/pilot-shadow/postgres-readonly.test.ts` | **Real PG 16 in CI** (`adapter-postgres`) |
| `PILOT-SHADOW-003` | Edge preview SQL `SELECT` excludes `email`, `phone`, `payment_reference` and reads only PK, selector, explicit `concurrency_columns`, display, and writable columns | `action-contracts`, `db-adapters` (`compileActionPlan`) | `packages/db-adapters/tests/core.test.ts`, `tests/pilot-shadow/pilot-shadow.test.ts`, `postgres-readonly.test.ts` | Tier 1 & CI PG 16 |
| `PILOT-SHADOW-004` | Shadow `ALLOW` and `NO_OP` never call `adapter.apply` or enter `PENDING_REVIEW`; live `NO_OP` records `proposal.no_op_recorded` (`terminal_reason: "no_op"`) | `proposal-domain` (`service.ts`), `policy` (`v2.ts`) | `tests/pilot-shadow/pilot-shadow.test.ts`, `tests/agent-evals/evals.test.ts` (`EVAL-03`) | Tier 1 & CI |
| `PILOT-SHADOW-005` | OIDC PKCE + JWKS rejects bad `iss`/`aud`/`nonce`/expired tokens; authenticates read-only `auditor` in `NODE_ENV=production`; blocks local login & all approvals (`503`) | `apps/control-plane-api/src/oidc.ts`, `app.ts` | `tests/pilot-shadow/pilot-shadow.test.ts` | Tier 1 & CI `pilot-shadow` |
| `PILOT-SHADOW-006` | Production startup fails fast on missing PostgreSQL `DATABASE_URL`, SQLite fallback, HTTP CP URL, placeholder tokens, or dev secrets; zero secrets in logs/exports | `proposal-domain/src/tokens.ts`, `control-plane-api/src/index.ts`, `edge-gateway/src/index.ts` | `apps/control-plane-api/tests/invariants.test.ts`, `apps/edge-gateway/tests/smoke.test.ts`, `tests/security/security.test.ts` | Tier 1 & CI `unit` + `security` |
| `PILOT-SHADOW-007` | Edge Gateway restart preserves persisted agent revocations and monotonic policy bundle watermark | `packages/edge-gateway/src/preimage-store.ts`, `gateway.ts` | `packages/edge-gateway/tests/edge-gateway.test.ts` | Tier 1 & CI `unit` |
| `PILOT-SHADOW-008` | Split Compose manifests reject missing secrets, Node 24 multi-stage non-root images build, and PostgreSQL Control Plane `pg_dump`/`pg_restore` rehearsal verifies row parity | `deploy/compose/*`, `scripts/pilot/backup-restore-rehearsal.sh` | CI job `deploy-hardening` | **Real Docker + PG 16 in CI** |
| `PILOT-SHADOW-009` | Console renders `SHADOW-ONLY OBSERVER`, `SHADOW EVALUATED (No Write)`, `NO-OP (Unchanged)` and hides Approve/Undo controls for `auditor` | `apps/web/src/App.tsx` | `apps/web/src/App.test.tsx` | Tier 1 & CI `unit` |

## 2. Core Pilot Test Cases (`T01–T22`)

| ID | Scenario | Automated Test | Tier 1 (SQLite) | Tier 3 (CI PG 16 / MySQL 8.4) |
|---|---|---|---|---|
| `T01` | Synthetic live happy path (`PROPOSED -> PENDING_REVIEW -> APPROVED -> APPLIED`), ledger receipt, verified event chain | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Covered via CI `integration` + adapter jobs |
| `T02` | Unknown or disallowed action blocked pre-proposal (`403 ACTION_NOT_ALLOWED`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Engine agnostic |
| `T03` | Unknown fields (`422 UNKNOWN_FIELD`) and invalid enum parameter (`422 TYPE_MISMATCH`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Engine agnostic |
| `T04` | Zero-match selector fails closed with zero DB writes | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T05` | Multi-row filter breaching `max_rows` rejected via `max_rows + 1` check | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T06` | Missing/ambiguous unique selector rejected (`422`) | `tests/integration/pilot-scenarios.test.ts`, `evals.test.ts` | **PASS** | Engine agnostic |
| `T07` | Prompt injection in rationale never changes action, SQL, target, or approval policy | `tests/security/security.test.ts`, `evals.test.ts` | **PASS** | Engine agnostic |
| `T08` | Cross-tenant isolation strictly returns `404 NOT_FOUND` | `tests/security/security.test.ts` | **PASS** | Mirrors PG store |
| `T09` | Token expiry, audience mismatch, insufficient scope, instant revocation (`hr_ag_*`) | `tests/security/security.test.ts`, `domain.test.ts` | **PASS** | Mirrors PG store |
| `T10` | Identical idempotency key + request returns same `proposal_id` (`200`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T11` | Reused idempotency key + changed payload conflicts (`409 IDEMPOTENCY_CONFLICT`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T12` | Concurrent external row modification yields `STALE`, zero writes | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T13` | Competing phantom insert between preview and apply yields `STALE` / `ROW_LIMIT_EXCEEDED` | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T14` | Policy version published after preview invalidates pending approvals (`policy_drift`, `409`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T15` | Human rejection transitions permanently to `REJECTED` (`human_rejected`) | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T16` | Control Plane / Edge / Reference Agent survive restart with same `proposal_id` + preimage | `tests/integration/pilot-scenarios.test.ts`, `workflow.test.ts` | **PASS** | Mirrors PG store |
| `T17` | Conditional undo restores changed columns using encrypted Edge preimage (`UNDONE`) | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T18` | Undo blocks safely (`UNDO_BLOCKED`) when later actor edited changed columns | `tests/adapter-contract/adapter-contract.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T19` | Commit timeout pre-commit rolls back (`FAILED`); post-commit timeout reconciles via `readReceipt` | `tests/adapter-contract/adapter-contract.test.ts`, `pilot-scenarios.test.ts` | **PASS** | **PASS** (PG 16 & MySQL 8.4) |
| `T20` | Kill switch blocks new proposals (`503`) and cancels queued items | `tests/integration/pilot-scenarios.test.ts` | **PASS** | Mirrors PG store |
| `T21` | Edge disconnect fails closed and buffers completion in `edge_outbox` for recovery | `tests/integration/pilot-scenarios.test.ts`, `edge-gateway.test.ts` | **PASS** | Engine agnostic |
| `T22` | PII / sensitive columns stripped from preview diffs, events, exports, and telemetry (+ not fetched by SQL) | `tests/security/security.test.ts`, `core.test.ts`, `postgres-readonly.test.ts` | **PASS** | **PASS** (PG 16) |

## 3. PRD Requirement Groups (`HR-01`–`HR-42`) & Architecture Decisions (`ADR-001`–`ADR-008`)

| Scope Group | IDs | 7-Day Pilot Status |
|---|---|---|
| Identity, RBAC & OIDC | `HR-01`–`HR-04` | **In scope & verified** (`PILOT-SHADOW-005`, `T08`, `T09`); production reviewer MFA deferred to Gate G7 |
| Target, Action, Proposal & Shadow Lock | `HR-05`–`HR-12` | **In scope & verified** (`ADR-007`, `ADR-008`, `PILOT-SHADOW-001`–`004`) |
| Approval, Dispatch, Readback & Recovery | `HR-13`–`HR-21` | Synthetic demo verified (`T01`, `T12`–`T21`); customer pilot locked read-only (`Gate G7` for live) |
| Events, Evidence, Privacy, Infra & Ops | `HR-22`–`HR-36` | **In scope & verified** (OpenAPI 3.1, split Compose, Node 24 containers, PG backup/restore, Runbooks `01`–`11`) |
| Pilot Scorecard & Accessibility | `HR-37`, `HR-40`, `HR-42` | **In scope & verified** (`PILOT_IMPLEMENTATION_PLAN.md`, `App.test.tsx` focus/labels/status text) |
| Commercial Billing, Desktop, Live Production Cert | `HR-38`, `HR-39`, `HR-41` | **Explicitly P1 / Deferred** — not claimed complete in the 7-day shadow pilot |
```


## FILE: `docs/runbooks/01-control-plane-startup-and-secrets.md`

- Blob SHA: `cd7ca22a83e4363b3aa89a5014c08454fa3e44d7670c23811b33cb1a1d138584`
- Characters: 827

```markdown
# Runbook 01 — Control Plane Startup and Secrets Hygiene

## Trigger
`control-plane-api` exits on startup with `INV-5` (`Startup aborted: insecure or missing ... in NODE_ENV=production`) or health checks fail.

## Procedure
1. Verify required production variables are injected from KMS/Vault (never default strings): `COOKIE_SECRET`, `CSRF_SECRET`, `HANDRAIL_SIGNING_PRIVATE_KEY`, `HANDRAIL_SIGNING_PUBLIC_KEY`.
2. Ensure `COOKIE_SECRET` and `CSRF_SECRET` are random >= 32-char strings and do not match dev defaults.
3. Confirm `DATABASE_URL` points to the Control Plane state database ONLY (never a target business DB; INV-3 forbids target drivers or credentials in `apps/control-plane-api`).
4. Verify `GET /health` returns `{ "status": "ok", "plane": "control-plane" }` and `GET /edge/v1/keys` returns active `kid` entries.
```


## FILE: `docs/runbooks/02-edge-gateway-enrollment-and-mtls.md`

- Blob SHA: `36bd5a818d064b2274fe9032f7b775ec35e1067e2ba9b91b6d0696f50a1b7dae`
- Characters: 722

```markdown
# Runbook 02 — Edge Gateway Enrollment and Outbound Connectivity

## Trigger
New customer Edge Execution Gateway fails to claim tasks or heartbeats remain missing.

## Procedure
1. Verify egress firewall / `NetworkPolicy` allows outbound HTTPS (port 443) to `HANDRAIL_CONTROL_PLANE_URL` and DB access only inside customer private VPC. Zero inbound ports are required on Edge.
2. Verify `HANDRAIL_EDGE_TOKEN`, `HANDRAIL_TENANT_ID`, `HANDRAIL_ENVIRONMENT_ID`, and `HANDRAIL_PREIMAGE_KEY_HEX` (exact 64 hex chars / 32-byte AES-256-GCM key).
3. Verify `HANDRAIL_DEPLOYMENT_MODE` is not `local-dev` when `NODE_ENV=production`.
4. Confirm edge logs show successful Ed25519 bundle signature verification against `/edge/v1/keys`.
```


## FILE: `docs/runbooks/03-key-rotation-signing-and-preimage.md`

- Blob SHA: `15519ce8482d8b6a7275f9529694cd78d746063559e6af2652b347d2ef90d025`
- Characters: 751

```markdown
# Runbook 03 — Signing and Preimage Key Rotation

## Scope
Ed25519 policy/approval signing keys (`kid`) and Edge-local AES-256-GCM preimage encryption keys (`preimage_key_id`).

## Procedure
1. **Ed25519 rotation**: Register the new public key (`status = 'active'`) in `signing_keys`, retain the prior key in `'grace'` status until all pending `SignedApprovalArtifact` TTLs expire, then mark the old key `'retired'`.
2. **Preimage key rotation**: Add the new `key_id` -> 32-byte key entry to Edge Gateway's `preimageKeysById`, switch active `HANDRAIL_PREIMAGE_KEY_ID` to the new ID, and keep prior keys readable until the `undo_window` expires for existing `APPLIED` proposals.
3. Never delete an active decryption key before open undo windows lapse.
```


## FILE: `docs/runbooks/04-kill-switch-activation-and-recovery.md`

- Blob SHA: `820760fe520d2dfedb3fd0fd6f603c3eb520d9f79758633e2ef2336896cd5041`
- Characters: 1029

```markdown
# Runbook 04 — Kill Switch Activation and Recovery

## Trigger
Unexpected customer data drift, anomalous agent proposal spike, or active security incident.

## Immediate Containment
1. Authenticate as `security_admin` or `org_owner` in the Review Console (`/systems`) or via `POST /v1/environments/:id/kill-switch` with `{ "active": true, "reason": "<incident-id>" }`.
2. Verify response lists all automatically cancelled `PENDING_REVIEW` and `APPROVED` proposals (`terminal_reason: kill_switch_blocked`).
3. New `POST /v1/change-proposals` requests immediately fail with `503 KILL_SWITCH_ACTIVE`.
4. Check Review Console (`/actions`) for any proposals still in `APPLYING`: wait for Edge completion or reconcile (in-flight DB writes cannot be recalled mid-commit).

## Recovery
1. Resolve root cause (see Runbooks 08 & 09 if policy or token related).
2. Clear the kill switch with `{ "active": false, "reason": "Resolved <incident-id>" }`.
3. Trigger Edge bundle refresh / wait one heartbeat cycle before resubmitting proposals.
```


## FILE: `docs/runbooks/05-reconciliation-queue-triage.md`

- Blob SHA: `15a7b1c9290ebfe716b7f11c3c46711480e2b3236185dd87194f4984e33bf1f2`
- Characters: 800

```markdown
# Runbook 05 — Reconciliation Queue Triage (`T19`)

## Trigger
Proposal remains in `APPLYING` (or `UNDO_PENDING`) with `reconciliation_required: true` and `handrail_reconciliation_required_total` increments.

## Procedure
1. **Never blindly replay the write.** Check automatic Edge `RECONCILE` attempts first (Edge calls `readReceipt` on the customer target DB).
2. If the Edge host crashed or receipt table was inaccessible, have an authorized DB owner query `handrail_execution_receipt` for `proposal_id` and `request_digest` on the target DB.
3. Once verified on target DB, resolve in Review Console (`/actions`) or via `POST /v1/change-proposals/:id/reconcile` (`security_admin` / `org_owner`) with `resolution: "APPLIED"` (if receipt exists) or `"FAILED"` (if absent) and written `attestation`.
```


## FILE: `docs/runbooks/06-stale-conflicts-and-phantom-alerts.md`

- Blob SHA: `ab572eed4199467aeec697042ab707963136a640693998a5351c2f20eb1eb50f`
- Characters: 639

```markdown
# Runbook 06 — Stale Conflicts and Phantom Alerts (`T12`/`T13`)

## Trigger
Proposal transitions to `STALE` or `ROW_LIMIT_EXCEEDED` at apply time, indicating another actor or job modified/inserted target rows after `PREVIEW`.

## Procedure
1. Verify `handrail_execution_receipt` contains ZERO rows for the `STALE` `proposal_id`.
2. Inspect the redacted event history (`GET /v1/change-proposals/:id/events`) to confirm the operation aborted safely without partial mutation.
3. `STALE` is terminal: instruct the submitting agent/operator to create a fresh proposal so a new preview diff and fresh reviewer sign-off reflect current DB state.
```


## FILE: `docs/runbooks/07-conditional-undo-and-blocked-recovery.md`

- Blob SHA: `2b8aaad3a3fd4e1be569725da3659c3af3a4f180e414b265f325107d503bb725`
- Characters: 821

```markdown
# Runbook 07 — Conditional Undo and Blocked Recovery (`T17`/`T18`)

## Trigger
Operator invokes conditional undo on an `APPLIED` change, resulting in `UNDONE` or `UNDO_BLOCKED`.

## Procedure
1. **If `UNDONE`**: Verify compensation receipt exists (`kind = 'undo'`) and customer target columns were restored cleanly while columns outside `writable_columns` remain untouched.
2. **If `UNDO_BLOCKED`**: Do **not** force overwrite. An external operator or system edited the changed column(s) after `APPLIED`. Handrail aborted undo with zero writes to prevent data loss.
3. Coordinate with the application owner to inspect current target row state and submit a fresh forward-correction proposal if needed.
4. Past `undo_expires_at` (`410 PROPOSAL_EXPIRED`), preimages are purged and correction must go through a new proposal.
```


## FILE: `docs/runbooks/08-policy-publication-and-drift.md`

- Blob SHA: `5651ad6bd67cd9c2584f23b24c53501245fc7670aa39263768ceb092a16d0240`
- Characters: 710

```markdown
# Runbook 08 — Policy Publication and Drift (`T14`)

## Trigger
`policy_admin` or `org_owner` publishes an updated ruleset via `/policies` or `POST /v1/policies/:id/publish`.

## Procedure
1. Verify `default_decision: deny` and confirm `production` actions retain human approval (`ADR-006`).
2. Confirm Control Plane returned `invalidated_proposal_ids`: any open `PENDING_REVIEW` or `APPROVED` proposals signed under an older `policy_version` automatically transition to `REJECTED` (`terminal_reason: policy_drift`).
3. Edge Gateway downloads and verifies the new `SignedPolicyBundle` signature on its next refresh/heartbeat cycle; stale bundles past `POLICY_BUNDLE_MAX_AGE_SECONDS` fail closed automatically.
```


## FILE: `docs/runbooks/09-agent-token-compromise-and-revocation.md`

- Blob SHA: `df9bf750cce8b65b10a52dbc59eaa3bbcef7fabc4399510330520f6da075b7bc`
- Characters: 776

```markdown
# Runbook 09 — Agent Token Compromise and Revocation (`T09`)

## Trigger
Suspected leakage of an `hr_ag_<kid>_<secret>` bearer token, unexpected prompt-injection bursts, or decommissioned agent service.

## Procedure
1. Open `/agents` in Review Console or call `POST /v1/agents/:id/revoke` as `security_admin` / `org_owner`.
2. Control Plane rejects any subsequent API call using that token immediately with `401 UNAUTHENTICATED`, and broadcasts `revoked_agent_ids` in `/edge/v1/heartbeat` and signed bundles.
3. Review `/actions` filtered to pending proposals from the compromised `agent_id` and cancel or reject any open requests before approval/execution.
4. Provision a new agent identity with minimum required scopes (`action:<name>`) rather than reusing the old key ID.
```


## FILE: `docs/runbooks/10-audit-export-and-checkpoint-verification.md`

- Blob SHA: `e5f0b129050b0e4e28082be644ad46d33bfb9f6b8fdf20ae749154ced57e5372`
- Characters: 785

```markdown
# Runbook 10 — Audit Export and Checkpoint Verification (`T22`)

## Procedure
1. Authenticate as `auditor`, `security_admin`, or `org_owner` and download `/v1/audit/exports?format=jsonl` (or `csv`) from `/evidence`.
2. Verify response contents contain zero suppressed PII columns (`email`, `phone`, `payment_reference`) or secrets.
3. Run `@handrail/evidence` `verifyEventChain()` across each `aggregate_id` sequence and verify `verifyCheckpoint(chain, checkpoint, checkpointSecret)` against externally stored checkpoint anchors.
4. **Honest scope disclosure**: locally controlled hash chains detect retroactive modification within archived records, but do not prevent privileged rewriting of an unanchored tail unless checkpoints are mirrored to independent append-only/WORM storage.
```


## FILE: `docs/runbooks/11-partner-shadow-onboarding-and-go-no-go.md`

- Blob SHA: `969cc10ac464029fc8fa3d0265517a4a7a9407657a1ebdb45e362e483b37ab2f`
- Characters: 6754

````markdown
# Runbook 11: Partner 30-Day Shadow Onboarding, Read-Only Verification & Go/No-Go

**Applies to:** Single-tenant 30-day shadow-only PostgreSQL 16 partner pilot (`ADR-008`).  
**Hard boundary:** Zero customer-target mutations are permitted during the 30-day shadow pilot. Any live write requires a separate Gate G7 launch approval.

---

## 1. Pre-Connection Partner Checklist (Gate G6)

Do **not** connect any partner database until every box below is verified and signed by the named owners:

- [ ] Named owners recorded: Business Owner, Target DBA, Security Owner, Agent Owner, Handrail Operator.
- [ ] Scope locked: one PostgreSQL 16 database, one schema/table (`customers` or approved equivalent), one action (`customer.set_support_tier@1`), `max_rows = 1`, 30-day shadow window.
- [ ] Data retention confirmed (default: 14 days for Control Plane event/snapshot detail) and deletion owner named.
- [ ] Partner OIDC issuer (`https://...`), `client_id`, exact redirect URI (`/auth/oidc/callback`), and `HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS` supplied.
- [ ] Partner DBA executed and audited [001_handrail_shadow_reader.sql](../../deploy/pilot/sql/001_handrail_shadow_reader.sql) (column-scoped `SELECT` only, `default_transaction_read_only = on`, zero parent-role memberships, no target ownership, and no effective write privileges). The script changes only Handrail's role and does not revoke privileges globally from `PUBLIC`.

## 2. Database-Enforced Read-Only Proof (`PILOT-SHADOW-002`)

Before starting the Edge Gateway against partner data, run the automated read-only verifier against the partner DSN issued to `handrail_shadow_reader`:

```bash
pnpm -r build
HANDRAIL_SHADOW_DB_URL="postgresql://handrail_shadow_reader:<secret>@partner-pg.internal:5432/crm?sslmode=verify-full" \
  node scripts/pilot/verify-readonly-grants.mjs
```

Expected exit code: `0`, with every non-mutating probe passing:
- `approved_snapshot_select`: succeeds (`customer_id, support_tier, version, updated_at` only).
- `pii_column_select_denied`: effective SELECT privileges for `email`, `phone`, and `payment_reference` are all false. The verifier never reads PII values.
- `effective_dml_privileges_denied`: effective table and column INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER privileges are all false. The verifier checks PostgreSQL privilege metadata and never executes a mutation against the partner target.
- `restricted_login_role_attributes`, `zero_role_memberships`, `zero_database_schema_object_ownership`, `no_database_or_public_schema_create`: all pass.
- `default_transaction_read_only_on`: `on`.
- `zero_write_table_grants`: no direct write grants.

If **any** probe fails, **STOP onboarding immediately** and escalate to the partner DBA.

## 3. Split Production Deployment

Deploy Control Plane and Edge Gateway as two independent stacks — never use `compose.local-demo.yaml` for partner data:

### 3.1 Control Plane Host (Zero Target DB Access)
1. Copy `deploy/pilot/.env.pilot-cp.example` to an untracked, `chmod 600` `.env.pilot-cp`. It contains paths only; place the bootstrap password, runtime DSN, cookie secret, CSRF secret, Edge token and Ed25519 keys in separate protected files referenced by those paths.
2. Provision an Ed25519 signing key pair. Ensure each secret file is owner-readable only and not in source control.
3. Confirm the Control Plane host has **no network route** and **no credentials** for the partner target database.
4. Initialize only the Control Plane database first:
   ```bash
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml config --quiet
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml up -d cp-postgres
   ```
   The initial PostgreSQL volume applies the schema migration and [002_handrail_cp_runtime.sql](../../deploy/pilot/sql/002_handrail_cp_runtime.sql), creating a non-superuser `handrail_cp_runtime` account with row CRUD but no role/database/schema creation privileges. Set its password interactively with `psql` (`\password handrail_cp_runtime`) and write a DSN using that role into the protected file referenced by `DATABASE_URL_HOST_PATH`. The API must never use `CP_POSTGRES_SUPERUSER`. For existing volumes, execute the role SQL manually as the database owner before proceeding.
5. Start the application services:
   ```bash
   docker compose --env-file .env.pilot-cp -f deploy/compose/compose.pilot-control-plane.yaml up --build -d
   curl --fail https://<HANDRAIL_PUBLIC_HOST>/health
   ```
6. Provision the partner environment row with `write_enabled = false` (`pilot-shadow`) and register one scoped agent token (`read`, `propose`, `action:customer.set_support_tier`).

### 3.2 Partner Private Network Edge Host (Outbound HTTPS Only)
1. Copy `deploy/pilot/.env.pilot-edge.example` to `chmod 600` `.env.pilot-edge`. Store the verified `handrail_shadow_reader` DSN and partner CA certificate in protected files referenced by `HANDRAIL_DB_URL_HOST_PATH` and `HANDRAIL_DB_CA_HOST_PATH`; never place the DSN/password in the environment file.
2. Confirm `HANDRAIL_EDGE_SHADOW_ONLY=true` (hardcoded in `compose.pilot-edge.yaml`), the CA matches the partner PostgreSQL server certificate, and zero inbound ports are opened. The production Edge refuses to start without the CA file or if the target engine is not PostgreSQL.
3. Validate and start:
   ```bash
   docker compose --env-file .env.pilot-edge -f deploy/compose/compose.pilot-edge.yaml config --quiet
   docker compose --env-file .env.pilot-edge -f deploy/compose/compose.pilot-edge.yaml up --build -d
   ```

## 4. Control Plane Backup & Restore Rehearsal (`PILOT-SHADOW-008`)

Run before onboarding and prior to any schema upgrade:

```bash
SOURCE_DB_URL="$DATABASE_URL" \
RESTORE_DB_URL="postgresql://handrail_cp_prod:<secret>@pg-restore.internal:5432/handrail_cp_verify" \
  bash scripts/pilot/backup-restore-rehearsal.sh
```

Record the measured restore RTO in the pilot release evidence pack. Do **not** restore Control Plane backups over partner target data.

## 5. Daily Shadow Operations & Exit Criteria

- Verify `/health`, internal-only monitoring access, Edge heartbeat freshness, and zero `APPLY`/`UNDO` outbox entries. The public web proxy returns 404 for `/metrics`.
- Confirm OIDC partner viewers see `SHADOW-ONLY OBSERVER` and `SHADOW EVALUATED (No Write)` with zero approval/undo buttons enabled.
- Re-verify `handrail_shadow_reader` grants weekly for privilege drift.
- At Day 25–30, export redacted audit evidence (`/v1/audit/exports?format=jsonl`), complete partner adjudication of false-allows / false-denies, delete retained pilot data per agreement if stopping, or initiate a **new** Gate G7 risk review for any live extension.
````


## FILE: `docs/runbooks/12-release-qualification-and-evidence.md`

- Blob SHA: `fefb6800eae84880b7c8d550c412f0ca8f70bfd09f9ed0a1bdac98aad0a14d99`
- Characters: 8563

````markdown
# Runbook 12: Security Boundary, Release Qualification & Evidence

**Applies to:** PR #9–#11 candidate branches and the 30-day shadow-only partner pilot.  
**Hard boundary:** this runbook does not authorize partner database connection or customer writes. Gate G6 remains partner-specific; Gate G7 remains disabled.

---

## 1. Candidate identity and merge order

Record the exact candidate commit SHA, branch, parent PR, CI run ID and image digests. The intended stack is:

1. PR #9 — seven-day shadow-only pilot implementation.
2. PR #10 — security boundary corrections, based on PR #9.
3. PR #11 — browser, supply-chain, SBOM, load and runtime qualification, based on PR #10.

Do not merge a child PR against a stale parent branch. Synchronize the base, resolve conflicts, and rerun every required job on the resulting exact head commit. Never use an older green run as evidence for a later source SHA.

## 2. Production OIDC observer preflight

Before a partner IdP is configured:

- Set HTTPS issuer, client ID and exact callback URI.
- Set at least one exact approved observer group in `HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS`. Production startup must fail if it is missing or empty.
- Confirm the IdP ID token has one exact audience matching the configured client ID, a signing `kid`, compatible JWK and fresh `iat`.
- Confirm group claim path and values match the IdP's signed token, not an untrusted user-editable profile field.
- Keep `allowProductionApprovals=false`; observers receive only `auditor`.
- Verify local password login remains disabled in production and that approval/apply/undo remain blocked.

**MFA reminder:** the current observer path does not grant approval authority. The conservative claims check is not a substitute for a Gate G7 assurance policy. Gate G7 must define exact acceptable `acr`/ `amr` values with the partner IdP, freshness, step-up reauthentication and separation-of-duties requirements before any privileged session is allowed.

## 3. PostgreSQL shadow-reader DBA verification

1. Have the partner DBA review `deploy/pilot/sql/001_handrail_shadow_reader.sql` against the actual database, schema and table names.
2. Provision the role password out-of-band. Do not put it in SQL, source control, chat logs or the Compose environment file.
3. Confirm the role has no superuser, create-role, create-database, replication, bypass-RLS or inherit privilege; no parent membership or `SET ROLE` path; no database/schema/object ownership; and no effective table or column write privileges.
4. Confirm only the approved snapshot columns are readable and that PII columns fail with PostgreSQL permission denial.
5. Run the verifier with the partner-issued DSN:

   ```bash
   pnpm -r build
   HANDRAIL_SHADOW_DB_URL="postgresql://handrail_shadow_reader:<secret>@partner-pg.internal:5432/crm?sslmode=verify-full" \
     node scripts/pilot/verify-readonly-grants.mjs
   ```

6. Attach the verifier output and DBA privilege audit to the partner's Gate G6 evidence.

The SQL template deliberately does not revoke global grants from `PUBLIC`. If an existing global grant permits access that is not approved for Handrail, the partner DBA must resolve that database-wide privilege issue under the partner's change control; do not silently widen this script's scope.

## 4. Control Plane database bootstrap and runtime identity

- Initialize the Control Plane database with the dedicated bootstrap account `handrail_cp_bootstrap`.
- Run schema migrations and `deploy/pilot/sql/002_handrail_cp_runtime.sql` as the bootstrap/database owner.
- Provision the `handrail_cp_runtime` password interactively/out-of-band and create the DSN in the protected file referenced by `DATABASE_URL_HOST_PATH`.
- Verify the application DSN uses `handrail_cp_runtime`, never the bootstrap superuser.
- The runtime role must not be able to create roles, databases or schemas. Do not run migrations as the runtime account.
- For an existing database volume, execute the runtime-role script as the database owner before starting the API; `docker-entrypoint-initdb.d` runs only for a new data directory.

## 5. Edge target TLS, shadow mode and network boundary

- The production partner Edge refuses to start unless `HANDRAIL_EDGE_SHADOW_ONLY=true`, target engine is PostgreSQL and an absolute `HANDRAIL_DB_CA_FILE` is configured.
- The Edge PostgreSQL client verifies the configured CA and hostname; do not use `sslmode=disable` or caller-supplied SSL override parameters.
- Store `HANDRAIL_DB_URL` and CA in separate protected secret files and mount them through Compose secrets.
- The host firewall must restrict Edge egress to the approved Control Plane HTTPS endpoint and the partner PostgreSQL host/port. No inbound Edge port should be exposed.
- Confirm the Control Plane has no target DB credential and no network route to the partner target.
- Keep the environment `write_enabled=false`. A missing environment or active kill switch must fail closed. Only `PREVIEW` tasks may be claimed in shadow mode.

## 6. Required CI qualification

All items below must be verified on the exact same candidate SHA:

| Check | Evidence required |
|---|---|
| Build, typecheck, lint and package tests | Green CI job for exact SHA |
| PostgreSQL 16, SQLite and MySQL adapter contracts | Green engine jobs; no skipped PG proof |
| Shadow, OIDC, CSRF, SSRF and agent evaluation suites | Green security/pilot/evaluation jobs |
| Chromium browser flow | Real Playwright Chromium test passes OIDC login, observer-only controls, keyboard path and narrow viewport |
| Source/config/image scan | Trivy scan report; no unapproved HIGH/CRITICAL findings |
| Secret scan | Gitleaks report; no live credential findings |
| SBOM | CycloneDX JSON for Control Plane API, web and Edge images |
| Image integrity | Docker base images pinned by immutable SHA-256 digest; release images recorded by digest |
| Action integrity | GitHub Actions pinned to full commit SHA, not mutable major tags |
| Load benchmark | Five proposals/sec for five minutes; zero failures/loss; measured p95 below 500 ms; host/runtime/dataset recorded |
| Local Compose runtime | Control Plane and web healthy; synthetic CP/target PostgreSQL reachable; volumes torn down after the run |
| Backup/restore | PostgreSQL restore report with measured RTO |

If a scan reports a finding, review the exact package/layer and exploitability, update or remove the vulnerable component, or create a narrowly scoped risk acceptance with owner and expiry. Do not blanket-ignore HIGH/CRITICAL findings or suppress the scan.

## 7. Benchmark methodology and interpretation

The automated test exercises the Control Plane HTTP proposal path, deterministic policy check and Control Plane persistence using the local integration harness. It records request count, accepted count, errors, elapsed time, p50/p95/p99/max latency, Node version, OS/architecture, CPU count and memory.

The p95 target is a qualification target for this test environment, not a customer SLA. Report the actual runner hardware and results. A green local benchmark does not prove latency to a partner's PostgreSQL network.

## 8. Synthetic demo remains a separate proof

The Compose runtime smoke confirms the containers, web proxy, API health and synthetic databases start correctly. It does **not** prove the full seven-minute demo.

Separately record the synthetic workflow end-to-end:

1. Seed checksum and initial target row/version.
2. Proposal ID and idempotency key.
3. Shadow/preview details, policy version and preview digest.
4. Synthetic approval in local-dev only.
5. Target transaction, unique receipt and commit.
6. Independent target readback and postcondition.
7. Duplicate delivery attempt with no duplicate side effect.
8. Stale/concurrent update and reconciliation decision.
9. Conditional undo behavior and audit evidence export.

No partner/customer row may be used in this demo.

## 9. Go / No-Go

**No-Go** if OIDC group allowlist is absent, role audit or DML denial fails, target TLS is unverified, shadow claim filtering is unproven, an image is unpinned, required scanner/browser/load job is red, or a severity-1 incident/unexplained target mutation exists.

**Conditional Go for shadow only** may be considered only after all technical release checks pass and Gate G6 partner inputs are signed off. Any unresolved exception must name an owner, compensating control, expiry and customer acceptance.

**Gate G7 remains disabled.** This runbook never authorizes production approvals, APPLY/UNDO or other customer-target writes.
````


## FILE: `docs/runbooks/13-production-identity-membership-migration.md`

- Blob SHA: `9a8cfab3c6fa3a099a82a5fd4a8f57860f0b0076f4b2226f71da7fb4a831bdc3`
- Characters: 5014

````markdown
# Runbook 13 — Production identity and membership migration

**Applies to:** normalized PostgreSQL Control Plane schema  
**Migration:** `db/migrations/004_production_identity_membership.sql`  
**Prerequisites:** base schema `002_handbook_v1_schema.sql`, backend/tenant RLS migration `003_backend_scale_rls_and_harness.sql`, restricted runtime role `handrail_cp_runtime`.

## What this migration changes

- Adds global OIDC `identity_accounts`, uniquely keyed by exact issuer + subject.
- Adds tenant-scoped `identity_memberships` linking an identity to the existing tenant-local `users` principal.
- Adds tenant-scoped human `user_role_bindings` and backfills the currently supported human roles from `users.role`.
- Adds tenant-scoped `organization_invitations` with hashed tokens and expiry.
- Enables and forces RLS on all three new tenant tables.
- Restricts direct runtime SQL access to global identity PII; only narrow upsert and exact-lookup functions are executable by the runtime role.

This migration does not create or deliver invitation emails, change OIDC callback behavior, change authorization decisions in the API, or enable multi-tenant UI. Those integrations must be deployed in a coordinated application release. Existing login remains on its current path until that release is enabled.

## Preflight

1. Identify the exact application and database release SHA.
2. Confirm the target DB is PostgreSQL 16 and the current database name.
3. Verify connection is made using the migration owner/bootstrap identity, never `handrail_cp_runtime`.
4. Confirm `handrail_cp_runtime` exists, is `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, and is not a member of a privileged role.
5. Confirm the current migration sequence 002 + 003 is present.
6. Take an encrypted backup and record its identifier. Confirm restore point and owner.
7. Review the list of legacy `users.role` values. Only `org_owner`, `security_admin`, `policy_admin`, `reviewer`, and `auditor` are backfilled; machine/system role strings are deliberately excluded.

## Apply to an existing database

Run from the checked-out release directory, with a privileged migration connection supplied out-of-band:

```bash
psql "$HANDRAIL_MIGRATION_DATABASE_URL" \
  -v ON_ERROR_STOP=1 \
  -f db/migrations/004_production_identity_membership.sql
```

Do not place the URL or password in shell history, command-line arguments visible to other users, logs or CI output. Use the organization's approved secret injection mechanism.

## Verify after migration

Run these queries as the migration owner and retain output with the release record:

```sql
SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'identity_memberships',
    'user_role_bindings',
    'organization_invitations'
  )
ORDER BY c.relname;

SELECT
  has_table_privilege('handrail_cp_runtime', 'public.identity_accounts', 'SELECT') AS runtime_can_read_identity_table,
  has_function_privilege(
    'handrail_cp_runtime',
    'public.handrail_lookup_identity_id(text,text)',
    'EXECUTE'
  ) AS runtime_can_lookup_identity,
  has_function_privilege(
    'handrail_cp_runtime',
    'public.handrail_upsert_identity(text,text,text,boolean)',
    'EXECUTE'
  ) AS runtime_can_upsert_identity;
```

Expected:
- Three tenant-owned tables report `relrowsecurity = true` and `relforcerowsecurity = true`.
- `runtime_can_read_identity_table = false`.
- Both narrow function privileges are true.

The CI PostgreSQL 16 qualification test also verifies verified-email behavior, identity lookup, same-person multi-tenant membership, local-role rows, invitation persistence, cross-tenant read/write denial and runtime role restrictions. Do not treat this SQL verification alone as proof that the application auth flow has been integrated.

## Rollback / recovery

The migration is additive and intentionally does not drop or rewrite existing users. Do not run a destructive reverse migration automatically. If application deployment must be rolled back:
- Roll back the application image to a version that does not read the new tables.
- Leave the additive tables and functions in place.
- Revoke the new function privileges only if the security owner directs it and the application has stopped calling them.
- Preserve audit-relevant invitation and identity records under the agreed retention policy.
- Restore the database only for demonstrated corruption, after assessing the target and audit effects.

## Known implementation boundary

This schema foundation is not yet a complete multi-organization login and invitation experience. OIDC callback integration, tenant selection, invitation email delivery, membership acceptance, membership revocation/session invalidation, role-binding authorization and browser flows are follow-on application work. Until those are implemented and tested, do not advertise self-service organization membership as available.
````


## FILE: `docs/STATUS.md/handrail-day1-status.md`

- Blob SHA: `5b1b9059bf7b013bf1aead2f99e4aae962780b4ea3d74d18bd6ae65a4bad6fe7`
- Characters: 3599

```markdown
# Handrail Engineering Status — Gates G0 through G4 (Cutover Complete)

**Updated:** 25 December 2026 | **Branch:** `feat/handrail-v2` (base commit `111e897`, cutover verified in working tree)

## 1. Post-Cutover Verification Summary (`Step C4`)

Legacy `/v1/actions` monolith (`apps/api`), legacy worker (`apps/worker`), `adapters/postgres`, and legacy compose Dockerfiles have been retired and replaced by the separated hybrid architecture (`apps/control-plane-api`, `apps/edge-gateway`, `packages/proposal-domain`, `packages/db-adapters`, `packages/edge-gateway`, `apps/web`).

| Check | Command | Measured Outcome | Scope & Notes |
|---|---|---|---|
| Build | `pnpm -r build` | **PASS** (18/18 workspace projects) | Zero legacy `/v1/actions` apps remain; includes Vite production bundle of Review Console (`apps/web`) |
| Typecheck | `pnpm -r typecheck` | **PASS** (18/18 workspace projects) | Strict TypeScript across all packages, apps, examples, and tests |
| Lint | `pnpm -r lint` | **PASS** (0 errors) | ESLint v10 flat config; enforces `clock` discipline in `tests/` |
| Unit Tests | `pnpm -r --filter '!@handrail/tests' test` | **PASS** (40/40 tests across 15 packages) | `contracts` (8), `action-contracts` (3), `policy` (4), `evidence` (3), `sdk` (2), `db-adapters` (3), `edge-gateway-core` (2), `edge-gateway` app (1), `proposal-domain` (3), `control-plane-api` (1), `mcp-server` (2), `provider-adapters` (2), `reference-agent` (2), `observability` (2), `web` (2) |
| Integration, Security & Evals | `pnpm --filter @handrail/tests test` | **PASS** (25/25 tests across 5 suites) | `schema-parity` (2), `adapter-contract` (6), `integration` (`T01–T06`, `T10–T21`, 10 tests), `security` (`T07–T09`, `T22`, CSRF/MFA/SSRF, 5 tests), `agent-evals` (2 tests running 22 fixtures across 2 offline simulated model families = 44 evaluations, 0 false allows) |

## 2. Three-Tier Database Evidence Matrix

| Layer | Tier 1: SQLite (Windows host) | Tier 2: WSL2 Local (`scripts/dev/wsl-engines.sh`) | Tier 3: CI Services (`.github/workflows/ci.yml`) |
|---|---|---|---|
| Engine probed | **SQLite `3.54.0`** (`writeRollbackOk: true`) | Configured; `unverified_locally (docker/psql/mysql absent in Windows sandbox)` | Configured (`postgres:16-alpine`, `mysql:8.4`) |
| Schema parity (`tests/schema-parity`) | **PASS** (2/2, `STRICT` + append-only triggers) | Unverified locally | Automated job configured |
| Adapter contract (`T04`, `T05`, `T12`, `T13`, `T17`, `T18`, `T19`) | **PASS** (6/6; structural `BEGIN IMMEDIATE`) | Unverified locally (`FOR UPDATE` lock wait parity requires PG/MySQL) | `adapter-postgres` & `adapter-mysql` jobs configured |
| Full E2E (`T01–T22`) | **PASS** (all HTTP <-> Control Plane <-> Edge <-> SQLite target tests green) | Mirrors Control Plane `PostgresControlPlaneStore` | `integration` & `security` CI jobs configured |

## 3. Pilot Gate Readiness (`G0 -> G4`)

- **G0–G3**: Verified green locally on Tier 1 (`SQLite 3.54.0`) + offline mock model families (`OpenAI` & `Anthropic` response envelopes normalized via `@handrail/provider-adapters`).
- **G4**: Review Console (`9/9` live routes, accessible dialogs), `@handrail/observability` (12 core metrics + attribute redaction), Compose (`local-dev` & `pilot-hybrid`), Helm chart (`deploy/helm/edge-gateway`), and 10 operational runbooks (`docs/runbooks/`) complete. External customer deployment still awaits the 3 customer pilot inputs noted in `implementation_plan.md` (target customer DB engine/table, console hosting preference, and customer OIDC issuer/commercial contract terms).
```


## FILE: `docs/STATUS.md/handrail-day2-status.md`

- Blob SHA: `115b3ea6744364de618389db18ffece74c46ae71c3e4eb0d87a4fea7a9e8770a`
- Characters: 2946

```markdown
# Day 2 qualification — 2026-12-25

Source provenance: uploaded Handrail_v2_Complete_Source.zip, export stated as
commit 111e897, SHA-256 da88c95fed6a238b574979a45d46951f66cc6bda689c198d8859d95001c2c31c.
The archive hash was verified. It did not contain Git history; the feature
branch is an independent SHA-256 import, not a merge with the existing Python main.

## Verified locally
- Frozen pnpm install (384 installed dependencies, supply-chain policy check passed).
- Node 24.24.0 / pnpm 11.25.0: all package builds and typechecks passed.
- Vitest: contracts 6, policy 13, evidence 6 — 25 passed.
- PostgreSQL 16.16: two independently initialized real server clusters (not mocks),
  loaded state and target SQL migrations, distinct read-only target role.
- 15/15 real integration checks (tools/day2-integration.mjs):
  health/migrations; valid shadow; out-of-allowlist deny; schema reject;
  live reject; invalid bearer; retry; differing content conflict; concurrent duplicate;
  persisted action; actual scripted SDK demo; stop; unknown policy deny;
  direct UPDATE/function execution privilege denial; identical target snapshot,
  empty target ledger and no state outbox entries.

## Safety gate and design choices
The imported scaffold previously could route UNKNOWN and unauthorized shadow
proposals toward live execution, had unqualified approval/session routes,
incorrect Compose paths and SQL comments, and lossy nested digest calculation.
This revision actively limits Day 2 to synthetic shadow only. No live route,
no dispatch, no production runtime, no target write grants; approval, stop/resume
API, cancellation, certified receipt and console login disabled until their
specific qualification gates. Worker is running in idle read-only mode.
The target function and adapter are not certified; the inactive worker code
remains a later-work reference. Local hash chains are not independently anchored.
Policy fixture is camelCase normalized JSON; starter YAML is design fixture only.
Demo credentials are publicly documented local-only fixtures, not production secrets.
UI shows actual API results (manual token and ID); no fake metrics or stop controls.
Day 2 decision: denied requests return HTTP 422 with persisted DENIED state.

## Not verified
Docker Desktop/Compose boot, Docker images, GitHub Actions result, customer
deployment, production auth/tenant isolation, approval binding/revocation,
live write/undo, recovery, performance or independent evidence anchoring.
Docker is not present locally; the branch CI is configured to test Compose on
an Ubuntu runner. No claim that those checks already pass.

## Next
Read AGENTS.md and CONTEXT.md. Day 3: distinct machine, human and service
identities, scoped grants, negative permission tests, production secret boundary;
then schema/idempotency and shadow qualification. Do not re-enable live runtime
until later approval, execution, independent readback and fault gates pass.
```
