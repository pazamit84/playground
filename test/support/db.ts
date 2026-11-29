import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { inject } from 'vitest';
import { createPool } from '../../src/db/index.ts';
import { databaseUrlFor, runAdminStatement } from './postgres-admin.ts';

const TEST_POOL_SIZE = 5;
const DATABASE_NAME_RANDOM_BYTES = 6;

export interface TestDatabase {
  pool: Pool;
  url: string;
  drop(): Promise<void>;
}

/** Creates a fresh database cloned from the migrated template, for one test file or test. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const adminUrl = inject('pgAdminUrl');
  const templateDb = inject('pgTemplateDb');
  const name = `t_${randomBytes(DATABASE_NAME_RANDOM_BYTES).toString('hex')}`;
  await runAdminStatement(adminUrl, `CREATE DATABASE "${name}" TEMPLATE "${templateDb}"`);
  const url = databaseUrlFor(adminUrl, name);
  const pool = createPool({ databaseUrl: url, poolSize: TEST_POOL_SIZE });
  return {
    pool,
    url,
    drop: async () => {
      await pool.end();
      await runAdminStatement(adminUrl, `DROP DATABASE "${name}" WITH (FORCE)`);
    },
  };
}
