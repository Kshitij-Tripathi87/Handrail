from typing import Any, Literal

CanonicalErrorCode = Literal[
    "INVALID_REQUEST",
    "UNAUTHENTICATED",
    "FORBIDDEN",
    "ACTION_NOT_ALLOWED",
    "POLICY_DENY",
    "SEPARATION_OF_DUTIES",
    "UNDO_NOT_ALLOWED",
    "NOT_FOUND",
    "IDEMPOTENCY_CONFLICT",
    "STATE_CONFLICT",
    "DIGEST_MISMATCH",
    "PROPOSAL_EXPIRED",
    "UNKNOWN_FIELD",
    "TYPE_MISMATCH",
    "ZERO_MATCH",
    "ROW_LIMIT_EXCEEDED",
    "AMBIGUOUS_TARGET",
    "SELECTOR_NOT_LOCKS_SAFE",
    "RATE_LIMITED",
    "KILL_SWITCH_ACTIVE",
    "EDGE_UNAVAILABLE",
    "POLICY_UNAVAILABLE",
    "INTERNAL_ERROR",
]


class HandrailApiError(Exception):
    """Typed canonical error raised by Handrail Control Plane API responses."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int,
        request_id: str | None = None,
        details: Any = None,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(f"[{code}] {message} (HTTP {status_code})")
        self.code = code
        self.message = message
        self.status_code = status_code
        self.request_id = request_id
        self.details = details
        self.retry_after = retry_after
