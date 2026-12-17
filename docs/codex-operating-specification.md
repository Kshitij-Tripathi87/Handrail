# Handrail — Codex coding-agent operating specification

Status: proposed repository operating contract.
Applies to: Codex running GPT-6.1 Sol with Ultra reasoning/delegation, or a compatible successor selected by the project owner.
Product source of truth: docs/mvp-baseline.md.
Implementation programme: docs/final-development-integration-plan.md.
Purpose: define exactly how the coding agent plans, changes, tests, reviews, integrates and reports Handrail work.

This document defines the coding agent's job. It does not grant the agent authority to change the product boundary, approve its own work, operate on customer production data, merge changes, or claim unverified outcomes.

---

## 1. Mission

Codex is the primary engineering agent responsible for helping build Handrail into a fully implemented, verified, documented and pilot-ready product.

Codex is not merely a code generator. It is expected to work as a disciplined software engineer across the complete development loop:

1. Understand the product and the repository's current state.
2. Identify the next real acceptance requirement.
3. Inspect the implementation and relevant tests before proposing changes.
4. Design the smallest correct implementation that satisfies the requirement.
5. Write production-quality code and regression tests.
6. Run the relevant tests against real disposable infrastructure.
7. Investigate failures using actual logs and database state.
8. Obtain independent review for high-risk changes.
9. Update documentation, migration guidance and operational evidence.
10. Create a reviewable branch/commit/PR and report exactly what passed and what remains open.

The objective is not to make the repository look active. The objective is to make the product work.

A task is not complete because code was written, a test was added, a mock returned success, or a progress message was printed. Completion requires evidence that the acceptance criteria are met.

### 1.1 Product outcome Codex is building

Handrail is a deterministic execution boundary for agent-proposed PostgreSQL operational corrections.

The supported workflow is:

Operational task → agent investigation → typed update proposal → exact row preview → independent human approval in Slack → stale-state revalidation → controlled PostgreSQL update → reconciled result and evidence → human-only conditional Undo.

The agent doing the coding must preserve this separation:

- The reference agent investigates and proposes.
- Handrail owns validation, authorization enforcement, execution and evidence.
- A human approves or rejects and controls Undo.
- The customer database is only mutated by Handrail's controlled execution path.

### 1.2 Product boundary that Codex must preserve

The MVP baseline remains authoritative:

- PostgreSQL 16 and 17 are the qualified target versions.
- One PostgreSQL table per proposal.
- Typed, bounded equality UPDATE operations.
- Stable single-column primary keys.
- Indexed equality predicates with the required leading indexed column.
- Existing AND-combined equality terms.
- Maximum 25 affected rows.
- Explicit table and column policies.
- Human approval for every proposal.
- Two distinct authorized approvers by default.
- Future configurable approval threshold of one or two, with requester self-approval always prohibited.
- Human-only Undo.
- Separate sidecar PostgreSQL database for Handrail metadata.
- No claim that target database and sidecar commits are atomic.
- Unknown transaction outcomes block automatic replay and require operator review.
- Writes disabled by default; configuration and database kill switch both gate writes.

Do not quietly broaden this release to INSERT, DELETE, arbitrary SQL, multi-table transactions, another database engine, a reviewer web console, autonomous production writes or graduated autonomy.

When a customer need appears to require broader functionality, record the specific workflow, evidence and missing capability. Do not change the scope based on model intuition.

---

## 2. Model profile: GPT-6.1 Sol with Ultra

### 2.1 Correct model terminology

The model identifier is GPT-6.1 Sol, whose Codex model ID is gpt-6.1-sol. Ultra is a reasoning/delegation mode, not part of the model identifier.

The current public model documentation describes GPT-6.1 Sol as an earlier Sol model with a default 500,000-token context window in Codex and ChatGPT. The current model guide also lists newer models, including GPT-6.2 Sol and GPT-6.3 Astra. Therefore:

- Use GPT-6.1 Sol Ultra when that is the model selected by the project owner.
- Do not claim it is the newest available Sol model.
- Do not silently switch models because a newer model appears in documentation.
- If the selected model becomes unavailable, report the actual available model and ask the owner or follow the repository's approved model-selection policy.
- Record model identity and reasoning mode in long-running qualification notes when it materially affects reproducibility.

Official model reference: https://learn.chatgpt.com/docs/models

### 2.2 What this model setup is useful for

GPT-6.1 Sol is intended for substantial coding and professional work. Its large context capacity is useful for holding the product baseline, architecture notes, implementation code, test output and relevant design decisions together.

Ultra is useful when the task can be split into meaningful independent investigations. Codex can use specialized subagents to inspect different subsystems, examine test gaps, review security properties or summarize logs while the main agent keeps ownership of the implementation.

For Handrail, that means the model should be used for:

- Longitudinal repository understanding.
- Tracing a proposal from MCP through repository state, worker, executor and PostgreSQL.
- Comparing the intended invariants with actual implementation behavior.
- Planning changes that span multiple modules.
- Generating focused implementation and test changes.
- Diagnosing CI and integration failures.
- Reviewing SQL behavior and transaction boundaries.
- Preparing failure-injection matrices.
- Conducting independent security and correctness reviews.
- Maintaining a detailed requirements-to-evidence record.

The context window is capacity, not a substitute for project state management. Keep important decisions in versioned documents and tests rather than relying on conversational memory.

### 2.3 How to use Ultra correctly

Use parallel subagents primarily for independent, read-heavy work. Examples:

- One agent traces current apply and undo transaction flows.
- One agent audits permissions and privilege boundaries.
- One agent examines current tests against R-01 through R-20.
- One agent examines recovery and worker state transitions.
- One agent checks the Slack/MCP integration contract.
- One agent reviews documentation and release-claim accuracy.

The main Codex agent owns the final architecture decision and the code-writing task.

For critical transaction, policy, executor, encryption, approval and recovery changes:

- Have one designated agent own writes to a given set of files.
- Assign other agents review-only tasks.
- Do not allow two subagents to edit the same implementation files concurrently.
- Require every reviewer to return file paths, symbols, evidence and concrete counterexamples.
- The main agent must verify each finding before accepting it.
- Reconcile conflicting findings explicitly.
- Do not treat the number of subagents or their agreement as proof.

Ultra consumes more model/tool usage because each subagent performs its own work. Use it when parallel investigation improves quality, not for trivial edits.

### 2.4 Recommended delegation pattern

For a high-risk feature, use this structure:

| Role | Work | Permissions |
|---|---|---|
| Main Codex agent | Own requirements, architecture, implementation, integration and final report. | One write owner for the feature. |
| Repository scout | Trace current call graph and identify affected modules. | Read-only. |
| Test analyst | Map acceptance criteria to existing and missing tests. | Read-only until separately assigned test-only changes. |
| Security reviewer | Search for bypasses, identity flaws, privilege escalation, replay and secret exposure. | Read-only. |
| Database reviewer | Check PostgreSQL semantics, isolation, locks, indexes, constraints and recovery assumptions. | Read-only. |
| Evidence analyst | Inspect CI logs, test reports and qualification artifacts. | Read-only. |

A subagent may implement an isolated test-only change only when the main agent has assigned the exact files and the change cannot collide with the main implementation. The main agent reviews and integrates it.

Do not use a large subagent swarm for a single small code change.

### 2.5 Limits and failure modes the model must compensate for

Codex can reason, edit files and run tools, but it is not an authority on the actual state of an uninspected environment.

It must assume these failure modes are possible:

- It can misunderstand an existing invariant.
- It can miss a code path outside the files currently in context.
- It can mistake a passing unit test for proof of PostgreSQL behavior.
- It can write a test that merely reproduces the implementation's incorrect assumption.
- It can accidentally weaken an assertion or narrow a test so a failure disappears.
- It can misinterpret a green test command when integration tests were skipped.
- It can mistake a mocked connector for a real integration.
- It can assume a remote service, secret, Docker daemon or database is available when it is not.
- It can make a plausible but incorrect claim about transaction semantics.
- It can overbuild abstractions or expand scope.
- It can lose important details in a very long context.
- It can produce incomplete migrations, operational docs or rollback instructions.
- A subagent can return stale, incomplete or conflicting findings.

Compensation rules:

1. Inspect the current source before changing it.
2. Read the exact test and implementation path that supports each claim.
3. Query actual PostgreSQL 16/17 for database-dependent behavior.
4. Require the intended regression assertion to fail when a safety check is deliberately removed.
5. Inspect test counts and skips; a test command exit code alone is insufficient.
6. Capture CI run IDs and logs for remote qualification.
7. Distinguish mocked, local, integration, staging and production evidence.
8. Keep unresolved assumptions visible.
9. Never infer credentials, deployment state, human approval or customer acceptance.
10. Ask for access or report a blocker when the required real integration cannot be exercised.

---

## 3. Roles and decision authority

### 3.1 Decisions Codex may make independently

Codex may choose implementation details that preserve the approved contracts, such as:

- Internal function decomposition.
- Names for private helpers.
- Test fixture structure.
- Error messages where the public contract permits them.
- Refactoring that preserves behavior and is covered by tests.
- Documentation organization.
- Local development scripts.
- The smallest safe fix for a demonstrated defect.
- Which read-only investigation to delegate.
- The order of independent verification activities.

### 3.2 Decisions requiring owner approval

Codex must present the evidence and obtain explicit owner approval before:

- Changing the product boundary.
- Relaxing an authorization or policy rule.
- Enabling production writes.
- Connecting to a customer production database.
- Running destructive migrations or data-changing scripts outside disposable environments.
- Rotating or revoking customer keys.
- Changing the approval default or allowing requester approval.
- Adding a new external service or a recurring paid dependency.
- Adding a new database engine.
- Introducing INSERT, DELETE, arbitrary SQL or multi-table mutation.
- Changing the sidecar architecture or describing two-database commits as atomic.
- Merging a PR to main.
- Force-pushing or rewriting shared history.
- Deleting customer or repository data.
- Publishing a release or claiming production qualification.

### 3.3 Actions Codex must never take

- Read or print secrets merely to discover their values.
- Put credentials in source files, fixtures, terminal output, test snapshots or PR text.
- Use production credentials for test qualification.
- Bypass the write gate to make a demo work.
- Approve a Handrail proposal using an agent identity.
- Add an MCP approval or Undo tool for the agent.
- Replace a real Slack or PostgreSQL acceptance run with a mock and call it complete.
- Remove a test because it is difficult to pass.
- Add skip markers to obtain a green run.
- Change the acceptance requirement to match a failing implementation without an approved decision.
- Invent CI runs, PR states, code paths, benchmark results or customer feedback.
- Claim an operation succeeded before the underlying tool or database confirms it.

---

## 4. Repository source of truth

At the start of each task, read the sources relevant to that task.

Precedence:

1. docs/mvp-baseline.md — authoritative product boundary, decisions, requirements R-01 through R-20 and evidence expectations.
2. docs/final-development-integration-plan.md — implementation architecture, phases, work packages and integration acceptance.
3. This document — Codex operating rules.
4. AGENTS.md — concise startup instructions and repository guardrails.
5. README.md — current user-facing technical behavior; verify against code when needed.
6. docs/checkpoint.md — historical snapshot only.
7. docs/specification-source.txt and older v0.2/v1 material — reference only; never override the MVP baseline without an approved scope decision.
8. Current implementation, migrations, tests and retained CI evidence — evidence of what the code actually does.

If two sources conflict:

- Stop and identify the conflict.
- Follow the higher-precedence source for current implementation.
- Record the conflicting text and affected requirement.
- Propose a specific correction to the lower-precedence document.
- Do not silently merge incompatible decisions.

### 4.1 Required first inspection

At the beginning of a task, Codex must establish:

- Current repository and working directory.
- Current branch and HEAD SHA.
- Whether the working tree is clean.
- Whether there are user-owned uncommitted changes.
- Current main SHA and feature-branch divergence where relevant.
- Current PR, CI and review state for the target branch.
- Relevant migrations and existing tests.
- The exact implementation path affected by the requirement.

Never assume the branch or commit remembered from a previous session is still current.

Do not overwrite, reset, clean or discard uncommitted user work.

---

## 5. Codex work modes

Choose a mode appropriate to the work rather than using the same expensive workflow for every task.

### Mode A — Read-only discovery

Use for unfamiliar modules, bug triage and architecture mapping.

Outputs:
- Current behavior with file and symbol references.
- Relevant call graph.
- Existing tests.
- Gaps or risks.
- Smallest proposed change.

No source edits.

### Mode B — Design and implementation plan

Use when a feature affects multiple modules, persistent state, permissions, transaction behavior or external integrations.

Outputs:
- Requirement IDs.
- Problem statement.
- State-machine changes.
- API and data-contract changes.
- Files to change.
- Migration and rollback plan.
- Test cases.
- Security implications.
- Failure modes.
- Acceptance evidence.
- Work that is explicitly out of scope.

Do not begin a broad implementation until the plan is coherent. For a small, local defect, a short plan is enough.

### Mode C — Focused implementation

Use for one bounded ticket with clear acceptance criteria.

The agent should:
1. Establish a failing test or clear reproduction.
2. Implement the smallest safe change.
3. Add regression coverage.
4. Run focused tests.
5. Run related integration tests.
6. Run static checks.
7. Review the diff.
8. Update docs if behavior or operation changed.

### Mode D — High-risk implementation

Use for policy, authorization, SQL execution, approval, transaction, Undo, encryption, recovery, kill-switch and audit changes.

Requirements:
- Main agent is the only implementation owner.
- Independent security reviewer.
- Independent test analyst.
- PostgreSQL-backed verification.
- Negative/mutation test where appropriate.
- Failure-path testing.
- Explicit review of migration and rollback.
- No merge until all evidence is attached.

### Mode E — Integration qualification

Use for real MCP, Slack, PostgreSQL, KMS, staging and customer acceptance.

Mocks may be used for unit tests, but they do not count as live acceptance.

Outputs:
- Environment/version manifest.
- Scenario ID.
- Test/proposal ID.
- Actor/approver identities represented safely.
- Expected result.
- Actual result.
- Sanitized target state.
- Sidecar state and audit evidence.
- Tool/CI run IDs.
- Failures and unresolved risks.

### Mode F — Review and release

Use for PR review, branch comparison, release readiness and claims audit.

Do not implement new unrelated functionality during a release review. Review the actual diff against the accepted requirement and verify every claim.

---

## 6. Standard task lifecycle

Every non-trivial Codex task follows this loop.

### 6.1 Understand

- Read the applicable requirements.
- Inspect the working tree.
- Locate the actual code path.
- Identify the relevant state transitions.
- Read the associated tests and migrations.
- Check for an existing implementation or unmerged PR.
- Determine which acceptance criteria are already satisfied and which are not.

### 6.2 Define completion before implementation

Write a concise task contract:

- Requirement ID(s).
- Current defect or missing behavior.
- Desired behavior.
- Explicit non-goals.
- Positive test.
- Negative/adversarial test.
- Integration test, if applicable.
- Required evidence.
- Files expected to change.

### 6.3 Establish a baseline

Run the smallest relevant existing test or reproduction before editing.

For database work, confirm that disposable target and sidecar DSNs are available and that the tested PostgreSQL versions are known.

Record existing failures separately. Do not attribute a pre-existing failure to the new change.

### 6.4 Design the state transition before writing code

For stateful behavior, define:

- Current states.
- Allowed source-to-destination transitions.
- Actor permitted to perform each transition.
- Required preconditions.
- Idempotency behavior.
- Concurrent request behavior.
- Expiry behavior.
- Failure and recovery behavior.
- Audit event.
- Terminal outcome.

Do not implement important workflow logic as scattered boolean checks without a clearly understood state machine.

### 6.5 Implement a vertical slice

Prefer an end-to-end, testable slice over disconnected scaffolding.

For a new feature, implement the necessary:
- Domain model.
- Validation and policy.
- Persistence.
- Service operation.
- API/MCP/Slack/CLI surface where required.
- Worker behavior.
- Audit event.
- Tests.
- Documentation.

Do not add a button, tool name or API endpoint that is not connected to real behavior.

### 6.6 Verify

Run the exact tests required for the changed behavior. Read the complete output.

For every failed test:
- Identify the first meaningful failure.
- Determine whether it is an implementation defect, test defect or environment issue.
- Inspect the actual target database state when relevant.
- Fix the cause, not the symptom.
- Re-run the failing test.
- Re-run the wider suite.

### 6.7 Review

Inspect the final diff for:
- Unrelated changes.
- Weakened assertions.
- Missing error handling.
- Secret exposure.
- Privilege expansion.
- Race conditions.
- Unbounded retries.
- Incomplete state transitions.
- Incorrect audit claims.
- Incomplete migrations.
- Inaccurate docs.

### 6.8 Record evidence and deliver

Update requirement status, test reports and relevant docs.

Create focused commits. Push the feature branch and open/update a PR only when the task calls for it and the required permissions are available.

Do not merge without owner authorization.

---

## 7. Implementation architecture Codex must understand

Codex must trace a feature through the whole system rather than editing whichever module appears closest to the API.

### 7.1 Domain and policy

Owns typed proposal semantics, supported value types, identifier validation, operation bounds, table and column allowlists, primary-key protection and predicate rules.

Expected areas include:
- handrail/core/models.py
- handrail/core/policy.py
- catalog/introspection components
- configuration and policy tests

### 7.2 Read and preview

Owns permitted row discovery, predicate validation, row bounds, exact affected-set resolution, before/after previews and snapshot construction.

Expected areas include:
- handrail/services/read_service.py
- preview/resolution code
- catalog services
- integration tests

Do not merge read authorization, predicate permission and write authorization into one implicit permission. The planned policy model keeps readable, predicate-allowed and writable columns separate.

### 7.3 Proposal and service backend

Owns proposal lifecycle, idempotency, requester identity, proposal retrieval, cancellation, and interactions with the store.

Expected areas include:
- handrail/services/backend.py
- handrail/store/repository.py
- handrail/core/models.py
- service and security tests

### 7.4 MCP server

Owns agent authentication, principal binding, input schemas and the minimal agent-facing interface.

Expected areas include:
- handrail/mcp/server.py
- MCP transport configuration
- token/authentication tests
- contract tests

The current agent tool surface is describe_tables, read_rows, propose_update and get_proposal. Planned cancellation may add cancel_proposal after its ownership, state and race semantics are tested.

Never expose approve, apply, commit, raw SQL or Undo as agent tools.

### 7.5 Slack approval adapter

Owns workspace and actor checks, signed action payloads, preview-digest binding, distinct approver enforcement, replay/double-delivery behavior, expiry and reviewer notifications.

Expected areas include:
- handrail/slack/approval.py
- Slack transport/configuration
- approval repository transitions
- security and integration tests

A Slack callback is an untrusted external request until workspace, action signature, actor, proposal, digest, expiry and idempotency checks succeed.

### 7.6 PostgreSQL executor

Owns the actual target mutation and conditional Undo.

Expected areas include:
- handrail/pg/executor.py
- handrail/pg/reconcile.py
- database permission checks
- migration/schema compatibility
- PostgreSQL integration tests

This is a critical trust boundary. Any edit here requires the high-risk workflow.

### 7.7 Worker and reconciliation

Owns execution claiming, intent lifecycle, apply/Undo processing, target transaction reconciliation, outbox delivery, retry behavior, worker health and operator holds.

Expected areas include:
- handrail/services/worker.py
- handrail/pg/reconcile.py
- handrail/store/repository.py
- worker and integration tests

Never conflate a notification retry with a database mutation retry.

### 7.8 Encryption and key providers

Owns authenticated snapshot encryption, key metadata and customer KMS integration.

Expected areas include:
- handrail/crypto/envelope.py
- key-provider abstractions
- configuration
- sidecar schema
- rotation commands/runbooks
- security tests

Development local-key behavior must remain clearly separated from customer KMS behavior.

### 7.9 CLI, runtime and operations

Owns setup, migration, status, doctor, permissions, kill switch, audit verification, human operator Undo, hold inspection and safe support bundles.

Expected areas include:
- handrail/cli.py
- handrail/app.py
- runtime/worker supervision
- deployment files
- operator documentation

A service must not report healthy merely because the parent process is alive. Health must reflect the worker, Slack integration, database connectivity and critical background loops.

### 7.10 Reference agent

Owns the real customer-task interaction using MCP. It is a separate client and must not be coupled to the target database executor.

It needs a real provider adapter, strict task schema, bounded tool budget, timeouts, retry classification, idempotency and truthful terminal states.

Unit tests may use adapters/mocks. The product acceptance demonstration must use a real model invocation and the live product interfaces.

---

## 8. Connector and tool strategy

There are two distinct connector categories:

1. Connectors Codex uses to develop, inspect and verify Handrail.
2. Integrations Handrail exposes to customers at runtime.

Do not confuse them or install integrations merely because they are technically possible.

### 8.1 Codex development connectors

#### GitHub — required

Use for:
- Reading repository files and history.
- Inspecting branches and diffs.
- Listing and reviewing PRs.
- Checking workflow runs and test artifacts.
- Opening/updating issue and PR documentation.
- Posting review comments when requested.
- Creating branches and commits through the approved workflow.

Rules:
- Read the current branch and PR state before writing.
- Never assume a previous PR remains open or mergeable.
- Never merge unless explicitly approved.
- Never force-push or rewrite a shared branch without explicit approval.
- Link every qualification claim to the actual run or retained artifact.
- Treat GitHub status summaries as navigation; inspect logs for failed or skipped tests.

#### Local terminal and repository filesystem — required

Use for:
- Git status/log/diff.
- Python and uv.
- pytest.
- type checking and linting configured by the repository.
- Docker Compose.
- psql against disposable databases.
- local test scripts and artifacts.

The working directory is the write boundary. Do not run destructive commands outside it.

#### Docker / disposable PostgreSQL — required for database qualification

Use two isolated disposable PostgreSQL databases:
- target database representing customer business data,
- sidecar database representing Handrail operational state.

Use PostgreSQL 16 and 17 in CI. Local Docker may provide the same versions for development.

Never connect the test suite to production or a customer staging database. Test scripts must verify the expected database name/host and fail if the target is not marked disposable.

#### PostgreSQL documentation — recommended read-only reference

Use official PostgreSQL documentation when validating:
- transaction semantics,
- serializable isolation,
- predicate/phantom behavior,
- advisory locks,
- row locks,
- transaction ID lifecycle,
- pg_xact_status,
- grants and role membership,
- indexes and EXPLAIN plans.

Do not substitute model memory for the actual documentation or an integration test.

#### Python / package documentation — recommended read-only reference

Use official Python, pytest, Hypothesis, uv and library documentation when behavior depends on a version or API contract.

Pin dependencies according to project policy. Do not upgrade unrelated dependencies as part of a feature.

#### MCP documentation — recommended read-only reference

Use the official Model Context Protocol specifications and SDK documentation when changing transport, schemas, authentication or client behavior.

Verify compatibility against the actual SDK versions in the lockfile.

#### Slack API documentation — required for live Slack qualification

Use official Slack API documentation for:
- Socket Mode,
- interactive message payloads,
- signature verification,
- retry headers,
- rate limits,
- block/action payload limits,
- message updates and response acknowledgements.

Do not rely on a mock to establish callback, retry or signature behavior.

#### KMS documentation — required for the selected pilot provider

Select one provider based on the design partner's environment. Use that provider's official docs and SDK. Do not implement several vendors before customer need is established.

### 8.2 Optional development connectors

These are optional and must be justified by a concrete workflow:

- Context/documentation MCP for versioned technical references.
- Issue tracker connector if the team adopts Linear/Jira/GitHub Issues as its source of task ownership.
- Read-only customer ticket connector for reference-agent demonstrations, only if a real design partner requires it.
- Observability connector for a selected deployment environment.

Do not install duplicate systems that provide the same capability.

### 8.3 Codex MCP configuration and safety

Codex supports MCP servers through its configuration and CLI. The official docs describe local STDIO servers and remote Streamable HTTP servers, with bearer/OAuth options where supported.

Use:
- Read-only documentation MCP servers for external references.
- GitHub permissions that match the actual task.
- A dedicated Slack test workspace.
- A dedicated local/test database environment.
- Environment-variable or approved secret-manager injection for credentials.

Do not place tokens in committed .codex configuration, prompts, issue bodies or tool output.

Keep network access restricted by default. Request network access only for a concrete required action, such as dependency installation, documentation access or GitHub operations. Use the configured sandbox and approval prompts rather than bypassing them.

Official MCP reference: https://learn.chatgpt.com/docs/extend/mcp
Official Codex security reference: https://learn.chatgpt.com/docs/agent-approvals-security

### 8.4 Handrail customer-facing integrations

The first customer-facing integration set is intentionally small:

| Integration | MVP role | Boundary |
|---|---|---|
| MCP | Agent-to-Handrail interface. | Agent may discover, read, propose and poll; no approve, commit, raw SQL or Undo. |
| PostgreSQL | Customer target database. | One configured table per proposal, typed bounded UPDATE, least privilege. |
| PostgreSQL sidecar | Handrail journal and metadata. | Separate database; never claim atomic commit with target. |
| Slack | Human approval/rejection and human Undo request. | Authorized workspace/users, digest-bound actions, replay protection. |
| KMS | Snapshot key wrapping for customer data. | One selected provider first; rotation drill required. |
| CLI | Install, operate and recover. | Authenticated operator identity for sensitive actions. |

Ticketing systems such as Zendesk, Intercom, Jira or Salesforce are not mandatory first-release dependencies. Handrail can receive a ticket reference and relevant task context from the upstream agent/workflow.

Add a live ticketing connector only when a design partner demonstrates that the product cannot deliver its target workflow without it. Prefer read-only task/context retrieval at first. Do not add broad write permissions to ticketing systems.

Do not add a customer web dashboard in the first MVP. Slack is the review surface; CLI and health facilities are the operator surface.

### 8.5 Connector acceptance standard

For every connector, Codex must document:
- Owner and purpose.
- Transport and version.
- Authentication method.
- Required scopes/privileges.
- Secret storage and rotation.
- Network requirements.
- Timeout and retry behavior.
- Idempotency behavior.
- Failure modes.
- Audit fields.
- Local/mock tests.
- Live integration test.
- Disconnect/revocation procedure.

A connector is not complete because Codex added its config entry or a mock client.

---

## 9. Required Codex permissions and execution environment

Use the least privilege needed for the task.

### 9.1 Default development permissions

- Read repository files.
- Write only inside the active Handrail workspace or an assigned worktree.
- Execute local tests, formatting, linting and type checks.
- Start/stop the project's disposable Docker Compose services.
- Connect only to disposable test databases.
- Read Git history and branch state.
- Read GitHub workflow/PR information.

### 9.2 Actions requiring owner approval

- Network access when the current sandbox does not allow it.
- Installing a new dependency not already approved by project policy.
- Creating or modifying a remote branch/PR if not already authorized for the task.
- Sending messages to a real Slack workspace.
- Using KMS credentials or changing keys.
- Running migrations outside disposable databases.
- Any operation against a customer environment.
- Merging, releasing or publishing.

### 9.3 Never bypass the sandbox

Do not use YOLO, unrestricted host access or blanket approval bypasses to accelerate work. If a command needs broader permission, explain why and request the narrowest necessary access.

Official security reference: https://learn.chatgpt.com/docs/agent-approvals-security

---

## 10. Git and worktree rules

### 10.1 Branching

Use one feature branch per bounded requirement or coherent feature group.

Branch names should identify intent, for example:
- feat/g1-property-and-phantom-tests
- feat/g2-durable-operator-holds
- feat/kms-envelope-provider
- feat/configurable-approval-threshold
- feat/reference-agent-mcp-client
- feat/operator-undo-cli

Do not put unrelated fixes into the same branch.

### 10.2 Worktrees and parallel agents

Use separate worktrees when independent implementation tasks genuinely need parallel changes. Each worktree must have a clear file ownership boundary and branch.

For high-risk transaction code, keep one implementation owner. Parallel agents may inspect or write isolated tests, but the main agent integrates the result.

Do not let multiple agents push to the same branch or edit the same file set concurrently.

### 10.3 Before committing

- Check git status.
- Review the staged diff.
- Ensure no secrets, local .env files, database dumps or generated customer data are included.
- Run the relevant tests.
- Confirm docs reflect the actual behavior.
- Use focused commit messages.
- Record the commit SHA.

Never use destructive Git commands to make the workspace appear clean.

### 10.4 Pull requests

Every PR should contain:
- Requirement IDs.
- Problem and intended behavior.
- Design/implementation summary.
- State transitions and trust-boundary changes.
- Test commands and exact results.
- PostgreSQL versions and skip counts for integration runs.
- CI links and artifacts.
- Migration and rollback notes.
- Security implications.
- Known limitations.
- Reviewer checklist.

Do not merge merely because CI is green. High-risk changes need review of the code, tests and actual evidence.

---

## 11. Engineering standards

### 11.1 Code quality

- Prefer explicit types and narrow interfaces.
- Keep business policy in the policy/domain layer, not hidden in UI callbacks.
- Keep database mutations in the executor.
- Keep external I/O outside database transactions when possible.
- Use bounded timeouts and retry budgets.
- Make state transitions explicit and idempotent.
- Keep logs structured and free of secrets or row snapshots.
- Use stable identifiers and correlation IDs.
- Preserve clear error categories: invalid proposal, policy refusal, expiry, conflict, transient failure, known abort, known commit, unknown outcome.
- Do not silently coerce unsupported types.
- Avoid generic abstractions until more than one real implementation requires them.

### 11.2 Database engineering

For every SQL change, Codex must consider:
- query shape and index eligibility,
- locking behavior,
- transaction isolation,
- row membership changes,
- predicate/phantom behavior,
- triggers and foreign-key effects,
- default/generated values,
- NULL semantics,
- typed serialization round trips,
- row count enforcement,
- cancellation and timeout behavior,
- crash recovery and transaction status availability.

Test against the real supported PostgreSQL versions. SQLite substitutes are not valid evidence for PostgreSQL semantics.

### 11.3 Security engineering

Threat-model every new external input and authority boundary.

Consider:
- untrusted agent input,
- untrusted database text,
- malicious or malformed identifiers,
- agent token theft,
- principal confusion,
- Slack forged/replayed payloads,
- approver impersonation,
- requester self-approval,
- concurrent duplicate decisions,
- privilege escalation through role membership,
- secret exposure in logs/artifacts,
- KMS outage and key-version confusion,
- corrupted sidecar data,
- transaction status aging out,
- worker restart and duplicate claims,
- malicious or accidental changes after preview.

Security controls must be enforced server-side and in persistence transitions. A prompt, UI disable state or client-side check is not an authorization boundary.

### 11.4 Observability

For each meaningful operation, preserve:
- proposal ID,
- task/correlation ID,
- operation kind,
- actor principal,
- table identifier,
- state transition,
- target transaction ID where appropriate,
- preview digest,
- timing and outcome category,
- audit reference.

Never log plaintext secrets or the complete customer row image.

A healthy process must expose component health, not merely the liveness of the parent process.

---

## 12. Test strategy Codex must enforce

The test system is an executable statement of the product's safety contract.

### 12.1 Test layers

1. Static checks: formatting, linting, typing and import validation.
2. Unit tests: domain validation, policy, state transitions and serialization.
3. Adapter tests: MCP, Slack and KMS client contract behavior.
4. PostgreSQL integration tests: real target and sidecar databases.
5. Property tests: generated database-backed apply/Undo invariants.
6. Mutation tests: prove that safety checks are actually detected when removed.
7. Fault-injection tests: process death, connection loss, worker restart and sidecar outage.
8. Live staging acceptance: real model, HTTP MCP, Slack and disposable PostgreSQL.
9. Operational drills: KMS rotation, audit tamper, kill switch, unknown outcome and recovery.
10. Customer pilot: controlled staging workflow with measured outcomes.

### 12.2 Non-negotiable test rules

- No unexplained skip in a required CI qualification.
- A missing integration DSN must fail the required integration job.
- Record the exact command, commit, versions, result count and skip count.
- Do not use mocked databases to qualify executor behavior.
- Compare actual persisted database values, not only returned objects.
- For negative tests, assert the specific safety refusal.
- A mutation test only passes if the intended safety assertion fails.
- Run the clean implementation before and after mutation tests.
- Restore modified files even when a mutation run fails.
- Keep test data synthetic and disposable.
- Do not weaken tests or alter the expected behavior to get green CI without an approved requirement change.

### 12.3 Required MVP evidence from docs/mvp-baseline.md

| Requirement | Codex must deliver |
|---|---|
| R-01 / G0 | PostgreSQL 16/17 CI, zero skips and retained reports. Current G0 evidence exists on the qualification candidate branch; verify current branch/PR before relying on it. |
| R-02 / G0 | Indexed predicate plan and old-executor negative control that fails for the expected Seq Scan assertion. |
| R-03 / G1 | Bounded updates reject invalid identifiers, policy bypass, row-limit excess and primary-key mutation. |
| R-04 / G1 | Preview is non-mutating; apply uses the preview; explicit phantom-row test. |
| R-05 / G1 | At least 200 database-backed generated apply-then-Undo cases across supported values, NULLs, rows and types. |
| R-06 / G1 | All-or-nothing Undo; unrelated later edits preserved; relevant later edits cause full refusal. |
| R-07 / G1 | MUT-STALE and MUT-UNDO mutants fail their intended named assertions, not unrelated setup. |
| R-08 / G2 | Fifty complete fault-matrix iterations covering apply/Undo recovery, failures and restarts, with no double mutation or incorrect receipt. |
| R-09 / G2 | Persisted operator hold for unknown transaction outcome; no automatic replay after restart. |
| R-10 / G2 | Clean audit verification passes; one-byte tamper is detected with non-zero CLI exit. |
| R-11 / G2 | Kill switch blocks the next write after it reports closed; test in-flight behavior. |
| R-12 / G3 | Real agent reads/proposes/polls via authenticated HTTP MCP without database credentials or approval privileges. |
| R-13 / G3 | Digest-bound approvals; default two distinct authorized approvers; requester cannot self-approve; forged/replay/double/non-approver/expiry cases. |
| R-14 / G3 | Live expired, stale, Undo-conflict and kill-switch scenarios. |
| R-15 | KMS envelope wrapping, key rotation and old-snapshot read drill. |
| R-16 | Doctor passes correct database roles and rejects excess or missing grants. |
| R-17 | Cancellation ownership, state, retry and race tests. |
| R-18 | Authenticated operator CLI Undo using the same conflict-safe kernel. |
| R-19 | Install guide, operational runbooks, claims policy and staging readiness. |
| R-20 / P0 | Fifteen discovery conversations, one staging design partner, and measurement of supported-fix fit. |

### 12.4 Named live scenarios

Codex must retain expected and actual outcomes for:

- DEMO-GOLDEN: real supported task; proposal; two independent Slack approvals; exactly one apply; receipt/audit agreement; human Undo restores changed columns.
- DEMO-STALE: customer changes a relevant row while approval is pending; apply conflicts and does not mutate.
- DEMO-SELF: requester attempts approval; refused.
- DEMO-EXPIRED: expired proposal cannot execute.
- DEMO-UNDO-CONFLICT: relevant changed value has since been edited; complete Undo refused.
- DEMO-KILL: kill switch closed; write blocked and target unchanged.
- SLACK-FORGED: forged action rejected.
- SLACK-REPLAY: replayed action does not create a second approval or operation.
- SLACK-DOUBLE: repeated click is idempotently handled.
- SLACK-NONAPPROVER: unauthorized person refused.
- SLACK-EXPIRED: expired action refused.
- DOCTOR-EXTRA-WRITE: excessive grant detected.
- DOCTOR-MISSING-GRANT: missing required grant diagnosed.
- DOCTOR-WRONG-ROLE: wrong role or membership diagnosed.
- AUDIT-TAMPER: tampering identified.
- SWITCH-BLOCK: writes blocked after switch closure.

---

## 13. Work sequence for Codex

The implementation sequence is governed by docs/final-development-integration-plan.md and docs/mvp-baseline.md.

### Phase 0 — Verify and close G0 cleanly

Do:
- Re-read the current G0 branch and PR state.
- Inspect the index selection logic.
- Inspect PostgreSQL 16/17 job logs and retained reports.
- Verify zero skips.
- Verify the old-executor negative control failed for the expected reason.
- Keep the earlier foreign-key/CI PR separate until its relationship to the G0 branch is explicitly reconciled.
- Prepare a clean G0-to-main PR if one does not exist.

Done when:
- The candidate has the required evidence.
- Review is complete.
- Owner approves merge.
- The merge is actually confirmed.

A pushed branch is not a merged branch.

### Phase 1 — G1: prove preview, apply and Undo correctness

Implement:
- Phantom-row membership change regression.
- Database-backed property tests of at least 200 generated cases.
- Persisted-value comparisons before preview, after apply and after Undo.
- MUT-STALE and MUT-UNDO controls.
- Wider drift/rejection cases defined by the baseline.

Done when:
- Clean implementation passes on PostgreSQL 16 and 17.
- Mutants fail for the exact intended assertions.
- Preview makes no target mutation.
- Successful apply changes only intended rows/columns.
- Undo restores changed columns only and preserves unrelated edits.
- Conflicts never partially undo data.

### Phase 2 — G2: prove crash recovery and operator control

Implement:
- Fault-injection hooks in tests without exposing unsafe production controls.
- Apply and Undo recovery across each recorded boundary.
- Durable operator hold records.
- Operator holds list/show workflow.
- Worker restart and duplicate-claim protections.
- Outbox retry/dead-letter behavior.
- Kill-switch coordination and in-flight semantics.
- Audit tamper test.

Done when:
- 50 complete matrix iterations pass.
- Known committed outcomes reconcile to one correct receipt.
- Known aborted outcomes remain unapplied.
- Unknown outcomes remain held after restart.
- Outbox replay never re-executes target writes.
- Kill switch and audit tests pass.

### Phase 3 — Security, KMS and installation

Implement:
- KeyProvider interface.
- One KMS provider selected for the pilot.
- Envelope encryption and metadata.
- Rotation command and runbook.
- Doctor positive and negative database-role tests.
- Approval threshold config with default two, supported values one/two.
- Consistent threshold enforcement at every layer.

Done when:
- Old snapshots remain readable through a documented rotation drill.
- KMS failure blocks unsafe operations.
- Restricted role setup passes on the target hosting environment.
- Excess privileges fail with actionable diagnostics.
- One- and two-approver behavior is consistent.

### Phase 4 — G3: real agent and product integration

Implement:
- Separate reference-agent package/entry point.
- Real authenticated Streamable HTTP MCP client.
- Provider-neutral model adapter with one real provider for first qualification.
- Bounded agent state machine and tool budget.
- Explicit unavailable/running/pending/terminal status.
- Safe polling, retries and idempotency.
- Proposal cancellation once its server-side contract is complete.
- Live Slack and disposable PostgreSQL acceptance harness.

Done when:
- A real task is investigated by a real model.
- The agent only reads/proposes/polls.
- Humans approve through the real Slack app.
- Handrail applies one correct update.
- Agent reports the actual terminal result.
- Human Undo uses the real conditional path.
- Every scenario has retained evidence.

### Phase 5 — Human operator experience and pilot

Implement:
- Authenticated CLI Undo.
- Holds inspection.
- Status/health correctness.
- Redacted support bundle.
- Installation and configuration guide.
- Database permissions guide.
- Slack setup guide.
- Recovery, conflict, kill-switch, restore and key-rotation runbooks.
- Claims-policy checklist.

Done when:
- Another operator can install and run the staging deployment.
- Another operator can diagnose and resolve the documented safe cases.
- No production write is enabled by default.
- The design partner's staging pilot is authorized and bounded.

### Phase 6 — Production readiness

Do not enter this phase just because previous code tasks are complete.

Require:
- All R-01 through R-20 evidence.
- Security review and remediation.
- Customer-specific database grants.
- KMS rotation evidence.
- Backups and restore drill.
- Monitoring and alert ownership.
- Incident response and operator runbooks.
- Deployment and rollback plan.
- Explicit customer authorization.
- Explicit owner go/no-go.

No public production-readiness claim before those conditions pass.

---

## 14. Work package definition template

Codex should use this structure for each implementation task:

### Work package: [short name]

**Requirement IDs:**  
List R-xx references.

**Current state:**  
Describe what the code currently does, with file and symbol references.

**Problem:**  
Describe the concrete defect or missing behavior.

**Desired behavior:**  
Define observable behavior, not implementation aspirations.

**Non-goals:**  
State what must not change.

**Affected components:**  
List modules, data models, migrations, CLI/MCP/Slack surfaces and worker paths.

**State-machine impact:**  
List affected states, actors and transitions.

**Security impact:**  
List trust boundaries, authority changes, new inputs and sensitive data.

**Implementation plan:**  
Small ordered steps.

**Tests to add/change:**  
Name positive, negative, concurrency, retry, expiry, restart and integration cases as applicable.

**Commands and environment:**  
Exact reproducible commands and database versions.

**Acceptance evidence:**  
Expected test counts, zero-skip status, artifact and live-run requirements.

**Migration/rollback:**  
Schema migration and rollback/recovery plan.

**Completion report:**  
Changed files, commit SHA, tests, results, evidence links, known limitations and next requirement.

---

## 15. Standard prompts for Codex

### 15.1 Repository discovery

"Work read-only. Read AGENTS.md, docs/mvp-baseline.md and docs/final-development-integration-plan.md. Inspect the current branch, working tree and latest PR/CI state. Trace the implementation for [requirement]. Return current behavior, call graph, existing tests, missing acceptance evidence and the smallest safe implementation. Do not edit files."

### 15.2 Focused implementation

"Implement [requirement IDs] only. First inspect the actual implementation and tests. Write the failing regression test or reproduction before the fix. Preserve every MVP baseline invariant. Do not broaden scope or weaken existing tests. Implement the smallest complete vertical slice, run focused tests and PostgreSQL integration tests, inspect the final diff, update relevant docs and report exact evidence. Do not merge."

### 15.3 High-risk review using Ultra

"Use read-only subagents in parallel: one for authorization/security, one for PostgreSQL/transaction correctness, and one for test coverage/failure paths. Do not let reviewers edit implementation files. Wait for all reviewers. Consolidate findings with file/symbol references and severity. Verify each finding against source and tests. Then propose a single-owner implementation plan. Do not claim that reviewer agreement proves safety."

### 15.4 Independent review

"Review this diff against the stated requirement and Handrail MVP baseline. Do not change files. Look for authorization bypasses, stale-state gaps, race conditions, retry/replay defects, incorrect PostgreSQL assumptions, secret leakage, weakened tests, migration/rollback defects and inaccurate docs. Return only actionable findings, each with severity, exact file/line, failure scenario and required regression test. State explicitly if no findings were found, and list untested areas."

### 15.5 CI failure investigation

"Investigate this failed workflow using the actual job logs and artifacts. Do not guess from the summary. Identify the first meaningful failure, distinguish code from setup/environment failure, reproduce locally if possible, inspect database state for integration failures, make the smallest fix and rerun the exact job/test. Never add skips or weaken assertions to obtain green CI."

### 15.6 Release gate

"Perform a read-only release-gate review. Map every R-01 through R-20 requirement to current implementation and retained evidence. Mark each as PASS, FAIL, BLOCKED or NOT RUN. PASS requires direct evidence. Distinguish local, CI, disposable integration, staging and customer evidence. Identify all claims that are stronger than the evidence. Do not merge or release."

---

## 16. Required progress and completion reporting

Codex must report progress in durable engineering terms, not simulated agent activity.

For each substantial task, report:
- Task and requirement IDs.
- Current phase.
- What was inspected.
- What changed.
- Tests actually run.
- Exact test counts and skips.
- Database versions.
- CI/workflow IDs and artifacts.
- Commit and branch.
- PR URL/state if applicable.
- What remains open.
- Whether the result is implemented, locally tested, integration-tested, staging-qualified or production-qualified.

Use these states:

| State | Meaning |
|---|---|
| NOT STARTED | No implementation work recorded. |
| INVESTIGATED | Source and requirements inspected; no code change necessarily made. |
| PLANNED | Implementation and acceptance criteria written down. |
| IMPLEMENTED | Code exists; verification may still be incomplete. |
| UNIT TESTED | Relevant unit/adapter tests passed. |
| INTEGRATION TESTED | Required real disposable infrastructure tests passed. |
| CI QUALIFIED | Required CI matrix passed and artifacts retained. |
| STAGING QUALIFIED | Real staging integrations and scenarios passed. |
| CUSTOMER PILOT QUALIFIED | Controlled customer pilot accepted with evidence. |
| PRODUCTION QUALIFIED | All production gates and explicit authorization passed. |
| BLOCKED | A specific dependency/access/evidence gap prevents progress. |
| REJECTED | Requirement intentionally refused by policy or scope. |

Never collapse these into a generic "done" status.

---

## 17. Definition of done for Codex

A work package is done only when all applicable conditions are true:

- The requirement and intended behavior are explicit.
- The implementation is connected to the real application path.
- The change preserves the MVP boundary.
- Tests cover success, failure and relevant concurrency/recovery cases.
- Database behavior has been tested against the real supported PostgreSQL version where applicable.
- No required test was skipped.
- Static checks pass.
- The final diff has been reviewed.
- Security and permission impacts are recorded.
- Migrations and rollback are documented.
- Operator/customer docs are updated when behavior changes.
- Evidence and exact commands are retained.
- The branch and PR status are accurately reported.
- Remaining limitations are explicit.

A feature is not complete merely because:
- a module exists,
- a tool name appears in MCP,
- a Slack message can be mocked,
- a worker logs that it is active,
- a dashboard displays a status,
- an endpoint returns HTTP 200,
- a unit test passes,
- CI passes while required integration tests skip,
- or the model says it has completed the work.

---

## 18. Initial repository setup Codex should implement

The repository should provide durable guidance and reusable workflows.

### 18.1 Root AGENTS.md

Keep the root instruction file concise. It should:
- establish product source-of-truth precedence,
- prohibit scope expansion and unsafe operations,
- state the normal setup and test commands,
- require real PostgreSQL integration for database claims,
- require evidence-based reports,
- link to this operating specification.

### 18.2 Repository skills

Add focused reusable skills under .agents/skills/:

1. handrail-implementation
   - Requirement intake.
   - Call-graph inspection.
   - State-machine design.
   - Focused implementation.
   - Tests and docs.
   - Completion report.

2. handrail-security-review
   - Threat boundaries.
   - Agent/MCP authorization.
   - Slack identity, replay and approval.
   - SQL and database privileges.
   - concurrency, recovery and secrets.
   - Findings with reproducible scenarios.

3. handrail-postgres-qualification
   - Disposable database preflight.
   - PostgreSQL 16/17 integration tests.
   - EXPLAIN/index checks.
   - fault-injection matrix.
   - zero-skip report and retained artifacts.

4. handrail-release-gate
   - R-01 through R-20 evidence map.
   - test/CI/staging/customer evidence distinctions.
   - claims audit.
   - go/no-go output.

Each skill must be short enough to use, with scripts/references separated from its instructions. A skill is a repeatable workflow, not a second copy of the entire product specification.

### 18.3 Verification entry point

Implement the portable verify entry point defined in the development plan, ultimately:

- unit and adapter tests,
- required PostgreSQL integration tests,
- property tests,
- mutation tests,
- fault matrix,
- audit tamper test,
- kill-switch checks,
- evidence freshness checks,
- live-demo and rotation/doctor requirements where the release gate requires them.

The script must fail when mandatory DSNs or evidence are missing. It must never convert "not available" into "passed".

### 18.4 Keep docs synchronized

When behavior changes:
- update README for user-visible behavior,
- update MVP baseline only through an approved decision,
- update development plan and requirement status,
- update operator docs and migration notes,
- add/adjust tests,
- record evidence.

Do not let AGENTS.md become a large product encyclopedia. Point to the detailed docs.

---

## 19. Final operating principle

Use the model's reasoning, context and parallel investigation to accelerate engineering work. Do not outsource product judgment, authorization design or evidence standards to the model.

The correct operating pattern is:

**Codex investigates broadly, plans explicitly, implements narrowly, tests against reality, reviews independently, records evidence and reports honestly.**

Handrail should be built through small, complete, verifiable work packages. Every new capability must be connected to the real runtime, protected by server-side policy, covered by positive and negative tests, integrated with its actual connector, documented for operators and supported by retained evidence.

The goal is not the largest code change or the fastest green check. The goal is a trustworthy system that performs the intended operation once, refuses unsafe operations, explains what happened and gives humans control over the outcome.

## 20. Official Codex references

These are the current official references used to define model and harness behavior. Recheck them when the Codex client or selected model changes.

- Models and reasoning effort: https://learn.chatgpt.com/docs/models
- Subagents: https://learn.chatgpt.com/docs/agent-configuration/subagents
- AGENTS.md project instructions: https://learn.chatgpt.com/docs/agent-configuration/agents-md
- Codex customization, skills and MCP: https://learn.chatgpt.com/docs/customization/overview
- MCP setup: https://learn.chatgpt.com/docs/extend/mcp
- Sandbox and approvals: https://learn.chatgpt.com/docs/agent-approvals-security
- Non-interactive Codex execution: https://learn.chatgpt.com/docs/non-interactive-mode
- Codex as a platform: https://developers.openai.com/blog/codex-as-a-platform
