import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runMigrations, withReadOnlySnapshot, withTransaction } from '../../../src/db/index.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { captureRejection, sqlStateOf } from '../../support/errors.ts';
import { databaseUrlFor, runAdminStatement } from '../../support/postgres-admin.ts';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const READ_ONLY_SQL_TRANSACTION = '25006';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

async function insertPlatform(platformId: string): Promise<void> {
  await database.pool.query(
    `INSERT INTO platform (platform_id, name, created_by) VALUES ($1, $1, 'test')`,
    [platformId],
  );
}

async function platformExists(platformId: string, target = database): Promise<boolean> {
  const result = await target.pool.query('SELECT 1 FROM platform WHERE platform_id = $1', [
    platformId,
  ]);
  return result.rowCount === 1;
}

describe('createPool', () => {
  it('parses_int8_into_an_exact_bigint', async () => {
    const result = await database.pool.query('SELECT 9007199254740993::bigint AS v');

    expect(result.rows[0].v).toBe(9007199254740993n);
  });
});

describe('withTransaction', () => {
  it('commits_when_the_function_resolves', async () => {
    await withTransaction(database.pool, async (tx) => {
      await tx.query(
        `INSERT INTO platform (platform_id, name, created_by) VALUES ('c1', 'C', 't')`,
      );
    });

    expect(await platformExists('c1')).toBe(true);
  });

  it('rolls_back_rethrows_and_releases_when_the_function_throws', async () => {
    await database.pool.query('SELECT 1');
    const clientsBefore = database.pool.totalCount;
    const boom = new Error('boom');

    const error = await captureRejection(() =>
      withTransaction(database.pool, async (tx) => {
        await tx.query(
          `INSERT INTO platform (platform_id, name, created_by) VALUES ('r1', 'R', 't')`,
        );
        throw boom;
      }),
    );

    expect(error).toBe(boom);
    expect(await platformExists('r1')).toBe(false);
    expect(database.pool.totalCount).toBe(clientsBefore);
    expect(database.pool.idleCount).toBe(database.pool.totalCount);
  });
});

describe('withReadOnlySnapshot', () => {
  it('rejects_writes', async () => {
    const error = await captureRejection(() =>
      withReadOnlySnapshot(database.pool, async (tx) => {
        await tx.query(
          `INSERT INTO platform (platform_id, name, created_by) VALUES ('w', 'W', 't')`,
        );
      }),
    );

    expect(sqlStateOf(error)).toBe(READ_ONLY_SQL_TRANSACTION);
  });
});

describe('migration 0001', () => {
  it('rejects_a_platform_default_rule_without_a_rate', async () => {
    await insertPlatform('p-check');

    const error = await captureRejection(() =>
      database.pool.query(
        `INSERT INTO fee_rule_version (platform_id, vendor_id, rate_ppm, effective_from, created_by, created_by_role)
         VALUES ('p-check', NULL, NULL, now(), 't', 'operator')`,
      ),
    );

    expect(sqlStateOf(error)).toBe(CHECK_VIOLATION);
  });

  it('rejects_a_reused_idempotency_key_on_the_same_platform', async () => {
    await insertPlatform('p-idem');
    const insertRule = () =>
      database.pool.query(
        `INSERT INTO fee_rule_version (platform_id, rate_ppm, effective_from, created_by, created_by_role, idempotency_key)
         VALUES ('p-idem', 1000, now(), 't', 'operator', 'key-1')`,
      );
    await insertRule();

    const error = await captureRejection(insertRule);

    expect(sqlStateOf(error)).toBe(UNIQUE_VIOLATION);
  });

  it('applies_up_and_reverts_down_on_an_empty_database', async () => {
    const adminUrl = inject('pgAdminUrl');
    const url = databaseUrlFor(adminUrl, 'migration_roundtrip');
    await runAdminStatement(adminUrl, 'CREATE DATABASE migration_roundtrip');
    try {
      await runMigrations(url);
      expect(await listTables(url)).toEqual(
        expect.arrayContaining(['fee_rule_version', 'platform', 'vendor']),
      );

      await runner({
        databaseUrl: url,
        dir: 'migrations',
        direction: 'down',
        count: Number.POSITIVE_INFINITY,
        migrationsTable: 'pgmigrations',
        log: () => undefined,
      });

      expect(await listTables(url)).toEqual(['pgmigrations']);
    } finally {
      await runAdminStatement(adminUrl, 'DROP DATABASE migration_roundtrip WITH (FORCE)');
    }
  });
});

describe('createTestDatabase', () => {
  it('gives_each_caller_an_isolated_migrated_database', async () => {
    const other = await createTestDatabase();
    try {
      await insertPlatform('isolated');

      expect(other.url).not.toBe(database.url);
      expect(await platformExists('isolated', other)).toBe(false);
      expect(await platformExists('isolated')).toBe(true);
    } finally {
      await other.drop();
    }
  });
});

async function listTables(url: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    return result.rows.map((row) => row.table_name);
  } finally {
    await client.end();
  }
}
