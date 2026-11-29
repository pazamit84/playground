import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateRuleInput,
  createRuleVersion,
  findRuleInEffect,
} from '../../../src/fee-rules/index.ts';
import { createPlatform } from '../../../src/platforms/index.ts';
import { OPERATOR, PLATFORM_ADMIN } from '../../support/actors.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { ruleInput } from '../../support/fee-rules.ts';

const NOV_1 = new Date('2026-11-01T00:00:00Z');
const DEC_1 = new Date('2026-12-01T00:00:00Z');
const CREATED_AT = new Date('2026-10-01T00:00:00Z');

let database: TestDatabase;

beforeEach(async () => {
  database = await createTestDatabase();
  await createPlatform(database.pool, { platformId: 'P1', name: 'P1' }, OPERATOR);
});

afterEach(async () => {
  await database.drop();
});

async function addRule(overrides: Partial<CreateRuleInput>, createdAt = CREATED_AT): Promise<void> {
  await createRuleVersion(database.pool, ruleInput(overrides), PLATFORM_ADMIN, createdAt);
}

async function rateAt(vendorId: string, at: string): Promise<number | null> {
  const rule = await findRuleInEffect(database.pool, 'P1', vendorId, new Date(at));
  return rule?.ratePpm ?? null;
}

describe('findRuleInEffect', () => {
  it('picks_the_rule_by_the_transaction_time', async () => {
    await addRule({ ratePpm: 100000, fixedAmounts: { USD: 30n }, effectiveFrom: NOV_1 });
    await addRule({ ratePpm: 80000, fixedAmounts: { USD: 30n }, effectiveFrom: DEC_1 });

    expect(await rateAt('V1', '2026-11-30T23:59:00Z')).toBe(100000);
    expect(await rateAt('V1', '2026-12-01T00:01:00Z')).toBe(80000);
    expect(await rateAt('V1', '2026-10-31T23:59:59Z')).toBeNull();
  });

  it('returns_the_version_id_and_fixed_amounts', async () => {
    await addRule({ fixedAmounts: { USD: 30n }, effectiveFrom: NOV_1 });

    const rule = await findRuleInEffect(database.pool, 'P1', 'V1', DEC_1);

    expect(rule).toEqual({
      versionId: expect.any(String),
      ratePpm: 100000,
      fixedAmounts: { USD: 30n },
    });
  });

  it('prefers_the_later_created_version_when_two_share_effective_from', async () => {
    await addRule({ ratePpm: 100000, effectiveFrom: NOV_1 }, CREATED_AT);
    await addRule({ ratePpm: 70000, effectiveFrom: NOV_1 }, new Date(CREATED_AT.getTime() + 1));

    expect(await rateAt('V1', '2026-11-15T00:00:00Z')).toBe(70000);
  });

  it('applies_a_vendor_override_before_the_platform_default', async () => {
    await addRule({ ratePpm: 100000, effectiveFrom: NOV_1 });
    await addRule({ vendorId: 'V1', ratePpm: 50000, effectiveFrom: NOV_1 });

    expect(await rateAt('V1', '2026-11-15T00:00:00Z')).toBe(50000);
    expect(await rateAt('V2', '2026-11-15T00:00:00Z')).toBe(100000);
  });

  it('falls_back_to_the_default_after_an_inherit_version', async () => {
    await addRule({ ratePpm: 100000, effectiveFrom: NOV_1 });
    await addRule({ vendorId: 'V1', ratePpm: 50000, effectiveFrom: NOV_1 });
    await addRule({ vendorId: 'V1', ratePpm: null, effectiveFrom: DEC_1 });

    expect(await rateAt('V1', '2026-11-15T00:00:00Z')).toBe(50000);
    expect(await rateAt('V1', '2026-12-15T00:00:00Z')).toBe(100000);
  });

  it('returns_null_when_only_an_inherit_version_and_no_default_exist', async () => {
    await addRule({ vendorId: 'V1', ratePpm: null, effectiveFrom: NOV_1 });

    expect(await rateAt('V1', '2026-11-15T00:00:00Z')).toBeNull();
  });
});
