from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

from handrail.config import HandrailConfig
from handrail.services import worker as worker_module
from handrail.services.worker import HandrailWorker


class Cursor:
    async def fetchone(self):
        return None


class Connection:
    def __init__(self):
        self.role_set = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    def transaction(self):
        return self

    async def execute(self, *_args):
        self.role_set = True
        return Cursor()


class Connections:
    @classmethod
    async def connect(cls, _dsn):
        return Connection()


class Store:
    def __init__(self, *_args):
        pass

    async def load_proposal(self, _proposal_id):
        return {
            "id": uuid4(),
            "state": "approved",
            "target_schema": "public",
            "target_table": "removed_table",
            "set_values": {"status": "active"},
            "where_eq": {"id": 1},
            "reason": "test proposal",
            "ticket_ref": None,
            "idempotency_key": "key",
            "schema_fp": "schema",
            "policy_version": "policy",
            "diff_digest": "0" * 64,
        }

    async def load_rows(self, _proposal_id):
        return [
            {
                "pk": 1,
                "before": {"id": 1, "status": "pending"},
                "after": {"id": 1, "status": "active"},
            }
        ]


def test_operation_loader_does_not_index_removed_table_policy(monkeypatch):
    config = HandrailConfig.model_validate(
        {
            "slack": {
                "workspace_id": "T1",
                "channel_id": "C1",
                "approver_user_ids": ["U1", "U2"],
            },
            "tables": {
                "public.other_table": {"writable": ["status"], "where_columns": ["id"]}
            },
        }
    )
    backend = SimpleNamespace(store_dsn="store", target_dsn="target", cipher=object())
    monkeypatch.setattr(worker_module, "AsyncConnection", Connections)
    monkeypatch.setattr(worker_module, "ProposalStore", Store)

    async def inspect_table(*_args, **_kwargs):
        return SimpleNamespace(primary_key="id")

    import handrail.pg.catalog

    monkeypatch.setattr(handrail.pg.catalog, "inspect_table", inspect_table)
    worker = HandrailWorker(config, backend)
    proposal, preview, item, actor = asyncio.run(
        worker._load_operation(uuid4(), allowed_triggers=())
    )

    assert proposal.table == "public.removed_table"
    assert preview.pk_column == "id"
    assert item["state"] == "approved"
    assert actor is None



def test_reconcile_sends_undo_conflict_notification_for_aborted_undo(monkeypatch):
    from types import SimpleNamespace

    from handrail.services import worker as worker_module

    proposal_id = uuid4()
    notifications = []

    class RecordingStore:
        def __init__(self, *_args):
            pass

        async def enqueue_notification(self, received_id, kind):
            notifications.append((received_id, kind))

    async def reconcile_all(_target, _journal):
        return [SimpleNamespace(proposal_id=proposal_id, kind="undo", status="aborted")]

    config = HandrailConfig.model_validate(
        {
            "slack": {
                "workspace_id": "T1",
                "channel_id": "C1",
                "approver_user_ids": ["U1", "U2"],
            },
            "tables": {
                "public.subscriptions": {"writable": ["status"], "where_columns": ["id"]}
            },
        }
    )
    backend = SimpleNamespace(
        target_dsn="target", store_dsn="store", cipher=object()
    )
    monkeypatch.setattr(worker_module, "AsyncConnection", Connections)
    monkeypatch.setattr(worker_module, "ProposalStore", RecordingStore)
    monkeypatch.setattr(worker_module, "reconcile_all", reconcile_all)

    worker = HandrailWorker(config, backend)
    asyncio.run(worker.reconcile_once())

    assert notifications == [(proposal_id, "undo_conflict_message")]
