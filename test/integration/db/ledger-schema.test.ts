import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';
import { captureRejection, sqlStateOf } from '../../support/errors.ts';

const CHECK_VIOLATION = '23514';
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const FIRST_LEDGER_MONTH = { year: 2024, month: 1 };
const MONTHS_CREATED_AHEAD = 3;

let database: TestDatabase;
let feeRuleId: string;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.pool.query(
    `INSERT INTO platform (platform_id, name, created_by) VALUES ('P1', 'P1', 'test')`,
  );
  const rule = await database.pool.query<{ id: string }>(
    `INSERT INTO fee_rule_version (platform_id, rate_ppm, effective_from, created_by, created_by_role)
     VALUES ('P1', 100000, now(), 'test', 'operator') RETURNING id`,
  );
  feeRuleId = rule.rows[0]?.id ?? '';
});

afterAll(async () => {
  await database.drop();
});

async function partitionNames(parentTable: string): Promise<string[]> {
  const result = await database.pool.query<{ name: string }>(
    `SELECT inhrelid::regclass::text AS name FROM pg_inherits
     WHERE inhparent = $1::regclass ORDER BY 1`,
    [parentTable],
  );
  return result.rows.map((row) => row.name);
}

function expectedLedgerPartitions(now: Date): string[] {
  const names: string[] = [];
  const lastMonthIndex = now.getUTCFullYear() * 12 + now.getUTCMonth() + MONTHS_CREATED_AHEAD;
  const firstMonthIndex = FIRST_LEDGER_MONTH.year * 12 + FIRST_LEDGER_MONTH.month - 1;
  for (let monthIndex = firstMonthIndex; monthIndex <= lastMonthIndex; monthIndex += 1) {
    names.push(ledgerPartitionName(Math.floor(monthIndex / 12), (monthIndex % 12) + 1));
  }
  return [...names, 'ledger_entry_default'].sort();
}

function ledgerPartitionName(year: number, month: number): string {
  return `ledger_entry_y${year}m${String(month).padStart(2, '0')}`;
}

async function insertLedgerEntry(occurredAt: string): Promise<{ id: bigint; partition: string }> {
  const result = await database.pool.query<{ id: bigint; partition: string }>(
    `INSERT INTO ledger_entry (account_kind, platform_id, vendor_id, currency, entry_type,
       amount_minor, gross_minor, fee_minor, net_minor, balance_after_minor, event_id, occurred_at)
     VALUES ('vendor', 'P1', 'V1', 'USD', 'payment', 8970, 10000, 1030, 8970, 8970, 'e1', $1)
     RETURNING id, tableoid::regclass::text AS partition`,
    [occurredAt],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('ledger insert returned no row');
  }
  return row;
}

function insertPayment(overrides: { gross: number; fee: number; refunded: number }) {
  return database.pool.query(
    `INSERT INTO payment (payment_id, platform_id, vendor_id, currency, gross_minor, fee_minor,
       refunded_minor, fee_rule_version_id, event_id, occurred_at)
     VALUES (gen_random_uuid()::text, 'P1', 'V1', 'USD', $1, $2, $3, $4, 'e1', now())`,
    [overrides.gross, overrides.fee, overrides.refunded, feeRuleId],
  );
}

function insertEventIssue(overrides: { status: string; reason: string; detail: string | null }) {
  return database.pool.query(
    `INSERT INTO event_issue (event_id, event_type, status, reason, detail, payload)
     VALUES (gen_random_uuid()::text, 'payment', $1, $2, $3, '{}')`,
    [overrides.status, overrides.reason, overrides.detail],
  );
}

describe('partitions', () => {
  it('splits_payment_into_16_hash_partitions', async () => {
    const names = await partitionNames('payment');

    expect(names).toHaveLength(16);
    expect(names[0]).toBe('payment_p00');
    expect(names[15]).toBe('payment_p15');
  });

  it('splits_processed_event_into_16_hash_partitions', async () => {
    const names = await partitionNames('processed_event');

    expect(names).toHaveLength(16);
    expect(names[15]).toBe('processed_event_p15');
  });

  it('has_a_monthly_ledger_partition_from_2024_01_to_three_months_ahead_plus_a_default', async () => {
    expect(await partitionNames('ledger_entry')).toEqual(expectedLedgerPartitions(new Date()));
  });

  it('routes_an_old_ledger_row_to_the_default_partition', async () => {
    const entry = await insertLedgerEntry('2020-01-01T00:00:00Z');

    expect(entry.partition).toBe('ledger_entry_default');
  });

  it('routes_a_current_ledger_row_to_its_month_partition', async () => {
    const now = new Date();

    const entry = await insertLedgerEntry(now.toISOString());

    expect(entry.partition).toBe(ledgerPartitionName(now.getUTCFullYear(), now.getUTCMonth() + 1));
  });

  it('places_a_row_at_a_utc_month_start_in_that_month', async () => {
    const entry = await insertLedgerEntry('2026-11-01T00:00:00Z');

    expect(entry.partition).toBe('ledger_entry_y2026m11');
  });

  it('assigns_increasing_ids_from_the_sequence', async () => {
    const first = await insertLedgerEntry('2026-01-15T00:00:00Z');
    const second = await insertLedgerEntry('2026-01-15T00:00:00Z');
    const sequence = await database.pool.query<{ last_value: bigint }>(
      'SELECT last_value FROM ledger_entry_id_seq',
    );

    expect(second.id).toBeGreaterThan(first.id);
    expect(sequence.rows[0]?.last_value).toBe(second.id);
  });
});

describe('payment checks', () => {
  it.each([
    ['a fee above the gross', { gross: 100, fee: 101, refunded: 0 }],
    ['a zero gross', { gross: 0, fee: 0, refunded: 0 }],
    ['refunds above the gross', { gross: 100, fee: 10, refunded: 101 }],
  ])('rejects_%s', async (_case, overrides) => {
    const error = await captureRejection(() => insertPayment(overrides));

    expect(sqlStateOf(error)).toBe(CHECK_VIOLATION);
  });
});

describe('vendor_balance', () => {
  it('rejects_a_balance_for_an_unknown_vendor', async () => {
    const error = await captureRejection(() =>
      database.pool.query(
        `INSERT INTO vendor_balance (platform_id, vendor_id, currency, last_entry_id, last_applied_at, last_occurred_at)
         VALUES ('P1', 'nobody', 'USD', 1, now(), now())`,
      ),
    );

    expect(sqlStateOf(error)).toBe(FOREIGN_KEY_VIOLATION);
  });
});

describe('event_issue checks', () => {
  it.each([
    ['an unknown reason', { status: 'failed', reason: 'other', detail: null }],
    ['an unknown status', { status: 'done', reason: 'no_fee_rule', detail: null }],
    [
      'a detail over 1000 characters',
      { status: 'failed', reason: 'no_fee_rule', detail: 'x'.repeat(1001) },
    ],
  ])('rejects_%s', async (_case, overrides) => {
    const error = await captureRejection(() => insertEventIssue(overrides));

    expect(sqlStateOf(error)).toBe(CHECK_VIOLATION);
  });

  it('accepts_a_detail_of_exactly_1000_characters', async () => {
    await insertEventIssue({ status: 'failed', reason: 'no_fee_rule', detail: 'x'.repeat(1000) });
  });
});

describe('processed_event', () => {
  it('rejects_the_same_event_id_twice', async () => {
    const insert = () =>
      database.pool.query(
        `INSERT INTO processed_event (event_id, event_type) VALUES ('dup-1', 'payment')`,
      );
    await insert();

    const error = await captureRejection(insert);

    expect(sqlStateOf(error)).toBe(UNIQUE_VIOLATION);
  });
});
