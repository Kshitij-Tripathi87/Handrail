"""Application backend shared by MCP, Slack, and the local worker."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from psycopg import AsyncConnection
from psycopg.conninfo import conninfo_to_dict
from psycopg.errors import UniqueViolation

from handrail.config import HandrailConfig
from handrail.core.canonical import digest, normalize, row_digest
from handrail.core.models import ProposalInput, RowSnapshot
from handrail.crypto.envelope import LocalKeyProvider
from handrail.pg.preview import ProposalBlocked, preview_update
from handrail.pg.roles import audit_target_roles
from handrail.services.read_service import describe_tables as describe_catalog
from handrail.services.read_service import read_rows as query_rows
from handrail.slack.approval import approval_blocks, create_slack_app
from handrail.store.repository import ProposalStore, proposal_request_digest


def _database_dsn(config: HandrailConfig, *, target: bool) -> str:
    env_name = config.database.target_dsn_env if target else config.database.store_dsn_env
    dsn = config.resolve_secret(env_name)
    if config.database.require_tls:
        mode = conninfo_to_dict(dsn).get("sslmode")
        if mode not in {"verify-full", "verify-ca"}:
            raise ValueError(f"{env_name} must set sslmode=verify-full or verify-ca")
    return dsn


def _named_dsn(config: HandrailConfig, env_name: str) -> str:
    dsn = config.resolve_secret(env_name)
    if config.database.require_tls:
        mode = conninfo_to_dict(dsn).get("sslmode")
        if mode not in {"verify-full", "verify-ca"}:
            raise ValueError(f"{env_name} must set sslmode=verify-full or verify-ca")
    return dsn


def _policy_version(config: HandrailConfig, table: str) -> str:
    policy = config.tables[table]
    return digest(
        {
            "table": table,
            "writable": policy.writable,
            "where_columns": policy.where_columns,
            "max_rows": policy.max_rows,
            "allowed_triggers": policy.allowed_triggers,
            "limits": config.limits.model_dump(),
        }
    )


def _row_dict(row: RowSnapshot) -> dict[str, Any]:
    return {
        "pk": row.pk,
        "row_hash": row_digest(row.before).hex(),
        "before": row.before,
        "after": row.after,
    }


def _json_scalar(value: Any) -> Any:
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)


def _slack_preview(
    proposal: dict[str, Any], rows: list[dict[str, Any]], signing_key: bytes
) -> list[dict[str, Any]]:
    header = (
        f"Handrail proposal {proposal['id']}\n"
        f"Table {proposal['target_schema']}.{proposal['target_table']} · {len(rows)} row(s)\n"
        f"Reason: {proposal['reason']}\n"
        f"Preview digest: {proposal['diff_digest']}\n"
        "Requires approval from two distinct authorized people."
    )
    if len(header) > 2900:
        raise ProposalBlocked(("slack_header_exceeds_block_limit",))
    blocks: list[dict[str, Any]] = [
        {"type": "section", "text": {"type": "plain_text", "text": header}}
    ]
    message_chars = len(header)
    for index, row in enumerate(rows, 1):
        changed = {
            key: {"before": row["before"].get(key), "after": row["after"].get(key)}
            for key in proposal["set_values"]
        }
        body = json.dumps(
            normalize(changed), ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        text = f"Row {index} · PK {_json_scalar(row['pk'])}\n{body}"
        if len(text) > 2900:
            raise ProposalBlocked(("slack_diff_exceeds_block_limit",))
        message_chars += len(text)
        if message_chars > 35_000:
            raise ProposalBlocked(("slack_message_exceeds_size_limit",))
        blocks.append({"type": "section", "text": {"type": "plain_text", "text": text}})
    blocks.append(
        {
            "type": "actions",
            "elements": approval_blocks(
                UUID(str(proposal["id"])),
                proposal["diff_digest"],
                summary="Review the complete row diffs above.",
                signing_key=signing_key,
            )[1]["elements"],
        }
    )
    if len(blocks) > 50:
        raise ProposalBlocked(("slack_diff_exceeds_block_limit",))
    return blocks


class HandrailBackend:
    def __init__(self, config: HandrailConfig, cipher: LocalKeyProvider) -> None:
        self.config = config
        self.cipher = cipher
        self.target_dsn = _database_dsn(config, target=True)
        self.store_dsn = _database_dsn(config, target=False)
        self.signing_key = config.resolve_secret(config.slack.signing_key_env).encode()

    async def preflight(self) -> list[str]:
        errors: list[str] = []
        async with await AsyncConnection.connect(self.target_dsn) as target:
            async with target.transaction():
                errors.extend(await audit_target_roles(target, self.config))
                server_cursor = await target.execute(
                    "SELECT current_setting('server_version_num')::integer, to_regprocedure('pg_catalog.pg_xact_status(xid8)') IS NOT NULL"
                )
                server = await server_cursor.fetchone()
                if server is None or server[0] < 160_000 or not server[1]:
                    errors.append("postgresql_pg_xact_status_xid8_required")
        async with await AsyncConnection.connect(self.store_dsn) as store:
            async with store.transaction():
                cur = await store.execute(
                    "SELECT to_regclass('proposals') IS NOT NULL AND to_regclass('events') IS NOT NULL AND to_regclass('kill_switch') IS NOT NULL"
                )
                row = await cur.fetchone()
                if not row or not row[0]:
                    errors.append("sidecar_migrations_missing")
        return errors

    async def describe_tables(self) -> list[dict[str, Any]]:
        async with await AsyncConnection.connect(self.target_dsn) as conn:
            async with conn.transaction():
                return await describe_catalog(conn, self.config)

    async def read_rows(
        self, table: str, where_eq: dict[str, Any], columns: list[str] | None, limit: int
    ) -> list[dict[str, Any]]:
        async with await AsyncConnection.connect(self.target_dsn) as conn:
            async with conn.transaction():
                rows = await query_rows(conn, self.config, table, where_eq, columns, limit)
                return [normalize(row) for row in rows]

    async def propose(self, proposal: ProposalInput, agent_id: str) -> dict[str, Any]:
        policy = self.config.tables.get(proposal.table)
        if policy is None:
            raise ProposalBlocked(("table_not_allowlisted",))
        request_digest = proposal_request_digest(
            table=proposal.table,
            set_values=proposal.set_values,
            where_eq=proposal.where_eq,
            reason=proposal.reason,
            ticket_ref=proposal.ticket_ref,
        )
        async with await AsyncConnection.connect(self.store_dsn) as store_conn:
            async with store_conn.transaction():
                store = ProposalStore(store_conn, self.cipher)
                previous = await store.find_idempotent(
                    agent_id, proposal.idempotency_key, request_digest
                )
                if previous:
                    return previous
        async with await AsyncConnection.connect(self.target_dsn) as target_conn:
            preview, _meta = await preview_update(
                target_conn,
                proposal,
                policy,
                policy_version=_policy_version(self.config, proposal.table),
                writer_role=self.config.database.writer_role,
                max_rows=min(
                    self.config.limits.max_rows, policy.max_rows or self.config.limits.max_rows
                ),
                statement_timeout_ms=self.config.limits.statement_timeout_ms,
                lock_timeout_ms=self.config.limits.lock_timeout_ms,
            )
        proposal_id = uuid4()
        now = datetime.now(UTC)
        stored = {
            "id": proposal_id,
            "agent_id": agent_id,
            "requester": agent_id,
            "idempotency_key": proposal.idempotency_key,
            "target_schema": proposal.table.split(".", 1)[0],
            "target_table": proposal.table.split(".", 1)[1],
            "set_values": {k: _json_scalar(v) for k, v in proposal.set_values.items()},
            "where_eq": {k: _json_scalar(v) for k, v in proposal.where_eq.items()},
            "reason": proposal.reason,
            "ticket_ref": proposal.ticket_ref,
            "schema_fp": preview.schema_fp,
            "policy_version": preview.policy_version,
            "diff_digest": preview.diff_digest,
            "request_digest": request_digest,
            "expires_at": now + timedelta(seconds=self.config.limits.proposal_ttl_seconds),
        }
        rows = [_row_dict(row) for row in preview.rows]
        _slack_preview(stored, rows, self.signing_key)
        async with await AsyncConnection.connect(self.store_dsn) as store_conn:
            try:
                async with store_conn.transaction():
                    store = ProposalStore(store_conn, self.cipher)
                    previous = await store.find_idempotent(
                        agent_id, proposal.idempotency_key, request_digest
                    )
                    if previous:
                        return previous
                    await store.record_proposal(stored, rows)
            except UniqueViolation:
                async with store_conn.transaction():
                    previous = await ProposalStore(store_conn, self.cipher).find_idempotent(
                        agent_id, proposal.idempotency_key, request_digest
                    )
                    if previous:
                        return previous
                raise
        return {
            "proposal_id": str(proposal_id),
            "state": "awaiting_approval",
            "table": proposal.table,
            "row_count": len(rows),
            "diff_digest": preview.diff_digest,
            "message": "Two distinct authorized humans must approve this preview in Slack.",
        }

    async def get_proposal(self, proposal_id: UUID, agent_id: str) -> dict[str, Any]:
        async with await AsyncConnection.connect(self.store_dsn) as conn:
            async with conn.transaction():
                return await ProposalStore(conn, self.cipher).get_agent_proposal(
                    proposal_id, agent_id
                )

    async def cancel_proposal(self, proposal_id: UUID, agent_id: str) -> dict[str, Any]:
        async with await AsyncConnection.connect(self.store_dsn) as conn:
            async with conn.transaction():
                state = await ProposalStore(conn, self.cipher).cancel_agent_proposal(
                    proposal_id, agent_id
                )
                return {"proposal_id": str(proposal_id), "state": state}

    async def decide(
        self, proposal_id: UUID, human_id: str, preview_digest: str, decision: str, action_id: str
    ) -> str:
        async with await AsyncConnection.connect(self.store_dsn) as conn:
            async with conn.transaction():
                return await ProposalStore(conn, self.cipher).record_approval(
                    proposal_id, human_id, preview_digest, decision, action_id
                )

    async def request_undo(
        self, proposal_id: UUID, human_id: str, diff_digest: str, action_id: str
    ) -> str:
        async with await AsyncConnection.connect(self.store_dsn) as conn:
            async with conn.transaction():
                await ProposalStore(conn, self.cipher).request_undo(
                    proposal_id, human_id, diff_digest, action_id
                )
        return "undo_requested"

    async def slack_app(self) -> Any:
        return create_slack_app(
            self.config,
            signing_key=self.signing_key,
            decide=self.decide,
            request_undo=self.request_undo,
        )

    def preview_blocks(
        self, proposal: dict[str, Any], rows: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        return _slack_preview(proposal, rows, self.signing_key)
