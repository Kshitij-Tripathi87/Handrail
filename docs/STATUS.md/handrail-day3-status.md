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
