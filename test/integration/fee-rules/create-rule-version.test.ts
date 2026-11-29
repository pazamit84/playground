import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRuleVersion,
  EffectiveFromInPastError,
  IdempotencyConflictError,
  InvalidFeeRuleError,
  PlatformNotFoundError,
} from '../../../src/fee-rules/index.ts';
import { createPlatform } from '../../../src/platforms/index.ts';
import { OPERATOR, PLATFORM_ADMIN } from '../../support/actors.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { ruleInput } from '../../support/fee-rules.ts';

const NOW = new Date('2026-11-25T00:00:00Z');
const DAY_MS = 86_400_000;

let database: TestDatabase;

beforeEach(async () => {
  database = await createTestDatabase();
  await createPlatform(database.pool, { platformId: 'P1', name: 'P1' }, OPERATOR);
});

afterEach(async () => {
  await database.drop();
});

function secondsBeforeNow(seconds: number): Date {
  return new Date(NOW.getTime() - seconds * 1000);
}

async function countVersions(): Promise<number> {
  const result = await database.pool.query<{ count: bigint }>(
    'SELECT count(*)::bigint AS count FROM fee_rule_version',
  );
  return Number(result.rows[0]?.count);
}

describe('createRuleVersion', () => {
  it('creates_a_default_rule_recording_the_actor_and_clock_time', async () => {
    const version = await createRuleVersion(database.pool, ruleInput(), PLATFORM_ADMIN, NOW);

    expect(version).toMatchObject({
      platformId: 'P1',
      vendorId: null,
      ratePpm: 100000,
      effectiveFrom: NOW,
      createdAt: NOW,
      createdBy: 'platform-admin-1',
      createdByRole: 'platform_admin',
    });
  });

  it('rejects_a_rule_effective_on_2026_11_20_when_now_is_2026_11_25', async () => {
    const input = ruleInput({ effectiveFrom: new Date('2026-11-20T00:00:00Z') });

    await expect(createRuleVersion(database.pool, input, PLATFORM_ADMIN, NOW)).rejects.toThrow(
      'effective time cannot be in the past',
    );
  });

  it('rejects_an_admin_rule_6_seconds_in_the_past', async () => {
    const input = ruleInput({ effectiveFrom: secondsBeforeNow(6) });

    await expect(createRuleVersion(database.pool, input, PLATFORM_ADMIN, NOW)).rejects.toThrow(
      EffectiveFromInPastError,
    );
  });

  it('accepts_an_admin_rule_4_seconds_in_the_past_within_the_tolerance', async () => {
    const input = ruleInput({ effectiveFrom: secondsBeforeNow(4) });

    const version = await createRuleVersion(database.pool, input, PLATFORM_ADMIN, NOW);

    expect(version.effectiveFrom).toEqual(secondsBeforeNow(4));
  });

  it('lets_an_operator_back_date_the_first_default_rule', async () => {
    const effectiveFrom = new Date(NOW.getTime() - 30 * DAY_MS);

    const version = await createRuleVersion(
      database.pool,
      ruleInput({ effectiveFrom }),
      OPERATOR,
      NOW,
    );

    expect(version.effectiveFrom).toEqual(effectiveFrom);
  });

  it('rejects_an_operator_back_dating_once_a_version_exists', async () => {
    await createRuleVersion(database.pool, ruleInput(), OPERATOR, NOW);
    const input = ruleInput({ effectiveFrom: new Date(NOW.getTime() - 30 * DAY_MS) });

    await expect(createRuleVersion(database.pool, input, OPERATOR, NOW)).rejects.toThrow(
      EffectiveFromInPastError,
    );
  });

  it('rejects_an_operator_back_dating_an_override', async () => {
    const input = ruleInput({ vendorId: 'V1', effectiveFrom: secondsBeforeNow(60) });

    await expect(createRuleVersion(database.pool, input, OPERATOR, NOW)).rejects.toThrow(
      EffectiveFromInPastError,
    );
  });

  it('rejects_an_unknown_platform', async () => {
    const creation = createRuleVersion(
      database.pool,
      ruleInput({ platformId: 'P404' }),
      OPERATOR,
      NOW,
    );

    await expect(creation).rejects.toThrow(PlatformNotFoundError);
    await expect(creation).rejects.toMatchObject({ platformId: 'P404' });
  });

  it('rejects_a_default_rule_without_a_rate', async () => {
    const input = ruleInput({ ratePpm: null });

    await expect(createRuleVersion(database.pool, input, OPERATOR, NOW)).rejects.toThrow(
      InvalidFeeRuleError,
    );
  });

  it('creates_the_vendor_row_for_an_override_of_an_unseen_vendor', async () => {
    await createRuleVersion(
      database.pool,
      ruleInput({ vendorId: 'V9', ratePpm: 50000 }),
      OPERATOR,
      NOW,
    );

    const vendors = await database.pool.query(
      `SELECT first_event_id FROM vendor WHERE platform_id = 'P1' AND vendor_id = 'V9'`,
    );
    expect(vendors.rows).toEqual([{ first_event_id: null }]);
  });

  it('returns_the_same_version_when_a_key_is_replayed_with_the_same_request', async () => {
    const input = ruleInput({ idempotencyKey: 'K', requestHash: 'H' });

    const first = await createRuleVersion(database.pool, input, PLATFORM_ADMIN, NOW);
    const replay = await createRuleVersion(database.pool, input, PLATFORM_ADMIN, NOW);

    expect(replay).toEqual(first);
    expect(await countVersions()).toBe(1);
  });

  it('rejects_a_key_reused_with_a_different_request', async () => {
    await createRuleVersion(
      database.pool,
      ruleInput({ idempotencyKey: 'K', requestHash: 'H' }),
      PLATFORM_ADMIN,
      NOW,
    );
    const changed = ruleInput({ ratePpm: 1, idempotencyKey: 'K', requestHash: 'H2' });

    await expect(createRuleVersion(database.pool, changed, PLATFORM_ADMIN, NOW)).rejects.toThrow(
      IdempotencyConflictError,
    );
  });

  it('creates_one_version_for_concurrent_requests_with_the_same_key', async () => {
    const input = ruleInput({ idempotencyKey: 'K', requestHash: 'H' });

    const versions = await Promise.all(
      Array.from({ length: 4 }, () => createRuleVersion(database.pool, input, PLATFORM_ADMIN, NOW)),
    );

    expect(new Set(versions.map((version) => version.id)).size).toBe(1);
    expect(await countVersions()).toBe(1);
  });

  it('stores_fixed_amounts_as_strings_and_reads_them_back_as_bigint', async () => {
    const version = await createRuleVersion(
      database.pool,
      ruleInput({ fixedAmounts: { USD: 30n, EUR: 25n } }),
      OPERATOR,
      NOW,
    );

    const stored = await database.pool.query('SELECT fixed_amounts FROM fee_rule_version');
    expect(stored.rows[0].fixed_amounts).toEqual({ USD: '30', EUR: '25' });
    expect(version.fixedAmounts).toEqual({ USD: 30n, EUR: 25n });
  });
});
