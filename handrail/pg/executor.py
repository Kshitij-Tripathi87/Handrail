"""Conflict-safe apply and column-scoped undo over a separate sidecar journal.

The sidecar and customer database do not share a transaction. Before target COMMIT,
this module durably records the target full transaction ID. Reconciliation consults
PostgreSQL's transaction status after a crash. An unknown/too-old status is never
guessed, and an intent is never blindly re-executed.
"""

from __future__ import annotations

import hashlib
from typing import Any
from uuid import UUID

from psycopg import AsyncConnection, sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from handrail.core.canonical import canonical_json, preview_digest, row_digest
from handrail.core.models import Preview, ProposalInput, RowSnapshot
from handrail.core.policy import TableFacts, TablePolicy, evaluate_proposal
from handrail.pg.catalog import TableMeta, inspect_table
from handrail.pg.preview import _column_cast, _set_writer_role, _table_ident, _type_value


class ExecutionConflict(RuntimeError):
    def __init__(self, reasons: tuple[str, ...]) -> None:
        self.reasons = reasons
        super().__init__(", ".join(reasons))


class ExecutionBlocked(RuntimeError):
    pass


_WRITE_GATE_LOCK = 8_201_930_041


async def acquire_target_write_gate(target: AsyncConnection[Any]) -> None:
    """Hold a target-database session lock for the entire write lifecycle.

    This lock is independent of the sidecar lock. If the sidecar session disappears,
    the target lock still prevents the operator kill switch from claiming that writes
    have drained while a target transaction can still commit.
    """
    await target.execute("SELECT pg_advisory_lock_shared(%s)", (_WRITE_GATE_LOCK,))


async def release_target_write_gate(target: AsyncConnection[Any]) -> None:
    """Release the target write gate after the target transaction has resolved."""
    cursor = await target.execute(
        "SELECT pg_advisory_unlock_shared(%s)", (_WRITE_GATE_LOCK,)
    )
    row = await cursor.fetchone()
    await target.commit()
    if not row or not row[0]:
        raise RuntimeError("target_write_gate_lock_not_held")


async def set_write_enabled(
    target: AsyncConnection[Any],
    journal: AsyncConnection[Any],
    enabled: bool,
    changed_by: str,
) -> None:
    """Drain writers in both databases before changing the sidecar kill switch.

    Lock order is always target database first, then sidecar. Writers use shared locks
    in this same order; the operator takes exclusive locks in this same order.
    """
    target_locked = False
    journal_locked = False
    try:
        await target.execute("SELECT pg_advisory_lock(%s)", (_WRITE_GATE_LOCK,))
        target_locked = True
        await target.commit()
        await journal.execute("SELECT pg_advisory_lock(%s)", (_WRITE_GATE_LOCK,))
        journal_locked = True
        await journal.commit()
        await journal.execute(
            """UPDATE kill_switch SET enabled=%s, changed_by=%s, changed_at=now()
                 WHERE singleton=true""",
            (enabled, changed_by),
        )
        await journal.commit()
    except Exception:
        await journal.rollback()
        raise
    finally:
        if journal_locked:
            try:
                await journal.execute("SELECT pg_advisory_unlock(%s)", (_WRITE_GATE_LOCK,))
                await journal.commit()
            except Exception:
                await journal.rollback()
        if target_locked:
            try:
                await target.execute("SELECT pg_advisory_unlock(%s)", (_WRITE_GATE_LOCK,))
                await target.commit()
            except Exception:
                await target.rollback()


async def _release_write_gate(journal: AsyncConnection[Any]) -> None:
    await journal.execute("SELECT pg_advisory_unlock_shared(%s)", (_WRITE_GATE_LOCK,))
    await journal.commit()


async def _append_event(
    journal: AsyncConnection[Any], proposal_id: UUID, kind: str, payload: dict[str, Any]
) -> None:
    await journal.execute("SELECT pg_advisory_xact_lock(731928411)")
    previous_cursor = await journal.execute("SELECT hash FROM events ORDER BY seq DESC LIMIT 1")
    previous_row = await previous_cursor.fetchone()
    previous = bytes(previous_row[0]) if previous_row else None
    body = canonical_json({"proposal_id": str(proposal_id), "kind": kind, "payload": payload})
    event_hash = hashlib.sha256((previous or b"") + body).digest()
    await journal.execute(
        """INSERT INTO events(proposal_id,kind,payload,prev_hash,hash)
           VALUES (%s,%s,%s,%s,%s)""",
        (proposal_id, kind, Jsonb(payload), previous, event_hash),
    )


async def _predicate(
    conn: AsyncConnection[Any], proposal: ProposalInput, table: TableMeta
) -> tuple[sql.Composable, list[Any]]:
    expressions: list[sql.Composable] = []
    args: list[Any] = []
    schema, relation = proposal.table.split(".", 1)
    for name in sorted(proposal.where_eq):
        cast = await _column_cast(conn, schema, relation, name)
        expressions.append(
            sql.SQL("{} IS NOT DISTINCT FROM %s::{}").format(sql.Identifier(name), cast)
        )
        args.append(_type_value(proposal.where_eq[name], table.columns[name].type_name))
    return sql.SQL(" AND ").join(expressions), args


async def _lock_frozen_rows(
    conn: AsyncConnection[Any], proposal: ProposalInput, meta: TableMeta, pks: list[Any]
) -> list[dict[str, Any]]:
    """Lock only the primary keys captured in the human-approved preview."""
    schema, table = proposal.table.split(".", 1)
    pk_cast = await _column_cast(conn, schema, table, meta.primary_key)
    terms = [sql.SQL("{} = %s::{}").format(sql.Identifier(meta.primary_key), pk_cast) for _ in pks]
    query = sql.SQL("SELECT * FROM {} WHERE ({}) ORDER BY {} FOR UPDATE").format(
        _table_ident(schema, table), sql.SQL(" OR ").join(terms), sql.Identifier(meta.primary_key)
    )
    cur = conn.cursor(row_factory=dict_row)
    await cur.execute(query, pks)
    return await cur.fetchall()


async def _matching_pks(
    conn: AsyncConnection[Any], proposal: ProposalInput, meta: TableMeta
) -> set[Any]:
    """Re-evaluate the predicate after PK locks to detect phantoms/set drift."""
    schema, table = proposal.table.split(".", 1)
    where, args = await _predicate(conn, proposal, meta)
    query = sql.SQL("SELECT {} FROM {} WHERE {} ORDER BY {}").format(
        sql.Identifier(meta.primary_key),
        _table_ident(schema, table),
        where,
        sql.Identifier(meta.primary_key),
    )
    cur = await conn.execute(query, args)
    return {row[0] for row in await cur.fetchall()}


async def _update_values_by_pk(
    conn: AsyncConnection[Any],
    proposal: ProposalInput,
    meta: TableMeta,
    values_by_column: dict[str, Any],
    pks: list[Any],
) -> list[dict[str, Any]]:
    schema, table = proposal.table.split(".", 1)
    assignments: list[sql.Composable] = []
    args: list[Any] = []
    for name in sorted(values_by_column):
        cast = await _column_cast(conn, schema, table, name)
        value = _type_value(values_by_column[name], meta.columns[name].type_name)
        assignments.append(sql.SQL("{} = %s::{}").format(sql.Identifier(name), cast))
        args.append(value)

    pk_cast = await _column_cast(conn, schema, table, meta.primary_key)
    pk_terms = [
        sql.SQL("{} = %s::{}").format(sql.Identifier(meta.primary_key), pk_cast) for _ in pks
    ]
    pk_where = sql.SQL(" OR ").join(pk_terms)
    query = sql.SQL("UPDATE {} SET {} WHERE ({}) RETURNING *").format(
        _table_ident(schema, table), sql.SQL(", ").join(assignments), pk_where
    )
    cur = conn.cursor(row_factory=dict_row)
    await cur.execute(query, [*args, *pks])
    return await cur.fetchall()


async def _write_intent(
    journal: AsyncConnection[Any],
    proposal_id: UUID,
    kind: str,
    xid: str,
    *,
    expected_state: str,
    next_state: str,
    expected_digest: str,
    expected_schema_fp: str,
    expected_policy_version: str,
    expected_table: str,
    human_actor: str | None = None,
    allowed_approver_ids: tuple[str, ...] = (),
) -> None:
    """Durably claim the operation and capture xact ID before touching target rows."""
    gate_acquired = False
    try:
        await journal.execute("SELECT pg_advisory_lock_shared(%s)", (_WRITE_GATE_LOCK,))
        gate_acquired = True
        await journal.commit()
        switch_cursor = await journal.execute("SELECT singleton FROM kill_switch WHERE enabled")
        switch = await switch_cursor.fetchone()
        if not switch:
            raise ExecutionBlocked("writes_disabled")
        expiry_cursor = await journal.execute(
            "SELECT expires_at > now() FROM proposals WHERE id=%s FOR UPDATE", (proposal_id,)
        )
        expiry = await expiry_cursor.fetchone()
        if not expiry or (kind == "apply" and not expiry[0]):
            raise ExecutionBlocked("proposal_expired_or_missing")
        if kind == "apply":
            approvals = await journal.execute(
                """SELECT count(DISTINCT a.approver_id)
                     FROM approvals a JOIN proposals p ON p.id=a.proposal_id
                    WHERE a.proposal_id=%s AND a.decision='approved'
                      AND a.diff_digest=%s AND p.diff_digest=%s
                      AND a.approver_id = ANY(%s)""",
                (
                    proposal_id,
                    expected_digest,
                    expected_digest,
                    list(allowed_approver_ids),
                ),
            )
            count = await approvals.fetchone()
            if not count or count[0] < 2:
                raise ExecutionBlocked("two_distinct_human_approvals_required")
        elif kind == "undo":
            eligible = await journal.execute(
                """SELECT 1 FROM proposals p JOIN executions e ON e.proposal_id=p.id
                    WHERE p.id=%s AND p.state='undo_requested' AND e.kind='apply'
                      AND e.status='committed' AND p.diff_digest=%s
                      AND p.schema_fp=%s AND p.policy_version=%s
                      AND p.target_schema=%s AND p.target_table=%s LIMIT 1""",
                (
                    proposal_id,
                    expected_digest,
                    expected_schema_fp,
                    expected_policy_version,
                    *expected_table.split(".", 1),
                ),
            )
            if not await eligible.fetchone():
                raise ExecutionBlocked("undo_requires_applied_proposal")
        updated = await journal.execute(
            """UPDATE proposals SET state=%s
                 WHERE id=%s AND state=%s AND diff_digest=%s AND schema_fp=%s
                   AND policy_version=%s AND target_schema=%s AND target_table=%s
                 RETURNING id""",
            (
                next_state,
                proposal_id,
                expected_state,
                expected_digest,
                expected_schema_fp,
                expected_policy_version,
                *expected_table.split(".", 1),
            ),
        )
        if not await updated.fetchone():
            raise ExecutionBlocked(f"proposal_not_in_{expected_state}")
        await journal.execute(
            "INSERT INTO executions(proposal_id,kind,xid8,status) VALUES (%s,%s,%s,'intent')",
            (proposal_id, kind, xid),
        )
        event_kind = "undo.intent" if human_actor is not None else "apply.intent"
        payload = {"xid8": xid}
        if human_actor is not None:
            payload["actor"] = human_actor
        await _append_event(journal, proposal_id, event_kind, payload)
        await journal.commit()
    except Exception:
        await journal.rollback()
        if gate_acquired:
            try:
                await _release_write_gate(journal)
            except Exception:
                pass
        raise


async def _finish_intent(
    journal: AsyncConnection[Any],
    proposal_id: UUID,
    kind: str,
    xid: str,
    outcome: str,
    state: str,
) -> None:
    try:
        changed = await journal.execute(
            """UPDATE executions SET status=%s
                 WHERE proposal_id=%s AND kind=%s AND xid8=%s AND status='intent'""",
            (outcome, proposal_id, kind, xid),
        )
        if changed.rowcount:
            expected_state = "executing" if kind == "apply" else "undo_requested"
            await journal.execute(
                "UPDATE proposals SET state=%s WHERE id=%s AND state=%s",
                (state, proposal_id, expected_state),
            )
            await _append_event(journal, proposal_id, f"{kind}.{outcome}", {"xid8": xid})
        await journal.commit()
    except Exception:
        await journal.rollback()
        raise


async def apply_update(
    target: AsyncConnection[Any],
    journal: AsyncConnection[Any],
    proposal_id: UUID,
    proposal: ProposalInput,
    preview: Preview,
    *,
    table_policy: TablePolicy,
    approved_digest: str,
    policy_version: str,
    allowed_approver_ids: tuple[str, ...],
    max_rows: int,
    statement_timeout_ms: int = 10_000,
    lock_timeout_ms: int = 2_000,
    writer_role: str = "handrail_writer",
) -> tuple[dict[str, Any], ...]:
    """Apply after two distinct human approvals and locked full-set revalidation.

    The caller must only expose this function to the human-authorized worker path.
    It is intentionally absent from MCP tools.
    """
    if approved_digest != preview.diff_digest:
        raise ExecutionBlocked("approval_digest_mismatch")
    if preview.table != proposal.table or preview.policy_version != policy_version:
        raise ExecutionBlocked("preview_binding_mismatch")
    if not preview.rows or len(preview.rows) > max_rows:
        raise ExecutionBlocked("invalid_preview_row_count")

    tx = target.transaction()
    tx_started = False
    intent_written = False
    target_gate_acquired = False
    commit_started = False
    xid: str | None = None
    try:
        await tx.__aenter__()
        tx_started = True
        await _set_writer_role(target, writer_role)
        await target.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
        await target.execute(
            "SELECT set_config('lock_timeout', %s, true)", (f"{lock_timeout_ms}ms",)
        )
        await target.execute(
            "SELECT set_config('statement_timeout', %s, true)", (f"{statement_timeout_ms}ms",)
        )
        schema, table = proposal.table.split(".", 1)
        meta = await inspect_table(
            target, schema, table, allowed_triggers=table_policy.allowed_triggers
        )
        if meta.schema_fingerprint != preview.schema_fp or meta.primary_key != preview.pk_column:
            raise ExecutionConflict(("schema_changed",))
        facts = TableFacts(
            primary_key_columns=(meta.primary_key,),
            column_types={name: col.type_name for name, col in meta.columns.items()},
            indexed_predicate_columns=meta.indexed_predicate_columns,
            triggers=meta.triggers,
            generated_columns=tuple(name for name, col in meta.columns.items() if col.generated),
        )
        decision = evaluate_proposal(
            proposal,
            table_policy,
            facts=facts,
            row_count=len(preview.rows),
            global_max_rows=max_rows,
        )
        if not decision.allowed:
            raise ExecutionBlocked(", ".join(decision.reasons))
        expected = {row.pk: row for row in preview.rows}
        frozen_pks = list(expected)
        current = await _lock_frozen_rows(target, proposal, meta, frozen_pks)
        found = {row[meta.primary_key]: row for row in current}
        if set(found) != set(expected):
            raise ExecutionConflict(("predicate_row_set_changed",))
        for pk, row in found.items():
            if row_digest(dict(row)) != row_digest(expected[pk].before):
                raise ExecutionConflict((f"row_changed:{pk}",))
        if await _matching_pks(target, proposal, meta) != set(expected):
            raise ExecutionConflict(("predicate_row_set_changed",))

        xid_cursor = await target.execute("SELECT pg_current_xact_id()::text")
        xid_row = await xid_cursor.fetchone()
        if not xid_row:
            raise RuntimeError("PostgreSQL did not return current transaction ID")
        xid = str(xid_row[0])
        await acquire_target_write_gate(target)
        target_gate_acquired = True
        await _write_intent(
            journal,
            proposal_id,
            "apply",
            xid,
            expected_state="approved",
            next_state="executing",
            expected_digest=preview.diff_digest,
            expected_schema_fp=preview.schema_fp,
            expected_policy_version=preview.policy_version,
            expected_table=proposal.table,
            allowed_approver_ids=allowed_approver_ids,
        )
        intent_written = True

        updated = await _update_values_by_pk(
            target, proposal, meta, proposal.set_values, list(found)
        )
        if len(updated) != len(expected):
            raise ExecutionConflict(("updated_row_count_changed",))
        actual_rows = tuple(
            RowSnapshot(
                pk=row[meta.primary_key],
                before=expected[row[meta.primary_key]].before,
                after=dict(row),
            )
            for row in sorted(updated, key=lambda item: str(item[meta.primary_key]))
        )
        actual_digest = preview_digest(proposal.table, meta.primary_key, actual_rows)
        if actual_digest != approved_digest:
            raise ExecutionConflict(("database_after_image_differs_from_approval",))

        commit_started = True
        await tx.__aexit__(None, None, None)
        tx_started = False
    except BaseException as exc:
        if tx_started:
            try:
                await tx.__aexit__(type(exc), exc, exc.__traceback__)
            except BaseException:
                # A failed COMMIT leaves outcome unknown. Keep intent for pg_xact_status.
                commit_started = True
            tx_started = False
        if intent_written and xid and not commit_started:
            try:
                await _finish_intent(journal, proposal_id, "apply", xid, "aborted", "conflicted")
            except Exception:
                pass
        if intent_written:
            try:
                await _release_write_gate(journal)
            except Exception:
                pass
        # If COMMIT/rollback itself failed, leave the target session lock held. The
        # owning connection is closed by the caller, which releases it only after the
        # database session is gone and prevents a false "writes drained" signal.
        if target_gate_acquired and not commit_started:
            try:
                await release_target_write_gate(target)
            except Exception:
                pass
        raise

    assert xid is not None
    try:
        await _finish_intent(journal, proposal_id, "apply", xid, "committed", "applied")
    except Exception:
        # Target COMMIT is known successful. The reconciler completes journal state.
        pass
    try:
        await _release_write_gate(journal)
    except Exception:
        pass
    try:
        await release_target_write_gate(target)
    except Exception:
        pass
    return tuple(dict(row.after) for row in actual_rows)


async def undo_update(
    target: AsyncConnection[Any],
    journal: AsyncConnection[Any],
    proposal_id: UUID,
    proposal: ProposalInput,
    preview: Preview,
    *,
    table_policy: TablePolicy,
    policy_version: str,
    requested_by_human: str,
    undo_window_seconds: int = 86_400,
    statement_timeout_ms: int = 10_000,
    lock_timeout_ms: int = 2_000,
    writer_role: str = "handrail_writer",
) -> tuple[dict[str, Any], ...]:
    """Human-triggered, all-or-nothing restoration of touched columns only."""
    if not requested_by_human.strip():
        raise ExecutionBlocked("verified_human_required")
    if preview.table != proposal.table or preview.policy_version != policy_version:
        raise ExecutionBlocked("preview_binding_mismatch")
    tx = target.transaction()
    tx_started = False
    intent_written = False
    target_gate_acquired = False
    commit_started = False
    xid: str | None = None
    try:
        await tx.__aenter__()
        tx_started = True
        await _set_writer_role(target, writer_role)
        await target.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
        await target.execute(
            "SELECT set_config('lock_timeout', %s, true)", (f"{lock_timeout_ms}ms",)
        )
        await target.execute(
            "SELECT set_config('statement_timeout', %s, true)", (f"{statement_timeout_ms}ms",)
        )
        schema, table = proposal.table.split(".", 1)
        meta = await inspect_table(
            target, schema, table, allowed_triggers=table_policy.allowed_triggers
        )
        if meta.schema_fingerprint != preview.schema_fp:
            raise ExecutionConflict(("schema_changed",))
        expected = {row.pk: row for row in preview.rows}
        pks = list(expected)
        pk_cast = await _column_cast(target, schema, table, meta.primary_key)
        pk_terms = [
            sql.SQL("{} = %s::{}").format(sql.Identifier(meta.primary_key), pk_cast) for _ in pks
        ]
        query = sql.SQL("SELECT * FROM {} WHERE ({}) ORDER BY {} FOR UPDATE").format(
            _table_ident(schema, table),
            sql.SQL(" OR ").join(pk_terms),
            sql.Identifier(meta.primary_key),
        )
        cur = target.cursor(row_factory=dict_row)
        await cur.execute(query, pks)
        current_rows = await cur.fetchall()
        current = {row[meta.primary_key]: dict(row) for row in current_rows}
        if set(current) != set(expected):
            raise ExecutionConflict(("undo_target_row_missing",))
        touched = {
            column
            for snapshot in preview.rows
            for column, previous in snapshot.before.items()
            if snapshot.after.get(column) != previous
        }
        conflicts = [
            (pk, column)
            for pk, row in current.items()
            for column in touched
            if row[column] != expected[pk].after[column]
        ]
        if conflicts:
            detail = tuple(f"undo_conflict:{pk}:{column}" for pk, column in conflicts)
            raise ExecutionConflict(detail)

        age_cur = await journal.execute(
            """SELECT created_at > now() - (%s * interval '1 second')
                 FROM executions WHERE proposal_id=%s AND kind='apply' AND status='committed'""",
            (undo_window_seconds, proposal_id),
        )
        age = await age_cur.fetchone()
        if not age or not age[0]:
            raise ExecutionBlocked("undo_window_expired_or_apply_missing")

        xid_cursor = await target.execute("SELECT pg_current_xact_id()::text")
        xid_row = await xid_cursor.fetchone()
        if not xid_row:
            raise RuntimeError("PostgreSQL did not return current transaction ID")
        xid = str(xid_row[0])
        # Undo is started by an authenticated Slack/CLI human action, never an agent tool.
        await acquire_target_write_gate(target)
        target_gate_acquired = True
        await _write_intent(
            journal,
            proposal_id,
            "undo",
            xid,
            expected_state="undo_requested",
            next_state="undo_requested",
            expected_digest=preview.diff_digest,
            expected_schema_fp=preview.schema_fp,
            expected_policy_version=policy_version,
            expected_table=proposal.table,
            human_actor=requested_by_human,
        )
        intent_written = True

        restored_rows: list[dict[str, Any]] = []
        for pk in sorted(pks, key=str):
            before_values = {column: expected[pk].before[column] for column in touched}
            restored = await _update_values_by_pk(target, proposal, meta, before_values, [pk])
            if len(restored) != 1:
                raise ExecutionConflict((f"undo_row_disappeared:{pk}",))
            restored_image = dict(restored[0])
            expected_restored = dict(current[pk])
            expected_restored.update({column: expected[pk].before[column] for column in touched})
            if row_digest(restored_image) != row_digest(expected_restored):
                raise ExecutionConflict((f"undo_after_image_differs:{pk}",))
            restored_rows.append(restored_image)

        commit_started = True
        await tx.__aexit__(None, None, None)
        tx_started = False
    except BaseException as exc:
        if tx_started:
            try:
                await tx.__aexit__(type(exc), exc, exc.__traceback__)
            except BaseException:
                commit_started = True
            tx_started = False
        if intent_written and xid and not commit_started:
            try:
                await _finish_intent(
                    journal, proposal_id, "undo", xid, "aborted", "undo_conflicted"
                )
            except Exception:
                pass
        if intent_written:
            try:
                await _release_write_gate(journal)
            except Exception:
                pass
        # Retain the target lock if transaction resolution is unknown; the caller closes
        # the target connection, which is the only safe way to release that session lock.
        if target_gate_acquired and not commit_started:
            try:
                await release_target_write_gate(target)
            except Exception:
                pass
        raise

    assert xid is not None
    try:
        await _finish_intent(journal, proposal_id, "undo", xid, "committed", "undone")
    except Exception:
        pass
    try:
        await _release_write_gate(journal)
    except Exception:
        pass
    try:
        await release_target_write_gate(target)
    except Exception:
        pass
    return tuple(restored_rows)
