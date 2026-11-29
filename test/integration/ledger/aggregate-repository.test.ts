import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTransaction } from '../../../src/db/index.ts';
import {
  applyFeeAggregates,
  type FeeAggregateChange,
} from '../../../src/ledger/aggregate-repository.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

let database: TestDatabase;

beforeEach(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  await database.drop();
});

function addFee(occurredAt: string, deltaMinor: bigint, vendorId = 'V1') {
  const change: FeeAggregateChange = {
    platformId: 'P1',
    vendorId,
    currency: 'USD',
    occurredAt: new Date(occurredAt),
    deltaMinor,
  };
  return withTransaction(database.pool, (tx) => applyFeeAggregates(tx, change));
}

async function rows(table: 'fee_daily' | 'fee_monthly', dateColumn: 'day' | 'month') {
  const result = await database.pool.query<{
    period: string;
    vendor_id: string;
    fee_minor: bigint;
  }>(
    `SELECT to_char(${dateColumn}, 'YYYY-MM-DD') AS period, vendor_id, fee_minor FROM ${table}
     ORDER BY ${dateColumn}, vendor_id`,
  );
  return result.rows;
}

describe('applyFeeAggregates', () => {
  it('splits_a_fee_and_its_reversal_across_utc_days_and_months', async () => {
    await addFee('2026-11-30T23:59:00Z', 1030n);
    await addFee('2026-12-01T00:01:00Z', -515n);

    expect(await rows('fee_daily', 'day')).toEqual([
      { period: '2026-11-30', vendor_id: 'V1', fee_minor: 1030n },
      { period: '2026-12-01', vendor_id: 'V1', fee_minor: -515n },
    ]);
    expect(await rows('fee_monthly', 'month')).toEqual([
      { period: '2026-11-01', vendor_id: 'V1', fee_minor: 1030n },
      { period: '2026-12-01', vendor_id: 'V1', fee_minor: -515n },
    ]);
  });

  it('adds_changes_on_the_same_day_together', async () => {
    await addFee('2026-11-25T10:00:00Z', 1030n);
    await addFee('2026-11-25T18:00:00Z', -515n);

    expect(await rows('fee_daily', 'day')).toEqual([
      { period: '2026-11-25', vendor_id: 'V1', fee_minor: 515n },
    ]);
  });

  it('uses_the_utc_day_of_a_time_with_an_offset', async () => {
    await addFee('2026-11-30T20:00:00-05:00', 1n);

    expect((await rows('fee_daily', 'day'))[0]?.period).toBe('2026-12-01');
  });

  it('writes_a_row_for_a_zero_fee', async () => {
    await addFee('2026-11-25T10:00:00Z', 0n, 'V2');

    expect(await rows('fee_monthly', 'month')).toEqual([
      { period: '2026-11-01', vendor_id: 'V2', fee_minor: 0n },
    ]);
  });
});
