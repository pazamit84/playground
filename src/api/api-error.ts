export type ApiErrorCode =
  | 'invalid_request'
  | 'invalid_cursor'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'already_exists'
  | 'idempotency_key_reused'
  | 'effective_from_in_past'
  | 'rate_limited'
  | 'payload_too_large'
  | 'not_implemented'
  | 'internal'
  | 'unavailable';

/** An error a handler throws to answer with a specific HTTP status and problem code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly detail: string;

  constructor(status: number, code: ApiErrorCode, detail: string) {
    super(detail);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** Thrown by an authenticator for a missing, malformed, expired or untrusted token. */
export class UnauthenticatedError extends Error {
  override name = 'UnauthenticatedError';
}
