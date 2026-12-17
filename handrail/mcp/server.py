"""MCP interface. Mutating access is proposal-only; humans approve out of band."""

from __future__ import annotations

import hmac
from contextvars import ContextVar
from typing import Any, Protocol
from uuid import UUID

from mcp.server.mcpserver import MCPServer

from handrail.config import HandrailConfig
from handrail.core.models import ProposalInput

_agent_principal: ContextVar[str | None] = ContextVar("handrail_agent_principal", default=None)


class ToolBackend(Protocol):
    async def propose(self, proposal: ProposalInput, agent_id: str) -> dict[str, Any]: ...
    async def get_proposal(self, proposal_id: UUID, agent_id: str) -> dict[str, Any]: ...
    async def cancel_proposal(self, proposal_id: UUID, agent_id: str) -> dict[str, Any]: ...
    async def describe_tables(self) -> list[dict[str, Any]]: ...
    async def read_rows(
        self, table: str, where_eq: dict[str, Any], columns: list[str] | None, limit: int
    ) -> list[dict[str, Any]]: ...


class AgentAuthASGI:
    """Require per-agent bearer credentials and bind their principal to tool calls."""

    def __init__(self, app: Any, config: HandrailConfig) -> None:
        self.app = app
        self.tokens = {
            config.resolve_secret(agent.token_env): agent.principal
            for agent in config.agents.values()
        }
        if len(self.tokens) != len(config.agents):
            raise ValueError("each configured agent must have a unique bearer token")

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        authorization = headers.get(b"authorization", b"").decode("latin-1")
        scheme, _, token = authorization.partition(" ")
        principal = None
        if scheme.lower() == "bearer":
            for configured, candidate in self.tokens.items():
                if hmac.compare_digest(token, configured):
                    principal = candidate
        if principal is None:
            await send(
                {
                    "type": "http.response.start",
                    "status": 401,
                    "headers": [(b"content-type", b"application/json")],
                }
            )
            await send({"type": "http.response.body", "body": b'{"error":"unauthorized"}'})
            return
        identity = _agent_principal.set(principal)
        try:
            await self.app(scope, receive, send)
        finally:
            _agent_principal.reset(identity)


def create_server(config: HandrailConfig, backend: ToolBackend) -> MCPServer:
    server = MCPServer(
        name="handrail",
        version="0.1.0",
        instructions=(
            "Propose bounded PostgreSQL updates. Human approval occurs only in the configured Slack channel. "
            "This server cannot approve, reject, commit, or undo proposals."
        ),
    )

    @server.tool(description="List configured tables and the columns available to this agent.")
    async def describe_tables() -> list[dict[str, Any]]:
        return await backend.describe_tables()

    @server.tool(
        description="Read bounded rows from an allowlisted table using configured equality predicates."
    )
    async def read_rows(
        table: str, where_eq: dict[str, Any], columns: list[str] | None = None, limit: int = 25
    ) -> list[dict[str, Any]]:
        return await backend.read_rows(table, where_eq, columns, limit)

    @server.tool(description="Create a typed UPDATE proposal. A human must approve it in Slack.")
    async def propose_update(
        table: str,
        set_values: dict[str, Any],
        where_eq: dict[str, Any],
        reason: str,
        idempotency_key: str,
        ticket_ref: str | None = None,
    ) -> dict[str, Any]:
        agent = _agent_principal.get()
        if not agent:
            raise PermissionError("authenticated_agent_required")
        proposal = ProposalInput(
            table=table,
            set_values=set_values,
            where_eq=where_eq,
            reason=reason,
            idempotency_key=idempotency_key,
            ticket_ref=ticket_ref,
        )
        return await backend.propose(proposal, agent)

    @server.tool(
        description="Read a proposal's state and decision summary. Snapshot row contents are not returned."
    )
    async def get_proposal(proposal_id: str) -> dict[str, Any]:
        agent = _agent_principal.get()
        if not agent:
            raise PermissionError("authenticated_agent_required")
        return await backend.get_proposal(UUID(proposal_id), agent)

    @server.tool(
        description=(
            "Cancel your own proposal before execution begins. Cancellation is race-safe "
            "against approval and worker execution and cannot undo a committed update."
        )
    )
    async def cancel_proposal(proposal_id: str) -> dict[str, Any]:
        agent = _agent_principal.get()
        if not agent:
            raise PermissionError("authenticated_agent_required")
        return await backend.cancel_proposal(UUID(proposal_id), agent)

    return server
