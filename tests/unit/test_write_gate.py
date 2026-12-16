from __future__ import annotations

import asyncio

from handrail.pg.executor import (
    _WRITE_GATE_LOCK,
    acquire_target_write_gate,
    release_target_write_gate,
    set_write_enabled,
)


class Cursor:
    def __init__(self, row=(True,)):
        self.row = row

    async def fetchone(self):
        return self.row


class FakeConnection:
    def __init__(self, name: str, events: list[tuple[str, str]], fail_on: str | None = None):
        self.name = name
        self.events = events
        self.fail_on = fail_on

    async def execute(self, query: str, params=None):
        normalized = " ".join(query.split())
        self.events.append((self.name, normalized))
        if self.fail_on and self.fail_on in normalized:
            raise RuntimeError("simulated database failure")
        return Cursor()

    async def commit(self):
        self.events.append((self.name, "COMMIT"))

    async def rollback(self):
        self.events.append((self.name, "ROLLBACK"))


def test_write_gate_acquisition_uses_target_then_sidecar_lock_order():
    events: list[tuple[str, str]] = []
    target = FakeConnection("target", events)
    journal = FakeConnection("journal", events)

    asyncio.run(set_write_enabled(target, journal, False, "operator"))

    target_lock = events.index(("target", "SELECT pg_advisory_lock(%s)"))
    sidecar_lock = events.index(("journal", "SELECT pg_advisory_lock(%s)"))
    update = next(
        index for index, (name, query) in enumerate(events)
        if name == "journal" and query.startswith("UPDATE kill_switch")
    )
    sidecar_unlock = events.index(("journal", "SELECT pg_advisory_unlock(%s)"))
    target_unlock = events.index(("target", "SELECT pg_advisory_unlock(%s)"))
    assert target_lock < sidecar_lock < update < sidecar_unlock < target_unlock
    assert ("target", "COMMIT") in events
    assert ("journal", "COMMIT") in events


def test_write_gate_releases_target_lock_if_sidecar_lock_fails():
    events: list[tuple[str, str]] = []
    target = FakeConnection("target", events)
    journal = FakeConnection("journal", events, fail_on="pg_advisory_lock")

    try:
        asyncio.run(set_write_enabled(target, journal, False, "operator"))
    except RuntimeError as exc:
        assert "simulated database failure" in str(exc)
    else:
        raise AssertionError("expected simulated database failure")

    assert ("target", "SELECT pg_advisory_unlock(%s)") in events
    assert ("journal", "ROLLBACK") in events


def test_target_write_gate_uses_a_session_level_shared_lock():
    events: list[tuple[str, str]] = []
    target = FakeConnection("target", events)

    async def run():
        await acquire_target_write_gate(target)
        await release_target_write_gate(target)

    asyncio.run(run())

    assert events[0] == ("target", "SELECT pg_advisory_lock_shared(%s)")
    assert events[1] == ("target", "SELECT pg_advisory_unlock_shared(%s)")
    assert events[2] == ("target", "COMMIT")
    assert _WRITE_GATE_LOCK == 8_201_930_041
