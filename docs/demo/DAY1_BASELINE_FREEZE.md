# Handrail — Day 1 Baseline Freeze & 12-Day Demo Gap Audit

**Prepared:** 27 December 2026 (UTC)  
**Programme Day:** Day 1 of 12 (`HR-D12-001`, `HR-D12-002`, `HR-D12-003`; demo target 7 January 2027)  
**Repository:** `Kshitij-Tripathi87/Handrail` (`sha256` git object format on GitHub)  
**Authority:** `docs/HANDRAIL_MASTER_SPECIFICATION.md`, `docs/adr/ADR-007.md`, `docs/adr/ADR-008.md`

---

## 1. Exact Git, PR & CI Provenance (`HR-D12-001`)

| Branch / PR | Exact SHA-256 | Status (27 Dec 2026) | Exact CI Qualification |
|---|---|---|---|
| `origin/main` | `6f291be591c60b85b387d02263c781d0f201995f833a9bbf4282c772bbe404fa` | Default branch | [Run 51987759137](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/51987759137) — `success` |
| PR #14 (`feat/production-identity-membership`) | `8784f29e0af22cfe8a588811d18be8f9ce729f99958c363d1ca2d236130fc4ef` | **MERGED** into `main` | Qualified before merge |
| PR #15 (`feat/production-identity-session`) | `7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f` | **MERGED** into `main` | Qualified before merge |
| PR #16 (`docs/complete-implementation-dossier`) | `a17e768fe6a739bca626d68998eb327448a563659f7c8eadef92b1bea16a4e08` | **CLOSED** (unmerged) | Superseded candidate snapshot |
| PR #17 (`feat/hosted-control-plane-mvp` base) | `8ffff7ec0a08d3d401972ac20d53fa3b2b11af6a1e6c6b4a3622b8b9c32c678c` | **MERGED** into `main` | [Run 51980265291](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/51980265291) — 15/15 `success` |
| PR #18 (`feat/hosted-control-plane-mvp` follow-up) | `1bca34ecc37e7e4a8cea86bcfe74739c1860ddafcc771bbdcdcafb50ce550696` | **OPEN** (unmerged) | [Run 52063858645](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/52063858645) — **15/15 `success`** |

### Active vs. Legacy Migration Lineage
- **Active PostgreSQL Control Plane chain:** `002_handbook_v1_schema.sql` → `003_backend_scale_rls_and_harness.sql` → `004_production_identity_membership.sql` → `005_organization_lifecycle_and_discovery.sql` → `006_billing_metering_and_subscriptions.sql` → `007_edge_credentials_and_enrollment.sql` (PR #18).
- **Active SQLite Control Plane chain:** `db/sqlite/001_control_plane.sql` → `002` → `003` → `004` → `005_edge_credentials.sql` (PR #18).
- **Active target schemas:** `db/target/002_customers_pg.sql`, `002_customers_mysql.sql`, `002_customers_sqlite.sql` (`customers` + `handrail_execution_receipt`).
- **Superseded v0 starter SQL (do not apply to Handbook v1+ DBs):** `db/migrations/001_init.sql`, `002_demo_shadow.sql`, `003_identity_authorization.sql`, `db/target/001_target.sql`.

---

## 2. Canonical Action Contract Freeze (`HR-D12-002`)

Per accepted **ADR-007** (`docs/adr/ADR-007.md`) and **ADR-008** (`docs/adr/ADR-008.md`), the single canonical pilot & synthetic demo action is **`customer.set_support_tier@1`** (48 tracked files):

- **Target table:** `customers` (`customer_id` PK, `concurrency_columns: [version, updated_at]`, `support_tier IN ('standard', 'priority')`)
- **PII minimization:** `display_columns: [customer_id, support_tier]`; `redact_columns: [email, phone, payment_reference]` (omitted from partner shadow `SELECT` read sets)
- **Limits & approval:** `max_rows: 1`, `production_requires_human_approval: true`
- **Target operation ledger:** `handrail_execution_receipt` (`UNIQUE (proposal_id, kind, request_digest)`), inserted atomically inside the same `REPEATABLE READ` + `FOR UPDATE` transaction as the target update (`packages/db-adapters/src/postgres.ts`)
- **Undo mode:** `conditional_restore_changed_columns` (`UNDO_BLOCKED` on target drift)

### Audit of Remaining Legacy `account.set_support_tier` References
1. **Accepted ADRs:** `docs/adr/ADR-007.md`, `docs/adr/ADR-008.md` (documents the freeze decision — keep unchanged).
2. **Preserved legacy v1 test fixtures:** `packages/action-contracts/src/defaults.ts` (`DEMO_ACCOUNT_SET_SUPPORT_TIER_YAML`), `packages/contracts/src/index.ts`, `packages/contracts/tests/contracts.test.ts`, `packages/policy/tests/policy.test.ts` (keep labeled legacy fixture; do not use in demo).
3. **Superseded v0 SQL & scripts:** `db/migrations/002_demo_shadow.sql`, `003_identity_authorization.sql`, `db/target/001_target.sql`, `starter/policy.yaml`, `tools/day3-integration.mjs` (do not run in demo Compose).
4. **Historical design docs:** `AGENTS.md`, `CONTEXT.md`, `docs/Handrail_PRD.md`, `docs/handrail_master_plan.md` (superseded by ADR-008).

---

## 3. Synthetic Demo Topology & Execution Status (`HR-D12-003`)

| Surface | Qualification Status | Notes |
|---|---|---|
| `deploy/compose/compose.local-demo.yaml` (PG 16 CP + PG 16 target + Node 24 API/Web/Edge, pinned image digests) | **CI PASS** ([Run 52063858645](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/52063858645) job `160983214497`); **Local Windows: `NOT_RUN`** | Docker is not installed on the local Windows workstation; CI verified Compose boot, network separation (`customer-private-net` internal), Gitleaks, Trivy, Syft SBOMs, and PG 16 backup/restore rehearsal. |
| Native Windows demo (`pnpm demo:live`, `tests/demo/start-hosted-demo.ts`) | **Local Node v24.24.0 PASS** (`--smoke-exit`) | Disposable SQLite databases + loopback RS256/PKCE Demo OIDC IdP + 2 live Edge Gateways + compiled Tailwind Web Console on `http://127.0.0.1:4173`. Explicitly SQLite synthetic demo — not a PG 16 qualification. |

**Identified Day 1 Topology Gap (for Day 2):** `compose.local-demo.yaml` mounts `db/target/002_customers_pg.sql` (schema only) without a deterministic synthetic row seed/reset SQL script (`cus_101`..`cus_105`).

---

## 4. Day 1–12 Demo Readiness Gap Matrix (`HR-D12-001` .. `HR-D12-022`)

| Day | Tasks | Status on `1bca34ec` | Concrete Remaining Work |
|---|---|---|---|
| **Day 1** | `HR-D12-001..003` | **DONE** | Baseline frozen; PR #18 opened for `1bca34ec` |
| **Day 2** | `HR-D12-004..006` | **PARTIAL** | Add deterministic PG synthetic seed/reset SQL wired into `compose.local-demo.yaml`; add explicit `synthetic-demo-only` MFA banner in Demo IdP |
| **Day 3** | `HR-D12-007..008` | **DONE** | Capture clean trace artifact with before/after DB snapshots during rehearsal |
| **Day 4** | `HR-D12-009..010` | **DONE** | Optional: add additive PG `stored_function` fixture on `public.customers` if desired |
| **Day 5** | `HR-D12-011..012` | **DONE** | Tie `reference-agent` into a 1-command rehearsal script -> live CP -> Edge -> verifier CLI |
| **Day 6** | `HR-D12-013..014` | **DONE** | Export structured `handrail-evidence/<proposal-id>/` bundle for happy path + replay |
| **Day 7** | `HR-D12-015..016` | **PARTIAL** | Add live **Stale Version** and **Lost-ACK `RECONCILIATION_REQUIRED`** demo trigger scenarios to `start-hosted-demo.ts` |
| **Day 8** | `HR-D12-017..018` | **PARTIAL** | Add one-click **Download Verifiable Evidence Bundle (JSON)** + exact `handrail-verify` command in `ExecutionInspector.tsx` |
| **Day 9** | `HR-D12-019..020` | **DONE in CI** | Archive exact PG 16 RLS / security / chaos / red-team / fuzz CI artifacts |
| **Day 10** | `HR-D12-021..022` | **DONE in CI** | Freeze PR #18 merge decision before Day 11 rehearsal |
| **Day 11** | Freeze & Rehearsal | **PENDING** | Clean DB reset rehearsal, offline CLI verify, independent boundary check, GO/NO-GO |
| **Day 12** | Demo & Archive | **PENDING** | Execute repeatable synthetic demo, offline verify, archive evidence & public-beta blockers |

## 5. Safety Boundaries Confirmed
- **Gate G7 (customer production writes):** Strictly disabled (`write_enabled: false` in production, `allowProductionApprovals: false`).
- **Payment gateway:** Deferred until post-demo validation.
- **Cloud / Compliance:** Zero AWS resources provisioned; no SOC 2 or ISO 27001 certification claimed.
