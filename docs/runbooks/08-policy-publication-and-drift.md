# Runbook 08 — Policy Publication and Drift (`T14`)

## Trigger
`policy_admin` or `org_owner` publishes an updated ruleset via `/policies` or `POST /v1/policies/:id/publish`.

## Procedure
1. Verify `default_decision: deny` and confirm `production` actions retain human approval (`ADR-006`).
2. Confirm Control Plane returned `invalidated_proposal_ids`: any open `PENDING_REVIEW` or `APPROVED` proposals signed under an older `policy_version` automatically transition to `REJECTED` (`terminal_reason: policy_drift`).
3. Edge Gateway downloads and verifies the new `SignedPolicyBundle` signature on its next refresh/heartbeat cycle; stale bundles past `POLICY_BUNDLE_MAX_AGE_SECONDS` fail closed automatically.
