"""Stable canonical encoding for proposal and row digests."""

from __future__ import annotations

import hashlib
import json
import math
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID


def _decimal_text(value: Decimal) -> str:
    if not value.is_finite():
        raise ValueError("non-finite numeric value")
    if value == 0:
        return "0"
    return format(value.normalize(), "f")


def normalize(value: Any) -> Any:
    """Convert supported values to tagged JSON data without losing type/precision."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite numeric value")
        return {"$type": "float", "value": repr(value)}
    if isinstance(value, Decimal):
        return {"$type": "numeric", "value": _decimal_text(value)}
    if isinstance(value, UUID):
        return {"$type": "uuid", "value": str(value)}
    if isinstance(value, datetime):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("timestamptz values must include a timezone")
        stamp = value.astimezone(UTC).isoformat(timespec="microseconds")
        return {"$type": "timestamptz", "value": stamp.replace("+00:00", "Z")}
    if isinstance(value, dict):
        if not all(isinstance(key, str) for key in value):
            raise TypeError("canonical object keys must be strings")
        return {key: normalize(value[key]) for key in sorted(value)}
    if isinstance(value, (list, tuple)):
        return [normalize(item) for item in value]
    raise TypeError(f"unsupported canonical value: {type(value).__name__}")


def canonical_json(value: Any) -> bytes:
    return json.dumps(
        normalize(value), ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")


def digest(value: Any) -> str:
    return hashlib.sha256(canonical_json(value)).hexdigest()


def row_digest(row: dict[str, Any]) -> bytes:
    return hashlib.sha256(canonical_json(row)).digest()


def preview_digest(table: str, pk_column: str, rows: tuple[Any, ...] | list[Any]) -> str:
    ordered = sorted(rows, key=lambda row: str(row.pk))
    return digest(
        {
            "table": table,
            "pk_column": pk_column,
            "rows": [{"pk": row.pk, "before": row.before, "after": row.after} for row in ordered],
        }
    )
