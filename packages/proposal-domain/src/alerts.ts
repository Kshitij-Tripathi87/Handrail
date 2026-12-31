import type {
  AlertInstanceRecord,
  AlertRuleRecord,
  AlertsOverviewResponse,
  AlertVolumeBucket,
  IncidentRecord,
  NoisyRuleSummary,
} from "@handrail/contracts";
import type { AlertInstanceRow, AlertRuleRow, ControlPlaneStore, IncidentRow } from "./store.js";

const EDGE_HEARTBEAT_STALE_MS = 5 * 60 * 1000;
const HOUR_MS = 3_600_000;

export function formatAlertRule(row: AlertRuleRow, envMap: ReadonlyMap<string, string>): AlertRuleRecord {
  return {
    ...row,
    ...(row.environment_id && envMap.has(row.environment_id)
      ? { environment_name: envMap.get(row.environment_id) }
      : {}),
  };
}

export function formatAlertInstance(
  row: AlertInstanceRow,
  envMap: ReadonlyMap<string, string>,
  ruleMap: ReadonlyMap<string, AlertRuleRow>
): AlertInstanceRecord {
  const rule = row.rule_id ? ruleMap.get(row.rule_id) : undefined;
  return {
    ...row,
    ...(row.environment_id && envMap.has(row.environment_id)
      ? { environment_name: envMap.get(row.environment_id) }
      : {}),
    ...(rule ? { rule_name: rule.name } : {}),
  };
}

export function formatIncident(row: IncidentRow, envMap: ReadonlyMap<string, string>): IncidentRecord {
  return {
    ...row,
    ...(row.environment_id && envMap.has(row.environment_id)
      ? { environment_name: envMap.get(row.environment_id) }
      : {}),
  };
}

export interface AlertTransitionEvent {
  tenantId: string;
  alert: AlertInstanceRow;
  transition: "firing" | "auto_resolved";
  routingChannel: string;
}

/**
 * Deterministically evaluates all enabled tenant alert rules against live persisted
 * Control Plane state, upserting deduplicated `alert_instances` and auto-resolving
 * cleared firing conditions.
 */
export async function evaluateTenantAlertRules(params: {
  store: ControlPlaneStore;
  tenantId: string;
  nowMs: number;
  environmentId?: string;
  brokenEvidenceAggregates?: readonly string[];
  onTransition?: (event: AlertTransitionEvent) => Promise<void> | void;
}): Promise<{ evaluated_rules: number; firing_upserted: number; auto_resolved: number }> {
  const { store, tenantId, nowMs, environmentId, brokenEvidenceAggregates, onTransition } = params;
  if (!store.listAlertRules || !store.upsertFiringAlertAtomic || !store.listAlertInstances) {
    return { evaluated_rules: 0, firing_upserted: 0, auto_resolved: 0 };
  }

  const nowIso = new Date(nowMs).toISOString();
  const [rules, envs, gateways, creds, proposals, dlqTasks, existingAlerts] = await Promise.all([
    store.listAlertRules(tenantId, environmentId),
    store.listEnvironments ? store.listEnvironments(tenantId) : Promise.resolve([]),
    store.listEdgeGateways ? store.listEdgeGateways(tenantId) : Promise.resolve([]),
    store.listEdgeCredentials ? store.listEdgeCredentials(tenantId) : Promise.resolve([]),
    store.listProposals(tenantId),
    store.listDeadLetterOutbox ? store.listDeadLetterOutbox(tenantId, 200) : Promise.resolve([]),
    store.listAlertInstances(tenantId, environmentId),
  ]);

  const proposalIds = proposals.map((p) => p.id);
  const [outboxCheckpoints, checkpointAnchors] = await Promise.all([
    store.listCheckpointOutboxForAggregates && proposalIds.length > 0
      ? store.listCheckpointOutboxForAggregates(tenantId, proposalIds)
      : Promise.resolve([]),
    store.listCheckpointAnchorsForAggregates && proposalIds.length > 0
      ? store.listCheckpointAnchorsForAggregates(tenantId, proposalIds)
      : Promise.resolve([]),
  ]);

  const envMap = new Map(envs.map((e) => [e.id, e]));
  const enabledRules = rules.filter((r) => r.enabled);
  const activeDedupeKeys = new Set<string>();
  let firingUpserted = 0;

  for (const rule of enabledRules) {
    const scopeEnvs = rule.environment_id
      ? envs.filter((e) => e.id === rule.environment_id)
      : envs;
    const scopeEnvIds = new Set(scopeEnvs.map((e) => e.id));
    const scopeLabel = rule.environment_id
      ? envMap.get(rule.environment_id)?.name ?? rule.environment_id.slice(0, 8)
      : "all environments";
    const windowCutoffMs = nowMs - rule.window_minutes * 60_000;

    let triggered = false;
    let summary = "";
    let linkedProposalId: string | null = null;
    const dedupeKey = `rule:${rule.id}:${rule.environment_id ?? "all"}`;

    switch (rule.rule_type) {
      case "edge_offline": {
        const scopeCreds = creds.filter((c) => scopeEnvIds.has(c.environment_id));
        const scopeGws = gateways.filter((g) => scopeEnvIds.has(g.environment_id));
        const gwById = new Map(scopeGws.map((g) => [g.id, g]));
        let offlineCount = 0;
        for (const c of scopeCreds) {
          const gw = gwById.get(c.edge_id);
          const badCred = c.revoked_at !== null || Date.parse(c.expires_at) <= nowMs;
          const staleHb =
            !gw || !gw.last_heartbeat_at || nowMs - Date.parse(gw.last_heartbeat_at) > EDGE_HEARTBEAT_STALE_MS;
          if (badCred || staleHb) offlineCount += 1;
        }
        // Also check gateways without credential rows (static/legacy dev tokens)
        const credEdgeIds = new Set(scopeCreds.map((c) => c.edge_id));
        for (const g of scopeGws) {
          if (credEdgeIds.has(g.id)) continue;
          if (
            g.status === "revoked" ||
            !g.last_heartbeat_at ||
            nowMs - Date.parse(g.last_heartbeat_at) > EDGE_HEARTBEAT_STALE_MS
          ) {
            offlineCount += 1;
          }
        }
        if (offlineCount >= rule.threshold) {
          triggered = true;
          summary = `${offlineCount} Edge Gateway(s) in ${scopeLabel} are offline, revoked, or missing a recent heartbeat (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "dlq_non_empty": {
        const matchingDlq = dlqTasks.filter((t) => scopeEnvIds.has(t.environment_id));
        if (matchingDlq.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = matchingDlq[0]?.proposal_id ?? null;
          summary = `${matchingDlq.length} dead-letter outbox task(s) in ${scopeLabel} require operator review (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "reconciliation_required": {
        const matching = proposals.filter(
          (p) =>
            scopeEnvIds.has(p.environment_id) &&
            (p.reconciliation_required || Boolean(p.operator_intervention_required))
        );
        if (matching.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = matching[0]?.id ?? null;
          summary = `${matching.length} proposal(s) in ${scopeLabel} require target outcome reconciliation or operator intervention (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "approval_sla_breach": {
        const overdue = proposals.filter(
          (p) =>
            scopeEnvIds.has(p.environment_id) &&
            p.status === "PENDING_REVIEW" &&
            Date.parse(p.created_at) <= windowCutoffMs
        );
        if (overdue.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = overdue[0]?.id ?? null;
          summary = `${overdue.length} proposal(s) in ${scopeLabel} have waited in PENDING_REVIEW longer than ${rule.window_minutes}m (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "policy_denial_spike": {
        const denied = proposals.filter(
          (p) =>
            scopeEnvIds.has(p.environment_id) &&
            p.status === "REJECTED" &&
            Date.parse(p.updated_at) >= windowCutoffMs
        );
        if (denied.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = denied[0]?.id ?? null;
          summary = `${denied.length} policy denial(s)/rejection(s) recorded in ${scopeLabel} over the last ${rule.window_minutes}m (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "checkpoint_unanchored_backlog": {
        const propEnvById = new Map(proposals.map((p) => [p.id, p.environment_id]));
        const unanchored = outboxCheckpoints.filter((cp) => {
          const pEnv = propEnvById.get(cp.aggregate_id);
          return pEnv && scopeEnvIds.has(pEnv) && cp.status !== "ACKNOWLEDGED";
        });
        if (unanchored.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = unanchored[0]?.aggregate_id ?? null;
          summary = `${unanchored.length} audit event commitment(s) in ${scopeLabel} are awaiting external checkpoint anchoring (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "kill_switch_engaged": {
        const engaged = scopeEnvs.filter((e) => e.kill_switch_state);
        if (engaged.length >= rule.threshold) {
          triggered = true;
          summary = `Emergency kill switch is engaged on ${engaged.map((e) => e.name).join(", ")}.`;
        }
        break;
      }

      case "approval_expiring": {
        const expiryHorizonMs = nowMs + rule.window_minutes * 60_000;
        const expiring = proposals.filter((p) => {
          if (!scopeEnvIds.has(p.environment_id) || p.status !== "PENDING_REVIEW") return false;
          const expMs = Date.parse(p.expires_at);
          return Number.isFinite(expMs) && expMs > nowMs && expMs <= expiryHorizonMs;
        });
        if (expiring.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = expiring[0]?.id ?? null;
          summary = `${expiring.length} pending approval(s) in ${scopeLabel} will expire within ${rule.window_minutes}m (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "edge_credential_expiring": {
        const expiryHorizonMs = nowMs + rule.window_minutes * 60_000;
        const expiringCreds = creds.filter((c) => {
          if (!scopeEnvIds.has(c.environment_id) || c.revoked_at !== null) return false;
          const expMs = Date.parse(c.expires_at);
          return Number.isFinite(expMs) && expMs > nowMs && expMs <= expiryHorizonMs;
        });
        if (expiringCreds.length >= rule.threshold) {
          triggered = true;
          summary = `${expiringCreds.length} Edge credential(s) in ${scopeLabel} expire within ${rule.window_minutes}m (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "evidence_chain_invalid": {
        const propById = new Map(proposals.map((p) => [p.id, p]));
        const broken = (brokenEvidenceAggregates ?? []).filter((aggId) => {
          const prop = propById.get(aggId);
          return !rule.environment_id || !prop || scopeEnvIds.has(prop.environment_id);
        });
        if (broken.length >= rule.threshold) {
          triggered = true;
          const linked = broken.find((aggId) => propById.has(aggId)) ?? null;
          linkedProposalId = linked;
          summary = `Tamper or hash-chain break detected in ${broken.length} aggregate(s) in ${scopeLabel} (threshold: ${rule.threshold}).`;
        }
        break;
      }

      case "witness_stale_or_fork": {
        const propEnvById = new Map(proposals.map((p) => [p.id, p.environment_id]));
        const degradedAnchors = checkpointAnchors.filter((a) => {
          const pEnv = propEnvById.get(a.aggregate_id);
          if (!pEnv || !scopeEnvIds.has(pEnv)) return false;
          if (a.state === "FORK_DETECTED" || a.state === "SIGN_FAILED" || a.state === "ARCHIVE_FAILED") {
            return true;
          }
          if (a.state === "WITNESS_PENDING" || (a.state === "ARCHIVED" && !a.anchored)) {
            return Date.parse(a.updated_at) <= windowCutoffMs;
          }
          return false;
        });
        if (degradedAnchors.length >= rule.threshold) {
          triggered = true;
          linkedProposalId = degradedAnchors[0]?.aggregate_id ?? null;
          summary = `${degradedAnchors.length} checkpoint anchor(s) in ${scopeLabel} are fork-detected, failed, or unwitnessed past ${rule.window_minutes}m (threshold: ${rule.threshold}).`;
        }
        break;
      }
    }

    if (triggered) {
      activeDedupeKeys.add(dedupeKey);
      const upserted = await store.upsertFiringAlertAtomic({
        tenantId,
        environmentId: rule.environment_id,
        ruleId: rule.id,
        dedupeKey,
        title: rule.name,
        summary,
        severity: rule.severity,
        linkedProposalId,
        nowIso,
      });
      firingUpserted += 1;
      if (upserted.created && onTransition) {
        await onTransition({
          tenantId,
          alert: upserted.alert,
          transition: "firing",
          routingChannel: rule.routing_channel,
        });
      }
    }
  }

  // Auto-resolve previously firing alerts whose enabled rule condition has cleared
  let autoResolved = 0;
  const enabledRuleIds = new Set(enabledRules.map((r) => r.id));
  const ruleById = new Map(enabledRules.map((r) => [r.id, r]));
  if (store.transitionAlertInstanceAtomic) {
    for (const alert of existingAlerts) {
      if (
        alert.rule_id &&
        enabledRuleIds.has(alert.rule_id) &&
        alert.status === "firing" &&
        !activeDedupeKeys.has(alert.dedupe_key)
      ) {
        const resolved = await store.transitionAlertInstanceAtomic({
          tenantId,
          alertId: alert.id,
          action: "auto_resolve",
          reason: "Underlying deterministic rule condition cleared",
          actorId: "control_plane_alert_engine",
          actorRole: "system",
          nowIso,
        });
        autoResolved += 1;
        if (resolved && onTransition) {
          await onTransition({
            tenantId,
            alert: resolved,
            transition: "auto_resolved",
            routingChannel: ruleById.get(alert.rule_id)?.routing_channel ?? "console_inbox",
          });
        }
      }
    }
  }

  return {
    evaluated_rules: enabledRules.length,
    firing_upserted: firingUpserted,
    auto_resolved: autoResolved,
  };
}

export function buildAlertsOverview(params: {
  rules: AlertRuleRow[];
  alerts: AlertInstanceRow[];
  envMap: ReadonlyMap<string, string>;
  nowMs: number;
}): AlertsOverviewResponse {
  const { rules, alerts, envMap, nowMs } = params;
  const ruleMap = new Map(rules.map((r) => [r.id, r]));

  const formattedRules = rules.map((r) => formatAlertRule(r, envMap));
  const formattedAlerts = alerts.map((a) => formatAlertInstance(a, envMap, ruleMap));

  const cutoff24h = nowMs - 24 * HOUR_MS;
  const activeAlerts = formattedAlerts.filter((a) => a.status === "firing" || a.status === "acknowledged");
  const firingCount = activeAlerts.filter((a) => a.status === "firing").length;
  const acknowledgedCount = activeAlerts.filter((a) => a.status === "acknowledged").length;
  const criticalActive = activeAlerts.filter((a) => a.severity === "critical").length;
  const warningActive = activeAlerts.filter((a) => a.severity === "warning").length;
  const silencedCount = formattedAlerts.filter((a) => a.status === "silenced").length;

  const resolved24hList = formattedAlerts.filter(
    (a) => a.status === "resolved" && a.resolved_at !== null && Date.parse(a.resolved_at) >= cutoff24h
  );
  const resolveDurationsMin = resolved24hList
    .map((a) => Math.max(0, Math.round((Date.parse(a.resolved_at!) - Date.parse(a.first_triggered_at)) / 60_000)))
    .sort((a, b) => a - b);
  const medianResolve =
    resolveDurationsMin.length > 0
      ? resolveDurationsMin[Math.floor(resolveDurationsMin.length / 2)]
      : null;

  // Build 24 real hourly buckets ending at the current hour
  const currentHourStart = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const start24h = currentHourStart - 23 * HOUR_MS;
  const hourlyVolume: AlertVolumeBucket[] = [];
  for (let i = 0; i < 24; i += 1) {
    const bStart = start24h + i * HOUR_MS;
    const d = new Date(bStart);
    const label = `${String(d.getUTCHours()).padStart(2, "0")}:00`;
    hourlyVolume.push({
      bucket_start: d.toISOString(),
      label,
      critical: 0,
      warning: 0,
      info: 0,
    });
  }

  for (const alert of formattedAlerts) {
    const ts = Date.parse(alert.last_triggered_at);
    if (!Number.isFinite(ts) || ts < start24h || ts >= currentHourStart + HOUR_MS) continue;
    const idx = Math.min(23, Math.max(0, Math.floor((ts - start24h) / HOUR_MS)));
    const bucket = hourlyVolume[idx];
    if (!bucket) continue;
    if (alert.severity === "critical") bucket.critical += 1;
    else if (alert.severity === "warning") bucket.warning += 1;
    else bucket.info += 1;
  }

  // Noisiest rules ranked strictly from real persisted firing counts
  const noisyByKey = new Map<string, NoisyRuleSummary>();
  for (const alert of formattedAlerts) {
    const key = alert.rule_id ?? alert.dedupe_key;
    const existing = noisyByKey.get(key);
    if (existing) {
      existing.trigger_count += alert.firing_count;
    } else {
      noisyByKey.set(key, {
        rule_id: alert.rule_id,
        rule_name: alert.rule_name ?? alert.title,
        environment_name: alert.environment_name ?? "all environments",
        trigger_count: alert.firing_count,
      });
    }
  }
  const noisiestRules = Array.from(noisyByKey.values())
    .sort((a, b) => b.trigger_count - a.trigger_count)
    .slice(0, 5);

  return {
    rules: formattedRules,
    alerts: formattedAlerts,
    summary: {
      active_count: activeAlerts.length,
      firing_count: firingCount,
      acknowledged_count: acknowledgedCount,
      critical_active: criticalActive,
      warning_active: warningActive,
      silenced_count: silencedCount,
      resolved_24h: resolved24hList.length,
      median_resolve_minutes_24h: medianResolve,
      enabled_rules_count: formattedRules.filter((r) => r.enabled).length,
    },
    hourly_volume: hourlyVolume,
    noisiest_rules: noisiestRules,
  };
}
