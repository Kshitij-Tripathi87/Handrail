"""Async sidecar persistence for proposals, approvals, receipts, and audit events."""

from __future__ import annotations

import base64
import hashlib
import json
from datetime import UTC
from typing import Any
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

from handrail.core.canonical import digest, normalize
from handrail.crypto.envelope import EncryptedValue, LocalKeyProvider


def _canonical_json(value: Any) -> bytes:
    return json.dumps(
        normalize(value), sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode()


class IdempotencyKeyReuse(ValueError):
    """An agent reused an idempotency key for a different requested operation."""


def proposal_request_digest(
    *,
    table: str,
    set_values: dict[str, Any],
    where_eq: dict[str, Any],
    reason: str,
    ticket_ref: str | None,
) -> str:
    """Digest the canonical user request, independent of preview/database state."""
    return digest(
        {
            "table": table,
            "set_values": set_values,
            "where_eq": where_eq,
            "reason": reason,
            "ticket_ref": ticket_ref,
        }
    )


class ProposalStore:
    def __init__(self, conn: AsyncConnection[Any], cipher: LocalKeyProvider) -> None:
        self.conn = conn
        self.cipher = cipher

    async def record_proposal(self, proposal: dict[str, Any], rows: list[dict[str, Any]]) -> None:
        await self.conn.execute(
            """INSERT INTO proposals
               (id,state,agent_id,requester,idempotency_key,target_schema,target_table,
                set_values,where_eq,reason,ticket_ref,schema_fp,policy_version,diff_digest,
                request_digest,expires_at)
               VALUES (%(id)s,'awaiting_approval',%(agent_id)s,%(requester)s,%(idempotency_key)s,
                       %(target_schema)s,%(target_table)s,%(set_values)s,%(where_eq)s,%(reason)s,
                       %(ticket_ref)s,%(schema_fp)s,%(policy_version)s,%(diff_digest)s,
                       %(request_digest)s,%(expires_at)s)""",
            {
                **proposal,
                "set_values": Jsonb(proposal["set_values"]),
                "where_eq": Jsonb(proposal["where_eq"]),
            },
        )
        for index, row in enumerate(rows):
            aad = f"handrail:proposal:{proposal['id']}:row:{index}".encode()
            snapshot = self.cipher.encrypt(
                _canonical_json({"pk": row["pk"], "before": row["before"], "after": row["after"]}),
                aad=aad,
            )
            await self.conn.execute(
                """INSERT INTO proposal_rows
                   (proposal_id,row_number,row_hash,snapshot_nonce,snapshot_ciphertext,snapshot_key_id)
                   VALUES (%s,%s,%s,%s,%s,%s)""",
                (
                    proposal["id"],
                    index,
                    bytes.fromhex(row["row_hash"]),
                    base64.b64decode(snapshot.nonce),
                    base64.b64decode(snapshot.ciphertext),
                    snapshot.key_id,
                ),
            )
        await self.append_event(
            UUID(str(proposal["id"])),
            "proposal.previewed",
            {
                "agent_id": proposal["agent_id"],
                "diff_digest": proposal["diff_digest"],
                "row_count": len(rows),
                "policy_version": proposal["policy_version"],
            },
        )
        await self.conn.execute(
            "INSERT INTO outbox(proposal_id,kind,payload) VALUES (%s,'approval_message',%s)",
            (proposal["id"], Jsonb({"diff_digest": proposal["diff_digest"]})),
        )

    async def append_event(self, proposal_id: UUID, kind: str, payload: dict[str, Any]) -> str:
        # Serialize chain writers so concurrent proposals cannot fork the chain.
        await self.conn.execute("SELECT pg_advisory_xact_lock(731928411)")
        cur = await self.conn.execute("SELECT hash FROM events ORDER BY seq DESC LIMIT 1")
        last = await cur.fetchone()
        previous = bytes(last[0]) if last else None
        body = _canonical_json({"proposal_id": str(proposal_id), "kind": kind, "payload": payload})
        digest = hashlib.sha256((previous or b"") + body).digest()
        await self.conn.execute(
            "INSERT INTO events(proposal_id,kind,payload,prev_hash,hash) VALUES (%s,%s,%s,%s,%s)",
            (proposal_id, kind, Jsonb(payload), previous, digest),
        )
        return digest.hex()

    async def load_rows(self, proposal_id: UUID) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """SELECT row_number,row_hash,snapshot_nonce,snapshot_ciphertext,snapshot_key_id
                 FROM proposal_rows WHERE proposal_id=%s ORDER BY row_number""",
            (proposal_id,),
        )
        result: list[dict[str, Any]] = []
        for row_number, row_hash, nonce, ciphertext, key_id in await cur.fetchall():
            encrypted = EncryptedValue(
                base64.b64encode(bytes(nonce)).decode(),
                base64.b64encode(bytes(ciphertext)).decode(),
                key_id,
            )
            aad = f"handrail:proposal:{proposal_id}:row:{row_number}".encode()
            raw = self.cipher.decrypt(encrypted, aad=aad)
            decoded = json.loads(raw)
            result.append(
                {
                    "row_hash": bytes(row_hash).hex(),
                    "pk": _denormalize(decoded["pk"]),
                    "before": _denormalize(decoded["before"]),
                    "after": _denormalize(decoded["after"]),
                }
            )
        return result

    async def record_approval(
        self,
        proposal_id: UUID,
        approver_id: str,
        diff_digest: str,
        decision: str,
        action_id: str,
    ) -> str:
        if decision not in {"approved", "rejected"}:
            raise ValueError("decision must be approved or rejected")
        proposal_cur = await self.conn.execute(
            "SELECT state,diff_digest,expires_at,requester FROM proposals WHERE id=%s FOR UPDATE",
            (proposal_id,),
        )
        proposal = await proposal_cur.fetchone()
        if not proposal:
            raise ValueError("proposal_not_found")
        state, expected_digest, expires_at, requester = proposal
        prior = await self.conn.execute(
            "SELECT 1 FROM approvals WHERE platform_action_id=%s", (action_id,)
        )
        if await prior.fetchone():
            return str(state)
        if state != "awaiting_approval":
            raise ValueError("proposal_not_awaiting_approval")
        if diff_digest != expected_digest:
            raise ValueError("approval_preview_digest_mismatch")
        from datetime import datetime

        if expires_at <= datetime.now(UTC):
            await self.conn.execute(
                "UPDATE proposals SET state='expired',version=version+1 WHERE id=%s",
                (proposal_id,),
            )
            await self.append_event(proposal_id, "proposal.expired", {})
            await self.enqueue_notification(proposal_id, "expired_message")
            return "expired"
        if requester == approver_id:
            raise ValueError("requester_cannot_approve")
        prior_decision = await self.conn.execute(
            "SELECT decision FROM approvals WHERE proposal_id=%s AND approver_id=%s AND approval_kind='apply'",
            (proposal_id, approver_id),
        )
        existing_decision = await prior_decision.fetchone()
        if existing_decision:
            return str(state)
        await self.conn.execute(
            """INSERT INTO approvals(proposal_id,approver_id,diff_digest,decision,platform,platform_action_id)
               VALUES (%s,%s,%s,%s,'slack',%s)""",
            (proposal_id, approver_id, diff_digest, decision, action_id),
        )
        await self.append_event(
            proposal_id,
            f"approval.{decision}",
            {
                "approver_id": approver_id,
                "diff_digest": diff_digest,
            },
        )
        if decision == "rejected":
            await self.conn.execute(
                "UPDATE proposals SET state='rejected',version=version+1 WHERE id=%s",
                (proposal_id,),
            )
            await self.enqueue_notification(proposal_id, "rejected_message")
            return "rejected"
        approvals_cur = await self.conn.execute(
            """SELECT count(DISTINCT approver_id) FROM approvals
                 WHERE proposal_id=%s AND decision='approved' AND diff_digest=%s""",
            (proposal_id, diff_digest),
        )
        approval_row = await approvals_cur.fetchone()
        if approval_row is None:
            raise RuntimeError("approval count query returned no row")
        approvals = approval_row[0]
        if approvals >= 2:
            await self.conn.execute(
                "UPDATE proposals SET state='approved',version=version+1 WHERE id=%s",
                (proposal_id,),
            )
            await self.append_event(
                proposal_id,
                "proposal.approved",
                {
                    "approver_count": approvals,
                    "diff_digest": diff_digest,
                },
            )
            return "approved"
        return "awaiting_approval"

    async def get_agent_proposal(self, proposal_id: UUID, agent_id: str) -> dict[str, Any]:
        cur = await self.conn.execute(
            """SELECT id,state,target_schema,target_table,diff_digest,created_at,expires_at
                 FROM proposals WHERE id=%s AND agent_id=%s""",
            (proposal_id, agent_id),
        )
        row = await cur.fetchone()
        if not row:
            raise LookupError("proposal_not_found")
        return {
            "proposal_id": str(row[0]),
            "state": row[1],
            "table": f"{row[2]}.{row[3]}",
            "diff_digest": row[4],
            "created_at": row[5].isoformat(),
            "expires_at": row[6].isoformat(),
        }

    async def cancel_agent_proposal(self, proposal_id: UUID, agent_id: str) -> str:
        """Cancel an agent-owned proposal before the worker claims execution."""
        cur = await self.conn.execute(
            "SELECT state,agent_id FROM proposals WHERE id=%s FOR UPDATE", (proposal_id,)
        )
        row = await cur.fetchone()
        if not row or row[1] != agent_id:
            raise LookupError("proposal_not_found")
        state = str(row[0])
        if state == "cancelled":
            return state
        eligible = ["proposed", "previewed", "awaiting_approval", "approved"]
        if state not in eligible:
            raise ValueError("proposal_not_cancellable")
        changed = await self.conn.execute(
            """UPDATE proposals SET state='cancelled',version=version+1
               WHERE id=%s AND agent_id=%s AND state=ANY(%s) RETURNING state""",
            (proposal_id, agent_id, eligible),
        )
        updated = await changed.fetchone()
        if not updated:
            raise ValueError("proposal_not_cancellable")
        await self.append_event(proposal_id, "proposal.cancelled", {"agent_id": agent_id})
        await self.enqueue_notification(proposal_id, "cancelled_message")
        return str(updated[0])

    async def find_idempotent(
        self, agent_id: str, idempotency_key: str, request_digest: str
    ) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            "SELECT id,state,diff_digest,request_digest FROM proposals WHERE agent_id=%s AND idempotency_key=%s",
            (agent_id, idempotency_key),
        )
        row = await cur.fetchone()
        if not row:
            return None
        if row[3] != request_digest:
            raise IdempotencyKeyReuse("idempotency_key_reused_with_different_request")
        return {
            "proposal_id": str(row[0]),
            "state": row[1],
            "diff_digest": row[2],
            "replayed": True,
        }

    async def load_proposal(self, proposal_id: UUID) -> dict[str, Any]:
        cur = await self.conn.execute(
            """SELECT id,state,agent_id,requester,idempotency_key,target_schema,target_table,
                      set_values,where_eq,reason,ticket_ref,schema_fp,policy_version,diff_digest,expires_at
                 FROM proposals WHERE id=%s""",
            (proposal_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise LookupError("proposal_not_found")
        keys = (
            "id",
            "state",
            "agent_id",
            "requester",
            "idempotency_key",
            "target_schema",
            "target_table",
            "set_values",
            "where_eq",
            "reason",
            "ticket_ref",
            "schema_fp",
            "policy_version",
            "diff_digest",
            "expires_at",
        )
        return dict(zip(keys, row, strict=True))

    async def request_undo(
        self, proposal_id: UUID, human_id: str, expected_digest: str, action_id: str
    ) -> None:
        cur = await self.conn.execute(
            "SELECT state,diff_digest FROM proposals WHERE id=%s FOR UPDATE", (proposal_id,)
        )
        proposal = await cur.fetchone()
        if not proposal:
            raise LookupError("proposal_not_found")
        state, diff_digest = proposal
        if state != "applied":
            raise ValueError("proposal_not_applied")
        if expected_digest != diff_digest:
            raise ValueError("undo_preview_digest_mismatch")
        changed = await self.conn.execute(
            "UPDATE proposals SET state='undo_requested',version=version+1 WHERE id=%s AND state='applied' RETURNING id",
            (proposal_id,),
        )
        if not await changed.fetchone():
            raise ValueError("proposal_not_applied")
        await self.conn.execute(
            "INSERT INTO approvals(proposal_id,approver_id,approval_kind,diff_digest,decision,platform,platform_action_id) VALUES (%s,%s,'undo',%s,'undo_requested','slack',%s)",
            (proposal_id, human_id, diff_digest, action_id),
        )
        await self.append_event(proposal_id, "undo.requested", {"actor": human_id})

    async def enqueue_notification(self, proposal_id: UUID, kind: str) -> None:
        await self.conn.execute(
            "INSERT INTO outbox(proposal_id,kind) VALUES (%s,%s) ON CONFLICT (proposal_id,kind) DO NOTHING",
            (proposal_id, kind),
        )

    async def pending_executions(self, limit: int = 50) -> list[UUID]:
        cur = await self.conn.execute(
            "SELECT id FROM proposals WHERE state IN ('approved','undo_requested') ORDER BY created_at,id LIMIT %s",
            (limit,),
        )
        return [row[0] for row in await cur.fetchall()]

    async def ensure_terminal_notifications(self) -> None:
        await self.conn.execute(
            """INSERT INTO outbox(proposal_id,kind)
                 SELECT p.id, CASE WHEN p.state IN ('applied','undone','rejected','expired','cancelled')
                                   THEN p.state || '_message'
                                   WHEN p.state='undo_conflicted' OR
                                        (p.state='failed' AND EXISTS (
                                          SELECT 1 FROM approvals a WHERE a.proposal_id=p.id
                                           AND a.approval_kind='undo'
                                           AND a.decision='undo_requested'))
                                     THEN 'undo_conflict_message'
                                   ELSE 'conflict_message' END
                   FROM proposals p
                  WHERE p.state IN ('applied','undone','conflicted','failed','undo_conflicted','rejected','expired','cancelled')
                    AND NOT EXISTS (
                      SELECT 1 FROM outbox o WHERE o.proposal_id=p.id
                       AND o.kind=CASE WHEN p.state IN ('applied','undone','rejected','expired','cancelled')
                                       THEN p.state || '_message'
                                       WHEN p.state='undo_conflicted' OR
                                            (p.state='failed' AND EXISTS (
                                              SELECT 1 FROM approvals a WHERE a.proposal_id=p.id
                                               AND a.approval_kind='undo'
                                               AND a.decision='undo_requested'))
                                         THEN 'undo_conflict_message'
                                       ELSE 'conflict_message' END)
               ON CONFLICT (proposal_id,kind) DO NOTHING"""
        )

    async def undo_actor(self, proposal_id: UUID) -> str:
        cur = await self.conn.execute(
            """SELECT approver_id FROM approvals
                 WHERE proposal_id=%s AND decision='undo_requested'
                 ORDER BY decided_at DESC LIMIT 1""",
            (proposal_id,),
        )
        row = await cur.fetchone()
        if not row:
            raise LookupError("verified_undo_actor_missing")
        return str(row[0])

    async def transition_terminal(
        self, proposal_id: UUID, state: str, reason: str, *, operation: str = "apply"
    ) -> bool:
        allowed_sources = {
            "conflicted": ("approved", "executing"),
            "undo_conflicted": ("undo_requested",),
            "failed": ("approved", "executing", "undo_requested"),
        }
        if state not in allowed_sources:
            raise ValueError("unsupported terminal state")
        if operation not in {"apply", "undo"}:
            raise ValueError("unsupported operation")
        sources = allowed_sources[state]
        changed = await self.conn.execute(
            "UPDATE proposals SET state=%s,version=version+1 WHERE id=%s AND state = ANY(%s)",
            (state, proposal_id, list(sources)),
        )
        if not changed.rowcount:
            return False
        event_state = state.removeprefix("undo_")
        await self.append_event(
            proposal_id, f"{operation}.{event_state}", {"reason": reason[:500]}
        )
        return True

    async def claim_outbox(self) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            """SELECT id,proposal_id,kind,payload,attempts FROM outbox
                 WHERE delivered_at IS NULL AND available_at<=now()
                   AND (lease_until IS NULL OR lease_until<now())
                 ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1"""
        )
        row = await cur.fetchone()
        if not row:
            return None
        await self.conn.execute(
            "UPDATE outbox SET lease_until=now()+interval '30 seconds', attempts=attempts+1 WHERE id=%s",
            (row[0],),
        )
        return {
            "id": row[0],
            "proposal_id": row[1],
            "kind": row[2],
            "payload": row[3],
            "attempts": row[4] + 1,
        }

    async def mark_outbox_delivered(self, outbox_id: int, channel: str, message_ts: str) -> None:
        await self.conn.execute(
            "UPDATE outbox SET delivered_at=now(),lease_until=NULL,last_error=NULL WHERE id=%s",
            (outbox_id,),
        )
        await self.conn.execute(
            "UPDATE proposals SET slack_channel_id=%s,slack_message_ts=%s WHERE id=(SELECT proposal_id FROM outbox WHERE id=%s)",
            (channel, message_ts, outbox_id),
        )

    async def fail_outbox(self, outbox_id: int, attempt: int, error: str) -> None:
        delay = min(300, 2 ** min(attempt, 8))
        await self.conn.execute(
            """UPDATE outbox SET lease_until=NULL,available_at=now()+(%s*interval '1 second'),last_error=%s
                 WHERE id=%s AND delivered_at IS NULL""",
            (delay, error[:1000], outbox_id),
        )


def _denormalize(value: Any) -> Any:
    if isinstance(value, list):
        return [_denormalize(item) for item in value]
    if isinstance(value, dict):
        if value.keys() == {"$type", "value"}:
            tag, raw = value["$type"], value["value"]
            if tag == "numeric":
                from decimal import Decimal

                return Decimal(raw)
            if tag == "uuid":
                from uuid import UUID

                return UUID(raw)
            if tag == "timestamptz":
                from datetime import datetime

                return datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if tag == "float":
                return float(raw)
        return {key: _denormalize(item) for key, item in value.items()}
    return value
