import { hasHumanPermission, type HumanPermission } from "@handrail/contracts";
import type { SessionInfo } from "../api";

export function getSessionRoles(session: SessionInfo | null): string[] {
  if (!session) return [];
  if (Array.isArray(session.roles) && session.roles.length > 0) {
    return session.roles;
  }
  return session.role ? [session.role] : [];
}

export function hasAnyRole(session: SessionInfo | null, ...allowed: string[]): boolean {
  const roles = getSessionRoles(session);
  return allowed.some((r) => roles.includes(r));
}

export function hasPermission(session: SessionInfo | null, permission: HumanPermission): boolean {
  if (!session) return false;
  if (Array.isArray(session.permissions) && session.permissions.length > 0) {
    return session.permissions.includes(permission);
  }
  return hasHumanPermission(getSessionRoles(session), permission);
}

export function isReadOnlyObserver(session: SessionInfo | null): boolean {
  return !hasAnyRole(session, "developer", "reviewer", "policy_admin", "security_admin", "org_owner");
}

export function canReviewProposals(session: SessionInfo | null): boolean {
  return hasPermission(session, "proposals.review");
}

export function canReconcileProposals(session: SessionInfo | null): boolean {
  return hasPermission(session, "proposals.reconcile");
}

export function canPublishPolicies(session: SessionInfo | null): boolean {
  return hasPermission(session, "policies.publish");
}

export function canManageSecurity(session: SessionInfo | null): boolean {
  return hasPermission(session, "environments.manage");
}

export function canManageAgents(session: SessionInfo | null): boolean {
  return hasPermission(session, "agents.manage");
}

export function canManageIntegrations(session: SessionInfo | null): boolean {
  return hasPermission(session, "integrations.manage");
}

export function canRespondToAlerts(session: SessionInfo | null): boolean {
  return hasPermission(session, "alerts.respond");
}

export function canViewBilling(session: SessionInfo | null): boolean {
  return hasPermission(session, "billing.read");
}

export function canReadOrganization(session: SessionInfo | null): boolean {
  return hasPermission(session, "org.read");
}

export function canManageOrgOidc(session: SessionInfo | null): boolean {
  return hasPermission(session, "org.manage_ownership");
}

export function canTriggerDemo(session: SessionInfo | null): boolean {
  return hasAnyRole(session, "developer", "reviewer", "policy_admin", "security_admin", "org_owner");
}
