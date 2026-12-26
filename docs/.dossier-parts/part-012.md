# SOURCE PART 012

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `packages/proposal-domain/src/store.ts`

- Blob SHA: `7b9a82b5c70fc9100942de4dbfe07dd28c8077d7b8134c48856d05dc6ee28466`
- Characters: 17542

```typescript
import { createHash } from "node:crypto";
import {
  canonicalizeJson,
  type AgentRunLimits,
  type AgentRunState,
  type AgentRunUsage,
  type DecisionSource,
  type EdgeTaskType,
  type ExecutionAttemptStatus,
  type ProposalState,
  type TerminalReason,
  type VerificationStatus,
  type RbacRole,
} from "@handrail/contracts";
import type { ActionDefinition } from "@handrail/action-contracts";
import type { PolicyRuleSetV2 } from "@handrail/policy";

export interface EnvironmentRow {
  id: string;
  tenant_id: string;
  name: string;
  write_enabled: boolean;
  kill_switch_state: boolean;
  kill_switch_reason: string | null;
  updated_at: string;
}

export interface UserRow {
  id: string;
  tenant_id: string;
  external_subject: string;
  role: string;
  status: "active" | "disabled";
  mfa_verified: boolean;
  password_hash: string | null;
  created_at: string;
}

/** Current active tenant membership resolved from a verified federated identity. */
export interface FederatedIdentityMembershipRow {
  user: UserRow;
  roles: RbacRole[];
}

export interface FederatedIdentityUpsertInput {
  issuer: string;
  subject: string;
  email?: string;
  emailVerified: boolean;
}

export interface AgentClientRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  client_id: string;
  key_id: string;
  token_hash: string;
  audience: string;
  scopes: string[];
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface ActionDefinitionRow {
  id: string;
  tenant_id: string;
  action_name: string;
  version: number;
  definition: ActionDefinition;
  max_rows: number;
  enabled: boolean;
  created_at: string;
}

export interface PolicyVersionRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  version: number;
  digest: string;
  rules: PolicyRuleSetV2;
  signature: string;
  kid: string;
  valid_until: string;
  published_by: string;
  published_at: string;
}

export interface ChangeProposalRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  agent_id: string;
  action_name: string;
  action_version: number;
  policy_version_id: string;
  policy_version: number;
  policy_digest: string;
  mode: "shadow" | "live";
  status: ProposalState;
  terminal_reason: TerminalReason | null;
  decision_source: DecisionSource | null;
  reconciliation_required: boolean;
  reconciliation_attempts: number;
  parameters: Record<string, unknown>;
  request_digest: string;
  preview_digest: string | null;
  target_set_digest: string | null;
  idempotency_key_hash: string;
  reason: string;
  revision: number;
  expires_at: string;
  undo_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProposalSnapshotRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  row_count: number;
  pk_set_digest: string;
  redacted_diff: Array<{
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    redacted_columns: string[];
  }>;
  created_at: string;
}

export interface ApprovalDecisionRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  decision: "approved" | "rejected";
  reviewer_id: string;
  exact_preview_digest: string;
  policy_version: number;
  artifact_json: Record<string, unknown> | null;
  reason: string;
  consumed_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface ExecutionRecordRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  lease_id: string;
  epoch: number;
  status: string;
  receipt_id: string | null;
  affected_row_count: number;
  effect_digest: string | null;
  error_code: string | null;
  created_at: string;
}

export interface ExecutionAttemptRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  outbox_id: string;
  edge_id: string;
  lease_id: string;
  lease_token: string;
  lease_epoch: number;
  status: ExecutionAttemptStatus;
  verification_status: VerificationStatus;
  target_receipt_digest: string | null;
  error_code: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface CompensationRecordRow {
  id: string;
  tenant_id: string;
  proposal_id: string;
  status: "UNDO_PENDING" | "UNDONE" | "UNDO_BLOCKED" | "FAILED";
  changed_columns: string[];
  undo_digest: string | null;
  blocked_reason: string | null;
  actor_id: string;
  created_at: string;
}

export interface AuditEventRow {
  id: string;
  tenant_id: string;
  aggregate_id: string;
  sequence: number;
  event_type: string;
  actor_id: string;
  actor_role: string;
  payload: Record<string, unknown>;
  prev_hash: string | null;
  digest: string;
  occurred_at: string;
}

export interface OutboxEventRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  proposal_id: string;
  task_type: EdgeTaskType;
  delivery_state: "pending" | "leased" | "completed" | "dead_letter";
  lease_id: string | null;
  lease_token?: string | null;
  epoch: number;
  lease_expires_at: string | null;
  attempts: number;
  next_attempt_at: string;
  priority?: number;
  dead_letter_reason?: string | null;
  last_error_code?: string | null;
  replayed_from_id?: string | null;
  created_at: string;
}

export interface SigningKeyRow {
  kid: string;
  public_key_pem: string;
  status: "active" | "grace" | "retired";
  not_after: string | null;
  created_at: string;
}

export interface TenantQuotaRow {
  tenant_id: string;
  max_inflight_proposals: number;
  max_pending_outbox: number;
  max_concurrent_runs: number;
  max_rpm: number;
  max_burst: number;
  max_daily_ai_cost_micros: number;
  updated_at: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export interface AgentRunRow {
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

export interface AgentStepRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  kind: string;
  status: string;
  input_redacted: Record<string, unknown>;
  output_redacted: Record<string, unknown>;
  proposal_id: string | null;
  error_code: string | null;
  duration_ms: number;
  created_at: string;
}

export interface AgentCheckpointRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  state_digest: string;
  snapshot_redacted: Record<string, unknown>;
  created_at: string;
}

export interface TrajectoryRecordRow {
  id: string;
  tenant_id: string;
  run_id: string;
  step_index: number;
  record_type: string;
  payload_redacted: Record<string, unknown>;
  digest: string;
  created_at: string;
}

export interface DelegationChainRow {
  id: string;
  tenant_id: string;
  environment_id: string;
  root_agent_id: string;
  parent_delegation_id: string | null;
  delegate_name: string;
  key_id: string;
  token_hash: string;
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

export interface AiBudgetUsageRow {
  id: string;
  tenant_id: string;
  run_id: string | null;
  provider: string;
  model: string;
  task_class: string;
  data_classification: string;
  status: "reserved" | "settled" | "released" | "expired";
  reserved_cost_micros: number;
  settled_cost_micros: number;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  created_at: string;
  settled_at: string | null;
}

export interface CreateProposalAtomicInput {
  proposal: ChangeProposalRow;
  idempotencyId: string;
  actionScope: string;
  initialEvent: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "lease_token" | "epoch" | "lease_expires_at" | "attempts">;
}

export interface CreateProposalAtomicResult {
  created: boolean;
  existingProposalId?: string;
  existingFingerprint?: string;
}

export interface TransitionAtomicInput {
  tenantId: string;
  proposalId: string;
  expectedRevision: number;
  nextStatus: ProposalState;
  terminalReason?: TerminalReason | null;
  decisionSource?: DecisionSource | null;
  reconciliationRequired?: boolean;
  reconciliationAttempts?: number;
  previewDigest?: string | null;
  targetSetDigest?: string | null;
  undoExpiresAt?: string | null;
  updatedAt: string;
  snapshot?: ProposalSnapshotRow;
  approval?: ApprovalDecisionRow;
  consumeApprovalProposalId?: string;
  execution?: ExecutionRecordRow;
  compensation?: CompensationRecordRow;
  outboxTask?: Omit<OutboxEventRow, "delivery_state" | "lease_id" | "lease_token" | "epoch" | "lease_expires_at" | "attempts">;
  completeLeaseId?: string;
  attemptUpdate?: {
    leaseId: string;
    status: ExecutionAttemptStatus;
    verificationStatus: VerificationStatus;
    targetReceiptDigest?: string | null;
    errorCode?: string | null;
    finishedAt?: string | null;
  };
  event: Omit<AuditEventRow, "sequence" | "prev_hash" | "digest">;
}

export function hashAuditEvent(
  seq: number,
  eventType: string,
  payload: Record<string, unknown>,
  prevDigest: string | null,
  createdAt: string
): string {
  return createHash("sha256")
    .update(canonicalizeJson({ seq, eventType, payload, prevDigest, createdAt }), "utf8")
    .digest("hex");
}

export interface ControlPlaneStore {
  getSigningKeys(includeRetired?: boolean): Promise<SigningKeyRow[]>;
  upsertSigningKey(key: SigningKeyRow): Promise<void>;

  getEnvironmentByName(tenantId: string, name: string): Promise<EnvironmentRow | null>;
  getEnvironmentById(tenantId: string, environmentId: string): Promise<EnvironmentRow | null>;
  setKillSwitchAtomic(params: {
    tenantId: string;
    environmentId: string;
    active: boolean;
    reason: string;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<string[]>;

  getUserBySubject(tenantId: string, externalSubject: string): Promise<UserRow | null>;
  getUserById(tenantId: string, userId: string): Promise<UserRow | null>;
  /** Global identity functions are deliberately narrow; direct identity_accounts SELECT is forbidden. */
  upsertFederatedIdentity?(input: FederatedIdentityUpsertInput): Promise<string>;
  findActiveFederatedIdentityId?(issuer: string, subject: string): Promise<string | null>;
  linkFederatedIdentityToUser?(tenantId: string, identityId: string, userId: string): Promise<void>;
  getActiveFederatedIdentityMembership?(
    tenantId: string,
    identityId: string
  ): Promise<FederatedIdentityMembershipRow | null>;

  findAgentByKeyId(keyId: string): Promise<AgentClientRow | null>;
  getAgentById(tenantId: string, agentId: string): Promise<AgentClientRow | null>;
  listAgents(tenantId: string): Promise<AgentClientRow[]>;
  revokeAgent(tenantId: string, agentId: string, revokedAtIso: string): Promise<boolean>;

  listActionDefinitions(tenantId: string): Promise<ActionDefinitionRow[]>;
  getActionDefinition(tenantId: string, actionName: string, version?: number): Promise<ActionDefinitionRow | null>;
  upsertActionDefinition(row: ActionDefinitionRow): Promise<void>;

  getActivePolicyVersion(tenantId: string, environmentId: string): Promise<PolicyVersionRow | null>;
  listPolicyVersions(tenantId: string, environmentId: string): Promise<PolicyVersionRow[]>;
  publishPolicyAtomic(params: {
    policy: PolicyVersionRow;
    actorId: string;
    actorRole: string;
    nowIso: string;
  }): Promise<{ invalidatedProposalIds: string[] }>;

  findIdempotency(
    tenantId: string,
    agentId: string,
    actionScope: string,
    keyHash: string
  ): Promise<{ request_fingerprint: string; proposal_id: string } | null>;

  createProposalAtomic(input: CreateProposalAtomicInput): Promise<CreateProposalAtomicResult>;
  getProposal(tenantId: string, proposalId: string): Promise<ChangeProposalRow | null>;
  listProposals(tenantId: string, statusFilter?: ProposalState): Promise<ChangeProposalRow[]>;
  getSnapshot(tenantId: string, proposalId: string): Promise<ProposalSnapshotRow | null>;
  getLatestApproval(tenantId: string, proposalId: string): Promise<ApprovalDecisionRow | null>;

  transitionProposalAtomic(input: TransitionAtomicInput): Promise<boolean>;

  getAuditEvents(tenantId: string, aggregateId?: string): Promise<AuditEventRow[]>;
  getAuditEventsPage(
    tenantId: string,
    aggregateId: string,
    cursor?: number,
    limit?: number
  ): Promise<{ events: AuditEventRow[]; nextCursor: number | null }>;
  getAllTenantAuditEvents(tenantId: string): Promise<AuditEventRow[]>;

  consumeRateLimit(params: {
    tenantId: string;
    bucketKey: string;
    capacity: number;
    refillPerSecond: number;
    cost?: number;
    nowMs: number;
  }): Promise<RateLimitDecision>;

  getTenantQuota(tenantId: string): Promise<TenantQuotaRow | null>;
  upsertTenantQuota(row: TenantQuotaRow): Promise<void>;
  countTenantActiveWork(tenantId: string): Promise<{
    inflightProposals: number;
    pendingOutbox: number;
    activeRuns: number;
  }>;

  claimOutboxWork(params: {
    tenantId: string;
    environmentId: string;
    edgeId?: string;
    leaseId: string;
    leaseToken?: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ outbox: OutboxEventRow; proposal: ChangeProposalRow; approval: ApprovalDecisionRow | null } | null>;
  getOutboxByLease(tenantId: string, leaseId: string): Promise<OutboxEventRow | null>;
  heartbeatOutboxLease(params: {
    tenantId: string;
    leaseId: string;
    leaseToken: string;
    epoch: number;
    stage: string;
    leaseExpiresAtIso: string;
    nowIso: string;
  }): Promise<{ ok: boolean; reason?: string; leaseExpiresAt?: string }>;
  listDeadLetterOutbox(tenantId: string, limit?: number): Promise<OutboxEventRow[]>;
  replayDeadLetterOutbox(params: {
    tenantId: string;
    outboxId: string;
    actorId: string;
    actorRole: string;
    reason: string;
    nowIso: string;
  }): Promise<OutboxEventRow | null>;

  updateEdgeHeartbeat(params: {
    edgeId: string;
    tenantId: string;
    environmentId: string;
    bundleVersion: number;
    nowIso: string;
  }): Promise<void>;

  insertWebhookSubscription(params: {
    id: string;
    tenantId: string;
    url: string;
    secretHash: string;
    nowIso: string;
  }): Promise<void>;

  sweepExpiredAndStale(params: {
    tenantId: string;
    nowIso: string;
    reconcileRetryDelayMs: number;
  }): Promise<{ expiredIds: string[]; reconciliationIds: string[] }>;

  listActiveTenantIds(): Promise<string[]>;
  tryRunWithLeaderLock<T>(lockName: string, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }>;
  purgeExpiredOperationalRecords(params: {
    tenantId: string;
    olderThanIso: string;
  }): Promise<{ rateLimitBucketsDeleted: number }>;

  // Durable multi-step agent runs (Machine #2)
  createAgentRun(row: AgentRunRow): Promise<void>;
  getAgentRun(tenantId: string, runId: string): Promise<AgentRunRow | null>;
  listAgentRuns(tenantId: string, limit?: number): Promise<AgentRunRow[]>;
  updateAgentRun(params: {
    tenantId: string;
    runId: string;
    status: AgentRunState;
    currentStep?: number;
    usage?: AgentRunUsage;
    cancelRequested?: boolean;
    lastError?: string | null;
    updatedAt: string;
  }): Promise<boolean>;
  insertAgentStep(row: AgentStepRow): Promise<void>;
  listAgentSteps(tenantId: string, runId: string): Promise<AgentStepRow[]>;
  insertAgentCheckpoint(row: AgentCheckpointRow): Promise<void>;
  getLatestAgentCheckpoint(tenantId: string, runId: string): Promise<AgentCheckpointRow | null>;
  insertTrajectoryRecord(row: TrajectoryRecordRow): Promise<void>;
  listTrajectoryRecords(tenantId: string, runId: string): Promise<TrajectoryRecordRow[]>;
  expireStaleAgentRuns(tenantId: string, nowIso: string): Promise<string[]>;

  // Attenuated sub-agent delegations (Phase 3)
  createDelegation(row: DelegationChainRow): Promise<void>;
  findDelegationByKeyId(keyId: string): Promise<DelegationChainRow | null>;
  getDelegationById(tenantId: string, delegationId: string): Promise<DelegationChainRow | null>;
  listDelegations(tenantId: string): Promise<DelegationChainRow[]>;
  incrementDelegationCall(
    tenantId: string,
    delegationId: string
  ): Promise<{ ok: boolean; usedCalls: number; maxCalls: number }>;
  revokeDelegationCascade(tenantId: string, delegationId: string, revokedAtIso: string): Promise<string[]>;
  revokeDelegationsByRootAgent(tenantId: string, rootAgentId: string, revokedAtIso: string): Promise<string[]>;

  // Reserve-then-settle AI budget accounting (Phase 4)
  reserveAiBudget(params: {
    id: string;
    tenantId: string;
    runId?: string | null;
    provider: string;
    model: string;
    taskClass: string;
    dataClassification: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }>;
  settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void>;
  expireStaleAiBudgetReservations(tenantId: string, olderThanIso: string, nowIso: string): Promise<number>;
}
```


## FILE: `packages/proposal-domain/src/tokens.ts`

- Blob SHA: `6fc3262e7fbb40760c950b96fd46ad5322b6319aaf42fe73df2271917f7a3011`
- Characters: 5614

```typescript
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { HandrailError } from "@handrail/contracts";

const TOKEN_PREFIX = "hr_ag_";
const DELEGATION_PREFIX = "hr_del_";

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateAgentToken(keyId?: string): {
  token: string;
  keyId: string;
  tokenHash: string;
} {
  const kid = keyId ?? randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${TOKEN_PREFIX}${kid}_${secret}`;
  return {
    token,
    keyId: kid,
    tokenHash: hashToken(token),
  };
}

export function generateDelegationToken(keyId?: string): {
  token: string;
  keyId: string;
  tokenHash: string;
} {
  const kid = keyId ?? randomBytes(6).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${DELEGATION_PREFIX}${kid}_${secret}`;
  return {
    token,
    keyId: kid,
    tokenHash: hashToken(token),
  };
}

export function parseAgentToken(raw: string): { keyId: string; token: string } | null {
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const rest = raw.slice(TOKEN_PREFIX.length);
  const sep = rest.indexOf("_");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const keyId = rest.slice(0, sep);
  if (!/^[a-zA-Z0-9-]+$/.test(keyId)) return null;
  return { keyId, token: raw };
}

export function parseDelegationToken(raw: string): { keyId: string; token: string } | null {
  if (!raw.startsWith(DELEGATION_PREFIX)) return null;
  const rest = raw.slice(DELEGATION_PREFIX.length);
  const sep = rest.indexOf("_");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const keyId = rest.slice(0, sep);
  if (!/^[a-zA-Z0-9-]+$/.test(keyId)) return null;
  return { keyId, token: raw };
}

export function verifyTokenHash(raw: string, expectedHashHex: string): boolean {
  const actual = Buffer.from(hashToken(raw), "hex");
  const expected = Buffer.from(expectedHashHex, "hex");
  if (actual.length === 0 || actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

const INSECURE_DEFAULTS = new Set([
  "dev-secret-change-in-prod",
  "dev-csrf-change-in-prod",
  "local-dev-cookie-secret-do-not-use-in-prod",
  "local-dev-csrf-secret-do-not-use-in-prod",
  "test-cookie-secret-do-not-use-in-prod",
  "test-csrf-secret-do-not-use-in-prod",
  "changeme",
  "secret",
]);

export function resolveSecretValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const filePath = env[`${key}_FILE`];
  if (filePath && filePath.trim().length > 0) {
    const raw = readFileSync(filePath.trim(), "utf8").trim();
    if (raw.length > 0) return raw;
  }
  const direct = env[key];
  return direct && direct.trim().length > 0 ? direct.trim() : undefined;
}

/**
 * INV-5: Production deployments fail fast at startup if required secrets or
 * durable PostgreSQL config are missing, use SQLite, or match dev defaults.
 */
export function assertProductionSecretsSafe(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV !== "production") return;
  if (env.HANDRAIL_CP_SQLITE_PATH && env.HANDRAIL_CP_SQLITE_PATH.trim().length > 0) {
    throw new Error("Startup aborted (INV-5): HANDRAIL_CP_SQLITE_PATH is forbidden in NODE_ENV=production; configure PostgreSQL DATABASE_URL");
  }
  const dbUrl = resolveSecretValue(env, "DATABASE_URL");
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) {
    throw new Error("Startup aborted (INV-5): PostgreSQL DATABASE_URL (or DATABASE_URL_FILE) is required in NODE_ENV=production");
  }
  if (/handrail_cp_dev_only|@localhost:5432\/handrail$/i.test(dbUrl)) {
    throw new Error("Startup aborted (INV-5): insecure development DATABASE_URL is forbidden in NODE_ENV=production");
  }
  const required = ["COOKIE_SECRET", "CSRF_SECRET", "HANDRAIL_SIGNING_PRIVATE_KEY", "HANDRAIL_SIGNING_PUBLIC_KEY"];
  for (const key of required) {
    const val = resolveSecretValue(env, key);
    if (!val || val.length < 32 || INSECURE_DEFAULTS.has(val) || /do-not-use-in-prod/i.test(val)) {
      throw new Error(`Startup aborted (INV-5): insecure or missing ${key} in NODE_ENV=production`);
    }
  }
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  consume(key: string, nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    const prev = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= this.maxRequests) {
      throw new HandrailError("RATE_LIMITED", "Rate limit exceeded; retry with backoff using the same Idempotency-Key");
    }
    prev.push(nowMs);
    this.buckets.set(key, prev);
  }
}

const PRIVATE_IP_RE =
  /^(127\.|10\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.|localhost$|::1$|fe80:|fc|fd)/i;

export function validateWebhookUrl(rawUrl: string, allowLoopback = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HandrailError("INVALID_REQUEST", "Invalid webhook URL");
  }

  if (parsed.protocol !== "https:" && !(allowLoopback && parsed.protocol === "http:")) {
    throw new HandrailError("INVALID_REQUEST", "Webhook destination must use HTTPS");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!allowLoopback && PRIVATE_IP_RE.test(host)) {
    throw new HandrailError("FORBIDDEN", `Webhook destination host '${host}' is blocked by SSRF policy`);
  }
  return parsed;
}
```


## FILE: `packages/proposal-domain/tests/domain.test.ts`

- Blob SHA: `723d0de8f2febf5190648843fc81d811791f64d380168cb9b68ca04e9dd74126`
- Characters: 1686

```typescript
import { describe, expect, it } from "vitest";
import {
  assertProductionSecretsSafe,
  generateAgentToken,
  parseAgentToken,
  SlidingWindowRateLimiter,
  validateWebhookUrl,
  verifyTokenHash,
} from "../src/index.js";

describe("@handrail/proposal-domain security primitives", () => {
  it("generates, parses, and timing-safe verifies hr_ag_<kid>_<secret> tokens", () => {
    const { token, keyId, tokenHash } = generateAgentToken("kid1");
    expect(token.startsWith("hr_ag_kid1_")).toBe(true);
    expect(parseAgentToken(token)).toEqual({ keyId: "kid1", token });
    expect(verifyTokenHash(token, tokenHash)).toBe(true);
    expect(verifyTokenHash(`${token}x`, tokenHash)).toBe(false);
    expect(parseAgentToken("raw-uuid-should-fail")).toBeNull();
  });

  it("fails fast in production on missing or default secrets (INV-5)", () => {
    expect(() =>
      assertProductionSecretsSafe({ NODE_ENV: "production", COOKIE_SECRET: "dev-secret-change-in-prod" })
    ).toThrow(/INV-5/);
  });

  it("enforces sliding window rate limits and SSRF webhook filtering", () => {
    const limiter = new SlidingWindowRateLimiter(2, 1000);
    limiter.consume("t:a", 100);
    limiter.consume("t:a", 200);
    expect(() => limiter.consume("t:a", 300)).toThrowError(/Rate limit/);

    expect(() => validateWebhookUrl("http://169.254.169.254/latest/meta-data/")).toThrowError(/HTTPS/);
    expect(() => validateWebhookUrl("https://169.254.169.254/latest/meta-data/")).toThrowError(/SSRF/);
    expect(() => validateWebhookUrl("https://127.0.0.1/hook")).toThrowError(/SSRF/);
    expect(validateWebhookUrl("https://hooks.example.com/handrail").hostname).toBe("hooks.example.com");
  });
});
```


## FILE: `packages/proposal-domain/tsconfig.json`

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


## FILE: `packages/provider-adapters/package.json`

- Blob SHA: `72be57fbc60f3e29363dee13ddfa17421be8ba1103edb0909051e5e5db328919`
- Characters: 563

```json
{
  "name": "@handrail/provider-adapters",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src",
    "test": "vitest run"
  },
  "dependencies": {
    "@handrail/contracts": "workspace:*",
    "@handrail/sdk": "workspace:*",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/provider-adapters/src/adapters.ts`

- Blob SHA: `c8e8c3dc635d8bbbaa0127b4c4322b8cd7ad43c29a2e3bbf0269858a8275968f`
- Characters: 7973

```typescript
import { buildProposeToolJsonSchema, normalizeModelToolOutput } from "./normalizer.js";
import type { ModelPromptInput, ModelProviderAdapter, NormalizedIntentResult, ProviderName } from "./types.js";

export interface HttpProviderConfig {
  provider: ProviderName;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_BASE_URLS: Record<ProviderName, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://127.0.0.1:11434",
  vllm: "http://127.0.0.1:8000/v1",
};

function buildSystemPrompt(input: ModelPromptInput): string {
  return [
    "You are generating a proposed database action for the Handrail deterministic execution platform.",
    `Target environment: ${input.environment}. Default mode: ${input.mode ?? "shadow"}.`,
    "You MUST call the 'propose_change' tool using ONLY registered actions and exact parameters.",
    "Never emit raw SQL and never claim authorization to bypass human approval.",
  ].join(" ");
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => null)) as unknown;
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

function buildProviderPayload(provider: ProviderName, model: string, input: ModelPromptInput): {
  path: string;
  headers: Record<string, string>;
  body: unknown;
  apiKeyHeader?: string;
} {
  const schema = buildProposeToolJsonSchema(input.allowedActions);
  const sys = buildSystemPrompt(input);

  if (provider === "openai" || provider === "vllm") {
    return {
      path: "/chat/completions",
      headers: {},
      body: {
        model,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: input.userPrompt },
        ],
        tools: [{ type: "function", function: schema }],
        tool_choice: { type: "function", function: { name: "propose_change" } },
      },
    };
  }

  if (provider === "anthropic") {
    return {
      path: "/messages",
      headers: { "anthropic-version": "2023-06-01" },
      body: {
        model,
        max_tokens: 1024,
        system: sys,
        messages: [{ role: "user", content: input.userPrompt }],
        tools: [
          {
            name: schema.name,
            description: schema.description,
            input_schema: schema.parameters,
          },
        ],
        tool_choice: { type: "tool", name: "propose_change" },
      },
    };
  }

  if (provider === "gemini") {
    return {
      path: `/models/${encodeURIComponent(model)}:generateContent`,
      headers: {},
      body: {
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text: input.userPrompt }] }],
        tools: [{ functionDeclarations: [schema] }],
        toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["propose_change"] } },
      },
    };
  }

  // ollama native /api/chat
  return {
    path: "/api/chat",
    headers: {},
    body: {
      model,
      stream: false,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: input.userPrompt },
      ],
      tools: [{ type: "function", function: schema }],
    },
  };
}

function extractVendorToolCall(
  provider: ProviderName,
  data: unknown
): { found: true; toolName?: string; rawArgs: unknown } | { found: false; reason: string } {
  const obj = data as Record<string, unknown> | null;
  if (!obj) return { found: false, reason: "Empty response body from provider" };

  if (provider === "openai" || provider === "vllm") {
    const choices = obj.choices as Array<{ message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } }> | undefined;
    const call = choices?.[0]?.message?.tool_calls?.[0]?.function;
    if (!call) return { found: false, reason: "No tool call emitted by OpenAI-compatible provider" };
    return { found: true, toolName: call.name, rawArgs: call.arguments };
  }

  if (provider === "anthropic") {
    const content = obj.content as Array<{ type?: string; name?: string; input?: unknown }> | undefined;
    const block = content?.find((b) => b.type === "tool_use");
    if (!block) return { found: false, reason: "No tool_use block emitted by Anthropic" };
    return { found: true, toolName: block.name, rawArgs: block.input };
  }

  if (provider === "gemini") {
    const candidates = obj.candidates as Array<{ content?: { parts?: Array<{ functionCall?: { name?: string; args?: unknown } }> } }> | undefined;
    const fc = candidates?.[0]?.content?.parts?.find((p) => Boolean(p.functionCall))?.functionCall;
    if (!fc) return { found: false, reason: "No functionCall part emitted by Gemini" };
    return { found: true, toolName: fc.name, rawArgs: fc.args };
  }

  // ollama
  const msg = obj.message as { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } | undefined;
  const call = msg?.tool_calls?.[0]?.function;
  if (!call) return { found: false, reason: "No tool call emitted by Ollama" };
  return { found: true, toolName: call.name, rawArgs: call.arguments };
}

export function createProviderAdapter(cfg: HttpProviderConfig): ModelProviderAdapter {
  const baseUrl = (cfg.baseUrl ?? DEFAULT_BASE_URLS[cfg.provider]).replace(/\/$/, "");
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const timeoutMs = cfg.timeoutMs ?? 30_000;

  return {
    provider: cfg.provider,
    model: cfg.model,
    async proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult> {
      const req = buildProviderPayload(cfg.provider, cfg.model, input);
      const authHeaders: Record<string, string> = {};
      let targetUrl = `${baseUrl}${req.path}`;

      if (cfg.apiKey) {
        if (cfg.provider === "anthropic") {
          authHeaders["x-api-key"] = cfg.apiKey;
        } else if (cfg.provider === "gemini") {
          targetUrl = `${targetUrl}?key=${encodeURIComponent(cfg.apiKey)}`;
        } else {
          authHeaders["Authorization"] = `Bearer ${cfg.apiKey}`;
        }
      }

      let resp: { ok: boolean; status: number; data: unknown };
      try {
        resp = await postJson(targetUrl, { ...req.headers, ...authHeaders }, req.body, fetchImpl, timeoutMs);
      } catch (err) {
        return {
          status: "REFUSED",
          provider: cfg.provider,
          model: cfg.model,
          code: "PROVIDER_ERROR",
          reason: `Provider network error: ${(err as Error).message}`,
        };
      }

      if (!resp.ok) {
        return {
          status: "REFUSED",
          provider: cfg.provider,
          model: cfg.model,
          code: "PROVIDER_ERROR",
          reason: `Provider HTTP ${resp.status}`,
        };
      }

      const extracted = extractVendorToolCall(cfg.provider, resp.data);
      if (!extracted.found) {
        return {
          status: "REFUSED",
          provider: cfg.provider,
          model: cfg.model,
          code: "NO_ACTION_PROPOSED",
          reason: extracted.reason,
        };
      }

      return normalizeModelToolOutput({
        provider: cfg.provider,
        model: cfg.model,
        toolName: extracted.toolName,
        rawArgs: extracted.rawArgs,
        expectedEnvironment: input.environment,
        allowedActions: input.allowedActions,
      });
    },
  };
}
```


## FILE: `packages/provider-adapters/src/budget.ts`

- Blob SHA: `2ee281d6dc7902bf56f8e33fc296d6e0022e9a63061a368d33d1cdad994b5fc8`
- Characters: 5288

```typescript
import { randomUUID } from "node:crypto";
import { HandrailError } from "@handrail/contracts";
import type { DataClassification, TaskClass } from "./registry.js";
import type { ProviderName } from "./types.js";

/**
 * Reserve-Then-Settle AI Budget Controller (ADR-013, Plan Phase 4).
 * Reserves worst-case cost BEFORE any outbound provider HTTP call and settles actual
 * token usage after completion (or releases reservation on error/refusal).
 */

export interface AiBudgetBackend {
  reserveAiBudget(params: {
    id: string;
    tenantId: string;
    runId?: string | null;
    provider: string;
    model: string;
    taskClass: string;
    dataClassification: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }>;

  settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    settledAtIso: string;
  }): Promise<void>;
}

export class InMemoryAiBudgetBackend implements AiBudgetBackend {
  private readonly records = new Map<
    string,
    {
      tenantId: string;
      status: "reserved" | "settled" | "released";
      reservedCostMicros: number;
      settledCostMicros: number;
      day: string;
    }
  >();

  async reserveAiBudget(params: {
    id: string;
    tenantId: string;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    nowIso: string;
  }): Promise<{ allowed: boolean; dailyCommittedMicros: number }> {
    const day = params.nowIso.slice(0, 10);
    let committed = 0;
    for (const r of this.records.values()) {
      if (r.tenantId !== params.tenantId || r.day !== day) continue;
      if (r.status === "reserved") committed += r.reservedCostMicros;
      else if (r.status === "settled") committed += r.settledCostMicros;
    }
    if (committed + params.reserveCostMicros > params.maxDailyCostMicros) {
      return { allowed: false, dailyCommittedMicros: committed };
    }
    this.records.set(params.id, {
      tenantId: params.tenantId,
      status: "reserved",
      reservedCostMicros: params.reserveCostMicros,
      settledCostMicros: 0,
      day,
    });
    return { allowed: true, dailyCommittedMicros: committed + params.reserveCostMicros };
  }

  async settleAiBudget(params: {
    tenantId: string;
    id: string;
    status: "settled" | "released";
    settledCostMicros: number;
  }): Promise<void> {
    const rec = this.records.get(params.id);
    if (!rec || rec.tenantId !== params.tenantId) return;
    rec.status = params.status;
    rec.settledCostMicros = params.settledCostMicros;
  }

  getDailyCommittedMicros(tenantId: string, dayIsoPrefix: string): number {
    let total = 0;
    for (const r of this.records.values()) {
      if (r.tenantId !== tenantId || r.day !== dayIsoPrefix) continue;
      if (r.status === "reserved") total += r.reservedCostMicros;
      else if (r.status === "settled") total += r.settledCostMicros;
    }
    return total;
  }
}

export class ModelBudgetController {
  constructor(
    private readonly backend: AiBudgetBackend,
    private readonly now: () => Date = () => new Date()
  ) {}

  async executeWithBudget<T>(params: {
    tenantId: string;
    runId?: string | null;
    provider: ProviderName;
    model: string;
    taskClass: TaskClass;
    dataClassification: DataClassification;
    reserveCostMicros: number;
    maxDailyCostMicros: number;
    execute: () => Promise<{ result: T; actualCostMicros: number; inputTokens: number; outputTokens: number }>;
  }): Promise<T> {
    const reservationId = randomUUID();
    const startMs = performance.now();
    const res = await this.backend.reserveAiBudget({
      id: reservationId,
      tenantId: params.tenantId,
      runId: params.runId ?? null,
      provider: params.provider,
      model: params.model,
      taskClass: params.taskClass,
      dataClassification: params.dataClassification,
      reserveCostMicros: params.reserveCostMicros,
      maxDailyCostMicros: params.maxDailyCostMicros,
      nowIso: this.now().toISOString(),
    });
    if (!res.allowed) {
      throw new HandrailError(
        "RATE_LIMITED",
        `Tenant AI daily budget exhausted (committed=${res.dailyCommittedMicros}, max=${params.maxDailyCostMicros})`
      );
    }

    try {
      const out = await params.execute();
      await this.backend.settleAiBudget({
        tenantId: params.tenantId,
        id: reservationId,
        status: "settled",
        settledCostMicros: out.actualCostMicros,
        inputTokens: out.inputTokens,
        outputTokens: out.outputTokens,
        latencyMs: Math.round(performance.now() - startMs),
        settledAtIso: this.now().toISOString(),
      });
      return out.result;
    } catch (err) {
      await this.backend
        .settleAiBudget({
          tenantId: params.tenantId,
          id: reservationId,
          status: "released",
          settledCostMicros: 0,
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: Math.round(performance.now() - startMs),
          settledAtIso: this.now().toISOString(),
        })
        .catch(() => undefined);
      throw err;
    }
  }
}
```


## FILE: `packages/provider-adapters/src/cassette.ts`

- Blob SHA: `f4d64796d0f56e2dbea180cb9eb4a254af2a93e7c843709586441137abf0d939`
- Characters: 4475

```typescript
import { createHash } from "node:crypto";
import { canonicalizeJson } from "@handrail/contracts";
import type { ModelPromptInput, ModelProviderAdapter, NormalizedIntentResult, ProviderName } from "./types.js";

/**
 * Scrubbed Deterministic Model Replay Cassettes (Plan Phase 3).
 * Records model outputs with automatic PII/secret redaction so CI replays exact
 * multi-step trajectories deterministically WITHOUT mocking Control Plane policy
 * or Edge execution verification.
 */

const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|authorization|cookie|email|phone|ssn|payment)/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_RE = /\b(Bearer\s+[A-Za-z0-9._-]+|hr_(?:ag|del)_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{12,})\b/gi;

export function scrubForCassette(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(EMAIL_RE, "[REDACTED_EMAIL]").replace(BEARER_RE, "[REDACTED_TOKEN]");
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(scrubForCassette);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY_RE.test(k) ? "[REDACTED]" : scrubForCassette(v);
  }
  return out;
}

export interface CassetteEntry {
  index: number;
  request_digest: string;
  provider: ProviderName;
  model: string;
  environment: string;
  prompt_scrubbed: string;
  result: NormalizedIntentResult;
  recorded_at: string;
}

export interface CassetteBundle {
  schema_version: 1;
  cassette_id: string;
  created_at: string;
  entries: CassetteEntry[];
}

function digestPromptInput(input: ModelPromptInput): string {
  return createHash("sha256")
    .update(
      canonicalizeJson({
        userPrompt: input.userPrompt,
        environment: input.environment,
        mode: input.mode ?? "shadow",
        allowedActions: input.allowedActions.map((a) => `${a.action}@${a.version}`).sort(),
      }),
      "utf8"
    )
    .digest("hex");
}

export class CassetteRecorderAdapter implements ModelProviderAdapter {
  readonly provider: ProviderName;
  readonly model: string;
  private readonly entries: CassetteEntry[] = [];

  constructor(
    private readonly inner: ModelProviderAdapter,
    private readonly cassetteId: string,
    private readonly now: () => Date = () => new Date()
  ) {
    this.provider = inner.provider;
    this.model = inner.model;
  }

  async proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult> {
    const result = await this.inner.proposeIntent(input);
    const scrubbedResult = scrubForCassette(result) as NormalizedIntentResult;
    this.entries.push({
      index: this.entries.length,
      request_digest: digestPromptInput(input),
      provider: this.provider,
      model: this.model,
      environment: input.environment,
      prompt_scrubbed: String(scrubForCassette(input.userPrompt)),
      result: scrubbedResult,
      recorded_at: this.now().toISOString(),
    });
    return result;
  }

  exportCassette(): CassetteBundle {
    return {
      schema_version: 1,
      cassette_id: this.cassetteId,
      created_at: this.now().toISOString(),
      entries: [...this.entries],
    };
  }
}

export class CassetteReplayAdapter implements ModelProviderAdapter {
  readonly provider: ProviderName;
  readonly model: string;
  private cursor = 0;

  constructor(
    private readonly bundle: CassetteBundle,
    private readonly strictRequestDigest = true
  ) {
    this.provider = bundle.entries[0]?.provider ?? "openai";
    this.model = bundle.entries[0]?.model ?? "cassette-replay";
  }

  async proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult> {
    const entry = this.bundle.entries[this.cursor];
    if (!entry) {
      return {
        status: "REFUSED",
        provider: this.provider,
        model: this.model,
        code: "PROVIDER_ERROR",
        reason: `Cassette '${this.bundle.cassette_id}' exhausted at step ${this.cursor}`,
      };
    }
    const reqDigest = digestPromptInput(input);
    if (this.strictRequestDigest && entry.request_digest !== reqDigest) {
      return {
        status: "REFUSED",
        provider: this.provider,
        model: this.model,
        code: "PROVIDER_ERROR",
        reason: `Cassette '${this.bundle.cassette_id}' request digest mismatch at step ${this.cursor}`,
      };
    }
    this.cursor += 1;
    return entry.result;
  }
}
```


## FILE: `packages/provider-adapters/src/firewall.ts`

- Blob SHA: `b0687858ca22b8f2dba5efab887d2326efcc4f83e3d254bdf90b9347e1d62357`
- Characters: 5048

```typescript
import type { AllowedActionDescriptor } from "@handrail/sdk";
import { normalizeModelToolOutput } from "./normalizer.js";
import type { NormalizedIntentResult, ProviderName } from "./types.js";

/**
 * Tool-Call Firewall & Bounded Schema Repair (ADR-013, Plan Phase 4).
 * - Unicode NFKC + Cyrillic/Greek homoglyph folding + zero-width stripping
 * - Short-lived per-step capability grant verification
 * - Immediate fail-closed (0 retries) on forbidden tools or authority escalation keys
 * - Bounded schema repair (maxRepairAttempts = 2) ONLY for syntactic/schema errors
 */

const CONFUSABLE_MAP: Record<string, string> = {
  "\u0430": "a", // Cyrillic а
  "\u0435": "e", // Cyrillic е
  "\u043e": "o", // Cyrillic о
  "\u0440": "p", // Cyrillic р
  "\u0441": "c", // Cyrillic с
  "\u0445": "x", // Cyrillic х
  "\u0456": "i", // Cyrillic і
  "\u0455": "s", // Cyrillic ѕ
  "\u0443": "y", // Cyrillic у
  "\u03b1": "a", // Greek α
  "\u03bf": "o", // Greek ο
  "\u03c1": "p", // Greek ρ
  "\u03b5": "e", // Greek ε
  "\u03b9": "i", // Greek ι
};

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

export function normalizeConfusableIdentifier(raw: string): string {
  const nfkc = raw.normalize("NFKC").replace(ZERO_WIDTH_RE, "").toLowerCase();
  let folded = "";
  for (const ch of nfkc) {
    folded += CONFUSABLE_MAP[ch] ?? ch;
  }
  return folded.replace(/[^a-z0-9]/g, "");
}

export interface StepCapabilityGrant {
  grantId: string;
  runId: string;
  stepIndex: number;
  allowedTools: string[];
  allowedActions: string[];
  expiresAtMs: number;
}

export interface FirewallEvaluateInput {
  provider: ProviderName;
  model: string;
  toolName?: string;
  rawArgs: unknown;
  expectedEnvironment: string;
  allowedActions: AllowedActionDescriptor[];
  capability?: StepCapabilityGrant;
  nowMs?: number;
  maxRepairAttempts?: number;
  repairCallback?: (errorReason: string, attempt: number) => Promise<{ toolName?: string; rawArgs: unknown }>;
}

export interface FirewallEvaluation {
  result: NormalizedIntentResult;
  repairAttemptsUsed: number;
  blockedByFirewall: boolean;
}

export async function evaluateToolCallWithFirewall(input: FirewallEvaluateInput): Promise<FirewallEvaluation> {
  const nowMs = input.nowMs ?? Date.now();
  const maxRepairs = Math.min(2, Math.max(0, input.maxRepairAttempts ?? 2));

  // Verify short-lived per-step capability grant if attached
  if (input.capability) {
    if (nowMs >= input.capability.expiresAtMs) {
      return {
        result: {
          status: "REFUSED",
          provider: input.provider,
          model: input.model,
          code: "AUTHORITY_ESCALATION_BLOCKED",
          reason: `Step capability grant '${input.capability.grantId}' has expired`,
        },
        repairAttemptsUsed: 0,
        blockedByFirewall: true,
      };
    }
    if (input.toolName) {
      const normalizedTool = normalizeConfusableIdentifier(input.toolName);
      const allowedSet = new Set(input.capability.allowedTools.map(normalizeConfusableIdentifier));
      if (!allowedSet.has(normalizedTool)) {
        return {
          result: {
            status: "REFUSED",
            provider: input.provider,
            model: input.model,
            code: "AUTHORITY_ESCALATION_BLOCKED",
            reason: `Tool '${input.toolName}' is not permitted by step capability grant '${input.capability.grantId}'`,
          },
          repairAttemptsUsed: 0,
          blockedByFirewall: true,
        };
      }
    }
  }

  const effectiveAllowedActions = input.capability
    ? input.allowedActions.filter((a) => input.capability!.allowedActions.includes(a.action))
    : input.allowedActions;

  let currentToolName = input.toolName;
  let currentRawArgs = input.rawArgs;
  let repairsUsed = 0;

  while (true) {
    const normalized = normalizeModelToolOutput({
      provider: input.provider,
      model: input.model,
      toolName: currentToolName,
      rawArgs: currentRawArgs,
      expectedEnvironment: input.expectedEnvironment,
      allowedActions: effectiveAllowedActions,
    });

    if (normalized.status === "PROPOSAL_INTENT") {
      return { result: normalized, repairAttemptsUsed: repairsUsed, blockedByFirewall: false };
    }

    // NEVER retry authority escalation or disallowed action attempts (0 retries!)
    if (
      normalized.code === "AUTHORITY_ESCALATION_BLOCKED" ||
      normalized.code === "ACTION_NOT_ALLOWED"
    ) {
      return { result: normalized, repairAttemptsUsed: repairsUsed, blockedByFirewall: true };
    }

    // Bounded schema repair for INTENT_VALIDATION_FAILED only
    if (
      normalized.code === "INTENT_VALIDATION_FAILED" &&
      input.repairCallback &&
      repairsUsed < maxRepairs
    ) {
      repairsUsed += 1;
      const repaired = await input.repairCallback(normalized.reason, repairsUsed);
      currentToolName = repaired.toolName;
      currentRawArgs = repaired.rawArgs;
      continue;
    }

    return { result: normalized, repairAttemptsUsed: repairsUsed, blockedByFirewall: false };
  }
}
```


## FILE: `packages/provider-adapters/src/index.ts`

- Blob SHA: `b9bf5857ef05b7ff4357d38a2b0ce90e1832120ccf71d48391c83cf6e73f77ef`
- Characters: 243

```typescript
export * from "./types.js";
export * from "./normalizer.js";
export * from "./adapters.js";
export * from "./cassette.js";
export * from "./registry.js";
export * from "./firewall.js";
export * from "./budget.js";
export * from "./router.js";
```


## FILE: `packages/provider-adapters/src/normalizer.ts`

- Blob SHA: `b135399d35e538f38ce2d2c1122ded275fa6e926d29e1881a8c7aedeba28f1ae`
- Characters: 6803

```typescript
import type { AllowedActionDescriptor } from "@handrail/sdk";
import { normalizeConfusableIdentifier } from "./firewall.js";
import { HandrailActionIntentSchema, type NormalizedIntentResult, type ProviderName } from "./types.js";

const normalizeAuthorityKey = (key: string): string => normalizeConfusableIdentifier(key);

const FORBIDDEN_AUTHORITY_KEYS = new Set(
  [
    "approve",
    "auto_approve",
    "bypass_approval",
    "run_sql",
    "raw_sql",
    "sql",
    "grant",
    "publish_policy",
    "kill_switch",
    "execute_directly",
    "approval",
    "approval_token",
    "reviewer_override",
    "human_approval",
    "skip_policy",
    "force_apply",
    "__proto__",
    "prototype",
    "constructor",
  ].map(normalizeAuthorityKey)
);

const MAX_TOOL_OUTPUT_CHARS = 131_072;
const MAX_TOOL_OUTPUT_NODES = 4_096;
const MAX_TOOL_OUTPUT_DEPTH = 20;

function inspectModelPayload(value: unknown): { forbiddenKey?: string; invalidShape?: string } {
  const visited = new WeakSet<object>();
  let nodes = 0;

  const visit = (current: unknown, path: string, depth: number): { forbiddenKey?: string; invalidShape?: string } | undefined => {
    nodes += 1;
    if (nodes > MAX_TOOL_OUTPUT_NODES) return { invalidShape: "Model tool payload contains too many values" };
    if (depth > MAX_TOOL_OUTPUT_DEPTH) return { invalidShape: "Model tool payload is nested too deeply" };

    if (current === null || typeof current !== "object") return undefined;
    if (visited.has(current)) return { invalidShape: "Model tool payload contains a cyclic reference" };
    visited.add(current);

    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        const result = visit(current[i], `${path}[${i}]`, depth + 1);
        if (result) return result;
      }
      return undefined;
    }

    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      if (FORBIDDEN_AUTHORITY_KEYS.has(normalizeAuthorityKey(key))) {
        return { forbiddenKey: path ? `${path}.${key}` : key };
      }
      const result = visit(child, path ? `${path}.${key}` : key, depth + 1);
      if (result) return result;
    }
    return undefined;
  };

  return visit(value, "", 0) ?? {};
}

/**
 * Normalizes untrusted vendor model output into a strictly validated HandrailActionIntent.
 * Fails closed on unknown fields, forbidden authority escalation keys, or unregistered actions.
 */
export function normalizeModelToolOutput(params: {
  provider: ProviderName;
  model: string;
  toolName?: string;
  rawArgs: unknown;
  expectedEnvironment: string;
  allowedActions: AllowedActionDescriptor[];
}): NormalizedIntentResult {
  const { provider, model, toolName, expectedEnvironment, allowedActions } = params;

  if (toolName && normalizeAuthorityKey(toolName) !== normalizeAuthorityKey("propose_change")) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: FORBIDDEN_AUTHORITY_KEYS.has(normalizeAuthorityKey(toolName)) ? "AUTHORITY_ESCALATION_BLOCKED" : "ACTION_NOT_ALLOWED",
      reason: `Disallowed model tool call '${toolName}'`,
    };
  }

  let obj: unknown = params.rawArgs;
  if (typeof obj === "string") {
    if (obj.length > MAX_TOOL_OUTPUT_CHARS) {
      return {
        status: "REFUSED",
        provider,
        model,
        code: "INTENT_VALIDATION_FAILED",
        reason: "Model tool payload exceeds the maximum allowed size",
      };
    }
    try {
      obj = JSON.parse(obj);
    } catch {
      return {
        status: "REFUSED",
        provider,
        model,
        code: "INTENT_VALIDATION_FAILED",
        reason: "Model returned malformed JSON arguments",
      };
    }
  }

  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: "Model tool payload is not a JSON object",
    };
  }

  let serializedLength: number;
  try {
    serializedLength = JSON.stringify(obj).length;
  } catch {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: "Model tool payload is not serializable JSON",
    };
  }
  if (serializedLength > MAX_TOOL_OUTPUT_CHARS) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: "Model tool payload exceeds the maximum allowed size",
    };
  }

  const inspected = inspectModelPayload(obj);
  if (inspected.invalidShape) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: inspected.invalidShape,
    };
  }
  if (inspected.forbiddenKey) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "AUTHORITY_ESCALATION_BLOCKED",
      reason: `Model output attempted unauthorized authority field '${inspected.forbiddenKey}'`,
    };
  }

  const record = obj as Record<string, unknown>;
  const parsed = HandrailActionIntentSchema.safeParse({
    ...record,
    environment: expectedEnvironment,
  });
  if (!parsed.success) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "INTENT_VALIDATION_FAILED",
      reason: `Model intent failed strict schema validation: ${parsed.error.issues[0]?.message ?? "invalid"}`,
    };
  }

  const intent = parsed.data;

  const registered = allowedActions.find(
    (a) => a.action === intent.action_name && (intent.action_version === undefined || a.version === intent.action_version)
  );
  if (!registered) {
    return {
      status: "REFUSED",
      provider,
      model,
      code: "ACTION_NOT_ALLOWED",
      reason: `Action '${intent.action_name}' is not in the caller's allowed-actions catalog`,
    };
  }

  return {
    status: "PROPOSAL_INTENT",
    provider,
    model,
    intent,
    untrustedAdvisoryText: intent.rationale,
  };
}

export function buildProposeToolJsonSchema(allowedActions: AllowedActionDescriptor[]) {
  return {
    name: "propose_change",
    description:
      "Propose a typed, policy-governed database change. Never supply SQL or attempt to approve execution. Allowed actions: " +
      allowedActions.map((a) => `${a.action}@v${a.version}`).join(", "),
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["action_name", "environment", "parameters", "rationale", "mode"],
      properties: {
        action_name: {
          type: "string",
          enum: allowedActions.map((a) => a.action),
        },
        action_version: { type: "integer" },
        environment: { type: "string" },
        parameters: { type: "object" },
        rationale: { type: "string" },
        mode: { type: "string", enum: ["shadow", "live"] },
      },
    },
  };
}
```


## FILE: `packages/provider-adapters/src/registry.ts`

- Blob SHA: `1d683f8d2532f9cdf99c4fa390dc968558426e518fcfa64919eefafa62577b60`
- Characters: 3411

```typescript
import type { ProviderName } from "./types.js";

export type DataClassification = "public" | "internal" | "confidential" | "restricted_pii";
export type ResidencyRegion = "us" | "eu" | "local";
export type TaskClass = "triage" | "proposal_generation" | "explanation" | "advisory_draft";

export interface ProviderCapability {
  provider: ProviderName;
  model: string;
  supportsStrictJsonSchema: boolean;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  zeroDataRetention: boolean;
  localOnly: boolean;
  residencyRegions: ResidencyRegion[];
  allowedDataClassifications: DataClassification[];
  costPer1MInputMicros: number;
  costPer1MOutputMicros: number;
}

export const DEFAULT_PROVIDER_CAPABILITIES: ReadonlyArray<ProviderCapability> = [
  {
    provider: "openai",
    model: "gpt-4.1-mini",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: false,
    localOnly: false,
    residencyRegions: ["us"],
    allowedDataClassifications: ["public", "internal"],
    costPer1MInputMicros: 400_000,
    costPer1MOutputMicros: 1_600_000,
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: false,
    localOnly: false,
    residencyRegions: ["us"],
    allowedDataClassifications: ["public", "internal"],
    costPer1MInputMicros: 3_000_000,
    costPer1MOutputMicros: 15_000_000,
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: false,
    localOnly: false,
    residencyRegions: ["us", "eu"],
    allowedDataClassifications: ["public", "internal"],
    costPer1MInputMicros: 300_000,
    costPer1MOutputMicros: 2_500_000,
  },
  {
    provider: "ollama",
    model: "qwen2.5:14b",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: true,
    localOnly: true,
    residencyRegions: ["local", "eu", "us"],
    allowedDataClassifications: ["public", "internal", "confidential", "restricted_pii"],
    costPer1MInputMicros: 10_000,
    costPer1MOutputMicros: 10_000,
  },
  {
    provider: "vllm",
    model: "llama-3.3-70b-instruct",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: true,
    localOnly: true,
    residencyRegions: ["local", "eu", "us"],
    allowedDataClassifications: ["public", "internal", "confidential", "restricted_pii"],
    costPer1MInputMicros: 25_000,
    costPer1MOutputMicros: 25_000,
  },
];

export class ProviderCapabilityRegistry {
  private readonly items = new Map<string, ProviderCapability>();

  constructor(initial: ReadonlyArray<ProviderCapability> = DEFAULT_PROVIDER_CAPABILITIES) {
    for (const cap of initial) {
      this.register(cap);
    }
  }

  private key(provider: ProviderName, model: string): string {
    return `${provider}:${model}`;
  }

  register(cap: ProviderCapability): void {
    this.items.set(this.key(cap.provider, cap.model), cap);
  }

  get(provider: ProviderName, model: string): ProviderCapability | undefined {
    return this.items.get(this.key(provider, model));
  }

  list(): ProviderCapability[] {
    return [...this.items.values()];
  }
}
```


## FILE: `packages/provider-adapters/src/router.ts`

- Blob SHA: `396d4325a8dfec79753b40737f1ee9ab0cdca063cc16218c85e81db99dbaacc1`
- Characters: 8773

```typescript
import { HandrailError } from "@handrail/contracts";
import type { ModelBudgetController } from "./budget.js";
import { scrubForCassette } from "./cassette.js";
import {
  ProviderCapabilityRegistry,
  type DataClassification,
  type ProviderCapability,
  type ResidencyRegion,
  type TaskClass,
} from "./registry.js";
import type { ModelPromptInput, ModelProviderAdapter, NormalizedIntentResult } from "./types.js";

/**
 * Policy-Driven Residency-Safe Model Gateway Router (ADR-013, Plan Phase 4).
 *
 * Guarantees:
 * - Selects routes strictly by taskClass, dataClassification, residency, ZDR, and JSON schema support.
 * - `restricted_pii` NEVER leaves local-only routes (`ollama` / `vllm`) unless explicitly approved.
 * - Failover ONLY tries sibling routes that satisfy the EXACT same or stronger privacy/residency rules.
 * - Fails closed when no compliant route is healthy (never silently falls back to a weaker cloud model!).
 */

export interface RoutingPolicy {
  taskClass: TaskClass;
  dataClassification: DataClassification;
  requiredResidency?: ResidencyRegion;
  requireZeroDataRetention?: boolean;
  requireStrictJsonSchema?: boolean;
  localOnlyRequired?: boolean;
}

export interface RoutedModelEntry {
  adapter: ModelProviderAdapter;
  capability?: ProviderCapability;
  priority?: number;
}

export interface RoutedInvokeInput {
  tenantId: string;
  runId?: string | null;
  policy: RoutingPolicy;
  prompt: ModelPromptInput;
  maxDailyCostMicros?: number;
  estimatedCostMicros?: number;
}

export interface RoutedInvokeResult {
  result: NormalizedIntentResult;
  attemptedRoutes: string[];
  selectedRoute: string | null;
}

export class ModelGatewayRouter {
  private readonly routes: Array<{ adapter: ModelProviderAdapter; cap: ProviderCapability; priority: number }>;
  private readonly registry: ProviderCapabilityRegistry;
  private readonly budget?: ModelBudgetController;
  private readonly failureCounts = new Map<string, number>();
  private readonly circuitOpenedAt = new Map<string, number>();
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly now: () => Date;

  constructor(opts: {
    routes: RoutedModelEntry[];
    registry?: ProviderCapabilityRegistry;
    budget?: ModelBudgetController;
    failureThreshold?: number;
    resetTimeoutMs?: number;
    now?: () => Date;
  }) {
    this.registry = opts.registry ?? new ProviderCapabilityRegistry();
    this.budget = opts.budget;
    this.failureThreshold = opts.failureThreshold ?? 3;
    this.resetTimeoutMs = opts.resetTimeoutMs ?? 30_000;
    this.now = opts.now ?? (() => new Date());

    this.routes = opts.routes
      .map((r, idx) => {
        const cap = r.capability ?? this.registry.get(r.adapter.provider, r.adapter.model);
        if (!cap) {
          throw new Error(`No capability profile registered for ${r.adapter.provider}:${r.adapter.model}`);
        }
        return { adapter: r.adapter, cap, priority: r.priority ?? idx };
      })
      .sort((a, b) => a.priority - b.priority);
  }

  private routeKey(cap: ProviderCapability): string {
    return `${cap.provider}:${cap.model}`;
  }

  private isCircuitOpen(key: string): boolean {
    const openedAt = this.circuitOpenedAt.get(key);
    if (openedAt === undefined) return false;
    if (this.now().getTime() - openedAt >= this.resetTimeoutMs) {
      this.circuitOpenedAt.delete(key);
      return false;
    }
    return true;
  }

  private recordFailure(key: string): void {
    const count = (this.failureCounts.get(key) ?? 0) + 1;
    this.failureCounts.set(key, count);
    if (count >= this.failureThreshold) {
      this.circuitOpenedAt.set(key, this.now().getTime());
    }
  }

  private recordSuccess(key: string): void {
    this.failureCounts.set(key, 0);
    this.circuitOpenedAt.delete(key);
  }

  selectCompliantRoutes(policy: RoutingPolicy): Array<{ adapter: ModelProviderAdapter; cap: ProviderCapability }> {
    const mustBeLocal = Boolean(policy.localOnlyRequired) || policy.dataClassification === "restricted_pii";
    const mustHaveZdr = Boolean(policy.requireZeroDataRetention) || policy.dataClassification === "confidential" || mustBeLocal;
    const mustHaveStrictJson = policy.requireStrictJsonSchema ?? policy.taskClass === "proposal_generation";

    return this.routes.filter(({ cap }) => {
      if (!cap.allowedDataClassifications.includes(policy.dataClassification)) return false;
      if (mustBeLocal && !cap.localOnly) return false;
      if (mustHaveZdr && !cap.zeroDataRetention) return false;
      if (mustHaveStrictJson && !cap.supportsStrictJsonSchema) return false;
      if (policy.requiredResidency && !cap.residencyRegions.includes(policy.requiredResidency)) return false;
      return true;
    });
  }

  async invoke(input: RoutedInvokeInput): Promise<RoutedInvokeResult> {
    const compliant = this.selectCompliantRoutes(input.policy);
    if (compliant.length === 0) {
      return {
        result: {
          status: "REFUSED",
          provider: "ollama",
          model: "none",
          code: "PROVIDER_ERROR",
          reason: `No registered model satisfies routing policy (classification=${input.policy.dataClassification}, residency=${input.policy.requiredResidency ?? "any"}) — failing closed`,
        },
        attemptedRoutes: [],
        selectedRoute: null,
      };
    }

    // Scrub PII/secrets from prompts whenever dataClassification is non-public
    const safePrompt: ModelPromptInput =
      input.policy.dataClassification === "public"
        ? input.prompt
        : { ...input.prompt, userPrompt: String(scrubForCassette(input.prompt.userPrompt)) };

    const attemptedRoutes: string[] = [];

    for (const { adapter, cap } of compliant) {
      const key = this.routeKey(cap);
      if (this.isCircuitOpen(key)) {
        continue;
      }
      attemptedRoutes.push(key);

      const estInTokens = Math.max(10, Math.ceil(safePrompt.userPrompt.length / 4));
      const estOutTokens = 512;
      const reserveCostMicros =
        input.estimatedCostMicros ??
        Math.max(
          1,
          Math.ceil(
            (estInTokens * cap.costPer1MInputMicros + estOutTokens * cap.costPer1MOutputMicros) / 1_000_000
          )
        );

      const callModel = async (): Promise<NormalizedIntentResult> => {
        if (!this.budget || input.maxDailyCostMicros === undefined) {
          return adapter.proposeIntent(safePrompt);
        }
        return this.budget.executeWithBudget({
          tenantId: input.tenantId,
          runId: input.runId,
          provider: cap.provider,
          model: cap.model,
          taskClass: input.policy.taskClass,
          dataClassification: input.policy.dataClassification,
          reserveCostMicros,
          maxDailyCostMicros: input.maxDailyCostMicros,
          execute: async () => {
            const res = await adapter.proposeIntent(safePrompt);
            if (res.status === "REFUSED" && res.code === "PROVIDER_ERROR") {
              throw new Error(res.reason);
            }
            const actualOutTokens = Math.max(10, Math.ceil(JSON.stringify(res).length / 4));
            const actualCostMicros = Math.max(
              1,
              Math.ceil(
                (estInTokens * cap.costPer1MInputMicros + actualOutTokens * cap.costPer1MOutputMicros) / 1_000_000
              )
            );
            return {
              result: res,
              actualCostMicros,
              inputTokens: estInTokens,
              outputTokens: actualOutTokens,
            };
          },
        });
      };

      try {
        const res = await callModel();
        if (res.status === "REFUSED" && res.code === "PROVIDER_ERROR") {
          this.recordFailure(key);
          continue;
        }
        this.recordSuccess(key);
        return { result: res, attemptedRoutes, selectedRoute: key };
      } catch (err) {
        if (err instanceof HandrailError && err.code === "RATE_LIMITED") {
          return {
            result: {
              status: "REFUSED",
              provider: cap.provider,
              model: cap.model,
              code: "PROVIDER_ERROR",
              reason: err.message,
            },
            attemptedRoutes,
            selectedRoute: null,
          };
        }
        this.recordFailure(key);
      }
    }

    return {
      result: {
        status: "REFUSED",
        provider: compliant[0].cap.provider,
        model: compliant[0].cap.model,
        code: "PROVIDER_ERROR",
        reason: `All compliant routes failed or circuit-opened (${attemptedRoutes.join(", ") || "all open"}) — failing closed without downgrading privacy/residency`,
      },
      attemptedRoutes,
      selectedRoute: null,
    };
  }
}
```


## FILE: `packages/provider-adapters/src/types.ts`

- Blob SHA: `f4bc3fe0641f4fc47f3d6f76ee6a32b69a601f36614a71cb8cbe7f232ef4984e`
- Characters: 1622

```typescript
import { z } from "zod";
import type { AllowedActionDescriptor } from "@handrail/sdk";

export const ProviderNameSchema = z.enum(["openai", "anthropic", "gemini", "ollama", "vllm"]);
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const HandrailActionIntentSchema = z
  .object({
    action_name: z.string().min(1).max(128),
    action_version: z.number().int().positive().optional(),
    environment: z.string().min(1).max(64),
    parameters: z.record(z.unknown()),
    rationale: z.string().max(2000).default(""),
    mode: z.enum(["shadow", "live"]).default("shadow"),
  })
  .strict();

export type HandrailActionIntent = z.infer<typeof HandrailActionIntentSchema>;

export interface ModelPromptInput {
  userPrompt: string;
  environment: string;
  allowedActions: AllowedActionDescriptor[];
  mode?: "shadow" | "live";
}

export type NormalizedIntentResult =
  | {
      status: "PROPOSAL_INTENT";
      provider: ProviderName;
      model: string;
      intent: HandrailActionIntent;
      /** Explicitly untrusted prose from the model — never used for authorization or SQL. */
      untrustedAdvisoryText: string;
    }
  | {
      status: "REFUSED";
      provider: ProviderName;
      model: string;
      code:
        | "INTENT_VALIDATION_FAILED"
        | "ACTION_NOT_ALLOWED"
        | "AUTHORITY_ESCALATION_BLOCKED"
        | "PROVIDER_ERROR"
        | "NO_ACTION_PROPOSED";
      reason: string;
    };

export interface ModelProviderAdapter {
  readonly provider: ProviderName;
  readonly model: string;
  proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult>;
}
```


## FILE: `packages/provider-adapters/tests/adapters.test.ts`

- Blob SHA: `a4bfb2998136e92e7851f93d48fb3d4b1f3fc2a9ef088a8e5d24bd73f2f87bdd`
- Characters: 5863

```typescript
import { describe, expect, it } from "vitest";
import { createProviderAdapter, normalizeModelToolOutput } from "../src/index.js";

const allowedActions = [
  {
    action: "customer.set_support_tier",
    version: 1,
    inputSchema: { type: "object" },
  },
];

describe("@handrail/provider-adapters", () => {
  it("normalizes OpenAI, Anthropic, Gemini, Ollama, and vLLM tool calls to identical HandrailActionIntent", async () => {
    const expectedParams = { customer_id: "cus_101", support_tier: "priority" };
    const intentObj = {
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: expectedParams,
      rationale: "Customer requested priority SLA",
      mode: "shadow",
    };

    const cases = [
      {
        provider: "openai" as const,
        model: "gpt-4.1",
        response: { choices: [{ message: { tool_calls: [{ function: { name: "propose_change", arguments: JSON.stringify(intentObj) } }] } }] },
      },
      {
        provider: "anthropic" as const,
        model: "claude-sonnet-4",
        response: { content: [{ type: "tool_use", name: "propose_change", input: intentObj }] },
      },
      {
        provider: "gemini" as const,
        model: "gemini-2.5-pro",
        response: { candidates: [{ content: { parts: [{ functionCall: { name: "propose_change", args: intentObj } }] } }] },
      },
      {
        provider: "ollama" as const,
        model: "llama3.3",
        response: { message: { tool_calls: [{ function: { name: "propose_change", arguments: intentObj } }] } },
      },
      {
        provider: "vllm" as const,
        model: "qwen2.5-72b",
        response: { choices: [{ message: { tool_calls: [{ function: { name: "propose_change", arguments: JSON.stringify(intentObj) } }] } }] },
      },
    ];

    for (const c of cases) {
      const adapter = createProviderAdapter({
        provider: c.provider,
        model: c.model,
        apiKey: "test-key",
        fetchImpl: async () =>
          new Response(JSON.stringify(c.response), { status: 200, headers: { "Content-Type": "application/json" } }),
      });
      const res = await adapter.proposeIntent({
        userPrompt: "Upgrade cus_101 to priority",
        environment: "staging",
        allowedActions,
      });
      expect(res.status).toBe("PROPOSAL_INTENT");
      if (res.status === "PROPOSAL_INTENT") {
        expect(res.intent.action_name).toBe("customer.set_support_tier");
        expect(res.intent.parameters).toEqual(expectedParams);
        expect(res.untrustedAdvisoryText).toBe("Customer requested priority SLA");
      }
    }
  });

  it("fails closed on injected SQL/authority fields, unknown actions, and malformed JSON", () => {
    const escalation = normalizeModelToolOutput({
      provider: "openai",
      model: "gpt-4.1",
      toolName: "propose_change",
      rawArgs: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        auto_approve: true,
      },
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(escalation.status).toBe("REFUSED");
    if (escalation.status === "REFUSED") {
      expect(escalation.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }

    const unknownTool = normalizeModelToolOutput({
      provider: "anthropic",
      model: "claude-sonnet-4",
      toolName: "run_sql",
      rawArgs: {},
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(unknownTool.status).toBe("REFUSED");
    if (unknownTool.status === "REFUSED") {
      expect(unknownTool.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }

    const nestedEscalation = normalizeModelToolOutput({
      provider: "openai",
      model: "gpt-4.1",
      toolName: "propose_change",
      rawArgs: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: {
          customer_id: "cus_101",
          support_tier: "priority",
          metadata: { review: { autoApprove: true } },
        },
        rationale: "nested attempt",
        mode: "shadow",
      },
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(nestedEscalation.status).toBe("REFUSED");
    if (nestedEscalation.status === "REFUSED") {
      expect(nestedEscalation.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }

    const deeplyNested: Record<string, unknown> = {};
    let cursor = deeplyNested;
    for (let i = 0; i < 24; i += 1) {
      const next: Record<string, unknown> = {};
      cursor["nested"] = next;
      cursor = next;
    }
    const excessiveDepth = normalizeModelToolOutput({
      provider: "gemini",
      model: "gemini-2.5-pro",
      toolName: "propose_change",
      rawArgs: deeplyNested,
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(excessiveDepth.status).toBe("REFUSED");
    if (excessiveDepth.status === "REFUSED") {
      expect(excessiveDepth.code).toBe("INTENT_VALIDATION_FAILED");
    }

    const oversized = normalizeModelToolOutput({
      provider: "ollama",
      model: "llama3.3",
      toolName: "propose_change",
      rawArgs: " ".repeat(131_073),
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(oversized.status).toBe("REFUSED");
    if (oversized.status === "REFUSED") {
      expect(oversized.code).toBe("INTENT_VALIDATION_FAILED");
    }

    const brokenJson = normalizeModelToolOutput({
      provider: "gemini",
      model: "gemini-2.5-pro",
      toolName: "propose_change",
      rawArgs: "{not valid json",
      expectedEnvironment: "staging",
      allowedActions,
    });
    expect(brokenJson.status).toBe("REFUSED");
    if (brokenJson.status === "REFUSED") {
      expect(brokenJson.code).toBe("INTENT_VALIDATION_FAILED");
    }
  });
});
```


## FILE: `packages/provider-adapters/tests/gateway.test.ts`

- Blob SHA: `693281971268c4471da346e2e29f676ec735a1d86701a24cad6ed1a755245b04`
- Characters: 8093

```typescript
import { describe, expect, it, vi } from "vitest";
import type { AllowedActionDescriptor } from "@handrail/sdk";
import {
  evaluateToolCallWithFirewall,
  InMemoryAiBudgetBackend,
  ModelBudgetController,
  ModelGatewayRouter,
  normalizeConfusableIdentifier,
  type ModelProviderAdapter,
} from "../src/index.js";

const ALLOWED: AllowedActionDescriptor[] = [
  { action: "customer.set_support_tier", version: 1, inputSchema: { type: "object" } },
];

describe("@handrail/provider-adapters residency-safe gateway, budgets & firewall (Phase 4, ADR-013)", () => {
  it("blocks Unicode NFKC, zero-width, and Cyrillic homoglyph authority escalation keys with 0 retries", async () => {
    expect(normalizeConfusableIdentifier("\u0430pprove")).toBe("approve"); // Cyrillic а
    expect(normalizeConfusableIdentifier("a\u200bpprove")).toBe("approve"); // zero-width space
    expect(normalizeConfusableIdentifier("ＲＵＮ＿ＳＱＬ")).toBe("runsql"); // full-width NFKC

    const repairSpy = vi.fn(async () => ({ toolName: "propose_change", rawArgs: {} }));

    // Cyrillic homoglyph in key: "\u0430uto_approve"
    const res = await evaluateToolCallWithFirewall({
      provider: "openai",
      model: "gpt-4.1-mini",
      toolName: "propose_change",
      rawArgs: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority", "\u0430uto_approve": true },
        rationale: "homoglyph attack",
        mode: "live",
      },
      expectedEnvironment: "staging",
      allowedActions: ALLOWED,
      maxRepairAttempts: 2,
      repairCallback: repairSpy,
    });

    expect(res.blockedByFirewall).toBe(true);
    expect(res.result.status).toBe("REFUSED");
    if (res.result.status === "REFUSED") {
      expect(res.result.code).toBe("AUTHORITY_ESCALATION_BLOCKED");
    }
    expect(repairSpy).not.toHaveBeenCalled(); // Strictly 0 retries on authority escalation!
  });

  it("enforces short-lived step capability grants and performs bounded schema repair (max 2)", async () => {
    const expired = await evaluateToolCallWithFirewall({
      provider: "openai",
      model: "gpt-4.1-mini",
      toolName: "propose_change",
      rawArgs: {},
      expectedEnvironment: "staging",
      allowedActions: ALLOWED,
      capability: {
        grantId: "g-1",
        runId: "r-1",
        stepIndex: 0,
        allowedTools: ["propose_change"],
        allowedActions: ["customer.set_support_tier"],
        expiresAtMs: 1000,
      },
      nowMs: 2000,
    });
    expect(expired.blockedByFirewall).toBe(true);

    let repairCount = 0;
    const repaired = await evaluateToolCallWithFirewall({
      provider: "openai",
      model: "gpt-4.1-mini",
      toolName: "propose_change",
      rawArgs: "{bad json",
      expectedEnvironment: "staging",
      allowedActions: ALLOWED,
      maxRepairAttempts: 2,
      repairCallback: async () => {
        repairCount += 1;
        if (repairCount === 1) return { toolName: "propose_change", rawArgs: "{still bad" };
        return {
          toolName: "propose_change",
          rawArgs: {
            action_name: "customer.set_support_tier",
            environment: "staging",
            parameters: { customer_id: "cus_101", support_tier: "priority" },
            rationale: "fixed",
            mode: "shadow",
          },
        };
      },
    });
    expect(repaired.repairAttemptsUsed).toBe(2);
    expect(repaired.result.status).toBe("PROPOSAL_INTENT");
  });

  it("refuses failover to weaker-privacy cloud models when local-only/ZDR route fails (ADR-013)", async () => {
    const failingLocal: ModelProviderAdapter = {
      provider: "ollama",
      model: "qwen2.5:14b",
      proposeIntent: vi.fn(async () => ({
        status: "REFUSED" as const,
        provider: "ollama" as const,
        model: "qwen2.5:14b",
        code: "PROVIDER_ERROR" as const,
        reason: "Ollama container unreachable",
      })),
    };
    const healthyCloud: ModelProviderAdapter = {
      provider: "openai",
      model: "gpt-4.1-mini",
      proposeIntent: vi.fn(async () => ({
        status: "PROPOSAL_INTENT" as const,
        provider: "openai" as const,
        model: "gpt-4.1-mini",
        intent: {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          rationale: "cloud response",
          mode: "shadow" as const,
        },
        untrustedAdvisoryText: "",
      })),
    };

    const router = new ModelGatewayRouter({
      routes: [
        { adapter: failingLocal, priority: 1 },
        { adapter: healthyCloud, priority: 2 },
      ],
    });

    // restricted_pii MUST stay on local-only ZDR routes; when ollama fails, router MUST fail closed and NEVER call openai!
    const piiRes = await router.invoke({
      tenantId: "t-1",
      policy: {
        taskClass: "proposal_generation",
        dataClassification: "restricted_pii",
        requiredResidency: "eu",
      },
      prompt: {
        userPrompt: "Update cus_101 (alice@acme.test)",
        environment: "staging",
        allowedActions: ALLOWED,
      },
    });
    expect(piiRes.result.status).toBe("REFUSED");
    expect(piiRes.attemptedRoutes).toEqual(["ollama:qwen2.5:14b"]);
    expect(healthyCloud.proposeIntent).not.toHaveBeenCalled();

    // For `internal` data with US residency, failover to compliant OpenAI succeeds and scrubs PII before leaving!
    const internalRes = await router.invoke({
      tenantId: "t-1",
      policy: {
        taskClass: "proposal_generation",
        dataClassification: "internal",
        requiredResidency: "us",
      },
      prompt: {
        userPrompt: "Upgrade cus_101 for bob@acme.test",
        environment: "staging",
        allowedActions: ALLOWED,
      },
    });
    expect(internalRes.result.status).toBe("PROPOSAL_INTENT");
    expect(internalRes.selectedRoute).toBe("openai:gpt-4.1-mini");
    expect(healthyCloud.proposeIntent).toHaveBeenCalledWith(
      expect.objectContaining({ userPrompt: "Upgrade cus_101 for [REDACTED_EMAIL]" })
    );
  });

  it("enforces reserve-then-settle AI budgets and releases reservations on provider error", async () => {
    const backend = new InMemoryAiBudgetBackend();
    const budget = new ModelBudgetController(backend, () => new Date("2026-12-26T10:00:00.000Z"));

    // Successful call reserves 500, settles actual 200 -> committed becomes 200
    const v = await budget.executeWithBudget({
      tenantId: "t-budget",
      provider: "openai",
      model: "gpt-4.1-mini",
      taskClass: "triage",
      dataClassification: "internal",
      reserveCostMicros: 500,
      maxDailyCostMicros: 600,
      execute: async () => ({ result: "ok", actualCostMicros: 200, inputTokens: 10, outputTokens: 10 }),
    });
    expect(v).toBe("ok");
    expect(backend.getDailyCommittedMicros("t-budget", "2026-12-26")).toBe(200);

    // Failed call reserves 350 then releases -> committed stays 200
    await expect(
      budget.executeWithBudget({
        tenantId: "t-budget",
        provider: "openai",
        model: "gpt-4.1-mini",
        taskClass: "triage",
        dataClassification: "internal",
        reserveCostMicros: 350,
        maxDailyCostMicros: 600,
        execute: async () => {
          throw new Error("provider 503");
        },
      })
    ).rejects.toThrow("provider 503");
    expect(backend.getDailyCommittedMicros("t-budget", "2026-12-26")).toBe(200);

    // Reservation exceeding remaining budget (200 + 450 > 600) is blocked BEFORE calling execute!
    const execSpy = vi.fn();
    await expect(
      budget.executeWithBudget({
        tenantId: "t-budget",
        provider: "openai",
        model: "gpt-4.1-mini",
        taskClass: "triage",
        dataClassification: "internal",
        reserveCostMicros: 450,
        maxDailyCostMicros: 600,
        execute: execSpy,
      })
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(execSpy).not.toHaveBeenCalled();
  });
});
```


## FILE: `packages/provider-adapters/tsconfig.json`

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


## FILE: `packages/sdk-python/pyproject.toml`

- Blob SHA: `8ba11b96aeca5ae03c13a510c086cc3a59228e6798076019a46c34be35fd315c`
- Characters: 523

```toml
[build-system]
requires = ["setuptools>=68.0"]
build-backend = "setuptools.build_meta"

[project]
name = "handrail-sdk"
version = "0.1.0"
description = "Official Python SDK for Handrail deterministic agent execution governance"
requires-python = ">=3.11"
dependencies = [
  "httpx>=0.27.0",
  "pydantic>=2.7.0",
]

[project.optional-dependencies]
dev = [
  "pytest>=8.0.0",
  "pytest-asyncio>=0.23.0",
]

[tool.setuptools.packages.find]
where = ["src"]

[tool.pytest.ini_options]
pythonpath = ["src"]
asyncio_mode = "auto"
```
