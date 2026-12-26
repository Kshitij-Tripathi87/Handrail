import type { ProposalState } from "@handrail/contracts";

export interface ApiErrorBody {
  error: { code: string; message: string; request_id: string };
}

export class ConsoleApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ConsoleApiError";
  }
}

export interface AuthConfigInfo {
  oidc_enabled: boolean;
  local_login_enabled: boolean;
  production_mode: boolean;
  production_approvals_enabled: boolean;
  organization_membership_roles_enabled: boolean;
}

export interface SessionInfo {
  authenticated: boolean;
  id: string;
  tenant_id: string;
  role: string;
  mfa_verified: boolean;
  auth_method?: "local_dev" | "oidc";
  subject: string;
}

export interface ProposalSummary {
  id: string;
  tenant_id: string;
  environment_id: string;
  agent_id: string;
  action_name: string;
  action_version: number;
  policy_version: number;
  mode: "shadow" | "live";
  status: ProposalState;
  terminal_reason: string | null;
  decision_source: string | null;
  reconciliation_required: boolean;
  parameters: Record<string, unknown>;
  request_digest: string;
  preview_digest: string | null;
  target_set_digest: string | null;
  reason: string;
  revision: number;
  expires_at: string;
  undo_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProposalDetailResponse {
  proposal: ProposalSummary;
  snapshot: {
    row_count: number;
    pk_set_digest: string;
    redacted_diff: Array<{
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      redacted_columns: string[];
    }>;
  } | null;
  approval: {
    id: string;
    decision: "approved" | "rejected";
    reviewer_id: string;
    reason: string;
    expires_at: string;
  } | null;
}

export interface ProposalEventRow {
  id: string;
  sequence: number;
  event_type: string;
  actor_id: string;
  actor_role: string;
  payload: Record<string, unknown>;
  digest: string;
  occurred_at: string;
}

export interface EnvironmentInfo {
  id: string;
  name: string;
  mode?: "shadow_only" | "write_enabled";
  write_enabled: boolean;
  kill_switch_state: boolean;
  kill_switch_reason: string | null;
  active_policy_version: number | null;
  active_policy_digest: string | null;
  active_policy_rules: Record<string, unknown> | null;
  updated_at: string;
}

export interface AgentInfo {
  id: string;
  client_id: string;
  key_id: string;
  environment_id: string;
  scopes: string[];
  expires_at: string;
  revoked_at: string | null;
}

async function fetchCsrfToken(): Promise<string> {
  const res = await fetch("/auth/csrf", { credentials: "include" });
  if (!res.ok) throw new ConsoleApiError(res.status, "INTERNAL_ERROR", "Failed to fetch CSRF token");
  const json = (await res.json()) as { csrfToken: string };
  return json.csrfToken;
}

async function requestJson<T>(
  method: "GET" | "POST",
  url: string,
  body?: unknown,
  requireCsrf = false,
  rawText = false
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (requireCsrf) {
    headers["x-csrf-token"] = await fetchCsrfToken();
  }

  const res = await fetch(url, {
    method,
    credentials: "include",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as ApiErrorBody | null;
    if (parsed?.error) {
      throw new ConsoleApiError(res.status, parsed.error.code, parsed.error.message);
    }
    throw new ConsoleApiError(res.status, "INTERNAL_ERROR", `HTTP ${res.status}`);
  }

  if (rawText) {
    return (await res.text()) as T;
  }
  return (await res.json()) as T;
}

export const consoleApi = {
  health: () => requestJson<{ status: string; plane: string }>("GET", "/health"),
  authConfig: () => requestJson<AuthConfigInfo>("GET", "/auth/config"),
  me: () => requestJson<SessionInfo>("GET", "/auth/me"),
  login: (tenantId: string, username: string, password: string) =>
    requestJson<SessionInfo>("POST", "/auth/login", { tenant_id: tenantId, username, password }),
  logout: () => requestJson<{ loggedOut: boolean }>("POST", "/auth/logout", {}),
  listProposals: (status?: ProposalState) =>
    requestJson<{ proposals: ProposalSummary[] }>(
      "GET",
      status ? `/v1/change-proposals?status=${encodeURIComponent(status)}` : "/v1/change-proposals"
    ),
  getProposal: (id: string) => requestJson<ProposalDetailResponse>("GET", `/v1/change-proposals/${encodeURIComponent(id)}`),
  getProposalEvents: (id: string) =>
    requestJson<{ proposal_id: string; events: ProposalEventRow[]; chain_valid: { valid: boolean; brokenAt?: number } }>(
      "GET",
      `/v1/change-proposals/${encodeURIComponent(id)}/events`
    ),
  approveProposal: (id: string, previewDigest: string, policyVersion: number, reason: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/approve`,
      { preview_digest: previewDigest, policy_version: policyVersion, reason },
      true
    ),
  rejectProposal: (id: string, reason: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/reject`,
      { reason },
      true
    ),
  requestUndo: (id: string, reason: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/undo`,
      { reason },
      true
    ),
  reconcileProposal: (id: string, resolution: "APPLIED" | "FAILED", attestation: string, receiptId?: string) =>
    requestJson<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(id)}/reconcile`,
      { resolution, attestation, ...(receiptId ? { receipt_id: receiptId } : {}) },
      true
    ),
  listEnvironments: () => requestJson<{ environments: EnvironmentInfo[] }>("GET", "/v1/environments"),
  publishPolicy: (envId: string, rules: Record<string, unknown>) =>
    requestJson<{ policy: { version: number; digest: string }; invalidated_proposal_ids: string[] }>(
      "POST",
      `/v1/policies/${encodeURIComponent(envId)}/publish`,
      rules,
      true
    ),
  setKillSwitch: (envId: string, active: boolean, reason: string) =>
    requestJson<{ environment_id: string; kill_switch_active: boolean; cancelled_proposal_ids: string[] }>(
      "POST",
      `/v1/environments/${encodeURIComponent(envId)}/kill-switch`,
      { active, reason },
      true
    ),
  listAgents: () => requestJson<{ agents: AgentInfo[] }>("GET", "/v1/agents"),
  revokeAgent: (agentId: string) =>
    requestJson<{ revoked: boolean; agent_id: string }>("POST", `/v1/agents/${encodeURIComponent(agentId)}/revoke`, {}, true),
  registerWebhook: (url: string, secret: string) =>
    requestJson<{ id: string; url: string }>("POST", "/v1/webhooks/subscriptions", { url, secret }, true),
  exportAudit: (format: "jsonl" | "csv") =>
    requestJson<string>("GET", `/v1/audit/exports?format=${format}`, undefined, false, true),
};
