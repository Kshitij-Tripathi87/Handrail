import type {
  ActionState,
  Proposal,
  PolicyResult,
  ErrorCode,
  ActionReadback,
  ActionEvent,
} from "./index";

// ---------------------------------------------------------------------------
// API error response shape
// ---------------------------------------------------------------------------

export interface ApiErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    requestId?: string;
    details?: unknown;
  };
}

// ---------------------------------------------------------------------------
// POST /v1/actions
// ---------------------------------------------------------------------------

export interface CreateActionRequest {
  organizationId: string;
  idempotencyKey: string;
  proposal: Proposal;
  requestDigest: string;
  expectedResourceVersion: number;
}

export interface CreateActionResponse {
  actionId: string;
  state: ActionState;
  requestDigest: string;
  policyResult?: PolicyResult;
}

// ---------------------------------------------------------------------------
// GET /v1/actions/:id
// ---------------------------------------------------------------------------

export interface GetActionResponse {
  actionId: string;
  state: ActionState;
  proposal: Proposal;
  policyResult?: PolicyResult;
  currentSupportTier?: string;
  proposedSupportTier?: string;
  expectedResourceVersion: number;
  observedResourceVersion?: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  events: ActionEvent[];
  readback?: ActionReadback;
}

// ---------------------------------------------------------------------------
// POST /v1/actions/:id/approve
// ---------------------------------------------------------------------------

export interface ApproveActionRequest {
  organizationId: string;
  approverId: string;
}

export interface ApproveActionResponse {
  actionId: string;
  state: ActionState;
  approvalId: string;
}

// ---------------------------------------------------------------------------
// POST /v1/actions/:id/reject
// ---------------------------------------------------------------------------

export interface RejectActionRequest {
  organizationId: string;
  approverId: string;
  reason: string;
}

// ---------------------------------------------------------------------------
// POST /v1/actions/:id/cancel
// ---------------------------------------------------------------------------

export interface CancelActionRequest {
  organizationId: string;
}

export interface CancelActionResponse {
  actionId: string;
  state: ActionState;
}

// ---------------------------------------------------------------------------
// GET /v1/actions/:id/receipt
// ---------------------------------------------------------------------------

export interface ActionReceipt {
  schemaVersion: string;
  actionId: string;
  requestDigest: string;
  state: ActionState;
  policyResult?: PolicyResult;
  events: ActionEvent[];
  readback?: ActionReadback;
  checkpointAnchor?: {
    sequence: number;
    digest: string;
    exportedAt: string;
  };
  redactedFields: string[];
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Admin endpoints
// ---------------------------------------------------------------------------

export interface EnvironmentStatus {
  organizationId: string;
  environment: string;
  mode: "shadow" | "live" | "stopped";
  stopActive: boolean;
  workerConnected: boolean;
  stateDbConnected: boolean;
  targetDbConnected: boolean;
  stopActivatedAt?: string;
  stopActivatedBy?: string;
}

export interface StopRequest {
  organizationId: string;
  environment: string;
  reason: string;
  stoppedBy: string;
}

export interface ResumeRequest {
  organizationId: string;
  environment: string;
  reason: string;
  resumedBy: string;
}

// ---------------------------------------------------------------------------
// Session / auth
// ---------------------------------------------------------------------------

export interface SessionUser {
  id: string;
  organizationId: string;
  name: string;
  role: string;
  kind: "human" | "agent" | "service";
}

export interface AgentToken {
  organizationId: string;
  principalId: string;
  scopes: string[];
  expiresAt?: string;
}
