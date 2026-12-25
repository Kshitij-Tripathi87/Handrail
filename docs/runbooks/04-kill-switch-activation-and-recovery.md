# Runbook 04 — Kill Switch Activation and Recovery

## Trigger
Unexpected customer data drift, anomalous agent proposal spike, or active security incident.

## Immediate Containment
1. Authenticate as `security_admin` or `org_owner` in the Review Console (`/systems`) or via `POST /v1/environments/:id/kill-switch` with `{ "active": true, "reason": "<incident-id>" }`.
2. Verify response lists all automatically cancelled `PENDING_REVIEW` and `APPROVED` proposals (`terminal_reason: kill_switch_blocked`).
3. New `POST /v1/change-proposals` requests immediately fail with `503 KILL_SWITCH_ACTIVE`.
4. Check Review Console (`/actions`) for any proposals still in `APPLYING`: wait for Edge completion or reconcile (in-flight DB writes cannot be recalled mid-commit).

## Recovery
1. Resolve root cause (see Runbooks 08 & 09 if policy or token related).
2. Clear the kill switch with `{ "active": false, "reason": "Resolved <incident-id>" }`.
3. Trigger Edge bundle refresh / wait one heartbeat cycle before resubmitting proposals.
