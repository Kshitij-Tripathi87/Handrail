# Requirements evidence: 093372c

Candidate: `093372c574a4ce5412f45ab4838f61290c68ed9af46695b21b60e908171b83a8`. The [candidate OpenAPI contract](https://github.com/Kshitij-Tripathi87/Handrail/blob/093372c574a4ce5412f45ab4838f61290c68ed9af46695b21b60e908171b83a8/packages/contracts/openapi/control-plane.v1.yaml) is authoritative for this candidate. The [historical matrix](https://github.com/Kshitij-Tripathi87/Handrail/blob/main/docs/requirements-traceability.md) maps the earlier case IDs.

An environment-verified row covers only the behavior identified in the evidence column, in the synthetic local environment. No requirement has partner acceptance. CI verified covers the named behavior or job scope on [run 52227985464](https://github.com/Kshitij-Tripathi87/Handrail/actions/runs/52227985464), with no extrapolation to a partner environment. Local environment rows are supported by the synthetic walkthrough and smoke.

| ID | Requirement | Evidence state | Qualification scope |
| --- | --- | --- | --- |
| HR-01 | Tenant and deployment identity | CI verified | OIDC and tenant role checks; real IdP pending |
| HR-02 | Machine credential lifecycle | CI verified | Machine credential scope and revocation tests |
| HR-03 | Human access and sessions | Environment verified | Four synthetic OIDC persona sessions; real IdP pending |
| HR-04 | Role and authority model | Environment verified | Owner tenant switching, reviewer approval, auditor access |
| HR-05 | Target registration | CI verified | Target adapter contract and onboarding flows; real target pending |
| HR-06 | Typed operation contract | Environment verified | customer.set_support_tier@1 exercised |
| HR-07 | Proposal authentication and validation | Environment verified | Typed agent proposal accepted via browser demo |
| HR-08 | Request idempotency | CI verified | Integration idempotency cases T10/T11 |
| HR-09 | State snapshot and diff | Environment verified | Read-only preview and stale conflict |
| HR-10 | Policy evaluation | CI verified | Pilot policy and offline evaluation jobs |
| HR-11 | Policy publication | CI verified | Policy drift case T14; no partner policy publication |
| HR-12 | Shadow evaluation | Environment verified | Shadow proposal and unchanged synthetic target |
| HR-13 | Approval creation | Environment verified | Synthetic human approval inbox |
| HR-14 | Approval decision | Environment verified | Synthetic reviewer submits approval binding |
| HR-15 | Revalidation before dispatch | Environment verified | Stale version refused after prior review |
| HR-16 | Execution worker and leases | CI verified | Concurrency and chaos jobs; synthetic dispatch exercised |
| HR-17 | Target operation ledger | Environment verified | One receipt per applied case, zero for stale |
| HR-18 | Readback verification | Environment verified | Verified readback and target state in browser rehearsal |
| HR-19 | Reconciliation workflow | Environment verified | Lost acknowledgement and receipt-based reconciliation |
| HR-20 | Stop and cancellation | CI verified | Stop and cancellation cases |
| HR-21 | Compensating actions | CI verified | Conditional undo cases T17/T18; not in walkthrough |
| HR-22 | Audit events | Environment verified | Action timeline and exported events |
| HR-23 | Evidence integrity | Environment verified | Original and corrupted bundle checked; independent checkpoint not run |
| HR-24 | Receipt export | Environment verified | Auditor downloads portable JSON; receipt references and effect digests |
| HR-25 | Data classification and retention | Implemented | Retention configuration and redaction available; partner agreement pending |
| HR-26 | Infrastructure and networking | CI verified | Split Compose job; real hosting and Edge connectivity not run |
| HR-27 | Secrets and key management | CI verified | Release scan and runtime configuration checks; live key rotation not run |
| HR-28 | Backup and recovery | CI verified | CI backup/restore rehearsal; partner restore not run |
| HR-29 | Operational observability | CI verified | Metrics/runtime checks; production observations not run |
| HR-30 | Evaluation harness | CI verified | Offline evaluation suite |
| HR-31 | Fault injection | Environment verified | Synthetic post-commit loss exercised |
| HR-32 | API contract and SDK | CI verified | Canonical OpenAPI and SDK jobs |
| HR-33 | Web overview | Environment verified | Owner Overview and environments |
| HR-34 | Action detail and approval UI | Environment verified | Reviewer approval, Actions and auditor download |
| HR-35 | Security and threat model | CI verified | Security and scan jobs; partner direct-access proof not run |
| HR-36 | Release and change management | Implemented | Exact SHA and qualification run pinned; release decision pending |
| HR-37 | Pilot agreement and onboarding | Implemented | G6 pack prepared; no partner agreement or start |
| HR-38 | Commercial metering | Implemented | Partial. Database-backed active-seat count; durable subscriptions, monthly accounting, enforcement and payment remain open |
| HR-39 | Desktop operator client | Not started | Desktop client deferred |
| HR-40 | Accessibility and interaction | CI verified | Browser and unit coverage; full assistive-technology review not run |
| HR-41 | Production readiness gate | Implemented | Separate release boundaries and G7 disabled; production operation not qualified |
| HR-42 | Partner evaluation and success | Not started | Actual partner observation window and scorecard not run |
