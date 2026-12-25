# Handrail — engineering handoff v1.0

**The controlled execution layer for AI agents.**

This package consolidates the founder's product and technical decisions, the agent architecture, persistent coding brief, design fixtures, and the original planning documents into a single repository-ready folder. It contains specifications and starter artifacts, not a working application. Do not deploy the SQL or policy to production as-is.

## Start development

1. Extract the entire `Handrail/` folder. Open it as the coding workspace (or copy these files into the actual Handrail repository after inspecting existing files; do not overwrite existing work blindly).
2. Read root `AGENTS.md` and `CONTEXT.md`. Read the three current Markdown specifications in `docs/` completely. Use Markdown for engineering context and Word/PDF for human review.
3. Inspect repository state and the available runtime. Establish the HR-01–HR-42 traceability matrix, freeze the typed action/state contract, record the threat model, and begin Day 1 of the 21-day development plan. Check the known contract discrepancies in CONTEXT.md before implementing any live execution.
4. Use `starter/policy.yaml` and `starter/001_init.sql` as reviewed design inputs. They are intentionally incomplete and must be adapted and tested. Place implemented, reviewed migrations and policy code inside the actual project structure; do not treat these fixtures as production controls.
5. Work through the plan with reproducible, actual test evidence. Report any missing infrastructure or unrun tests. Default to shadow/disabled until controls are proven; the 30-day customer pilot is shadow-only, and a customer live phase needs separate authorization.

## Coding agent kickoff prompt

> You are the senior product builder, architect and engineer for Handrail. Read AGENTS.md and CONTEXT.md, then the PRD, technology stack and application design in docs/. Treat them as the governing project baseline. Inspect the repository and current environment, map implementation gaps to the HR requirements and acceptance criteria, resolve the documented contract discrepancies, and begin Day 1 of the 21-day implementation plan. Build the smallest real vertical slice with the specified authority boundaries. Continue autonomously within authorized development scope, verify actual behavior, record evidence and update persistent status. Do not fabricate capabilities, test results, repository state, customer permissions or deployments.

## Contents and reading order

| Path | Purpose |
| --- | --- |
| `AGENTS.md` | Agent/worker architecture, runtime tools and communication, engineering agent rules |
| `CONTEXT.md` | Persistent mission, scope, stack, decisions, development process and release gates |
| `docs/Handrail_PRD.md` | Current requirements and acceptance catalogue; contains revised pilot/demo decisions |
| `docs/Handrail_Technology_Stack.md` | Technical stack, module allocation, verification and deployment |
| `docs/Handrail_Application_Design.md` | Web and planned desktop product experience |
| `docs/handrail_master_plan.md` | Original consolidated plan, including commercial hypotheses; earlier baseline |
| `docs/word/` | Four previously delivered DOCX documents |
| `docs/pdf/` | Three existing rendered PDF review copies (PRD, stack and application design) |
| `docs/architecture/` | Graphviz diagram sources, rendered PNGs and standalone Mermaid diagrams extracted from the Markdown |
| `starter/` | Original starter policy, state DB migration and fixture notes |
| `tools/build_handrail_docx.py` | Rebuild Word documents from Markdown and Graphviz diagrams |
| `MANIFEST.sha256` | SHA-256 checksums of packaged files, excluding the manifest itself |

**Precedence:** founder-approved decisions and the revised PRD supersede the earlier master plan where they conflict. The seven-minute demo is real synthetic execution in a disposable target, not live customer execution. The 30-day partner pilot is shadow-only. The proposed desktop client, additional connectors and model-assisted analysis are later scope. Pricing and commercial metrics are hypotheses.

## Document rebuild (optional)

The supplied review documents are ready to open. To regenerate, install Python 3.10+ with `python-docx` and `Pillow`, and install Graphviz (`dot` on your PATH). From the extracted folder run:

```sh
python -m pip install python-docx Pillow
python tools/build_handrail_docx.py
```

The adapted builder writes four new DOCX files and three PNG diagrams to `generated_docs/`, leaving the reference copies unchanged. It is a documentation tool, not Handrail's application build. Standalone `.mmd` files preserve the Mermaid source; use a compatible Mermaid renderer if desired. Rebuild pagination can differ by installed fonts and viewer.

## Integrity

From inside this folder on platforms with `sha256sum`, run `sha256sum -c MANIFEST.sha256` before making changes. The manifest is an integrity inventory for the handoff, not a digital signature or production evidence mechanism. It will naturally become stale as you implement the product.

## Day 2 development status (2026-12-25)

See [Day 2 qualification](docs/STATUS.md/handrail-day2-status.md). Historical
Day 1 material is design/scaffolding, not qualification evidence. This branch
is synthetic shadow-only. Do NOT use a customer database.

```sh
pnpm install --frozen-lockfile
pnpm -r --workspace-concurrency=1 build
pnpm -r typecheck
pnpm test
docker compose -f deploy/compose/compose.yaml up -d --build --wait
curl --fail http://127.0.0.1:3000/health
```

Run the demo with HANDRAIL_BASE_URL=http://127.0.0.1:3000 and
HANDRAIL_TOKEN=handrail-day2-local-demo-token, then
`pnpm --filter @handrail/demo-agent start`.
Run the local web development console separately with
`pnpm --filter @handrail/web dev`. The API uses a read-only target login;
approval and live dispatch are disabled. The known fixture policy expires on
2027-01-31 and needs deliberate renewal rather than automatically granting access.

Reset ONLY the disposable Compose volumes:
`docker compose -f deploy/compose/compose.yaml down -v`.
The integration script requires fresh separate PostgreSQL databases and
explicit HANDRAIL_DISPOSABLE_TEST=yes, STATE_ADMIN_URL, TARGET_ADMIN_URL,
DATABASE_URL, TARGET_DATABASE_URL and WORKER_DATABASE_URL.

## Day 3 identity and authorization (synthetic only)

See [Day 3 qualification](docs/STATUS.md/handrail-day3-status.md).
For existing disposable Day 2 Compose volumes, reset the fixture (destructive
ONLY to that disposable environment) or apply migrations 003 to their
respective databases as owner. Never reset customer data.

Console: run `pnpm --filter @handrail/web dev`, open
`http://127.0.0.1:5173`. Local demo usernames are `admin`, `approver`,
`viewer`, `developer`; each has its own fixture password
`handrail-local-<username>-demo`. These are public test fixtures, never
customer identities. The UI stores no bearer token. Opaque sessions are
HttpOnly, SameSite=Strict, expire in 30 minutes and are revoked on logout;
HTTPS origins also receive Secure cookies. Session mutating requests require
an exact trusted Origin and CSRF header. No privileged business mutation
is enabled yet, even with the right role.

Agent credential provisioning/rotation (local owner only):
- Generate 32 random bytes with a cryptographic RNG and distribute the token
  via a secret store, not source control. Persist only its SHA-256 digest in
  `agent_tokens` for an active agent principal with the explicit `agent` role.
- Set a bounded expiry and insert corresponding `agent_scopes` rows for the
  exact tenant/target/environment/operation, in one transaction.
- Revoke the old digest using `UPDATE handrail.agent_tokens SET active=false
  WHERE token_digest=$1` (parameterized); verify old requests return 401.
- Scope removal or principal/role revocation applies to the next request.
  In-flight dispatch revalidation is Day 10+, not qualified yet.

Real Day 3 checks run from `tools/day3-integration.mjs` with the same isolated
admin/app URLs as Day 2, plus WORKER_DATABASE_URL and WORKER_TARGET_DATABASE_URL.
Both real PostgreSQL servers must enforce passwords (SCRAM).
