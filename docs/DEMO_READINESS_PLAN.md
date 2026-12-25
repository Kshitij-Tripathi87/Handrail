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
