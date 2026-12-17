"""Real PostgreSQL tests for preview, revalidation, apply, undo, and conflicts.

Set HANDRAIL_TEST_TARGET_DSN and HANDRAIL_TEST_STORE_DSN to disposable PostgreSQL
databases to run these tests. They never substitute an in-memory SQL mock.
"""

from __future__ import annotations

import os
from pathlib import Path
from uuid import uuid4

import pytest
import pytest_asyncio
from psycopg import AsyncConnection, sql
from psycopg.types.json import Jsonb

from handrail.core.models import ProposalInput
from handrail.core.policy import TablePolicy
from handrail.crypto.envelope import LocalKeyProvider
from handrail.pg.catalog import UnsupportedRelation, inspect_table
from handrail.pg.executor import ExecutionBlocked, ExecutionConflict, apply_update, undo_update
from handrail.pg.preview import ProposalBlocked, preview_update
from handrail.pg.reconcile import reconcile_intent
from handrail.store.repository import ProposalStore


@pytest_asyncio.fixture
async def databases():
    target_dsn = os.environ.get("HANDRAIL_TEST_TARGET_DSN")
    store_dsn = os.environ.get("HANDRAIL_TEST_STORE_DSN")
    if not target_dsn or not store_dsn:
        missing = [
            name
            for name, value in (
                ("HANDRAIL_TEST_TARGET_DSN", target_dsn),
                ("HANDRAIL_TEST_STORE_DSN", store_dsn),
            )
            if not value
        ]
        reason = f"Set {' and '.join(missing)} for PostgreSQL integration tests"
        if os.environ.get("HANDRAIL_REQUIRE_INTEGRATION") == "1":
            pytest.fail(
                f"HANDRAIL_REQUIRE_INTEGRATION=1 but {reason}",
                pytrace=False,
            )
        pytest.skip(reason)

    suffix = uuid4().hex[:12]
    target_schema = f"hr_target_{suffix}"
    store_schema = f"hr_store_{suffix}"
    target = await AsyncConnection.connect(target_dsn)
    store = await AsyncConnection.connect(store_dsn)
    try:
        await target.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(target_schema)))
        await target.execute(
            sql.SQL("SET search_path TO {}, public").format(sql.Identifier(target_schema))
        )
        await target.execute("CREATE TYPE widget_state AS ENUM ('open', 'closed', 'reopened')")
        await target.execute(
            """CREATE TABLE widgets (
                   id uuid PRIMARY KEY,
                   status widget_state NOT NULL,
                   quantity integer NOT NULL,
                   note text
               )"""
        )
        await target.execute("CREATE INDEX widgets_note_idx ON widgets(note)")
        await target.commit()

        await store.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(store_schema)))
        await store.execute(
            sql.SQL("SET search_path TO {}, public").format(sql.Identifier(store_schema))
        )
        migration = Path("handrail/migrations/001_initial.sql").read_text(encoding="utf-8")
        for statement in migration.split(";"):
            if statement.strip():
                await store.execute(statement)
        await store.execute("UPDATE kill_switch SET enabled=true WHERE singleton=true")
        await store.commit()
        role_cur = await target.execute("SELECT current_user")
        writer_role = (await role_cur.fetchone())[0]
        await target.commit()
        yield target, store, target_schema, writer_role
    finally:
        await target.rollback()
        await store.rollback()
        await target.execute(
            sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(target_schema))
        )
        await target.commit()
        await store.execute(
            sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(store_schema))
        )
        await store.commit()
        await target.close()
        await store.close()


def _proposal(schema: str, *, predicate: str = "support") -> ProposalInput:
    return ProposalInput(
        table=f"{schema}.widgets",
        set_values={"status": "closed", "quantity": 0},
        where_eq={"note": predicate},
        reason="Resolve a reproducible support issue",
        ticket_ref="SUP-42",
        idempotency_key=uuid4().hex,
    )


async def _seed(target: AsyncConnection, rows: list[tuple]) -> None:
    for row in rows:
        await target.execute(
            "INSERT INTO widgets(id,status,quantity,note) VALUES (%s,%s,%s,%s)",
            (*row[:3], "support"),
        )
    await target.commit()


async def _journal_proposal(store: AsyncConnection, proposal_id, proposal, preview) -> None:
    await store.execute(
        """INSERT INTO proposals
           (id,state,agent_id,requester,idempotency_key,target_schema,target_table,set_values,
            where_eq,reason,ticket_ref,schema_fp,policy_version,diff_digest,request_digest,expires_at)
           VALUES (%s,'approved','agent-test','support-test',%s,%s,'widgets',
                   %s,%s,%s,%s,%s,%s,%s,%s,now()+interval '1 day')""",
        (
            proposal_id,
            proposal.idempotency_key,
            proposal.table.split(".")[0],
            Jsonb(proposal.set_values),
            Jsonb(proposal.where_eq),
            proposal.reason,
            proposal.ticket_ref,
            preview.schema_fp,
            preview.policy_version,
            preview.diff_digest,
            "test-request-digest",
        ),
    )
    for approver in ("U_APPROVER_A", "U_APPROVER_B"):
        await store.execute(
            """INSERT INTO approvals
               (proposal_id,approver_id,diff_digest,decision,platform,platform_action_id)
               VALUES (%s,%s,%s,'approved','test',%s)""",
            (proposal_id, approver, preview.diff_digest, f"action-{approver}-{proposal_id}"),
        )
    await store.commit()


@pytest.mark.asyncio
async def test_preview_apply_and_undo_are_database_backed(databases):
    target, store, schema, writer_role = databases
    first, second = uuid4(), uuid4()
    await _seed(target, [(first, "open", 3, "a"), (second, "open", 4, "b")])
    proposal = _proposal(schema, predicate="support")
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))

    preview, meta = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    assert meta.primary_key == "id"
    assert len(preview.rows) == 2
    assert preview.rows[0].before["status"] == "open"
    assert preview.rows[0].after["status"] == "closed"
    cur = await target.execute("SELECT count(*) FROM widgets WHERE status='open'")
    assert (await cur.fetchone())[0] == 2  # preview transaction rolled back
    await target.commit()

    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)
    await apply_update(
        target,
        store,
        proposal_id,
        proposal,
        preview,
        table_policy=policy,
        approved_digest=preview.diff_digest,
        policy_version="p1",
        allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
        max_rows=10,
        writer_role=writer_role,
    )
    cur = await target.execute("SELECT status,quantity FROM widgets ORDER BY id")
    assert await cur.fetchall() == [("closed", 0), ("closed", 0)]
    await target.commit()

    await store.execute("UPDATE proposals SET state='undo_requested' WHERE id=%s", (proposal_id,))
    # Apply approval expiry and the undo deadline are independent.
    await store.execute(
        "UPDATE proposals SET expires_at=now()-interval '1 second' WHERE id=%s", (proposal_id,)
    )
    await store.commit()
    await undo_update(
        target,
        store,
        proposal_id,
        proposal,
        preview,
        table_policy=policy,
        requested_by_human="U_HUMAN_REVIEWER",
        policy_version="p1",
        writer_role=writer_role,
    )
    cur = await target.execute("SELECT status,quantity FROM widgets ORDER BY quantity")
    assert await cur.fetchall() == [("open", 3), ("open", 4)]  # ids are random UUIDs
    await target.commit()


@pytest.mark.asyncio
async def test_apply_conflicts_if_any_row_changes_during_approval(databases):
    target, store, schema, writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)

    await target.execute("UPDATE widgets SET note='newer customer edit' WHERE id=%s", (row_id,))
    await target.commit()
    with pytest.raises(ExecutionConflict):
        await apply_update(
            target,
            store,
            proposal_id,
            proposal,
            preview,
            table_policy=policy,
            approved_digest=preview.diff_digest,
            policy_version="p1",
            allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
            max_rows=10,
            writer_role=writer_role,
        )
    cur = await target.execute("SELECT status,quantity,note FROM widgets WHERE id=%s", (row_id,))
    assert await cur.fetchone() == ("open", 3, "newer customer edit")
    await target.commit()


@pytest.mark.asyncio
async def test_undo_conflict_is_all_or_nothing(databases):
    target, store, schema, writer_role = databases
    first, second = uuid4(), uuid4()
    await _seed(target, [(first, "open", 3, "a"), (second, "open", 4, "b")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)
    await apply_update(
        target,
        store,
        proposal_id,
        proposal,
        preview,
        table_policy=policy,
        approved_digest=preview.diff_digest,
        policy_version="p1",
        allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
        max_rows=10,
        writer_role=writer_role,
    )
    await target.commit()
    await target.execute("UPDATE widgets SET status='reopened' WHERE id=%s", (second,))
    await target.commit()
    await store.execute("UPDATE proposals SET state='undo_requested' WHERE id=%s", (proposal_id,))
    await store.commit()

    with pytest.raises(ExecutionConflict):
        await undo_update(
            target,
            store,
            proposal_id,
            proposal,
            preview,
            table_policy=policy,
            requested_by_human="U_HUMAN_REVIEWER",
            policy_version="p1",
            writer_role=writer_role,
        )
    failed = await store.execute("SELECT state FROM proposals WHERE id=%s", (proposal_id,))
    assert (await failed.fetchone())[0] == "undo_requested"
    cur = await target.execute("SELECT status,quantity FROM widgets ORDER BY id")
    rows = await cur.fetchall()
    assert rows.count(("closed", 0)) == 1
    assert rows.count(("reopened", 0)) == 1
    await target.commit()


@pytest.mark.asyncio
async def test_undo_preserves_unrelated_edit(databases):
    target, store, schema, writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)
    await apply_update(
        target,
        store,
        proposal_id,
        proposal,
        preview,
        table_policy=policy,
        approved_digest=preview.diff_digest,
        policy_version="p1",
        allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
        max_rows=10,
        writer_role=writer_role,
    )
    await target.commit()
    await target.execute("UPDATE widgets SET note='legitimate newer edit' WHERE id=%s", (row_id,))
    await target.commit()
    await store.execute("UPDATE proposals SET state='undo_requested' WHERE id=%s", (proposal_id,))
    await store.commit()
    await undo_update(
        target,
        store,
        proposal_id,
        proposal,
        preview,
        table_policy=policy,
        requested_by_human="U_HUMAN_REVIEWER",
        policy_version="p1",
        writer_role=writer_role,
    )
    cur = await target.execute("SELECT status,quantity,note FROM widgets WHERE id=%s", (row_id,))
    assert await cur.fetchone() == ("open", 3, "legitimate newer edit")
    await target.commit()


@pytest.mark.asyncio
async def test_primary_key_cannot_be_mutated_even_if_allowlisted(databases):
    target, _store, schema, writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = ProposalInput(
        table=f"{schema}.widgets",
        set_values={"id": str(uuid4())},
        where_eq={"status": "open"},
        reason="Attempted primary key mutation",
        idempotency_key=uuid4().hex,
    )
    policy = TablePolicy(writable=("id", "status"), where_columns=("status",))
    with pytest.raises(ProposalBlocked, match="primary_key_not_writable"):
        await preview_update(
            target,
            proposal,
            policy,
            policy_version="p1",
            max_rows=10,
            writer_role=writer_role,
        )


@pytest.mark.asyncio
async def test_reconciler_marks_aborted_target_transaction(databases):
    target, store, schema, _writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target,
        proposal,
        policy,
        policy_version="p1",
        max_rows=10,
        writer_role=_writer_role,
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)

    tx = target.transaction()
    await tx.__aenter__()
    xid_cur = await target.execute("SELECT pg_current_xact_id()::text")
    xid = (await xid_cur.fetchone())[0]
    await store.execute("UPDATE proposals SET state='executing' WHERE id=%s", (proposal_id,))
    await store.execute(
        "INSERT INTO executions(proposal_id,kind,xid8,status) VALUES (%s,'apply',%s,'intent')",
        (proposal_id, xid),
    )
    await store.commit()
    failure = RuntimeError("simulated worker failure before target commit")
    await tx.__aexit__(RuntimeError, failure, failure.__traceback__)

    result = await reconcile_intent(target, store, proposal_id, "apply")
    assert result.status == "aborted"
    cur = await store.execute("SELECT state FROM proposals WHERE id=%s", (proposal_id,))
    assert (await cur.fetchone())[0] == "conflicted"
    await store.commit()


@pytest.mark.asyncio
async def test_catalog_fingerprint_changes_for_typmod_default_and_enum(databases):
    target, _store, schema, _writer_role = databases
    await target.execute("CREATE TABLE catalog_drift (id bigint PRIMARY KEY, label varchar(12))")
    original = await inspect_table(target, schema, "catalog_drift")
    await target.execute("ALTER TABLE catalog_drift ALTER COLUMN label TYPE varchar(20)")
    changed_type = await inspect_table(target, schema, "catalog_drift")
    assert original.schema_fingerprint != changed_type.schema_fingerprint
    await target.execute("ALTER TABLE catalog_drift ALTER COLUMN label SET DEFAULT 'default label'")
    changed_default = await inspect_table(target, schema, "catalog_drift")
    assert changed_type.schema_fingerprint != changed_default.schema_fingerprint

    widget_before = await inspect_table(target, schema, "widgets")
    await target.execute("ALTER TYPE widget_state ADD VALUE 'waiting'")
    await target.commit()
    widget_after = await inspect_table(target, schema, "widgets")
    assert widget_before.schema_fingerprint != widget_after.schema_fingerprint
    await target.commit()


@pytest.mark.asyncio
async def test_catalog_rejects_unsupported_primary_key_types(databases):
    target, _store, schema, _writer_role = databases
    for type_name in ("boolean", "numeric", "timestamptz", "widget_state"):
        await target.execute(
            sql.SQL("CREATE TABLE unsupported_pk (id {} PRIMARY KEY, value text)").format(
                sql.SQL(type_name)
            )
        )
        with pytest.raises(UnsupportedRelation, match="primary_key_type_unsupported"):
            await inspect_table(target, schema, "unsupported_pk")
        await target.execute("DROP TABLE unsupported_pk")
    await target.commit()


@pytest.mark.asyncio
async def test_expired_proposal_cannot_apply(databases):
    target, store, schema, writer_role = databases
    await _seed(target, [(uuid4(), "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)
    await store.execute(
        "UPDATE proposals SET expires_at=now()-interval '1 second' WHERE id=%s", (proposal_id,)
    )
    await store.commit()
    with pytest.raises(ExecutionBlocked, match="proposal_expired_or_missing"):
        await apply_update(
            target,
            store,
            proposal_id,
            proposal,
            preview,
            table_policy=policy,
            approved_digest=preview.diff_digest,
            policy_version="p1",
            allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
            max_rows=10,
            writer_role=writer_role,
        )
    current = await target.execute("SELECT status,quantity FROM widgets")
    assert await current.fetchall() == [("open", 3)]
    await target.commit()


@pytest.mark.asyncio
async def test_predicate_uses_the_index_not_a_sequential_scan(databases):
    """Regression: `IS NOT DISTINCT FROM` cannot use a btree index, which silently defeated
    the indexed-predicate policy (and under SERIALIZABLE widens predicate locks to the table)."""
    from handrail.pg.executor import _predicate

    target, _store, schema, _writer_role = databases
    await target.execute(
        "INSERT INTO widgets(id,status,quantity,note) "
        "SELECT gen_random_uuid(), 'open', g, 'n' || g FROM generate_series(1, 30000) g"
    )
    await target.execute("ANALYZE widgets")
    await target.commit()
    meta = await inspect_table(target, schema, "widgets")
    proposal = ProposalInput(
        table=f"{schema}.widgets",
        set_values={"quantity": 1},
        where_eq={"note": "n42"},
        reason="index probe",
        ticket_ref="T-1",
        idempotency_key=uuid4().hex,
    )
    where, args = await _predicate(target, proposal, meta)
    cur = await target.execute(
        sql.SQL("EXPLAIN SELECT id FROM widgets WHERE {}").format(where), args
    )
    plan = "\n".join(r[0] for r in await cur.fetchall())
    await target.commit()
    assert "Seq Scan" not in plan, plan
    # NULL predicates are still supported
    null_proposal = proposal.model_copy(update={"where_eq": {"note": None}})
    where, args = await _predicate(target, null_proposal, meta)
    assert args == [] and "IS NULL" in where.as_string(target)


@pytest.mark.asyncio
async def test_noop_proposal_is_blocked_before_approval(databases):
    target, _store, schema, writer_role = databases
    await _seed(target, [(uuid4(), "open", 3, "support")])
    proposal = ProposalInput(
        table=f"{schema}.widgets",
        set_values={"status": "open"},
        where_eq={"note": "support"},
        reason="already correct",
        ticket_ref="T-2",
        idempotency_key=uuid4().hex,
    )
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    with pytest.raises(ProposalBlocked) as blocked:
        await preview_update(
            target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
        )
    assert blocked.value.reasons == ("no_change",)
    await target.rollback()


@pytest.mark.asyncio
async def test_agent_cancellation_is_owned_and_race_safe(databases):
    target, store, schema, writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)
    await store.execute("UPDATE proposals SET state='awaiting_approval' WHERE id=%s", (proposal_id,))
    await store.commit()

    cancelled = await ProposalStore(store, LocalKeyProvider(b"c" * 32)).cancel_agent_proposal(
        proposal_id, "agent-test"
    )
    assert cancelled == "cancelled"
    await store.commit()
    current = await store.execute("SELECT state FROM proposals WHERE id=%s", (proposal_id,))
    assert (await current.fetchone())[0] == "cancelled"

    with pytest.raises(LookupError, match="proposal_not_found"):
        await ProposalStore(store, LocalKeyProvider(b"c" * 32)).cancel_agent_proposal(
            proposal_id, "different-agent"
        )
    await store.rollback()

    await store.execute("UPDATE proposals SET state='executing' WHERE id=%s", (proposal_id,))
    await store.commit()
    with pytest.raises(ValueError, match="proposal_not_cancellable"):
        await ProposalStore(store, LocalKeyProvider(b"c" * 32)).cancel_agent_proposal(
            proposal_id, "agent-test"
        )
    await store.rollback()


@pytest.mark.asyncio
async def test_apply_conflicts_when_a_non_predicate_column_changes(databases):
    target, store, schema, writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)

    await target.execute("UPDATE widgets SET quantity=99 WHERE id=%s", (row_id,))
    await target.commit()
    with pytest.raises(ExecutionConflict) as conflict:
        await apply_update(
            target,
            store,
            proposal_id,
            proposal,
            preview,
            table_policy=policy,
            approved_digest=preview.diff_digest,
            policy_version="p1",
            allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
            max_rows=10,
            writer_role=writer_role,
        )
    assert conflict.value.reasons == (f"row_changed:{row_id}",)
    cur = await target.execute("SELECT status,quantity FROM widgets WHERE id=%s", (row_id,))
    assert await cur.fetchone() == ("open", 99)
    await target.commit()


@pytest.mark.asyncio
async def test_apply_conflicts_when_a_new_row_matches_after_preview(databases):
    target, store, schema, writer_role = databases
    first, phantom = uuid4(), uuid4()
    await _seed(target, [(first, "open", 3, "support")])
    proposal = _proposal(schema, predicate="support")
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)

    await target.execute(
        "INSERT INTO widgets(id,status,quantity,note) VALUES (%s,'open',7,'support')",
        (phantom,),
    )
    await target.commit()
    with pytest.raises(ExecutionConflict, match="predicate_row_set_changed"):
        await apply_update(
            target,
            store,
            proposal_id,
            proposal,
            preview,
            table_policy=policy,
            approved_digest=preview.diff_digest,
            policy_version="p1",
            allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
            max_rows=10,
            writer_role=writer_role,
        )
    current = await target.execute(
        "SELECT status,quantity FROM widgets WHERE id IN (%s,%s) ORDER BY quantity",
        (first, phantom),
    )
    assert await current.fetchall() == [("open", 3), ("open", 7)]
    await target.commit()


@pytest.mark.asyncio
async def test_undo_rejects_an_unexpected_restored_image(databases, monkeypatch):
    target, store, schema, writer_role = databases
    row_id = uuid4()
    await _seed(target, [(row_id, "open", 3, "a")])
    proposal = _proposal(schema)
    policy = TablePolicy(writable=("status", "quantity"), where_columns=("note",))
    preview, _ = await preview_update(
        target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
    )
    await target.commit()
    proposal_id = uuid4()
    await _journal_proposal(store, proposal_id, proposal, preview)
    await apply_update(
        target,
        store,
        proposal_id,
        proposal,
        preview,
        table_policy=policy,
        approved_digest=preview.diff_digest,
        policy_version="p1",
        allowed_approver_ids=("U_APPROVER_A", "U_APPROVER_B"),
        max_rows=10,
        writer_role=writer_role,
    )
    await target.commit()
    await store.execute("UPDATE proposals SET state='undo_requested' WHERE id=%s", (proposal_id,))
    await store.commit()

    from handrail.pg import executor as executor_module

    original_update = executor_module._update_values_by_pk

    async def corrupt_returned_image(*args, **kwargs):
        restored = await original_update(*args, **kwargs)
        restored[0] = {**restored[0], "quantity": restored[0]["quantity"] + 1}
        return restored

    monkeypatch.setattr(executor_module, "_update_values_by_pk", corrupt_returned_image)
    with pytest.raises(ExecutionConflict, match="undo_after_image_differs"):
        await undo_update(
            target,
            store,
            proposal_id,
            proposal,
            preview,
            table_policy=policy,
            requested_by_human="U_HUMAN_REVIEWER",
            policy_version="p1",
            writer_role=writer_role,
        )
    current = await target.execute("SELECT status,quantity FROM widgets WHERE id=%s", (row_id,))
    assert await current.fetchone() == ("closed", 0)
    await target.commit()
