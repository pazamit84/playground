import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCanonicalEvent } from '../../../src/ingestion/index.ts';
import type { EventProcessor } from '../../../src/ledger/index.ts';
import { createPlatform } from '../../../src/platforms/index.ts';
import { NotImplementedError } from '../../../src/shared/errors.ts';
import { OPERATOR } from '../../support/actors.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { paymentCandidate } from '../../support/events.ts';
import {
  countRows,
  createTestProcessor,
  paymentEvent,
  payoutEvent,
  refundEvent,
  seedPlatformWithRule,
  vendorBalanceMinor,
} from '../../support/ledger.ts';

const NOW = new Date('2026-11-25T12:00:00Z');

let database: TestDatabase;
let processor: EventProcessor;

beforeEach(async () => {
  database = await createTestDatabase();
  processor = createTestProcessor(database.pool, NOW);
});

afterEach(async () => {
  await database.drop();
});

async function issueRow(eventId: string) {
  const result = await database.pool.query(
    'SELECT status, reason, detail, platform_id, payment_id, event_type FROM event_issue WHERE event_id = $1',
    [eventId],
  );
  return result.rows[0];
}

async function processedEventType(eventId: string): Promise<string | undefined> {
  const result = await database.pool.query<{ event_type: string }>(
    'SELECT event_type FROM processed_event WHERE event_id = $1',
    [eventId],
  );
  return result.rows[0]?.event_type;
}

async function expectNoBalanceChanges(): Promise<void> {
  expect(await countRows(database.pool, 'ledger_entry')).toBe(0);
  expect(await countRows(database.pool, 'vendor_balance')).toBe(0);
  expect(await countRows(database.pool, 'platform_fee_balance')).toBe(0);
}

describe('exactly-once processing', () => {
  beforeEach(async () => {
    await seedPlatformWithRule(database.pool, { ratePpm: 100000, fixedAmounts: { USD: 30n } });
  });

  it('treats_a_redelivered_event_as_a_duplicate_without_changing_balances', async () => {
    const event = paymentEvent();

    expect(await processor.process(event)).toEqual({ status: 'applied' });
    expect(await processor.process(event)).toEqual({ status: 'duplicate' });

    expect(await vendorBalanceMinor(database.pool)).toBe(8970n);
    expect(await countRows(database.pool, 'payment')).toBe(1);
    expect(await countRows(database.pool, 'ledger_entry')).toBe(2);
  });

  it('applies_concurrent_deliveries_of_one_event_once', async () => {
    const event = paymentEvent();

    const outcomes = await Promise.all([processor.process(event), processor.process(event)]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['applied', 'duplicate']);
    expect(await vendorBalanceMinor(database.pool)).toBe(8970n);
    expect(await countRows(database.pool, 'ledger_entry')).toBe(2);
  });

  it('fails_a_second_event_reusing_a_payment_id', async () => {
    await processor.process(paymentEvent({ paymentId: 'PAY-1' }));

    const outcome = await processor.process(paymentEvent({ paymentId: 'PAY-1', eventId: 'E2' }));

    expect(outcome).toEqual({
      status: 'failed',
      reason: 'duplicate_payment_id',
      detail: 'payment PAY-1 already recorded by another event',
    });
    expect(await vendorBalanceMinor(database.pool)).toBe(8970n);
    expect(await countRows(database.pool, 'ledger_entry')).toBe(2);
  });
});

describe('rejected events', () => {
  it('fails_a_payment_for_a_platform_without_a_fee_rule_and_writes_nothing_else', async () => {
    await createPlatform(database.pool, { platformId: 'P2', name: 'P2' }, OPERATOR);
    const event = paymentEvent({ platformId: 'P2', eventId: 'E-P2' });

    const outcome = await processor.process(event);

    expect(outcome).toEqual({
      status: 'failed',
      reason: 'no_fee_rule',
      detail: 'no fee rule in effect at 2026-11-25T10:00:00.000Z',
    });
    expect(await processedEventType('E-P2')).toBe('payment');
    expect(await issueRow('E-P2')).toMatchObject({
      status: 'failed',
      reason: 'no_fee_rule',
      platform_id: 'P2',
      payment_id: event.paymentId,
    });
    await expectNoBalanceChanges();
    expect(await countRows(database.pool, 'vendor')).toBe(0);
  });

  it('fails_a_payment_for_an_unregistered_platform', async () => {
    const outcome = await processor.process(paymentEvent({ platformId: 'P9' }));

    expect(outcome).toEqual({
      status: 'failed',
      reason: 'unknown_platform',
      detail: 'platform P9 is not registered',
    });
  });

  it('treats_a_redelivered_rejected_event_as_a_duplicate', async () => {
    const event = paymentEvent({ platformId: 'P9' });
    await processor.process(event);

    expect(await processor.process(event)).toEqual({ status: 'duplicate' });
  });
});

describe('recordInvalid', () => {
  function invalidNegativePayment() {
    const result = parseCanonicalEvent(paymentCandidate({ amount: '-1.00' }, 'E-NEG'), NOW);
    if (result.ok) {
      throw new Error('expected the negative amount to be invalid');
    }
    return result;
  }

  it('records_an_invalid_event_as_failed_invalid_data', async () => {
    const invalid = invalidNegativePayment();

    const outcome = await processor.recordInvalid(invalid);

    expect(outcome).toEqual({ status: 'failed', reason: 'invalid_data', detail: invalid.detail });
    expect(await processedEventType('E-NEG')).toBe('payment');
    expect(await issueRow('E-NEG')).toMatchObject({ status: 'failed', reason: 'invalid_data' });
    await expectNoBalanceChanges();
  });

  it('treats_the_same_invalid_event_twice_as_a_duplicate', async () => {
    await processor.recordInvalid(invalidNegativePayment());

    expect(await processor.recordInvalid(invalidNegativePayment())).toEqual({
      status: 'duplicate',
    });
  });
});

describe('event types not handled yet', () => {
  it('rejects_refunds_and_payouts_as_not_implemented', async () => {
    await expect(processor.process(refundEvent())).rejects.toThrow(NotImplementedError);
    await expect(processor.process(payoutEvent())).rejects.toThrow(NotImplementedError);
    await expect(processor.reprocess('E1', 'operator-1')).rejects.toThrow(NotImplementedError);
  });
});
