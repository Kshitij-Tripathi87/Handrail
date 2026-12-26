# SOURCE PART 006

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `docs/architecture/agents-02.mmd`

- Blob SHA: `6a55c6206095acaf51e9e02b8afc52533c36470244d672c9036cc59a2bfcded6`
- Characters: 796

```mermaid
sequenceDiagram
    participant A as Customer agent
    participant P as API and policy
    participant H as Human reviewer
    participant W as Worker
    participant T as Target operation
    A->>P: Typed proposal and idempotency key
    P->>T: Scoped preview read
    T-->>P: Observed state and version
    P-->>A: Awaiting approval and action ID
    H->>P: Authenticated decision for exact proposal
    P->>P: Atomic approval and READY event
    W->>P: Claim; revalidate policy, authority, stop
    W->>T: Reviewed function, action ID, version
    T-->>W: Target ledger result
    W->>T: Independent readback
    T-->>W: Observed postcondition and version
    W->>P: Persist evidence and outcome
    A->>P: Get action status
    P-->>A: Verified or explicit other outcome
```


## FILE: `docs/architecture/architecture.dot`

- Blob SHA: `16188be0e0b8a9e1d00bb1645030ebd74951b3b72fafab9f3e3ba26c0b26b09e`
- Characters: 619

```dot
digraph G { graph [rankdir=TB,bgcolor="white",nodesep=.3,ranksep=.35]; node [shape=box,style="rounded,filled",fillcolor="#eef2f6",color="#51677e",fontname="Arial",fontsize=11]; edge [color="#536579",fontname="Arial",fontsize=9]; Agent -> API [label="typed proposal"]; API -> Store; API -> Policy; Policy -> Store [label="deny"]; Policy -> Approvals [label="review"]; Policy -> Worker [label="allow"]; Approvals -> Worker [label="approved"]; Worker -> Adapter; Adapter -> Target; Target -> Adapter [label="readback"]; Adapter -> Store [label="outcome"]; Store -> Evidence; Admin -> API; Admin -> Worker [label="stop"]; }
```


## FILE: `docs/architecture/context-01.mmd`

- Blob SHA: `bfdc4a4827158302c8665eefa94f97e6da689ae5ab36556efa06aaad49ecb1f1`
- Characters: 433

```mermaid
flowchart TD
    A[Customer agent and SDK] --> B[Authenticated API]
    B --> C[Preview and deterministic policy]
    C --> D[(Action state and audit events)]
    E[Human approval console] --> B
    D --> F[Durable execution worker]
    F --> G[Reviewed PostgreSQL operation]
    G --> H[(Target business state and ledger)]
    H --> I[Readback and reconciliation]
    I --> D
    D --> J[Receipt and evaluation evidence]
```


## FILE: `docs/architecture/deployment.dot`

- Blob SHA: `d9c7d3692b159da6094445bf3578c35d7c0962484b589a3c796ba409143b6d4d`
- Characters: 517

```dot
digraph G { graph [rankdir=TB,bgcolor="white",nodesep=.3,ranksep=.35]; node [shape=box,style="rounded,filled",fillcolor="#eef2f6",color="#51677e",fontname="Arial",fontsize=11]; edge [color="#536579",fontname="Arial",fontsize=9]; subgraph cluster_customer { label="Customer environment"; color="#92a4b5"; Agent -> API; API -> StateDB; API -> Worker; Worker -> Function; Function -> TargetDB; Worker -> StateDB; StateDB -> Backup; API -> Logs; } Browser -> API [label="TLS"]; Admin -> Worker [label="scoped secrets"]; }
```


## FILE: `docs/architecture/experience.dot`

- Blob SHA: `c28c7ae2d9a84415821547ceec5b049ffca80d829330365bfb04035f5a6e9b47`
- Characters: 477

```dot
digraph G { graph [rankdir=TB,bgcolor="white",nodesep=.35,ranksep=.35]; node [shape=box,style="rounded,filled",fillcolor="#eef2f6",color="#51677e",fontname="Arial",fontsize=11]; edge [color="#536579",fontname="Arial",fontsize=9]; Setup -> Shadow; Shadow -> Report; Report -> Decision; Decision -> Live [label="separate authorization"]; Decision -> Stop [label="decline or defer"]; Live -> Approval; Approval -> Execution; Execution -> Verified; Execution -> Reconciliation; }
```


## FILE: `docs/architecture/handrail_application_design-01.mmd`

- Blob SHA: `0630ef6e0c4eec183a71bf51ea418e4bba4568f64c77832e07fb418a3f637206`
- Characters: 299

```mermaid
flowchart TD
    A[Set up target and agent] --> B[Run shadow proposals]
    B --> C[Review 30-day report]
    C --> D{Authorize separate live phase}
    D -->|No| E[Stop or extend shadow]
    D -->|Yes| F[Review and execute action]
    F --> G[Verified]
    F --> H[Reconciliation required]
```


## FILE: `docs/architecture/handrail_master_plan-01.mmd`

- Blob SHA: `6cae394280e57b0c485bd60c8b8e9ca32bc7d5f8da86c05d139abb9a7ed93113`
- Characters: 566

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


## FILE: `docs/architecture/handrail_master_plan-02.mmd`

- Blob SHA: `dcc606f999641f3ec3e30aadce1a32ff3bd049590de241355659b942774ef5ac`
- Characters: 458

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


## FILE: `docs/architecture/handrail_prd-01.mmd`

- Blob SHA: `6cae394280e57b0c485bd60c8b8e9ca32bc7d5f8da86c05d139abb9a7ed93113`
- Characters: 566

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


## FILE: `docs/architecture/handrail_prd-02.mmd`

- Blob SHA: `dcc606f999641f3ec3e30aadce1a32ff3bd049590de241355659b942774ef5ac`
- Characters: 458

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


## FILE: `docs/architecture/README.md`

- Blob SHA: `0520a6061ae433c787609a1a3a147df796f42b95c30200dc7fd807c3aab5e6b9`
- Characters: 588

```markdown
# Architecture assets

`architecture.dot`/`.png`: reference architecture and enforcement path.
`deployment.dot`/`.png`: customer-hosted infrastructure and trust boundary.
`experience.dot`/`.png`: partner onboarding and authorization journey.

The `.mmd` files are standalone Mermaid code blocks copied directly from the supplied Markdown sources. Their names indicate the source document and diagram order, including the agent communication sequence. Some baseline diagrams are repeated verbatim in the PRD. The graphs are design diagrams, not evidence of deployed infrastructure.
```


## FILE: `docs/DEMO_READINESS_PLAN.md`

- Blob SHA: `ceaada6737a61f9d191bd853312730b495f073f9f4740705dd4410672ae65553`
- Characters: 9903

```markdown
# Handrail — Four-Day Demo Readiness Plan

**Status:** active execution plan  
**Audience:** founder, implementation engineer, security reviewer, demo operator  
**Scope:** four-day demo sprint; not a general-availability release

## Demo objective

Demonstrate one real, deterministic, end-to-end Handrail workflow against an isolated synthetic database:

1. A customer agent uses a real model (or a clearly labelled scripted fallback) to propose a registered customer support-tier correction.
2. The Control Plane authenticates the agent and creates a proposal with an idempotency key.
3. The Edge Gateway verifies a signed policy bundle and edge-bound task assignment.
4. The reviewer sees the redacted before/after diff and explicitly approves the exact preview.
5. The Edge Gateway applies the reviewed mutation through the registered action, records a target-side receipt, and returns evidence.
6. Handrail reconciles the outcome, exposes the event history, and demonstrates conditional undo.
7. An adversarial scenario demonstrates a refused proposal or stale preview with no unintended write.

**Demo boundary:** one tenant, one environment, one Edge Gateway, one customer-owned synthetic target, one registered action, and a human reviewer for every production-mode write. Prefer staging mode for the public demo. No customer production database or real personal data.

## Four-day work plan

### Day 1 — Repository, CI, and critical safety closure

- Use a fresh SHA-256 clone of the PR branch. Do not push from the legacy SHA-1 worktree.
- Make every CI job fetch the immutable event commit SHA, verify it, and use `pnpm install --frozen-lockfile`.
- Require build, typecheck, lint, all workspace tests, and the full DB matrix to run; no silent skips.
- Close and retain regression tests for:
  - Preimage persistence before target commit and response-loss recovery.
  - Edge ID and requester-agent binding on signed assignments.
  - Revoked-agent denial at the edge.
  - Policy-bundle anti-rollback across edge restarts.
  - Complete approval binding (tenant, environment, action, version, proposal and preview digests).
  - Unredacted source-snapshot hashing while only redacted diffs leave the edge.
  - OAuth issuer/audience/time claims and per-principal MCP client resolution.
  - Recursive AI output inspection and bounded tool payloads.
  - Production human approval being unconditional during the pilot.
- Reconcile package tree, workspace globs, Docker contexts, Helm references, CI paths and documentation. Delete only proven-unused files.

**Exit:** exact source commit builds and lints; focused security regressions pass; no unexplained checkout failures.

### Day 2 — Real database and deployment qualification

- Run the adapter contract suite against actual PostgreSQL 16 and MySQL 8.4 service instances.
- Use disposable databases with recorded server versions. Require zero skipped assertions.
- Verify SQLite remains green.
- Qualify:
  - Selector index/locking safety.
  - Changed row and newly matching phantom detection.
  - Stale preview rejection, including redacted-field changes.
  - Same-key retry and different-payload idempotency conflict.
  - Commit/response-loss reconciliation and duplicate-effect prevention.
  - Conditional undo and blocked undo after a later edit.
- Bring up the exact `local-dev` and `pilot-hybrid` Compose profiles; verify health, logs, network boundaries, startup secrets and shutdown/restore.
- Keep MySQL and PostgreSQL qualification separate; a green SQLite run does not certify another engine.

**Exit:** required DB jobs and Compose smoke checks pass on the same commit. If MySQL remains blocked, the demo must explicitly use qualified PostgreSQL only.

### Day 3 — Live AI and reviewer journey

- Connect one real provider using a key supplied through the local secret store / CI secret; never commit it.
- Run the reference agent against the real MCP or REST endpoint, not a mocked adapter.
- Keep model tools limited to listing allowed actions and proposing changes. Authorization, approval, apply and verification remain server-side.
- Test model outputs containing:
  - Unknown action names and extra fields.
  - Nested `autoApprove`, SQL and privilege-escalation keys.
  - Ambiguous and broad selectors.
  - Prompt injection in synthetic customer records.
  - Invalid types, oversized responses and timeouts.
  - Rejected and pending approvals; retries reuse the original proposal ID/key.
- Exercise reviewer UI flows: inspect diff, approve, reject, view status, reconcile, request undo, revoke agent and trigger kill switch.
- Capture sanitized traces, model/provider/version, token cost, latency, proposal IDs and actual DB before/after snapshots.

**Exit:** at least one live model family completes a true proposal flow; negative scenarios fail closed. If no live API key is available, label all model behavior as simulated and do not claim live-model validation.

### Day 4 — Demo rehearsal and evidence freeze

- Reset the synthetic database to a known fixture and verify checksums/version.
- Perform a full rehearsal from agent prompt through approval, target mutation, target receipt, audit view and undo.
- Rehearse two negative paths: prompt injection or out-of-policy proposal, and stale preview or commit-response-loss reconciliation.
- Verify kill switch, agent revocation, edge disconnect and restart behavior.
- Freeze the exact Git commit, environment manifest, model/provider version, DB version, test report and demo script.
- Prepare a five-minute operator runbook and a fallback scripted demo; clearly identify any fallback as scripted.
- Record unresolved issues and prohibit last-minute feature additions unless they fix a release-blocking defect.

**Exit:** reproducible rehearsal, evidence bundle retained, no unauthorized writes, duplicate committed effects or unsafe stale overwrites.

## Mandatory release gates

| Gate | Required evidence | No-go condition |
|---|---|---|
| Source | Clean clone, exact SHA, frozen lockfile, traceability | Uncommitted or untracked runtime dependency |
| Build | All workspace projects build/typecheck/lint | Any failing project |
| Tests | Full workspace tests; DB matrix; adapter and security suites | Skipped or mocked test presented as live qualification |
| Authorization | Agent cannot approve, bypass policy, access DB credentials or other tenant | Any privilege confusion or direct DB route |
| Preview/apply | Exact edge/action/policy/preview binding; stale data refuses | Any write on digest/version/target drift |
| Recovery | Target receipt, preimage, reconciliation and conditional undo | Commit may occur with no recovery evidence |
| AI | Real provider evidence or explicit simulated label | Model output can directly authorize or execute |
| Operations | Kill switch, revocation, logs, reset and fallback runbook | Operator cannot stop or explain a run |

## Demo-safe feature boundary

### In scope
- One tenant and environment.
- One Edge Gateway and one qualified database engine.
- One or two registered actions at most; prefer `customer.set_support_tier`.
- MCP stdio or explicitly principal-mapped HTTP MCP; REST SDK fallback.
- Local/synthetic reviewer accounts in a non-production environment.
- One live model provider plus deterministic fixtures.
- Actual receipt, audit, stale and undo paths.

### Explicitly out of scope for this four-day demo
- General-availability multi-tenant SaaS.
- SAML/OIDC SSO and cryptographic IdP step-up MFA.
- Production use of local password sessions or boolean `mfa_verified` flags.
- Multi-edge dynamic enrollment and production mTLS unless separately qualified.
- KMS/Vault automation and external WORM audit anchoring.
- Webhook delivery, Slack/Teams approval integrations and distributed scheduler.
- Oracle, SQL Server and document-database qualification.
- Cross-system universal rollback.
- Customer production writes without a separate signed customer authorization and security approval.

## Codebase hygiene rules

- Keep `pnpm-workspace.yaml` as the single source of truth for workspace package membership.
- Keep only one canonical contract/state machine and one active runtime path per service.
- Keep `docs/adr`, runbooks, schema migrations, test fixtures and source provenance manifests; these are not disposable clutter.
- Do not delete files based only on age, name or low import count. Check scripts, dynamic imports, Docker contexts, Helm templates, migrations and documentation references first.
- Do not add formatters or broad mechanical rewrites during the demo sprint. Use existing ESLint rules; add formatter checks only after the current suite is green.
- No secrets, local database files, build output, provider responses containing personal data, or scratch worktrees in Git.
- Every code change must include a focused regression test, a requirements/evidence reference, and the exact test command/results.

## After the demo

1. Finish OIDC/SAML and cryptographic MFA; remove local password sessions from production entirely.
2. Replace static edge token maps with per-edge enrollment, scoped token rotation and mutual TLS.
3. Add tenant isolation guarantees in Postgres (RLS, transaction-local tenant context, pool isolation tests).
4. Move signing and preimage keys to KMS/Vault envelope encryption with overlapping rotation.
5. Add durable webhook delivery with HMAC, idempotency, exponential backoff, SSRF-safe egress and dead-letter operations.
6. Run a durable scheduler for expiry/lease sweeps and reconciliation, with multi-instance safety.
7. Add external audit checkpoint anchoring and independently tested restore/reconciliation.
8. Qualify additional database connectors separately and begin one customer design-partner pilot.

**Commercial and production claims must be based on customer evidence and retained test/deployment evidence, not on code presence alone.**
```


## FILE: `docs/dev/engines.md`

- Blob SHA: `8d791bbb7b706d4ca5cbb011edec22019c0a9dcbad1793b27815d288b3d23704`
- Characters: 1339

````markdown
# Local Database Engine Provisioning & Three-Tier Evidence Policy

All credentials in `.env.test.example` and `scripts/dev/wsl-engines.sh` are **throwaway local test defaults only**.

## Three-Tier Evidence Rules

| Tier | Engine | Scope & Honesty Boundary |
|---|---|---|
| Tier 1 | SQLite (`node:sqlite` 3.54.0) | Verifies state machine, canonical digests, stale/phantom logic, conditional undo, and local receipts natively on Windows. **Never** cited for row-level `FOR UPDATE` or deadlock semantics. |
| Tier 2 | WSL2 Ubuntu PostgreSQL 16 + MySQL | Real row-locking, `lock_timeout`, `changedRows`, and adapter contract verification locally. Always stamped with runtime-detected versions from `scripts/dev/check-engines.ts`. |
| Tier 3 | CI Services (`postgres:16-alpine`, `mysql:8.4`) | Handbook-pinned container versions run on every PR. |

## Setup in WSL2 Ubuntu

```bash
bash scripts/dev/wsl-engines.sh
```

Then probe connectivity from Windows (or inside WSL if Windows localhost forwarding is unavailable on your build):

```powershell
$env:HANDRAIL_TEST_ENGINES="sqlite,postgres,mysql"
npx tsx scripts/dev/check-engines.ts
```

If WSL2 localhost forwarding is blocked, run the adapter contract suite directly inside WSL (`/mnt/c/Users/.../Handrail`), recording the cross-VM I/O latency difference honestly in `docs/STATUS.md/`.
````


## FILE: `docs/Handrail_Application_Design.md`

- Blob SHA: `e692e726316bafa26d1a6cb3bfc594fcd7e7d83e30d16004c94c2dacaccd94e6`
- Characters: 11839

````markdown
# Handrail Application and Experience Design

**Design specification | 21 December 2026 | Proposed design; no screens implemented**

## 1. Product surfaces
Handrail has three connected surfaces: the customer-hosted execution service that enforces policy, a browser-based operator console for administrators and reviewers, and an SDK/API for developers integrating agents. A Windows/macOS desktop operator client is a later optional surface, not the agent execution service. It uses the same API and privileges as the browser. Headless deployment remains possible; no desktop app is needed to enforce controls. Future CLI and MCP transports are integrations, not alternate authority models.

The first-screen message should answer: which environment am I looking at, is execution stopped, what needs review, and what is unresolved? Use a restrained neutral interface, clear typography, visible status text and compact data density. Design references such as Claude Code illustrate a desktop application form factor, not a mandate to copy another product or create a chat interface. The application is an operational control room rather than a generic AI chat box.

## 2. Personas and tasks
| Persona | Primary job | Entry point | Authority |
| --- | --- | --- | --- |
| Platform admin | Install service, configure system and agent, enable shadow | Setup and environments | Configure and stop, subject to role |
| Developer | Integrate agent and understand rejected actions | Developer page and SDK | Submit and inspect permitted actions |
| Operations approver | Review exactly what will change | Approval inbox | Approve or reject only authorized scope |
| Incident operator | Stop dispatch and resolve ambiguity | Overview and reconciliation | Stop, investigate, propose recovery |
| Security auditor | Inspect identity, policy and evidence | Action record and export | Read-only within assigned scope |

## 3. Information architecture
Primary navigation: Overview; Approvals; Actions; Policies; Systems; Agents; Evaluations; Evidence; Settings. Top bar always shows organization, environment, LIVE/SHADOW label, connection status, current user and authorized stop control. Navigation items remain discoverable but show explicit permission messages when access is restricted. Environment names and mode are repeated in confirmation dialogs. A badge alone cannot carry a safety-critical state.

## 4. User journey: from installation to first review
1. Admin installs customer-hosted service and sets up authenticated access; an environment health page lists dependencies without exposing secrets.
2. Admin registers a target and a reviewed operation; a permissions checklist asks the customer to confirm agent write bypass has been removed. Connectivity does not prove that claim.
3. Admin registers an agent, scopes identity and copies an SDK example. Credentials are displayed once via a secure workflow, not put into screenshots or action logs.
4. Admin selects shadow mode. Developer submits a typed proposal. Console shows a hypothetical diff and policy decision, and explicitly shows no write was attempted.
5. Customer reviews the 30-day shadow report. A separately authorized live extension requires customer approval and the readiness checklist; the pilot need not transition to live.
6. In an approved live environment, an action requiring review appears in Approvals. Human examines the exact request, confirms the authenticated identity, and approves or rejects. Server revalidates before dispatch.
7. Action detail shows actual progress, target readback and verified, failed or reconciliation-required result. Operator exports permitted evidence and follows a recovery runbook if needed.

## 5. Journey map

```mermaid
flowchart TD
    A[Set up target and agent] --> B[Run shadow proposals]
    B --> C[Review 30-day report]
    C --> D{Authorize separate live phase}
    D -->|No| E[Stop or extend shadow]
    D -->|Yes| F[Review and execute action]
    F --> G[Verified]
    F --> H[Reconciliation required]
```

## 6. Screen specifications
### Overview
Header contains environment and stop state. The first row lists pending approvals, unresolved actions and connector health with textual labels and last observed time. Below are recent actions and a clear explanation of their state. Stop control opens a confirmation showing scope and the fact that already-dispatched actions may finish. An offline banner displays the last successful refresh; stale data must not look current. Empty view links to the setup checklist.

### Approval inbox
A dense filterable table shows requested time, operation, resource, agent, environment, policy result and expiry. Sort by expiry but never auto-approve. Filters for pending, expired and decided do not hide unresolved actions elsewhere. The detail panel contains current value, proposed value, source of snapshot, version, policy reason, requester, approved role, expiration and effect on the target. Approve, reject and cancel are clearly differentiated; disabled actions explain why. A second confirmation summarizes the exact action. Keyboard focus returns to the triggering row after completion.

### Action detail
The top status band uses both text and icon: received, shadow, awaiting approval, ready, dispatching, verified, failed, reconciliation required or cancelled. A readback card separates target acknowledgement from independently observed state and includes timestamps and version. Timeline records policy, reviewer, dispatch and recovery in chronological order. A diff panel presents text labels and before/after, with a redaction indicator. The receipt panel identifies checkpoint coverage, omissions and export permissions. An unresolved action displays a next-step runbook and never uses a green success indicator.

### Policy and simulation
List policy versions, status, author, publication time, digest and expiry. Editor is limited to validated typed fields for the pilot; reject unknown syntax with precise errors. Offer fixture simulation before publication with no side effects; show whether pending approvals become invalid. Publishing is an authenticated admin action, with reason and audit event. A read-only sample YAML is not proof that the evaluator exists.

### Systems and agents
Systems page lists owner, environment, operation allowlist, connection state, credential reference and last assessed permissions. Health check details differentiate connected from permission-verified. Agent page lists identity, scope, creation/revocation times and known direct-access exceptions. Secret material is shown only at issuance if technically necessary and is never retrievable as plaintext from the UI. Revocation warns that in-flight effects may still complete.

### Evaluation and evidence
Evaluation page lets an engineer run a versioned fixture suite, displays fixture version, target type, expected versus observed decision, confusion counts and test environment. Clearly label shadow, simulated and live execution. Evidence page provides authorized search, receipt previews and export; it explains chain anchoring, unanchored tail and integrity status without claiming immutability from a local hash chain.

### Settings and incident controls
Users and role mappings, environment mode, retention configuration, secret references, stop controls and operational contacts are grouped by task. All changes show actor, reason and effects. Resume requires privileged authority and an explicit reason. Display whether the worker has acknowledged the stopped state and which actions were already in flight.

## 7. Desktop experience
A future desktop app offers the same approvals, unresolved-action notifications, action details and stop control, with organization and environment always visible. It connects to the customer Handrail service over authenticated TLS. On Windows/macOS it should install with signed binaries and managed update settings; use OS credential storage for short-lived session material. The app never stores target DB credentials. Native notifications contain minimal non-sensitive information and open the authenticated review screen; clicking a notification is not approval. Lock-screen privacy settings, deep-link validation, session expiry, offline stale-state banners and device logout must be designed and tested. A local background service or OS control is not required. Package formats, platform signing accounts, enterprise deployment and update channel remain decisions.

## 8. Interaction states and UX contracts
| State | Required wording | Allowed action |
| --- | --- | --- |
| Shadow | Simulation; no write attempted | Inspect hypothetical diff |
| Awaiting approval | Waiting for authorized reviewer; expiry shown | Approve or reject only if authorized |
| Dispatching | Sent or in progress; effect not yet verified | View timeline; cancellation may no longer be possible |
| Verified | Target ledger and postcondition checked at timestamp | Export evidence, submit separate recovery if supported |
| Reconciliation required | Outcome cannot yet be determined | Investigate, stop and follow runbook |
| Stopped | New dispatch paused; in-flight operations may complete | Authorized resume after explicit confirmation |
| Disconnected | Last update timestamp and no implied current state | Retry or consult operational runbook |

Use textual labels and icons in addition to color, proper contrast, keyboard navigation, visible focus, semantic landmarks and screen-reader labels. Tables must remain usable at 200% zoom and narrow window sizes; long IDs must have accessible copy controls. Do not disable scrolling during a critical confirmation. Announce asynchronous status changes without disrupting a reviewer.

## 9. Design system and layouts
Use a neutral light-first UI with a dark text palette, one restrained accent for navigation, and distinct status colors supported by explicit labels. Typography uses a system sans-serif for interface text and a monospaced face for IDs, versions and code. Define spacing on a 4/8 px scale, clear focus rings and consistent 44 px touch targets where practical. Default desktop canvas uses left navigation, top environment bar and responsive main content; smaller screens collapse navigation and use stacked panels. The app is primarily desktop-oriented, but read-only review should remain functional on mobile browsers. Avoid unsupported density requirements: validate with at least five real operators when available.

## 10. Security-sensitive interaction details
Approval review loads authoritative details from the server, displays resource version and digest identifier, and submits only the decision and action reference; the server recomputes and checks binding. A changed version displays an explicit conflict and removes the approval affordance. Session expiry closes privileged actions and requires reauthentication. Keyboard shortcuts cannot approve or stop without accessible confirmation. External links are validated, export permission is rechecked, and no sensitive data enters notification text by default. Avoid storing sensitive full diffs in browser local storage.

## 11. Design validation and delivery
P0: responsive browser wireframes, documented component states, accessible review flow, production-like API integration and demo. P1: desktop prototype and signing/update evaluation. Before release, perform five representative task tests if feasible: identify environment, distinguish shadow from live, reject a proposal, handle a stale approval, and locate reconciliation instructions. Record task completion and error rates; do not invent results. The product is ready for a visual design phase after brand and operating-system deployment constraints are decided.
````


## FILE: `docs/handrail_master_plan.md`

- Blob SHA: `f7e0e5f6bba099ec9df88c760fafde4193277fd38909168e57b4a69b8079d30a`
- Characters: 38926

````markdown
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
````


## FILE: `docs/Handrail_PRD.md`

- Blob SHA: `c028a672b61469e75b09afea1aa3083d67ae912e933af21eb7393701801f06d6`
- Characters: 79200

````markdown
# Handrail Product Requirements Document

**Working draft 1.1 | 21 December 2026 | Product and technical proposal; no implementation or customer validation is implied.**

**How to read:** The original master plan below sets the baseline. The detailed requirements catalogue follows it. Where the baseline describes a 10-minute demo or shadow plus live in a single pilot, the updated decisions in this PRD take precedence: a seven-minute demo and a 30-day shadow-only pilot, with live execution in a separate, explicitly authorized extension. Pricing is a test hypothesis. The 21-day target covers a synthetic live-write demonstration, not production launch.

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


## Updated partner program and seven-minute demo

**Thirty-day shadow-only pilot:** days 1–5 discovery, access review, agreement and synthetic integration; days 6–10 baseline and read-only target mapping; days 11–24 collect and review proposals with no target mutations; days 25–30 adjudicate decisions, present a report and make a paid-pilot decision. Agree realistic sample size; 100 proposals is a target, never a claim. The agent's pre-existing direct write path must be disabled or explicitly reported as outside coverage. The shadow report identifies observed proposals and hypothetical decisions, not guaranteed prevented harm. A live phase requires a separate risk assessment, signed authority and documented launch gate.

**Seven-minute demo, synthetic environment:** 0:00–0:45 introduce agent, scoped role and product boundary; 0:45–1:30 direct-write denial and a policy-denied proposal; 1:30–2:15 shadow diff with unchanged record; 2:15–3:30 show human approval bound to exact resource version; 3:30–4:20 execute a real synthetic change and independently read target state; 4:20–5:15 repeat request and demonstrate no duplicate target mutation; 5:15–6:00 demonstrate a stale approval or uncertain-result fault; 6:00–7:00 inspect evidence, stop control and limitations. Scripted proposals must be labeled; a live model is optional. Capture action IDs, test command, DB readback, target ledger and recording, without representing this as a customer or production result.

## Requirements catalogue

The following requirements are build specifications and acceptance targets; none are claims of current capability. P0 denotes the 21-day controlled synthetic pilot; P1 denotes later delivery. Each module lists expected behavior, boundaries and a practical verification oracle. Exact customer thresholds are pending discovery.

<!-- PAGEBREAK -->
### HR-01: Tenant and deployment identity

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Use a single organization per pilot deployment, attach its immutable identifier to every action and reject mismatched target and principal references.

**Boundary and design.** An authenticated agent identity is derived from credentials, never from the caller-supplied JSON body. Tenant-scoped foreign keys prevent some accidental cross-organization references but do not replace isolation.

**Acceptance and verification.** Try a second tenant and cross-scope IDs; all reads and writes must be denied, including receipt retrieval.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-02: Machine credential lifecycle

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Issue an individually revocable, scoped machine identity per agent and environment; authorize its operation and target on each request.

**Boundary and design.** Store only hashes or references for credentials and expose clear rotation and revocation procedures. Demo tokens are not production identity architecture.

**Acceptance and verification.** Revoke a token between submission and dispatch; the action must not execute and the denial must be recorded.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-03: Human access and sessions

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Provide distinct human operator and approver identities and require an authenticated session for all privileged console actions.

**Boundary and design.** Only active members with explicit role bindings can approve; protect session cookies and state-changing requests against CSRF. No shared demo password in a partner pilot.

**Acceptance and verification.** Attempt approval as an agent, inactive user, wrong role and requester; each is denied and audited.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-04: Role and authority model

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Define admin, operations approver, viewer, developer and agent roles with separate grants for policy editing, approval, execution and evidence access.

**Boundary and design.** Make requester/approver separation mandatory for the pilot live flow. Role membership changes invalidate pending approval authority before dispatch.

**Acceptance and verification.** Remove the reviewer role after approval and confirm dispatch is stopped and a clear reason appears.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-05: Target registration

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Register a named target, environment, owner, connector type, operation list and credential reference.

**Boundary and design.** A connection test proves reachability only; a separate permission review verifies scope. Mark unknown or failed checks clearly; disable live mode by default.

**Acceptance and verification.** Register a target with broad write grants; the preflight must flag it and the live-enablement gate must remain closed.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-06: Typed operation contract

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Accept one operation account.set_support_tier with a single resource ID and typed support_tier argument.

**Boundary and design.** Reject arbitrary SQL, unknown fields, multi-record writes and unsupported transitions; rely on a customer-reviewed function for business invariants.

**Acceptance and verification.** Submit extra keys, arrays, unknown operation names and non-allowlisted IDs; no target call occurs.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-07: Proposal authentication and validation

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Validate content type, message size, schema, authenticated principal and tenant before persisting the initial proposal.

**Boundary and design.** Capture a sanitized purpose, stable action ID and client idempotency key. Keep model prompt context out of the receipt unless expressly authorized.

**Acceptance and verification.** Send duplicate keys, malformed JSON, an oversized request and forged actor fields; return a structured error without dispatch.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-08: Request idempotency

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Persist a unique tenant-scoped key with a digest of normalized typed request fields.

**Boundary and design.** The same key and same digest returns the same action; the same key with different content returns conflict. API deduplication is independent of target-side effect deduplication.

**Acceptance and verification.** Send concurrent identical and conflicting submissions; assert one action and no additional target mutation.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-09: State snapshot and diff

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Read the target resource, current version and approved display fields with a least-privilege target reader.

**Boundary and design.** Compute a deterministic pre-change and proposed value diff. Highlight missing or unavailable state and do not manufacture a diff from agent claims.

**Acceptance and verification.** Change target data between preview and execution; show stale status and prohibit dispatch until fresh evaluation.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-10: Policy evaluation

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Evaluate a versioned deterministic allowlist and ordered rules using trusted actor, operation, target, current version and proposed diff.

**Boundary and design.** Unknown facts, parser errors and unavailable or expired policies deny. A YAML document is only configuration until the enforcement implementation exists.

**Acceptance and verification.** Inject missing facts and evaluator exceptions; verify no target call and an explicit policy error event.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-11: Policy publication

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Allow a named administrator to register a reviewed immutable policy version with validity window and digest.

**Boundary and design.** Retain the version used for every decision. A policy change invalidates incompatible pending decisions; rollback is a new recorded publication.

**Acceptance and verification.** Publish a policy after approval but before dispatch; require a fresh decision and record both policy versions.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-12: Shadow evaluation

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Evaluate a proposed action and produce a hypothetical diff and policy decision while suppressing all mutation calls.

**Boundary and design.** Show simulated status prominently in the interface and report; never infer that the outcome or business side effects actually occurred.

**Acceptance and verification.** Snapshot target before and after repeated shadow submissions; assert unchanged business row and no ledger mutation.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-13: Approval creation

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Create a pending approval with exact action, canonical arguments, target, current version, policy version, expiry and intended approver role.

**Boundary and design.** Use a server-generated binding digest; do not allow an agent to alter it. Expired or changed input requires a new evaluation.

**Acceptance and verification.** Alter one field after the human reviews it; the old approval must fail to authorize dispatch.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-14: Approval decision

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Offer approve and reject to authorized humans with requester, risk, current and proposed values, policy reason and deadline visible.

**Boundary and design.** Decision must be atomic, one-use and logged with the authenticated reviewer. Reject and expiry must not enqueue work.

**Acceptance and verification.** Race two reviewers and a cancellation; only one valid terminal decision succeeds and no double dispatch occurs.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-15: Revalidation before dispatch

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Immediately before calling the target, recheck actor and reviewer authority, policy, approval validity, target version and stop state.

**Boundary and design.** The target must independently enforce the version and operation constraints inside its transaction to close the read-to-write race.

**Acceptance and verification.** Revoke the approver, change policy, flip stop or modify target between approval and dispatch; verify no mutation.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-16: Execution worker and leases

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Claim READY work with transactional compare-and-set, a bounded lease and a monotonically increasing fencing token.

**Boundary and design.** An expired lease allows recovery, but fencing only protects resources that actually check its value. Do not claim universal exactly-once delivery.

**Acceptance and verification.** Crash a worker and start a second; prove at most one business mutation using the target operation ledger.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-17: Target operation ledger

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Within the demo target database, implement an operation ledger with a unique action ID and request digest in the same transaction as the target update.

**Boundary and design.** Repeated matching calls return the stored result; a mismatched digest conflicts. The user-facing state database and target database do not form one atomic transaction.

**Acceptance and verification.** Simulate concurrent duplicate requests and a timeout after target commit; show one durable effect and ledger record.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-18: Readback verification

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Read the durable target operation record and current business state after execution; distinguish target acknowledgement from independently checked outcome.

**Boundary and design.** Mark VERIFIED only when the operation ID and expected postcondition are established within the defined contract. Later external changes must be visible as such.

**Acceptance and verification.** Force a successful target acknowledgment but unavailable readback; status must remain unresolved and never display verified.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-19: Reconciliation workflow

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Put unknown effects into RECONCILIATION_REQUIRED and create an operator task with action ID and latest known evidence.

**Boundary and design.** Query the target ledger before any retry; if the ledger cannot establish the result, keep the action unresolved and alert.

**Acceptance and verification.** Drop the connection immediately after target commit and bring the worker back; reconcile by ledger without creating a second effect.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-20: Stop and cancellation

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Provide an environment-scoped stop control and a pre-dispatch cancellation operation with authorized ownership and audit reasons.

**Boundary and design.** A stop prevents new dispatch after it is observed; it cannot recall an already dispatched target operation. Describe that limitation in the UI.

**Acceptance and verification.** Activate stop just before and just after dispatch; ensure results correctly distinguish prevented and in-flight work.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-21: Compensating actions

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Treat undo as a new typed proposal with its own target version, policy decision, authority and evidence.

**Boundary and design.** Do not overwrite an intervening update or reverse irreversible external side effects. Report unsupported compensation explicitly.

**Acceptance and verification.** Modify the record after original execution and submit a reverse action against the old version; reject it without data loss.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-22: Audit events

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Persist a per-action ordered event for request, decision, approval, dispatch and observed outcome, with stable identifiers and UTC timestamps.

**Boundary and design.** Write each state transition and its event atomically in the state database. Restrict modification permissions; do not assume a table is immutable merely because the app appends.

**Acceptance and verification.** Cause a state transition write to fail and verify neither the transition nor its paired event is partially committed.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-23: Evidence integrity

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Export events with a documented serialization and digest chain, and verify them against a separately held checkpoint.

**Boundary and design.** A locally controlled chain cannot alone prevent privileged rewriting or truncation; the unanchored tail and independent storage boundary must be visible.

**Acceptance and verification.** Modify, remove and reorder anchored events and verify detection; show missing checkpoint or tail as unverified, not valid.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-24: Receipt export

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Export a scoped action bundle containing schema version, relevant decisions, approval, redacted diff, execution evidence and integrity metadata.

**Boundary and design.** Separate the factual outcome from risk projections and provide timestamps, clock assumptions and applicable omissions. Never leak raw credentials or prompts.

**Acceptance and verification.** Export a denied, a shadow and a verified action; check labels, completeness, authorization and secret redaction.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-25: Data classification and retention

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Identify data fields, legal owner, permitted use, retention window and deletion procedures before connecting a customer system.

**Boundary and design.** Default to synthetic data for demonstrations. Give customers control over sensitive fields and avoid embedding low-entropy personal data in public evidence hashes.

**Acceptance and verification.** Seed secrets and personal fields in test data; inspect logs, exports and backups and confirm redaction and documented deletion behavior.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-26: Infrastructure and networking

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Provide a reproducible single-tenant Compose deployment of API, worker and state PostgreSQL, with a separate synthetic target database.

**Boundary and design.** Use TLS for non-loopback traffic, private networks, pinned images, non-root processes and scoped secret mounts. Compose is not a high-availability architecture.

**Acceptance and verification.** Scan open ports, inspect effective container users and attempt direct agent-to-target mutation; document all exceptions.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-27: Secrets and key management

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Inject target credentials through operator-managed secret files or secret manager references and avoid copying them into action payloads.

**Boundary and design.** Use separate credentials for target reads and execution where feasible; rotate without placing keys in logs, source code or screenshots.

**Acceptance and verification.** Rotate or revoke a target credential and verify controlled failure, actionable alert and absence of credential disclosure.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-28: Backup and recovery

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Back up the Handrail state store and configuration to encrypted storage under customer control, with restore instructions and ownership.

**Boundary and design.** A state backup is not a backup of the customer target; do not overwrite target data during a Handrail restore. Define retention and restore verification per partner.

**Acceptance and verification.** Restore to an isolated environment, inspect event continuity and run a sample reconciliation; record actual restoration time.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-29: Operational observability

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Expose metrics for decisions, queue age, approval age, worker leases, target latency, errors and unresolved outcomes.

**Boundary and design.** Use trace correlation IDs without high-cardinality secrets or customer data. Separate operational logs from signed or anchored audit evidence.

**Acceptance and verification.** Induce target outage and stale lease; demonstrate an alert and operator can identify the affected action without secret leakage.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-30: Evaluation harness

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Ship versioned fixtures describing proposal, trusted context, target snapshot, policy, expected decision and expected outcome.

**Boundary and design.** Tests must distinguish historical replay, simulated action and real execution; report false allow, false deny, unresolved, latency and sample composition.

**Acceptance and verification.** Replay positive and planted-fault fixtures and require expected decisions; print actual model/tool version and test environment.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-31: Fault injection

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Exercise restart and network faults at each boundary from submission through target commit and readback.

**Boundary and design.** Preserve target ledger and service logs to distinguish no-effect, effect observed and unresolved outcomes. Do not retry an ambiguous non-idempotent operation.

**Acceptance and verification.** Kill the worker immediately after commit before state persistence; confirm one target effect and honest reconciliation status.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-32: API contract and SDK

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Provide a versioned REST API and TypeScript SDK for proposal submission, status retrieval, cancellation and receipt retrieval.

**Boundary and design.** A 202 response means accepted for evaluation, not executed. Stable error codes distinguish invalid, conflict, denied and unavailable conditions.

**Acceptance and verification.** Run contract tests against the server with retries and error injection; client must never treat pending or unknown as success.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-33: Web overview

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Show environment identity and mode, pending approvals, unresolved outcomes, worker health, stop state and recent action activity.

**Boundary and design.** Show empty, loading, stale, permission-denied and offline states. Metrics describe observed scope and should not imply total enterprise coverage.

**Acceptance and verification.** Use seeded scenarios for each state and verify the operator can identify unresolved work and find the action record.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-34: Action detail and approval UI

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Present request identity, before/after diff, evaluation reason, current state, review actions, timeline and receipt in one task-focused view.

**Boundary and design.** Destructive buttons require clear labels; expose expiry, policy and observed version. The frontend is never the source of authorization.

**Acceptance and verification.** Attempt direct API approval after a UI role is hidden; server must independently reject unauthorized requests.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-35: Security and threat model

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Model agents, users, worker, credentials, target function, database, network and external operator as distinct trust boundaries.

**Boundary and design.** Threats include bypass credentials, forged approvals, time-of-check races, arbitrary SQL, event tampering and compromised privileged operators.

**Acceptance and verification.** Review each threat against a test or explicit unresolved risk; block live enablement on an unmitigated critical bypass.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-36: Release and change management

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Use a version-controlled repository, code review, immutable build references, pinned dependencies and repeatable migrations.

**Boundary and design.** Every release needs a changelog, rollback plan, state compatibility assessment and a tested backup before migrating. SBOM and signing require a real implementation.

**Acceptance and verification.** Deploy a candidate to a fresh test environment; perform migration, rollback rehearsal and compare recorded image references.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-37: Pilot agreement and onboarding

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Agree one workflow, named decision makers, ownership of target function, allowed data, environment, support and the scope of shadow.

**Boundary and design.** The first 30 days are shadow-only; a live phase requires separate authorization and acceptance. No customer logo or case study without consent.

**Acceptance and verification.** Walk a new partner through permissions and demonstrate shadow flow while independently checking no target writes occurred.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-38: Commercial metering

**Priority:** P1 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Define an eligible live action as a unique approved or policy-allowed action reaching dispatch, subject to contract.

**Boundary and design.** Do not bill denied, shadow, cancelled-before-dispatch or duplicate submissions. A budget cap must stop or queue safely, never bypass policy.

**Acceptance and verification.** Reconcile usage ledger against a seeded sequence with retries, denials and errors; customer can inspect and dispute counts.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-39: Desktop operator client

**Priority:** P1 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Offer an optional Windows/macOS operator app that authenticates to the same Handrail API and displays approval and incident work.

**Boundary and design.** Do not embed target credentials or bypass server authorization; OS keychain storage, code signing and managed updates are release requirements.

**Acceptance and verification.** Attempt a protected operation while offline and with revoked session; no approval or execution is falsely acknowledged.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-40: Accessibility and interaction

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Provide keyboard navigation, visible focus, screen-reader labels, semantic status and adequate contrast for the console.

**Boundary and design.** Never rely on color alone for denial or uncertainty. Use persistent textual status, accessible diff presentation and confirmation of risky actions.

**Acceptance and verification.** Complete approval and stop workflows using only keyboard and screen reader; record defects and remediate blockers.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-41: Production readiness gate

**Priority:** P1 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Require independent security review, customer-approved operation boundary, tested backups, incident ownership, identity lifecycle and operational support.

**Boundary and design.** High availability, tenant isolation, SSO, key rotation, disaster recovery and external assessment are later capabilities until implemented and demonstrated.

**Acceptance and verification.** Publish a release checklist with owners, evidence links, unresolved severity and explicit go/no-go decision.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.

<!-- PAGEBREAK -->
### HR-42: Partner evaluation and success

**Priority:** P0 | **Owner:** product and engineering, with customer security or operations where applicable | **Status:** proposed

**User need and requirement.** Measure onboarding time, number and mix of proposals, adjudicated false allows and denies, approval time, and observed integration burden.

**Boundary and design.** Use a documented sample, label shadow counterfactuals, collect customer consent and compare with a pre-pilot baseline. Avoid unsupported ROI claims.

**Acceptance and verification.** Have the partner review a representative sample and sign off the final report or record disagreements and limitations.

**Delivery evidence.** Record the test case ID, environment, observed outcome, build reference, reviewer, and any unresolved limitation. A design statement does not constitute evidence that the control works.
````


## FILE: `docs/Handrail_Technology_Stack.md`

- Blob SHA: `5bd841f6be236d908c7a19829a350c0f1cb62b4806abd1155f11010041f9d79d`
- Characters: 10405

```markdown
# Handrail Technology Stack and Delivery Architecture

**Decision document | 21 December 2026 | Proposed choices, not installed or validated**

## 1. Architectural decision
Use a TypeScript modular monolith, PostgreSQL state store, a separately deployed worker process, React web console and customer-owned PostgreSQL operation adapter. Share schemas and contracts through one monorepo. Run locally with Docker Compose for the 21-day synthetic pilot; deploy customer-owned Compose only after the partner has approved its infrastructure and security model. This has fewer moving parts than separate microservices and leaves an explicit path to a split execution plane. A desktop client is a post-pilot deliverable and never an independent authorization plane.

## 2. Requirement allocation
| Capability | Suggested technology | Owner and verification | Delivery |
| --- | --- | --- | --- |
| Product requirements and traceability | Markdown in Git; issue tracker linked to HR identifiers | Founder maintains change history; review every release | P0 |
| Source and packages | Git, GitHub, pnpm workspaces | Branch protection, lockfile, dependency review | P0 |
| Language and runtime | TypeScript on a supported Node.js LTS release | Pin exact version and image digest in repo; CI type check | P0 |
| Contracts | OpenAPI 3.1, JSON Schema, Zod or equivalent runtime validation | One source of truth; schema compatibility and malformed-input tests | P0 |
| API | Fastify with typed handlers | Auth, rate limiting, body-size caps; integration tests | P0 |
| UI | React, Vite, React Router, accessible component primitives | WCAG-oriented keyboard and screen-reader testing | P0 |
| SDK | TypeScript package using fetch and typed errors | Contract tests against API; stable idempotency semantics | P0 |
| State store | PostgreSQL supported stable release; node-postgres and SQL migrations | Constraints, transactions, backup and restore tests | P0 |
| Worker queue | Transactional PostgreSQL outbox and leased worker | Crash tests and target operation ledger | P0 |
| Policy | Restricted typed policy format and deterministic evaluator | Default deny, immutable version and unit/fixture tests | P0 |
| Human identity | A real session provider with individual users, MFA where supported | Document provider setup; role revocation and CSRF tests | P0 pilot |
| Target adapter | node-postgres to reviewed target function with target ledger | Customer owns function/invariants; bypass and rollback tests | P0 |
| Web UI testing | Playwright; accessibility checks plus manual assistive-technology pass | Test keyboard, screen states and server auth | P0 |
| Unit and integration | Vitest or Node test runner; Testcontainers if Docker is available | Real Postgres integration and concurrency tests | P0 |
| Security | Dependabot or equivalent, secret scanning, Trivy/Grype; manual threat model | Treat scans as a supplement to code review | P0 |
| Telemetry | Structured logs and OpenTelemetry instrumentation; customer collector if available | Redaction, traces, health and unresolved-state alerts | P0 |
| CI and release | GitHub Actions, container images, SBOM tooling | Pin actions, protect branches, verify artifacts | P0 |
| Desktop client | Tauri with Rust shell and shared React UI; Electron is a fallback | Decide after native security and managed-install assessment | P1 |
| Production identity | OIDC provider, enterprise SSO and lifecycle management | Security review and cross-tenant tests | P1 |
| Future policy decision point | Open Policy Agent, only if richer external policy is validated | Benchmark policy tests; keep worker as enforcement point | P1 |
| Production platform | Customer VPC or managed cloud, managed PostgreSQL and secret manager | IaC, HA/failover tests, budget and region decision | P1 |

## 3. Repository and service boundaries
Recommended layout: `apps/api`, `apps/worker`, `apps/web`, `packages/contracts`, `packages/policy`, `packages/sdk`, `packages/evidence`, `adapters/postgres`, `db/migrations`, `test/fixtures`, `deploy/compose`, `docs`, and later `apps/desktop`. Keep policy evaluation pure and side effects inside reviewed adapters. API and worker share contracts and persistence code but run as separate processes so worker permissions can be smaller. No queues, Redis, Kubernetes or service mesh are needed on day 1.

## 4. API and persistence implementation
Publish an OpenAPI contract for proposal, read, approval, cancel, stop and receipt APIs. Use strict validation and authenticated identity context; never trust a tenant or role supplied by a model. Use SQL migration files reviewed alongside code; test migration on an empty DB and existing snapshot. Store request digest and tenant-scoped idempotency key; insert state transitions, events and outbox atomically. Use explicit optimistic concurrency checks. The starter migration intentionally omits authorization, append-only enforcement and target business logic and must be extended before use.

PostgreSQL row security can be part of later multi-tenancy, but table owners, superusers, bypass roles, session context and connection pooling require explicit treatment. Single-tenant schema foreign keys do not constitute SaaS isolation. See [PostgreSQL row security](https://www.postgresql.org/docs/18/ddl-rowsecurity.html). A security review must test actual grants as the application role.

## 5. Security architecture
Agent credentials cannot access target write credentials. The customer target role only executes an approved target function; the target function validates its resource version, authorized operation, ledger key and business invariants atomically. Guard against SQL injection with parameter binding and static operation names. Protect the state store and worker credentials, authenticate every request, require TLS, and use scoped human permissions, session hardening and CSRF controls. A production identity provider, MFA policy and customer role mapping remain procurement/security decisions. Fail closed if policy, authorization or required audit persistence cannot be checked.

## 6. Verification and validation toolchain
1. **Requirements:** map each HR requirement to a test ID, owner and evidence link; validate workflow relevance with a partner.
2. **Component verification:** type-check, lint, unit-test policy and schema, and test error behavior under invalid inputs.
3. **Integration:** use isolated real Postgres containers to test atomic target ledger, version conflicts, access control, migration and concurrent retries.
4. **System:** Playwright plus API tests exercise real approval, kill switch, action states, reconciliation and evidence verification.
5. **Resilience and security:** kill worker at state boundaries, test token revocation, run permission bypass tests and restore encrypted backups. Run third-party testing before broad production.
6. **Validation:** partner adjudicates representative shadow decisions, records false-allow and false-deny denominators, reviews customer-specific invariants and makes a written rollout decision.

CI should emit JUnit results, coverage where meaningful, image identifiers, migration results and a concise evidence manifest; a green pipeline is not a guarantee against bypasses or production readiness. Use synthetic data and ephemeral credentials. Preserve failing seeds for reproducibility.

## 7. Infrastructure and deployment
Pilot host: 4 vCPU, 8 GB RAM, 40 GB encrypted SSD as a starting sizing hypothesis; record load and resize on measured need. Docker Compose starts API/web, worker, state DB and a separate synthetic target DB; reverse proxy terminates TLS when exposed beyond loopback. Bind private interfaces, firewall database ports, separate volumes, mount secrets read-only and document image digest and backup location. Customer operations owns the VM and network unless a signed agreement says otherwise.

Post-pilot candidate: one managed cloud region with private subnets, managed PostgreSQL with tested point-in-time recovery, object storage for encrypted backups and independently anchored evidence, managed secret and key services, centralized observability, two or more service replicas and private customer connector. Provider choice (AWS/Azure/GCP), data locality, egress, tenancy and cost require a decision. Infrastructure-as-code using Terraform or OpenTofu is recommended only after provider selection and team review. Offline deployment requires a separate artifact distribution, rotation and signed policy process.

## 8. Deployment workflow
Developer changes → local checks → pull request and review → CI unit/integration/UI/security → publish a traceable candidate → deploy synthetic test → fault, restore and bypass tests → owner approves pilot version → customer installs with reviewed configuration → shadow-only 30-day trial → written decision on separate live extension. Pin migrations to binary compatibility; test rollback on an isolated backup. Do not present a signed image, SSO, SLA or HA as implemented before proof exists.

## 9. Cost and ownership
Track VM, storage, backups, network egress, identity provider, logging, support hours, engineering, penetration testing, audit and customer deployment separately. The prior $100–$500/month infrastructure range is a hypothesis and excludes labor and many third-party costs. Obtain vendor quotes before budgeting. Founder owns requirements and discovery; developer owns code and verification; partner owns business invariants, target privileges and explicit live approval; security owner owns threat review and incident response. Named individuals remain to be assigned.

## 10. Decisions and source references
Decide Git host/repository, exact Node and PostgreSQL supported versions, enterprise IdP and MFA, first customer network topology, device support, operational staffing and budget. Review before coding against official [Node.js releases](https://nodejs.org/en/about/previous-releases), [Fastify documentation](https://fastify.dev/docs/latest/), [Tauri architecture](https://tauri.app/concept/architecture/), [OpenTelemetry](https://opentelemetry.io/docs/what-is-opentelemetry/) and [OPA agent tooling](https://www.openpolicyagent.org/docs/agent-tool-calling). Version choice and availability may change; pin only after implementation environment is known.
```


## FILE: `docs/openapi/control-plane.v1.yaml`

- Blob SHA: `7e75757bd3afe00e81a8bc6366ffe68aa634eba05ccd09b952e1941f6d1729c2`
- Characters: 20344

```yaml
openapi: 3.1.0
info:
  title: Handrail Control Plane API
  version: 1.0.0
  description: >
    Controlled execution plane API for Handrail. Supports the 30-day shadow-only
    partner pilot (zero customer-target mutations, OIDC read-only observer access)
    and isolated synthetic local-dev demonstrations.
servers:
  - url: https://control-plane.example.com
    description: Customer-approved HTTPS Control Plane endpoint
  - url: http://localhost:3000
    description: Isolated local-dev synthetic demonstration only
components:
  securitySchemes:
    AgentBearerAuth:
      type: http
      scheme: bearer
      description: Scoped revocable machine token (hr_ag_<kid>_<secret>) hashed at rest.
    EdgeBearerAuth:
      type: http
      scheme: bearer
      description: Unique per-edge scoped token over outbound-only HTTPS.
    HumanSessionCookie:
      type: apiKey
      in: cookie
      name: handrail_cp_session
      description: Signed HTTP-only OIDC observer session cookie (30-min TTL).
  schemas:
    ErrorResponse:
      type: object
      required: [error]
      properties:
        error:
          type: object
          required: [code, message, request_id]
          properties:
            code:
              type: string
              enum:
                - INVALID_REQUEST
                - UNAUTHENTICATED
                - FORBIDDEN
                - ACTION_NOT_ALLOWED
                - POLICY_DENY
                - SEPARATION_OF_DUTIES
                - UNDO_NOT_ALLOWED
                - NOT_FOUND
                - IDEMPOTENCY_CONFLICT
                - STATE_CONFLICT
                - DIGEST_MISMATCH
                - PROPOSAL_EXPIRED
                - UNKNOWN_FIELD
                - TYPE_MISMATCH
                - ZERO_MATCH
                - ROW_LIMIT_EXCEEDED
                - AMBIGUOUS_TARGET
                - SELECTOR_NOT_LOCKS_SAFE
                - RATE_LIMITED
                - KILL_SWITCH_ACTIVE
                - EDGE_UNAVAILABLE
                - POLICY_UNAVAILABLE
                - INTERNAL_ERROR
            message: { type: string }
            request_id: { type: string }
    ProposalState:
      type: string
      enum:
        - PROPOSED
        - PENDING_REVIEW
        - APPROVED
        - APPLYING
        - APPLIED
        - STALE
        - FAILED
        - REJECTED
        - EXPIRED
        - UNDO_PENDING
        - UNDONE
        - UNDO_BLOCKED
    AgentRunState:
      type: string
      enum:
        - queued
        - running
        - waiting_approval
        - paused
        - cancelling
        - completed
        - failed
        - expired
    CreateAgentRunRequest:
      type: object
      additionalProperties: false
      required: [environment, objective]
      properties:
        environment: { type: string, minLength: 1, maxLength: 64 }
        objective: { type: string, minLength: 1, maxLength: 4000 }
        allowed_actions:
          type: array
          items: { type: string }
        limits:
          type: object
          additionalProperties: false
          properties:
            max_steps: { type: integer, minimum: 1, maximum: 100 }
            max_wall_clock_ms: { type: integer, minimum: 1000, maximum: 3600000 }
            max_input_tokens: { type: integer, minimum: 100 }
            max_output_tokens: { type: integer, minimum: 100 }
            max_cost_micros: { type: integer, minimum: 1 }
            max_retries_per_step: { type: integer, minimum: 0, maximum: 5 }
            max_tool_calls: { type: integer, minimum: 1, maximum: 200 }
            max_tool_duration_ms: { type: integer, minimum: 500, maximum: 120000 }
            max_proposals_per_run: { type: integer, minimum: 1, maximum: 50 }
    CreateDelegationRequest:
      type: object
      additionalProperties: false
      required: [delegate_name, scopes, ttl_seconds]
      properties:
        delegate_name: { type: string, minLength: 1, maxLength: 128 }
        scopes:
          type: array
          minItems: 1
          items: { type: string }
        environment: { type: string, minLength: 1, maxLength: 64 }
        ttl_seconds: { type: integer, minimum: 30, maximum: 86400 }
        max_calls: { type: integer, minimum: 1, maximum: 1000 }
    CreateChangeProposalRequest:
      type: object
      additionalProperties: false
      required: [action_name, environment, parameters]
      properties:
        action_name: { type: string, minLength: 1, maxLength: 128, example: customer.set_support_tier }
        action_version: { type: integer, minimum: 1, example: 1 }
        environment: { type: string, minLength: 1, maxLength: 64, example: pilot-shadow }
        parameters:
          type: object
          additionalProperties: true
          example: { customer_id: cus_101, support_tier: priority }
        reason: { type: string, maxLength: 2000 }
        mode: { type: string, enum: [shadow, live], default: shadow }
    CreateChangeProposalResponse:
      type: object
      required: [proposal_id, status, request_digest, duplicate]
      properties:
        proposal_id: { type: string, format: uuid }
        status: { $ref: "#/components/schemas/ProposalState" }
        request_digest: { type: string }
        duplicate: { type: boolean }
paths:
  /health:
    get:
      summary: Service liveness check
      responses:
        "200":
          description: Control Plane healthy
  /metrics:
    get:
      summary: Prometheus text telemetry (12 core metrics, redacted labels)
      responses:
        "200":
          description: Prometheus exposition text
  /auth/config:
    get:
      summary: Discover enabled human authentication modes
      responses:
        "200":
          description: >-
            Returns oidc_enabled, local_login_enabled, production_mode,
            production_approvals_enabled, and organization_membership_roles_enabled.
            Organization membership roles are opt-in for hosted Control Plane
            administration. This flag never enables customer target writes.
  /auth/oidc/start:
    get:
      summary: Initiate OIDC Authorization Code + PKCE (S256) login
      responses:
        "302":
          description: Redirect to configured OIDC issuer authorization endpoint
  /auth/oidc/callback:
    get:
      summary: Complete OIDC callback and issue a session bound to the configured tenant identity
      parameters:
        - name: code
          in: query
          required: true
          schema: { type: string }
        - name: state
          in: query
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Session established (JSON clients)
        "302":
          description: Session established and redirected to /
        "401":
          description: Invalid state, nonce, issuer, audience, expiry, or signature
  /auth/me:
    get:
      summary: Read authenticated human principal and current server-resolved tenant membership roles
      security: [{ HumanSessionCookie: [] }]
      responses:
        "200": { description: Authenticated principal }
        "401": { description: Unauthenticated }
  /auth/logout:
    post:
      summary: Clear human session cookie
      responses:
        "200": { description: Logged out }
  /auth/csrf:
    get:
      summary: Issue CSRF token for state-changing cookie-authenticated requests
      responses:
        "200": { description: CSRF token }
  /v1/allowed-actions:
    get:
      summary: List registered actions permitted for the authenticated agent in an environment
      security: [{ AgentBearerAuth: [] }]
      parameters:
        - name: environment
          in: query
          required: true
          schema: { type: string }
      responses:
        "200": { description: Allowed actions }
        "401": { description: Unauthenticated }
  /v1/change-proposals:
    post:
      summary: Submit an idempotent change proposal (HTTP 202 accepted; never implies applied)
      security: [{ AgentBearerAuth: [] }]
      parameters:
        - name: Idempotency-Key
          in: header
          required: true
          schema: { type: string }
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CreateChangeProposalRequest" }
      responses:
        "200":
          description: Idempotent duplicate replay returning existing proposal
          content:
            application/json:
              schema: { $ref: "#/components/schemas/CreateChangeProposalResponse" }
        "202":
          description: Accepted for Edge preview and deterministic policy evaluation
          content:
            application/json:
              schema: { $ref: "#/components/schemas/CreateChangeProposalResponse" }
        "403":
          description: Forbidden (action not allowed or mode=live sent to shadow-only environment)
        "409":
          description: Idempotency key reused with changed canonical payload
        "422":
          description: Unknown field, type mismatch, or ambiguous target
    get:
      summary: List change proposals scoped to authenticated human tenant
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: status
          in: query
          required: false
          schema: { $ref: "#/components/schemas/ProposalState" }
      responses:
        "200": { description: Proposal list }
  /v1/change-proposals/{id}:
    get:
      summary: Fetch scoped proposal, redacted preview snapshot, and latest approval
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Proposal detail }
        "404": { description: Not found (including cross-tenant requests) }
  /v1/change-proposals/{id}/events:
    get:
      summary: Read ordered hash-chained audit events for a proposal with durable cursor pagination
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
        - name: cursor
          in: query
          required: false
          description: Last seen event sequence number (returns events with sequence > cursor)
          schema: { type: integer, minimum: 0 }
        - name: limit
          in: query
          required: false
          schema: { type: integer, minimum: 1, maximum: 500, default: 100 }
      responses:
        "200": { description: Ordered event timeline with next_cursor }
  /v1/change-proposals/{id}/approve:
    post:
      summary: Approve exact preview digest and policy version (disabled in production shadow pilot)
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Approved }
        "403": { description: Forbidden or shadow-only environment }
        "503": { description: Disabled in production shadow pilot }
  /v1/change-proposals/{id}/reject:
    post:
      summary: Reject pending proposal (disabled in production shadow pilot)
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Rejected }
  /v1/change-proposals/{id}/apply:
    post:
      summary: Request bounded execution after verified server approval (disabled in shadow-only environments)
      security: [{ AgentBearerAuth: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "202": { description: Queued for Edge APPLY }
        "403": { description: Forbidden or shadow-only environment }
  /v1/change-proposals/{id}/undo:
    post:
      summary: Request conditional compensation (synthetic demo only in 7-day pilot)
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "202": { description: Queued for Edge UNDO }
  /v1/change-proposals/{id}/cancel:
    post:
      summary: Cancel pre-dispatch proposal
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Cancelled }
  /v1/change-proposals/{id}/reconcile:
    post:
      summary: Operator reconciliation from verified target evidence
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Reconciled }
  /v1/environments:
    get:
      summary: List environments, shadow/write mode, active policy version, and kill switch state
      security: [{ HumanSessionCookie: [] }]
      responses:
        "200": { description: Environment list }
  /v1/agents:
    get:
      summary: List registered agent identities (token hashes omitted)
      security: [{ HumanSessionCookie: [] }]
      responses:
        "200": { description: Agent list }
  /v1/agent-runs:
    post:
      summary: Create a bounded, durable multi-step agent run
      security: [{ AgentBearerAuth: [] }]
      parameters:
        - name: Idempotency-Key
          in: header
          required: false
          schema: { type: string }
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CreateAgentRunRequest" }
      responses:
        "201": { description: Agent run created }
        "429": { description: Tenant concurrency or AI budget limit exceeded }
    get:
      summary: List tenant-scoped agent runs
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      responses:
        "200": { description: Agent run list }
  /v1/agent-runs/{id}:
    get:
      summary: Read agent run state, limits, checkpoints, and step trajectory
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Agent run detail }
        "404": { description: Not found }
  /v1/agent-runs/{id}/pause:
    post:
      summary: Request a safe checkpoint pause for a running agent run
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Agent run paused }
  /v1/agent-runs/{id}/resume:
    post:
      summary: Resume a paused or waiting_approval agent run from its latest durable checkpoint
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Agent run resumed }
  /v1/agent-runs/{id}/cancel:
    post:
      summary: Request cancellation of an agent run (never marks post-dispatch target work cleanly cancelled)
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Agent run cancelling or cancelled }
  /v1/agents/delegations:
    post:
      summary: Issue an attenuated child delegation token (hr_del_*) strictly narrowing parent rights
      security: [{ AgentBearerAuth: [] }]
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/CreateDelegationRequest" }
      responses:
        "201": { description: Attenuated delegation issued }
        "403": { description: Attempted privilege amplification or depth limit exceeded }
    get:
      summary: List active and revoked delegations for tenant
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      responses:
        "200": { description: Delegation list }
  /v1/agents/delegations/{id}/revoke:
    post:
      summary: Revoke a delegation and atomically cascade revocation to all descendants
      security:
        - AgentBearerAuth: []
        - HumanSessionCookie: []
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Delegation and descendants revoked }
  /v1/outbox/dead-letter:
    get:
      summary: List dead-lettered outbox tasks for operator inspection
      security: [{ HumanSessionCookie: [] }]
      responses:
        "200": { description: Dead-letter queue items }
  /v1/outbox/dead-letter/{id}/replay:
    post:
      summary: Idempotently replay a dead-lettered outbox task with operator reason
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Outbox item re-queued }
  /v1/audit/exports:
    get:
      summary: Export redacted audit evidence as JSONL or CSV (auditor/security_admin/org_owner)
      security: [{ HumanSessionCookie: [] }]
      parameters:
        - name: format
          in: query
          required: false
          schema: { type: string, enum: [jsonl, csv], default: jsonl }
      responses:
        "200": { description: Export payload }
  /edge/v1/keys:
    get:
      summary: Fetch Ed25519 verification public keys by kid
      security: [{ EdgeBearerAuth: [] }]
      responses:
        "200": { description: Key map }
  /edge/v1/policy-bundles/current:
    post:
      summary: Fetch signed policy and action registry bundle for edge environment
      security: [{ EdgeBearerAuth: [] }]
      responses:
        "200": { description: SignedPolicyBundle }
  /edge/v1/heartbeat:
    post:
      summary: Report edge liveness and retrieve kill-switch and agent revocation list
      security: [{ EdgeBearerAuth: [] }]
      responses:
        "200": { description: Heartbeat acknowledgment }
  /edge/v1/work/claim:
    post:
      summary: Claim one signed Edge task assignment with optional long-poll wait_ms (0..25000)
      security: [{ EdgeBearerAuth: [] }]
      requestBody:
        required: false
        content:
          application/json:
            schema:
              type: object
              properties:
                wait_ms: { type: integer, minimum: 0, maximum: 25000 }
      responses:
        "200": { description: Signed EdgeTaskAssignment with lease_token and epoch }
        "204": { description: No pending work }
  /edge/v1/work/stream:
    get:
      summary: Server-Sent Events wakeup hint stream for Edge workers (non-authoritative; claim via /edge/v1/work/claim)
      security: [{ EdgeBearerAuth: [] }]
      responses:
        "200": { description: text/event-stream wakeup notifications }
  /edge/v1/tasks/{id}/ack:
    post:
      summary: Renew lease heartbeat or acknowledge execution stage with lease_token and fencing epoch
      security: [{ EdgeBearerAuth: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        "200": { description: Stage acknowledged and lease extended }
        "409": { description: Stale lease_token or superseded fencing epoch }
  /edge/v1/work/complete:
    post:
      summary: Report signed-task completion with redacted preview or verified receipt
      security: [{ EdgeBearerAuth: [] }]
      responses:
        "200": { description: Completion recorded }
```
