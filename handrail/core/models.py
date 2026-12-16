"""Validated domain models shared by the adapters and execution kernel."""

from __future__ import annotations

import math
import re
from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_$]*$")


def validate_qualified_table(value: str) -> str:
    parts = value.split(".")
    if len(parts) != 2 or any(len(part) > 63 or not _IDENTIFIER.fullmatch(part) for part in parts):
        raise ValueError("table must be a schema-qualified PostgreSQL identifier")
    return value


def _literal(value: Any) -> Any:
    """Accept only JSON scalar literals; reject containers and non-finite numbers."""
    if value is None or isinstance(value, (str, bool, int, UUID)):
        return value
    if isinstance(value, Decimal):
        if not value.is_finite():
            raise ValueError("numeric values must be finite")
        return value
    if isinstance(value, datetime):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("timestamp values must include a timezone")
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("numeric values must be finite")
        return value
    raise ValueError("values must be scalar JSON literals")


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ProposalInput(StrictModel):
    """Agent-authored intent. It deliberately has no approval or execution fields."""

    table: str
    set_values: dict[str, Any] = Field(min_length=1)
    where_eq: dict[str, Any] = Field(min_length=1)
    reason: str = Field(min_length=1, max_length=2000)
    ticket_ref: str | None = Field(default=None, max_length=256)
    idempotency_key: str = Field(min_length=1, max_length=128)

    @field_validator("table")
    @classmethod
    def table_is_qualified(cls, value: str) -> str:
        return validate_qualified_table(value)

    @field_validator("set_values", "where_eq")
    @classmethod
    def validate_columns_and_values(cls, values: dict[str, Any]) -> dict[str, Any]:
        if not values:
            raise ValueError("at least one column is required")
        for column, value in values.items():
            if len(column) > 63 or not _IDENTIFIER.fullmatch(column):
                raise ValueError(f"invalid column identifier: {column!r}")
            _literal(value)
            if isinstance(value, str) and len(value) > 8192:
                raise ValueError("string values are limited to 8192 characters")
        return values

    @field_validator("reason", "idempotency_key")
    @classmethod
    def non_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("value must not be blank")
        return value


class RowSnapshot(StrictModel):
    """A frozen primary-key identity with full before and expected after images."""

    pk: str | int | UUID
    before: dict[str, Any]
    after: dict[str, Any]

    @field_validator("before", "after")
    @classmethod
    def scalar_images(cls, values: dict[str, Any]) -> dict[str, Any]:
        for key, value in values.items():
            if not _IDENTIFIER.fullmatch(key):
                raise ValueError(f"invalid column identifier: {key!r}")
            _literal(value)
        return values


class Preview(StrictModel):
    table: str
    pk_column: str
    rows: tuple[RowSnapshot, ...]
    schema_fp: str
    policy_version: str
    diff_digest: str

    @field_validator("table")
    @classmethod
    def table_is_qualified(cls, value: str) -> str:
        return validate_qualified_table(value)

    @field_validator("pk_column")
    @classmethod
    def pk_is_identifier(cls, value: str) -> str:
        if not _IDENTIFIER.fullmatch(value):
            raise ValueError("invalid primary key column")
        return value

    @field_validator("rows")
    @classmethod
    def unique_primary_keys(cls, rows: tuple[RowSnapshot, ...]) -> tuple[RowSnapshot, ...]:
        keys = [str(row.pk) for row in rows]
        if len(keys) != len(set(keys)):
            raise ValueError("preview contains duplicate primary keys")
        return rows
