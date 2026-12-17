"""Single-process outbox, apply/undo, and transaction reconciliation loops."""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from typing import Any
from uuid import UUID

from cryptography.exceptions import InvalidTag
from psycopg import AsyncConnection, sql
from psycopg import Error as PsycopgError
from pydantic import ValidationError
from slack_sdk.web.async_client import AsyncWebClient

from handrail.config import HandrailConfig
from handrail.core.models import Preview, ProposalInput, RowSnapshot
from handrail.crypto.envelope import LocalKeyProvider
from handrail.pg.catalog import UnsupportedRelation
from handrail.pg.executor import ExecutionBlocked, ExecutionConflict, apply_update, undo_update
from handrail.pg.reconcile import UnknownTransactionOutcome, reconcile_all
from handrail.pg.roles import audit_target_roles
from handrail.services.backend import HandrailBackend, _policy_version
from handrail.slack.approval import undo_button
from handrail.store.repository import ProposalStore

logger = logging.getLogger(__name__)


class HandrailWorker:
    def __init__(self, config: HandrailConfig, backend: HandrailBackend) -> None:
        self.config = config
        self.backend = backend
        self.cipher: LocalKeyProvider = backend.cipher

    async def _load_operation(
        self, proposal_id: UUID, *, allowed_triggers: tuple[str, ...]
    ) -> tuple[ProposalInput, Preview, dict[str, Any], str | None]:
        async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
            async with conn.transaction():
                store = ProposalStore(conn, self.cipher)
                item = await store.load_proposal(proposal_id)
                rows = await store.load_rows(proposal_id)
                actor = (
                    await store.undo_actor(proposal_id)
                    if item["state"] == "undo_requested"
                    else None
                )
        table = f"{item['target_schema']}.{item['target_table']}"
        proposal = ProposalInput(
            table=table,
            set_values=item["set_values"],
            where_eq=item["where_eq"],
            reason=item["reason"],
            ticket_ref=item["ticket_ref"],
            idempotency_key=item["idempotency_key"],
        )
        snapshots = tuple(
            RowSnapshot(pk=row["pk"], before=row["before"], after=row["after"]) for row in rows
        )
        async with await AsyncConnection.connect(self.backend.target_dsn) as target:
            async with target.transaction():
                from handrail.pg.catalog import inspect_table

                await target.execute(
                    sql.SQL("SET LOCAL ROLE {}").format(
                        sql.Identifier(self.config.database.reader_role)
                    )
                )
                meta = await inspect_table(
                    target,
                    item["target_schema"],
                    item["target_table"],
                    allowed_triggers=allowed_triggers,
                )
        preview = Preview(
            table=table,
            pk_column=meta.primary_key,
            rows=snapshots,
            schema_fp=item["schema_fp"],
            policy_version=item["policy_version"],
            diff_digest=item["diff_digest"],
        )
        return proposal, preview, item, actor

    async def _load_item(self, proposal_id: UUID) -> dict[str, Any]:
        async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
            async with conn.transaction():
                return await ProposalStore(conn, self.cipher).load_proposal(proposal_id)

    async def _terminalize(
        self, proposal_id: UUID, item: dict[str, Any], state: str, reason: str
    ) -> None:
        operation = "undo" if item["state"] == "undo_requested" else "apply"
        notification = "undo_conflict_message" if operation == "undo" else "conflict_message"
        async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
            async with conn.transaction():
                store = ProposalStore(conn, self.cipher)
                await store.transition_terminal(
                    proposal_id, state, reason, operation=operation
                )
                await store.enqueue_notification(proposal_id, notification)

    async def execution_once(self) -> bool:
        if not self.config.writes_enabled:
            return False
        async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
            async with conn.transaction():
                store = ProposalStore(conn, self.cipher)
                await store.ensure_terminal_notifications()
                ids = await store.pending_executions()
        if not ids:
            return False
        # A corrupt/unsafe oldest item must not prevent a later valid proposal from
        # progressing. Process at most one executable item per call and terminalize
        # proposal-local failures before considering the next one.
        for proposal_id in ids:
            item = await self._load_item(proposal_id)
            table = f"{item['target_schema']}.{item['target_table']}"
            policy = self.config.tables.get(table)
            if policy is None:
                logger.error("Pending proposal references removed table policy: %s", proposal_id)
                await self._terminalize(proposal_id, item, "failed", "table_policy_removed")
                continue

            try:
                proposal, preview, item, actor = await self._load_operation(
                    proposal_id, allowed_triggers=policy.allowed_triggers
                )
            except PsycopgError:
                raise
            except (
                ValueError,
                LookupError,
                KeyError,
                TypeError,
                InvalidTag,
                json.JSONDecodeError,
                ValidationError,
                UnsupportedRelation,
            ) as exc:
                logger.exception("Pending proposal could not be loaded %s", proposal_id)
                await self._terminalize(proposal_id, item, "failed", str(exc))
                continue

            current_policy_version = _policy_version(self.config, table)
            try:
                async with await AsyncConnection.connect(self.backend.target_dsn) as target:
                    async with target.transaction():
                        role_errors = await audit_target_roles(target, self.config)
                    if role_errors:
                        raise RuntimeError("database_role_audit_failed:" + ",".join(role_errors))
                    async with await AsyncConnection.connect(self.backend.store_dsn) as journal:
                        if item["state"] == "approved":
                            await apply_update(
                                target,
                                journal,
                                proposal_id,
                                proposal,
                                preview,
                                table_policy=policy,
                                writer_role=self.config.database.writer_role,
                                approved_digest=preview.diff_digest,
                                policy_version=current_policy_version,
                                allowed_approver_ids=self.config.slack.approver_user_ids,
                                max_rows=min(
                                    self.config.limits.max_rows,
                                    policy.max_rows or self.config.limits.max_rows,
                                ),
                                statement_timeout_ms=self.config.limits.statement_timeout_ms,
                                lock_timeout_ms=self.config.limits.lock_timeout_ms,
                            )
                            outcome = "applied_message"
                        else:
                            if not actor:
                                raise ExecutionBlocked("verified_human_required")
                            await undo_update(
                                target,
                                journal,
                                proposal_id,
                                proposal,
                                preview,
                                table_policy=policy,
                                writer_role=self.config.database.writer_role,
                                policy_version=current_policy_version,
                                requested_by_human=actor,
                                undo_window_seconds=self.config.limits.undo_window_seconds,
                                statement_timeout_ms=self.config.limits.statement_timeout_ms,
                                lock_timeout_ms=self.config.limits.lock_timeout_ms,
                            )
                            outcome = "undone_message"
                async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
                    async with conn.transaction():
                        await ProposalStore(conn, self.cipher).enqueue_notification(
                            proposal_id, outcome
                        )
            except ExecutionConflict as exc:
                logger.warning("Proposal conflicted %s: %s", proposal_id, exc)
                terminal_state = (
                    "undo_conflicted" if item["state"] == "undo_requested" else "conflicted"
                )
                await self._terminalize(proposal_id, item, terminal_state, str(exc))
            except ExecutionBlocked as exc:
                logger.error("Proposal blocked %s: %s", proposal_id, exc)
                await self._terminalize(proposal_id, item, "failed", str(exc))
            return True
        return True

    async def reconcile_once(self) -> None:
        async with await AsyncConnection.connect(self.backend.target_dsn) as target:
            async with await AsyncConnection.connect(self.backend.store_dsn) as journal:
                try:
                    results = await reconcile_all(target, journal)
                except UnknownTransactionOutcome as exc:
                    logger.critical(
                        "Unknown database commit outcome; proposals remain blocked: %s", exc
                    )
                    return
        for result in results:
            if result.status == "in_progress":
                continue
            if result.status == "committed":
                kind = "applied_message" if result.kind == "apply" else "undone_message"
            elif result.kind == "apply":
                kind = "conflict_message"
            else:
                kind = "conflict_message"
            async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
                async with conn.transaction():
                    await ProposalStore(conn, self.cipher).enqueue_notification(
                        result.proposal_id, kind
                    )

    async def _deliver_outbox(self) -> bool:
        async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
            async with conn.transaction():
                store = ProposalStore(conn, self.cipher)
                item = await store.claim_outbox()
        if not item:
            return False
        try:
            async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
                async with conn.transaction():
                    store = ProposalStore(conn, self.cipher)
                    proposal = await store.load_proposal(item["proposal_id"])
                    rows = await store.load_rows(item["proposal_id"])
                    cur = await conn.execute(
                        "SELECT slack_channel_id,slack_message_ts FROM proposals WHERE id=%s",
                        (item["proposal_id"],),
                    )
                    message = await cur.fetchone()
            token = self.config.resolve_secret(self.config.slack.signing_key_env).encode()
            client = AsyncWebClient(
                token=self.config.resolve_secret(self.config.slack.bot_token_env)
            )
            kind = item["kind"]
            if kind == "approval_message":
                blocks = self.backend.preview_blocks(proposal, rows)
                response = await client.chat_postMessage(
                    channel=self.config.slack.channel_id,
                    text=f"Handrail proposal {proposal['id']} awaits human approval",
                    blocks=blocks,
                    client_msg_id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"handrail:{item['id']}")),
                )
                channel, ts = self.config.slack.channel_id, str(response["ts"])
            elif kind in {
                "applied_message", "undone_message", "conflict_message",
                "undo_conflict_message", "rejected_message", "expired_message", "cancelled_message"
            }:
                if not message or not message[0] or not message[1]:
                    raise RuntimeError("approval_message_reference_missing")
                if kind == "applied_message":
                    state_text = "*Applied* · The update committed after locked revalidation."
                    action_blocks = [
                        {
                            "type": "actions",
                            "elements": [
                                undo_button(
                                    UUID(str(proposal["id"])),
                                    proposal["diff_digest"],
                                    signing_key=token,
                                )
                            ],
                        }
                    ]
                elif kind == "undone_message":
                    state_text = (
                        "*Undone* · Handrail restored the changed columns after conflict checks."
                    )
                    action_blocks = []
                elif kind == "undo_conflict_message":
                    state_text = (
                        "*Undo conflicted* · No rows were restored because production data has changed. "
                        "Review the current values before deciding how to proceed."
                    )
                    action_blocks = []
                elif kind == "rejected_message":
                    state_text = "*Rejected* · An authorized reviewer declined this proposal."
                    action_blocks = []
                elif kind == "expired_message":
                    state_text = "*Expired* · This preview is no longer eligible for approval. Submit a fresh proposal to review current data."
                    action_blocks = []
                elif kind == "cancelled_message":
                    state_text = "*Cancelled* · The proposing agent cancelled this proposal before execution began."
                    action_blocks = []
                else:
                    state_text = "*Conflict* · Handrail did not apply the requested update. Submit a fresh proposal after reviewing the current rows."
                    action_blocks = []
                response = await client.chat_update(
                    channel=message[0],
                    ts=message[1],
                    text=f"Handrail proposal {proposal['id']} {kind.removesuffix('_message')}",
                    blocks=[
                        {"type": "section", "text": {"type": "mrkdwn", "text": state_text}},
                        *action_blocks,
                    ],
                )
                channel, ts = str(message[0]), str(message[1])
            else:
                raise ValueError(f"unsupported_outbox_kind:{kind}")
            async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
                async with conn.transaction():
                    await ProposalStore(conn, self.cipher).mark_outbox_delivered(
                        item["id"], channel, ts
                    )
        except Exception as exc:
            async with await AsyncConnection.connect(self.backend.store_dsn) as conn:
                async with conn.transaction():
                    await ProposalStore(conn, self.cipher).fail_outbox(
                        item["id"], item["attempts"], f"{type(exc).__name__}: {exc}"
                    )
            logger.exception("Slack outbox delivery failed for item %s", item["id"])
        return True

    async def run(self) -> None:
        while True:
            await self.reconcile_once()
            try:
                await self.execution_once()
                await self._deliver_outbox()
            except Exception:
                logger.exception("Handrail background worker iteration failed")
            await asyncio.sleep(1)
