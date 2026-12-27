from __future__ import annotations

from typing import Any
from urllib.parse import quote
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
        pid = quote(proposal_id, safe="")
        data = await self._request("GET", f"/v1/change-proposals/{pid}")
        return ChangeStatusResponse.model_validate(data)

    async def get_proposal_events(
        self,
        proposal_id: str,
        *,
        cursor: int | None = None,
        limit: int | None = None,
    ) -> ProposalEventsResponse:
        pid = quote(proposal_id, safe="")
        params: dict[str, Any] = {}
        if cursor is not None:
            params["cursor"] = cursor
        if limit is not None:
            params["limit"] = limit
        data = await self._request(
            "GET", f"/v1/change-proposals/{pid}/events", params=params or None
        )
        return ProposalEventsResponse.model_validate(data)

    async def apply_change(self, proposal_id: str) -> dict[str, Any]:
        pid = quote(proposal_id, safe="")
        return await self._request("POST", f"/v1/change-proposals/{pid}/apply", json={})

    async def cancel_change(self, proposal_id: str) -> dict[str, Any]:
        pid = quote(proposal_id, safe="")
        return await self._request("POST", f"/v1/change-proposals/{pid}/cancel", json={})

    async def create_agent_run(self, request: CreateAgentRunRequest) -> AgentRunRecord:
        data = await self._request("POST", "/v1/agent-runs", json=request.model_dump(exclude_none=True))
        return AgentRunRecord.model_validate(data["run"])

    async def get_agent_run(self, run_id: str) -> dict[str, Any]:
        rid = quote(run_id, safe="")
        return await self._request("GET", f"/v1/agent-runs/{rid}")

    async def pause_agent_run(self, run_id: str) -> AgentRunRecord:
        rid = quote(run_id, safe="")
        data = await self._request("POST", f"/v1/agent-runs/{rid}/pause", json={})
        return AgentRunRecord.model_validate(data["run"])

    async def resume_agent_run(self, run_id: str) -> AgentRunRecord:
        rid = quote(run_id, safe="")
        data = await self._request("POST", f"/v1/agent-runs/{rid}/resume", json={})
        return AgentRunRecord.model_validate(data["run"])

    async def cancel_agent_run(self, run_id: str, reason: str | None = None) -> AgentRunRecord:
        rid = quote(run_id, safe="")
        data = await self._request(
            "POST",
            f"/v1/agent-runs/{rid}/cancel",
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
        did = quote(delegation_id, safe="")
        return await self._request("POST", f"/v1/agents/delegations/{did}/revoke", json={})
