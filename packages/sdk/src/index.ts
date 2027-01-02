/**
 * Handrail TypeScript SDK — v1 (aligned to Handbook §7.3 /v1/change-proposals).
 * Agent integration client with stable idempotency and typed canonical errors.
 * Never exposes human-only approval, policy-publish, or kill-switch endpoints.
 */

import {
  isCanonicalHandbookErrorBody,
  TERMINAL_PROPOSAL_STATES,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type CanonicalErrorCode,
  type CreateAgentRunRequest,
  type CreateChangeProposalRequest,
  type CreateDelegationRequest,
  type ProposalState,
} from "@handrail/contracts";

export interface HandrailClientOptions {
  baseUrl: string;
  token: string;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  cookie?: string;
  csrfToken?: string;
}

export interface ProposeChangeResponse {
  proposal_id: string;
  status: ProposalState;
  request_digest: string;
  duplicate: boolean;
}

export interface ChangeStatusResponse {
  proposal: {
    id: string;
    tenant_id: string;
    environment_id: string;
    action_name: string;
    action_version: number;
    policy_version: number;
    mode: "shadow" | "live";
    status: ProposalState;
    terminal_reason: string | null;
    decision_source: string | null;
    reconciliation_required: boolean;
    request_digest: string;
    preview_digest: string | null;
    target_set_digest: string | null;
    revision: number;
    expires_at: string;
    undo_expires_at: string | null;
    created_at: string;
    updated_at: string;
  };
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

export interface ApplyChangeResponse {
  proposal_id: string;
  status: ProposalState;
}

export interface CancelChangeResponse {
  proposal_id: string;
  status: ProposalState;
  terminal_reason: string;
}

export interface AllowedActionDescriptor {
  action: string;
  version: number;
  inputSchema: Record<string, unknown>;
}

export interface AgentWhoamiResponse {
  authenticated: true;
  agent_id: string;
  client_id: string;
  tenant_id: string;
  environment_id: string;
  environment_name: string | null;
  write_enabled: boolean;
  scopes: string[];
  expires_at: string;
  delegation_id: string | null;
  delegation_depth: number;
}

export interface AgentRunRecord {
  id: string;
  tenant_id: string;
  environment_id: string;
  agent_id: string;
  delegation_id: string | null;
  status: AgentRunState;
  objective: string;
  allowed_actions: string[];
  limits: AgentRunLimits;
  usage: AgentRunUsage;
  current_step: number;
  cancel_requested: boolean;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export interface DelegationRecord {
  id: string;
  tenant_id: string;
  environment_id: string;
  root_agent_id: string;
  parent_delegation_id: string | null;
  delegate_name: string;
  key_id: string;
  depth: number;
  max_depth: number;
  scopes: string[];
  allowed_actions: string[];
  max_calls: number;
  used_calls: number;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export class HandrailSdkError extends Error {
  public readonly code: CanonicalErrorCode;
  public readonly status: number;
  public readonly requestId?: string;
  public readonly details?: unknown;

  constructor(params: {
    code: CanonicalErrorCode;
    message: string;
    status: number;
    requestId?: string;
    details?: unknown;
  }) {
    super(params.message);
    this.name = "HandrailSdkError";
    this.code = params.code;
    this.status = params.status;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isHandrailSdkError(v: unknown): v is HandrailSdkError {
  return v instanceof HandrailSdkError;
}

export class HandrailClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cookie?: string;
  private readonly csrfToken?: string;

  constructor(options: HandrailClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.timeoutMs = options.requestTimeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cookie = options.cookie;
    this.csrfToken = options.csrfToken;
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    rawText = false
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: rawText ? "text/plain" : "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...(this.csrfToken ? { "x-csrf-token": this.csrfToken } : {}),
        ...extraHeaders,
      };
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => null)) as unknown;
        if (isCanonicalHandbookErrorBody(errData)) {
          throw new HandrailSdkError({
            code: errData.error.code,
            message: errData.error.message,
            status: res.status,
            requestId: errData.error.request_id,
            details: errData.error.details,
          });
        }
        throw new HandrailSdkError({
          code: "INTERNAL_ERROR",
          message: `HTTP ${res.status}`,
          status: res.status,
        });
      }
      if (rawText) {
        return (await res.text()) as T;
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async whoami(): Promise<AgentWhoamiResponse> {
    return this.request<AgentWhoamiResponse>("GET", "/v1/agents/whoami");
  }

  async listAllowedActions(environment: string): Promise<AllowedActionDescriptor[]> {
    const res = await this.request<{ actions: AllowedActionDescriptor[] }>(
      "GET",
      `/v1/allowed-actions?environment=${encodeURIComponent(environment)}`
    );
    return res.actions;
  }

  async proposeChange(
    input: CreateChangeProposalRequest,
    options: { idempotencyKey: string }
  ): Promise<ProposeChangeResponse> {
    return this.request<ProposeChangeResponse>("POST", "/v1/change-proposals", input, {
      "Idempotency-Key": options.idempotencyKey,
    });
  }

  async getChangeStatus(proposalId: string): Promise<ChangeStatusResponse> {
    return this.request<ChangeStatusResponse>("GET", `/v1/change-proposals/${encodeURIComponent(proposalId)}`);
  }

  async getProposalEvents(
    proposalId: string,
    opts?: { cursor?: number; limit?: number }
  ): Promise<{
    proposal_id: string;
    events: Array<Record<string, unknown>>;
    chain_valid: { valid: boolean; brokenAt?: number };
    next_cursor?: number | null;
  }> {
    const qs = new URLSearchParams();
    if (opts?.cursor !== undefined) qs.set("cursor", String(opts.cursor));
    if (opts?.limit !== undefined) qs.set("limit", String(opts.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request("GET", `/v1/change-proposals/${encodeURIComponent(proposalId)}/events${suffix}`);
  }

  async createAgentRun(input: CreateAgentRunRequest): Promise<{ run: AgentRunRecord }> {
    return this.request<{ run: AgentRunRecord }>("POST", "/v1/agent-runs", input);
  }

  async getAgentRun(runId: string): Promise<{
    run: AgentRunRecord;
    steps: Array<Record<string, unknown>>;
    latest_checkpoint: Record<string, unknown> | null;
    trajectory: Array<Record<string, unknown>>;
  }> {
    return this.request("GET", `/v1/agent-runs/${encodeURIComponent(runId)}`);
  }

  async listAgentRuns(limit?: number): Promise<{ runs: AgentRunRecord[] }> {
    const suffix = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
    return this.request<{ runs: AgentRunRecord[] }>("GET", `/v1/agent-runs${suffix}`);
  }

  async pauseAgentRun(runId: string): Promise<{ run: AgentRunRecord }> {
    return this.request<{ run: AgentRunRecord }>("POST", `/v1/agent-runs/${encodeURIComponent(runId)}/pause`, {});
  }

  async resumeAgentRun(runId: string): Promise<{ run: AgentRunRecord }> {
    return this.request<{ run: AgentRunRecord }>("POST", `/v1/agent-runs/${encodeURIComponent(runId)}/resume`, {});
  }

  async cancelAgentRun(runId: string, reason?: string): Promise<{ run: AgentRunRecord }> {
    return this.request<{ run: AgentRunRecord }>(
      "POST",
      `/v1/agent-runs/${encodeURIComponent(runId)}/cancel`,
      reason ? { reason } : {}
    );
  }

  async createDelegation(input: CreateDelegationRequest): Promise<{ delegation: DelegationRecord; token: string }> {
    return this.request<{ delegation: DelegationRecord; token: string }>("POST", "/v1/agents/delegations", input);
  }

  async listDelegations(): Promise<{ delegations: DelegationRecord[] }> {
    return this.request<{ delegations: DelegationRecord[] }>("GET", "/v1/agents/delegations");
  }

  async revokeDelegation(delegationId: string): Promise<{ revoked: boolean; revoked_delegation_ids: string[] }> {
    return this.request<{ revoked: boolean; revoked_delegation_ids: string[] }>(
      "POST",
      `/v1/agents/delegations/${encodeURIComponent(delegationId)}/revoke`,
      {}
    );
  }

  async applyChange(proposalId: string): Promise<ApplyChangeResponse> {
    return this.request<ApplyChangeResponse>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(proposalId)}/apply`,
      {}
    );
  }

  async cancelChange(proposalId: string): Promise<CancelChangeResponse> {
    return this.request<CancelChangeResponse>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(proposalId)}/cancel`,
      {}
    );
  }

  async requestUndo(proposalId: string, reason: string): Promise<{ proposal_id: string; status: ProposalState }> {
    return this.request<{ proposal_id: string; status: ProposalState }>(
      "POST",
      `/v1/change-proposals/${encodeURIComponent(proposalId)}/undo`,
      { reason }
    );
  }

  async exportAudit(format: "jsonl" | "csv" = "jsonl"): Promise<string> {
    return this.request<string>(
      "GET",
      `/v1/audit/exports?format=${format}`,
      undefined,
      undefined,
      true
    );
  }

  async waitForTerminal(
    proposalId: string,
    options: { maxWaitMs?: number; pollIntervalMs?: number } = {}
  ): Promise<ChangeStatusResponse> {
    const maxWaitMs = options.maxWaitMs ?? 60_000;
    const intervalMs = options.pollIntervalMs ?? 500;
    const deadline = Date.now() + maxWaitMs;

    while (Date.now() < deadline) {
      const current = await this.getChangeStatus(proposalId);
      const st = current.proposal.status;
      if (
        st === "APPLIED" ||
        TERMINAL_PROPOSAL_STATES.has(st) ||
        (current.proposal.mode === "shadow" && st === "PROPOSED" && current.snapshot !== null)
      ) {
        return current;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return this.getChangeStatus(proposalId);
  }
}

export type { CanonicalErrorCode, CreateChangeProposalRequest, ProposalState };
