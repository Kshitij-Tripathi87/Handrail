/**
 * Handrail TypeScript SDK — v1.
 * Agent/client integration. Stable idempotency semantics.
 *
 * Usage:
 *   const client = new HandrailClient({ baseUrl, token });
 *   const result = await client.propose(proposal, { idempotencyKey });
 *   const status = await client.getAction(result.actionId);
 *   const receipt = await client.getReceipt(result.actionId);
 *   await client.cancel(result.actionId);
 */

import type {
  Proposal,
  ActionState,
  PolicyResult,
  ActionReadback,
  ActionEvent,
  ErrorCode,
} from "@handrail/contracts";

export interface HandrailClientOptions {
  baseUrl: string;
  token: string;
  requestTimeoutMs?: number;
}

export interface ProposeOptions {
  idempotencyKey: string;
  organizationId: string;
  agentId: string;
}

export interface ProposeResult {
  actionId: string;
  state: ActionState;
  requestDigest: string;
  policyResult?: PolicyResult;
  error?: { code: ErrorCode; message: string; details?: unknown };
}

export interface GetActionResult {
  actionId: string;
  state: ActionState;
  currentSupportTier?: string;
  proposedSupportTier?: string;
  observedResourceVersion?: number;
  events: ActionEvent[];
  readback?: ActionReadback;
  error?: { code: ErrorCode; message: string };
}

export interface GetReceiptResult {
  actionId: string;
  state: ActionState;
  events: ActionEvent[];
  readback?: ActionReadback;
  checkpointAnchor?: { sequence: number; digest: string; exportedAt: string };
  redactedFields: string[];
  limitations: string[];
  error?: { code: ErrorCode; message: string };
}

export interface CancelResult {
  actionId: string;
  state: ActionState;
  error?: { code: ErrorCode; message: string };
}

export function isHandrailError(v: unknown): v is { code: ErrorCode; message: string } {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof (e as { code?: unknown }).code === "string" &&
    typeof (e as { message?: unknown }).message === "string"
  );
}

export class HandrailClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeout: number;

  constructor(options: HandrailClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.timeout = options.requestTimeoutMs ?? 30_000;
  }

  private async request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    headers?: Record<string, string>
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.token}`,
          ...headers,
        },
        body: body != null ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timer);

      const data = await response.json() as T;

      if (!response.ok && !(response.status === 422 && (data as {state?: string}).state === "DENIED")) {
        const err = (data as { error?: { code: ErrorCode; message: string } }).error;
        throw Object.assign(
          new Error(err?.message ?? `HTTP ${response.status}`),
          { code: err?.code ?? "INTERNAL_ERROR", status: response.status }
        );
      }

      return data;
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  /**
   * Submit a typed proposal. Idempotent within the same organization.
   * Same key + same content = same action (returns cached actionId).
   * Same key + different content = 409 Conflict.
   */
  async propose(
    proposal: Proposal,
    options: ProposeOptions
  ): Promise<ProposeResult> {
    return this.request<ProposeResult>("POST", "/v1/actions", {
      proposal,
    }, {
      "Idempotency-Key": options.idempotencyKey,
    });
  }

  /**
   * Poll for action status.
   * Do not treat a non-terminal state as failure.
   * Do not treat a terminal state as automatically verified — inspect readback.
   */
  async getAction(actionId: string, organizationId: string): Promise<GetActionResult> {
    return this.request<GetActionResult>(
      "GET",
      `/v1/actions/${actionId}?organizationId=${encodeURIComponent(organizationId)}`
    );
  }

  /**
   * Retrieve scoped evidence receipt for an action.
   */
  async getReceipt(actionId: string, organizationId: string): Promise<GetReceiptResult> {
    return this.request<GetReceiptResult>(
      "GET",
      `/v1/actions/${actionId}/receipt?organizationId=${encodeURIComponent(organizationId)}`
    );
  }

  /**
   * Cancel a pending action (only valid before dispatch).
   */
  async cancel(actionId: string, organizationId: string): Promise<CancelResult> {
    return this.request<CancelResult>("POST", `/v1/actions/${actionId}/cancel`, {
      organizationId,
    });
  }

  /**
   * Wait for a terminal state with bounded polling.
   * Returns when state is terminal OR timeout reached.
   * Does NOT treat pending as failure.
   */
  async waitForTerminal(
    actionId: string,
    organizationId: string,
    options: { maxWaitMs?: number; pollIntervalMs?: number } = {}
  ): Promise<GetActionResult> {
    const maxWait = options.maxWaitMs ?? 60_000;
    const interval = options.pollIntervalMs ?? 2_000;
    const deadline = Date.now() + maxWait;

    while (Date.now() < deadline) {
      const result = await this.getAction(actionId, organizationId);
      const terminalStates: ActionState[] = [
        "VERIFIED", "FAILED", "RECONCILIATION_REQUIRED",
        "DENIED", "REJECTED", "CANCELLED", "EXPIRED",
      ];
      if (terminalStates.includes(result.state)) {
        return result;
      }
      await new Promise((r) => setTimeout(r, interval));
    }

    // Timed out — return last known state (not a failure, just unresolved)
    return this.getAction(actionId, organizationId);
  }
}

export type { ActionState, Proposal, PolicyResult, ActionReadback, ActionEvent, ErrorCode };
