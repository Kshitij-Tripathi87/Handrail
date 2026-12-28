# Handrail — Controlled Execution Layer for AI Agents

**Runtime baseline:** Node 24, pnpm 11.24.0 (`--frozen-lockfile`), PostgreSQL 16 (with FORCE RLS), MySQL 8.4, and SQLite 3.54.

> **Operating Boundary:** Handrail enforces a hard split between **30-day partner shadow observation** (database-enforced `SELECT`-only PostgreSQL role, server-locked `SHADOW` mode, OIDC observer console, zero customer-target writes) and the **local synthetic live demonstration** (disposable local fixtures in `deploy/compose/compose.local-demo.yaml`). Live customer writes (`Gate G7`) remain disabled until a separate signed launch decision, IdP-verified fresh MFA step-up, separation of duties, and a customer-reviewed write operation are approved.

## Quick Verification

```bash
corepack enable
corepack prepare pnpm@11.24.0 --activate
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r typecheck
pnpm -r lint
pnpm -r --filter '!@handrail/tests' test
pnpm --filter @handrail/tests test
```

## First-Customer Activation (Shadow-Only Default)

A new organization administrator signs in via OIDC, creates or selects an organization in the onboarding gate (provisioning a server-locked `pilot-shadow` environment and signed policy v1), and follows the live **Your first shadow proposal** checklist on **Overview**:

1. **Systems & Environments** (`/systems`): inspect the shadow-only boundary, enroll an outbound-only Edge Gateway with a short-lived one-time token, deploy via Docker Compose (`deploy/compose/compose.pilot-edge.yaml`) or Kubernetes Helm (`deploy/helm/edge-gateway`), and verify real heartbeat check-in (`Waiting for first heartbeat` until an authenticated heartbeat arrives).
2. **Agents** (`/agents`): register a dedicated environment-scoped agent identity (shadow-only agents are server-clamped to `propose, read`), copy the one-time bearer token into `HANDRAIL_TOKEN`, and run the **TypeScript SDK**, **Python SDK**, or **HTTP (curl)** quickstart for `customer.set_support_tier@1`.
3. **Actions & Evidence** (`/actions`, `/evidence`): inspect the policy decision, human-readable redacted diff, 5-stage lifecycle trace, and download a portable SHA-256 evidence bundle for offline verification (`@handrail/verify`).
4. **Organization & Usage** (`/organization`, `/billing`): invite separate reviewers, policy/security administrators, and read-only auditors, and view current active human seat counts and monthly proposal usage (commercial checkout and seat-day invoicing are deferred; commercial plans never authorize target writes).

## Synthetic demo

After building, run `pnpm demo:live` and open [Settings](http://127.0.0.1:4173/settings). Sign in with OIDC as the synthetic reviewer. In **Overview**, prepare a stale version or a lost acknowledgement. Approve the resulting proposal in **Approvals**, then open **Actions → Events** to inspect the decision and execution timeline. The stale case should end in **Stale**. The lost acknowledgement case should record reconciliation followed by **Applied** with verified readback.

Choose **Download evidence** in the action timeline and verify the file offline:

```sh
node packages/verify/dist/cli.js --bundle handrail-evidence-<proposal-id>.json
```

Use the downloaded filename in the command. The bundle holds the proposal and approval records, target receipt references and effect digests, verification attempts, and audit events. The manifest detects edits to the exported contents. An independently supplied checkpoint is needed to anchor the audit chain.

Run `pnpm demo:live --smoke-exit` to check that a stale attempt produces zero target receipts and a reconciled attempt produces exactly one.

## Product Layout

| Path | Responsibility |
| --- | --- |
| `apps/control-plane-api/` | Fastify Control Plane REST API (`/v1/*`, `/auth/oidc/*`, `/edge/v1/*`), zero target DB access, session-bound CSRF, strict production startup |
| `apps/edge-gateway/` | Outbound-only customer Edge Gateway runtime (`HANDRAIL_EDGE_SHADOW_ONLY=true` in production) |
| `apps/workers/` | Standalone Control Plane background worker runtime (advisory leader locks, lease sweeper, evidence chain verifier) |
| `apps/web/` | Modular React 18 / Vite 5 / Tailwind operator & organization console (`src/pages/`, `src/components/`, `src/lib/rbac.ts`) |
| `apps/reference-agent/` | Deterministic checkpointed workflow runner (`SQLite` checkpointer, bounded step/token/cost limits) |
| `packages/contracts/` | Canonical 12-state proposal lifecycle, strict Zod schemas, `canonicalizeJson`, and OpenAPI 3.1 contract (`openapi/control-plane.v1.yaml`) |
| `packages/action-contracts/` | Typed Action Registry (`customer.set_support_tier@1`), Ed25519 envelope signing & verification |
| `packages/policy/` | Pure deterministic policy evaluator (`ALLOW`, `REQUIRE_APPROVAL`, `DENY`, `NO_OP`) and field redaction |
| `packages/db-adapters/` | Parameterized PostgreSQL 16, MySQL 8.4, and SQLite target adapters + read-only PostgreSQL role verifier |
| `packages/edge-gateway/` | Edge assignment verifier, immutable policy bundle watermark, AES-256-GCM preimage store, local outbox |
| `packages/proposal-domain/` | Proposal domain service, atomic PostgreSQL/SQLite stores, organization lifecycle, invitations, `hr_ag_*` / `hr_edg_*` tokens |
| `packages/mcp-server/` | 5-tool MCP server (stdio + OAuth 2.1 RFC 8707 Streamable HTTP) |
| `packages/provider-adapters/` | Untrusted model output normalizers, tool-call firewall, and scrubbed replay cassettes |
| `packages/billing/`, `packages/billing-contracts/` | Metering ledger, atomic quota reservations, subscription state machine (commercial state never grants execution authority) |
| `packages/notifications/` | AES-256-GCM encrypted invitation queue and HTTPS SSRF-guarded email relay provider |
| `packages/evidence/`, `packages/verify/`, `packages/observability/` | Hash-chained audit receipts, standalone air-gapped offline verifier (`@handrail/verify`), Prometheus & OTLP telemetry |
| `packages/sdk/`, `packages/sdk-python/` | TypeScript and Python (`handrail-py`) client SDKs |
| `db/` | Control Plane PostgreSQL migrations (`002..007`), SQLite schema, and synthetic target database schemas/seeds |
| `deploy/` | Hardened Node 24 Dockerfiles, split Compose manifests (`local-demo`, `pilot-control-plane`, `pilot-edge`), Kubernetes Helm chart, and runtime SQL role templates |
| `scripts/` | Pilot read-only verifier, PostgreSQL backup/restore rehearsal, black-box probe, and local synthetic demo runner |
| `tests/` | Schema parity, multi-engine adapter contracts, integration, security boundaries, PG16 FORCE RLS/concurrency, chaos, fuzz, red-team, evals (`tests/fixtures/`), and Playwright OIDC E2E |

## Documentation (Archived on GitHub)

Design specifications, ADRs, threat models, compliance packs, and operational runbooks are kept out of the product folder and archived on GitHub in `main` and the [`docs/master-spec-and-day1-baseline`](https://github.com/Kshitij-Tripathi87/Handrail/tree/docs/master-spec-and-day1-baseline/docs) branch.
