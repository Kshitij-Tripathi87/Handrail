# Runbook — Edge Disconnected, Heartbeat Stale & Credential Rotation

**Scope:** Customer-side outbound-only Handrail Edge Gateway (`@handrail/edge-gateway`)
**Trigger Alerts:** `edge_offline`, `edge_credential_expiring`

## 1. Diagnosing an Offline Edge (`edge_offline`)

1. Open **Infrastructure -> Agents & Edge** in the Handrail Console (or `GET /v1/edges`) and check `last_heartbeat_at` and credential status (`revoked_at`, `expires_at`).
2. Remember Handrail Edge is **outbound-only**: Handrail never opens inbound connections into the customer VPC. Verify on the customer host/container:
   - Outbound HTTPS `443` reachability to the Handrail Control Plane host.
   - Edge container health & logs (`docker logs handrail-edge` or ECS task logs) for HTTP `401` (expired/revoked Edge bearer token) or DNS/TLS errors.
   - Local target PostgreSQL read-only role reachability (`handrail_shadow_reader` — verify `pg_isready` and `SELECT 1`).
3. Inspect the Edge durable local journal (`HANDRAIL_EDGE_JOURNAL_PATH`) to verify whether in-flight tasks are waiting to flush receipts after reconnect.

## 2. Zero-Downtime Edge Credential Rotation (`edge_credential_expiring`)

Rotate Edge credentials at least 72 hours before expiry (or immediately on suspected compromise):

1. As `org_owner` or `security_admin` (fresh MFA step-up required), enroll a replacement shadow-only Edge credential:
   - Console: **Agents & Edge -> Enroll Edge** (or `POST /v1/environments/:envId/edges/enroll` with `{ "edge_name": "<name>-rot-YYYYMMDD", "shadow_only": true, "ttl_days": 30 }`).
2. Store the returned one-time `hr_edg_...` token strictly in the customer's secret manager / `/run/secrets/edge_token` file (mode `0600`).
3. Restart the customer Edge container with the new secret file and confirm a fresh heartbeat arrives in **Agents & Edge** within 30 seconds.
4. Revoke the old credential via **Agents & Edge -> Revoke** (or `POST /v1/edges/:oldCredId/revoke`). Verify the old token immediately returns `401 UNAUTHENTICATED`.

## 3. Suspected Credential Compromise

- **Revoke BEFORE replacing**: immediately revoke the compromised Edge credential (`POST /v1/edges/:id/revoke`) and activate the environment **Kill Switch** (`POST /v1/environments/:envId/kill-switch` with `{ "active": true, "reason": "Suspected Edge credential compromise" }`).
- Verify `edge_credentials.revoked_at` is set, rotate the partner read-only PostgreSQL password on the customer side, re-enroll a new Edge credential, verify clean heartbeats, then lift the kill switch.
