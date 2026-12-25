# Handrail Threat Model — Day 1 Baseline
**Author:** engineering | **Date:** 21 December 2026 | **Status:** initial assessment, update as implementation progresses

## Scope and Purpose

This document models the threat surface of the Handrail P0 pilot and identifies controls, mitigations, and residual risks. It is the baseline for HR-35 (Security and threat model). Update it as new components, credentials, or deployment paths are introduced.

## Actors and Trust Boundaries

| Actor | Trust level | Notes |
|---|---|---|
| Customer agent (external) | Untrusted | Submits typed proposals; cannot hold target write credentials |
| Demo/ scripted agent | Scoped | Same enforcement as customer agent; explicitly labeled as scripted |
| Human approver | Trusted for review | Cannot approve own action; scoped to authorized role |
| Human admin | Trusted for config | Cannot hold worker credential or bypass policy without review |
| API service | Trusted | Owns all enforcement; runs as separate process from worker |
| Execution worker | Trusted | Narrowest role; only executes reviewed function via adapter |
| Target DB function | Partially trusted | Business logic lives here; enforces its own invariants atomically |
| Operator / investigator | Trusted for evidence | Read-only scoped access; cannot modify action state |
| Advisory AI (P1) | Untrusted | Draft only; no execution, policy, or approval authority |

## Data Classification

| Data | Sensitivity | Controls |
|---|---|---|
| Target DB credentials | Critical | Operator-managed files; never in logs, receipts or env vars printed to console |
| Agent bearer tokens | High | Stored hashed in DB; scoped to operation + target + environment |
| Human session cookies | High | httpOnly, signed; CSRF token on all mutations |
| Approval binding digest | Medium | Server-computed; cannot be influenced by caller |
| Action request body | Low | Minimized; no raw prompts; redacted in exports |
| Target snapshot / diff | Medium | Redacted per data classification policy |
| Evidence events | Medium | Append-only in application; hash-chained; checkpoint-exported |
| Checkpoint anchors | Medium | Stored in operator-controlled separate storage |

## Threat Catalogue

### T1: Agent bypasses Handrail and writes directly to target

**Threat:** A customer agent retains credentials that allow direct write to the protected table, bypassing Handrail entirely.
**Likelihood:** High if customer doesn't remove existing grants.
**Impact:** Critical — control is defeated.
**Mitigation:**
- Customer must remove agent's direct write grant before enabling live mode.
- Handrail registers the target and records the credential reference; it cannot see whether the agent holds other credentials.
- Bypass test (HR-35) must prove agent credentials cannot reach the target function.
- Console shows a clear permission checklist before enabling live.
**Owner:** Customer security / operations.
**Status:** Outside Handrail's enforcement; requires customer action and review.

### T2: Forge an approval token from a prior valid approval

**Threat:** An attacker replays a consumed approval digest to authorize a new dispatch.
**Likelihood:** Low — digest is single-use and bound to action ID + request digest + policy version.
**Impact:** Critical — unauthorized dispatch.
**Mitigation:**
- Approval binding digest includes action ID, request digest, policy ID and resource version.
- Each approval record has `consumed_at`; dispatch requires unconsumed approval.
- Action state transition uses CAS; consumed_at is written atomically with state change.
**Status:** Mitigated in implementation; verify with HR-14 tests (duplicate approval race, altered payload).

### T3: Cross-tenant data access (IDOR)

**Threat:** Agent A reads or approves actions from organization B by manipulating IDs.
**Likelihood:** Low — all queries filter on organization_id from authenticated context.
**Impact:** High — data leakage, unauthorized approval.
**Mitigation:**
- organization_id derived server-side from authentication, never from request body.
- All table queries include organization_id filter.
- API enforces strict scope on all responses.
**Status:** Design-time control; verify with HR-01 test (cross-tenant ID access).

### T4: Injection via request body or policy YAML

**Threat:** Agent or admin injects arbitrary SQL or script through request body, reason field, or policy document.
**Likelihood:** Low — Zod schema validation rejects unknown fields; parameterized queries only.
**Impact:** Critical.
**Mitigation:**
- Unknown/duplicate JSON fields rejected before processing.
- Policy YAML parsed by a restricted schema; no eval, no raw SQL.
- Target adapter uses parameterized calls only; no SQL generated from model output.
**Status:** Implemented; verify with HR-06/HR-07 tests.

### T5: Stale approval used for a changed proposal

**Threat:** An agent gets approval, then modifies the request (or the resource version changes), but the original approval is used.
**Likelihood:** Medium — race condition if dispatch revalidation is missing.
**Impact:** High — wrong resource state change.
**Mitigation:**
- Dispatch revalidation (HR-15) checks resource version, policy, and approver authority immediately before calling target.
- Approval binding digest includes exact request digest and resource version.
- If any changed: action transitions to AWAITING_APPROVAL again or is denied.
**Status:** Implemented; verify with HR-15 tests.

### T6: Worker duplicate dispatch / double execution

**Threat:** Two workers claim the same action due to race, or a crashed worker resumes and replays.
**Likelihood:** Low — lease + CAS + target-side idempotency.
**Impact:** High — duplicate business effect.
**Mitigation:**
- Worker claims with bounded lease (30s TTL) and compare-and-set on revision.
- Target-side operation ledger has unique(action_id, request_digest).
- Duplicate action_id + same digest returns stored result.
- Duplicate action_id + different digest conflicts (no write).
- Crash after target commit: reconcile from ledger before retry.
**Status:** Implemented; verify with HR-16/HR-17 tests.

### T7: Handrail claims target effect succeeded but ledger is unreadable

**Threat:** Target returns success but the readback or ledger query fails (network fault, crash).
**Likelihood:** Medium — network partitions exist.
**Impact:** High — false VERIFIED.
**Mitigation:**
- Readback must establish actual ledger entry AND postcondition.
- If ledger unreadable: RECONCILIATION_REQUIRED, never VERIFIED.
- Worker queries target ledger by action ID before any retry.
- HR-18 explicitly tests: ACK without readback → reconciliation_required.
**Status:** Implemented; verify with HR-18/HR-31 tests.

### T8: Evidence chain tampered after the fact

**Threat:** A privileged operator rewrites or truncates action_events.
**Likelihood:** Low if storage is separate and access controlled.
**Impact:** Medium — audit integrity claims.
**Mitigation:**
- Events are hash-chained (each digest includes previous digest).
- Checkpoints exported to operator-controlled storage.
- Verifier detects modification within anchored range.
- Unanchored tail and independent storage boundary are stated honestly in the UI.
**Status:** Implemented in evidence package; verify with HR-23 tests.

### T9: Credential in logs or screenshots

**Threat:** Secrets appear in console output, browser network tab, action logs, or screenshots shared publicly.
**Likelihood:** Medium — easy to accidentally log auth headers.
**Impact:** High.
**Mitigation:**
- Fastify logger redact: authorization headers, cookie values.
- SDK never logs token; shows credential reference not value.
- Demo screenshots must not show tokens, passwords, or approval tokens.
- No model prompt context in receipts unless expressly authorized.
**Status:** Implemented; verify with HR-25 tests.

### T10: Kill switch cannot recall already-sent operations

**Threat:** Operator expects stop to roll back an operation already dispatched.
**Likelihood:** N/A — this is a known limitation, not a vulnerability.
**Impact:** Misleading operator confidence.
**Mitigation:**
- UI explicitly states: "Already-dispatched operations may complete. Stop prevents new dispatch."
- HR-20 tests verify in-flight behavior matches stated semantics.
**Status:** Documented in Application Design §8; verify with HR-20 tests.

## Controls Verification

| Threat | Required test | Expected result |
|---|---|---|
| T1 Agent bypass | Direct target write with agent credential | Connection refused; action remains pending |
| T2 Approval forge | Replay consumed digest | Denied; approval not found or already consumed |
| T3 IDOR | Cross-org action ID access | 404; no data leakage |
| T4 Injection | Extra JSON fields, unknown operation | 400; rejected before dispatch |
| T5 Stale approval | Change request after approval | 409; re-approval required |
| T6 Duplicate dispatch | Kill worker after commit, restart | One business effect; ledger entry once |
| T7 False verified | ACK without ledger | reconciliation_required; never verified |
| T8 Chain tamper | Modify event after write | Verification fails; checkpoint mismatch |
| T9 Credential leak | Inspect logs | No secrets visible |
| T10 Stop semantics | Stop mid-flight | In-flight completes; new dispatch blocked |

## Residual Risks (Accept or Mitigate)

| Risk | Decision |
|---|---|
| T1: Customer doesn't remove direct write access | Accept as customer responsibility; document and verify |
| T3: Cross-tenant via DB connection reuse | Mitigate with separate connection pools per tenant (P1) |
| T8: Privileged operator rewrites events | Accept in local deployment; independent checkpoint storage mitigates |
| Advisory AI drafts policy or executes | P1 control: no model writes, no auto-publish; advisory only |

## Open Questions for Day 3 Review

1. Has the customer removed direct write credentials from the agent identity?
2. Is the target function reviewed by the application owner, not just the DBA?
3. Is the checkpoint storage truly separate from the state DB?
4. Who can access the evidence export — is it scoped to the same approver role?
5. Does the stop/cancel UX clearly state that in-flight work completes?

Update this document after each major implementation milestone (Day 7, Day 14, Day 21).
