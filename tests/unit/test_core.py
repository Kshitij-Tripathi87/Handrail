from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

import pytest
from pydantic import ValidationError

from handrail.config import HandrailConfig
from handrail.core.canonical import canonical_json, digest, preview_digest, row_digest
from handrail.core.models import Preview, ProposalInput, RowSnapshot
from handrail.core.policy import TableFacts, TablePolicy, evaluate_proposal
from handrail.core.states import InvalidTransition, ProposalState, transition


def proposal(**overrides):
    data = {
        "table": "public.subscriptions",
        "set_values": {"status": "active"},
        "where_eq": {"id": 12},
        "reason": "Unstick customer subscription",
        "idempotency_key": "ticket-123",
    }
    data.update(overrides)
    return ProposalInput.model_validate(data)


def test_proposal_rejects_unqualified_and_injected_identifiers():
    with pytest.raises(ValidationError):
        proposal(table="subscriptions")
    with pytest.raises(ValidationError):
        proposal(set_values={"status = 'pwned' --": "active"})


def test_proposal_requires_nonempty_predicate_and_scalar_values():
    with pytest.raises(ValidationError):
        proposal(where_eq={})
    with pytest.raises(ValidationError):
        proposal(set_values={"status": ["active"]})
    with pytest.raises(ValidationError):
        proposal(reason="   ")
    snap = RowSnapshot(
        pk=UUID("6c5f9c21-47f0-4b2a-b489-099f2589fd19"),
        before={"amount": Decimal("2.40"), "when": datetime.now(UTC)},
        after={"amount": Decimal("2.40"), "when": datetime.now(UTC)},
    )
    assert isinstance(snap.before["amount"], Decimal)


def test_canonical_encoding_is_order_independent_and_type_sensitive():
    assert canonical_json({"b": 2, "a": 1}) == canonical_json({"a": 1, "b": 2})
    assert digest({"n": Decimal("1.00")}) == digest({"n": Decimal("1.0")})
    assert digest({"n": 1}) != digest({"n": "1"})
    assert digest({"n": Decimal("1")}) != digest({"n": 1})
    with pytest.raises(ValueError):
        canonical_json(datetime(2024, 1, 1))


def test_timestamp_and_uuid_canonicalization_is_stable():
    utc = datetime(2024, 1, 1, tzinfo=UTC)
    offset = datetime.fromisoformat("2024-01-01T05:30:00+05:30")
    assert digest(utc) == digest(offset)
    value = UUID("6c5f9c21-47f0-4b2a-b489-099f2589fd19")
    assert digest(value) != digest(str(value))


def test_preview_digest_sorts_rows_and_detects_diff_changes():
    rows = [
        RowSnapshot(pk=2, before={"status": "pending"}, after={"status": "active"}),
        RowSnapshot(pk=1, before={"status": "pending"}, after={"status": "active"}),
    ]
    assert preview_digest("public.subscriptions", "id", rows) == preview_digest(
        "public.subscriptions", "id", list(reversed(rows))
    )
    altered = rows[0].model_copy(update={"after": {"status": "cancelled"}})
    assert preview_digest("public.subscriptions", "id", [rows[1], altered]) != preview_digest(
        "public.subscriptions", "id", rows
    )
    assert len(row_digest(rows[0].before)) == 32


def test_preview_rejects_duplicate_primary_keys():
    row = RowSnapshot(pk=1, before={"status": "pending"}, after={"status": "active"})
    with pytest.raises(ValidationError):
        Preview(
            table="public.subscriptions",
            pk_column="id",
            rows=(row, row),
            schema_fp="schema",
            policy_version="policy",
            diff_digest="digest",
        )


def test_policy_fails_closed_and_applies_blast_radius_and_catalog_rules():
    p = proposal()
    table = TablePolicy(writable=("status",), where_columns=("id",), max_rows=3)
    facts = TableFacts(
        primary_key_columns=("id",),
        column_types={"status": "text", "id": "bigint"},
        indexed_predicate_columns=("id",),
    )
    assert evaluate_proposal(p, table, facts=facts, row_count=3).allowed
    assert "max_rows_exceeded" in evaluate_proposal(p, table, facts=facts, row_count=4).reasons
    assert "table_not_allowlisted" in evaluate_proposal(p, None).reasons
    unsafe = TableFacts(
        primary_key_columns=("a", "b"),
        column_types={"status": "text", "id": "bigint"},
        triggers=("unlisted",),
        has_cascading_foreign_keys=True,
        has_row_level_security=True,
    )
    decision = evaluate_proposal(p, table, facts=unsafe)
    assert not decision.allowed
    assert {
        "single_column_primary_key_required",
        "trigger_not_allowlisted",
        "cascading_foreign_key_unsupported",
        "row_level_security_unsupported",
    }.issubset(decision.reasons)

    unindexed = proposal(where_eq={"status": "past_due"})
    unindexed_facts = TableFacts(
        primary_key_columns=("id",),
        column_types={"status": "text", "id": "bigint"},
        indexed_predicate_columns=("id",),
    )
    assert "indexed_predicate_required" in evaluate_proposal(
        unindexed,
        TablePolicy(writable=("status",), where_columns=("status",)),
        facts=unindexed_facts,
    ).reasons


def test_indexed_primary_key_predicate_is_valid_for_policy():
    p = proposal(where_eq={"id": 12})
    policy = TablePolicy(writable=("status",), where_columns=("id",))
    facts = TableFacts(
        primary_key_columns=("id",),
        column_types={"status": "text", "id": "bigint"},
        indexed_predicate_columns=("id",),
    )
    assert evaluate_proposal(p, policy, facts=facts).allowed


def test_state_machine_rejects_agent_approval_bypass_path():
    assert transition(ProposalState.PROPOSED, ProposalState.PREVIEWED) is ProposalState.PREVIEWED
    with pytest.raises(InvalidTransition):
        transition(ProposalState.PROPOSED, ProposalState.APPROVED)
    with pytest.raises(InvalidTransition):
        transition(ProposalState.APPLIED, ProposalState.EXECUTING)
    assert transition(ProposalState.AWAITING_APPROVAL, ProposalState.CANCELLED) is ProposalState.CANCELLED
    assert transition(ProposalState.APPROVED, ProposalState.CANCELLED) is ProposalState.CANCELLED


def test_config_requires_four_eyes_and_limits_to_v1_maximum():
    config = {
        "slack": {"workspace_id": "T1", "channel_id": "C1", "approver_user_ids": ["U1", "U2"]},
        "tables": {"public.subscriptions": {"writable": ["status"], "where_columns": ["id"]}},
    }
    assert HandrailConfig.model_validate(config).limits.max_rows == 25
    with pytest.raises(ValidationError):
        HandrailConfig.model_validate(
            {**config, "slack": {**config["slack"], "approver_user_ids": ["U1"]}}
        )
    with pytest.raises(ValidationError):
        HandrailConfig.model_validate({**config, "limits": {"max_rows": 26}})
