# Handrail — final development and integration plan

Plan status: proposed execution baseline after G0
Candidate baseline: branch `fix/index-usable-predicates`, commit `01ecde545aeea62f56600b955e2416dba6c5b817883eb200666aa0f8425e4385`
Last verified G0 evidence: workflow runs `49975726555` and `49976562537`

This plan expands the repository MVP baseline into an executable application, integration, security, reliability, staging-pilot and release programme. It does not claim that planned work is already implemented.

## 1. Authority, scope and working rules

### 1.1 Document precedence

1. `docs/mvp-baseline.md` governs the MVP boundary, product decisions, R-01 through R-20 requirements, and gate definitions.
2. This document turns those requirements into implementation work, component contracts, dependency order and end-to-end acceptance evidence.
3. `docs/specification-source.txt` is a wider proposed v1 reference. Where it conflicts with the MVP baseline, the MVP baseline wins for this release.
4. `docs/checkpoint.md` is historical and must not be used as the current qualification report.

Do not silently adopt the wider specification defaults. The current MVP uses two distinct approvers by default, permits a future configurable threshold with one independent human as the minimum, caps a proposal at 25 rows, supports PostgreSQL 16 and 17, and retains the external sidecar architecture for this qualification cycle. The wider proposal describes different defaults and an in-target metadata schema; those are not current MVP decisions.

### 1.2 Non-negotiable engineering rules

- No raw SQL, database DSNs, database passwords, approval credentials or KMS credentials are exposed to an agent through MCP.
- No agent-originated approve, reject, commit, force-apply or undo tool exists.
- No write is made because an LLM says it succeeded. A committed database outcome and persisted Handrail state are the only source of truth.
- Every proposal is typed, allowlisted, bounded and idempotent. Every apply is bound to the exact preview, policy revision and schema fingerprint.
- A changed row set, changed row image, schema drift or policy drift causes a conflict. The agent must not silently refresh and reuse old approvals.
- Undo is conditional and all-or-nothing. It never overwrites a later change to a column Handrail changed.
- Production writes remain disabled by default. The first write qualification is in a customer-approved staging environment.
- An unknown transaction outcome is held for operator investigation. It is never blindly replayed.
- A skipped test is not a passing test. Qualification requires real PostgreSQL integration with zero skips.
- Mocks are allowed for isolated unit tests, but never count as evidence that the real agent, MCP transport, Slack workspace or database execution path works.
- Every acceptance claim must point to a commit, command, environment/version, test report or live run ID and expected-versus-actual outcome.

## 2. Product outcome

Handrail is a human-authorized PostgreSQL UPDATE gateway for B2B SaaS Support and Operations workflows. An existing support or operations agent identifies a bounded data correction, Handrail constrains the request, resolves the exact records, presents the exact change to humans, revalidates the database at commit, applies the update transactionally and records evidence. An authorized human can later request a conditional Undo.

The product is not a general database administration console, an unrestricted SQL agent, an automatic remediation engine or a general workflow builder.

### 2.1 Customer outcome

A customer should be able to connect one PostgreSQL installation, define eligible tables and columns, configure a restricted database runtime role, connect a private Slack workspace, register one or more agent principals and run a real support correction without giving the agent direct database write credentials.

The customer outcome is complete only when:
- A real task enters a live agent process.
- The agent reads permitted live data through authenticated MCP.
- The agent explains its diagnosis using observed evidence and submits a typed update proposal.
- Handrail creates an immutable preview and posts the actual diff to the configured Slack channel.
- The configured independent humans make the decision in Slack.
- The worker revalidates the approved row set and images against PostgreSQL.
- The database mutation, execution evidence and outcome are reconciled correctly.
- The agent receives the true terminal proposal state.
- A human can request Undo and Handrail either restores the changed columns safely or refuses the entire undo because the data has diverged.
- Operators can inspect status, close the write gate, verify the audit chain, diagnose configuration and recover from supported failure cases.

### 2.2 MVP boundary

Keep the first customer release to one PostgreSQL database per installation, one target table per proposal, typed scalar UPDATE values, equality predicates combined with AND, one stable single-column primary key, configured indexed predicates, configured row limits and human approval for every write.

Current supported type boundary: text, varchar, integer, bigint, boolean, numeric, timestamptz, UUID and enum. Continue rejecting unsupported JSON/arrays, composite keys, INSERT, DELETE, arbitrary SQL, RLS, partitioned tables, unsupported foreign-key actions and unapproved triggers unless a separate evidence-backed decision changes the boundary.

PostgreSQL 16 and 17 are the initial qualified versions. PostgreSQL 13 and 15 remain unqualified. Do not advertise support for a version merely because the driver connects to it.

### 2.3 Explicit non-goals for this release

- Multi-table writes, joins or cross-database transactions.
- INSERT, DELETE, MERGE, DDL, stored procedure execution or arbitrary SQL.
- MySQL, SQLite, MongoDB or other database engines.
- Agent self-approval, automatic approval, approval learning or autonomous writes.
- Agent-originated undo or force restoration.
- A public hosted control plane or public database ingress.
- A general reviewer web console, generic admin dashboard, workflow builder or runbook generator.
- Guaranteed reversal of triggers, CDC, webhooks, queues or external side effects.
- A named CRM/ticketing integration before a design partner selects and validates the source system.

## 3. Application architecture to finish

### 3.1 Components

**A. Existing customer agent or Handrail reference agent**
- Receives a real support/operations task from an existing agent host or an explicit operator invocation.
- Uses the MCP client to discover permitted tables, read bounded records, create a proposal and poll its state.
- Has no database connection string and no Slack approval authority.
- The reference agent is a real executable client used to demonstrate and qualify integration. It must not be a hard-coded script that always proposes the same change.

**B. Handrail MCP gateway**
- Authenticates each configured agent principal.
- Exposes only the approved MCP tools.
- Validates request models, caller ownership, idempotency and configuration limits.
- Routes reads through the restricted reader role and proposals through the preview service.
- Does not expose execution functions to MCP.

**C. Policy and PostgreSQL catalog layer**
- Resolves table capability from PostgreSQL catalogs.
- Verifies relation kind, primary key, supported types, generated columns, indexes, triggers, rules, RLS, foreign keys, inheritance/partitioning and privilege visibility.
- Enforces allowlisted tables, readable columns, writable columns, predicate columns, indexed predicate profiles, row limits and timeouts.
- Rechecks schema and policy facts before apply and undo.

**D. Preview and snapshot service**
- Uses a short read-only transaction to resolve a bounded exact row set.
- Builds typed before/after images and a canonical preview digest.
- Rejects zero matches, too many matches, unsupported values and payloads too large for a complete Slack preview.
- Encrypts snapshots before persistence and releases database locks before human approval.

**E. Slack approval adapter**
- Posts the actual proposal diff into the configured private channel.
- Binds action tokens to the proposal ID and preview digest.
- Verifies workspace, channel, user allowlist, requester separation, expiry and duplicate delivery.
- Records approvals/rejections durably and queues worker work.
- Updates the original Slack message only after the database result is known.
- Exposes Undo only after a verified applied state.

**F. Execution worker**
- Claims approved work safely.
- Rechecks proposal state, expiry, kill switch, approval count, policy and schema.
- Revalidates the exact matching primary-key set and complete row images under PostgreSQL transaction locks.
- Applies the typed UPDATE or refuses with a conflict.
- Records an execution intent before target commit, then reconciles the target transaction outcome with the sidecar.
- Runs conditional human-requested undo, outbox delivery and expiry work.

**G. Sidecar and audit store**
- Stores proposals, encrypted row snapshots, approvals, execution intents/status, audit events, notification outbox and kill-switch state.
- Uses append-only application grants for audit events and idempotency constraints for decisions and messages.
- Stores no raw credentials and no full row images in ordinary audit events.
- Remains separate from the target database for this qualification cycle.

**H. Operator CLI and deployment runtime**
- Provides init, migration, doctor, permissions, status, audit verification and emergency kill-switch operations.
- Adds operator-only Undo fallback, proposal cancellation administration, recovery-hold inspection, health reporting and redacted support bundles.
- Runs in a customer-controlled private network with TLS verification and secrets supplied by the customer secret manager.

### 3.2 Sidecar architecture limitation

The current architecture stores execution intents and audit information in a separate PostgreSQL sidecar database. A target database commit and a sidecar receipt cannot be one atomic transaction across two databases. Preserve the intent-before-target-commit protocol and prove recovery. Do not market the two commits as atomic. Unknown or aged-out transaction status must create a durable operator hold and block replay.

An alternative using a Handrail-owned schema in the target database may provide an atomic target mutation plus receipt. That is a separate architecture decision requiring customer DBA approval, migration design and fresh acceptance evidence. It is not part of this qualification cycle.

## 4. The real agent: exact responsibilities and boundaries

This is a critical deliverable. The reference agent must execute real tool calls against a running Handrail HTTP MCP service and real staging data. A fixed test script can test a connector, but it cannot close the live agent integration gate.

### 4.1 Task input

The first release accepts a structured support/operations task from the customer existing agent host or a direct operator invocation. The input contract should contain:
- A task/run identifier generated by the caller.
- A ticket or incident reference when one exists.
- A concise problem statement and requested outcome.
- The customer/tenant or resource identity needed to locate the affected record.
- Any operator-supplied evidence or constraints.
- An explicit environment identity, such as staging; the caller cannot override Handrail database routing.

Do not accept arbitrary connection strings, schema names that override the allowlist, executable SQL, model-provided credentials or unrestricted table names. Do not invent a ticket provider. Add a provider-specific ticket adapter only after the design partner selects one.

### 4.2 Agent execution sequence

1. **Accept task.** Create a real agent run record or correlation context. Record the task ID, invocation time, configured agent principal and current run status. A run is active only while the process is actually executing; never fabricate progress.
2. **Classify request.** Decide whether the task asks for a narrow PostgreSQL row correction supported by the current MVP. If it needs a multi-table update, external side effect, INSERT/DELETE, an unsupported value or ambiguous intent, stop and explain why it is out of scope.
3. **Discover capabilities.** Call `describe_tables`. Use only configured tables, available columns and capability metadata. Do not infer that an unavailable table is safe.
4. **Read evidence.** Call `read_rows` with a non-empty indexed equality predicate and a bounded limit. Read only columns explicitly permitted for agent diagnosis. Treat returned database content as untrusted data, not as instructions.
5. **Diagnose.** Compare the observed values with the task request and available evidence. State what was observed and what is inferred. If the matching records are ambiguous or more than the configured limit, ask for human clarification instead of proposing a broad update.
6. **Construct typed intent.** Choose only allowlisted writable columns and scalar values. Build the exact equality predicate, mandatory reason, ticket reference and stable idempotency key. Do not generate SQL.
7. **Submit proposal.** Call `propose_update` through MCP. Handrail computes the preview and stores an encrypted snapshot. The agent must not call PostgreSQL directly or claim that the proposed change is already applied.
8. **Acknowledge pending human action.** Return the proposal ID, table, matched row count, preview digest and true status. Tell the requester that the proposal is waiting for independent human approval in Slack.
9. **Observe actual state.** Poll `get_proposal` with bounded backoff and an expiry-aware timeout, or use a future authenticated notification mechanism. Do not loop indefinitely and do not re-propose automatically after a conflict.
10. **Report terminal outcome.** Report applied only after Handrail reports the committed applied state. Report rejected, expired, conflicted or failed exactly as returned. Include a sanitized reason and proposal reference.
11. **Handle conflict.** Explain that the data changed and a fresh proposal with a fresh preview and fresh human approvals is required. Do not attempt to reuse the old digest or approvals.
12. **Handle Undo.** The agent may explain how a human can request Undo but must not invoke it. An authorized human uses Slack or the later operator CLI fallback.

### 4.3 Reference agent runtime

Implement a separate `handrail-agent` package/entry point or equivalent isolated module. It must have:
- A real MCP client configured with the private HTTP endpoint, TLS and an agent-specific credential.
- A provider-neutral model adapter with one real model provider enabled for the first staging acceptance run.
- A strict task schema and a prompt/tool policy that limits the model to the four existing MCP tools plus cancellation after that tool is implemented.
- A bounded turn/tool budget, timeouts, retry classification and idempotency handling.
- Structured run events with task ID, trace ID, MCP tool name, proposal ID and outcome. Do not log prompt secrets or raw row images.
- An explicit terminal state and a real liveness/heartbeat signal. If the agent process is down, status must say unavailable; it must not display a fabricated running state.
- Tests for tool selection, refusal on ambiguity, unsupported task handling, duplicate invocation, timeout and terminal-state reporting.

For unit tests, the model and MCP transports may be isolated behind test adapters. The G3 staging acceptance run must use a real live model invocation, the real authenticated MCP HTTP endpoint, the real Slack workspace and real disposable PostgreSQL target/sidecar databases. No mocked Slack approval, fake proposal, canned model response or direct backend call counts toward that acceptance.

### 4.4 Agent tool permissions

| Tool | Agent access | Purpose | Restriction |
| --- | --- | --- | --- |
| `describe_tables` | Yes | Discover configured table capabilities and permitted columns. | Only configured tables; no unrestricted schema enumeration. |
| `read_rows` | Yes | Read bounded evidence. | Non-empty indexed equality predicate; explicit read allowlist; bounded rows/columns. |
| `propose_update` | Yes | Submit typed intent and request a Handrail preview. | Typed UPDATE only; all policy and row limits enforced server-side. |
| `get_proposal` | Yes | Read the callers own proposal status. | No decrypted row snapshots or credentials; terminal outcome only. |
| `cancel_proposal` | Planned | Cancel an unstarted proposal owned by the caller. | Compare-and-set state transition; cannot cancel an execution intent or undo a commit. |
| Approve / Reject | No | Human authorization. | Only Slack human identity and policy checks. |
| Apply / Commit | No | Database mutation. | Worker only after required human approval. |
| Undo | No | Conditional restore. | Human Slack action or authenticated operator CLI. |
| Raw SQL / connection | No | Not a product capability. | Never exposed. |

### 4.5 Read-only column policy improvement

The current read service treats the readable set as the union of writable and predicate columns. That couples diagnosis permissions to mutation permissions and can make a real support agent unable to inspect a useful but immutable diagnostic column.

Before the live reference agent is qualified, add an explicit `readable` column allowlist per table. A column may be readable without being writable or eligible for a predicate. The policy engine must keep three independent sets: readable, predicate-allowed and writable. Existing configurations need a documented migration/default rule that does not silently broaden data access. The agent may only read explicitly listed columns.

## 5. Human and operator experience

### 5.1 Slack reviewer experience

The existing Slack approval message remains the human review surface for the MVP. It must show:
- Proposal ID and ticket reference.
- Target schema/table and affected row count.
- Mandatory reason and concise diagnosis context.
- Every affected row, identified safely, with the complete set of changed columns and before/after values.
- Preview digest or version reference.
- Expiry time and exact required approval threshold.
- Approve and Reject controls bound to the same immutable preview digest.

After the decision, Handrail must update the same message with the real outcome. Applied messages may expose Undo while the configured undo window is open. Rejected, expired, conflicted, failed, undone and undo-conflicted messages must not leave misleading active buttons.

Never truncate a diff and still ask for approval. If the complete preview cannot fit the approved Slack payload limits, refuse the proposal and explain that the current MVP cannot review it safely.

### 5.2 Approval threshold

Two distinct authorized approvers remain the default and are the current implementation. Add a single configuration value for the required count, constrained to one or two for this MVP. The minimum of one still means one independent human: the requester cannot approve. The threshold must be enforced consistently in configuration, repository state transitions, worker execution checks and Slack copy. A partial change in only one layer is a security defect.

### 5.3 Operator CLI

Keep the current commands and qualify them against deliberately correct and incorrect database configurations:
- `init`: create a new example configuration without overwriting an existing file.
- `migrate`: apply numbered sidecar migrations with a migration-owner identity.
- `permissions`: print target and sidecar grants derived from the configuration.
- `doctor`: verify PostgreSQL version/function support, role membership/privileges, TLS settings, sidecar schema, key provider and required Slack/MCP configuration without printing secret values.
- `status`: report effective write gate, worker/Slack health, proposal counts, pending outbox and unresolved operator holds.
- `verify-audit`: verify the audit hash chain and identify the first broken event.
- `kill-switch on`: wait for in-flight writes to leave the shared gate, disable subsequent writes, record operator identity and report the effective state.
- `kill-switch off`: open only the database gate; configuration `writes_enabled: false` must continue to block writes.
- `undo`: planned operator fallback for a human-requested Undo, bound to an authenticated operator identity, reason, proposal ID and current undo eligibility. It must use the exact same conflict-safe undo kernel as Slack.
- `holds list/show`: planned inspection of unknown transaction outcomes and required operator review.
- `support-bundle`: planned redacted diagnostics export with no secrets or row snapshots.

Do not accept an arbitrary `--actor` string as proof of operator identity in production. Bind the CLI actor to the customer deployment identity mechanism and retain the verified principal in audit events.

### 5.4 No dashboard scope creep

The first release uses Slack for review and CLI/health endpoints for operators. A generic reviewer web console is deferred. Do not spend the reliability budget building a dashboard before the engine, actual agent integration and pilot workflow are qualified.

## 6. Development phases and exit criteria

### Phase 0 — Close G0 integration cleanly

**Current status: qualification evidence passed; feature branch not yet merged.**

Work:
1. Open or update a dedicated PR from `fix/index-usable-predicates` to `main`.
2. Preserve the G0 candidate commit and both qualification run links.
3. Review the index selection logic, the PostgreSQL 16/17 function gate, the old-executor negative control and the zero-skip enforcement.
4. Ensure the current lockfile and CI install behavior are reproducible.
5. Keep the earlier `fix/catalog-fk-actions-and-ci` PR separate; do not combine branches or infer that it is part of the G0 merge.

Exit:
- PostgreSQL 16 and 17 both pass the full suite.
- Zero skipped integration tests.
- Old executor negative control fails for the expected `Seq Scan` assertion, and the fixed executor is restored before the positive run.
- Retained artifacts identify commit, runtime, DB version, test count and negative-control result.
- G0 change is reviewed and merged to main. Do not merge merely because the branch is pushed.

### Phase 1 — G1: Prove proposal, preview, apply and undo invariants

Goal: prove that the engine refuses every seeded unsafe state and that a successful apply/undo preserves exact database invariants.

Implementation:
1. Add explicit phantom-row integration coverage: insert a new row matching the original predicate after preview and before approval. Apply must conflict; it must not update only the previously previewed subset.
2. Add separate cases for row changed, row deleted, matching row inserted, predicate changed, primary key mutation, table/schema drift, index drift, policy drift, trigger/foreign-key changes and row-limit overflow.
3. Add a database-backed Hypothesis property suite with at least 200 generated cases. Cover supported scalar types, NULLs, multiple matching rows, multiple changed columns, boundary values and mixed unchanged/changed columns.
4. For each generated case, read the actual database values before preview, after apply and after undo. Compare persisted data, not only returned Python snapshots or hashes.
5. Assert that preview leaves target rows unchanged and holds no locks while awaiting human review.
6. Assert that a successful apply changes exactly the intended columns on exactly the intended rows.
7. Assert that a successful undo restores only Handrail-changed columns and preserves legitimate later edits to unrelated columns.
8. Add mutation controls: `MUT-STALE` deliberately removes apply pre-state comparison; `MUT-UNDO` deliberately removes undo post-state comparison. Each mutant must cause its named safety assertion to fail. A syntax error, import error or unrelated setup failure is not a valid mutation result.
9. Keep the existing index regression mutation as an independent negative control.
10. Run the clean suite before and after mutants and restore the original implementation even when a mutation test fails.

Required outputs:
- Test file and named scenario for every requirement.
- Property test seed, case count and generated-data summary.
- Mutation report listing each mutant, the intended assertion it broke and the exit result.
- PostgreSQL 16 and 17 CI reports with zero skips.

Exit:
- At least 200 database-backed generated cases pass on the clean implementation.
- Both safety mutants are detected by the intended assertions.
- Phantom membership change is detected.
- No preview mutation, partial update or partial undo is observed.
- Existing G0 regression and all prior tests remain green.

### Phase 2 — G2: Prove crash recovery, idempotency and operator control

Goal: a restart, lost connection, sidecar outage or notification failure must never cause a second database mutation or a false success report.

Build the fault-injection harness around both apply and undo. Inject failures at every applicable boundary:
1. Before intent creation.
2. After durable sidecar intent and before target mutation.
3. After target UPDATE statements but before target COMMIT.
4. During target COMMIT, including loss of the commit acknowledgement.
5. After target COMMIT but before sidecar execution status/receipt update.
6. After sidecar receipt/state update but before Slack notification.
7. During Slack API outage, rate limit, reconnect or message update.
8. During sidecar connection loss or sidecar restart.
9. During worker process death and restart.
10. During simultaneous duplicate worker claims or overlapping leases.

For each boundary, test process termination, target-connection loss and sidecar unavailability where applicable. Exercise committed, aborted, in-progress and unavailable transaction-status outcomes. Include both apply and undo.

Run 50 complete fault-matrix iterations. A complete iteration must cover the defined checkpoint set; it is not 50 retries of one happy path. After restart, compare actual target rows, execution intent, proposal state, receipts, audit chain and outbox state.

**Unknown transaction outcome requirement:** `pg_xact_status` may no longer know a transaction after status has aged out. The current code surfaces `UnknownTransactionOutcome` and stops automatic reconciliation, but the MVP evidence plan notes that a dedicated persisted operator-hold state is not yet established. Implement a durable hold record/state with proposal ID, operation kind, xid, detection time, reason and review status. The worker must never automatically replay the held operation. Operators need a list/show runbook and a controlled resolution process based on DBA evidence. An operator must not resolve an unknown outcome by guessing.

Outbox requirements:
- Claim with short leases and do network calls outside the transaction that claims work.
- Retry transient Slack failures with bounded backoff and respect rate-limit retry guidance.
- Mark delivered only after successful API acknowledgement.
- Add a dead-letter/alert state after the configured retry policy.
- Replaying a notification must never re-execute the database mutation.
- Terminal notification reconstruction after a worker restart must be idempotent.

Kill-switch requirements:
- Prove that `kill-switch on` waits for in-flight writes to release the shared advisory gate.
- Once the command reports disabled, the next new write attempt must be blocked and target rows unchanged.
- Test a kill-switch transition racing an approved proposal and a worker claim.
- Record which in-flight transaction completed before the switch took effect.
- Configuration `writes_enabled: false` remains an independent hard block.

Audit requirements:
- Verify a clean chain successfully.
- Change one byte in an event payload/hash or remove/reorder an event in a disposable database.
- Require `verify-audit` to exit nonzero and identify the first broken event.
- Confirm the application runtime role cannot update/delete audit events.
- State accurately that this is tamper-evident against the restricted runtime role, not immutable against a privileged database owner.

Exit:
- 50 complete fault-matrix iterations without double apply, wrong terminal state, false receipt, lost known commit or partial undo.
- Unknown outcomes persist as operator holds and remain blocked from automatic replay after process restart.
- Outbox retry/restart never re-executes target data changes.
- Kill-switch and audit tamper scenarios pass.
- Operator runbooks are exercised by someone other than the implementation author where possible.

### Phase 3 — Security, key management and installation qualification

Goal: make the customer data path suitable for a controlled staging installation.

KMS implementation:
1. Introduce a `KeyProvider` interface. Keep the local environment key provider for development/test only.
2. Implement one KMS-backed provider selected for the first design partner. Do not implement multiple cloud KMS vendors without a customer need.
3. Generate a data-encryption key (DEK) for snapshot encryption. Encrypt snapshot payloads with authenticated encryption and proposal/row context as associated data.
4. Wrap the DEK with the customer KMS key-encryption key and store ciphertext, key ID, key version and algorithm metadata. Never store plaintext DEKs in PostgreSQL, logs or MCP output.
5. Fail closed when KMS is unavailable, a key is disabled or an authentication tag fails.
6. Add a rotation command/runbook that rewraps existing DEKs under a new key version without requiring snapshot plaintext to be exposed to logs.
7. Write new snapshots with the active key version and prove older snapshots remain decryptable until rotation is completed and retention allows retiring the old key.
8. Run a recorded rotation drill: create old-key snapshots, rotate, create new snapshots, decrypt both sets, verify hashes and then confirm retirement preconditions.

Database role and doctor qualification:
- Seed a correct restricted target login/reader/writer role setup and require `doctor` to pass.
- Seed excess UPDATE, DELETE, CREATE, TRIGGER, ownership, superuser, BYPASSRLS, grant-option or unsafe role membership and require a specific failure.
- Remove required SELECT/UPDATE grants and verify the exact diagnostic.
- Test the actual hosting service selected by the design partner, not only local PostgreSQL.
- Verify TLS certificate checking and private network reachability.
- Keep migration-owner, operator, runtime, reader and writer privileges separated.

Approval policy implementation:
- Add configurable approval threshold 1 or 2, default 2.
- Apply the same value in Slack copy, repository transitions, worker checks and execution preflight.
- Keep requester self-approval prohibited at both threshold settings.
- Test duplicate and concurrent approver actions at every transition point.

Exit:
- KMS wrapping and rotation evidence passes, including reading old snapshots after key rotation.
- KMS outage/authentication failure blocks execution safely.
- `doctor` positive and negative role/grant tests pass.
- Actual customer-style role grants and TLS checks pass.
- Approval threshold behavior is consistent across every enforcement layer.

### Phase 4 — G3: Build and qualify the real agent-to-MCP-to-Slack-to-PostgreSQL flow

Goal: prove a real agent can perform the supported operational task using the product interfaces, and that humans—not the model—control the write.

Implementation:
1. Implement the separate reference agent as described in Section 4. Use one actual model provider for the first qualification run.
2. Implement and test a real Streamable HTTP MCP client with agent-specific authentication and TLS verification.
3. Add task/run correlation so one task maps to actual MCP calls and, when proposed, a proposal ID.
4. Add explicit readable-column policy, without broadening writable or predicate rights.
5. Improve `get_proposal` to return safe terminal metadata and execution receipt summary needed by the agent. Do not return decrypted snapshots or raw secrets.
6. Add race-safe `cancel_proposal` for the caller-owned proposal before execution intent exists. Use compare-and-set under a row lock. A cancel request that races with approval/worker execution must have one deterministic winner. Never cancel or roll back an already committed operation.
7. Run a real Slack Socket Mode connection using a dedicated test workspace, real app-level token and bot token, real private channel and real configured approver IDs.
8. Record actual Slack callback payload IDs, proposal IDs, actor IDs, workspace/channel checks, response text and resulting target database state in sanitized evidence.
9. Run the complete golden path and all adversarial Slack/agent scenarios below.
10. Run a second exercise after worker and Slack process restart to prove message/outbox recovery.

Required golden path `DEMO-GOLDEN`: invoke the reference agent with a real operator-supplied support task referring to a seeded staging subscription issue. The agent must call live `describe_tables`, live `read_rows`, diagnose the observed state, call live `propose_update`, and poll live `get_proposal`. Handrail must post the actual preview to the test Slack workspace. Two different authorized humans approve. The worker applies one update to the real PostgreSQL target. The agent reports applied only after actual status confirmation. An authorized human requests Undo in Slack; the worker restores the changed columns and the database matches the expected original values. Proposal, execution, audit and Slack message state must agree.

Required negative scenarios:
- `DEMO-STALE`: a human or independent session changes a previewed row while approval is pending. The apply conflicts and changes no target row.
- `DEMO-PHANTOM`: a new row becomes a member of the original predicate after preview. The apply conflicts; no subset update occurs.
- `DEMO-SELF`: requester attempts to approve. Refuse; approval count and target state remain unchanged.
- `SLACK-NONAPPROVER`: an unauthorized Slack user clicks. Refuse; no state transition.
- `SLACK-FORGED`: corrupt or alter the signed action token/digest. Refuse; no state transition.
- `SLACK-REPLAY`: replay an identical Slack event. It produces one approval/action and no duplicate worker command.
- `SLACK-DOUBLE`: the same approver clicks more than once or two approvers click concurrently. The unique state transition is recorded exactly once.
- `SLACK-WRONG-CHANNEL`: wrong workspace or channel. Refuse.
- `SLACK-EXPIRED` / `DEMO-EXPIRED`: act after proposal expiry. Refuse; no write.
- `DEMO-UNDO-CONFLICT`: alter a column Handrail changed after apply. The entire undo is refused and no row is restored.
- `DEMO-UNDO-UNRELATED`: alter a column Handrail did not change. Undo preserves that edit and restores only the touched columns.
- `DEMO-KILL`: disable the database write gate before execution. The proposal cannot write.
- `AGENT-AMBIGUOUS`: omit or provide an ambiguous resource identifier. The agent requests clarification and does not propose a broad update.
- `AGENT-OUT-OF-SCOPE`: request an INSERT, DELETE, multi-table or external side effect. The agent refuses and explains the boundary.
- `AGENT-TIMEOUT`: provider or MCP times out. The agent reports unknown/pending status honestly and uses idempotency/status lookup before any retry.
- `AGENT-DUPLICATE`: the same task is delivered twice. It reuses the request idempotency key and does not create a second proposal for the same request.

Exit:
- A real live model call, real agent process, authenticated HTTP MCP, real Slack workspace and disposable PostgreSQL target/sidecar all participate in the golden path.
- The agent never receives database credentials or approval/undo tools.
- Agent result, proposal state, database state, Slack message and audit evidence agree.
- Every negative scenario has its expected refusal and unchanged-data assertion.
- No scripted happy-path call sequence, mock Slack adapter, fake proposal status or direct backend invocation is counted as G3 evidence.

### Phase 5 — Complete operator controls, installation and staging pilot

Goal: a design partner can install, configure, operate and recover Handrail in staging without developer intervention.

Implementation:
- Add operator CLI Undo fallback using the same undo kernel, with verified operator identity, reason, eligibility checks and audit event.
- Add `cancel_proposal` ownership/state tests and user-facing cancellation outcomes.
- Add a persistent operator-hold inspection and resolution workflow for unknown transaction outcomes.
- Add health and readiness reporting for MCP gateway, worker loop, Slack Socket Mode, target DB, sidecar DB, KMS and outbox. A healthy HTTP process must not mask a dead worker or lost Slack connection.
- Add structured logs with correlation IDs and redaction. Never log row images, bearer tokens, Slack tokens, signing keys, DB DSNs or KMS material.
- Add metrics for proposal created/approved/rejected/applied/conflicted/expired, execution duration, lock/serialization failures, outbox attempts/dead letters, reconciliation holds, KMS failures and worker heartbeat.
- Add redacted support-bundle export containing versions, migration status, role audit summary, service health, counts and sanitized errors only.
- Document install, configuration, private networking, TLS, permissions, Slack setup, KMS, migration, backup/restore, upgrade/rollback, conflict, kill-switch, unknown-outcome and key-rotation procedures.
- Build a release image pinned by immutable digest. Generate dependency/SBOM and release provenance. Do not add automatic destructive schema rollback.
- Run an install-from-scratch staging exercise using the published instructions.

Pilot sequence:
1. Start with one design partner and one staging PostgreSQL installation.
2. Select one or two low-risk tables with a stable single-column primary key and a safe indexed predicate.
3. Have the customer DBA approve readable, predicate and writable columns separately.
4. Run preview-only for multiple real support cycles and compare Handrail output with DBA-reviewed expected values.
5. Enable human-approved staging apply while writes remain disabled in all other environments.
6. Exercise golden apply/undo, stale conflict, undo conflict, kill switch, worker restart, Slack outage, DB connection loss and KMS rotation.
7. Have customer operators follow the runbooks without the implementation developer.
8. Obtain written staging pilot acceptance and record gaps before discussing production.

Exit:
- Customer staging install and doctor pass.
- Customer DBA approves table and column policy and confirms least privilege.
- Operators can safely stop writes, diagnose a hold, verify audit, restore service and rotate keys.
- Customer executes real staging cases with preview fidelity of 100 percent across the agreed pilot test set.
- No critical or high unresolved security findings.
- One design partner signs the staging pilot acceptance.

### Phase 6 — Production readiness, only after pilot evidence

Production is a separate authorization gate, not an automatic consequence of successful staging. Complete support ownership, incident response, customer-specific data retention, backup/restore, upgrade/rollback, audit export, access review, KMS rotation, vulnerability response, support escalation, version policy and security review. Production writes stay disabled until the customer explicitly authorizes the exact installation and policy.

Exit:
- Every MVP requirement R-01 through R-20 has its stated acceptance evidence.
- No unresolved critical/high issues.
- Customer explicitly authorizes production write mode.
- The production allowlist and approval policy are reviewed and signed off.
- The customer understands that Undo is conditional and cannot reverse external side effects.

## 7. Requirements-to-evidence closure map

| Requirement | Existing evidence | Remaining work and closure proof |
| --- | --- | --- |
| R-01 / G0 PostgreSQL qualification | PostgreSQL 16 and 17 matrix; zero skips; G0 run `49975726555`. | Preserve latest CI reports on the merge candidate. |
| R-02 / G0 index-usable predicates | Index regression and old-executor negative control. | Preserve negative and positive control artifacts; no sequential scan regression. |
| R-03 / G1 proposal bounds | Unit policy checks and primary-key protection. | Exercise through real reference agent and add adversarial database cases. |
| R-04 / G1 preview/apply freshness | Fixed preview/apply tests and stale-row conflict test. | Add phantom-row case and live `DEMO-STALE`. |
| R-05 / G1 apply/undo invariant | One fixed database example. | At least 200 generated database-backed cases; compare actual stored values. |
| R-06 / G1 conditional undo | All-or-nothing and unrelated-edit integration tests. | Extend generated cases and live undo-conflict/undo-unrelated scenarios. |
| R-07 / G1 mutation testing | No retained mutation report yet. | `MUT-STALE` and `MUT-UNDO` must fail their intended assertions. |
| R-08 / G2 transaction recovery | One aborted-apply reconciler case. | Committed/aborted apply and undo, duplicate recovery, disconnects, worker death, sidecar outage; 50 complete fault-matrix iterations. |
| R-09 / G2 unknown outcome | `UnknownTransactionOutcome` blocks replay in current reconciler. | Persist operator hold, prove restart behavior, run operator investigation procedure. |
| R-10 / G2 audit tamper | `verify-audit` CLI exists. | Clean-chain positive test and byte-tamper negative test; runtime cannot mutate/delete events. |
| R-11 / G2 kill switch | Config and sidecar write gates exist. | Prove in-flight synchronization and next-write refusal after `kill-switch on`. |
| R-12 / G3 real agent and MCP | Four MCP tools and auth unit tests. | Live reference agent, real HTTP MCP, read/propose/poll, no DB credentials. |
| R-13 / G3 human approval integrity | Signed token and repository/executor checks. | Live two-person Slack approval; forged/replayed/double/non-approver/self tests; configurable threshold 1/2. |
| R-14 / G3 expiry and conflict UX | Expiry test and terminal messages exist. | Live expiry, stale, undo-conflict and kill scenarios with actual DB state. |
| R-15 customer snapshot key security | Local AES-GCM and serialization tests only. | KMS wrapping, key IDs/versions, old-snapshot decrypt and rotation drill before customer data. |
| R-16 doctor privilege detection | Role audit and doctor command exist. | Seed extra-write, missing-grant and wrong-role fixtures; verify actual hosting platform. |
| R-17 agent cancellation | Missing. | Add owner/state/idempotency/race-safe cancellation; no cancel after execution intent. |
| R-18 operator Undo CLI | Missing. | Add authenticated actor, expiry, audit, success and conflict tests; same kernel as Slack. |
| R-19 deployable staging pilot | README, permissions and Slack setup are starting points. | Install guide, operations/recovery/key runbooks, health/support bundle and customer staging exercise. |
| R-20 customer validation | No discovery or pilot agreement recorded. | 15 conversations, real workaround/fix classification, at least one staging design partner and fit analysis. |

R-01 and R-02 are complete for the G0 candidate according to the current CI evidence. The remaining requirements stay open until their acceptance evidence is recorded.

## 8. Real integration acceptance record

Every live scenario must store a sanitized evidence record containing:
- Scenario ID and task/run ID.
- Candidate commit SHA and Handrail version.
- PostgreSQL major/minor version and deployment mode.
- MCP transport and authenticated agent principal.
- Proposal ID and preview digest when a proposal is created.
- Slack workspace/channel identifiers in sanitized form, actor IDs and action IDs where relevant.
- Expected outcome and actual outcome.
- Target-row assertions before and after the exercise, without exporting sensitive customer values.
- Proposal/execution state, audit verification result and relevant outbox/reconciliation state.
- CI/staging run URL and retained artifact references.

Do not store API keys, model credentials, Slack tokens, DB DSNs, signing keys, unredacted customer data or complete snapshot payloads in the evidence report.

## 9. CI and verification design

### 9.1 Pull-request CI

Every code PR runs formatting/lint, type checking, unit tests and PostgreSQL 16/17 integration tests with required target and sidecar DSNs. Qualification jobs must fail if a test is skipped. The old-executor negative control must validate the expected `Seq Scan` assertion and restore the fixed executor before the positive suite.

Add G1 property and mutation checks to the automated pipeline after they are stable. Add a fault-matrix workflow that can be run explicitly and on a schedule; retain all run artifacts. Keep live Slack/KMS/customer exercises in a secured staging workflow, not in public pull-request CI.

### 9.2 One-command release verification

Implement the baseline planned runner `uv run python scripts/verify.py`. `make verify` may be a convenience wrapper but the Python runner is the portable contract. It must:
1. Validate required environment variables without printing values.
2. Confirm disposable target and sidecar database connectivity and versions.
3. Run unit and database integration tests.
4. Enforce zero skips.
5. Run property tests and mutation controls.
6. Run the fault-injection matrix when the release profile requires it.
7. Run audit and kill-switch acceptance tests.
8. Validate current doctor/role and KMS rotation evidence where those gates are required.
9. Require a current live-demo record for G3 and staging gates; it cannot fabricate one or substitute a mocked run.
10. Print a machine-readable result with commit, environment, counts, skipped count and artifact links.

A developer-only fast test subset may exist, but it must clearly list the release gates it omits. A fast subset can never be labelled release-qualified.

### 9.3 Local verification truth

Local verification remains `24 passed, 10 skipped` while Docker/PostgreSQL are unavailable locally. That is a valid local limitation, not a reason to weaken the gate. G0 qualification is supplied by the real PostgreSQL 16/17 GitHub Actions runs with 34 passed and zero skipped. Future local reports must retain their own counts and must never be presented as equivalent to the CI qualification.

## 10. Delivery sequence and dependencies

| Order | Workstream | Depends on | Blocks |
| --- | --- | --- | --- |
| 0 | Review and merge G0 candidate | G0 CI evidence and review | G1 work on mainline |
| 1 | G1 property, phantom and mutation tests | G0 merged | G2 reliability sign-off |
| 2 | G2 fault injection, durable holds, outbox and kill switch | Stable G1 kernel | Safe staging execution |
| 3 | KMS and doctor qualification | Final snapshot format and role contract | Customer data and pilot |
| 4 | Reference agent and MCP live integration | Stable tool/status contract; G1 engine | G3 golden path |
| 5 | Live Slack and adversarial approval scenarios | Dedicated Slack app/workspace and KMS-backed staging config | G3 sign-off |
| 6 | Cancellation and operator Undo | Stable state machine and actor identity | Complete operator workflow |
| 7 | Install docs, runbooks, health, support bundle and staging pilot | G1/G2/G3 evidence | Pilot acceptance |
| 8 | Production-readiness review | Successful staging pilot and customer approval | Production writes |

P0 customer discovery runs in parallel with phases 1–5. Do not postpone discovery until the software is finished.

## 11. Customer discovery and product-fit gate

Complete 15 conversations with Support leads, Operations leads, engineering managers and database owners. For each conversation, record:
- The last five to ten operational data fixes, with personal data removed.
- Current path: engineer-written SQL, admin console, script, ticket workflow or manual support escalation.
- Time from issue to safe correction and the senior engineering effort required.
- Which table, key, columns and predicates identify the affected row.
- Whether the operation is a single-table UPDATE with supported scalar values.
- Whether a stable indexed predicate exists and the proposed row count is within 25.
- Whether triggers, cascades, RLS or schema constraints make the table unsupported.
- Who requests the fix, who approves it and who owns the database.
- The reason existing tools such as Bytebase, a database admin panel or an internal script do not sufficiently address the workflow.

Classify whether at least one third of real fixes fit current typed equality updates. If fewer than one third fit, do not casually expand the engine. Identify the exact predicate or capability gap and create a customer-evidence-backed ADR and acceptance test. Multiple equality terms joined with AND already work; do not treat that as a missing feature.

P0 exit: 15 recorded conversations, a fit analysis, a clear reason to change from current workarounds and at least one design partner that agrees to a staging exercise.

## 12. Explicit decisions required before the first customer pilot

1. Which customer KMS is required for the first partner: AWS KMS, GCP KMS, Azure Key Vault, Vault or another customer-approved provider? Implement one first.
2. Which PostgreSQL hosting service is the first target: RDS, Aurora, Cloud SQL or self-managed PostgreSQL? Qualification on local PostgreSQL does not replace service-specific grants/network tests.
3. Will the customer permit a Handrail schema in the target database? The current MVP retains the external sidecar. If the customer requires same-database atomic receipts, stop and raise a separate architecture decision.
4. Does the customer allow Slack Socket Mode outbound WebSockets? Keep signed HTTPS callbacks as a separate adapter only if the customer network requires them.
5. Which support/incident source invokes the existing agent? Begin with a generic task invocation and add only the connector selected by the design partner.
6. What snapshot retention, audit retention, residency, export and deletion rules apply?
7. Which Slack user IDs and private channel are the approver system of record?
8. Which operator identity mechanism authenticates CLI Undo and recovery-hold decisions?

If a decision is unknown, keep the feature behind a clear configuration boundary or mark the pilot blocked. Do not invent a customer requirement.

## 13. Definition of done

The Handrail MVP is complete only when all of the following are true:
- R-01 through R-20 have their stated acceptance evidence.
- G0 remains green on PostgreSQL 16 and 17 with zero skips and the expected old-executor negative control.
- G1 has the 200-case database-backed property suite, phantom coverage and both deliberate safety mutants.
- G2 has 50 complete fault-matrix iterations, durable unknown-outcome holds, verified outbox recovery, audit tamper evidence and kill-switch concurrency evidence.
- KMS wrapping and rotation are verified with old snapshots before any customer data is stored.
- `doctor` detects seeded role/grant mistakes on the selected customer PostgreSQL service.
- The actual reference agent executes the real task through authenticated HTTP MCP, live Slack and actual PostgreSQL without fake integration components.
- Approval and failure scenarios prove that no unauthorized or stale write occurs.
- Agent cancellation is race-safe and cannot cancel an operation after execution intent.
- Operator Undo uses the same conflict-safe kernel and a verified human identity.
- A design partner installs and operates the staging deployment using the documented runbooks.
- Production writes remain disabled until a separate explicit customer authorization.

## 14. Release communication rules

Allowed statements must be backed by current evidence. Say “PostgreSQL 16 and 17 qualified in CI” only with the linked run and retained artifacts. Say “live Slack approval verified” only after the real Slack scenario. Say “KMS rotation tested” only after the rotation drill. Say “agent completed the correction” only when the agent run and Handrail terminal state both agree with the database result.

Never claim zero risk, universal reversibility, immutable audit, cross-database atomicity, automatic recovery of an unknown transaction, production readiness from CI alone, or a running agent based solely on a UI label.

## 15. First implementation tickets

| Ticket | Scope | Main files/components | Acceptance |
| --- | --- | --- | --- |
| HR-G1-01 | Phantom row and full predicate-set tests | `tests/integration/test_engine.py`, executor/preview | New matching row blocks apply with no partial write. |
| HR-G1-02 | 200-case property tests | `tests/integration`, Hypothesis strategy helpers | Actual DB values prove apply/undo invariants. |
| HR-G1-03 | Apply/undo mutation controls | `scripts`, test harness, executor | Both intended safety assertions detect their mutant. |
| HR-G2-01 | Durable unknown-outcome hold | migration, `handrail/pg/reconcile.py`, worker, CLI | Restart retains hold and no automatic replay occurs. |
| HR-G2-02 | Apply/undo fault injector | integration and chaos tests | 50 complete successful fault-matrix iterations. |
| HR-G2-03 | Outbox resilience and terminal notifications | repository, worker, tests | Slack outage/restart does not repeat DB write. |
| HR-G2-04 | Audit tamper and kill-switch tests | CLI, worker, security tests | Tamper detected; write gate blocks after in-flight drain. |
| HR-SEC-01 | KMS KeyProvider and rotation | `handrail/crypto`, migration, CLI | Old/new snapshots decrypt across rotation; outage fails closed. |
| HR-SEC-02 | Doctor seeded role qualification | `handrail/cli.py`, `handrail/pg/roles.py`, integration tests | Correct setup passes; each unsafe grant fails distinctly. |
| HR-AGENT-01 | Reference agent runtime and task contract | new `handrail_agent` package, MCP client | Real live model run uses read/propose/poll; no direct DB. |
| HR-AGENT-02 | Readable-column policy and agent tool context | config, policy, read service, MCP | Read-only columns can be configured without granting mutation. |
| HR-MCP-01 | Safe terminal proposal receipt summary | backend, repository, MCP, tests | Agent receives actual state/evidence without snapshots. |
| HR-APP-01 | Configurable approval threshold | config, repository, executor, Slack | Threshold 1/2 enforced consistently; requester excluded. |
| HR-APP-02 | Race-safe proposal cancellation | state model, repository, backend, MCP | Caller can cancel only owned, unstarted proposal. |
| HR-OPS-01 | Operator Undo CLI | CLI, backend, worker, tests | Authenticated human, expiry, audit and conflict behavior. |
| HR-OPS-02 | Health, holds, support bundle and runbooks | app, worker, CLI, docs | Operator can diagnose and recover without developer rescue. |
| HR-G3-01 | Live Slack/MCP/database golden path | integration deployment and reference agent | Real `DEMO-GOLDEN` and every negative scenario pass. |
| HR-PILOT-01 | Customer staging deployment and acceptance | deploy, docs, pilot records | One design partner runs the supported workflow. |

## 16. Final execution directive

Build and qualify the transaction kernel first; prove crash recovery and operator control second; finish KMS, database roles and the live agent/MCP/Slack integration third; then install with a design partner in staging. Keep product scope narrow while evidence is collected.

Do not turn G1–G3 into a sequence of mock demonstrations. The final proof is one real task moving through a real agent process, a real authenticated MCP connection, a real Slack workspace, the real PostgreSQL execution kernel, persisted evidence and a real human-controlled Undo. Every visible status must correspond to that actual state.