"""Validated PostgreSQL identifiers and the deliberately small write grammar."""

from __future__ import annotations

from handrail.core.models import ProposalInput


def validate_identifier(name: str) -> str:
    if not name or len(name) > 63 or "\x00" in name:
        raise ValueError("invalid PostgreSQL identifier")
    return name


def validate_proposal_identifiers(proposal: ProposalInput) -> None:
    validate_identifier(proposal.table)
    for column in (*proposal.set_values.keys(), *proposal.where_eq.keys()):
        validate_identifier(column)
