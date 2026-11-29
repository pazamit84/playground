import pg from 'pg';
import { createLogger, type Logger } from '../shared/logger.ts';

/** The connection pool the service shares. */
export type Db = pg.Pool;
/** A client inside `BEGIN … COMMIT`, handed out by `withTransaction`. */
export type Tx = pg.PoolClient;
/** Anything a query can run on: the pool itself or a client inside a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

// `pg` returns int8 as a string by default. Every amount is a bigint column, so parse int8 into a
// JS bigint for exactness. `numeric` (for example the result of SUM over bigint) still arrives as
// a string, and callers convert it with BigInt(value).
pg.types.setTypeParser(pg.types.builtins.INT8, (text: string) => BigInt(text));

const DEFAULT_STATEMENT_TIMEOUT_MS = 5000;
const DEFAULT_LOCK_TIMEOUT_MS = 2000;
const DEFAULT_CONNECT_TIMEOUT_MS = 3000;

export interface PoolOptions {
  databaseUrl: string;
  poolSize: number;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  connectTimeoutMs?: number;
  logger?: Logger;
}

/**
 * Creates the Postgres pool. TLS settings come from the URL (`sslmode=verify-full` in
 * production). Errors on idle clients are logged instead of crashing the process.
 */
export function createPool(options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.databaseUrl,
    max: options.poolSize,
    connectionTimeoutMillis: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    statement_timeout: options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
    lock_timeout: options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
  });
  const logger = options.logger ?? createLogger({ level: 'error', name: 'db' });
  pool.on('error', (err) => {
    logger.error({ err }, 'idle postgres client error');
  });
  return pool;
}
