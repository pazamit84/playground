/** A keyset page request: at most `limit` rows after the key `after` (null for the first page). */
export interface PageRequest<K> {
  limit: number;
  after: K | null;
}

/** One page of rows, with the key to continue from, or null on the last page. */
export interface Page<T, K> {
  items: T[];
  nextKey: K | null;
}

/**
 * Turns rows fetched with `LIMIT limit + 1` into a page: the first `limit` rows, and the key of
 * the last of them when the extra row shows that more rows exist.
 */
export function toPage<T, K>(rows: T[], limit: number, keyOf: (row: T) => K): Page<T, K> {
  if (rows.length <= limit) {
    return { items: rows, nextKey: null };
  }
  const items = rows.slice(0, limit);
  const lastItem = items.at(-1);
  return { items, nextKey: lastItem === undefined ? null : keyOf(lastItem) };
}
