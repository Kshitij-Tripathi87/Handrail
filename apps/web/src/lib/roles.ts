export interface RoleDefinition {
  key: "org_owner" | "security_admin" | "policy_admin" | "reviewer" | "developer" | "auditor";
  label: string;
  summary: string;
  capabilities: string;
}

export const HUMAN_ROLE_DEFINITIONS: readonly RoleDefinition[] = [
  {
    key: "auditor",
    label: "Auditor",
    summary: "Read-only governance and evidence viewer",
    capabilities: "Inspect proposals, policies, Edges, audit trails, and export evidence bundles. Zero write or approval rights.",
  },
  {
    key: "developer",
    label: "Developer",
    summary: "Agent and integration builder (least-privilege)",
    capabilities: "Register/revoke agent identities, manage integration manifests, and simulate policies. Cannot approve proposals, change policies, export audit logs, or manage billing/members.",
  },
  {
    key: "reviewer",
    label: "Reviewer",
    summary: "Human approval authority (when environment permits writes)",
    capabilities: "Inspect redacted diffs and approve, reject, or request conditional undo on write-enabled environments with fresh MFA.",
  },
  {
    key: "policy_admin",
    label: "Policy Admin",
    summary: "Deterministic rule author",
    capabilities: "Simulate and publish versioned policy rulesets. Cannot approve proposals or manage credentials by default.",
  },
  {
    key: "security_admin",
    label: "Security Admin",
    summary: "Environments, Edges, agents, and incident recovery",
    capabilities: "Create shadow environments, enroll/revoke Edges and agent tokens, engage kill switches, reconcile, and manage non-owner members.",
  },
  {
    key: "org_owner",
    label: "Organization Owner",
    summary: "Full organization lifecycle and role governance",
    capabilities: "All security and policy administration plus organization lifecycle (suspend/close), billing, and granting/revoking org_owner roles.",
  },
] as const;

export function getRoleDefinition(roleKey: string): RoleDefinition | undefined {
  return HUMAN_ROLE_DEFINITIONS.find((r) => r.key === roleKey);
}
