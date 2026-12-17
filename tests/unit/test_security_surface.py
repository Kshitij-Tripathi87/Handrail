from __future__ import annotations

import asyncio
import base64
from decimal import Decimal
from uuid import uuid4

import pytest
from cryptography.exceptions import InvalidTag

from handrail.config import HandrailConfig
from handrail.crypto.envelope import LocalKeyProvider
from handrail.mcp.server import AgentAuthASGI, create_server
from handrail.services.backend import _slack_preview
from handrail.slack.approval import _token, _verify_token, approval_blocks
from handrail.store.repository import _denormalize


class Backend:
    async def propose(self, proposal, agent_id):
        return {"proposal_id": "unused"}

    async def get_proposal(self, proposal_id, agent_id):
        return {"proposal_id": str(proposal_id)}

    async def cancel_proposal(self, proposal_id, agent_id):
        return {"proposal_id": str(proposal_id), "state": "cancelled"}

    async def describe_tables(self):
        return []

    async def read_rows(self, table, where_eq, columns, limit):
        return []


def config(**overrides):
    values = {
        "slack": {"workspace_id": "T1", "channel_id": "C1", "approver_user_ids": ["U1", "U2"]},
        "tables": {"public.subscriptions": {"writable": ["status"], "where_columns": ["id"]}},
        "agents": {"agent-a": {"token_env": "HANDRAIL_TEST_AGENT_TOKEN", "principal": "agent-a"}},
    }
    values.update(overrides)
    return HandrailConfig.model_validate(values)


def test_mcp_exposes_only_proposal_and_read_tools():
    server = create_server(config(), Backend())
    tools = asyncio.run(server.list_tools())
    names = {tool.name for tool in tools}
    assert names == {"describe_tables", "read_rows", "propose_update", "get_proposal", "cancel_proposal"}
    assert not {"approve_proposal", "reject_proposal", "undo", "commit"} & names


def test_http_agent_token_binds_configured_principal(monkeypatch):
    monkeypatch.setenv("HANDRAIL_TEST_AGENT_TOKEN", "test-token")
    observed = []

    async def inner(scope, receive, send):
        from handrail.mcp.server import _agent_principal

        observed.append(_agent_principal.get())

    wrapped = AgentAuthASGI(inner, config())

    async def call(headers):
        messages = []

        async def send(message):
            messages.append(message)

        await wrapped({"type": "http", "headers": headers}, None, send)
        return messages

    denied = asyncio.run(call([]))
    assert denied[0]["status"] == 401
    asyncio.run(call([(b"authorization", b"Bearer test-token")]))
    assert observed == ["agent-a"]


def test_slack_action_token_binds_proposal_and_digest():
    proposal_id = uuid4()
    secret = b"separate-approval-signing-secret"
    token = _token(proposal_id, "a" * 64, secret)
    assert _verify_token(token, secret) == (proposal_id, "a" * 64)
    raw = bytearray(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
    raw[3] ^= 1
    tampered = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    with pytest.raises(ValueError, match="invalid approval token"):
        _verify_token(tampered, secret)
    controls = approval_blocks(proposal_id, "a" * 64, summary="Review", signing_key=secret)
    assert [item["action_id"] for item in controls[1]["elements"]] == [
        "handrail_approve",
        "handrail_reject",
    ]


def test_slack_socket_app_logs_without_stdout_banner(monkeypatch):
    from handrail.slack.approval import create_slack_app

    monkeypatch.setenv("SLACK_BOT_TOKEN", "xoxb-test-token")

    async def decide(*args):
        return "awaiting_approval"

    async def request_undo(*args):
        return "undo_requested"

    app = create_slack_app(
        config(), signing_key=b"approval-signing-key", decide=decide, request_undo=request_undo
    )
    assert app.logger.level <= 20


def test_snapshot_encryption_authenticates_proposal_context():
    cipher = LocalKeyProvider(b"x" * 32)
    encrypted = cipher.encrypt(b'{"amount":"2.50"}', aad=b"proposal-a")
    assert cipher.decrypt(encrypted, aad=b"proposal-a") == b'{"amount":"2.50"}'
    with pytest.raises(InvalidTag):
        cipher.decrypt(encrypted, aad=b"proposal-b")


def test_sidecar_typed_snapshot_values_restore_without_precision_loss():
    value = {"amount": {"$type": "numeric", "value": "12345678901234567890.123400"}}
    decoded = _denormalize(value)
    assert decoded["amount"] == Decimal("12345678901234567890.123400")


def test_slack_preview_rejects_payload_beyond_message_size_limit():
    proposal = {
        "id": str(uuid4()), "target_schema": "public", "target_table": "subscriptions",
        "reason": "routine support fix", "diff_digest": "a" * 64,
        "set_values": {"status": "active"},
    }
    rows = [
        {"pk": index, "before": {"status": "x" * 950}, "after": {"status": "y" * 950}}
        for index in range(20)
    ]
    with pytest.raises(ValueError, match="slack_message_exceeds_size_limit"):
        _slack_preview(proposal, rows, b"approval-signing-key")


def test_database_dsn_requires_verifiable_tls_by_default(monkeypatch):
    from handrail.services.backend import _database_dsn

    monkeypatch.setenv("TARGET_DSN", "postgresql://user:pass@localhost/db?sslmode=require")
    with pytest.raises(ValueError, match="sslmode=verify-full or verify-ca"):
        _database_dsn(config(), target=True)


def test_per_agent_auth_rejects_duplicate_tokens(monkeypatch):
    monkeypatch.setenv("HANDRAIL_TEST_AGENT_TOKEN", "same-token")
    with pytest.raises(ValueError, match="unique bearer token"):
        AgentAuthASGI(
            Backend(),
            config(
                agents={
                    "agent-a": {"token_env": "HANDRAIL_TEST_AGENT_TOKEN", "principal": "a"},
                    "agent-b": {"token_env": "HANDRAIL_TEST_AGENT_TOKEN", "principal": "b"},
                }
            ),
        )
