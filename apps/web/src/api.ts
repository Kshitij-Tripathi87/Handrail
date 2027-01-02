import type {
  AlertInstanceRecord,
  AlertInstanceStatus,
  AlertRuleRecord,
  AlertRuleType,
  AlertSeverity,
  AlertsOverviewResponse,
  AlertVolumeBucket,
  ConsoleActivityBucket,
  ConsoleActivityEvent,
  ConsoleActivityResponse,
  ConsoleAttentionItem,
  ConsoleAttentionResponse,
  ConsoleEvidenceFiveTruths,
  ConsoleOverviewResponse,
  ConsoleRecoverySummaryResponse,
  ConsoleTimeRange,
  EvidenceBundleV2,
  IncidentNoteKind,
  IncidentRecord,
  IncidentSeverity,
  IncidentStatus,
  IncidentTimelineNoteRecord,
  IntegrationCapabilities,
  IntegrationCategory,
  IntegrationConnectorId,
  IntegrationDataClassification,
  IntegrationHealthStatus,
  IntegrationManifest,
  IntegrationRecord,
  ProposalEvidenceStatusSummary,
  ProposalRecoveryDetailResponse,
  ProposalState,
  RecoveryAgentRunItem,
  RecoveryDeadLetterItem,
} from "@handrail/contracts";

export type {
  AlertInstanceRecord,
  AlertInstanceStatus,
  AlertRuleRecord,
  AlertRuleType,
  AlertSeverity,
  AlertsOverviewResponse,
  AlertVolumeBucket,
  ConsoleActivityBucket,
  ConsoleActivityEvent,
  ConsoleActivityResponse,
  ConsoleAttentionItem,
  ConsoleAttentionResponse,
  ConsoleOverviewResponse,
  ConsoleRecoverySummaryResponse,
  ConsoleTimeRange,
  IncidentNoteKind,
  IncidentRecord,
  IncidentSeverity,
  IncidentStatus,
  IncidentTimelineNoteRecord,
  IntegrationCapabilities,
  IntegrationCategory,
  IntegrationConnectorId,
  IntegrationDataClassification,
  IntegrationHealthStatus,
  IntegrationManifest,
  IntegrationRecord,
  ProposalRecoveryDetailResponse,
  RecoveryAgentRunItem,
  RecoveryDeadLetterItem,
};

export interface PolicyVersionHistoryItem {
  id: string;
  environment_id: string;
  version: number;
  digest: string;
  kid: string;
  valid_until: string;
  published_by: string;
  published_at: string;
  rules: Record<string, unknown>;
}

export interface PolicyVersionsResponse {
  environment_id: string;
  environment_name: string;
  write_enabled: boolean;
  active_version: number | null;
  versions: PolicyVersionHistoryItem[];
}

export interface EvidenceSigningKeyInfo {
  kid: string;
  public_key_pem: string;
  purpose: string;
  status: string;
  not_before: string | null;
  not_after: string | null;
  revoked_at: string | null;
  compromised_at: string | null;
  revocation_reason: string | null;
  created_at: string;
}

export interface EvidenceKeysResponse {
  keys: EvidenceSigningKeyInfo[];
  limitations: string[];
}

export interface IntegrationListResponse {
  integrations: IntegrationRecord[];
  catalog: IntegrationManifest[];
  shadow_only_beta: boolean;
  target_writes_authorized: boolean;
}

export interface IntegrationHealthTestResponse {
  integration: IntegrationRecord;
  health_status: IntegrationHealthStatus;
  detail: string;
  checked_at: string;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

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
  local_registration_enabled?: boolean;
  production_mode: boolean;
  production_approvals_enabled: boolean;
  organization_membership_roles_enabled: boolean;
}

export interface OrgOidcDiscoveryResponse {
  sso_enabled: boolean;
  org_slug: string | null;
}

export interface AuthIdentifyResponse {
  identifier_kind: "email" | "org_slug";
  sso_enabled: boolean;
  org_slug: string | null;
  next_step: "sso" | "signin" | "register" | "sso_unavailable";
}

export interface AgentWhoamiInfo {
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

export interface OrgOidcProviderInfo {
  id: string;
  tenant_id: string;
  org_slug: string;
  issuer: string;
  client_id: string;
  client_secret_configured: boolean;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  jwks_uri: string | null;
  scopes: string;
  role_claim: string;
  allowed_mfa_acr_values: string[];
  verified_email_domains: string[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface TestOrgOidcProviderResponse {
  ok: boolean;
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  jwks_reachable: boolean;
  jwks_key_count: number;
}

export interface UpsertOrgOidcProviderPayload {
  org_slug: string;
  issuer: string;
  client_id: string;
  client_secret?: string;
  authorization_endpoint?: string | null;
  token_endpoint?: string | null;
  jwks_uri?: string | null;
  scopes?: string;
  role_claim?: string;
  allowed_mfa_acr_values?: string[];
  verified_email_domains?: string[];
  enabled?: boolean;
}

export interface SessionInfo {
  authenticated: boolean;
  id: string;
  tenant_id: string;
  role: string;
  roles?: string[];
  permissions?: string[];
  mfa_verified: boolean;
  synthetic_demo_mfa?: boolean;
  auth_method?: "local_dev" | "oidc";
  subject: string;
}

export interface LocalAuthResponse {
  authenticated: boolean;
  id: string | null;
  identity_id?: string | null;
  tenant_id: string | null;
  role: string | null;
  roles?: string[];
  permissions?: string[];
  verified_email?: string;
  mfa_verified: boolean;
  synthetic_demo_mfa?: boolean;
  auth_method?: "local_dev" | "oidc";
  subject: string;
}

export interface IdentitySessionInfo {
  authenticated: boolean;
  identity_id: string | null;
  subject: string;
  verified_email: string | null;
  active_tenant_id: string | null;
  mfa_verified: boolean;
  synthetic_demo_mfa?: boolean;
  auth_method?: "local_dev" | "oidc";
  organizations: IdentityOrganizationInfo[];
}

export interface EdgeCredentialInfo {
  id: string;
  edge_id: string;
  edge_name: string;
  key_id: string;
  environment_id: string;
  environment_name?: string;
  shadow_only: boolean;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface DeadLetterTaskInfo {
  id: string;
  environment_id: string;
  proposal_id: string;
  task_type: string;
  attempts: number;
  dead_letter_reason?: string | null;
  last_error_code?: string | null;
  created_at: string;
}

export interface DelegationInfo {
  id: string;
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
}

export interface IdentityOrganizationInfo {
  tenant_id: string;
  organization_id: string;
  organization_name: string;
  region: string;
  lifecycle_status: "provisioning" | "active" | "suspended" | "closing" | "closed";
  user_id: string;
  membership_status: "active" | "suspended" | "revoked";
  roles: string[];
}

export interface OrganizationProfileInfo {
  tenant_id: string;
  organization_id: string;
  name: string;
  region: string;
  isolation_mode: string;
  retention_days: number;
  lifecycle_status: "provisioning" | "active" | "suspended" | "closing" | "closed";
  idp_issuer: string | null;
  legal_hold: boolean;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrganizationMemberInfo {
  membership_id: string | null;
  identity_id: string | null;
  tenant_id: string;
  user_id: string;
  external_subject: string;
  membership_status: "active" | "suspended" | "revoked";
  user_status: "active" | "disabled";
  roles: string[];
  created_at: string;
  updated_at: string;
}

export interface OrganizationInvitationInfo {
  id: string;
  tenant_id: string;
  email_normalized: string;
  roles: string[];
  status: "pending" | "accepted" | "revoked" | "expired";
  policy_version: number | null;
  invited_by_user_id: string;
  accepted_by_user_id: string | null;
  expires_at: string;
  created_at: string;
}

export interface NotificationDeliveryInfo {
  id: string;
  kind: string;
  status: "pending" | "sending" | "delivered" | "expired" | "failed";
  key_id: string;
  created_at: string;
  expires_at: string;
  delivered_at: string | null;
  attempts: number;
  max_attempts?: number;
}

export interface OrganizationUsageInfo {
  tenant_id: string;
  period_key: string;
  plan_code: string;
  plan_version: number;
  monthly_proposal_quota: number;
  committed_proposals: number;
  totals_by_metric: Record<string, number>;
  target_writes_authorized: false;
}

export interface BillingPlanInfo {
  plan_code: string;
  plan_version: number;
  display_name: string;
  billing_interval: "month" | "year";
  currency: "INR" | "USD";
  base_amount_minor: number;
  per_seat_amount_minor: number;
  monthly_proposal_quota: number;
  max_active_edges: number;
  max_active_seats: number;
  evidence_retention_days: number;
  target_writes_authorized: false;
}

export interface BillingInvoiceInfo {
  id: string;
  provider: string;
  provider_invoice_id: string;
  amount_minor: number;
  currency: string;
  status: string;
  period_start: string;
  period_end: string;
  created_at: string;
}

export interface BillingAuditInfo {
  id: string;
  event_type: string;
  provider: string;
  provider_event_id: string | null;
  from_state: string | null;
  to_state: string | null;
  plan_code: string;
  plan_version: number;
  occurred_at: string;
  recorded_at: string;
}

export interface OrganizationSubscriptionInfo {
  active_human_seats?: number | null;
  subscription: {
    id: string;
    plan_code: string;
    plan_version: number;
    billing_interval?: "month" | "year";
    currency?: "INR" | "USD";
    base_amount_minor?: number;
    per_seat_amount_minor?: number;
    max_active_seats?: number;
    monthly_proposal_quota?: number;
    state: string;
    provider: string;
    provider_subscription_id?: string | null;
    grace_until: string | null;
    disputed?: boolean;
    cancel_at_period_end?: boolean;
    cancelled_at?: string | null;
    last_reconciled_at?: string | null;
    reconciliation_status?: "ok" | "drift_detected" | "provider_error";
    read_only_enforced: boolean;
    target_writes_authorized: false;
  };
  plan: BillingPlanInfo;
  available_plans?: BillingPlanInfo[];
  invoices?: BillingInvoiceInfo[];
  billing_audit?: BillingAuditInfo[];
  international_checkout_enabled?: boolean;
  g7_customer_writes_enabled: boolean;
}

export interface EdgeGatewayInfo {
  id: string;
  tenant_id: string;
  environment_id: string;
  edge_name: string;
  bundle_version: number;
  last_heartbeat_at: string | null;
  status: string;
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
  operator_intervention_required?: boolean;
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

export interface ExecutionRecordInfo {
  id: string;
  lease_id: string;
  epoch: number;
  status: string;
  receipt_id: string | null;
  affected_row_count: number;
  effect_digest: string | null;
  error_code: string | null;
  created_at: string;
}

export interface ExecutionAttemptInfo {
  id: string;
  edge_id: string;
  lease_id: string;
  lease_epoch: number;
  status: string;
  verification_status: string;
  target_receipt_digest: string | null;
  error_code: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface CompensationRecordInfo {
  id: string;
  status: string;
  changed_columns: string[];
  undo_digest: string | null;
  blocked_reason: string | null;
  actor_id: string;
  created_at: string;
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
    exact_preview_digest?: string;
    policy_version?: number;
    reason: string;
    expires_at: string;
    created_at?: string;
  } | null;
  executions?: ExecutionRecordInfo[];
  attempts?: ExecutionAttemptInfo[];
  compensations?: CompensationRecordInfo[];
  environment?: {
    id: string;
    name: string;
    write_enabled: boolean;
    kill_switch_state: boolean;
  } | null;
  evidence_assurance?: ConsoleEvidenceFiveTruths;
}

export interface ProposalEventRow {
  id: string;
  tenant_id?: string;
  aggregate_id?: string;
  hash_version?: "v1" | "v2";
  prev_hash?: string | null;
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
  edges?: EdgeGatewayInfo[];
  updated_at: string;
}

export interface AgentInfo {
  id: string;
  client_id: string;
  key_id: string;
  environment_id: string;
  environment_name?: string;
  scopes: string[];
  expires_at: string;
  revoked_at: string | null;
}

export interface PolicySimulationResult {
  simulated: boolean;
  environment: string;
  environment_mode: "shadow_only" | "write_enabled";
  effective_mode: "shadow" | "live";
  decision: "ALLOW" | "REQUIRE_APPROVAL" | "DENY" | "NO_OP";
  rule_id: string;
  reason: string;
  error_code?: string | null;
  approver_role?: string | null;
  approval_ttl_seconds?: number | null;
  policy_version?: number | null;
  policy_digest?: string | null;
  redacted_diff: Array<{
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    redacted_columns: string[];
  }>;
}

export interface DemoPersona {
  label: string;
  role: string;
  tenant_id: string;
  username: string;
  password: string;
  description: string;
}

export interface DemoStatusInfo {
  enabled: boolean;
  organization_name: string;
  mfa_label?: string;
  dataset_digest?: string;
  baseline_digest?: string;
  personas: DemoPersona[];
  target_customers: Array<{ customer_id: string; support_tier: string; version: number }>;
}

async function fetchCsrfToken(): Promise<string> {
  const res = await fetch("/auth/csrf", { credentials: "same-origin" });
  if (!res.ok) throw new ConsoleApiError(res.status, "INTERNAL_ERROR", "Failed to fetch CSRF token");
  const json = (await res.json()) as { csrfToken: string };
  return json.csrfToken;
}

async function requestJson<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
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
    credentials: "same-origin",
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
  identity: () => requestJson<IdentitySessionInfo>("GET", "/auth/identity"),
  me: () => requestJson<SessionInfo>("GET", "/auth/me"),
  login: (tenantId: string | undefined, username: string, password: string) =>
    requestJson<LocalAuthResponse>(
      "POST",
      "/auth/login",
      tenantId && tenantId.trim().length > 0
        ? { tenant_id: tenantId.trim(), username, password }
        : { username, password },
      true
    ),
  registerLocal: (email: string, password: string) =>
    requestJson<LocalAuthResponse>("POST", "/auth/register", { email, password }, true),
  identifyAuth: (identifier: string) =>
    requestJson<AuthIdentifyResponse>("POST", "/auth/identify", { identifier: identifier.trim() }),
  verifyAgentToken: async (token: string): Promise<AgentWhoamiInfo> => {
    const res = await fetch("/v1/agents/whoami", {
      method: "GET",
      credentials: "omit",
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      const parsed = (await res.json().catch(() => null)) as ApiErrorBody | null;
      if (parsed?.error) {
        throw new ConsoleApiError(res.status, parsed.error.code, parsed.error.message);
      }
      throw new ConsoleApiError(res.status, "UNAUTHENTICATED", `HTTP ${res.status}`);
    }
    return (await res.json()) as AgentWhoamiInfo;
  },
  discoverOrgOidc: (email: string) =>
    requestJson<OrgOidcDiscoveryResponse>(
      "GET",
      `/auth/oidc/discover?email=${encodeURIComponent(email.trim())}`
    ),
  discoverOrgOidcBySlug: (orgSlug: string) =>
    requestJson<OrgOidcDiscoveryResponse>(
      "GET",
      `/auth/oidc/discover?org=${encodeURIComponent(orgSlug.trim().toLowerCase())}`
    ),
  logout: () => requestJson<{ loggedOut: boolean }>("POST", "/auth/logout", {}, true),
  revokeAllSessions: () => requestJson<{ revoked: boolean }>("POST", "/auth/sessions/revoke-all", {}, true),
  listProposals: (status?: ProposalState, environmentId?: string) => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (environmentId) params.set("environment_id", environmentId);
    const qs = params.toString();
    return requestJson<{ proposals: ProposalSummary[] }>(
      "GET",
      qs ? `/v1/change-proposals?${qs}` : "/v1/change-proposals"
    );
  },
  getConsoleOverview: (opts: { range?: ConsoleTimeRange; environmentId?: string; from?: string; to?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.range) params.set("range", opts.range);
    if (opts.environmentId) params.set("environment_id", opts.environmentId);
    if (opts.from) params.set("from", opts.from);
    if (opts.to) params.set("to", opts.to);
    const qs = params.toString();
    return requestJson<ConsoleOverviewResponse>(
      "GET",
      qs ? `/v1/console/overview?${qs}` : "/v1/console/overview"
    );
  },
  getConsoleAttention: (environmentId?: string) =>
    requestJson<ConsoleAttentionResponse>(
      "GET",
      environmentId
        ? `/v1/console/attention?environment_id=${encodeURIComponent(environmentId)}`
        : "/v1/console/attention"
    ),
  listActivity: (opts: {
    environmentId?: string;
    eventType?: string;
    q?: string;
    cursor?: number;
    limit?: number;
    from?: string;
    to?: string;
  } = {}) => {
    const params = new URLSearchParams();
    if (opts.environmentId) params.set("environment_id", opts.environmentId);
    if (opts.eventType) params.set("event_type", opts.eventType);
    if (opts.q) params.set("q", opts.q);
    if (opts.cursor !== undefined) params.set("cursor", String(opts.cursor));
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.from) params.set("from", opts.from);
    if (opts.to) params.set("to", opts.to);
    const qs = params.toString();
    return requestJson<ConsoleActivityResponse>("GET", qs ? `/v1/activity?${qs}` : "/v1/activity");
  },
  getProposal: (id: string) => requestJson<ProposalDetailResponse>("GET", `/v1/change-proposals/${encodeURIComponent(id)}`),
  getProposalEvents: (id: string) =>
    requestJson<{ proposal_id: string; events: ProposalEventRow[]; chain_valid: { valid: boolean; brokenAt?: number } }>(
      "GET",
      `/v1/change-proposals/${encodeURIComponent(id)}/events`
    ),
  approveProposal: (id: string, previewDigest: string, policyVersion: number, reason: string) =>
    requestJson<{
      proposal_id: string;
      status: ProposalState;
      artifact_id?: string;
      approvals_collected?: number;
      approvals_required?: number;
    }>(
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
  listEnvironments: () =>
    requestJson<{ environments: EnvironmentInfo[]; edges?: EdgeGatewayInfo[] }>("GET", "/v1/environments"),
  createEnvironment: (name: string, writeEnabled = false) =>
    requestJson<{ environment: EnvironmentInfo; initial_policy_version: number }>(
      "POST",
      "/v1/environments",
      { name, write_enabled: writeEnabled },
      true
    ),
  enrollEdge: (envId: string, edgeName: string, shadowOnly = true, ttlDays = 90) =>
    requestJson<{
      edge: EdgeCredentialInfo;
      token: string;
      enrollment_env: Record<string, string>;
      notice: string;
    }>(
      "POST",
      `/v1/environments/${encodeURIComponent(envId)}/edges/enroll`,
      { edge_name: edgeName, shadow_only: shadowOnly, ttl_days: ttlDays },
      true
    ),
  listEdges: () =>
    requestJson<{ gateways: EdgeGatewayInfo[]; credentials: EdgeCredentialInfo[] }>("GET", "/v1/edges"),
  listIntegrations: (environmentId?: string) =>
    requestJson<IntegrationListResponse>(
      "GET",
      environmentId ? `/v1/integrations?environment_id=${encodeURIComponent(environmentId)}` : "/v1/integrations"
    ),
  getIntegration: (id: string) =>
    requestJson<{ integration: IntegrationRecord; manifest: IntegrationManifest }>(
      "GET",
      `/v1/integrations/${encodeURIComponent(id)}`
    ),
  createIntegration: (body: {
    connector_id: IntegrationConnectorId;
    environment_id: string;
    display_name: string;
    secret_ref?: string | null;
    data_classification?: IntegrationDataClassification;
    region_handling?: string;
    scopes?: string[];
  }) =>
    requestJson<{ integration: IntegrationRecord; manifest: IntegrationManifest; notice: string }>(
      "POST",
      "/v1/integrations",
      body,
      true
    ),
  testIntegration: (id: string) =>
    requestJson<IntegrationHealthTestResponse>(
      "POST",
      `/v1/integrations/${encodeURIComponent(id)}/test`,
      {},
      true
    ),
  disconnectIntegration: (id: string, reason = "Disconnected by administrator") =>
    requestJson<{ disconnected: boolean; integration: IntegrationRecord }>(
      "DELETE",
      `/v1/integrations/${encodeURIComponent(id)}`,
      { reason },
      true
    ),
  getAlertsOverview: (environmentId?: string) =>
    requestJson<AlertsOverviewResponse>(
      "GET",
      environmentId ? `/v1/alerts?environment_id=${encodeURIComponent(environmentId)}` : "/v1/alerts"
    ),
  createAlertRule: (body: {
    name: string;
    environment_id?: string | null;
    rule_type: AlertRuleType;
    severity: AlertSeverity;
    threshold?: number;
    window_minutes?: number;
    routing_channel?: string;
    enabled?: boolean;
  }) => requestJson<{ rule: AlertRuleRecord }>("POST", "/v1/alerts/rules", body, true),
  updateAlertRule: (
    id: string,
    patch: Partial<{
      name: string;
      severity: AlertSeverity;
      threshold: number;
      window_minutes: number;
      routing_channel: string;
      enabled: boolean;
    }>
  ) => requestJson<{ rule: AlertRuleRecord }>("PATCH", `/v1/alerts/rules/${encodeURIComponent(id)}`, patch, true),
  evaluateAlertRules: (environmentId?: string) =>
    requestJson<
      AlertsOverviewResponse & {
        evaluation: { evaluated_rules: number; firing_upserted: number; auto_resolved: number };
      }
    >("POST", "/v1/alerts/evaluate", environmentId ? { environment_id: environmentId } : {}, true),
  acknowledgeAlert: (id: string, reason = "Acknowledged in console") =>
    requestJson<{ alert: AlertInstanceRecord }>("POST", `/v1/alerts/${encodeURIComponent(id)}/ack`, { reason }, true),
  silenceAlert: (id: string, durationMinutes: number, reason: string) =>
    requestJson<{ alert: AlertInstanceRecord }>(
      "POST",
      `/v1/alerts/${encodeURIComponent(id)}/silence`,
      { duration_minutes: durationMinutes, reason },
      true
    ),
  resolveAlert: (id: string, reason = "Resolved in console") =>
    requestJson<{ alert: AlertInstanceRecord }>(
      "POST",
      `/v1/alerts/${encodeURIComponent(id)}/resolve`,
      { reason },
      true
    ),
  listIncidents: (environmentId?: string) =>
    requestJson<{
      incidents: IncidentRecord[];
      summary: {
        open_count: number;
        investigating_count: number;
        mitigated_count: number;
        resolved_count: number;
      };
    }>("GET", environmentId ? `/v1/incidents?environment_id=${encodeURIComponent(environmentId)}` : "/v1/incidents"),
  getIncident: (id: string) =>
    requestJson<{ incident: IncidentRecord; notes: IncidentTimelineNoteRecord[] }>(
      "GET",
      `/v1/incidents/${encodeURIComponent(id)}`
    ),
  createIncident: (body: {
    title: string;
    summary: string;
    severity: IncidentSeverity;
    environment_id?: string | null;
    linked_alert_id?: string | null;
    linked_proposal_id?: string | null;
  }) => requestJson<{ incident: IncidentRecord }>("POST", "/v1/incidents", body, true),
  updateIncident: (
    id: string,
    body: {
      status?: IncidentStatus;
      severity?: IncidentSeverity;
      owner_user_id?: string | null;
      resolution_summary?: string | null;
      reason: string;
    }
  ) => requestJson<{ incident: IncidentRecord }>("PATCH", `/v1/incidents/${encodeURIComponent(id)}`, body, true),
  addIncidentNote: (id: string, body: string, kind: IncidentNoteKind = "comment") =>
    requestJson<{ note: IncidentTimelineNoteRecord }>(
      "POST",
      `/v1/incidents/${encodeURIComponent(id)}/notes`,
      { kind, body },
      true
    ),
  revokeEdge: (credentialId: string, reason = "Revoked in Operator Console") =>
    requestJson<{ revoked: boolean; edge_id: string }>(
      "POST",
      `/v1/edges/${encodeURIComponent(credentialId)}/revoke`,
      { reason },
      true
    ),
  listDeadLetterOutbox: () => requestJson<{ tasks: DeadLetterTaskInfo[] }>("GET", "/v1/outbox/dead-letter"),
  replayDeadLetterOutbox: (outboxId: string, reason: string) =>
    requestJson<{ replayed_task: { id: string } }>(
      "POST",
      `/v1/outbox/dead-letter/${encodeURIComponent(outboxId)}/replay`,
      { reason },
      true
    ),
  listDelegations: () => requestJson<{ delegations: DelegationInfo[] }>("GET", "/v1/agents/delegations"),
  revokeDelegation: (delegationId: string) =>
    requestJson<{ revoked_delegation_ids: string[] }>(
      "POST",
      `/v1/agents/delegations/${encodeURIComponent(delegationId)}/revoke`,
      {},
      true
    ),
  publishPolicy: (envId: string, rules: Record<string, unknown>) =>
    requestJson<{ policy: { version: number; digest: string }; invalidated_proposal_ids: string[] }>(
      "POST",
      `/v1/policies/${encodeURIComponent(envId)}/publish`,
      rules,
      true
    ),
  simulatePolicy: (
    envId: string,
    payload: {
      action_name: string;
      action_version?: number;
      mode: "shadow" | "live";
      row_count: number;
      before_row: Record<string, unknown>;
      proposed_updates: Record<string, unknown>;
      draft_rules?: Record<string, unknown>;
    }
  ) =>
    requestJson<PolicySimulationResult>(
      "POST",
      `/v1/policies/${encodeURIComponent(envId)}/simulate`,
      payload,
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
  registerAgent: (clientId: string, environmentId: string, scopes: string[], ttlDays = 30) =>
    requestJson<{ agent: AgentInfo; token: string; notice: string }>(
      "POST",
      "/v1/agents",
      { client_id: clientId, environment_id: environmentId, scopes, ttl_days: ttlDays },
      true
    ),
  revokeAgent: (agentId: string) =>
    requestJson<{ revoked: boolean; agent_id: string }>("POST", `/v1/agents/${encodeURIComponent(agentId)}/revoke`, {}, true),
  registerWebhook: (url: string, secret: string) =>
    requestJson<{ id: string; url: string }>("POST", "/v1/webhooks/subscriptions", { url, secret }, true),
  exportAudit: (format: "jsonl" | "csv") =>
    requestJson<string>("GET", `/v1/audit/exports?format=${format}`, undefined, false, true),
  listIdentityOrganizations: () =>
    requestJson<{
      identity_id: string | null;
      active_tenant_id: string | null;
      organizations: IdentityOrganizationInfo[];
    }>("GET", "/v1/identity/organizations"),
  provisionOrganization: (payload: { name: string; region?: string; retention_days?: number; idp_issuer?: string | null }) =>
    requestJson<{
      organization: OrganizationProfileInfo;
      membership: IdentityOrganizationInfo;
      default_environment: EnvironmentInfo;
    }>("POST", "/v1/organizations", payload, true),
  switchActiveOrganization: (tenantId: string) =>
    requestJson<{ active_tenant_id: string; user_id: string; role: string; roles: string[] }>(
      "POST",
      "/v1/identity/active-organization",
      { tenant_id: tenantId },
      true
    ),
  getOrganization: (orgId: string) =>
    requestJson<{ organization: OrganizationProfileInfo }>("GET", `/v1/organizations/${encodeURIComponent(orgId)}`),
  updateOrganization: (
    orgId: string,
    patch: { name?: string; region?: string; retention_days?: number; idp_issuer?: string | null; legal_hold?: boolean }
  ) =>
    requestJson<{ organization: OrganizationProfileInfo }>(
      "PATCH",
      `/v1/organizations/${encodeURIComponent(orgId)}`,
      patch,
      true
    ),
  transitionOrganizationLifecycle: (orgId: string, nextStatus: string, reason: string) =>
    requestJson<{
      profile: OrganizationProfileInfo;
      cancelledProposalIds: string[];
      revokedAgentIds: string[];
      revokedInvitationIds: string[];
    }>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/lifecycle`,
      { next_status: nextStatus, reason },
      true
    ),
  listMembers: (orgId: string) =>
    requestJson<{ members: OrganizationMemberInfo[]; nextCursor: string | null }>(
      "GET",
      `/v1/organizations/${encodeURIComponent(orgId)}/members`
    ),
  updateMemberStatus: (orgId: string, memberId: string, status: "active" | "suspended" | "revoked", reason: string) =>
    requestJson<{ member: OrganizationMemberInfo }>(
      "PATCH",
      `/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(memberId)}`,
      { status, reason },
      true
    ),
  setMemberRoles: (orgId: string, memberId: string, roles: string[], reason: string) =>
    requestJson<{ member: OrganizationMemberInfo }>(
      "PUT",
      `/v1/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(memberId)}/roles`,
      { roles, reason },
      true
    ),
  listInvitations: (orgId: string) =>
    requestJson<{ invitations: OrganizationInvitationInfo[]; nextCursor: string | null }>(
      "GET",
      `/v1/organizations/${encodeURIComponent(orgId)}/invitations`
    ),
  createInvitation: (orgId: string, email: string, roles: string[], ttlHours = 72) =>
    requestJson<{
      invitation: OrganizationInvitationInfo;
      delivery_token?: string;
      delivery_queued?: boolean;
      notice: string;
    }>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/invitations`,
      { email, roles, ttl_hours: ttlHours },
      true
    ),
  revokeInvitation: (orgId: string, inviteId: string, reason = "Revoked in console") =>
    requestJson<{ invitation: OrganizationInvitationInfo }>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(inviteId)}/revoke`,
      { reason },
      true
    ),
  acceptInvitation: (token: string) =>
    requestJson<{ invitation: OrganizationInvitationInfo; membership: IdentityOrganizationInfo }>(
      "POST",
      "/v1/invitations/accept",
      { token },
      true
    ),
  listOrganizationAudit: (orgId: string, cursor?: number) =>
    requestJson<{ events: ProposalEventRow[]; nextCursor: number | null }>(
      "GET",
      cursor !== undefined
        ? `/v1/organizations/${encodeURIComponent(orgId)}/audit?cursor=${cursor}`
        : `/v1/organizations/${encodeURIComponent(orgId)}/audit`
    ),
  listOrganizationNotifications: (orgId: string) =>
    requestJson<{ notifications: NotificationDeliveryInfo[] }>(
      "GET",
      `/v1/organizations/${encodeURIComponent(orgId)}/notifications`
    ),
  getOrgOidcProvider: (orgId: string) =>
    requestJson<{ provider: OrgOidcProviderInfo | null }>(
      "GET",
      `/v1/organizations/${encodeURIComponent(orgId)}/oidc-provider`
    ),
  upsertOrgOidcProvider: (orgId: string, body: UpsertOrgOidcProviderPayload) =>
    requestJson<{ provider: OrgOidcProviderInfo }>(
      "PUT",
      `/v1/organizations/${encodeURIComponent(orgId)}/oidc-provider`,
      body,
      true
    ),
  deleteOrgOidcProvider: (orgId: string) =>
    requestJson<{ removed: boolean }>(
      "DELETE",
      `/v1/organizations/${encodeURIComponent(orgId)}/oidc-provider`,
      undefined,
      true
    ),
  testOrgOidcProvider: (
    orgId: string,
    body: {
      issuer: string;
      authorization_endpoint?: string | null;
      token_endpoint?: string | null;
      jwks_uri?: string | null;
    }
  ) =>
    requestJson<TestOrgOidcProviderResponse>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/oidc-provider/test`,
      body,
      true
    ),
  getOrganizationUsage: (orgId: string) =>
    requestJson<OrganizationUsageInfo>("GET", `/v1/organizations/${encodeURIComponent(orgId)}/usage`),
  getOrganizationSubscription: (orgId: string) =>
    requestJson<OrganizationSubscriptionInfo>("GET", `/v1/organizations/${encodeURIComponent(orgId)}/subscription`),
  startBillingCheckout: (orgId: string, body: { provider?: string; plan_code: string; currency?: "INR" | "USD"; seat_count?: number }) =>
    requestJson<{ checkout: { provider: string; provider_subscription_id: string; checkout_url: string | null; status: string } }>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/billing/checkout`,
      body,
      true
    ),
  reconcileBilling: (orgId: string) =>
    requestJson<{ reconciled: boolean; drifted: boolean }>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/billing/reconcile`,
      {},
      true
    ),
  cancelBillingSubscription: (orgId: string, cancelAtPeriodEnd = true, reason = "Customer requested cancellation") =>
    requestJson<{ cancelled: boolean; cancel_at_period_end: boolean }>(
      "POST",
      `/v1/organizations/${encodeURIComponent(orgId)}/billing/cancel`,
      { cancel_at_period_end: cancelAtPeriodEnd, reason },
      true
    ),
  getDemoStatus: async (): Promise<DemoStatusInfo | null> => {
    try {
      const res = await fetch("/demo/status", { credentials: "same-origin" });
      if (!res.ok) return null;
      return (await res.json()) as DemoStatusInfo;
    } catch {
      return null;
    }
  },
  getEvidenceBundle: (proposalId: string, opts: { forensic?: boolean } = {}) =>
    requestJson<EvidenceBundleV2>(
      "GET",
      `/v1/change-proposals/${encodeURIComponent(proposalId)}/evidence-bundle${
        opts.forensic ? "?forensic=true" : ""
      }`
    ),
  listPolicyVersions: (environmentId: string) =>
    requestJson<PolicyVersionsResponse>("GET", `/v1/policies/${encodeURIComponent(environmentId)}/versions`),
  listEvidenceKeys: () => requestJson<EvidenceKeysResponse>("GET", "/v1/evidence/keys"),
  getEvidenceStatusBatch: (proposalIds: string[]) =>
    requestJson<{ statuses: Record<string, ProposalEvidenceStatusSummary> }>(
      "GET",
      `/v1/evidence/status?proposal_ids=${encodeURIComponent(proposalIds.join(","))}`
    ),
  getConsoleRecovery: (environmentId?: string) =>
    requestJson<ConsoleRecoverySummaryResponse>(
      "GET",
      environmentId
        ? `/v1/console/recovery?environment_id=${encodeURIComponent(environmentId)}`
        : "/v1/console/recovery"
    ),
  getProposalRecovery: (proposalId: string) =>
    requestJson<ProposalRecoveryDetailResponse>(
      "GET",
      `/v1/change-proposals/${encodeURIComponent(proposalId)}/recovery`
    ),
  recoverAgentRun: (
    runId: string,
    body: { resolution: "requeue_from_checkpoint" | "abort_run"; reason: string; clear_attempt_ids?: string[] }
  ) =>
    requestJson<{ run: { id: string; status: string; recovery_state: string } }>(
      "POST",
      `/v1/agent-runs/${encodeURIComponent(runId)}/recover`,
      body,
      true
    ),
  triggerDemoScenario: (scenario: "shadow" | "live_approval" | "policy_deny" | "no_op" | "dispatch_apply" | "stale_version" | "lost_ack", proposalId?: string) =>
    requestJson<{ proposal_id: string; status: string; summary: string }>(
      "POST",
      "/demo/trigger-scenario",
      { scenario, ...(proposalId ? { proposal_id: proposalId } : {}) },
      false
    ),
  resetDemoTarget: () =>
    requestJson<{
      reset: boolean;
      customer_count: number;
      receipts_cleared: number;
      dataset_digest: string;
      target_customers: Array<{ customer_id: string; support_tier: string; version: number }>;
    }>("POST", "/demo/reset-target", {}, false),
};
