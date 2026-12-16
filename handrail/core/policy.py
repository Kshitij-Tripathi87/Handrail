"""Pure fail-closed policy evaluation for bounded UPDATE proposals."""

from __future__ import annotations

from dataclasses import dataclass

from handrail.core.models import ProposalInput


@dataclass(frozen=True, slots=True)
class TablePolicy:
    writable: tuple[str, ...]
    where_columns: tuple[str, ...]
    max_rows: int | None = None
    allowed_triggers: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class PolicyDecision:
    allowed: bool
    reasons: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class TableFacts:
    """Catalog facts gathered by the I/O adapter before pure policy evaluation."""

    primary_key_columns: tuple[str, ...]
    column_types: dict[str, str]
    indexed_predicate_columns: tuple[str, ...] = ()
    triggers: tuple[str, ...] = ()
    has_cascading_foreign_keys: bool = False
    has_row_level_security: bool = False
    is_view: bool = False
    generated_columns: tuple[str, ...] = ()


SUPPORTED_TYPES = frozenset(
    {
        "text",
        "character varying",
        "integer",
        "bigint",
        "boolean",
        "numeric",
        "timestamp with time zone",
        "uuid",
        "enum",
    }
)


def evaluate_proposal(
    proposal: ProposalInput,
    table_policy: TablePolicy | None,
    *,
    facts: TableFacts | None = None,
    row_count: int | None = None,
    global_max_rows: int = 25,
) -> PolicyDecision:
    reasons: list[str] = []
    if table_policy is None:
        return PolicyDecision(False, ("table_not_allowlisted",))
    set_columns = set(proposal.set_values)
    where_columns = set(proposal.where_eq)
    if not set_columns.issubset(table_policy.writable):
        reasons.append("column_not_writable")
    if not where_columns.issubset(table_policy.where_columns):
        reasons.append("where_column_not_allowed")
    if facts is not None and not where_columns.intersection(facts.indexed_predicate_columns):
        reasons.append("indexed_predicate_required")
    if set_columns & where_columns:
        reasons.append("predicate_column_mutation")

    maximum = min(global_max_rows, table_policy.max_rows or global_max_rows)
    if row_count is not None and row_count > maximum:
        reasons.append("max_rows_exceeded")

    if facts is not None:
        if len(facts.primary_key_columns) != 1:
            reasons.append("single_column_primary_key_required")
        elif set(facts.primary_key_columns) & set_columns:
            reasons.append("primary_key_not_writable")
        if facts.has_cascading_foreign_keys:
            reasons.append("cascading_foreign_key_unsupported")
        if facts.has_row_level_security:
            reasons.append("row_level_security_unsupported")
        if facts.is_view:
            reasons.append("view_unsupported")
        unexpected_triggers = set(facts.triggers) - set(table_policy.allowed_triggers)
        if unexpected_triggers:
            reasons.append("trigger_not_allowlisted")
        if set_columns & set(facts.generated_columns):
            reasons.append("generated_column_not_writable")
        for column in set_columns | where_columns:
            if column not in facts.column_types:
                reasons.append("unknown_column")
                break
            pg_type = facts.column_types[column]
            if pg_type not in SUPPORTED_TYPES:
                reasons.append("unsupported_column_type")
                break
    return PolicyDecision(not reasons, tuple(dict.fromkeys(reasons)))
