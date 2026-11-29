import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlatform, getPlatform, platformExists } from '../../../src/platforms/index.ts';
import { OPERATOR } from '../../support/actors.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

describe('createPlatform', () => {
  it('creates_a_new_platform_and_returns_the_existing_one_on_repeat', async () => {
    const first = await createPlatform(database.pool, { platformId: 'P1', name: 'Shop' }, OPERATOR);
    const second = await createPlatform(
      database.pool,
      { platformId: 'P1', name: 'Other name' },
      OPERATOR,
    );

    expect(first.created).toBe(true);
    expect(first.platform).toMatchObject({
      platformId: 'P1',
      name: 'Shop',
      createdBy: 'operator-1',
    });
    expect(second).toEqual({ created: false, platform: first.platform });
  });
});

describe('getPlatform', () => {
  it('returns_null_for_an_unknown_platform', async () => {
    expect(await getPlatform(database.pool, 'P404')).toBeNull();
  });
});

describe('platformExists', () => {
  it('reports_whether_the_platform_is_registered', async () => {
    await createPlatform(database.pool, { platformId: 'P2', name: 'Two' }, OPERATOR);

    expect(await platformExists(database.pool, 'P2')).toBe(true);
    expect(await platformExists(database.pool, 'P404')).toBe(false);
  });
});
