# SOURCE PART 009

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `packages/connectors/src/types.ts`

- Blob SHA: `e684b4ad1149f6874b3fcfc1b1e6aa3ab0207e5a1f99f3771f2eca00dd9ad3f2`
- Characters: 2513

```typescript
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
```


## FILE: `packages/connectors/tests/connectors.test.ts`

- Blob SHA: `d3f9ae9146f44097f5b0a97a333aca286b0d580eebab927ae7fdd1ece0f286be`
- Characters: 4801

```typescript
import { describe, expect, it } from "vitest";
import { assertSafeConnectorUrl, HttpActionConnector, type ConnectorContext } from "../src/index.js";

const SAMPLE_CTX: ConnectorContext = {
  proposalId: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  environmentId: "33333333-3333-4333-8333-333333333333",
  actionName: "crm.set_tier",
  actionVersion: 1,
  requestDigest: "abc123",
  idempotencyKey: "idem-crm-1",
  parameters: { customer_id: "cus_101", support_tier: "priority" },
};

describe("@handrail/connectors HttpActionConnector", () => {
  it("blocks SSRF private/metadata IPs, non-HTTPS, and non-allowlisted hosts", async () => {
    await expect(assertSafeConnectorUrl("http://api.partner.example/x", ["api.partner.example"], false)).rejects.toThrow(
      /HTTPS/
    );
    await expect(assertSafeConnectorUrl("https://evil.example/x", ["api.partner.example"], false)).rejects.toThrow(
      /allowlist/
    );
    await expect(
      assertSafeConnectorUrl("https://169.254.169.254/latest/meta-data", ["169.254.169.254"], false)
    ).rejects.toThrow(/SSRF/);
    await expect(
      assertSafeConnectorUrl(
        "https://rebind.example/x",
        ["rebind.example"],
        false,
        (async () => [{ address: "10.0.0.5", family: 4 }]) as never
      )
    ).rejects.toThrow(/SSRF/);
  });

  it("performs preview -> precondition -> idempotent execute -> independent verify -> explicit compensation", async () => {
    const state: Record<string, unknown> = {
      customer_id: "cus_101",
      support_tier: "standard",
      email: "pii@example.com",
    };
    let lastIdempotencyKey: string | null = null;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (init?.method === "GET" && url.pathname === "/customers/cus_101") {
        return new Response(JSON.stringify(state), { status: 200 });
      }
      if (init?.method === "POST" && url.pathname === "/customers/cus_101/tier") {
        lastIdempotencyKey = headers.get("Idempotency-Key");
        state.support_tier = "priority";
        return new Response(JSON.stringify({ id: "ext-op-1" }), { status: 200 });
      }
      if (init?.method === "POST" && url.pathname === "/customers/cus_101/compensate") {
        state.support_tier = "standard";
        return new Response(JSON.stringify({ id: "ext-comp-1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const connector = new HttpActionConnector({
      name: "crm-http",
      baseUrl: "http://127.0.0.1:9999",
      allowedHosts: ["127.0.0.1"],
      allowLoopback: true,
      compensationMode: "compensating_action",
      redactFields: ["email"],
      readPathTemplate: (ctx) => `/customers/${String(ctx.parameters.customer_id)}`,
      executePathTemplate: (ctx) => `/customers/${String(ctx.parameters.customer_id)}/tier`,
      compensatePathTemplate: (ctx) => `/customers/${String(ctx.parameters.customer_id)}/compensate`,
      verifyPredicate: (ctx, obs) => obs.support_tier === ctx.parameters.support_tier,
      fetchImpl: fakeFetch,
    });

    const preview = await connector.preview(SAMPLE_CTX);
    expect(preview.ok).toBe(true);
    expect(preview.beforeState.email).toBe("[REDACTED]");
    expect(preview.redactedFields).toEqual(["email"]);

    const pre = await connector.checkPreconditions(SAMPLE_CTX, preview.targetDigest);
    expect(pre.ok).toBe(true);

    const exec = await connector.execute(SAMPLE_CTX);
    expect(exec.status).toBe("EXECUTED");
    expect(lastIdempotencyKey).toBe("idem-crm-1");

    const ver = await connector.verify(SAMPLE_CTX, exec);
    expect(ver.status).toBe("VERIFIED");

    const comp = await connector.compensate(SAMPLE_CTX, { support_tier: "standard" }, exec);
    expect(comp.status).toBe("COMPENSATED");
    expect(state.support_tier).toBe("standard");
  });

  it("refuses compensation when compensationMode='none' and marks upstream 5xx/timeouts as RECONCILIATION_REQUIRED", async () => {
    const connector = new HttpActionConnector({
      name: "email-irreversible",
      baseUrl: "http://127.0.0.1:9999",
      allowedHosts: ["127.0.0.1"],
      allowLoopback: true,
      compensationMode: "none",
      readPathTemplate: () => "/status",
      executePathTemplate: () => "/send",
      verifyPredicate: () => true,
      fetchImpl: async () => new Response(JSON.stringify({ err: "gateway timeout" }), { status: 504 }),
    });

    const exec = await connector.execute(SAMPLE_CTX);
    expect(exec.status).toBe("RECONCILIATION_REQUIRED");

    const comp = await connector.compensate(SAMPLE_CTX, {}, exec);
    expect(comp.status).toBe("COMPENSATION_NOT_SUPPORTED");
  });
});
```


## FILE: `packages/connectors/tsconfig.json`

- Blob SHA: `5ffb9a5bbbb9cce7948d512dbeb4214a3f578585f2aa07349205516eedc2788c`
- Characters: 366

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/contracts/package.json`

- Blob SHA: `9777e972be7618578e627febb76d8d8348dfd030fbef717d35548a3d6c9fe17f`
- Characters: 584

```json
{
  "name": "@handrail/contracts",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/contracts/src/agent-run.ts`

- Blob SHA: `7a39f9ea653aeeefd78b7e9396571cbc1ecec2d69d25af5aa07948a1de0306f2`
- Characters: 6070

```typescript
import { z } from "zod";
import { HandrailError } from "./errors.js";

/**
 * Independent state machines for Agent Runs, Execution Attempts, and Evidence Verification (ADR-011).
 * Never collapsed into the 12-state Change Proposal lifecycle.
 */

export const AgentRunState = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "paused",
  "cancelling",
  "completed",
  "failed",
  "expired",
]);
export type AgentRunState = z.infer<typeof AgentRunState>;

export const TERMINAL_AGENT_RUN_STATES = new Set<AgentRunState>([
  "completed",
  "failed",
  "expired",
]);

export const AgentRunTrigger = z.enum([
  "START",
  "WAIT_APPROVAL",
  "PAUSE",
  "RESUME",
  "REQUEST_CANCEL",
  "FINISH_CANCEL",
  "COMPLETE",
  "FAIL",
  "EXPIRE",
]);
export type AgentRunTrigger = z.infer<typeof AgentRunTrigger>;

export interface AgentRunTransitionRule {
  from: AgentRunState;
  trigger: AgentRunTrigger;
  to: AgentRunState;
}

export const AGENT_RUN_TRANSITION_TABLE: ReadonlyArray<AgentRunTransitionRule> = [
  { from: "queued", trigger: "START", to: "running" },
  { from: "queued", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "queued", trigger: "EXPIRE", to: "expired" },
  { from: "running", trigger: "WAIT_APPROVAL", to: "waiting_approval" },
  { from: "running", trigger: "PAUSE", to: "paused" },
  { from: "running", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "running", trigger: "COMPLETE", to: "completed" },
  { from: "running", trigger: "FAIL", to: "failed" },
  { from: "running", trigger: "EXPIRE", to: "expired" },
  { from: "waiting_approval", trigger: "RESUME", to: "running" },
  { from: "waiting_approval", trigger: "PAUSE", to: "paused" },
  { from: "waiting_approval", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "waiting_approval", trigger: "EXPIRE", to: "expired" },
  { from: "waiting_approval", trigger: "FAIL", to: "failed" },
  { from: "paused", trigger: "RESUME", to: "running" },
  { from: "paused", trigger: "REQUEST_CANCEL", to: "cancelling" },
  { from: "paused", trigger: "EXPIRE", to: "expired" },
  { from: "cancelling", trigger: "FINISH_CANCEL", to: "failed" },
  { from: "cancelling", trigger: "FAIL", to: "failed" },
];

export function assertValidAgentRunTransition(
  from: AgentRunState,
  trigger: AgentRunTrigger,
  to: AgentRunState
): void {
  if (TERMINAL_AGENT_RUN_STATES.has(from)) {
    throw new HandrailError("STATE_CONFLICT", `Terminal agent_run state '${from}' cannot transition via '${trigger}'`);
  }
  const ok = AGENT_RUN_TRANSITION_TABLE.some((r) => r.from === from && r.trigger === trigger && r.to === to);
  if (!ok) {
    throw new HandrailError("STATE_CONFLICT", `Illegal agent_run transition '${from}' -> '${to}' on '${trigger}'`);
  }
}

/**
 * Ten external hard limits enforced outside the LLM (Plan Phase 3).
 */
export const AgentRunLimitsSchema = z
  .object({
    max_steps: z.number().int().min(1).max(100).default(12),
    max_wall_clock_ms: z.number().int().min(1_000).max(3_600_000).default(300_000),
    max_input_tokens: z.number().int().min(100).max(10_000_000).default(100_000),
    max_output_tokens: z.number().int().min(100).max(2_000_000).default(25_000),
    max_cost_micros: z.number().int().min(1).max(1_000_000_000).default(5_000_000),
    max_retries_per_step: z.number().int().min(0).max(5).default(2),
    max_tool_calls: z.number().int().min(1).max(200).default(24),
    max_tool_duration_ms: z.number().int().min(500).max(120_000).default(15_000),
    max_concurrent_runs_per_tenant: z.number().int().min(1).max(500).default(25),
    max_proposals_per_run: z.number().int().min(1).max(50).default(5),
  })
  .strict();
export type AgentRunLimits = z.infer<typeof AgentRunLimitsSchema>;

export const AgentRunUsageSchema = z
  .object({
    steps: z.number().int().nonnegative().default(0),
    input_tokens: z.number().int().nonnegative().default(0),
    output_tokens: z.number().int().nonnegative().default(0),
    cost_micros: z.number().int().nonnegative().default(0),
    tool_calls: z.number().int().nonnegative().default(0),
    proposals_created: z.number().int().nonnegative().default(0),
    wall_clock_ms: z.number().int().nonnegative().default(0),
  })
  .strict();
export type AgentRunUsage = z.infer<typeof AgentRunUsageSchema>;

export const CreateAgentRunRequestSchema = z
  .object({
    environment: z.string().min(1).max(64),
    objective: z.string().min(1).max(4000),
    allowed_actions: z.array(z.string().min(1).max(128)).max(50).optional(),
    limits: AgentRunLimitsSchema.partial().optional(),
  })
  .strict();
export type CreateAgentRunRequest = z.infer<typeof CreateAgentRunRequestSchema>;

export const CreateDelegationRequestSchema = z
  .object({
    delegate_name: z.string().min(1).max(128),
    scopes: z.array(z.string().min(1).max(128)).min(1).max(50),
    allowed_actions: z.array(z.string().min(1).max(128)).max(50).optional(),
    environment: z.string().min(1).max(64).optional(),
    ttl_seconds: z.number().int().min(30).max(86_400),
    max_calls: z.number().int().min(1).max(10_000).default(100),
  })
  .strict();
export type CreateDelegationRequest = z.infer<typeof CreateDelegationRequestSchema>;

// Machine #3 & #4: Execution Attempt & Evidence Verification states (ADR-011)
export const ExecutionAttemptStatus = z.enum([
  "pending",
  "leased",
  "acked",
  "completed",
  "failed",
  "reconciliation_required",
  "dead_letter",
]);
export type ExecutionAttemptStatus = z.infer<typeof ExecutionAttemptStatus>;

export const VerificationStatus = z.enum([
  "attempted",
  "executed",
  "verified",
  "failed",
  "reconciliation_required",
]);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

export const EdgeTaskAckRequestSchema = z
  .object({
    lease_token: z.string().min(1),
    epoch: z.number().int().positive(),
    stage: z.enum(["heartbeat", "executing", "verifying"]).default("heartbeat"),
    lease_ttl_ms: z.number().int().min(5_000).max(300_000).optional(),
  })
  .strict();
export type EdgeTaskAckRequest = z.infer<typeof EdgeTaskAckRequestSchema>;
```


## FILE: `packages/contracts/src/change-proposal.ts`

- Blob SHA: `a2262904702b6bfd82f6412ccf318555cd630efda3f77cb01941110cbeae16ba`
- Characters: 11990

```typescript
import { z } from "zod";
import { HandrailError } from "./errors.js";

/**
 * Canonical Handrail v1 Change Proposal Lifecycle & Wire Envelopes.
 * Implements Plan §3 (12 states, 21 guarded transitions) and §5 (CP <-> Edge Protocol).
 */

export const ProposalState = z.enum([
  "PROPOSED",
  "PENDING_REVIEW",
  "APPROVED",
  "APPLYING",
  "APPLIED",
  "STALE",
  "FAILED",
  "REJECTED",
  "EXPIRED",
  "UNDO_PENDING",
  "UNDONE",
  "UNDO_BLOCKED",
]);
export type ProposalState = z.infer<typeof ProposalState>;

export const TERMINAL_PROPOSAL_STATES = new Set<ProposalState>([
  "STALE",
  "FAILED",
  "REJECTED",
  "EXPIRED",
  "UNDONE",
  "UNDO_BLOCKED",
]);

export const TerminalReason = z.enum([
  "policy_denied",
  "policy_drift",
  "human_rejected",
  "requester_cancelled",
  "admin_cancelled",
  "kill_switch_blocked",
  "no_op",
]);
export type TerminalReason = z.infer<typeof TerminalReason>;

export const DecisionSource = z.enum(["policy", "human", "auto_non_production"]);
export type DecisionSource = z.infer<typeof DecisionSource>;

export const RbacRole = z.enum([
  "org_owner",
  "security_admin",
  "policy_admin",
  "reviewer",
  "auditor",
  "agent",
  "edge_gateway",
  "system",
  "reaper",
]);
export type RbacRole = z.infer<typeof RbacRole>;

export const TransitionTrigger = z.enum([
  "PROPOSE",
  "POLICY_DENY",
  "REQUIRE_REVIEW",
  "POLICY_ALLOW",
  "PREVIEW_FAIL",
  "APPROVE",
  "REJECT",
  "CANCEL",
  "EXPIRE",
  "POLICY_DRIFT",
  "DISPATCH_APPLY",
  "KILL_SWITCH",
  "APPLY_COMMIT",
  "APPLY_STALE",
  "APPLY_ERROR",
  "RECONCILE_FLAG",
  "RECONCILE_RESOLVE",
  "REQUEST_UNDO",
  "UNDO_COMMIT",
  "UNDO_CONFLICT",
  "UNDO_ERROR",
]);
export type TransitionTrigger = z.infer<typeof TransitionTrigger>;

// ---------------------------------------------------------------------------
// Inbound REST API strict schemas (reject unknown properties -> 422 UNKNOWN_FIELD)
// ---------------------------------------------------------------------------

export const CreateChangeProposalRequestSchema = z
  .object({
    action_name: z.string().min(1).max(128),
    action_version: z.number().int().positive().optional(),
    environment: z.string().min(1).max(64),
    parameters: z.record(z.unknown()),
    reason: z.string().max(2000).optional().default(""),
    mode: z.enum(["shadow", "live"]).default("shadow"),
  })
  .strict();
export type CreateChangeProposalRequest = z.infer<typeof CreateChangeProposalRequestSchema>;

export const ApproveProposalRequestSchema = z
  .object({
    preview_digest: z.string().min(1),
    policy_version: z.number().int().positive(),
    reason: z.string().max(1000).optional().default(""),
  })
  .strict();
export type ApproveProposalRequest = z.infer<typeof ApproveProposalRequestSchema>;

export const RejectProposalRequestSchema = z
  .object({
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type RejectProposalRequest = z.infer<typeof RejectProposalRequestSchema>;

export const UndoProposalRequestSchema = z
  .object({
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type UndoProposalRequest = z.infer<typeof UndoProposalRequestSchema>;

export const ReconcileProposalRequestSchema = z
  .object({
    resolution: z.enum(["APPLIED", "FAILED"]),
    attestation: z.string().min(1).max(2000),
    receipt_id: z.string().min(1).optional(),
  })
  .strict();
export type ReconcileProposalRequest = z.infer<typeof ReconcileProposalRequestSchema>;

// ---------------------------------------------------------------------------
// Signed Control-Plane <-> Edge Envelopes (Ed25519 over canonicalizeJson)
// ---------------------------------------------------------------------------

export const ApprovalArtifactSchema = z
  .object({
    schema_version: z.literal(1),
    artifact_id: z.string().uuid(),
    proposal_id: z.string().uuid(),
    tenant_id: z.string().uuid(),
    environment_id: z.string().uuid(),
    action_name: z.string().min(1),
    action_version: z.number().int().positive(),
    policy_version: z.number().int().positive(),
    proposal_digest: z.string().min(1),
    preview_digest: z.string().min(1),
    target_set_digest: z.string().min(1),
    reviewer_subject_id: z.string().min(1),
    approved_at: z.string().datetime(),
    expires_at: z.string().datetime(),
    nonce: z.string().min(1),
    kid: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();
export type SignedApprovalArtifact = z.infer<typeof ApprovalArtifactSchema>;

export const EdgeTaskType = z.enum(["PREVIEW", "APPLY", "UNDO", "RECONCILE"]);
export type EdgeTaskType = z.infer<typeof EdgeTaskType>;

export const EdgeTaskAssignmentPayloadSchema = z
  .object({
    schema_version: z.literal(1),
    edge_id: z.string().uuid(),
    message_id: z.string().uuid(),
    nonce: z.string().min(1),
    lease_id: z.string().uuid(),
    lease_token: z.string().min(1).optional(),
    epoch: z.number().int().positive(),
    task_type: EdgeTaskType,
    expires_at: z.string().datetime(),
    proposal: z
      .object({
        proposal_id: z.string().uuid(),
        agent_id: z.string().uuid(),
        revision: z.number().int().nonnegative(),
        tenant_id: z.string().uuid(),
        environment_id: z.string().uuid(),
        action: z.string().min(1),
        action_version: z.number().int().positive(),
        parameters: z.record(z.unknown()),
        request_digest: z.string().min(1),
        policy_version: z.number().int().positive(),
        policy_digest: z.string().min(1),
        target_set_digest: z.string().min(1).optional(),
        preview_digest: z.string().min(1).optional(),
        approval_artifact: ApprovalArtifactSchema.optional(),
      })
      .strict(),
    kid: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();
export type EdgeTaskAssignment = z.infer<typeof EdgeTaskAssignmentPayloadSchema>;

// ---------------------------------------------------------------------------
// Formal Transition Table & Guard Validator (Plan §3.2 — 21 transitions)
// ---------------------------------------------------------------------------

export interface TransitionRule {
  from: ProposalState | null;
  trigger: TransitionTrigger;
  to: ProposalState;
  allowedActors: ReadonlyArray<RbacRole>;
}

export const TRANSITION_TABLE: ReadonlyArray<TransitionRule> = [
  { from: null, trigger: "PROPOSE", to: "PROPOSED", allowedActors: ["agent"] },
  { from: null, trigger: "POLICY_DENY", to: "REJECTED", allowedActors: ["system"] },
  { from: "PROPOSED", trigger: "REQUIRE_REVIEW", to: "PENDING_REVIEW", allowedActors: ["system"] },
  { from: "PROPOSED", trigger: "POLICY_ALLOW", to: "APPROVED", allowedActors: ["system"] },
  { from: "PROPOSED", trigger: "PREVIEW_FAIL", to: "FAILED", allowedActors: ["system", "edge_gateway"] },
  { from: "PENDING_REVIEW", trigger: "APPROVE", to: "APPROVED", allowedActors: ["reviewer"] },
  { from: "PENDING_REVIEW", trigger: "REJECT", to: "REJECTED", allowedActors: ["reviewer"] },
  { from: "PENDING_REVIEW", trigger: "CANCEL", to: "REJECTED", allowedActors: ["agent", "security_admin"] },
  { from: "APPROVED", trigger: "CANCEL", to: "REJECTED", allowedActors: ["agent", "security_admin"] },
  { from: "PENDING_REVIEW", trigger: "EXPIRE", to: "EXPIRED", allowedActors: ["reaper", "system"] },
  { from: "APPROVED", trigger: "EXPIRE", to: "EXPIRED", allowedActors: ["reaper", "system"] },
  { from: "PENDING_REVIEW", trigger: "POLICY_DRIFT", to: "REJECTED", allowedActors: ["system"] },
  { from: "APPROVED", trigger: "POLICY_DRIFT", to: "REJECTED", allowedActors: ["system"] },
  { from: "APPROVED", trigger: "DISPATCH_APPLY", to: "APPLYING", allowedActors: ["edge_gateway", "system"] },
  { from: "APPROVED", trigger: "KILL_SWITCH", to: "REJECTED", allowedActors: ["security_admin", "edge_gateway", "system"] },
  { from: "APPLYING", trigger: "APPLY_COMMIT", to: "APPLIED", allowedActors: ["edge_gateway", "system"] },
  { from: "APPLYING", trigger: "APPLY_STALE", to: "STALE", allowedActors: ["edge_gateway", "system"] },
  { from: "APPLYING", trigger: "APPLY_ERROR", to: "FAILED", allowedActors: ["edge_gateway", "system"] },
  { from: "APPLYING", trigger: "RECONCILE_FLAG", to: "APPLYING", allowedActors: ["reaper", "edge_gateway", "system"] },
  { from: "APPLYING", trigger: "RECONCILE_RESOLVE", to: "APPLIED", allowedActors: ["edge_gateway", "security_admin"] },
  { from: "APPLYING", trigger: "RECONCILE_RESOLVE", to: "FAILED", allowedActors: ["edge_gateway", "security_admin"] },
  { from: "APPLIED", trigger: "REQUEST_UNDO", to: "UNDO_PENDING", allowedActors: ["reviewer"] },
  { from: "UNDO_PENDING", trigger: "UNDO_COMMIT", to: "UNDONE", allowedActors: ["edge_gateway", "system"] },
  { from: "UNDO_PENDING", trigger: "UNDO_CONFLICT", to: "UNDO_BLOCKED", allowedActors: ["edge_gateway", "system"] },
  { from: "UNDO_PENDING", trigger: "UNDO_ERROR", to: "FAILED", allowedActors: ["edge_gateway", "system"] },
  { from: "UNDO_PENDING", trigger: "RECONCILE_FLAG", to: "UNDO_PENDING", allowedActors: ["reaper", "edge_gateway", "system"] },
];

export interface TransitionGuardInput {
  from: ProposalState | null;
  trigger: TransitionTrigger;
  to: ProposalState;
  actorRole: RbacRole;
  actorId: string;
  requesterId?: string;
  mode?: "shadow" | "live";
  environment?: string;
  terminalReason?: TerminalReason;
  reconciliationRequired?: boolean;
  expiresAt?: Date;
  now?: Date;
  killSwitchActive?: boolean;
  digestMatch?: boolean;
  policyVersionMatch?: boolean;
}

/**
 * Pure deterministic guard for every proposal state transition (INV-1 + Plan §3.2).
 * Throws typed HandrailError on any illegal transition, role violation, expiry, or drift.
 */
export function assertValidTransition(input: TransitionGuardInput): void {
  if (input.from !== null && TERMINAL_PROPOSAL_STATES.has(input.from)) {
    throw new HandrailError("STATE_CONFLICT", `Terminal state ${input.from} cannot transition via ${input.trigger}`);
  }

  const rule = TRANSITION_TABLE.find(
    (r) => r.from === input.from && r.trigger === input.trigger && r.to === input.to
  );
  if (!rule) {
    throw new HandrailError(
      "STATE_CONFLICT",
      `Illegal transition from ${String(input.from)} to ${input.to} on ${input.trigger}`
    );
  }

  if (!rule.allowedActors.includes(input.actorRole)) {
    throw new HandrailError(
      "FORBIDDEN",
      `Role ${input.actorRole} is not allowed to perform ${input.trigger}`
    );
  }

  if (input.to === "REJECTED" && !input.terminalReason) {
    throw new HandrailError("INVALID_REQUEST", "Transition to REJECTED requires terminalReason");
  }

  if (input.trigger === "APPROVE") {
    if (input.requesterId && input.actorId === input.requesterId) {
      throw new HandrailError("SEPARATION_OF_DUTIES", "Reviewer cannot approve own proposal");
    }
    if (input.digestMatch === false || input.policyVersionMatch === false) {
      throw new HandrailError("DIGEST_MISMATCH", "Preview digest or policy version no longer matches");
    }
    if (input.killSwitchActive) {
      throw new HandrailError("KILL_SWITCH_ACTIVE", "Kill switch is active");
    }
  }

  if (input.trigger === "POLICY_ALLOW" && input.environment === "production") {
    throw new HandrailError("POLICY_DENY", "Production writes require human approval");
  }

  if (input.mode === "shadow" && (input.to === "APPROVED" || input.to === "APPLYING" || input.to === "APPLIED")) {
    throw new HandrailError("STATE_CONFLICT", "Shadow proposals cannot enter approval or execution states");
  }

  if (
    (input.trigger === "APPROVE" || input.trigger === "DISPATCH_APPLY" || input.trigger === "REQUEST_UNDO") &&
    input.expiresAt &&
    (input.now ?? new Date()) >= input.expiresAt
  ) {
    throw new HandrailError("PROPOSAL_EXPIRED", "Proposal or undo window has expired");
  }

  if (input.trigger === "RECONCILE_RESOLVE" && !input.reconciliationRequired) {
    throw new HandrailError("STATE_CONFLICT", "Proposal does not have reconciliation_required set");
  }
}
```


## FILE: `packages/contracts/src/errors.ts`

- Blob SHA: `190a015a190392ad01398674e925650679b1abaaaa3bbc3f7e704e9fd498b82d`
- Characters: 2670

```typescript
import { z } from "zod";

/**
 * Canonical Handrail API error model (Implementation Handbook §7.6 + Plan §3.5).
 */
export const CanonicalErrorCode = z.enum([
  "INVALID_REQUEST",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "ACTION_NOT_ALLOWED",
  "POLICY_DENY",
  "SEPARATION_OF_DUTIES",
  "UNDO_NOT_ALLOWED",
  "NOT_FOUND",
  "IDEMPOTENCY_CONFLICT",
  "STATE_CONFLICT",
  "DIGEST_MISMATCH",
  "PROPOSAL_EXPIRED",
  "UNKNOWN_FIELD",
  "TYPE_MISMATCH",
  "ZERO_MATCH",
  "ROW_LIMIT_EXCEEDED",
  "AMBIGUOUS_TARGET",
  "SELECTOR_NOT_LOCKS_SAFE",
  "RATE_LIMITED",
  "KILL_SWITCH_ACTIVE",
  "EDGE_UNAVAILABLE",
  "POLICY_UNAVAILABLE",
  "INTERNAL_ERROR",
]);
export type CanonicalErrorCode = z.infer<typeof CanonicalErrorCode>;

export const ERROR_HTTP_STATUS: Record<CanonicalErrorCode, number> = {
  INVALID_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  ACTION_NOT_ALLOWED: 403,
  POLICY_DENY: 403,
  SEPARATION_OF_DUTIES: 403,
  UNDO_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  STATE_CONFLICT: 409,
  DIGEST_MISMATCH: 409,
  PROPOSAL_EXPIRED: 410,
  UNKNOWN_FIELD: 422,
  TYPE_MISMATCH: 422,
  ZERO_MATCH: 422,
  ROW_LIMIT_EXCEEDED: 422,
  AMBIGUOUS_TARGET: 422,
  SELECTOR_NOT_LOCKS_SAFE: 422,
  RATE_LIMITED: 429,
  KILL_SWITCH_ACTIVE: 503,
  EDGE_UNAVAILABLE: 503,
  POLICY_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export interface CanonicalErrorBody {
  error: {
    code: CanonicalErrorCode;
    message: string;
    request_id: string;
    details?: unknown;
  };
}

export class HandrailError extends Error {
  public readonly code: CanonicalErrorCode;
  public readonly httpStatus: number;
  public readonly details?: unknown;

  constructor(code: CanonicalErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "HandrailError";
    this.code = code;
    this.httpStatus = ERROR_HTTP_STATUS[code];
    this.details = details;
  }

  toResponseBody(requestId: string): CanonicalErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        request_id: requestId,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export function isCanonicalHandbookErrorBody(v: unknown): v is CanonicalErrorBody {
  if (typeof v !== "object" || v === null) return false;
  const err = (v as Record<string, unknown>).error;
  if (typeof err !== "object" || err === null) return false;
  const e = err as Record<string, unknown>;
  return (
    typeof e.code === "string" &&
    (CanonicalErrorCode.options as readonly string[]).includes(e.code) &&
    typeof e.message === "string" &&
    typeof e.request_id === "string"
  );
}
```


## FILE: `packages/contracts/src/index.ts`

- Blob SHA: `ece6b70532390b7c59b03fd7bfa86e2d2719511e53aba550d4f5b008040a9974`
- Characters: 8296

```typescript
import { z } from "zod";

/**
 * Handrail canonical contract — v1.
 * Single source of truth for state machine, action schema, errors and events.
 * Keep in sync with OpenAPI schema, SDK, DB migrations and UI.
 */

export type ULID = string;
export type UUID = string;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export const PrincipalKind = z.enum(["human", "agent", "service"]);
export type PrincipalKind = z.infer<typeof PrincipalKind>;

export const PrincipalSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  kind: PrincipalKind,
  name: z.string().min(1).max(200),
  role: z.string().min(1).max(100),
  active: z.boolean(),
  createdAt: z.string().datetime(), // RFC 3339 UTC
});
export type Principal = z.infer<typeof PrincipalSchema>;

export const TargetSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  name: z.string().min(1).max(200),
  environment: z.string().min(1).max(100),
  status: z.enum(["disabled", "enabled", "shadow", "stopped"]),
  owner: z.string().min(1).max(200),
  connectorType: z.string(), // for P0: "postgres"
  operationAllowlist: z.array(z.string()),
  credentialRef: z.string(), // reference only, never the secret itself
});
export type Target = z.infer<typeof TargetSchema>;

// ---------------------------------------------------------------------------
// Typed operation contract (P0 wedge)
// ---------------------------------------------------------------------------

export const SUPPORT_TIER_VALUES = ["standard", "priority", "critical"] as const;
export type SupportTier = (typeof SUPPORT_TIER_VALUES)[number];

export const SetSupportTierArguments = z.object({
  supportTier: z.enum(SUPPORT_TIER_VALUES),
});
export type SetSupportTierArguments = z.infer<typeof SetSupportTierArguments>;

export const OperationName = z.enum(["account.set_support_tier"]);
export type OperationName = z.infer<typeof OperationName>;

// Any future typed operation is added here, each with its own schema.
export const OperationArguments = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("account.set_support_tier"),
    resourceId: z.string().min(1).max(200),
    arguments: SetSupportTierArguments,
  }),
]);
export type OperationArguments = z.infer<typeof OperationArguments>;

// ---------------------------------------------------------------------------
// Proposal / action
// ---------------------------------------------------------------------------

export const ExecutionMode = z.enum(["shadow", "live"]);
export type ExecutionMode = z.infer<typeof ExecutionMode>;

export const ActionState = z.enum([
  "RECEIVED",
  "VALIDATED",
  "DENIED",
  "SHADOW_RECORDED",
  "AWAITING_APPROVAL",
  "READY",
  "DISPATCHING",
  "VERIFIED",
  "FAILED",
  "RECONCILIATION_REQUIRED",
  "CANCELLED",
  "EXPIRED",
  "REJECTED",
]);
export type ActionState = z.infer<typeof ActionState>;

export const ActionDecision = z.enum([
  "ALLOW",
  "DENY",
  "REQUIRE_APPROVAL",
  "NO_OP",
  "UNKNOWN",
]);
export type ActionDecision = z.infer<typeof ActionDecision>;

export const ApprovalState = z.enum([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
  "REVOKED",
]);
export type ApprovalState = z.infer<typeof ApprovalState>;

export const ProposalSchema = z.object({
  operation: OperationName,
  target: z.string().min(1).max(200), // target name
  resourceId: z.string().min(1).max(200),
  arguments: SetSupportTierArguments,
  reason: z.string().max(2000).optional().default(""),
  mode: ExecutionMode.default("shadow"),
});
export type Proposal = z.infer<typeof ProposalSchema>;

// Canonical normalized request used for digest and idempotency.
export const CanonicalRequestSchema = z.object({
  schemaVersion: z.literal("1"),
  operation: OperationName,
  target: z.string().min(1).max(200),
  resourceId: z.string().min(1).max(200),
  arguments: SetSupportTierArguments,
  environment: z.string().min(1).max(100),
});
export type CanonicalRequest = z.infer<typeof CanonicalRequestSchema>;

export const ActionSchema = z.object({
  organizationId: z.string().uuid(),
  id: z.string().uuid(),
  targetId: z.string().uuid(),
  agentId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200),
  requestDigest: z.string(),
  operation: OperationName,
  resourceId: z.string().min(1).max(200),
  expectedResourceVersion: z.number().int().nonnegative(),
  requestBody: ProposalSchema,
  state: ActionState,
  revision: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Action = z.infer<typeof ActionSchema>;

// ---------------------------------------------------------------------------
// Policy decision
// ---------------------------------------------------------------------------

export const PolicyDecisionParamsSchema = z.object({
  operation: OperationName,
  resourceId: z.string().max(200),
  currentSupportTier: z.enum(SUPPORT_TIER_VALUES),
  proposedSupportTier: z.enum(SUPPORT_TIER_VALUES),
  resourceVersion: z.number().int().nonnegative().optional(),
  matcher: z.object({
    allowedResourceIds: z.array(z.string()),
    allowedFields: z.array(z.string()),
    allowedTransitions: z.array(z.any()),
  }),
});
export type PolicyDecisionParams = z.infer<typeof PolicyDecisionParamsSchema>;

export const PolicyResultSchema = z.object({
  decision: ActionDecision,
  reason: z.string(),
  ruleId: z.string().optional(),
  policyVersion: z.number().int().positive().optional(),
  policyDigest: z.string().optional(),
});
export type PolicyResult = z.infer<typeof PolicyResultSchema>;

// ---------------------------------------------------------------------------
// Event / evidence
// ---------------------------------------------------------------------------

export const ActionEventSchema = z.object({
  organizationId: z.string().uuid(),
  actionId: z.string().uuid(),
  seq: z.number().int().positive(),
  eventType: z.string(),
  payload: z.record(z.any()),
  prevDigest: z.string().optional(),
  eventDigest: z.string().optional(),
  createdAt: z.string().datetime(),
});
export type ActionEvent = z.infer<typeof ActionEventSchema>;

export const ActionReadbackSchema = z.object({
  target: z.string(),
  resourceId: z.string(),
  observedVersion: z.number().int().nonnegative(),
  observedSupportTier: z.enum(SUPPORT_TIER_VALUES),
  walletStatus: z.string(), // "success" | "no-effect" | "conflict" | "unavailable"
  observedAt: z.string().datetime(),
  ledgerUuid: z.string().optional(),
});
export type ActionReadback = z.infer<typeof ActionReadbackSchema>;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const ErrorCode = z.enum([
  "INVALID_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "POLICY_DENY",
  "POLICY_ERROR",
  "TARGET_UNAVAILABLE",
  "STALE_VERSION",
  "INTERNAL_ERROR",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export function isCanonicalErrorJson(v: unknown): v is { error: { code: ErrorCode } } {
  if (typeof v !== "object" || v === null) return false;
  const e = (v as Record<string, unknown>).error;
  if (typeof e !== "object" || e === null) return false;
  const code = (e as Record<string, unknown>).code;
  return typeof code === "string" && (ErrorCode.options as readonly string[]).includes(code);
}

/**
 * Deterministic recursive canonical JSON serialization.
 * Sorts object keys at every depth and omits undefined object properties.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`).join(",")}}`;
}

export * from "./errors.js";
export * from "./change-proposal.js";
export * from "./agent-run.js";
```


## FILE: `packages/contracts/tests/contracts.test.ts`

- Blob SHA: `a0cc4c69cd35f43a8a72ee4af6797fa921f274cd8b9026feeaf7acaf7f8295c0`
- Characters: 1399

```typescript
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { canonicalizeJson, isCanonicalErrorJson, ProposalSchema } from "../src/index.js";

describe("@handrail/contracts", () => {
  it("canonicalizes nested objects deterministically regardless of key order", () => {
    const a = { z: 1, nested: { b: 2, a: [3, { y: "x", x: "y" }] }, undef: undefined };
    const b = { nested: { a: [3, { x: "y", y: "x" }], b: 2 }, z: 1 };

    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(canonicalizeJson(a)).toBe('{"nested":{"a":[3,{"x":"y","y":"x"}],"b":2},"z":1}');

    const goldenDigest = createHash("sha256").update(canonicalizeJson(a), "utf8").digest("hex");
    expect(goldenDigest).toBe("472e3c8a5a0b5b2dfda1ddf9a3c21f31f88d2d35e2eaba7be067dce462f787e9");
  });

  it("validates ProposalSchema and canonical error shapes", () => {
    const parsed = ProposalSchema.safeParse({
      operation: "account.set_support_tier",
      target: "demo-postgres",
      resourceId: "acct_demo_101",
      arguments: { supportTier: "priority" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.mode).toBe("shadow");
    }

    expect(isCanonicalErrorJson({ error: { code: "CONFLICT", message: "dup" } })).toBe(true);
    expect(isCanonicalErrorJson({ error: { code: "BOGUS" } })).toBe(false);
  });
});
```


## FILE: `packages/contracts/tests/transitions.test.ts`

- Blob SHA: `1aac04a2ba1a9bdfbb20fbc8a489e3f28271710ea3d8a5b6f27a258d4ec1d410`
- Characters: 4799

```typescript
import { describe, expect, it } from "vitest";
import {
  assertValidTransition,
  CreateChangeProposalRequestSchema,
  ProposalState,
  TERMINAL_PROPOSAL_STATES,
  TRANSITION_TABLE,
} from "../src/index.js";

describe("ChangeProposal State Machine (INV-1 + 21 transitions)", () => {
  it("enforces strict inbound proposal schema (T03)", () => {
    const valid = CreateChangeProposalRequestSchema.safeParse({
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Upgrade requested",
      mode: "shadow",
    });
    expect(valid.success).toBe(true);

    const extraField = CreateChangeProposalRequestSchema.safeParse({
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      injected_authority: true,
    });
    expect(extraField.success).toBe(false);
  });

  it("blocks all outgoing transitions from terminal states (INV-1)", () => {
    for (const terminal of TERMINAL_PROPOSAL_STATES) {
      for (const next of ProposalState.options) {
        expect(() =>
          assertValidTransition({
            from: terminal,
            trigger: "DISPATCH_APPLY",
            to: next,
            actorRole: "system",
            actorId: "sys-1",
          })
        ).toThrowError(/Terminal state/);
      }
    }
  });

  it("requires terminalReason when entering REJECTED", () => {
    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "REJECT",
        to: "REJECTED",
        actorRole: "reviewer",
        actorId: "rev-1",
      })
    ).toThrowError(/terminalReason/);
  });

  it("enforces separation of duties, digest match, expiry, and prod-approval invariants on APPROVE", () => {
    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "APPROVE",
        to: "APPROVED",
        actorRole: "reviewer",
        actorId: "agent-1",
        requesterId: "agent-1",
        digestMatch: true,
        policyVersionMatch: true,
      })
    ).toThrowError(/own proposal/);

    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "APPROVE",
        to: "APPROVED",
        actorRole: "reviewer",
        actorId: "rev-1",
        requesterId: "agent-1",
        digestMatch: false,
        policyVersionMatch: true,
      })
    ).toThrowError(/no longer matches/);

    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "APPROVE",
        to: "APPROVED",
        actorRole: "reviewer",
        actorId: "rev-1",
        requesterId: "agent-1",
        digestMatch: true,
        policyVersionMatch: true,
        expiresAt: new Date("2026-01-01T00:00:00Z"),
        now: new Date("2026-01-01T00:01:00Z"),
      })
    ).toThrowError(/expired/);

    expect(() =>
      assertValidTransition({
        from: "PROPOSED",
        trigger: "POLICY_ALLOW",
        to: "APPROVED",
        actorRole: "system",
        actorId: "sys",
        environment: "production",
      })
    ).toThrowError(/human approval/);
  });

  it("rejects shadow transitions into APPROVED/APPLYING/APPLIED and validates reconciliation flag", () => {
    expect(() =>
      assertValidTransition({
        from: "PROPOSED",
        trigger: "POLICY_ALLOW",
        to: "APPROVED",
        actorRole: "system",
        actorId: "sys",
        mode: "shadow",
        environment: "staging",
      })
    ).toThrowError(/Shadow/);

    expect(() =>
      assertValidTransition({
        from: "APPLYING",
        trigger: "RECONCILE_RESOLVE",
        to: "APPLIED",
        actorRole: "security_admin",
        actorId: "sec-1",
        reconciliationRequired: false,
      })
    ).toThrowError(/reconciliation_required/);
  });

  it("permits valid happy path and undo paths defined in TRANSITION_TABLE", () => {
    expect(TRANSITION_TABLE.length).toBeGreaterThanOrEqual(21);
    expect(() =>
      assertValidTransition({
        from: null,
        trigger: "PROPOSE",
        to: "PROPOSED",
        actorRole: "agent",
        actorId: "agent-1",
      })
    ).not.toThrow();
    expect(() =>
      assertValidTransition({
        from: "APPLIED",
        trigger: "REQUEST_UNDO",
        to: "UNDO_PENDING",
        actorRole: "reviewer",
        actorId: "rev-1",
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        now: new Date("2026-01-01T00:00:00Z"),
      })
    ).not.toThrow();
    expect(() =>
      assertValidTransition({
        from: "UNDO_PENDING",
        trigger: "UNDO_ERROR",
        to: "FAILED",
        actorRole: "edge_gateway",
        actorId: "edge-1",
      })
    ).not.toThrow();
  });
});
```


## FILE: `packages/contracts/tsconfig.json`

- Blob SHA: `7822a8211494b5787e05f2c1a0d8bc445da46e3b64cd6c747ff919ae71bd55ac`
- Characters: 383

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noImplicitAny": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```


## FILE: `packages/db-adapters/package.json`

- Blob SHA: `c843881b33bd146799f210186d03461d500d60c15b525334456f04c9609eda75`
- Characters: 782

```json
{
  "name": "@handrail/db-adapters",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/action-contracts": "workspace:*",
    "@handrail/contracts": "workspace:*",
    "mysql2": "^3.11.5",
    "pg": "^8.12.0",
    "uuid": "^10.0.0"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "@types/pg": "^8.11.6",
    "@types/uuid": "^10.0.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/db-adapters/src/core.ts`

- Blob SHA: `26e44f7eae86470bff9592b3e249894a8cdbb3730dc5b2a173da8a15c3be3632`
- Characters: 11588

```typescript
import { createHash } from "node:crypto";
import { canonicalizeJson, HandrailError, type CanonicalErrorCode } from "@handrail/contracts";
import type { ActionDefinition, ActionRegistry } from "@handrail/action-contracts";

export type Engine = "sqlite" | "postgres" | "mysql";

export interface Capabilities {
  engine: Engine;
  supportsSelectForUpdate: boolean;
  supportsRepeatableRead: boolean;
  transactionMode: "immediate" | "repeatable_read";
}

export interface CompiledPlan {
  action: string;
  actionVersion: number;
  connection: string;
  table: string;
  primaryKey: string[];
  selectorColumns: string[];
  selectorValues: Record<string, string | number>;
  updateColumns: string[];
  updateValues: Record<string, unknown>;
  readColumns: string[];
  maxRows: number;
  undoMode: "conditional_restore_changed_columns" | "none";
  executionMode: "table_update" | "stored_function";
  functionSchema?: string;
  functionName?: string;
  argumentOrder?: string[];
}

export interface SnapshotRow {
  pkKey: string;
  pkValues: Record<string, unknown>;
  rowDigest: string;
  values: Record<string, unknown>;
}

export interface PreviewSnapshot {
  rowCount: number;
  pkSet: string[];
  targetSetDigest: string;
  rows: SnapshotRow[];
}

export type PreviewResult =
  | { status: "OK"; snapshot: PreviewSnapshot }
  | { status: "ZERO_MATCH" }
  | { status: "ROW_LIMIT_EXCEEDED"; observedCount: number };

export interface LeaseContext {
  proposalId: string;
  requestDigest: string;
  actionVersion: number;
  policyVersion: number;
  leaseId: string;
  epoch: number;
  executedAtIso: string;
}

export interface PreimageRow {
  pkKey: string;
  pkValues: Record<string, unknown>;
  beforeValues: Record<string, unknown>;
  appliedValues: Record<string, unknown>;
}

export interface DecryptedPreimage {
  proposalId: string;
  actionVersion: number;
  rows: PreimageRow[];
}

export interface ReceiptRecord {
  receiptId: string;
  proposalId: string;
  kind: "apply" | "undo";
  requestDigest: string;
  targetSetDigest: string;
  affectedCount: number;
  effectDigest: string;
  leaseId: string;
  epoch: number;
  actionVersion: number;
  policyVersion: number;
  appliedValues: Record<string, unknown>;
  executedAt: string;
}

export type ApplyOutcome =
  | { status: "APPLIED"; receipt: ReceiptRecord; preimageRows: PreimageRow[]; changedCount: number }
  | { status: "STALE"; reason: string }
  | { status: "ROW_LIMIT_EXCEEDED"; observedCount: number }
  | { status: "FAILED"; errorCode: CanonicalErrorCode; message: string };

export type UndoOutcome =
  | { status: "UNDONE"; receipt: ReceiptRecord; restoredCount: number }
  | { status: "UNDO_BLOCKED"; reason: string; divergedColumns: string[] }
  | { status: "FAILED"; errorCode: CanonicalErrorCode; message: string };

export type FailpointPhase =
  | "before_update"
  | "before_receipt_insert"
  | "before_db_commit"
  | "after_db_commit_before_sync"
  | "receipt_read_unavailable"
  | "bundle_stale"
  | "kill_switch_mid_flight"
  | "control_plane_unreachable";

export interface FaultInjector {
  check(phase: FailpointPhase): Promise<void> | void;
}

export interface DatabaseAdapter {
  readonly capabilities: Capabilities;
  preview(plan: CompiledPlan): Promise<PreviewResult>;
  apply(
    plan: CompiledPlan,
    expected: PreviewSnapshot,
    lease: LeaseContext,
    faultInjector?: FaultInjector
  ): Promise<ApplyOutcome>;
  undo(
    plan: CompiledPlan,
    preimage: DecryptedPreimage,
    lease: LeaseContext,
    faultInjector?: FaultInjector
  ): Promise<UndoOutcome>;
  readReceipt(
    proposalId: string,
    kind: "apply" | "undo",
    requestDigest: string,
    faultInjector?: FaultInjector
  ): Promise<ReceiptRecord | null>;
  healthCheck(): Promise<{ ok: boolean; serverVersion?: string; error?: string }>;
}

const SAFE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function assertSafeIdentifier(ident: string): string {
  if (!SAFE_IDENT_RE.test(ident)) {
    throw new HandrailError("INVALID_REQUEST", `Unsafe SQL identifier '${ident}'`);
  }
  return ident;
}

export function quoteIdent(ident: string, engine: Engine): string {
  const safe = assertSafeIdentifier(ident);
  return engine === "mysql" ? `\`${safe}\`` : `"${safe}"`;
}

export function compileActionPlan(
  def: ActionDefinition,
  rawParameters: Record<string, unknown>,
  registry: ActionRegistry
): CompiledPlan {
  const { selectorValues, updateValues } = registry.validateParameters(def, rawParameters);
  const selectorColumns = Object.keys(selectorValues).sort();
  const updateColumns = Object.keys(updateValues).sort();

  const colSet = new Set<string>([
    ...def.target.primary_key,
    ...selectorColumns,
    ...(def.target.concurrency_columns ?? []),
    ...def.sensitivity.display_columns,
    ...updateColumns,
  ]);

  return {
    action: def.action,
    actionVersion: def.version,
    connection: def.connection,
    table: assertSafeIdentifier(def.target.table),
    primaryKey: def.target.primary_key.map(assertSafeIdentifier),
    selectorColumns,
    selectorValues,
    updateColumns,
    updateValues,
    readColumns: [...colSet].sort(),
    maxRows: def.limits.max_rows,
    undoMode: def.undo.mode,
    executionMode: def.target.execution_mode ?? "table_update",
    ...(def.target.function_schema ? { functionSchema: assertSafeIdentifier(def.target.function_schema) } : {}),
    ...(def.target.function_name ? { functionName: assertSafeIdentifier(def.target.function_name) } : {}),
    ...(def.target.argument_order ? { argumentOrder: [...def.target.argument_order] } : {}),
  };
}

export function resolveStoredFunctionArgs(
  plan: CompiledPlan,
  lease: LeaseContext,
  row: SnapshotRow
): unknown[] {
  if (!plan.argumentOrder || plan.argumentOrder.length === 0) {
    throw new HandrailError("INVALID_REQUEST", "Stored function execution requires argumentOrder");
  }
  return plan.argumentOrder.map((token) => {
    if (token === "$proposal_id") return lease.proposalId;
    if (token === "$request_digest") return lease.requestDigest;
    if (token === "$expected_version") return row.values.version ?? null;
    if (token === "$executed_at") return lease.executedAtIso;
    if (token in plan.selectorValues) return plan.selectorValues[token];
    if (token in plan.updateValues) return plan.updateValues[token];
    if (token in row.pkValues) return row.pkValues[token];
    throw new HandrailError("INVALID_REQUEST", `Unknown stored function argument '${token}'`);
  });
}

export function serializePk(row: Record<string, unknown>, primaryKey: string[]): string {
  return canonicalizeJson(primaryKey.map((col) => row[col]));
}

export function pickColumns(row: Record<string, unknown>, cols: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const col of cols) {
    if (col in row) out[col] = row[col];
  }
  return out;
}

export function sha256Canonical(val: unknown): string {
  return createHash("sha256").update(canonicalizeJson(val), "utf8").digest("hex");
}

export function buildPreviewSnapshot(plan: CompiledPlan, rawRows: Array<Record<string, unknown>>): PreviewResult {
  if (rawRows.length === 0) {
    return { status: "ZERO_MATCH" };
  }
  if (rawRows.length > plan.maxRows) {
    return { status: "ROW_LIMIT_EXCEEDED", observedCount: rawRows.length };
  }

  const rows: SnapshotRow[] = rawRows
    .map((raw) => {
      const pkValues = pickColumns(raw, plan.primaryKey);
      const pkKey = serializePk(raw, plan.primaryKey);
      const values = pickColumns(raw, plan.readColumns);
      return {
        pkKey,
        pkValues,
        rowDigest: sha256Canonical(values),
        values,
      };
    })
    .sort((a, b) => a.pkKey.localeCompare(b.pkKey));

  const pkSet = rows.map((r) => r.pkKey);
  const targetSetDigest = sha256Canonical(pkSet);

  return {
    status: "OK",
    snapshot: {
      rowCount: rows.length,
      pkSet,
      targetSetDigest,
      rows,
    },
  };
}

export function classifyPreApplyRows(
  plan: CompiledPlan,
  expected: PreviewSnapshot,
  lockedRows: Array<Record<string, unknown>>
):
  | { ok: false; kind: "STALE"; reason: string }
  | { ok: false; kind: "ROW_LIMIT_EXCEEDED"; observedCount: number }
  | {
      ok: true;
      rowsToMutate: SnapshotRow[];
      noopRows: SnapshotRow[];
      preimageRows: PreimageRow[];
    } {
  const current = buildPreviewSnapshot(plan, lockedRows);
  if (current.status === "ZERO_MATCH") {
    return { ok: false, kind: "STALE", reason: "Previously matched target row(s) disappeared before apply" };
  }
  if (current.status === "ROW_LIMIT_EXCEEDED") {
    return { ok: false, kind: "ROW_LIMIT_EXCEEDED", observedCount: current.observedCount };
  }

  if (current.snapshot.targetSetDigest !== expected.targetSetDigest) {
    return {
      ok: false,
      kind: "STALE",
      reason: "Target PK set changed since preview (missing or newly matching phantom row detected)",
    };
  }

  const expectedByPk = new Map(expected.rows.map((r) => [r.pkKey, r]));
  const rowsToMutate: SnapshotRow[] = [];
  const noopRows: SnapshotRow[] = [];
  const preimageRows: PreimageRow[] = [];

  for (const cur of current.snapshot.rows) {
    const exp = expectedByPk.get(cur.pkKey);
    if (!exp || exp.rowDigest !== cur.rowDigest) {
      return {
        ok: false,
        kind: "STALE",
        reason: `Row ${cur.pkKey} changed since preview snapshot`,
      };
    }

    const beforeValues = pickColumns(cur.values, plan.updateColumns);
    const appliedValues = pickColumns(plan.updateValues, plan.updateColumns);
    const changed = plan.updateColumns.some((col) => cur.values[col] !== plan.updateValues[col]);
    if (changed) {
      rowsToMutate.push(cur);
    } else {
      noopRows.push(cur);
    }
    preimageRows.push({
      pkKey: cur.pkKey,
      pkValues: cur.pkValues,
      beforeValues,
      appliedValues,
    });
  }

  return { ok: true, rowsToMutate, noopRows, preimageRows };
}

export function classifyUndoRows(
  plan: CompiledPlan,
  preimage: DecryptedPreimage,
  lockedRows: Array<Record<string, unknown>>
):
  | { ok: false; divergedColumns: string[]; reason: string }
  | { ok: true; restores: Array<{ pkValues: Record<string, unknown>; restoreValues: Record<string, unknown> }> } {
  const lockedByPk = new Map<string, Record<string, unknown>>();
  for (const r of lockedRows) {
    lockedByPk.set(serializePk(r, plan.primaryKey), r);
  }

  const divergedColumns = new Set<string>();
  const restores: Array<{ pkValues: Record<string, unknown>; restoreValues: Record<string, unknown> }> = [];

  for (const pRow of preimage.rows) {
    const current = lockedByPk.get(pRow.pkKey);
    if (!current) {
      return {
        ok: false,
        divergedColumns: plan.primaryKey,
        reason: `Row ${pRow.pkKey} no longer exists`,
      };
    }

    const restoreValues: Record<string, unknown> = {};
    for (const [col, appliedVal] of Object.entries(pRow.appliedValues)) {
      if (current[col] !== appliedVal) {
        divergedColumns.add(col);
      } else if (col in pRow.beforeValues && pRow.beforeValues[col] !== appliedVal) {
        restoreValues[col] = pRow.beforeValues[col];
      }
    }
    if (Object.keys(restoreValues).length > 0) {
      restores.push({ pkValues: pRow.pkValues, restoreValues });
    }
  }

  if (divergedColumns.size > 0) {
    return {
      ok: false,
      divergedColumns: [...divergedColumns].sort(),
      reason: `Changed column(s) [${[...divergedColumns].sort().join(", ")}] were modified by a later actor`,
    };
  }

  return { ok: true, restores };
}
```


## FILE: `packages/db-adapters/src/index.ts`

- Blob SHA: `8613f4b5050764d0100848858b8aa3977e255c45bfc8d5fe0e2c8e7ae5e52103`
- Characters: 115

```typescript
export * from "./core.js";
export * from "./sqlite.js";
export * from "./postgres.js";
export * from "./mysql.js";
```


## FILE: `packages/db-adapters/src/mysql.ts`

- Blob SHA: `9a9fe66e098434125a9f017ba19372616f9ef306db848229a90cec860249ae89`
- Characters: 14764

```typescript
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { v4 as uuidv4 } from "uuid";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
import {
  buildPreviewSnapshot,
  classifyPreApplyRows,
  classifyUndoRows,
  quoteIdent,
  resolveStoredFunctionArgs,
  sha256Canonical,
  type ApplyOutcome,
  type Capabilities,
  type CompiledPlan,
  type DatabaseAdapter,
  type DecryptedPreimage,
  type FaultInjector,
  type LeaseContext,
  type PreviewResult,
  type PreviewSnapshot,
  type ReceiptRecord,
  type UndoOutcome,
} from "./core.js";

function buildMysqlWhere(cols: string[], values: Record<string, unknown>): { clause: string; params: unknown[] } {
  const parts = cols.map((c) => `${quoteIdent(c, "mysql")} = ?`);
  const params = cols.map((c) => values[c]);
  return { clause: parts.join(" AND "), params };
}

function toMysqlTimestamp(iso: string): string {
  // Format ISO UTC into MySQL DATETIME(6): YYYY-MM-DD HH:MM:SS.ssssss
  return iso.replace("T", " ").replace("Z", "").slice(0, 26);
}

export function createMysqlAdapter(pool: Pool): DatabaseAdapter {
  const capabilities: Capabilities = {
    engine: "mysql",
    supportsSelectForUpdate: true,
    supportsRepeatableRead: true,
    transactionMode: "repeatable_read",
  };

  async function verifyIndexCoverage(conn: Pool | PoolConnection, plan: CompiledPlan): Promise<void> {
    const tableSql = quoteIdent(plan.table, "mysql");
    const [rows] = await conn.query<RowDataPacket[]>(`SHOW INDEX FROM ${tableSql}`);
    const indexedLeadingCols = new Set<string>();
    for (const r of rows) {
      if (Number(r.Seq_in_index) === 1 && typeof r.Column_name === "string") {
        indexedLeadingCols.add(r.Column_name);
      }
    }
    const covered = plan.selectorColumns.some((col) => indexedLeadingCols.has(col));
    if (!covered) {
      throw new HandrailError(
        "SELECTOR_NOT_LOCKS_SAFE",
        `Selector columns [${plan.selectorColumns.join(", ")}] on table '${plan.table}' lack an index prefix for safe InnoDB locking`
      );
    }
  }

  async function selectMatchingRows(
    conn: Pool | PoolConnection,
    plan: CompiledPlan,
    forUpdate: boolean
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "mysql")).join(", ");
    const tableSql = quoteIdent(plan.table, "mysql");
    const orderSql = plan.primaryKey.map((k) => `${quoteIdent(k, "mysql")} ASC`).join(", ");
    const { clause, params } = buildMysqlWhere(plan.selectorColumns, plan.selectorValues);
    const lockSql = forUpdate ? " FOR UPDATE" : "";
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} ORDER BY ${orderSql} LIMIT ?${lockSql}`,
      [...params, plan.maxRows + 1]
    );
    return rows as Array<Record<string, unknown>>;
  }

  async function selectRowsByPks(
    conn: PoolConnection,
    plan: CompiledPlan,
    pkList: Array<Record<string, unknown>>
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "mysql")).join(", ");
    const tableSql = quoteIdent(plan.table, "mysql");
    const out: Array<Record<string, unknown>> = [];
    for (const pkVals of pkList) {
      const { clause, params } = buildMysqlWhere(plan.primaryKey, pkVals);
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} FOR UPDATE`,
        params
      );
      out.push(...(rows as Array<Record<string, unknown>>));
    }
    return out;
  }

  async function insertReceipt(
    conn: PoolConnection,
    kind: "apply" | "undo",
    lease: LeaseContext,
    targetSetDigest: string,
    affectedCount: number,
    appliedValues: Record<string, unknown>
  ): Promise<ReceiptRecord> {
    const receiptId = uuidv4();
    const effectDigest = sha256Canonical({
      proposalId: lease.proposalId,
      kind,
      affectedCount,
      appliedValues,
      targetSetDigest,
    });
    await conn.query(
      `INSERT INTO handrail_execution_receipt (
        receipt_id, proposal_id, kind, request_digest, target_set_digest,
        affected_count, effect_digest, lease_id, epoch, action_version,
        policy_version, applied_values_json, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        receiptId,
        lease.proposalId,
        kind,
        lease.requestDigest,
        targetSetDigest,
        affectedCount,
        effectDigest,
        lease.leaseId,
        lease.epoch,
        lease.actionVersion,
        lease.policyVersion,
        canonicalizeJson(appliedValues),
        toMysqlTimestamp(lease.executedAtIso),
      ]
    );
    return {
      receiptId,
      proposalId: lease.proposalId,
      kind,
      requestDigest: lease.requestDigest,
      targetSetDigest,
      affectedCount,
      effectDigest,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      actionVersion: lease.actionVersion,
      policyVersion: lease.policyVersion,
      appliedValues,
      executedAt: lease.executedAtIso,
    };
  }

  return {
    capabilities,

    async preview(plan: CompiledPlan): Promise<PreviewResult> {
      await verifyIndexCoverage(pool, plan);
      const rows = await selectMatchingRows(pool, plan, false);
      return buildPreviewSnapshot(plan, rows);
    },

    async apply(
      plan: CompiledPlan,
      expected: PreviewSnapshot,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<ApplyOutcome> {
      const conn = await pool.getConnection();
      let committed = false;
      try {
        await verifyIndexCoverage(conn, plan);
        await conn.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await conn.beginTransaction();

        const lockedRows = await selectMatchingRows(conn, plan, true);
        const check = classifyPreApplyRows(plan, expected, lockedRows);
        if (!check.ok) {
          await conn.rollback();
          if (check.kind === "ROW_LIMIT_EXCEEDED") {
            return { status: "ROW_LIMIT_EXCEEDED", observedCount: check.observedCount };
          }
          return { status: "STALE", reason: check.reason };
        }

        await faultInjector?.check("before_update");

        if (plan.executionMode === "stored_function") {
          if (!plan.functionName) {
            throw new Error("Stored function execution requires functionName");
          }
          const fnRef = plan.functionSchema
            ? `${quoteIdent(plan.functionSchema, "mysql")}.${quoteIdent(plan.functionName, "mysql")}`
            : quoteIdent(plan.functionName, "mysql");
          for (const row of check.rowsToMutate) {
            const fnArgs = resolveStoredFunctionArgs(plan, lease, row).map((v) =>
              typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v) ? toMysqlTimestamp(v) : v
            );
            const placeholders = fnArgs.map(() => "?").join(", ");
            await conn.query(`CALL ${fnRef}(${placeholders})`, fnArgs);
          }
          const postRows = await selectRowsByPks(
            conn,
            plan,
            check.rowsToMutate.map((r) => r.pkValues)
          );
          if (postRows.length !== check.rowsToMutate.length) {
            throw new Error("Stored procedure postcondition failed: row count mismatch");
          }
          for (const postRow of postRows) {
            for (const col of plan.updateColumns) {
              if (postRow[col] !== plan.updateValues[col]) {
                throw new Error(
                  `Stored procedure postcondition failed: column '${col}' expected '${String(plan.updateValues[col])}', observed '${String(postRow[col])}'`
                );
              }
            }
          }
        } else {
          const tableSql = quoteIdent(plan.table, "mysql");
          const ts = toMysqlTimestamp(lease.executedAtIso);
          for (const row of check.rowsToMutate) {
            const setSql = plan.updateColumns.map((c) => `${quoteIdent(c, "mysql")} = ?`).join(", ");
            const setParams = plan.updateColumns.map((c) => plan.updateValues[c]);
            const { clause, params: pkParams } = buildMysqlWhere(plan.primaryKey, row.pkValues);
            const [res] = await conn.query<ResultSetHeader>(
              `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`,
              [...setParams, ts, ...pkParams]
            );
            // Assert changedRows === 1 for rowsToMutate (without CLIENT_FOUND_ROWS, avoids silent no-op masking)
            if (res.changedRows !== 1) {
              throw new Error(`Expected 1 row changed, got changedRows=${res.changedRows}`);
            }
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const receipt = await insertReceipt(
          conn,
          "apply",
          lease,
          expected.targetSetDigest,
          check.rowsToMutate.length,
          plan.updateValues
        );

        await faultInjector?.check("before_db_commit");
        await conn.commit();
        committed = true;

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "APPLIED",
          receipt,
          preimageRows: check.preimageRows,
          changedCount: check.rowsToMutate.length,
        };
      } catch (err) {
        if (!committed) {
          await conn.rollback().catch(() => undefined);
        }
        if (committed) throw err;
        if (err instanceof HandrailError) {
          return { status: "FAILED", errorCode: err.code, message: err.message };
        }
        const myErr = err as { errno?: number; message: string };
        if (myErr.errno === 1205 || myErr.errno === 1213) {
          return { status: "FAILED", errorCode: "RATE_LIMITED", message: `InnoDB lock/deadlock: ${myErr.message}` };
        }
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: myErr.message };
      } finally {
        conn.release();
      }
    },

    async undo(
      plan: CompiledPlan,
      preimage: DecryptedPreimage,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<UndoOutcome> {
      if (plan.undoMode === "none") {
        return { status: "FAILED", errorCode: "UNDO_NOT_ALLOWED", message: "Undo is disabled for this action" };
      }

      const conn = await pool.getConnection();
      let committed = false;
      try {
        await conn.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await conn.beginTransaction();

        const lockedRows = await selectRowsByPks(
          conn,
          plan,
          preimage.rows.map((r) => r.pkValues)
        );
        const check = classifyUndoRows(plan, preimage, lockedRows);
        if (!check.ok) {
          await conn.rollback();
          return {
            status: "UNDO_BLOCKED",
            reason: check.reason,
            divergedColumns: check.divergedColumns,
          };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "mysql");
        const ts = toMysqlTimestamp(lease.executedAtIso);
        for (const restore of check.restores) {
          const cols = Object.keys(restore.restoreValues).sort();
          const setSql = cols.map((c) => `${quoteIdent(c, "mysql")} = ?`).join(", ");
          const setParams = cols.map((c) => restore.restoreValues[c]);
          const { clause, params: pkParams } = buildMysqlWhere(plan.primaryKey, restore.pkValues);
          const [res] = await conn.query<ResultSetHeader>(
            `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`,
            [...setParams, ts, ...pkParams]
          );
          if (res.changedRows !== 1) {
            throw new Error(`Expected 1 row restored, got changedRows=${res.changedRows}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const targetSetDigest = sha256Canonical(preimage.rows.map((r) => r.pkKey).sort());
        const receipt = await insertReceipt(
          conn,
          "undo",
          lease,
          targetSetDigest,
          check.restores.length,
          preimage.rows[0]?.beforeValues ?? {}
        );

        await faultInjector?.check("before_db_commit");
        await conn.commit();
        committed = true;

        await faultInjector?.check("after_db_commit_before_sync");
        return { status: "UNDONE", receipt, restoredCount: check.restores.length };
      } catch (err) {
        if (!committed) {
          await conn.rollback().catch(() => undefined);
        }
        if (committed) throw err;
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: (err as Error).message };
      } finally {
        conn.release();
      }
    },

    async readReceipt(
      proposalId: string,
      kind: "apply" | "undo",
      requestDigest: string,
      faultInjector?: FaultInjector
    ): Promise<ReceiptRecord | null> {
      await faultInjector?.check("receipt_read_unavailable");
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT receipt_id, proposal_id, kind, request_digest, target_set_digest,
                affected_count, effect_digest, lease_id, epoch, action_version,
                policy_version, applied_values_json, executed_at
         FROM handrail_execution_receipt
         WHERE proposal_id = ? AND kind = ? AND request_digest = ?`,
        [proposalId, kind, requestDigest]
      );
      const row = rows[0];
      if (!row) return null;
      return {
        receiptId: String(row.receipt_id),
        proposalId: String(row.proposal_id),
        kind: row.kind as "apply" | "undo",
        requestDigest: String(row.request_digest),
        targetSetDigest: String(row.target_set_digest),
        affectedCount: Number(row.affected_count),
        effectDigest: String(row.effect_digest),
        leaseId: String(row.lease_id),
        epoch: Number(row.epoch),
        actionVersion: Number(row.action_version),
        policyVersion: Number(row.policy_version),
        appliedValues: typeof row.applied_values_json === "string"
          ? (JSON.parse(row.applied_values_json) as Record<string, unknown>)
          : (row.applied_values_json as Record<string, unknown>),
        executedAt: String(row.executed_at),
      };
    },

    async healthCheck() {
      try {
        const [rows] = await pool.query<RowDataPacket[]>("SELECT VERSION() AS v");
        return { ok: true, serverVersion: String(rows[0]?.v ?? "unknown") };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}
```


## FILE: `packages/db-adapters/src/postgres.ts`

- Blob SHA: `843d9b2f14f1e0e71cf560682c2e3f61fa122ac9449afd74fc84e33a71d80d25`
- Characters: 23376

```typescript
import type { Pool, PoolClient } from "pg";
import { v4 as uuidv4 } from "uuid";
import { canonicalizeJson } from "@handrail/contracts";
import {
  buildPreviewSnapshot,
  classifyPreApplyRows,
  classifyUndoRows,
  quoteIdent,
  resolveStoredFunctionArgs,
  sha256Canonical,
  type ApplyOutcome,
  type Capabilities,
  type CompiledPlan,
  type DatabaseAdapter,
  type DecryptedPreimage,
  type FaultInjector,
  type LeaseContext,
  type PreviewResult,
  type PreviewSnapshot,
  type ReceiptRecord,
  type UndoOutcome,
} from "./core.js";

export interface PostgresAdapterOptions {
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
}

function buildPgWhere(cols: string[], values: Record<string, unknown>, startIdx = 1): { clause: string; params: unknown[] } {
  const parts = cols.map((c, idx) => `${quoteIdent(c, "postgres")} = $${startIdx + idx}`);
  const params = cols.map((c) => values[c]);
  return { clause: parts.join(" AND "), params };
}

export function createPostgresAdapter(pool: Pool, opts: PostgresAdapterOptions = {}): DatabaseAdapter {
  const statementTimeoutMs = opts.statementTimeoutMs ?? Number(process.env.HANDRAIL_DB_STATEMENT_TIMEOUT_MS ?? 5000);
  const lockTimeoutMs = opts.lockTimeoutMs ?? Number(process.env.HANDRAIL_DB_LOCK_TIMEOUT_MS ?? 1500);

  const capabilities: Capabilities = {
    engine: "postgres",
    supportsSelectForUpdate: true,
    supportsRepeatableRead: true,
    transactionMode: "repeatable_read",
  };

  async function selectMatchingRows(
    executor: Pool | PoolClient,
    plan: CompiledPlan,
    forUpdate: boolean
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "postgres")).join(", ");
    const tableSql = quoteIdent(plan.table, "postgres");
    const orderSql = plan.primaryKey.map((k) => `${quoteIdent(k, "postgres")} ASC`).join(", ");
    const { clause, params } = buildPgWhere(plan.selectorColumns, plan.selectorValues, 1);
    const lockSql = forUpdate ? " FOR UPDATE" : "";
    const sql = `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} ORDER BY ${orderSql} LIMIT $${params.length + 1}${lockSql}`;
    const res = await executor.query(sql, [...params, plan.maxRows + 1]);
    return res.rows as Array<Record<string, unknown>>;
  }

  async function selectRowsByPks(
    client: PoolClient,
    plan: CompiledPlan,
    pkList: Array<Record<string, unknown>>
  ): Promise<Array<Record<string, unknown>>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "postgres")).join(", ");
    const tableSql = quoteIdent(plan.table, "postgres");
    const out: Array<Record<string, unknown>> = [];
    for (const pkVals of pkList) {
      const { clause, params } = buildPgWhere(plan.primaryKey, pkVals, 1);
      const res = await client.query(`SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} FOR UPDATE`, params);
      out.push(...(res.rows as Array<Record<string, unknown>>));
    }
    return out;
  }

  async function insertReceipt(
    client: PoolClient,
    kind: "apply" | "undo",
    lease: LeaseContext,
    targetSetDigest: string,
    affectedCount: number,
    appliedValues: Record<string, unknown>
  ): Promise<ReceiptRecord> {
    const receiptId = uuidv4();
    const effectDigest = sha256Canonical({
      proposalId: lease.proposalId,
      kind,
      affectedCount,
      appliedValues,
      targetSetDigest,
    });
    await client.query(
      `INSERT INTO handrail_execution_receipt (
        receipt_id, proposal_id, kind, request_digest, target_set_digest,
        affected_count, effect_digest, lease_id, epoch, action_version,
        policy_version, applied_values_json, executed_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
      [
        receiptId,
        lease.proposalId,
        kind,
        lease.requestDigest,
        targetSetDigest,
        affectedCount,
        effectDigest,
        lease.leaseId,
        lease.epoch,
        lease.actionVersion,
        lease.policyVersion,
        canonicalizeJson(appliedValues),
        lease.executedAtIso,
      ]
    );
    return {
      receiptId,
      proposalId: lease.proposalId,
      kind,
      requestDigest: lease.requestDigest,
      targetSetDigest,
      affectedCount,
      effectDigest,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      actionVersion: lease.actionVersion,
      policyVersion: lease.policyVersion,
      appliedValues,
      executedAt: lease.executedAtIso,
    };
  }

  return {
    capabilities,

    async preview(plan: CompiledPlan): Promise<PreviewResult> {
      const rows = await selectMatchingRows(pool, plan, false);
      return buildPreviewSnapshot(plan, rows);
    },

    async apply(
      plan: CompiledPlan,
      expected: PreviewSnapshot,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<ApplyOutcome> {
      const client = await pool.connect();
      let committed = false;
      try {
        await client.query("BEGIN");
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query(`SET LOCAL statement_timeout = '${Math.trunc(statementTimeoutMs)}ms'`);
        await client.query(`SET LOCAL lock_timeout = '${Math.trunc(lockTimeoutMs)}ms'`);

        const lockedRows = await selectMatchingRows(client, plan, true);
        const check = classifyPreApplyRows(plan, expected, lockedRows);
        if (!check.ok) {
          await client.query("ROLLBACK");
          if (check.kind === "ROW_LIMIT_EXCEEDED") {
            return { status: "ROW_LIMIT_EXCEEDED", observedCount: check.observedCount };
          }
          return { status: "STALE", reason: check.reason };
        }

        await faultInjector?.check("before_update");

        if (plan.executionMode === "stored_function") {
          if (!plan.functionName) {
            throw new Error("Stored function execution requires functionName");
          }
          const fnRef = plan.functionSchema
            ? `${quoteIdent(plan.functionSchema, "postgres")}.${quoteIdent(plan.functionName, "postgres")}`
            : quoteIdent(plan.functionName, "postgres");
          for (const row of check.rowsToMutate) {
            const fnArgs = resolveStoredFunctionArgs(plan, lease, row);
            const placeholders = fnArgs.map((_, idx) => `$${idx + 1}`).join(", ");
            await client.query(`SELECT * FROM ${fnRef}(${placeholders})`, fnArgs);
          }
          // Independent postcondition readback inside the same transaction
          const postRows = await selectRowsByPks(
            client,
            plan,
            check.rowsToMutate.map((r) => r.pkValues)
          );
          if (postRows.length !== check.rowsToMutate.length) {
            throw new Error("Stored function postcondition failed: row count mismatch after execution");
          }
          for (const postRow of postRows) {
            for (const col of plan.updateColumns) {
              if (postRow[col] !== plan.updateValues[col]) {
                throw new Error(
                  `Stored function postcondition failed: column '${col}' expected '${String(plan.updateValues[col])}', observed '${String(postRow[col])}'`
                );
              }
            }
          }
        } else {
          const tableSql = quoteIdent(plan.table, "postgres");
          for (const row of check.rowsToMutate) {
            const setSql = plan.updateColumns
              .map((c, idx) => `${quoteIdent(c, "postgres")} = $${idx + 1}`)
              .join(", ");
            const setParams = plan.updateColumns.map((c) => plan.updateValues[c]);
            const tsIdx = setParams.length + 1;
            const { clause, params: pkParams } = buildPgWhere(plan.primaryKey, row.pkValues, tsIdx + 1);
            const res = await client.query(
              `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = $${tsIdx} WHERE ${clause}`,
              [...setParams, lease.executedAtIso, ...pkParams]
            );
            if ((res.rowCount ?? 0) !== 1) {
              throw new Error(`Expected 1 row updated, got ${res.rowCount}`);
            }
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const receipt = await insertReceipt(
          client,
          "apply",
          lease,
          expected.targetSetDigest,
          check.rowsToMutate.length,
          plan.updateValues
        );

        await faultInjector?.check("before_db_commit");
        await client.query("COMMIT");
        committed = true;

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "APPLIED",
          receipt,
          preimageRows: check.preimageRows,
          changedCount: check.rowsToMutate.length,
        };
      } catch (err) {
        if (!committed) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        if (committed) throw err;
        const pgErr = err as { code?: string; message: string };
        if (pgErr.code === "55P03" || pgErr.code === "40P01" || pgErr.code === "40001") {
          return {
            status: "FAILED",
            errorCode: "RATE_LIMITED",
            message: `Lock/serialization failure (${pgErr.code}): ${pgErr.message}`,
          };
        }
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: pgErr.message };
      } finally {
        client.release();
      }
    },

    async undo(
      plan: CompiledPlan,
      preimage: DecryptedPreimage,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<UndoOutcome> {
      if (plan.undoMode === "none") {
        return { status: "FAILED", errorCode: "UNDO_NOT_ALLOWED", message: "Undo is disabled for this action" };
      }

      const client = await pool.connect();
      let committed = false;
      try {
        await client.query("BEGIN");
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await client.query(`SET LOCAL statement_timeout = '${Math.trunc(statementTimeoutMs)}ms'`);
        await client.query(`SET LOCAL lock_timeout = '${Math.trunc(lockTimeoutMs)}ms'`);

        const lockedRows = await selectRowsByPks(
          client,
          plan,
          preimage.rows.map((r) => r.pkValues)
        );
        const check = classifyUndoRows(plan, preimage, lockedRows);
        if (!check.ok) {
          await client.query("ROLLBACK");
          return {
            status: "UNDO_BLOCKED",
            reason: check.reason,
            divergedColumns: check.divergedColumns,
          };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "postgres");
        for (const restore of check.restores) {
          const cols = Object.keys(restore.restoreValues).sort();
          const setSql = cols.map((c, idx) => `${quoteIdent(c, "postgres")} = $${idx + 1}`).join(", ");
          const setParams = cols.map((c) => restore.restoreValues[c]);
          const tsIdx = setParams.length + 1;
          const { clause, params: pkParams } = buildPgWhere(plan.primaryKey, restore.pkValues, tsIdx + 1);
          const res = await client.query(
            `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = $${tsIdx} WHERE ${clause}`,
            [...setParams, lease.executedAtIso, ...pkParams]
          );
          if ((res.rowCount ?? 0) !== 1) {
            throw new Error(`Expected 1 row restored, got ${res.rowCount}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const targetSetDigest = sha256Canonical(preimage.rows.map((r) => r.pkKey).sort());
        const receipt = await insertReceipt(
          client,
          "undo",
          lease,
          targetSetDigest,
          check.restores.length,
          preimage.rows[0]?.beforeValues ?? {}
        );

        await faultInjector?.check("before_db_commit");
        await client.query("COMMIT");
        committed = true;

        await faultInjector?.check("after_db_commit_before_sync");
        return { status: "UNDONE", receipt, restoredCount: check.restores.length };
      } catch (err) {
        if (!committed) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        if (committed) throw err;
        return { status: "FAILED", errorCode: "INTERNAL_ERROR", message: (err as Error).message };
      } finally {
        client.release();
      }
    },

    async readReceipt(
      proposalId: string,
      kind: "apply" | "undo",
      requestDigest: string,
      faultInjector?: FaultInjector
    ): Promise<ReceiptRecord | null> {
      await faultInjector?.check("receipt_read_unavailable");
      const res = await pool.query(
        `SELECT receipt_id, proposal_id, kind, request_digest, target_set_digest,
                affected_count, effect_digest, lease_id, epoch, action_version,
                policy_version, applied_values_json, executed_at
         FROM handrail_execution_receipt
         WHERE proposal_id = $1 AND kind = $2 AND request_digest = $3`,
        [proposalId, kind, requestDigest]
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        receiptId: row.receipt_id,
        proposalId: row.proposal_id,
        kind: row.kind,
        requestDigest: row.request_digest,
        targetSetDigest: row.target_set_digest,
        affectedCount: Number(row.affected_count),
        effectDigest: row.effect_digest,
        leaseId: row.lease_id,
        epoch: Number(row.epoch),
        actionVersion: Number(row.action_version),
        policyVersion: Number(row.policy_version),
        appliedValues: typeof row.applied_values_json === "string"
          ? (JSON.parse(row.applied_values_json) as Record<string, unknown>)
          : (row.applied_values_json as Record<string, unknown>),
        executedAt: String(row.executed_at),
      };
    },

    async healthCheck() {
      try {
        const res = await pool.query<{ server_version: string }>("SHOW server_version");
        return { ok: true, serverVersion: res.rows[0]?.server_version };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export interface ReadOnlyRoleProbe {
  name: string;
  passed: boolean;
  code?: string;
  detail: string;
}

/**
 * PILOT-SHADOW-002: Database-enforced read-only boundary verifier for partner
 * PostgreSQL shadow roles. Checks approved SELECT, PII column privileges and
 * effective write privileges using catalog/privilege metadata only. This is
 * deliberately non-mutating and safe to run against a partner database.
 */
export async function verifyReadOnlyPostgresRole(pool: Pool): Promise<{
  ok: boolean;
  probes: ReadOnlyRoleProbe[];
}> {
  const probes: ReadOnlyRoleProbe[] = [];

  try {
    const res = await pool.query(
      `SELECT customer_id, support_tier, version, updated_at FROM public.customers LIMIT 1`
    );
    probes.push({
      name: "approved_snapshot_select",
      passed: true,
      detail: `SELECT succeeded (${res.rowCount ?? 0} row(s) sampled)`,
    });
  } catch (err) {
    const pgErr = err as { code?: string; message?: string };
    probes.push({
      name: "approved_snapshot_select",
      passed: false,
      code: pgErr.code,
      detail: pgErr.message ?? "SELECT failed",
    });
  }

  // Never read PII columns during a partner preflight. Inspect effective
  // column privileges instead, so a misconfigured role cannot exfiltrate PII
  // merely because the verification command was run.
  const piiPrivileges = await pool.query<{
    can_read_email: boolean;
    can_read_phone: boolean;
    can_read_payment_reference: boolean;
  }>(
    `SELECT
       has_column_privilege(current_user, 'public.customers', 'email', 'SELECT') AS can_read_email,
       has_column_privilege(current_user, 'public.customers', 'phone', 'SELECT') AS can_read_phone,
       has_column_privilege(current_user, 'public.customers', 'payment_reference', 'SELECT') AS can_read_payment_reference`
  );
  const pii = piiPrivileges.rows[0];
  const piiDenied = Boolean(pii) && !pii.can_read_email && !pii.can_read_phone && !pii.can_read_payment_reference;
  probes.push({
    name: "pii_column_select_denied",
    passed: piiDenied,
    detail: piiDenied ? "Effective SELECT privilege is absent for email, phone and payment_reference" : `PII SELECT privilege detected: ${JSON.stringify(pii)}`,
  });

  // Check effective privileges without issuing any mutation statement.
  // This function is intentionally safe to run against a real partner DSN.
  const dmlPrivileges = await pool.query<{
    can_insert: boolean;
    can_update_table: boolean;
    can_delete: boolean;
    can_truncate: boolean;
    can_reference: boolean;
    can_trigger: boolean;
    can_insert_columns: boolean;
    can_update_columns: boolean;
    can_reference_columns: boolean;
  }>(
    `SELECT
       has_table_privilege(current_user, 'public.customers', 'INSERT') AS can_insert,
       has_table_privilege(current_user, 'public.customers', 'UPDATE') AS can_update_table,
       has_table_privilege(current_user, 'public.customers', 'DELETE') AS can_delete,
       has_table_privilege(current_user, 'public.customers', 'TRUNCATE') AS can_truncate,
       has_table_privilege(current_user, 'public.customers', 'REFERENCES') AS can_reference,
       has_table_privilege(current_user, 'public.customers', 'TRIGGER') AS can_trigger,
       COALESCE((SELECT bool_or(has_column_privilege(current_user, 'public.customers', a.attname, 'INSERT'))
                   FROM pg_attribute a
                   JOIN pg_class c ON c.oid = a.attrelid
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'customers'
                    AND a.attnum > 0 AND NOT a.attisdropped), false) AS can_insert_columns,
       COALESCE((SELECT bool_or(has_column_privilege(current_user, 'public.customers', a.attname, 'UPDATE'))
                   FROM pg_attribute a
                   JOIN pg_class c ON c.oid = a.attrelid
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'customers'
                    AND a.attnum > 0 AND NOT a.attisdropped), false) AS can_update_columns,
       COALESCE((SELECT bool_or(has_column_privilege(current_user, 'public.customers', a.attname, 'REFERENCES'))
                   FROM pg_attribute a
                   JOIN pg_class c ON c.oid = a.attrelid
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'customers'
                    AND a.attnum > 0 AND NOT a.attisdropped), false) AS can_reference_columns`
  );
  const dml = dmlPrivileges.rows[0];
  const noDml = Boolean(dml) && !Object.values(dml).some(Boolean);
  probes.push({
    name: "effective_dml_privileges_denied",
    passed: noDml,
    detail: noDml ? "No effective INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER privileges on customers" : `Effective target write privileges detected: ${JSON.stringify(dml)}`,
  });

  const roleRes = await pool.query<{
    rolsuper: boolean; rolinherit: boolean; rolcreaterole: boolean;
    rolcreatedb: boolean; rolreplication: boolean; rolbypassrls: boolean;
  }>(
    `SELECT rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
       FROM pg_roles WHERE rolname = current_user`
  );
  const role = roleRes.rows[0];
  const roleSafe = Boolean(role) &&
    !role.rolsuper && !role.rolinherit && !role.rolcreaterole &&
    !role.rolcreatedb && !role.rolreplication && !role.rolbypassrls;
  probes.push({
    name: "restricted_login_role_attributes",
    passed: roleSafe,
    detail: roleSafe ? "Login role has no superuser, create, replication, bypass-RLS or inherit attributes" : "Role missing or has unsafe attributes",
  });

  const memberships = await pool.query<{ parent_role: string; inherit_option: boolean; set_option: boolean }>(
    `SELECT parent.rolname AS parent_role, m.inherit_option, m.set_option
       FROM pg_auth_members m
       JOIN pg_roles member_role ON member_role.oid = m.member
       JOIN pg_roles parent ON parent.oid = m.roleid
      WHERE member_role.rolname = current_user`
  );
  probes.push({
    name: "zero_role_memberships",
    passed: memberships.rows.length === 0,
    detail: memberships.rows.length === 0 ? "No parent-role memberships or SET ROLE paths" : `Unexpected memberships: ${JSON.stringify(memberships.rows)}`,
  });

  const ownership = await pool.query<{
    owns_database: boolean; owned_schema_count: number; owned_relation_count: number;
  }>(
    `SELECT
       EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
                WHERE d.datname = current_database() AND r.rolname = current_user) AS owns_database,
       (SELECT count(*)::int FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner
         WHERE r.rolname = current_user) AS owned_schema_count,
       (SELECT count(*)::int FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
         WHERE r.rolname = current_user) AS owned_relation_count`
  );
  const owned = ownership.rows[0];
  const ownsNothing = Boolean(owned) && !owned.owns_database &&
    Number(owned.owned_schema_count) === 0 && Number(owned.owned_relation_count) === 0;
  probes.push({
    name: "zero_database_schema_object_ownership",
    passed: ownsNothing,
    detail: ownsNothing ? "Role owns no database, schema or relation" : `Unexpected ownership: ${JSON.stringify(owned)}`,
  });

  const createPrivileges = await pool.query<{ database_create: boolean; public_schema_create: boolean }>(
    `SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
            has_schema_privilege(current_user, 'public', 'CREATE') AS public_schema_create`
  );
  const canCreate = createPrivileges.rows[0];
  const noCreate = Boolean(canCreate) && !canCreate.database_create && !canCreate.public_schema_create;
  probes.push({
    name: "no_database_or_public_schema_create",
    passed: noCreate,
    detail: noCreate ? "No database/schema CREATE privilege" : `Unexpected CREATE privileges: ${JSON.stringify(canCreate)}`,
  });

  const roSetting = await pool.query<{ default_transaction_read_only?: string }>(
    `SHOW default_transaction_read_only`
  );
  const settingVal = Object.values(roSetting.rows[0] ?? {})[0];
  probes.push({
    name: "default_transaction_read_only_on",
    passed: settingVal === "on",
    detail: `default_transaction_read_only=${String(settingVal ?? "unknown")}`,
  });

  const writeGrants = await pool.query<{ privilege_type: string; table_name: string }>(
    `SELECT privilege_type, table_name
       FROM information_schema.role_table_grants
      WHERE grantee = current_user
        AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')`
  );
  probes.push({
    name: "zero_write_table_grants",
    passed: writeGrants.rows.length === 0,
    detail:
      writeGrants.rows.length === 0
        ? "Zero write grants observed in information_schema.role_table_grants"
        : `Found write grants: ${JSON.stringify(writeGrants.rows)}`,
  });

  return { ok: probes.every((p) => p.passed), probes };
}
```


## FILE: `packages/db-adapters/src/sqlite.ts`

- Blob SHA: `bcc29cd549fab3f722544d82f661ac5a4fea3ba49f99fb82741336b7c50d08a2`
- Characters: 12251

```typescript
import { createRequire } from "node:module";
import { v4 as uuidv4 } from "uuid";
import { canonicalizeJson } from "@handrail/contracts";
import {
  buildPreviewSnapshot,
  classifyPreApplyRows,
  classifyUndoRows,
  quoteIdent,
  sha256Canonical,
  type ApplyOutcome,
  type Capabilities,
  type CompiledPlan,
  type DatabaseAdapter,
  type DecryptedPreimage,
  type FaultInjector,
  type LeaseContext,
  type PreviewResult,
  type PreviewSnapshot,
  type ReceiptRecord,
  type UndoOutcome,
} from "./core.js";

type SQLInputValue = string | number | bigint | Uint8Array | null;

export interface SqliteStatementLike {
  all(...params: SQLInputValue[]): unknown[];
  get(...params: SQLInputValue[]): unknown;
  run(...params: SQLInputValue[]): { changes: number | bigint };
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

const require = createRequire(import.meta.url);

function loadSqlite(): { DatabaseSync: new (path: string) => SqliteDatabaseLike } {
  return require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabaseLike };
}

export function openSqliteConnection(filename: string): SqliteDatabaseLike {
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

function toSqlParam(v: unknown): SQLInputValue {
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "bigint") {
    return v;
  }
  if (typeof v === "boolean") {
    return v ? 1 : 0;
  }
  return JSON.stringify(v);
}

function buildWhere(cols: string[], values: Record<string, unknown>): { clause: string; params: SQLInputValue[] } {
  const parts = cols.map((c) => `${quoteIdent(c, "sqlite")} = ?`);
  const params = cols.map((c) => toSqlParam(values[c]));
  return { clause: parts.join(" AND "), params };
}

export function createSqliteAdapter(db: SqliteDatabaseLike): DatabaseAdapter {
  const capabilities: Capabilities = {
    engine: "sqlite",
    supportsSelectForUpdate: false,
    supportsRepeatableRead: false,
    transactionMode: "immediate",
  };

  function selectMatchingRows(plan: CompiledPlan): Array<Record<string, unknown>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "sqlite")).join(", ");
    const tableSql = quoteIdent(plan.table, "sqlite");
    const orderSql = plan.primaryKey.map((k) => `${quoteIdent(k, "sqlite")} ASC`).join(", ");
    const { clause, params } = buildWhere(plan.selectorColumns, plan.selectorValues);
    const sql = `SELECT ${colsSql} FROM ${tableSql} WHERE ${clause} ORDER BY ${orderSql} LIMIT ?`;
    return db.prepare(sql).all(...params, plan.maxRows + 1) as Array<Record<string, unknown>>;
  }

  function selectRowsByPks(
    plan: CompiledPlan,
    pkList: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> {
    const colsSql = plan.readColumns.map((c) => quoteIdent(c, "sqlite")).join(", ");
    const tableSql = quoteIdent(plan.table, "sqlite");
    const out: Array<Record<string, unknown>> = [];
    for (const pkVals of pkList) {
      const { clause, params } = buildWhere(plan.primaryKey, pkVals);
      const rows = db
        .prepare(`SELECT ${colsSql} FROM ${tableSql} WHERE ${clause}`)
        .all(...params) as Array<Record<string, unknown>>;
      out.push(...rows);
    }
    return out;
  }

  function insertReceipt(
    kind: "apply" | "undo",
    lease: LeaseContext,
    targetSetDigest: string,
    affectedCount: number,
    appliedValues: Record<string, unknown>
  ): ReceiptRecord {
    const receiptId = uuidv4();
    const effectDigest = sha256Canonical({
      proposalId: lease.proposalId,
      kind,
      affectedCount,
      appliedValues,
      targetSetDigest,
    });
    db.prepare(
      `INSERT INTO handrail_execution_receipt (
        receipt_id, proposal_id, kind, request_digest, target_set_digest,
        affected_count, effect_digest, lease_id, epoch, action_version,
        policy_version, applied_values_json, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      receiptId,
      lease.proposalId,
      kind,
      lease.requestDigest,
      targetSetDigest,
      affectedCount,
      effectDigest,
      lease.leaseId,
      lease.epoch,
      lease.actionVersion,
      lease.policyVersion,
      canonicalizeJson(appliedValues),
      lease.executedAtIso
    );

    return {
      receiptId,
      proposalId: lease.proposalId,
      kind,
      requestDigest: lease.requestDigest,
      targetSetDigest,
      affectedCount,
      effectDigest,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      actionVersion: lease.actionVersion,
      policyVersion: lease.policyVersion,
      appliedValues,
      executedAt: lease.executedAtIso,
    };
  }

  return {
    capabilities,

    async preview(plan: CompiledPlan): Promise<PreviewResult> {
      const rows = selectMatchingRows(plan);
      return buildPreviewSnapshot(plan, rows);
    },

    async apply(
      plan: CompiledPlan,
      expected: PreviewSnapshot,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<ApplyOutcome> {
      db.exec("BEGIN IMMEDIATE");
      let committed = false;
      try {
        const lockedRows = selectMatchingRows(plan);
        const check = classifyPreApplyRows(plan, expected, lockedRows);
        if (!check.ok) {
          db.exec("ROLLBACK");
          if (check.kind === "ROW_LIMIT_EXCEEDED") {
            return { status: "ROW_LIMIT_EXCEEDED", observedCount: check.observedCount };
          }
          return { status: "STALE", reason: check.reason };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "sqlite");
        const setSql = plan.updateColumns.map((c) => `${quoteIdent(c, "sqlite")} = ?`).join(", ");
        const setParams = plan.updateColumns.map((c) => toSqlParam(plan.updateValues[c]));

        for (const row of check.rowsToMutate) {
          const { clause, params: pkParams } = buildWhere(plan.primaryKey, row.pkValues);
          const stmt = db.prepare(
            `UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`
          );
          const res = stmt.run(...setParams, lease.executedAtIso, ...pkParams);
          if (res.changes !== 1) {
            throw new Error(`Expected 1 row updated, got ${res.changes}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const receipt = insertReceipt(
          "apply",
          lease,
          expected.targetSetDigest,
          check.rowsToMutate.length,
          plan.updateValues
        );

        await faultInjector?.check("before_db_commit");
        db.exec("COMMIT");
        committed = true;

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "APPLIED",
          receipt,
          preimageRows: check.preimageRows,
          changedCount: check.rowsToMutate.length,
        };
      } catch (err) {
        if (!committed) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback errors
          }
        }
        if (committed) {
          throw err;
        }
        return {
          status: "FAILED",
          errorCode: "INTERNAL_ERROR",
          message: (err as Error).message,
        };
      }
    },

    async undo(
      plan: CompiledPlan,
      preimage: DecryptedPreimage,
      lease: LeaseContext,
      faultInjector?: FaultInjector
    ): Promise<UndoOutcome> {
      if (plan.undoMode === "none") {
        return { status: "FAILED", errorCode: "UNDO_NOT_ALLOWED", message: "Undo is disabled for this action" };
      }

      db.exec("BEGIN IMMEDIATE");
      let committed = false;
      try {
        const currentRows = selectRowsByPks(
          plan,
          preimage.rows.map((r) => r.pkValues)
        );
        const check = classifyUndoRows(plan, preimage, currentRows);
        if (!check.ok) {
          db.exec("ROLLBACK");
          return {
            status: "UNDO_BLOCKED",
            reason: check.reason,
            divergedColumns: check.divergedColumns,
          };
        }

        await faultInjector?.check("before_update");

        const tableSql = quoteIdent(plan.table, "sqlite");
        for (const restore of check.restores) {
          const cols = Object.keys(restore.restoreValues).sort();
          const setSql = cols.map((c) => `${quoteIdent(c, "sqlite")} = ?`).join(", ");
          const setParams = cols.map((c) => toSqlParam(restore.restoreValues[c]));
          const { clause, params: pkParams } = buildWhere(plan.primaryKey, restore.pkValues);
          const res = db
            .prepare(`UPDATE ${tableSql} SET ${setSql}, version = version + 1, updated_at = ? WHERE ${clause}`)
            .run(...setParams, lease.executedAtIso, ...pkParams);
          if (res.changes !== 1) {
            throw new Error(`Expected 1 row restored, got ${res.changes}`);
          }
        }

        await faultInjector?.check("before_receipt_insert");

        const targetSetDigest = sha256Canonical(preimage.rows.map((r) => r.pkKey).sort());
        const receipt = insertReceipt(
          "undo",
          lease,
          targetSetDigest,
          check.restores.length,
          preimage.rows[0]?.beforeValues ?? {}
        );

        await faultInjector?.check("before_db_commit");
        db.exec("COMMIT");
        committed = true;

        await faultInjector?.check("after_db_commit_before_sync");

        return {
          status: "UNDONE",
          receipt,
          restoredCount: check.restores.length,
        };
      } catch (err) {
        if (!committed) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback errors
          }
        }
        if (committed) throw err;
        return {
          status: "FAILED",
          errorCode: "INTERNAL_ERROR",
          message: (err as Error).message,
        };
      }
    },

    async readReceipt(
      proposalId: string,
      kind: "apply" | "undo",
      requestDigest: string,
      faultInjector?: FaultInjector
    ): Promise<ReceiptRecord | null> {
      await faultInjector?.check("receipt_read_unavailable");
      const row = db
        .prepare(
          `SELECT receipt_id, proposal_id, kind, request_digest, target_set_digest,
                  affected_count, effect_digest, lease_id, epoch, action_version,
                  policy_version, applied_values_json, executed_at
           FROM handrail_execution_receipt
           WHERE proposal_id = ? AND kind = ? AND request_digest = ?`
        )
        .get(proposalId, kind, requestDigest) as
        | {
            receipt_id: string;
            proposal_id: string;
            kind: "apply" | "undo";
            request_digest: string;
            target_set_digest: string;
            affected_count: number;
            effect_digest: string;
            lease_id: string;
            epoch: number;
            action_version: number;
            policy_version: number;
            applied_values_json: string;
            executed_at: string;
          }
        | undefined;

      if (!row) return null;
      return {
        receiptId: row.receipt_id,
        proposalId: row.proposal_id,
        kind: row.kind,
        requestDigest: row.request_digest,
        targetSetDigest: row.target_set_digest,
        affectedCount: Number(row.affected_count),
        effectDigest: row.effect_digest,
        leaseId: row.lease_id,
        epoch: Number(row.epoch),
        actionVersion: Number(row.action_version),
        policyVersion: Number(row.policy_version),
        appliedValues: JSON.parse(row.applied_values_json) as Record<string, unknown>,
        executedAt: row.executed_at,
      };
    },

    async healthCheck() {
      try {
        const row = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
        return { ok: true, serverVersion: row.v };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}
```


## FILE: `packages/db-adapters/tests/core.test.ts`

- Blob SHA: `3db4350507a7069283c9293a5868e66e4ca494e6e6e4253c5b97b4255e6fc6f1`
- Characters: 5124

```typescript
import { describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";
import { ActionDefinitionSchema, ActionRegistry, DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML } from "@handrail/action-contracts";
import {
  assertSafeIdentifier,
  compileActionPlan,
  createMysqlAdapter,
  resolveStoredFunctionArgs,
} from "../src/index.js";

describe("@handrail/db-adapters core unit checks", () => {
  it("blocks unsafe SQL identifiers", () => {
    expect(() => assertSafeIdentifier("customers")).not.toThrow();
    expect(() => assertSafeIdentifier("customers; DROP TABLE users")).toThrowError(/Unsafe SQL identifier/);
    expect(() => assertSafeIdentifier("1bad")).toThrowError(/Unsafe SQL identifier/);
  });

  it("compiles a minimized read set with concurrency columns and excludes unnecessary PII redact columns (PILOT-SHADOW-003)", () => {
    const registry = new ActionRegistry();
    const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    const plan = compileActionPlan(def, { customer_id: "cus_101", support_tier: "priority" }, registry);

    expect(plan.table).toBe("customers");
    expect(plan.readColumns).toEqual(["customer_id", "support_tier", "updated_at", "version"]);
    expect(plan.readColumns).not.toContain("email");
    expect(plan.readColumns).not.toContain("phone");
    expect(plan.readColumns).not.toContain("payment_reference");
  });

  it("rejects an action definition that disables production human approval", () => {
    const registry = new ActionRegistry();
    const def = registry.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
    const unsafe = {
      ...def,
      limits: { ...def.limits, production_requires_human_approval: false },
    };
    expect(ActionDefinitionSchema.safeParse(unsafe).success).toBe(false);
  });

  it("MySQL adapter fails closed with SELECTOR_NOT_LOCKS_SAFE when selector lacks an index prefix", async () => {
    const registry = new ActionRegistry();
    const def = registry.register({
      action: "customer.by_note",
      version: 1,
      connection: "crm_primary",
      enabled: true,
      target: { table: "customers", primary_key: ["customer_id"] },
      selectors: [{ name: "unindexed_col", type: "string", required: true, unique: false }],
      writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
      limits: { max_rows: 1, allowed_environments: ["staging"], production_requires_human_approval: true },
      sensitivity: { display_columns: ["customer_id", "support_tier"], redact_columns: [] },
      undo: { mode: "conditional_restore_changed_columns", require_current_value_equals_applied_value: true, default_atomicity: "all_or_nothing" },
    });
    const plan = compileActionPlan(def, { unindexed_col: "val", support_tier: "priority" }, registry);

    const mockPool = {
      query: vi.fn(async () => [[{ Seq_in_index: 1, Column_name: "customer_id" }], []]),
    } as unknown as Pool;

    const adapter = createMysqlAdapter(mockPool);
    await expect(adapter.preview(plan)).rejects.toMatchObject({ code: "SELECTOR_NOT_LOCKS_SAFE" });
  });

  it("compiles stored_function action definitions and resolves parameterized argument order safely", () => {
    const registry = new ActionRegistry();
    const def = registry.register({
      action: "customer.set_support_tier_fn",
      version: 1,
      connection: "crm_primary",
      enabled: true,
      target: {
        table: "customers",
        primary_key: ["customer_id"],
        concurrency_columns: ["version"],
        execution_mode: "stored_function",
        function_schema: "public",
        function_name: "handrail_apply_tier",
        argument_order: ["customer_id", "support_tier", "$expected_version", "$proposal_id"],
      },
      selectors: [{ name: "customer_id", type: "string", required: true, unique: true }],
      writable_columns: { support_tier: { type: "enum", values: ["standard", "priority"] } },
      limits: { max_rows: 1, allowed_environments: ["staging"], production_requires_human_approval: true },
      sensitivity: { display_columns: ["customer_id", "support_tier"], redact_columns: [] },
      undo: {
        mode: "conditional_restore_changed_columns",
        require_current_value_equals_applied_value: true,
        default_atomicity: "all_or_nothing",
      },
    });
    const plan = compileActionPlan(def, { customer_id: "cus_101", support_tier: "priority" }, registry);
    expect(plan.executionMode).toBe("stored_function");
    expect(plan.functionName).toBe("handrail_apply_tier");

    const args = resolveStoredFunctionArgs(
      plan,
      {
        proposalId: "p-1",
        requestDigest: "d-1",
        actionVersion: 1,
        policyVersion: 1,
        leaseId: "l-1",
        epoch: 1,
        executedAtIso: "2026-12-26T10:00:00.000Z",
      },
      {
        pkKey: '["cus_101"]',
        pkValues: { customer_id: "cus_101" },
        rowDigest: "r-1",
        values: { customer_id: "cus_101", support_tier: "standard", version: 3 },
      }
    );
    expect(args).toEqual(["cus_101", "priority", 3, "p-1"]);
  });
});
```
