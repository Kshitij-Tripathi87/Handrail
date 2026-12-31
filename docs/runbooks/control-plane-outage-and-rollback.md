# Runbook — Control Plane Outage, Workers Failure & Safe Rollback

**Scope:** Account A (`control-plane-api`, `control-plane-workers`, `control-plane-web`)
**Safety Invariant:** Outage or rollback MUST NEVER enable target writes or lift Gate G7 (`write_enabled=false`, `shadow_only=true`).

## 1. Triage & Immediate Health Verification

1. Check `/health` on `control-plane-api` (`:3000/health`) and `/healthz` + `/readyz` on `control-plane-workers` (`:3001/readyz`).
2. Inspect structured JSON logs in CloudWatch (`/ecs/handrail-pilot-acct-a/control-plane-api` and `control-plane-workers`) for:
   - `worker_tick_error`
   - `evidence_chain_tamper_detected` (CRITICAL — halt rollout and escalate immediately; see `reconciliation-and-incident-response.md`)
   - PostgreSQL connection/statement timeouts
3. Check `worker_heartbeats` in RDS PostgreSQL (`SELECT * FROM worker_heartbeats ORDER BY updated_at DESC;`) to verify which leader-locked loops (`sweeper`, `alert_evaluator`, `evidence_verifier`, `checkpoint_publisher`, `notifications`) stopped ticking.

## 2. Safe Containment During Control Plane Degradation

- Customer Edge gateways fail closed on Control Plane unavailability: no new proposals are dispatched and no target writes can execute.
- If a bad deployment is causing elevated 5xx rates or elevated p95 latency:
  1. ECS deployment circuit breaker automatically rolls back unhealthy new revisions.
  2. For manual rollback, update ECS service task definition to the previous digest-pinned ECR revision (`aws ecs update-service --force-new-deployment --task-definition <prev-rev>`).
  3. **Database migrations are strictly forward-only (`public.schema_migrations`).** Never run ad-hoc `DROP TABLE` or downward SQL against pilot data; roll back application binaries first while keeping backward-compatible schema columns intact.

## 3. Post-Recovery Verification

1. Confirm `GET /readyz` returns `200` on `control-plane-workers` with `db_reachable: true`.
2. Confirm `control-plane-api` p95 latency < 250 ms and 5xx rate = 0% for 15 minutes.
3. Confirm pending `checkpoint_outbox` rows drain cleanly to `ANCHORED` in Account B.
4. Record root cause and recovery timeline inside an auditable Handrail Incident record.
