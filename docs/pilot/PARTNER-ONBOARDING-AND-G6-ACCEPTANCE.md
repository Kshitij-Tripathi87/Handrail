# Handrail Shadow Pilot — Design Partner Onboarding & Gate G6 Acceptance Packet

**Release Scope:** Handrail Shadow Pilot MVP (1 design partner, 1 tenant, 1 `pilot-shadow` environment, 1 outbound-only Edge Gateway, 1 read-only PostgreSQL 16 target, 1 SDK/MCP AI agent, 30-day observation).
**Hard Safety Boundary:** **Gate G7 is STRICTLY DISABLED. Zero customer target database writes are authorized during this pilot.**

---

## 1. Pre-Ingestion Gate Checklist (Must Pass Before Connecting Any Partner System)

| Gate | Requirement | Verification Evidence | Sign-Off |
|---|---|---|---|
| **G6-1** | Dedicated AWS Account A (Control Plane) & AWS Account B (Evidence Security) deployed via `infra/aws/` | Terraform plan/apply output + `0` HIGH/CRITICAL Trivy findings | `[ ]` |
| **G6-2** | Live D5 AWS qualification passed (`KMS Ed25519 RAW`, `S3 COMPLIANCE` delete denied `403`, Independent Witness `409` fork rejection, CloudTrail S3 data events active) | Archived JSON from `node scripts/d5/qualify-aws-evidence.mjs` | `[ ]` |
| **G6-3** | Partner OIDC IdP configured with enforced MFA (`amr`/`acr` step-up) and group-to-role mapping (`org_owner`, `security_admin`, `policy_admin`, `reviewer`, `developer`, `auditor`) | Successful live OIDC login + MFA step-up audit event | `[ ]` |
| **G6-4** | Partner DBA executes `deploy/pilot/sql/001_handrail_shadow_reader.sql` creating a strictly `SELECT`-only PostgreSQL role on target DB | Positive + negative proof from `HANDRAIL_REQUIRE_PG_READONLY=1 pnpm --filter @handrail/tests test:pg-readonly` | `[ ]` |
| **G6-5** | Out-of-band `EvidenceTrustStoreV1` root fingerprint delivered to partner Security/Compliance contact (separate from Console download) | SHA-256 fingerprint confirmation email/ticket | `[ ]` |
| **G6-6** | Partner environment locked to `write_enabled = false` and Edge enrolled with `shadow_only = true` | `GET /v1/environments` + `GET /v1/edges` verification | `[ ]` |

---

## 2. 90-Minute Unassisted Partner Rehearsal Script

An external partner engineer (without founder intervention) executes these 8 steps end-to-end:

1. **Identity & Organization (0–15 min):**
   - Sign in via partner OIDC IdP with MFA.
   - Provision/enter the partner organization, invite a second team member (`reviewer` or `developer`), and confirm least-privilege access (`developer` cannot publish policies or approve; `auditor` is strictly read-only).
2. **Environment & Policy (15–25 min):**
   - Confirm the `pilot-shadow` environment has `write_enabled = false`.
   - Publish signed policy v1 requiring `reviewer` approval for `customer.set_support_tier@1` and run a dry-run simulation in **Policies**.
3. **Outbound Edge Enrollment & Read-Only Target Proof (25–45 min):**
   - Enroll an outbound-only Edge credential (`shadow_only = true`, `ttl_days = 30`) and place the bearer token in the customer's secret store (`/run/secrets/edge_token`).
   - Start `@handrail/edge-gateway` inside the partner VPC pointing at the `handrail_shadow_reader` PostgreSQL user.
   - Confirm Edge heartbeat appears healthy in **Agents & Edge** and run **Integrations -> Test Health**.
4. **Agent Integration via SDK / MCP (45–60 min):**
   - As `developer`, register a scoped agent client (`scopes: ["propose", "read"]`).
   - Submit a real shadow proposal (`mode: "shadow"`, `action_name: "customer.set_support_tier"`) using `@handrail/sdk`, `handrail-sdk` (Python), or `@handrail/mcp-server` with an `Idempotency-Key`.
5. **Policy Evaluation & Preview Inspection (60–70 min):**
   - Inspect the exact proposed action, read-only before-state preview, and deterministic policy decision in **Approvals** and **Proposals & Executions**.
6. **Human Review Decision Without Target Writes (70–78 min):**
   - As `reviewer` (with fresh MFA), record an approval or rejection decision.
   - Confirm the proposal completes in shadow boundary with **zero customer target writes** (verified via target DB `pg_stat_user_tables.n_tup_upd = 0` and Edge receipt).
7. **Deterministic Alert & Incident Drill (78–84 min):**
   - Confirm scheduled background workers (`control-plane-workers`) evaluate alert rules automatically (e.g., temporary Edge stop trips `edge_offline` and auto-resolves on restart).
8. **Independent Offline Evidence Verification (84–90 min):**
   - As `auditor`, inspect all **Five Independent Evidence Truths** in **Evidence & Verification** and download the server-generated `EvidenceBundleV2` JSON.
   - Verify offline on an air-gapped workstation using the out-of-band pinned trust store:
     ```bash
     npx @handrail/verify --bundle handrail-evidence-<proposalId>.json --trust-store partner-trust-store.json
     ```
   - Confirm exit code `0` and `ANCHORED` verification verdict across event chain v2, KMS Ed25519 SignedTreeHead, RFC 9162 Merkle inclusion proof, and Independent Witness receipt.

---

## 3. 30-Day Shadow Pilot Success KPIs & Exit Criteria

| Dimension | Target Over 30-Day Observation |
|---|---|
| **Unauthorized Target Writes** | Strictly `0` (database-enforced `handrail_shadow_reader` + Control Plane `write_enabled=false` + Edge `shadow_only=true`) |
| **Cross-Tenant Leakage / Auth Bypass** | `0` incidents |
| **Control Plane Availability & Latency** | >= 99.9% uptime, API p95 latency < 250 ms |
| **Evidence Anchoring Completeness** | 100% of audited proposals anchored to S3 Object Lock `COMPLIANCE` and co-signed by Independent Witness (`0` unresolved `FORK_DETECTED` or `evidence_chain_invalid`) |
| **Backup/Restore & Recovery Drills** | Measured RTO <= 30 min, RPO <= 5 min, 100% row-count parity |

> **Gate G7 Notice:** Completing the 30-day Shadow Pilot qualifies **Gate G6 (Shadow Pilot Acceptance)** only. Enabling live customer-system writes requires a separate, signed **Gate G7** security and operational release authorization.

---

## 4. Formal Gate G6 Sign-Off Block

- **Design Partner Technical Lead:** `__________________________` Date: `____________`
- **Design Partner Security / DBA Lead:** `______________________` Date: `____________`
- **Handrail Release Owner:** `________________________________` Date: `____________`
- **Verified Release Candidate SHA-256:** `<populate from exact CI-qualified commit>`
- **Archived D5 AWS Proof Report:** `<populate with S3/ticket link>`
