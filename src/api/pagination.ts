import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from './api-error.ts';

const FILTER_FINGERPRINT_LENGTH = 16;

const cursorEnvelope = z.object({ k: z.unknown(), f: z.string() });

/** JSON with object keys sorted, so equal filters always serialize to the same text. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)),
        )
      : nested,
  );
}

function filterFingerprint(filters: Record<string, unknown>): string {
  return createHash('sha256')
    .update(stableJson(filters))
    .digest('hex')
    .slice(0, FILTER_FINGERPRINT_LENGTH);
}

function invalidCursor(detail: string): ApiError {
  return new ApiError(400, 'invalid_cursor', detail);
}

/**
 * Encodes a keyset position as an opaque cursor, bound to the request's filters so it can't be
 * replayed against a different query.
 */
export function encodeCursor(
  key: Record<string, string | number>,
  filters: Record<string, unknown>,
): string {
  return Buffer.from(JSON.stringify({ k: key, f: filterFingerprint(filters) })).toString(
    'base64url',
  );
}

/**
 * Decodes a cursor made by `encodeCursor` for the same filters. Returns null when there is no
 * cursor (the first page).
 *
 * @throws {ApiError} 400 `invalid_cursor` for a malformed cursor or one made for other filters.
 */
export function decodeCursor<K>(
  cursor: string | undefined,
  filters: Record<string, unknown>,
  keySchema: z.ZodType<K>,
): K | null {
  if (cursor === undefined) {
    return null;
  }
  const envelope = cursorEnvelope.safeParse(parseCursorJson(cursor));
  if (!envelope.success) {
    throw invalidCursor('cursor is malformed');
  }
  if (envelope.data.f !== filterFingerprint(filters)) {
    throw invalidCursor('cursor does not match the request filters');
  }
  const key = keySchema.safeParse(envelope.data.k);
  if (!key.success) {
    throw invalidCursor('cursor is malformed');
  }
  return key.data;
}

function parseCursorJson(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor('cursor is malformed');
  }
}
