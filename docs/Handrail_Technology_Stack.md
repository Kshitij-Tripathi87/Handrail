# Handrail Technology Stack and Delivery Architecture

> This document preserves the original stack proposal. See [accepted architecture decisions](adr/) for the later Control Plane and Edge design and the [093372c release record](releases/093372c/release.md) for runtime evidence.

**Decision document | 21 December 2026 | Proposed choices, not installed or validated**

## 1. Architectural decision
Use a TypeScript modular monolith, PostgreSQL state store, a separately deployed worker process, React web console and customer-owned PostgreSQL operation adapter. Share schemas and contracts through one monorepo. Run locally with Docker Compose for the 21-day synthetic pilot; deploy customer-owned Compose only after the partner has approved its infrastructure and security model. This has fewer moving parts than separate microservices and leaves an explicit path to a split execution plane. A desktop client is a post-pilot deliverable and never an independent authorization plane.

## 2. Requirement allocation
| Capability | Suggested technology | Owner and verification | Delivery |
| --- | --- | --- | --- |
| Product requirements and traceability | Markdown in Git; issue tracker linked to HR identifiers | Founder maintains change history; review every release | P0 |
| Source and packages | Git, GitHub, pnpm workspaces | Branch protection, lockfile, dependency review | P0 |
| Language and runtime | TypeScript on a supported Node.js LTS release | Pin exact version and image digest in repo; CI type check | P0 |
| Contracts | OpenAPI 3.1, JSON Schema, Zod or equivalent runtime validation | One source of truth; schema compatibility and malformed-input tests | P0 |
| API | Fastify with typed handlers | Auth, rate limiting, body-size caps; integration tests | P0 |
| UI | React, Vite, React Router, accessible component primitives | WCAG-oriented keyboard and screen-reader testing | P0 |
| SDK | TypeScript package using fetch and typed errors | Contract tests against API; stable idempotency semantics | P0 |
| State store | PostgreSQL supported stable release; node-postgres and SQL migrations | Constraints, transactions, backup and restore tests | P0 |
| Worker queue | Transactional PostgreSQL outbox and leased worker | Crash tests and target operation ledger | P0 |
| Policy | Restricted typed policy format and deterministic evaluator | Default deny, immutable version and unit/fixture tests | P0 |
| Human identity | A real session provider with individual users, MFA where supported | Document provider setup; role revocation and CSRF tests | P0 pilot |
| Target adapter | node-postgres to reviewed target function with target ledger | Customer owns function/invariants; bypass and rollback tests | P0 |
| Web UI testing | Playwright; accessibility checks plus manual assistive-technology pass | Test keyboard, screen states and server auth | P0 |
| Unit and integration | Vitest or Node test runner; Testcontainers if Docker is available | Real Postgres integration and concurrency tests | P0 |
| Security | Dependabot or equivalent, secret scanning, Trivy/Grype; manual threat model | Treat scans as a supplement to code review | P0 |
| Telemetry | Structured logs and OpenTelemetry instrumentation; customer collector if available | Redaction, traces, health and unresolved-state alerts | P0 |
| CI and release | GitHub Actions, container images, SBOM tooling | Pin actions, protect branches, verify artifacts | P0 |
| Desktop client | Tauri with Rust shell and shared React UI; Electron is a fallback | Decide after native security and managed-install assessment | P1 |
| Production identity | OIDC provider, enterprise SSO and lifecycle management | Security review and cross-tenant tests | P1 |
| Future policy decision point | Open Policy Agent, only if richer external policy is validated | Benchmark policy tests; keep worker as enforcement point | P1 |
| Production platform | Customer VPC or managed cloud, managed PostgreSQL and secret manager | IaC, HA/failover tests, budget and region decision | P1 |

## 3. Repository and service boundaries
Recommended layout: `apps/api`, `apps/worker`, `apps/web`, `packages/contracts`, `packages/policy`, `packages/sdk`, `packages/evidence`, `adapters/postgres`, `db/migrations`, `test/fixtures`, `deploy/compose`, `docs`, and later `apps/desktop`. Keep policy evaluation pure and side effects inside reviewed adapters. API and worker share contracts and persistence code but run as separate processes so worker permissions can be smaller. No queues, Redis, Kubernetes or service mesh are needed on day 1.

## 4. API and persistence implementation
Publish an OpenAPI contract for proposal, read, approval, cancel, stop and receipt APIs. Use strict validation and authenticated identity context; never trust a tenant or role supplied by a model. Use SQL migration files reviewed alongside code; test migration on an empty DB and existing snapshot. Store request digest and tenant-scoped idempotency key; insert state transitions, events and outbox atomically. Use explicit optimistic concurrency checks. The starter migration intentionally omits authorization, append-only enforcement and target business logic and must be extended before use.

PostgreSQL row security can be part of later multi-tenancy, but table owners, superusers, bypass roles, session context and connection pooling require explicit treatment. Single-tenant schema foreign keys do not constitute SaaS isolation. See [PostgreSQL row security](https://www.postgresql.org/docs/18/ddl-rowsecurity.html). A security review must test actual grants as the application role.

## 5. Security architecture
Agent credentials cannot access target write credentials. The customer target role only executes an approved target function; the target function validates its resource version, authorized operation, ledger key and business invariants atomically. Guard against SQL injection with parameter binding and static operation names. Protect the state store and worker credentials, authenticate every request, require TLS, and use scoped human permissions, session hardening and CSRF controls. A production identity provider, MFA policy and customer role mapping remain procurement/security decisions. Fail closed if policy, authorization or required audit persistence cannot be checked.

## 6. Verification and validation toolchain
1. **Requirements:** map each HR requirement to a test ID, owner and evidence link; validate workflow relevance with a partner.
2. **Component verification:** type-check, lint, unit-test policy and schema, and test error behavior under invalid inputs.
3. **Integration:** use isolated real Postgres containers to test atomic target ledger, version conflicts, access control, migration and concurrent retries.
4. **System:** Playwright plus API tests exercise real approval, kill switch, action states, reconciliation and evidence verification.
5. **Resilience and security:** kill worker at state boundaries, test token revocation, run permission bypass tests and restore encrypted backups. Run third-party testing before broad production.
6. **Validation:** partner adjudicates representative shadow decisions, records false-allow and false-deny denominators, reviews customer-specific invariants and makes a written rollout decision.

CI should emit JUnit results, coverage where meaningful, image identifiers, migration results and a concise evidence manifest; a green pipeline is not a guarantee against bypasses or production readiness. Use synthetic data and ephemeral credentials. Preserve failing seeds for reproducibility.

## 7. Infrastructure and deployment
Pilot host: 4 vCPU, 8 GB RAM, 40 GB encrypted SSD as a starting sizing hypothesis; record load and resize on measured need. Docker Compose starts API/web, worker, state DB and a separate synthetic target DB; reverse proxy terminates TLS when exposed beyond loopback. Bind private interfaces, firewall database ports, separate volumes, mount secrets read-only and document image digest and backup location. Customer operations owns the VM and network unless a signed agreement says otherwise.

Post-pilot candidate: one managed cloud region with private subnets, managed PostgreSQL with tested point-in-time recovery, object storage for encrypted backups and independently anchored evidence, managed secret and key services, centralized observability, two or more service replicas and private customer connector. Provider choice (AWS/Azure/GCP), data locality, egress, tenancy and cost require a decision. Infrastructure-as-code using Terraform or OpenTofu is recommended only after provider selection and team review. Offline deployment requires a separate artifact distribution, rotation and signed policy process.

## 8. Deployment workflow
Developer changes → local checks → pull request and review → CI unit/integration/UI/security → publish a traceable candidate → deploy synthetic test → fault, restore and bypass tests → owner approves pilot version → customer installs with reviewed configuration → shadow-only 30-day trial → written decision on separate live extension. Pin migrations to binary compatibility; test rollback on an isolated backup. Do not present a signed image, SSO, SLA or HA as implemented before proof exists.

## 9. Cost and ownership
Track VM, storage, backups, network egress, identity provider, logging, support hours, engineering, penetration testing, audit and customer deployment separately. The prior $100–$500/month infrastructure range is a hypothesis and excludes labor and many third-party costs. Obtain vendor quotes before budgeting. Founder owns requirements and discovery; developer owns code and verification; partner owns business invariants, target privileges and explicit live approval; security owner owns threat review and incident response. Named individuals remain to be assigned.

## 10. Decisions and source references
Decide Git host/repository, exact Node and PostgreSQL supported versions, enterprise IdP and MFA, first customer network topology, device support, operational staffing and budget. Review before coding against official [Node.js releases](https://nodejs.org/en/about/previous-releases), [Fastify documentation](https://fastify.dev/docs/latest/), [Tauri architecture](https://tauri.app/concept/architecture/), [OpenTelemetry](https://opentelemetry.io/docs/what-is-opentelemetry/) and [OPA agent tooling](https://www.openpolicyagent.org/docs/agent-tool-calling). Version choice and availability may change; pin only after implementation environment is known.
