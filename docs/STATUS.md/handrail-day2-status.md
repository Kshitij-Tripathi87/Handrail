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
