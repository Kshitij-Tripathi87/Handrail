"""R-05: generated database-backed apply/Undo identity checks.

Every example compares persisted PostgreSQL values before preview, after apply,
and after Undo. The fixture covers all scalar types supported by the property
table, including nullable values and multiple matching rows.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from psycopg import AsyncConnection, Connection, sql
from psycopg.types.json import Jsonb

from handrail.core.models import ProposalInput
from handrail.core.policy import TablePolicy
from handrail.pg.executor import apply_update, undo_update
from handrail.pg.preview import preview_update

MIN_EXAMPLES = 200
WRITABLE = ("status", "quantity", "big", "active", "price", "seen_at", "ref", "note")
COLUMNS = ("grp", *WRITABLE)
PG_TYPE = {
    "status": "mood",
    "quantity": "integer",
    "big": "bigint",
    "active": "boolean",
    "price": "numeric(14,4)",
    "seen_at": "timestamptz",
    "ref": "uuid",
    "note": "text",
}

TEXT = st.text(
    alphabet=st.characters(blacklist_categories=("Cs",), blacklist_characters="\x00"),
    max_size=20,
)
VALUES: dict[str, st.SearchStrategy[Any]] = {
    "status": st.sampled_from(["calm", "happy", "angry"]),
    "quantity": st.integers(-(2**31), 2**31 - 1),
    "big": st.none() | st.integers(-(2**63), 2**63 - 1),
    "active": st.none() | st.booleans(),
    "price": st.none()
    | st.decimals(
        min_value=-(10**9),
        max_value=10**9,
        places=4,
        allow_nan=False,
        allow_infinity=False,
    ).map(lambda value: format(value, "f")),
    "seen_at": st.none()
    | st.datetimes(
        min_value=datetime(1900, 1, 1),
        max_value=datetime(2100, 1, 1),
        timezones=st.just(UTC),
    ).map(lambda value: value.isoformat()),
    "ref": st.none() | st.uuids().map(str),
    "note": st.none() | TEXT,
}
ROW = st.fixed_dictionaries(
    {"id": st.uuids(), "grp": st.sampled_from(["a", "b"]), **VALUES}
)


def _different_value(column: str, current: Any) -> Any:
    if column == "status":
        return {"calm": "happy", "happy": "angry", "angry": "calm"}[current]
    if column == "quantity":
        return current + 1 if current < 2**31 - 1 else current - 1
    if column == "big":
        return 1 if current is None or current != 1 else 2
    if column == "active":
        return False if current is not False else True
    if column == "price":
        return "1.2345" if current != "1.2345" else "2.3456"
    if column == "seen_at":
        return "2001-01-01T00:00:00+00:00" if current != "2001-01-01T00:00:00+00:00" else "2002-01-01T00:00:00+00:00"
    if column == "ref":
        return "00000000-0000-0000-0000-000000000001" if str(current) != "00000000-0000-0000-0000-000000000001" else "00000000-0000-0000-0000-000000000002"
    return "__property_changed__" if current != "__property_changed__" else "__property_changed_2__"


@st.composite
def scenarios(draw: st.DrawFn) -> dict[str, Any]:
    rows = draw(st.lists(ROW, min_size=1, max_size=6, unique_by=lambda row: row["id"]))
    selected = draw(st.sampled_from(rows))["grp"]
    selected_rows = [row for row in rows if row["grp"] == selected]
    columns = draw(st.lists(st.sampled_from(WRITABLE), min_size=1, max_size=4, unique=True))
    set_values = {column: draw(VALUES[column]) for column in columns}
    if all(all(row[column] == set_values[column] for row in selected_rows) for column in columns):
        column = columns[0]
        set_values[column] = _different_value(column, selected_rows[0][column])
    return {"rows": rows, "set": set_values, "grp": selected}


@pytest.fixture(scope="module")
def schemas() -> Iterator[tuple[str, str, str, str]]:
    target_dsn = os.environ.get("HANDRAIL_TEST_TARGET_DSN")
    store_dsn = os.environ.get("HANDRAIL_TEST_STORE_DSN")
    if not target_dsn or not store_dsn:
        reason = "Set HANDRAIL_TEST_TARGET_DSN and HANDRAIL_TEST_STORE_DSN for PostgreSQL integration tests"
        if os.environ.get("HANDRAIL_REQUIRE_INTEGRATION") == "1":
            pytest.fail(f"HANDRAIL_REQUIRE_INTEGRATION=1 but {reason}", pytrace=False)
        pytest.skip(reason)

    suffix = uuid4().hex[:12]
    target_schema = f"hr_property_t_{suffix}"
    store_schema = f"hr_property_s_{suffix}"
    with Connection.connect(target_dsn, autocommit=True) as target:
        target.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(target_schema)))
        target.execute(
            sql.SQL("SET search_path TO {}, public").format(sql.Identifier(target_schema))
        )
        target.execute("CREATE TYPE mood AS ENUM ('calm','happy','angry')")
        target.execute(
            """CREATE TABLE items (
                   id uuid PRIMARY KEY,
                   grp text NOT NULL,
                   status mood NOT NULL,
                   quantity integer NOT NULL,
                   big bigint,
                   active boolean,
                   price numeric(14,4),
                   seen_at timestamptz,
                   ref uuid,
                   note text
               )"""
        )
        target.execute("CREATE INDEX items_grp_idx ON items(grp)")
    with Connection.connect(store_dsn, autocommit=True) as store:
        store.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(store_schema)))
        store.execute(
            sql.SQL("SET search_path TO {}, public").format(sql.Identifier(store_schema))
        )
        migration = Path("handrail/migrations/001_initial.sql").read_text(encoding="utf-8")
        for statement in migration.split(";"):
            if statement.strip():
                store.execute(statement)
        store.execute("UPDATE kill_switch SET enabled=true WHERE singleton=true")
    try:
        yield target_dsn, store_dsn, target_schema, store_schema
    finally:
        with Connection.connect(target_dsn, autocommit=True) as target:
            target.execute(
                sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(target_schema))
            )
        with Connection.connect(store_dsn, autocommit=True) as store:
            store.execute(
                sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(store_schema))
            )


async def _snapshot(conn: AsyncConnection[Any]) -> dict[str, dict[str, str | None]]:
    columns = ", ".join(f"{column}::text" for column in COLUMNS)
    cursor = await conn.execute(f"SELECT id::text, {columns} FROM items")
    rows = await cursor.fetchall()
    await conn.commit()
    return {row[0]: dict(zip(COLUMNS, row[1:], strict=True)) for row in rows}


async def _scenario(
    target_dsn: str,
    store_dsn: str,
    target_schema: str,
    store_schema: str,
    scenario: dict[str, Any],
) -> None:
    policy = TablePolicy(writable=WRITABLE, where_columns=("grp",))
    target = await AsyncConnection.connect(target_dsn)
    store = await AsyncConnection.connect(store_dsn)
    try:
        await target.execute(
            sql.SQL("SET search_path TO {}, public").format(sql.Identifier(target_schema))
        )
        await store.execute(
            sql.SQL("SET search_path TO {}, public").format(sql.Identifier(store_schema))
        )
        role_cursor = await target.execute("SELECT current_user")
        role_row = await role_cursor.fetchone()
        assert role_row is not None
        writer_role = str(role_row[0])
        await target.execute("TRUNCATE items")
        for row in scenario["rows"]:
            await target.execute(
                """INSERT INTO items
                   (id,grp,status,quantity,big,active,price,seen_at,ref,note)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (
                    row["id"], row["grp"], row["status"], row["quantity"], row["big"],
                    row["active"], row["price"], row["seen_at"], row["ref"], row["note"],
                ),
            )
        await target.commit()
        before = await _snapshot(target)

        proposal = ProposalInput(
            table=f"{target_schema}.items",
            set_values=scenario["set"],
            where_eq={"grp": scenario["grp"]},
            reason="generated apply and undo property",
            ticket_ref="PROP-1",
            idempotency_key=uuid4().hex,
        )
        preview, _meta = await preview_update(
            target, proposal, policy, policy_version="p1", max_rows=10, writer_role=writer_role
        )
        await target.rollback()
        assert await _snapshot(target) == before

        proposal_id = uuid4()
        await store.execute(
            """INSERT INTO proposals
               (id,state,agent_id,requester,idempotency_key,target_schema,target_table,set_values,
                where_eq,reason,ticket_ref,schema_fp,policy_version,diff_digest,request_digest,
                expires_at)
               VALUES (%s,'approved','agent-test','support-test',%s,%s,'items',%s,%s,%s,%s,%s,%s,
                       %s,'property-request-digest',now()+interval '1 day')""",
            (
                proposal_id, proposal.idempotency_key, target_schema, Jsonb(proposal.set_values),
                Jsonb(proposal.where_eq), proposal.reason, proposal.ticket_ref, preview.schema_fp,
                preview.policy_version, preview.diff_digest,
            ),
        )
        for approver in ("U_APPROVER_A", "U_APPROVER_B"):
            await store.execute(
                """INSERT INTO approvals
                   (proposal_id,approver_id,diff_digest,decision,platform,platform_action_id)
                   VALUES (%s,%s,%s,'approved','test',%s)""",
                (proposal_id, approver, preview.diff_digest, f"property-{approver}-{proposal_id}"),
            )
        await store.commit()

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
        after_apply = await _snapshot(target)
        approved_pks = {str(row.pk) for row in preview.rows}
        for pk, original in before.items():
            if pk not in approved_pks:
                assert after_apply[pk] == original
            else:
                for column in COLUMNS:
                    if column not in scenario["set"]:
                        assert after_apply[pk][column] == original[column]
        for column, value in scenario["set"].items():
            cursor = await target.execute(
                sql.SQL("SELECT %s::{}::text").format(sql.SQL(PG_TYPE[column])),
                (value,),
            )
            expected_row = await cursor.fetchone()
            assert expected_row is not None
            await target.commit()
            for pk in approved_pks:
                assert after_apply[pk][column] == expected_row[0]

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
        await target.commit()
        assert await _snapshot(target) == before
    finally:
        await target.close()
        await store.close()


OUTCOMES = {"applied": 0}


@settings(
    max_examples=MIN_EXAMPLES,
    deadline=None,
    suppress_health_check=[
        HealthCheck.too_slow,
        HealthCheck.data_too_large,
        HealthCheck.function_scoped_fixture,
    ],
)
@given(scenarios())
def test_apply_then_undo_restores_stored_values(
    schemas: tuple[str, str, str, str], scenario: dict[str, Any]
) -> None:
    asyncio.run(_scenario(*schemas, scenario))
    OUTCOMES["applied"] += 1


@pytest.mark.usefixtures("schemas")
def test_property_run_exercised_real_applies() -> None:
    if OUTCOMES["applied"] == 0:
        pytest.skip("property examples did not run")
    assert OUTCOMES["applied"] >= MIN_EXAMPLES * 0.8
