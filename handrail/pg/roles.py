"""Verify target role identity and effective table/column privileges."""

from __future__ import annotations

from typing import Any

from psycopg import AsyncConnection

from handrail.config import HandrailConfig


async def audit_target_roles(conn: AsyncConnection[Any], config: HandrailConfig) -> list[str]:
    """Return privilege failures for the configured target runtime and role grants."""
    errors: list[str] = []
    db = config.database
    cur = await conn.execute(
        """SELECT session_user, login.rolsuper, login.rolinherit, login.rolbypassrls,
                  login.rolcreatedb, login.rolcreaterole, login.rolcanlogin,
                  reader.rolsuper, reader.rolbypassrls, reader.rolinherit, reader.rolcanlogin,
                  writer.rolsuper, writer.rolbypassrls, writer.rolinherit, writer.rolcanlogin,
                  pg_has_role(session_user, reader.oid, 'SET'),
                  pg_has_role(session_user, writer.oid, 'SET'),
                  EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles granted ON granted.oid=m.roleid
                           WHERE m.member=writer.oid AND (granted.rolsuper OR granted.rolbypassrls
                             OR granted.rolcreaterole OR granted.rolcreatedb)),
                  EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles granted ON granted.oid=m.roleid
                           WHERE m.member=reader.oid AND (granted.rolsuper OR granted.rolbypassrls
                             OR granted.rolcreaterole OR granted.rolcreatedb))
             FROM pg_roles login
             JOIN pg_roles reader ON reader.rolname=%s
             JOIN pg_roles writer ON writer.rolname=%s
            WHERE login.rolname=session_user""",
        (db.reader_role, db.writer_role),
    )
    role = await cur.fetchone()
    if role is None:
        return ["configured_database_roles_missing"]
    if role[0] != db.application_role:
        errors.append("target_dsn_user_must_be_application_role")
    if role[1] or role[2] or role[3] or role[4] or role[5] or not role[6]:
        errors.append("application_role_must_be_login_noinherit_nonprivileged")
    if role[7] or role[8] or role[9] or role[10]:
        errors.append("reader_role_must_be_nologin_noinherit_nonprivileged")
    if role[11] or role[12] or role[13] or role[14]:
        errors.append("writer_role_must_be_nologin_noinherit_nonprivileged")
    if not role[15] or not role[16]:
        errors.append("application_role_must_have_set_membership_for_reader_and_writer")
    if role[17]:
        errors.append("writer_role_has_privileged_role_membership")
    if role[18]:
        errors.append("reader_role_has_privileged_role_membership")

    for qualified, policy in sorted(config.tables.items()):
        schema, table = qualified.split(".", 1)
        relation = f'"{schema}"."{table}"'
        owner_cur = await conn.execute(
            """SELECT c.relowner=r.oid FROM pg_class c
                 JOIN pg_namespace n ON n.oid=c.relnamespace
                 CROSS JOIN pg_roles r
                WHERE n.nspname=%s AND c.relname=%s AND r.rolname=session_user""",
            (schema, table),
        )
        owner = await owner_cur.fetchone()
        if owner is None or owner[0]:
            errors.append(f"target_table_not_owned_by_runtime:{qualified}")
        schema_cur = await conn.execute(
            "SELECT has_schema_privilege(%s,%s,'CREATE')",
            (db.writer_role, schema),
        )
        schema_priv = await schema_cur.fetchone()
        if schema_priv and schema_priv[0]:
            errors.append(f"writer_role_must_not_create_in_schema:{qualified}")

        privileges_cur = await conn.execute(
            """SELECT has_table_privilege(%s,%s,'SELECT'),
                      has_table_privilege(%s,%s,'SELECT'),
                      has_table_privilege(%s,%s,'UPDATE'),
                      has_table_privilege(%s,%s,'DELETE'),
                      has_table_privilege(%s,%s,'INSERT'),
                      has_table_privilege(%s,%s,'TRUNCATE'),
                      has_table_privilege(%s,%s,'TRIGGER'),
                      has_table_privilege(%s,%s,'UPDATE'),
                      has_table_privilege(%s,%s,'DELETE')""",
            (
                db.reader_role, relation,
                db.writer_role, relation,
                db.writer_role, relation,
                db.writer_role, relation,
                db.writer_role, relation,
                db.writer_role, relation,
                db.writer_role, relation,
                db.reader_role, relation,
                db.reader_role, relation,
            ),
        )
        privileges = await privileges_cur.fetchone()
        if privileges is None or not privileges[0]:
            errors.append(f"reader_role_requires_select:{qualified}")
        if privileges is None or not privileges[1]:
            errors.append(f"writer_role_requires_select:{qualified}")
        if privileges and any(privileges[index] for index in (2, 3, 4, 5, 6)):
            errors.append(f"writer_role_has_table_wide_mutation_privilege:{qualified}")
        if privileges and (privileges[7] or privileges[8]):
            errors.append(f"reader_role_has_write_privilege:{qualified}")

        column_cur = await conn.execute(
            """SELECT a.attname FROM pg_attribute a
                 JOIN pg_class c ON c.oid=a.attrelid
                 JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname=%s AND c.relname=%s
                  AND a.attnum>0 AND NOT a.attisdropped""",
            (schema, table),
        )
        columns = {str(row[0]) for row in await column_cur.fetchall()}
        if not set(policy.writable).issubset(columns):
            errors.append(f"configured_writable_column_missing:{qualified}")
        for column in columns:
            column_cur = await conn.execute(
                """SELECT has_column_privilege(%s,%s,%s,'UPDATE'),
                          has_column_privilege(%s,%s,%s,'UPDATE')""",
                (db.writer_role, relation, column, db.reader_role, relation, column),
            )
            column_priv = await column_cur.fetchone()
            if column_priv is None:
                errors.append(f"column_privilege_check_failed:{qualified}.{column}")
            elif column_priv[0] and column not in policy.writable:
                errors.append(f"writer_column_update_not_allowlisted:{qualified}.{column}")
            elif column in policy.writable and not column_priv[0]:
                errors.append(f"writer_column_update_missing:{qualified}.{column}")
            if column_priv and column_priv[1]:
                errors.append(f"reader_column_update_privilege:{qualified}.{column}")
    return errors
