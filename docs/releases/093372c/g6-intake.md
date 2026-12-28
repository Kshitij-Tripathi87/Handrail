# Gate G6 partner acceptance record

Candidate SHA: `093372c574a4ce5412f45ab4838f61290c68ed9af46695b21b60e908171b83a8`.

Proposed scope: 30 days, one partner, one environment, one PostgreSQL target, one `customer.set_support_tier@1` operation, shadow only. Maximum target writes: zero. Record a separate decision before any G7 work.

| Required evidence | Owner | Status |
| --- | --- | --- |
| Signed scope, approved database/schema/columns, dates, business and security contacts | Partner sponsor and Handrail release owner | Pending |
| Configured issuer, client ID, callback and observer groups. Successful observer login and out-of-group denial in the partner environment | Partner IdP admin | NOT RUN |
| DBA approval and verifier output for the actual `handrail_shadow_reader` role, including intended reads and denial of PII access and writes | Partner DBA | NOT RUN |
| Documented direct target access map for the agent, test using the actual principal, and disposition of any independent write path | Partner agent owner and security lead | NOT RUN |
| Approved region, Control Plane host and DB, customer-side Edge outbound connection, CA-verified target TLS, verified routing boundary | Hosting and Edge operators | NOT RUN |
| Secret and signing key ownership, rotation and recovery evidence, redaction review, retained backup and restore proof | Security and operations | NOT RUN |
| Retention, hosting and data processing agreement, deletion owner, maintenance and incident escalation | Partner sponsor and Handrail operations | Pending |
| Exact deployment SHA and image digests, first-connection approval, post-connection zero-write review | Partner DBA, security lead and release owner | NOT RUN |

Use the archived [onboarding and go/no-go runbook](https://github.com/Kshitij-Tripathi87/Handrail/blob/main/docs/runbooks/11-partner-shadow-onboarding-and-go-no-go.md) and [release evidence runbook](https://github.com/Kshitij-Tripathi87/Handrail/blob/main/docs/runbooks/12-release-qualification-and-evidence.md). Replace historical source references with the candidate above when recording evidence. Tests against the partner target must use the DBA-approved role and a DBA-approved verification procedure. Store secret references separately from this record.

| Decision field | Value |
| --- | --- |
| G6 decision | Blocked |
| Approved by partner and Handrail | Pending |
| Pilot start and end dates | Pending |
| Environment and evidence locations | Pending |

At pilot close, record the observation window, proposal denominator and counts by decision, partner-adjudicated false allows and false denies, unresolved observations, and observed target mutation count. The scorecard requires actual partner data and acceptance.
