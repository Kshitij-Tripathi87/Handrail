"""Slack Socket Mode controls for human decisions. No approval MCP tool exists."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from handrail.config import HandrailConfig

DecisionHandler = Callable[[UUID, str, str, str, str], Awaitable[str]]
UndoHandler = Callable[[UUID, str, str, str], Awaitable[str]]


def _token(proposal_id: UUID, digest: str, secret: bytes) -> str:
    payload = json.dumps(
        {"proposal_id": str(proposal_id), "digest": digest},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    signature = hmac.new(secret, payload, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(payload + b"." + signature).decode().rstrip("=")


def _verify_token(value: str, secret: bytes) -> tuple[UUID, str]:
    try:
        data = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
        if len(data) <= 33 or data[-33] != ord("."):
            raise ValueError("invalid approval token")
        payload, signature = data[:-33], data[-32:]
        expected = hmac.new(secret, payload, hashlib.sha256).digest()
        if not hmac.compare_digest(signature, expected):
            raise ValueError("invalid approval token")
        decoded = json.loads(payload)
        return UUID(decoded["proposal_id"]), str(decoded["digest"])
    except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise ValueError("invalid approval token") from exc


def approval_blocks(
    proposal_id: UUID, diff_digest: str, *, summary: str, signing_key: bytes
) -> list[dict[str, Any]]:
    """Create digest-bound approve/reject controls for the private channel."""
    token = _token(proposal_id, diff_digest, signing_key)
    return [
        {"type": "section", "text": {"type": "plain_text", "text": summary[:2800]}},
        {
            "type": "actions",
            "elements": [
                {
                    "type": "button",
                    "action_id": "handrail_approve",
                    "text": {"type": "plain_text", "text": "Approve"},
                    "style": "primary",
                    "value": token,
                },
                {
                    "type": "button",
                    "action_id": "handrail_reject",
                    "text": {"type": "plain_text", "text": "Reject"},
                    "style": "danger",
                    "value": token,
                },
            ],
        },
    ]


def undo_button(proposal_id: UUID, diff_digest: str, *, signing_key: bytes) -> dict[str, Any]:
    return {
        "type": "button",
        "action_id": "handrail_undo",
        "text": {"type": "plain_text", "text": "Undo"},
        "style": "danger",
        "value": _token(proposal_id, diff_digest, signing_key),
    }


def create_slack_app(
    config: HandrailConfig,
    *,
    signing_key: bytes,
    decide: DecisionHandler,
    request_undo: UndoHandler,
) -> Any:
    """Build the Slack Bolt app. The Socket Mode token stays in this process."""
    from slack_bolt.async_app import AsyncApp

    app = AsyncApp(token=config.resolve_secret(config.slack.bot_token_env))
    # SocketModeHandler prints its banner to stdout above INFO, which corrupts MCP stdio.
    app.logger.setLevel(logging.INFO)
    # SocketModeHandler prints its banner to stdout above INFO, which corrupts MCP stdio.
    app.logger.setLevel(logging.INFO)

    async def authorized(body: dict[str, Any]) -> tuple[str, str] | None:
        team = body.get("team", {}).get("id")
        user = body.get("user", {}).get("id")
        if team != config.slack.workspace_id or user not in config.slack.approver_user_ids:
            return None
        channel = body.get("channel", {}).get("id") or body.get("container", {}).get("channel_id", "")
        return str(user), str(channel)

    @app.action("handrail_approve")
    async def approve(
        ack: Callable[..., Awaitable[None]], body: dict[str, Any], action: dict[str, Any]
    ) -> None:
        identity = await authorized(body)
        if identity is None or identity[1] != config.slack.channel_id:
            await ack()
            return
        await ack()
        proposal_id, digest = _verify_token(str(action.get("value", "")), signing_key)
        action_id = ":".join((str(proposal_id), identity[0], str(action.get("action_ts", ""))))
        await decide(proposal_id, identity[0], digest, "approved", action_id)

    @app.action("handrail_reject")
    async def reject(
        ack: Callable[..., Awaitable[None]], body: dict[str, Any], action: dict[str, Any]
    ) -> None:
        identity = await authorized(body)
        if identity is None or identity[1] != config.slack.channel_id:
            await ack()
            return
        await ack()
        proposal_id, digest = _verify_token(str(action.get("value", "")), signing_key)
        action_id = ":".join((str(proposal_id), identity[0], str(action.get("action_ts", ""))))
        await decide(proposal_id, identity[0], digest, "rejected", action_id)

    @app.action("handrail_undo")
    async def undo(
        ack: Callable[..., Awaitable[None]], body: dict[str, Any], action: dict[str, Any]
    ) -> None:
        identity = await authorized(body)
        if identity is None or identity[1] != config.slack.channel_id:
            await ack()
            return
        await ack()
        proposal_id, digest = _verify_token(str(action.get("value", "")), signing_key)
        action_id = ":".join((str(proposal_id), identity[0], str(action.get("action_ts", ""))))
        await request_undo(proposal_id, identity[0], digest, action_id)

    return app


async def start_socket_mode(app: Any, config: HandrailConfig) -> None:
    """Run the outbound Socket Mode websocket until cancelled."""
    from slack_bolt.adapter.socket_mode.async_handler import AsyncSocketModeHandler

    handler = AsyncSocketModeHandler(app, config.resolve_secret(config.slack.app_token_env))
    await handler.start_async()  # type: ignore[no-untyped-call]
