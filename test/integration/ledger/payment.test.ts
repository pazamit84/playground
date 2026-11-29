import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRuleVersion } from '../../../src/fee-rules/index.ts';
import type { EventProcessor } from '../../../src/ledger/index.ts';
import { OPERATOR } from '../../support/actors.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { ruleInput } from '../../support/fee-rules.ts';
import {
  countRows,
  createTestProcessor,
  paymentEvent,
  platformFeeBalanceMinor,
  seedPlatformWithRule,
  vendorBalanceMinor,
} from '../../support/ledger.ts';

let database: TestDatabase;
let processor: EventProcessor;

beforeEach(async () => {
  database = await createTestDatabase();
  processor = createTestProcessor(database.pool);
});

afterEach(async () => {
  await database.drop();
});

async function ledgerEntries() {
  const result = await database.pool.query(
    `SELECT account_kind, amount_minor, gross_minor, fee_minor, net_minor, balance_after_minor
     FROM ledger_entry ORDER BY id`,
  );
  return result.rows;
}

async function paymentFees(): Promise<
  { payment_id: string; fee_minor: bigint; fee_rule_version_id: string }[]
> {
  const result = await database.pool.query(
    'SELECT payment_id, fee_minor, fee_rule_version_id FROM payment ORDER BY occurred_at',
  );
  return result.rows;
}

describe('applying payments', () => {
  it('charges_10_percent_plus_0_30_on_100_00_usd', async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 100000, fixedAmounts: { USD: 30n } });

    const outcome = await processor.process(paymentEvent({ amount: '100.00' }));

    expect(outcome).toEqual({ status: 'applied' });
    expect(await vendorBalanceMinor(database.pool)).toBe(8970n);
    expect(await platformFeeBalanceMinor(database.pool)).toBe(1030n);
    expect(await countRows(database.pool, 'payment')).toBe(1);
    expect(await ledgerEntries()).toEqual([
      {
        account_kind: 'vendor',
        amount_minor: 8970n,
        gross_minor: 10000n,
        fee_minor: 1030n,
        net_minor: 8970n,
        balance_after_minor: 8970n,
      },
      {
        account_kind: 'platform_fee',
        amount_minor: 1030n,
        gross_minor: 10000n,
        fee_minor: 1030n,
        net_minor: 8970n,
        balance_after_minor: 1030n,
      },
    ]);
  });

  it('adds_the_fee_to_the_daily_and_monthly_aggregates', async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 100000, fixedAmounts: { USD: 30n } });

    await processor.process(paymentEvent({ occurredAt: '2026-11-25T10:00:00Z' }));

    const daily = await database.pool.query(
      `SELECT vendor_id, fee_minor FROM fee_daily WHERE day = '2026-11-25'`,
    );
    const monthly = await database.pool.query(
      `SELECT vendor_id, fee_minor FROM fee_monthly WHERE month = '2026-11-01'`,
    );
    expect(daily.rows).toEqual([{ vendor_id: 'V1', fee_minor: 1030n }]);
    expect(monthly.rows).toEqual([{ vendor_id: 'V1', fee_minor: 1030n }]);
  });

  it('rounds_a_2_9_percent_fee_on_10_25_up_to_0_30', async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 29000 });

    await processor.process(paymentEvent({ amount: '10.25' }));

    expect(await vendorBalanceMinor(database.pool)).toBe(995n);
  });

  it('caps_the_fee_at_a_0_20_gross_and_still_writes_a_zero_vendor_entry', async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 100000, fixedAmounts: { USD: 30n } });

    await processor.process(paymentEvent({ amount: '0.20' }));

    expect(await vendorBalanceMinor(database.pool)).toBe(0n);
    expect(await platformFeeBalanceMinor(database.pool)).toBe(20n);
    expect((await ledgerEntries())[0]).toMatchObject({ account_kind: 'vendor', amount_minor: 0n });
  });

  it('keeps_usd_and_eur_balances_apart_using_each_currency_fixed_fee', async () => {
    await seedPlatformWithRule(database.pool, {
      ratePpm: 100000,
      fixedAmounts: { USD: 30n, EUR: 25n },
    });

    await processor.process(paymentEvent({ amount: '100.00', currency: 'USD' }));
    await processor.process(paymentEvent({ amount: '50.00', currency: 'EUR' }));

    expect(await vendorBalanceMinor(database.pool, { currency: 'USD' })).toBe(8970n);
    expect(await vendorBalanceMinor(database.pool, { currency: 'EUR' })).toBe(4475n);
  });

  it('charges_by_the_rule_in_effect_when_each_payment_occurred', async () => {
    const novemberRule = await seedPlatformWithRule(database.pool, {
      ratePpm: 100000,
      fixedAmounts: { USD: 30n },
      effectiveFrom: new Date('2026-11-01T00:00:00Z'),
    });
    const decemberRule = await createRuleVersion(
      database.pool,
      ruleInput({
        ratePpm: 80000,
        fixedAmounts: { USD: 30n },
        effectiveFrom: new Date('2026-12-01T00:00:00Z'),
      }),
      OPERATOR,
      new Date('2026-11-20T00:00:00Z'),
    );

    await processor.process(
      paymentEvent({ paymentId: 'PAY-NOV', occurredAt: '2026-11-30T23:59:00Z' }),
    );
    await processor.process(
      paymentEvent({ paymentId: 'PAY-DEC', occurredAt: '2026-12-01T00:01:00Z' }),
    );

    expect(await paymentFees()).toEqual([
      { payment_id: 'PAY-NOV', fee_minor: 1030n, fee_rule_version_id: novemberRule },
      { payment_id: 'PAY-DEC', fee_minor: 830n, fee_rule_version_id: decemberRule.id },
    ]);
  });

  it('uses_a_vendor_override_of_5_percent', async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 100000 });
    await createRuleVersion(
      database.pool,
      ruleInput({
        vendorId: 'V1',
        ratePpm: 50000,
        effectiveFrom: new Date('2026-11-01T00:00:00Z'),
      }),
      OPERATOR,
      new Date('2026-10-01T00:00:00Z'),
    );

    await processor.process(paymentEvent({ amount: '100.00' }));

    expect(await platformFeeBalanceMinor(database.pool)).toBe(500n);
  });

  it('registers_a_vendor_on_its_first_payment', async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 0 });

    await processor.process(paymentEvent({ vendorId: 'V7', eventId: 'evt-first-v7' }));

    const vendors = await database.pool.query(
      `SELECT first_event_id FROM vendor WHERE platform_id = 'P1' AND vendor_id = 'V7'`,
    );
    expect(vendors.rows).toEqual([{ first_event_id: 'evt-first-v7' }]);
  });
});
