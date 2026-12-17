"""Fail-closed catalog inspection for relations supported by v0.1."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any

from psycopg import AsyncConnection

from handrail.pg.identifiers import validate_identifier

SUPPORTED_TYPES = {
    "text",
    "varchar",
    "character varying",
    "integer",
    "int4",
    "bigint",
    "int8",
    "boolean",
    "bool",
    "numeric",
    "decimal",
    "timestamp with time zone",
    "timestamptz",
    "uuid",
}
PRIMARY_KEY_TYPES = {
    "text",
    "varchar",
    "character varying",
    "integer",
    "int4",
    "bigint",
    "int8",
    "uuid",
}


@dataclass(frozen=True)
class ColumnMeta:
    name: str
    type_name: str
    sql_type: str
    nullable: bool
    generated: bool
    identity: bool
    default_expr: str | None = None


@dataclass(frozen=True)
class TableMeta:
    schema: str
    table: str
    primary_key: str
    columns: dict[str, ColumnMeta]
    schema_fingerprint: str
    triggers: tuple[str, ...] = ()
    indexes: tuple[str, ...] = ()
    indexed_predicate_columns: tuple[str, ...] = ()


class UnsupportedRelation(ValueError):
    """The target relation cannot be safely handled by the v0.1 kernel."""


async def inspect_table(
    conn: AsyncConnection[Any],
    schema: str,
    table: str,
    *,
    allowed_triggers: tuple[str, ...] = (),
) -> TableMeta:
    validate_identifier(schema)
    validate_identifier(table)
    cur = await conn.execute(
        """SELECT c.column_name, c.data_type, c.udt_name, c.is_nullable,
                  c.is_generated, c.is_identity,
                  format_type(a.atttypid, a.atttypmod) AS sql_type,
                  tn.nspname AS type_schema,
                  pg_get_expr(ad.adbin, ad.adrelid) AS default_expr,
                  (SELECT cardinality(pk.conkey) FROM pg_constraint pk
                    WHERE pk.contype='p' AND pk.conrelid=rel.oid) AS pk_count,
                  (SELECT key_col.attname FROM pg_constraint pk
                    JOIN pg_attribute key_col ON key_col.attrelid=pk.conrelid
                     AND key_col.attnum=pk.conkey[1]
                    WHERE pk.contype='p' AND pk.conrelid=rel.oid) AS pk_column
             FROM information_schema.columns c
             JOIN pg_namespace ns ON ns.nspname=c.table_schema
             JOIN pg_class rel ON rel.relnamespace=ns.oid AND rel.relname=c.table_name
             JOIN pg_attribute a ON a.attrelid=rel.oid AND a.attname=c.column_name
             JOIN pg_type ty ON ty.oid=a.atttypid
             JOIN pg_namespace tn ON tn.oid=ty.typnamespace
             LEFT JOIN pg_attrdef ad ON ad.adrelid=a.attrelid AND ad.adnum=a.attnum
            WHERE c.table_schema=%s AND c.table_name=%s
            ORDER BY c.ordinal_position""",
        (schema, table),
    )
    rows = await cur.fetchall()
    if not rows:
        raise UnsupportedRelation("relation_missing_or_not_visible")

    # Reject views, partitioned parents, inheritance and rules: ordinary table rows only.
    kind_cur = await conn.execute(
        """SELECT c.relkind, c.relispartition,
                  EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhparent=c.oid OR i.inhrelid=c.oid) AS inherited,
                  EXISTS (SELECT 1 FROM pg_rewrite r WHERE r.ev_class=c.oid AND r.rulename <> '_RETURN') AS has_rules
             FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=%s AND c.relname=%s""",
        (schema, table),
    )
    kind = await kind_cur.fetchone()
    if not kind or kind[0] != "r" or kind[1] or kind[2] or kind[3]:
        raise UnsupportedRelation("relation_kind_unsupported")

    trigger_cur = await conn.execute(
        """SELECT t.tgname, t.tgenabled, pg_get_triggerdef(t.oid, true),
                  pg_get_functiondef(t.tgfoid)
             FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
             JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=%s AND c.relname=%s AND NOT t.tgisinternal""",
        (schema, table),
    )
    trigger_rows = await trigger_cur.fetchall()
    triggers = tuple(str(row[0]) for row in trigger_rows)
    if set(triggers) - set(allowed_triggers):
        raise UnsupportedRelation("user_trigger_present")

    fk_cur = await conn.execute(
        """SELECT con.conname
             FROM pg_constraint con
             JOIN pg_class child ON child.oid=con.conrelid
             JOIN pg_namespace child_ns ON child_ns.oid=child.relnamespace
             JOIN pg_class parent ON parent.oid=con.confrelid
             JOIN pg_namespace parent_ns ON parent_ns.oid=parent.relnamespace
            WHERE con.contype='f'
              AND ((child_ns.nspname=%s AND child.relname=%s)
                OR (parent_ns.nspname=%s AND parent.relname=%s))
              AND (con.confdeltype IN ('c','n','d')
                OR con.confupdtype IN ('c','n','d'))""",
        (schema, table, schema, table),
    )
    fk_rows = await fk_cur.fetchall()
    if fk_rows:
        raise UnsupportedRelation("foreign_key_action_unsupported")

    constraint_cur = await conn.execute(
        """SELECT con.conname, pg_get_constraintdef(con.oid, true)
             FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
             JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=%s AND c.relname=%s ORDER BY con.conname""",
        (schema, table),
    )
    constraints = await constraint_cur.fetchall()
    index_cur = await conn.execute(
        """SELECT indexdef FROM pg_indexes WHERE schemaname=%s AND tablename=%s ORDER BY indexname""",
        (schema, table),
    )
    indexes = tuple(str(row[0]) for row in await index_cur.fetchall())
    indexed_cur = await conn.execute(
        """SELECT DISTINCT a.attname
             FROM pg_index i
             JOIN pg_class tbl ON tbl.oid=i.indrelid
             JOIN pg_namespace n ON n.oid=tbl.relnamespace
             JOIN pg_class idx ON idx.oid=i.indexrelid
             JOIN pg_am am ON am.oid=idx.relam
             JOIN LATERAL unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum, position)
               ON k.position=1
             JOIN pg_attribute a ON a.attrelid=tbl.oid AND a.attnum=k.attnum
            WHERE n.nspname=%s AND tbl.relname=%s
              AND i.indisvalid AND i.indisready AND am.amname='btree'
              AND i.indpred IS NULL AND i.indexprs IS NULL""",
        (schema, table),
    )
    indexed_predicate_columns = tuple(sorted(str(row[0]) for row in await indexed_cur.fetchall()))

    rls_cur = await conn.execute(
        """SELECT c.relrowsecurity, c.relforcerowsecurity
             FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=%s AND c.relname=%s""",
        (schema, table),
    )
    rls = await rls_cur.fetchone()
    if rls and (rls[0] or rls[1]):
        raise UnsupportedRelation("row_level_security_enabled")

    first = rows[0]
    if first[9] != 1:
        raise UnsupportedRelation("single_column_primary_key_required")
    pk = first[10]
    columns: dict[str, ColumnMeta] = {}
    for row in rows:
        name, data_type, udt, nullable, generated, identity, sql_type, type_schema, default_expr = (
            row[:9]
        )
        typ = data_type.lower()
        if typ == "user-defined":
            typ = "enum" if await _is_enum(conn, type_schema, udt) else "unsupported"
        if typ not in SUPPORTED_TYPES and typ != "enum":
            raise UnsupportedRelation(f"column_type_unsupported:{name}")
        columns[name] = ColumnMeta(
            name,
            typ,
            sql_type,
            nullable == "YES",
            generated != "NEVER",
            identity == "YES",
            default_expr,
        )
    if columns[pk].type_name not in PRIMARY_KEY_TYPES:
        raise UnsupportedRelation("primary_key_type_unsupported")
    enum_labels: dict[str, tuple[str, ...]] = {}
    for column in columns.values():
        if column.type_name == "enum":
            enum_cur = await conn.execute(
                """SELECT e.enumlabel FROM pg_attribute a
                   JOIN pg_class c ON c.oid=a.attrelid
                   JOIN pg_namespace n ON n.oid=c.relnamespace
                   JOIN pg_enum e ON e.enumtypid=a.atttypid
                  WHERE n.nspname=%s AND c.relname=%s AND a.attname=%s
                  ORDER BY e.enumsortorder""",
                (schema, table, column.name),
            )
            enum_labels[column.name] = tuple(str(item[0]) for item in await enum_cur.fetchall())

    fingerprint_data = {
        "schema": schema,
        "table": table,
        "primary_key": pk,
        "triggers": [
            {"name": row[0], "enabled": row[1], "definition": row[2], "function": row[3]}
            for row in sorted(trigger_rows, key=lambda item: item[0])
        ],
        "constraints": sorted((row[0], row[1]) for row in constraints),
        "indexes": indexes,
        "indexed_predicate_columns": indexed_predicate_columns,
        "row_level_security": bool(rls and (rls[0] or rls[1])),
        "columns": [
            {
                "name": c.name,
                "type": c.type_name,
                "sql_type": c.sql_type,
                "nullable": c.nullable,
                "generated": c.generated,
                "identity": c.identity,
                "default": c.default_expr,
                "enum_labels": enum_labels.get(c.name, ()),
            }
            for c in columns.values()
        ],
    }
    fp = hashlib.sha256(
        json.dumps(fingerprint_data, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return TableMeta(schema, table, pk, columns, fp, triggers, indexes, indexed_predicate_columns)


async def _is_enum(conn: AsyncConnection[Any], schema: str, type_name: str) -> bool:
    cur = await conn.execute(
        """SELECT EXISTS (
             SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
              WHERE n.nspname=%s AND t.typname=%s AND t.typtype='e')""",
        (schema, type_name),
    )
    row = await cur.fetchone()
    return bool(row and row[0])
