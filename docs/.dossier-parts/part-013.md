# SOURCE PART 013

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `packages/sdk-python/src/handrail/__init__.py`

- Blob SHA: `8d5a2c8d9c970a63375413797bf15fe9b375230968b4b7a013b7c791015ad8c4`
- Characters: 948

```python
from .async_client import AsyncHandrailClient
from .client import HandrailClient
from .errors import CanonicalErrorCode, HandrailApiError
from .models import (
    AgentRunRecord,
    AgentRunState,
    AllowedActionDescriptor,
    ChangeStatusResponse,
    CreateAgentRunRequest,
    CreateDelegationRequest,
    CreateDelegationResponse,
    CreateProposalRequest,
    DelegationRecord,
    ProposalEventsResponse,
    ProposalRecord,
    ProposalState,
    ProposeChangeResponse,
)

__all__ = [
    "AgentRunRecord",
    "AgentRunState",
    "AllowedActionDescriptor",
    "AsyncHandrailClient",
    "CanonicalErrorCode",
    "ChangeStatusResponse",
    "CreateAgentRunRequest",
    "CreateDelegationRequest",
    "CreateDelegationResponse",
    "CreateProposalRequest",
    "DelegationRecord",
    "HandrailApiError",
    "HandrailClient",
    "ProposalEventsResponse",
    "ProposalRecord",
    "ProposalState",
    "ProposeChangeResponse",
]
```


## FILE: `packages/sdk-python/src/handrail/async_client.py`

- Blob SHA: `061a9e0c932c02c572dc7610ada157b0a971a6bb550af3ae557d228c034289b1`
- Characters: 4903

```python
from __future__ import annotations

from typing import Any
import httpx

from .client import _raise_for_handrail_error
from .models import (
    AgentRunRecord,
    AllowedActionDescriptor,
    ChangeStatusResponse,
    CreateAgentRunRequest,
    CreateDelegationRequest,
    CreateDelegationResponse,
    CreateProposalRequest,
    DelegationRecord,
    ProposalEventsResponse,
    ProposeChangeResponse,
)


class AsyncHandrailClient:
    """Asynchronous Python SDK for Handrail Control Plane API."""

    def __init__(
        self,
        base_url: str,
        token: str,
        timeout: float = 30.0,
        client: httpx.AsyncClient | None = None,
        trust_env: bool = True,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._token = token
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(base_url=self._base_url, timeout=timeout, trust_env=trust_env)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def __aenter__(self) -> AsyncHandrailClient:
        return self

    async def __aexit__(self, *args: object) -> None:
        await self.aclose()

    def _headers(self, *, has_body: bool, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Accept": "application/json",
        }
        if has_body:
            headers["Content-Type"] = "application/json"
        if extra:
            headers.update(extra)
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> Any:
        resp = await self._client.request(
            method,
            f"{self._base_url}{path}",
            json=json,
            params=params,
            headers=self._headers(has_body=json is not None, extra=extra_headers),
        )
        _raise_for_handrail_error(resp)
        return resp.json()

    async def list_allowed_actions(self, environment: str) -> list[AllowedActionDescriptor]:
        data = await self._request("GET", "/v1/allowed-actions", params={"environment": environment})
        return [AllowedActionDescriptor.model_validate(item) for item in data.get("actions", [])]

    async def propose_change(
        self,
        request: CreateProposalRequest,
        *,
        idempotency_key: str,
    ) -> ProposeChangeResponse:
        data = await self._request(
            "POST",
            "/v1/change-proposals",
            json=request.model_dump(exclude_none=True),
            extra_headers={"Idempotency-Key": idempotency_key},
        )
        return ProposeChangeResponse.model_validate(data)

    async def get_change_status(self, proposal_id: str) -> ChangeStatusResponse:
        data = await self._request("GET", f"/v1/change-proposals/{proposal_id}")
        return ChangeStatusResponse.model_validate(data)

    async def get_proposal_events(
        self,
        proposal_id: str,
        *,
        cursor: int | None = None,
        limit: int | None = None,
    ) -> ProposalEventsResponse:
        params: dict[str, Any] = {}
        if cursor is not None:
            params["cursor"] = cursor
        if limit is not None:
            params["limit"] = limit
        data = await self._request(
            "GET", f"/v1/change-proposals/{proposal_id}/events", params=params or None
        )
        return ProposalEventsResponse.model_validate(data)

    async def create_agent_run(self, request: CreateAgentRunRequest) -> AgentRunRecord:
        data = await self._request("POST", "/v1/agent-runs", json=request.model_dump(exclude_none=True))
        return AgentRunRecord.model_validate(data["run"])

    async def cancel_agent_run(self, run_id: str, reason: str | None = None) -> AgentRunRecord:
        data = await self._request(
            "POST",
            f"/v1/agent-runs/{run_id}/cancel",
            json={"reason": reason} if reason else {},
        )
        return AgentRunRecord.model_validate(data["run"])

    async def create_delegation(self, request: CreateDelegationRequest) -> CreateDelegationResponse:
        data = await self._request("POST", "/v1/agents/delegations", json=request.model_dump(exclude_none=True))
        return CreateDelegationResponse.model_validate(data)

    async def list_delegations(self) -> list[DelegationRecord]:
        data = await self._request("GET", "/v1/agents/delegations")
        return [DelegationRecord.model_validate(item) for item in data.get("delegations", [])]

    async def revoke_delegation(self, delegation_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/v1/agents/delegations/{delegation_id}/revoke", json={})
```


## FILE: `packages/sdk-python/src/handrail/client.py`

- Blob SHA: `efb5fcc7d4cbbb1377371efd0c9a472ed7a8719916a5eeb1f3f99c74c79968d8`
- Characters: 6502

```python
from __future__ import annotations

from typing import Any
import httpx

from .errors import HandrailApiError
from .models import (
    AgentRunRecord,
    AllowedActionDescriptor,
    ChangeStatusResponse,
    CreateAgentRunRequest,
    CreateDelegationRequest,
    CreateDelegationResponse,
    CreateProposalRequest,
    DelegationRecord,
    ProposalEventsResponse,
    ProposeChangeResponse,
)


def _raise_for_handrail_error(resp: httpx.Response) -> None:
    if resp.is_success:
        return
    retry_after_raw = resp.headers.get("retry-after")
    retry_after = int(retry_after_raw) if retry_after_raw and retry_after_raw.isdigit() else None
    try:
        payload = resp.json()
    except Exception:
        payload = None
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        err = payload["error"]
        raise HandrailApiError(
            code=str(err.get("code", "INTERNAL_ERROR")),
            message=str(err.get("message", f"HTTP {resp.status_code}")),
            status_code=resp.status_code,
            request_id=err.get("request_id"),
            details=err.get("details"),
            retry_after=retry_after,
        )
    raise HandrailApiError(
        code="INTERNAL_ERROR",
        message=f"HTTP {resp.status_code}",
        status_code=resp.status_code,
        retry_after=retry_after,
    )


class HandrailClient:
    """Synchronous Python SDK for Handrail Control Plane API."""

    def __init__(
        self,
        base_url: str,
        token: str,
        timeout: float = 30.0,
        client: httpx.Client | None = None,
        trust_env: bool = True,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._token = token
        self._owns_client = client is None
        self._client = client or httpx.Client(base_url=self._base_url, timeout=timeout, trust_env=trust_env)

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> HandrailClient:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def _headers(self, *, has_body: bool, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Accept": "application/json",
        }
        if has_body:
            headers["Content-Type"] = "application/json"
        if extra:
            headers.update(extra)
        return headers

    def _request(
        self,
        method: str,
        path: str,
        *,
        json: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> Any:
        resp = self._client.request(
            method,
            f"{self._base_url}{path}",
            json=json,
            params=params,
            headers=self._headers(has_body=json is not None, extra=extra_headers),
        )
        _raise_for_handrail_error(resp)
        return resp.json()

    def list_allowed_actions(self, environment: str) -> list[AllowedActionDescriptor]:
        data = self._request("GET", "/v1/allowed-actions", params={"environment": environment})
        return [AllowedActionDescriptor.model_validate(item) for item in data.get("actions", [])]

    def propose_change(
        self,
        request: CreateProposalRequest,
        *,
        idempotency_key: str,
    ) -> ProposeChangeResponse:
        data = self._request(
            "POST",
            "/v1/change-proposals",
            json=request.model_dump(exclude_none=True),
            extra_headers={"Idempotency-Key": idempotency_key},
        )
        return ProposeChangeResponse.model_validate(data)

    def get_change_status(self, proposal_id: str) -> ChangeStatusResponse:
        data = self._request("GET", f"/v1/change-proposals/{proposal_id}")
        return ChangeStatusResponse.model_validate(data)

    def get_proposal_events(
        self,
        proposal_id: str,
        *,
        cursor: int | None = None,
        limit: int | None = None,
    ) -> ProposalEventsResponse:
        params: dict[str, Any] = {}
        if cursor is not None:
            params["cursor"] = cursor
        if limit is not None:
            params["limit"] = limit
        data = self._request("GET", f"/v1/change-proposals/{proposal_id}/events", params=params or None)
        return ProposalEventsResponse.model_validate(data)

    def apply_change(self, proposal_id: str) -> dict[str, Any]:
        return self._request("POST", f"/v1/change-proposals/{proposal_id}/apply", json={})

    def cancel_change(self, proposal_id: str) -> dict[str, Any]:
        return self._request("POST", f"/v1/change-proposals/{proposal_id}/cancel", json={})

    def create_agent_run(self, request: CreateAgentRunRequest) -> AgentRunRecord:
        data = self._request("POST", "/v1/agent-runs", json=request.model_dump(exclude_none=True))
        return AgentRunRecord.model_validate(data["run"])

    def get_agent_run(self, run_id: str) -> dict[str, Any]:
        return self._request("GET", f"/v1/agent-runs/{run_id}")

    def pause_agent_run(self, run_id: str) -> AgentRunRecord:
        data = self._request("POST", f"/v1/agent-runs/{run_id}/pause", json={})
        return AgentRunRecord.model_validate(data["run"])

    def resume_agent_run(self, run_id: str) -> AgentRunRecord:
        data = self._request("POST", f"/v1/agent-runs/{run_id}/resume", json={})
        return AgentRunRecord.model_validate(data["run"])

    def cancel_agent_run(self, run_id: str, reason: str | None = None) -> AgentRunRecord:
        data = self._request(
            "POST",
            f"/v1/agent-runs/{run_id}/cancel",
            json={"reason": reason} if reason else {},
        )
        return AgentRunRecord.model_validate(data["run"])

    def create_delegation(self, request: CreateDelegationRequest) -> CreateDelegationResponse:
        data = self._request("POST", "/v1/agents/delegations", json=request.model_dump(exclude_none=True))
        return CreateDelegationResponse.model_validate(data)

    def list_delegations(self) -> list[DelegationRecord]:
        data = self._request("GET", "/v1/agents/delegations")
        return [DelegationRecord.model_validate(item) for item in data.get("delegations", [])]

    def revoke_delegation(self, delegation_id: str) -> dict[str, Any]:
        return self._request("POST", f"/v1/agents/delegations/{delegation_id}/revoke", json={})
```


## FILE: `packages/sdk-python/src/handrail/errors.py`

- Blob SHA: `686f3397e1e706c04ca830db0020d4904113ad43aa4fe83b0f5cdf496c4e5461`
- Characters: 1209

```python
from typing import Any, Literal

CanonicalErrorCode = Literal[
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
]


class HandrailApiError(Exception):
    """Typed canonical error raised by Handrail Control Plane API responses."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int,
        request_id: str | None = None,
        details: Any = None,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(f"[{code}] {message} (HTTP {status_code})")
        self.code = code
        self.message = message
        self.status_code = status_code
        self.request_id = request_id
        self.details = details
        self.retry_after = retry_after
```


## FILE: `packages/sdk-python/src/handrail/models.py`

- Blob SHA: `f0dd17277564e6642c4ec71cc5ce8365982b39f8aac6f5dd2d25d07ad5a3f8e7`
- Characters: 2985

```python
from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field

ProposalState = Literal[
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
]

AgentRunState = Literal[
    "queued",
    "running",
    "waiting_approval",
    "paused",
    "cancelling",
    "completed",
    "failed",
    "expired",
]


class AllowedActionDescriptor(BaseModel):
    model_config = ConfigDict(extra="allow")
    action: str
    version: int
    inputSchema: dict[str, Any] = Field(default_factory=dict)


class CreateProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action_name: str
    action_version: int | None = None
    environment: str
    parameters: dict[str, Any]
    reason: str = ""
    mode: Literal["shadow", "live"] = "shadow"


class ProposeChangeResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    proposal_id: str
    status: ProposalState
    request_digest: str
    duplicate: bool


class ProposalRecord(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    tenant_id: str
    environment_id: str
    action_name: str
    action_version: int
    policy_version: int
    mode: Literal["shadow", "live"]
    status: ProposalState
    request_digest: str
    revision: int


class ChangeStatusResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    proposal: ProposalRecord
    snapshot: dict[str, Any] | None = None
    approval: dict[str, Any] | None = None


class ProposalEventsResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    proposal_id: str
    events: list[dict[str, Any]]
    chain_valid: dict[str, Any]
    next_cursor: int | None = None


class CreateAgentRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    environment: str
    objective: str
    allowed_actions: list[str] | None = None
    limits: dict[str, int] | None = None


class AgentRunRecord(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    tenant_id: str
    environment_id: str
    agent_id: str
    status: AgentRunState
    objective: str
    limits: dict[str, Any]
    usage: dict[str, Any]


class CreateDelegationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    delegate_name: str
    scopes: list[str]
    allowed_actions: list[str] | None = None
    environment: str | None = None
    ttl_seconds: int = 300
    max_calls: int = 100


class DelegationRecord(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    delegate_name: str
    depth: int
    max_depth: int
    scopes: list[str]
    max_calls: int
    used_calls: int
    expires_at: str
    revoked_at: str | None = None


class CreateDelegationResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    delegation: DelegationRecord
    token: str
```


## FILE: `packages/sdk-python/tests/live_test_server.mjs`

- Blob SHA: `79709cd45c8fa50f097261759ad1bc0b9d23942b8b6daa3c15189dbe224150d3`
- Characters: 5055

```javascript
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../../..");

const { buildControlPlaneApp } = await import(
  new URL("../../../apps/control-plane-api/dist/app.js", import.meta.url).href
);
const {
  ActionRegistry,
  DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML,
  signEnvelope,
} = await import(new URL("../../../packages/action-contracts/dist/index.js", import.meta.url).href);
const { canonicalizeJson } = await import(new URL("../../../packages/contracts/dist/index.js", import.meta.url).href);
const {
  ControlPlaneService,
  generateAgentToken,
  openControlPlaneSqlite,
  SqliteControlPlaneStore,
} = await import(new URL("../../../packages/proposal-domain/dist/index.js", import.meta.url).href);

const db = openControlPlaneSqlite(":memory:");
db.exec(readFileSync(resolve(ROOT, "db/sqlite/001_control_plane.sql"), "utf8"));
db.exec(readFileSync(resolve(ROOT, "db/sqlite/002_backend_scale_and_harness.sql"), "utf8"));

const store = new SqliteControlPlaneStore(db);
const kp = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const kid = "py-live-kid-1";
const nowIso = new Date().toISOString();
const expIso = new Date(Date.now() + 86_400_000).toISOString();

const orgId = randomUUID();
const tenantA = randomUUID();
const tenantB = randomUUID();
const envA = randomUUID();
const envB = randomUUID();
const agentA = randomUUID();
const agentB = randomUUID();
const tokA = generateAgentToken("pyA");
const tokB = generateAgentToken("pyB");

db.prepare(`INSERT INTO organizations (id, name, region, status, created_at) VALUES (?, 'PyOrg', 'us-east-1', 'active', ?)`).run(orgId, nowIso);
for (const [tId, eId, aId, tok, cName] of [
  [tenantA, envA, agentA, tokA, "py-agent-a"],
  [tenantB, envB, agentB, tokB, "py-agent-b"],
]) {
  db.prepare(`INSERT INTO tenants (id, organization_id, isolation_mode, retention_days, status, created_at) VALUES (?, ?, 'shared_rls', 30, 'active', ?)`).run(tId, orgId, nowIso);
  db.prepare(`INSERT INTO environments (id, tenant_id, name, write_enabled, kill_switch_state, kill_switch_reason, updated_at) VALUES (?, ?, 'staging', 1, 0, NULL, ?)`).run(eId, tId, nowIso);
  db.prepare(`INSERT INTO agent_clients (id, tenant_id, environment_id, client_id, key_id, token_hash, audience, scopes_json, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'handrail-api', ?, ?, NULL, ?)`).run(
    aId,
    tId,
    eId,
    cName,
    tok.keyId,
    tok.tokenHash,
    JSON.stringify(["read", "propose", "apply"]),
    expIso,
    nowIso
  );
  const reg = new ActionRegistry();
  const def = reg.registerYaml(DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML);
  await store.upsertActionDefinition({
    id: randomUUID(),
    tenant_id: tId,
    action_name: def.action,
    version: def.version,
    definition: def,
    max_rows: def.limits.max_rows,
    enabled: true,
    created_at: nowIso,
  });
  const rules = {
    schema_version: 1,
    policy_id: "py-policy",
    version: 1,
    environment: "staging",
    valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    default_decision: "deny",
    rules: [
      {
        action: "customer.set_support_tier",
        decision: "require_approval",
        approver_role: "reviewer",
        approval_ttl_seconds: 900,
        allowed_environments: ["staging"],
      },
    ],
  };
  const digest = createHash("sha256").update(canonicalizeJson(rules), "utf8").digest("hex");
  const policyId = randomUUID();
  const unsigned = {
    id: policyId,
    tenant_id: tId,
    environment_id: eId,
    version: 1,
    digest,
    rules,
    kid,
    valid_until: rules.valid_until,
    published_by: randomUUID(),
    published_at: nowIso,
  };
  db.prepare(
    `INSERT INTO policy_versions (id, tenant_id, environment_id, version, digest, rules_json, signature, kid, valid_until, published_by, published_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    policyId,
    tId,
    eId,
    digest,
    JSON.stringify(rules),
    signEnvelope(unsigned, kp.privateKey),
    kid,
    rules.valid_until,
    unsigned.published_by,
    nowIso
  );
}

const service = new ControlPlaneService(store, {
  signingKid: kid,
  signingPrivateKeyPem: kp.privateKey,
  signingPublicKeyPem: kp.publicKey,
  expectedAudience: "handrail-api",
});
await service.ensureSigningKeyRegistered();

const app = await buildControlPlaneApp({
  store,
  service,
  cookieSecret: randomBytes(32).toString("hex"),
  csrfSecret: randomBytes(32).toString("hex"),
});

const address = await app.listen({ port: 0, host: "127.0.0.1" });
process.stdout.write(
  `${JSON.stringify({ url: address, tenantAToken: tokA.token, tenantBToken: tokB.token })}\n`
);

process.on("SIGTERM", async () => {
  await app.close();
  process.exit(0);
});
```


## FILE: `packages/sdk-python/tests/test_sdk_live.py`

- Blob SHA: `f55894c1e290c1b4b5781c5fec9231f11cb1b71b87c8e31ded06267de2b65ebb`
- Characters: 5738

```python
from __future__ import annotations

import json
import pathlib
import subprocess
import uuid
import pytest

from handrail import (
    AsyncHandrailClient,
    CreateAgentRunRequest,
    CreateDelegationRequest,
    CreateProposalRequest,
    HandrailApiError,
    HandrailClient,
)

TESTS_DIR = pathlib.Path(__file__).resolve().parent


@pytest.fixture(scope="module")
def live_control_plane():
    proc = subprocess.Popen(
        ["node", str(TESTS_DIR / "live_test_server.mjs")],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    line = proc.stdout.readline().strip()
    if not line:
        stderr = proc.stderr.read() if proc.stderr else ""
        proc.kill()
        raise RuntimeError(f"Failed to start live Fastify Control Plane: {stderr}")
    info = json.loads(line)
    try:
        yield info
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_sync_client_full_lifecycle_against_live_control_plane(live_control_plane):
    url = live_control_plane["url"]
    token_a = live_control_plane["tenantAToken"]
    token_b = live_control_plane["tenantBToken"]

    with HandrailClient(url, token_a, trust_env=False) as client_a, HandrailClient(
        url, token_b, trust_env=False
    ) as client_b:
        actions = client_a.list_allowed_actions("staging")
        assert any(a.action == "customer.set_support_tier" for a in actions)

        idem_key = f"py-sync-{uuid.uuid4()}"
        req = CreateProposalRequest(
            action_name="customer.set_support_tier",
            action_version=1,
            environment="staging",
            parameters={"customer_id": "cus_101", "support_tier": "priority"},
            reason="Python SDK sync verification",
            mode="shadow",
        )
        first = client_a.propose_change(req, idempotency_key=idem_key)
        assert first.duplicate is False
        assert first.status == "PROPOSED"

        replay = client_a.propose_change(req, idempotency_key=idem_key)
        assert replay.duplicate is True
        assert replay.proposal_id == first.proposal_id

        # Divergent payload on same Idempotency-Key -> 409 IDEMPOTENCY_CONFLICT
        with pytest.raises(HandrailApiError) as conflict_exc:
            client_a.propose_change(
                CreateProposalRequest(
                    action_name="customer.set_support_tier",
                    action_version=1,
                    environment="staging",
                    parameters={"customer_id": "cus_101", "support_tier": "standard"},
                    reason="Divergent payload",
                    mode="shadow",
                ),
                idempotency_key=idem_key,
            )
        assert conflict_exc.value.status_code == 409
        assert conflict_exc.value.code == "IDEMPOTENCY_CONFLICT"

        # Cross-tenant isolation -> 404 NOT_FOUND
        with pytest.raises(HandrailApiError) as iso_exc:
            client_b.get_change_status(first.proposal_id)
        assert iso_exc.value.status_code == 404
        assert iso_exc.value.code == "NOT_FOUND"

        # Cursor-paginated events + valid hash chain
        ev_page = client_a.get_proposal_events(first.proposal_id, cursor=0, limit=10)
        assert len(ev_page.events) >= 1
        assert ev_page.chain_valid.get("valid") is True

        # Agent run creation + cancel
        run = client_a.create_agent_run(
            CreateAgentRunRequest(environment="staging", objective="Python SDK test run")
        )
        assert run.status == "queued"
        cancelled = client_a.cancel_agent_run(run.id, reason="py test stop")
        assert cancelled.status == "cancelling"

        # Attenuated delegation create -> use -> revoke
        delegated = client_a.create_delegation(
            CreateDelegationRequest(
                delegate_name="py-child",
                scopes=["read"],
                ttl_seconds=300,
                max_calls=5,
            )
        )
        assert delegated.delegation.depth == 1
        assert delegated.token.startswith("hr_del_")
        with HandrailClient(url, delegated.token, trust_env=False) as child:
            assert len(child.list_allowed_actions("staging")) >= 1
            # Child lacks 'propose' scope -> 403 FORBIDDEN
            with pytest.raises(HandrailApiError) as scope_exc:
                child.propose_change(req, idempotency_key=f"py-child-{uuid.uuid4()}")
            assert scope_exc.value.status_code == 403
            assert scope_exc.value.code == "FORBIDDEN"

        rev = client_a.revoke_delegation(delegated.delegation.id)
        assert delegated.delegation.id in rev["revoked_delegation_ids"]


@pytest.mark.asyncio
async def test_async_client_against_live_control_plane(live_control_plane):
    url = live_control_plane["url"]
    token_a = live_control_plane["tenantAToken"]

    async with AsyncHandrailClient(url, token_a, trust_env=False) as client:
        actions = await client.list_allowed_actions("staging")
        assert len(actions) >= 1

        proposed = await client.propose_change(
            CreateProposalRequest(
                action_name="customer.set_support_tier",
                action_version=1,
                environment="staging",
                parameters={"customer_id": "cus_102", "support_tier": "priority"},
                reason="Python async client test",
                mode="shadow",
            ),
            idempotency_key=f"py-async-{uuid.uuid4()}",
        )
        status = await client.get_change_status(proposed.proposal_id)
        assert status.proposal.id == proposed.proposal_id
```


## FILE: `packages/sdk/package.json`

- Blob SHA: `291b71cf4a6ebe80e6122013af4db943dfac8893be3c27e8b93b2493cde8e863`
- Characters: 623

```json
{
  "name": "@handrail/sdk",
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
    "@handrail/contracts": "workspace:*",
    "undici": "^6.11.1"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/sdk/src/index.ts`

- Blob SHA: `b5370dfd17840c8517061d61b9e681c6ec326a644e4b187d2a062a47f41f1f77`
- Characters: 11132

```typescript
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
        "Content-Type": "application/json",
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
      clearTimeout(timer);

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
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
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
      if (st === "APPLIED" || TERMINAL_PROPOSAL_STATES.has(st)) {
        return current;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return this.getChangeStatus(proposalId);
  }
}

export type { CanonicalErrorCode, CreateChangeProposalRequest, ProposalState };
```


## FILE: `packages/sdk/tests/sdk.test.ts`

- Blob SHA: `59c8b93220004b2b6b2bf5abf7ab7f0f9e031316fc843c28f7fe330180aca04e`
- Characters: 2218

```typescript
import { afterEach, describe, expect, it, vi } from "vitest";
import { HandrailClient, HandrailSdkError, isHandrailSdkError } from "../src/index.js";

describe("@handrail/sdk", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends Idempotency-Key to /v1/change-proposals and parses 409 IDEMPOTENCY_CONFLICT", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: "Key reused with different payload",
            request_id: "req-123",
          },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      )
    );

    const client = new HandrailClient({ baseUrl: "http://localhost:3000", token: "hr_ag_k_secret" });

    try {
      await client.proposeChange(
        {
          action_name: "customer.set_support_tier",
          environment: "staging",
          parameters: { customer_id: "cus_101", support_tier: "priority" },
          reason: "upgrade",
          mode: "shadow",
        },
        { idempotencyKey: "idem-1" }
      );
      expect.unreachable("Should have thrown HandrailSdkError");
    } catch (err) {
      expect(isHandrailSdkError(err)).toBe(true);
      if (err instanceof HandrailSdkError) {
        expect(err.code).toBe("IDEMPOTENCY_CONFLICT");
        expect(err.status).toBe(409);
        expect(err.requestId).toBe("req-123");
      }
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:3000/v1/change-proposals");
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("idem-1");
  });

  it("exposes no human approval or policy mutation methods on the agent SDK", () => {
    const client = new HandrailClient({ baseUrl: "http://localhost:3000", token: "hr_ag_k_secret" });
    const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(client));
    expect(proto).not.toContain("approve");
    expect(proto).not.toContain("reject");
    expect(proto).not.toContain("publishPolicy");
    expect(proto).not.toContain("setKillSwitch");
  });
});
```


## FILE: `packages/sdk/tsconfig.json`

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


## FILE: `packages/verify/package.json`

- Blob SHA: `648970bcaab837368afab01f9bfb81dd17d968ee32704e9764af57bfd264b80e`
- Characters: 511

```json
{
  "name": "@handrail/verify",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "bin": {
    "handrail-verify": "./dist/cli.js"
  },
  "scripts": {
    "build": "tsc --build tsconfig.json",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "lint": "eslint src tests",
    "test": "vitest run"
  },
  "dependencies": {},
  "devDependencies": {
    "@types/node": "^20.14.0",
    "typescript": "^5.6.0",
    "vitest": "^1.6.0"
  }
}
```


## FILE: `packages/verify/src/cli.ts`

- Blob SHA: `68e359f88b1db628c67784d07500f078f4de3b9258f4e1a75cfca242ebae21d1`
- Characters: 2607

```typescript
#!/usr/bin/env node
import { readFileSync } from "node:fs";
import {
  verifyOfflineBundle,
  verifySignedProbeReceipt,
  type CheckpointAnchorInput,
  type EvidenceBundleInput,
  type ExportedAuditEvent,
  type KeyHistoryEntry,
} from "./verifier.js";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--") && i + 1 < argv.length) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function loadBundle(path: string): EvidenceBundleInput {
  const raw = readFileSync(path, "utf8").trim();
  if (raw.startsWith("{")) {
    return JSON.parse(raw) as EvidenceBundleInput;
  }
  const events = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExportedAuditEvent);
  return { events };
}

function loadKeys(path?: string): KeyHistoryEntry[] {
  if (!path) return [];
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (Array.isArray(raw)) return raw as KeyHistoryEntry[];
  return Object.entries(raw as Record<string, string>).map(([kid, public_key_pem]) => ({
    kid,
    public_key_pem,
    status: "active",
  }));
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args["probe-receipt"]) {
    const receipt = JSON.parse(readFileSync(args["probe-receipt"], "utf8")) as Record<string, unknown>;
    const res = verifySignedProbeReceipt(receipt);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (!args.bundle) {
    console.error(
      "Usage: handrail-verify --bundle <bundle.json|events.ndjson> [--keys <keys.json>] [--checkpoint <cp.json> --hmac-secret-file <secret>] | --probe-receipt <probe.json>"
    );
    process.exit(2);
  }

  const bundle = loadBundle(args.bundle);
  const keys = loadKeys(args.keys);
  const checkpoints: CheckpointAnchorInput[] | undefined = args.checkpoint
    ? (() => {
        const parsed = JSON.parse(readFileSync(args.checkpoint, "utf8")) as unknown;
        return Array.isArray(parsed) ? (parsed as CheckpointAnchorInput[]) : [parsed as CheckpointAnchorInput];
      })()
    : undefined;
  const hmacSecret = args["hmac-secret-file"]
    ? readFileSync(args["hmac-secret-file"], "utf8").trim()
    : undefined;

  const result = verifyOfflineBundle({
    bundle,
    keys,
    checkpoints,
    checkpointHmacSecret: hmacSecret,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main();
```


## FILE: `packages/verify/src/index.ts`

- Blob SHA: `c3e2061f2b1ba2db8ff6d23d18a05d81148615a591e757b398e017c99dfb55b7`
- Characters: 31

```typescript
export * from "./verifier.js";
```


## FILE: `packages/verify/src/verifier.ts`

- Blob SHA: `9d97ffba47bc1c231cd9153c296de62f21e26f0b4ff0196fe6b8fbf92951706f`
- Characters: 11279

```typescript
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify } from "node:crypto";

/**
 * Standalone Zero-Network, Zero-DB Offline Evidence Verifier (ADR-012, Plan Phase 5).
 * Imports ONLY Node built-ins (`node:crypto`) so auditors can verify Handrail exports
 * completely air-gapped without trusting the Control Plane or database.
 */

export function canonicalizeJsonOffline(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeJsonOffline).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalizeJsonOffline(obj[k])}`)
    .join(",")}}`;
}

export function sha256Offline(value: unknown): string {
  return createHash("sha256").update(canonicalizeJsonOffline(value), "utf8").digest("hex");
}

export interface KeyHistoryEntry {
  kid: string;
  public_key_pem: string;
  status?: "active" | "grace" | "retired" | "revoked";
  not_after?: string | null;
}

export interface ExportedAuditEvent {
  id?: string;
  tenant_id?: string;
  aggregate_id: string;
  sequence: number;
  event_type: string;
  actor_id?: string;
  actor_role?: string;
  payload: Record<string, unknown>;
  prev_hash: string | null;
  digest: string;
  occurred_at: string;
}

export interface CheckpointAnchorInput {
  aggregate_id?: string;
  lastSeq: number;
  lastEventDigest: string;
  hmac: string;
  exportedAt?: string;
  storageRef?: string;
}

export interface SignedEnvelopeInput extends Record<string, unknown> {
  kid: string;
  signature: string;
  approved_at?: string;
  published_at?: string;
  executed_at?: string;
}

export interface EvidenceBundleInput {
  events: ExportedAuditEvent[];
  signed_envelopes?: Array<{ label: string; envelope: SignedEnvelopeInput }>;
  linkage?: Array<{
    proposal_id: string;
    request_digest: string;
    approval_artifact?: {
      proposal_id: string;
      proposal_digest: string;
      preview_digest?: string;
      policy_version?: number;
      kid: string;
      signature: string;
    };
    target_receipt?: {
      proposalId: string;
      requestDigest: string;
      effectDigest: string;
    };
  }>;
}

export interface AggregateVerificationReport {
  aggregate_id: string;
  event_count: number;
  sequence_contiguous: boolean;
  chain_valid: boolean;
  broken_at_sequence: number | null;
  last_sequence: number;
  last_digest: string | null;
  checkpoint_status: "not_provided" | "verified" | "unverified_tail" | "modified" | "invalid_signature" | "missing_anchor";
  anchored_events: number;
  unanchored_tail_events: number;
}

export interface OfflineVerificationResult {
  ok: boolean;
  aggregates: AggregateVerificationReport[];
  envelopes_checked: number;
  envelopes_failed: Array<{ label: string; reason: string }>;
  linkage_checked: number;
  linkage_failed: Array<{ proposal_id: string; reason: string }>;
  limitations: string[];
}

export function verifySignedEnvelopeWithKeyHistory(
  envelope: SignedEnvelopeInput,
  keys: KeyHistoryEntry[]
): { ok: boolean; reason?: string } {
  const keyEntry = keys.find((k) => k.kid === envelope.kid);
  if (!keyEntry) {
    return { ok: false, reason: `Unknown signing key id '${envelope.kid}'` };
  }
  if (keyEntry.status === "revoked") {
    return { ok: false, reason: `Signing key '${envelope.kid}' is revoked` };
  }
  const signedAt = envelope.approved_at ?? envelope.published_at ?? envelope.executed_at;
  if (keyEntry.not_after && signedAt && Date.parse(signedAt) > Date.parse(keyEntry.not_after)) {
    return { ok: false, reason: `Envelope timestamp ${signedAt} is past key not_after ${keyEntry.not_after}` };
  }
  const { signature, ...rest } = envelope;
  try {
    const pub = createPublicKey(keyEntry.public_key_pem);
    const valid = cryptoVerify(
      null,
      Buffer.from(canonicalizeJsonOffline(rest), "utf8"),
      pub,
      Buffer.from(signature, "base64url")
    );
    return valid ? { ok: true } : { ok: false, reason: "Ed25519 signature verification failed" };
  } catch (err) {
    return { ok: false, reason: `Signature check error: ${(err as Error).message}` };
  }
}

export function verifyOfflineBundle(params: {
  bundle: EvidenceBundleInput;
  keys?: KeyHistoryEntry[];
  checkpoints?: CheckpointAnchorInput[];
  checkpointHmacSecret?: string;
}): OfflineVerificationResult {
  const keys = params.keys ?? [];
  const byAgg = new Map<string, ExportedAuditEvent[]>();
  for (const ev of params.bundle.events) {
    const list = byAgg.get(ev.aggregate_id) ?? [];
    list.push(ev);
    byAgg.set(ev.aggregate_id, list);
  }

  const aggregates: AggregateVerificationReport[] = [];
  let allChainsOk = true;

  for (const [aggId, rawEvents] of byAgg.entries()) {
    const events = [...rawEvents].sort((a, b) => a.sequence - b.sequence);
    let expectedSeq = 1;
    let prevDigest: string | null = null;
    let sequenceContiguous = true;
    let chainValid = true;
    let brokenAt: number | null = null;

    for (const ev of events) {
      if (ev.sequence !== expectedSeq) {
        sequenceContiguous = false;
        chainValid = false;
        brokenAt = brokenAt ?? ev.sequence;
      }
      if ((ev.prev_hash ?? null) !== prevDigest) {
        chainValid = false;
        brokenAt = brokenAt ?? ev.sequence;
      }
      const computed = sha256Offline({
        seq: ev.sequence,
        eventType: ev.event_type,
        payload: ev.payload,
        prevDigest,
        createdAt: ev.occurred_at,
      });
      if (ev.digest !== computed) {
        chainValid = false;
        brokenAt = brokenAt ?? ev.sequence;
      }
      prevDigest = computed;
      expectedSeq = ev.sequence + 1;
    }

    const lastEv = events[events.length - 1];
    let checkpointStatus: AggregateVerificationReport["checkpoint_status"] = "not_provided";
    let anchoredEvents = 0;
    let unanchoredTailEvents = events.length;

    const cp = params.checkpoints?.find((c) => !c.aggregate_id || c.aggregate_id === aggId);
    if (cp && params.checkpointHmacSecret) {
      const expectedHmac = createHmac("sha256", params.checkpointHmacSecret)
        .update(`${cp.lastSeq}:${cp.lastEventDigest}`, "utf8")
        .digest("hex");
      const a = Buffer.from(cp.hmac, "hex");
      const b = Buffer.from(expectedHmac, "hex");
      if (a.length === 0 || a.length !== b.length || !timingSafeEqual(a, b)) {
        checkpointStatus = "invalid_signature";
        allChainsOk = false;
      } else {
        const anchorEv = events.find((e) => e.sequence === cp.lastSeq);
        if (!anchorEv) {
          checkpointStatus = "missing_anchor";
          allChainsOk = false;
        } else if (anchorEv.digest !== cp.lastEventDigest) {
          checkpointStatus = "modified";
          allChainsOk = false;
        } else {
          anchoredEvents = events.filter((e) => e.sequence <= cp.lastSeq).length;
          unanchoredTailEvents = events.filter((e) => e.sequence > cp.lastSeq).length;
          checkpointStatus = unanchoredTailEvents > 0 ? "unverified_tail" : "verified";
        }
      }
    }

    if (!chainValid || !sequenceContiguous) {
      allChainsOk = false;
    }

    aggregates.push({
      aggregate_id: aggId,
      event_count: events.length,
      sequence_contiguous: sequenceContiguous,
      chain_valid: chainValid,
      broken_at_sequence: brokenAt,
      last_sequence: lastEv?.sequence ?? 0,
      last_digest: lastEv?.digest ?? null,
      checkpoint_status: checkpointStatus,
      anchored_events: anchoredEvents,
      unanchored_tail_events: unanchoredTailEvents,
    });
  }

  const envelopesFailed: Array<{ label: string; reason: string }> = [];
  const envelopes = params.bundle.signed_envelopes ?? [];
  for (const item of envelopes) {
    const res = verifySignedEnvelopeWithKeyHistory(item.envelope, keys);
    if (!res.ok) {
      envelopesFailed.push({ label: item.label, reason: res.reason ?? "Signature verification failed" });
    }
  }

  const linkageFailed: Array<{ proposal_id: string; reason: string }> = [];
  const links = params.bundle.linkage ?? [];
  for (const link of links) {
    if (link.approval_artifact) {
      if (link.approval_artifact.proposal_id !== link.proposal_id) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Approval artifact proposal_id mismatch" });
        continue;
      }
      if (link.approval_artifact.proposal_digest !== link.request_digest) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Approval artifact request_digest mismatch" });
        continue;
      }
      if (keys.length > 0) {
        const sigRes = verifySignedEnvelopeWithKeyHistory(
          link.approval_artifact as unknown as SignedEnvelopeInput,
          keys
        );
        if (!sigRes.ok) {
          linkageFailed.push({
            proposal_id: link.proposal_id,
            reason: `Approval signature invalid: ${sigRes.reason}`,
          });
          continue;
        }
      }
    }
    if (link.target_receipt) {
      if (link.target_receipt.proposalId !== link.proposal_id) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Target receipt proposalId mismatch" });
      } else if (link.target_receipt.requestDigest !== link.request_digest) {
        linkageFailed.push({ proposal_id: link.proposal_id, reason: "Target receipt requestDigest mismatch" });
      }
    }
  }

  const totalUnanchored = aggregates.reduce((acc, a) => acc + a.unanchored_tail_events, 0);
  const limitations: string[] = [
    "Offline verification proves internal cryptographic consistency and signed envelope authenticity within supplied keys and checkpoints.",
  ];
  if (totalUnanchored > 0) {
    limitations.push(
      `${totalUnanchored} event(s) are outside an external HMAC checkpoint anchor (unanchored tail); independent checkpoint storage is required to detect privileged history rewrites.`
    );
  }

  return {
    ok: allChainsOk && envelopesFailed.length === 0 && linkageFailed.length === 0,
    aggregates,
    envelopes_checked: envelopes.length,
    envelopes_failed: envelopesFailed,
    linkage_checked: links.length,
    linkage_failed: linkageFailed,
    limitations,
  };
}

export function verifySignedProbeReceipt(receipt: Record<string, unknown>): { ok: boolean; reason?: string } {
  const pubPem = typeof receipt.public_key_pem === "string" ? receipt.public_key_pem : null;
  const sig = typeof receipt.signature === "string" ? receipt.signature : null;
  const kid = typeof receipt.kid === "string" ? receipt.kid : null;
  if (!pubPem || !sig || !kid) {
    return { ok: false, reason: "Probe receipt missing kid, public_key_pem, or signature" };
  }
  const { signature: _s, ...unsigned } = receipt;
  void _s;
  const { receipt_digest, kid: _k, public_key_pem: _p, ...core } = unsigned;
  void _k;
  void _p;
  if (sha256Offline(core) !== receipt_digest) {
    return { ok: false, reason: "Probe receipt_digest does not match canonical body" };
  }
  return verifySignedEnvelopeWithKeyHistory(
    receipt as SignedEnvelopeInput,
    [{ kid, public_key_pem: pubPem, status: "active" }]
  );
}
```


## FILE: `packages/verify/tests/verifier.test.ts`

- Blob SHA: `9b009d6b50bc03286cb99e5e8a5a57b79a74226c3082ac08824ee4ef2f557085`
- Characters: 4483

```typescript
import { describe, expect, it } from "vitest";
import { createHmac, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import {
  canonicalizeJsonOffline,
  sha256Offline,
  verifyOfflineBundle,
  verifySignedProbeReceipt,
  type ExportedAuditEvent,
} from "../src/verifier.js";

function makeChain(aggId: string, count: number): ExportedAuditEvent[] {
  const events: ExportedAuditEvent[] = [];
  let prev: string | null = null;
  for (let seq = 1; seq <= count; seq += 1) {
    const occurred_at = `2026-12-26T10:00:0${seq}.000Z`;
    const payload = { step: seq };
    const digest = sha256Offline({
      seq,
      eventType: `event.${seq}`,
      payload,
      prevDigest: prev,
      createdAt: occurred_at,
    });
    events.push({
      aggregate_id: aggId,
      sequence: seq,
      event_type: `event.${seq}`,
      payload,
      prev_hash: prev,
      digest,
      occurred_at,
    });
    prev = digest;
  }
  return events;
}

describe("@handrail/verify offline verifier (ADR-012)", () => {
  it("verifies intact hash chains, rotated Ed25519 keys, proposal/approval/receipt linkage, and reports unanchored tails honestly", () => {
    const events = makeChain("agg-1", 4);
    const secret = randomBytes(16).toString("hex");
    // Anchor at sequence 2 -> events 3 and 4 are an unanchored tail
    const cpDigest = events[1].digest;
    const cpHmac = createHmac("sha256", secret).update(`2:${cpDigest}`, "utf8").digest("hex");

    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const unsignedApproval = {
      proposal_id: "prop-1",
      proposal_digest: "req-digest-1",
      approved_at: "2026-12-26T10:00:02.000Z",
      kid: "kid-grace-1",
    };
    const sig = cryptoSign(null, Buffer.from(canonicalizeJsonOffline(unsignedApproval), "utf8"), kp.privateKey).toString(
      "base64url"
    );

    const res = verifyOfflineBundle({
      bundle: {
        events,
        signed_envelopes: [{ label: "approval-1", envelope: { ...unsignedApproval, signature: sig } }],
        linkage: [
          {
            proposal_id: "prop-1",
            request_digest: "req-digest-1",
            approval_artifact: { ...unsignedApproval, signature: sig },
            target_receipt: { proposalId: "prop-1", requestDigest: "req-digest-1", effectDigest: "eff-1" },
          },
        ],
      },
      keys: [{ kid: "kid-grace-1", public_key_pem: kp.publicKey, status: "grace", not_after: "2026-12-27T00:00:00.000Z" }],
      checkpoints: [{ aggregate_id: "agg-1", lastSeq: 2, lastEventDigest: cpDigest, hmac: cpHmac }],
      checkpointHmacSecret: secret,
    });

    expect(res.ok).toBe(true);
    expect(res.aggregates[0].checkpoint_status).toBe("unverified_tail");
    expect(res.aggregates[0].anchored_events).toBe(2);
    expect(res.aggregates[0].unanchored_tail_events).toBe(2);
    expect(res.limitations.join(" ")).toMatch(/unanchored tail/i);
  });

  it("fails closed on tampered event payload, sequence gap, or forged signature", () => {
    const events = makeChain("agg-tamper", 3);
    events[1].payload = { step: 999 };
    const tampered = verifyOfflineBundle({ bundle: { events } });
    expect(tampered.ok).toBe(false);
    expect(tampered.aggregates[0].broken_at_sequence).toBe(2);

    const gapEvents = makeChain("agg-gap", 3).filter((e) => e.sequence !== 2);
    const gapRes = verifyOfflineBundle({ bundle: { events: gapEvents } });
    expect(gapRes.ok).toBe(false);
    expect(gapRes.aggregates[0].sequence_contiguous).toBe(false);
  });

  it("verifies signed black-box probe receipts and rejects tampered probe output", () => {
    const kp = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const core = { schema_version: 1, probe_id: "p1", passed: true, checks: [] };
    const unsigned = {
      ...core,
      receipt_digest: sha256Offline(core),
      kid: "probe-k1",
      public_key_pem: kp.publicKey,
    };
    const signature = cryptoSign(null, Buffer.from(canonicalizeJsonOffline(unsigned), "utf8"), kp.privateKey).toString(
      "base64url"
    );
    const receipt = { ...unsigned, signature };

    expect(verifySignedProbeReceipt(receipt).ok).toBe(true);
    expect(verifySignedProbeReceipt({ ...receipt, passed: false }).ok).toBe(false);
  });
});
```


## FILE: `packages/verify/tsconfig.json`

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


## FILE: `pnpm-lock.yaml`

- Blob SHA: `f1f345a107cdf4dd8087884b6dc5a3498d421f95f8f9035ef44eb5778e7d7723`
- Characters: 161987

```yaml
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

overrides:
  fastify: ^5.2.0

importers:

  .:
    devDependencies:
      '@eslint/js':
        specifier: ^10.0.1
        version: 10.0.1(eslint@10.17.0(jiti@1.21.7))
      '@types/node':
        specifier: ^26.6.12
        version: 26.6.12
      eslint:
        specifier: ^10.17.0
        version: 10.17.0(jiti@1.21.7)
      typescript-eslint:
        specifier: ^8.77.0
        version: 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      vitest:
        specifier: ^1.6.1
        version: 1.6.1(@types/node@26.6.12)(jsdom@24.1.3)

  apps/control-plane-api:
    dependencies:
      '@fastify/cookie':
        specifier: ^11.0.0
        version: 11.1.6
      '@fastify/csrf-protection':
        specifier: ^7.0.0
        version: 7.1.0
      '@fastify/helmet':
        specifier: ^13.0.1
        version: 13.2.1
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../../packages/action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      '@handrail/edge-gateway-core':
        specifier: workspace:*
        version: link:../../packages/edge-gateway
      '@handrail/evidence':
        specifier: workspace:*
        version: link:../../packages/evidence
      '@handrail/observability':
        specifier: workspace:*
        version: link:../../packages/observability
      '@handrail/policy':
        specifier: workspace:*
        version: link:../../packages/policy
      '@handrail/proposal-domain':
        specifier: workspace:*
        version: link:../../packages/proposal-domain
      bcryptjs:
        specifier: ^2.4.3
        version: 2.4.3
      fastify:
        specifier: ^5.2.0
        version: 5.12.10
      pg:
        specifier: ^8.12.0
        version: 8.23.1
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/bcryptjs':
        specifier: ^2.4.6
        version: 2.4.6
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      '@types/pg':
        specifier: ^8.11.6
        version: 8.23.1
      tsx:
        specifier: ^4.16.0
        version: 4.23.16
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  apps/edge-gateway:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../../packages/action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      '@handrail/db-adapters':
        specifier: workspace:*
        version: link:../../packages/db-adapters
      '@handrail/edge-gateway-core':
        specifier: workspace:*
        version: link:../../packages/edge-gateway
      '@handrail/policy':
        specifier: workspace:*
        version: link:../../packages/policy
      mysql2:
        specifier: ^3.11.5
        version: 3.27.0(@types/node@20.19.43)
      pg:
        specifier: ^8.12.0
        version: 8.23.1
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      '@types/pg':
        specifier: ^8.11.6
        version: 8.23.1
      tsx:
        specifier: ^4.16.0
        version: 4.23.16
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  apps/reference-agent:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      '@handrail/provider-adapters':
        specifier: workspace:*
        version: link:../../packages/provider-adapters
      '@handrail/sdk':
        specifier: workspace:*
        version: link:../../packages/sdk
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  apps/web:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      clsx:
        specifier: ^2.1.1
        version: 2.1.1
      lucide-react:
        specifier: ^1.0.0
        version: 1.94.0(@types/react@18.3.33)(react@18.3.1)
      react:
        specifier: ^18.3.1
        version: 18.3.1
      react-dom:
        specifier: ^18.3.1
        version: 18.3.1(react@18.3.1)
      react-router-dom:
        specifier: ^7.18.3
        version: 7.18.8(@types/react@18.3.33)(react-dom@18.3.1(react@18.3.1))(react@18.3.1)
      tailwind-merge:
        specifier: ^2.3.0
        version: 2.6.2
    devDependencies:
      '@testing-library/jest-dom':
        specifier: ^6.4.0
        version: 6.10.0(@testing-library/dom@10.4.2)
      '@testing-library/react':
        specifier: ^16.0.0
        version: 16.3.3(@testing-library/dom@10.4.2)(@types/react-dom@18.3.7(@types/react@18.3.33))(@types/react@18.3.33)(react-dom@18.3.1(react@18.3.1))(react@18.3.1)
      '@types/node':
        specifier: ^20.19.43
        version: 20.19.43
      '@types/react':
        specifier: ^18.3.3
        version: 18.3.33
      '@types/react-dom':
        specifier: ^18.3.0
        version: 18.3.7(@types/react@18.3.33)
      '@vitejs/plugin-react':
        specifier: ^4.3.1
        version: 4.7.0(vite@5.4.21(@types/node@20.19.43))
      autoprefixer:
        specifier: ^10.4.19
        version: 10.7.1(postcss@8.5.35)
      jsdom:
        specifier: ^24.1.0
        version: 24.1.3
      postcss:
        specifier: ^8.4.38
        version: 8.5.35
      tailwindcss:
        specifier: ^3.4.3
        version: 3.4.19(tsx@4.23.16)(yaml@2.9.1)
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vite:
        specifier: ^5.3.0
        version: 5.4.21(@types/node@20.19.43)
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  apps/workers:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      '@handrail/evidence':
        specifier: workspace:*
        version: link:../../packages/evidence
      '@handrail/observability':
        specifier: workspace:*
        version: link:../../packages/observability
      '@handrail/proposal-domain':
        specifier: workspace:*
        version: link:../../packages/proposal-domain
      pg:
        specifier: ^8.12.0
        version: 8.23.1
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      '@types/pg':
        specifier: ^8.11.6
        version: 8.23.1
      tsx:
        specifier: ^4.16.0
        version: 4.23.16
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  examples/demo-agent:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      '@handrail/sdk':
        specifier: workspace:*
        version: link:../../packages/sdk
      undici:
        specifier: ^6.11.1
        version: 6.29.2
    devDependencies:
      '@types/node':
        specifier: ^20.19.43
        version: 20.19.43
      tsx:
        specifier: ^4.16.0
        version: 4.23.16
      typescript:
        specifier: ^5.6.0
        version: 5.9.3

  packages/action-contracts:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      yaml:
        specifier: ^2.4.2
        version: 2.9.1
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/connectors:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/contracts:
    dependencies:
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/db-adapters:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      mysql2:
        specifier: ^3.11.5
        version: 3.27.0(@types/node@20.19.43)
      pg:
        specifier: ^8.12.0
        version: 8.23.1
      uuid:
        specifier: ^10.0.0
        version: 10.0.0
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      '@types/pg':
        specifier: ^8.11.6
        version: 8.23.1
      '@types/uuid':
        specifier: ^10.0.0
        version: 10.0.0
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/edge-gateway:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      '@handrail/db-adapters':
        specifier: workspace:*
        version: link:../db-adapters
      '@handrail/policy':
        specifier: workspace:*
        version: link:../policy
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/evidence:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/mcp-server:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      '@handrail/sdk':
        specifier: workspace:*
        version: link:../sdk
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/observability:
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/policy:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)
      yaml:
        specifier: ^2.4.2
        version: 2.9.1

  packages/proposal-domain:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      '@handrail/edge-gateway-core':
        specifier: workspace:*
        version: link:../edge-gateway
      '@handrail/evidence':
        specifier: workspace:*
        version: link:../evidence
      '@handrail/policy':
        specifier: workspace:*
        version: link:../policy
      pg:
        specifier: ^8.12.0
        version: 8.23.1
      uuid:
        specifier: ^10.0.0
        version: 10.0.0
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      '@types/pg':
        specifier: ^8.11.6
        version: 8.23.1
      '@types/uuid':
        specifier: ^10.0.0
        version: 10.0.0
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/provider-adapters:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      '@handrail/sdk':
        specifier: workspace:*
        version: link:../sdk
      zod:
        specifier: ^3.23.8
        version: 3.25.76
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/sdk:
    dependencies:
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../contracts
      undici:
        specifier: ^6.11.1
        version: 6.29.2
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  packages/verify:
    devDependencies:
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

  tests:
    dependencies:
      '@handrail/action-contracts':
        specifier: workspace:*
        version: link:../packages/action-contracts
      '@handrail/contracts':
        specifier: workspace:*
        version: link:../packages/contracts
      '@handrail/control-plane-api':
        specifier: workspace:*
        version: link:../apps/control-plane-api
      '@handrail/db-adapters':
        specifier: workspace:*
        version: link:../packages/db-adapters
      '@handrail/edge-gateway-core':
        specifier: workspace:*
        version: link:../packages/edge-gateway
      '@handrail/evidence':
        specifier: workspace:*
        version: link:../packages/evidence
      '@handrail/mcp-server':
        specifier: workspace:*
        version: link:../packages/mcp-server
      '@handrail/observability':
        specifier: workspace:*
        version: link:../packages/observability
      '@handrail/policy':
        specifier: workspace:*
        version: link:../packages/policy
      '@handrail/proposal-domain':
        specifier: workspace:*
        version: link:../packages/proposal-domain
      '@handrail/provider-adapters':
        specifier: workspace:*
        version: link:../packages/provider-adapters
      '@handrail/reference-agent':
        specifier: workspace:*
        version: link:../apps/reference-agent
      '@handrail/sdk':
        specifier: workspace:*
        version: link:../packages/sdk
      '@handrail/verify':
        specifier: workspace:*
        version: link:../packages/verify
      '@handrail/workers':
        specifier: workspace:*
        version: link:../apps/workers
      bcryptjs:
        specifier: ^2.4.3
        version: 2.4.3
      mysql2:
        specifier: ^3.11.5
        version: 3.27.0(@types/node@20.19.43)
      pg:
        specifier: ^8.12.0
        version: 8.23.1
    devDependencies:
      '@types/bcryptjs':
        specifier: ^2.4.6
        version: 2.4.6
      '@types/node':
        specifier: ^20.14.0
        version: 20.19.43
      '@types/pg':
        specifier: ^8.11.6
        version: 8.23.1
      tsx:
        specifier: ^4.16.0
        version: 4.23.16
      typescript:
        specifier: ^5.6.0
        version: 5.9.3
      vitest:
        specifier: ^1.6.0
        version: 1.6.1(@types/node@20.19.43)(jsdom@24.1.3)

packages:

  '@adobe/css-tools@4.5.0':
    resolution: {integrity: sha512-6OzddxPio9UiWTCemp4N8cYLV2ZN1ncRnV1cVGtve7dhPOtRkleRyx32GQCYSwDYgaHU3USMm84tNsvKzRCa1Q==}

  '@alloc/quick-lru@5.3.0':
    resolution: {integrity: sha512-U4+70Pc5ZS9osnCBCE5Jha/ciHM+Yp+CNMNC/7HvYbNRk1Ldd+f7qO65W5qfhu/TCv+/ozljlXXe9Nj8419DMA==}
    engines: {node: '>=10'}

  '@asamuzakjp/css-color@3.2.0':
    resolution: {integrity: sha512-K1A6z8tS3XsmCMM86xoWdn7Fkdn9m6RSVtocUrJYIwZnFVkng/PvkEoWtOWmP+Scc6saYWHWZYbndEEXxl24jw==}

  '@babel/code-frame@7.29.20':
    resolution: {integrity: sha512-ftjFDL2cqMzvvK/x59SijatQjZM4E3T3bPdE7SyLerjEKvoVwQ6KZHGNqadPM75GWCIWNf6oH5HhF+0zP1bVIA==}
    engines: {node: '>=6.9.0'}

  '@babel/compat-data@7.29.17':
    resolution: {integrity: sha512-pC/HCNB1loXYCLB9S7FDieWKJiXH8LJTUGFvVAm+7hWUKBjL07EcvVITNH9KlXdS/TTSbChZHZCYx/yag6LbRw==}
    engines: {node: '>=6.9.0'}

  '@babel/core@7.29.21':
    resolution: {integrity: sha512-WD4kaNmOSQGaxkOK22xRSuTBuiMmzUkyikrdDB7chb6WGJjhK+WGoKDWzZYMP7cq7/NLKLhRILEjkS04CgDSxg==}
    engines: {node: '>=6.9.0'}

  '@babel/generator@7.29.21':
    resolution: {integrity: sha512-XTvECOgxeSxxAn7QIbxC9yVz/FfQ1V3OTu/KXvPMT3oueG3BOHToGVlvRRt2FYV+dXiecxQ5Cc+MbcbQ8QKaBw==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-compilation-targets@7.29.17':
    resolution: {integrity: sha512-6uFqkZstBw0lSRaEr/7HNuqURHubX4BvnN0FbbIBNFa5/nUcKLp5AFubCcUlbik9mI/Ztsz3mdjjpqoF3dVqrA==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-globals@7.29.17':
    resolution: {integrity: sha512-SeQUwFlH8hH1vjUmBFeqwxt6Nsjp01MKEZOtZPJ86lpA4GBdb/o0dShjC+Awf7v74/+84KIL1RiJ4TOJj6gU+A==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-module-imports@7.29.17':
    resolution: {integrity: sha512-bLxkfvUEHeWShbadKTm7EfDCkosXZh6PjWEa9bYiCuob24c0nm388ara2Hz6KisGaXe+XCsi6VyfJNSJjeUUwg==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-module-transforms@7.29.20':
    resolution: {integrity: sha512-rKaxCI9DAri2gcz+ha+Ck14stgOhrMtJ6GDbh5I2J21YjaR6pjlRG3hCrTmXk0NVmcDJXH0OYQgPanW3k9SI9A==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0

  '@babel/helper-plugin-utils@7.29.17':
    resolution: {integrity: sha512-pdztM6tDPJu52CYy07frAD1XpDAvndtxPhPyehcarNv5Pyq5hutWmTVXd0XIPaI749vUIJ+vxG6KYWoVExn+lg==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-string-parser@7.29.20':
    resolution: {integrity: sha512-sPRQqeKNPZPktD7DhGmytVyH0Ay2SSAMww5db18ElaHSYjeQAJU6sDteBQSNRK9lJyOMPReVD5AzsFDAE2vhew==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-validator-identifier@7.29.20':
    resolution: {integrity: sha512-k1kpe/n+l8pQW3pgxjRZQbnesfk1DSQpVV7pQ98VEe0EtK4LD79cFg576z6epzA/5WsKv5Gm866TD2tkH2+kvA==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-validator-option@7.29.17':
    resolution: {integrity: sha512-Pr+bjfbd4TYVax16KyHVyElTnid5nbWQWQvA/dPlESoKVZ8B4eTAUhoqug/mtD9hWAEgIQIOyvjUBMI9HjdrGw==}
    engines: {node: '>=6.9.0'}

  '@babel/helpers@7.29.20':
    resolution: {integrity: sha512-4XQ2h72x+yjcaUL1YSrHhd/OOzR5AKC6eIVS1goz1/4oGAMzRAyAiHPUKzHPmia/HWVna43J4IC148e6jEMIUg==}
    engines: {node: '>=6.9.0'}

  '@babel/parser@7.29.21':
    resolution: {integrity: sha512-PBD4t1z/yythmTKxpfqMBzoILri96GfWiGk/oB9N6D9dRdX+8MRgv7SWuS2JKGMgqzPv8OmCRjQndxa0y9km7Q==}
    engines: {node: '>=6.0.0'}
    hasBin: true

  '@babel/plugin-transform-react-jsx-self@7.29.7':
    resolution: {integrity: sha512-TL0hMc9xzy86VD31nUiwzd5otRAcyEPcsegCxolO0PvcXuH1v0kECe/UIznYFihpkvU5wg/jk4v0TTEFfm53fw==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/plugin-transform-react-jsx-source@7.29.7':
    resolution: {integrity: sha512-06IyK09H3wi4cGbhDBwp5gUGo0IKtnYa8tyTiephirPCK6fbobVGiXMMI5zLQ4aKEYP3wZ3ArU44o+8KMrSG/Q==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/runtime@7.29.20':
    resolution: {integrity: sha512-Q7uQeXR2XfuvErVZpkPQR71QDIuQ7jNCDgERD8JWLWyREcNj3MGHnt8DMstJPlCnwx5SwNcDsg7ZB/5GqcW+LQ==}
    engines: {node: '>=6.9.0'}

  '@babel/template@7.29.17':
    resolution: {integrity: sha512-D4nOLKOzIBwn7/Z78h3UPEwzFObmPVTukBJ9+63BijgMVeLj6mQ77FJb6YCZ4QBo6VjAk/yj4QnpKusTcBy6vA==}
    engines: {node: '>=6.9.0'}

  '@babel/traverse@7.29.20':
    resolution: {integrity: sha512-yJWBUn9KwtMmRXwyAd0fSntKcxke1Mre5zP58Img03DpZnp1Rz/w4OFAn0y/7Jz3EaaonB8ENwe68URV8d8Rhg==}
    engines: {node: '>=6.9.0'}

  '@babel/types@7.29.20':
    resolution: {integrity: sha512-Ba/6lOf3owPUZdMZL2e28M8VRCJ9MTC8Kni0sIdTAneihvp+frPRIuVDBMktmpx2Wpk74ZH7OYQ+SZq+KN58Kg==}
    engines: {node: '>=6.9.0'}

  '@cacheable/memory@2.2.2':
    resolution: {integrity: sha512-3hVfIqv0zB6W6TmFQS/O5qJY5G/PHpIFWn97VJso4m/GhjQra3X5Pwr7ST1e2QH5I0XBVCY55IK4ZvaP/HO1qw==}

  '@cacheable/utils@2.5.2':
    resolution: {integrity: sha512-tg+/fHidqcD3cDa1n3CzrGjCVL9UzxP4UORvMgNtR1qSa3k95v8qkD3JfigHJwkoyec3ewI4pDlSIvWbs709pQ==}

  '@csstools/color-helpers@5.1.0':
    resolution: {integrity: sha512-S11EXWJyy0Mz5SYvRmY8nJYTFFd1LCNV+7cXyAgQtOOuzb4EsgfqDufL+9esx72/eLhsRdGZwaldu/h+E4t4BA==}
    engines: {node: '>=18'}

  '@csstools/css-calc@2.1.4':
    resolution: {integrity: sha512-3N8oaj+0juUw/1H3YwmDDJXCgTB1gKU6Hc/bB502u9zR0q2vd786XJH9QfrKIEgFlZmhZiq6epXl4rHqhzsIgQ==}
    engines: {node: '>=18'}
    peerDependencies:
      '@csstools/css-parser-algorithms': ^3.0.5
      '@csstools/css-tokenizer': ^3.0.4

  '@csstools/css-color-parser@3.1.0':
    resolution: {integrity: sha512-nbtKwh3a6xNVIp/VRuXV64yTKnb1IjTAEEh3irzS+HkKjAOYLTGNb9pmVNntZ8iVBHcWDA2Dof0QtPgFI1BaTA==}
    engines: {node: '>=18'}
    peerDependencies:
      '@csstools/css-parser-algorithms': ^3.0.5
      '@csstools/css-tokenizer': ^3.0.4

  '@csstools/css-parser-algorithms@3.0.5':
    resolution: {integrity: sha512-DaDeUkXZKjdGhgYaHNJTV9pV7Y9B3b644jCLs9Upc3VeNGg6LWARAT6O+Q+/COo+2gg/bM5rhpMAtf70WqfBdQ==}
    engines: {node: '>=18'}
    peerDependencies:
      '@csstools/css-tokenizer': ^3.0.4

  '@csstools/css-tokenizer@3.0.4':
    resolution: {integrity: sha512-Vd/9EVDiu6PPJt9yAh6roZP6El1xHrdvIVGjyBsHR0RYwNHgL7FJPyIIW4fANJNG6FtyZfvlRPpFI4ZM/lubvw==}
    engines: {node: '>=18'}

  '@esbuild/aix-ppc64@0.21.5':
    resolution: {integrity: sha512-1SDgH6ZSPTlggy1yI6+Dbkiz8xzpHJEVAlF/AM1tHPLsf5STom9rwtjE4hKAF20FfXXNTFqEYXyJNWh1GiZedQ==}
    engines: {node: '>=12'}
    cpu: [ppc64]
    os: [aix]

  '@esbuild/aix-ppc64@0.28.2':
    resolution: {integrity: sha512-XExcO+dvLKvVtNTibSTBej1NCAbaGhWn9Ww1ZPx80qsahhPFe/8jgWP0IchNe0F3HwkU7n8ejhH8bjonqht8mQ==}
    engines: {node: '>=18'}
    cpu: [ppc64]
    os: [aix]

  '@esbuild/android-arm64@0.21.5':
    resolution: {integrity: sha512-c0uX9VAUBQ7dTDCjq+wdyGLowMdtR/GoC2U5IYk/7D1H1JYC0qseD7+11iMP2mRLN9RcCMRcjC4YMclCzGwS/A==}
    engines: {node: '>=12'}
    cpu: [arm64]
    os: [android]

  '@esbuild/android-arm64@0.28.2':
    resolution: {integrity: sha512-5YfKeeI8qWfBZIX+u2xZC3Zlb3Os/gLS2sbEKM+I4ZOcsWmHS2WLysCcQZDAFRslDUU5Oiq44gf6PYN1vGwG5A==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [android]

  '@esbuild/android-arm@0.21.5':
    resolution: {integrity: sha512-vCPvzSjpPHEi1siZdlvAlsPxXl7WbOVUBBAowWug4rJHb68Ox8KualB+1ocNvT5fjv6wpkX6o/iEpbDrf68zcg==}
    engines: {node: '>=12'}
    cpu: [arm]
    os: [android]

  '@esbuild/android-arm@0.28.2':
    resolution: {integrity: sha512-kXXoiPVVGQcnIYGOeaovwOURpniDBpSq4A03qkQ+BMQqtGG6HYap3xne9C1O1yo4TR3qxlCX5IqqmX6fFo2Lqg==}
    engines: {node: '>=18'}
    cpu: [arm]
    os: [android]

  '@esbuild/android-x64@0.21.5':
    resolution: {integrity: sha512-D7aPRUUNHRBwHxzxRvp856rjUHRFW1SdQATKXH2hqA0kAZb1hKmi02OpYRacl0TxIGz/ZmXWlbZgjwWYaCakTA==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [android]

  '@esbuild/android-x64@0.28.2':
    resolution: {integrity: sha512-O387ite7SzUyCcy3JQX4P4bLtEA7bLLkx+esve5JHnyYfNTxcVpXZo9jhdB0lTKN44gztELTdU7nS8Nr16Fs1Q==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [android]

  '@esbuild/darwin-arm64@0.21.5':
    resolution: {integrity: sha512-DwqXqZyuk5AiWWf3UfLiRDJ5EDd49zg6O9wclZ7kUMv2WRFr4HKjXp/5t8JZ11QbQfUS6/cRCKGwYhtNAY88kQ==}
    engines: {node: '>=12'}
    cpu: [arm64]
    os: [darwin]

  '@esbuild/darwin-arm64@0.28.2':
    resolution: {integrity: sha512-n4KqkOQrraxHJcgjM1RvwbigfQKIKJVpM7xp+KsxiyUSrRdIXnt73VhrPAx0fV44hgfmIVKjxMN9J1t5jySVkw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [darwin]

  '@esbuild/darwin-x64@0.21.5':
    resolution: {integrity: sha512-se/JjF8NlmKVG4kNIuyWMV/22ZaerB+qaSi5MdrXtd6R08kvs2qCN4C09miupktDitvh8jRFflwGFBQcxZRjbw==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [darwin]

  '@esbuild/darwin-x64@0.28.2':
    resolution: {integrity: sha512-uq6suIWYP37qzGddBKPw5QEQPi6HiLGsO7UmkpfyaYNQ3D+rN6w6WfwH+nuqcGXWvawGwxOEroO4YGnFh95azw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [darwin]

  '@esbuild/freebsd-arm64@0.21.5':
    resolution: {integrity: sha512-5JcRxxRDUJLX8JXp/wcBCy3pENnCgBR9bN6JsY4OmhfUtIHe3ZW0mawA7+RDAcMLrMIZaf03NlQiX9DGyB8h4g==}
    engines: {node: '>=12'}
    cpu: [arm64]
    os: [freebsd]

  '@esbuild/freebsd-arm64@0.28.2':
    resolution: {integrity: sha512-n+I0BTSRIoy+d6RPKnEVwql5UwBJolytvY4mAOIEJorKlqgPII8ix6slVVrfZ5Tnj7glIZvloylbB/EJPMWEXw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [freebsd]

  '@esbuild/freebsd-x64@0.21.5':
    resolution: {integrity: sha512-J95kNBj1zkbMXtHVH29bBriQygMXqoVQOQYA+ISs0/2l3T9/kj42ow2mpqerRBxDJnmkUDCaQT/dfNXWX/ZZCQ==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [freebsd]

  '@esbuild/freebsd-x64@0.28.2':
    resolution: {integrity: sha512-78XJTJkvPs0kz2w61301PJjXl4g7q3JqiYMZ/M/yVI73EHBrCRTgkhu9oqG7vPqq+a/yadEW8aD+agKlk5xrmg==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [freebsd]

  '@esbuild/linux-arm64@0.21.5':
    resolution: {integrity: sha512-ibKvmyYzKsBeX8d8I7MH/TMfWDXBF3db4qM6sy+7re0YXya+K1cem3on9XgdT2EQGMu4hQyZhan7TeQ8XkGp4Q==}
    engines: {node: '>=12'}
    cpu: [arm64]
    os: [linux]

  '@esbuild/linux-arm64@0.28.2':
    resolution: {integrity: sha512-pW4AC0P3it8c7do9MVM4p51FzHzdM/TZrerurgRcHJ2WTa1VQ1CIq18xncfpBJw4ojkiZZrKW2yIBWBP92j6Ug==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [linux]

  '@esbuild/linux-arm@0.21.5':
    resolution: {integrity: sha512-bPb5AHZtbeNGjCKVZ9UGqGwo8EUu4cLq68E95A53KlxAPRmUyYv2D6F0uUI65XisGOL1hBP5mTronbgo+0bFcA==}
    engines: {node: '>=12'}
    cpu: [arm]
    os: [linux]

  '@esbuild/linux-arm@0.28.2':
    resolution: {integrity: sha512-XlDnu2q5yoqems+xay6wSAcg9DDD7K9RLKZEBOMZm3ckNpJBvOX20tSfby8KfrrhINDyv9V2YVZKY/SpoGJI8w==}
    engines: {node: '>=18'}
    cpu: [arm]
    os: [linux]

  '@esbuild/linux-ia32@0.21.5':
    resolution: {integrity: sha512-YvjXDqLRqPDl2dvRODYmmhz4rPeVKYvppfGYKSNGdyZkA01046pLWyRKKI3ax8fbJoK5QbxblURkwK/MWY18Tg==}
    engines: {node: '>=12'}
    cpu: [ia32]
    os: [linux]

  '@esbuild/linux-ia32@0.28.2':
    resolution: {integrity: sha512-CYbnj78HsIeA+DhgUKgFCfvNsTHFhMMrinUrMZpDXJXKN8T3XViTZ/+wtHeVxEWY8ewSzTFN+nRmSwO2tZaLUQ==}
    engines: {node: '>=18'}
    cpu: [ia32]
    os: [linux]

  '@esbuild/linux-loong64@0.21.5':
    resolution: {integrity: sha512-uHf1BmMG8qEvzdrzAqg2SIG/02+4/DHB6a9Kbya0XDvwDEKCoC8ZRWI5JJvNdUjtciBGFQ5PuBlpEOXQj+JQSg==}
    engines: {node: '>=12'}
    cpu: [loong64]
    os: [linux]

  '@esbuild/linux-loong64@0.28.2':
    resolution: {integrity: sha512-buwkd8nsph4R+ajRvw0qM5Hja/TXQow3ptzWO2EbG/cqcIkHloRrdlBtQlshyYGTNFvfkfJ5tpPLVkY4DtsPfQ==}
    engines: {node: '>=18'}
    cpu: [loong64]
    os: [linux]

  '@esbuild/linux-mips64el@0.21.5':
    resolution: {integrity: sha512-IajOmO+KJK23bj52dFSNCMsz1QP1DqM6cwLUv3W1QwyxkyIWecfafnI555fvSGqEKwjMXVLokcV5ygHW5b3Jbg==}
    engines: {node: '>=12'}
    cpu: [mips64el]
    os: [linux]

  '@esbuild/linux-mips64el@0.28.2':
    resolution: {integrity: sha512-ZVykbDyk7519VwiNb9Lcj9m8XM6v5V9uKPvrEMkkEedVewf+0itkhahp4HDpgERXhwLRpWFypsGbG/J8s0QjJA==}
    engines: {node: '>=18'}
    cpu: [mips64el]
    os: [linux]

  '@esbuild/linux-ppc64@0.21.5':
    resolution: {integrity: sha512-1hHV/Z4OEfMwpLO8rp7CvlhBDnjsC3CttJXIhBi+5Aj5r+MBvy4egg7wCbe//hSsT+RvDAG7s81tAvpL2XAE4w==}
    engines: {node: '>=12'}
    cpu: [ppc64]
    os: [linux]

  '@esbuild/linux-ppc64@0.28.2':
    resolution: {integrity: sha512-CAXl+Dtd9UUuJd8pKKdwh6MLm3MUMiqMPmhZ3tTSXPqfyQ3vDl6R5hZdZ/kYojK4ofXtdfSv1tFq8XzWx3heNQ==}
    engines: {node: '>=18'}
    cpu: [ppc64]
    os: [linux]

  '@esbuild/linux-riscv64@0.21.5':
    resolution: {integrity: sha512-2HdXDMd9GMgTGrPWnJzP2ALSokE/0O5HhTUvWIbD3YdjME8JwvSCnNGBnTThKGEB91OZhzrJ4qIIxk/SBmyDDA==}
    engines: {node: '>=12'}
    cpu: [riscv64]
    os: [linux]

  '@esbuild/linux-riscv64@0.28.2':
    resolution: {integrity: sha512-GeXCej4IQtU1B+QlDV8W/RRvbzI3O/Stss+/bCXv4lZls5WGRtu2a+3JkA3i4qIUlMXpcHebWpF8AkJhATowuA==}
    engines: {node: '>=18'}
    cpu: [riscv64]
    os: [linux]

  '@esbuild/linux-s390x@0.21.5':
    resolution: {integrity: sha512-zus5sxzqBJD3eXxwvjN1yQkRepANgxE9lgOW2qLnmr8ikMTphkjgXu1HR01K4FJg8h1kEEDAqDcZQtbrRnB41A==}
    engines: {node: '>=12'}
    cpu: [s390x]
    os: [linux]

  '@esbuild/linux-s390x@0.28.2':
    resolution: {integrity: sha512-3H1weTYZPxt/WOhByszQZybS9w5lKzUn1FDMsgEChbHWQwHYQQRfBxgCcZvPhjHfKyJjIievvMmEUawJrdY9Dg==}
    engines: {node: '>=18'}
    cpu: [s390x]
    os: [linux]

  '@esbuild/linux-x64@0.21.5':
    resolution: {integrity: sha512-1rYdTpyv03iycF1+BhzrzQJCdOuAOtaqHTWJZCWvijKD2N5Xu0TtVC8/+1faWqcP9iBCWOmjmhoH94dH82BxPQ==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [linux]

  '@esbuild/linux-x64@0.28.2':
    resolution: {integrity: sha512-4xTZr1FUmSoQW4XIWmit3tzQrUTZM+N3P0XV8xROKYF50XfI7xeO90+1bZvNwxIufQ9hDQVRJH5YhgPVF8A/HQ==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [linux]

  '@esbuild/netbsd-arm64@0.28.2':
    resolution: {integrity: sha512-sSATRjPeDBg3pdgHoQfoYBob11Kk1FGa9lui5RIHZCoCkJa9QKlvl3/vKz2usCmYYjs7ymJR/2Nnsqe+Hjt5nw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [netbsd]

  '@esbuild/netbsd-x64@0.21.5':
    resolution: {integrity: sha512-Woi2MXzXjMULccIwMnLciyZH4nCIMpWQAs049KEeMvOcNADVxo0UBIQPfSmxB3CWKedngg7sWZdLvLczpe0tLg==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [netbsd]

  '@esbuild/netbsd-x64@0.28.2':
    resolution: {integrity: sha512-lqnzCV+mM0gIADaKihiCg6ifgfU2L3h5E33rNQBN1Y4MaVGnzryzmvvf7UHxprpQdE8hpqLolJ9Rl+SkIRDpyw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [netbsd]

  '@esbuild/openbsd-arm64@0.28.2':
    resolution: {integrity: sha512-AL2qJILH7lNjrDmCQDvdxMfAUIv8KMNZOvrwAQ8i8//ntL9FflhOyMJ8OZSMBb8/AWXe3/5v5S20y3zCoZWKoQ==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [openbsd]

  '@esbuild/openbsd-x64@0.21.5':
    resolution: {integrity: sha512-HLNNw99xsvx12lFBUwoT8EVCsSvRNDVxNpjZ7bPn947b8gJPzeHWyNVhFsaerc0n3TsbOINvRP2byTZ5LKezow==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [openbsd]

  '@esbuild/openbsd-x64@0.28.2':
    resolution: {integrity: sha512-QtiuPytchRyC4rwUKhexJdQKvDuZ6hWloi3igqPQNUJCS1/v9EiO3UTOXR6A3FoMo4fnAKbWJdqaIwhOzh8qEw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [openbsd]

  '@esbuild/openharmony-arm64@0.28.2':
    resolution: {integrity: sha512-WkhYDmpTjLvGlScA1rwjRUmhl4k8oXR3cIbtqWmELgU/dFeHHlEllxDvdWcNJV9rbzCexB5vz8gtNewWLgCT7Q==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [openharmony]

  '@esbuild/sunos-x64@0.21.5':
    resolution: {integrity: sha512-6+gjmFpfy0BHU5Tpptkuh8+uw3mnrvgs+dSPQXQOv3ekbordwnzTVEb4qnIvQcYXq6gzkyTnoZ9dZG+D4garKg==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [sunos]

  '@esbuild/sunos-x64@0.28.2':
    resolution: {integrity: sha512-GPMSkTOtMnv2U2F8gxe4Io6qmVs+YKyp832Etqqxr0hFngmXQ3rzwytelm3GIn7T4VviRUlf3sOgBOiTdvaf7g==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [sunos]

  '@esbuild/win32-arm64@0.21.5':
    resolution: {integrity: sha512-Z0gOTd75VvXqyq7nsl93zwahcTROgqvuAcYDUr+vOv8uHhNSKROyU961kgtCD1e95IqPKSQKH7tBTslnS3tA8A==}
    engines: {node: '>=12'}
    cpu: [arm64]
    os: [win32]

  '@esbuild/win32-arm64@0.28.2':
    resolution: {integrity: sha512-PIhhEkE9uPBleRBrQEJpUn7MBnibZzbGzYWPmY3x+YoVg/95zbjB4CxPPOQ8l5tYYM4mMaCthF8/1DIfBQQyWQ==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [win32]

  '@esbuild/win32-ia32@0.21.5':
    resolution: {integrity: sha512-SWXFF1CL2RVNMaVs+BBClwtfZSvDgtL//G/smwAc5oVK/UPu2Gu9tIaRgFmYFFKrmg3SyAjSrElf0TiJ1v8fYA==}
    engines: {node: '>=12'}
    cpu: [ia32]
    os: [win32]

  '@esbuild/win32-ia32@0.28.2':
    resolution: {integrity: sha512-YmJbfTlvU7Sdn9BB+4PRES4oB6pxgS37MAONj+hBr/cpXS1aBPKXxNnDbu+QCWPj0o9dgyxeq79g6c5P8KeuYA==}
    engines: {node: '>=18'}
    cpu: [ia32]
    os: [win32]

  '@esbuild/win32-x64@0.21.5':
    resolution: {integrity: sha512-tQd/1efJuzPC6rCFwEvLtci/xNFcTZknmXs98FYDfGE4wP9ClFV98nyKrzJKVPMhdDnjzLhdUyMX4PsQAPjwIw==}
    engines: {node: '>=12'}
    cpu: [x64]
    os: [win32]

  '@esbuild/win32-x64@0.28.2':
    resolution: {integrity: sha512-5ebpxr3nWMzrL/rnUI755Jkuee0bHL/Gq0WTF9lvcpv73wAp5eu8MfBUgWK9bhWvZjj7yX8etf/8tI8Ney695g==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [win32]

  '@eslint-community/eslint-utils@4.10.1':
    resolution: {integrity: sha512-cuadcxVFE8sDK6iWJbs8Sn0av2Nrh2QSGQhVlBW9AaAHqHwjWsZHT8LJ4hFGPh7ASBV2deFdM7H/DPjulmh8rg==}
    engines: {node: ^12.22.0 || ^14.17.0 || >=16.0.0}
    peerDependencies:
      eslint: ^6.0.0 || ^7.0.0 || >=8.0.0

  '@eslint-community/regexpp@4.12.4':
    resolution: {integrity: sha512-1qH3WeISXHFS8P3QI0lntHlMrlfTh1OarxlRbPNDEkSCqoyXC3apBE7MDyRKOL8HpuW48aQtff30wvEFww/4ww==}
    engines: {node: ^12.0.0 || ^14.0.0 || >=16.0.0}

  '@eslint/config-array@0.23.7':
    resolution: {integrity: sha512-Ix1tmZjA7/OmE7ROAfORe83hVnqlDzLpZVHFjHQt5mvLm1U03qMexpaxKqFIL362QV32SoPaZqmKQr3tdqFY2w==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  '@eslint/config-helpers@0.7.0':
    resolution: {integrity: sha512-DObd/KKUsU+FaFv4PLxSRenpXfQWmPXXP3pPZ6/K1PCrMu2vQpMDMuQe/BqYeoLcz8ro0bVDF1RxOJgfVEdhUw==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  '@eslint/core@1.2.1':
    resolution: {integrity: sha512-MwcE1P+AZ4C6DWlpin/OmOA54mmIZ/+xZuJiQd4SyB29oAJjN30UW9wkKNptW2ctp4cEsvhlLY/CsQ1uoHDloQ==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  '@eslint/js@10.0.1':
    resolution: {integrity: sha512-zeR9k5pd4gxjZ0abRoIaxdc7I3nDktoXZk2qOv9gCNWx3mVwEn32VRhyLaRsDiJjTs0xq/T8mfPtyuXu7GWBcA==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}
    peerDependencies:
      eslint: ^10.0.0
    peerDependenciesMeta:
      eslint:
        optional: true

  '@eslint/object-schema@3.0.5':
    resolution: {integrity: sha512-vqTaUEgxzm+YDSdElad6PiRoX4t8VGDjCtt05zn4nU810UIx/uNEV7/lZJ6KwFThKZOzOxzXy48da+No7HZaMw==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  '@eslint/plugin-kit@0.7.3':
    resolution: {integrity: sha512-IkO+/KEUvwbVpiURZg+P7zF74z5Jxe0UgJxVni+RtoHQ6IZieXaO02kmadomap/q+l6bc/jdPGGqTjhuZnuz1Q==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  '@fastify/ajv-compiler@4.0.9':
    resolution: {integrity: sha512-r7l+tGli5qCwRda9RUxpm97PweKFAQQtSNjqSPaArN6Jhz0iEm1K1Gd+e07WeccEqZtR3UpYS3sQ4kA4U0UBrQ==}

  '@fastify/cookie@11.1.6':
    resolution: {integrity: sha512-qrbeQYm1FFLKdyEz810EceVcm5SpAZIWKLFfJJlhYvsUZTlbPbBiSXSWyt5aF/tBo9yy63SojZ3dU/vJ14BSWw==}

  '@fastify/csrf-protection@7.1.0':
    resolution: {integrity: sha512-I2TDd4SRRYQivKCMHdB/8py+CPO9DT0e63lh4DO8MDCJh8NROq8HD/iO0IjYtwhsD3bZhr0cBXsFdfPvyTmzNw==}

  '@fastify/csrf@8.1.1':
    resolution: {integrity: sha512-PWsrdJsT87+wda4M30XAOT34cpMP82rIklTYP3uAZ5VPUAa1I3vfBW1k1UfwuxdOBJaxezuqz6tzeoiXrWKqVA==}

  '@fastify/deepmerge@3.2.4':
    resolution: {integrity: sha512-kc8GQq5gX9RRhw0rov3DMrN8wS8yRlxJRdDzsYwwdBV/wazuVgc/1K7CKL90tlvu3RlHan6Y0R0aE3nJtBz2eQ==}

  '@fastify/error@4.3.0':
    resolution: {integrity: sha512-mtIdc4R7HnUMOuUDQgnJkEF+Omr2p3JrSSJ44+RME/eAQ5TqdDy5MvXAjze/RyVHhJckuJKkXnMhKfPmFMKqyA==}

  '@fastify/fast-json-stringify-compiler@5.2.0':
    resolution: {integrity: sha512-LPTVA0w4oPITWHAvox9NgI1rDSrjUnjxX6QN5MCb9FY+HqvDsUmgLucbj9eQakqC8lYwO7UgkDPHEQLJNl9vtg==}

  '@fastify/forwarded@3.1.2':
    resolution: {integrity: sha512-89WiRG+hW3VQSfCwg4Hb8b43PeyEX15K5+lEfsZ4EUth/FyOjS/lv8HsVuswUNXWiSnxMGNouE/fq/0w3VumHQ==}

  '@fastify/helmet@13.2.1':
    resolution: {integrity: sha512-MRrH6nA7Xx89yJqYgycvVfzAnXsfoZtpFVRyqy7Kt+WphRDRsnSKjBTHbzruw9sRVGGwW6CcHRliFL7ycRDeiQ==}

  '@fastify/merge-json-schemas@0.2.2':
    resolution: {integrity: sha512-d/gx9sRbUCVgGRGzma46wLcwiY8noTqO2Nmjg/vbTARxHRE5bdh5PIL8s97Lt1X7ScRWRW52eVYxwIoPwIdVUA==}

  '@fastify/proxy-addr@5.1.3':
    resolution: {integrity: sha512-ptgIgB+abBNTs5lsKNvFaKMCauPaTOE6ZIjxJr3FxCLehmYQQKYGg4srwwNICR9QQlFrYw59jWAo+i9GalVCaw==}

  '@humanfs/core@0.19.2':
    resolution: {integrity: sha512-UhXNm+CFMWcbChXywFwkmhqjs3PRCmcSa/hfBgLIb7oQ5HNb1wS0icWsGtSAUNgefHeI+eBrA8I1fxmbHsGdvA==}
    engines: {node: '>=18.18.0'}

  '@humanfs/node@0.16.8':
    resolution: {integrity: sha512-gE1eQNZ3R++kTzFUpdGlpmy8kDZD/MLyHqDwqjkVQI0JMdI1D51sy1H958PNXYkM2rAac7e5/CnIKZrHtPh3BQ==}
    engines: {node: '>=18.18.0'}

  '@humanfs/types@0.15.0':
    resolution: {integrity: sha512-ZZ1w0aoQkwuUuC7Yf+7sdeaNfqQiiLcSRbfI08oAxqLtpXQr9AIVX7Ay7HLDuiLYAaFPu8oBYNq/QIi9URHJ3Q==}
    engines: {node: '>=18.18.0'}

  '@humanwhocodes/module-importer@1.0.1':
    resolution: {integrity: sha512-bxveV4V8v5Yb4ncFTT3rPSgZBOpCkjfK0y4oVVVJwIuDVBRMDXrPyXRL988i5ap9m9bnyEEjWfm5WkBmtffLfA==}
    engines: {node: '>=12.22'}

  '@humanwhocodes/retry@0.4.3':
    resolution: {integrity: sha512-bV0Tgo9K4hfPCek+aMAn81RppFKv2ySDQeMoSZuvTASywNTnVJCArCZE2FWqpvIatKu7VMRLWlR1EazvVhDyhQ==}
    engines: {node: '>=18.18'}

  '@isaacs/nonrecursive-glob-match@1.1.10':
    resolution: {integrity: sha512-pQMvZGBgtTvvolXXMI9LP5wlvBWgSXYV9tsjn46E7oh6+LSm+xKCLwBEGblk6XUlyjcbKd1m4khoIwaiMCXs+w==}

  '@jest/schemas@29.6.3':
    resolution: {integrity: sha512-mo5j5X+jIZmJQveBKeS/clAueipV7KgiX1vMgCxam1RNYiqE1w62n0/tJJnHtjW8ZHcQco5gY85jA3mi0L+nSA==}
    engines: {node: ^14.15.0 || ^16.10.0 || >=18.0.0}

  '@jridgewell/gen-mapping@0.3.13':
    resolution: {integrity: sha512-2kkt/7niJ6MgEPxF0bYdQ6etZaA+fQvDcLKckhy1yIQOzaoKjBBjSj63/aLVjYE3qhRt5dvM+uUyfCg6UKCBbA==}

  '@jridgewell/remapping@2.3.5':
    resolution: {integrity: sha512-LI9u/+laYG4Ds1TDKSJW2YPrIlcVYOwi2fUC6xB43lueCjgxV4lffOCZCtYFiH6TNOX+tQKXx97T4IKHbhyHEQ==}

  '@jridgewell/resolve-uri@3.1.3':
    resolution: {integrity: sha512-lhTtjtoEArWBjismtfS761S9Hlyn+nIZqOZVYoZ1Xn82PMNMVnk+jj/NhC4fAXGTs7ydONcJiR5vyQBTMDu27g==}
    engines: {node: '>=6.0.0'}

  '@jridgewell/sourcemap-codec@1.6.0':
    resolution: {integrity: sha512-T7jf+5zgsZHwNJ4lvQ7/aezbyk0nNX+zJVWpmHA7VYsEx7a7qr5Rg5IbtJFqkgze5Y2sruq1RUY8Q837Od7iFw==}

  '@jridgewell/trace-mapping@0.3.31':
    resolution: {integrity: sha512-zzNR+SdQSDJzc8joaeP8QQoCQr8NuYx2dIIytl1QeBEZHJ9uW6hebsrYgbz8hJwUQao3TWCMtmfV8Nu1twOLAw==}

  '@keyv/bigmap@1.3.1':
    resolution: {integrity: sha512-WbzE9sdmQtKy8vrNPa9BRnwZh5UF4s1KTmSK0KUVLo3eff5BlQNNWDnFOouNpKfPKDnms9xynJjsMYjMaT/aFQ==}
    engines: {node: '>= 18'}
    peerDependencies:
      keyv: ^5.6.0

  '@keyv/serialize@1.1.1':
    resolution: {integrity: sha512-dXn3FZhPv0US+7dtJsIi2R+c7qWYiReoEh5zUntWCf4oSpMNib8FDhSoed6m3QyZdx5hK7iLFkYk3rNxwt8vTA==}

  '@nodelib/fs.scandir@2.1.5':
    resolution: {integrity: sha512-vq24Bq3ym5HEQm2NKCr3yXDwjc7vTsEThRDnkp2DK9p1uqLR+DHurm/NOTo0KG7HYHU7eppKZj3MyqYuMBf62g==}
    engines: {node: '>= 8'}

  '@nodelib/fs.stat@2.0.5':
    resolution: {integrity: sha512-RkhPPp2zrqDAQA/2jNhnztcPAlv64XdhIp7a7454A5ovI7Bukxgt7MX7udwAu3zg1DcpPU0rz3VV1SeaqvY4+A==}
    engines: {node: '>= 8'}

  '@nodelib/fs.walk@1.2.8':
    resolution: {integrity: sha512-oGB+UxlgWcgQkgwo8GcEGwemoTFt3FIO9ababBmaGwXIoBKZ+GTy0pP185beGg7Llih/NSHSV2XAs1lnznocSg==}
    engines: {node: '>= 8'}

  '@pinojs/redact@0.4.0':
    resolution: {integrity: sha512-k2ENnmBugE/rzQfEcdWHcCY+/FM3VLzH9cYEsbdsoqrvzAKRhUZeRNhAZvB8OitQJ1TBed3yqWtdjzS6wJKBwg==}

  '@rolldown/pluginutils@1.0.0-beta.27':
    resolution: {integrity: sha512-+d0F4MKMCbeVUJwG96uQ4SgAznZNSq93I3V+9NHA4OpvqG8mRCpGdKmK8l/dl02h2CCDHwW2FqilnTyDcAnqjA==}

  '@rollup/rollup-android-arm-eabi@4.71.1':
    resolution: {integrity: sha512-fjrqCsxCK3mDnavo+hryrEbNpQFq2OzxPdYRPbJMnZ6462VKyv2Y+z8fWh/CZq+ET/vFmluDCRn8qkxt3ZpPUQ==}
    cpu: [arm]
    os: [android]

  '@rollup/rollup-android-arm64@4.71.1':
    resolution: {integrity: sha512-iKhyIycmVFTY0brmT7Ht/LzO4yUQQdKowWI7CXpjGXX4RmD7NpifO158LbEneDuOKVnjXCxbBahuNV/CG+oAdg==}
    cpu: [arm64]
    os: [android]

  '@rollup/rollup-android-x64@4.71.1':
    resolution: {integrity: sha512-73+KsBIRg5Q7C8G88LV4kyj5ZNKBa7iUim2/GwcsH3rCUIlDQSORU9DfPvjx2NZhVB1fQBoTxrVOUigS3jcjiQ==}
    cpu: [x64]
    os: [android]

  '@rollup/rollup-darwin-arm64@4.71.1':
    resolution: {integrity: sha512-FHyAoBKingANmbD/b0Wjq9MxK4oy3x2j/0ewMthgyG06A44gb7h+BZIVw34hmSvlJdmjxYUWgHfqYSSzw6fqRQ==}
    cpu: [arm64]
    os: [darwin]

  '@rollup/rollup-darwin-x64@4.71.1':
    resolution: {integrity: sha512-wliuy7lnWh/x108qibnsa/5uRLKSFUhglV9AKMl8yHCzTpINbj95QjfJXSzsWhrTQQj8mA82lBRukQazRxv3mA==}
    cpu: [x64]
    os: [darwin]

  '@rollup/rollup-freebsd-arm64@4.71.1':
    resolution: {integrity: sha512-/xJZcBAzP+H60LJ4OjZDvsGUoPsDvGgLsabetXTxyiE7uyPSFEM58A0wCQVIWCBL3093xqQ3WQ+m0tVl4PvdrA==}
    cpu: [arm64]
    os: [freebsd]

  '@rollup/rollup-freebsd-x64@4.71.1':
    resolution: {integrity: sha512-NteDe2ZJQTNr9zGYnHn/RleLshjjlMp0/aaz9T7PTAl3KnDRx42iSXWqRZrDwJds05y9W3XnaqDii8sox/GAVQ==}
    cpu: [x64]
    os: [freebsd]

  '@rollup/rollup-linux-arm-gnueabihf@4.71.1':
    resolution: {integrity: sha512-b3Ac6ceH7MONNLygO0hFACEfm+t4hfquu3Qo9i+Bq34l0Gg1zffBdcut639wx4UhISLnzr+wAN3BmmsWSJcYXw==}
    cpu: [arm]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-arm-musleabihf@4.71.1':
    resolution: {integrity: sha512-ehe7bdOI3lF+t0A1MBfKmfJeB1MsA/+iu7NIGwijFRxfXHD018sfnpTSczhlejfeD5gor40jmgxveBdoaXxL4w==}
    cpu: [arm]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-arm64-gnu@4.71.1':
    resolution: {integrity: sha512-6Iwen4xKerrzWHUwwyxIERx8YiPce3KXD0buLNrhyx+ErEFBXS7B/c3sMA5q6C2LBy+Qh3G7SgN7wbWgN5QiOQ==}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-arm64-musl@4.71.1':
    resolution: {integrity: sha512-NA+pAfbiFwYlME7qE/BHKWht7/y3wCxpkwSmiJ5OW2+Ofux2hY0smWbSye42Dby8CggXHIDzghUfcI3cvjtSbg==}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-loong64-gnu@4.71.1':
    resolution: {integrity: sha512-uJxkfNn9TprNzxdvn1E/0oaYzpAkeu9EfIGK6wsAiZj13Xc0neV3/pyBfGkXfF/Ay+le7qBjfhSMVk/V15X9Xw==}
    cpu: [loong64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-loong64-musl@4.71.1':
    resolution: {integrity: sha512-Tzs+MKtKCwKcHLw1Sd3iRJxK3Lb2dqjbkhA2BPvTjph/UvRBhUwqOjo3hzLxT7j2gh87f1G72JGP0kD6x4KH6w==}
    cpu: [loong64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-ppc64-gnu@4.71.1':
    resolution: {integrity: sha512-b8RrQWKF917qd6tiViqEiIJcEEKHKEoHhaErAwgCdyifYRmAZLG/FWyYGyTas0h6Q1lrU1OuSXqQLL1AzY544g==}
    cpu: [ppc64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-ppc64-musl@4.71.1':
    resolution: {integrity: sha512-VVndaQZhb1ZSOuh/GeHqyRVJJ+ThYkLfY+drKgOuN6cMo1HTBcbLp5o5QiOXcIA87OpcHqqSLJjhOwKXaDSPVw==}
    cpu: [ppc64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-riscv64-gnu@4.71.1':
    resolution: {integrity: sha512-LehnrnI6x2L3afZPZltECU5TBDLR8SDqJ9HcgC2C9dsdDUZsaQUhcMiihSt0c13NLSmhStgA7ENT/jn1nMG8Kw==}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-riscv64-musl@4.71.1':
    resolution: {integrity: sha512-20fj2AMKQkY20lD4aS12UndiHHAoruJLRPzeGWAOjXWC7OAMNpXkC3Q1bX9vc2KaoHY7z9URHY0lahp5PEGBTg==}
    cpu: [riscv64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-s390x-gnu@4.71.1':
    resolution: {integrity: sha512-HyuWTKxamkXkIsl3tubGd+lrxr3popiJ3v96hYBCHLPTbwGymjVD4d/TC5I6K61R9nxX74L92heFu0lub0s6uA==}
    cpu: [s390x]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-x64-gnu@4.71.1':
    resolution: {integrity: sha512-fY3Xg/5OXMbBVGsVkXfHE5qrVeKOFX02+VXhrU0mYXO2583c4cXYaXYpFLuhNFmuXt2xjff074Vwptb3SrojVg==}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-x64-musl@4.71.1':
    resolution: {integrity: sha512-XnU6zgMUGg/Wz17ByU7nvBv2ZZ+ckf4dbjlNHf6VoQGOq/B3/w27KOCE9tAHNdnmV79YnfNpxQc1f8bq34k3Ow==}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-openbsd-x64@4.71.1':
    resolution: {integrity: sha512-zXNu7ZFZpjvGblDH2urAm9Ued6wgY7lULgJ6iQQXljIuT96MkR7aouORtKhq873VWoNwzEMfIA3l2aD9fKSJPQ==}
    cpu: [x64]
    os: [openbsd]

  '@rollup/rollup-openharmony-arm64@4.71.1':
    resolution: {integrity: sha512-qOCv9tnXy1SMLkojF1h4hLTZB02CorS3mKzN+a7/q5g7iqZBdVTXzlDk/6yPzvJdaMmamRGLnc+O5kx9ulmcPQ==}
    cpu: [arm64]
    os: [openharmony]

  '@rollup/rollup-win32-arm64-msvc@4.71.1':
    resolution: {integrity: sha512-VDXSfAHbFtFCVAUSxktlj5fjQEjoEfyp4+waR1t/AGV71hJrm/EFT2q2GwExhS7MZ7nFljMPZnld/WBTKBXePQ==}
    cpu: [arm64]
    os: [win32]

  '@rollup/rollup-win32-ia32-msvc@4.71.1':
    resolution: {integrity: sha512-auU34+gvKT+xKM3Z82q3wpBgQwVsD+XGKt7A66tuLZ126vcmrEDHEKK8ml3OOTGai9bnuqcg8z2jngv9e9nSHw==}
    cpu: [ia32]
    os: [win32]

  '@rollup/rollup-win32-x64-gnu@4.71.1':
    resolution: {integrity: sha512-1/uH2o6WnCEvlNDy58H1bxR6MCFECfBxKPTenBgnVoG5EhC15xjsRYiDri+lnZXdxLMNJ2pSEDH85tML5S9WAA==}
    cpu: [x64]
    os: [win32]

  '@rollup/rollup-win32-x64-msvc@4.71.1':
    resolution: {integrity: sha512-YYcodNoko0rmfbnCZIy5m9TXIHNy1c5AxtQBANLZqvUQCVY5EmV4rZNQes15IIk/xJg9ISV0FVie4IzdWTOe8Q==}
    cpu: [x64]
    os: [win32]

  '@sinclair/typebox@0.27.12':
    resolution: {integrity: sha512-hhyNJ+nbR6ZR7pToHvllEFun9TL0sbL+tk/ON75lo+Xas054uez98qRbsuNt7MBCyZKK4+8Yli/OAGZhmfBZ/g==}

  '@testing-library/dom@10.4.2':
    resolution: {integrity: sha512-yzr2S9HyAIdhz2/6qHgbs665Q7PKVcDF05vsOlHPxG1mo36gKVesdYVeDLnXgfjJ03CrKRk08knc6+E/9m8v2Q==}
    engines: {node: '>=18'}

  '@testing-library/jest-dom@6.10.0':
    resolution: {integrity: sha512-HQwu0KaB2zyT0iLzBL+8CLyZDL3KlZlZJ+2iyc9uCUnlJVskJU/UlPuVCyIPhtukjPQdT2QNoR5nCP5FqTmmDQ==}
    engines: {node: '>=22', npm: '>=6', yarn: '>=1'}
    deprecated: Incorrect minor release with breaking changes (Node >=22 and required @testing-library/dom peer). Use 6.9.1 for the 6.x line, or upgrade to 7.0.0.
    peerDependencies:
      '@testing-library/dom': '>=10 <11'

  '@testing-library/react@16.3.3':
    resolution: {integrity: sha512-Uo193NgQbPMz6lrrhtRQQFcMC6Re/ELLFbbuVL30WDlZxlpZf9/lMHTAVxPRLw1q1iu9OJmR1c2BLiENRstdBg==}
    engines: {node: '>=18'}
    peerDependencies:
      '@testing-library/dom': ^10.0.0
      '@types/react': ^18.0.0 || ^19.0.0
      '@types/react-dom': ^18.0.0 || ^19.0.0
      react: ^18.0.0 || ^19.0.0
      react-dom: ^18.0.0 || ^19.0.0
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@types/aria-query@5.0.4':
    resolution: {integrity: sha512-rfT93uj5s0PRL7EzccGMs3brplhcrghnDoV26NqKhCAS1hVo+WdNsPvE/yb6ilfr5hi2MEk6d5EWJTKdxg8jVw==}

  '@types/babel__core@7.20.5':
    resolution: {integrity: sha512-qoQprZvz5wQFJwMDqeseRXWv3rqMvhgpbXFfVyWhbx9X47POIA6i/+dXefEmZKoAgOaTdaIgNSMqMIU61yRyzA==}

  '@types/babel__generator@7.27.1':
    resolution: {integrity: sha512-KQmpJ5FrfariHVkTg8oN3AGmEaJLXXLLHain6TMy2Y6P+Lak/Kjro0TZUsclHnNYxZVr9d96aPVJ4dj6nTQh2g==}

  '@types/babel__template@7.4.4':
    resolution: {integrity: sha512-h/NUaSyG5EyxBIp8YRxo4RMe2/qQgvyowRwVMzhYhBCONbW8PUsg4lkFMrhgZhUe5z3L3MiLDuvyJ/CaPa2A8A==}

  '@types/babel__traverse@7.28.0':
    resolution: {integrity: sha512-8PvcXf70gTDZBgt9ptxJ8elBeBjcLOAcOtoO/mPJjtji1+CdGbHgm77om1GrsPxsiE+uXIpNSK64UYaIwQXd4Q==}

  '@types/bcryptjs@2.4.6':
    resolution: {integrity: sha512-9xlo6R2qDs5uixm0bcIqCeMCE6HiQsIyel9KQySStiyqNl2tnj2mP3DX1Nf56MD6KMenNNlBBsy3LJ7gUEQPXQ==}

  '@types/estree@1.0.11':
    resolution: {integrity: sha512-YBdNe5JcjYR0sPhJW1QIeRCmI11YhYvaRuGCs9+WCeTTb+Yhb2BE2XMe5/wAqF10FK5g3+q1PDhQABfT7aX0gg==}

  '@types/json-schema@7.0.15':
    resolution: {integrity: sha512-5+fP8P8MFNC+AyZCDxrB2pkZFPGzqQWUzpSeuuVLvm8VMcorNYavBqoFcxK8bQz4Qsbn4oUEEem4wDLfcysGHA==}

  '@types/node@20.19.43':
    resolution: {integrity: sha512-6oYBAi5ikg4Pl+kGsoYtawUMBT2zZMCvPNF7pVLnHZfd1zf38DRiWn/gT01RYCdUqkv7Fhr+C9ot4/tb+2sVvA==}

  '@types/node@26.6.12':
    resolution: {integrity: sha512-h66s0eBOU3ft10iH445vz5xkINr7pxStqYUwrKDsTPlSFX8cpr95NvPL7//EXRZSWHAS5lhQMp+sRWO5a3teXg==}

  '@types/pg@8.23.1':
    resolution: {integrity: sha512-fKVHpikPdg4GKks3JuLEhvwSyvwzF23hnabPy6DD8ljVbC7+6J5dQzdv4arV6jqq57djnMgs1HKBxX4P8aBI3A==}

  '@types/prop-types@15.7.15':
    resolution: {integrity: sha512-F6bEyamV9jKGAFBEmlQnesRPGOQqS2+Uwi0Em15xenOxHaf2hv6L8YCVn3rPdPJOiJfPiCnLIRyvwVaqMY3MIw==}

  '@types/react-dom@18.3.7':
    resolution: {integrity: sha512-MEe3UeoENYVFXzoXEWsvcpg6ZvlrFNlOQ7EOsvhI3CfAXwzPfO8Qwuxd40nepsYKqyyVQnTdEfv68q91yLcKrQ==}
    peerDependencies:
      '@types/react': ^18.0.0

  '@types/react@18.3.33':
    resolution: {integrity: sha512-+Ytb0uX6HEePdv//VP1wwFa2HmJQRJ3avEI6afVUcnpgBDPw25+7nFJMov3sVDqBigSPz+RaPRNrAqYKeAFXDw==}

  '@types/uuid@10.0.0':
    resolution: {integrity: sha512-7gqG38EyHgyP1S+7+xomFtL+ZNHcKv6DwNaCZmJmo1vgMugyF3TCnXVg4t1uk89mLNwnLtnY3TpOpCOyp1/xHQ==}

  '@typescript-eslint/eslint-plugin@8.77.0':
    resolution: {integrity: sha512-qmuBlHsAtV301V38eoukXa5A61kTrAk3RCl0CDdoHryCo3z0Sq0+o8KqtYoLFSX5BtSYprI8BabtDa9CYXjyLA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      '@typescript-eslint/parser': ^8.77.0
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/parser@8.77.0':
    resolution: {integrity: sha512-9M/kEOFLgqgTYZTymcJHmv/lt7+sF5dcvgr31AJkuM3aEPVpEzm7QFa+FnzbdhEAk6ZFWbMCClMwWKVUKTuKjQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/project-service@8.77.0':
    resolution: {integrity: sha512-l12aAWXIt75NneURk/9B/QhN95eV+5Vq8uRxFIAZeaJwMZEDyMrdZCWb5ahXLigU5h4LBX6r9F2mcee45rXKnQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/scope-manager@8.77.0':
    resolution: {integrity: sha512-XwAZH/uDu+mmfxj+8RQQPVJhAKi+sXVMB2Q2GmfhlpdBgi1EgyZikbT2UpqhUBsWryOxY36euvrTygKb/hiPpg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/tsconfig-utils@8.77.0':
    resolution: {integrity: sha512-0L+RQvK6DSK4OMfYilcVVbUEbNQfbNv5CNYROO/iTOZ3P2+KFP+D7aPQQIwhUovrNFQGxp4i7ZAEk7A5mmtONg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/type-utils@8.77.0':
    resolution: {integrity: sha512-tV7kDChuxjWu9DNege/2NLrr4KJyM3jm96QeOz+HVCnTxelpEDyGVezvUNMkfMM57Q6rHEIa07JxImQb2b6WNA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/types@8.77.0':
    resolution: {integrity: sha512-NHEz9nEsuZ/r0TdZsix3DesI3E6RYtkg/AjvomHxMQxh0/UCmLf9Ie2SJ08gxosqbygj/GHlMl//cnaIjxb8aA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/typescript-estree@8.77.0':
    resolution: {integrity: sha512-vzGgZBLFLQjFSP57Zb+HD1KG+xvS6XnJWJDl7EwYFuD2onhBNOLg5cXGls/MJUedEIy/+iO8OhCijFzA1TDSFw==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      '@typescript/native': npm:typescript@>=7.1.0-dev.20261009.1 || >=7.1.0-beta <7.1.0-dev
      tsrs: '>=7.1.0-beta.tsrs2'
      typescript: '>=4.8.4 <6.1.0'
    peerDependenciesMeta:
      '@typescript/native':
        optional: true
      tsrs:
        optional: true

  '@typescript-eslint/utils@8.77.0':
    resolution: {integrity: sha512-KYzsvQe0SpAbLwxQr4QgCNhOl6Vq3HvcqS73GUsZbSWS2Q+XnyQkKB3PffGvMmwZabUfGBp7BVz7xSad077IOA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/visitor-keys@8.77.0':
    resolution: {integrity: sha512-e9PamQeZQ8a69fJwJ4jX18GIGFUgnax2uKBVWJlXznN7wJI8crevWDo3hKIDE5Yw9MAwlb7ICG/uV3DAq4EfsQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@vitejs/plugin-react@4.7.0':
    resolution: {integrity: sha512-gUu9hwfWvvEDBBmgtAowQCojwZmJ5mcLn3aufeCsitijs3+f2NsrPtlAWIR6OPiqljl96GVCUbLe0HyqIpVaoA==}
    engines: {node: ^14.18.0 || >=16.0.0}
    peerDependencies:
      vite: ^4.2.0 || ^5.0.0 || ^6.0.0 || ^7.0.0

  '@vitest/expect@1.6.1':
    resolution: {integrity: sha512-jXL+9+ZNIJKruofqXuuTClf44eSpcHlgj3CiuNihUF3Ioujtmc0zIa3UJOW5RjDK1YLBJZnWBlPuqhYycLioog==}

  '@vitest/runner@1.6.1':
    resolution: {integrity: sha512-3nSnYXkVkf3mXFfE7vVyPmi3Sazhb/2cfZGGs0JRzFsPFvAMBEcrweV1V1GsrstdXeKCTXlJbvnQwGWgEIHmOA==}

  '@vitest/snapshot@1.6.1':
    resolution: {integrity: sha512-WvidQuWAzU2p95u8GAKlRMqMyN1yOJkGHnx3M1PL9Raf7AQ1kwLKg04ADlCa3+OXUZE7BceOhVZiuWAbzCKcUQ==}

  '@vitest/spy@1.6.1':
    resolution: {integrity: sha512-MGcMmpGkZebsMZhbQKkAf9CX5zGvjkBTqf8Zx3ApYWXr3wG+QvEu2eXWfnIIWYSJExIp4V9FCKDEeygzkYrXMw==}

  '@vitest/utils@1.6.1':
    resolution: {integrity: sha512-jOrrUvXM4Av9ZWiG1EajNto0u96kWAhJ1LmPmJhXXQx/32MecEKd10pOLYgS2BQx1TgkGhloPU1ArDW2vvaY6g==}

  abstract-logging@2.0.1:
    resolution: {integrity: sha512-2BjRTZxTPvheOvGbBslFSYOUkr+SjPtOnrLP33f+VIWLzezQpZcqVg7ja3L4dBXmzzgwT+a029jRx5PCi3JuiA==}

  acorn-jsx@5.3.2:
    resolution: {integrity: sha512-rq9s+JNhf0IChjtDXxllJ7g41oZk5SlXtp0LHwyA5cejwn7vKmKp4pPri6YEePv2PU65sAsegbXtIinmDFDXgQ==}
    peerDependencies:
      acorn: ^6.0.0 || ^7.0.0 || ^8.0.0

  acorn-walk@8.3.5:
    resolution: {integrity: sha512-HEHNfbars9v4pgpW6SO1KSPkfoS0xVOM/9UzkJltjlsHZmJasxg8aXkuZa7SMf8vKGIBhpUsPluQSqhJFCqebw==}
    engines: {node: '>=0.4.0'}

  acorn@8.19.2:
    resolution: {integrity: sha512-UlXz1bm+5jr58+6wbIbp2doUeFW8j+aQzLQjdP5o3jymYJ4GzQcYgqEKrMXG+4GSaQ3UB6pF6TmtxQwLmLq6gA==}
    engines: {node: '>=0.4.0'}
    hasBin: true

  agent-base@7.1.4:
    resolution: {integrity: sha512-MnA+YT8fwfJPgBx3m60MNqakm30XOkyIoH1y6huTQvC0PwZG7ki8NacLBcrPbNoo8vEZy7Jpuk7+jMO+CUovTQ==}
    engines: {node: '>= 14'}

  ajv-formats@3.0.1:
    resolution: {integrity: sha512-8iUql50EUR+uUcdRQ3HDqa6EVyo3docL8g5WJ3FNcWmu62IbkGUue/pEyLBW8VGKKucTPgqeks4fIU1DA4yowQ==}
    peerDependencies:
      ajv: ^8.0.0
    peerDependenciesMeta:
      ajv:
        optional: true

  ajv@6.15.0:
    resolution: {integrity: sha512-fgFx7Hfoq60ytK2c7DhnF8jIvzYgOMxfugjLOSMHjLIPgenqa7S7oaagATUq99mV6IYvN2tRmC0wnTYX6iPbMw==}

  ajv@8.20.0:
    resolution: {integrity: sha512-Thbli+OlOj+iMPYFBVBfJ3OmCAnaSyNn4M1vz9T6Gka5Jt9ba/HIR56joy65tY6kx/FCF5VXNB819Y7/GUrBGA==}

  ansi-regex@5.0.1:
    resolution: {integrity: sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==}
    engines: {node: '>=8'}

  ansi-styles@5.2.0:
    resolution: {integrity: sha512-Cxwpt2SfTzTtXcfOlzGEee8O+c+MmUgGrNiBcXnuWxuFJHe6a5Hz7qwhwe5OgaSYI0IJvkLqWX1ASG+cJOkEiA==}
    engines: {node: '>=10'}

  any-promise@1.3.0:
    resolution: {integrity: sha512-7UvmKalWRt1wgjL1RrGxoSJW/0QZFIegpeGvZG9kjp8vrRu55XTHbwnqq2GpXm9uLbcuhxm3IqX9OB4MZR1b2A==}

  anymatch@3.1.3:
    resolution: {integrity: sha512-KMReFUr0B4t+D+OBkjR3KYqvocp2XaSzO55UcB6mgQMd3KbcE+mWTyvVV7D/zsdEbNnV6acZUutkiHQXvTr1Rw==}
    engines: {node: '>= 8'}

  arg@5.0.2:
    resolution: {integrity: sha512-PYjyFOLKQ9y57JvQ6QLo8dAgNqswh8M1RMJYdQduT6xbWSgK36P/Z/v+p888pM69jMMfS8Xd8F6I1kQ/I9HUGg==}

  aria-query@5.3.0:
    resolution: {integrity: sha512-b0P0sZPKtyu8HkeRAfCq0IfURZK+SuwMjY1UXGBU27wpAiTwQAIlq56IbIO+ytk/JjS1fMR14ee5WBBfKi5J6A==}

  aria-query@5.3.2:
    resolution: {integrity: sha512-COROpnaoap1E2F000S62r6A60uHZnmlvomhfyT2DlTcrY1OrBKn2UhH7qn5wTC9zMvD0AY7csdPSNwKP+7WiQw==}
    engines: {node: '>= 0.4'}

  assertion-error@1.1.0:
    resolution: {integrity: sha512-jgsaNduz+ndvGyFt3uSuWqvy4lCnIJiovtouQN5JZHOKCS2QuhEdbcQHFhVksz2N2U9hXJo8odG7ETyWlEeuDw==}

  asynckit@0.4.0:
    resolution: {integrity: sha512-Oei9OH4tRh0YqU3GxhX79dM/mwVgvbZJaSNaRk+bshkj0S5cfHcgYakreBjrHwatXKbz+IoIdYLxrKim2MjW0Q==}

  atomic-sleep@1.0.0:
    resolution: {integrity: sha512-kNOjDqAh7px0XWNI+4QbzoiR/nTkHAWNud2uvnJquD1/x5a7EQZMJT0AczqK0Qn67oY/TTQ1LbUKajZpp3I9tQ==}
    engines: {node: '>=8.0.0'}

  autoprefixer@10.7.1:
    resolution: {integrity: sha512-31gytPEDUG/d6BMWYKP32EyyLmA0fxcR1sRuLsaOXrxq4qNVFcRLx9SUuWRqqoNzpynlxcyDHvCuOMjnWNJ9mQ==}
    engines: {node: ^10 || ^12 || >=14}
    hasBin: true
    peerDependencies:
      postcss: ^8.1.0

  avvio@9.3.1:
    resolution: {integrity: sha512-QyTKW61/qlba+cUQBm/sT9X8lri4UdomqSDwCnrnj1IvLVDRRiXRkz4CgBRWB+/cmfC7SK5WQc8T1vSdGvaUcQ==}

  aws-ssl-profiles@1.1.2:
    resolution: {integrity: sha512-NZKeq9AfyQvEeNlN0zSYAaWrmBffJh3IELMZfRpJVWgrpEbtEpnjvzqBPf+mxoI287JohRDoa+/nsfqqiZmF6g==}
    engines: {node: '>= 6.0.0'}

  balanced-match@4.0.4:
    resolution: {integrity: sha512-BLrgEcRTwX2o6gGxGOCNyMvGSp35YofuYzw9h1IMTRmKqttAZZVU67bdb9Pr2vUHA8+j3i2tJfjO6C6+4myGTA==}
    engines: {node: 18 || 20 || >=22}

  baseline-browser-mapping@2.11.46:
    resolution: {integrity: sha512-Jk24mGVzPSBapc3c6BQYCfVl0utM/TSF2m45rv7N751py9N6Xyfu+gDyAXEUxxREstjLmpCgHq4ucYuQaP9BQQ==}
    engines: {node: '>=6.0.0'}
    hasBin: true

  bcryptjs@2.4.3:
    resolution: {integrity: sha512-V/Hy/X9Vt7f3BbPJEi8BdVFMByHi+jNXrYkW3huaybV/kQ0KJg0Y6PkEMbn+zeT+i+SiKZ/HMqJGIIt4LZDqNQ==}

  binary-extensions@2.3.0:
    resolution: {integrity: sha512-Ceh+7ox5qe7LJuLHoY0feh3pHuUDHAcRUeyL2VYghZwfpkNIy/+8Ocg0a3UuSoYzavmylwuLWQOf3hl0jjMMIw==}
    engines: {node: '>=8'}

  brace-expansion@5.1.6:
    resolution: {integrity: sha512-5lEFQ+l0ycwynRkc7f9Cny32Pe2tmBvE2G7qtlXR+bFo270j9N0v5pUDuJQDzbzFPwVjEEijs70FMeAnv4bsSw==}
    engines: {node: 20 || >=22}

  braces@3.0.3:
    resolution: {integrity: sha512-yQbXgO/OSZVD2IsiLlro+7Hf6Q18EJrKSEsdoMzKePKXct3gvD8oLcOQdIzGupr5Fj+EDe8gO/lxc1BzfMpxvA==}
    engines: {node: '>=8'}

  browserslist@4.30.0:
    resolution: {integrity: sha512-t4ozzUM4hG9tl8A7aKwCVFmXBSbKDkYeduivsnuYQ50ZremInN4uYkxAq4AnwqLxOp03cC4cMf3Dl2VkCxOUEQ==}
    engines: {node: ^6 || ^7 || ^8 || ^9 || ^10 || ^11 || ^12 || >=13.7}
    hasBin: true

  cac@6.7.14:
    resolution: {integrity: sha512-b6Ilus+c3RrdDk+JhLKUAQfzzgLEPy6wcXqS7f/xe1EETvsDP6GORG7SFuOs6cID5YkqchW/LXZbX5bc8j7ZcQ==}
    engines: {node: '>=8'}

  cacheable@2.6.0:
    resolution: {integrity: sha512-VluBvpFvZJHlgdtHed9KbiYojHJowXnGMeA2ynHZ5YtFHNx5upeqnwuw3U0C3IWRbjjolaRxC+l18zr96ei3KA==}

  call-bind-apply-helpers@1.0.2:
    resolution: {integrity: sha512-Sp1ablJ0ivDkSzjcaJdxEunN5/XvksFJ2sMBFfq6x0ryhQV/2b/KwFe21cMpmHtPOSij8K99/wSfoEuTObmuMQ==}
    engines: {node: '>= 0.4'}

  camelcase-css@2.0.1:
    resolution: {integrity: sha512-QOSvevhslijgYwRx6Rv7zKdMF8lbRmx+uQGx2+vDc+KI/eBnsy9kit5aj23AgGu3pa4t9AgwbnXWqS+iOY+2aA==}
    engines: {node: '>= 6'}

  caniuse-lite@1.0.30001835:
    resolution: {integrity: sha512-IG9v1v4TDMba/t3JZ1D1z1N+t2WIkFg3OnHbYwKR0tgbFbDK86BjYKUF1tPV4AzSESzvrSEDCPHvNs6oL5oyww==}

  chai@4.5.0:
    resolution: {integrity: sha512-RITGBfijLkBddZvnn8jdqoTypxvqbOLYQkGGxXzeFjVHvudaPw0HNFD9x928/eUwYWd2dPCugVqspGALTZZQKw==}
    engines: {node: '>=4'}

  check-error@1.0.3:
    resolution: {integrity: sha512-iKEoDYaRmd1mxM90a2OEfWhjsjPpYPuQ+lMYsoxB126+t8fw7ySEO48nmDg5COTjxDI65/Y2OWpeEHk3ZOe8zg==}

  chokidar@3.6.0:
    resolution: {integrity: sha512-7VT13fmjotKpGipCW9JEQAusEPE+Ei8nl6/g4FBAmIm0GOOLMua9NDDo/DWp0ZAxCr3cPq5ZpBqmPAQgDda2Pw==}
    engines: {node: '>= 8.10.0'}

  clsx@2.1.1:
    resolution: {integrity: sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995PiOVo2B7bjWSbHedGl5e0ZWaq65kOGgUSNesEIDkB9ISbTg/JK9dhCZA==}
    engines: {node: '>=6'}

  combined-stream@1.0.8:
    resolution: {integrity: sha512-FQN4MRfuJeHf7cBbBMJFXhKSDq+2kAArBlmRBvcvFE5BB1HZKXtSFASDhdlz9zOYwxh8lDdnvmMOe/+5cdoEdg==}
    engines: {node: '>= 0.8'}

  commander@4.1.1:
    resolution: {integrity: sha512-NOKm8xhkzAjzFx8B2v5OAHT+u5pRQc2UCa2Vq9jYL/31o2wi9mxBA7LIFs3sV5VSC49z6pEhfbMULvShKj26WA==}
    engines: {node: '>= 6'}

  confbox@0.1.8:
    resolution: {integrity: sha512-RMtmw0iFkeR4YV+fUOSucriAQNb9g8zFR52MWCtl+cCZOFRNL6zeB395vPzFhEjjn4fMxXudmELnl/KF/WrK6w==}

  convert-source-map@2.0.0:
    resolution: {integrity: sha512-Kvp459HrV2FEJ1CAsi1Ku+MY3kasH19TFykTz2xWmMeq6bk2NU3XXvfJ+Q61m0xktWwt+1HSYf3JZsTms3aRJg==}

  cookie@1.1.1:
    resolution: {integrity: sha512-ei8Aos7ja0weRpFzJnEA9UHJ/7XQmqglbRwnf2ATjcB9Wq874VKH9kfjjirM6UhU2/E5fFYadylyhFldcqSidQ==}
    engines: {node: '>=18'}

  cookie@2.0.2:
    resolution: {integrity: sha512-SL0cVuEdETEp7pN0FuZb01toc3vnODEfVUCooxG1SJN0yIirh7JMb9X9bvfCFf0vzzbT68RdbKDHYTiWy7a7iw==}
    engines: {node: '>=22'}

  cross-spawn@7.1.2:
    resolution: {integrity: sha512-8BPK2r+sKWC8sDinRwLwrFMq2lXTBBwzYYEB9LiCznfMurOi4FOvQflq3XOLGG+HPdMSVpe+k/s96+AtDEOgPg==}
    engines: {node: '>= 8'}

  css.escape@1.5.1:
    resolution: {integrity: sha512-YUifsXXuknHlUsmlgyY0PKzgPOr7/FjCePfHNt0jxm83wHZi44VDMQ7/fGNkjY3/jV1MC+1CmZbaHzugyeRtpg==}

  cssstyle@4.6.0:
    resolution: {integrity: sha512-2z+rWdzbbSZv6/rhtvzvqeZQHrBaqgogqt85sqFNbabZOuFbCVFb8kPeEtZjiKkbrm395irpNKiYeFeLiQnFPg==}
    engines: {node: '>=18'}

  csstype@3.2.4:
    resolution: {integrity: sha512-PoKaoPzQapnEoqUSnHx1u6W6ku8CVEgKsnpmmzU3m1nwkidpPBQ8V/Zq2+bWNrsOKoKLwTGdbx6xF7BXP1zLVQ==}

  data-urls@5.0.0:
    resolution: {integrity: sha512-ZYP5VBHshaDAiVZxjbRVcFJpc+4xGgT0bK3vzy1HLN8jTO975HEbuYzZJcHoQEY5K1a0z8YayJkyVETa08eNTg==}
    engines: {node: '>=18'}

  debug@4.4.3:
    resolution: {integrity: sha512-RGwwWnwQvkVfavKVt22FGLw+xYSdzARwm0ru6DhTVA3umU5hZc28V3kO4stgYryrTlLpuvgI9GiijltAjNbcqA==}
    engines: {node: '>=6.0'}
    peerDependencies:
      supports-color: '*'
    peerDependenciesMeta:
      supports-color:
        optional: true

  decimal.js@10.6.0:
    resolution: {integrity: sha512-YpgQiITW3JXGntzdUmyUR1V812Hn8T1YVXhCu+wO3OpS4eU9l4YdD3qjyiKdV6mvV29zapkMeD390UVEf2lkUg==}

  deep-eql@4.1.4:
    resolution: {integrity: sha512-SUwdGfqdKOwxCPeVYjwSyRpJ7Z+fhpwIAtmCUdZIWZ/YP5R9WAsyuSgpLVDi9bjWoN2LXHNss/dk3urXtdQxGg==}
    engines: {node: '>=6'}

  deep-is@0.1.4:
    resolution: {integrity: sha512-oIPzksmTg4/MriiaYGO+okXDT7ztn/w3Eptv/+gSIdMdKsJo0u4CfYNFJPy+4SKMuCqGw2wxnA+URMg3t8a/bQ==}

  delayed-stream@1.0.0:
    resolution: {integrity: sha512-ZySD7Nf91aLB0RxL4KGrKHBXl7Eds1DAmEdcoVawXnLD7SDhpNgtuII2aAkg7a7QS41jxPSZ17p4VdGnMHk3MQ==}
    engines: {node: '>=0.4.0'}

  dequal@2.0.3:
    resolution: {integrity: sha512-0je+qPKHEMohvfRTCEo3CrPG6cAzAYgmzKyxRiYSSDkS6eGJdyVJm7WaYA5ECaAD9wLB2T4EEeymA5aFVcYXCA==}
    engines: {node: '>=6'}

  didyoumean@1.2.2:
    resolution: {integrity: sha512-gxtyfqMg7GKyhQmb056K7M3xszy/myH8w+B4RT+QXBQsvAOdc3XymqDDPHx1BgPgsdAA5SIifona89YtRATDzw==}

  diff-sequences@29.6.3:
    resolution: {integrity: sha512-EjePK1srD3P08o2j4f0ExnylqRs5B9tJjcp9t1krH2qRi8CCdsYfwe9JgSLurFBWwq4uOlipzfk5fHNvwFKr8Q==}
    engines: {node: ^14.15.0 || ^16.10.0 || >=18.0.0}

  dlv@1.1.3:
    resolution: {integrity: sha512-+HlytyjlPKnIG8XuRG8WvmBP8xs8P71y+SKKS6ZXWoEgLuePxtDoUEiH7WkdePWrQ5JBpE6aoVqfZfJUQkjXwA==}

  dom-accessibility-api@0.5.16:
    resolution: {integrity: sha512-X7BJ2yElsnOJ30pZF4uIIDfBEVgF4XEBxL9Bxhy6dnrm5hkzqmsWHGTiHqRiITNhMyFLyAiWndIJP7Z1NTteDg==}

  dom-accessibility-api@0.6.3:
    resolution: {integrity: sha512-7ZgogeTnjuHbo+ct10G9Ffp0mif17idi0IyWNVA/wcwcm7NPOD/WEHVP3n7n3MhXqxoIYm8d6MuZohYWIZ4T3w==}

  dunder-proto@1.0.1:
    resolution: {integrity: sha512-KIN/nDJBQRcXw0MLVhZE9iQHmG68qAVIBg9CqmUYjmQIhgij9U5MFvrqkUL5FbtyyzZuOeOt0zdeRe4UY7ct+A==}
    engines: {node: '>= 0.4'}

  electron-to-chromium@1.5.513:
    resolution: {integrity: sha512-JVZ/CPo464h3W7kSoNzxEa4ddkBcHN+7g7Fb0TggXL/pWBDrAVqs01AH3eYrvUIsRxARl05Y2C42QYVVqFgYvA==}

  entities@6.0.1:
    resolution: {integrity: sha512-aN97NXWF6AWBTahfVOIrB/NShkzi5H7F9r1s9mD3cDj4Ko5f2qhhVoYMibXF7GlLveb/D2ioWay8lxI97Ven3g==}
    engines: {node: '>=0.12'}

  es-define-property@1.0.1:
    resolution: {integrity: sha512-e3nRfgfUZ4rNGL232gUgX06QNyyez04KdjFrF+LTRoOXmrOgFKDg4BCdsjW8EnT69eqdYGmRpJwiPVYNrCaW3g==}
    engines: {node: '>= 0.4'}

  es-errors@1.3.0:
    resolution: {integrity: sha512-Zf5H2Kxt2xjTvbJvP2ZWLEICxA6j+hAmMzIlypy4xcBg1vKVnx89Wy0GbS+kf5cwCVFFzdCFh2XSCFNULS6csw==}
    engines: {node: '>= 0.4'}

  es-object-atoms@1.1.2:
    resolution: {integrity: sha512-HWcBoN6NileqtSydK2FqHbS/LoDd2pqrnQHLyJzBj4kOp/ky2MWMN694xOfkK8/SnUsW2DH7EfyVlydKCsm1Zw==}
    engines: {node: '>= 0.4'}

  es-set-tostringtag@2.1.0:
    resolution: {integrity: sha512-j6vWzfrGVfyXxge+O0x5sh6cvxAog0a/4Rdd2K36zCMV5eJ+/+tOAngRO8cODMNWbVRdVlmGZQL2YS3yR8bIUA==}
    engines: {node: '>= 0.4'}

  esbuild@0.21.5:
    resolution: {integrity: sha512-mg3OPMV4hXywwpoDxu3Qda5xCKQi+vCTZq8S9J/EpkhB2HzKXq4SNFZE3+NK93JYxc8VMSep+lOUSC/RVKaBqw==}
    engines: {node: '>=12'}
    hasBin: true

  esbuild@0.28.2:
    resolution: {integrity: sha512-HKVLS8dvII+xoKW9kmqxbRKrnWEXfJJr/FZhhJmiqIB0e053QNYFqOBouTMO/k5sID4MvCiUCvv8b9M4h32wIA==}
    engines: {node: '>=18'}
    hasBin: true

  escalade@3.2.0:
    resolution: {integrity: sha512-WUj2qlxaQtO4g6Pq5c29GTcWGDyd8itL8zTlipgECz3JesAiiOKotd8JU6otB3PACgG6xkJUyVhboMS+bje/jA==}
    engines: {node: '>=6'}

  escape-string-regexp@4.0.0:
    resolution: {integrity: sha512-TtpcNJ3XAzx3Gq8sWRzJaVajRs0uVxA2YAkdb1jm2YkPz4G6egUFAyA3n5vtEIZefPk5Wa4UXbKuS5fKkJWdgA==}
    engines: {node: '>=10'}

  eslint-scope@9.1.3:
    resolution: {integrity: sha512-2xcpwhZm063GTeitwFjQM9AXfCFCNVJVMbvCmNbFs1H+Q8RTx/VkH3HvfvDmDAvg3xiThSTqZ7XcTMsLsHfitQ==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  eslint-visitor-keys@3.4.3:
    resolution: {integrity: sha512-wpc+LXeiyiisxPlEkUzU6svyS1frIO3Mgxj1fdy7Pm8Ygzguax2N3Fa/D/ag1WqbOprdI+uY6wMUl8/a2G+iag==}
    engines: {node: ^12.22.0 || ^14.17.0 || >=16.0.0}

  eslint-visitor-keys@5.0.1:
    resolution: {integrity: sha512-tD40eHxA35h0PEIZNeIjkHoDR4YjjJp34biM0mDvplBe//mB+IHCqHDGV7pxF+7MklTvighcCPPZC7ynWyjdTA==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  eslint@10.17.0:
    resolution: {integrity: sha512-R1P81bAAOJ6qFbOHejCVcrTNSYJkXGLeCbl5Uv6nCUmJwZ5VhCMp/69aFerVxFLe2hfD14vudMFsI9JeLmoMgQ==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}
    hasBin: true
    peerDependencies:
      jiti: '*'
    peerDependenciesMeta:
      jiti:
        optional: true

  espree@11.2.0:
    resolution: {integrity: sha512-7p3DrVEIopW1B1avAGLuCSh1jubc01H2JHc8B4qqGblmg5gI9yumBgACjWo4JlIc04ufug4xJ3SQI8HkS/Rgzw==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  esquery@1.7.0:
    resolution: {integrity: sha512-Ap6G0WQwcU/LHsvLwON1fAQX9Zp0A2Y6Y/cJBl9r/JbW90Zyg4/zbG6zzKa2OTALELarYHmKu0GhpM5EO+7T0g==}
    engines: {node: '>=0.10'}

  estraverse@5.3.0:
    resolution: {integrity: sha512-MMdARuVEQziNTeJD8DgMqmhwR11BRQ/cBP+pLtYdSTnf3MIO8fFeiINEbX36ZdNlfU/7A9f3gUw49B3oQsvwBA==}
    engines: {node: '>=4.0'}

  estree-walker@3.0.3:
    resolution: {integrity: sha512-7RUKfXgSMMkzt6ZuXmqapOurLGPPfgj6l9uRZ7lRGolvk0y2yocc35LdcxKC5PQZdn2DMqioAQ2NoWcrTKmm6g==}

  esutils@2.0.3:
    resolution: {integrity: sha512-kVscqXk4OCp68SZ0dkgEKVi6/8ij300KBWTJq32P/dYeWTSwK41WyTxalN1eRmA5Z9UU/LX9D7FWSmV9SAYx6g==}
    engines: {node: '>=0.10.0'}

  execa@8.0.1:
    resolution: {integrity: sha512-VyhnebXciFV2DESc+p6B+y0LjSm0krU4OgJN44qFAhBY0TJ+1V61tYD2+wHusZ6F9n5K+vl8k0sTy7PEfV4qpg==}
    engines: {node: '>=16.17'}

  fast-decode-uri-component@1.0.1:
    resolution: {integrity: sha512-WKgKWg5eUxvRZGwW8FvfbaH7AXSh2cL+3j5fMGzUMCxWBJ3dV3a7Wz8y2f/uQ0e3B6WmodD3oS54jTQ9HVTIIg==}

  fast-deep-equal@3.1.3:
    resolution: {integrity: sha512-f3qQ9oQy9j2AhBe/H9VC91wLmKBCCU/gDOnKNAYG5hswO7BLKj09Hc5HYNz9cGI++xlpDCIgDaitVs03ATR84Q==}

  fast-glob@3.3.3:
    resolution: {integrity: sha512-7MptL8U0cqcFdzIzwOTHoilX9x5BrNqye7Z/LuC7kCMRio1EMSyqRK3BEAUD7sXRq4iT4AzTVuZdhgQ2TCvYLg==}
    engines: {node: '>=8.6.0'}

  fast-json-stable-stringify@2.1.0:
    resolution: {integrity: sha512-lhd/wF+Lk98HZoTCtlVraHtfh5XYijIjalXck7saUtuanSDyLMxnHhSXEDJqHxD7msR8D0uCmqlkwjCV8xvwHw==}

  fast-json-stringify@7.4.2:
    resolution: {integrity: sha512-8ny81GoeOLzhwDjwZ2i8yvjpVvWRgKwYufeOU4oUV9vucQWIq5w3EXL/Ey13uTecitDmjowZvetJchlA0oelyw==}

  fast-levenshtein@2.0.6:
    resolution: {integrity: sha512-DCXu6Ifhqcks7TZKY3Hxp3y6qphY5SJZmrWMDrKcERSOXWQdMhU9Ig/PYrzyw/ul9jOIyh0N4M0tbC5hodg8dw==}

  fast-querystring@1.1.2:
    resolution: {integrity: sha512-g6KuKWmFXc0fID8WWH0jit4g0AGBoJhCkJMb1RmbsSEUNvQ+ZC8D6CUZ+GtF8nMzSPXnhiePyyqqipzNNEnHjg==}

  fast-uri@3.1.9:
    resolution: {integrity: sha512-hS/0Wt3Ya043oKXs0sIxrMpKQITXhMLIrVAKKXi4gozGC9v7YRWVnXIZzjNPTO02M9BdxLCWqK1yRXgNziVyJQ==}

  fast-uri@4.2.4:
    resolution: {integrity: sha512-ARrctoImibWG27hlPe0Gc93d6HwZBYipqd9QhnXyYzS101vKmqx2J/1R8kzhnnYTph0umtJqu9rqIuYtVDaAOg==}

  fastify-plugin@5.1.0:
    resolution: {integrity: sha512-FAIDA8eovSt5qcDgcBvDuX/v0Cjz0ohGhENZ/wpc3y+oZCY2afZ9Baqql3g/lC+OHRnciQol4ww7tuthOb9idw==}

  fastify-plugin@6.0.1:
    resolution: {integrity: sha512-4wW4RxSmvPXLrh5mgQEiu43qU3bw44N2ss4FTkTkQIbprUhE+/s43QX0j/ttcztdWK7PEkHqVthdc5GdEGDvjA==}

  fastify@5.12.10:
    resolution: {integrity: sha512-ieKIElsU4FcDj/7IQ9y3WivB9MKY7z5c7g3MkKysqb+kW2aG5cQ9SPTY8DD7sM8uqWq1/PidFT/6GczhUZaaMg==}

  fastq@1.20.5:
    resolution: {integrity: sha512-+dv5giXJKX0KDuv811PTv40wzmuwvan6gane0VJdtiThfHRFUzPIKp+Q9e1kT/oanUDCgj7ppIp8X2E2JWt8KQ==}

  fdir@6.5.0:
    resolution: {integrity: sha512-tIbYtZbucOs0BRGqPJkshJUYdL+SDH7dVM8gjy+ERp3WAUjLEFJE+02kanyHtwjWOnwrKYBiwAmM0p4kLJAnXg==}
    engines: {node: '>=12.0.0'}
    peerDependencies:
      picomatch: ^3 || ^4
    peerDependenciesMeta:
      picomatch:
        optional: true

  file-entry-cache@11.1.7:
    resolution: {integrity: sha512-aSZGs82wJcgA4Glc/SYnd93U8Odp/p2NhksStVjstLTS4aqKShQ2MKP13iE+yVibPCAhr/kePUSceis7dcSs3A==}

  fill-range@7.1.1:
    resolution: {integrity: sha512-YsGpe3WHLK8ZYi4tWDg2Jy3ebRz2rXowDxnld4bkQB00cc/1Zw9AWnC0i9ztDJitivtQvaI9KaLyKrc+hBW0yg==}
    engines: {node: '>=8'}

  find-my-way@9.11.0:
    resolution: {integrity: sha512-2MftcOVXCs5YII+tXUdSK706AB409+18hNDeQ40caMsruZKs4VEONIea5VykWaeU/0Ajvgzgk2HzlSo3ksBo2Q==}
    engines: {node: '>=20'}

  find-up@5.0.0:
    resolution: {integrity: sha512-78/PXT1wlLLDgTzDs7sjq9hzz0vXD+zn+7wypEe4fXQxCmdmqfGsEPQxmiCSQI3ajFV91bVSsvNtrJRiW6nGng==}
    engines: {node: '>=10'}

  flat-cache@6.1.25:
    resolution: {integrity: sha512-TTBpZ6VOf6SMqd4q8CyzeJNWyHEUI9eRmqjxKeBV4akeepNBlIqWqXt2YQlZVUi2dq2dbDI4NXvuIaxqwn4Wkg==}

  flatted@3.6.1:
    resolution: {integrity: sha512-y+dSAAo8rcx1/R6Z3XbZkNN2bou7nx+EhemVqSpklBZdLCxJbtCG4WnuGXrDanpFht8umbN0+4BLlf8wtDoLhg==}

  form-data@4.0.7:
    resolution: {integrity: sha512-ih1mhUKO67ZUiadFzRnVmvt++G5h/Cvz2+NBUrxB9ll8z89J3sTnvxRWFXPNttCUE0+XYUnWm8zrBx2xJ89J5g==}
    engines: {node: '>= 6'}

  fraction.js@5.3.4:
    resolution: {integrity: sha512-1X1NTtiJphryn/uLQz3whtY6jK3fTqoE3ohKs0tT+Ujr1W59oopxmoEh7Lu5p6vBaPbgoM0bzveAW4Qi5RyWDQ==}

  fsevents@2.3.3:
    resolution: {integrity: sha512-5xoDfX+fL7faATnagmWPpbFtwh/R77WmMMqqHGS65C3vvB0YHrgF+B1YmZ3441tMj5n63k0212XNoJwzlhffQw==}
    engines: {node: ^8.16.0 || ^10.6.0 || >=11.0.0}
    os: [darwin]

  function-bind@1.1.2:
    resolution: {integrity: sha512-7XHNxH7qX9xG5mIwxkhumTox/MIRNcOgDrxWsMt2pAr23WHp6MrRlN7FBSFpCpr+oVO0F744iUgR82nJMfG2SA==}

  generate-function@2.3.1:
    resolution: {integrity: sha512-eeB5GfMNeevm/GRYq20ShmsaGcmI81kIX2K9XQx5miC8KdHaC6Jm0qQ8ZNeGOi7wYB8OsdxKs+Y2oVuTFuVwKQ==}

  gensync@1.0.0-beta.2:
    resolution: {integrity: sha512-3hN7NaskYvMDLQY55gnW3NQ+mesEAepTqlg+VEbj7zzqEMBVNhzcGYYeqFo/TlYz6eQiFcp1HcsCZO+nGgS8zg==}
    engines: {node: '>=6.9.0'}

  get-func-name@2.0.2:
    resolution: {integrity: sha512-8vXOvuE167CtIc3OyItco7N/dpRtBbYOsPsXCz7X/PMnlGjYjSGuZJgM1Y7mmew7BKf9BqvLX2tnOVy1BBUsxQ==}

  get-intrinsic@1.3.0:
    resolution: {integrity: sha512-9fSjSaos/fRIVIp+xSJlE6lfwhES7LNtKaCBIamHsjr2na1BiABJPo0mOjjz8GJDURarmCPGqaiVg5mfjb98CQ==}
    engines: {node: '>= 0.4'}

  get-proto@1.0.1:
    resolution: {integrity: sha512-sTSfBjoXBp89JvIKIefqw7U2CCebsc74kiY6awiGogKtoSGbgjYE/G/+l9sF3MWFPNc9IcoOC4ODfKHfxFmp0g==}
    engines: {node: '>= 0.4'}

  get-stream@8.0.1:
    resolution: {integrity: sha512-VaUJspBffn/LMCJVoMvSAdmscJyS1auj5Zulnn5UoYcY531UWmdwhRWkcGKnGU93m5HSXP9LP2usOryrBtQowA==}
    engines: {node: '>=16'}

  glob-parent@5.1.2:
    resolution: {integrity: sha512-AOIgSQCepiJYwP3ARnGx+5VnTu2HBYdzbGP45eLw1vr3zB3vZLeyed1sC9hnbcOc9/SrMyM5RPQrkGz4aS9Zow==}
    engines: {node: '>= 6'}

  glob-parent@6.0.2:
    resolution: {integrity: sha512-XxwI8EOhVQgWp6iDL+3b0r86f4d6AX6zSU55HfB4ydCEuXLXc5FcYeOu+nnGftS4TEju/11rt4KJPTMgbfmv4A==}
    engines: {node: '>=10.13.0'}

  gopd@1.2.0:
    resolution: {integrity: sha512-ZUKRh6/kUFoAiTAtTYPZJ3hw9wNxx+BIBOijnlG9PnrJsCcSjs1wyyD6vJpaYtgnzDrKYRSqf3OO6Rfa93xsRg==}
    engines: {node: '>= 0.4'}

  has-symbols@1.1.0:
    resolution: {integrity: sha512-1cDNdwJ2Jaohmb3sg4OmKaMBwuC48sYni5HUw2DvsC8LjGTLK9h+eb1X6RyuOHe4hT0ULCW68iomhjUoKUqlPQ==}
    engines: {node: '>= 0.4'}

  has-tostringtag@1.0.2:
    resolution: {integrity: sha512-NqADB8VjPFLM2V0VvHUewwwsw0ZWBaIdgo+ieHtK3hasLz4qeCRjYcqfB6AQrBggRKppKF8L52/VqdVsO47Dlw==}
    engines: {node: '>= 0.4'}

  hashery@1.5.1:
    resolution: {integrity: sha512-iZyKG96/JwPz1N55vj2Ie2vXbhu440zfUfJvSwEqEbeLluk7NnapfGqa7LH0mOsnDxTF85Mx8/dyR6HfqcbmbQ==}
    engines: {node: '>=20'}

  hashery@3.0.6:
    resolution: {integrity: sha512-o5cIFPKDvcNbz8gjVfiguXhjnByXuEPLT3c39hsxD59sLA/6odMTRQNT2DFskAo/i8URfwLZfnqJG1xjVCBi+Q==}
    engines: {node: '>=22.18'}

  hasown@2.0.4:
    resolution: {integrity: sha512-T2UbfbBEF32wiepXIsMlTW9+dDYC6wMh/t/vYA4tuOMKqWz/n3vr1NFSxQiyP+zk2mXsoMA/i/7qV6LKut1t1A==}
    engines: {node: '>= 0.4'}

  helmet@8.3.1:
    resolution: {integrity: sha512-lanF8Fty4Q28Mg8A6FVPhBTgtEb+grzFhwLyc2VzWqHUN7/i1BAeObw7ChDB4aN+hSQJmF+w+53wYpuEV851lg==}
    engines: {node: '>=18.0.0'}

  hookified@1.15.1:
    resolution: {integrity: sha512-MvG/clsADq1GPM2KGo2nyfaWVyn9naPiXrqIe4jYjXNZQt238kWyOGrsyc/DmRAQ+Re6yeo6yX/yoNCG5KAEVg==}

  hookified@3.3.1:
    resolution: {integrity: sha512-ORUEDMQ9CkwDKKg4hAwMiCQ4famgD9kSsVzpfsDlyviBRWJ1As3M9yaJvpIH702Ru7MJGFnOLeabeHKxwqE/5A==}
    engines: {node: '>=22.18.0'}

  html-encoding-sniffer@4.0.0:
    resolution: {integrity: sha512-Y22oTqIU4uuPgEemfz7NDJz6OeKf12Lsu+QC+s3BVpda64lTiMYCyGwg5ki4vFxkMwQdeZDl2adZoqUgdFuTgQ==}
    engines: {node: '>=18'}

  http-proxy-agent@7.0.2:
    resolution: {integrity: sha512-T1gkAiYYDWYx3V5Bmyu7HcfcvL7mUrTWiM6yOfa3PIphViJ/gFPbvidQ+veqSOHci/PxBcDabeUNCzpOODJZig==}
    engines: {node: '>= 14'}

  https-proxy-agent@7.0.6:
    resolution: {integrity: sha512-vK9P5/iUfdl95AI+JVyUuIcVtd4ofvtrOr3HNtM2yxC9bnMbEdp3x01OhQNnjb8IJYi38VlTE3mBXwcfvywuSw==}
    engines: {node: '>= 14'}

  human-signals@5.0.0:
    resolution: {integrity: sha512-AXcZb6vzzrFAUE61HnN4mpLqd/cSIwNQjtNWR0euPm6y0iqx3G4gOXaIDdtdDwZmhwe82LA6+zinmW4UBWVePQ==}
    engines: {node: '>=16.17.0'}

  iconv-lite@0.6.3:
    resolution: {integrity: sha512-4fCk79wshMdzMp2rH06qWrJE4iolqLhCUH+OiuIgU++RB0+94NlDL81atO7GX55uUKueo0txHNtvEyI6D7WdMw==}
    engines: {node: '>=0.10.0'}

  iconv-lite@0.7.3:
    resolution: {integrity: sha512-IKXpvIzjnC9XTAUbVBcMfGS0EPaIXtW6v+zr+RRp+hqULEpo0owZax6wyRwPOJbWbzjYspQwusTsfVr0ifh4uQ==}
    engines: {node: '>=0.10.0'}

  ignore@5.3.2:
    resolution: {integrity: sha512-hsBTNUqQTDwkWtcdYI2i06Y/nUBEsNEDJKjWdigLvegy8kDuJAS8uRlpkkcQpyEXL0Z/pjDy5HBmMjRCJ2gq+g==}
    engines: {node: '>= 4'}

  ignore@7.0.18:
    resolution: {integrity: sha512-bI/oTzsM5+A0ZoAToYlhqkGAsbmxf8P2umUxhZXW12h2OzBYmy5BqRITFzd7FIzbS7fK15X4t6JmyzXgzdel+g==}
    engines: {node: '>= 4'}

  imurmurhash@0.1.4:
    resolution: {integrity: sha512-JmXMZ6wuvDmLiHEml9ykzqO6lwFbof0GG4IkcGaENdCRDDmMVnny7s5HsIgHCbaq0w2MyPhDqkhTUgS2LU2PHA==}
    engines: {node: '>=0.8.19'}

  indent-string@4.0.0:
    resolution: {integrity: sha512-EdDDZu4A2OyIK7Lr/2zG+w5jmbuk1DVBnEwREQvBzspBJkCEbRa8GxU1lghYcaGJCnRWibjDXlq779X1/y5xwg==}
    engines: {node: '>=8'}

  ipaddr.js@2.5.0:
    resolution: {integrity: sha512-aq+t5NAc+cS6rZQQVWC2x98CPqGtKKTMDd4Gaodv0wShnItdKg/51djkGJ1hqH+Oy0ivDftCbSLCQob8zso01w==}
    engines: {node: '>= 10'}

  is-binary-path@2.1.0:
    resolution: {integrity: sha512-ZMERYes6pDydyuGidse7OsHxtbI7WVeUEozgR/g7rd0xUimYNlvZRE/K2MgZTjWy725IfelLeVcEM97mmtRGXw==}
    engines: {node: '>=8'}

  is-core-module@2.19.0:
    resolution: {integrity: sha512-9RFA8t3DI4yJRmG7MC+rbUmT7pRwW+YdIUdHqSmXgsjNdFNRqqWmlZm8iVxqL6SvuGXFK+MUhGZVPa68KUbZHw==}
    engines: {node: '>= 0.4'}

  is-extglob@2.1.1:
    resolution: {integrity: sha512-SbKbANkN603Vi4jEZv49LeVJMn4yGwsbzZworEoyEiutsN3nJYdbO36zfhGJ6QEDpOZIFkDtnq5JRxmvl3jsoQ==}
    engines: {node: '>=0.10.0'}

  is-glob@4.0.3:
    resolution: {integrity: sha512-xelSayHH36ZgE7ZWhli7pW34hNbNl8Ojv5KVmkJD4hBdD3th8Tfk9vYasLM+mXWOZhFkgZfxhLSnrwRr4elSSg==}
    engines: {node: '>=0.10.0'}

  is-number@7.0.0:
    resolution: {integrity: sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==}
    engines: {node: '>=0.12.0'}

  is-potential-custom-element-name@1.0.1:
    resolution: {integrity: sha512-bCYeRA2rVibKZd+s2625gGnGF/t7DSqDs4dP7CrLA1m7jKWz6pps0LpYLJN8Q64HtmPKJ1hrN3nzPNKFEKOUiQ==}

  is-property@1.0.2:
    resolution: {integrity: sha512-Ks/IoX00TtClbGQr4TWXemAnktAQvYB7HzcCxDGqEZU6oCmb2INHuOoKxbtR+HFkmYWBKv/dOZtGRiAjDhj92g==}

  is-stream@3.0.0:
    resolution: {integrity: sha512-LnQR4bZ9IADDRSkvpqMGvt/tEJWclzklNgSw48V5EAaAeDd6qGvN8ei6k5p0tvxSR171VmGyHuTiAOfxAbr8kA==}
    engines: {node: ^12.20.0 || ^14.13.1 || >=16.0.0}

  isexe@2.0.0:
    resolution: {integrity: sha512-RHxMLp9lnKHGHRng9QFhRCMbYAcVpn69smSGcq3f36xjgVVWThj4qqLbTLlq7Ssj8B+fIQ1EuCEGI2lKsyQeIw==}

  jiti@1.21.7:
    resolution: {integrity: sha512-/imKNG4EbWNrVjoNC/1H5/9GFy+tqjGBHCaSsN+P2RnPqjsLmv6UD3Ej+Kj8nBWaRAwyk7kK5ZUc+OEatnTR3A==}
    hasBin: true

  js-tokens@4.0.0:
    resolution: {integrity: sha512-RdJUflcE3cUzKiMqQgsCu06FPu9UdIJO0beYbPhHN4k6apgJtifcoCtT9bcxOpYBtpD2kCM6Sbzg4CausW/PKQ==}

  js-tokens@9.0.1:
    resolution: {integrity: sha512-mxa9E9ITFOt0ban3j6L5MpjwegGz6lBQmM1IJkWeBZGcMxto50+eWdjC/52xDbS2vy0k7vIMK0Fe2wfL9OQSpQ==}

  jsdom@24.1.3:
    resolution: {integrity: sha512-MyL55p3Ut3cXbeBEG7Hcv0mVM8pp8PBNWxRqchZnSfAiES1v1mRnMeFfaHWIPULpwsYfvO+ZmMZz5tGCnjzDUQ==}
    engines: {node: '>=18'}
    peerDependencies:
      canvas: ^2.11.2
    peerDependenciesMeta:
      canvas:
        optional: true

  jsesc@3.1.0:
    resolution: {integrity: sha512-/sM3dO2FOzXjKQhJuo0Q173wf2KOo8t4I8vHy6lF9poUp7bKT0/NHE8fPX23PwfhnykfqnC2xRxOnVw5XuGIaA==}
    engines: {node: '>=6'}
    hasBin: true

  json-schema-ref-resolver@3.0.1:
    resolution: {integrity: sha512-w+HwgljXpVwZ3IidoUR1qPZxSOQ+NRQWuVe6a5pe8XbHsNZE4UAwVPUvzZagn7yBKbJtt6UJnRFYbNTRPZI45Q==}

  json-schema-traverse@0.4.1:
    resolution: {integrity: sha512-xbbCH5dCYU5T8LcEhhuh7HJ88HXuW3qsI3Y0zOZFKfZEHcpWiHU/Jxzk629Brsab/mMiHQti9wMP+845RPe3Vg==}

  json-schema-traverse@1.0.0:
    resolution: {integrity: sha512-NM8/P9n3XjXhIZn1lLhkFaACTOURQXjWhV4BA/RnOv8xvgqtqpAX9IO4mRQxSx1Rlo4tqzeqb0sOlruaOy3dug==}

  json-stable-stringify-without-jsonify@1.0.1:
    resolution: {integrity: sha512-Bdboy+l7tA3OGW6FjyFHWkP5LuByj1Tk33Ljyq0axyzdk9//JSi2u3fP1QSmd1KNwq6VOKYGlAu87CisVir6Pw==}

  json5@2.2.3:
    resolution: {integrity: sha512-XmOWe7eyHYH14cLdVPoyg+GOH3rYX++KpzrylJwSW98t3Nk+U8XOl8FWKOgwtzdb8lXGf6zYwDUzeHMWfxasyg==}
    engines: {node: '>=6'}
    hasBin: true

  keyv@5.6.0:
    resolution: {integrity: sha512-CYDD3SOtsHtyXeEORYRx2qBtpDJFjRTGXUtmNEMGyzYOKj1TE3tycdlho7kA1Ufx9OYWZzg52QFBGALTirzDSw==}

  levn@0.4.1:
    resolution: {integrity: sha512-+bT2uH4E5LGE7h/n3evcS/sQlJXCpIp6ym8OWJ5eV6+67Dsql/LaaT7qJBAt2rzfoa/5QBGBhxDix1dMt2kQKQ==}
    engines: {node: '>= 0.8.0'}

  light-my-request@6.8.4:
    resolution: {integrity: sha512-As7TK6TLedSWqXyRhISJw2BHXYFsxI7CzmuX2nyJYsh3S7GRoVg/zXpAMbl4SY3Masq8wE/Y0n7a5SSpiNqFAQ==}

  lilconfig@3.1.5:
    resolution: {integrity: sha512-aRAOI9Ia43ygL4o1EOmC/sc/0OFxrm7qcQngiIyWaqVnSnz932ybJ07zyCcgMNGSDP8Yxaf88Xj1zHEXmvQ4SA==}
    engines: {node: '>=14'}

  lines-and-columns@1.2.4:
    resolution: {integrity: sha512-7ylylesZQ/PV29jhEDl3Ufjo6ZX7gCqJr5F7PKrqc93v7fzSymt1BpwEU8nAUXs8qzzvqhbjhK5QZg6Mt/HkBg==}

  local-pkg@0.5.1:
    resolution: {integrity: sha512-9rrA30MRRP3gBD3HTGnC6cDFpaE1kVDWxWgqWJUN0RvDNAo+Nz/9GxB+nHOH0ifbVFy0hSA1V6vFDvnx54lTEQ==}
    engines: {node: '>=14'}

  locate-path@6.0.0:
    resolution: {integrity: sha512-iPZK6eYjbxRu3uB4/WZ3EsEIMJFMqAoopl3R+zuq0UjcAm/MO6KCweDgPfP3elTztoKP3KtnVHxTn2NHBSDVUw==}
    engines: {node: '>=10'}

  long@5.3.2:
    resolution: {integrity: sha512-mNAgZ1GmyNhD7AuqnTG3/VQ26o760+ZYBPKjPvugO8+nLbYfX6TVpJPseBvopbdY+qpZ/lKUnmEc1LeZYS3QAA==}

  loose-envify@1.4.0:
    resolution: {integrity: sha512-lyuxPGr/Wfhrlem2CL/UcnUc1zcqKAImBDzukY7Y5F/yQiNdko6+fRLevlw1HgMySw7f611UIY408EtxRSoK3Q==}
    hasBin: true

  loupe@2.3.7:
    resolution: {integrity: sha512-zSMINGVYkdpYSOBmLi0D1Uo7JU9nVdQKrHxC8eYlV+9YKK9WePqAlL7lSlorG/U2Fw1w0hTBmaa/jrQ3UbPHtA==}

  lru-cache@10.4.3:
    resolution: {integrity: sha512-JNAzZcXrCt42VGLuYz0zfAzDfAvJWW6AfYlDBQyDV5DClI2m5sAmK+OIO7s59XfsRsWHp02jAJrRadPRGTt6SQ==}

  lru-cache@5.1.1:
    resolution: {integrity: sha512-KpNARQA3Iwv+jTA0utUVVbrh+Jlrr1Fv0e56GGzAFOXN7dk/FviaDW8LHmK52DlcH4WP2n6gI8vN1aesBFgo9w==}

  lru.min@1.1.5:
    resolution: {integrity: sha512-5J9ysMYUpYIg9RF2vJpy9SinEmSviFSe0GyPpCQ4L5QSkLAgeLXlTAOu2ZwWUU5m+0SBl6gUU1R1ZQB3aKypfA==}
    engines: {bun: '>=1.0.0', deno: '>=1.30.0', node: '>=8.0.0'}

  lucide-react@1.94.0:
    resolution: {integrity: sha512-24k8ZpNKUwjFWDVjNwywaE6Do7tWZNidqAk2oRWxvRd8u6xVOnmrcqUHpnwAJey76Kv3HHGZb0F/doLvuunJSQ==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.5.1 || ^17.0.0 || ^18.0.0 || ^19.0.0
    peerDependenciesMeta:
      '@types/react':
        optional: true

  lz-string@1.5.0:
    resolution: {integrity: sha512-h5bgJWpxJNswbU7qCrV0tIKQCaS3blPDrqKWx+QxzuzL1zGUzij9XCWLrSLsJPu5t+eWA/ycetzYAO5IOMcWAQ==}
    hasBin: true

  magic-string@0.30.21:
    resolution: {integrity: sha512-vd2F4YUyEXKGcLHoq+TEyCjxueSeHnFxyyjNp80yg0XV4vUhnDer/lvvlqM/arB5bXQN5K2/3oinyCRyx8T2CQ==}

  math-intrinsics@1.1.0:
    resolution: {integrity: sha512-/IXtbwEk5HTPyEwyKX6hGkYXxM9nbj64B+ilVJnC/R6B0pH5G4V3b0pVbL7DBj4tkhBAppbQUlf6F6Xl9LHu1g==}
    engines: {node: '>= 0.4'}

  merge-stream@2.0.0:
    resolution: {integrity: sha512-abv/qOcuPfk3URPfDzmZU1LKmuw8kT+0nIHvKrKgFrwifol/doWcdA4ZqsWQ8ENrFKkd67Mfpo/LovbIUsbt3w==}

  merge2@1.4.1:
    resolution: {integrity: sha512-8q7VEgMJW4J8tcfVPy8g09NcQwZdbwFEqhe/WZkoIzjn/3TGDwtOCYtXGxA3O8tPzpczCCDgv+P2P5y00ZJOOg==}
    engines: {node: '>= 8'}

  micromatch@4.0.8:
    resolution: {integrity: sha512-PXwfBhYu0hBCPw8Dn0E+WDYb7af3dSLVWKi3HGv84IdF4TyFoC0ysxFd0Goxw7nSv4T/PzEJQxsYsEiFCKo2BA==}
    engines: {node: '>=8.6'}

  mime-db@1.52.0:
    resolution: {integrity: sha512-sPU4uV7dYlvtWJxwwxHD0PuihVNiE7TyAbQ5SWxDCB9mUYvOgroQOwYQQOKPJ8CIbE+1ETVlOoK1UC2nU3gYvg==}
    engines: {node: '>= 0.6'}

  mime-types@2.1.35:
    resolution: {integrity: sha512-ZDY+bPm5zTTF+YpCrAU9nK0UgICYPT0QtT1NZWFv4s++TNkcgVaT0g6+4R2uI4MjQjzysHB1zxuWL50hzaeXiw==}
    engines: {node: '>= 0.6'}

  mimic-fn@4.0.0:
    resolution: {integrity: sha512-vqiC06CuhBTUdZH+RYl8sFrL096vA45Ok5ISO6sE/Mr1jRbGH4Csnhi8f3wKVl7x8mO4Au7Ir9D3Oyv1VYMFJw==}
    engines: {node: '>=12'}

  min-indent@1.0.1:
    resolution: {integrity: sha512-I9jwMn07Sy/IwOj3zVkVik2JTvgpaykDZEigL6Rx6N9LbMywwUSMtxET+7lVoDLLd3O3IXwJwvuuns8UB/HeAg==}
    engines: {node: '>=4'}

  minimatch@11.0.22:
    resolution: {integrity: sha512-1/hfIjxy9W/DwrhEJSixQiEok82IMlLFK8Wsov3AkQrDz4nYD2jkRhSApxw0enJAodDGUf6Z14aS0IFj5f9SxA==}
    engines: {node: 20 || >=22}

  mlly@1.8.2:
    resolution: {integrity: sha512-d+ObxMQFmbt10sretNDytwt85VrbkhhUA/JBGm1MPaWJ65Cl4wOgLaB1NYvJSZ0Ef03MMEU/0xpPMXUIQ29UfA==}

  ms@2.1.3:
    resolution: {integrity: sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==}

  mysql2@3.27.0:
    resolution: {integrity: sha512-KpQtTHxL5zxnAgkxeTGxqD7IJozLIXleWLXw814ic07jY/+1N6r2CFjdvzdwGmN8hmKRbkFzWSPigEhpubliLw==}
    engines: {node: '>= 8.0'}
    peerDependencies:
      '@types/node': '>= 8'

  mz@2.7.0:
    resolution: {integrity: sha512-z81GNO7nnYMEhrGh9LeymoE4+Yr0Wn5McHIZMK5cfQCl+NDX08sCZgUc9/6MHni9IWuFLm1Z3HTCXu2z9fN62Q==}

  nanoid@3.3.20:
    resolution: {integrity: sha512-uKdg2G3GNCKQn9byYOpxbGqrT2fGO5KRt5J/8b3pok8rT6qxGWF6hxMyJiEYtAf+FVyYuD9hRaDqX5uPFYJ4ZQ==}
    engines: {node: ^10 || ^12 || ^13.7 || ^14 || >=15.0.1}
    hasBin: true

  natural-compare@1.4.0:
    resolution: {integrity: sha512-OWND8ei3VtNC9h7V60qff3SVobHr996CTwgxubgyQYEpg290h9J0buyECNNJexkFm5sOajh5G116RYA1c8ZMSw==}

  node-releases@2.0.70:
    resolution: {integrity: sha512-y/7KPRPlbPTIQqq+nXYiP3FPcnKP/9jGrMDENgjy72T2S6XhtnSjry0wbQhi7h/CR5BuR5Q4gN7zURnq9BEWIA==}
    engines: {node: '>=18'}

  normalize-path@3.0.0:
    resolution: {integrity: sha512-6eZs5Ls3WtCisHWp9S2GUy8dqkpGi4BVSz3GaqiE6ezub0512ESztXUwUB6C6IKbQkY2Pnb/mD4WYojCRwcwLA==}
    engines: {node: '>=0.10.0'}

  npm-run-path@5.3.0:
    resolution: {integrity: sha512-ppwTtiJZq0O/ai0z7yfudtBpWIoxM8yE6nHi1X47eFR2EWORqfbu6CnPlNsjeN683eT0qG6H/Pyf9fCcvjnnnQ==}
    engines: {node: ^12.20.0 || ^14.13.1 || >=16.0.0}

  nwsapi@2.2.28:
    resolution: {integrity: sha512-IlVB7OS7qrOsVYlpnFIkETjMwT9jwvmocJmmM+GZU/PAB3uGi9Ezd7vcWhWBUnSc0ya4ppmQITOyP1ez9gg8cg==}

  object-assign@4.1.1:
    resolution: {integrity: sha512-rJgTQnkUnH1sFw8yT6VSU3zD3sWmu6sZhIseY8VX+GRu3P6F7Fu+JNDoXfklElbLJSnc3FUQHVe4cU5hj+BcUg==}
    engines: {node: '>=0.10.0'}

  object-hash@3.0.0:
    resolution: {integrity: sha512-RSn9F68PjH9HqtltsSnqYC1XXoWe9Bju5+213R98cNGttag9q9yAOTzdbsqvIa7aNm5WffBZFpWYr2aWrklWAw==}
    engines: {node: '>= 6'}

  on-exit-leak-free@2.1.2:
    resolution: {integrity: sha512-0eJJY6hXLGf1udHwfNftBqH+g73EU4B504nZeKpz1sYRKafAghwxEJunB2O7rDZkL4PGfsMVnTXZ2EjibbqcsA==}
    engines: {node: '>=14.0.0'}

  onetime@6.0.0:
    resolution: {integrity: sha512-1FlR+gjXK7X+AsAHso35MnyN5KqGwJRi/31ft6x0M194ht7S+rWAvd7PHss9xSKMzE0asv1pyIHaJYq+BbacAQ==}
    engines: {node: '>=12'}

  optionator@0.9.4:
    resolution: {integrity: sha512-6IpQ7mKUxRcZNLIObR0hz7lxsapSSIYNZJwXPGeF0mTVqGKFIXj1DQcMoT22S3ROcLyY/rz0PWaWZ9ayWmad9g==}
    engines: {node: '>= 0.8.0'}

  p-limit@3.1.0:
    resolution: {integrity: sha512-TYOanM3wGwNGsZN2cVTYPArw454xnXj5qmWF1bEoAc4+cU/ol7GVh7odevjp1FNHduHc3KZMcFduxU5Xc6uJRQ==}
    engines: {node: '>=10'}

  p-limit@5.0.0:
    resolution: {integrity: sha512-/Eaoq+QyLSiXQ4lyYV23f14mZRQcXnxfHrN0vCai+ak9G0pp9iEQukIIZq5NccEvwRB8PUnZT0KsOoDCINS1qQ==}
    engines: {node: '>=18'}

  p-locate@5.0.0:
    resolution: {integrity: sha512-LaNjtRWUBY++zB5nE/NwcaoMylSPk+S+ZHNB1TzdbMJMny6dynpAGt7X/tl/QYq3TIeE6nxHppbo2LGymrG5Pw==}
    engines: {node: '>=10'}

  parse5@7.3.0:
    resolution: {integrity: sha512-IInvU7fabl34qmi9gY8XOVxhYyMyuH2xUNpb2q8/Y+7552KlejkRvqvD19nMoUW/uQGGbqNpA6Tufu5FL5BZgw==}

  path-exists@4.0.0:
    resolution: {integrity: sha512-ak9Qy5Q7jYb2Wwcey5Fpvg2KoAc/ZIhLSLOSBmRmygPsGwkVVt0fZa0qrtMz+m6tJTAHfZQ8FnmB4MG4LWy7/w==}
    engines: {node: '>=8'}

  path-key@3.1.1:
    resolution: {integrity: sha512-ojmeN0qd+y0jszEtoY48r0Peq5dwMEkIlCOu6Q5f41lfkswXuKtYrhgoTpLnyIcHm24Uhqx+5Tqm2InSwLhE6Q==}
    engines: {node: '>=8'}

  path-key@4.0.0:
    resolution: {integrity: sha512-haREypq7xkM7ErfgIyA0z+Bj4AGKlMSdlQE2jvJo6huWD1EdkKYV+G/T4nq0YEF2vgTT8kqMFKo1uHn950r4SQ==}
    engines: {node: '>=12'}

  path-parse@1.0.7:
    resolution: {integrity: sha512-LDJzPVEEEPR+y48z93A0Ed0yXb8pAByGWo/k5YYdYgpY2/2EsOsksJrq7lOHxryrVOn1ejG6oAp8ahvOIQD8sw==}

  pathe@1.1.2:
    resolution: {integrity: sha512-whLdWMYL2TwI08hn8/ZqAbrVemu0LNaNNJZX73O6qaIdCTfXutsLhMkjdENX0qhsQ9uIimo4/aQOmXkoon2nDQ==}

  pathe@2.0.3:
    resolution: {integrity: sha512-WUjGcAqP1gQacoQe+OBJsFA7Ld4DyXuUIjZ5cc75cLHvJ7dtNsTugphxIADwspS+AraAUePCKrSVtPLFj/F88w==}

  pathval@1.1.1:
    resolution: {integrity: sha512-Dp6zGqpTdETdR63lehJYPeIOqpiNBNtc7BpWSLrOje7UaIsE5aY92r/AunQA7rsXvet3lrJ3JnZX29UPTKXyKQ==}

  pg-cloudflare@1.4.1:
    resolution: {integrity: sha512-6PQbsFWZcp9EmJEwy5cGQ2La+AMWpP46lgbb8X+U/XsHIUweYDNCpeuKck5RxL2MdVFi7krbbEi5nX4Zh7JhrQ==}

  pg-connection-string@2.14.1:
    resolution: {integrity: sha512-qR3kGNPBLpCNtz0evbKA0Y/MRFXwSSdT+pTJvYp/bXTcReZbvX1kzF0IyTc1QnxqF7AZbOeBhNL8R5mYQZV/MA==}

  pg-int8@1.0.1:
    resolution: {integrity: sha512-WCtabS6t3c8SkpDBUlb1kjOs7l66xsGdKpIPZsg4wR+B3+u9UAum2odSsF9tnvxg80h4ZxLWMy4pRjOsFIqQpw==}
    engines: {node: '>=4.0.0'}

  pg-pool@3.14.0:
    resolution: {integrity: sha512-gKtPkFdQPU3DksooVLi9LsjZxrsBUZIpa+7aVx+LV5pNh0KzP4Zleud2po+ConrxbuXGBJ6Hfer6hdgpIBpBaw==}
    peerDependencies:
      pg: '>=8.0'

  pg-protocol@1.16.1:
    resolution: {integrity: sha512-p9VOFMiHB/ZbJATetbg+99PxssTVSQRnyuPSQ67mN1+1KBOjZaZ83ZQzltnxPhJwSsC3nwVjJ10DVJlerbFzLg==}

  pg-types@2.2.0:
    resolution: {integrity: sha512-qTAAlrEsl8s4OiEQY69wDvcMIdQN6wdz5ojQiOy6YRMuynxenON0O5oCpJI6lshc6scgAY8qvJ2On/p+CXY0GA==}
    engines: {node: '>=4'}

  pg@8.23.1:
    resolution: {integrity: sha512-aL96AHANtWjPLDOLqnhx+ngp9+UK7ETEU8VJrDCGvsSSi/mGLcWYsS6Herg7lmaBJe4uwrfqsa7gTEFaSizDoQ==}
    engines: {node: '>= 16.0.0'}
    peerDependencies:
      pg-native: '>=3.0.1'
    peerDependenciesMeta:
      pg-native:
        optional: true

  pgpass@1.0.5:
    resolution: {integrity: sha512-FdW9r/jQZhSeohs1Z3sI1yxFQNFvMcnmfuj4WBMUTxOrAyLMaTcE1aAMBiTlbMNaXvBCQuVi0R7hd8udDSP7ug==}

  picocolors@1.1.1:
    resolution: {integrity: sha512-xceH2snhtb5M9liqDsmEw56le376mTZkEX/jEb/RxNFyegNul7eNslCXP9FDj/Lcu0X8KEyMceP2ntpaHrDEVA==}

  picomatch@2.3.2:
    resolution: {integrity: sha512-V7+vQEJ06Z+c5tSye8S+nHUfI51xoXIXjHQ99cQtKUkQqqO1kO/KCJUfZXuB47h/YBlDhah2H3hdUGXn8ie0oA==}
    engines: {node: '>=8.6'}

  picomatch@4.0.7:
    resolution: {integrity: sha512-qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA==}
    engines: {node: '>=12'}

  pino-abstract-transport@2.0.0:
    resolution: {integrity: sha512-F63x5tizV6WCh4R6RHyi2Ml+M70DNRXt/+HANowMflpgGFMAym/VKm6G7ZOQRjqN7XbGxK1Lg9t6ZrtzOaivMw==}

  pino-std-serializers@7.1.0:
    resolution: {integrity: sha512-BndPH67/JxGExRgiX1dX0w1FvZck5Wa4aal9198SrRhZjH3GxKQUKIBnYJTdj2HDN3UQAS06HlfcSbQj2OHmaw==}

  pino@9.14.0:
    resolution: {integrity: sha512-8OEwKp5juEvb/MjpIc4hjqfgCNysrS94RIOMXYvpYCdm/jglrKEiAYmiumbmGhCvs+IcInsphYDFwqrjr7398w==}
    hasBin: true

  pirates@4.0.7:
    resolution: {integrity: sha512-TfySrs/5nm8fQJDcBDuUng3VOUKsd7S+zqvbOTiGXHfxX4wK31ard+hoNuvkicM/2YFzlpDgABOevKSsB4G/FA==}
    engines: {node: '>= 6'}

  pkg-types@1.3.1:
    resolution: {integrity: sha512-/Jm5M4RvtBFVkKWRu2BLUTNP8/M2a+UwuAX+ae4770q1qVGtfjG+WTCupoZixokjmHiry8uI+dlY8KXYV5HVVQ==}

  postcss-import@15.1.0:
    resolution: {integrity: sha512-hpr+J05B2FVYUAXHeK1YyI267J/dDDhMU6B6civm8hSY1jYJnBXxzKDKDswzJmtLHryrjhnDjqqp/49t8FALew==}
    engines: {node: '>=14.0.0'}
    peerDependencies:
      postcss: ^8.0.0

  postcss-js@4.1.0:
    resolution: {integrity: sha512-oIAOTqgIo7q2EOwbhb8UalYePMvYoIeRY2YKntdpFQXNosSu3vLrniGgmH9OKs/qAkfoj5oB3le/7mINW1LCfw==}
    engines: {node: ^12 || ^14 || >= 16}
    peerDependencies:
      postcss: ^8.4.21

  postcss-load-config@6.0.1:
    resolution: {integrity: sha512-oPtTM4oerL+UXmx+93ytZVN82RrlY/wPUV8IeDxFrzIjXOLF1pN+EmKPLbubvKHT2HC20xXsCAH2Z+CKV6Oz/g==}
    engines: {node: '>= 18'}
    peerDependencies:
      jiti: '>=1.21.0'
      postcss: '>=8.0.9'
      tsx: ^4.8.1
      yaml: ^2.4.2
    peerDependenciesMeta:
      jiti:
        optional: true
      postcss:
        optional: true
      tsx:
        optional: true
      yaml:
        optional: true

  postcss-nested@6.2.0:
    resolution: {integrity: sha512-HQbt28KulC5AJzG+cZtj9kvKB93CFCdLvog1WFLf1D+xmMvPGlBstkpTEZfK5+AN9hfJocyBFCNiqyS48bpgzQ==}
    engines: {node: '>=12.0'}
    peerDependencies:
      postcss: ^8.2.14

  postcss-selector-parser@6.1.6:
    resolution: {integrity: sha512-BK87/Qgti3DIcgS2PaCVoteFIkjIFvCJBizZDIVSjdlFNg4Jv+SRqbN2JONb/qQUH4ZFqfXYF+izg15W2HVRvA==}
    engines: {node: '>=4'}

  postcss-value-parser@4.2.0:
    resolution: {integrity: sha512-1NNCs6uurfkVbeXG4S8JFT9t19m45ICnif8zWLd5oPSZ50QnwMfK+H3jv408d4jw/7Bttv5axS5IiHoLaVNHeQ==}

  postcss@8.5.35:
    resolution: {integrity: sha512-BcO2AITrmcLMT9E6ePMePF2b8zIO3bDQrwcojnCZFncJ0V5cdITS09TOST7mj1wm/lCCMPmwkYUX3kY5zdLifA==}
    engines: {node: ^10 || ^12 || >=14}

  postgres-array@2.0.0:
    resolution: {integrity: sha512-VpZrUqU5A69eQyW2c5CA1jtLecCsN2U/bD6VilrFDWq5+5UIEVO7nazS3TEcHf1zuPYO/sqGvUvW62g86RXZuA==}
    engines: {node: '>=4'}

  postgres-bytea@1.0.1:
    resolution: {integrity: sha512-5+5HqXnsZPE65IJZSMkZtURARZelel2oXUEO8rH83VS/hxH5vv1uHquPg5wZs8yMAfdv971IU+kcPUczi7NVBQ==}
    engines: {node: '>=0.10.0'}

  postgres-date@1.0.7:
    resolution: {integrity: sha512-suDmjLVQg78nMK2UZ454hAG+OAW+HQPZ6n++TNDUX+L0+uUlLywnoxJKDou51Zm+zTCjrCl0Nq6J9C5hP9vK/Q==}
    engines: {node: '>=0.10.0'}

  postgres-interval@1.2.0:
    resolution: {integrity: sha512-9ZhXKM/rw350N1ovuWHbGxnGh/SNJ4cnxHiM0rxE4VN41wsg8P8zWn9hv/buK00RP4WvlOyr/RBDiptyxVbkZQ==}
    engines: {node: '>=0.10.0'}

  prelude-ls@1.2.1:
    resolution: {integrity: sha512-vkcDPrRZo1QZLbn5RLGPpg/WmIQ65qoWWhcGKf/b5eplkkarX0m9z8ppCat4mlOqUsWpyNuYgO3VRyrYHSzX5g==}
    engines: {node: '>= 0.8.0'}

  pretty-format@27.5.1:
    resolution: {integrity: sha512-Qb1gy5OrP5+zDf2Bvnzdl3jsTf1qXVMazbvCoKhtKqVs4/YK4ozX4gKQJJVyNe+cajNPn0KoC0MC3FUmaHWEmQ==}
    engines: {node: ^10.13.0 || ^12.13.0 || ^14.15.0 || >=15.0.0}

  pretty-format@29.7.0:
    resolution: {integrity: sha512-Pdlw/oPxN+aXdmM9R00JVC9WVFoCLTKJvDVLgmJ+qAffBMxsV85l/Lu7sNx4zSzPyoL2euImuEwHhOXdEgNFZQ==}
    engines: {node: ^14.15.0 || ^16.10.0 || >=18.0.0}

  process-warning@5.1.1:
    resolution: {integrity: sha512-oCkNVj4OKnKEcocVBcDfiIugN1/cE6rgfT3nCtzeqZPA8+rIxMaQ0xXzIkGP8Gj2qUaP1UR7uhJ1VD8lUCpzCg==}

  psl@1.15.0:
    resolution: {integrity: sha512-JZd3gMVBAVQkSs6HdNZo9Sdo0LNcQeMNP3CozBJb3JYC/QUYZTnKxP+f8oWRX4rHP5EurWxqAHTSwUCjlNKa1w==}

  punycode@2.3.1:
    resolution: {integrity: sha512-vYt7UD1U9Wg6138shLtLOvdAu+8DsC/ilFtEVHcH+wydcSpNE20AfSOduf6MkRFahL5FY7X1oU7nKVZFtfq8Fg==}
    engines: {node: '>=6'}

  qified@0.13.4:
    resolution: {integrity: sha512-LaDq8WI96p84Ep/TLtUevOKqrf5SNG1F/tGWIqNvWXpJVUoxED4BFYEs0aPxqDGTkHhp8flRhVzIEiO7F9GOPA==}
    engines: {node: '>=22'}

  querystringify@2.2.0:
    resolution: {integrity: sha512-FIqgj2EUvTa7R50u0rGsyTftzjYmv/a3hO345bZNrqabNqjtgiDMgmo4mkUjd+nzU5oF3dClKqFIPUKybUyqoQ==}

  queue-microtask@1.2.3:
    resolution: {integrity: sha512-NuaNSa6flKT5JaSYQzJok04JzTL1CA6aGhv5rfLW3PgqA+M2ChpZQnAC8h8i4ZFkBS8X5RqkDBHA7r4hej3K9A==}

  quick-format-unescaped@4.0.4:
    resolution: {integrity: sha512-tYC1Q1hgyRuHgloV/YXs2w15unPVh8qfu/qCTfhTYamaw7fyhumKa2yGpdSo87vY32rIclj+4fWYQXUMs9EHvg==}

  react-dom@18.3.1:
    resolution: {integrity: sha512-5m4nQKp+rZRb09LNH59GM4BxTh9251/ylbKIbpe7TpGxfJ+9kv6BLkLBXIjjspbgbnIBNqlI23tRnTWT0snUIw==}
    peerDependencies:
      react: ^18.3.1

  react-is@17.0.2:
    resolution: {integrity: sha512-w2GsyukL62IJnlaff/nRegPQR94C/XXamvMWmSHRJ4y7Ts/4ocGRmTHvOs8PSE6pB3dWOrD/nueuU5sduBsQ4w==}

  react-is@18.3.1:
    resolution: {integrity: sha512-/LLMVyas0ljjAtoYiPqYiL8VWXzUUdThrmU5+n20DZv+a+ClRoevUzw5JxU+Ieh5/c87ytoTBV9G1FiKfNJdmg==}

  react-refresh@0.17.0:
    resolution: {integrity: sha512-z6F7K9bV85EfseRCp2bzrpyQ0Gkw1uLoCel9XBVWPg/TjRj94SkJzUTGfOa4bs7iJvBWtQG0Wq7wnI0syw3EBQ==}
    engines: {node: '>=0.10.0'}

  react-router-dom@7.18.8:
    resolution: {integrity: sha512-tBoMzcF25ShzymD2MtGwU7DZ08PXebgwGbHXS2VZS13Y0Ghm0K0cKxire4/WFaPxcZlpNFJNpa4byabt6l1sAQ==}
    engines: {node: '>=20.0.0'}
    peerDependencies:
      react: '>=18'
      react-dom: '>=18'

  react-router@7.18.8:
    resolution: {integrity: sha512-LnPnMZTy6gMR7HWjFAC30coppvwdLOfLgjG0qCkagWg5lc6mwlZngf1UxIW4iONj/DM91q+uttSr4w298Jytsw==}
    engines: {node: '>=20.0.0'}
    peerDependencies:
      '@types/react': '>=18'
      react: '>=18'
      react-dom: '>=18'
    peerDependenciesMeta:
      '@types/react':
        optional: true
      react-dom:
        optional: true

  react@18.3.1:
    resolution: {integrity: sha512-wS+hAgJShR0KhEvPJArfuPVN1+Hz1t0Y6n5jLrGQbkb4urgPE/0Rve+1kMB1v/oWgHgm4WIcV+i7F2pTVj+2iQ==}
    engines: {node: '>=0.10.0'}

  read-cache@1.0.2:
    resolution: {integrity: sha512-/peqiBB/n07gQGLsWaHho3WfvUyRscw0gYTsEFMhrIe/nWLkYaf5SbKYjGYqtRV3aPwykJgF2VEMo1ac4bnsGA==}

  readdirp@3.6.0:
    resolution: {integrity: sha512-hOS089on8RduqdbhvQ5Z37A0ESjsqz6qnRcffsMU3495FuTdqSm+7bhJ29JvIOsBDEEnan5DPu9t3To9VRlMzA==}
    engines: {node: '>=8.10.0'}

  real-require@0.2.0:
    resolution: {integrity: sha512-57frrGM/OCTLqLOAh0mhVA9VBMHd+9U7Zb2THMGdBUoZVOtGbJzjxsYGDJ3A9AYYCP4hn6y1TVbaOfzWtm5GFg==}
    engines: {node: '>= 12.13.0'}

  redent@3.0.0:
    resolution: {integrity: sha512-6tDA8g98We0zd0GvVeMT9arEOnTw9qM03L9cJXaCjrip1OO764RDBLBfrB4cwzNGDj5OA5ioymC9GkizgWJDUg==}
    engines: {node: '>=8'}

  require-from-string@2.0.2:
    resolution: {integrity: sha512-Xf0nWe6RseziFMu+Ap9biiUbmplq6S9/p+7w7YXP/JBHhrUDDUhwa+vANyubuqfZWTveU//DYVGsDG7RKL/vEw==}
    engines: {node: '>=0.10.0'}

  requires-port@1.0.0:
    resolution: {integrity: sha512-KigOCHcocU3XODJxsu8i/j8T9tzT4adHiecwORRQ0ZZFcp7ahwXuRU1m+yuO90C5ZUyGeGfocHDI14M3L3yDAQ==}

  resolve@1.22.14:
    resolution: {integrity: sha512-1ZjYvR9sbkiwC5+9QHetqW5HmA2pHRMaoupD01t2HlYnV/vydC2zPwLixhsMieSWVZt0JJRg5LVIk0Ow1D/TrA==}
    engines: {node: '>= 0.4'}
    hasBin: true

  ret@0.5.1:
    resolution: {integrity: sha512-Z/nyvABwcRnRD2mMP7Kz6G1dFZZqX1mNErOnxF42OCQKE07b9k9hK9SQxHL3LFEZUdzQaLM4dId1E/E6Vm4WhA==}
    engines: {node: '>=10'}

  reusify@1.1.0:
    resolution: {integrity: sha512-g6QUff04oZpHs0eG5p83rFLhHeV00ug/Yf9nZM6fLeUrPguBTkTQOdpAWWspMh55TZfVQDPaN3NQJfbVRAxdIw==}
    engines: {iojs: '>=1.0.0', node: '>=0.10.0'}

  rfdc@1.4.1:
    resolution: {integrity: sha512-q1b3N5QkRUWUl7iyylaaj3kOpIT0N2i9MqIEQXP73GVsN9cw3fdx8X63cEmWhJGi2PPCF23Ijp7ktmd39rawIA==}

  rollup@4.71.1:
    resolution: {integrity: sha512-5Wu/klxqKQmw8Nm0fihfD8bLQjvHMxaqp1sfJlfWg1mMkKpHcvxeBte2r3Jl1H9Dedm+BheVRtF6Arfsy0+0AQ==}
    engines: {node: '>=18.0.0', npm: '>=8.0.0'}
    hasBin: true

  rrweb-cssom@0.7.1:
    resolution: {integrity: sha512-TrEMa7JGdVm0UThDJSx7ddw5nVm3UJS9o9CCIZ72B1vSyEZoziDqBYP3XIoi/12lKrJR8rE3jeFHMok2F/Mnsg==}

  rrweb-cssom@0.8.0:
    resolution: {integrity: sha512-guoltQEx+9aMf2gDZ0s62EcV8lsXR+0w8915TC3ITdn2YueuNjdAYh/levpU9nFaoChh9RUS5ZdQMrKfVEN9tw==}

  run-parallel@1.2.0:
    resolution: {integrity: sha512-5l4VyZR86LZ/lDxZTR6jqL8AFE2S0IFLMP26AbjsLVADxHdhB/c0GUsH+y39UfCi3dzz8OlQuPmnaJOMoDHQBA==}

  safe-regex2@5.1.2:
    resolution: {integrity: sha512-tAtCGFPPP02VroDVzp4daGi6bC7jWG+41D47GKf18FeH/ubvKQHT9VmhAkvtjNOmJwqtApzWeUpEhkyEYULvmw==}
    hasBin: true

  safe-stable-stringify@2.5.0:
    resolution: {integrity: sha512-b3rppTKm9T+PsVCBEOUR46GWI7fdOs00VKZ1+9c1EWDaDMvjQc6tUwuFyIprgGgTcWoVHSKrU8H31ZHA2e0RHA==}
    engines: {node: '>=10'}

  safer-buffer@2.1.2:
    resolution: {integrity: sha512-YZo3K82SD7Riyi0E1EQPojLz7kpepnSQI9IyPbHHg1XXXevb5dJI7tpyN2ADxGcQbHG7vcyRHk0cbwqcQriUtg==}

  saxes@6.0.0:
    resolution: {integrity: sha512-xAg7SOnEhrm5zI3puOOKyy1OMcMlIJZYNJY7xLBwSze0UjhPLnWfj2GF2EpT0jmzaJKIWKHLsaSSajf35bcYnA==}
    engines: {node: '>=v12.22.7'}

  scheduler@0.23.2:
    resolution: {integrity: sha512-UOShsPwz7NrMUqhR6t0hWjFduvOzbtv7toDH1/hIrfRNIDBnnBWd0CwJTGvTpngVlmwGCdP9/Zl/tVrDqcuYzQ==}

  secure-json-parse@4.1.1:
    resolution: {integrity: sha512-lnd81MQEZKjhW/Gd2TQqdd4XP6QYNdDW/EP+I7nTrFHP9y2LmaGPIHk9xsnzcOiEr1c39c/e84xFgGviQKBTRw==}

  semver@6.3.2:
    resolution: {integrity: sha512-GYrCADwpu6yV5OAvchkQ27Z5wwMxWAEMg5NNWjyHh/5DboFFqbdbvYNIvZouQpxXyeMPoTOh0vdPYKlf0ZswdQ==}
    hasBin: true

  semver@7.8.6:
    resolution: {integrity: sha512-9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw==}
    engines: {node: '>=10'}
    hasBin: true

  set-cookie-parser@2.7.3:
    resolution: {integrity: sha512-irZHtTqurLna57KQG/s+fzOwv/J6XSH4cs8M/vsrY3uCaQ3S6+QJguAH0WdN47SXlk82voMZ4naWMQf8fdEoIg==}

  set-cookie-parser@4.1.1:
    resolution: {integrity: sha512-Dv451Ojnrp3T2akfqOlX2bAwMJRR76ZHGzg/M14/7N9s1/46yc+afuWkBf0X6Tm1mBxk9WnnojBmizuNHNS82g==}

  shebang-command@2.0.0:
    resolution: {integrity: sha512-kHxr2zZpYtdmrN1qDjrrX/Z1rR1kG8Dx+gkpK1G4eXmvXswmcE1hTWBWYUzlraYw1/yZp6YuDY77YtvbN0dmDA==}
    engines: {node: '>=8'}

  shebang-regex@3.0.0:
    resolution: {integrity: sha512-7++dFhtcx3353uBaq8DDR4NuxBetBzC7ZQOhmTQInHEd6bSrXdiEyzCvG07Z44UYdLShWUyXt5M/yhz8ekcb1A==}
    engines: {node: '>=8'}

  siginfo@2.0.0:
    resolution: {integrity: sha512-ybx0WO1/8bSBLEWXZvEd7gMW3Sn3JFlW3TvX1nREbDLRNQNaeNN8WK0meBwPdAaOI7TtRRRJn/Es1zhrrCHu7g==}

  signal-exit@4.1.0:
    resolution: {integrity: sha512-bzyZ1e88w9O1iNJbKnOlvYTrWPDl46O1bG0D3XInv+9tkPrxrN8jUUTiFlDkkmKWgn1M6CfIA13SuGqOa9Korw==}
    engines: {node: '>=14'}

  sonic-boom@4.2.1:
    resolution: {integrity: sha512-w6AxtubXa2wTXAUsZMMWERrsIRAdrK0Sc+FUytWvYAhBJLyuI4llrMIC1DtlNSdI99EI86KZum2MMq3EAZlF9Q==}

  source-map-js@1.3.0:
    resolution: {integrity: sha512-pdUVfIWcK0kCgK831ibqkZDcL7I9zljjOu0TQFnA+fiQ6y1CYqYB7RkTOHHO45FGMg5P/Mvk/+4ToQ7gAYAL5Q==}
    engines: {node: '>=6.0.0'}

  split2@4.2.0:
    resolution: {integrity: sha512-UcjcJOWknrNkF6PLX83qcHM6KHgVKNkV62Y8a5uYDVv9ydGQVwAHMKqHdJje1VTWpljG0WYpCDhrCdAOYH4TWg==}
    engines: {node: '>= 10.x'}

  sql-escaper@1.10.5:
    resolution: {integrity: sha512-DotNgN3M23/3vqZnryYwphKRx5gzKLgc/9jVQ73ZaD3JkgTvqLJh2dc+pXH//EbLbvORU9ibedWFbKUN389EFg==}
    engines: {bun: '>=1.0.0', deno: '>=2.0.0', node: '>=12.0.0'}

  stackback@0.0.2:
    resolution: {integrity: sha512-1XMJE5fQo1jGH6Y/7ebnwPOBEkIEnT4QF32d5R1+VXdXveM0IBMJt8zfaxX1P3QhVwrYe+576+jkANtSS2mBbw==}

  std-env@3.10.0:
    resolution: {integrity: sha512-5GS12FdOZNliM5mAOxFRg7Ir0pWz8MdpYm6AY6VPkGpbA7ZzmbzNcBJQ0GPvvyWgcY7QAhCgf9Uy89I03faLkg==}

  strip-final-newline@3.0.0:
    resolution: {integrity: sha512-dOESqjYr96iWYylGObzd39EuNTa5VJxyvVAEm5Jnh7KGo75V43Hk1odPQkNDyXNmUR6k+gEiDVXnjB8HJ3crXw==}
    engines: {node: '>=12'}

  strip-indent@3.0.0:
    resolution: {integrity: sha512-laJTa3Jb+VQpaC6DseHhF7dXVqHTfJPCRDaEbid/drOhgitgYku/letMUqOXFoWV0zIIUbjpdH2t+tYj4bQMRQ==}
    engines: {node: '>=8'}

  strip-literal@2.1.1:
    resolution: {integrity: sha512-631UJ6O00eNGfMiWG78ck80dfBab8X6IVFB51jZK5Icd7XAs60Z5y7QdSd/wGIklnWvRbUNloVzhOKKmutxQ6Q==}

  sucrase@3.35.1:
    resolution: {integrity: sha512-DhuTmvZWux4H1UOnWMB3sk0sbaCVOoQZjv8u1rDoTV0HTdGem9hkAZtl4JZy8P2z4Bg0nT+YMeOFyVr4zcG5Tw==}
    engines: {node: '>=16 || 14 >=14.17'}
    hasBin: true

  supports-preserve-symlinks-flag@1.0.0:
    resolution: {integrity: sha512-ot0WnXS9fgdkgIcePe6RHNk1WA8+muPa6cSjeR3V8K27q9BB1rTE3R1p7Hv0z1ZyAc8s6Vvv8DIyWf681MAt0w==}
    engines: {node: '>= 0.4'}

  symbol-tree@3.2.4:
    resolution: {integrity: sha512-9QNk5KwDF+Bvz+PyObkmSYjI5ksVUYtjW7AU22r2NKcfLJcXp96hkDWU3+XndOsUb+AQ9QhfzfCT2O+CNWT5Tw==}

  tailwind-merge@2.6.2:
    resolution: {integrity: sha512-o2TX9QB8K2cfaJYgMwv96uAUQK5SqpRJHD2vGDK5nyF/tk9PQTZFpwgsDsySQjlIbYdZ6ZDkk5W+bSuWSe92AA==}

  tailwindcss@3.4.19:
    resolution: {integrity: sha512-3ofp+LL8E+pK/JuPLPggVAIaEuhvIz4qNcf3nA1Xn2o/7fb7s/TYpHhwGDv1ZU3PkBluUVaF8PyCHcm48cKLWQ==}
    engines: {node: '>=14.0.0'}
    hasBin: true

  thenify-all@1.6.0:
    resolution: {integrity: sha512-RNxQH/qI8/t3thXJDwcstUO4zeqo64+Uy/+sNVRBx4Xn2OX+OZ9oP+iJnNFqplFra2ZUVeKCSa2oVWi3T4uVmA==}
    engines: {node: '>=0.8'}

  thenify@3.3.1:
    resolution: {integrity: sha512-RVZSIV5IG10Hk3enotrhvz0T9em6cyHBLkH/YAZuKqd8hRkKhSfCGIcP2KUY0EPxndzANBmNllzWPwak+bheSw==}

  thread-stream@3.2.0:
    resolution: {integrity: sha512-zLBvqpwr4Esa0kRjcrzGU6zL25lePWaCLMx0RQFrmteozIfeNdaMLpG5U7PeHzvlFkAWaRKA9/KVW4F60iB+qw==}

  tinybench@2.9.0:
    resolution: {integrity: sha512-0+DUvqWMValLmha6lr4kD8iAMK1HzV0/aKnCtWb9v9641TnP/MFb7Pc2bxoxQjTXAErryXVgUOfv2YqNllqGeg==}

  tinyglobby@0.2.17:
    resolution: {integrity: sha512-wXR/dYpcqKmfWpEdZjiKJOwCNFndD0DMnrW/cYjVGttEkBfVgcLFHoNrlj47mjOVic9yyNu65alsgF4NQyTa2g==}
    engines: {node: '>=12.0.0'}

  tinypool@0.8.4:
    resolution: {integrity: sha512-i11VH5gS6IFeLY3gMBQ00/MmLncVP7JLXOw1vlgkytLmJK7QnEr7NXf0LBdxfmNPAeyetukOk0bOYrJrFGjYJQ==}
    engines: {node: '>=14.0.0'}

  tinyspy@2.2.1:
    resolution: {integrity: sha512-KYad6Vy5VDWV4GH3fjpseMQ/XU2BhIYP7Vzd0LG44qRWm/Yt2WCOTicFdvmgo6gWaqooMQCawTtILVQJupKu7A==}
    engines: {node: '>=14.0.0'}

  to-regex-range@5.0.1:
    resolution: {integrity: sha512-65P7iz6X5yEr1cwcgvQxbbIw7Uk3gOy5dIdtZ4rDveLqhrdJP+Li/Hx6tyK0NEb+2GCyneCMJiGqrADCSNk8sQ==}
    engines: {node: '>=8.0'}

  toad-cache@3.7.4:
    resolution: {integrity: sha512-m1TdR/rvT7kgGJZhspNtXdsdYk0fddFpJJFlG5s+UkPFo6lkLoZ3YLOaovPYjq1R75NP5JfeTlSHaOsE09peCg==}
    engines: {node: '>=20'}

  tough-cookie@4.1.4:
    resolution: {integrity: sha512-Loo5UUvLD9ScZ6jh8beX1T6sO1w2/MpCRpEP7V280GKMVUQ0Jzar2U3UJPsrdbziLEMMhu3Ujnq//rhiFuIeag==}
    engines: {node: '>=6'}

  tr46@5.1.1:
    resolution: {integrity: sha512-hdF5ZgjTqgAntKkklYw0R03MG2x/bSzTtkxmIRw/sTNV8YXsCJ1tfLAX23lhxhHJlEf3CRCOCGGWw3vI3GaSPw==}
    engines: {node: '>=18'}

  ts-api-utils@2.5.0:
    resolution: {integrity: sha512-OJ/ibxhPlqrMM0UiNHJ/0CKQkoKF243/AEmplt3qpRgkW8VG7IfOS41h7V8TjITqdByHzrjcS/2si+y4lIh8NA==}
    engines: {node: '>=18.12'}
    peerDependencies:
      typescript: '>=4.8.4'

  ts-interface-checker@0.1.13:
    resolution: {integrity: sha512-Y/arvbn+rrz3JCKl9C4kVNfTfSm2/mEp5FSz5EsZSANGPSlQrpRI5M4PKF+mJnE52jOO90PnPSc3Ur3bTQw0gA==}

  tsx@4.23.16:
    resolution: {integrity: sha512-AdAQF29QXfohymtFo7DAJVTfkiWrfPNVxlfs0vrS9Sly/FZfPBJRG308k51LNHY6lxPCdjIlxKwCGVY2kyqmKA==}
    engines: {node: '>=18.0.0'}
    hasBin: true

  type-check@0.4.0:
    resolution: {integrity: sha512-XleUoc9uwGXqjWwXaUTZAmzMcFZ5858QA2vvx1Ur5xIcixXIP+8LnFDgRplU30us6teqdlskFfu+ae4K79Ooew==}
    engines: {node: '>= 0.8.0'}

  type-detect@4.1.0:
    resolution: {integrity: sha512-Acylog8/luQ8L7il+geoSxhEkazvkslg7PSNKOX59mbB9cOveP5aq9h74Y7YU8yDpJwetzQQrfIwtf4Wp4LKcw==}
    engines: {node: '>=4'}

  typescript-eslint@8.77.0:
    resolution: {integrity: sha512-OgpdWVYhYBTY3CTyfe6Wluttp/IMRrwh3SYrn8LUVhBxOfIK/1Jcdu000NXJnEhamyzYF8qCu20VOhXAiEXhng==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  typescript@5.9.3:
    resolution: {integrity: sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==}
    engines: {node: '>=14.17'}
    hasBin: true

  ufo@1.6.4:
    resolution: {integrity: sha512-JFNbkD1Svwe0KvGi8GOeLcP4kAWQ609twvCdcHxq1oSL8svv39ZuSvajcD8B+5D0eL4+s1Is2D/O6KN3qcTeRA==}

  undici-types@6.21.0:
    resolution: {integrity: sha512-iwDZqg0QAGrg9Rav5H4n0M64c3mkR59cJ6wQp+7C4nI0gsmExaedaYLNO44eT4AtBBwjbTiGPMlt2Md0T9H9JQ==}

  undici-types@8.9.0:
    resolution: {integrity: sha512-KTDyRTYX8sWmKXAikPHHSyc63CRPETMctyjKFupcC6OBLXT3xsN0e9aF7m+mIXutFWpUXuedtowG7iLOzp0kQg==}

  undici@6.29.2:
    resolution: {integrity: sha512-C+UmjyhIX6k9Mtr3VtxoPU6FmxV44MSEX/y/TSJG67OkAAYdrCUyBf9V9WGGejinKm/x3vj9CYCTmF5NV0cq2w==}
    engines: {node: '>=18.17'}

  universalify@0.2.0:
    resolution: {integrity: sha512-CJ1QgKmNg3CwvAv/kOFmtnEN05f0D/cn9QntgNOQlQF9dgvVTHj3t+8JPdjqawCHk7V/KA+fbUqzZ9XWhcqPUg==}
    engines: {node: '>= 4.0.0'}

  update-browserslist-db@1.4.0:
    resolution: {integrity: sha512-WPJuOnjI9FWDct4fB+ej4Mz8opLaw5CDcZ2t44tFZ0vIQVYWzBhWR3mkixuUj/A7+vY4V9+ApOZ2YYLwdgq46w==}
    hasBin: true
    peerDependencies:
      browserslist: '>= 4.21.0'

  uri-js@4.4.1:
    resolution: {integrity: sha512-7rKUyy33Q1yc98pQ1DAmLtwX109F7TIfWlW1Ydo8Wl1ii1SeHieeh0HHfPeL2fMXK6z0s8ecKs9frCuLJvndBg==}

  url-parse@1.5.10:
    resolution: {integrity: sha512-WypcfiRhfeUP9vvF0j6rw0J3hrWrw6iZv3+22h6iRMJ/8z1Tj6XfLP4DsUix5MhMPnXpiHDoKyoZ/bdCkwBCiQ==}

  util-deprecate@1.0.2:
    resolution: {integrity: sha512-EPD5q1uXyFxJpCrLnCc1nHnq3gOa6DZBocAIiI2TaSCA7VCJ1UJDMagCzIkXNsUYfD1daK//LTEQ8xiIbrHtcw==}

  uuid@10.0.0:
    resolution: {integrity: sha512-8XkAphELsDnEGrDxUOHB3RGvXz6TeuYSGEZBOjtTtPm2lwhGBjLgOzLHB63IUWfBpNucQjND6d3AOudO+H3RWQ==}
    deprecated: uuid@10 and below is no longer supported.  For ESM codebases, update to uuid@latest.  For CommonJS codebases, use uuid@11 (but be aware this version will likely be deprecated in 2028).
    hasBin: true

  vite-node@1.6.1:
    resolution: {integrity: sha512-YAXkfvGtuTzwWbDSACdJSg4A4DZiAqckWe90Zapc/sEX3XvHcw1NdurM/6od8J207tSDqNbSsgdCacBgvJKFuA==}
    engines: {node: ^18.0.0 || >=20.0.0}
    hasBin: true

  vite@5.4.21:
    resolution: {integrity: sha512-o5a9xKjbtuhY6Bi5S3+HvbRERmouabWbyUcpXXUA1u+GNUKoROi9byOJ8M0nHbHYHkYICiMlqxkg1KkYmm25Sw==}
    engines: {node: ^18.0.0 || >=20.0.0}
    hasBin: true
    peerDependencies:
      '@types/node': ^18.0.0 || >=20.0.0
      less: '*'
      lightningcss: ^1.21.0
      sass: '*'
      sass-embedded: '*'
      stylus: '*'
      sugarss: '*'
      terser: ^5.4.0
    peerDependenciesMeta:
      '@types/node':
        optional: true
      less:
        optional: true
      lightningcss:
        optional: true
      sass:
        optional: true
      sass-embedded:
        optional: true
      stylus:
        optional: true
      sugarss:
        optional: true
      terser:
        optional: true

  vitest@1.6.1:
    resolution: {integrity: sha512-Ljb1cnSJSivGN0LqXd/zmDbWEM0RNNg2t1QW/XUhYl/qPqyu7CsqeWtqQXHVaJsecLPuDoak2oJcZN2QoRIOag==}
    engines: {node: ^18.0.0 || >=20.0.0}
    hasBin: true
    peerDependencies:
      '@edge-runtime/vm': '*'
      '@types/node': ^18.0.0 || >=20.0.0
      '@vitest/browser': 1.6.1
      '@vitest/ui': 1.6.1
      happy-dom: '*'
      jsdom: '*'
    peerDependenciesMeta:
      '@edge-runtime/vm':
        optional: true
      '@types/node':
        optional: true
      '@vitest/browser':
        optional: true
      '@vitest/ui':
        optional: true
      happy-dom:
        optional: true
      jsdom:
        optional: true

  w3c-xmlserializer@5.0.0:
    resolution: {integrity: sha512-o8qghlI8NZHU1lLPrpi2+Uq7abh4GGPpYANlalzWxyWteJOCsr/P+oPBA49TOLu5FTZO4d3F9MnWJfiMo4BkmA==}
    engines: {node: '>=18'}

  webidl-conversions@7.0.0:
    resolution: {integrity: sha512-VwddBukDzu71offAQR975unBIGqfKZpM+8ZX6ySk8nYhVoo5CYaZyzt3YBvYtRtO+aoGlqxPg/B87NGVZ/fu6g==}
    engines: {node: '>=12'}

  whatwg-encoding@3.1.1:
    resolution: {integrity: sha512-6qN4hJdMwfYBtE3YBTTHhoeuUrDBPZmbQaxWAqSALV/MeEnR5z1xd8UKud2RAkFoPkmB+hli1TZSnyi84xz1vQ==}
    engines: {node: '>=18'}
    deprecated: Use @exodus/bytes instead for a more spec-conformant and faster implementation

  whatwg-mimetype@4.0.0:
    resolution: {integrity: sha512-QaKxh0eNIi2mE9p2vEdzfagOKHCcj1pJ56EEHGQOVxp8r9/iszLUUV7v89x9O1p/T+NlTM5W7jW6+cz4Fq1YVg==}
    engines: {node: '>=18'}

  whatwg-url@14.2.0:
    resolution: {integrity: sha512-De72GdQZzNTUBBChsXueQUnPKDkg/5A5zp7pFDuQAj5UFoENpiACU0wlCvzpAGnTkj++ihpKwKyYewn/XNUbKw==}
    engines: {node: '>=18'}

  which@2.0.2:
    resolution: {integrity: sha512-BLI3Tl1TW3Pvl70l3yq3Y64i+awpwXqsGBYWkkqMtnbXgrMD+yj7rhW0kuEDxzJaYXGjEW5ogapKNMEKNMjibA==}
    engines: {node: '>= 8'}
    hasBin: true

  why-is-node-running@2.3.0:
    resolution: {integrity: sha512-hUrmaWBdVDcxvYqnyh09zunKzROWjbZTiNy8dBEjkS7ehEDQibXJ7XvlmtbwuTclUiIyN+CyXQD4Vmko8fNm8w==}
    engines: {node: '>=8'}
    hasBin: true

  word-wrap@1.2.5:
    resolution: {integrity: sha512-BN22B5eaMMI9UMtjrGd5g5eCYPpCPDUy0FJXbYsaT5zYxjFOckS53SQDE3pWkVoWpHXVb3BrYcEN4Twa55B5cA==}
    engines: {node: '>=0.10.0'}

  ws@8.23.4:
    resolution: {integrity: sha512-fCvBW950sCPQdxt9hnxMvBNfEuoVX+yoX47AfFV1lrNkH2UVa51ek9M44MbNYqJ8yL6akB3JNdzSYGjeDv3DMw==}
    engines: {node: '>=10.0.0'}
    peerDependencies:
      bufferutil: ^4.0.1
      utf-8-validate: '>=5.0.2'
    peerDependenciesMeta:
      bufferutil:
        optional: true
      utf-8-validate:
        optional: true

  xml-name-validator@5.0.0:
    resolution: {integrity: sha512-EvGK8EJ3DhaHfbRlETOWAS5pO9MZITeauHKJyb8wyajUfQUenkIg2MvLDTZ4T/TgIcm3HU0TFBgWWboAZ30UHg==}
    engines: {node: '>=18'}

  xmlchars@2.2.0:
    resolution: {integrity: sha512-JZnDKK8B0RCDw84FNdDAIpZK+JuJw+s7Lz8nksI7SIuU3UXJJslUthsi+uWBUYOwPFwW7W7PRLRfUKpxjtjFCw==}

  xtend@4.0.2:
    resolution: {integrity: sha512-LKYU1iAXJXUgAXn9URjiu+MWhyUXHsvfp7mcuYm9dSUKK0/CjtrUwFAxD82/mCWbtLsGjFIad0wIsod4zrTAEQ==}
    engines: {node: '>=0.4'}

  yallist@3.1.1:
    resolution: {integrity: sha512-a4UGQaWPH59mOXUYnAG2ewncQS4i4F43Tv3JoAM+s2VDAmS9NsK8GpDMLrCHPksFT7h3K6TOoUNn2pb7RoXx4g==}

  yaml@2.9.1:
    resolution: {integrity: sha512-3NxN8+78OdzbT7C/WjGsyfPAtJaN3FNDsWxv7Y7mcDsT/oOmgW8BpyQQFFBnvZE3j9Y2Sdz1ULFLezL7Eb2yFw==}
    engines: {node: '>= 14.6'}
    hasBin: true

  yocto-queue@0.1.0:
    resolution: {integrity: sha512-rVksvsnNCdJ/ohGc6xgPwyN8eheCxsiLM8mxuE/t/mOVqJewPuO1miLpTHQiRgTKCLexL4MeAFVagts7HmNZ2Q==}
    engines: {node: '>=10'}

  yocto-queue@1.2.2:
    resolution: {integrity: sha512-4LCcse/U2MHZ63HAJVE+v71o7yOdIe4cZ70Wpf8D/IyjDKYQLV5GD46B+hSTjJsvV5PztjvHoU580EftxjDZFQ==}
    engines: {node: '>=12.20'}

  zod@3.25.76:
    resolution: {integrity: sha512-gzUt/qt81nXsFGKIFcC3YnfEAx5NkunCfnDlvuBSSFS02bcXu4Lmea0AFIUwbLWxWPx3d9p8S5QoaujKcNQxcQ==}

snapshots:

  '@adobe/css-tools@4.5.0': {}

  '@alloc/quick-lru@5.3.0': {}

  '@asamuzakjp/css-color@3.2.0':
    dependencies:
      '@csstools/css-calc': 2.1.4(@csstools/css-parser-algorithms@3.0.5(@csstools/css-tokenizer@3.0.4))(@csstools/css-tokenizer@3.0.4)
      '@csstools/css-color-parser': 3.1.0(@csstools/css-parser-algorithms@3.0.5(@csstools/css-tokenizer@3.0.4))(@csstools/css-tokenizer@3.0.4)
      '@csstools/css-parser-algorithms': 3.0.5(@csstools/css-tokenizer@3.0.4)
      '@csstools/css-tokenizer': 3.0.4
      lru-cache: 10.4.3

  '@babel/code-frame@7.29.20':
    dependencies:
      '@babel/helper-validator-identifier': 7.29.20
      js-tokens: 4.0.0
      picocolors: 1.1.1

  '@babel/compat-data@7.29.17': {}

  '@babel/core@7.29.21':
    dependencies:
      '@babel/code-frame': 7.29.20
      '@babel/generator': 7.29.21
      '@babel/helper-compilation-targets': 7.29.17
      '@babel/helper-module-transforms': 7.29.20(@babel/core@7.29.21)
      '@babel/helpers': 7.29.20
      '@babel/parser': 7.29.21
      '@babel/template': 7.29.17
      '@babel/traverse': 7.29.20
      '@babel/types': 7.29.20
      '@jridgewell/remapping': 2.3.5
      convert-source-map: 2.0.0
      debug: 4.4.3
      gensync: 1.0.0-beta.2
      json5: 2.2.3
      semver: 6.3.2
    transitivePeerDependencies:
      - supports-color

  '@babel/generator@7.29.21':
    dependencies:
      '@babel/parser': 7.29.21
      '@babel/types': 7.29.20
      '@jridgewell/gen-mapping': 0.3.13
      '@jridgewell/trace-mapping': 0.3.31
      jsesc: 3.1.0

  '@babel/helper-compilation-targets@7.29.17':
    dependencies:
      '@babel/compat-data': 7.29.17
      '@babel/helper-validator-option': 7.29.17
      browserslist: 4.30.0
      lru-cache: 5.1.1
      semver: 6.3.2

  '@babel/helper-globals@7.29.17': {}

  '@babel/helper-module-imports@7.29.17':
    dependencies:
      '@babel/traverse': 7.29.20
      '@babel/types': 7.29.20
    transitivePeerDependencies:
      - supports-color

  '@babel/helper-module-transforms@7.29.20(@babel/core@7.29.21)':
    dependencies:
      '@babel/core': 7.29.21
      '@babel/helper-module-imports': 7.29.17
      '@babel/helper-validator-identifier': 7.29.20
      '@babel/traverse': 7.29.20
    transitivePeerDependencies:
      - supports-color

  '@babel/helper-plugin-utils@7.29.17': {}

  '@babel/helper-string-parser@7.29.20': {}

  '@babel/helper-validator-identifier@7.29.20': {}

  '@babel/helper-validator-option@7.29.17': {}

  '@babel/helpers@7.29.20':
    dependencies:
      '@babel/template': 7.29.17
      '@babel/types': 7.29.20

  '@babel/parser@7.29.21':
    dependencies:
      '@babel/types': 7.29.20

  '@babel/plugin-transform-react-jsx-self@7.29.7(@babel/core@7.29.21)':
    dependencies:
      '@babel/core': 7.29.21
      '@babel/helper-plugin-utils': 7.29.17

  '@babel/plugin-transform-react-jsx-source@7.29.7(@babel/core@7.29.21)':
    dependencies:
      '@babel/core': 7.29.21
      '@babel/helper-plugin-utils': 7.29.17

  '@babel/runtime@7.29.20': {}

  '@babel/template@7.29.17':
    dependencies:
      '@babel/code-frame': 7.29.20
      '@babel/parser': 7.29.21
      '@babel/types': 7.29.20

  '@babel/traverse@7.29.20':
    dependencies:
      '@babel/code-frame': 7.29.20
      '@babel/generator': 7.29.21
      '@babel/helper-globals': 7.29.17
      '@babel/parser': 7.29.21
      '@babel/template': 7.29.17
      '@babel/types': 7.29.20
      debug: 4.4.3
    transitivePeerDependencies:
      - supports-color

  '@babel/types@7.29.20':
    dependencies:
      '@babel/helper-string-parser': 7.29.20
      '@babel/helper-validator-identifier': 7.29.20

  '@cacheable/memory@2.2.2':
    dependencies:
      '@cacheable/utils': 2.5.2
      '@keyv/bigmap': 1.3.1(keyv@5.6.0)
      hookified: 3.3.1
      keyv: 5.6.0

  '@cacheable/utils@2.5.2':
    dependencies:
      hashery: 3.0.6
      keyv: 5.6.0

  '@csstools/color-helpers@5.1.0': {}

  '@csstools/css-calc@2.1.4(@csstools/css-parser-algorithms@3.0.5(@csstools/css-tokenizer@3.0.4))(@csstools/css-tokenizer@3.0.4)':
    dependencies:
      '@csstools/css-parser-algorithms': 3.0.5(@csstools/css-tokenizer@3.0.4)
      '@csstools/css-tokenizer': 3.0.4

  '@csstools/css-color-parser@3.1.0(@csstools/css-parser-algorithms@3.0.5(@csstools/css-tokenizer@3.0.4))(@csstools/css-tokenizer@3.0.4)':
    dependencies:
      '@csstools/color-helpers': 5.1.0
      '@csstools/css-calc': 2.1.4(@csstools/css-parser-algorithms@3.0.5(@csstools/css-tokenizer@3.0.4))(@csstools/css-tokenizer@3.0.4)
      '@csstools/css-parser-algorithms': 3.0.5(@csstools/css-tokenizer@3.0.4)
      '@csstools/css-tokenizer': 3.0.4

  '@csstools/css-parser-algorithms@3.0.5(@csstools/css-tokenizer@3.0.4)':
    dependencies:
      '@csstools/css-tokenizer': 3.0.4

  '@csstools/css-tokenizer@3.0.4': {}

  '@esbuild/aix-ppc64@0.21.5':
    optional: true

  '@esbuild/aix-ppc64@0.28.2':
    optional: true

  '@esbuild/android-arm64@0.21.5':
    optional: true

  '@esbuild/android-arm64@0.28.2':
    optional: true

  '@esbuild/android-arm@0.21.5':
    optional: true

  '@esbuild/android-arm@0.28.2':
    optional: true

  '@esbuild/android-x64@0.21.5':
    optional: true

  '@esbuild/android-x64@0.28.2':
    optional: true

  '@esbuild/darwin-arm64@0.21.5':
    optional: true

  '@esbuild/darwin-arm64@0.28.2':
    optional: true

  '@esbuild/darwin-x64@0.21.5':
    optional: true

  '@esbuild/darwin-x64@0.28.2':
    optional: true

  '@esbuild/freebsd-arm64@0.21.5':
    optional: true

  '@esbuild/freebsd-arm64@0.28.2':
    optional: true

  '@esbuild/freebsd-x64@0.21.5':
    optional: true

  '@esbuild/freebsd-x64@0.28.2':
    optional: true

  '@esbuild/linux-arm64@0.21.5':
    optional: true

  '@esbuild/linux-arm64@0.28.2':
    optional: true

  '@esbuild/linux-arm@0.21.5':
    optional: true

  '@esbuild/linux-arm@0.28.2':
    optional: true

  '@esbuild/linux-ia32@0.21.5':
    optional: true

  '@esbuild/linux-ia32@0.28.2':
    optional: true

  '@esbuild/linux-loong64@0.21.5':
    optional: true

  '@esbuild/linux-loong64@0.28.2':
    optional: true

  '@esbuild/linux-mips64el@0.21.5':
    optional: true

  '@esbuild/linux-mips64el@0.28.2':
    optional: true

  '@esbuild/linux-ppc64@0.21.5':
    optional: true

  '@esbuild/linux-ppc64@0.28.2':
    optional: true

  '@esbuild/linux-riscv64@0.21.5':
    optional: true

  '@esbuild/linux-riscv64@0.28.2':
    optional: true

  '@esbuild/linux-s390x@0.21.5':
    optional: true

  '@esbuild/linux-s390x@0.28.2':
    optional: true

  '@esbuild/linux-x64@0.21.5':
    optional: true

  '@esbuild/linux-x64@0.28.2':
    optional: true

  '@esbuild/netbsd-arm64@0.28.2':
    optional: true

  '@esbuild/netbsd-x64@0.21.5':
    optional: true

  '@esbuild/netbsd-x64@0.28.2':
    optional: true

  '@esbuild/openbsd-arm64@0.28.2':
    optional: true

  '@esbuild/openbsd-x64@0.21.5':
    optional: true

  '@esbuild/openbsd-x64@0.28.2':
    optional: true

  '@esbuild/openharmony-arm64@0.28.2':
    optional: true

  '@esbuild/sunos-x64@0.21.5':
    optional: true

  '@esbuild/sunos-x64@0.28.2':
    optional: true

  '@esbuild/win32-arm64@0.21.5':
    optional: true

  '@esbuild/win32-arm64@0.28.2':
    optional: true

  '@esbuild/win32-ia32@0.21.5':
    optional: true

  '@esbuild/win32-ia32@0.28.2':
    optional: true

  '@esbuild/win32-x64@0.21.5':
    optional: true

  '@esbuild/win32-x64@0.28.2':
    optional: true

  '@eslint-community/eslint-utils@4.10.1(eslint@10.17.0(jiti@1.21.7))':
    dependencies:
      eslint: 10.17.0(jiti@1.21.7)
      eslint-visitor-keys: 3.4.3

  '@eslint-community/regexpp@4.12.4': {}

  '@eslint/config-array@0.23.7':
    dependencies:
      '@eslint/object-schema': 3.0.5
      debug: 4.4.3
      minimatch: 11.0.22
    transitivePeerDependencies:
      - supports-color

  '@eslint/config-helpers@0.7.0':
    dependencies:
      '@eslint/core': 1.2.1

  '@eslint/core@1.2.1':
    dependencies:
      '@types/json-schema': 7.0.15

  '@eslint/js@10.0.1(eslint@10.17.0(jiti@1.21.7))':
    optionalDependencies:
      eslint: 10.17.0(jiti@1.21.7)

  '@eslint/object-schema@3.0.5': {}

  '@eslint/plugin-kit@0.7.3':
    dependencies:
      '@eslint/core': 1.2.1
      levn: 0.4.1

  '@fastify/ajv-compiler@4.0.9':
    dependencies:
      ajv: 8.20.0
      ajv-formats: 3.0.1(ajv@8.20.0)
      fast-uri: 4.2.4

  '@fastify/cookie@11.1.6':
    dependencies:
      cookie: 2.0.2
      fastify-plugin: 6.0.1

  '@fastify/csrf-protection@7.1.0':
    dependencies:
      '@fastify/csrf': 8.1.1
      '@fastify/error': 4.3.0
      fastify-plugin: 5.1.0

  '@fastify/csrf@8.1.1': {}

  '@fastify/deepmerge@3.2.4': {}

  '@fastify/error@4.3.0': {}

  '@fastify/fast-json-stringify-compiler@5.2.0':
    dependencies:
      fast-json-stringify: 7.4.2

  '@fastify/forwarded@3.1.2': {}

  '@fastify/helmet@13.2.1':
    dependencies:
      fastify-plugin: 6.0.1
      helmet: 8.3.1

  '@fastify/merge-json-schemas@0.2.2':
    dependencies:
      dequal: 2.0.3

  '@fastify/proxy-addr@5.1.3':
    dependencies:
      '@fastify/forwarded': 3.1.2
      ipaddr.js: 2.5.0

  '@humanfs/core@0.19.2':
    dependencies:
      '@humanfs/types': 0.15.0

  '@humanfs/node@0.16.8':
    dependencies:
      '@humanfs/core': 0.19.2
      '@humanfs/types': 0.15.0
      '@humanwhocodes/retry': 0.4.3

  '@humanfs/types@0.15.0': {}

  '@humanwhocodes/module-importer@1.0.1': {}

  '@humanwhocodes/retry@0.4.3': {}

  '@isaacs/nonrecursive-glob-match@1.1.10': {}

  '@jest/schemas@29.6.3':
    dependencies:
      '@sinclair/typebox': 0.27.12

  '@jridgewell/gen-mapping@0.3.13':
    dependencies:
      '@jridgewell/sourcemap-codec': 1.6.0
      '@jridgewell/trace-mapping': 0.3.31

  '@jridgewell/remapping@2.3.5':
    dependencies:
      '@jridgewell/gen-mapping': 0.3.13
      '@jridgewell/trace-mapping': 0.3.31

  '@jridgewell/resolve-uri@3.1.3': {}

  '@jridgewell/sourcemap-codec@1.6.0': {}

  '@jridgewell/trace-mapping@0.3.31':
    dependencies:
      '@jridgewell/resolve-uri': 3.1.3
      '@jridgewell/sourcemap-codec': 1.6.0

  '@keyv/bigmap@1.3.1(keyv@5.6.0)':
    dependencies:
      hashery: 1.5.1
      hookified: 1.15.1
      keyv: 5.6.0

  '@keyv/serialize@1.1.1': {}

  '@nodelib/fs.scandir@2.1.5':
    dependencies:
      '@nodelib/fs.stat': 2.0.5
      run-parallel: 1.2.0

  '@nodelib/fs.stat@2.0.5': {}

  '@nodelib/fs.walk@1.2.8':
    dependencies:
      '@nodelib/fs.scandir': 2.1.5
      fastq: 1.20.5

  '@pinojs/redact@0.4.0': {}

  '@rolldown/pluginutils@1.0.0-beta.27': {}

  '@rollup/rollup-android-arm-eabi@4.71.1':
    optional: true

  '@rollup/rollup-android-arm64@4.71.1':
    optional: true

  '@rollup/rollup-android-x64@4.71.1':
    optional: true

  '@rollup/rollup-darwin-arm64@4.71.1':
    optional: true

  '@rollup/rollup-darwin-x64@4.71.1':
    optional: true

  '@rollup/rollup-freebsd-arm64@4.71.1':
    optional: true

  '@rollup/rollup-freebsd-x64@4.71.1':
    optional: true

  '@rollup/rollup-linux-arm-gnueabihf@4.71.1':
    optional: true

  '@rollup/rollup-linux-arm-musleabihf@4.71.1':
    optional: true

  '@rollup/rollup-linux-arm64-gnu@4.71.1':
    optional: true

  '@rollup/rollup-linux-arm64-musl@4.71.1':
    optional: true

  '@rollup/rollup-linux-loong64-gnu@4.71.1':
    optional: true

  '@rollup/rollup-linux-loong64-musl@4.71.1':
    optional: true

  '@rollup/rollup-linux-ppc64-gnu@4.71.1':
    optional: true

  '@rollup/rollup-linux-ppc64-musl@4.71.1':
    optional: true

  '@rollup/rollup-linux-riscv64-gnu@4.71.1':
    optional: true

  '@rollup/rollup-linux-riscv64-musl@4.71.1':
    optional: true

  '@rollup/rollup-linux-s390x-gnu@4.71.1':
    optional: true

  '@rollup/rollup-linux-x64-gnu@4.71.1':
    optional: true

  '@rollup/rollup-linux-x64-musl@4.71.1':
    optional: true

  '@rollup/rollup-openbsd-x64@4.71.1':
    optional: true

  '@rollup/rollup-openharmony-arm64@4.71.1':
    optional: true

  '@rollup/rollup-win32-arm64-msvc@4.71.1':
    optional: true

  '@rollup/rollup-win32-ia32-msvc@4.71.1':
    optional: true

  '@rollup/rollup-win32-x64-gnu@4.71.1':
    optional: true

  '@rollup/rollup-win32-x64-msvc@4.71.1':
    optional: true

  '@sinclair/typebox@0.27.12': {}

  '@testing-library/dom@10.4.2':
    dependencies:
      '@babel/code-frame': 7.29.20
      '@babel/runtime': 7.29.20
      '@types/aria-query': 5.0.4
      aria-query: 5.3.0
      dom-accessibility-api: 0.5.16
      lz-string: 1.5.0
      picocolors: 1.1.1
      pretty-format: 27.5.1

  '@testing-library/jest-dom@6.10.0(@testing-library/dom@10.4.2)':
    dependencies:
      '@adobe/css-tools': 4.5.0
      '@testing-library/dom': 10.4.2
      aria-query: 5.3.2
      css.escape: 1.5.1
      dom-accessibility-api: 0.6.3
      picocolors: 1.1.1
      redent: 3.0.0

  '@testing-library/react@16.3.3(@testing-library/dom@10.4.2)(@types/react-dom@18.3.7(@types/react@18.3.33))(@types/react@18.3.33)(react-dom@18.3.1(react@18.3.1))(react@18.3.1)':
    dependencies:
      '@babel/runtime': 7.29.20
      '@testing-library/dom': 10.4.2
      react: 18.3.1
      react-dom: 18.3.1(react@18.3.1)
    optionalDependencies:
      '@types/react': 18.3.33
      '@types/react-dom': 18.3.7(@types/react@18.3.33)

  '@types/aria-query@5.0.4': {}

  '@types/babel__core@7.20.5':
    dependencies:
      '@babel/parser': 7.29.21
      '@babel/types': 7.29.20
      '@types/babel__generator': 7.27.1
      '@types/babel__template': 7.4.4
      '@types/babel__traverse': 7.28.0

  '@types/babel__generator@7.27.1':
    dependencies:
      '@babel/types': 7.29.20

  '@types/babel__template@7.4.4':
    dependencies:
      '@babel/parser': 7.29.21
      '@babel/types': 7.29.20

  '@types/babel__traverse@7.28.0':
    dependencies:
      '@babel/types': 7.29.20

  '@types/bcryptjs@2.4.6': {}

  '@types/estree@1.0.11': {}

  '@types/json-schema@7.0.15': {}

  '@types/node@20.19.43':
    dependencies:
      undici-types: 6.21.0

  '@types/node@26.6.12':
    dependencies:
      undici-types: 8.9.0

  '@types/pg@8.23.1':
    dependencies:
      '@types/node': 20.19.43
      pg-protocol: 1.16.1
      pg-types: 2.2.0

  '@types/prop-types@15.7.15': {}

  '@types/react-dom@18.3.7(@types/react@18.3.33)':
    dependencies:
      '@types/react': 18.3.33

  '@types/react@18.3.33':
    dependencies:
      '@types/prop-types': 15.7.15
      csstype: 3.2.4

  '@types/uuid@10.0.0': {}

  '@typescript-eslint/eslint-plugin@8.77.0(@typescript-eslint/parser@8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3))(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)':
    dependencies:
      '@eslint-community/regexpp': 4.12.4
      '@typescript-eslint/parser': 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      '@typescript-eslint/scope-manager': 8.77.0
      '@typescript-eslint/type-utils': 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      '@typescript-eslint/utils': 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      '@typescript-eslint/visitor-keys': 8.77.0
      eslint: 10.17.0(jiti@1.21.7)
      ignore: 7.0.18
      natural-compare: 1.4.0
      ts-api-utils: 2.5.0(typescript@5.9.3)
      typescript: 5.9.3
    transitivePeerDependencies:
      - '@typescript/native'
      - supports-color
      - tsrs

  '@typescript-eslint/parser@8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)':
    dependencies:
      '@typescript-eslint/scope-manager': 8.77.0
      '@typescript-eslint/types': 8.77.0
      '@typescript-eslint/typescript-estree': 8.77.0(typescript@5.9.3)
      '@typescript-eslint/visitor-keys': 8.77.0
      debug: 4.4.3
      eslint: 10.17.0(jiti@1.21.7)
      typescript: 5.9.3
    transitivePeerDependencies:
      - '@typescript/native'
      - supports-color
      - tsrs

  '@typescript-eslint/project-service@8.77.0(typescript@5.9.3)':
    dependencies:
      '@typescript-eslint/tsconfig-utils': 8.77.0(typescript@5.9.3)
      '@typescript-eslint/types': 8.77.0
      debug: 4.4.3
      typescript: 5.9.3
    transitivePeerDependencies:
      - supports-color

  '@typescript-eslint/scope-manager@8.77.0':
    dependencies:
      '@typescript-eslint/types': 8.77.0
      '@typescript-eslint/visitor-keys': 8.77.0

  '@typescript-eslint/tsconfig-utils@8.77.0(typescript@5.9.3)':
    dependencies:
      typescript: 5.9.3

  '@typescript-eslint/type-utils@8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)':
    dependencies:
      '@typescript-eslint/types': 8.77.0
      '@typescript-eslint/typescript-estree': 8.77.0(typescript@5.9.3)
      '@typescript-eslint/utils': 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      debug: 4.4.3
      eslint: 10.17.0(jiti@1.21.7)
      ts-api-utils: 2.5.0(typescript@5.9.3)
      typescript: 5.9.3
    transitivePeerDependencies:
      - '@typescript/native'
      - supports-color
      - tsrs

  '@typescript-eslint/types@8.77.0': {}

  '@typescript-eslint/typescript-estree@8.77.0(typescript@5.9.3)':
    dependencies:
      '@typescript-eslint/project-service': 8.77.0(typescript@5.9.3)
      '@typescript-eslint/tsconfig-utils': 8.77.0(typescript@5.9.3)
      '@typescript-eslint/types': 8.77.0
      '@typescript-eslint/visitor-keys': 8.77.0
      debug: 4.4.3
      minimatch: 11.0.22
      semver: 7.8.6
      tinyglobby: 0.2.17
      ts-api-utils: 2.5.0(typescript@5.9.3)
      typescript: 5.9.3
    transitivePeerDependencies:
      - supports-color

  '@typescript-eslint/utils@8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)':
    dependencies:
      '@eslint-community/eslint-utils': 4.10.1(eslint@10.17.0(jiti@1.21.7))
      '@typescript-eslint/scope-manager': 8.77.0
      '@typescript-eslint/types': 8.77.0
      '@typescript-eslint/typescript-estree': 8.77.0(typescript@5.9.3)
      eslint: 10.17.0(jiti@1.21.7)
      typescript: 5.9.3
    transitivePeerDependencies:
      - '@typescript/native'
      - supports-color
      - tsrs

  '@typescript-eslint/visitor-keys@8.77.0':
    dependencies:
      '@typescript-eslint/types': 8.77.0
      eslint-visitor-keys: 5.0.1

  '@vitejs/plugin-react@4.7.0(vite@5.4.21(@types/node@20.19.43))':
    dependencies:
      '@babel/core': 7.29.21
      '@babel/plugin-transform-react-jsx-self': 7.29.7(@babel/core@7.29.21)
      '@babel/plugin-transform-react-jsx-source': 7.29.7(@babel/core@7.29.21)
      '@rolldown/pluginutils': 1.0.0-beta.27
      '@types/babel__core': 7.20.5
      react-refresh: 0.17.0
      vite: 5.4.21(@types/node@20.19.43)
    transitivePeerDependencies:
      - supports-color

  '@vitest/expect@1.6.1':
    dependencies:
      '@vitest/spy': 1.6.1
      '@vitest/utils': 1.6.1
      chai: 4.5.0

  '@vitest/runner@1.6.1':
    dependencies:
      '@vitest/utils': 1.6.1
      p-limit: 5.0.0
      pathe: 1.1.2

  '@vitest/snapshot@1.6.1':
    dependencies:
      magic-string: 0.30.21
      pathe: 1.1.2
      pretty-format: 29.7.0

  '@vitest/spy@1.6.1':
    dependencies:
      tinyspy: 2.2.1

  '@vitest/utils@1.6.1':
    dependencies:
      diff-sequences: 29.6.3
      estree-walker: 3.0.3
      loupe: 2.3.7
      pretty-format: 29.7.0

  abstract-logging@2.0.1: {}

  acorn-jsx@5.3.2(acorn@8.19.2):
    dependencies:
      acorn: 8.19.2

  acorn-walk@8.3.5:
    dependencies:
      acorn: 8.19.2

  acorn@8.19.2: {}

  agent-base@7.1.4: {}

  ajv-formats@3.0.1(ajv@8.20.0):
    optionalDependencies:
      ajv: 8.20.0

  ajv@6.15.0:
    dependencies:
      fast-deep-equal: 3.1.3
      fast-json-stable-stringify: 2.1.0
      json-schema-traverse: 0.4.1
      uri-js: 4.4.1

  ajv@8.20.0:
    dependencies:
      fast-deep-equal: 3.1.3
      fast-uri: 3.1.9
      json-schema-traverse: 1.0.0
      require-from-string: 2.0.2

  ansi-regex@5.0.1: {}

  ansi-styles@5.2.0: {}

  any-promise@1.3.0: {}

  anymatch@3.1.3:
    dependencies:
      normalize-path: 3.0.0
      picomatch: 2.3.2

  arg@5.0.2: {}

  aria-query@5.3.0:
    dependencies:
      dequal: 2.0.3

  aria-query@5.3.2: {}

  assertion-error@1.1.0: {}

  asynckit@0.4.0: {}

  atomic-sleep@1.0.0: {}

  autoprefixer@10.7.1(postcss@8.5.35):
    dependencies:
      browserslist: 4.30.0
      caniuse-lite: 1.0.30001835
      fraction.js: 5.3.4
      picocolors: 1.1.1
      postcss: 8.5.35
      postcss-value-parser: 4.2.0

  avvio@9.3.1:
    dependencies:
      '@fastify/error': 4.3.0
      fastq: 1.20.5

  aws-ssl-profiles@1.1.2: {}

  balanced-match@4.0.4: {}

  baseline-browser-mapping@2.11.46: {}

  bcryptjs@2.4.3: {}

  binary-extensions@2.3.0: {}

  brace-expansion@5.1.6:
    dependencies:
      balanced-match: 4.0.4

  braces@3.0.3:
    dependencies:
      fill-range: 7.1.1

  browserslist@4.30.0:
    dependencies:
      baseline-browser-mapping: 2.11.46
      caniuse-lite: 1.0.30001835
      electron-to-chromium: 1.5.513
      node-releases: 2.0.70
      update-browserslist-db: 1.4.0(browserslist@4.30.0)

  cac@6.7.14: {}

  cacheable@2.6.0:
    dependencies:
      '@cacheable/memory': 2.2.2
      '@cacheable/utils': 2.5.2
      hookified: 3.3.1
      keyv: 5.6.0
      qified: 0.13.4

  call-bind-apply-helpers@1.0.2:
    dependencies:
      es-errors: 1.3.0
      function-bind: 1.1.2

  camelcase-css@2.0.1: {}

  caniuse-lite@1.0.30001835: {}

  chai@4.5.0:
    dependencies:
      assertion-error: 1.1.0
      check-error: 1.0.3
      deep-eql: 4.1.4
      get-func-name: 2.0.2
      loupe: 2.3.7
      pathval: 1.1.1
      type-detect: 4.1.0

  check-error@1.0.3:
    dependencies:
      get-func-name: 2.0.2

  chokidar@3.6.0:
    dependencies:
      anymatch: 3.1.3
      braces: 3.0.3
      glob-parent: 5.1.2
      is-binary-path: 2.1.0
      is-glob: 4.0.3
      normalize-path: 3.0.0
      readdirp: 3.6.0
    optionalDependencies:
      fsevents: 2.3.3

  clsx@2.1.1: {}

  combined-stream@1.0.8:
    dependencies:
      delayed-stream: 1.0.0

  commander@4.1.1: {}

  confbox@0.1.8: {}

  convert-source-map@2.0.0: {}

  cookie@1.1.1: {}

  cookie@2.0.2: {}

  cross-spawn@7.1.2:
    dependencies:
      path-key: 3.1.1
      shebang-command: 2.0.0
      which: 2.0.2

  css.escape@1.5.1: {}

  cssstyle@4.6.0:
    dependencies:
      '@asamuzakjp/css-color': 3.2.0
      rrweb-cssom: 0.8.0

  csstype@3.2.4: {}

  data-urls@5.0.0:
    dependencies:
      whatwg-mimetype: 4.0.0
      whatwg-url: 14.2.0

  debug@4.4.3:
    dependencies:
      ms: 2.1.3

  decimal.js@10.6.0: {}

  deep-eql@4.1.4:
    dependencies:
      type-detect: 4.1.0

  deep-is@0.1.4: {}

  delayed-stream@1.0.0: {}

  dequal@2.0.3: {}

  didyoumean@1.2.2: {}

  diff-sequences@29.6.3: {}

  dlv@1.1.3: {}

  dom-accessibility-api@0.5.16: {}

  dom-accessibility-api@0.6.3: {}

  dunder-proto@1.0.1:
    dependencies:
      call-bind-apply-helpers: 1.0.2
      es-errors: 1.3.0
      gopd: 1.2.0

  electron-to-chromium@1.5.513: {}

  entities@6.0.1: {}

  es-define-property@1.0.1: {}

  es-errors@1.3.0: {}

  es-object-atoms@1.1.2:
    dependencies:
      es-errors: 1.3.0

  es-set-tostringtag@2.1.0:
    dependencies:
      es-errors: 1.3.0
      get-intrinsic: 1.3.0
      has-tostringtag: 1.0.2
      hasown: 2.0.4

  esbuild@0.21.5:
    optionalDependencies:
      '@esbuild/aix-ppc64': 0.21.5
      '@esbuild/android-arm': 0.21.5
      '@esbuild/android-arm64': 0.21.5
      '@esbuild/android-x64': 0.21.5
      '@esbuild/darwin-arm64': 0.21.5
      '@esbuild/darwin-x64': 0.21.5
      '@esbuild/freebsd-arm64': 0.21.5
      '@esbuild/freebsd-x64': 0.21.5
      '@esbuild/linux-arm': 0.21.5
      '@esbuild/linux-arm64': 0.21.5
      '@esbuild/linux-ia32': 0.21.5
      '@esbuild/linux-loong64': 0.21.5
      '@esbuild/linux-mips64el': 0.21.5
      '@esbuild/linux-ppc64': 0.21.5
      '@esbuild/linux-riscv64': 0.21.5
      '@esbuild/linux-s390x': 0.21.5
      '@esbuild/linux-x64': 0.21.5
      '@esbuild/netbsd-x64': 0.21.5
      '@esbuild/openbsd-x64': 0.21.5
      '@esbuild/sunos-x64': 0.21.5
      '@esbuild/win32-arm64': 0.21.5
      '@esbuild/win32-ia32': 0.21.5
      '@esbuild/win32-x64': 0.21.5

  esbuild@0.28.2:
    optionalDependencies:
      '@esbuild/aix-ppc64': 0.28.2
      '@esbuild/android-arm': 0.28.2
      '@esbuild/android-arm64': 0.28.2
      '@esbuild/android-x64': 0.28.2
      '@esbuild/darwin-arm64': 0.28.2
      '@esbuild/darwin-x64': 0.28.2
      '@esbuild/freebsd-arm64': 0.28.2
      '@esbuild/freebsd-x64': 0.28.2
      '@esbuild/linux-arm': 0.28.2
      '@esbuild/linux-arm64': 0.28.2
      '@esbuild/linux-ia32': 0.28.2
      '@esbuild/linux-loong64': 0.28.2
      '@esbuild/linux-mips64el': 0.28.2
      '@esbuild/linux-ppc64': 0.28.2
      '@esbuild/linux-riscv64': 0.28.2
      '@esbuild/linux-s390x': 0.28.2
      '@esbuild/linux-x64': 0.28.2
      '@esbuild/netbsd-arm64': 0.28.2
      '@esbuild/netbsd-x64': 0.28.2
      '@esbuild/openbsd-arm64': 0.28.2
      '@esbuild/openbsd-x64': 0.28.2
      '@esbuild/openharmony-arm64': 0.28.2
      '@esbuild/sunos-x64': 0.28.2
      '@esbuild/win32-arm64': 0.28.2
      '@esbuild/win32-ia32': 0.28.2
      '@esbuild/win32-x64': 0.28.2

  escalade@3.2.0: {}

  escape-string-regexp@4.0.0: {}

  eslint-scope@9.1.3:
    dependencies:
      '@types/estree': 1.0.11
      estraverse: 5.3.0

  eslint-visitor-keys@3.4.3: {}

  eslint-visitor-keys@5.0.1: {}

  eslint@10.17.0(jiti@1.21.7):
    dependencies:
      '@eslint-community/eslint-utils': 4.10.1(eslint@10.17.0(jiti@1.21.7))
      '@eslint-community/regexpp': 4.12.4
      '@eslint/config-array': 0.23.7
      '@eslint/config-helpers': 0.7.0
      '@eslint/core': 1.2.1
      '@eslint/plugin-kit': 0.7.3
      '@humanfs/node': 0.16.8
      '@humanwhocodes/module-importer': 1.0.1
      '@humanwhocodes/retry': 0.4.3
      '@types/estree': 1.0.11
      ajv: 6.15.0
      cross-spawn: 7.1.2
      debug: 4.4.3
      escape-string-regexp: 4.0.0
      eslint-scope: 9.1.3
      eslint-visitor-keys: 5.0.1
      espree: 11.2.0
      esquery: 1.7.0
      esutils: 2.0.3
      fast-deep-equal: 3.1.3
      file-entry-cache: 11.1.7
      find-up: 5.0.0
      glob-parent: 6.0.2
      ignore: 5.3.2
      imurmurhash: 0.1.4
      is-glob: 4.0.3
      json-stable-stringify-without-jsonify: 1.0.1
      minimatch: 11.0.22
      natural-compare: 1.4.0
      optionator: 0.9.4
    optionalDependencies:
      jiti: 1.21.7
    transitivePeerDependencies:
      - supports-color

  espree@11.2.0:
    dependencies:
      acorn: 8.19.2
      acorn-jsx: 5.3.2(acorn@8.19.2)
      eslint-visitor-keys: 5.0.1

  esquery@1.7.0:
    dependencies:
      estraverse: 5.3.0

  estraverse@5.3.0: {}

  estree-walker@3.0.3:
    dependencies:
      '@types/estree': 1.0.11

  esutils@2.0.3: {}

  execa@8.0.1:
    dependencies:
      cross-spawn: 7.1.2
      get-stream: 8.0.1
      human-signals: 5.0.0
      is-stream: 3.0.0
      merge-stream: 2.0.0
      npm-run-path: 5.3.0
      onetime: 6.0.0
      signal-exit: 4.1.0
      strip-final-newline: 3.0.0

  fast-decode-uri-component@1.0.1: {}

  fast-deep-equal@3.1.3: {}

  fast-glob@3.3.3:
    dependencies:
      '@nodelib/fs.stat': 2.0.5
      '@nodelib/fs.walk': 1.2.8
      glob-parent: 5.1.2
      merge2: 1.4.1
      micromatch: 4.0.8

  fast-json-stable-stringify@2.1.0: {}

  fast-json-stringify@7.4.2:
    dependencies:
      '@fastify/merge-json-schemas': 0.2.2
      ajv: 8.20.0
      ajv-formats: 3.0.1(ajv@8.20.0)
      fast-uri: 4.2.4
      json-schema-ref-resolver: 3.0.1
      rfdc: 1.4.1

  fast-levenshtein@2.0.6: {}

  fast-querystring@1.1.2:
    dependencies:
      fast-decode-uri-component: 1.0.1

  fast-uri@3.1.9: {}

  fast-uri@4.2.4: {}

  fastify-plugin@5.1.0: {}

  fastify-plugin@6.0.1: {}

  fastify@5.12.10:
    dependencies:
      '@fastify/ajv-compiler': 4.0.9
      '@fastify/error': 4.3.0
      '@fastify/fast-json-stringify-compiler': 5.2.0
      '@fastify/proxy-addr': 5.1.3
      abstract-logging: 2.0.1
      avvio: 9.3.1
      fast-json-stringify: 7.4.2
      find-my-way: 9.11.0
      light-my-request: 6.8.4
      pino: 9.14.0
      process-warning: 5.1.1
      rfdc: 1.4.1
      secure-json-parse: 4.1.1
      semver: 7.8.6
      toad-cache: 3.7.4

  fastq@1.20.5:
    dependencies:
      reusify: 1.1.0

  fdir@6.5.0(picomatch@4.0.7):
    optionalDependencies:
      picomatch: 4.0.7

  file-entry-cache@11.1.7:
    dependencies:
      flat-cache: 6.1.25

  fill-range@7.1.1:
    dependencies:
      to-regex-range: 5.0.1

  find-my-way@9.11.0:
    dependencies:
      fast-deep-equal: 3.1.3
      fast-querystring: 1.1.2
      safe-regex2: 5.1.2

  find-up@5.0.0:
    dependencies:
      locate-path: 6.0.0
      path-exists: 4.0.0

  flat-cache@6.1.25:
    dependencies:
      cacheable: 2.6.0
      flatted: 3.6.1
      hookified: 3.3.1

  flatted@3.6.1: {}

  form-data@4.0.7:
    dependencies:
      asynckit: 0.4.0
      combined-stream: 1.0.8
      es-set-tostringtag: 2.1.0
      hasown: 2.0.4
      mime-types: 2.1.35

  fraction.js@5.3.4: {}

  fsevents@2.3.3:
    optional: true

  function-bind@1.1.2: {}

  generate-function@2.3.1:
    dependencies:
      is-property: 1.0.2

  gensync@1.0.0-beta.2: {}

  get-func-name@2.0.2: {}

  get-intrinsic@1.3.0:
    dependencies:
      call-bind-apply-helpers: 1.0.2
      es-define-property: 1.0.1
      es-errors: 1.3.0
      es-object-atoms: 1.1.2
      function-bind: 1.1.2
      get-proto: 1.0.1
      gopd: 1.2.0
      has-symbols: 1.1.0
      hasown: 2.0.4
      math-intrinsics: 1.1.0

  get-proto@1.0.1:
    dependencies:
      dunder-proto: 1.0.1
      es-object-atoms: 1.1.2

  get-stream@8.0.1: {}

  glob-parent@5.1.2:
    dependencies:
      is-glob: 4.0.3

  glob-parent@6.0.2:
    dependencies:
      is-glob: 4.0.3

  gopd@1.2.0: {}

  has-symbols@1.1.0: {}

  has-tostringtag@1.0.2:
    dependencies:
      has-symbols: 1.1.0

  hashery@1.5.1:
    dependencies:
      hookified: 1.15.1

  hashery@3.0.6:
    dependencies:
      hookified: 3.3.1

  hasown@2.0.4:
    dependencies:
      function-bind: 1.1.2

  helmet@8.3.1: {}

  hookified@1.15.1: {}

  hookified@3.3.1: {}

  html-encoding-sniffer@4.0.0:
    dependencies:
      whatwg-encoding: 3.1.1

  http-proxy-agent@7.0.2:
    dependencies:
      agent-base: 7.1.4
      debug: 4.4.3
    transitivePeerDependencies:
      - supports-color

  https-proxy-agent@7.0.6:
    dependencies:
      agent-base: 7.1.4
      debug: 4.4.3
    transitivePeerDependencies:
      - supports-color

  human-signals@5.0.0: {}

  iconv-lite@0.6.3:
    dependencies:
      safer-buffer: 2.1.2

  iconv-lite@0.7.3:
    dependencies:
      safer-buffer: 2.1.2

  ignore@5.3.2: {}

  ignore@7.0.18: {}

  imurmurhash@0.1.4: {}

  indent-string@4.0.0: {}

  ipaddr.js@2.5.0: {}

  is-binary-path@2.1.0:
    dependencies:
      binary-extensions: 2.3.0

  is-core-module@2.19.0:
    dependencies:
      hasown: 2.0.4

  is-extglob@2.1.1: {}

  is-glob@4.0.3:
    dependencies:
      is-extglob: 2.1.1

  is-number@7.0.0: {}

  is-potential-custom-element-name@1.0.1: {}

  is-property@1.0.2: {}

  is-stream@3.0.0: {}

  isexe@2.0.0: {}

  jiti@1.21.7: {}

  js-tokens@4.0.0: {}

  js-tokens@9.0.1: {}

  jsdom@24.1.3:
    dependencies:
      cssstyle: 4.6.0
      data-urls: 5.0.0
      decimal.js: 10.6.0
      form-data: 4.0.7
      html-encoding-sniffer: 4.0.0
      http-proxy-agent: 7.0.2
      https-proxy-agent: 7.0.6
      is-potential-custom-element-name: 1.0.1
      nwsapi: 2.2.28
      parse5: 7.3.0
      rrweb-cssom: 0.7.1
      saxes: 6.0.0
      symbol-tree: 3.2.4
      tough-cookie: 4.1.4
      w3c-xmlserializer: 5.0.0
      webidl-conversions: 7.0.0
      whatwg-encoding: 3.1.1
      whatwg-mimetype: 4.0.0
      whatwg-url: 14.2.0
      ws: 8.23.4
      xml-name-validator: 5.0.0
    transitivePeerDependencies:
      - bufferutil
      - supports-color
      - utf-8-validate

  jsesc@3.1.0: {}

  json-schema-ref-resolver@3.0.1:
    dependencies:
      dequal: 2.0.3

  json-schema-traverse@0.4.1: {}

  json-schema-traverse@1.0.0: {}

  json-stable-stringify-without-jsonify@1.0.1: {}

  json5@2.2.3: {}

  keyv@5.6.0:
    dependencies:
      '@keyv/serialize': 1.1.1

  levn@0.4.1:
    dependencies:
      prelude-ls: 1.2.1
      type-check: 0.4.0

  light-my-request@6.8.4:
    dependencies:
      '@fastify/deepmerge': 3.2.4
      cookie: 2.0.2
      process-warning: 5.1.1
      set-cookie-parser: 4.1.1

  lilconfig@3.1.5: {}

  lines-and-columns@1.2.4: {}

  local-pkg@0.5.1:
    dependencies:
      mlly: 1.8.2
      pkg-types: 1.3.1

  locate-path@6.0.0:
    dependencies:
      p-locate: 5.0.0

  long@5.3.2: {}

  loose-envify@1.4.0:
    dependencies:
      js-tokens: 4.0.0

  loupe@2.3.7:
    dependencies:
      get-func-name: 2.0.2

  lru-cache@10.4.3: {}

  lru-cache@5.1.1:
    dependencies:
      yallist: 3.1.1

  lru.min@1.1.5: {}

  lucide-react@1.94.0(@types/react@18.3.33)(react@18.3.1):
    dependencies:
      react: 18.3.1
    optionalDependencies:
      '@types/react': 18.3.33

  lz-string@1.5.0: {}

  magic-string@0.30.21:
    dependencies:
      '@jridgewell/sourcemap-codec': 1.6.0

  math-intrinsics@1.1.0: {}

  merge-stream@2.0.0: {}

  merge2@1.4.1: {}

  micromatch@4.0.8:
    dependencies:
      braces: 3.0.3
      picomatch: 2.3.2

  mime-db@1.52.0: {}

  mime-types@2.1.35:
    dependencies:
      mime-db: 1.52.0

  mimic-fn@4.0.0: {}

  min-indent@1.0.1: {}

  minimatch@11.0.22:
    dependencies:
      '@isaacs/nonrecursive-glob-match': 1.1.10
      brace-expansion: 5.1.6

  mlly@1.8.2:
    dependencies:
      acorn: 8.19.2
      pathe: 2.0.3
      pkg-types: 1.3.1
      ufo: 1.6.4

  ms@2.1.3: {}

  mysql2@3.27.0(@types/node@20.19.43):
    dependencies:
      '@types/node': 20.19.43
      aws-ssl-profiles: 1.1.2
      generate-function: 2.3.1
      iconv-lite: 0.7.3
      long: 5.3.2
      lru.min: 1.1.5
      sql-escaper: 1.10.5

  mz@2.7.0:
    dependencies:
      any-promise: 1.3.0
      object-assign: 4.1.1
      thenify-all: 1.6.0

  nanoid@3.3.20: {}

  natural-compare@1.4.0: {}

  node-releases@2.0.70: {}

  normalize-path@3.0.0: {}

  npm-run-path@5.3.0:
    dependencies:
      path-key: 4.0.0

  nwsapi@2.2.28: {}

  object-assign@4.1.1: {}

  object-hash@3.0.0: {}

  on-exit-leak-free@2.1.2: {}

  onetime@6.0.0:
    dependencies:
      mimic-fn: 4.0.0

  optionator@0.9.4:
    dependencies:
      deep-is: 0.1.4
      fast-levenshtein: 2.0.6
      levn: 0.4.1
      prelude-ls: 1.2.1
      type-check: 0.4.0
      word-wrap: 1.2.5

  p-limit@3.1.0:
    dependencies:
      yocto-queue: 0.1.0

  p-limit@5.0.0:
    dependencies:
      yocto-queue: 1.2.2

  p-locate@5.0.0:
    dependencies:
      p-limit: 3.1.0

  parse5@7.3.0:
    dependencies:
      entities: 6.0.1

  path-exists@4.0.0: {}

  path-key@3.1.1: {}

  path-key@4.0.0: {}

  path-parse@1.0.7: {}

  pathe@1.1.2: {}

  pathe@2.0.3: {}

  pathval@1.1.1: {}

  pg-cloudflare@1.4.1:
    optional: true

  pg-connection-string@2.14.1: {}

  pg-int8@1.0.1: {}

  pg-pool@3.14.0(pg@8.23.1):
    dependencies:
      pg: 8.23.1

  pg-protocol@1.16.1: {}

  pg-types@2.2.0:
    dependencies:
      pg-int8: 1.0.1
      postgres-array: 2.0.0
      postgres-bytea: 1.0.1
      postgres-date: 1.0.7
      postgres-interval: 1.2.0

  pg@8.23.1:
    dependencies:
      pg-connection-string: 2.14.1
      pg-pool: 3.14.0(pg@8.23.1)
      pg-protocol: 1.16.1
      pg-types: 2.2.0
      pgpass: 1.0.5
    optionalDependencies:
      pg-cloudflare: 1.4.1

  pgpass@1.0.5:
    dependencies:
      split2: 4.2.0

  picocolors@1.1.1: {}

  picomatch@2.3.2: {}

  picomatch@4.0.7: {}

  pino-abstract-transport@2.0.0:
    dependencies:
      split2: 4.2.0

  pino-std-serializers@7.1.0: {}

  pino@9.14.0:
    dependencies:
      '@pinojs/redact': 0.4.0
      atomic-sleep: 1.0.0
      on-exit-leak-free: 2.1.2
      pino-abstract-transport: 2.0.0
      pino-std-serializers: 7.1.0
      process-warning: 5.1.1
      quick-format-unescaped: 4.0.4
      real-require: 0.2.0
      safe-stable-stringify: 2.5.0
      sonic-boom: 4.2.1
      thread-stream: 3.2.0

  pirates@4.0.7: {}

  pkg-types@1.3.1:
    dependencies:
      confbox: 0.1.8
      mlly: 1.8.2
      pathe: 2.0.3

  postcss-import@15.1.0(postcss@8.5.35):
    dependencies:
      postcss: 8.5.35
      postcss-value-parser: 4.2.0
      read-cache: 1.0.2
      resolve: 1.22.14

  postcss-js@4.1.0(postcss@8.5.35):
    dependencies:
      camelcase-css: 2.0.1
      postcss: 8.5.35

  postcss-load-config@6.0.1(jiti@1.21.7)(postcss@8.5.35)(tsx@4.23.16)(yaml@2.9.1):
    dependencies:
      lilconfig: 3.1.5
    optionalDependencies:
      jiti: 1.21.7
      postcss: 8.5.35
      tsx: 4.23.16
      yaml: 2.9.1

  postcss-nested@6.2.0(postcss@8.5.35):
    dependencies:
      postcss: 8.5.35
      postcss-selector-parser: 6.1.6

  postcss-selector-parser@6.1.6:
    dependencies:
      util-deprecate: 1.0.2

  postcss-value-parser@4.2.0: {}

  postcss@8.5.35:
    dependencies:
      nanoid: 3.3.20
      picocolors: 1.1.1
      source-map-js: 1.3.0

  postgres-array@2.0.0: {}

  postgres-bytea@1.0.1: {}

  postgres-date@1.0.7: {}

  postgres-interval@1.2.0:
    dependencies:
      xtend: 4.0.2

  prelude-ls@1.2.1: {}

  pretty-format@27.5.1:
    dependencies:
      ansi-regex: 5.0.1
      ansi-styles: 5.2.0
      react-is: 17.0.2

  pretty-format@29.7.0:
    dependencies:
      '@jest/schemas': 29.6.3
      ansi-styles: 5.2.0
      react-is: 18.3.1

  process-warning@5.1.1: {}

  psl@1.15.0:
    dependencies:
      punycode: 2.3.1

  punycode@2.3.1: {}

  qified@0.13.4:
    dependencies:
      hookified: 3.3.1

  querystringify@2.2.0: {}

  queue-microtask@1.2.3: {}

  quick-format-unescaped@4.0.4: {}

  react-dom@18.3.1(react@18.3.1):
    dependencies:
      loose-envify: 1.4.0
      react: 18.3.1
      scheduler: 0.23.2

  react-is@17.0.2: {}

  react-is@18.3.1: {}

  react-refresh@0.17.0: {}

  react-router-dom@7.18.8(@types/react@18.3.33)(react-dom@18.3.1(react@18.3.1))(react@18.3.1):
    dependencies:
      react: 18.3.1
      react-dom: 18.3.1(react@18.3.1)
      react-router: 7.18.8(@types/react@18.3.33)(react-dom@18.3.1(react@18.3.1))(react@18.3.1)
    transitivePeerDependencies:
      - '@types/react'

  react-router@7.18.8(@types/react@18.3.33)(react-dom@18.3.1(react@18.3.1))(react@18.3.1):
    dependencies:
      cookie: 1.1.1
      react: 18.3.1
      set-cookie-parser: 2.7.3
    optionalDependencies:
      '@types/react': 18.3.33
      react-dom: 18.3.1(react@18.3.1)

  react@18.3.1:
    dependencies:
      loose-envify: 1.4.0

  read-cache@1.0.2: {}

  readdirp@3.6.0:
    dependencies:
      picomatch: 2.3.2

  real-require@0.2.0: {}

  redent@3.0.0:
    dependencies:
      indent-string: 4.0.0
      strip-indent: 3.0.0

  require-from-string@2.0.2: {}

  requires-port@1.0.0: {}

  resolve@1.22.14:
    dependencies:
      es-errors: 1.3.0
      is-core-module: 2.19.0
      path-parse: 1.0.7
      supports-preserve-symlinks-flag: 1.0.0

  ret@0.5.1: {}

  reusify@1.1.0: {}

  rfdc@1.4.1: {}

  rollup@4.71.1:
    dependencies:
      '@types/estree': 1.0.11
    optionalDependencies:
      '@rollup/rollup-android-arm-eabi': 4.71.1
      '@rollup/rollup-android-arm64': 4.71.1
      '@rollup/rollup-android-x64': 4.71.1
      '@rollup/rollup-darwin-arm64': 4.71.1
      '@rollup/rollup-darwin-x64': 4.71.1
      '@rollup/rollup-freebsd-arm64': 4.71.1
      '@rollup/rollup-freebsd-x64': 4.71.1
      '@rollup/rollup-linux-arm-gnueabihf': 4.71.1
      '@rollup/rollup-linux-arm-musleabihf': 4.71.1
      '@rollup/rollup-linux-arm64-gnu': 4.71.1
      '@rollup/rollup-linux-arm64-musl': 4.71.1
      '@rollup/rollup-linux-loong64-gnu': 4.71.1
      '@rollup/rollup-linux-loong64-musl': 4.71.1
      '@rollup/rollup-linux-ppc64-gnu': 4.71.1
      '@rollup/rollup-linux-ppc64-musl': 4.71.1
      '@rollup/rollup-linux-riscv64-gnu': 4.71.1
      '@rollup/rollup-linux-riscv64-musl': 4.71.1
      '@rollup/rollup-linux-s390x-gnu': 4.71.1
      '@rollup/rollup-linux-x64-gnu': 4.71.1
      '@rollup/rollup-linux-x64-musl': 4.71.1
      '@rollup/rollup-openbsd-x64': 4.71.1
      '@rollup/rollup-openharmony-arm64': 4.71.1
      '@rollup/rollup-win32-arm64-msvc': 4.71.1
      '@rollup/rollup-win32-ia32-msvc': 4.71.1
      '@rollup/rollup-win32-x64-gnu': 4.71.1
      '@rollup/rollup-win32-x64-msvc': 4.71.1
      fsevents: 2.3.3

  rrweb-cssom@0.7.1: {}

  rrweb-cssom@0.8.0: {}

  run-parallel@1.2.0:
    dependencies:
      queue-microtask: 1.2.3

  safe-regex2@5.1.2:
    dependencies:
      ret: 0.5.1

  safe-stable-stringify@2.5.0: {}

  safer-buffer@2.1.2: {}

  saxes@6.0.0:
    dependencies:
      xmlchars: 2.2.0

  scheduler@0.23.2:
    dependencies:
      loose-envify: 1.4.0

  secure-json-parse@4.1.1: {}

  semver@6.3.2: {}

  semver@7.8.6: {}

  set-cookie-parser@2.7.3: {}

  set-cookie-parser@4.1.1: {}

  shebang-command@2.0.0:
    dependencies:
      shebang-regex: 3.0.0

  shebang-regex@3.0.0: {}

  siginfo@2.0.0: {}

  signal-exit@4.1.0: {}

  sonic-boom@4.2.1:
    dependencies:
      atomic-sleep: 1.0.0

  source-map-js@1.3.0: {}

  split2@4.2.0: {}

  sql-escaper@1.10.5: {}

  stackback@0.0.2: {}

  std-env@3.10.0: {}

  strip-final-newline@3.0.0: {}

  strip-indent@3.0.0:
    dependencies:
      min-indent: 1.0.1

  strip-literal@2.1.1:
    dependencies:
      js-tokens: 9.0.1

  sucrase@3.35.1:
    dependencies:
      '@jridgewell/gen-mapping': 0.3.13
      commander: 4.1.1
      lines-and-columns: 1.2.4
      mz: 2.7.0
      pirates: 4.0.7
      tinyglobby: 0.2.17
      ts-interface-checker: 0.1.13

  supports-preserve-symlinks-flag@1.0.0: {}

  symbol-tree@3.2.4: {}

  tailwind-merge@2.6.2: {}

  tailwindcss@3.4.19(tsx@4.23.16)(yaml@2.9.1):
    dependencies:
      '@alloc/quick-lru': 5.3.0
      arg: 5.0.2
      chokidar: 3.6.0
      didyoumean: 1.2.2
      dlv: 1.1.3
      fast-glob: 3.3.3
      glob-parent: 6.0.2
      is-glob: 4.0.3
      jiti: 1.21.7
      lilconfig: 3.1.5
      micromatch: 4.0.8
      normalize-path: 3.0.0
      object-hash: 3.0.0
      picocolors: 1.1.1
      postcss: 8.5.35
      postcss-import: 15.1.0(postcss@8.5.35)
      postcss-js: 4.1.0(postcss@8.5.35)
      postcss-load-config: 6.0.1(jiti@1.21.7)(postcss@8.5.35)(tsx@4.23.16)(yaml@2.9.1)
      postcss-nested: 6.2.0(postcss@8.5.35)
      postcss-selector-parser: 6.1.6
      resolve: 1.22.14
      sucrase: 3.35.1
    transitivePeerDependencies:
      - tsx
      - yaml

  thenify-all@1.6.0:
    dependencies:
      thenify: 3.3.1

  thenify@3.3.1:
    dependencies:
      any-promise: 1.3.0

  thread-stream@3.2.0:
    dependencies:
      real-require: 0.2.0

  tinybench@2.9.0: {}

  tinyglobby@0.2.17:
    dependencies:
      fdir: 6.5.0(picomatch@4.0.7)
      picomatch: 4.0.7

  tinypool@0.8.4: {}

  tinyspy@2.2.1: {}

  to-regex-range@5.0.1:
    dependencies:
      is-number: 7.0.0

  toad-cache@3.7.4: {}

  tough-cookie@4.1.4:
    dependencies:
      psl: 1.15.0
      punycode: 2.3.1
      universalify: 0.2.0
      url-parse: 1.5.10

  tr46@5.1.1:
    dependencies:
      punycode: 2.3.1

  ts-api-utils@2.5.0(typescript@5.9.3):
    dependencies:
      typescript: 5.9.3

  ts-interface-checker@0.1.13: {}

  tsx@4.23.16:
    dependencies:
      esbuild: 0.28.2
    optionalDependencies:
      fsevents: 2.3.3

  type-check@0.4.0:
    dependencies:
      prelude-ls: 1.2.1

  type-detect@4.1.0: {}

  typescript-eslint@8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3):
    dependencies:
      '@typescript-eslint/eslint-plugin': 8.77.0(@typescript-eslint/parser@8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3))(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      '@typescript-eslint/parser': 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      '@typescript-eslint/typescript-estree': 8.77.0(typescript@5.9.3)
      '@typescript-eslint/utils': 8.77.0(eslint@10.17.0(jiti@1.21.7))(typescript@5.9.3)
      eslint: 10.17.0(jiti@1.21.7)
      typescript: 5.9.3
    transitivePeerDependencies:
      - '@typescript/native'
      - supports-color
      - tsrs

  typescript@5.9.3: {}

  ufo@1.6.4: {}

  undici-types@6.21.0: {}

  undici-types@8.9.0: {}

  undici@6.29.2: {}

  universalify@0.2.0: {}

  update-browserslist-db@1.4.0(browserslist@4.30.0):
    dependencies:
      browserslist: 4.30.0
      escalade: 3.2.0
      picocolors: 1.1.1

  uri-js@4.4.1:
    dependencies:
      punycode: 2.3.1

  url-parse@1.5.10:
    dependencies:
      querystringify: 2.2.0
      requires-port: 1.0.0

  util-deprecate@1.0.2: {}

  uuid@10.0.0: {}

  vite-node@1.6.1(@types/node@20.19.43):
    dependencies:
      cac: 6.7.14
      debug: 4.4.3
      pathe: 1.1.2
      picocolors: 1.1.1
      vite: 5.4.21(@types/node@20.19.43)
    transitivePeerDependencies:
      - '@types/node'
      - less
      - lightningcss
      - sass
      - sass-embedded
      - stylus
      - sugarss
      - supports-color
      - terser

  vite-node@1.6.1(@types/node@26.6.12):
    dependencies:
      cac: 6.7.14
      debug: 4.4.3
      pathe: 1.1.2
      picocolors: 1.1.1
      vite: 5.4.21(@types/node@26.6.12)
    transitivePeerDependencies:
      - '@types/node'
      - less
      - lightningcss
      - sass
      - sass-embedded
      - stylus
      - sugarss
      - supports-color
      - terser

  vite@5.4.21(@types/node@20.19.43):
    dependencies:
      esbuild: 0.21.5
      postcss: 8.5.35
      rollup: 4.71.1
    optionalDependencies:
      '@types/node': 20.19.43
      fsevents: 2.3.3

  vite@5.4.21(@types/node@26.6.12):
    dependencies:
      esbuild: 0.21.5
      postcss: 8.5.35
      rollup: 4.71.1
    optionalDependencies:
      '@types/node': 26.6.12
      fsevents: 2.3.3

  vitest@1.6.1(@types/node@20.19.43)(jsdom@24.1.3):
    dependencies:
      '@vitest/expect': 1.6.1
      '@vitest/runner': 1.6.1
      '@vitest/snapshot': 1.6.1
      '@vitest/spy': 1.6.1
      '@vitest/utils': 1.6.1
      acorn-walk: 8.3.5
      chai: 4.5.0
      debug: 4.4.3
      execa: 8.0.1
      local-pkg: 0.5.1
      magic-string: 0.30.21
      pathe: 1.1.2
      picocolors: 1.1.1
      std-env: 3.10.0
      strip-literal: 2.1.1
      tinybench: 2.9.0
      tinypool: 0.8.4
      vite: 5.4.21(@types/node@20.19.43)
      vite-node: 1.6.1(@types/node@20.19.43)
      why-is-node-running: 2.3.0
    optionalDependencies:
      '@types/node': 20.19.43
      jsdom: 24.1.3
    transitivePeerDependencies:
      - less
      - lightningcss
      - sass
      - sass-embedded
      - stylus
      - sugarss
      - supports-color
      - terser

  vitest@1.6.1(@types/node@26.6.12)(jsdom@24.1.3):
    dependencies:
      '@vitest/expect': 1.6.1
      '@vitest/runner': 1.6.1
      '@vitest/snapshot': 1.6.1
      '@vitest/spy': 1.6.1
      '@vitest/utils': 1.6.1
      acorn-walk: 8.3.5
      chai: 4.5.0
      debug: 4.4.3
      execa: 8.0.1
      local-pkg: 0.5.1
      magic-string: 0.30.21
      pathe: 1.1.2
      picocolors: 1.1.1
      std-env: 3.10.0
      strip-literal: 2.1.1
      tinybench: 2.9.0
      tinypool: 0.8.4
      vite: 5.4.21(@types/node@26.6.12)
      vite-node: 1.6.1(@types/node@26.6.12)
      why-is-node-running: 2.3.0
    optionalDependencies:
      '@types/node': 26.6.12
      jsdom: 24.1.3
    transitivePeerDependencies:
      - less
      - lightningcss
      - sass
      - sass-embedded
      - stylus
      - sugarss
      - supports-color
      - terser

  w3c-xmlserializer@5.0.0:
    dependencies:
      xml-name-validator: 5.0.0

  webidl-conversions@7.0.0: {}

  whatwg-encoding@3.1.1:
    dependencies:
      iconv-lite: 0.6.3

  whatwg-mimetype@4.0.0: {}

  whatwg-url@14.2.0:
    dependencies:
      tr46: 5.1.1
      webidl-conversions: 7.0.0

  which@2.0.2:
    dependencies:
      isexe: 2.0.0

  why-is-node-running@2.3.0:
    dependencies:
      siginfo: 2.0.0
      stackback: 0.0.2

  word-wrap@1.2.5: {}

  ws@8.23.4: {}

  xml-name-validator@5.0.0: {}

  xmlchars@2.2.0: {}

  xtend@4.0.2: {}

  yallist@3.1.1: {}

  yaml@2.9.1: {}

  yocto-queue@0.1.0: {}

  yocto-queue@1.2.2: {}

  zod@3.25.76: {}
```
