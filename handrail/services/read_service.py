"""Bounded, allowlisted read-only catalog and row access for agents."""

from __future__ import annotations

from typing import Any

from psycopg import AsyncConnection, sql
from psycopg.rows import dict_row

from handrail.config import HandrailConfig
from handrail.core.policy import SUPPORTED_TYPES
from handrail.pg.catalog import UnsupportedRelation, inspect_table
from handrail.pg.preview import ProposalBlocked, _column_cast, _table_ident, _type_value


async def describe_tables(
    conn: AsyncConnection[Any], config: HandrailConfig
) -> list[dict[str, Any]]:
    await conn.execute(
        sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(config.database.reader_role))
    )
    await conn.execute("SET TRANSACTION READ ONLY")
    result: list[dict[str, Any]] = []
    for qualified in sorted(config.tables):
        schema, table = qualified.split(".", 1)
        try:
            meta = await inspect_table(
                conn, schema, table, allowed_triggers=config.tables[qualified].allowed_triggers
            )
        except UnsupportedRelation as exc:
            result.append({"table": qualified, "available": False, "reason": str(exc)})
            continue
        policy = config.tables[qualified]
        result.append(
            {
                "table": qualified,
                "available": True,
                "primary_key": meta.primary_key,
                "columns": [
                    {
                        "name": col.name,
                        "type": col.type_name,
                        "readable": col.name in set(policy.writable) | set(policy.where_columns),
                        "writable": col.name in policy.writable,
                    }
                    for col in meta.columns.values()
                ],
            }
        )
    return result


async def read_rows(
    conn: AsyncConnection[Any],
    config: HandrailConfig,
    table_name: str,
    where_eq: dict[str, Any],
    columns: list[str] | None = None,
    limit: int = 25,
) -> list[dict[str, Any]]:
    await conn.execute(
        sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(config.database.reader_role))
    )
    await conn.execute("SET TRANSACTION READ ONLY")
    policy = config.tables.get(table_name)
    if policy is None:
        raise ValueError("table_not_allowlisted")
    if not where_eq:
        raise ValueError("where_eq_required")
    if limit < 1 or limit > min(25, policy.max_rows or config.limits.max_rows):
        raise ValueError("read_limit_out_of_range")
    if not set(where_eq).issubset(policy.where_columns):
        raise ValueError("where_column_not_allowed")
    readable = set(policy.writable) | set(policy.where_columns)
    selected = columns if columns is not None else sorted(readable)
    if not selected or len(selected) != len(set(selected)) or not set(selected).issubset(readable):
        raise ValueError("read_column_not_allowed")
    schema, table = table_name.split(".", 1)
    meta = await inspect_table(conn, schema, table, allowed_triggers=policy.allowed_triggers)
    if not set(where_eq).intersection(meta.indexed_predicate_columns):
        raise ProposalBlocked(("indexed_predicate_required",))
    for name in set(where_eq) | set(selected):
        if name not in meta.columns:
            raise ProposalBlocked(("unknown_column",))
        if meta.columns[name].type_name not in SUPPORTED_TYPES:
            raise ProposalBlocked((f"column_type_unsupported:{name}",))
    predicates: list[sql.Composable] = []
    args: list[Any] = []
    for name in sorted(where_eq):
        cast = await _column_cast(conn, schema, table, name)
        if where_eq[name] is None:
            predicates.append(sql.SQL("{} IS NULL").format(sql.Identifier(name)))
            continue
        predicates.append(sql.SQL("{} = %s::{}").format(sql.Identifier(name), cast))
        args.append(_type_value(where_eq[name], meta.columns[name].type_name))
    query = sql.SQL("SELECT {} FROM {} WHERE {} ORDER BY {} LIMIT %s").format(
        sql.SQL(", ").join(sql.Identifier(name) for name in selected),
        _table_ident(schema, table),
        sql.SQL(" AND ").join(predicates),
        sql.Identifier(meta.primary_key),
    )
    await conn.execute(
        "SELECT set_config('statement_timeout', %s, true)",
        (f"{config.limits.statement_timeout_ms}ms",),
    )
    cur = conn.cursor(row_factory=dict_row)
    await cur.execute(query, [*args, limit])
    return [dict(row) for row in await cur.fetchall()]
