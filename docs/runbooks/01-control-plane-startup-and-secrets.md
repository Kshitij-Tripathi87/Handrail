# Runbook 01 — Control Plane Startup and Secrets Hygiene

## Trigger
`control-plane-api` exits on startup with `INV-5` (`Startup aborted: insecure or missing ... in NODE_ENV=production`) or health checks fail.

## Procedure
1. Verify required production variables are injected from KMS/Vault (never default strings): `COOKIE_SECRET`, `CSRF_SECRET`, `HANDRAIL_SIGNING_PRIVATE_KEY`, `HANDRAIL_SIGNING_PUBLIC_KEY`.
2. Ensure `COOKIE_SECRET` and `CSRF_SECRET` are random >= 32-char strings and do not match dev defaults.
3. Confirm `DATABASE_URL` points to the Control Plane state database ONLY (never a target business DB; INV-3 forbids target drivers or credentials in `apps/control-plane-api`).
4. Verify `GET /health` returns `{ "status": "ok", "plane": "control-plane" }` and `GET /edge/v1/keys` returns active `kid` entries.
