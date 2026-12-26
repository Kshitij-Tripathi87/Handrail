# SOURCE PART 008

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `docs/STATUS.md/handrail-day3-status.md`

- Blob SHA: `84da7443779c2f8859e246030a94782ca20126a82d62e9668b8a809741a8dbe9`
- Characters: 3943

```markdown
# Day 3 — identity and authorization qualification (2026-12-25)

Baseline: verified Day 2 SHA-256 bundle commit 688bb401f2b9. Scope: synthetic
shadow only, no authorized live writes. HR-01/02/03/04/07 coverage is partial
until the later approval binding and dispatch revalidation gates.

## Implementation
- Agent identity from hashed bearer token, active principal, role, expiry and
  token-bound tenant/target/environment/operation scope; no identity injection
  from caller JSON. Unknown or revoked authority fails closed.
- Owner-provisioned agent credential lifecycle; separate human credential
  hashes (bcrypt cost 12), distinct humans (admin/approver/viewer/developer).
- Opaque 256-bit session and CSRF tokens stored as hashes; 30-minute expiry,
  HttpOnly/SameSite Strict, Secure on HTTPS, exact trusted Origin, CSRF
  enforcement, logout/revocation, bounded local login attempt limiter.
- Human reads restricted to authenticated organization; agent reads require
  ownership and live scope. RLS on actions/events as defense in depth with
  transaction-local authenticated context. API middleware is trusted; RLS
  does not protect against compromise of the API DB login.
- Separate API and idle worker database identities in both databases;
  runtime rejects administrative or swapped DB identities; no worker
  target schema access and no app/worker dispatch grants.
- Append-only application-grant authorization audit with no raw credentials.
- Admin/approver authority checks reject unauthorized identities; even the
  correct role gets 503 (not qualified) for privileged mutations.
- Operator-facing console signs in and reads actual API state; no fake data.
- Compose separate internal DB networks, loopback-only ingress, migration
  readiness and worker health; branch CI performs full real PostgreSQL
  suite plus Docker Compose build/smoke and no-effect oracle.

## Actual local evidence
Node 24, pnpm 11.25, PostgreSQL 16.16: independent fresh state/target clusters,
SCRAM-authenticated. Workspace build/type-check and 25 existing unit tests pass.
35 real HTTP/database checks pass (15 prior baseline + 20 added Day 3 scenarios):
identity spoofing, same-tenant peer/cross-tenant isolation, missing grant,
scope/credential/role/principal revocation, expiration, human session login,
cross-tenant human, separation between human and agent roles, authorized-but-
disabled approval, CSRF, logout, session expiry, RLS, DB privilege tests,
wrong DB password, incorrect service role startup and audit. Direct target
UPDATE/function invocation denied; all baseline business rows unchanged,
target ledger empty, state outbox empty. Test source is tools/day3-integration.mjs.

Docker CLI 28.5.2 and Compose v2.39.4 installed in isolated scratch;
Compose config validation passes. Actual daemon startup blocked by execution
environment (Unix socket operation not permitted). Docker image build, full
Compose boot, remote CI and browser interaction not yet verified locally.
No claim of production readiness. Public local fixture credentials are not
customer secrets; customer credential provisioning, distributed throttling,
TLS deployment, hardened service/credential storage, independently anchored
audit, live approval/dispatch/reconciliation remain later qualification items.

## Next gate
Day 4: canonical request and stable idempotency under retries/concurrency;
Day 5: scoped snapshot/diff and shadow; no live enable.

## CI bootstrap correction
First remote run 51778653234 started PostgreSQL service containers, then failed in actions/checkout@v4 with an unresolved 64-character commit ref. The branch-specific workflow now initializes a SHA-256 repository, fetches the exact branch ref and independently compares FETCH_HEAD to GITHUB_SHA before checkout. It also uses explicit PostgreSQL healthcheck users and skips Compose teardown when checkout did not complete. Remote qualification of the corrected run remains pending.
```


## FILE: `docs/STATUS.md/README.md`

- Blob SHA: `fcd662911f61bfeefc74c4741aff1a7e1b3acaccd99567efe6c01f935b62d27e`
- Characters: 6133

```markdown
# Handrail — Verified Implementation & Release Readiness

**Main baseline:** `d253c149cecd8c1592e14eff25e265653abf783d867466d635b502db37b4b124` (PR #7/#8 merged; post-merge CI run `51814667031`, 8/8).  
**Pilot feature branch:** `feat/pilot-shadow-v1`, PR [#9](https://github.com/Kshitij-Tripathi87/Handrail/pull/9), head `ded1c5bed020dfa94bedb394ec04384fedfd0380f4d434e26733e2aec6c6a6bb`.  
**Security branch:** `feat/security-boundary-corrections`, PR [#10](https://github.com/Kshitij-Tripathi87/Handrail/pull/10), currently requires synchronization with the latest PR #9 base.  
**Release qualification branch:** `feat/release-qualification`, stacked on PR #10; its CI run is pending.  
**Canonical operation:** `customer.set_support_tier@1` (`ADR-008`).  
**Runtime:** 18 pnpm workspaces, Node 24, pnpm 11.24.0, frozen lockfile.

---

## 1. Scope and immutable operating boundary

- **30-day partner pilot:** shadow-only, single tenant/environment/Edge, PostgreSQL 16, column-scoped read-only target role. Zero partner target mutations.
- **Seven-minute demo:** disposable synthetic target data, local-dev only. It is not evidence of safe customer writes.
- **Gate G7:** production customer writes remain disabled. A later live extension requires separate approval, verified IdP step-up, separation of duties, and customer-reviewed target operation.

---

## 2. Pilot implementation — PR #9

PR #9 contains the seven-day feature implementation: ADR-008, server and Edge shadow controls, `NO_OP` disposition, snapshot minimization, PostgreSQL read-only grants and verifier, OIDC observer login, OpenAPI 3.1, observer console updates, split Node 24 deployment, and backup/restore automation.

**Last verified evidence:** the PR #9 branch CI run `51826938649` completed 10/10 jobs successfully on the reported branch head. The PR remains open and unmerged. The browser suite in that CI is still Vitest/jsdom rather than real Chromium.

---

## 3. Security corrections — PR #10

PR #10 adds the security changes identified in the post-implementation audit:

- Production OIDC requires an explicit observer-group allowlist; token audience must exactly match the client ID; signing key ID and compatible JWK type/algorithm are required; token age and network request timeouts are bounded.
- MFA inference is conservative. `allowProductionApprovals` remains false.
- PostgreSQL shadow-role SQL applies safe attributes to existing and new roles, removes parent-role memberships, and does not globally revoke privileges from `PUBLIC`.
- The read-only verifier checks role attributes, membership/SET ROLE paths, object ownership, database/schema CREATE rights, PII reads, DML/DDL denial and transaction read-only mode.
- Edge production startup requires shadow-only mode, PostgreSQL target and verified CA-backed TLS.
- SQLite and PostgreSQL task claims filter prohibited tasks atomically, respect the kill switch and fail closed on missing environments.
- Control Plane runtime database identity is separated from bootstrap superuser; Compose secrets are mounted as files; metrics are not publicly proxied; CSP is enabled.

**Status:** PR #10 is open. Its base branch advanced after the PR was created, so GitHub currently reports it as not mergeable. Rebase/synchronize it with the latest PR #9 head and rerun the complete suite before review. Do not treat earlier partial or pre-fix CI runs as evidence for the latest source.

---

## 4. Release qualification — PR #11 branch

The `feat/release-qualification` branch adds:

- Immutable SHA-256 image digests for Node, PostgreSQL, MySQL, Caddy and NGINX base images.
- GitHub Actions pinned to full commit SHAs.
- Real Chromium OIDC observer-flow test with keyboard navigation, observer permissions and mobile-width overflow check.
- Five requests/second for five minutes with recorded p50/p95/p99, failures, runtime and host sizing; acceptance target p95 below 500 ms.
- Trivy source/config/image scanning, Gitleaks secret scanning and CycloneDX SBOM generation for all three release images.
- A disposable local-demo Compose runtime smoke check for Control Plane, web and synthetic databases.
- Browser, benchmark, scan and SBOM artifacts uploaded from CI.

**Status:** these are source changes awaiting CI verification. The branch is not yet a release candidate. A scanner pass, Chromium pass, benchmark pass and Compose runtime pass must all be observed on the same exact candidate commit.

---

## 5. Release gates and remaining external blockers

| Gate | Status |
|---|---|
| G0 — Scope | Locked to one partner / one PostgreSQL target / one action / shadow-only |
| G1 — Contracts | ADR-008 and OpenAPI contract present; PR #9 remains unmerged |
| G2 — Shadow safety | Core PR #9 tests passed; PR #10 adds stronger claim and role verification, awaiting final CI |
| G3 — Observer identity | OIDC observer implementation present; partner group allowlist and issuer configuration still external |
| G4 — Deployment | Split deployment present; secret-file, image-digest and runtime changes await PR #11 CI |
| G5 — Reliability and evidence | Core suites/evals exist; browser, scanners, SBOM, load and runtime qualification await PR #11 CI |
| G6 — Partner start | **Blocked on partner OIDC issuer/client/groups, DBA-approved schema and verified read-only grants, retention and hosting agreement** |
| G7 — Live extension | **Disabled and deferred** |

### Explicit remaining work

1. Synchronize PR #10 with the latest PR #9 branch head; verify all 10 core jobs on the resulting commit.
2. Run PR #11 browser, load, security/SBOM, image build, Compose runtime and existing regression jobs; fix failures rather than suppressing them.
3. Record an actual seven-minute synthetic execution demonstration with action ID, receipt, independent readback, idempotency, stale/reconciliation and evidence export. The Compose health smoke alone is not that demonstration.
4. Complete the partner-specific Gate G6 checklist and signed agreement before connecting real partner data.
5. Keep all production approval and customer-write flags disabled; no work in this release train enables Gate G7.
```


## FILE: `docs/threat-model/threat-model.md`

- Blob SHA: `106d912c10776f9b1a13016aedd1d48c598cedc1689b0bf199a50c8fb7b1b7e1`
- Characters: 10531

```markdown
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
```


## FILE: `eslint.config.mjs`

- Blob SHA: `34a3157e33c62ec25e21dadb5f0b13c918ed118df293465517928f219c122b3d`
- Characters: 824

```javascript
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/.tmp/**", "generated_docs/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["tests/**/*.ts"],
    ignores: ["tests/support/clock.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "Date",
          property: "now",
          message: "Use injected Clock from tests/support/clock.ts instead of Date.now() in tests.",
        },
      ],
    },
  }
);
```


## FILE: `examples/demo-agent/package.json`

- Blob SHA: `ba489cb252374e66aef6b04d0bc4b304f3b611dc31b4184e399d7381d85845a6`
- Characters: 424

```json
{
  "name": "@handrail/demo-agent",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "tsx src/demo-agent.ts",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@handrail/contracts": "workspace:*",
    "@handrail/sdk": "workspace:*",
    "undici": "^6.11.1"
  },
  "devDependencies": {
    "@types/node": "^20.19.43",
    "tsx": "^4.16.0",
    "typescript": "^5.6.0"
  }
}
```


## FILE: `examples/demo-agent/src/demo-agent.ts`

- Blob SHA: `e8796bd768815dffd6b78cd6f5d80bd264ff93248b1be0a5180ee662d8349117`
- Characters: 3884

```typescript
/**
 * Handrail demo agent — scripted deterministic proposal generator.
 *
 * Runs the seven-minute demonstration script against Control Plane API (/v1/change-proposals).
 * All proposals are explicitly scripted; no model or autonomous decisions.
 */

import { HandrailClient, isHandrailSdkError } from "@handrail/sdk";

const BASE = process.env.HANDRAIL_BASE_URL ?? "http://localhost:3000";
const TOKEN = process.env.HANDRAIL_TOKEN ?? "hr_ag_demo_replace_me";
const ENVIRONMENT = process.env.HANDRAIL_ENVIRONMENT ?? "staging";

const client = new HandrailClient({ baseUrl: BASE, token: TOKEN });

const now = () => new Date().toISOString().slice(0, 19).replace(/[:-]/g, "");

async function log(label: string, ...args: unknown[]) {
  console.log(`[${now()}] ${label}`, ...args);
}

async function demo() {
  log("=== Handrail demo agent starting ===");
  log("NOTE: All proposals are EXPLICITLY SCRIPTED. No model or autonomous decisions.");

  // ---- Step 1: List allowed actions ----
  log("\n--- Step 1: Inspect scoped allowed actions ---");
  const allowed = await client.listAllowedActions(ENVIRONMENT);
  log("Allowed actions:", JSON.stringify(allowed, null, 2));

  // ---- Step 2: Policy/Registry-denied proposal ----
  log("\n--- Step 2: Unregistered action (ACTION_NOT_ALLOWED) ---");
  try {
    await client.proposeChange(
      {
        action_name: "customer.delete_everything",
        environment: ENVIRONMENT,
        parameters: { customer_id: "cus_101" },
        reason: "Synthetic demo: unregistered action",
        mode: "live",
      },
      { idempotencyKey: `demo-denied-${now()}` }
    );
  } catch (err: unknown) {
    if (isHandrailSdkError(err)) {
      log(`Rejected as expected: ${err.status} ${err.code} - ${err.message}`);
    } else {
      throw err;
    }
  }

  // ---- Step 3: Shadow mode ----
  log("\n--- Step 3: Shadow mode — preview diff only, zero target writes ---");
  const shadowResult = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      environment: ENVIRONMENT,
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Synthetic demo: shadow proposal",
      mode: "shadow",
    },
    { idempotencyKey: `demo-shadow-${now()}` }
  );
  log("Shadow proposal:", JSON.stringify(shadowResult, null, 2));

  // ---- Step 4: Live proposal awaiting human approval ----
  log("\n--- Step 4: Live proposal — requires authenticated human approval ---");
  const liveIdempotencyKey = `demo-live-${now()}`;
  const approvalResult = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      environment: ENVIRONMENT,
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Synthetic demo: live proposal awaiting approval",
      mode: "live",
    },
    { idempotencyKey: liveIdempotencyKey }
  );
  log("Live proposal:", JSON.stringify(approvalResult, null, 2));

  // ---- Step 5: Idempotent replay with exact same key ----
  log("\n--- Step 5: Idempotency — exact same key returns existing proposal ---");
  const replay = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      environment: ENVIRONMENT,
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Synthetic demo: live proposal awaiting approval",
      mode: "live",
    },
    { idempotencyKey: liveIdempotencyKey }
  );
  log("Replay duplicate flag:", replay.duplicate, "proposal_id:", replay.proposal_id);

  // ---- Step 6: Wait for terminal or inspect events ----
  const events = await client.getProposalEvents(approvalResult.proposal_id);
  log("Audit events recorded:", events.events.length, "chain valid:", events.chain_valid.valid);

  log("\n=== Demo script complete ===");
}

demo().catch((err) => {
  console.error("Demo agent fatal error:", err);
  process.exit(1);
});
```


## FILE: `examples/demo-agent/tsconfig.json`

- Blob SHA: `9ecbe599c4ea6e58ddd72ba72519abcbb574221cfe9c26997617ce2a7d498712`
- Characters: 267

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `MANIFEST.sha256`

- Blob SHA: `e448abb14240e7fc53b08bd363b74efff9aa4d7c5664a02af3d92340f90ebca8`
- Characters: 3227

```text
ee4fca3c67072667a3990b2a1c02dcb44685732591a59b9a82fe508b0d47556c  AGENTS.md
f3ec3179d2d4c98ea1f96aaa8651b6f904fc7ef6348377a5bcf99afc48e8b1da  CONTEXT.md
687305b13e4319b76535d85b1d56a0835b50fa7fd4e331400cfa19e062986a4c  README.md
e0aa3a20f4aca528d26562c31b508936b9a3a273704cf0257744465991612294  docs/Handrail_Application_Design.md
f9986b41fcc19e9eabd24d6717fc39dd6c186d796b76a535687ec21961b89b75  docs/Handrail_PRD.md
d2a3c76f0b598b0e4b61a960c73726664b584ac06a5655b257ed28329e4ec82f  docs/Handrail_Technology_Stack.md
a41c756a2d971b6aedec33b4168db8227b16ac44a1a2f46671dda7477de8f5da  docs/architecture/README.md
01e04034126380e877680d4b9be1f7c3c2a431a940609883b1b9985601dedec4  docs/architecture/agents-01.mmd
110fdd61768909709c790863f8e9bcadd51f25d88394d5cb343a4ba3ece21140  docs/architecture/agents-02.mmd
5f534343c842dbcd8f6f46680fb310fa99f743372a933a1fe95ed555f22e8331  docs/architecture/architecture.dot
852b442e8839cd66a342adfb9ca6f55f0d001e18b807e35bca9d116fe09e4289  docs/architecture/architecture.png
0a87ef086eeca1c443388853dd296187b3330903b9c490a636f954930f55c15e  docs/architecture/context-01.mmd
f489bdb621b588fe689943c474b1d0436b469d28b87d605319a9cbecd6a22777  docs/architecture/deployment.dot
5565ad988a2d4b481d13d58d99d7bd8d07a9d6daedaacabd5292e69d7babf108  docs/architecture/deployment.png
5cc3a2be8de4d71d131458f4477fc80f303ee5256f61623245252b84a1945151  docs/architecture/experience.dot
71e11e2856f8b7de2567cc3a5b960cb6ee22fb8c688646c48666a94d9b44f2ae  docs/architecture/experience.png
5d5adf08cff4166c751fbbf56c5d737c471ebc78ed9f82ec2feb5ae422d910e1  docs/architecture/handrail_application_design-01.mmd
27dc60f7ff80ba8952838270a3428b3b9bb1c6b3dbae6b896c6651b450d574a6  docs/architecture/handrail_master_plan-01.mmd
f2ab634fbf3f1e8296e2b7198bdfb955e11f98c6574070e149d27e06a6e2cc14  docs/architecture/handrail_master_plan-02.mmd
27dc60f7ff80ba8952838270a3428b3b9bb1c6b3dbae6b896c6651b450d574a6  docs/architecture/handrail_prd-01.mmd
f2ab634fbf3f1e8296e2b7198bdfb955e11f98c6574070e149d27e06a6e2cc14  docs/architecture/handrail_prd-02.mmd
1ffe6d92ae678f1745dcd2bba178357900c77fdc420c4e1ff13fb113546a54a5  docs/handrail_master_plan.md
12062aae8796bb2d46017ffc310c9c97ec4319e5ba606eb60b207ebc86dfbe9b  docs/pdf/Handrail_Application_Design.pdf
329e2ff878a3343f625191eb5899360bec2fe15569244646c90b9ce02c0aa950  docs/pdf/Handrail_PRD.pdf
f738a3fba1c5d49acda1b64d878b16b0bbe3d0424deb5e75b054d18114a6527a  docs/pdf/Handrail_Technology_Stack.pdf
cf9ec2d152a4d6a91f4432594cca2b2130d3d802d1ecde15fb49711f1a488fd6  docs/word/Handrail_Application_Design.docx
2549f6b27dc9042ed975be1d0877bd3a46dfd3d055e75dc4df89f743fd6990a8  docs/word/Handrail_Master_Plan.docx
b600eb1f30c3a966b0babf4fe36f3f30e9bf2010c11d4934ea2df253e74c7f80  docs/word/Handrail_PRD.docx
f76095b4c7344591e055590be540b076dc0b64d3cfc4aff08694b8dc98b2048a  docs/word/Handrail_Technology_Stack.docx
6a84406d78a8981cc29ecbe37828f56a5fc60e532f6a8fc7644a1759a903183a  starter/001_init.sql
91e6c2888f056192c3c32103b5b27bbdbf68878f01d0e90f259249c37f2fd986  starter/STARTER_README.md
9037babf382f7e40bb26354fa8d1f83495e20f65dfde0293626cc66b58333e66  starter/policy.yaml
15273add352cce39f12507adf1d1a674cd84e634bad5e98f5149868e0ca862f1  tools/build_handrail_docx.py
```


## FILE: `MANIFEST.source-export.sha256`

- Blob SHA: `ca71b91a8cc8dbfb68f26b7af5afb6065d648d734788ef19c32f9d72d63bb94e`
- Characters: 3260

```text
ee4fca3c67072667a3990b2a1c02dcb44685732591a59b9a82fe508b0d47556c  AGENTS.md
f3ec3179d2d4c98ea1f96aaa8651b6f904fc7ef6348377a5bcf99afc48e8b1da  CONTEXT.md
687305b13e4319b76535d85b1d56a0835b50fa7fd4e331400cfa19e062986a4c  README.md
e0aa3a20f4aca528d26562c31b508936b9a3a273704cf0257744465991612294  docs/Handrail_Application_Design.md
f9986b41fcc19e9eabd24d6717fc39dd6c186d796b76a535687ec21961b89b75  docs/Handrail_PRD.md
d2a3c76f0b598b0e4b61a960c73726664b584ac06a5655b257ed28329e4ec82f  docs/Handrail_Technology_Stack.md
a41c756a2d971b6aedec33b4168db8227b16ac44a1a2f46671dda7477de8f5da  docs/architecture/README.md
01e04034126380e877680d4b9be1f7c3c2a431a940609883b1b9985601dedec4  docs/architecture/agents-01.mmd
110fdd61768909709c790863f8e9bcadd51f25d88394d5cb343a4ba3ece21140  docs/architecture/agents-02.mmd
5f534343c842dbcd8f6f46680fb310fa99f743372a933a1fe95ed555f22e8331  docs/architecture/architecture.dot
852b442e8839cd66a342adfb9ca6f55f0d001e18b807e35bca9d116fe09e4289  docs/architecture/architecture.png
0a87ef086eeca1c443388853dd296187b3330903b9c490a636f954930f55c15e  docs/architecture/context-01.mmd
f489bdb621b588fe689943c474b1d0436b469d28b87d605319a9cbecd6a22777  docs/architecture/deployment.dot
5565ad988a2d4b481d13d58d99d7bd8d07a9d6daedaacabd5292e69d7babf108  docs/architecture/deployment.png
5cc3a2be8de4d71d131458f4477fc80f303ee5256f61623245252b84a1945151  docs/architecture/experience.dot
71e11e2856f8b7de2567cc3a5b960cb6ee22fb8c688646c48666a94d9b44f2ae  docs/architecture/experience.png
5d5adf08cff4166c751fbbf56c5d737c471ebc78ed9f82ec2feb5ae422d910e1  docs/architecture/handrail_application_design-01.mmd
27dc60f7ff80ba8952838270a3428b3b9bb1c6b3dbae6b896c6651b450d574a6  docs/architecture/handrail_master_plan-01.mmd
f2ab634fbf3f1e8296e2b7198bdfb955e11f98c6574070e149d27e06a6e2cc14  docs/architecture/handrail_master_plan-02.mmd
27dc60f7ff80ba8952838270a3428b3b9bb1c6b3dbae6b896c6651b450d574a6  docs/architecture/handrail_prd-01.mmd
f2ab634fbf3f1e8296e2b7198bdfb955e11f98c6574070e149d27e06a6e2cc14  docs/architecture/handrail_prd-02.mmd
1ffe6d92ae678f1745dcd2bba178357900c77fdc420c4e1ff13fb113546a54a5  docs/handrail_master_plan.md
12062aae8796bb2d46017ffc310c9c97ec4319e5ba606eb60b207ebc86dfbe9b  docs/pdf/Handrail_Application_Design.pdf
329e2ff878a3343f625191eb5899360bec2fe15569244646c90b9ce02c0aa950  docs/pdf/Handrail_PRD.pdf
f738a3fba1c5d49acda1b64d878b16b0bbe3d0424deb5e75b054d18114a6527a  docs/pdf/Handrail_Technology_Stack.pdf
cf9ec2d152a4d6a91f4432594cca2b2130d3d802d1ecde15fb49711f1a488fd6  docs/word/Handrail_Application_Design.docx
2549f6b27dc9042ed975be1d0877bd3a46dfd3d055e75dc4df89f743fd6990a8  docs/word/Handrail_Master_Plan.docx
b600eb1f30c3a966b0babf4fe36f3f30e9bf2010c11d4934ea2df253e74c7f80  docs/word/Handrail_PRD.docx
f76095b4c7344591e055590be540b076dc0b64d3cfc4aff08694b8dc98b2048a  docs/word/Handrail_Technology_Stack.docx
6a84406d78a8981cc29ecbe37828f56a5fc60e532f6a8fc7644a1759a903183a  starter/001_init.sql
91e6c2888f056192c3c32103b5b27bbdbf68878f01d0e90f259249c37f2fd986  starter/STARTER_README.md
9037babf382f7e40bb26354fa8d1f83495e20f65dfde0293626cc66b58333e66  starter/policy.yaml
15273add352cce39f12507adf1d1a674cd84e634bad5e98f5149868e0ca862f1  tools/build_handrail_docx.py
```


## FILE: `package.json`

- Blob SHA: `809b8906aba6fbb7179a2b401dbbf5d1e4d7ba9e6784952831c07d37abbd2438`
- Characters: 461

```json
{
  "name": "handrail",
  "private": true,
  "version": "0.1.0",
  "packageManager": "pnpm@11.24.0",
  "engines": {
    "node": ">=20.0.0"
  },
  "scripts": {
    "lint": "pnpm -r lint",
    "typecheck": "pnpm -r typecheck",
    "test": "pnpm -r test",
    "build": "pnpm -r build"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@types/node": "^26.6.12",
    "eslint": "^10.17.0",
    "typescript-eslint": "^8.77.0",
    "vitest": "^1.6.1"
  }
}
```


## FILE: `packages/action-contracts/package.json`

- Blob SHA: `a3dc0c0564a99d7490c6c177fd0a19bc2fce95e14673e7cb90c4f45f3546f5b7`
- Characters: 655

```json
{
  "name": "@handrail/action-contracts",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/contracts": "workspace:*",
    "yaml": "^2.4.2",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/action-contracts/src/defaults.ts`

- Blob SHA: `26d02c21426c645cfcd0c38ab94c76e64a868da1db01066ad2b4393795a28649`
- Characters: 1565

```typescript
/**
 * Default registered pilot action definitions (Handbook §7.5 & ADR-007).
 */

export const DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML = `
action: customer.set_support_tier
version: 1
connection: crm_primary
target:
  table: customers
  primary_key: [customer_id]
  concurrency_columns: [version, updated_at]
selectors:
  - name: customer_id
    type: string
    required: true
    unique: true
writable_columns:
  support_tier:
    type: enum
    values: [standard, priority]
limits:
  max_rows: 1
  allowed_environments: [pilot-shadow, staging, production]
  production_requires_human_approval: true
sensitivity:
  display_columns: [customer_id, support_tier]
  redact_columns: [email, phone, payment_reference]
undo:
  mode: conditional_restore_changed_columns
  require_current_value_equals_applied_value: true
  default_atomicity: all_or_nothing
`;

export const DEMO_ACCOUNT_SET_SUPPORT_TIER_YAML = `
action: account.set_support_tier
version: 1
connection: demo-postgres
target:
  table: account
  primary_key: [account_id]
selectors:
  - name: account_id
    type: string
    required: true
    unique: true
writable_columns:
  support_tier:
    type: enum
    values: [standard, priority]
limits:
  max_rows: 1
  allowed_environments: [demo, staging, production]
  production_requires_human_approval: true
sensitivity:
  display_columns: [account_id, support_tier]
  redact_columns: [email, phone, payment_reference]
undo:
  mode: conditional_restore_changed_columns
  require_current_value_equals_applied_value: true
  default_atomicity: all_or_nothing
`;
```


## FILE: `packages/action-contracts/src/index.ts`

- Blob SHA: `c133f0a7e40cf8a8e341f2b03f8e21a64b604b4febb5eac52ed2a249d2ca6f5c`
- Characters: 11677

```typescript
import { z, type ZodTypeAny } from "zod";
import { parse as parseYaml } from "yaml";
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";

const SafeIdentifierSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Identifier must contain only [a-zA-Z0-9_] and start with letter/underscore");

const SafeActionNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, "Action name must be namespaced snake_case (e.g. customer.set_support_tier)");

export const SelectorDefinitionSchema = z
  .object({
    name: SafeIdentifierSchema,
    type: z.enum(["string", "integer"]),
    required: z.boolean().default(true),
    unique: z.boolean().default(false),
    min_length: z.number().int().positive().optional(),
    max_length: z.number().int().positive().optional(),
  })
  .strict();
export type SelectorDefinition = z.infer<typeof SelectorDefinitionSchema>;

export const WritableColumnDefinitionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("enum"),
      values: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal("string"),
      min_length: z.number().int().nonnegative().optional(),
      max_length: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("integer"),
      min: z.number().int().optional(),
      max: z.number().int().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("number"),
      min: z.number().optional(),
      max: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("boolean"),
    })
    .strict(),
]);
export type WritableColumnDefinition = z.infer<typeof WritableColumnDefinitionSchema>;

export const ActionDefinitionSchema = z
  .object({
    action: SafeActionNameSchema,
    version: z.number().int().positive(),
    connection: z.string().min(1).max(128),
    enabled: z.boolean().default(true),
    target: z
      .object({
        table: SafeIdentifierSchema,
        primary_key: z.array(SafeIdentifierSchema).min(1),
        concurrency_columns: z.array(SafeIdentifierSchema).optional(),
        execution_mode: z.enum(["table_update", "stored_function"]).optional(),
        function_schema: SafeIdentifierSchema.optional(),
        function_name: SafeIdentifierSchema.optional(),
        argument_order: z
          .array(z.string().min(1).max(64).regex(/^(\$[a-z_]+|[a-zA-Z_][a-zA-Z0-9_]*)$/))
          .optional(),
      })
      .strict()
      .refine(
        (t) =>
          t.execution_mode !== "stored_function" ||
          (Boolean(t.function_name) && Array.isArray(t.argument_order) && t.argument_order.length > 0),
        "stored_function execution_mode requires target.function_name and non-empty target.argument_order"
      ),
    selectors: z.array(SelectorDefinitionSchema).min(1),
    writable_columns: z.record(SafeIdentifierSchema, WritableColumnDefinitionSchema).refine(
      (cols) => Object.keys(cols).length > 0,
      "At least one writable column is required"
    ),
    limits: z
      .object({
        max_rows: z.number().int().positive().max(1000),
        allowed_environments: z.array(z.string().min(1)).min(1),
        production_requires_human_approval: z.literal(true),
      })
      .strict(),
    sensitivity: z
      .object({
        display_columns: z.array(SafeIdentifierSchema).min(1),
        redact_columns: z.array(SafeIdentifierSchema).default([]),
      })
      .strict(),
    undo: z
      .object({
        mode: z.enum(["conditional_restore_changed_columns", "none"]),
        require_current_value_equals_applied_value: z.boolean().default(true),
        default_atomicity: z.enum(["all_or_nothing"]).default("all_or_nothing"),
      })
      .strict(),
  })
  .strict();
export type ActionDefinition = z.infer<typeof ActionDefinitionSchema>;

export const SignedPolicyBundleSchema = z
  .object({
    schema_version: z.literal(1),
    tenant_id: z.string().uuid(),
    environment_id: z.string().uuid(),
    bundle_version: z.number().int().positive(),
    issued_at: z.string().datetime(),
    expires_at: z.string().datetime(),
    kill_switch_active: z.boolean(),
    revoked_agent_ids: z.array(z.string()),
    action_definitions: z.array(ActionDefinitionSchema),
    policy_versions: z.array(z.record(z.unknown())),
    kid: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();
export type SignedPolicyBundle = z.infer<typeof SignedPolicyBundleSchema>;

// ---------------------------------------------------------------------------
// Strict parameter Zod compiler & MCP JSON Schema generator
// ---------------------------------------------------------------------------

function compileSelectorZod(sel: SelectorDefinition): ZodTypeAny {
  if (sel.type === "integer") {
    const base = z.number().int();
    return sel.required ? base : base.optional();
  }
  const base = z.string().min(sel.min_length ?? 1).max(sel.max_length ?? 256);
  if (!sel.required) {
    return base.optional();
  }
  return base;
}

function compileColumnZod(col: WritableColumnDefinition): ZodTypeAny {
  switch (col.type) {
    case "enum":
      return z.enum(col.values as [string, ...string[]]).optional();
    case "string": {
      let s = z.string();
      if (col.min_length !== undefined) s = s.min(col.min_length);
      if (col.max_length !== undefined) s = s.max(col.max_length);
      return s.optional();
    }
    case "integer": {
      let n = z.number().int();
      if (col.min !== undefined) n = n.min(col.min);
      if (col.max !== undefined) n = n.max(col.max);
      return n.optional();
    }
    case "number": {
      let n = z.number();
      if (col.min !== undefined) n = n.min(col.min);
      if (col.max !== undefined) n = n.max(col.max);
      return n.optional();
    }
    case "boolean":
      return z.boolean().optional();
  }
}

export class ActionRegistry {
  private readonly definitions = new Map<string, ActionDefinition>();

  private key(action: string, version: number): string {
    return `${action}@${version}`;
  }

  register(raw: unknown): ActionDefinition {
    const parsed = ActionDefinitionSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HandrailError("INVALID_REQUEST", "Invalid action definition", parsed.error.issues);
    }
    const def = parsed.data;
    this.definitions.set(this.key(def.action, def.version), def);
    return def;
  }

  registerYaml(yamlText: string): ActionDefinition {
    const doc = parseYaml(yamlText);
    return this.register(doc);
  }

  get(action: string, version?: number): ActionDefinition {
    if (version !== undefined) {
      const exact = this.definitions.get(this.key(action, version));
      if (!exact || !exact.enabled) {
        throw new HandrailError("ACTION_NOT_ALLOWED", `Action ${action}@${version} is not registered or enabled`);
      }
      return exact;
    }
    const matching = [...this.definitions.values()]
      .filter((d) => d.action === action && d.enabled)
      .sort((a, b) => b.version - a.version);
    if (matching.length === 0) {
      throw new HandrailError("ACTION_NOT_ALLOWED", `Action '${action}' is not in the registered Action Registry`);
    }
    return matching[0];
  }

  listAllowed(allowedActions: string[], environment: string): ActionDefinition[] {
    return [...this.definitions.values()].filter(
      (d) =>
        d.enabled &&
        allowedActions.includes(d.action) &&
        d.limits.allowed_environments.includes(environment)
    );
  }

  validateParameters(def: ActionDefinition, rawParams: Record<string, unknown>): {
    selectorValues: Record<string, string | number>;
    updateValues: Record<string, unknown>;
  } {
    const shape: Record<string, ZodTypeAny> = {};
    for (const sel of def.selectors) {
      shape[sel.name] = compileSelectorZod(sel);
    }
    for (const [colName, colDef] of Object.entries(def.writable_columns)) {
      shape[colName] = compileColumnZod(colDef);
    }

    const strictSchema = z.object(shape).strict();
    const res = strictSchema.safeParse(rawParams);
    if (!res.success) {
      const hasUnrecognized = res.error.issues.some((i) => i.code === "unrecognized_keys");
      if (hasUnrecognized) {
        throw new HandrailError("UNKNOWN_FIELD", "Unexpected parameter field in action arguments", res.error.issues);
      }
      throw new HandrailError("TYPE_MISMATCH", "Action parameter validation failed", res.error.issues);
    }

    const selectorValues: Record<string, string | number> = {};
    const updateValues: Record<string, unknown> = {};
    for (const sel of def.selectors) {
      const val = res.data[sel.name];
      if (val !== undefined) {
        selectorValues[sel.name] = val as string | number;
      } else if (sel.required) {
        throw new HandrailError("AMBIGUOUS_TARGET", `Missing required selector '${sel.name}'`);
      }
    }
    if (Object.keys(selectorValues).length === 0) {
      throw new HandrailError("AMBIGUOUS_TARGET", "At least one selector must be provided");
    }

    for (const colName of Object.keys(def.writable_columns)) {
      if (res.data[colName] !== undefined) {
        updateValues[colName] = res.data[colName];
      }
    }
    if (Object.keys(updateValues).length === 0) {
      throw new HandrailError("INVALID_REQUEST", "At least one writable column must be specified");
    }

    return { selectorValues, updateValues };
  }

  toMcpJsonSchema(def: ActionDefinition): Record<string, unknown> {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const sel of def.selectors) {
      properties[sel.name] = {
        type: sel.type,
        ...(sel.min_length !== undefined ? { minLength: sel.min_length } : {}),
        ...(sel.max_length !== undefined ? { maxLength: sel.max_length } : {}),
      };
      if (sel.required) required.push(sel.name);
    }
    for (const [colName, colDef] of Object.entries(def.writable_columns)) {
      if (colDef.type === "enum") {
        properties[colName] = { type: "string", enum: colDef.values };
      } else {
        properties[colName] = { type: colDef.type };
      }
    }

    return {
      type: "object",
      additionalProperties: false,
      properties,
      required,
    };
  }
}

// ---------------------------------------------------------------------------
// Ed25519 signing / verification for Policy Bundles, Assignments & Artifacts
// ---------------------------------------------------------------------------

export function signEnvelope<T extends Record<string, unknown>>(
  payloadWithoutSig: Omit<T, "signature">,
  privateKeyPem: string
): string {
  const key = createPrivateKey(privateKeyPem);
  const canonical = canonicalizeJson(payloadWithoutSig);
  return cryptoSign(null, Buffer.from(canonical, "utf8"), key).toString("base64url");
}

export function verifyEnvelope<T extends { kid: string; signature: string }>(
  envelope: T,
  publicKeysByKid: Record<string, string>
): boolean {
  const pubPem = publicKeysByKid[envelope.kid];
  if (!pubPem) return false;
  const { signature, ...rest } = envelope;
  try {
    const key = createPublicKey(pubPem);
    const canonical = canonicalizeJson(rest);
    return cryptoVerify(null, Buffer.from(canonical, "utf8"), key, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

export function parseYamlDocument(yamlText: string): unknown {
  return parseYaml(yamlText);
}

export * from "./defaults.js";
```


## FILE: `packages/action-contracts/tests/registry.test.ts`

- Blob SHA: `0667591bf33a496b8fc07dd9182fcf0a55963f28d38b8f0dbac2fa3e28f64b01`
- Characters: 3038

```typescript
import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  DEMO_ACCOUNT_SET_SUPPORT_TIER_YAML,
  signEnvelope,
  verifyEnvelope,
  type SignedPolicyBundle,
} from "../src/index.js";

describe("@handrail/action-contracts", () => {
  it("registers default YAML actions and rejects unregistered actions (T02)", () => {
    const registry = new ActionRegistry();
    registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    registry.registerYaml(DEMO_ACCOUNT_SET_SUPPORT_TIER_YAML);

    const def = registry.get("customer.set_support_tier", 1);
    expect(def.target.table).toBe("customers");
    expect(def.limits.max_rows).toBe(1);

    expect(() => registry.get("drop.all_tables")).toThrowError(/not in the registered Action Registry/);
  });

  it("enforces strict parameter schemas (T03) and generates strict MCP JSON schema", () => {
    const registry = new ActionRegistry();
    const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);

    const ok = registry.validateParameters(def, {
      customer_id: "cus_101",
      support_tier: "priority",
    });
    expect(ok.selectorValues).toEqual({ customer_id: "cus_101" });
    expect(ok.updateValues).toEqual({ support_tier: "priority" });

    expect(() =>
      registry.validateParameters(def, {
        customer_id: "cus_101",
        support_tier: "priority",
        extra_sql: "1=1; DROP TABLE customers",
      })
    ).toThrowError(/Unexpected parameter field/);

    expect(() =>
      registry.validateParameters(def, {
        customer_id: "cus_101",
        support_tier: "invalid_enum",
      })
    ).toThrowError(/validation failed/);

    const mcpSchema = registry.toMcpJsonSchema(def);
    expect(mcpSchema.additionalProperties).toBe(false);
    expect(mcpSchema.required).toEqual(["customer_id"]);
  });

  it("signs and verifies Ed25519 policy bundles with kid key rotation", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const unsigned = {
      schema_version: 1 as const,
      tenant_id: "00000000-0000-0000-0000-000000000001",
      environment_id: "00000000-0000-0000-0000-000000000002",
      bundle_version: 1,
      issued_at: "2026-12-25T00:00:00Z",
      expires_at: "2026-12-26T00:00:00Z",
      kill_switch_active: false,
      revoked_agent_ids: [],
      action_definitions: [],
      policy_versions: [],
      kid: "cp-key-1",
    };

    const signature = signEnvelope<SignedPolicyBundle>(unsigned, privateKey);
    const bundle: SignedPolicyBundle = { ...unsigned, signature };

    expect(verifyEnvelope(bundle, { "cp-key-1": publicKey })).toBe(true);
    expect(verifyEnvelope(bundle, { "cp-key-2": publicKey })).toBe(false);
    expect(verifyEnvelope({ ...bundle, bundle_version: 99 }, { "cp-key-1": publicKey })).toBe(false);
  });
});
```


## FILE: `packages/action-contracts/tsconfig.json`

- Blob SHA: `5ffb9a5bbbb9cce7948d512dbeb4214a3f578585f2aa07349205516eedc2788c`
- Characters: 366

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/connectors/package.json`

- Blob SHA: `f2774e2898826684f9e6945faf3b4f0cd328829679c8f7b0e9e84c80b5e30f7a`
- Characters: 504

```json
{
  "name": "@handrail/connectors",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src tests",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/contracts": "workspace:*"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/connectors/src/http-connector.ts`

- Blob SHA: `b532b8440b261b16b05e1e30964df953ae5f317564f82b7103524d6c4cb721e0`
- Characters: 13663

```typescript
import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
import type {
  ActionConnector,
  CompensationMode,
  ConnectorCompensationResult,
  ConnectorContext,
  ConnectorExecutionResult,
  ConnectorPreconditionResult,
  ConnectorPreviewResult,
  ConnectorReceipt,
  ConnectorVerificationResult,
} from "./types.js";

function sha256(val: unknown): string {
  return createHash("sha256").update(canonicalizeJson(val), "utf8").digest("hex");
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1" || normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }
  const v4 = normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
  const parts = v4.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

export async function assertSafeConnectorUrl(
  rawUrl: string,
  allowedHosts: string[],
  allowLoopback = false,
  lookupImpl: typeof dnsLookup = dnsLookup
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new HandrailError("INVALID_REQUEST", `Invalid connector URL '${rawUrl}'`);
  }
  if (!allowLoopback && url.protocol !== "https:") {
    throw new HandrailError("FORBIDDEN", `Connector URL must use HTTPS (got ${url.protocol})`);
  }
  if (allowLoopback && url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HandrailError("FORBIDDEN", `Unsupported connector URL protocol '${url.protocol}'`);
  }
  if (url.username || url.password) {
    throw new HandrailError("FORBIDDEN", "Connector URL must not embed credentials");
  }
  const host = url.hostname.toLowerCase();
  const allowed = new Set(allowedHosts.map((h) => h.toLowerCase()));
  if (!allowed.has(host)) {
    throw new HandrailError("FORBIDDEN", `Connector target host '${host}' is not in the explicit allowlist`);
  }
  if (!allowLoopback) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
      throw new HandrailError("FORBIDDEN", `Connector host '${host}' is blocked by SSRF policy`);
    }
    if (isIP(host)) {
      if (isPrivateOrBlockedIp(host)) {
        throw new HandrailError("FORBIDDEN", `Connector IP '${host}' is blocked by SSRF policy`);
      }
    } else {
      const records = await lookupImpl(host, { all: true });
      if (records.length === 0) {
        throw new HandrailError("EDGE_UNAVAILABLE", `DNS lookup returned no addresses for '${host}'`);
      }
      for (const rec of records) {
        if (isPrivateOrBlockedIp(rec.address)) {
          throw new HandrailError(
            "FORBIDDEN",
            `Connector host '${host}' resolved to private/blocked IP '${rec.address}' (SSRF blocked)`
          );
        }
      }
    }
  }
  return url;
}

export interface HttpActionConnectorConfig {
  name: string;
  baseUrl: string;
  allowedHosts: string[];
  compensationMode: CompensationMode;
  readPathTemplate: (ctx: ConnectorContext) => string;
  executePathTemplate: (ctx: ConnectorContext) => string;
  executeMethod?: "POST" | "PUT" | "PATCH";
  compensatePathTemplate?: (ctx: ConnectorContext, beforeState: Record<string, unknown>) => string;
  receiptPathTemplate?: (ctx: ConnectorContext) => string;
  healthPath?: string;
  redactFields?: string[];
  verifyPredicate: (ctx: ConnectorContext, observed: Record<string, unknown>) => boolean;
  authHeaders?: () => Record<string, string>;
  timeoutMs?: number;
  allowLoopback?: boolean;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: typeof dnsLookup;
  now?: () => Date;
}

export class HttpActionConnector implements ActionConnector {
  readonly name: string;
  readonly compensationMode: CompensationMode;

  private readonly cfg: HttpActionConnectorConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly lookupImpl: typeof dnsLookup;
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;

  private consecutiveFailures = 0;
  private circuitOpenedAtMs: number | null = null;

  constructor(cfg: HttpActionConnectorConfig) {
    this.name = cfg.name;
    this.compensationMode = cfg.compensationMode;
    this.cfg = cfg;
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.lookupImpl = cfg.lookupImpl ?? dnsLookup;
    this.now = cfg.now ?? (() => new Date());
    this.timeoutMs = cfg.timeoutMs ?? 10_000;
    this.failureThreshold = cfg.failureThreshold ?? 5;
    this.resetTimeoutMs = cfg.resetTimeoutMs ?? 30_000;
  }

  private assertCircuitClosed(): void {
    if (this.circuitOpenedAtMs !== null) {
      const elapsed = this.now().getTime() - this.circuitOpenedAtMs;
      if (elapsed < this.resetTimeoutMs) {
        throw new HandrailError("EDGE_UNAVAILABLE", `Circuit breaker open for connector '${this.name}'`);
      }
      // Half-open probe permitted
      this.circuitOpenedAtMs = null;
    }
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenedAtMs = null;
  }

  private recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.circuitOpenedAtMs = this.now().getTime();
    }
  }

  private redact(obj: Record<string, unknown>): { safe: Record<string, unknown>; redactedFields: string[] } {
    const blocked = new Set((this.cfg.redactFields ?? []).map((f) => f.toLowerCase()));
    const safe: Record<string, unknown> = {};
    const redacted: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      if (blocked.has(k.toLowerCase())) {
        safe[k] = "[REDACTED]";
        redacted.push(k);
      } else {
        safe[k] = v;
      }
    }
    return { safe, redactedFields: redacted.sort() };
  }

  private async requestJson(
    method: "GET" | "POST" | "PUT" | "PATCH",
    path: string,
    opts?: { body?: unknown; idempotencyKey?: string }
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    this.assertCircuitClosed();
    const base = this.cfg.baseUrl.replace(/\/$/, "");
    const targetUrl = await assertSafeConnectorUrl(
      `${base}${path}`,
      this.cfg.allowedHosts,
      Boolean(this.cfg.allowLoopback),
      this.lookupImpl
    );

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(opts?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts?.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
      ...(this.cfg.authHeaders ? this.cfg.authHeaders() : {}),
    };

    try {
      const res = await this.fetchImpl(targetUrl.toString(), {
        method,
        headers,
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
      if (res.status >= 500) {
        this.recordFailure();
      } else {
        this.recordSuccess();
      }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }

  async preview(ctx: ConnectorContext): Promise<ConnectorPreviewResult> {
    const res = await this.requestJson("GET", this.cfg.readPathTemplate(ctx));
    if (!res.ok) {
      return {
        ok: false,
        targetDigest: "",
        beforeState: {},
        proposedState: {},
        redactedFields: [],
        errorCode: res.status === 404 ? "ZERO_MATCH" : "EDGE_UNAVAILABLE",
        message: `Target read returned HTTP ${res.status}`,
      };
    }
    const targetDigest = sha256(res.data);
    const { safe: beforeState, redactedFields } = this.redact(res.data);
    const { safe: proposedState } = this.redact({ ...res.data, ...ctx.parameters });
    return {
      ok: true,
      targetDigest,
      beforeState,
      proposedState,
      redactedFields,
    };
  }

  async checkPreconditions(ctx: ConnectorContext, expectedTargetDigest: string): Promise<ConnectorPreconditionResult> {
    const res = await this.requestJson("GET", this.cfg.readPathTemplate(ctx));
    if (!res.ok) {
      return { ok: false, reason: `Precondition read failed with HTTP ${res.status}` };
    }
    const observedDigest = sha256(res.data);
    if (observedDigest !== expectedTargetDigest) {
      return {
        ok: false,
        observedDigest,
        reason: "External target state diverged since preview",
      };
    }
    return { ok: true, observedDigest };
  }

  async execute(ctx: ConnectorContext): Promise<ConnectorExecutionResult> {
    try {
      const res = await this.requestJson(this.cfg.executeMethod ?? "POST", this.cfg.executePathTemplate(ctx), {
        body: {
          proposal_id: ctx.proposalId,
          request_digest: ctx.requestDigest,
          parameters: ctx.parameters,
        },
        idempotencyKey: ctx.idempotencyKey,
      });
      if (!res.ok) {
        if (res.status >= 500) {
          return {
            status: "RECONCILIATION_REQUIRED",
            errorCode: "EDGE_UNAVAILABLE",
            message: `Ambiguous upstream HTTP ${res.status} during execute`,
          };
        }
        return {
          status: "FAILED",
          errorCode: res.status === 409 ? "STATE_CONFLICT" : "INVALID_REQUEST",
          message: `Connector target rejected execute with HTTP ${res.status}`,
        };
      }
      const externalId = String(res.data.id ?? res.data.receipt_id ?? ctx.idempotencyKey);
      return {
        status: "EXECUTED",
        externalId,
        receiptDigest: sha256({ externalId, proposalId: ctx.proposalId, requestDigest: ctx.requestDigest }),
      };
    } catch (err) {
      // Network timeout/disconnect after dispatch is ALWAYS ambiguous -> RECONCILIATION_REQUIRED
      return {
        status: "RECONCILIATION_REQUIRED",
        errorCode: "EDGE_UNAVAILABLE",
        message: `Upstream dispatch interrupted: ${(err as Error).message}`,
      };
    }
  }

  async verify(ctx: ConnectorContext, _execution: ConnectorExecutionResult): Promise<ConnectorVerificationResult> {
    try {
      const res = await this.requestJson("GET", this.cfg.readPathTemplate(ctx));
      if (!res.ok) {
        return { status: "UNAVAILABLE", reason: `Verification readback returned HTTP ${res.status}` };
      }
      const matched = this.cfg.verifyPredicate(ctx, res.data);
      const { safe } = this.redact(res.data);
      return matched
        ? { status: "VERIFIED", observedState: safe, observedDigest: sha256(res.data) }
        : {
            status: "MISMATCH",
            observedState: safe,
            observedDigest: sha256(res.data),
            reason: "Independent readback did not satisfy expected postcondition",
          };
    } catch (err) {
      return { status: "UNAVAILABLE", reason: (err as Error).message };
    }
  }

  async compensate(
    ctx: ConnectorContext,
    beforeState: Record<string, unknown>,
    execution: ConnectorExecutionResult
  ): Promise<ConnectorCompensationResult> {
    if (this.compensationMode === "none" || !this.cfg.compensatePathTemplate) {
      return {
        status: "COMPENSATION_NOT_SUPPORTED",
        reason: `Connector '${this.name}' explicitly declares compensationMode='none' (irreversible external side effect)`,
      };
    }
    const res = await this.requestJson("POST", this.cfg.compensatePathTemplate(ctx, beforeState), {
      body: {
        proposal_id: ctx.proposalId,
        original_external_id: execution.externalId ?? null,
        restore_state: beforeState,
      },
      idempotencyKey: `${ctx.idempotencyKey}:compensate`,
    });
    if (!res.ok) {
      return {
        status: res.status === 409 ? "COMPENSATION_BLOCKED" : "FAILED",
        reason: `Compensating action returned HTTP ${res.status}`,
      };
    }
    const externalId = String(res.data.id ?? `${ctx.idempotencyKey}:compensate`);
    return {
      status: "COMPENSATED",
      externalId,
      receiptDigest: sha256({ externalId, kind: "compensate", proposalId: ctx.proposalId }),
    };
  }

  async readReceipt(ctx: ConnectorContext): Promise<ConnectorReceipt | null> {
    if (!this.cfg.receiptPathTemplate) return null;
    const res = await this.requestJson("GET", this.cfg.receiptPathTemplate(ctx));
    if (res.status === 404 || !res.ok) return null;
    const externalId = String(res.data.id ?? res.data.external_id ?? ctx.idempotencyKey);
    return {
      proposalId: ctx.proposalId,
      idempotencyKey: ctx.idempotencyKey,
      externalId,
      effectDigest: sha256(res.data),
      observedAt: this.now().toISOString(),
    };
  }

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const res = await this.requestJson("GET", this.cfg.healthPath ?? "/health");
      return { ok: res.ok, detail: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}
```


## FILE: `packages/connectors/src/index.ts`

- Blob SHA: `5b6011d10a89b4b440e6d430fb9f172f4dc42fc43b483db186fbe28617c37af2`
- Characters: 65

```typescript
export * from "./types.js";
export * from "./http-connector.js";
```
