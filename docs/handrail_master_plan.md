# Handrail: Product, Architecture and 21-Day Pilot Plan

**Working plan | 21 December 2026 | Status: proposal, not implemented or customer validated**

## 1. Executive decision

Handrail is the controlled execution layer for AI agents: it mediates narrowly defined proposed writes, enforces policy and human authority, executes with least privilege, observes actual outcomes, and preserves evidence for investigation and recovery. An agent's words are not evidence that a change occurred.

**First wedge:** B2B SaaS operations teams whose AI agents propose changes to a PostgreSQL-backed operational application. Start with a single typed operation: changing an account's support tier on an allowlisted test table. The customer ultimately supplies a reviewed database function or API that enforces business invariants; direct database mutation is acceptable only for the isolated demo or an explicitly approved non-critical pilot table. Generic SQL and arbitrary production writes are excluded. Sell a controlled path from agent proposal to verified change, with explicit outcomes when verification is uncertain.

**21-day objective:** one founder and coding agents deliver a working, customer-hosted Docker Compose pilot, a small TypeScript SDK and REST API, a console for approval and evidence, PostgreSQL adapter, test agent, synthetic dataset and repeatable live demonstration. No claim of production readiness on day 21. A real paid pilot requires customer permissions, security review and acceptance gates below.

**Hypotheses:** workflow pain, urgency, price, conversion, cost and demand remain unvalidated. Seek 10 qualified interviews, 3 technical evaluations, 1–2 signed pilots as targets, not forecasts. Suggested pilot: 30 days of shadow with a bounded controlled-write phase only after approval; $500/month for up to six months is an experiment, subject to a written scope, data terms, end date and conversion terms.

## 2. Buyer, problem and differentiation

The initial champion is an AI/platform lead; the operational owner approves workflow boundaries; security owns access and evidence; procurement and legal approve commercial and data terms. Their job is to deploy useful automation without granting broad permanent write credentials or losing accountability. Measure time to authorize a first workflow, percent of proposed writes needing intervention, verified changes, and failed or unresolved actions—not alleged prevented monetary losses without a defensible counterfactual.

Existing products already address substantial portions of this problem. Microsoft Agent Controls describes runtime governance, policy and approval; Permit.io documents agent-aware authorization and MCP gateway approvals; OPA provides an established policy decision point. Handrail must prove value beyond those functions through an integrated, typed execution contract, version-bound approvals, reliable readback, reconciliation and adapter-specific recovery, with a reproducible test harness. This is a product hypothesis, not an established competitive advantage. [Microsoft](https://commandline.microsoft.com/introducing-agent-controls-an-enterprise-control-plane-for-agent-behavior/); [Permit](https://docs.permit.io/permit-mcp-gateway/architecture/); [OPA](https://www.openpolicyagent.org/docs/agent-tool-calling).

**Why this wedge:** PostgreSQL is familiar, the demo can perform real transactions in an isolated environment, and the same agent-facing contract can later support business APIs. Risk: bypassing application services may violate business rules. Require a customer-owned reviewed function or application API for production, restrict role privileges and do not promise generic rollback. If no customer accepts this boundary, switch the wedge only after interviews, not by adding more connectors during the 21 days.

## 3. Product boundaries and requirements

### Included in the 21-day pilot

- Single organization, single deployment, one environment and one protected PostgreSQL target; a demo account table and one operation, `account.set_support_tier`. Synthetic records by default.
- REST API, TypeScript SDK, minimal web console, deterministic policy engine using a versioned restricted configuration, and a local worker. Agent-agnostic HTTP integration; no dependency on any particular LLM, MCP, or model output.
- Allow, deny, require approval; non-expired single-use approval bound to tenant, actor, operation, target, desired parameters, resource version and policy version. Manual stop with pending actions cancelled or paused as appropriate.
- Durable action state, target-side idempotency for the pilot operation, explicit readback, tamper-evident receipts, event export, a simple test and replay harness, and test metrics.
- Authenticated human console, distinct machine credentials, scoped service account, secrets via environment or file mounts; TLS at ingress for non-loopback deployments. SQLite is not the shared durable store.

### Explicitly later

Multi-tenancy, SSO/SAML, multi-stage approval, Slack interactive approvals, MCP gateway, external policy engine, connectors beyond PostgreSQL, Kubernetes, automatic compensation across services, WORM guarantees, air-gap certification, formal SOC 2 reports, and billing automation. A Slack notification without a secure actionable approval path is optional; console remains the authority.

### Non-functional pilot targets (acceptance objectives, not promises)

| Dimension | Initial target and measurement |
| --- | --- |
| Correctness | 100% of controlled test cases produce the expected state, or an explicitly unresolved outcome; no silent success. |
| Safety | 0 writes for denied, expired, stale, unapproved or killed requests in the test suite; bypass tested with agent credential. |
| Latency | p95 under 500 ms for policy and persistence excluding approval and target DB under local test load; record hardware, sample size and failures. |
| Throughput | Demonstrate 5 proposals/second for 5 minutes in a local benchmark, no lost accepted actions; scale testing is a separate gate. |
| Availability | No SLA in pilot; documented restart and recovery, backup and restore rehearsal. |
| Data protection | No secrets in logs; fields minimised/redacted; 14-day default retention configurable by operator; export and deletion procedure. |
| Evidence | One durable receipt for every accepted proposal and each later state transition; integrity validation detects modification and missing anchored segments within its stated scope. |

## 4. How a user actually uses Handrail

1. **Operator installs:** create a dedicated Handrail service role with execute permission only on a reviewed operation, database credentials and separate database/schema for Handrail state. Install with Compose. Verify target permissions, backups, TLS, log access and who can stop execution. For the demo, seed a disposable target database.
2. **Admin registers:** register the target, operation schema, agent identity, owner, environment and policy. Handrail checks connectivity and displays exactly which operation and attributes are in scope. No claim of controlling credentials or pathways it cannot see.
3. **Developer integrates:** replace the original write tool with `handrail.propose()`; remove the agent's original write permissions. Supply a stable idempotency key, actor, operation, resource ID, arguments and purpose. Poll or subscribe for a terminal state. Do not pass unrestricted SQL.
4. **Run shadow:** submit actual proposals with safe snapshots, evaluate and show the would-be diff without dispatch. A proposal is not a blocked incident until compared to a policy; a projected outcome is labelled simulated. Shadow cannot prove side effects, execution reliability or production impact.
5. **Enable live:** a named admin enables live for a specific operation and environment after shadow review. The agent submits. Handrail validates identity/schema, snapshots current state, computes diff, evaluates deterministic policy, and either rejects, waits for review or dispatches.
6. **Human reviews:** an approver sees requester, delegated actor, target, current and proposed values, reason, policy, expiry and environment. Approval is bound to those exact facts. A stale version, revoked authority, expired approval, changed policy or changed proposal requires re-evaluation and potentially a new approval.
7. **Execute and verify:** a worker claims durable work, checks kill switch and current authorization, calls a reviewed target function with the action ID, and reads the target's durable operation result and current state. Report executed-and-verified, failed, or reconciliation-required. An acknowledgement alone does not mean verified.
8. **Investigate:** inspect action timeline, decision reason, evidence, actor, timestamps, readback and redactions; export a receipt. Recovery uses a separately governed compensating operation if safe. If the original state has changed, do not overwrite later work.

## 5. Reference architecture

```mermaid
flowchart TD
    A[Agent or application] -->|Typed proposal and identity| B[API and validation]
    B --> C[Action store and event log]
    B --> D[Policy decision]
    D -->|Deny| C
    D -->|Approval required| E[Human approval console]
    E --> C
    D -->|Allowed| F[Durable worker]
    E -->|Approved| F
    F --> G[PostgreSQL adapter]
    G --> H[Reviewed target operation]
    H --> I[Target state and operation ledger]
    I -->|Readback| G
    G --> C
    C --> J[Receipt and evidence export]
    K[Admin and kill switch] --> B
    K --> F
```

**Enforcement boundary:** the agent must not hold credentials that can independently execute the protected operation. The target grants execute permission only to the Handrail worker role on reviewed functions; the role has no broad table writes. The target function itself enforces invariants, row ownership, version checking and idempotency. Existing privileged paths and DBA operations remain outside Handrail's coverage and must be documented or independently governed. A wrapper cannot make an unrestricted credential safe.

**Components:** API authenticates identities, validates typed schemas and handles idempotent submission; policy evaluator is a pure versioned function over explicit inputs; approval service stores authorization records; worker manages leases, retry and reconciliation; adapter uses narrowly scoped target credentials; state DB keeps durable actions, events, approvals and outbox; console exposes review and admin; verifier checks exported evidence. Start as one deployable service plus worker sharing a codebase, not a microservice fleet.

**Trust and policy:** implicit deny; malformed or unknown fields rejected; allowed operations and fields explicitly listed. Policy inputs include tenant, identity, requested operation, environment, observed resource version and diff, delegation and time. Trusted context is gathered server-side, not accepted solely from the agent. Bundle version/digest stored with decision. Engine error, missing facts, unreachable DB, audit persistence failure or expired credentials fail closed before dispatch. Authorization must be checked again at dispatch.

### State machine and race handling

States: `RECEIVED → VALIDATED → DENIED | SHADOW_RECORDED | AWAITING_APPROVAL | READY → DISPATCHING → VERIFIED | FAILED | RECONCILIATION_REQUIRED`; approval may become `EXPIRED`, `REJECTED` or `CANCELLED`. Distinguish `EXECUTED_UNVERIFIED` as an event where target acknowledged but readback is pending; do not advertise it as verified. Each transition uses a compare-and-set and writes its audit event atomically in the Handrail database. Workers claim with bounded leases and fencing tokens; a reaper identifies expired leases. At-least-once delivery is assumed. For the pilot function, same operation ID is checked and inserted in the target's operation ledger in the same database transaction as the business update, with a unique constraint; subsequent identical calls return the stored result, while payload mismatch conflicts. This gives deduplication for this specific target transaction, not universal exactly-once execution.

Check resource `version` during target transaction with an atomic conditional update or row lock; approval never reserves a row. If version changed, no write; capture conflict and require a fresh proposal and approval. If a connection drops after dispatch or a worker crashes, query the target ledger by action ID before retrying. If the ledger/readback cannot conclusively establish the outcome, set reconciliation required, alert an operator and do not replay. If target commit succeeds but Handrail receipt write fails, reconcile from the target ledger; do not claim the two databases share a transaction. A kill switch stops new dispatch after the check; it cannot recall an operation already sent. Record the actual in-flight result.

### Policy example and authority

Demo policy: only `account.set_support_tier`, only the `support_tier` field, and only IDs in the seeded dataset. `standard → priority` requires an operations approver; `standard → standard` is a no-op; requests outside allowed transitions or targeting more than one account are denied. Each demo actor has a scoped role. Production thresholds must be set by the customer based on its own risk, not inferred from a model. The approving human must have active authorization at both approval and execution; enforce separation from requester when identities allow, and disable live writes if this cannot be established.

### Evidence, privacy and recovery

Append-only application events include schema version, action ID, sequence number, tenant, actor and delegation, target identifier, canonical typed request, pre-state version, redacted diff, policy version/digest, decision and reason, approver and expiry, dispatch and readback timestamps, result and error class. Chain events with a standard hash implementation and periodically export signed checkpoints to independently controlled storage. A chain alone does not prevent a privileged writer from rewriting history or truncating the unanchored tail; no immutability guarantee without independent retention and access controls. Pilot exports are integrity-checkable within the anchors actually obtained. Retain minimum data; encrypt backups and transport, separate access, and document retention/deletion. Avoid PII in hashes of low-entropy sensitive data; apply data minimization and controlled evidence access.

Recovery is operation-specific. For the demo, a reverse tier change is a new proposal, subject to current version, policy and approval; it is not time travel and may fail if intervening changes occurred. No universal instant undo. Backup restore is an operator procedure tested on a disposable copy and must not silently overwrite live changes.

## 6. API, contracts and data model

**API v1:** `POST /v1/actions` accepts `Idempotency-Key` and typed request; return 202 with action ID/state or 409 for same key with different content. `GET /v1/actions/{id}` returns status and redacted evidence. `POST /v1/actions/{id}/approve` and `/reject` require an authenticated authorized human and CSRF protection if cookie-based. `POST /v1/actions/{id}/cancel` cancels only before dispatch. `GET /v1/actions/{id}/receipt` exports an evidence bundle. Admin endpoints register target, version policy, configure mode and stop/resume. API versioning, structured errors, request IDs, timeouts and rate limits are mandatory. A stop button and console are scoped to the environment; resume requires explicit admin authorization and recorded reason.

Example proposal:

```json
{
  "operation": "account.set_support_tier",
  "target": "demo-postgres",
  "resource_id": "acct_demo_101",
  "arguments": {"support_tier": "priority"},
  "reason": "Support lead requested upgrade",
  "mode": "live"
}
```

Server derives tenant/agent from authentication; agent cannot assert its own approver. It fetches current version and state from the target; server creates canonical digest of normalized typed data including policy and precondition. Use RFC 3339 UTC timestamps, UUID action IDs, integer resource versions, stable schema versions, and exact decimal representation where relevant. Unknown or duplicate JSON fields must be rejected. Avoid logging credentials or arbitrary model context.

**Core tables:** `principals`, `targets`, `operations`, `policy_versions`, `actions` (tenant, unique idempotency key and request digest, state, version, timestamps), `action_events` (ordered per action), `approvals` (digest, expiry, approver, single-use status), `worker_leases`, `outbox`, `audit_checkpoints`; target holds `account` with version and `handrail_operation_ledger` with unique operation ID, payload digest and result. Every query is tenant-scoped, even for a single-tenant pilot, but that alone does not qualify as multi-tenancy. Make DB schema migrations reversible where feasible and backups mandatory before upgrade.

## 7. Infrastructure and deployment

```mermaid
flowchart TD
    subgraph Client[Customer environment]
      A[Agent workload] --> B[Handrail API and console]
      B --> C[Handrail state PostgreSQL]
      B --> D[Worker]
      D --> E[Reviewed target function]
      E --> F[Customer application database]
      D --> C
      C --> G[Encrypted backups]
      B --> H[Customer metrics and logs]
    end
    I[Operator browser] -->|TLS| B
    J[Security admin] -->|Scoped secrets and access| D
```

**Pilot:** single customer-operated host or VM, Compose services for API/console, worker and Handrail state DB; separate disposable target DB in the demo. For an actual pilot, connect only to customer-approved target via TLS, network ACLs and a dedicated target role. Private ingress or authenticated reverse proxy; no publicly exposed database or Docker socket. Use a dedicated least-privilege non-root container, pinned image digests, dependency scanning, secrets mounted as files, encrypted storage and host patching. A local Docker Compose deployment is not HA; customer operates infrastructure with agreed support and backup ownership. Start with a small VM, e.g. 4 vCPU / 8 GB RAM / 40 GB encrypted SSD as a sizing hypothesis; measure utilization and change it. $100–$500 per month is a rough infrastructure-and-operations budget to test, excluding engineering, security review, customer network, staff support and external services; obtain real quotes before committing.

**Production candidate (post-pilot):** separate control plane and customer-local execution plane; control plane stores identity, configuration and minimal metadata, while execution and secrets remain in customer boundary. Decide tenancy, regional residency, management connectivity and data retention before implementation. Deploy redundant API and workers in private subnets, managed highly available PostgreSQL with backups/PITR, KMS-managed encryption, managed secrets, central audit, monitoring and tested disaster recovery. The connector pulls signed/versioned policy and authenticates via short-lived credentials; policy expiry and connectivity loss fail closed for new writes. If no outbound network is permitted, use an offline package and locally administered policy; this is a separate delivery track, not a supported pilot capability. No shared HA control plane is assumed for day 21.

**Operations:** service health and readiness; dashboards for proposals, deny/approval rates, time in each state, queue age, lease expiry, target latency, reconciliation backlog and evidence export errors. Alerts for unresolved outcomes, audit failures, unavailable target, stale backups and repeated denials. Assign incident commander, pager, escalation and customer communication; sever agent write access and stop worker when in doubt. Recovery objectives and production SLOs require measurement and contract negotiation; example starting exercises: restore a backup to an isolated target in 4 hours and tolerate no more than 24 hours of loss in local pilot data, then improve based on results. These are exercise targets, not guaranteed RTO/RPO.

## 8. Pilot and partner demonstration

### Partner qualification and agreement

Select a partner with a named operational owner, one real proposed workflow, one bounded low-risk action, enough test data, authority to provision a narrow role, a security contact and an agreed reviewer. Document scope, environment, information classification, minimum data, permitted changes, owner of decisions, access and retention, deletion, incident response, support hours, stop procedure, liability, pricing and exit criteria. No live access before authorization. Do not ingest production data into a demo or use customer logos without permission.

### Pilot stages and measurable acceptance

| Stage | Duration | Gate and evidence |
| --- | --- | --- |
| Discovery and integration | Days 1–5 of partner pilot | Agree workflow, business invariants, baseline, asset inventory, operator and written permissions. Target role cannot bypass function. |
| Shadow | Days 6–15 | Collect at least 100 representative proposals or all available if fewer, with sample composition stated. Review mismatches and false positives with partner. No claim of prevented loss. |
| Controlled live | Days 16–25 | After partner approval, enable one operation with approval, limited target set and kill switch. Every write has evidence; zero unapproved writes or silent unknowns. Stop immediately on safety failure. |
| Review | Days 26–30 | Show actual proposals, decisions, verified readbacks, unresolved outcomes, support burden and ROI assumptions. Decide extend, convert, redesign or stop. |

Targets, not guaranteed results: 90%+ of eligible sample proposals receive a decision in under one minute excluding approval; 100% of writes independently checked or reconciled; no false verified outcomes in defined fault tests; partner agrees the workflow is useful. Collect time saved from a measured baseline, not an invented dollar value. Track false-deny and false-allow against agreed adjudication, including all borderline decisions; a small sample cannot establish a statistical safety guarantee.

### Ten-minute live demo script

**Setup:** clean disposable Docker environment, inspect seeded row and audit viewer. A real demo agent submits actual HTTP requests; show the agent source and actual database rows. AI model optional; label scripted requests and do not present them as autonomous intelligence. Screen shows timestamps, state and raw SQL read-only verification.

1. Show agent has no target database write credentials; a direct attempt fails. Display the reviewed function grants and explicitly state any admin bypass.
2. Submit an out-of-scope operation. Policy denies it; database remains unchanged; receipt explains why.
3. Submit a permitted change in shadow mode. Show a simulated diff and verify unchanged DB.
4. Submit same change in live mode. It pauses; show before/after, exact principal and approval expiry. A different authenticated user approves.
5. Execute once, show new DB value and operation ledger; independently read back target state and display verified receipt.
6. Replay the same idempotency key and show the same action, no second target mutation. Then change a record after approval and demonstrate conflict and no write; optionally demonstrate a new approval.
7. Simulate worker disconnect after target commit. Show reconciliation from target ledger; if readback is unavailable, show reconciliation required, not success. Activate stop before dispatch and show blocked execution.
8. Export and check the evidence bundle. Describe chain limits and demonstrate a separately approved compensating action only if the prior state has not changed. End with an honest list of unsupported integrations.

**Evidence to capture:** screen recording, versioned source/commit, environment manifest and container image digests, test command output, unedited action IDs, target ledger and SQL readbacks; redact secrets. A recording is not a substitute for running the demonstration. No partner or real production results should be fabricated.

## 9. Test and verification strategy

| Test suite | Required cases and oracle |
| --- | --- |
| Contract | Typed validation, malformed JSON, unknown fields, auth/tenant boundaries, idempotency mismatch, stable error responses. |
| Policy | allow/deny/approval; missing facts; field and transition bounds; policy change; expired config; fail-closed on exception. |
| Approval | unauthorized/revoked reviewer, requester conflict, expiration, replay, altered payload, stale version, duplicate approval, cancellation. |
| Database | least-privilege bypass attempt; target atomic mutation plus ledger, version conflicts, constraints, transaction rollback, concurrent same-ID calls. |
| Reliability | process kill at every state boundary, lease expiry, duplicate outbox event, timeout after target commit, unavailable ledger, restart and explicit unresolved state. |
| Evidence | deterministic event sequence, tamper and removal detection against independently saved anchor, missing segments, clock skew, sensitive-field redaction, export restore. |
| Security | auth failures, cross-tenant and IDOR attempts, credential leaks, dependency/container scans, TLS configuration, session and CSRF checks, privilege escalation. |
| End-to-end | demo with real Postgres containers; shadow unchanged; deny unchanged; approved one write verified; replay; conflict; stop; compensation. |
| Performance | report environment, concurrency, percentiles, error rate and data size; load beyond steady state and drain backlog. |
| Operational | cold restore, rollback of release, expired secret, storage full, customer-side DB outage, incident stop and reconciliation runbook. |

CI runs lint/type checks, unit and integration tests on every change; a protected branch requires passing status and review. Pin dependencies and images; publish SBOM and signed provenance after release signing infrastructure is established. Security reviews and an independent penetration test precede broader production use; no claim of certification on test completion. Gate releases on zero known critical bypasses or false verified results; severe unresolved failures block live deployment.

## 10. 21-day implementation schedule

One founder plus coding agents; days are elapsed development days with customer interviews in parallel. Each day ends with a committed change, working test or documented decision. Critical path is target boundary → state machine → approval → real execution → verification → fault recovery → demo. Cut optional UI polish or notifications first if behind; never cut isolation or verification.

| Day | Build and specific exit evidence |
| --- | --- |
| 1 | Interview brief and 3 outreach conversations; create repo, threat model, typed operation and acceptance tests; choose stack and freeze demo scope. |
| 2 | Compose boot, migration framework, state DB and disposable target DB; reproducible seeded data and reset. |
| 3 | Agent and human authentication; scoped roles, target permission grants; automated proof agent cannot bypass target function. |
| 4 | Proposal schema, HTTP endpoints, tenant context and idempotency; contract tests including payload conflict. |
| 5 | Operation adapter preview, target snapshot and bounded diff; shadow flow and no-mutation tests. |
| 6 | Deterministic versioned policy evaluator; deny by default and exception tests. |
| 7 | State transition model and atomic event persistence; first end-to-end shadow walkthrough; week-one review. |
| 8 | Console action list and details; current/proposed values, decision reason, redaction. |
| 9 | Human approver authentication and authorization; approval digest, TTL, one-use and rejection. |
| 10 | Verify stale version and changed policy invalidate approval; role revocation and concurrency tests. |
| 11 | Implement target function and transactional operation ledger; version and invariant checks. |
| 12 | Worker claim/lease/fencing, target dispatch and durable outbox; retry/idempotency tests. |
| 13 | Readback and explicit outcome model; show successful actual write plus evidence. |
| 14 | Fault injection after target commit, reconciliation, restart and unknown outcome; week-two review. |
| 15 | Environment-scoped kill switch, cancel and expiry, in-flight semantics; stop exercise. |
| 16 | Tamper-evident events, external checkpoint export and offline checker; document limitations and tamper tests. |
| 17 | Scoped compensating proposal with concurrent change guard; backup/restore rehearsal. |
| 18 | Security review, threat/permission tests, dependency scans, secret handling and audit redaction. |
| 19 | SDK, integration guide, demo agent, onboarding and operator runbooks; pilot agreement draft. |
| 20 | Run full suite and load/fault exercises, fix blockers; capture clean evidence and rehearse 10-minute demo. |
| 21 | Live partner rehearsal and handoff; publish measured test results, known limitations, release gate decision and next backlog. |

**Checkpoints:** Day 7 demo is read-only; day 14 real write is in synthetic isolated environment; day 21 design-partner demo. If a security gate fails, remain in shadow and extend schedule. No partner pilot inferred from a rehearsal.

## 11. Production readiness and roadmap

**Pilot readiness:** successful end-to-end tests and fault tests, credential bypass closure for in-scope agent, independent customer approval of function and policy, named operator, signed pilot terms, successful restore, runbooks, kill switch and known limitations. Written customer decision to enable live.

**Production launch gates:** threat model and architecture review; independent security assessment and remediation; tested identity lifecycle/SSO; documented tenancy isolation and privacy terms; production secrets and key rotation; tested HA, disaster recovery and capacity; supported connector contracts with customer-side idempotency/reconciliation; on-call and incident SLAs; reproducible signed releases; deployment and upgrade rollback; data deletion and retention; legal review of claims. Validate accessibility and tenant isolation as relevant. Regulatory evidence exports support audits but do not imply SOC 2 certification, SOX compliance or EU AI Act compliance. Commission guidance and applicability change; obtain legal advice for each customer context: [European Commission](https://digital-strategy.ec.europa.eu/en/policies/regulatory-framework-ai).

**Phase 2:** second connector only after a paid partner validates demand; start with an application API that has idempotency and safe readback. Add SSO, notification integration and deployment automation. **Phase 3:** multi-tenant hosted offering, local data-plane option, controlled policy distribution, SIEM export and enterprise identity, only after isolation and operational gates. **Phase 4:** evidence bundle mappings and optional retention mechanisms, independent verifier, compliance work and commercial scale. MCP integration is a transport adapter, not a replacement for target-side authority or execution verification.

## 12. Pricing, metering and finance hypotheses

Proposed tiers, subject to discovery and gross-margin measurement:

| Tier | List hypothesis | Protected systems | Included monthly governed write-actions | Intended capabilities |
| --- | --- | --- | --- | --- |
| Shadow | $0 | 1 non-production target | 0 live | Shadow only, fair-use resource limits and 14-day retention. |
| Growth | $1,500/month | up to 3 | 25,000 | Core policies, human console approvals, 90-day retention when built. |
| Scale | $4,000/month | up to 10 | 150,000 | SSO and extended retention when built; deployment cost priced separately. |
| Enterprise | $10,000+/month | negotiated | 500,000+ negotiated | Customer VPC/on-prem, retention and verifier only under explicit contract and available capabilities. |

**Contract definitions before billing:** a protected system is one registered production integration endpoint/environment within agreed scope; clusters, replicas, logical databases and environments require explicit commercial rules. Bill one uniquely identified eligible live action that reaches an authorized execution dispatch, independent of API retries; include approved and automatically authorized actions, including execution failures where dispatch occurred, subject to customer validation. Do not count shadow, rejected, denied, expired, cancelled before dispatch, or duplicate submissions; customer-visible ledger and disputes process required. A single proposal affecting multiple objects is prohibited in the pilot; future batch counting must be contracted. Direct downstream operations outside Handrail cannot be metered. Shadow/read usage is zero-priced but rate/volume capped under an explicit fair-use policy and capacity envelope; otherwise unlimited claims conflict with predictable COGS.

Customer-configured volume alerts, caps and kill switch should be separate: exceeding a billing budget must never silently bypass policy or allow writes. Choose contractually whether hard capacity cap pauses new eligible writes, with explicit operational alert and safe queue handling; never disable guardrails to continue service. Growth overage $0.05 and Scale $0.03 are test hypotheses; quarterly true-ups require written grace buffer, measurement, notice and a mutually signed amendment. Example: Growth at 30,000 eligible actions incurs 5,000 × $0.05 = $250 if overage is actually contracted; at 50,000, $1,250, versus $2,500 incremental to Scale before other differences. Price a predictable committed block and show a forecast before upgrades. Never assert $1,500 falls below a customer's procurement threshold.

**Financial checks:** 14 Growth × $18k + 9 Scale × $48k + 3 Enterprise × $120k = $1.044m annualized list-price recurring revenue and $40,154 average annual recurring revenue per account, before discounts, churn, taxes and deployment fees. Seven $500/month six-month pilot contracts produce $3,500 MRR while active and $21,000 contracted revenue over six months; $42,000 is an annualized run rate, not guaranteed annual contract revenue. A 10% annual-prepay discount lowers realized annual revenue unless quoted ACVs already reflect it. A six-month $500 pilot and 50% Growth year-one discount need explicit sequencing: if the discount applies to a full 12-month Growth term after the pilot, that term is $750/month, not $500; specify start and end dates and whether discounts stack.

COGS estimates of $200/$480/$950 imply gross margins 86.7%/88%/90.5% at list prices only, and are unverified. Include hosting, data transfer, storage retention, backups, monitoring, third-party fees and fully loaded implementation and support costs under consistent accounting; discounts and deployment location alter margins. $12,000 CAC / $2,945 monthly gross profit ≈ 4.1 months and $2,945 × 36 = $106,020 are arithmetic scenarios, not evidence of actual CAC payback or LTV; a 36-month horizon is an assumption, not a churn estimate. NDR 125–140%, 6–8 conversions and 3 publishable case studies are targets without validation, and publication requires consent. Track cohort retention, actual gross margin, implementation hours and sales costs before forecast claims.

### Commercial validation

Interview 10 qualified buyers and log their current controls, last actual incident, integration route, purchase authority, acceptable deployment, security requirements, volume distribution and willingness to pay; ask for evidence and a paid pilot, not merely opinions. Compare at least two price/packaging offers in comparable cohorts, record objections and proposals. Review proposed write-volume distribution and cost-to-serve before fixing included blocks. Advance only if at least one partner agrees a real workflow and conversion process; adjust pricing if procurement or volumes disconfirm assumptions.

## 13. Risks, decisions and ownership

| Risk | Mitigation / owner |
| --- | --- |
| Agent bypasses control via existing credentials | Customer security inventories identities, removes grants, validates target function-only permission and reviews alternative paths. |
| Database change violates application invariants | Application owner approves reviewed function/API and checks triggers, side effects and downstream consumers; restrict demo otherwise. |
| Lost acknowledgment results in duplicate effect | Transactional target ledger, action ID and reconciliation; no retry on unresolved non-idempotent integrations. Engineering owner. |
| False audit claims | Independent checkpoint and scoped verification; clearly mark missing anchors and unknown effects. Security owner. |
| Human rubber-stamps | Show exact diff, contextual reason, reviewer identity, expiry and separation; measure review burden. Customer operations owner. |
| Pilot timeline exceeds capacity | Cut connectors and UI features; hold safety gates. Founder owns schedule and publishes evidence. |
| Competitive overlap | Interview buyers and compare actual operational outcomes to their existing platform; no unproven claims. Founder owns discovery. |
| Sensitive data in receipts | Minimize/redact, define retention and access, test deletion and avoid production data until terms are in place. Security owner. |

**Next decisions:** confirm repository ownership and name, who acts as customer operations approver, the precise reviewed operation, pilot data handling, and whether customer hardware/network meets requirements. Defaults in this document are choices for planning, not claims of permissions or existing infrastructure. First tangible engineering artifact is a repository with a typed contract, test fixture, target permission proof, and a day-one threat model.

## 14. Selected references

- [Microsoft Agent Controls](https://commandline.microsoft.com/introducing-agent-controls-an-enterprise-control-plane-for-agent-behavior/) — existing runtime governance and approvals.
- [Permit MCP Gateway architecture](https://docs.permit.io/permit-mcp-gateway/architecture/) — existing authorization and consent architecture.
- [OPA for agent tool calling](https://www.openpolicyagent.org/docs/agent-tool-calling) — separation of policy decision and enforcement.
- [PostgreSQL transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html) — concurrency and isolation behavior.
- [European Commission AI Act overview](https://digital-strategy.ec.europa.eu/en/policies/regulatory-framework-ai) — regulatory context; applicability is case-specific.
