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

export function isReadOnlyObserver(session: SessionInfo | null): boolean {
  return !hasAnyRole(session, "reviewer", "policy_admin", "security_admin", "org_owner");
}

export function canReviewProposals(session: SessionInfo | null): boolean {
  return hasAnyRole(session, "reviewer", "security_admin", "org_owner");
}

export function canReconcileProposals(session: SessionInfo | null): boolean {
  return hasAnyRole(session, "security_admin", "org_owner");
}

export function canPublishPolicies(session: SessionInfo | null): boolean {
  return hasAnyRole(session, "policy_admin", "org_owner");
}

export function canManageSecurity(session: SessionInfo | null): boolean {
  return hasAnyRole(session, "security_admin", "org_owner");
}

export function canTriggerDemo(session: SessionInfo | null): boolean {
  return hasAnyRole(session, "reviewer", "policy_admin", "security_admin", "org_owner");
}
