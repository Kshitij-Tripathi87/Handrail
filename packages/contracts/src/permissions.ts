import { z } from "zod";
import { HandrailError } from "./errors.js";
import type { HumanRbacRole } from "./organizations.js";

/**
 * Canonical Handrail Human RBAC Permission Matrix.
 * Shared across Control Plane API, Proposal Domain Service, and Web Console
 * so authorization enforcement never drifts across scattered role-name checks.
 */
export const HumanPermission = z.enum([
  "environments.read",
  "environments.manage",
  "edges.read",
  "edges.manage",
  "agents.read",
  "agents.manage",
  "delegations.manage",
  "agent_runs.manage",
  "integrations.read",
  "integrations.manage",
  "proposals.read",
  "proposals.review",
  "proposals.reconcile",
  "outbox.read",
  "outbox.replay",
  "policies.read",
  "policies.simulate",
  "policies.publish",
  "alerts.read",
  "alerts.respond",
  "alerts.manage_rules",
  "audit.export",
  "evidence.export",
  "evidence.forensic_export",
  "notifications.read",
  "org.read",
  "org.manage_members",
  "org.manage_ownership",
  "billing.read",
  "billing.reconcile",
  "billing.manage",
]);
export type HumanPermission = z.infer<typeof HumanPermission>;

export const HUMAN_PERMISSION_MATRIX: Readonly<Record<HumanRbacRole, ReadonlySet<HumanPermission>>> = {
  org_owner: new Set<HumanPermission>([
    "environments.read",
    "environments.manage",
    "edges.read",
    "edges.manage",
    "agents.read",
    "agents.manage",
    "delegations.manage",
    "agent_runs.manage",
    "integrations.read",
    "integrations.manage",
    "proposals.read",
    "proposals.review",
    "proposals.reconcile",
    "outbox.read",
    "outbox.replay",
    "policies.read",
    "policies.simulate",
    "policies.publish",
    "alerts.read",
    "alerts.respond",
    "alerts.manage_rules",
    "audit.export",
    "evidence.export",
    "evidence.forensic_export",
    "notifications.read",
    "org.read",
    "org.manage_members",
    "org.manage_ownership",
    "billing.read",
    "billing.reconcile",
    "billing.manage",
  ]),
  security_admin: new Set<HumanPermission>([
    "environments.read",
    "environments.manage",
    "edges.read",
    "edges.manage",
    "agents.read",
    "agents.manage",
    "delegations.manage",
    "agent_runs.manage",
    "integrations.read",
    "integrations.manage",
    "proposals.read",
    "proposals.review",
    "proposals.reconcile",
    "outbox.read",
    "outbox.replay",
    "policies.read",
    "policies.simulate",
    "alerts.read",
    "alerts.respond",
    "alerts.manage_rules",
    "audit.export",
    "evidence.export",
    "evidence.forensic_export",
    "notifications.read",
    "org.read",
    "org.manage_members",
    "billing.read",
    "billing.reconcile",
  ]),
  policy_admin: new Set<HumanPermission>([
    "environments.read",
    "edges.read",
    "agents.read",
    "integrations.read",
    "proposals.read",
    "policies.read",
    "policies.simulate",
    "policies.publish",
    "alerts.read",
    "org.read",
    "billing.read",
  ]),
  reviewer: new Set<HumanPermission>([
    "environments.read",
    "edges.read",
    "agents.read",
    "agent_runs.manage",
    "integrations.read",
    "proposals.read",
    "proposals.review",
    "policies.read",
    "policies.simulate",
    "alerts.read",
    "alerts.respond",
    "org.read",
    "billing.read",
  ]),
  developer: new Set<HumanPermission>([
    "environments.read",
    "edges.read",
    "agents.read",
    "agents.manage",
    "integrations.read",
    "integrations.manage",
    "proposals.read",
    "policies.read",
    "policies.simulate",
    "alerts.read",
    "org.read",
  ]),
  auditor: new Set<HumanPermission>([
    "environments.read",
    "edges.read",
    "agents.read",
    "integrations.read",
    "proposals.read",
    "outbox.read",
    "policies.read",
    "policies.simulate",
    "alerts.read",
    "audit.export",
    "evidence.export",
    "notifications.read",
    "org.read",
    "billing.read",
  ]),
};

export function hasHumanPermission(
  roles: readonly string[] | string | undefined,
  permission: HumanPermission
): boolean {
  if (!roles) return false;
  const list = Array.isArray(roles) ? roles : [roles];
  for (const r of list) {
    const perms = HUMAN_PERMISSION_MATRIX[r as HumanRbacRole];
    if (perms?.has(permission)) return true;
  }
  return false;
}

export function getHumanPermissions(roles: readonly string[] | string | undefined): HumanPermission[] {
  if (!roles) return [];
  const list = Array.isArray(roles) ? roles : [roles];
  const out = new Set<HumanPermission>();
  for (const r of list) {
    const perms = HUMAN_PERMISSION_MATRIX[r as HumanRbacRole];
    if (perms) {
      for (const p of perms) out.add(p);
    }
  }
  return [...out];
}

export function assertHumanPermission(
  roles: readonly string[] | string | undefined,
  permission: HumanPermission,
  actionDescription?: string
): void {
  if (!hasHumanPermission(roles, permission)) {
    throw new HandrailError(
      "FORBIDDEN",
      actionDescription
        ? `Insufficient permissions (${permission}) to ${actionDescription}`
        : `Missing required permission '${permission}'`
    );
  }
}
