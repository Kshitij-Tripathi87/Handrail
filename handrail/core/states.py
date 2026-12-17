"""Proposal state machine. Adapters persist transitions, never invent them."""

from __future__ import annotations

from enum import StrEnum


class ProposalState(StrEnum):
    PROPOSED = "proposed"
    PREVIEWED = "previewed"
    AWAITING_APPROVAL = "awaiting_approval"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXECUTING = "executing"
    APPLIED = "applied"
    CONFLICTED = "conflicted"
    FAILED = "failed"
    EXPIRED = "expired"
    UNDO_REQUESTED = "undo_requested"
    UNDONE = "undone"
    UNDO_CONFLICTED = "undo_conflicted"
    CANCELLED = "cancelled"


TRANSITIONS: dict[ProposalState, frozenset[ProposalState]] = {
    ProposalState.PROPOSED: frozenset(
        {ProposalState.PREVIEWED, ProposalState.CANCELLED, ProposalState.FAILED}
    ),
    ProposalState.PREVIEWED: frozenset(
        {
            ProposalState.AWAITING_APPROVAL,
            ProposalState.CANCELLED,
            ProposalState.EXPIRED,
            ProposalState.FAILED,
        }
    ),
    ProposalState.AWAITING_APPROVAL: frozenset(
        {
            ProposalState.APPROVED,
            ProposalState.CANCELLED,
            ProposalState.REJECTED,
            ProposalState.EXPIRED,
        }
    ),
    ProposalState.APPROVED: frozenset(
        {ProposalState.EXECUTING, ProposalState.CANCELLED, ProposalState.EXPIRED}
    ),
    ProposalState.EXECUTING: frozenset(
        {ProposalState.APPLIED, ProposalState.CONFLICTED, ProposalState.FAILED}
    ),
    ProposalState.APPLIED: frozenset({ProposalState.UNDO_REQUESTED}),
    ProposalState.UNDO_REQUESTED: frozenset(
        {ProposalState.UNDONE, ProposalState.UNDO_CONFLICTED, ProposalState.FAILED}
    ),
    ProposalState.REJECTED: frozenset(),
    ProposalState.CONFLICTED: frozenset(),
    ProposalState.FAILED: frozenset(),
    ProposalState.EXPIRED: frozenset(),
    ProposalState.UNDONE: frozenset(),
    ProposalState.UNDO_CONFLICTED: frozenset(),
    ProposalState.CANCELLED: frozenset(),
}


class InvalidTransition(ValueError):
    pass


def can_transition(current: ProposalState, target: ProposalState) -> bool:
    return target in TRANSITIONS[current]


def transition(current: ProposalState, target: ProposalState) -> ProposalState:
    if not can_transition(current, target):
        raise InvalidTransition(f"cannot transition proposal from {current} to {target}")
    return target
