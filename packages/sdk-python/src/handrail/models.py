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
