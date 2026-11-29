import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTransaction } from '../../../src/db/index.ts';
import {
  countOpenIssues,
  expirePendingIssues,
  type IssueListKey,
  insertFailedIssue,
  insertPendingIssue,
  listIssues,
  listPendingIssuesWithPayment,
  lockIssue,
  lockPendingIssuesForPayment,
  markIssueResolved,
  recordFailedAttempt,
} from '../../../src/ledger/issue-repository.ts';
import type { FailureReason } from '../../../src/ledger/processor-types.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

const T0 = new Date('2026-11-25T10:00:00Z');
const DAY_MS = 86_400_000;

let database: TestDatabase;

beforeEach(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  await database.drop();
});

function minutesAfterT0(minutes: number): Date {
  return new Date(T0.getTime() + minutes * 60_000);
}

function addFailed(
  eventId: string,
  options: { reason?: FailureReason; platformId?: string; now?: Date; detail?: string } = {},
) {
  return insertFailedIssue(database.pool, {
    eventId,
    eventType: 'payment',
    reason: options.reason ?? 'no_fee_rule',
    detail: options.detail ?? 'no fee rule for P1',
    payload: { event_id: eventId },
    platformId: options.platformId ?? 'P1',
    paymentId: null,
    now: options.now ?? T0,
  });
}

function addPending(
  eventId: string,
  paymentId: string,
  now = T0,
  retryUntil = new Date(now.getTime() + DAY_MS),
) {
  return withTransaction(database.pool, (tx) =>
    insertPendingIssue(tx, { eventId, payload: { event_id: eventId }, paymentId, now, retryUntil }),
  );
}

function readIssue(eventId: string) {
  return withTransaction(database.pool, (tx) => lockIssue(tx, eventId));
}

describe('insertFailedIssue', () => {
  it('records_a_failed_issue_with_one_attempt', async () => {
    await addFailed('E1');

    expect(await readIssue('E1')).toMatchObject({
      status: 'failed',
      reason: 'no_fee_rule',
      attempts: 1,
      firstReceivedAt: T0,
      lastAttemptAt: T0,
      platformId: 'P1',
      payload: { event_id: 'E1' },
    });
  });

  it('leaves_an_existing_issue_unchanged', async () => {
    await addFailed('E1');
    await addFailed('E1', { reason: 'unknown_platform', now: minutesAfterT0(5) });

    expect(await readIssue('E1')).toMatchObject({ reason: 'no_fee_rule', lastAttemptAt: T0 });
  });

  it('truncates_a_1500_character_detail_to_1000', async () => {
    await addFailed('E1', { detail: 'x'.repeat(1500) });

    expect((await readIssue('E1'))?.detail).toHaveLength(1000);
  });

  it('stores_a_raw_string_payload_as_a_json_string', async () => {
    await insertFailedIssue(database.pool, {
      eventId: 'invalid:abc',
      eventType: 'unknown',
      reason: 'invalid_data',
      detail: 'body is not valid JSON',
      payload: '{oops',
      platformId: null,
      paymentId: null,
      now: T0,
    });

    expect((await readIssue('invalid:abc'))?.payload).toBe('{oops');
  });
});

describe('lockIssue', () => {
  it('returns_null_for_an_unknown_event', async () => {
    expect(await readIssue('missing')).toBeNull();
  });
});

describe('pending issues', () => {
  it('parks_a_refund_without_a_platform_until_its_payment_arrives', async () => {
    const retryUntil = new Date(T0.getTime() + DAY_MS);

    await addPending('E2', 'PAY-9', T0, retryUntil);

    expect(await readIssue('E2')).toMatchObject({
      status: 'pending',
      eventType: 'refund',
      reason: 'unknown_payment',
      platformId: null,
      paymentId: 'PAY-9',
      retryUntil,
    });
  });

  it('locks_the_pending_issues_of_one_payment_oldest_first', async () => {
    await addPending('E3', 'PAY-9', minutesAfterT0(1));
    await addPending('E2', 'PAY-9', T0);
    await addPending('E4', 'PAY-8', T0);

    const issues = await withTransaction(database.pool, (tx) =>
      lockPendingIssuesForPayment(tx, 'PAY-9'),
    );

    expect(issues.map((issue) => issue.eventId)).toEqual(['E2', 'E3']);
  });

  it('expires_only_the_pending_issues_past_their_retry_deadline', async () => {
    await addPending('E-late', 'PAY-1', T0, new Date(T0.getTime() - 1000));
    await addPending('E-waiting', 'PAY-2', T0, new Date(T0.getTime() + 1000));

    const expired = await expirePendingIssues(database.pool, T0);

    expect(expired).toEqual(['E-late']);
    expect(await readIssue('E-late')).toMatchObject({
      status: 'failed',
      reason: 'unknown_payment',
      detail: 'payment not received within 24 h',
    });
    expect((await readIssue('E-waiting'))?.status).toBe('pending');
  });

  it('lists_pending_issues_whose_payment_now_exists', async () => {
    await addPending('E5', 'PAY-5');
    await addPending('E6', 'PAY-6');
    await insertPaymentRow('PAY-5');

    expect(await listPendingIssuesWithPayment(database.pool, 10)).toEqual(['E5']);
  });
});

describe('markIssueResolved', () => {
  it('resolves_the_issue_and_keeps_its_reason', async () => {
    await addPending('E2', 'PAY-9');
    const resolvedAt = minutesAfterT0(10);

    await withTransaction(database.pool, (tx) => markIssueResolved(tx, 'E2', 'system', resolvedAt));

    expect(await readIssue('E2')).toMatchObject({
      status: 'resolved',
      resolvedBy: 'system',
      resolvedAt,
      reason: 'unknown_payment',
    });
  });
});

describe('recordFailedAttempt', () => {
  it('counts_the_attempt_and_records_its_outcome', async () => {
    await addFailed('E1');
    const attemptedAt = minutesAfterT0(30);

    await recordFailedAttempt(database.pool, 'E1', {
      status: 'failed',
      reason: 'unknown_platform',
      detail: 'platform P1 is not registered',
      now: attemptedAt,
    });

    expect(await readIssue('E1')).toMatchObject({
      attempts: 2,
      reason: 'unknown_platform',
      detail: 'platform P1 is not registered',
      lastAttemptAt: attemptedAt,
      firstReceivedAt: T0,
    });
  });
});

describe('listIssues', () => {
  beforeEach(async () => {
    await addFailed('A', { platformId: 'P1', reason: 'no_fee_rule' });
    await addFailed('B', { platformId: 'P1', reason: 'unknown_platform' });
    await addFailed('C', { platformId: 'P2', reason: 'no_fee_rule' });
    await addPending('D', 'PAY-1');
  });

  it.each([
    [{ reason: null, platformId: null }, ['A', 'B', 'C']],
    [{ reason: 'no_fee_rule' as const, platformId: null }, ['A', 'C']],
    [{ reason: null, platformId: 'P1' }, ['A', 'B']],
    [{ reason: 'no_fee_rule' as const, platformId: 'P2' }, ['C']],
  ])('filters_failed_issues_by_%j', async (filter, expectedIds) => {
    const page = await listIssues(
      database.pool,
      { status: 'failed', ...filter },
      { limit: 10, after: null },
    );

    expect(page.items.map((issue) => issue.eventId)).toEqual(expectedIds);
  });

  it('lists_pending_issues_separately', async () => {
    const page = await listIssues(
      database.pool,
      { status: 'pending', reason: null, platformId: null },
      { limit: 10, after: null },
    );

    expect(page.items.map((issue) => issue.eventId)).toEqual(['D']);
  });
});

describe('listIssues paging', () => {
  it('pages_through_7_failed_issues_3_at_a_time_in_order', async () => {
    for (const [index, eventId] of ['G', 'F', 'E', 'D', 'C', 'B', 'A'].entries()) {
      await addFailed(eventId, { now: minutesAfterT0(index % 3) });
    }
    const seen: string[] = [];
    const pageSizes: number[] = [];
    let after: IssueListKey | null = null;

    do {
      const page = await listIssues(
        database.pool,
        { status: 'failed', reason: null, platformId: null },
        { limit: 3, after },
      );
      seen.push(...page.items.map((issue) => issue.eventId));
      pageSizes.push(page.items.length);
      after = page.nextKey;
    } while (after !== null);

    expect(pageSizes).toEqual([3, 3, 1]);
    expect(seen).toEqual(['A', 'D', 'G', 'C', 'F', 'B', 'E']);
  });
});

describe('countOpenIssues', () => {
  it('counts_failed_and_pending_issues_and_finds_the_oldest_failure', async () => {
    await addFailed('F1', { now: T0 });
    await addFailed('F2', { now: minutesAfterT0(5) });
    await addPending('P1', 'PAY-1');
    await addPending('R1', 'PAY-2');
    await withTransaction(database.pool, (tx) => markIssueResolved(tx, 'R1', 'system', T0));

    expect(await countOpenIssues(database.pool)).toEqual({
      failedOpen: 2,
      oldestFailedAt: T0,
      pendingOpen: 1,
    });
  });

  it('reports_zero_and_null_when_there_are_no_issues', async () => {
    expect(await countOpenIssues(database.pool)).toEqual({
      failedOpen: 0,
      oldestFailedAt: null,
      pendingOpen: 0,
    });
  });
});

async function insertPaymentRow(paymentId: string): Promise<void> {
  await database.pool.query(
    `INSERT INTO platform (platform_id, name, created_by) VALUES ('P1', 'P1', 't')
     ON CONFLICT DO NOTHING`,
  );
  const rule = await database.pool.query<{ id: string }>(
    `INSERT INTO fee_rule_version (platform_id, rate_ppm, effective_from, created_by, created_by_role)
     VALUES ('P1', 0, now(), 't', 'operator') RETURNING id`,
  );
  await database.pool.query(
    `INSERT INTO payment (payment_id, platform_id, vendor_id, currency, gross_minor, fee_minor,
       fee_rule_version_id, event_id, occurred_at)
     VALUES ($1, 'P1', 'V1', 'USD', 100, 0, $2, 'evt', now())`,
    [paymentId, rule.rows[0]?.id],
  );
}
