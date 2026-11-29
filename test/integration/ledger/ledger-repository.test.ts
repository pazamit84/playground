import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTransaction } from '../../../src/db/index.ts';
import {
  type LedgerPosting,
  lockPayment,
  postToLedger,
} from '../../../src/ledger/ledger-repository.ts';
import { insertProcessedEvent } from '../../../src/ledger/processed-event-repository.ts';
import { ensureVendor } from '../../../src/ledger/vendor-repository.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { seedPlatformAndVendors, vendorPosting } from '../../support/ledger.ts';

const APPLIED_AT = new Date('2026-11-25T12:00:00Z');

let database: TestDatabase;

beforeEach(async () => {
  database = await createTestDatabase();
  await seedPlatformAndVendors(database.pool);
});

afterEach(async () => {
  await database.drop();
});

function post(posting: LedgerPosting, appliedAt = APPLIED_AT) {
  return withTransaction(database.pool, (tx) => postToLedger(tx, posting, appliedAt));
}

interface VendorBalanceRow {
  balance_minor: bigint;
  last_entry_id: bigint;
  last_occurred_at: Date;
  negative_since: Date | null;
}

async function vendorBalance(currency = 'USD'): Promise<VendorBalanceRow | undefined> {
  const result = await database.pool.query<VendorBalanceRow>(
    `SELECT balance_minor, last_entry_id, last_occurred_at, negative_since FROM vendor_balance
     WHERE platform_id = 'P1' AND vendor_id = 'V1' AND currency = $1`,
    [currency],
  );
  return result.rows[0];
}

async function balancesAfter(accountKind: string): Promise<bigint[]> {
  const result = await database.pool.query<{ balance_after_minor: bigint }>(
    'SELECT balance_after_minor FROM ledger_entry WHERE account_kind = $1 ORDER BY id',
    [accountKind],
  );
  return result.rows.map((row) => row.balance_after_minor);
}

function at(minutes: number): Date {
  return new Date(APPLIED_AT.getTime() + minutes * 60_000);
}

describe('postToLedger: vendor', () => {
  it('creates_the_balance_row_on_the_first_posting', async () => {
    const posted = await post(vendorPosting(8970n));

    expect(posted.balanceAfterMinor).toBe(8970n);
    expect(await vendorBalance()).toMatchObject({
      balance_minor: 8970n,
      last_entry_id: posted.entryId,
      negative_since: null,
    });
    expect(await balancesAfter('vendor')).toEqual([8970n]);
  });

  it('flags_a_negative_balance_with_the_time_it_went_negative', async () => {
    await post(vendorPosting(8970n), at(0));
    await post(vendorPosting(-8000n), at(1));
    const third = await post(vendorPosting(-8970n), at(2));

    expect(await balancesAfter('vendor')).toEqual([8970n, 970n, -8000n]);
    expect(await vendorBalance()).toMatchObject({
      balance_minor: -8000n,
      last_entry_id: third.entryId,
      negative_since: at(2),
    });
  });

  it('keeps_the_negative_since_time_while_the_balance_stays_negative', async () => {
    await post(vendorPosting(-8000n), at(0));
    await post(vendorPosting(-100n), at(1));

    expect((await vendorBalance())?.negative_since).toEqual(at(0));
  });

  it('clears_the_negative_flag_when_the_balance_recovers', async () => {
    await post(vendorPosting(-8100n), at(0));
    await post(vendorPosting(9000n), at(1));

    expect(await vendorBalance()).toMatchObject({ balance_minor: 900n, negative_since: null });
  });

  it('keeps_currencies_in_separate_balances', async () => {
    await post(vendorPosting(8970n));
    await post(vendorPosting(4475n, { currency: 'EUR' }));

    expect((await vendorBalance('USD'))?.balance_minor).toBe(8970n);
    expect((await vendorBalance('EUR'))?.balance_minor).toBe(4475n);
  });

  it('keeps_the_latest_occurred_at_when_an_older_event_arrives_later', async () => {
    await post(vendorPosting(1n, { occurredAt: new Date('2026-11-25T10:00:00Z') }));
    await post(vendorPosting(1n, { occurredAt: new Date('2026-11-25T09:00:00Z') }));

    expect((await vendorBalance())?.last_occurred_at).toEqual(new Date('2026-11-25T10:00:00Z'));
  });

  it('serializes_50_concurrent_postings_to_one_account', async () => {
    await Promise.all(Array.from({ length: 50 }, () => post(vendorPosting(1n))));

    const balances = await balancesAfter('vendor');
    expect((await vendorBalance())?.balance_minor).toBe(50n);
    expect([...balances].sort((left, right) => Number(left - right))).toEqual(
      Array.from({ length: 50 }, (_unused, index) => BigInt(index + 1)),
    );
  });
});

describe('postToLedger: platform fee', () => {
  it('adds_fees_and_reversals_to_the_platform_fee_balance', async () => {
    const feePosting = vendorPosting(1030n, { accountKind: 'platform_fee' });
    await post(feePosting);
    await post({ ...feePosting, entryType: 'refund', amountMinor: -515n });

    const balance = await database.pool.query(
      `SELECT balance_minor FROM platform_fee_balance WHERE platform_id = 'P1' AND currency = 'USD'`,
    );
    expect(balance.rows).toEqual([{ balance_minor: 515n }]);
    expect(await balancesAfter('platform_fee')).toEqual([1030n, 515n]);
  });
});

describe('insertProcessedEvent', () => {
  it('returns_true_the_first_time_and_false_for_a_repeat', async () => {
    const mark = () =>
      withTransaction(database.pool, (tx) =>
        insertProcessedEvent(tx, { eventId: 'E1', eventType: 'payment', receivedAt: APPLIED_AT }),
      );

    expect(await mark()).toBe(true);
    expect(await mark()).toBe(false);
  });
});

describe('ensureVendor', () => {
  it('keeps_the_first_event_id_of_the_first_registration', async () => {
    const register = (eventId: string) =>
      withTransaction(database.pool, (tx) => ensureVendor(tx, 'P1', 'V7', eventId));

    await register('evt-first');
    await register('evt-second');

    const vendors = await database.pool.query(
      `SELECT first_event_id FROM vendor WHERE platform_id = 'P1' AND vendor_id = 'V7'`,
    );
    expect(vendors.rows).toEqual([{ first_event_id: 'evt-first' }]);
  });
});

describe('lockPayment', () => {
  it('makes_a_second_transaction_wait_until_the_first_commits', async () => {
    const order: string[] = [];
    const firstLocked = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const first = withTransaction(database.pool, async (tx) => {
      await lockPayment(tx, 'PAY-1');
      order.push('first locked');
      firstLocked.resolve();
      await releaseFirst.promise;
      order.push('first committing');
    });
    await firstLocked.promise;

    const second = withTransaction(database.pool, async (tx) => {
      await lockPayment(tx, 'PAY-1');
      order.push('second locked');
    });
    await waitForLockWaiter();
    releaseFirst.resolve();
    await Promise.all([first, second]);

    expect(order).toEqual(['first locked', 'first committing', 'second locked']);
  });
});

/** Waits until a backend is blocked on an advisory lock, so the test doesn't depend on timing. */
async function waitForLockWaiter(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const waiting = await database.pool.query(
      `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
    );
    if (waiting.rowCount !== null && waiting.rowCount > 0) {
      return;
    }
    await new Promise((resolveLater) => setTimeout(resolveLater, 20));
  }
  throw new Error('no transaction started waiting for the advisory lock');
}
