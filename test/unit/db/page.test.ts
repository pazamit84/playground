import { describe, expect, it } from 'vitest';
import { toPage } from '../../../src/db/page.ts';

const keyOf = (row: { id: number }) => row.id;

describe('toPage', () => {
  it('returns_limit_rows_and_the_last_key_when_an_extra_row_was_fetched', () => {
    const page = toPage([{ id: 1 }, { id: 2 }, { id: 3 }], 2, keyOf);

    expect(page).toEqual({ items: [{ id: 1 }, { id: 2 }], nextKey: 2 });
  });

  it('returns_a_null_key_when_no_extra_row_was_fetched', () => {
    const page = toPage([{ id: 1 }, { id: 2 }], 2, keyOf);

    expect(page).toEqual({ items: [{ id: 1 }, { id: 2 }], nextKey: null });
  });

  it('returns_an_empty_last_page_for_no_rows', () => {
    expect(toPage([], 2, keyOf)).toEqual({ items: [], nextKey: null });
  });
});
