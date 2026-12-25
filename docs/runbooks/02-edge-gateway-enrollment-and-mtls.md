# Runbook 02 — Edge Gateway Enrollment and Outbound Connectivity

## Trigger
New customer Edge Execution Gateway fails to claim tasks or heartbeats remain missing.

## Procedure
1. Verify egress firewall / `NetworkPolicy` allows outbound HTTPS (port 443) to `HANDRAIL_CONTROL_PLANE_URL` and DB access only inside customer private VPC. Zero inbound ports are required on Edge.
2. Verify `HANDRAIL_EDGE_TOKEN`, `HANDRAIL_TENANT_ID`, `HANDRAIL_ENVIRONMENT_ID`, and `HANDRAIL_PREIMAGE_KEY_HEX` (exact 64 hex chars / 32-byte AES-256-GCM key).
3. Verify `HANDRAIL_DEPLOYMENT_MODE` is not `local-dev` when `NODE_ENV=production`.
4. Confirm edge logs show successful Ed25519 bundle signature verification against `/edge/v1/keys`.
