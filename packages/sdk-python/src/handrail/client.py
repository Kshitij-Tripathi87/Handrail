from __future__ import annotations

from typing import Any
from urllib.parse import quote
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
        pid = quote(proposal_id, safe="")
        data = self._request("GET", f"/v1/change-proposals/{pid}")
        return ChangeStatusResponse.model_validate(data)

    def get_proposal_events(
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
        data = self._request("GET", f"/v1/change-proposals/{pid}/events", params=params or None)
        return ProposalEventsResponse.model_validate(data)

    def apply_change(self, proposal_id: str) -> dict[str, Any]:
        pid = quote(proposal_id, safe="")
        return self._request("POST", f"/v1/change-proposals/{pid}/apply", json={})

    def cancel_change(self, proposal_id: str) -> dict[str, Any]:
        pid = quote(proposal_id, safe="")
        return self._request("POST", f"/v1/change-proposals/{pid}/cancel", json={})

    def create_agent_run(self, request: CreateAgentRunRequest) -> AgentRunRecord:
        data = self._request("POST", "/v1/agent-runs", json=request.model_dump(exclude_none=True))
        return AgentRunRecord.model_validate(data["run"])

    def get_agent_run(self, run_id: str) -> dict[str, Any]:
        rid = quote(run_id, safe="")
        return self._request("GET", f"/v1/agent-runs/{rid}")

    def pause_agent_run(self, run_id: str) -> AgentRunRecord:
        rid = quote(run_id, safe="")
        data = self._request("POST", f"/v1/agent-runs/{rid}/pause", json={})
        return AgentRunRecord.model_validate(data["run"])

    def resume_agent_run(self, run_id: str) -> AgentRunRecord:
        rid = quote(run_id, safe="")
        data = self._request("POST", f"/v1/agent-runs/{rid}/resume", json={})
        return AgentRunRecord.model_validate(data["run"])

    def cancel_agent_run(self, run_id: str, reason: str | None = None) -> AgentRunRecord:
        rid = quote(run_id, safe="")
        data = self._request(
            "POST",
            f"/v1/agent-runs/{rid}/cancel",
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
        did = quote(delegation_id, safe="")
        return self._request("POST", f"/v1/agents/delegations/{did}/revoke", json={})
