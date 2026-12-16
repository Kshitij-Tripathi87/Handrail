"""Resolve durable sidecar intents after an execution worker crash."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

from handrail.core.canonical import canonical_json


class UnknownTransactionOutcome(RuntimeError):
    """PostgreSQL no longer has enough transaction status to safely infer an outcome."""


@dataclass(frozen=True)
class ReconcileResult:
    proposal_id: UUID
    kind: str
    xid8: str
    status: str


async def reconcile_intent(
    target: AsyncConnection[Any],
    journal: AsyncConnection[Any],
    proposal_id: UUID,
    kind: str,
) -> ReconcileResult:
    """Resolve one intent using target PostgreSQL's authoritative transaction status.

    `pg_xact_status` may return NULL when the transaction status has aged out. That
    outcome is deliberately surfaced for operator investigation and never retried.
    """
    cur = await journal.execute(
        "SELECT xid8, status FROM executions WHERE proposal_id=%s AND kind=%s",
        (proposal_id, kind),
    )
    execution = await cur.fetchone()
    if not execution:
        raise LookupError("execution intent does not exist")
    xid8, stored_status = str(execution[0]), str(execution[1])
    if stored_status != "intent":
        await journal.rollback()
        return ReconcileResult(proposal_id, kind, xid8, stored_status)

    status_cur = await target.execute("SELECT pg_xact_status(%s::xid8)", (xid8,))
    status_row = await status_cur.fetchone()
    status = status_row[0] if status_row else None
    await journal.rollback()
    if status is None:
        raise UnknownTransactionOutcome(
            f"transaction {xid8} status is unavailable; do not replay proposal {proposal_id}"
        )
    if status == "in progress":
        return ReconcileResult(proposal_id, kind, xid8, "in_progress")
    if status not in {"committed", "aborted"}:
        raise UnknownTransactionOutcome(f"unexpected PostgreSQL transaction status {status!r}")

    execution_status = status
    next_state = (
        "applied"
        if kind == "apply" and status == "committed"
        else "undone"
        if kind == "undo" and status == "committed"
        else "conflicted"
        if kind == "apply"
        else "undo_conflicted"
    )
    try:
        changed = await journal.execute(
            "UPDATE executions SET status=%s WHERE proposal_id=%s AND kind=%s AND status='intent'",
            (execution_status, proposal_id, kind),
        )
        if changed.rowcount:
            expected_state = "executing" if kind == "apply" else "undo_requested"
            await journal.execute(
                "UPDATE proposals SET state=%s WHERE id=%s AND state=%s",
                (next_state, proposal_id, expected_state),
            )
            await journal.execute("SELECT pg_advisory_xact_lock(731928411)")
            previous_cur = await journal.execute(
                "SELECT hash FROM events ORDER BY seq DESC LIMIT 1"
            )
            previous_row = await previous_cur.fetchone()
            previous = bytes(previous_row[0]) if previous_row else None
            payload = {"xid8": xid8, "status": execution_status}
            event_kind = f"{kind}.reconciled"
            body = canonical_json(
                {"proposal_id": str(proposal_id), "kind": event_kind, "payload": payload}
            )
            event_hash = hashlib.sha256((previous or b"") + body).digest()
            await journal.execute(
                """INSERT INTO events(proposal_id,kind,payload,prev_hash,hash)
                   VALUES (%s,%s,%s,%s,%s)""",
                (proposal_id, event_kind, Jsonb(payload), previous, event_hash),
            )
        await journal.commit()
    except Exception:
        await journal.rollback()
        raise
    return ReconcileResult(proposal_id, kind, xid8, execution_status)


async def reconcile_all(
    target: AsyncConnection[Any], journal: AsyncConnection[Any]
) -> tuple[ReconcileResult, ...]:
    """Resolve all pending apply/undo records. Unknown outcomes stop the worker closed."""
    cur = await journal.execute("SELECT proposal_id, kind FROM executions WHERE status='intent'")
    pending = await cur.fetchall()
    await journal.rollback()
    result: list[ReconcileResult] = []
    for proposal_id, kind in pending:
        result.append(await reconcile_intent(target, journal, proposal_id, kind))
    return tuple(result)
