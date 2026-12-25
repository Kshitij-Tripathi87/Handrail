import { z } from "zod";

/**
 * Canonical Handrail API error model (Implementation Handbook §7.6 + Plan §3.5).
 */
export const CanonicalErrorCode = z.enum([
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
]);
export type CanonicalErrorCode = z.infer<typeof CanonicalErrorCode>;

export const ERROR_HTTP_STATUS: Record<CanonicalErrorCode, number> = {
  INVALID_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  ACTION_NOT_ALLOWED: 403,
  POLICY_DENY: 403,
  SEPARATION_OF_DUTIES: 403,
  UNDO_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  STATE_CONFLICT: 409,
  DIGEST_MISMATCH: 409,
  PROPOSAL_EXPIRED: 410,
  UNKNOWN_FIELD: 422,
  TYPE_MISMATCH: 422,
  ZERO_MATCH: 422,
  ROW_LIMIT_EXCEEDED: 422,
  AMBIGUOUS_TARGET: 422,
  SELECTOR_NOT_LOCKS_SAFE: 422,
  RATE_LIMITED: 429,
  KILL_SWITCH_ACTIVE: 503,
  EDGE_UNAVAILABLE: 503,
  POLICY_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export interface CanonicalErrorBody {
  error: {
    code: CanonicalErrorCode;
    message: string;
    request_id: string;
    details?: unknown;
  };
}

export class HandrailError extends Error {
  public readonly code: CanonicalErrorCode;
  public readonly httpStatus: number;
  public readonly details?: unknown;

  constructor(code: CanonicalErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "HandrailError";
    this.code = code;
    this.httpStatus = ERROR_HTTP_STATUS[code];
    this.details = details;
  }

  toResponseBody(requestId: string): CanonicalErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        request_id: requestId,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export function isCanonicalHandbookErrorBody(v: unknown): v is CanonicalErrorBody {
  if (typeof v !== "object" || v === null) return false;
  const err = (v as Record<string, unknown>).error;
  if (typeof err !== "object" || err === null) return false;
  const e = err as Record<string, unknown>;
  return (
    typeof e.code === "string" &&
    (CanonicalErrorCode.options as readonly string[]).includes(e.code) &&
    typeof e.message === "string" &&
    typeof e.request_id === "string"
  );
}
