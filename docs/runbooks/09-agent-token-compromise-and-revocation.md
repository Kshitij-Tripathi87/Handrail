# Runbook 09 — Agent Token Compromise and Revocation (`T09`)

## Trigger
Suspected leakage of an `hr_ag_<kid>_<secret>` bearer token, unexpected prompt-injection bursts, or decommissioned agent service.

## Procedure
1. Open `/agents` in Review Console or call `POST /v1/agents/:id/revoke` as `security_admin` / `org_owner`.
2. Control Plane rejects any subsequent API call using that token immediately with `401 UNAUTHENTICATED`, and broadcasts `revoked_agent_ids` in `/edge/v1/heartbeat` and signed bundles.
3. Review `/actions` filtered to pending proposals from the compromised `agent_id` and cancel or reject any open requests before approval/execution.
4. Provision a new agent identity with minimum required scopes (`action:<name>`) rather than reusing the old key ID.
