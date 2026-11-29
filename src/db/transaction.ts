import type { Db, Tx } from './pool.ts';

/** Runs `fn` inside a READ COMMITTED transaction, committing on success and rolling back on throw. */
export function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runInTransaction(db, 'BEGIN', fn);
}

/** Runs `fn` inside a read-only REPEATABLE READ transaction, so every query sees one snapshot. */
export function withReadOnlySnapshot<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runInTransaction(db, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', fn);
}

async function runInTransaction<T>(
  db: Db,
  beginStatement: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  let result: T;
  try {
    await client.query(beginStatement);
    result = await fn(client);
    await client.query('COMMIT');
  } catch (error) {
    await rollbackAndRelease(client);
    throw error;
  }
  client.release();
  return result;
}

async function rollbackAndRelease(client: Tx): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch (rollbackError) {
    // A connection that can't roll back is broken: destroy it instead of returning it to the pool.
    client.release(rollbackError instanceof Error ? rollbackError : true);
    return;
  }
  client.release();
}
