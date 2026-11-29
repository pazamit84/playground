import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/index.ts';
import { ApiError } from './api-error.ts';

const READINESS_TIMEOUT_MS = 1000;

/** Liveness (the process answers) and readiness (the database answers), with no auth. */
export function registerHealthRoutes(app: FastifyInstance, db: Db): void {
  app.get('/healthz', { schema: { hide: true } }, async () => ({ status: 'ok' }));
  app.get('/readyz', { schema: { hide: true } }, async () => {
    await pingDatabase(db);
    return { status: 'ready' };
  });
}

async function pingDatabase(db: Db): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('readiness check timed out')), READINESS_TIMEOUT_MS);
  });
  try {
    await Promise.race([db.query('SELECT 1'), timeout]);
  } catch {
    throw new ApiError(503, 'unavailable', 'the database is not reachable');
  } finally {
    clearTimeout(timer);
  }
}
