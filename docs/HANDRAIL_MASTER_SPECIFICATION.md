# Handrail — Standalone Product and Coding-Agent Master Specification

**Original specification date:** 26 December 2026 (Asia/Kolkata)  
**Reconciled against live repository provenance:** 27 December 2026 (Asia/Kolkata)  
**Repository:** `Kshitij-Tripathi87/Handrail`  
**Live `main` SHA at reconciliation:** `6f291be591c60b85b387d02263c781d0f201995f833a9bbf4282c772bbe404fa` (CI [Run 51987759137](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/51987759137) — `success`; PRs #14, #15, and #17 merged; PR #16 closed)  
**Open candidate PR #18 (`feat/hosted-control-plane-mvp`):** `1bca34ecc37e7e4a8cea86bcfe74739c1860ddafcc771bbdcdcafb50ce550696` (CI [Run 52063858645](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/52063858645) — 15/15 `success`; open, unmerged)  
**Target milestone:** reproducible synthetic demo by 7 January 2027; public beta only after separate gates  
**Working mode of this document:** durable product architecture, engineering governance, and coding-agent operating specification; does not grant blanket code-write, merge, release, deployment, or cloud-provisioning authority.

> This is the Handrail-only source of truth for product architecture and coding-agent execution.

## Contents

1. Product boundary, repository baseline and PR provenance
2. Handrail service architecture, trust zones and lifecycle state machines
3. Agent orchestration, action contract, approval binding and reconciliation
4. API inventory, identity/RLS data model and file-by-file implementation plan
5. Automations, retries, security, AWS/compliance posture and evidence
6. Handrail 12-day demo plan, public-beta gates and operator runbooks
7. Coding-agent system context, DO/DO NOT, task and session templates

## 0. How to use this document

This file is the durable product, architecture and implementation context for Handrail. It is intended to be loaded by every coding agent before it starts a task. It does not grant blanket repository write permission. Every code task still requires exact base SHA, branch, allowed paths, test commands, evidence requirements and stop conditions.

**Source precedence:** owner instruction and safety requirements → current source/tests at exact SHA → accepted ADRs (`docs/adr/ADR-001.md`..`ADR-008.md`) → this master → historical PRDs/status plans. Open PR candidate code is not `main`. A successful CI run applies only to its exact SHA. Agent summaries and PR descriptions are not equivalent to reviewing the source and tests.

**Required session opening:** read this file, repository `AGENTS.md`, `CONTEXT.md`, current `README.md`, `docs/openapi/control-plane.v1.yaml`, accepted ADRs, current migration chain and relevant tests. Record exact SHA and PR branch provenance.

## 1. Product boundary and invariants

Handrail is a controlled execution layer for typed business operations proposed by AI agents or applications. It authenticates a principal and delegation, validates a versioned action contract, evaluates deterministic policy, obtains exact human approval when required, dispatches through an Edge/worker with least privilege, invokes a reviewed customer operation, reads back the actual target effect, reconciles uncertainty and emits verifiable evidence.

Handrail is not an unrestricted agent framework, generic SQL executor, general-purpose RPA tool or universal rollback engine. Agents can propose; they cannot approve themselves, mint credentials, alter policy or declare a write successful.

### 1.1 Non-negotiable invariants

1. Agent/model output is untrusted. The model never supplies authoritative tenant, role, MFA, policy, resource-version or target identity.
2. No generic SQL or arbitrary customer code from agent input. Use a versioned typed action registry and reviewed operation/function/API.
3. Control Plane must not receive customer target DB credentials; customer Edge is outbound-only and owns the target adapter boundary.
4. Shadow mode must be server-locked and database-enforced read-only. No hidden live path.
5. Production write/G7 remains disabled until a separate signed customer scope, IdP MFA step-up, separation of duties and target operation approval.
6. Human approval binds exact proposal digest, tenant, principal, action/version, target, resource key/version, policy digest, diff digest, approver, MFA assurance and expiry. Any material change invalidates it.
7. Target-side action ledger/idempotency and readback are required. Control Plane idempotency alone cannot prevent duplicate target side effects.
8. If outcome may have committed but cannot be proven, state is `RECONCILIATION_REQUIRED`; do not mark `FAILED` or `APPLIED` by guess.
9. Undo is a new authorised compensating action with resource-version checks, not a blind restore of old state.
10. Billing entitlement is not action authority. Payment status cannot bypass policy or customer approvals.
11. Tenant isolation is database-enforced and tested with non-superuser runtime identities; client filtering is not security.
12. Keep action proposal state and agent-run state separate.

## 2. Repository and branch baseline (reconciled 27 December 2026)

### 2.1 Live `main` snapshot

- **`main` SHA (27 Dec 2026):** `6f291be591c60b85b387d02263c781d0f201995f833a9bbf4282c772bbe404fa` (advanced beyond the 26 Dec inspection baseline `e68ae637...`).
- **`main` CI run:** [Run 51987759137](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/51987759137) completed successfully on exact SHA `6f291be5...`.
- `main` now includes PR #12 (PG 16 FORCE RLS, Edge pool, durable harness, Python SDK, verifier, stress), PR #14 (production identity & membership persistence), PR #15 (OIDC session binding to live tenant membership & roles), and PR #17 (`8ffff7ec...`, Track C Hosted Control Plane MVP foundation).
- `README.md` and `docs/adr/ADR-008.md` distinguish 30-day partner shadow observation (zero customer target mutations) from the synthetic local demo (disposable local target); Gate G7 production customer writes remain disabled.

### 2.2 Reconciled PR provenance — never conflate open PRs with `main`

| PR | Head SHA | Status (27 Dec 2026) | Content |
|---|---|---|---|
| [#14](https://github.com/Kshitij-Tripathi87/Handrail/pull/14) | `8784f29e0af22cfe8a588811d18be8f9ce729f99958c363d1ca2d236130fc4ef` | **MERGED** into `main` | Additive production identity/membership persistence (`004`), invitations, FORCE RLS and tests |
| [#15](https://github.com/Kshitij-Tripathi87/Handrail/pull/15) | `7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f` | **MERGED** into `main` | OIDC session binding to active tenant membership, role refresh/revocation and MFA assurance timestamp |
| [#16](https://github.com/Kshitij-Tripathi87/Handrail/pull/16) | `a17e768fe6a739bca626d68998eb327448a563659f7c8eadef92b1bea16a4e08` | **CLOSED** (unmerged) | Historical candidate source dossier at `7fffebf1...`; never paste over newer `main` |
| [#17](https://github.com/Kshitij-Tripathi87/Handrail/pull/17) | `8ffff7ec0a08d3d401972ac20d53fa3b2b11af6a1e6c6b4a3622b8b9c32c678c` | **MERGED** into `main` | Track C Hosted Control Plane MVP foundation (`005`, `006`, billing/notifications packages, `OrganizationConsole.tsx`) |
| [#18](https://github.com/Kshitij-Tripathi87/Handrail/pull/18) | `1bca34ecc37e7e4a8cea86bcfe74739c1860ddafcc771bbdcdcafb50ce550696` | **OPEN** (unmerged; CI [Run 52063858645](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/52063858645) 15/15 green) | Vertical Slice #1 + operational hardening: `OnboardingGate`, `GET /auth/identity`, DB-backed Edge enrollment (`007`), durable `usage_ledger_events`, `HttpRelayNotificationProvider`, PostCSS Tailwind build fix, Chromium onboarding E2E |

### 2.3 Repository map to preserve

| Surface | Path | Responsibility |
|---|---|---|
| Control Plane | `apps/control-plane-api/` | Fastify API, OIDC/session, proposal/run/org routes; zero target DB access |
| Customer Edge | `apps/edge-gateway/`, `packages/edge-gateway/` | Outbound-only Edge, policy watermark, scoped target operations |
| Workers | `apps/workers/` | Durable work claim/lease/execution and reconciliation |
| Reference agent | `apps/reference-agent/` | Deterministic bounded agent workflow/checkpointing |
| Canonical contracts | `packages/contracts/`, `packages/action-contracts/` | Proposal/run state, action schema, version/digest |
| Policy | `packages/policy/` | Pure deterministic ALLOW/REQUIRE_APPROVAL/DENY/NO_OP |
| Domain | `packages/proposal-domain/` | Proposal lifecycle, store, authorization, Edge enrollment, and idempotency |
| DB adapters | `packages/db-adapters/` | SQLite/PG16/MySQL adapters; adapter-specific tests required |
| Evidence/verifier | `packages/evidence/`, `packages/verify/` | Evidence chain, receipt verification and CLI |
| Notifications & billing foundations | `packages/notifications/`, `packages/billing-contracts/`, `packages/billing/` | Encrypted notification queue + SSRF-guarded HTTP relay; server-side metering/entitlements (payment gateway deferred) |
| MCP | `packages/mcp-server/` | Stdio/HTTP OAuth principal-bound tool interface |
| Providers | `packages/provider-adapters/` | Untrusted model-output normalization |
| SDKs | `packages/sdk/`, `packages/sdk-python/` | TypeScript and Python clients |
| Web | `apps/web/` | React/Vite/Tailwind operator console |
| DB/schema | `db/migrations/`, `db/target/`, `db/sqlite/` | Control Plane and target operation schemas/grants |
| Deploy | `deploy/compose/`, `deploy/helm/` | Demo, CP, Edge deployment; runtime qualification needed |
| Test | `tests/`, `test/fixtures/` | Schema, adapter, security, PG concurrency, chaos, fuzz, performance, Chromium E2E, and agent evals |

## 3. Handrail architecture — normative target

### 3.1 Service and trust-boundary architecture

```mermaid
flowchart TB
  subgraph CALLERS[Untrusted / authenticated callers]
    AGENT[Agent / model]
    SDK[TypeScript + Python SDK]
    MCP[MCP client]
  end
  subgraph CP[Handrail Control Plane]
    API[Fastify API]
    ID[OIDC identity / tenant membership / session]
    REG[Versioned Action Registry]
    POLICY[Deterministic Policy Engine]
    APPROVAL[Human Approval + SoD]
    DB[(PostgreSQL state + RLS + audit + outbox)]
    UI[Operator Console]
  end
  subgraph CUSTOMER[Customer execution boundary]
    EDGE[Outbound-only Edge Gateway]
    QUEUE[Durable claim / lease / fencing]
    WORKER[Constrained Worker]
    ADAPTER[Typed target adapter]
    TARGET[Customer-reviewed API / DB function]
    LEDGER[(Target-side operation ledger)]
  end
  subgraph VERIFY[Evidence boundary]
    READBACK[Independent readback / reconciliation]
    RECEIPT[Receipt builder]
    OFFLINE[Offline verifier]
  end
  AGENT --> SDK --> API
  MCP --> API
  API --> ID --> REG --> POLICY
  POLICY -->|DENY / NO_OP| DB
  POLICY -->|REQUIRE_APPROVAL| APPROVAL --> UI
  APPROVAL -->|exact proposal bound| DB
  POLICY -->|ALLOW| DB
  DB --> EDGE --> QUEUE --> WORKER --> ADAPTER --> TARGET
  TARGET --> LEDGER --> READBACK --> RECEIPT --> OFFLINE
  DB --> RECEIPT
  UI --> DB
```

### 3.2 Trust zones

| Zone | Authority | Forbidden |
|---|---|---|
| Agent/model | Propose typed action within delegated scope | Approve, pick tenant/role, hold target credential, change policy |
| API/Control Plane | Authenticate, validate, evaluate policy, create approval and dispatch records | Customer target DB credentials or arbitrary SQL |
| Identity service | Resolve issuer/subject, active membership, current role and verified MFA assurance | Trust cached role forever or model-supplied identity claims |
| Edge | Outbound authenticated channel; target connectivity; enforce environment/policy watermark | Public inbound shell or broad ambient access |
| Worker | Claim work, check lease/scope, invoke reviewed operation, read back and report | Self-approval or arbitrary agent-selected operation |
| Target function/ledger | Atomic business invariant, idempotency and result record | Trust only the Control Plane's ACK |
| Verifier | Validate signature, binding and evidence completeness | Claim unobserved target facts |

### 3.3 Proposal lifecycle and agent-run lifecycle are distinct

```mermaid
stateDiagram-v2
  [*] --> PROPOSED
  PROPOSED --> PENDING_REVIEW: REQUIRE_APPROVAL
  PROPOSED --> APPROVED: ALLOW rule
  PROPOSED --> REJECTED: DENY
  PROPOSED --> EXPIRED: TTL
  PENDING_REVIEW --> APPROVED: authorised reviewer
  PENDING_REVIEW --> REJECTED: reviewer rejects
  PENDING_REVIEW --> EXPIRED: expiry
  APPROVED --> APPLYING: valid worker claim
  APPLYING --> APPLIED: target ledger + readback prove effect
  APPLYING --> FAILED: proven no effect / terminal error
  APPLYING --> STALE: resource or policy version changed
  APPLYING --> UNDO_PENDING: authorised compensation
  APPLIED --> UNDO_PENDING: separately authorised undo
  UNDO_PENDING --> UNDONE: compensation independently verified
  UNDO_PENDING --> UNDO_BLOCKED: drift or authority insufficient
```

`RECONCILIATION_REQUIRED` is persisted via `reconciliation_required: true` and surfaced via API and UI whenever target outcome is ambiguous. Never force ambiguity into `FAILED` or `APPLIED`.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> waiting_approval
  waiting_approval --> running: approval/rejection handled
  running --> paused
  paused --> running: resume
  running --> cancelling
  cancelling --> completed: no pending effects + terminal record
  cancelling --> failed: unrecoverable failure
  running --> completed
  running --> failed
  queued --> expired
```

The agent-run lifecycle controls bounded orchestration. Proposal state controls one specific business action. An agent run may generate multiple proposals and may complete while one proposal is rejected or waiting for reconciliation.

### 3.4 End-to-end proposal/execute/verify sequence

```mermaid
sequenceDiagram
  participant A as Agent / SDK
  participant H as Handrail API
  participant P as Policy + Approval
  participant DB as CP Database + Outbox
  participant E as Customer Edge / Worker
  participant T as Reviewed Target Operation
  participant V as Readback / Verifier
  A->>H: Typed proposal + idempotency key
  H->>H: Authenticate principal, resolve live membership and validate schema
  H->>P: Deterministic policy evaluation
  alt DENY or NO_OP
    P-->>H: Decision and reason
    H->>DB: Persist proposal and event
  else REQUIRE_APPROVAL
    P->>DB: Persist digest-bound approval request
    H-->>A: waiting_approval
    Note over P: Different authorised human approves exact facts
  else ALLOW / approved
    P->>DB: Transactional outbox record
    DB-->>E: Durable work claim, lease and fencing epoch
    E->>T: Invoke reviewed operation with action_id
    T->>T: Atomic target update + operation ledger
    E->>T: Read back by action_id/resource/version
    T-->>V: Target ledger + observed resource state
    V->>DB: Evidence and reconciliation result
  end
  DB-->>H: Final lifecycle + receipt reference
  H-->>A: Applied / failed / stale / reconciliation-required
```

## 4. Agent orchestration and delegation model

The agent harness is a bounded client of Handrail's action protocol. The product can accept deterministic proposals without a model. A model can plan, but every action is still server-validated and policy-evaluated.

### 4.1 Normative run lifecycle

1. Admin registers tenant, environment, agent principal, action registry and policy bundle.
2. Caller creates `AgentRun` with objective, allowed action subset, resource limits and deadline.
3. Server authenticates principal and resolves its active membership/delegation. Requested scopes are intersected with admin-granted scopes; they cannot expand them.
4. Server persists run and resolved run budget. Agent receives only run ID and allowed capability identifiers, not credentials.
5. Agent reads allowed context via approved tools and proposes typed actions with stable idempotency keys.
6. API validates action name/version/params/target/tenant/environment and current grant.
7. Deterministic policy produces `ALLOW`, `REQUIRE_APPROVAL`, `DENY` or `NO_OP`; model cannot override it.
8. Exact proposal may be approved by a separate authorised human with required IdP MFA freshness and SoD.
9. Durable outbox exposes work to the current eligible Edge/worker, which claims a fenced lease.
10. Target operation executes with least privilege and records action ID + payload digest atomically with the target side effect.
11. Worker reads back target ledger/resource state. Ambiguous result enters reconciliation; no blind retry.
12. Receipt binds request, policy, approval, dispatch, target ledger/readback, actor and event digests.
13. Agent run terminates when step, time, token, cost, tool-call and proposal budgets are exhausted or the workflow is complete.

### 4.2 Bounded run controls

Enforce server-side `max_steps`, wall-clock duration, input/output token caps, `max_cost_micros`, `max_retries_per_step`, `max_tool_calls`, tool duration and `max_proposals_per_run`. Delegation has delegate identity, scopes, environment, TTL, max calls and revocation. Child agent inherits a strict subset. Pause blocks new proposals/dispatch; cancellation triggers reconciliation of already-dispatched work. Neither action is a rollback.

### 4.3 Agent flow with policy gate

```mermaid
flowchart TD
  START[AgentRun created] --> CONTEXT[Load tenant-scoped approved context]
  CONTEXT --> MODEL[Planner proposes next typed action]
  MODEL --> VALIDATE[Schema + identity + delegation + budget]
  VALIDATE --> POLICY{Deterministic policy}
  POLICY -->|DENY| DENIED[Persist deny; target unchanged]
  POLICY -->|NO_OP| NOOP[Persist no-op]
  POLICY -->|REQUIRE_APPROVAL| REVIEW[Human review exact proposal digest]
  POLICY -->|ALLOW| DISPATCH[Durable dispatch]
  REVIEW -->|Reject / expire| DENIED
  REVIEW -->|Approve| DISPATCH
  DISPATCH --> APPLY[Target operation]
  APPLY --> VERIFY[Target ledger + readback]
  VERIFY -->|Known effect| RESULT[Record verified result]
  VERIFY -->|Unknown| RECON[RECONCILIATION_REQUIRED]
  RESULT --> BUDGET{Budget remains?}
  BUDGET -->|Yes| CONTEXT
  BUDGET -->|No| DONE[Complete run with budget outcome]
  DENIED --> DONE
  NOOP --> DONE
  RECON --> DONE
```

## 5. Action contract, exact approval and error semantics

Per accepted **ADR-007** and **ADR-008**, the frozen canonical pilot & demo action is **`customer.set_support_tier@1`** (`account.set_support_tier@1` is retained strictly as a legacy test fixture).

```json
{
  "action_name": "customer.set_support_tier",
  "action_version": 1,
  "environment": "synthetic-demo",
  "parameters": {"customer_id": "cus_101", "support_tier": "priority"},
  "reason": "Synthetic escalation demo",
  "mode": "shadow"
}
```

Approval must bind tenant, principal/delegation, request digest, action/version, target/environment, resource key/version, policy digest, diff digest, approver identity, verified MFA assurance timestamp, expiry and single-use nonce. The server constructs the binding; the client cannot submit trusted values.

Stable errors include `INVALID_REQUEST`, `UNAUTHENTICATED`, `FORBIDDEN`, `ACTION_NOT_ALLOWED`, `POLICY_DENY`, `SEPARATION_OF_DUTIES`, `UNDO_NOT_ALLOWED`, `NOT_FOUND`, `IDEMPOTENCY_CONFLICT`, `STATE_CONFLICT`, `DIGEST_MISMATCH`, `PROPOSAL_EXPIRED`, `UNKNOWN_FIELD`, `TYPE_MISMATCH`, `ZERO_MATCH`, `ROW_LIMIT_EXCEEDED`, `AMBIGUOUS_TARGET`, `SELECTOR_NOT_LOCKS_SAFE`, `RATE_LIMITED`, `KILL_SWITCH_ACTIVE`, `EDGE_UNAVAILABLE`, `POLICY_UNAVAILABLE` and `INTERNAL_ERROR`. Error responses include request ID and never leak cross-tenant object existence.

## 6. Identity, tenant/RLS and persistence requirements

### 6.1 Active migration lineage (PostgreSQL 16 + SQLite)

- **Active PostgreSQL Control Plane migrations (`main` + PR #18):**
  1. `db/migrations/002_handbook_v1_schema.sql`
  2. `db/migrations/003_backend_scale_rls_and_harness.sql`
  3. `db/migrations/004_production_identity_membership.sql` (merged via PR #14)
  4. `db/migrations/005_organization_lifecycle_and_discovery.sql` (merged via PR #17)
  5. `db/migrations/006_billing_metering_and_subscriptions.sql` (merged via PR #17)
  6. `db/migrations/007_edge_credentials_and_enrollment.sql` (open in PR #18)
- **Active SQLite Control Plane migrations:** `db/sqlite/001_control_plane.sql` .. `004_billing_metering_and_subscriptions.sql` (`main`), plus `005_edge_credentials.sql` (PR #18).
- **Active Target schemas:** `db/target/002_customers_pg.sql`, `002_customers_mysql.sql`, `002_customers_sqlite.sql` (`customers` + `handrail_execution_receipt`).
- **Superseded v0 starter SQL (do not apply to Handbook v1+ DBs):** `db/migrations/001_init.sql`, `002_demo_shadow.sql`, `003_identity_authorization.sql`, `db/target/001_target.sql`.

### 6.2 Database and RLS rules

- PostgreSQL `FORCE ROW LEVEL SECURITY` on all tenant-owned tables; runtime role `handrail_cp_runtime` is `NOSUPERUSER NOBYPASSRLS` and not owner of protected tables.
- Transaction-local tenant ID (`set_config('app.tenant_id', ..., true)`) set and cleared safely on pooled connections; tested under concurrent multi-tenant load.
- Composite foreign keys enforce same-tenant references.
- `SECURITY DEFINER` helpers (`handrail_upsert_identity_account`, `handrail_find_active_identity_id`, `handrail_list_identity_organizations`, `handrail_lookup_edge_credential_by_key_id`, etc.) enforce fixed `search_path = pg_catalog, public` and minimal execute grants; `identity_accounts` PII is not directly readable by `handrail_cp_runtime`.
- Separate CP DB identity, target read-only observer role, Edge worker execution role and bootstrap/admin role.
- Target adapter enforces row/version precondition and inserts `handrail_execution_receipt` with `UNIQUE (proposal_id, kind, request_digest)` atomically in one `REPEATABLE READ` + `FOR UPDATE` transaction.
- Never claim cross-database exactly-once; reconcile uncertain outcomes via target receipt ledger and independent readback.
- Migrations are strictly additive, upgrade tested, and restore tested. Never edit `002_handbook_v1_schema.sql` or `db/sqlite/001_control_plane.sql` without updating schema parity tests.

## 7. Automations, retries, failure handling and recovery

### 7.1 Automation inventory

| Automation ID | Trigger/cadence | Behaviour | Retry/stop rule | Evidence |
|---|---|---|---|---|
| HR-AUTO-001 Proposal admission | New proposal | Authenticate tenant/principal, validate schema/action/target, canonicalise digest | Unknown action/field or missing identity → deny | Proposal, principal and digest |
| HR-AUTO-002 Policy decision | Valid proposal | Pure deterministic policy over server-trusted facts | Policy unavailable → fail closed | Policy version/digest and decision |
| HR-AUTO-003 Approval expiry | Periodic (1 min target) | Expire unused approvals; update proposal | Never auto-approve | Expiry event |
| HR-AUTO-004 Outbox dispatcher | Continuous poll/notify | Deliver committed work to eligible Edge | At-least-once; bounded retries/DLQ | Outbox and delivery history |
| HR-AUTO-005 Edge heartbeat | 10–30 s target | Health, environment and policy watermark | Stale Edge cannot claim new work | Signed heartbeat sequence |
| HR-AUTO-006 Lease reaper | 15–30 s target | Expire leases with CAS and fencing epoch | Old epoch cannot complete | Lease transition and fencing event |
| HR-AUTO-007 Target reconciliation | On ambiguous ACK; periodic sweep | Query target receipt ledger and readback | No blind replay | Target ledger/readback evidence |
| HR-AUTO-008 DLQ replay | Explicit operator action | Recheck identity, policy, approval, target version and idempotency | Stale approval must be re-obtained | Operator, reason and new decision |
| HR-AUTO-009 Webhook inbox | Provider webhook | Verify signature, store event ID, enqueue idempotently | Duplicate ignored; bad signature rejected | Webhook digest and inbox row |
| HR-AUTO-010 Usage rollup | Daily/period close | Derive usage from server-side state changes | Unreconciled usage not billable | Usage batch digest |
| HR-AUTO-011 Entitlement reconcile | Payment event + scheduled | Reconcile provider status and plan limits | Entitlement never grants action authority | Entitlement history |
| HR-AUTO-012 Audit export | Admin request/schedule | Export tenant-scoped redacted evidence | Scope/digest logged | Export manifest |
| HR-AUTO-013 Edge/key revoke | Security/admin event | Revoke token/key and fence work | Immediate 401; reconcile in-flight | Revocation record |

### 7.2 Failure and retry rules

- Retry only transient transport/storage failures with bounded exponential backoff and jitter; policy/auth/schema/approval failures are terminal.
- Every retry carries an idempotency key and request digest and revalidates current membership, delegation, policy, approval expiry, resource version, Edge health and lease epoch.
- After a lost target ACK, reconcile by querying the target receipt ledger before any retry. If outcome remains unknown, hold `RECONCILIATION_REQUIRED` and alert an operator; never blindly replay non-idempotent writes.
- Undo/compensation is a separately authorised proposal with current-value preconditions (`UNDO_BLOCKED` on target drift).
- DLQ replay is an audited operator state transition, never an unauthenticated raw queue redrive.

## 8. Security, AWS posture, observability and compliance

### 8.1 Security & threat controls

- **No ambient agent write credentials:** Agents hold scoped `hr_ag_*` tokens; Control Plane holds zero target DB credentials; Edge is outbound-only with `hr_edg_*` credentials and revocable leases.
- **No self-approval or stale approval:** Server enforces SoD, fresh IdP MFA step-up, exact proposal/preview/policy/resource-version binding, and single-use consumption.
- **Cross-tenant isolation:** PostgreSQL `FORCE RLS` + composite tenant FKs + live membership/role lookup on every request.
- **Offline verification:** Independent verifier (`@handrail/verify`, `handrail-verify` CLI) checks signatures, hash chains, and checkpoints without trusting agent self-reports.

### 8.2 AWS & cost posture (<$50/month initial constraint)

- Default planning region: `ap-south-1` (Mumbai), subject to residency and approved cost estimates. Cross-region replication disabled by default.
- Keep Handrail isolated in its own stack, DB, KMS keys, secrets, and IAM roles.
- Initial demo/pilot uses local-first execution + customer-hosted outbound-only Edge; optional small control-plane host only with an explicit USD $50/month AWS budget + alerts at 50%/75%/90%/100% and automated demo teardown. Do not deploy managed high-cost fleets or claim HA/KMS/WORM until provisioned and tested.

### 8.3 Observability & evidence bundle layout

Every event correlates `request_id`, `trace_id`, `product: "handrail"`, tenant ID, environment ID, proposal/action ID, Edge ID, digests, sequence, UTC timestamp, outcome, and stable error code. Never log passwords, bearer tokens, cookies, signing private keys, DEKs/KEKs, connection strings, payment data, or unredacted PII.

Proposed portable evidence bundle layout (`handrail-evidence/<proposal-id>/`):
- `manifest.json`, `checksums.sha256`
- `proposal/` (`request.json`, `request-digest.txt`, `principal.json`, `delegation.json`)
- `decision/` (`action-definition.json`, `policy-bundle.json`, `policy-decision.json`, `approval-binding.json`)
- `execution/` (`outbox-assignment.json`, `edge-identity.json`, `lease-history.json`, `target-operation-ledger.json`, `target-readback.json`, `reconciliation.json`)
- `receipt/` (`receipt.json`, `evidence-chain.json`, `signer-metadata.json`)
- `audit/` (`events.jsonl`, `redaction-report.json`)
- `trust/` (`public-key.json`, `revocation-list.json`, `verifier-report.json`)

Every artifact declares an explicit trust class (`control_plane_recorded`, `target_observed`, `independent_verifier_result`, `agent_claim`, `diagnostic_only`, `operator_annotation`).

### 8.4 SOC 2 & ISO/IEC 27001 readiness

Target is auditable evidence discipline, not premature certification claims. SOC 2 Type II requires an operating period examined by an independent CPA; ISO/IEC 27001 certification requires an accredited certification body; AWS shared responsibility covers cloud infrastructure only. Never claim "SOC 2 compliant", "ISO certified", "tamper-proof", or "exactly once" without scoped independent substantiation.

## 9. 12-day demo programme (27 Dec 2026 – 7 Jan 2027) & public-beta gates

| Day | Tasks | Exit evidence |
|---|---|---|
| 1 | `HR-D12-001..003`: baseline SHA/PR/CI freeze, canonical action freeze (`customer.set_support_tier@1`), Compose topology & gap audit | Day 1 baseline manifest & gap report (`docs/demo/DAY1_BASELINE_FREEZE.md`) |
| 2 | `HR-D12-004..006`: deterministic PG synthetic seed/reset SQL, policy vectors, explicit synthetic-demo-only MFA labeling | Repeatable reset SQL & policy/persona fixtures |
| 3 | `HR-D12-007..008`: trace proposal→policy→store→outbox→Edge→target→readback→receipt against OpenAPI | Route trace & before/after DB snapshots |
| 4 | `HR-D12-009..010`: prove atomic target receipt ledger (`handrail_execution_receipt`) & readback (never ACK-only `APPLIED`) | PG 16 adapter integration proof |
| 5 | `HR-D12-011..012`: deterministic reference-agent workflow, delegation bounds, SoD/stale-approval/expiry negatives | Scope & authority denial evidence |
| 6 | `HR-D12-013..014`: synthetic happy path + exact idempotency replay (zero duplicate target mutation) | Proposal/action IDs & evidence bundle |
| 7 | `HR-D12-015..016`: live DENY, NO_OP, stale-version rejection, and simulated lost-ACK `RECONCILIATION_REQUIRED` demo triggers | Target unchanged proof + ledger reconciliation |
| 8 | `HR-D12-017..018`: console 5-stage timeline, redacted diff, one-click verifiable evidence bundle download + `handrail-verify` CLI | Verified offline receipt & CLI output |
| 9 | `HR-D12-019..020`: PG 16 FORCE RLS, role/Edge revocation, outbox duplicate, lease fencing negatives | Security findings & CI artifact archive |
| 10 | `HR-D12-021..022`: clean install, empty/seeded migration, PG backup/restore rehearsal, branch freeze decision | Reproducible setup record & honest `NOT_RUN` list |
| 11 | Evidence freeze & full rehearsal on reset synthetic DB; independent boundary review | Evidence index & demo GO/NO-GO |
| 12 | Repeatable synthetic demo execution + offline verification + archive + public-beta blocker list | Archived demo bundle; G7 remains disabled |

### Public-beta & commercial gates (`H0`–`H13`)

- **H0 Scope:** Shadow vs synthetic demo vs hosted SaaS vs live writes separated.
- **H1 Contracts:** Action schema, proposal states, approval digest, API, and receipt frozen.
- **H2 Identity:** Tenant selection, membership, invitations, live role revocation & MFA freshness verified.
- **H3 RLS:** PG 16 `FORCE RLS`, non-owner `handrail_cp_runtime`, pool isolation & `SECURITY DEFINER` attack tests.
- **H4 Target:** Customer-reviewed operation/function, least privilege, atomic ledger & optimistic version check.
- **H5 Edge/worker:** Outbound-only Edge, dynamic enrollment, heartbeat, durable leases/fencing, revocation & recovery.
- **H6 Approval:** SoD, exact digest binding, fresh IdP MFA, expiry & replay resistance.
- **H7 Receipt:** Signer custody, provenance, target readback binding, key rotation & offline verifier.
- **H8 Operations:** Production deployment, KMS/secrets, backup/restore drills, alerting & runbooks.
- **H9 Product:** Console onboarding/members/roles/timeline + TS/Python SDK & MCP parity.
- **H10 Security/privacy:** Independent red-team, SBOM/scans, data minimisation & retention/deletion.
- **H11 Pilot/customer (Gate G6):** Real partner IdP, DBA grants, CA TLS, hosting/retention contract & sign-offs.
- **H12 Public beta:** Onboarding, support, legal/DPA, capacity, rollout controls & explicit GO.
- **H13 Paid GA:** Plans, server-derived metering, payment provider webhooks/reconciliation, tax, SLA & support.
- **Gate G7 (live customer writes):** Strictly disabled until separate signed launch authorization.

## 10. Operator runbooks

- **RB-HR-01 (Synthetic demo startup):** Confirm exact SHA & clean tree -> Node 24 + `pnpm@11.24.0` `--frozen-lockfile` -> start `compose.local-demo.yaml` (or native SQLite `pnpm demo:live`, explicitly labeled SQLite) -> confirm zero partner secrets/targets mounted and G7 disabled -> verify `/health`.
- **RB-HR-02 (Proposal/approval/apply/verify):** Submit typed proposal with idempotency key -> inspect policy & redacted diff -> approve via separate demo reviewer -> verify Edge lease, target receipt ledger, independent readback -> export evidence & run `handrail-verify` -> replay identical proposal and verify zero second mutation.
- **RB-HR-03 (Ambiguous outcome):** Halt new dispatch / isolate Edge -> capture proposal ID, request digest, lease epoch, last sequence -> inspect target receipt ledger read-only -> reconcile to `APPLIED` or `FAILED` only if proven, else hold `RECONCILIATION_REQUIRED` -> never blindly replay; any compensation is a fresh authorised proposal.
- **RB-HR-04 (Identity/Edge key incident):** Disable global identity or revoke Edge credential -> verify immediate 401 / live membership rejection -> fence in-flight work from old epoch -> reconcile target ledgers -> rotate keys and re-test denial.

## 11. Coding-agent system instructions, DO/DO NOT and templates

### 11.1 System prompt (Handrail implementation agent)

```text
You are a Handrail repository implementation agent working strictly in Kshitij-Tripathi87/Handrail.
Before acting, read docs/HANDRAIL_MASTER_SPECIFICATION.md, AGENTS.md, CONTEXT.md, README.md,
docs/openapi/control-plane.v1.yaml, accepted ADRs (docs/adr/ADR-007.md, ADR-008.md), current migrations,
and relevant source/tests. Refresh exact branch SHAs and PR status before editing.

Agent/model output is untrusted. Never let model output set tenant, role, MFA, policy, target identity,
action version, resource version, or approval. Never execute generic SQL or expose target DB credentials
to the Control Plane. Keep Edge outbound-only. Keep Gate G7 customer production writes disabled unless
the task explicitly concerns an approved separate launch gate.

Preserve the canonical proposal state machine and keep it distinct from AgentRun state. Enforce exact
approval binding, SoD, target-side receipt ledger, and independent readback. Mark uncertain target outcomes
RECONCILIATION_REQUIRED; never guess FAILED/APPLIED. Never merge PRs, deploy, or provision cloud resources
without explicit owner approval.
```

### 11.2 DO / DO NOT

- **DO:** Refresh live SHAs & PR state; enforce server-derived tenant/actor/live roles; use `customer.set_support_tier@1` per ADR-008; keep migrations additive; test negative/adversarial/RLS paths under non-superuser PG 16; report exact SHA, CI run URL, and honest `PASS / FAIL / SKIP / NOT_RUN` counts.
- **DO NOT:** Treat open PRs as merged `main`; allow agent self-approval or client-trusted `mfa_verified`/tenant/role; expose target DB credentials to Control Plane; claim CP ACK equals verified target commit; blindly retry after lost ACK; let billing entitlements grant execution authority; edit/renumber applied migrations or weaken RLS/tests to make CI green; claim SOC 2/ISO certification or public-beta readiness from CI alone.

### 11.3 Standard handoff template

```markdown
Task ID / Requirement IDs:
Repository / branch / base SHA / result SHA:
PR dependency & status snapshot:
Changed files and why:
Commands executed (exact):
PASS / FAIL / SKIP / NOT_RUN counts:
Database engine/version and role used:
Security/privacy impact & residual risks:
Evidence artifact paths + SHA-256:
Reviewer disposition / next smallest task:
```
