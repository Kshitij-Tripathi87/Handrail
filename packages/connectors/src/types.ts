import type { CanonicalErrorCode } from "@handrail/contracts";

/**
 * Non-DB Action Connector contract (Plan Phase 2, AGENTS.md §1).
 * Explicitly models compensation as either a reviewed compensating action or `none`.
 * Never advertises universal rollback for external APIs, payments, emails, or deployments.
 */

export type CompensationMode = "compensating_action" | "none";

export interface ConnectorContext {
  proposalId: string;
  tenantId: string;
  environmentId: string;
  actionName: string;
  actionVersion: number;
  requestDigest: string;
  idempotencyKey: string;
  parameters: Record<string, unknown>;
}

export interface ConnectorPreviewResult {
  ok: boolean;
  targetDigest: string;
  beforeState: Record<string, unknown>;
  proposedState: Record<string, unknown>;
  redactedFields: string[];
  errorCode?: CanonicalErrorCode;
  message?: string;
}

export interface ConnectorPreconditionResult {
  ok: boolean;
  observedDigest?: string;
  reason?: string;
}

export interface ConnectorExecutionResult {
  status: "EXECUTED" | "FAILED" | "RECONCILIATION_REQUIRED";
  externalId?: string;
  receiptDigest?: string;
  errorCode?: CanonicalErrorCode;
  message?: string;
}

export interface ConnectorVerificationResult {
  status: "VERIFIED" | "MISMATCH" | "UNAVAILABLE";
  observedState?: Record<string, unknown>;
  observedDigest?: string;
  reason?: string;
}

export interface ConnectorCompensationResult {
  status: "COMPENSATED" | "COMPENSATION_NOT_SUPPORTED" | "COMPENSATION_BLOCKED" | "FAILED";
  externalId?: string;
  receiptDigest?: string;
  reason?: string;
}

export interface ConnectorReceipt {
  proposalId: string;
  idempotencyKey: string;
  externalId: string;
  effectDigest: string;
  observedAt: string;
}

export interface ActionConnector {
  readonly name: string;
  readonly compensationMode: CompensationMode;
  preview(ctx: ConnectorContext): Promise<ConnectorPreviewResult>;
  checkPreconditions(ctx: ConnectorContext, expectedTargetDigest: string): Promise<ConnectorPreconditionResult>;
  execute(ctx: ConnectorContext): Promise<ConnectorExecutionResult>;
  verify(ctx: ConnectorContext, execution: ConnectorExecutionResult): Promise<ConnectorVerificationResult>;
  compensate(
    ctx: ConnectorContext,
    beforeState: Record<string, unknown>,
    execution: ConnectorExecutionResult
  ): Promise<ConnectorCompensationResult>;
  readReceipt(ctx: ConnectorContext): Promise<ConnectorReceipt | null>;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
}
