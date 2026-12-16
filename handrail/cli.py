"""Operator CLI for setup, migration, status, and the emergency write switch."""

from __future__ import annotations

import argparse
import asyncio
import json
import shutil
import sys
from pathlib import Path

from psycopg import AsyncConnection

from handrail.config import load_config
from handrail.core.canonical import canonical_json
from handrail.pg.roles import audit_target_roles
from handrail.services.backend import _database_dsn, _named_dsn

WRITE_GATE_LOCK = 8_201_930_041


async def _migrate(config_path: str) -> None:
    config = load_config(config_path)
    dsn = _named_dsn(config, config.database.migration_dsn_env)
    migration_dir = Path(__file__).parent / "migrations"
    async with await AsyncConnection.connect(dsn) as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_lock(%s)", (731_928_411,))
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS handrail_schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
            )
            for path in sorted(migration_dir.glob("*.sql")):
                version = path.stem
                cur = await conn.execute(
                    "SELECT 1 FROM handrail_schema_migrations WHERE version=%s", (version,)
                )
                if await cur.fetchone():
                    continue
                for statement in path.read_text(encoding="utf-8").split(";"):
                    if statement.strip():
                        await conn.execute(statement)
                await conn.execute(
                    "INSERT INTO handrail_schema_migrations(version) VALUES (%s)", (version,)
                )
    print("Handrail sidecar migrations applied.")


async def _kill_switch(config_path: str, state: str) -> None:
    config = load_config(config_path)
    dsn = _named_dsn(config, config.database.operator_dsn_env)
    enabled = state == "off"  # switch on means stop all writes
    async with await AsyncConnection.connect(dsn) as conn:
        locked = False
        try:
            await conn.execute("SELECT pg_advisory_lock(%s)", (WRITE_GATE_LOCK,))
            locked = True
            await conn.commit()
            await conn.execute(
                "UPDATE kill_switch SET enabled=%s,changed_by=%s,changed_at=now() WHERE singleton=true",
                (enabled, "handrail-cli"),
            )
            await conn.commit()
        finally:
            if locked:
                await conn.execute("SELECT pg_advisory_unlock(%s)", (WRITE_GATE_LOCK,))
                await conn.commit()
    print("Writes disabled." if not enabled else "Database write gate enabled.")
    if enabled and not config.writes_enabled:
        print("The configuration writes_enabled=false still blocks execution.")


async def _status(config_path: str) -> None:
    config = load_config(config_path)
    dsn = _database_dsn(config, target=False)
    async with await AsyncConnection.connect(dsn) as conn:
        async with conn.transaction():
            cur = await conn.execute(
                "SELECT enabled,changed_by,changed_at FROM kill_switch WHERE singleton=true"
            )
            switch = await cur.fetchone()
            if switch is None:
                raise RuntimeError("sidecar migration is missing")
            switch_row = switch
            cur = await conn.execute(
                "SELECT state,count(*) FROM proposals GROUP BY state ORDER BY state"
            )
            states = {row[0]: row[1] for row in await cur.fetchall()}
            cur = await conn.execute("SELECT count(*) FROM outbox WHERE delivered_at IS NULL")
            pending_row = await cur.fetchone()
            if pending_row is None:
                raise RuntimeError("pending outbox count query returned no row")
            pending = pending_row[0]
    print(
        json.dumps(
            {
                "config_writes_enabled": config.writes_enabled,
                "database_write_gate_enabled": switch_row[0],
                "effective_writes_enabled": bool(config.writes_enabled and switch_row[0]),
                "switch_changed_by": switch_row[1],
                "switch_changed_at": switch_row[2].isoformat() if switch_row[2] else None,
                "proposals_by_state": states,
                "pending_outbox": pending,
            },
            indent=2,
        )
    )


async def _verify_audit(config_path: str) -> None:
    config = load_config(config_path)
    dsn = _database_dsn(config, target=False)
    async with await AsyncConnection.connect(dsn) as conn:
        cur = await conn.execute(
            "SELECT proposal_id,kind,payload,prev_hash,hash FROM events ORDER BY seq"
        )
        rows = await cur.fetchall()
    previous: bytes | None = None
    for seq, row in enumerate(rows, 1):
        proposal_id, kind, payload, stored_prev, stored_hash = row
        if (bytes(stored_prev) if stored_prev is not None else None) != previous:
            raise RuntimeError(f"audit chain broken before event {seq}")
        body = canonical_json({"proposal_id": str(proposal_id), "kind": kind, "payload": payload})
        import hashlib

        current = hashlib.sha256((previous or b"") + body).digest()
        if current != bytes(stored_hash):
            raise RuntimeError(f"audit chain hash mismatch at event {seq}")
        previous = current
    print(f"Audit chain verified ({len(rows)} events).")


async def _doctor(config_path: str) -> None:
    config = load_config(config_path)
    target_dsn = _database_dsn(config, target=True)
    store_dsn = _database_dsn(config, target=False)
    errors: list[str] = []
    async with await AsyncConnection.connect(target_dsn) as target:
        async with target.transaction():
            errors.extend(await audit_target_roles(target, config))
            cur = await target.execute(
                "SELECT current_setting('server_version_num')::integer, to_regprocedure('pg_catalog.pg_xact_status(xid8)') IS NOT NULL"
            )
            server = await cur.fetchone()
            if server is None or server[0] < 170_000 or not server[1]:
                errors.append("postgresql_pg_xact_status_xid8_required")
    async with await AsyncConnection.connect(store_dsn) as store:
        async with store.transaction():
            cur = await store.execute(
                "SELECT to_regclass('proposals') IS NOT NULL AND to_regclass('events') IS NOT NULL AND to_regclass('kill_switch') IS NOT NULL"
            )
            row = await cur.fetchone()
            if not row or not row[0]:
                errors.append("sidecar_migrations_missing")
    if errors:
        print("Preflight failed")
        for error in errors:
            print(f"- {error}")
        raise SystemExit(1)
    print("Preflight passed. Target roles, PostgreSQL recovery support, and sidecar schema are ready.")


def _permissions(config_path: str) -> None:
    config = load_config(config_path)

    def quote(name: str) -> str:
        return '"' + name.replace('"', '""') + '"'

    print("-- Target PostgreSQL grants")
    for qualified, policy in sorted(config.tables.items()):
        schema, table = qualified.split(".", 1)
        relation = f"{quote(schema)}.{quote(table)}"
        print(f"GRANT USAGE ON SCHEMA {quote(schema)} TO {quote(config.database.reader_role)};")
        print(f"GRANT SELECT ON TABLE {relation} TO {quote(config.database.reader_role)};")
        print(f"GRANT USAGE ON SCHEMA {quote(schema)} TO {quote(config.database.writer_role)};")
        print(f"GRANT SELECT ON TABLE {relation} TO {quote(config.database.writer_role)};")
        columns = ", ".join(quote(column) for column in sorted(policy.writable))
        print(
            f"GRANT UPDATE ({columns}) ON TABLE {relation} TO {quote(config.database.writer_role)};"
        )
    print(
        f"GRANT {quote(config.database.reader_role)}, {quote(config.database.writer_role)} "
        f"TO {quote(config.database.application_role)};"
    )
    print(f"ALTER ROLE {quote(config.database.application_role)} NOINHERIT;")
    print("\n-- Sidecar runtime grants (apply after migrations, as migration owner)")
    role = quote(config.database.application_role)
    sidecar_role = quote("handrail_sidecar_runtime")
    print(f"CREATE ROLE {sidecar_role} NOLOGIN NOINHERIT;")
    for table, privileges in (
        ("proposals", "SELECT, INSERT"),
        ("proposal_rows", "SELECT, INSERT"),
        ("approvals", "SELECT, INSERT"),
        ("events", "SELECT, INSERT"),
        ("executions", "SELECT, INSERT"),
        ("outbox", "SELECT, INSERT"),
        ("kill_switch", "SELECT"),
    ):
        print(f"GRANT {privileges} ON TABLE {quote(table)} TO {sidecar_role};")
    print(
        f"GRANT UPDATE (state, version, slack_channel_id, slack_message_ts) ON TABLE proposals TO {sidecar_role};"
    )
    print(f"GRANT UPDATE (status) ON TABLE executions TO {sidecar_role};")
    print(
        f"GRANT UPDATE (attempts, available_at, lease_until, delivered_at, last_error) ON TABLE outbox TO {sidecar_role};"
    )
    print(
        "GRANT USAGE, SELECT ON SEQUENCE "
        f"{quote('approvals_id_seq')}, {quote('events_seq')}, {quote('outbox_id_seq')} TO {sidecar_role};"
    )
    print(f"GRANT {sidecar_role} TO {role};")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="handrail")
    parser.add_argument("--config", default="handrail.yaml")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init", help="copy the example configuration to handrail.yaml")
    sub.add_parser("migrate", help="apply numbered sidecar migrations")
    sub.add_parser("status", help="show proposal counts and the effective write gate")
    sub.add_parser("verify-audit", help="verify the sidecar event hash chain")
    sub.add_parser("doctor", help="check database roles, version, and sidecar migrations")
    sub.add_parser("permissions", help="print SQL grants for configured roles and tables")
    serve = sub.add_parser("serve", help="run MCP, Slack Socket Mode, and the worker")
    serve.add_argument("--transport", choices=("stdio", "http"), default="http")
    switch = sub.add_parser("kill-switch", help="on disables writes; off opens the DB gate")
    switch.add_argument("state", choices=("on", "off"))
    return parser


async def _main(args: argparse.Namespace) -> None:
    if args.command == "init":
        target = Path(args.config)
        if target.exists():
            raise FileExistsError(f"refusing to overwrite {target}")
        shutil.copyfile(Path(__file__).parent / "config.example.yaml", target)
        print(
            f"Created {target}. Configure the environment variables and table policy before serving."
        )
    elif args.command == "migrate":
        await _migrate(args.config)
    elif args.command == "status":
        await _status(args.config)
    elif args.command == "verify-audit":
        await _verify_audit(args.config)
    elif args.command == "doctor":
        await _doctor(args.config)
    elif args.command == "permissions":
        _permissions(args.config)
    elif args.command == "kill-switch":
        await _kill_switch(args.config, args.state)
    elif args.command == "serve":
        from handrail.app import serve_http, serve_stdio

        if args.transport == "stdio":
            await serve_stdio(args.config)
        else:
            await serve_http(args.config)


def main() -> None:
    args = _parser().parse_args()
    try:
        asyncio.run(_main(args))
    except KeyboardInterrupt:
        print("Handrail stopped.")
    except Exception as exc:
        print(f"handrail: {type(exc).__name__}: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc


if __name__ == "__main__":
    main()
