"""Resolve and simulate a bounded UPDATE inside a rolled-back target transaction."""

from __future__ import annotations

from typing import Any

from psycopg import AsyncConnection, sql
from psycopg.rows import dict_row

from handrail.core.canonical import preview_digest
from handrail.core.models import Preview, ProposalInput, RowSnapshot
from handrail.core.policy import TableFacts, TablePolicy, evaluate_proposal
from handrail.pg.catalog import TableMeta, inspect_table
from handrail.pg.identifiers import validate_identifier


class _RollbackPreview(Exception):
    def __init__(self, value: Preview) -> None:
        super().__init__("preview update rolled back by design")
        self.value = value


class ProposalBlocked(ValueError):
    def __init__(self, reasons: tuple[str, ...]) -> None:
        self.reasons = reasons
        super().__init__(", ".join(reasons))


def _table_ident(schema: str, table: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(schema), sql.Identifier(table))


async def _set_writer_role(conn: AsyncConnection[Any], writer_role: str) -> None:
    validate_identifier(writer_role)
    await conn.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(writer_role)))


async def _column_cast(
    conn: AsyncConnection[Any], schema: str, table: str, column: str
) -> sql.Composable:
    cur = await conn.execute(
        """SELECT n.nspname, t.typname, t.typtype
             FROM pg_attribute a
             JOIN pg_class c ON c.oid=a.attrelid
             JOIN pg_namespace rel_ns ON rel_ns.oid=c.relnamespace
             JOIN pg_type t ON t.oid=a.atttypid
             JOIN pg_namespace n ON n.oid=t.typnamespace
            WHERE rel_ns.nspname=%s AND c.relname=%s AND a.attname=%s
              AND a.attnum>0 AND NOT a.attisdropped""",
        (schema, table, column),
    )
    row = await cur.fetchone()
    if not row:
        raise ProposalBlocked(("unknown_column",))
    type_schema, type_name, type_kind = row
    if type_kind not in ("b", "e"):
        raise ProposalBlocked(("column_type_unsupported",))
    if type_schema == "pg_catalog":
        return sql.Identifier(type_name)
    if type_kind != "e":
        raise ProposalBlocked(("column_type_unsupported",))
    return sql.SQL("{}.{}").format(sql.Identifier(type_schema), sql.Identifier(type_name))


def _type_value(value: Any, type_name: str) -> Any:
    if value is None:
        return None
    normalized = type_name.lower()
    if normalized in ("int2", "int4", "int8", "smallint", "integer", "bigint"):
        if isinstance(value, bool):
            raise ProposalBlocked(("invalid_integer_value",))
        try:
            converted = int(value)
        except (TypeError, ValueError) as exc:
            raise ProposalBlocked(("invalid_integer_value",)) from exc
        if str(converted) != str(value):
            raise ProposalBlocked(("invalid_integer_value",))
        return converted
    if normalized in ("bool", "boolean") and not isinstance(value, bool):
        if value not in ("true", "false"):
            raise ProposalBlocked(("invalid_boolean_value",))
        return value == "true"
    if normalized == "uuid":
        from uuid import UUID

        try:
            return value if isinstance(value, UUID) else UUID(str(value))
        except ValueError as exc:
            raise ProposalBlocked(("invalid_uuid_value",)) from exc
    if normalized in ("numeric", "decimal"):
        from decimal import Decimal, InvalidOperation

        try:
            decimal_result = Decimal(str(value))
        except InvalidOperation as exc:
            raise ProposalBlocked(("invalid_numeric_value",)) from exc
        if not decimal_result.is_finite():
            raise ProposalBlocked(("invalid_numeric_value",))
        return decimal_result
    if normalized in ("timestamptz", "timestamp with time zone") and isinstance(value, str):
        from datetime import datetime

        try:
            datetime_result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ProposalBlocked(("invalid_timestamptz_value",)) from exc
        if datetime_result.utcoffset() is None:
            raise ProposalBlocked(("timestamptz_requires_timezone",))
        return datetime_result
    if normalized in ("text", "varchar", "character varying", "enum"):
        if not isinstance(value, str):
            raise ProposalBlocked(("invalid_text_value",))
    return value


async def preview_update(
    conn: AsyncConnection[Any],
    proposal: ProposalInput,
    table_policy: TablePolicy,
    *,
    policy_version: str,
    max_rows: int,
    statement_timeout_ms: int = 10_000,
    lock_timeout_ms: int = 2_000,
    writer_role: str = "handrail_writer",
) -> tuple[Preview, TableMeta]:
    """Return the exact diff that PostgreSQL itself would produce, then roll it back.

    This briefly takes normal row locks while the UPDATE is simulated. It never leaves
    a target write committed. The catalog inspector rejects user triggers and unsafe
    relation features before simulation.
    """
    schema, table = proposal.table.split(".", 1)
    preview: Preview | None = None
    try:
        async with conn.transaction():
            await _set_writer_role(conn, writer_role)
            await conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            await conn.execute("SET LOCAL TIME ZONE 'UTC'")
            await conn.execute(
                "SELECT set_config('lock_timeout', %s, true)", (f"{lock_timeout_ms}ms",)
            )
            await conn.execute(
                "SELECT set_config('statement_timeout', %s, true)",
                (f"{statement_timeout_ms}ms",),
            )
            meta = await inspect_table(
                conn, schema, table, allowed_triggers=table_policy.allowed_triggers
            )
            facts = TableFacts(
                primary_key_columns=(meta.primary_key,),
                column_types={name: col.type_name for name, col in meta.columns.items()},
                indexed_predicate_columns=meta.indexed_predicate_columns,
                triggers=meta.triggers,
                generated_columns=tuple(
                    name for name, col in meta.columns.items() if col.generated
                ),
            )
            # Query capped target set. Fetching max_rows+1 avoids unbounded materialization.
            predicates: list[sql.Composable] = []
            where_args: list[Any] = []
            for name in sorted(proposal.where_eq):
                cast = await _column_cast(conn, schema, table, name)
                if proposal.where_eq[name] is None:
                    predicates.append(sql.SQL("{} IS NULL").format(sql.Identifier(name)))
                    continue
                predicates.append(sql.SQL("{} = %s::{}").format(sql.Identifier(name), cast))
                where_args.append(
                    _type_value(proposal.where_eq[name], meta.columns[name].type_name)
                )
            pred = sql.SQL(" AND ").join(predicates)
            target = _table_ident(schema, table)
            select = sql.SQL("SELECT * FROM {} WHERE {} ORDER BY {} LIMIT %s").format(
                target, pred, sql.Identifier(meta.primary_key)
            )
            cur = conn.cursor(row_factory=dict_row)
            await cur.execute(select, [*where_args, max_rows + 1])
            before_rows = await cur.fetchall()
            if len(before_rows) > max_rows:
                raise ProposalBlocked(("max_rows_exceeded",))
            decision = evaluate_proposal(
                proposal,
                table_policy,
                facts=facts,
                row_count=len(before_rows),
                global_max_rows=max_rows,
            )
            if not decision.allowed:
                raise ProposalBlocked(decision.reasons)
            if not before_rows:
                raise ProposalBlocked(("no_matching_rows",))

            # Execute a real UPDATE in this transaction so casts, generated values and
            # constraints match PostgreSQL behavior. The transaction always rolls back.
            assignments: list[sql.Composable] = []
            update_args: list[Any] = []
            for name in sorted(proposal.set_values):
                cast = await _column_cast(conn, schema, table, name)
                value = _type_value(proposal.set_values[name], meta.columns[name].type_name)
                assignments.append(sql.SQL("{} = %s::{}").format(sql.Identifier(name), cast))
                update_args.append(value)
            frozen_pks = [row[meta.primary_key] for row in before_rows]
            # Restrict the simulated write to the frozen target set. Compare the final
            # images against the approved predicate set at apply time.
            pk_filter = sql.SQL("{} = ANY(%s)").format(sql.Identifier(meta.primary_key))
            update = sql.SQL("UPDATE {} SET {} WHERE {} RETURNING *").format(
                target, sql.SQL(", ").join(assignments), pk_filter
            )
            cur = conn.cursor(row_factory=dict_row)
            await cur.execute(update, [*update_args, frozen_pks])
            after_rows = await cur.fetchall()
            before_by_pk = {row[meta.primary_key]: dict(row) for row in before_rows}
            after_by_pk = {row[meta.primary_key]: dict(row) for row in after_rows}
            if set(before_by_pk) != set(after_by_pk):
                raise ProposalBlocked(("preview_target_changed",))
            snapshots = tuple(
                RowSnapshot(
                    pk=pk,
                    before=before_by_pk[pk],
                    after=after_by_pk[pk],
                )
                for pk in sorted(before_by_pk, key=str)
            )
            if all(snapshot.before == snapshot.after for snapshot in snapshots):
                raise ProposalBlocked(("no_change",))
            digest = preview_digest(proposal.table, meta.primary_key, snapshots)
            preview = Preview(
                table=proposal.table,
                pk_column=meta.primary_key,
                rows=snapshots,
                schema_fp=meta.schema_fingerprint,
                policy_version=policy_version,
                diff_digest=digest,
            )
            raise _RollbackPreview(preview)
    except _RollbackPreview as rollback:
        return rollback.value, meta
    if preview is None:  # pragma: no cover - transaction must exit through rollback sentinel
        raise RuntimeError("preview transaction did not produce a result")
    return preview, meta
