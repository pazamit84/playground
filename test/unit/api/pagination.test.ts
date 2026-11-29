import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError } from '../../../src/api/api-error.ts';
import { decodeCursor, encodeCursor } from '../../../src/api/pagination.ts';
import { captureError } from '../../support/errors.ts';

const keySchema = z.object({ t: z.string(), id: z.string() });
const KEY = { t: '2026-11-25T10:00:00.000Z', id: '42' };

function expectInvalidCursor(action: () => unknown, detail: string): void {
  const error = captureError(action);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 400, code: 'invalid_cursor', detail });
}

describe('cursors', () => {
  it('round_trips_a_key_for_the_same_filters', () => {
    const cursor = encodeCursor(KEY, { type: 'refund', currency: 'USD' });

    expect(decodeCursor(cursor, { currency: 'USD', type: 'refund' }, keySchema)).toEqual(KEY);
  });

  it('returns_null_without_a_cursor', () => {
    expect(decodeCursor(undefined, {}, keySchema)).toBeNull();
  });

  it('rejects_a_cursor_made_for_other_filters', () => {
    const cursor = encodeCursor(KEY, { type: 'refund' });

    expectInvalidCursor(
      () => decodeCursor(cursor, { type: 'payment' }, keySchema),
      'cursor does not match the request filters',
    );
  });

  it.each([
    ['not base64 json', '%%%'],
    ['an empty object', Buffer.from('{}').toString('base64url')],
    ['a key of the wrong shape', encodeCursor({ other: 1 }, {})],
  ])('rejects_%s', (_case, cursor) => {
    expectInvalidCursor(() => decodeCursor(cursor, {}, keySchema), 'cursor is malformed');
  });
});
