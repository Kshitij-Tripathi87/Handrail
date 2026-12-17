from __future__ import annotations

import asyncio
from uuid import uuid4

import pytest

from handrail.store.repository import (
    IdempotencyKeyReuse,
    ProposalStore,
    proposal_request_digest,
)


class Cursor:
    def __init__(self, row=None, rowcount=0):
        self.row = row
        self.rowcount = rowcount

    async def fetchone(self):
        return self.row


class FakeConnection:
    def __init__(self, *, row=None, rowcount=1):
        self.row = row
        self.rowcount = rowcount
        self.calls = []

    async def execute(self, query, params=None):
        query = " ".join(query.split())
        self.calls.append((query, params))
        if query.startswith("UPDATE proposals SET state=%s"):
            return Cursor(rowcount=self.rowcount)
        if query.startswith("SELECT id,state,diff_digest,request_digest"):
            return Cursor(self.row)
        if query.startswith("SELECT hash FROM events"):
            return Cursor(None)
        return Cursor()


class CancelConnection(FakeConnection):
    def __init__(self, row, *, updated=True):
        super().__init__(row=row)
        self.updated = updated

    async def execute(self, query, params=None):
        query = " ".join(query.split())
        self.calls.append((query, params))
        if query.startswith("SELECT state,agent_id FROM proposals"):
            return Cursor(self.row)
        if query.startswith("UPDATE proposals SET state='cancelled'"):
            return Cursor(("cancelled",) if self.updated else None)
        if query.startswith("SELECT hash FROM events"):
            return Cursor(None)
        return Cursor()


class Cipher:
    pass


def test_request_digest_is_stable_and_binds_all_proposal_intent():
    args = {
        "table": "public.subscriptions",
        "set_values": {"status": "active", "seat_limit": 10},
        "where_eq": {"id": 7},
        "reason": "Correct support fix",
        "ticket_ref": "CASE-4",
    }
    original = proposal_request_digest(**args)
    reordered = proposal_request_digest(
        **{
            **args,
            "set_values": {"seat_limit": 10, "status": "active"},
            "where_eq": {"id": 7},
        }
    )
    assert original == reordered
    for key, value in (("reason", "Different reason"), ("ticket_ref", "CASE-5")):
        assert proposal_request_digest(**{**args, key: value}) != original


def test_idempotency_replay_requires_same_canonical_request():
    request = "a" * 64
    conn = FakeConnection(row=(uuid4(), "awaiting_approval", "b" * 64, request))
    store = ProposalStore(conn, Cipher())

    async def run():
        replay = await store.find_idempotent("agent-1", "request-1", request)
        assert replay is not None
        assert replay["replayed"] is True
        with pytest.raises(IdempotencyKeyReuse, match="different_request"):
            await store.find_idempotent("agent-1", "request-1", "c" * 64)

    asyncio.run(run())


def test_terminal_transition_supports_undo_conflict_only_from_undo_requested():
    proposal_id = uuid4()
    conn = FakeConnection(rowcount=1)
    store = ProposalStore(conn, Cipher())

    async def run():
        changed = await store.transition_terminal(
            proposal_id,
            "undo_conflicted",
            "undo_conflict:7:status",
            operation="undo",
        )
        assert changed is True

    asyncio.run(run())
    update = next(call for call in conn.calls if call[0].startswith("UPDATE proposals"))
    assert update[1] == ("undo_conflicted", proposal_id, ["undo_requested"])
    event_insert = next(call for call in conn.calls if call[0].startswith("INSERT INTO events"))
    assert event_insert[1][1] == "undo.conflicted"


def test_terminal_transition_does_not_append_event_if_state_already_changed():
    conn = FakeConnection(rowcount=0)
    store = ProposalStore(conn, Cipher())

    async def run():
        changed = await store.transition_terminal(uuid4(), "undo_conflicted", "conflict")
        assert changed is False

    asyncio.run(run())
    assert not any(call[0].startswith("INSERT INTO events") for call in conn.calls)


def test_agent_can_cancel_own_waiting_proposal_and_replay_is_idempotent():
    proposal_id = uuid4()
    conn = CancelConnection(("awaiting_approval", "agent-1"))
    store = ProposalStore(conn, Cipher())

    async def run():
        assert await store.cancel_agent_proposal(proposal_id, "agent-1") == "cancelled"
        conn.row = ("cancelled", "agent-1")
        assert await store.cancel_agent_proposal(proposal_id, "agent-1") == "cancelled"

    asyncio.run(run())
    assert any(call[0].startswith("INSERT INTO events") for call in conn.calls)


def test_agent_cannot_cancel_another_agent_or_executing_proposal():
    proposal_id = uuid4()
    async def run():
        with pytest.raises(LookupError, match="proposal_not_found"):
            await ProposalStore(CancelConnection(("awaiting_approval", "agent-2")), Cipher()).cancel_agent_proposal(
                proposal_id, "agent-1"
            )
        with pytest.raises(ValueError, match="proposal_not_cancellable"):
            await ProposalStore(CancelConnection(("executing", "agent-1")), Cipher()).cancel_agent_proposal(
                proposal_id, "agent-1"
            )

    asyncio.run(run())
